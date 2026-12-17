//! IronRDP connection and session adapter.

pub(super) mod audio;
mod auth;
mod channels;
mod clipboard;

use super::{Event, Gateway, Input, Request, Session};
use crate::vnc::engine::{DrawTarget, Rect};
use audio::Speaker;
use channels::{ChannelGuard, Look};
use clipboard::Clipboard;
use ironrdp_connector::connection_activation::ConnectionActivationState;
use ironrdp_connector::{AudioPlaybackMode, ClientConnector};
use ironrdp_graphics::image_processing::PixelFormat;
use ironrdp_mstsgu::{GwClient, GwConnectTarget};
use ironrdp_pdu::gcc::{ClientMonitorData, Monitor, MonitorFlags};
use ironrdp_pdu::input::fast_path::{FastPathInputEvent, KeyboardFlags};
use ironrdp_pdu::input::mouse::PointerFlags;
use ironrdp_pdu::input::MousePdu;
use ironrdp_pdu::WriteBuf;
use ironrdp_rdpsnd::client::Rdpsnd;
use ironrdp_session::{image::DecodedImage, ActiveStage, ActiveStageBuilder, ActiveStageOutput};
use ironrdp_tokio::{FramedWrite as _, TokioFramed};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use zeroize::Zeroize;

const MAX_PIXELS: usize = 8_294_400;

struct GatewayCredentials(GwConnectTarget);

impl Drop for GatewayCredentials {
    fn drop(&mut self) {
        self.0.gw_pass.zeroize();
    }
}

fn monitor_layout(count: u16) -> Option<ClientMonitorData> {
    (count > 1).then(|| ClientMonitorData {
        monitors: (0..count)
            .map(|index| {
                let left = i32::from(index) * 1280;
                Monitor {
                    left,
                    top: 0,
                    right: left + 1279,
                    bottom: 799,
                    flags: if index == 0 {
                        MonitorFlags::PRIMARY
                    } else {
                        MonitorFlags::empty()
                    },
                }
            })
            .collect(),
    })
}

pub(super) async fn gateway(
    gateway: Gateway,
    server: &str,
    port: u16,
) -> Result<(GwClient, bool), String> {
    let target = GatewayCredentials(GwConnectTarget {
        gw_endpoint: gateway.endpoint,
        gw_user: gateway.username,
        gw_pass: gateway.password.to_string(),
        smart_card: None,
        server: server.to_owned(),
    });
    let result = tokio::time::timeout(
        Duration::from_secs(30),
        GwClient::connect_with_port(&target.0, "Ternway", port),
    )
    .await;
    drop(target);
    let (stream, _) = result
        .map_err(|_| "The RD Gateway connection timed out".to_string())?
        .map_err(|error| format!("The RD Gateway connection failed: {}", error.kind()))?;
    // The gateway's server policy can disable redirection; honor it for clipboard and audio.
    let redirect = stream.tunnel_policy().redirection_flags.unwrap_or(0) == 0;
    Ok((stream, redirect))
}

pub(super) async fn run<S>(
    stream: S,
    mut request: Request,
    pin: Option<[u8; 32]>,
    input: mpsc::Receiver<Vec<Input>>,
    session: &Session,
    events: &Channel<Event>,
    allow_redirect: bool,
) -> Result<(), String>
where
    S: AsyncRead + AsyncWrite + Send + Sync + Unpin,
{
    let count = request.monitors.clamp(1, 4);
    let username = request.username.take().unwrap_or_default();
    let password = request
        .password
        .take()
        .map(|secret| secret.to_string())
        .unwrap_or_default();
    let mut config = auth::connector_config(
        1280 * count,
        800,
        username,
        password,
        request.domain.take(),
        auth::Graphics::RemoteFx,
        if request.nla {
            auth::Nla::Required
        } else {
            auth::Nla::Without
        },
    );
    config.monitor_layout = monitor_layout(count);
    config.pointer_software_rendering = true;
    let play_audio = request.sound && allow_redirect;
    if play_audio {
        config.audio_playback_mode = Some(AudioPlaybackMode::Client);
    }
    let credentials = auth::hold_credentials(&mut config);
    let mut connector = ClientConnector::new(config, ([127, 0, 0, 1], 0).into());
    if allow_redirect {
        connector = connector.with_static_channel(Clipboard::new(true));
    }
    if play_audio {
        connector = connector
            .with_static_channel(Rdpsnd::new(Box::new(Speaker::new(session.audio.clone()))));
    }

    let mut framed = TokioFramed::new(stream);
    let begin = tokio::time::timeout(
        Duration::from_secs(20),
        ironrdp_tokio::connect_begin(&mut framed, &mut connector),
    )
    .await
    .map_err(|_| "The desktop did not begin RDP negotiation".to_owned())?
    .map_err(|error| format!("RDP negotiation failed: {error}"))?;
    let (stream, extra) = framed.into_inner();
    if !extra.is_empty() {
        return Err("The RDP server sent unexpected data before TLS".into());
    }
    let secure = match tokio::time::timeout(
        Duration::from_secs(20),
        auth::tls_upgrade(stream, &request.host, pin, false),
    )
    .await
    {
        Ok(Ok(stream)) => stream,
        Ok(Err(auth::TlsFailure::Untrusted { sha256, .. })) => {
            let _ = events.send(Event::Untrusted {
                fingerprint: auth::hex(&sha256),
                changed: pin.is_some(),
            });
            return Ok(());
        }
        Ok(Err(error)) => return Err(format!("RDP {error}")),
        Err(_) => return Err("The RDP TLS handshake timed out".into()),
    };
    let connection = tokio::time::timeout(
        Duration::from_secs(30),
        secure.sign_in(begin, connector, credentials, &request.host),
    )
    .await
    .map_err(|_| "RDP sign-in timed out".to_owned())?
    .map_err(|error| format!("RDP sign-in failed: {error}"))?;
    events
        .send(Event::Connected { name: request.host })
        .map_err(|error| error.to_string())?;
    active(connection, input, session).await
}

async fn active<T>(
    signed: auth::SignedIn<T>,
    mut input: mpsc::Receiver<Vec<Input>>,
    session: &Session,
) -> Result<(), String>
where
    T: AsyncRead + AsyncWrite + Send + Sync + Unpin,
{
    let auth::SignedIn {
        connection,
        mut framed,
        ..
    } = signed;
    let mut image = image_for(
        connection.desktop_size.width,
        connection.desktop_size.height,
        session,
    )?;
    let activation = connection.activation_factory.clone();
    let mut guard = ChannelGuard::new(
        None,
        connection
            .static_channels
            .get_channel_id_by_type::<Clipboard>(),
    )
    .with_sound(
        connection
            .static_channels
            .get_channel_id_by_type::<Rdpsnd>(),
    );
    let mut stage = ActiveStageBuilder {
        static_channels: connection.static_channels,
        user_channel_id: connection.user_channel_id,
        io_channel_id: connection.io_channel_id,
        message_channel_id: connection.message_channel_id,
        share_id: connection.share_id,
        compression_type: connection.compression_type,
        enable_server_pointer: connection.enable_server_pointer,
        pointer_software_rendering: connection.pointer_software_rendering,
    }
    .build();
    let mut timer = tokio::time::interval(Duration::from_secs(1));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut buttons = 0;
    let mut activations = 0;
    loop {
        let changes = tokio::select! {
            received = framed.read_pdu() => {
                let (action, bytes) = received.map_err(|error| format!("RDP session ended: {error}"))?;
                let decision = if action == ironrdp_pdu::Action::X224 { guard.look(&bytes) } else { Look::Pass };
                match decision {
                    Look::Pass => stage.process(&mut image, action, &bytes, framed.last_read_at()).map_err(|error| error.to_string())?,
                    Look::Refuse(message) => return Err(message),
                    Look::Drop => {
                        if guard.take_dropped() > 0 {
                            if let Some(clipboard) = stage.get_svc_processor_mut::<Clipboard>() { clipboard.lost(); }
                        }
                        continue;
                    }
                }
            }
            command = input.recv() => {
                let Some(batch) = command else { return Ok(()); };
                let mut changed = Vec::new();
                for command in batch {
                    let entries = match command {
                        Input::Key { keysym, scancode, down } => key_events(keysym, scancode, down),
                        Input::Pointer { x, y, buttons: next } => {
                            let events = pointer_events(x.min(image.width() - 1), y.min(image.height() - 1), buttons, next);
                            buttons = next;
                            events
                        }
                        Input::Clipboard { text } => {
                            changed.extend(clipboard_output(&mut stage, |clipboard| clipboard.offer(text))?);
                            continue;
                        }
                    };
                    if !entries.is_empty() {
                        changed.extend(stage.process_fastpath_input(&mut image, &entries).map_err(|error| error.to_string())?);
                    }
                }
                changed
            }
            _ = timer.tick() => {
                activations = 0;
                clipboard_output(&mut stage, Clipboard::tick)?
            }
        };
        if let Some(text) = stage
            .get_svc_processor_mut::<Clipboard>()
            .and_then(Clipboard::take)
        {
            if let Ok(mut clipboard) = session.clipboard.lock() {
                *clipboard = Some(text);
            }
        }
        let mut changed = false;
        for update in changes {
            match update {
                ActiveStageOutput::ResponseFrame(frame) => framed
                    .write_all(&frame)
                    .await
                    .map_err(|error| error.to_string())?,
                ActiveStageOutput::GraphicsUpdate(_) => changed = true,
                ActiveStageOutput::Terminate(reason) => {
                    return Err(format!("RDP session ended: {reason:?}"))
                }
                ActiveStageOutput::DeactivateAll => {
                    activations += 1;
                    if activations > 8 {
                        return Err("Too many RDP reactivations".into());
                    }
                    let mut sequence = activation.create();
                    let mut answer = WriteBuf::new();
                    tokio::time::timeout(Duration::from_secs(10), async {
                        loop {
                            let written = ironrdp_tokio::single_sequence_step_read(
                                &mut framed,
                                &mut sequence,
                                &mut answer,
                            )
                            .await
                            .map_err(|error| error.to_string())?;
                            if written.size().is_some() {
                                framed
                                    .write_all(answer.filled())
                                    .await
                                    .map_err(|error| error.to_string())?;
                            }
                            if let ConnectionActivationState::Finalized {
                                desktop_size,
                                share_id,
                                enable_server_pointer,
                                pointer_software_rendering,
                                static_channel_chunk_size,
                                ..
                            } = sequence.connection_activation_state()
                            {
                                stage.reactivate(
                                    sequence.io_channel_id(),
                                    sequence.user_channel_id(),
                                    share_id,
                                    enable_server_pointer,
                                    pointer_software_rendering,
                                    static_channel_chunk_size,
                                );
                                image =
                                    image_for(desktop_size.width, desktop_size.height, session)?;
                                break Ok::<(), String>(());
                            }
                        }
                    })
                    .await
                    .map_err(|_| "The RDP reactivation timed out".to_owned())??;
                }
                _ => {}
            }
        }
        if changed {
            let regions = stage.take_damage_regions();
            if regions.is_empty() {
                session.frame.put(
                    &Rect {
                        x: 0,
                        y: 0,
                        width: image.width(),
                        height: image.height(),
                    },
                    image.data(),
                );
            }
            for region in regions {
                if region.right >= image.width()
                    || region.bottom >= image.height()
                    || region.left > region.right
                    || region.top > region.bottom
                {
                    continue;
                }
                let rect = Rect {
                    x: region.left,
                    y: region.top,
                    width: region.right - region.left + 1,
                    height: region.bottom - region.top + 1,
                };
                session
                    .frame
                    .put_with_stride(&rect, image.data(), usize::from(image.width()) * 4);
            }
        }
    }
}

fn image_for(width: u16, height: u16, session: &Session) -> Result<DecodedImage, String> {
    if width == 0
        || height == 0
        || width > 8192
        || height > 8192
        || usize::from(width) * usize::from(height) > MAX_PIXELS
    {
        return Err("The server requested an unsupported RDP desktop size".into());
    }
    session.frame.resize(width, height);
    Ok(DecodedImage::new(PixelFormat::RgbA32, width, height))
}

fn clipboard_output(
    stage: &mut ActiveStage,
    operation: impl FnOnce(&mut Clipboard) -> Vec<ironrdp_svc::SvcMessage>,
) -> Result<Vec<ActiveStageOutput>, String> {
    let Some(clipboard) = stage.get_svc_processor_mut::<Clipboard>() else {
        return Ok(Vec::new());
    };
    let messages = operation(clipboard);
    if messages.is_empty() {
        return Ok(Vec::new());
    }
    let response = stage
        .process_svc_processor_messages(ironrdp_svc::SvcProcessorMessages::<Clipboard>::new(
            messages,
        ))
        .map_err(|error| error.to_string())?;
    Ok(vec![ActiveStageOutput::ResponseFrame(response)])
}

fn pointer_events(x: u16, y: u16, previous: u8, current: u8) -> Vec<FastPathInputEvent> {
    let event = |flags, amount| {
        FastPathInputEvent::MouseEvent(MousePdu {
            flags,
            number_of_wheel_rotation_units: amount,
            x_position: x,
            y_position: y,
        })
    };
    let mut output = vec![event(PointerFlags::MOVE, 0)];
    for (bit, flags) in [
        (1, PointerFlags::LEFT_BUTTON),
        (2, PointerFlags::MIDDLE_BUTTON_OR_WHEEL),
        (4, PointerFlags::RIGHT_BUTTON),
    ] {
        if (previous ^ current) & bit != 0 {
            output.push(event(
                if current & bit == 0 {
                    flags
                } else {
                    flags | PointerFlags::DOWN
                },
                0,
            ));
        }
    }
    for (bit, units) in [(8, 120), (16, -120)] {
        if current & !previous & bit != 0 {
            output.push(event(PointerFlags::VERTICAL_WHEEL, units));
        }
    }
    output
}

fn key_events(keysym: u32, scancode: u8, down: bool) -> Vec<FastPathInputEvent> {
    let release = if down {
        KeyboardFlags::empty()
    } else {
        KeyboardFlags::RELEASE
    };
    if scancode != 0 {
        let extended = if scancode & 0x80 == 0 {
            KeyboardFlags::empty()
        } else {
            KeyboardFlags::EXTENDED
        };
        return vec![FastPathInputEvent::KeyboardEvent(
            release | extended,
            scancode & 0x7f,
        )];
    }
    let scalar = match keysym {
        0x20..=0x7e | 0xa0..=0xff => keysym,
        x if x & 0xff00_0000 == 0x0100_0000 => x & 0x00ff_ffff,
        _ => return Vec::new(),
    };
    let Some(character) = char::from_u32(scalar) else {
        return Vec::new();
    };
    character
        .encode_utf16(&mut [0; 2])
        .iter()
        .map(|unit| FastPathInputEvent::UnicodeKeyboardEvent(release, *unit))
        .collect()
}
