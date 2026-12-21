import { renderDirectoryMenu } from "../directory-bookmarks";
import { renderCommandResults } from "../command-results";
import { renderTerminalTab } from "../tab-view";
import { renderTabActions } from "../tab-menu";
import { renderTerminalControls } from "../terminal-controls";
import { renderReconnectAction } from "../terminal-reconnect";
import { icon } from "../../icons";
import type { ProcessInfo, RemoteFile, ServiceInfo } from "../../types";
import { leaves } from "../panes";
import { groupTitle } from "../terminal";
import type { TerminalGroup } from "../types";
import { escapeHtml, formatBytes, formatDate, formatDuration, meter } from "../format";
import { renderViewLoading } from "../render";
import { activeCapabilities, activeServer, activeTerminalGroup, activeTerminalGroups, directoryHistories, isLocalWorkspace, quickMode, state } from "../state";
import type { DashboardCardName } from "../types";
import { renderUnsupported } from "./admin";
import { workspaceMenu, workspaceMenuItem } from "../workspace-menu";
import { remoteFileSelection, renderFileSelectionActions, renderLocalFiles } from "../file-panes";
import { filterFileTable } from "../file-row-filter";

export function renderDashboard(): string {
  if (!state.dashboard) return renderViewLoading();
  const { profile, cpu, memory, storage, uptime, network } = state.dashboard;
  const primaryDisk = storage?.disks.find(disk => disk.mount === "/");
  const cap = profile?.capabilities;
  const metric = (key: DashboardCardName, label: string, glyph: string, value?: string, detail?: string, percentage?: number) => value === undefined
    ? renderDashboardPlaceholder("div", "stat-card", label, key)
    : `<section class="stat-card"><h3 class="overview-metric-name">${icon(glyph)} ${label}</h3><div class="stat-value">${escapeHtml(value)}</div><p class="stat-meta">${escapeHtml(detail ?? "")}</p>${percentage === undefined ? "" : meter(percentage)}</section>`;
  const report = (title: string, content: string, action = "") =>
    `<section class="panel overview-report"><div class="overview-report-head"><h3>${title}</h3>${action}</div><dl>${content}</dl></section>`;
  const row = (label: string, value: string, mono = false) =>
    `<div><dt>${escapeHtml(label)}</dt><dd${mono ? ' class="mono"' : ""}>${escapeHtml(value)}</dd></div>`;
  const currentMemory = memory?.memory;
  return `<div class="dashboard-grid">
    ${metric("cpu", "CPU", "cpu", cpu ? `${cpu.cpuPercent.toFixed(1)}%` : undefined, cpu ? `${cpu.cpuCores} cores · ${cpu.cpuModel}` : "", cpu?.cpuPercent)}
    ${metric("memory", "Memory", "memory", currentMemory ? formatBytes(currentMemory.usedBytes) : undefined, currentMemory ? `of ${formatBytes(currentMemory.totalBytes)} used` : "", currentMemory?.percent)}
    ${metric("storage", "System disk", "disk", primaryDisk ? formatBytes(primaryDisk.usedBytes) : storage ? "—" : undefined, primaryDisk ? `of ${formatBytes(primaryDisk.totalBytes)} used` : "Root mount unavailable", primaryDisk?.percent)}
    ${metric("uptime", "Uptime", "clock", uptime ? formatDuration(uptime.uptimeSeconds) : undefined, uptime ? `1 min load average ${uptime.loadAverages[0]?.toFixed(2) ?? "—"}` : "")}
    ${profile ? report("System", row("OS", profile.os) + row("Kernel", profile.kernel, true) + row("Architecture", profile.architecture, true) + row("Hostname", profile.hostname, true)) : renderDashboardPlaceholder("section", "panel overview-report", "System", "profile")}
    ${storage ? report("Mounted disks", storage.disks.slice(0, 5).map(disk => row(disk.mount, `${formatBytes(disk.availableBytes)} free · ${disk.percent.toFixed(0)}% used`)).join("") || row("Storage", "No mounts reported"), '<button class="text-button" data-view="disk">Disk usage</button>') : renderDashboardPlaceholder("section", "panel overview-report", "Mounted disks", "storage")}
    ${uptime ? report("Load averages", uptime.loadAverages.map((value, index) => row(`${[1, 5, 15][index]} minutes`, value.toFixed(2))).join("") + (memory ? row("Swap", `${formatBytes(memory.swap.usedBytes)} of ${formatBytes(memory.swap.totalBytes)} used`) : "")) : renderDashboardPlaceholder("section", "panel overview-report", "Load averages", "uptime")}
    ${network ? report("Network interfaces", network.interfaces.slice(0, 5).map(entry => row(entry.name, entry.addresses.join(" · ") || "No global address", true)).join("") || row("Network", "No interfaces reported"), cap?.networkTool ? '<button class="text-button" data-view="network">View ports</button>' : "") : renderDashboardPlaceholder("section", "panel overview-report", "Network interfaces", "network")}
    ${cap ? report("Server tools", row("Service manager", cap.systemd ? "systemd" : "Unavailable") + row("Containers", [cap.docker && "Docker", cap.podman && "Podman"].filter(Boolean).join(" · ") || "Unavailable") + row("Package manager", cap.packageManager || "Unavailable") + row("Log reader", cap.journalctl ? "journalctl" : cap.logread ? "logread" : "Files") + row("Cron", cap.cron ? "Available" : "Unavailable") + row("Elevated access", cap.root ? "Root" : cap.sudo ? "sudo" : "Unavailable")) : ""}
  </div>`;
}

export function renderDashboardPlaceholder(tag: "div" | "section", className: string, label: string, card: DashboardCardName): string {
  const error = state.dashboard?.errors[card];
  const content = error
    ? `<div class="dashboard-card-error"><span>${icon("info")}</span><div><strong>${escapeHtml(label)} is unavailable</strong><small>${escapeHtml(error)}</small></div></div>`
    : `<div class="dashboard-card-skeleton" role="status" aria-live="polite"><span class="dashboard-card-shimmer"></span><div><strong>${state.dashboard?.loading ? `Loading ${label}…` : `${label} unavailable`}</strong><small>${state.dashboard?.loading ? "Collecting the overview in one secure request." : "No data was reported by this server."}</small></div></div>`;
  return `<${tag} class="${className} dashboard-card-loading">${content}</${tag}>`;
}

export function renderCollectionFooter(hasMore: boolean, loaded: number, noun: string): string {
  if (!hasMore) return loaded ? `<div class="collection-footer"><span>All ${loaded} ${noun} loaded</span></div>` : "";
  return `<div class="collection-footer"><span>${loaded} ${noun} loaded</span><button class="button button-quiet small-button" data-action="load-more" ${state.activeOperation ? "disabled" : ""}>${state.activeOperation ? "Loading…" : `Load more ${noun}`}</button></div>`;
}

export function renderTerminal(): string {
  if (isLocalWorkspace()) return renderLocalTerminal();
  const current = state.terminalTabs.find((tab) => tab.id === state.activeTerminalTabId);
  const server = activeServer();
  const linked = server?.authMethod === "openSsh";
  const controls = renderTerminalControls(current?.remoteEditId ? undefined : current);
  return `<section class="terminal-workspace terminal-workspace-remote" aria-label="Remote terminal"><div class="terminal-session-bar">${renderTabStrip()}${controls}</div>${current ? `<div class="terminal-surface" data-terminal-surface="${current.id}"></div>` : `<div class="terminal-empty"><div class="terminal-empty-art">${icon("terminal")}</div><h2>${linked ? "Open an OpenSSH session." : "Open a terminal."}</h2><p>${linked ? "Your SSH configuration is read each time you connect." : "Connect to start an interactive shell."}</p><button class="button button-primary" data-action="new-terminal">${icon("terminalSmall")} Open terminal</button></div>`}</section>`;
}

/** The current workspace's terminal tabs and tab actions. */
export function renderTabStrip(): string {
  const groups = activeTerminalGroups();
  const activeGroup = activeTerminalGroup();
  const tabs = groups.map((group) => {
    const title = groupTitle(group);
    const active = group === activeGroup;
    return renderTerminalTab({ id: group.id, paneId: group.focusedId, label: title, active, status: leaves(group.root).every(id => state.terminalTabs.find(tab => tab.id === id)?.phase === "dormant") ? "saved" : groupExited(group) ? "closed" : "online", details: paneCount(group) });
  }).join("");
  return `<div class="tab-strip"><div class="terminal-tab-list" role="tablist" aria-label="Terminal tabs" data-tab-scroll>${tabs}</div><div class="tab-strip-tools"><button class="term-tab-new" data-action="new-terminal" title="New tab" aria-label="New tab">${icon("plus")}</button>${renderTabActions("terminal", groups.length > 0)}</div></div>`;
}

export const groupExited = (group: TerminalGroup): boolean =>
  leaves(group.root).every((id) => state.terminalTabs.find((tab) => tab.id === id)?.closed);

export function paneCount(group: TerminalGroup): string {
  const count = leaves(group.root).length;
  const broadcast = group.broadcast ? `<small class="broadcast-badge" title="Typing goes to every pane of this tab">broadcast</small>` : "";
  return `${broadcast}${count > 1 ? `<small class="pane-count">${count}</small>` : ""}`;
}

/** Local shells fill the content area below their tab strip. */
function renderLocalTerminal(): string {
  const current = state.terminalTabs.find(tab => tab.id === state.activeTerminalTabId);
  return `<section class="terminal-workspace terminal-workspace-local" aria-label="Local terminal"><div class="terminal-session-bar">${renderTabStrip()}${quickMode ? "" : renderTerminalControls(current, false)}</div>${current?.phase === "dormant" ? `<div class="terminal-meta"><span>Saved layout · session not started</span>${quickMode ? renderReconnectAction(current) : ""}</div>` : ""}${current ? '<div class="terminal-surface" data-terminal-surface></div>' : `<div class="terminal-empty"><div class="terminal-empty-art">${icon("terminal")}</div><h2>No local terminals open</h2><button class="button button-primary" data-action="new-terminal">${icon("plus")} New terminal</button></div>`}</section>`;
}

export function renderProcesses(): string {
  const rows = state.processes;
  return `<section class="panel table-panel"><div class="panel-head"><div><div class="panel-kicker">Live process table</div><h2>${rows.length} processes loaded</h2><p>Refreshes every 5 seconds · sorted by CPU</p></div><div class="table-head-actions"><span class="status-badge status-live"><i></i>Auto refresh</span><button class="icon-button" data-action="refresh" aria-label="Refresh processes" title="Refresh processes">${icon("refresh")}</button></div></div><div class="table-scroll tool-table-scroll has-row-actions" role="region" aria-label="Processes" tabindex="0"><table><thead><tr><th class="table-number">PID</th><th>Process / user</th><th class="table-number">CPU</th><th class="table-number">Memory</th><th class="table-number">RSS</th><th class="table-number">Runtime</th><th scope="col">Actions</th></tr></thead><tbody>${rows.length ? rows.map(renderProcessRow).join("") : `<tr><td colspan="7"><div class="empty-table">No processes were returned.</div></td></tr>`}</tbody></table></div>${renderCollectionFooter(state.processesHasMore, rows.length, "processes")}</section>`;
}

export function renderProcessRow(process: ProcessInfo): string {
  return `<tr><td class="table-number muted-text">${process.pid}</td><td><div class="process-name"><strong title="${escapeHtml(process.command)}">${escapeHtml(process.command)}</strong><small>${escapeHtml(process.user)}</small></div></td><td class="table-number"><span class="metric-number ${process.cpuPercent > 70 ? "hot" : ""}">${process.cpuPercent.toFixed(1)}%</span></td><td class="table-number"><span class="metric-number">${process.memoryPercent.toFixed(1)}%</span></td><td class="table-number muted-text">${formatBytes(process.rssBytes)}</td><td class="table-number muted-text">${formatDuration(process.runtimeSeconds)}</td><td><div class="row-actions"><button class="row-action" data-process-action="term" data-pid="${process.pid}" aria-label="Terminate process (SIGTERM)" title="Terminate process (SIGTERM)">${icon("stop")}</button><button class="row-action danger" data-process-action="kill" data-pid="${process.pid}" aria-label="Force kill process" title="Force kill process">${icon("close")}</button></div></td></tr>`;
}

export function renderServices(): string {
  const cap = activeCapabilities();
  if (cap && !cap.systemd) return renderUnsupported("systemd is not available on this server", "This machine did not report systemd. Systemd services are hidden until a compatible init system is detected.");
  return `<section class="panel table-panel"><div class="panel-head"><div><div class="panel-kicker">systemd service manager</div><h2>${state.services.length} units loaded</h2><p>Start, stop, reload, and inspect recent journal entries.</p></div><div class="table-head-actions"><span class="status-badge status-good"><i></i>systemd</span><button class="icon-button" data-action="refresh" aria-label="Refresh services" title="Refresh services">${icon("refresh")}</button></div></div><div class="service-filter"><span>${icon("search")}</span><input data-field="service-search" placeholder="Filter loaded services…"/><span class="service-count">${state.services.filter((service) => service.activeState === "active").length} active</span></div><div class="table-scroll has-row-actions" role="region" aria-label="Services" tabindex="0"><table><thead><tr><th>Unit</th><th>State</th><th>Description</th><th>Enabled</th><th scope="col">Actions</th></tr></thead><tbody>${state.services.length ? state.services.map(renderServiceRow).join("") : `<tr><td colspan="5"><div class="empty-table">No services returned.</div></td></tr>`}</tbody></table></div>${renderCollectionFooter(state.servicesHasMore, state.services.length, "services")}</section>`;
}

export function renderServiceRow(service: ServiceInfo): string {
  const good = service.activeState === "active";
  return `<tr data-service-row="${escapeHtml(service.name)}"><td><div class="unit-name"><span class="service-dot ${good ? "active" : service.activeState === "failed" ? "failed" : "idle"}"></span><strong>${escapeHtml(service.name)}</strong></div></td><td><span class="state-label ${good ? "good" : service.activeState === "failed" ? "bad" : "muted"}">${escapeHtml(service.activeState)} · ${escapeHtml(service.subState)}</span></td><td class="description-cell">${escapeHtml(service.description || "—")}</td><td class="muted-text">${service.enabled === undefined ? "—" : service.enabled ? "Enabled" : "Disabled"}</td><td><div class="row-actions service-actions">${good ? `<button class="row-action" data-service-action="stop" data-service="${escapeHtml(service.name)}" aria-label="Stop service" title="Stop service">${icon("stop")}</button>` : `<button class="row-action" data-service-action="start" data-service="${escapeHtml(service.name)}" aria-label="Start service" title="Start service">${icon("play")}</button>`}<button class="row-action" data-service-action="restart" data-service="${escapeHtml(service.name)}" aria-label="Restart service" title="Restart service">${icon("restart")}</button><button class="row-action" data-service-action="reload" data-service="${escapeHtml(service.name)}" aria-label="Reload service" title="Reload service">${icon("refresh")}</button><button class="row-action" data-service-details="${escapeHtml(service.name)}" aria-label="View service details" title="View service details">${icon("chevron")}</button></div></td></tr>`;
}

export function renderFiles(): string {
  const query = state.remoteFileSearch.toLowerCase();
  let count = 0;
  const rows = state.remoteFiles.map(file => {
    const matches = file.name.toLowerCase().includes(query);
    if (matches) count++;
    return renderFileRow(file, !matches);
  }).join("");
  const parts = state.remotePath.split("/").filter(Boolean);
  const crumbs = ["root", ...parts].map((name, index) => {
    if (index === parts.length) return `<span aria-current="location" title="${escapeHtml(state.remotePath)}">${escapeHtml(name)}</span>`;
    return `<button type="button" data-file-path="/${escapeHtml(parts.slice(0, index).join("/"))}">${escapeHtml(name)}</button>${icon("chevron")}`;
  }).join("");
  const upload = workspaceMenu("Upload files or folders", "upload",
    workspaceMenuItem("Upload files…", "file", 'data-action="upload-file"') +
    workspaceMenuItem("Upload folder…", "folder", 'data-action="upload-folder"'), "Upload", "button button-primary");
  const history = directoryHistories.get(state.activeWorkspaceTabId ?? "");
  return `<section class="files-workspace files-browser" aria-label="Files">
    ${renderFileSelectionActions()}
    <div class="files-panes">${renderLocalFiles()}<section class="files-side remote-files" aria-label="Remote files">
    <div class="file-pane-heading"><h2>${escapeHtml(activeServer()?.name ?? "Remote")}</h2></div>
    <div class="files-toolbar">
      <div class="file-path-controls">
        <button type="button" class="icon-button" data-action="file-back" aria-label="Back one remote directory" title="Back"${history?.target(-1) ? "" : " disabled"}>${icon("back")}</button>
        <button type="button" class="icon-button" data-action="file-forward" aria-label="Forward one remote directory" title="Forward"${history?.target(1) ? "" : " disabled"}>${icon("chevron")}</button>
        <nav class="breadcrumbs" aria-label="Remote path">${crumbs}</nav>
        <button type="button" class="icon-button" data-action="go-to-directory" aria-label="Go to remote folder" title="Go to remote folder">${icon("edit")}</button>
        <button type="button" class="icon-button file-parent" data-file-path="${escapeHtml(parentPath(state.remotePath))}" aria-label="Parent remote directory" title="Parent folder"${state.remotePath === "/" ? " disabled" : ""}>${icon("down")}</button>
      </div>
      <div class="files-toolbar-actions">${state.activeServerId ? renderDirectoryMenu(state.activeServerId, state.remotePath) : ""}<button type="button" class="button button-quiet" data-action="run-file-script">${icon("play")} Run script</button><button class="button button-quiet" data-action="new-folder">${icon("plus")} New folder</button>${upload}</div>
    </div>
    <div class="panel table-panel file-table-panel" data-file-drop>
      <div class="file-table-search"><span>${icon("search")}</span><input data-field="file-search" aria-label="Filter remote files" type="search" value="${escapeHtml(state.remoteFileSearch)}" placeholder="Filter remote files…"/>
        <label class="toggle-control"><input type="checkbox" data-field="show-hidden" ${state.showHidden ? "checked" : ""}/><span></span>Show hidden</label>
        <button class="icon-button" type="button" data-action="refresh" aria-label="Refresh files" title="Refresh files">${icon("refresh")}</button>
      </div>
      <div class="table-scroll tool-table-scroll" data-table-path="${escapeHtml(state.remotePath)}" role="region" aria-label="Files" tabindex="0"><table aria-label="Remote files"><thead><tr><th aria-label="Selection"></th><th>Name</th><th class="table-number">Size</th><th>Modified</th><th>Permissions</th><th class="table-number">Owner</th><th aria-label="Actions"></th></tr></thead>
        <tbody>${rows}<tr data-file-empty ${count ? "hidden" : ""}><td colspan="7"><div class="empty-table">${state.remoteFiles.length ? "No matching files." : "This folder is empty."}</div></td></tr></tbody></table></div>
      ${state.filesHaveMore ? renderCollectionFooter(true, state.remoteFiles.length, "files") : `<div class="collection-footer"><span data-file-count>${fileCount(count)}</span><span class="files-drop-hint">Drop files or folders here to upload</span></div>`}
    </div></section></div>${renderCommandResults()}</section>`;
}

function fileCount(count: number): string { return `${count} ${count === 1 ? "item" : "items"}`; }

export function filterFileRows(panel: Element, value: string): void {
  const empty = panel.querySelector<HTMLTableRowElement>("[data-file-empty]");
  if (!empty) return;
  const count = filterFileTable(empty, "data-file-row", value.toLowerCase());
  const footer = panel.querySelector("[data-file-count]");
  const text = fileCount(count);
  if (footer && footer.textContent !== text) footer.textContent = text;
}

export function renderFileActions(file: RemoteFile): string {
  const isDir = file.kind === "directory";
  const path = escapeHtml(file.path);
  return workspaceMenuItem("Download", "download", `data-file-download="${path}"`) +
    (isDir ? "" : workspaceMenuItem("Edit", "edit", `data-file-edit="${path}"`) + workspaceMenuItem("Open in local editor", "terminalSmall", `data-file-edit-local="${path}"`)) +
    workspaceMenuItem("Run script…", "play", `data-action="run-file-script" data-script-path="${path}"`) +
    workspaceMenuItem("Change permissions", "settings", `data-file-chmod="${path}"`) +
    workspaceMenuItem("Change owner", "shield", `data-file-chown="${path}"`) +
    '<div class="workspace-menu-divider"></div>' + workspaceMenuItem("Delete…", "trash", `data-file-delete="${path}"`);
}

function renderFileRow(file: RemoteFile, hidden: boolean): string {
  const isDir = file.kind === "directory";
  const path = escapeHtml(file.path);
  const actions = workspaceMenu(`Actions for ${file.name}`, "more", null);
  return `<tr data-file-row="${escapeHtml(file.name.toLowerCase())}" data-remote-path="${path}" ${hidden ? "hidden" : ""}${file.kind === "symlink" ? "" : ` draggable="true" data-file-drag="remote" data-file-drag-path="${path}"`}><td>${remoteFileSelection(file)}</td><td><button type="button" class="file-name-button${isDir ? " directory" : ""}" data-file-${isDir ? "path" : "edit"}="${path}">${icon(isDir ? "folder" : "file")}<strong>${escapeHtml(file.name)}</strong>${file.kind === "symlink" ? "<small>symlink</small>" : ""}</button></td>
    <td class="table-number muted-text">${isDir ? "—" : formatBytes(file.sizeBytes)}</td><td class="muted-text">${formatDate(file.modifiedAt)}</td>
    <td class="mono muted-text">${escapeHtml(file.permissions ?? "—")}</td><td class="table-number muted-text">${file.uid ?? "—"}:${file.gid ?? "—"}</td><td>${actions}</td></tr>`;
}

export function parentPath(path: string): string { const value = path.replace(/\/$/, ""); const parent = value.slice(0, value.lastIndexOf("/")); return parent || "/"; }
