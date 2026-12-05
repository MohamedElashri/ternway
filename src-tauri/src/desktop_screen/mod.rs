//! Native remote desktop sessions. Only decoded screen pixels cross into the webview.

mod framebuffer;
mod proxmox;
mod rdp;
mod vnc;

use crate::models::TunnelConfig;
use crate::secret::Secret;
use crate::ssh;
use crate::storage::Store;
use crate::{AppError, AppState};
use framebuffer::Framebuffer;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{
    ipc::{Channel, Response},
    State, WebviewWindow,
};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, Notify};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    id: String,
    host: String,
    port: u16,
    server_id: Option<String>,
    username: Option<String>,
    password: Option<Secret>,
    tls_pin: Option<String>,
    #[serde(default)]
    protocol: Protocol,
    domain: Option<String>,
    #[serde(default)]
    monitors: u16,
    #[serde(default = "default_nla")]
    nla: bool,
    #[serde(default)]
    sound: bool,
    gateway: Option<Gateway>,
    proxmox: Option<proxmox::Request>,
}

fn default_nla() -> bool {
    true
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Protocol {
    #[default]
    Vnc,
    Rdp,
}

#[derive(Deserialize)]
pub(super) struct Gateway {
    endpoint: String,
    username: String,
    password: Secret,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Event {
    Connected { name: String },
    Untrusted { fingerprint: String, changed: bool },
    Closed { message: String },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Input {
    Pointer {
        x: u16,
        y: u16,
        buttons: u8,
    },
    Key {
        keysym: u32,
        #[serde(default)]
        scancode: u8,
        down: bool,
    },
    Clipboard {
        text: String,
    },
}

struct Session {
    owner: String,
    server: Option<String>,
    input: mpsc::Sender<Vec<Input>>,
    frame: Arc<Framebuffer>,
    clipboard: Mutex<Option<String>>,
    audio: Arc<rdp::audio::AudioBuffer>,
    opening: Mutex<Option<String>>,
    close: Notify,
}

impl Session {
    fn stop(&self) {
        self.close.notify_one();
        if let Ok(mut opening) = self.opening.lock() {
            if let Some(operation_id) = opening.take() {
                let _ = ssh::cancel_operation(&operation_id);
            }
        }
    }
}

fn sessions() -> &'static Mutex<HashMap<String, Arc<Session>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Arc<Session>>>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}

fn remove_session(id: &str, session: &Arc<Session>) {
    if let Ok(mut registry) = sessions().lock() {
        if registry
            .get(id)
            .is_some_and(|registered| Arc::ptr_eq(registered, session))
        {
            registry.remove(id);
        }
    }
}

fn owned(window: &WebviewWindow, id: &str) -> Result<Arc<Session>, AppError> {
    sessions()
        .lock()
        .map_err(|error| error.to_string())?
        .get(id)
        .filter(|session| session.owner == window.label())
        .cloned()
        .ok_or_else(|| "The remote desktop session has ended".to_owned().into())
}

pub(crate) fn close_window(label: &str) {
    if let Ok(mut sessions) = sessions().lock() {
        sessions.retain(|_, session| {
            if session.owner != label {
                return true;
            }
            session.stop();
            false
        });
    }
}

pub(crate) fn close_routed(server_id: Option<&str>) {
    if let Ok(sessions) = sessions().lock() {
        for session in sessions.values() {
            if session
                .server
                .as_deref()
                .is_some_and(|id| server_id.is_none_or(|filter| filter == id))
            {
                session.stop();
            }
        }
    }
}
struct Tunnel(String);

impl Drop for Tunnel {
    fn drop(&mut self) {
        crate::tunnels::discard_service(&self.0);
    }
}

fn route(
    store: Store,
    request: &Request,
    operation_id: Option<&str>,
) -> Result<(String, u16, Option<Tunnel>), String> {
    let Some(server_id) = &request.server_id else {
        return Ok((request.host.clone(), request.port, None));
    };
    let tunnel = Tunnel(format!("desktop:{}", uuid::Uuid::new_v4()));
    let port = ssh::with_client(&store, server_id, operation_id, |client, _| {
        crate::tunnels::start_service(
            store.clone(),
            TunnelConfig {
                id: tunnel.0.clone(),
                server_id: server_id.clone(),
                name: "Remote desktop".into(),
                kind: "local".into(),
                bind_host: "127.0.0.1".into(),
                bind_port: 0,
                target_host: request.host.clone(),
                target_port: request.port,
            },
            || client.check_cancelled(),
        )
    })?;
    Ok(("127.0.0.1".into(), port, Some(tunnel)))
}

#[tauri::command(async)]
pub(crate) fn desktop_screen_start(
    state: State<'_, AppState>,
    window: WebviewWindow,
    request: Request,
    events: Channel<Event>,
    operation_id: Option<String>,
) -> Result<(), AppError> {
    let id = uuid::Uuid::parse_str(&request.id)
        .map_err(|_| "Invalid desktop session identifier".to_owned())?
        .to_string();
    let host = request.host.trim();
    let host = host
        .strip_prefix('[')
        .and_then(|host| host.strip_suffix(']'))
        .unwrap_or(host);
    if request.port == 0
        || host.len() > 253
        || host.is_empty()
        || !host.bytes().all(|value| {
            value.is_ascii_alphanumeric() || matches!(value, b'.' | b'-' | b'_' | b':' | b'%')
        })
    {
        return Err("Enter a desktop hostname or IP address and a valid port"
            .to_owned()
            .into());
    }
    let mut request = Request {
        host: host.into(),
        ..request
    };
    if let Some(console) = &request.proxmox {
        console.validate()?;
        if request.server_id.is_some()
            || request.gateway.is_some()
            || request.protocol != Protocol::Vnc
        {
            return Err("A Proxmox console connects to the HTTPS API"
                .to_owned()
                .into());
        }
    }
    if let Some(gateway) = &request.gateway {
        if request.protocol != Protocol::Rdp || request.server_id.is_some() {
            return Err("Choose an RD Gateway or an SSH route".to_owned().into());
        }
        if gateway.endpoint.len() > 265
            || gateway.endpoint.is_empty()
            || !gateway.endpoint.bytes().all(|value| {
                value.is_ascii_alphanumeric()
                    || matches!(value, b'.' | b'-' | b'_' | b':' | b'[' | b']')
            })
        {
            return Err("Enter the RD Gateway hostname and optional port"
                .to_owned()
                .into());
        }
    }
    if request.monitors > 4 {
        return Err("Choose up to four remote displays".to_owned().into());
    }
    let pin = request
        .tls_pin
        .as_deref()
        .map(crate::vnc::parse_pin)
        .transpose()?;
    let (sender, receiver) = mpsc::channel(32);
    let opening = request
        .server_id
        .as_ref()
        .map(|_| operation_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()));
    let session = Arc::new(Session {
        owner: window.label().to_owned(),
        server: request.server_id.clone(),
        input: sender,
        frame: Arc::new(Framebuffer::default()),
        clipboard: Mutex::new(None),
        audio: Arc::new(Default::default()),
        opening: Mutex::new(opening.clone()),
        close: Notify::new(),
    });
    let store = state.store.clone();
    {
        let mut registry = sessions().lock().map_err(|error| error.to_string())?;
        if registry.len() >= 8 || registry.contains_key(&id) {
            return Err("Too many remote desktop sessions are open"
                .to_owned()
                .into());
        }
        registry.insert(id.clone(), session.clone());
    }
    let gateway = request.gateway.take();
    let console = request.proxmox.take();
    let endpoint = route(store, &request, opening.as_deref());
    if let Ok(mut opening) = session.opening.lock() {
        opening.take();
    }
    let endpoint = match endpoint {
        Ok(endpoint) => endpoint,
        Err(error) => {
            remove_session(&id, &session);
            return Err(error.into());
        }
    };
    tauri::async_runtime::spawn(async move {
        let (host, port, tunnel) = endpoint;
        tokio::select! {
            _ = session.close.notified() => {
                let _ = events.send(Event::Closed { message: "Remote desktop disconnected".into() });
            }
            result = async {
                if let Some(console) = console {
                    let (stream, password, _relay) = proxmox::connect(console, &request.host, request.port).await?;
                    let request = Request { password: Some(password), ..request };
                    return vnc::run(stream, request, None, receiver, &session, &events, true).await;
                }
                if let Some(gateway) = gateway {
                    let (stream, redirect) = rdp::gateway(gateway, &request.host, request.port).await?;
                    return rdp::run(stream, request, pin, receiver, &session, &events, redirect).await;
                }
                let stream = tokio::time::timeout(Duration::from_secs(12), TcpStream::connect((host.as_str(), port)))
                    .await.map_err(|_| "The desktop connection timed out".to_string())?
                    .map_err(|error| format!("Could not connect to the desktop: {error}"))?;
                let _ = stream.set_nodelay(true);
                match request.protocol {
                    Protocol::Vnc => vnc::run(stream, request, pin, receiver, &session, &events, false).await,
                    Protocol::Rdp => rdp::run(stream, request, pin, receiver, &session, &events, true).await,
                }
            } => {
                if let Err(message) = result { let _ = events.send(Event::Closed { message }); }
            }
        }
        remove_session(&id, &session);
        if let Some(tunnel) = tunnel {
            tauri::async_runtime::spawn_blocking(move || drop(tunnel));
        }
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn desktop_screen_frame(
    window: WebviewWindow,
    id: String,
    full: bool,
) -> Result<Response, AppError> {
    let session = owned(&window, &id)?;
    if !session.frame.wait_for_frame(full).await? {
        return Ok(Response::new(Vec::<u8>::new()));
    }
    let frame = tauri::async_runtime::spawn_blocking(move || session.frame.take(full))
        .await
        .map_err(|error| error.to_string())??;
    Ok(Response::new(frame))
}

#[tauri::command]
pub(crate) async fn desktop_screen_input(
    window: WebviewWindow,
    id: String,
    input: Vec<Input>,
) -> Result<(), AppError> {
    let clipboard_bytes: usize = input
        .iter()
        .filter_map(|entry| {
            if let Input::Clipboard { text } = entry {
                Some(text.len())
            } else {
                None
            }
        })
        .sum();
    if input.len() > 128 || clipboard_bytes > 256 * 1024 {
        return Err("Too much remote desktop input".to_owned().into());
    }
    owned(&window, &id)?
        .input
        .send_timeout(input, Duration::from_secs(3))
        .await
        .map_err(|_| "The desktop stopped accepting input".to_owned().into())
}

#[tauri::command]
pub(crate) fn desktop_screen_clipboard(
    window: WebviewWindow,
    id: String,
) -> Result<Option<String>, AppError> {
    Ok(owned(&window, &id)?
        .clipboard
        .lock()
        .map_err(|error| error.to_string())?
        .clone())
}

#[tauri::command]
pub(crate) fn desktop_screen_audio(
    window: WebviewWindow,
    id: String,
) -> Result<Response, AppError> {
    Ok(Response::new(owned(&window, &id)?.audio.take()))
}

#[tauri::command]
pub(crate) fn desktop_screen_close(window: WebviewWindow, id: String) -> Result<(), AppError> {
    owned(&window, &id)?.stop();
    Ok(())
}
