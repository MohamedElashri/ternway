use crate::{models::TunnelConfig, ssh, storage::Store, tunnels, AppError, AppState};
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use tauri::{AppHandle, Manager, State, Url};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

const COLUMNS: &str = "id, server_id, name, target_host, target_port, scheme, path";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceShortcut {
    id: String,
    server_id: String,
    name: String,
    target_host: String,
    target_port: u16,
    scheme: String,
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceShortcutInput {
    id: Option<String>,
    server_id: String,
    name: String,
    target_host: String,
    target_port: u16,
    scheme: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceEntry {
    #[serde(flatten)]
    shortcut: ServiceShortcut,
    running: bool,
    error: Option<String>,
}

fn read_row(row: &Row<'_>) -> rusqlite::Result<ServiceShortcut> {
    Ok(ServiceShortcut {
        id: row.get(0)?,
        server_id: row.get(1)?,
        name: row.get(2)?,
        target_host: row.get(3)?,
        target_port: row.get(4)?,
        scheme: row.get(5)?,
        path: row.get(6)?,
    })
}

pub(crate) fn validate(
    id: &str,
    name: &str,
    target_host: &str,
    target_port: u16,
    scheme: &str,
    path: &str,
) -> Result<(), String> {
    if Uuid::parse_str(id).is_err() {
        return Err("Invalid service shortcut ID".into());
    }
    if name.trim().is_empty() || name.len() > 160 || name.chars().any(char::is_control) {
        return Err("Enter a service name of up to 160 bytes".into());
    }
    if target_host.parse::<IpAddr>().is_err()
        && (target_host.is_empty()
            || target_host.len() > 253
            || !target_host
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_')))
    {
        return Err("Enter a valid service host name or IP address".into());
    }
    if target_port == 0 {
        return Err("Enter a service port between 1 and 65535".into());
    }
    if !matches!(scheme, "http" | "https" | "rdp" | "vnc") {
        return Err("Choose HTTP, HTTPS, RDP or VNC".into());
    }
    if matches!(scheme, "rdp" | "vnc") && path != "/" {
        return Err("Desktop connections do not use a browser path".into());
    }
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.len() > 2048
        || path.contains('\\')
        || path.chars().any(char::is_control)
    {
        return Err("Enter a browser path beginning with a single /".into());
    }
    Ok(())
}

impl ServiceShortcut {
    fn validate(&self) -> Result<(), String> {
        validate(
            &self.id,
            &self.name,
            &self.target_host,
            self.target_port,
            &self.scheme,
            &self.path,
        )
    }

    fn runtime_id(&self) -> String {
        format!("browser-service:{}", self.id)
    }

    fn tunnel(&self) -> TunnelConfig {
        TunnelConfig {
            id: self.runtime_id(),
            server_id: self.server_id.clone(),
            name: self.name.clone(),
            kind: "local".into(),
            bind_host: "127.0.0.1".into(),
            bind_port: 0,
            target_host: self.target_host.clone(),
            target_port: self.target_port,
        }
    }

    fn browser_url(&self, port: u16) -> Result<String, String> {
        Url::parse(&format!("{}://127.0.0.1:{port}{}", self.scheme, self.path))
            .map(|url| url.to_string())
            .map_err(|error| format!("Could not open the service URL: {error}"))
    }
}

fn lookup(store: &Store, id: &str, server_id: &str) -> Result<ServiceShortcut, String> {
    store
        .connection
        .lock()
        .map_err(|error| error.to_string())?
        .query_row(
            &format!("SELECT {COLUMNS} FROM service_shortcuts WHERE id = ?1 AND server_id = ?2"),
            params![id, server_id],
            read_row,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "That service shortcut no longer exists".into())
}

fn list(store: &Store, server_id: &str) -> Result<Vec<ServiceShortcut>, String> {
    let db = store.connection.lock().map_err(|error| error.to_string())?;
    let mut statement = db.prepare(&format!("SELECT {COLUMNS} FROM service_shortcuts WHERE server_id = ?1 ORDER BY name COLLATE NOCASE, id"))
        .map_err(|error| error.to_string())?;
    let records = statement
        .query_map([server_id], read_row)
        .map_err(|error| error.to_string())?;
    records
        .collect::<rusqlite::Result<_>>()
        .map_err(|error| error.to_string())
}

fn save(store: &Store, input: ServiceShortcutInput) -> Result<ServiceShortcut, String> {
    let _mutation = store
        .mutation_lock
        .lock()
        .map_err(|error| error.to_string())?;
    store.get_server(&input.server_id)?;
    let previous = input
        .id
        .as_deref()
        .map(|id| lookup(store, id, &input.server_id))
        .transpose()?;
    let target_host = input.target_host.trim();
    let shortcut = ServiceShortcut {
        id: input.id.unwrap_or_else(|| Uuid::new_v4().to_string()),
        server_id: input.server_id,
        name: input.name.trim().into(),
        target_host: target_host
            .strip_prefix('[')
            .and_then(|host| host.strip_suffix(']'))
            .unwrap_or(target_host)
            .into(),
        target_port: input.target_port,
        scheme: input.scheme,
        path: input.path.trim().into(),
    };
    shortcut.validate()?;
    if let Some(previous) = previous {
        if previous.target_host != shortcut.target_host
            || previous.target_port != shortcut.target_port
        {
            tunnels::stop(&shortcut.runtime_id())?;
        }
    }
    store
        .connection
        .lock()
        .map_err(|error| error.to_string())?
        .execute(
            "INSERT INTO service_shortcuts(id,server_id,name,target_host,target_port,scheme,path)
         VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name,target_host=excluded.target_host,
             target_port=excluded.target_port,scheme=excluded.scheme,path=excluded.path",
            params![
                shortcut.id,
                shortcut.server_id,
                shortcut.name,
                shortcut.target_host,
                shortcut.target_port,
                shortcut.scheme,
                shortcut.path
            ],
        )
        .map_err(|error| format!("Could not save service shortcut: {error}"))?;
    Ok(shortcut)
}

#[tauri::command(async)]
pub fn get_service_shortcuts(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<Vec<ServiceEntry>, AppError> {
    let shortcuts = list(&state.store, &server_id)?;
    let ids = shortcuts
        .iter()
        .map(ServiceShortcut::runtime_id)
        .collect::<Vec<_>>();
    let mut statuses = tunnels::statuses(&ids).into_iter();
    Ok(shortcuts
        .into_iter()
        .map(|shortcut| {
            let status = statuses.next();
            ServiceEntry {
                shortcut,
                running: status.as_ref().is_some_and(|status| status.running),
                error: status.and_then(|status| status.error),
            }
        })
        .collect())
}

#[tauri::command(async)]
pub fn save_service_shortcut(
    state: State<'_, AppState>,
    input: ServiceShortcutInput,
) -> Result<ServiceShortcut, AppError> {
    Ok(save(&state.store, input)?)
}

#[tauri::command(async)]
pub fn open_service_shortcut(
    state: State<'_, AppState>,
    server_id: String,
    id: String,
    operation_id: Option<String>,
) -> Result<String, AppError> {
    Ok(open(
        &state.store,
        &server_id,
        &id,
        operation_id.as_deref(),
    )?)
}

fn open(
    store: &Store,
    server_id: &str,
    id: &str,
    operation_id: Option<&str>,
) -> Result<String, String> {
    let shortcut = lookup(store, id, server_id)?;
    if !matches!(shortcut.scheme.as_str(), "http" | "https") {
        return Err("Open this shortcut with a desktop client".into());
    }
    shortcut.browser_url(open_tunnel(store, &shortcut, operation_id)?)
}

fn open_tunnel(
    store: &Store,
    shortcut: &ServiceShortcut,
    operation_id: Option<&str>,
) -> Result<u16, String> {
    shortcut.validate()?;
    let server_id = &shortcut.server_id;
    ssh::with_client(store, server_id, operation_id, |client, profile| {
        let _mutation = store
            .mutation_lock
            .lock()
            .map_err(|error| error.to_string())?;
        if &lookup(store, &shortcut.id, server_id)? != shortcut
            || ssh::profile_key(&store.get_server(server_id)?) != ssh::profile_key(profile)
        {
            return Err(
                "The connection or service shortcut changed while opening it. Try again.".into(),
            );
        }
        tunnels::start_service(store.clone(), shortcut.tunnel(), || {
            client.check_cancelled()
        })
    })
}

#[tauri::command(async)]
pub fn open_desktop_shortcut(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    id: String,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    let shortcut = lookup(&state.store, &id, &server_id)?;
    if !matches!(shortcut.scheme.as_str(), "rdp" | "vnc") {
        return Err("Choose a saved RDP or VNC shortcut".into());
    }
    let runtime_id = shortcut.runtime_id();
    let was_running = tunnels::statuses(std::slice::from_ref(&runtime_id))
        .first()
        .is_some_and(|status| status.running);
    let port = open_tunnel(&state.store, &shortcut, operation_id.as_deref())?;
    if let Err(error) = launch_desktop_client(&app, &shortcut, port) {
        if !was_running {
            let _ = tunnels::stop(&runtime_id);
        }
        return Err(error.into());
    }
    Ok(())
}

fn client_profile(scheme: &str, port: u16, remmina: bool) -> (String, &'static str) {
    if remmina {
        return (
            format!(
                "[remmina]\nname=Ternway\nprotocol={}\nserver=127.0.0.1:{port}\n",
                scheme.to_uppercase()
            ),
            "remmina",
        );
    }
    (
        format!("full address:s:127.0.0.1:{port}\r\nprompt for credentials:i:1\r\n"),
        "rdp",
    )
}

fn launch_desktop_client(
    app: &AppHandle,
    shortcut: &ServiceShortcut,
    port: u16,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if shortcut.scheme == "vnc" {
        return app
            .opener()
            .open_url(format!("vnc://127.0.0.1:{port}"), None::<&str>)
            .map_err(|error| format!("Could not open Screen Sharing: {error}"));
    }

    let remmina = cfg!(target_os = "linux");
    let (content, extension) = client_profile(&shortcut.scheme, port, remmina);
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("desktop-clients");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join(format!("{}.{extension}", shortcut.id));
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&path)
        .and_then(|mut file| file.write_all(content.as_bytes()))
        .map_err(|error| format!("Could not write desktop connection: {error}"))?;
    if remmina {
        let mut command = std::process::Command::new("remmina");
        crate::appimage::apply_std(&mut command);
        let mut child = command.arg("-c").arg(path).spawn().map_err(|error| {
            format!(
                "Could not launch Remmina. Install Remmina and its {} plugin. {error}",
                shortcut.scheme.to_uppercase()
            )
        })?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        return Ok(());
    }
    app.opener().open_path(path.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("Could not open the RDP profile. Install Windows App or associate an RDP client. {error}"))
}

#[tauri::command(async)]
pub fn stop_service_shortcut(
    state: State<'_, AppState>,
    server_id: String,
    id: String,
) -> Result<(), AppError> {
    let _mutation = state
        .store
        .mutation_lock
        .lock()
        .map_err(|error| error.to_string())?;
    Ok(tunnels::stop(
        &lookup(&state.store, &id, &server_id)?.runtime_id(),
    )?)
}

#[tauri::command(async)]
pub fn delete_service_shortcut(
    state: State<'_, AppState>,
    server_id: String,
    id: String,
) -> Result<(), AppError> {
    let _mutation = state
        .store
        .mutation_lock
        .lock()
        .map_err(|error| error.to_string())?;
    tunnels::stop(&lookup(&state.store, &id, &server_id)?.runtime_id())?;
    state
        .store
        .connection
        .lock()
        .map_err(|error| error.to_string())?
        .execute(
            "DELETE FROM service_shortcuts WHERE id = ?1 AND server_id = ?2",
            params![id, server_id],
        )
        .map_err(|error| format!("Could not delete service shortcut: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{library_backup::preview_library_backup, models::ServerDraft};
    use std::{net::TcpListener, path::PathBuf};

    fn fixture() -> (PathBuf, Store, String) {
        let directory = std::env::temp_dir().join(format!("ternway-service-{}", Uuid::new_v4()));
        let store = Store::open(&directory.join("library.db"), &directory.join("vault")).unwrap();
        let draft: ServerDraft = serde_json::from_value(serde_json::json!({
            "name": "Fixture", "host": "localhost", "username": "fixture", "port": 22
        }))
        .unwrap();
        let id = store.save_server(&draft).unwrap().id;
        (directory, store, id)
    }

    fn input(server_id: &str) -> ServiceShortcutInput {
        ServiceShortcutInput {
            id: None,
            server_id: server_id.into(),
            name: "  Metrics  ".into(),
            target_host: "[::1]".into(),
            target_port: 3000,
            scheme: "https".into(),
            path: "/dashboard?refresh=10#panels".into(),
        }
    }

    #[test]
    fn shortcut_persistence_is_per_server_and_roundtrips_with_library_backup() {
        let (directory, store, server_id) = fixture();
        let saved = save(&store, input(&server_id)).unwrap();
        assert_eq!(saved.name, "Metrics");
        assert_eq!(saved.target_host, "::1");
        assert!(lookup(&store, &saved.id, "another-host").is_err());
        assert_eq!(
            store.tunnel_ids(Some(&server_id)).unwrap(),
            vec![saved.runtime_id()]
        );
        let path = directory.join("backup.json");
        store.export_backup(&path, false).unwrap();
        let preview = preview_library_backup(path.to_string_lossy().into_owned()).unwrap();

        drop(store);
        let store = Store::open(&directory.join("library.db"), &directory.join("vault")).unwrap();
        assert_eq!(list(&store, &server_id).unwrap(), vec![saved.clone()]);
        store.delete_server(&server_id).unwrap();
        assert!(list(&store, &server_id).unwrap().is_empty());
        store
            .restore_backup(
                &path,
                preview["checksum"].as_str().unwrap(),
                &directory.join("recovery.json"),
            )
            .unwrap();
        assert_eq!(lookup(&store, &saved.id, &server_id).unwrap(), saved);
        drop(store);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn shortcut_url_uses_loopback_and_rejects_other_schemes_and_authority_paths() {
        let (directory, store, server_id) = fixture();
        let saved = save(&store, input(&server_id)).unwrap();
        assert_eq!(
            saved.browser_url(52002).unwrap(),
            "https://127.0.0.1:52002/dashboard?refresh=10#panels"
        );
        for path in ["//example.com", "/\\example.com", "/bad\npath", "relative"] {
            let mut invalid = input(&server_id);
            invalid.path = path.into();
            assert!(save(&store, invalid).is_err());
        }
        let mut invalid = input(&server_id);
        invalid.scheme = "file".into();
        assert!(save(&store, invalid).is_err());
        drop(store);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn upgrading_the_web_shortcut_table_keeps_saved_entries() {
        let (directory, store, server_id) = fixture();
        let original = save(&store, input(&server_id)).unwrap();
        {
            let db = store.connection.lock().unwrap();
            db.execute_batch(
                "CREATE TABLE old_service_shortcuts (
                    id TEXT PRIMARY KEY NOT NULL,
                    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
                    name TEXT NOT NULL, target_host TEXT NOT NULL, target_port INTEGER NOT NULL,
                    scheme TEXT NOT NULL CHECK(scheme IN ('http','https')), path TEXT NOT NULL
                 );
                 INSERT INTO old_service_shortcuts SELECT * FROM service_shortcuts;
                 DROP TABLE service_shortcuts;
                 ALTER TABLE old_service_shortcuts RENAME TO service_shortcuts;",
            )
            .unwrap();
        }
        drop(store);
        let reopened =
            Store::open(&directory.join("library.db"), &directory.join("vault")).unwrap();
        assert_eq!(list(&reopened, &server_id).unwrap(), [original]);
        let mut vnc = input(&server_id);
        vnc.scheme = "vnc".into();
        vnc.path = "/".into();
        assert!(save(&reopened, vnc).is_ok());
        drop(reopened);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn desktop_shortcuts_share_port_validation_and_use_loopback_client_profiles() {
        let (directory, store, server_id) = fixture();
        for (scheme, port, protocol) in [("rdp", 3389, "RDP"), ("vnc", 5900, "VNC")] {
            let mut draft = input(&server_id);
            draft.scheme = scheme.into();
            draft.path = "/".into();
            draft.target_port = port;
            let shortcut = save(&store, draft).unwrap();
            assert!(open(&store, &server_id, &shortcut.id, None)
                .unwrap_err()
                .contains("desktop client"));
            let (profile, extension) = client_profile(scheme, 54321, true);
            assert_eq!(extension, "remmina");
            assert!(profile.contains(&format!("protocol={protocol}\nserver=127.0.0.1:54321\n")));
        }
        let (rdp, extension) = client_profile("rdp", 54321, false);
        assert_eq!(extension, "rdp");
        assert!(rdp.contains("full address:s:127.0.0.1:54321\r\n"));
        assert_eq!(list(&store, &server_id).unwrap().len(), 2);
        drop(store);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn service_tunnel_is_ready_and_reuses_its_loopback_listener() {
        let (directory, store, server_id) = fixture();
        let saved = save(&store, input(&server_id)).unwrap();
        let port = tunnels::start_service(store.clone(), saved.tunnel(), || Ok(())).unwrap();
        let reused = tunnels::start_service(store.clone(), saved.tunnel(), || Ok(())).unwrap();
        assert_eq!(port, reused);
        let error = TcpListener::bind(("127.0.0.1", port)).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
        tunnels::stop(&saved.runtime_id()).unwrap();
        assert!(TcpListener::bind(("127.0.0.1", port)).is_ok());
        drop(store);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    #[ignore = "Requires TERNWAY_SSH_TEST_PYTHON and an isolated TERNWAY_QA_KNOWN_HOSTS file"]
    fn managed_tools_loopback_service_shortcut_survives_parallel_requests_and_restarts() {
        use crate::ssh_test_fixture::SshFixture;
        use std::{
            io::{Read, Write},
            net::TcpStream,
            thread,
            time::{Duration, Instant},
        };

        assert!(std::env::var_os("TERNWAY_QA_KNOWN_HOSTS").is_some());
        let fixture = SshFixture::start("features");
        let store = Store::open(
            &fixture.directory.join("library.db"),
            &fixture.directory.join("vault"),
        )
        .unwrap();
        let draft: ServerDraft = serde_json::from_value(serde_json::json!({
            "name": "Browser fixture", "host": "127.0.0.1", "username": "qa", "port": fixture.port
        }))
        .unwrap();
        let server_id = store.save_server(&draft).unwrap().id;
        let http = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut service = input(&server_id);
        service.scheme = "http".into();
        service.target_host = "127.0.0.1".into();
        service.target_port = http.local_addr().unwrap().port();
        let saved = save(&store, service).unwrap();

        let error = open(&store, &server_id, &saved.id, None).unwrap_err();
        let AppError::HostKeyUnknown { fingerprint, .. } = AppError::from(error) else {
            panic!("The first opening must require host-key review");
        };
        ssh::accept_host_key(&store, &server_id, "127.0.0.1", fixture.port, &fingerprint).unwrap();
        let error = open(&store, &server_id, &saved.id, None).unwrap_err();
        assert!(matches!(
            AppError::from(error),
            AppError::SshPasswordRequired { .. }
        ));
        store
            .set_ssh_password(&server_id, " fixture SSH password ", false)
            .unwrap();
        const CYCLES: usize = 4;
        const CLIENTS: usize = 8;
        const TIMEOUT: Duration = Duration::from_secs(8);
        let mut elapsed = Vec::new();
        for cycle in 0..CYCLES {
            let opened = open(&store, &server_id, &saved.id, None).unwrap();
            assert_eq!(open(&store, &server_id, &saved.id, None).unwrap(), opened);
            let url = Url::parse(&opened).unwrap();
            assert_eq!(url.host_str(), Some("127.0.0.1"));
            assert_eq!(url.path(), "/dashboard");
            assert_eq!(url.query(), Some("refresh=10"));
            let port = url.port().unwrap();

            thread::scope(|scope| {
                let clients: Vec<_> = (0..CLIENTS)
                    .map(|index| {
                        scope.spawn(move || {
                            let started = Instant::now();
                            let mut client = TcpStream::connect_timeout(
                                &([127, 0, 0, 1], port).into(), TIMEOUT,
                            ).unwrap();
                            client.set_read_timeout(Some(TIMEOUT)).unwrap();
                            client.set_write_timeout(Some(TIMEOUT)).unwrap();
                            let request = format!(
                                "GET /dashboard?refresh=10&request={cycle}-{index} HTTP/1.0\r\n\r\n",
                            );
                            client.write_all(request.as_bytes()).unwrap();
                            let header = format!("HTTP/1.0 200 OK\r\nContent-Length: {}\r\n\r\n", request.len());
                            let mut response = vec![0; header.len() + request.len()];
                            client.read_exact(&mut response).unwrap();
                            assert_eq!(response, format!("{header}{request}").as_bytes());
                            started.elapsed()
                        })
                    })
                    .collect();
                http.set_nonblocking(true).unwrap();
                for _ in 0..CLIENTS {
                    let started = Instant::now();
                    let mut peer = loop {
                        match http.accept() {
                            Ok((peer, _)) => break peer,
                            Err(error)
                                if error.kind() == std::io::ErrorKind::WouldBlock
                                    && started.elapsed() < TIMEOUT =>
                            {
                                thread::sleep(Duration::from_millis(5));
                            }
                            Err(error) => panic!("Fixture HTTP listener: {error}"),
                        }
                    };
                    peer.set_nonblocking(false).unwrap();
                    peer.set_read_timeout(Some(TIMEOUT)).unwrap();
                    peer.set_write_timeout(Some(TIMEOUT)).unwrap();
                    let mut request =
                        vec![
                            0;
                            format!("GET /dashboard?refresh=10&request={cycle}-0 HTTP/1.0\r\n\r\n")
                                .len()
                        ];
                    peer.read_exact(&mut request).unwrap();
                    assert!(request.starts_with(b"GET /dashboard?refresh=10&request="));
                    write!(
                        peer,
                        "HTTP/1.0 200 OK\r\nContent-Length: {}\r\n\r\n",
                        request.len()
                    )
                    .unwrap();
                    peer.write_all(&request).unwrap();
                }
                elapsed.extend(clients.into_iter().map(|client| client.join().unwrap()));
            });
            assert!(tunnels::statuses(&[saved.runtime_id()])[0].running);
            tunnels::stop(&saved.runtime_id()).unwrap();
            assert!(!tunnels::statuses(&[saved.runtime_id()])[0].running);
            assert!(TcpListener::bind(("127.0.0.1", port)).is_ok());
        }
        elapsed.sort_unstable();
        let p95 = elapsed[(elapsed.len() * 95).div_ceil(100) - 1];
        eprintln!("{} forwarded HTTP requests, p95 {p95:?}", elapsed.len());
        ssh::disconnect_server(&server_id).unwrap();
    }
}
