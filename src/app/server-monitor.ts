import { invoke } from "@tauri-apps/api/core";
import { icon } from "../icons";
import type { ServerProfile } from "../types";
import { errorKind } from "./session";
import { errorText } from "./command-client";
import { escapeHtml, formatBytes, formatDate, formatDuration } from "./format";
import { monitorStatus, restoreMonitorPreferences, validThresholds, type MonitorCheck, type MonitorSample, type MonitorStatus } from "./monitor-model";
import { hostEndpoint } from "./host-details-view";
import { hostHealth, root, state } from "./state";
import { showToast } from "./toasts";

const history = new Map<string, MonitorCheck[]>();
const statusNames: Record<MonitorStatus, string> = {
  healthy: "Healthy", warning: "Warning", critical: "Critical", failed: "Can’t check", pending: "Not checked",
};
const filters = [["all", "All"], ["critical", "Critical"], ["warning", "Warning"], ["failed", "Can’t check"], ["watched", "Watched"]] as const;
let filter: typeof filters[number][0] = "all";
let selectedId: string | null = null;
let storedKey = "";
let preferences = restoreMonitorPreferences(null);
let timer: number | undefined;
let refreshing = false;
let checkingId: string | null = null;

export function selectMonitoredHost(id: string): void {
  selectedId = id;
  filter = "all";
}

function currentPreferences() {
  const key = `ternway-server-monitor:${state.librarySelection.activeId ?? "default"}`;
  if (key !== storedKey) {
    storedKey = key;
    try { preferences = restoreMonitorPreferences(localStorage.getItem(key)); }
    catch { preferences = restoreMonitorPreferences(null); }
    history.clear();
  }
  return preferences;
}

function storePreferences() {
  try { localStorage.setItem(storedKey, JSON.stringify(preferences)); }
  catch { showToast("Monitor preferences could not be saved for the next window.", "info"); }
}

const percent = (value: number | null | undefined): string => value == null ? "—" : `${Math.round(value)}%`;
const checkTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function checkedAt(check: MonitorCheck | undefined): string {
  if (!check) return "—";
  const date = new Date(check.at);
  const iso = date.toISOString();
  return `<time datetime="${iso}" title="${escapeHtml(formatDate(iso))}">${escapeHtml(checkTime.format(date))}</time>`;
}

function renderHistory(checks: readonly MonitorCheck[]): string {
  return checks.length ? `<span class="monitor-history" aria-label="Recent check history">${checks.map(check => {
    const status = monitorStatus(check, preferences);
    const label = escapeHtml(`${statusNames[status]} · ${formatDate(new Date(check.at).toISOString())}`);
    return `<span class="monitor-check" data-status="${status}" role="img" aria-label="${label}" title="${label}"></span>`;
  }).join("")}</span>` : "—";
}

function renderHostDetail(host: ServerProfile): string {
  const check = history.get(host.id)?.at(-1);
  const sample = check && "sample" in check ? check.sample : undefined;
  return `<aside class="panel monitor-detail">
    <div class="utility-panel-heading"><h2>${escapeHtml(host.name)}</h2><button type="button" class="icon-button" data-action="monitor-close" aria-label="Close host metrics">${icon("close")}</button></div>
    <p class="utility-muted">${escapeHtml(hostEndpoint(host))}${sample?.hostname ? ` · ${escapeHtml(sample.hostname)}` : ""}</p>
    ${check && "error" in check ? `<p class="monitor-error">${escapeHtml(check.error)}</p>` : ""}
    ${sample ? `<dl class="monitor-metrics"><div><dt>Uptime</dt><dd>${sample.uptimeSeconds == null ? "—" : formatDuration(sample.uptimeSeconds)}</dd></div><div><dt>Temperature</dt><dd>${sample.temperatureC == null ? "—" : `${sample.temperatureC.toFixed(1)} °C`}</dd></div>
      <div><dt>Memory</dt><dd>${sample.memory ? `${formatBytes(sample.memory.usedBytes)} / ${formatBytes(sample.memory.totalBytes)}` : "—"}</dd></div><div><dt>Swap</dt><dd>${sample.swap ? `${formatBytes(sample.swap.usedBytes)} / ${formatBytes(sample.swap.totalBytes)}` : "—"}</dd></div></dl>
      ${sample.disks.length ? `<h3>Filesystems</h3><ul class="monitor-filesystems">${sample.disks.map(disk => `<li><strong>${escapeHtml(disk.mount)}</strong><span>${percent(disk.percent)} used · ${formatBytes(disk.availableBytes)} free</span></li>`).join("")}</ul>` : ""}` : ""}
    <div class="row-actions"><button type="button" class="button button-quiet" data-action="monitor-check" data-monitor-host="${escapeHtml(host.id)}"${refreshing ? " disabled" : ""}>${icon("refresh")} Check now</button><button type="button" class="button button-quiet" data-server-id="${escapeHtml(host.id)}">${icon("terminal")} Open terminal</button></div>
  </aside>`;
}

function renderMonitorRow(host: ServerProfile, watched: boolean, selected: boolean): string {
  const id = escapeHtml(host.id);
  const checks = history.get(host.id) ?? [];
  const check = checks.at(-1);
  const sample = check && "sample" in check ? check.sample : undefined;
  const status = monitorStatus(check, preferences);
  const disk = sample?.disks.find(disk => disk.mount === "/");
  return `<tr data-monitor-row="${id}"><td><button type="button" class="icon-button monitor-watch" data-action="monitor-watch" data-monitor-host="${id}" aria-label="Watch ${escapeHtml(host.name)}" aria-pressed="${watched}">${icon("star")}</button></td>
    <td><button type="button" class="utility-item-button" data-action="monitor-detail" data-monitor-host="${id}" aria-pressed="${selected}"><strong>${escapeHtml(host.name)}</strong><small>${escapeHtml(hostEndpoint(host))}</small></button></td>
    <td><span class="monitor-status" data-status="${status}">${checkingId === host.id ? "Checking…" : statusNames[status]}</span></td><td>${percent(sample?.cpuPercent)}</td><td>${percent(sample?.memory?.percent)}</td><td>${percent(sample?.swap?.percent)}</td><td>${percent(disk?.percent)}</td><td>${sample?.load?.toFixed(2) ?? "—"}</td><td>${renderHistory(checks)}</td><td>${checkedAt(check)}</td></tr>`;
}

function renderRows(): string {
  const watched = new Set(preferences.watched);
  const hosts = state.snapshot.servers.filter(host => {
    if (filter === "all") return true;
    if (filter === "watched") return watched.has(host.id);
    return monitorStatus(history.get(host.id)?.at(-1), preferences) === filter;
  });
  const selected = hosts.find(host => host.id === selectedId);
  return `<div class="utility-table-layout${selected ? " has-detail" : ""}"><div class="panel table-panel"><div class="table-scroll" tabindex="0" role="region" aria-label="Server health measurements"><table class="monitor-table">
    <thead><tr><th>Watch</th><th>Host</th><th>Status</th><th>CPU</th><th>RAM</th><th>Swap</th><th>Disk</th><th>Load</th><th>Last 24 checks</th><th>Last checked</th></tr></thead><tbody>
    ${hosts.map(host => renderMonitorRow(host, watched.has(host.id), selected?.id === host.id)).join("") || `<tr><td colspan="10" class="empty-table">${state.snapshot.servers.length ? "No hosts match this filter." : "Save an SSH host to start checking its health."}</td></tr>`}</tbody></table></div></div>
    ${selected ? renderHostDetail(selected) : ""}</div>`;
}

export function renderServerMonitor(): string {
  const options = currentPreferences();
  const watched = state.snapshot.servers.filter(host => options.watched.includes(host.id)).length;
  return `<section class="workspace-home library-utility" aria-label="Server monitor">
    <div class="workspace-home-intro"><h1 tabindex="-1">Server monitor</h1>
      <div class="row-actions"><button type="button" class="button button-quiet" data-action="monitor-auto" aria-pressed="${timer !== undefined}">Auto-check ${timer !== undefined ? "on" : "off"}</button>
      <button type="button" class="button button-primary" data-action="monitor-refresh"${!watched || refreshing ? " disabled" : ""}>${icon("refresh")} Refresh watched</button></div></div>
    <p class="utility-muted">Auto-check polls watched hosts every minute while this window is open. Thresholds cover CPU, RAM, swap, and the root filesystem.</p>
    <div class="utility-toolbar"><div class="row-actions" role="group" aria-label="Filter by monitor status">
      ${filters.map(([id, label]) => `<button type="button" class="button button-quiet" data-action="monitor-filter" data-monitor-filter="${id}" aria-pressed="${filter === id}">${label}</button>`).join("")}
      </div><details class="monitor-thresholds"><summary>Thresholds</summary><form data-form="monitor-thresholds">
        <label class="field"><span>Warning (%)</span><input name="warning" type="number" min="1" max="99" value="${options.warning}" required/></label>
        <label class="field"><span>Critical (%)</span><input name="critical" type="number" min="2" max="100" value="${options.critical}" required/></label>
        <button class="button button-quiet" type="submit">Apply</button></form></details></div>
    <div data-monitor-results>${renderRows()}</div>
  </section>`;
}

function refreshView(): void {
  const results = root.querySelector("[data-monitor-results]");
  if (!results) return;
  const active = document.activeElement;
  const button = active instanceof HTMLButtonElement && results.contains(active) ? active : undefined;
  const previous = results.querySelector(".table-scroll");
  const scroll = previous ? { left: previous.scrollLeft, top: previous.scrollTop } : null;
  results.innerHTML = renderRows();
  const table = results.querySelector<HTMLElement>(".table-scroll");
  if (table && scroll) { table.scrollLeft = scroll.left; table.scrollTop = scroll.top; }
  if (button) {
    [...results.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].find(next =>
      next.dataset.action === button.dataset.action && next.dataset.monitorHost === button.dataset.monitorHost
        && next.dataset.serverId === button.dataset.serverId)?.focus({ preventScroll: true });
  }
  refreshControls();
}

function refreshControls(): void {
  const refresh = root.querySelector<HTMLButtonElement>('[data-action="monitor-refresh"]');
  if (refresh) refresh.disabled = refreshing || !state.snapshot.servers.some(host => preferences.watched.includes(host.id));
  const check = root.querySelector<HTMLButtonElement>('.monitor-detail [data-action="monitor-check"]');
  if (check) check.disabled = refreshing;
}

function showMonitorDetail(id: string | null): void {
  const layout = root.querySelector("[data-monitor-results] > .utility-table-layout");
  if (!layout) return;
  const previous = layout.querySelector<HTMLButtonElement>('[data-action="monitor-detail"][aria-pressed="true"]');
  const host = id ? state.snapshot.servers.find(item => item.id === id) : undefined;
  const next = host ? layout.querySelector<HTMLButtonElement>(`[data-action="monitor-detail"][data-monitor-host="${CSS.escape(host.id)}"]`) : null;
  if (previous !== next) {
    previous?.setAttribute("aria-pressed", "false");
    next?.setAttribute("aria-pressed", "true");
  }
  const detail = layout.querySelector(".monitor-detail");
  const restoreFocus = detail?.contains(document.activeElement);
  layout.classList.toggle("has-detail", Boolean(next));
  if (host && next) {
    const html = renderHostDetail(host);
    if (detail) detail.outerHTML = html;
    else layout.insertAdjacentHTML("beforeend", html);
  } else {
    detail?.remove();
  }
  if (restoreFocus) (next ?? previous)?.focus({ preventScroll: true });
}

function refreshHostRow(host: ServerProfile): void {
  const results = root.querySelector("[data-monitor-results]");
  if (!results) return;
  if (filter !== "all" && filter !== "watched") { refreshView(); return; }
  const watched = preferences.watched.includes(host.id);
  const selector = `[data-monitor-row="${CSS.escape(host.id)}"]`;
  const row = results.querySelector<HTMLElement>(selector);
  if (!row) return;
  const focused = document.activeElement as HTMLElement | null;
  const action = focused && row.contains(focused) ? focused.dataset.action : undefined;
  row.outerHTML = renderMonitorRow(host, watched, host.id === selectedId);
  if (action) results.querySelector<HTMLButtonElement>(`${selector} [data-action="${CSS.escape(action)}"]`)?.focus({ preventScroll: true });
  const detail = host.id === selectedId ? results.querySelector(".monitor-detail") : null;
  if (detail) detail.outerHTML = renderHostDetail(host);
}


export function saveMonitorThresholds(form: HTMLFormElement): void {
  const data = new FormData(form);
  const warning = Number(data.get("warning"));
  const critical = Number(data.get("critical"));
  if (!validThresholds(warning, critical)) {
    showToast("Critical must be higher than warning, with both between 1 and 100.", "info");
    return;
  }
  Object.assign(currentPreferences(), { warning, critical });
  storePreferences();
  form.closest("details")?.removeAttribute("open");
  refreshView();
}

function monitorError(error: unknown): string {
  switch (errorKind(error)) {
    case "sshPasswordRequired": return "A password is required. Open the host’s terminal to authenticate.";
    case "hostKeyUnknown":
    case "hostKeyMismatch": return "Open the host’s terminal to review its SSH host key.";
    case "masterPasswordRequired":
    case "masterPasswordSetupRequired": return "Unlock saved credentials before checking this host.";
    default: return errorText(error);
  }
}

async function checkHost(host: ServerProfile): Promise<void> {
  const operationId = crypto.randomUUID();
  const libraryId = state.librarySelection.activeId;
  checkingId = host.id;
  const status = root.querySelector(`[data-monitor-row="${CSS.escape(host.id)}"] .monitor-status`);
  if (status) status.textContent = "Checking…";
  let timedOut = false;
  const timeout = window.setTimeout(() => {
    timedOut = true;
    void invoke("cancel_operation", { operationId }).catch(() => undefined);
  }, 15_000);
  let check: MonitorCheck;
  try {
    const sample = await invoke<MonitorSample>("get_monitor_sample", { serverId: host.id, operationId });
    check = { at: Date.now(), sample };
  } catch (error) {
    check = { at: Date.now(), error: timedOut ? "The monitoring check timed out." : monitorError(error) };
  } finally {
    window.clearTimeout(timeout);
    checkingId = null;
  }
  const current = state.snapshot.servers.find(item => item.id === host.id);
  if (!current || libraryId !== state.librarySelection.activeId || current.host !== host.host || current.port !== host.port || current.username !== host.username) return;
  history.set(host.id, [...(history.get(host.id) ?? []).slice(-23), check]);
  if ("sample" in check) hostHealth.set(host.id, {
    memory: check.sample.memory?.percent, disk: check.sample.disks.find(disk => disk.mount === "/")?.percent,
  });
  refreshHostRow(current);
}

async function refreshHosts(id?: string, automatic = false): Promise<void> {
  if (refreshing) return;
  const options = currentPreferences();
  const watched = new Set(options.watched);
  const hosts = state.snapshot.servers.filter(host => id ? id === host.id : watched.has(host.id));
  refreshing = true;
  refreshControls();
  try {
    for (const host of hosts) {
      if (automatic && timer === undefined) break;
      if (id || preferences.watched.includes(host.id)) await checkHost(host);
    }
  } finally {
    refreshing = false;
    refreshControls();
  }
}

export async function serverMonitorAction(action: string, button: HTMLElement): Promise<void> {
  const id = button.dataset.monitorHost;
  switch (action) {
    case "monitor-auto":
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      } else {
        if (!state.snapshot.servers.some(host => currentPreferences().watched.includes(host.id))) {
          showToast("Watch a host to enable automatic checks.", "info");
          break;
        }
        timer = window.setInterval(() => { void refreshHosts(undefined, true); }, 60_000);
        void refreshHosts(undefined, true);
      }
      button.textContent = `Auto-check ${timer === undefined ? "off" : "on"}`;
      button.setAttribute("aria-pressed", String(timer !== undefined));
      break;
    case "monitor-refresh": await refreshHosts(); break;
    case "monitor-check": if (id) await refreshHosts(id); break;
    case "monitor-watch":
      if (id) {
        const options = currentPreferences();
        options.watched = options.watched.includes(id) ? options.watched.filter(host => host !== id) : [...options.watched, id];
        storePreferences();
        const host = state.snapshot.servers.find(item => item.id === id);
        if (filter === "watched") refreshView();
        else if (host) { refreshHostRow(host); refreshControls(); }
      }
      break;
    case "monitor-detail":
    case "monitor-close":
      selectedId = action === "monitor-detail" ? id ?? null : null;
      showMonitorDetail(selectedId);
      break;
    case "monitor-filter": {
      const next = filters.find(([value]) => value === button.dataset.monitorFilter);
      if (next) filter = next[0];
      root.querySelectorAll<HTMLElement>("[data-monitor-filter]").forEach(element =>
        element.setAttribute("aria-pressed", String(element.dataset.monitorFilter === filter)));
      refreshView();
      break;
    }
  }
}
