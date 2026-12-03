use crate::{desktop_windows, AppError};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque, io::Write, os::unix::fs::OpenOptionsExt, path::Path, sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const FLAG: &str = "--open-shortcut";
pub const EVENT: &str = "launch-shortcut";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum LaunchTarget {
    Host {
        server_id: String,
    },
    Directory {
        server_id: String,
        path: String,
    },
    Workspace {
        workspace_id: String,
    },
    Service {
        server_id: String,
        shortcut_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LaunchRequest {
    library_id: uuid::Uuid,
    target: LaunchTarget,
}

fn valid(target: &LaunchTarget) -> bool {
    let id = |value: &str| {
        !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
    };
    match target {
        LaunchTarget::Host { server_id } => id(server_id),
        LaunchTarget::Directory { server_id, path } => {
            id(server_id)
                && path.starts_with('/')
                && path.len() <= 4096
                && !path.chars().any(char::is_control)
        }
        LaunchTarget::Workspace { workspace_id } => id(workspace_id),
        LaunchTarget::Service {
            server_id,
            shortcut_id,
        } => id(server_id) && uuid::Uuid::parse_str(shortcut_id).is_ok(),
    }
}

fn from_args(args: &[String]) -> Option<LaunchRequest> {
    let token = args.windows(2).find(|pair| pair[0] == FLAG)?.get(1)?;
    if token.len() > 32_768 {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(token).ok()?;
    let request = serde_json::from_slice::<LaunchRequest>(&bytes)
        .or_else(|_| {
            serde_json::from_slice::<LaunchTarget>(&bytes).map(|target| LaunchRequest {
                // Existing desktop shortcuts were created before named libraries.
                library_id: uuid::Uuid::nil(),
                target,
            })
        })
        .ok()?;
    valid(&request.target).then_some(request)
}

#[derive(Default)]
pub struct LaunchQueue(Mutex<VecDeque<(String, LaunchRequest)>>);

pub fn receive(app: &AppHandle, args: &[String]) -> bool {
    let Some(target) = from_args(args) else {
        return false;
    };
    let Some(window) = desktop_windows::focused(app).or_else(|| app.get_webview_window("main"))
    else {
        return false;
    };
    if let Ok(mut queue) = app.state::<LaunchQueue>().0.lock() {
        if queue.len() == 32 {
            queue.pop_front();
        }
        queue.push_back((window.label().to_owned(), target));
    }
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = window.emit_to(window.label(), EVENT, ());
    true
}

#[tauri::command]
pub fn take_launch_shortcuts(
    window: WebviewWindow,
    state: tauri::State<'_, LaunchQueue>,
) -> Vec<LaunchRequest> {
    let Ok(mut queue) = state.0.lock() else {
        return Vec::new();
    };
    let mut result = Vec::new();
    queue.retain(|(label, target)| {
        if label != window.label() {
            return true;
        }
        result.push(target.clone());
        false
    });
    result
}

fn shell_word(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn desktop_exec(value: &str) -> String {
    // Exec quoting runs after desktop-entry string unescaping. Percent signs
    // are field codes even when quoted.
    let mut word = String::from("\"");
    for character in value.chars() {
        match character {
            '\\' => word.push_str("\\\\\\\\"),
            '"' | '$' | '`' => {
                word.push_str("\\\\");
                word.push(character);
            }
            '%' => word.push_str("%%"),
            _ => word.push(character),
        }
    }
    word.push('"');
    word
}

fn contents(executable: &str, name: &str, token: &str, macos: bool) -> String {
    if macos {
        let bundle = Path::new(executable)
            .ancestors()
            .find(|path| path.extension().and_then(|value| value.to_str()) == Some("app"));
        if let Some(bundle) = bundle.and_then(Path::to_str) {
            return format!(
                "#!/bin/sh\nexec /usr/bin/open -n -a {} --args {FLAG} {}\n",
                shell_word(bundle),
                shell_word(token)
            );
        }
        return format!(
            "#!/bin/sh\nexec {} {FLAG} {}\n",
            shell_word(executable),
            shell_word(token)
        );
    }
    let name = name.replace('\\', "\\\\");
    format!(
        "[Desktop Entry]\nType=Application\nName={name}\nExec={} {FLAG} {token}\nTerminal=false\n",
        desktop_exec(executable)
    )
}

#[tauri::command(async)]
pub fn create_launch_shortcut(
    libraries: tauri::State<'_, crate::library_profiles::LibraryProfiles>,
    target: LaunchTarget,
    name: String,
    path: String,
) -> Result<(), AppError> {
    if !valid(&target)
        || name.trim().is_empty()
        || name.len() > 160
        || name.chars().any(char::is_control)
    {
        return Err("Choose a valid launch target and shortcut name".into());
    }
    let path = Path::new(&path);
    let macos = cfg!(target_os = "macos");
    let extension = if macos { "command" } else { "desktop" };
    if !path.is_absolute() || path.extension().and_then(|value| value.to_str()) != Some(extension) {
        return Err(format!("Save the shortcut as an absolute .{extension} file").into());
    }
    let executable = std::env::var_os("APPIMAGE")
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_file())
        .or_else(|| std::env::current_exe().ok())
        .ok_or("Could not locate Ternway")?;
    let executable = executable
        .to_str()
        .filter(|path| !path.chars().any(char::is_control))
        .ok_or("Ternway's executable path cannot be put in a shortcut")?;
    let request = LaunchRequest {
        library_id: libraries.active_id(),
        target,
    };
    let token =
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(&request).map_err(|error| error.to_string())?);
    let content = contents(executable, name.trim(), &token, macos);
    let mut file = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o700)
        .open(path)
        .map_err(|error| format!("Could not create the shortcut: {error}"))?;
    if let Err(error) = file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
    {
        let _ = std::fs::remove_file(path);
        return Err(format!("Could not write the shortcut: {error}").into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_arguments_accept_only_typed_targets() {
        let args = |json: &[u8]| vec!["ternway".into(), FLAG.into(), URL_SAFE_NO_PAD.encode(json)];
        assert_eq!(
            from_args(&args(
                br#"{"kind":"directory","serverId":"host","path":"/path with spaces"}"#
            )),
            Some(LaunchRequest {
                library_id: uuid::Uuid::nil(),
                target: LaunchTarget::Directory {
                    server_id: "host".into(),
                    path: "/path with spaces".into(),
                },
            })
        );
        assert!(from_args(&args(
            br#"{"kind":"directory","serverId":"host","path":"relative"}"#
        ))
        .is_none());
        assert!(from_args(&args(
            br#"{"kind":"host","serverId":"host","command":"unexpected"}"#
        ))
        .is_none());
        let request = LaunchRequest {
            library_id: uuid::Uuid::new_v4(),
            target: LaunchTarget::Host {
                server_id: "host".into(),
            },
        };
        let encoded = serde_json::to_vec(&request).unwrap();
        assert_eq!(from_args(&args(&encoded)), Some(request));
        assert!(desktop_exec("/path with % and $").contains("%%"));
        assert_eq!(shell_word("a'b"), "'a'\\''b'");
    }
}
