use crate::{models::RemoteFile, secret::Secret, AppError};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{State, Url, WebviewWindow};
use zeroize::Zeroizing;

#[derive(Default)]
pub(crate) struct Sessions(Mutex<HashMap<String, Session>>);

struct Session {
    id: String,
    connection: Option<Arc<Connection>>,
    active: Option<Arc<AtomicBool>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(active) = &self.active {
            active.store(true, Ordering::SeqCst);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Credentials {
    host: String,
    port: u16,
    username: String,
    password: Secret,
    implicit_tls: bool,
    ca_file: Option<PathBuf>,
}

struct Connection {
    base: Url,
    username: String,
    password: Secret,
    ca_file: Option<PathBuf>,
}

#[derive(Serialize)]
pub(crate) struct Listing {
    path: String,
    files: Vec<RemoteFile>,
}

impl Connection {
    fn new(input: Credentials) -> Result<Self, String> {
        let password = input.password;
        if input.port == 0
            || input.host.is_empty()
            || input.username.is_empty()
            || input.username.contains(':')
            || input
                .username
                .chars()
                .chain(password.chars())
                .any(char::is_control)
        {
            return Err("Enter a host, valid port and FTPS username".into());
        }
        let scheme = if input.implicit_tls { "ftps" } else { "ftp" };
        let mut base =
            Url::parse(&format!("{scheme}://localhost/")).map_err(|error| error.to_string())?;
        let host = input.host.trim();
        if host.is_empty()
            || host.contains(['/', '?', '#', '@'])
            || host.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return Err("Enter a server name or IP address without a URL path".into());
        }
        let host = if host.contains(':') && !host.starts_with('[') {
            format!("[{host}]")
        } else {
            host.into()
        };
        base.set_host(Some(&host))
            .map_err(|_| "Invalid FTPS host")?;
        base.set_port(Some(input.port))
            .map_err(|_| "Invalid FTPS port")?;
        let ca_file = input
            .ca_file
            .map(|file| {
                if file.is_absolute() && file.is_file() {
                    Ok(file)
                } else {
                    Err("Choose an existing CA certificate file")
                }
            })
            .transpose()?;
        Ok(Self {
            base,
            username: input.username,
            password,
            ca_file,
        })
    }

    fn url(&self, path: &str, directory: bool) -> Result<Url, String> {
        if !path.starts_with('/') {
            return Err("Choose an absolute path within the FTP account".into());
        }
        let mut url = self.base.clone();
        {
            let mut segments = url
                .path_segments_mut()
                .map_err(|_| "Invalid FTPS address")?;
            segments.clear();
            for name in path.split('/').filter(|part| !part.is_empty()) {
                if !valid_name(name) {
                    return Err("Invalid FTPS path segment".into());
                }
                segments.push(name);
            }
            if directory {
                segments.push("");
            }
        }
        Ok(url)
    }

    fn run(
        &self,
        mut command: Command,
        url: Url,
        cancellation: Option<&Arc<AtomicBool>>,
    ) -> Result<String, String> {
        crate::ssh::ensure_not_cancelled(cancellation)?;
        command.args(["--url", url.as_str()]);
        // Keep credentials away from process arguments, environment and curl diagnostics.
        let user = quote_config(&self.username);
        let password = Zeroizing::new(quote_config(&self.password));
        let config = format!("user = \"{user}:{}\"\n", password.as_str()).into_bytes();
        let result = crate::child_process::run(
            command,
            Some(config),
            4 * 1024 * 1024,
            Duration::from_secs(310),
            cancellation,
        )
        .map_err(|error| error.replace("SSH", "FTPS"))?;
        if result.exit_code == 0 {
            return Ok(result.stdout);
        }
        Err(match result.exit_code {
            6 => "Could not resolve the FTPS host",
            7 => "Could not reach the FTPS host",
            28 => "The FTPS operation timed out",
            35 | 51 | 60 | 77 => "FTPS certificate verification or TLS negotiation failed",
            67 => "The FTPS server rejected the credentials",
            _ => "The FTPS server could not complete this operation",
        }
        .into())
    }

    fn command(&self) -> Command {
        let mut command = Command::new("/usr/bin/curl");
        command.args([
            "--disable",
            "--config",
            "-",
            "--silent",
            "--show-error",
            "--globoff",
            "--noproxy",
            "*",
            "--proto",
            "=ftp,ftps",
            "--ssl-reqd",
            "--tlsv1.2",
            "--ftp-pasv",
            "--ftp-skip-pasv-ip",
            "--connect-timeout",
            "10",
            "--max-time",
            "300",
            "--ftp-method",
            "singlecwd",
        ]);
        if let Some(path) = &self.ca_file {
            command.arg("--cacert").arg(path);
        }
        command
    }

    fn list(&self, path: &str, cancellation: Option<&Arc<AtomicBool>>) -> Result<Listing, String> {
        parse_listing(path, &self.mlsd(path, cancellation)?)
    }

    fn mlsd(&self, path: &str, cancellation: Option<&Arc<AtomicBool>>) -> Result<String, String> {
        let mut command = self.command();
        command.args(["--request", "MLSD"]);
        self.run(command, self.url(path, true)?, cancellation)
    }

    fn download(
        &self,
        remote: &str,
        target: &Path,
        cancellation: Option<&Arc<AtomicBool>>,
    ) -> Result<(), String> {
        let parent = target
            .parent()
            .filter(|path| path.is_absolute() && path.is_dir())
            .ok_or("Choose a local destination folder")?;
        if target.symlink_metadata().is_ok() {
            return Err("A file already exists at that destination".into());
        }
        let staging = parent.join(format!(".ternway-ftps-{}.part", uuid::Uuid::new_v4()));
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&staging)
            .map_err(|error| error.to_string())?;
        let result = (|| {
            let mut command = self.command();
            command.arg("--output").arg(&staging);
            self.run(command, self.url(remote, false)?, cancellation)?;
            crate::ssh::ensure_not_cancelled(cancellation)?;
            crate::transfer_queue::commit_download(&staging, target)
                .map_err(|error| format!("Could not finish download: {error}"))
        })();
        if result.is_err() {
            let _ = fs::remove_file(&staging);
        }
        result
    }

    fn upload(
        &self,
        remote_dir: &str,
        source: &Path,
        cancellation: Option<&Arc<AtomicBool>>,
    ) -> Result<(), String> {
        let name = source
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| valid_name(name))
            .ok_or("Choose a file with a valid name")?;
        if !source.is_absolute() || !source.is_file() {
            return Err("Choose an existing local file".into());
        }
        let available = || -> Result<(), String> {
            let listing = self.mlsd(remote_dir, cancellation)?;
            if listing
                .lines()
                .filter_map(listed_entry)
                .any(|(_, listed)| listed == name)
            {
                return Err("A remote entry already has that name".into());
            }
            Ok(())
        };
        available()?;
        let staging = format!(".ternway-ftps-{}.part", uuid::Uuid::new_v4());
        let path = join(remote_dir, &staging);
        let destination = join(remote_dir, name);
        let relative_staging = path.trim_start_matches('/');
        let relative_destination = destination.trim_start_matches('/');
        let result = (|| {
            let mut upload = self.command();
            upload.arg("--upload-file").arg(source);
            self.run(upload, self.url(&path, false)?, cancellation)?;
            available()?;
            let mut rename = self.command();
            rename.args([
                "--head",
                "--quote",
                &format!("RNFR {relative_staging}"),
                "--quote",
                &format!("RNTO {relative_destination}"),
            ]);
            self.run(rename, self.url("/", true)?, cancellation)?;
            Ok(())
        })();
        if result.is_err() {
            let mut remove = self.command();
            remove.args([
                "--max-time",
                "12",
                "--head",
                "--quote",
                &format!("DELE {relative_staging}"),
            ]);
            let _ = self.run(remove, self.url("/", true)?, None);
        }
        result
    }
}

fn join(parent: &str, name: &str) -> String {
    format!("{}/{name}", parent.trim_end_matches('/'))
}

fn quote_config(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
}

fn listed_entry(line: &str) -> Option<(&str, &str)> {
    let (facts, name) = line.split_once(' ')?;
    valid_name(name).then_some((facts, name))
}

fn parse_listing(path: &str, text: &str) -> Result<Listing, String> {
    let mut files = Vec::new();
    for line in text.lines() {
        let Some((facts, name)) = listed_entry(line) else {
            continue;
        };
        let mut kind = None;
        let mut size = 0;
        let mut modified_at = None;
        for (fact, value) in facts.split(';').filter_map(|fact| fact.split_once('=')) {
            match fact.to_ascii_lowercase().as_str() {
                "type" if value.eq_ignore_ascii_case("dir") => kind = Some("directory"),
                "type" if value.eq_ignore_ascii_case("file") => kind = Some("file"),
                "size" => size = value.parse().unwrap_or_default(),
                "modify" => {
                    modified_at = chrono::NaiveDateTime::parse_from_str(
                        value.split('.').next().unwrap_or(value),
                        "%Y%m%d%H%M%S",
                    )
                    .ok()
                    .map(|value| value.and_utc().timestamp())
                }
                _ => {}
            }
        }
        let Some(kind) = kind else { continue };
        files.push(RemoteFile {
            name: name.into(),
            path: join(path, name),
            kind: kind.into(),
            size_bytes: size,
            modified_at,
            permissions: None,
            uid: None,
            gid: None,
            hidden: name.starts_with('.'),
        });
        if files.len() > 5_000 {
            return Err("Browse a folder with at most 5,000 entries".into());
        }
    }
    files.sort_unstable_by(|left, right| {
        (left.kind != "directory", &left.name).cmp(&(right.kind != "directory", &right.name))
    });
    Ok(Listing {
        path: path.into(),
        files,
    })
}

impl Sessions {
    fn connect(
        &self,
        label: &str,
        id: &str,
        connection: Connection,
        cancel: Arc<AtomicBool>,
    ) -> Result<Listing, String> {
        {
            let mut sessions = self.0.lock().map_err(|error| error.to_string())?;
            crate::ssh::ensure_not_cancelled(Some(&cancel))?;
            sessions.insert(
                label.into(),
                Session {
                    id: id.into(),
                    connection: None,
                    active: Some(cancel.clone()),
                },
            );
        }
        let listing = connection.list("/", Some(&cancel));
        let mut sessions = self.0.lock().map_err(|error| error.to_string())?;
        let current = sessions.get_mut(label).filter(|session| {
            session
                .active
                .as_ref()
                .is_some_and(|active| Arc::ptr_eq(active, &cancel))
        });
        let Some(current) = current else {
            return Err(crate::ssh::OPERATION_CANCELLED.into());
        };
        match listing
            .and_then(|listing| crate::ssh::ensure_not_cancelled(Some(&cancel)).map(|()| listing))
        {
            Ok(listing) => {
                current.connection = Some(Arc::new(connection));
                current.active = None;
                Ok(listing)
            }
            Err(error) => {
                sessions.remove(label);
                Err(error)
            }
        }
    }

    fn run<T>(
        &self,
        label: &str,
        id: Option<&str>,
        cancel: Arc<AtomicBool>,
        action: impl FnOnce(&Connection, &Arc<AtomicBool>) -> Result<T, String>,
    ) -> Result<T, String> {
        let connection = {
            let mut sessions = self.0.lock().map_err(|error| error.to_string())?;
            let session = sessions
                .get_mut(label)
                .filter(|session| id.is_none_or(|id| id == session.id))
                .ok_or("Connect to the FTPS server first")?;
            if session.active.is_some() {
                return Err("An FTPS operation is already in progress".into());
            }
            let connection = session
                .connection
                .clone()
                .ok_or("Connect to the FTPS server first")?;
            session.active = Some(cancel.clone());
            connection
        };
        let result = action(&connection, &cancel);
        let mut sessions = self.0.lock().map_err(|error| error.to_string())?;
        if let Some(session) = sessions.get_mut(label).filter(|session| {
            session
                .active
                .as_ref()
                .is_some_and(|active| Arc::ptr_eq(active, &cancel))
        }) {
            session.active = None;
        }
        result
    }

    fn disconnect(&self, label: &str, id: Option<&str>) {
        if let Ok(mut sessions) = self.0.lock() {
            if sessions
                .get(label)
                .is_some_and(|session| id.is_none_or(|id| id == session.id))
            {
                sessions.remove(label);
            }
        }
    }

    pub(crate) fn close(&self, label: &str) {
        self.disconnect(label, None);
    }
}

fn operation<T>(
    id: Option<&str>,
    run: impl FnOnce(Arc<AtomicBool>) -> Result<T, String>,
) -> Result<T, AppError> {
    let handle = crate::ssh::begin_operation(id);
    let cancel = handle
        .as_ref()
        .map(|operation| operation.cancellation())
        .unwrap_or_default();
    let result = run(cancel);
    crate::ssh::finish_operation(handle);
    Ok(result?)
}

#[tauri::command(async)]
pub(crate) fn connect_ftps(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    input: Credentials,
    session_id: Option<String>,
    operation_id: Option<String>,
) -> Result<Listing, AppError> {
    let id = session_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    uuid::Uuid::parse_str(&id).map_err(|_| "Invalid FTPS session identifier".to_owned())?;
    operation(operation_id.as_deref(), |cancel| {
        sessions.connect(window.label(), &id, Connection::new(input)?, cancel)
    })
}

#[tauri::command(async)]
pub(crate) fn list_ftps(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    path: String,
    session_id: Option<String>,
    operation_id: Option<String>,
) -> Result<Listing, AppError> {
    operation(operation_id.as_deref(), |cancel| {
        sessions.run(
            window.label(),
            session_id.as_deref(),
            cancel,
            |connection, cancel| connection.list(&path, Some(cancel)),
        )
    })
}

#[tauri::command(async)]
pub(crate) fn transfer_ftps(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    upload: bool,
    remote: String,
    local: PathBuf,
    session_id: Option<String>,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    operation(operation_id.as_deref(), |cancel| {
        sessions.run(
            window.label(),
            session_id.as_deref(),
            cancel,
            |connection, cancel| {
                if upload {
                    connection.upload(&remote, &local, Some(cancel))
                } else {
                    connection.download(&remote, &local, Some(cancel))
                }
            },
        )
    })
}

#[tauri::command]
pub(crate) fn disconnect_ftps(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    session_id: Option<String>,
) {
    sessions.disconnect(window.label(), session_id.as_deref());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader},
        process::{Child, Stdio},
    };

    #[test]
    fn listing_preserves_names_but_skips_non_file_entries() {
        let listing = parse_listing(
            "/work",
            "type=file;size=10;modify=20260203040506; sample file.txt\r\n\
            type=dir; Subfolder\r\n type=dir; ../unsafe\r\n type=OS.unix=slink; shortcut\r\n",
        )
        .unwrap();
        assert_eq!(listing.files.len(), 2);
        assert_eq!(listing.files[0].kind, "directory");
        assert_eq!(listing.files[1].path, "/work/sample file.txt");
        assert_eq!(listing.files[1].size_bytes, 10);
        assert!(listing.files[1].modified_at.is_some());
        assert_eq!(
            listed_entry("type=OS.unix=slink; shortcut").unwrap().1,
            "shortcut"
        );
    }

    #[test]
    fn disconnect_cancels_the_matching_operation_and_preserves_a_replacement() {
        let sessions = Sessions::default();
        let connection = Arc::new(
            Connection::new(Credentials {
                host: "localhost".into(),
                port: 21,
                username: "qa".into(),
                password: "fixture".into(),
                implicit_tls: false,
                ca_file: None,
            })
            .unwrap(),
        );
        sessions.0.lock().unwrap().insert(
            "main".into(),
            Session {
                id: "first".into(),
                connection: Some(connection.clone()),
                active: None,
            },
        );
        let cancel = Arc::new(AtomicBool::new(false));
        assert_eq!(
            sessions
                .run("main", Some("first"), cancel.clone(), |_, cancel| {
                    assert!(sessions
                        .run("main", Some("first"), Arc::default(), |_, _| Ok(()))
                        .is_err());
                    sessions.disconnect("main", Some("first"));
                    crate::ssh::ensure_not_cancelled(Some(cancel))
                })
                .unwrap_err(),
            crate::ssh::OPERATION_CANCELLED,
        );
        sessions.0.lock().unwrap().insert(
            "main".into(),
            Session {
                id: "second".into(),
                connection: Some(connection),
                active: None,
            },
        );
        sessions.disconnect("main", Some("first"));
        assert!(sessions
            .run("main", Some("second"), Arc::default(), |_, _| Ok(()))
            .is_ok());
    }

    struct Fixture(Child, PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
            let _ = fs::remove_dir_all(&self.1);
        }
    }

    #[test]
    #[ignore = "requires local Python, OpenSSL, curl and loopback sockets"]
    fn explicit_and_implicit_tls_transfer_binary_files() {
        for mode in ["explicit", "implicit"] {
            let directory =
                std::env::temp_dir().join(format!("ternway-ftps-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&directory).unwrap();
            let cert = Command::new("/usr/bin/openssl")
                .current_dir(&directory)
                .args([
                    "req",
                    "-x509",
                    "-nodes",
                    "-newkey",
                    "rsa:2048",
                    "-keyout",
                    "key.pem",
                    "-out",
                    "cert.pem",
                    "-days",
                    "1",
                    "-subj",
                    "/CN=127.0.0.1",
                    "-addext",
                    "subjectAltName=IP:127.0.0.1",
                ])
                .output()
                .unwrap();
            assert!(cert.status.success());
            let process = Command::new("python3")
                .arg(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../tests/fixtures/ftps_server.py"
                ))
                .arg(&directory)
                .arg(mode)
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let mut fixture = Fixture(process, directory);
            let mut line = String::new();
            BufReader::new(fixture.0.stdout.take().unwrap())
                .read_line(&mut line)
                .unwrap();
            let port = line.trim().parse().unwrap();
            let input = |ca_file| Credentials {
                host: "127.0.0.1".into(),
                port,
                username: "qa".into(),
                password: "fixture:pass\"word".into(),
                implicit_tls: mode == "implicit",
                ca_file,
            };
            assert!(Connection::new(input(None))
                .unwrap()
                .list("/", None)
                .is_err());
            let connection = Connection::new(input(Some(fixture.1.join("cert.pem")))).unwrap();
            let listing = connection.list("/", None).unwrap();
            assert_eq!(listing.files[0].name, "read me.txt");
            let local = fixture.1.join("download.txt");
            connection.download("/read me.txt", &local, None).unwrap();
            assert_eq!(fs::read(&local).unwrap(), b"fixture download\x00\xff");
            connection.upload("/", &local, None).unwrap();
            assert!(connection.upload("/", &local, None).is_err());
            assert!(connection
                .list("/", None)
                .unwrap()
                .files
                .iter()
                .any(|entry| entry.name == "download.txt"));
        }
    }
}
