use crate::{
    child_process,
    models::{AuthMethod, OpenSshConfig, ServerDraft, ServerProfile},
    storage::Store,
    AppError, AppState,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::IpAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

const STATUS_LIMIT: usize = 8 * 1024 * 1024;
const STATUS_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Status {
    backend_state: String,
    current_tailnet: Option<Tailnet>,
    peer: Option<BTreeMap<String, PeerStatus>>,
}

#[derive(Deserialize)]
struct Tailnet {
    #[serde(default, rename = "MagicDNSEnabled")]
    magic_dns_enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct PeerStatus {
    #[serde(default, rename = "ID")]
    id: String,
    #[serde(default)]
    host_name: String,
    #[serde(default, rename = "DNSName")]
    dns_name: String,
    #[serde(rename = "TailscaleIPs")]
    tailscale_ips: Option<Vec<IpAddr>>,
    #[serde(default, rename = "OS")]
    os: String,
    #[serde(default)]
    online: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailscalePeer {
    id: String,
    name: String,
    host: String,
    addresses: Vec<IpAddr>,
    os: String,
    online: bool,
    saved_as: Option<String>,
    #[serde(skip)]
    dns_name: Option<String>,
}

#[derive(Deserialize)]
pub struct TailscaleSelection {
    id: String,
    host: String,
}

#[derive(Default, Serialize)]
pub struct TailscaleImportResult {
    added: Vec<String>,
    skipped: Vec<String>,
    error: Option<String>,
}

fn program() -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from))
        .map(|dir| dir.join("tailscale"))
        .chain([PathBuf::from(
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        )])
        .find(|path| {
            path.metadata().is_ok_and(|metadata| {
                metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
            })
        })
}

fn inventory() -> Result<Vec<TailscalePeer>, String> {
    let program = program()
        .ok_or("Tailscale CLI was not found. Install Tailscale and sign in to import devices.")?;
    inventory_from(&program)
}

fn inventory_from(program: &Path) -> Result<Vec<TailscalePeer>, String> {
    let mut command = Command::new(program);
    command.args(["status", "--json"]);
    let output = child_process::run(command, None, STATUS_LIMIT, STATUS_TIMEOUT, None)
        .map_err(|error| {
            if error.contains("timed out") {
                "Tailscale did not respond. Check that the local Tailscale client is running and try again."
            } else {
                "Could not read Tailscale status. Check that the local Tailscale client is running and try again."
            }
        })?;
    let parsed = parse_inventory(&output.stdout);
    if output.exit_code != 0 && parsed.is_ok() {
        return Err(
            "Tailscale could not list devices. Check the local Tailscale client and try again."
                .into(),
        );
    }
    parsed
}

fn dns_name(raw: &str) -> Option<String> {
    let name = raw.strip_suffix('.').unwrap_or(raw);
    (name.len() <= 253
        && name.contains('.')
        && name.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        }))
    .then(|| name.to_ascii_lowercase())
}

fn display(value: &str) -> String {
    let value: String = value
        .chars()
        .filter(|ch| !ch.is_control())
        .take(128)
        .collect();
    value.trim().to_owned()
}

fn parse_inventory(data: &str) -> Result<Vec<TailscalePeer>, String> {
    let state: Status = serde_json::from_str(data).map_err(|_| {
        "Could not read the Tailscale device list. Start Tailscale and sign in, then refresh."
            .to_string()
    })?;
    match state.backend_state.as_str() {
        "Running" => {}
        "NeedsLogin" | "NoState" => {
            return Err("Sign in to Tailscale, then refresh the device list.".into())
        }
        "NeedsMachineAuth" => {
            return Err("Authorize this device in Tailscale, then refresh the device list.".into())
        }
        _ => {
            return Err(
                "Connect the local Tailscale client to your tailnet, then refresh the device list."
                    .into(),
            )
        }
    }
    let use_dns = state
        .current_tailnet
        .is_some_and(|tailnet| tailnet.magic_dns_enabled);
    let mut peers: Vec<_> = state
        .peer
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(key, peer)| {
            let addresses = peer.tailscale_ips.unwrap_or_default();
            let address = addresses
                .iter()
                .find(|ip| ip.is_ipv4())
                .or_else(|| addresses.first())?;
            let dns = dns_name(&peer.dns_name);
            let host = dns
                .as_ref()
                .filter(|_| use_dns)
                .cloned()
                .unwrap_or_else(|| address.to_string());
            let name = display(&peer.host_name);
            let name = if name.is_empty() {
                dns.as_deref()
                    .and_then(|name| name.split('.').next())
                    .unwrap_or(&host)
                    .to_owned()
            } else {
                name
            };
            Some(TailscalePeer {
                id: if peer.id.is_empty() { key } else { peer.id },
                name,
                host,
                addresses,
                os: display(&peer.os),
                online: peer.online,
                saved_as: None,
                dns_name: dns,
            })
        })
        .collect();
    peers.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.host.cmp(&right.host))
    });
    let mut seen = HashSet::new();
    peers.retain(|peer| seen.insert(peer.id.clone()));
    Ok(peers)
}

fn normalize_host(value: &str) -> String {
    let host = value.trim().rsplit('@').next().unwrap_or_default();
    let host = host
        .strip_prefix('[')
        .and_then(|host| host.strip_suffix(']'))
        .unwrap_or(host);
    let host = host.strip_suffix('.').unwrap_or(host);
    host.parse::<IpAddr>()
        .map_or_else(|_| host.to_ascii_lowercase(), |addr| addr.to_string())
}

fn saved_hosts(profiles: Vec<ServerProfile>) -> HashMap<String, String> {
    profiles
        .into_iter()
        .map(|server| (normalize_host(&server.host), server.name))
        .collect()
}

fn matching_name<'a>(
    peer: &TailscalePeer,
    saved: &'a HashMap<String, String>,
) -> Option<&'a String> {
    peer_hosts(peer).find_map(|host| saved.get(&host))
}

fn peer_hosts(peer: &TailscalePeer) -> impl Iterator<Item = String> + '_ {
    peer.dns_name
        .iter()
        .cloned()
        .chain(peer.addresses.iter().map(IpAddr::to_string))
}

fn import_peers(
    store: &Store,
    inventory: Vec<TailscalePeer>,
    selections: Vec<TailscaleSelection>,
    username: &str,
    group: Option<&str>,
) -> Result<TailscaleImportResult, String> {
    let username = username.trim();
    if username.len() > 64
        || username.starts_with('-')
        || !username
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'.' | b'_' | b'-'))
    {
        return Err(
            "Use letters, numbers, dots, underscores or hyphens for the SSH username.".into(),
        );
    }
    let group = group
        .map(str::trim)
        .filter(|group| !group.is_empty())
        .map(crate::connection_folders::normalize_path)
        .transpose()?;
    let mut peers: HashMap<_, _> = inventory
        .into_iter()
        .map(|peer| (peer.id.clone(), peer))
        .collect();
    let selected = selections
        .into_iter()
        .map(|selection| {
            peers
                .remove(&selection.id)
                .filter(|peer| peer.host == selection.host)
                .ok_or(
                    "The selected devices changed. Refresh the list and review them again."
                        .to_string(),
                )
        })
        .collect::<Result<Vec<_>, _>>()?;

    let _exclusive = store
        .mutation_lock
        .lock()
        .map_err(|error| error.to_string())?;
    let mut saved = saved_hosts(store.list_servers()?);
    let mut result = TailscaleImportResult::default();
    for peer in selected {
        if matching_name(&peer, &saved).is_some() {
            result.skipped.push(peer.id);
            continue;
        }
        let target = if username.is_empty() {
            peer.host.clone()
        } else {
            format!("{username}@{}", peer.host)
        };
        let draft = ServerDraft {
            id: None,
            name: peer.name.clone(),
            host: target.clone(),
            username: String::new(),
            port: 22,
            auth_method: AuthMethod::OpenSsh,
            open_ssh: Some(OpenSshConfig {
                share_connection: true,
                alias: target,
                config_path: None,
                ..OpenSshConfig::default()
            }),
            identity_id: None,
            password_reference: None,
            key_path: None,
            jump_host_id: None,
            group_name: group.clone(),
            tags: Vec::new(),
            appearance: None,
            notes: String::new(),
            favorite: false,
            password: None,
            key_passphrase: None,
            sudo_password: None,
            folder_inheritance: Default::default(),
        };
        match store.save_server_locked(&draft) {
            Ok(_) => {
                saved.extend(peer_hosts(&peer).map(|host| (host, peer.name.clone())));
                result.added.push(peer.id);
            }
            Err(error) => {
                result.error = Some(error);
                break;
            }
        }
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn list_tailscale_peers(state: State<'_, AppState>) -> Result<Vec<TailscalePeer>, AppError> {
    let mut peers = inventory()?;
    let saved = saved_hosts(state.store.list_servers()?);
    for peer in &mut peers {
        peer.saved_as = matching_name(peer, &saved).cloned();
    }
    Ok(peers)
}

#[tauri::command(async)]
pub fn import_tailscale_peers(
    app: AppHandle,
    state: State<'_, AppState>,
    selections: Vec<TailscaleSelection>,
    username: String,
    group: Option<String>,
) -> Result<TailscaleImportResult, AppError> {
    let result = import_peers(
        &state.store,
        inventory()?,
        selections,
        &username,
        group.as_deref(),
    )?;
    if !result.added.is_empty() {
        let _ = app.emit("library-changed", ());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn devices(magic_dns: bool) -> Vec<TailscalePeer> {
        parse_inventory(
            &json!({
                "BackendState": "Running",
                "CurrentTailnet": { "MagicDNSEnabled": magic_dns },
                "Self": { "ID": "self", "TailscaleIPs": ["100.64.0.1"] },
                "Peer": {
                    "nodekey:a": {
                        "ID": "a", "HostName": "Zeta", "DNSName": "Zeta.test.ts.net.",
                        "TailscaleIPs": ["fd7a:115c:a1e0::12", "100.64.0.12"], "OS":"linux", "Online": true
                    },
                    "nodekey:b": {
                        "ID": "b", "HostName": "\u{1}   \u{1}", "DNSName": "-invalid.test.ts.net.",
                        "TailscaleIPs": ["fd7a:115c:a1e0::13"], "OS": "windows"
                    },
                    "nodekey:c": { "ID": "c", "HostName": "No addresses", "TailscaleIPs": null }
                },
            })
            .to_string(),
        )
        .unwrap()
    }

    fn selections(peers: &[TailscalePeer]) -> Vec<TailscaleSelection> {
        peers
            .iter()
            .map(|peer| TailscaleSelection {
                id: peer.id.clone(),
                host: peer.host.clone(),
            })
            .collect()
    }

    #[test]
    fn inventory_prefers_magic_dns_and_handles_missing_addresses_and_ipv6() {
        let peers = devices(true);
        assert_eq!(peers.len(), 2);
        assert_eq!(peers[0].host, "fd7a:115c:a1e0::13");
        assert_eq!(peers[0].name, peers[0].host);
        assert!(!peers[0].online);
        assert_eq!(peers[1].host, "zeta.test.ts.net");
        assert_eq!(peers[1].os, "linux");
        assert!(peers[1].online);
        assert_eq!(devices(false)[1].host, "100.64.0.12");
    }

    #[test]
    fn state_distinguishes_an_empty_tailnet_from_a_disconnected_client() {
        assert!(parse_inventory(r#"{"BackendState":"Running","Peer":null}"#)
            .unwrap()
            .is_empty());
        assert!(parse_inventory(r#"{"BackendState":"NeedsLogin"}"#)
            .err()
            .unwrap()
            .contains("Sign in"));
        assert!(parse_inventory(r#"{"BackendState":"Stopped"}"#)
            .err()
            .unwrap()
            .contains("Connect"));
    }

    #[test]
    fn matching_accepts_an_existing_openssh_destination_or_ip() {
        let peers = devices(true);
        let saved = HashMap::from([
            (normalize_host("qa@ZETA.test.ts.net."), "Zeta".to_owned()),
            (
                normalize_host("qa@[fd7a:115c:a1e0:0:0:0:0:13]"),
                "IPv6".to_owned(),
            ),
        ]);
        assert_eq!(matching_name(&peers[0], &saved), saved.get(&peers[0].host));
        assert_eq!(matching_name(&peers[1], &saved), saved.get(&peers[1].host));
    }

    #[test]
    fn import_rechecks_the_preview_and_keeps_existing_profiles_intact() {
        let dir = std::env::temp_dir().join(format!("ternway-tailscale-{}", uuid::Uuid::new_v4()));
        let store = Store::open(&dir.join("state.sqlite"), &dir.join("vault")).unwrap();
        let result = import_peers(
            &store,
            devices(true),
            selections(&devices(false)),
            "qa",
            None,
        );
        assert_eq!(
            result.err().as_deref(),
            Some("The selected devices changed. Refresh the list and review them again.")
        );
        assert!(store.list_servers().unwrap().is_empty());

        let result = import_peers(
            &store,
            devices(false),
            selections(&devices(false)),
            "qa",
            Some(" Home lab / Tailscale "),
        )
        .unwrap();
        assert_eq!(result.added, ["b", "a"]);
        assert!(result.error.is_none());
        let saved = store
            .list_servers()
            .unwrap()
            .into_iter()
            .find(|server| server.host == "qa@100.64.0.12")
            .unwrap();
        assert_eq!(saved.auth_method, AuthMethod::OpenSsh);
        assert_eq!(saved.group_name.as_deref(), Some("Home lab/Tailscale"));
        let target = saved.open_ssh.unwrap();
        assert_eq!(target.alias, "qa@100.64.0.12");
        assert!(target.config_path.is_none());

        store.rename_server(&saved.id, "Existing name").unwrap();
        let repeated = import_peers(
            &store,
            devices(true),
            selections(&devices(true)),
            "other",
            Some("Other"),
        )
        .unwrap();
        assert!(repeated.added.is_empty());
        assert_eq!(repeated.skipped, ["b", "a"]);
        assert_eq!(store.list_servers().unwrap().len(), 2);
        let unchanged = store.get_server(&saved.id).unwrap();
        assert_eq!(unchanged.name, "Existing name");
        assert_eq!(unchanged.host, "qa@100.64.0.12");
        assert_eq!(unchanged.group_name.as_deref(), Some("Home lab/Tailscale"));
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod live_tests {
    use super::*;
    use serde_json::json;
    use std::{fs, thread, time::Instant};

    struct Library(PathBuf);

    impl Library {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("ternway-tailnet-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn store(&self) -> Store {
            Store::open(&self.0.join("library.sqlite"), &self.0.join("vault")).unwrap()
        }
    }

    impl Drop for Library {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn select(peers: &[TailscalePeer]) -> Vec<TailscaleSelection> {
        peers
            .iter()
            .map(|peer| TailscaleSelection {
                id: peer.id.clone(),
                host: peer.host.clone(),
            })
            .collect()
    }

    #[test]
    fn large_cli_inventory_deduplicates_concurrent_imports() {
        const DEVICES: usize = 512;
        const IMPORTERS: usize = 4;
        let library = Library::new();
        let executable = library.0.join("tailscale");
        fs::write(
            &executable,
            "#!/bin/sh\n[ \"$#\" = 2 ] && [ \"$1\" = status ] && [ \"$2\" = --json ] || exit 2\nexec /bin/cat \"$0.json\"\n",
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let peers: BTreeMap<_, _> = (0..DEVICES)
            .map(|index| {
                (
                    format!("nodekey:{index}"),
                    json!({
                        "ID": format!("peer-{index}"),
                        "HostName": format!("QA {index:04}"),
                        "DNSName": format!("host-{index}.example.invalid."),
                        "TailscaleIPs": [format!("100.64.{}.{}", index / 256, index % 256)],
                        "Online": index % 2 == 0,
                        "OS": "linux"
                    }),
                )
            })
            .collect();
        fs::write(
            executable.with_extension("json"),
            json!({
                "BackendState": "Running",
                "CurrentTailnet": { "MagicDNSEnabled": true },
                "Peer": peers
            })
            .to_string(),
        )
        .unwrap();

        let start = Instant::now();
        let preview = inventory_from(&executable).unwrap();
        let discovery_elapsed = start.elapsed();
        assert_eq!(preview.len(), DEVICES);
        assert!(preview[0].host.ends_with(".example.invalid"));
        let store = library.store();
        let import_start = Instant::now();
        let counts = thread::scope(|scope| {
            let workers: Vec<_> = (0..IMPORTERS)
                .map(|_| {
                    scope.spawn(|| {
                        let outcome = import_peers(
                            &store,
                            inventory_from(&executable).unwrap(),
                            select(&preview),
                            "qa",
                            Some("QA / Devices"),
                        )
                        .unwrap();
                        assert!(outcome.error.is_none());
                        assert_eq!(outcome.added.len() + outcome.skipped.len(), DEVICES);
                        outcome.added.len()
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(counts.iter().sum::<usize>(), DEVICES);
        let saved = store.list_servers().unwrap();
        assert_eq!(saved.len(), DEVICES);
        assert!(saved
            .iter()
            .all(|server| server.group_name.as_deref() == Some("QA/Devices")));
        eprintln!(
            "{DEVICES} CLI peers in {discovery_elapsed:?}; {IMPORTERS} concurrent imports in {:?}",
            import_start.elapsed()
        );

        fs::write(
            executable.with_extension("json"),
            r#"{"BackendState":"NeedsLogin","Peer":null}"#,
        )
        .unwrap();
        assert!(inventory_from(&executable)
            .err()
            .unwrap()
            .contains("Sign in"));
        assert_eq!(store.list_servers().unwrap().len(), DEVICES);
    }

    #[test]
    #[ignore = "Requires a signed-in local Tailscale client with at least one peer"]
    fn signed_in_tailscale_imports_into_disposable_library() {
        let peers = inventory().expect("Read the signed-in client's peer inventory");
        assert!(!peers.is_empty(), "Expected an available peer");
        let preview = select(&peers[..1]);
        let library = Library::new();
        let store = library.store();
        let result = import_peers(
            &store,
            inventory().unwrap(),
            preview,
            "",
            Some("Disposable QA"),
        )
        .unwrap();
        assert!(result.error.is_none());
        assert_eq!(result.added.len(), 1);
        assert_eq!(store.list_servers().unwrap().len(), 1);
        eprintln!("Live Tailscale CLI preview and one disposable import passed");
    }
}
