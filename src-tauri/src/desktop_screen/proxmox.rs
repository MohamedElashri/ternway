use crate::secret::Secret;
use futures_util::{SinkExt, StreamExt};
use native_tls::{Certificate, TlsConnector};
use reqwest::{header, Client, Url};
use serde::Deserialize;
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio_tungstenite::{
    connect_async_tls_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
    Connector,
};
use zeroize::Zeroizing;

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RESPONSE: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Request {
    node: String,
    kind: String,
    vmid: u32,
    token: Secret,
    ca_file: Option<String>,
}

impl Request {
    pub(super) fn validate(&self) -> Result<(), String> {
        if self.node.is_empty()
            || self.node.len() > 63
            || !self.node.as_bytes()[0].is_ascii_alphanumeric()
            || !self
                .node
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.'))
            || !(100..=999_999_999).contains(&self.vmid)
            || !matches!(self.kind.as_str(), "qemu" | "lxc")
        {
            return Err("Choose a valid Proxmox node and guest ID".into());
        }
        let token = self.token.trim();
        if token.len() > 1024
            || token
                .split_once('=')
                .is_none_or(|(id, secret)| !id.contains('!') || secret.is_empty())
            || token.bytes().any(|byte| !byte.is_ascii_graphic())
        {
            return Err("Enter the Proxmox API token as user@realm!name=secret".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Answer<T> {
    data: T,
}

#[derive(Deserialize)]
struct Proxy {
    port: serde_json::Value,
    ticket: Secret,
    password: Option<Secret>,
}

pub(super) struct Relay(tauri::async_runtime::JoinHandle<()>);

impl Drop for Relay {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(super) async fn connect(
    request: Request,
    host: &str,
    port: u16,
) -> Result<(DuplexStream, Secret, Relay), String> {
    let literal = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    let path = format!(
        "/api2/json/nodes/{}/{}/{}/",
        request.node, request.kind, request.vmid
    );
    let base = Url::parse(&format!("https://{literal}:{port}{path}"))
        .map_err(|_| "Enter a valid Proxmox HTTPS hostname and port".to_string())?;
    let mut auth = header::HeaderValue::from_str(&Zeroizing::new(format!(
        "PVEAPIToken={}",
        request.token.trim()
    )))
    .map_err(|_| "Invalid Proxmox API token".to_string())?;
    auth.set_sensitive(true);
    let mut http = Client::builder()
        .use_native_tls()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT);
    let mut tls = TlsConnector::builder();
    if let Some(path) = request.ca_file.filter(|value| !value.is_empty()) {
        if !std::path::Path::new(&path).is_absolute() {
            return Err("Choose an absolute path for the Proxmox CA file".into());
        }
        let mut pem = Vec::new();
        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)
            .map_err(|_| "Could not read the Proxmox CA certificate")?;
        if !file.metadata().is_ok_and(|metadata| metadata.is_file()) {
            return Err("Choose a regular Proxmox CA certificate file".into());
        }
        file.take((MAX_RESPONSE + 1) as u64)
            .read_to_end(&mut pem)
            .map_err(|_| "Could not read the Proxmox CA certificate")?;
        if pem.len() > MAX_RESPONSE {
            return Err("The Proxmox CA certificate file is too large".into());
        }
        let certs = openssl::x509::X509::stack_from_pem(&pem)
            .map_err(|_| "Invalid PEM certificate file")?;
        if certs.is_empty() {
            return Err("The PEM file contains no certificates".into());
        }
        for cert in certs {
            let der = cert
                .to_der()
                .map_err(|_| "Invalid Proxmox CA certificate")?;
            http = http.add_root_certificate(
                reqwest::Certificate::from_der(&der)
                    .map_err(|_| "Invalid Proxmox CA certificate")?,
            );
            tls.add_root_certificate(
                Certificate::from_der(&der).map_err(|_| "Invalid Proxmox CA certificate")?,
            );
        }
    }
    let client = http
        .build()
        .map_err(|_| "Could not initialize the Proxmox HTTPS client")?;
    let mut response = client
        .post(base.join("vncproxy").map_err(|_| "Invalid guest path")?)
        .header(header::AUTHORIZATION, auth.clone())
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body("websocket=1")
        .send()
        .await
        .map_err(|_| {
            "Could not connect to Proxmox over HTTPS. Check the hostname and CA certificate."
        })?;
    match response.status().as_u16() {
        200 => {}
        401 => return Err("Proxmox refused the API token".into()),
        403 => {
            return Err("The Proxmox API token needs VM.Console permission on this guest".into())
        }
        404 => return Err("Proxmox could not find this guest on the selected node".into()),
        status => {
            return Err(format!(
                "Proxmox could not open the guest console (HTTP {status})"
            ))
        }
    }
    let mut body = Zeroizing::new(Vec::new());
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|_| "The Proxmox response was interrupted")?
    {
        if body.len() + bytes.len() > MAX_RESPONSE {
            return Err("The Proxmox response was too large".into());
        }
        body.extend_from_slice(&bytes);
    }
    let answer: Answer<Proxy> =
        serde_json::from_slice(&body).map_err(|_| "Invalid Proxmox console response")?;
    let Proxy {
        port,
        ticket,
        password,
    } = answer.data;
    let port = port
        .as_str()
        .and_then(|value| value.parse::<u16>().ok())
        .or_else(|| port.as_u64().and_then(|value| u16::try_from(value).ok()))
        .filter(|port| *port != 0)
        .ok_or("Proxmox returned an invalid console port")?;
    if ticket.is_empty() || ticket.len() > 4096 {
        return Err("Proxmox returned an invalid console ticket".into());
    }
    let mut socket = base
        .join("vncwebsocket")
        .map_err(|_| "Invalid guest path")?;
    socket
        .set_scheme("wss")
        .map_err(|_| "Invalid console URL")?;
    socket
        .query_pairs_mut()
        .append_pair("port", &port.to_string())
        .append_pair("vncticket", &ticket);
    let mut websocket = socket
        .as_str()
        .into_client_request()
        .map_err(|_| "Invalid console URL")?;
    websocket.headers_mut().insert(header::AUTHORIZATION, auth);
    websocket.headers_mut().insert(
        header::SEC_WEBSOCKET_PROTOCOL,
        header::HeaderValue::from_static("binary"),
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(2 << 20))
        .max_frame_size(Some(2 << 20))
        .write_buffer_size(16 << 10)
        .max_write_buffer_size(128 << 10);
    let connector = Connector::NativeTls(
        tls.build()
            .map_err(|_| "Invalid Proxmox TLS configuration")?,
    );
    let (websocket, _) = tokio::time::timeout(
        TIMEOUT,
        connect_async_tls_with_config(websocket, Some(config), true, Some(connector)),
    )
    .await
    .map_err(|_| "Proxmox console WebSocket timed out")?
    .map_err(|_| "Proxmox refused the secure console WebSocket")?;
    let (client, bridge) = tokio::io::duplex(128 << 10);
    let relay = tauri::async_runtime::spawn(async move {
        let (mut outgoing, mut incoming) = websocket.split();
        let (mut engine_read, mut engine_write) = tokio::io::split(bridge);
        let receive = async {
            while let Some(Ok(message)) = incoming.next().await {
                match message {
                    Message::Binary(bytes) if engine_write.write_all(&bytes).await.is_ok() => {}
                    Message::Ping(_) | Message::Pong(_) => {}
                    _ => break,
                }
            }
        };
        let send = async {
            let mut buffer = [0; 16 << 10];
            while let Ok(count) = engine_read.read(&mut buffer).await {
                if count == 0
                    || outgoing
                        .send(Message::Binary(buffer[..count].to_vec().into()))
                        .await
                        .is_err()
                {
                    break;
                }
            }
        };
        tokio::select! { _ = receive => {}, _ = send => {} }
    });
    let password = password
        .filter(|value| !value.is_empty() && value.len() <= 64)
        .unwrap_or(ticket);
    Ok((client, password, Relay(relay)))
}
