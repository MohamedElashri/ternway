use super::{Event, Input, Request, Session};
use crate::vnc::engine::{self, ConnectOptions, Draw, VncEncoding, VncError, VncEvent, X11Event};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;

struct StopDecoder(Arc<AtomicBool>);
impl Drop for StopDecoder {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(super) async fn run<S>(
    stream: S,
    request: Request,
    pin: Option<[u8; 32]>,
    mut input: mpsc::Receiver<Vec<Input>>,
    session: &Session,
    events: &Channel<Event>,
    protected_transport: bool,
) -> Result<(), String>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let stop = StopDecoder(Arc::new(AtomicBool::new(false)));
    let mut encodings = engine::default_encodings();
    encodings.retain(|encoding| *encoding != VncEncoding::CursorPseudo);
    let options = ConnectOptions {
        password: request.password,
        username: request.username,
        tls_pin: pin,
        tls_server_name: Some(request.host),
        require_tls: !protected_transport && (request.server_id.is_none() || pin.is_some()),
        encodings,
        stop: Some(stop.0.clone()),
        draw: Some(Draw(session.frame.clone())),
        ..Default::default()
    };
    let (client, info) =
        match tokio::time::timeout(Duration::from_secs(20), engine::connect(stream, options)).await
        {
            Ok(Ok(response)) => response,
            Ok(Err(VncError::UntrustedCertificate { sha256, .. })) => {
                let _ = events.send(Event::Untrusted {
                    fingerprint: engine::hex(&sha256),
                    changed: pin.is_some(),
                });
                return Ok(());
            }
            Ok(Err(error)) => return Err(format!("VNC connection failed: {error}")),
            Err(_) => return Err("The VNC handshake timed out".into()),
        };
    events
        .send(Event::Connected { name: info.name })
        .map_err(|error| error.to_string())?;
    client
        .input(X11Event::FullRefresh)
        .await
        .map_err(|error| error.to_string())?;
    let mut refresh = tokio::time::interval(Duration::from_millis(55));
    refresh.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut update_due = false;
    loop {
        tokio::select! {
            incoming = input.recv() => {
                let Some(batch) = incoming else { break; };
                for entry in batch {
                    let event = match entry {
                        Input::Pointer { x, y, buttons } => X11Event::PointerEvent((x, y, buttons).into()),
                        Input::Key { keysym, scancode: 0, down } => X11Event::KeyEvent((keysym, down).into()),
                        Input::Key { keysym, scancode, down } => X11Event::ScancodeKey { keysym, scancode: scancode.into(), down },
                        Input::Clipboard { text } => X11Event::CopyText(text),
                    };
                    client.input(event).await.map_err(|error| error.to_string())?;
                }
            }
            event = client.recv_event() => match event {
                Ok(VncEvent::UpdateDone) => update_due = true,
                Ok(VncEvent::ContinuousUpdates(false)) => update_due = true,
                Ok(VncEvent::Text(text)) => {
                    if let Ok(mut clipboard) = session.clipboard.lock() { *clipboard = Some(text); }
                }
                Ok(VncEvent::Error(message)) => return Err(message),
                Ok(_) => {}
                Err(error) => return Err(format!("VNC session ended: {error}")),
            },
            _ = refresh.tick() => {
                if update_due && client.wants_requests() {
                    client.input(X11Event::Refresh).await.map_err(|error| error.to_string())?;
                    update_due = false;
                }
            }
        }
    }
    Ok(())
}
