//! UDP transport for a single Mosh terminal. An authenticated response pins
//! the server address while the client can switch its own source port to roam.

use super::connection::{Connection, Incoming, IncomingError};
use super::crypto::Key;
use super::sync::Received;
use super::wire::HostEvent;
use crate::pty_output::OutputPump;
use crate::terminal::{TerminalActivity, TerminalCommand};
use rand::{Rng, RngCore};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;

const FIRST_ANSWER_MS: u64 = 15_000;
const SHUTDOWN_WAIT_MS: u64 = 2_000;
const HOP_AFTER_MS: u64 = 10_000;
const OLD_SOCKET_MS: u64 = 60_000;
const POLL_COMMANDS_MS: u64 = 20;
const RECV_BUFFER: usize = 65_536;

pub(super) struct Bootstrap {
    pub addresses: Vec<IpAddr>,
    pub port: u16,
    pub key: Key,
}

pub(super) fn size(size: u32, minimum: u16) -> u16 {
    size.clamp(u32::from(minimum), 2_000) as u16
}

pub(super) fn run(
    bootstrap: Bootstrap,
    cols: u16,
    rows: u16,
    commands: mpsc::Receiver<TerminalCommand>,
    pending_input: &AtomicUsize,
    pump: &mut OutputPump,
) -> String {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => return format!("Could not start the Mosh runtime: {error}"),
    };
    runtime.block_on(session(
        bootstrap,
        cols,
        rows,
        commands,
        pending_input,
        pump,
    ))
}

fn chaff() -> Vec<u8> {
    let mut random = rand::thread_rng();
    let mut bytes = vec![0; random.gen_range(0..=16)];
    random.fill_bytes(&mut bytes);
    bytes
}

async fn bind(v6: bool) -> std::io::Result<UdpSocket> {
    let any = if v6 {
        IpAddr::V6(Ipv6Addr::UNSPECIFIED)
    } else {
        IpAddr::V4(Ipv4Addr::UNSPECIFIED)
    };
    UdpSocket::bind(SocketAddr::new(any, 0)).await
}

/// A socket's next datagram, or never when there is no socket.
async fn recv_on(
    socket: Option<&UdpSocket>,
    buf: &mut [u8],
) -> std::io::Result<(usize, SocketAddr)> {
    match socket {
        Some(s) => s.recv_from(buf).await,
        None => std::future::pending().await,
    }
}

struct Sockets {
    v4: Option<UdpSocket>,
    v6: Option<UdpSocket>,
    /// The socket a hop left behind, read until the time given.
    old: Option<(UdpSocket, u64)>,
}

/// The server's address that [from] is, if it is one: one of [targets] (the addresses the app
/// gave, by address and port), and once the server has answered ([target]), that one alone. The
/// client never follows the server to another address (the server follows the client when the
/// client roams, never the other way): a datagram from anywhere else is dropped before it is
/// opened, so nobody who can send to this device's port can draw its datagrams elsewhere.
///
/// An IPv4 address and the same address mapped into IPv6 (::ffff:192.0.2.1, what a dual-stack
/// socket reports for an IPv4 peer) are the same server: both sides are compared canonically, so
/// a datagram from 192.0.2.1 reported as ::ffff:192.0.2.1 still matches the 192.0.2.1 given, and
/// the other way round. What is returned is the address as given, which the datagrams go to.
fn from_the_server(
    from: &SocketAddr,
    targets: &[SocketAddr],
    target: Option<SocketAddr>,
) -> Option<SocketAddr> {
    let from_ip = from.ip().to_canonical();
    let same = |a: &SocketAddr| a.ip().to_canonical() == from_ip && a.port() == from.port();
    match target {
        Some(t) => same(&t).then_some(t),
        None => targets.iter().find(|a| same(a)).copied(),
    }
}

impl Sockets {
    fn for_addr(&self, a: &SocketAddr) -> Option<&UdpSocket> {
        if a.is_ipv6() {
            self.v6.as_ref()
        } else {
            self.v4.as_ref()
        }
    }
}

async fn session(
    bootstrap: Bootstrap,
    cols: u16,
    rows: u16,
    commands: mpsc::Receiver<TerminalCommand>,
    pending_input: &AtomicUsize,
    pump: &mut OutputPump,
) -> String {
    let Bootstrap {
        addresses,
        port,
        key,
    } = bootstrap;
    let targets: Vec<_> = addresses
        .into_iter()
        .map(|ip| SocketAddr::new(ip, port))
        .collect();
    let mut conn = Connection::new(&key);
    drop(key);
    let mut sockets = Sockets {
        v4: if targets.iter().any(SocketAddr::is_ipv4) {
            bind(false).await.ok()
        } else {
            None
        },
        v6: if targets.iter().any(SocketAddr::is_ipv6) {
            bind(true).await.ok()
        } else {
            None
        },
        old: None,
    };
    if sockets.v4.is_none() && sockets.v6.is_none() {
        return "Could not open a Mosh UDP socket".into();
    }

    let start = Instant::now();
    let now = || start.elapsed().as_millis() as u64;
    let mut target: Option<SocketAddr> = None;
    let mut last_hop = 0;
    let mut shutdown_since = None;
    let mut pending_resize = Some((cols, rows));
    let (mut b4, mut b6, mut bold) = (
        vec![0; RECV_BUFFER],
        vec![0; RECV_BUFFER],
        vec![0; RECV_BUFFER],
    );

    loop {
        let t = now();
        if shutdown_since.is_none() {
            for _ in 0..128 {
                match commands.try_recv() {
                    Ok(TerminalCommand::Input(bytes)) => conn.keys(&bytes, t),
                    Ok(TerminalCommand::Resize(cols, rows)) => {
                        pending_resize = Some((size(cols, 20), size(rows, 5)));
                    }
                    Ok(TerminalCommand::Activity(reply)) => {
                        let _ = reply.send(TerminalActivity::Unknown);
                    }
                    Ok(TerminalCommand::Wake) => {}
                    Ok(TerminalCommand::Close) | Err(mpsc::TryRecvError::Disconnected) => {
                        if conn.last_heard.is_none() {
                            return "Mosh session closed".into();
                        }
                        shutdown_since = Some(t);
                        conn.sender.start_shutdown(t);
                        break;
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                }
            }
        }
        if conn.sender.can_resize() && shutdown_since.is_none() {
            if let Some((cols, rows)) = pending_resize.take() {
                conn.resize(cols, rows, t);
            }
        }
        pump.flush_if_due();
        if let Some(since) = shutdown_since {
            if conn.sender.shutdown_acknowledged() || t.saturating_sub(since) >= SHUTDOWN_WAIT_MS {
                return "Mosh session closed".into();
            }
        }
        if conn.last_heard.is_none() && t >= FIRST_ANSWER_MS {
            return format!("No response from mosh-server on UDP port {port} after 15 seconds");
        }
        if let (Some(heard), Some(address)) = (conn.last_heard, target) {
            if t.saturating_sub(heard) >= HOP_AFTER_MS && t.saturating_sub(last_hop) >= HOP_AFTER_MS
            {
                last_hop = t;
                if let Ok(fresh) = bind(address.is_ipv6()).await {
                    let slot = if address.is_ipv6() {
                        &mut sockets.v6
                    } else {
                        &mut sockets.v4
                    };
                    if let Some(previous) = slot.replace(fresh) {
                        sockets.old = Some((previous, t + OLD_SOCKET_MS));
                    }
                }
            }
        }
        if sockets.old.as_ref().is_some_and(|(_, until)| t >= *until) {
            sockets.old = None;
        }
        let outgoing = conn.outgoing(t, chaff());
        if !outgoing.is_empty() {
            let destinations = target.as_slice();
            let destinations = if destinations.is_empty() {
                &targets
            } else {
                destinations
            };
            for datagram in &outgoing {
                for address in destinations {
                    if let Some(socket) = sockets.for_addr(address) {
                        let _ = socket.send_to(datagram, address).await;
                    }
                }
            }
            if conn.receiver.shutdown() {
                return "Mosh session ended on the host".into();
            }
        }
        let due = conn.next_due().clamp(t + 1, t + POLL_COMMANDS_MS);
        let wake = tokio::time::Instant::from_std(start + Duration::from_millis(due));
        let can_read = pump.wants_input() || shutdown_since.is_some();
        let received = tokio::select! {
            result = recv_on(sockets.v4.as_ref(), &mut b4), if can_read => {
                result.ok().map(|(len, from)| (&b4[..len], from))
            }
            result = recv_on(sockets.v6.as_ref(), &mut b6), if can_read => {
                result.ok().map(|(len, from)| (&b6[..len], from))
            }
            result = recv_on(sockets.old.as_ref().map(|(socket, _)| socket), &mut bold), if can_read => {
                result.ok().map(|(len, from)| (&bold[..len], from))
            }
            () = tokio::time::sleep_until(wake) => None,
        };
        let Some((bytes, from)) = received else {
            continue;
        };
        let Some(server) = from_the_server(&from, &targets, target) else {
            continue;
        };
        let heard_before = conn.last_heard;
        let pending_before = conn.sender.pending_key_bytes();
        let result = conn.incoming(bytes, now());
        pending_input.fetch_sub(
            pending_before - conn.sender.pending_key_bytes(),
            Ordering::Relaxed,
        );
        if target.is_none() && conn.last_heard != heard_before {
            target = Some(server);
        }
        match result {
            Ok(Incoming::Instruction(Received::Applied { events, .. }))
                if shutdown_since.is_none() =>
            {
                for event in events {
                    if let HostEvent::Bytes(bytes) = event {
                        pump.push(&bytes);
                    }
                }
            }
            Err(IncomingError::Version(version)) => {
                return format!("This server speaks unsupported Mosh protocol version {version}");
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    #[ignore = "requires mosh-server on PATH and local UDP access"]
    fn renders_a_real_server_and_returns_terminal_input() {
        let process = Command::new("mosh-server")
            .args([
                "new",
                "-i",
                "127.0.0.1",
                "-p",
                "60220:60229",
                "-c",
                "256",
                "-l",
                "LANG=C.UTF-8",
                "--",
                "/bin/sh",
                "-c",
                "echo TERNWAY_MOSH_READY; read answer; echo RESPONSE-$answer; sleep 2",
            ])
            .output()
            .unwrap();
        let (port, key) = super::super::parse_start(
            &String::from_utf8_lossy(&process.stdout),
            &String::from_utf8_lossy(&process.stderr),
        )
        .expect("Mosh server startup");
        let (commands, receiver) = mpsc::channel();
        let (frames, output) = mpsc::channel();
        let channel = tauri::ipc::Channel::new(move |frame| {
            if let tauri::ipc::InvokeResponseBody::Raw(bytes) = frame {
                let _ = frames.send(bytes);
            }
            Ok(())
        });
        let worker = std::thread::spawn(move || {
            let mut pump = OutputPump::new(channel, Default::default());
            let bootstrap = Bootstrap {
                addresses: vec![Ipv4Addr::LOCALHOST.into()],
                port,
                key,
            };
            let message = run(bootstrap, 80, 24, receiver, &AtomicUsize::new(8), &mut pump);
            pump.close(&message);
        });
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut bytes = Vec::new();
        let mut sent = false;
        while let Ok(frame) =
            output.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            if frame.first() != Some(&0) {
                break;
            }
            bytes.extend_from_slice(&frame[1..]);
            let rendered = String::from_utf8_lossy(&bytes);
            if !sent && rendered.contains("TERNWAY_MOSH_READY") {
                commands
                    .send(TerminalCommand::Input(b"tunnel!\r".to_vec()))
                    .unwrap();
                sent = true;
            }
            if rendered.contains("RESPONSE-tunnel!") {
                break;
            }
        }
        let _ = commands.send(TerminalCommand::Close);
        worker.join().unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains("RESPONSE-tunnel!"));
    }
}
