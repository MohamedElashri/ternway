import { icon } from "../icons.ts";
import { escapeHtml } from "./format.ts";
import { listeningEndpoint } from "./ports.ts";
import type { ServiceShortcut, ServiceShortcutEntry } from "../types.ts";

export function desktopProtocol(scheme: ServiceShortcut["scheme"]): boolean {
  return scheme === "rdp" || scheme === "vnc";
}

export type ShortcutDraft = Pick<ServiceShortcut, "name" | "scheme" | "path" | "targetHost"> & {
  id?: string;
  targetPort: string;
};

export interface ShortcutDialog {
  serverId: string;
  items?: ServiceShortcutEntry[];
  draft?: ShortcutDraft;
  error?: string;
  busy?: boolean;
}

export function endpointForService(address: string): { host: string; port: number } | null {
  const endpoint = listeningEndpoint(address);
  if (endpoint && /^(?:\[::\]|::):/.test(address.trim())) endpoint.host = "::1";
  return endpoint;
}

export function publishedTcpPorts(ports: string): { address: string; port: number }[] {
  const mapped = new Set<string>();
  const entries = ports.split(",").flatMap(item => {
    const match = /^(.+)->\d+\/tcp$/i.exec(item.trim());
    if (!match) return [];
    const address = match[1].trim();
    const endpoint = endpointForService(address);
    if (!endpoint || mapped.has(address)) return [];
    mapped.add(address);
    return [{ address, port: endpoint.port }];
  });
  // Prefer IPv4 loopback when a runtime publishes the same port on both wildcard families.
  return entries.filter(item => !/^(?:\[::\]|::):/.test(item.address) || !mapped.has(`0.0.0.0:${item.port}`));
}

function shortcutList(dialog: ShortcutDialog): string {
  if (!dialog.items) return dialog.error ? "" : '<p role="status">Loading service shortcuts…</p>';
  if (!dialog.items.length) return '<p>No service or desktop shortcuts saved for this connection.</p>';
  return `<div class="shortcut-list">${dialog.items.map(item => {
    const id = escapeHtml(item.id);
    const name = escapeHtml(item.name);
    const host = item.targetHost.includes(":") ? `[${item.targetHost}]` : item.targetHost;
    const desktop = desktopProtocol(item.scheme);
    const target = escapeHtml(`${item.scheme}://${host}:${item.targetPort}${desktop ? "" : item.path}`);
    const disabled = dialog.busy ? "disabled" : "";
    return `<article class="shortcut-row"><div class="shortcut-row-copy"><strong>${name}</strong>
      <code class="row-subtitle" title="${target}">${target}</code>
      ${item.running ? '<span class="state-label good">Tunnel running</span>' : item.error ? `<small class="row-subtitle">${escapeHtml(item.error)}</small>` : ""}</div>
      <div class="row-actions">
        <button type="button" class="button small-button" data-action="open-service-shortcut" data-shortcut-id="${id}" aria-label="Open ${name} in ${desktop ? "desktop client" : "browser"}" ${disabled}>${icon("play")} Open</button>
        ${item.running ? `<button type="button" class="row-action" data-action="stop-service-shortcut" data-shortcut-id="${id}" aria-label="Stop tunnel for ${name}" title="Stop tunnel" ${disabled}>${icon("stop")}</button>` : ""}
        <button type="button" class="row-action" data-action="save-service-launch" data-shortcut-id="${id}" aria-label="Create desktop shortcut for ${name}" title="Create desktop shortcut" ${disabled}>${icon("plus")}</button>
        <button type="button" class="row-action" data-action="edit-service-shortcut" data-shortcut-id="${id}" aria-label="Edit ${name}" title="Edit" ${disabled}>${icon("edit")}</button>
        <button type="button" class="row-action danger" data-action="delete-service-shortcut" data-shortcut-id="${id}" aria-label="Delete ${name}" title="Delete" ${disabled}>${icon("trash")}</button>
      </div></article>`;
  }).join("")}</div>`;
}

export function renderShortcutDialogBody(dialog: ShortcutDialog): string {
  const warning = dialog.error ? `<div class="inline-error" role="alert">${escapeHtml(dialog.error)}</div>` : "";
  const disabled = dialog.busy ? "disabled" : "";
  const draft = dialog.draft;
  if (!draft) return `<div class="modal-body form-stack" aria-busy="${Boolean(dialog.busy || (!dialog.items && !dialog.error))}">
    ${warning}${shortcutList(dialog)}
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Done</button>
      <button type="button" class="button button-primary" data-action="new-service-shortcut" ${disabled}>${icon("plus")} Add shortcut</button></div>
  </div>`;
  return `<form class="modal-body form-stack" data-form="service-shortcut" aria-busy="${Boolean(dialog.busy)}">
    ${warning}
    <fieldset class="shortcut-fields" ${disabled}>
      <label class="field"><span>Name</span><input name="name" required maxlength="160" value="${escapeHtml(draft.name)}" placeholder="Grafana" autofocus /></label>
      <div class="form-grid">
        <label class="field"><span>Remote host</span><input name="targetHost" required maxlength="253" value="${escapeHtml(draft.targetHost)}" /></label>
        <label class="field"><span>Remote port</span><input name="targetPort" type="number" min="1" max="65535" required value="${escapeHtml(draft.targetPort)}" /></label>
      </div>
      <div class="form-grid">
        <label class="field"><span>Protocol</span><select name="scheme"><option value="http" ${draft.scheme === "http" ? "selected" : ""}>HTTP</option><option value="https" ${draft.scheme === "https" ? "selected" : ""}>HTTPS</option><option value="rdp" ${draft.scheme === "rdp" ? "selected" : ""}>RDP</option><option value="vnc" ${draft.scheme === "vnc" ? "selected" : ""}>VNC</option></select></label>
        <label class="field" data-browser-path ${desktopProtocol(draft.scheme) ? "hidden" : ""}><span>Browser path</span><input name="path" ${desktopProtocol(draft.scheme) ? "disabled" : "required"} maxlength="2048" placeholder="/" value="${escapeHtml(draft.path)}" /></label>
      </div>
    </fieldset>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="cancel-service-shortcut" ${disabled}>Back</button>
      <button type="submit" class="button button-primary" ${disabled}>Save shortcut</button></div>
  </form>`;
}
