use crate::{
    models::ServerProfile,
    ssh::{self, SshClient},
    storage::Store,
};
use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::time::Duration;

const MAX_PROBE_OUTPUT: usize = 32 * 1024;
const MAX_ADDRESSES: usize = 48;
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const MARKER: &str = "__TERNWAY_HOST_DETAILS_V1__";

const HOST_SCRIPT: &str = r#"
printf '\n__TERNWAY_HOST_DETAILS_V1__\n'
printf 'hostname\t%s\n' "$(hostname 2>/dev/null || uname -n 2>/dev/null)"
printf 'kernel\t%s\n' "$(uname -r 2>/dev/null)"
printf 'architecture\t%s\n' "$(uname -m 2>/dev/null)"
os=
for release in /etc/os-release /usr/lib/os-release; do
    if [ -r "$release" ]; then
        os=$(sed -n 's/^PRETTY_NAME=//p' "$release" | sed -n '1{s/^"//;s/"$//;p;}')
        break
    fi
done
if [ -z "$os" ] && command -v sw_vers >/dev/null 2>&1; then
    os="$(sw_vers -productName 2>/dev/null) $(sw_vers -productVersion 2>/dev/null)"
fi
printf 'os\t%s\n' "${os:-$(uname -s 2>/dev/null)}"
printf 'cores\t%s\n' "$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null)"
memory=
if [ -r /proc/meminfo ]; then
    memory=$(awk '/^MemTotal:/ {printf "%.0f", $2 * 1024; exit}' /proc/meminfo)
else
    memory=$(sysctl -n hw.memsize 2>/dev/null || sysctl -n hw.physmem 2>/dev/null)
fi
printf 'memory\t%s\n' "$memory"
network=
if command -v ip >/dev/null 2>&1; then
    network=$(ip -o address show scope global 2>/dev/null | awk '$3=="inet" || $3=="inet6" {print "address\t" $2 "\t" $4}')
elif command -v ifconfig >/dev/null 2>&1; then
    network=$(ifconfig 2>/dev/null | awk '/^[^[:space:]]/ { name=$1; sub(/:$/, "", name) } $1=="inet" || $1=="inet6" { addr=$2; sub(/^addr:/, "", addr); print "address\t" name "\t" addr }')
fi
if [ -n "$network" ]; then
    printf '%s\n' "$network"
else
    hostname -I 2>/dev/null | awk '{for (i=1; i<=NF; i++) print "address\t\t" $i}'
fi
# SSH_CONNECTION holds client address/port followed by this host's address/port.
printf '%s\n' "${SSH_CONNECTION:-}" | awk 'NF==4 {print "ssh\t" $3}'
if command -v timeout >/dev/null 2>&1 && command -v tailscale >/dev/null 2>&1; then
    timeout 1 tailscale ip 2>/dev/null | awk 'NF==1 {print "tailscale\t" $1}'
fi
exit 0
"#;

const PUBLIC_IP_COMMAND: &str =
    "curl --disable --fail --silent --show-error --proto '=https' --max-time 5 --max-filesize 256 https://api64.ipify.org";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum AddressKind {
    Public,
    Internal,
    Tailscale,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostAddress {
    address: IpAddr,
    interface: Option<String>,
    kind: AddressKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicEgress {
    address: IpAddr,
    checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    observed_at: DateTime<Utc>,
    hostname: Option<String>,
    os: Option<String>,
    kernel: Option<String>,
    architecture: Option<String>,
    cpu_cores: Option<u32>,
    memory_bytes: Option<u64>,
    addresses: Vec<HostAddress>,
    public_egress: Option<PublicEgress>,
}

fn external(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_documentation()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !matches!((a, b), (100, 64..=127) | (198, 18..=19))
                && !matches!((a, b, c), (192, 0, 0) | (192, 88, 99))
                && (1..224).contains(&a)
        }
        IpAddr::V6(ip) => {
            let [first, second, ..] = ip.segments();
            first & 0xe000 == 0x2000
                && (first, second) != (0x2001, 0x0db8)
                && !(first == 0x3fff && second < 0x1000)
        }
    }
}

fn address(raw: &str) -> Option<IpAddr> {
    let ip = raw
        .trim()
        .split(['/', '%'])
        .next()?
        .parse::<IpAddr>()
        .ok()?
        .to_canonical();
    (!ip.is_unspecified()
        && !ip.is_loopback()
        && !ip.is_multicast()
        && match ip {
            IpAddr::V4(ip) => !ip.is_link_local() && !ip.is_broadcast(),
            IpAddr::V6(ip) => !ip.is_unicast_link_local(),
        })
    .then_some(ip)
}

fn field(text: &str) -> Option<String> {
    let value: String = text
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(160)
        .collect();
    (!value.is_empty() && value != "unknown").then_some(value)
}

fn add_address(info: &mut HostInfo, ip: IpAddr, interface: Option<String>, tailscale: bool) {
    let kind = if tailscale {
        AddressKind::Tailscale
    } else if external(ip) {
        AddressKind::Public
    } else {
        AddressKind::Internal
    };
    if let Some(existing) = info.addresses.iter_mut().find(|item| item.address == ip) {
        if tailscale {
            existing.kind = kind;
        }
        if existing.interface.is_none() {
            existing.interface = interface;
        }
    } else if info.addresses.len() < MAX_ADDRESSES {
        info.addresses.push(HostAddress {
            address: ip,
            interface,
            kind,
        });
    }
}

fn parse_probe(
    output: &str,
    profile: &ServerProfile,
    observed_at: DateTime<Utc>,
) -> Result<HostInfo, String> {
    let mut lines = output.lines().skip_while(|line| *line != MARKER).skip(1);
    let mut info = HostInfo {
        observed_at,
        hostname: None,
        os: None,
        kernel: None,
        architecture: None,
        cpu_cores: None,
        memory_bytes: None,
        addresses: Vec::new(),
        public_egress: None,
    };
    for line in &mut lines {
        let Some((key, value)) = line.split_once('\t') else {
            continue;
        };
        match key {
            "hostname" => info.hostname = field(value),
            "os" => info.os = field(value),
            "kernel" => info.kernel = field(value),
            "architecture" => info.architecture = field(value),
            "cores" => info.cpu_cores = value.trim().parse().ok().filter(|size| *size > 0),
            "memory" => info.memory_bytes = value.trim().parse().ok().filter(|size| *size > 0),
            "ssh" | "tailscale" => {
                if let Some(ip) = address(value) {
                    add_address(&mut info, ip, None, key == "tailscale");
                }
            }
            "address" => {
                let Some((interface, value)) = value.split_once('\t') else {
                    continue;
                };
                let Some(ip) = address(value) else {
                    continue;
                };
                let tailscale = interface.starts_with("tailscale");
                add_address(&mut info, ip, field(interface), tailscale);
            }
            _ => {}
        }
    }
    if info.hostname.is_none() && info.os.is_none() && info.addresses.is_empty() {
        return Err("The remote host did not report system details.".into());
    }
    // An OpenSSH alias can be numeric while HostName points somewhere else.
    let configured_address = profile
        .open_ssh
        .is_none()
        .then(|| profile.host.trim_matches(['[', ']']).parse::<IpAddr>().ok())
        .flatten()
        .map(|ip| ip.to_canonical())
        .filter(|ip| external(*ip));
    if let Some(ip) = configured_address {
        add_address(&mut info, ip, None, false);
    }
    Ok(info)
}

fn egress(client: &mut SshClient) -> Result<PublicEgress, String> {
    let output = client.exec_bounded_with_timeout(PUBLIC_IP_COMMAND, 256, PROBE_TIMEOUT)?;
    let address = (output.exit_code == 0)
        .then(|| output.stdout.trim().parse::<IpAddr>().ok())
        .flatten()
        .map(|ip| ip.to_canonical())
        .filter(|ip| external(*ip))
        .ok_or(
            "Public IP lookup failed. Check that the host has curl and can reach api64.ipify.org.",
        )?;
    Ok(PublicEgress {
        address,
        checked_at: Utc::now(),
    })
}

fn route_key(store: &Store, profile: &ServerProfile) -> Result<Vec<String>, String> {
    let mut route = vec![ssh::profile_key(profile)];
    let mut next = profile.jump_host_id.clone();
    while let Some(id) = next {
        if route.len() >= 16 {
            return Err("Bastion chains are limited to 16 profiles".into());
        }
        let hop = store.get_server(&id)?;
        route.push(ssh::profile_key(&hop));
        next = hop.jump_host_id;
    }
    Ok(route)
}

fn store_observation(
    store: &Store,
    server_id: &str,
    expected_route: &[String],
    mut info: HostInfo,
) -> Result<HostInfo, String> {
    let _mutation = store.mutation_lock.lock().map_err(|e| e.to_string())?;
    let current = store.get_server(server_id)?;
    if route_key(store, &current)? != expected_route {
        return Err(
            "The connection changed while Ternway was reading host details. Refresh to try again."
                .into(),
        );
    }
    if let Some(mut existing) = current.host_info {
        let public_egress = info
            .public_egress
            .take()
            .into_iter()
            .chain(existing.public_egress.take())
            .max_by_key(|observation| observation.checked_at);
        if existing.observed_at > info.observed_at {
            info = existing;
        }
        info.public_egress = public_egress;
    }
    let data = serde_json::to_string(&info).map_err(|e| e.to_string())?;
    store
        .connection
        .lock()
        .map_err(|e| e.to_string())?
        .execute(
            "INSERT INTO remote_host_details(server_id, details_json) VALUES (?1, ?2)
         ON CONFLICT(server_id) DO UPDATE SET details_json = excluded.details_json",
            params![server_id, data],
        )
        .map_err(|e| format!("Could not save host details: {e}"))?;
    Ok(info)
}

fn fresh(profile: &ServerProfile) -> bool {
    profile.host_info.as_ref().is_some_and(|info| {
        let age = Utc::now().signed_duration_since(info.observed_at);
        age.num_seconds() >= 0 && age.num_hours() < 24
    })
}

pub fn refresh(
    store: &Store,
    server_id: &str,
    if_stale: bool,
    public_ip: bool,
    operation_id: Option<&str>,
) -> Result<Option<HostInfo>, String> {
    let initial = store.get_server(server_id)?;
    if if_stale && !public_ip && fresh(&initial) {
        return Ok(None);
    }
    // Capture the route before opening SSH so a concurrent edit cannot relabel a result.
    let route = route_key(store, &initial)?;
    ssh::with_client(store, server_id, operation_id, |client, profile| {
        let current = store.get_server(server_id)?;
        if if_stale && !public_ip && fresh(&current) {
            return Ok(None);
        }
        let observed_at = Utc::now();
        let output = client.exec_posix_script_bounded_with_timeout(
            HOST_SCRIPT,
            &[],
            MAX_PROBE_OUTPUT,
            PROBE_TIMEOUT,
        )?;
        let mut info = parse_probe(&output, profile, observed_at)?;
        if public_ip {
            info.public_egress = Some(egress(client)?);
        }
        client.check_cancelled()?;
        store_observation(store, server_id, &route, info).map(Some)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ServerDraft;
    use chrono::TimeDelta;

    fn draft(id: Option<&str>, host: &str, jump_host_id: Option<&str>) -> ServerDraft {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": host, "host": host, "port": 22, "username": "qa",
            "authMethod": "privateKey", "jumpHostId": jump_host_id
        }))
        .unwrap()
    }

    #[test]
    fn host_observations_classify_addresses_and_survive_reopening_the_library() {
        let dir =
            std::env::temp_dir().join(format!("ternway-host-details-{}", uuid::Uuid::new_v4()));
        let path = dir.join("state.sqlite");
        let vault = dir.join("vault");
        let store = Store::open(&path, &vault).unwrap();
        let server = store
            .save_server(&draft(None, "45.33.32.155", None))
            .unwrap();
        assert!(server.host_info.is_none());
        let route = route_key(&store, &server).unwrap();
        let now = Utc::now();
        let output = "os\tIgnore login banner\n__TERNWAY_HOST_DETAILS_V1__\n\
            hostname\tfixture-linux\nos\tUbuntu fixture\ncores\t4\nmemory\t123456\n\
            address\teth0\t192.168.10.20/24\naddress\teth1\t100.70.10.21/32\n\
            address\teth0\t2001:4860::1234/64\naddress\tlo\t127.0.0.1/8\n\
            address\teth0\tfe80::2%eth0\naddress\tutun4\t100.77.66.55/32\n\
            ssh\t192.168.10.20\ntailscale\t100.77.66.55\n";
        let info = parse_probe(output, &server, now).unwrap();
        assert_eq!(info.os.as_deref(), Some("Ubuntu fixture"));
        assert_eq!(info.cpu_cores, Some(4));
        assert_eq!(info.addresses.len(), 5);
        assert!(info
            .addresses
            .iter()
            .any(|item| item.address.to_string() == "100.70.10.21"
                && item.kind == AddressKind::Internal));
        assert!(info
            .addresses
            .iter()
            .any(|item| item.kind == AddressKind::Tailscale
                && item.interface.as_deref() == Some("utun4")));
        assert!(info.addresses.iter().any(
            |item| item.address.to_string() == server.host && item.kind == AddressKind::Public
        ));
        assert!(parse_probe("remote command unsupported", &server, now).is_err());
        let mut saved = info.clone();
        saved.public_egress = Some(PublicEgress {
            address: "45.33.32.156".parse().unwrap(),
            checked_at: now,
        });
        store_observation(&store, &server.id, &route, saved.clone()).unwrap();
        assert_eq!(
            store.list_servers().unwrap()[0].host_info,
            Some(saved.clone())
        );

        let mut newer = info;
        newer.observed_at = now + TimeDelta::seconds(1);
        newer.hostname = Some("new-hostname".into());
        let updated = store_observation(&store, &server.id, &route, newer).unwrap();
        assert_eq!(updated.public_egress, saved.public_egress);
        assert_eq!(
            store_observation(&store, &server.id, &route, saved).unwrap(),
            updated
        );
        drop(store);

        let store = Store::open(&path, &vault).unwrap();
        assert_eq!(
            store.get_server(&server.id).unwrap().host_info,
            Some(updated.clone())
        );
        store
            .rename_server(&server.id, "Renamed connection")
            .unwrap();
        assert_eq!(
            store.get_server(&server.id).unwrap().host_info,
            Some(updated.clone())
        );
        store
            .save_server(&draft(Some(&server.id), "example.test", None))
            .unwrap();
        assert!(store.get_server(&server.id).unwrap().host_info.is_none());
        assert!(store_observation(&store, &server.id, &route, updated).is_err());
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn changing_a_bastion_discards_observations_of_hosts_reached_through_it() {
        let dir = std::env::temp_dir().join(format!("ternway-host-route-{}", uuid::Uuid::new_v4()));
        let store = Store::open(&dir.join("state.sqlite"), &dir.join("vault")).unwrap();
        let bastion = store.save_server(&draft(None, "bastion", None)).unwrap();
        let host = store
            .save_server(&draft(None, "routed", Some(&bastion.id)))
            .unwrap();
        let route = route_key(&store, &host).unwrap();
        let info = parse_probe(
            "__TERNWAY_HOST_DETAILS_V1__\nhostname\trouted\n",
            &host,
            Utc::now(),
        )
        .unwrap();
        store_observation(&store, &host.id, &route, info.clone()).unwrap();
        store
            .save_server(&draft(Some(&bastion.id), "new-bastion", None))
            .unwrap();
        assert!(store.get_server(&host.id).unwrap().host_info.is_none());
        assert!(store_observation(&store, &host.id, &route, info).is_err());
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }
}
