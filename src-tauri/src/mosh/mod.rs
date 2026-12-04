//! Built-in Mosh transport. The wire, crypto, and state synchronization modules
//! are adapted from ZestSSH (26229b1). Ternway performs the SSH bootstrap and
//! delivers terminal input and output through the same terminal session as SSH.

mod client;
mod connection;
mod crypto;
mod datagram;
mod fragment;
mod sync;
mod wire;

use crate::models::{ServerProfile, TerminalRequest, TerminalStarted};
use crate::pty_output::{OutputChannel, OutputPump, Unacked};
use crate::ssh::{self, SshClient};
use crate::storage::Store;
use crate::terminal::{self, TerminalSessions};
use crypto::Key;
use std::net::{IpAddr, ToSocketAddrs};
use std::sync::{atomic::AtomicUsize, mpsc, Arc};
use zeroize::Zeroizing;

const SERVER_COMMAND: &str = r#"server=$(command -v mosh-server) || {
    for candidate in /usr/local/bin/mosh-server /opt/homebrew/bin/mosh-server /opt/local/bin/mosh-server /usr/bin/mosh-server /snap/bin/mosh-server; do
        if [ -x "$candidate" ]; then server=$candidate; break; fi
    done
}
[ -n "$server" ] || exit 127
"$server" new -c 256 -p 60000:61000 -l LANG=en_US.UTF-8 -l LANG=C.UTF-8"#;

fn parse_start(stdout: &str, stderr: &str) -> Option<(u16, Key)> {
    stdout.lines().chain(stderr.lines()).find_map(|line| {
        let remainder = line.strip_prefix("MOSH CONNECT ")?;
        let mut fields = remainder.split_ascii_whitespace();
        let port = fields
            .next()?
            .parse::<u16>()
            .ok()
            .filter(|port| *port != 0)?;
        let key = Key::parse(fields.next()?).ok()?;
        fields.next().is_none().then_some((port, key))
    })
}

fn addresses(client: &SshClient, profile: &ServerProfile) -> Result<Vec<IpAddr>, String> {
    if let Some(peer) = client.direct_peer() {
        return Ok(vec![peer]);
    }
    let hostname = if let Some(reference) = &profile.open_ssh {
        crate::openssh::effective_hostname(reference, client.cancellation_token().as_ref())?
    } else {
        profile.host.clone()
    };
    let hostname = hostname
        .strip_prefix('[')
        .and_then(|host| host.strip_suffix(']'))
        .unwrap_or(&hostname);
    let mut resolved = Vec::new();
    for address in (hostname, 0).to_socket_addrs().map_err(|error| {
        format!("Mosh needs a locally reachable UDP address for {hostname}: {error}")
    })? {
        let ip = address.ip().to_canonical();
        if !resolved.contains(&ip) {
            resolved.push(ip);
        }
    }
    if resolved.is_empty() {
        return Err("Mosh could not find a UDP address for this host".into());
    }
    Ok(resolved)
}

pub(crate) fn start(
    output: OutputChannel,
    store: Store,
    sessions: TerminalSessions,
    request: TerminalRequest,
    operation_id: Option<&str>,
) -> Result<TerminalStarted, String> {
    let session_id = uuid::Uuid::parse_str(&request.session_id)
        .map_err(|_| "Invalid terminal session identifier".to_owned())?
        .to_string();
    let bootstrap = ssh::with_client(
        &store,
        &request.server_id,
        operation_id,
        |client, profile| {
            let addresses = addresses(client, profile)?;
            let result = client.exec_bounded(SERVER_COMMAND, 16 * 1024)?;
            let stdout = Zeroizing::new(result.stdout);
            let stderr = Zeroizing::new(result.stderr);
            let (port, key) = parse_start(&stdout, &stderr).ok_or_else(|| {
            if result.exit_code == 127 {
                "Install mosh-server on this SSH host to open a Mosh session."
            } else if stderr.contains("UTF-8") {
                "Enable a UTF-8 locale on this host for mosh-server."
            } else {
                "mosh-server did not return a valid session. Check that it can listen on UDP ports 60000–61000."
            }
        })?;
            Ok(client::Bootstrap {
                addresses,
                port,
                key,
            })
        },
    )?;

    let (sender, receiver) = mpsc::channel();
    let unacked = Unacked::default();
    let pending_input = Arc::new(AtomicUsize::new(0));
    terminal::register(
        &sessions,
        &session_id,
        &request.server_id,
        sender,
        pending_input.clone(),
        unacked.clone(),
    )?;
    let worker_sessions = sessions.clone();
    let worker_id = session_id.clone();
    let cols = client::size(request.cols, 20);
    let rows = client::size(request.rows, 5);
    if let Err(error) = std::thread::Builder::new()
        .name("ternway-mosh".into())
        .spawn(move || {
            let mut pump = OutputPump::new(output, unacked);
            let message = client::run(bootstrap, cols, rows, receiver, &pending_input, &mut pump);
            pump.close(&message);
            terminal::unregister(&worker_sessions, &worker_id);
        })
    {
        terminal::unregister(&sessions, &session_id);
        return Err(format!("Could not start the Mosh session: {error}"));
    }
    Ok(TerminalStarted {
        session_id,
        server_id: request.server_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_a_valid_bootstrap_line() {
        let key = Key::from_bytes([6; 16]).printed();
        assert_eq!(
            parse_start("", &format!("banner\r\nMOSH CONNECT 60077 {key}\r\n"))
                .unwrap()
                .0,
            60077
        );
        for line in [
            format!("MOSH CONNECT 0 {key}"),
            format!("MOSH CONNECT 60000 {key} extra"),
            format!("unexpected MOSH CONNECT 60000 {key}"),
            "MOSH CONNECT 60000 invalid".into(),
        ] {
            assert!(parse_start(&line, "").is_none());
        }
    }
}
