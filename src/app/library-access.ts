import { icon } from "../icons";
import type { ServerProfile, TunnelConfig } from "../types";
import { escapeHtml } from "./format";
import { state } from "./state";

export function quoteShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function forwardHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

function tunnelSpec(tunnel: TunnelConfig): string {
  const bind = `${forwardHost(tunnel.bindHost)}:${tunnel.bindPort}`;
  return tunnel.kind === "socks" ? bind : `${bind}:${forwardHost(tunnel.targetHost)}:${tunnel.targetPort}`;
}

function sshEndpoint(host: ServerProfile): string {
  return `${host.username}@${forwardHost(host.host)}`;
}

export function tunnelCommand(tunnel: TunnelConfig, host: ServerProfile, hosts: readonly ServerProfile[]): string {
  const flag = tunnel.kind === "local" ? "-L" : tunnel.kind === "remote" ? "-R" : "-D";
  const options = ["ssh", "-N", "-o", "ExitOnForwardFailure=yes", flag, quoteShell(tunnelSpec(tunnel))];
  if (host.openSsh) {
    if (host.openSsh.configPath) options.push("-F", quoteShell(host.openSsh.configPath));
    if (host.openSsh.certificatePath) options.push("-o", quoteShell(`CertificateFile="${host.openSsh.certificatePath}"`));
    if (host.openSsh.identityPath) options.push("-i", quoteShell(host.openSsh.identityPath));
    if (host.openSsh.forwardAgent !== undefined) options.push(host.openSsh.forwardAgent ? "-A" : "-a");
    options.push("--", quoteShell(host.openSsh.alias));
  } else {
    const jumps: string[] = [];
    const seen = new Set([host.id]);
    let jump = hosts.find(candidate => candidate.id === host.jumpHostId);
    while (jump && !seen.has(jump.id)) {
      seen.add(jump.id);
      jumps.unshift(`${sshEndpoint(jump)}:${jump.port}`);
      jump = hosts.find(candidate => candidate.id === jump?.jumpHostId);
    }
    if (jumps.length) options.push("-J", quoteShell(jumps.join(",")));
    if (host.keyPath) options.push("-i", quoteShell(host.keyPath));
    if (host.port !== 22) options.push("-p", String(host.port));
    options.push("--", quoteShell(sshEndpoint(host)));
  }
  return options.join(" ");
}

export function renderForwardingLibrary(): string {
  const hosts = state.snapshot.servers;
  return `<section class="workspace-home library-access" aria-label="Port forwarding">
    <div class="workspace-home-intro"><h1 tabindex="-1">Port forwarding</h1>
      <div class="row-actions"><button type="button" class="button button-quiet" data-action="refresh-forwarding">${icon("refresh")} Refresh</button>
      <button type="button" class="button button-primary" data-action="new-tunnel"${hosts.length ? "" : " disabled"}>${icon("plus")} New rule</button></div></div>
    ${state.libraryTunnelsLoading ? '<p role="status">Reading forwarding rules…</p>' :
      state.tunnels.length ? `<div class="forwarding-rules">${state.tunnels.map(tunnel => {
        const host = hosts.find(candidate => candidate.id === tunnel.serverId);
        const status = state.tunnelStatuses.find(entry => entry.id === tunnel.id);
        const id = escapeHtml(tunnel.id);
        const kind = tunnel.kind === "local" ? "Local" : tunnel.kind === "remote" ? "Remote" : "SOCKS5";
        const bind = `${forwardHost(tunnel.bindHost)}:${tunnel.bindPort}`;
        const target = `${forwardHost(tunnel.targetHost)}:${tunnel.targetPort}`;
        const route = tunnel.kind === "socks" ? `This device ${bind} → SOCKS5 via ${host?.name ?? "SSH host"}`
          : tunnel.kind === "local" ? `This device ${bind} → ${host?.name ?? "SSH host"} ${target}`
            : `${host?.name ?? "SSH host"} ${bind} → This device ${target}`;
        const command = host ? tunnelCommand(tunnel, host, hosts) : "";
        const start = status?.running ? "Stop" : "Start";
        return `<article class="panel forwarding-rule"><div class="forwarding-rule-heading">
          <div><h2>${escapeHtml(tunnel.name)}</h2><p>${kind} · ${status?.running ? "Running" : status?.error ? "Failed" : "Stopped"}</p></div>
          <div class="row-actions">
            <button type="button" class="button button-quiet" data-tunnel-toggle="${id}" data-tunnel-running="${Boolean(status?.running)}">${icon(status?.running ? "stop" : "play")} ${start}</button>
            <button type="button" class="icon-button" data-tunnel-edit="${id}" aria-label="Edit ${escapeHtml(tunnel.name)}">${icon("edit")}</button>
            <button type="button" class="icon-button" data-tunnel-delete="${id}" aria-label="Delete ${escapeHtml(tunnel.name)}">${icon("trash")}</button></div>
          </div><p class="forwarding-route">${escapeHtml(route)}</p>
          ${status?.error ? `<p class="inline-error">${escapeHtml(status.error)}</p>` : ""}
          ${command ? `<details><summary>OpenSSH command</summary><div class="forwarding-command"><code>${escapeHtml(command)}</code><button type="button" class="icon-button" data-action="copy-host-address" data-address="${escapeHtml(command)}" aria-label="Copy OpenSSH command">${icon("copy")}</button></div></details>` : ""}</article>`;
      }).join("")}</div>` : '<p class="hosts-empty">No forwarding rules saved.</p>'}
  </section>`;
}

function hostNames(hosts: readonly ServerProfile[]): string {
  return hosts.length ? hosts.map(host => host.name).join(", ") : "No assigned hosts";
}

export function renderKeysLibrary(): string {
  const { identities, sshKeys, servers } = state.snapshot;
  const linkedCertificates = servers.filter(host => host.openSsh?.certificatePath);
  return `<section class="workspace-home library-access" aria-label="SSH keys">
    <div class="workspace-home-intro"><h1 tabindex="-1">Keys</h1><div class="row-actions"><button type="button" class="button button-quiet" data-action="manage-identities">${icon("key")} Agent identities</button><button type="button" class="button button-primary" data-action="generate-ssh-key">${icon("plus")} Generate key</button></div></div>
    <section class="access-group"><h2>SSH agents</h2>
      ${identities.length ? `<div class="panel access-rows">${identities.map(identity => `<div><div><strong>${escapeHtml(identity.name)}</strong><small>${escapeHtml(identity.reference)}</small></div><p>${escapeHtml(hostNames(servers.filter(server => server.identityId === identity.id)))}</p></div>`).join("")}</div>`
        : '<p class="hosts-empty">No saved agent identities. Add your system agent or enter its socket path.</p>'}
    </section>
    <section class="access-group"><h2>Local SSH keys</h2>
      ${sshKeys.length ? `<div class="panel access-rows">${sshKeys.map(key => `<div><div><strong>${escapeHtml(key.name)}</strong><small>${escapeHtml(key.kind)}</small></div><p>${escapeHtml(hostNames(servers.filter(server => server.keyPath === key.path || server.openSsh?.identityPath === key.path)))}</p>
          <button type="button" class="button button-quiet" data-action="inspect-local-key" data-key-path="${escapeHtml(key.path)}">Fingerprint</button></div>`).join("")}</div>`
        : '<p class="hosts-empty">No private key files found in ~/.ssh.</p>'}
    </section>
    ${linkedCertificates.length ? `<section class="access-group"><h2>OpenSSH certificates</h2><div class="panel access-rows">${linkedCertificates.map(host => `<div><div><strong>${escapeHtml(host.name)}</strong><small>${escapeHtml(host.openSsh!.certificatePath!)}</small></div>
        <button type="button" class="button button-quiet" data-action="inspect-local-key" data-key-path="${escapeHtml(host.openSsh!.certificatePath!)}" data-certificate="true">Certificate details</button></div>`).join("")}</div></section>` : ""}
  </section>`;
}
