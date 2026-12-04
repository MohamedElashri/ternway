use crate::{ssh, AppError, AppState};
use serde::Serialize;
use std::path::PathBuf;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TmuxSession {
    id: String,
    name: String,
    windows: u32,
    attached: bool,
}

#[tauri::command(async)]
pub(crate) fn list_tmux_sessions(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<TmuxSession>, AppError> {
    let sessions = ssh::with_client(
        &state.store,
        &server_id,
        operation_id.as_deref(),
        |client, _| {
            let output = client.exec_bounded(
            "LC_ALL=C tmux list-sessions -F '#{session_id}	#{session_windows}	#{session_attached}	#{session_name}'",
            64 * 1024,
        )?;
            if output.exit_code != 0 {
                let error = output.stderr.trim();
                if error.contains("no server running")
                    || (error.contains("error connecting to")
                        && error.contains("No such file or directory"))
                {
                    return Ok(Vec::new());
                }
                return Err(ssh::command_error(&output));
            }
            Ok(output
                .stdout
                .lines()
                .filter_map(|line| {
                    let mut columns = line.splitn(4, '\t');
                    let id = columns.next()?;
                    if !id.strip_prefix('$').is_some_and(|value| {
                        !value.is_empty() && value.bytes().all(|c| c.is_ascii_digit())
                    }) {
                        return None;
                    }
                    let windows = columns.next()?.parse().ok()?;
                    let attached = columns.next()?.parse::<u32>().ok()? != 0;
                    let name = columns.next()?.to_owned();
                    if name.is_empty() || name.len() > 256 || name.chars().any(char::is_control) { return None; }
                    Some(TmuxSession {
                        id: id.into(),
                        name,
                        windows,
                        attached,
                    })
                })
                .collect())
        },
    )?;
    Ok(sessions)
}

fn client_binary(name: &str) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let path = crate::appimage::host_var("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(
            [
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/opt/local/bin",
                "/usr/bin",
            ]
            .into_iter()
            .map(PathBuf::from),
        )
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(name))
        .find(|path| {
            path.metadata().is_ok_and(|metadata| {
                metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
            })
        })
}

fn valid_et_component(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

#[tauri::command(async)]
pub(crate) fn eternal_terminal_command(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<String, AppError> {
    let profile = state.store.get_server(&server_id)?;
    let binary = client_binary("et").ok_or(
        "Install the Eternal Terminal client (et) on this device to open this session.".to_string(),
    )?;
    let mut args = vec![
        ssh::quote_shell(&binary.to_string_lossy()),
        "--port".into(),
        "2022".into(),
    ];
    let mut ssh_option =
        |value: &str| args.push(ssh::quote_shell(&format!("--ssh-option={value}")));
    let destination;
    if let Some(reference) = &profile.open_ssh {
        if reference.config_path.is_some() {
            return Err("Eternal Terminal uses the system SSH config. Add this alias to ~/.ssh/config to use it with ET.".to_string().into());
        }
        if !valid_et_component(&reference.alias) {
            return Err("Eternal Terminal needs an SSH alias with letters, digits, dots, underscores or hyphens.".to_string().into());
        }
        if let Some(path) = &reference.identity_path {
            ssh_option(&format!("IdentityFile=\"{path}\""));
        }
        if let Some(path) = &reference.certificate_path {
            ssh_option(&format!("CertificateFile=\"{path}\""));
        }
        if let Some(forward) = reference.forward_agent {
            ssh_option(if forward {
                "ForwardAgent=yes"
            } else {
                "ForwardAgent=no"
            });
        }
        destination = reference.alias.clone();
    } else {
        if profile.jump_host_id.is_some() {
            return Err("Use an OpenSSH alias configured for this host before opening it in Eternal Terminal.".to_string().into());
        }
        if !valid_et_component(&profile.username) || !valid_et_component(&profile.host) {
            return Err("Use an OpenSSH alias for this hostname or username before opening it in Eternal Terminal.".to_string().into());
        }
        ssh_option(&format!("Port={}", profile.port));
        if let Some(key) = &profile.key_path {
            let path = crate::openssh::key_path(key)?;
            ssh_option(&format!("IdentityFile=\"{path}\""));
            ssh_option("IdentitiesOnly=yes");
        }
        if let Some(id) = &profile.identity_id {
            let identity = state.store.resolve_identity(id)?;
            let path = crate::identities::agent_socket(&identity.reference)?;
            let path = path
                .to_str()
                .filter(|value| {
                    !value.chars().any(|character| {
                        character.is_control() || matches!(character, '"' | '\\' | '$' | '%')
                    })
                })
                .ok_or("Eternal Terminal could not use this SSH agent socket".to_string())?;
            ssh_option(&format!("IdentityAgent=\"{path}\""));
        }
        destination = format!("{}@{}", profile.username, profile.host);
    }
    args.push(ssh::quote_shell(&destination));
    Ok(args.join(" "))
}
