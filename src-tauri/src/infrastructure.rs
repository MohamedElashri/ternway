use crate::{
    ssh::{self, quote_shell, SshClient},
    AppError, AppState,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::State;

const OUTPUT_LIMIT: usize = 2 * 1024 * 1024;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Guest {
    vmid: u32,
    #[serde(rename = "type")]
    kind: String,
    name: Option<String>,
    node: String,
    status: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pod {
    name: String,
    phase: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KubernetesInventory {
    contexts: Vec<String>,
    namespaces: Vec<String>,
    context: String,
    namespace: String,
    pods: Vec<Pod>,
    namespace_error: Option<String>,
    pod_error: Option<String>,
}

fn read(client: &mut SshClient, command: &str) -> Result<String, String> {
    let output = client.exec_bounded_with_timeout(command, OUTPUT_LIMIT, COMMAND_TIMEOUT)?;
    if output.exit_code != 0 {
        return Err(ssh::command_error(&output));
    }
    Ok(output.stdout)
}

fn parse_guests(data: &str) -> Result<Vec<Guest>, String> {
    let mut guests: Vec<Guest> = serde_json::from_str(data)
        .map_err(|error| format!("Proxmox returned an invalid guest inventory: {error}"))?;
    guests.retain(|guest| matches!(guest.kind.as_str(), "qemu" | "lxc"));
    guests.sort_by(|left, right| (&left.node, left.vmid).cmp(&(&right.node, right.vmid)));
    Ok(guests)
}

#[tauri::command(async)]
pub fn discover_proxmox(
    state: State<'_, AppState>,
    server_id: String,
    operation_id: Option<String>,
) -> Result<Vec<Guest>, AppError> {
    Ok(ssh::with_client(
        &state.store,
        &server_id,
        operation_id.as_deref(),
        |client, _| {
            let data = read(
                client,
                "pvesh get /cluster/resources --type vm --output-format json",
            )?;
            parse_guests(&data)
        },
    )?)
}

fn inventory_choice(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

fn pod_rows(data: &str) -> Vec<Pod> {
    data.lines()
        .filter_map(|line| {
            let (name, phase) = line.split_once('\t')?;
            inventory_choice(name).then(|| Pod {
                name: name.into(),
                phase: phase.into(),
            })
        })
        .collect()
}

fn kubernetes(
    client: &mut SshClient,
    context: Option<&str>,
    namespace: Option<&str>,
) -> Result<KubernetesInventory, String> {
    let contexts: Vec<_> = read(client, "kubectl config get-contexts -o name")?
        .lines()
        .map(str::trim)
        .filter(|name| inventory_choice(name))
        .map(str::to_owned)
        .collect();
    let context = match context {
        Some(name) => name.to_owned(),
        None => read(client, "kubectl config current-context")
            .ok()
            .filter(|value| contexts.iter().any(|name| name == value.trim()))
            .map(|value| value.trim().to_owned())
            .or_else(|| contexts.first().cloned())
            .ok_or("No Kubernetes contexts are configured on this host")?,
    };
    if !contexts.contains(&context) {
        return Err("Choose a context configured on this host".into());
    }
    let base = format!(
        "kubectl --request-timeout=8s {}",
        quote_shell(&format!("--context={context}"))
    );
    let default_namespace = read(
        client,
        &format!("{base} config view --minify -o 'jsonpath={{.contexts[0].context.namespace}}'"),
    )
    .unwrap_or_default();
    let default_namespace = default_namespace.trim();
    let namespace = namespace.unwrap_or(if default_namespace.is_empty() {
        "default"
    } else {
        default_namespace
    });
    if !inventory_choice(namespace) {
        return Err("Choose a valid namespace".into());
    }
    let (mut namespaces, namespace_error) =
        match read(client, &format!("{base} get namespaces -o name")) {
            Ok(data) => (
                data.lines()
                    .filter_map(|line| line.strip_prefix("namespace/"))
                    .filter(|name| inventory_choice(name))
                    .map(str::to_owned)
                    .collect::<Vec<_>>(),
                None,
            ),
            Err(error) => (Vec::new(), Some(error)),
        };
    if !namespaces.iter().any(|existing| existing == namespace) {
        namespaces.push(namespace.into());
    }
    namespaces.sort();
    namespaces.dedup();
    let (pods, pod_error) = match read(
        client,
        &format!(
            "{base} {} get pods -o {}",
            quote_shell(&format!("--namespace={namespace}")),
            quote_shell(
                r#"jsonpath={range .items[*]}{.metadata.name}{"\t"}{.status.phase}{"\n"}{end}"#
            ),
        ),
    ) {
        Ok(output) => (pod_rows(&output), None),
        Err(error) => (Vec::new(), Some(error)),
    };
    Ok(KubernetesInventory {
        contexts,
        namespaces,
        context,
        namespace: namespace.into(),
        pods,
        namespace_error,
        pod_error,
    })
}

#[tauri::command(async)]
pub fn discover_kubernetes(
    state: State<'_, AppState>,
    server_id: String,
    context: Option<String>,
    namespace: Option<String>,
    operation_id: Option<String>,
) -> Result<KubernetesInventory, AppError> {
    Ok(ssh::with_client(
        &state.store,
        &server_id,
        operation_id.as_deref(),
        |client, _| kubernetes(client, context.as_deref(), namespace.as_deref()),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Run make test-managed-tools with the loopback SSH fixture"]
    fn managed_tools_loopback_infrastructure_discovery() {
        let fixture = crate::ssh_test_fixture::SshFixture::start("features");
        let store = crate::storage::Store::open(
            &fixture.directory.join("db"),
            &fixture.directory.join("vault"),
        )
        .unwrap();
        let profile = store.save_server(&serde_json::from_value(serde_json::json!({
            "name": "Infrastructure", "host": "127.0.0.1", "port": fixture.port, "username": "qa",
        })).unwrap()).unwrap();
        let first = crate::providers::connect(&store, &profile.id, None).unwrap_err();
        let AppError::HostKeyUnknown { fingerprint, .. } = AppError::from(first) else {
            panic!("Expected an isolated SSH host key");
        };
        ssh::accept_host_key(&store, &profile.id, "127.0.0.1", fixture.port, &fingerprint).unwrap();
        store
            .set_ssh_password(&profile.id, " fixture SSH password ", false)
            .unwrap();
        ssh::with_client(&store, &profile.id, None, |client, _| {
            let guests = parse_guests(&read(
                client,
                "pvesh get /cluster/resources --type vm --output-format json",
            )?)?;
            assert_eq!(guests.len(), 2);
            let default = kubernetes(client, None, None)?;
            assert_eq!(default.context, "fixture-context");
            assert_eq!(default.namespace, "qa");
            assert_eq!(default.namespaces, ["other", "qa"]);
            assert_eq!(default.pods[0].name, "worker-qa");
            let second = kubernetes(client, Some("second-context"), Some("other"))?;
            assert_eq!(second.context, "second-context");
            assert_eq!(second.pods[0].phase, "Pending");
            assert!(kubernetes(client, Some("unknown"), None).is_err());
            Ok(())
        })
        .unwrap();
        ssh::disconnect_server(&profile.id).unwrap();
    }

    #[test]
    fn infrastructure_inventory_preserves_guest_types_and_pod_status() {
        let guests = parse_guests(
            r#"[
            {"vmid":11,"type":"lxc","name":"runner","node":"b","status":"running"},
            {"vmid":12,"type":"qemu","name":"build","node":"a","status":"stopped"},
            {"vmid":13,"type":"unexpected","node":"c"}
        ]"#,
        )
        .unwrap();
        assert_eq!(
            guests
                .iter()
                .map(|guest| (guest.vmid, guest.kind.as_str()))
                .collect::<Vec<_>>(),
            [(12, "qemu"), (11, "lxc"),]
        );
        assert!(parse_guests("not json").is_err());
        let pods = pod_rows("backend-42\tRunning\ninvalid\nworker-30\tPending\n");
        assert_eq!(pods.len(), 2);
        assert_eq!(pods[1].phase, "Pending");
    }
}
