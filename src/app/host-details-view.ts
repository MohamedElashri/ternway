import type { HostAddress, ServerProfile } from "../types.ts";
import { icon } from "../icons.ts";
import { escapeHtml, formatBytes, formatDate } from "./format.ts";

export function hostDetailsSummary(server: ServerProfile): string {
  const info = server.hostInfo;
  if (!info) return "";
  const address = info.addresses.find(item => item.kind === "tailscale")
    ?? info.addresses.find(item => item.kind === "internal")
    ?? info.addresses[0];
  return [info.os, address?.address ?? info.publicEgress?.address].filter(Boolean).join(" · ");
}

export function hostEndpoint(server: ServerProfile): string {
  if (server.authMethod === "openSsh") return server.openSsh?.alias || server.host;
  const host = server.host.includes(":") && !server.host.startsWith("[") && server.port !== 22 ? `[${server.host}]` : server.host;
  return `${server.username}@${host}${server.port === 22 ? "" : `:${server.port}`}`;
}

function copyButton(value: string): string {
  const text = escapeHtml(value);
  return `<button type="button" class="icon-button host-copy" data-action="copy-host-address" data-address="${text}" aria-label="Copy ${text}" title="Copy">${icon("copy")}</button>`;
}

function addressGroup(title: string, addresses: HostAddress[]): string {
  if (!addresses.length) return "";
  return `<div class="host-address-group">
    <h4>${title}</h4>
    <ul>${addresses.map(item => `<li><code>${escapeHtml(item.address)}</code>${item.interface ? `<span>${escapeHtml(item.interface)}</span>` : ""}${copyButton(item.address)}</li>`).join("")}</ul>
  </div>`;
}

export function renderRemoteHostContent(server: ServerProfile): string {
  const info = server.hostInfo;
  const details = [
    ["SSH endpoint", hostEndpoint(server)],
    ["Hostname", info?.hostname],
    ["Operating system", info?.os],
    ["Kernel", info?.kernel],
    ["Architecture", info?.architecture],
    ["CPU cores", info?.cpuCores],
    ["Memory", info?.memoryBytes ? formatBytes(info.memoryBytes) : ""],
  ];
  const network = info ? [
    addressGroup("Tailscale", info.addresses.filter(item => item.kind === "tailscale")),
    addressGroup("Internal addresses", info.addresses.filter(item => item.kind === "internal")),
    addressGroup("Public addresses", info.addresses.filter(item => item.kind === "public")),
    info.publicEgress ? `<div class="host-address-group"><h4>Public egress IP</h4>
      <ul><li><code>${escapeHtml(info.publicEgress.address)}</code><span>Checked ${escapeHtml(formatDate(info.publicEgress.checkedAt))}</span>${copyButton(info.publicEgress.address)}</li></ul></div>` : "",
  ].join("") : "";
  return `<section class="host-overview" aria-label="System details">
    <dl>${details.filter(([, value]) => value).map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>
    ${info ? `<p class="host-observation">Last observed <time datetime="${escapeHtml(info.observedAt)}">${escapeHtml(formatDate(info.observedAt))}</time></p>`
      : `<p class="host-observation">Connect over SSH or refresh to collect system details.</p>`}
  </section>
  ${network ? `<section class="host-network" aria-label="Network addresses">${network}</section>`
    : info ? '<p class="host-observation">The host reported no network addresses.</p>' : ""}`;
}
