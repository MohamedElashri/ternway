use crate::{
    models::{CommandResult, SavedCommand},
    ssh::{bounded_output, quote_shell, with_client},
    storage::Store,
};

pub(crate) const MAX_PARAMETERS: usize = 12;
const MAX_PATHS: usize = 64;
const MAX_ARGUMENT_BYTES: usize = 64 * 1024;

pub(crate) fn parameters(names: &[String]) -> Result<Vec<String>, String> {
    let names = names
        .iter()
        .map(|name| name.trim().to_owned())
        .collect::<Vec<_>>();
    if names.len() > MAX_PARAMETERS
        || names.iter().enumerate().any(|(index, name)| {
            name.is_empty()
                || name.chars().count() > 60
                || name.chars().any(char::is_control)
                || names[..index]
                    .iter()
                    .any(|other| other.eq_ignore_ascii_case(name))
        })
    {
        return Err(
            "Use up to 12 unique parameter labels of 1–60 characters, one per line.".into(),
        );
    }
    Ok(names)
}

fn invocation(
    command: &SavedCommand,
    values: &[String],
    paths: &[String],
) -> Result<String, String> {
    if values.len() != command.parameters.len() {
        return Err("Supply a value for each script parameter.".into());
    }
    if (!command.accepts_paths && !paths.is_empty()) || (command.accepts_paths && paths.is_empty())
    {
        return Err("Choose a script that accepts the selected remote paths.".into());
    }
    if paths.len() > MAX_PATHS
        || paths
            .iter()
            .any(|path| !path.starts_with('/') || path.len() > 4096)
    {
        return Err("Select up to 64 absolute remote paths.".into());
    }
    let mut launch = String::from("sh -s --");
    for argument in values.iter().chain(paths) {
        if argument.contains('\0') || argument.len() > 4096 {
            return Err(
                "Script arguments must be at most 4096 bytes with no NUL characters.".into(),
            );
        }
        launch.push(' ');
        launch.push_str(&quote_shell(argument));
        if launch.len() > MAX_ARGUMENT_BYTES {
            return Err("Combined script arguments exceed 64 KiB.".into());
        }
    }
    Ok(launch)
}

pub(crate) fn run(
    store: &Store,
    server_id: &str,
    command_id: &str,
    values: &[String],
    paths: &[String],
    expected_command: Option<&str>,
    operation_id: Option<&str>,
) -> Result<CommandResult, String> {
    let script = store
        .list_saved_commands(Some(server_id))?
        .into_iter()
        .find(|script| script.id == command_id)
        .ok_or("That saved script is no longer available for this host.")?;
    if expected_command.is_some_and(|expected| expected != script.command) {
        return Err("This snippet changed. Refresh Snippets and review it before running.".into());
    }
    let launch = invocation(&script, values, paths)?;
    with_client(store, server_id, operation_id, |client, profile| {
        let output = client.exec_with_input(&launch, Some(script.command.as_bytes()))?;
        Ok(CommandResult {
            server_id: profile.id.clone(),
            server_name: profile.name.clone(),
            stdout: bounded_output(output.stdout),
            stderr: bounded_output(output.stderr),
            exit_code: output.exit_code,
            error: None,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn supplies_parameters_and_paths_as_individual_shell_arguments() {
        let script = SavedCommand {
            id: "script".into(),
            server_id: None,
            name: "Compare".into(),
            command: "printf '%s\n' \"$@\"".into(),
            parameters: vec!["Comment".into()],
            accepts_paths: true,
        };
        let value = "$(printf unexpected); 'text'".to_string();
        let paths = ["/space and 'quote'".to_string(), "/another".to_string()];
        let launch = invocation(&script, std::slice::from_ref(&value), &paths).unwrap();
        let mut process = std::process::Command::new("sh")
            .args(["-c", &launch])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        use std::io::Write;
        process
            .stdin
            .take()
            .unwrap()
            .write_all(script.command.as_bytes())
            .unwrap();
        let output = process.wait_with_output().unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8_lossy(&output.stdout),
            format!("{value}\n{}\n{}\n", paths[0], paths[1])
        );
        assert!(invocation(&script, &[], &paths).is_err());
        assert!(invocation(&script, &[value], &["relative".to_string()]).is_err());
    }
}
