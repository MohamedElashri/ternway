import { icon } from "../icons.ts";
import type { ServerProfile } from "../types.ts";
import { connectionAccent, renderConnectionLabel } from "./connection-appearance.ts";
import { escapeHtml } from "./format.ts";
import { hostDetailsSummary, hostEndpoint } from "./host-details-view.ts";
import { ConnectionSearch } from "./connection-list.ts";
import { connectionFolderTree, folderPath } from "./connection-folders.ts";
import { workspaceMenu, workspaceMenuItem } from "./workspace-menu.ts";
import { renderWorkspaceCards, type SavedWorkspace } from "./workspace-library-view.ts";

const search = new ConnectionSearch();

export interface HostsView {
  query: string;
  selectedId: string | null;
  favoritesOnly: boolean;
  selectedHosts?: readonly string[];
  order?: string[];
  defaultFolder?: string;
  folders?: string[];
  folderOrder?: string[];
  folder?: string;
  sort?: typeof hostSorts[number][0];
  health?: ReadonlyMap<string, { memory?: number; disk?: number }>;
}

export const initialHostsView: Readonly<HostsView> = { query: "", selectedId: null, favoritesOnly: false };
export const hostSorts = [["recent", "Recent"], ["name", "Name"], ["library", "Library order"]] as const;

function bandTitle(title: string, id: string, count: number): string {
  return `<h2 class="hosts-band-title" id="${id}">${title}<span>${count}</span></h2>`;
}

export function renderHostsWorkspaces(entries: readonly SavedWorkspace[], hosts: readonly ServerProfile[]): string {
  const cards = renderWorkspaceCards(entries, hosts);
  return `<div class="hosts-band-head">${bandTitle("Workspaces", "hosts-workspaces-title", entries.length)}
    <button type="button" class="hosts-plain-control" data-action="save-workspace-layout">${icon("download")} Save current layout</button>
  </div>${cards ? `<div class="hosts-workspace-grid">${cards}</div>` : '<p class="hosts-empty">Save your open tabs and panes as a workspace.</p>'}`;
}

export function renderWorkspaceHome(servers: ServerProfile[], connected: (server: ServerProfile) => boolean, view: HostsView = initialHostsView, layouts: readonly SavedWorkspace[] = []): string {
  const createMenu = workspaceMenu("Add or import connections", "down",
    workspaceMenuItem("New group", "folder", 'data-action="create-connection-folder"') +
    workspaceMenuItem("Import SSH config", "download", 'data-action="import-ssh-config"') +
    workspaceMenuItem("Import Tailscale devices", "network", 'data-action="import-tailscale"'), "", "hosts-create-menu");
  const sortMenu = workspaceMenu("Sort hosts", "sort", hostSorts.map(([id, label]) =>
    workspaceMenuItem(label, "sort", `data-action="sort-library-hosts" data-host-sort="${id}"`)).join(""),
    `Sort: ${hostSorts.find(([id]) => id === (view.sort ?? "recent"))?.[1]}`, "hosts-plain-control");
  const filters = workspaceMenu("Filter hosts", "filter",
    workspaceMenuItem("Favorites", "star", 'data-action="hosts-favorites"') +
    workspaceMenuItem("Select hosts", "check", 'data-action="select-library-hosts"'), "Filter", "hosts-tool");
  return `<section class="workspace-home" aria-labelledby="workspace-home-title">
    <h1 class="workspace-home-title" id="workspace-home-title">Hosts</h1>
    <div class="hosts-library-toolbar">
      <div class="hosts-create"><button type="button" data-action="add-server">${icon("plus")} New host</button>${createMenu}</div>
      <button type="button" class="hosts-tool" data-action="open-local">${icon("terminalSmall")} Local terminal</button>
      <form class="hosts-search" data-form="quick-connect-hosts">
        ${icon("search")}<input type="search" data-field="hosts-search" name="destination" aria-label="Filter hosts or enter an SSH destination" placeholder="Filter hosts, or connect to user@host:port" value="${escapeHtml(view.query)}" spellcheck="false" autocomplete="off"/>
        <button type="submit" data-hosts-connect ${view.query.trim() ? "" : "disabled"}>Connect</button>
      </form>
      <div class="hosts-toolbar-tools">
        ${sortMenu}<span class="hosts-filter-menu" data-filtered="${view.favoritesOnly || Boolean(view.selectedHosts)}">${filters}</span>
      </div>
    </div>
    <div class="hosts-library">
      <section class="hosts-band" data-hosts-workspaces aria-labelledby="hosts-workspaces-title">${renderHostsWorkspaces(layouts, servers)}</section>
      <div data-hosts-results>${renderHostsResults(servers, connected, view)}</div>
    </div>
  </section>`;
}

export function renderHostsResults(servers: ServerProfile[], connected: (server: ServerProfile) => boolean, view: HostsView): string {
  const tree = connectionFolderTree(servers, view.folders, view.folderOrder);
  const groups = [...tree.children, { path: "", name: view.defaultFolder ?? "Default", count: tree.servers.length }];
  const active = groups.find(group => group.path.toLowerCase() === view.folder);
  const matches = search.filter(servers, view.order, view.query).filter(server => {
    if (view.favoritesOnly && !server.favorite) return false;
    if (!active) return true;
    const path = folderPath(server.groupName).toLowerCase();
    return path === view.folder || Boolean(view.folder && path.startsWith(view.folder + "/"));
  });
  if (view.sort === "name") {
    matches.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  } else if (view.sort !== "library") {
    matches.sort((a, b) => (b.lastConnectedAt ?? "").localeCompare(a.lastConnectedAt ?? ""));
  }
  const selected = matches.find(server => server.id === view.selectedId);
  const selectedIds = view.selectedHosts;
  const selectedCount = selectedIds?.filter(id => servers.some(server => server.id === id)).length ?? 0;
  return `<section class="hosts-band" aria-labelledby="hosts-groups-title">
    <div class="hosts-band-head">${bandTitle("Groups", "hosts-groups-title", groups.length)}
      ${active ? '<button type="button" class="hosts-plain-control" data-action="clear-library-group">Show all hosts</button>' : ""}
    </div>
    <div class="hosts-group-grid">${groups.map(group => `<button type="button" class="hosts-group-tile" data-action="filter-library-group" data-host-group="${escapeHtml(group.path.toLowerCase())}" aria-pressed="${group === active}">${icon("folder")}<strong>${escapeHtml(group.name)}</strong><small>${group.count}</small></button>`).join("")}
      <button type="button" class="hosts-group-tile hosts-new-group" data-action="create-connection-folder">${icon("plus")} New group</button>
    </div>
  </section>
  <section class="hosts-band" aria-labelledby="hosts-grid-title">
    <div class="hosts-band-head">${bandTitle("Hosts", "hosts-grid-title", matches.length)}
      <div class="hosts-selection-tools">
        ${view.favoritesOnly ? `<button type="button" class="hosts-plain-control" data-action="hosts-favorites" aria-pressed="true">${icon("star")} Favorites ${icon("close")}</button>` : ""}
        ${selectedIds ? `<span role="status">${selectedCount} selected</span><button type="button" class="hosts-tool" data-action="open-host-splits"${selectedCount < 2 ? " disabled" : ""}>${icon("split")} Open in splits</button><button type="button" class="hosts-plain-control" data-action="select-library-hosts">Done</button>` : ""}
      </div>
    </div>
    <div class="hosts-library-layout">
      <div class="host-card-grid">${matches.map(server => {
        const card = renderHostCard(server, connected(server), selected?.id === server.id, view.health?.get(server.id));
        if (!selectedIds) return card;
        const checked = selectedIds.includes(server.id);
        return `<div class="host-card-selection"><input type="checkbox" data-select-library-host="${escapeHtml(server.id)}" aria-label="Select ${escapeHtml(server.name)}"${checked ? " checked" : ""}${!checked && selectedCount >= 4 ? " disabled" : ""}/>${card}</div>`;
      }).join("")}</div>
      ${matches.length ? "" : `<p class="hosts-empty">${servers.length ? "No hosts match this filter." : "Add a host or import your SSH config to get started."}</p>`}
      ${selected ? renderHostInspector(selected, connected(selected)) : ""}
    </div>
  </section>`;
}

function renderHostCard(server: ServerProfile, connected: boolean, selected: boolean, health?: { memory?: number; disk?: number }): string {
  const activity = [health?.memory !== undefined && health.memory >= 85 ? `RAM ${Math.round(health.memory)}%` : "",
    health?.disk !== undefined && health.disk >= 85 ? `Disk ${Math.round(health.disk)}%` : ""].filter(Boolean).join(" · ");
  return `<button type="button" class="host-card" data-action="inspect-library-host" data-library-host="${escapeHtml(server.id)}"
    aria-pressed="${selected}"${connectionAccent(server.appearance)}>
    <span class="home-connection-icon">${icon(server.favorite ? "star" : "server")}</span>
    <span class="home-connection-copy"><span class="host-card-caption"><strong>${escapeHtml(server.name)}</strong>${renderConnectionLabel(server.appearance)}${activity ? `<span class="hosts-health" title="Last observed from Overview">${activity}</span>` : ""}</span><small>${escapeHtml(hostEndpoint(server))}</small></span>
    ${connected ? '<span class="connection-dot online" role="img" aria-label="Connected"></span>' : ""}
  </button>`;
}

function renderHostInspector(server: ServerProfile, connected: boolean): string {
  const id = escapeHtml(server.id);
  const details = hostDetailsSummary(server);
  const lastConnected = server.lastConnectedAt ? new Date(server.lastConnectedAt) : null;
  return `<aside class="hosts-inspector" aria-label="Selected host">
    <div class="hosts-inspector-heading"><h2>${escapeHtml(server.name)}</h2><button type="button" class="icon-button" data-action="close-library-host" aria-label="Close host details">${icon("close")}</button></div>
    <code>${escapeHtml(hostEndpoint(server))}</code>
    <div class="hosts-inspector-actions">
      <button type="button" class="button button-primary" data-server-id="${id}">${icon("terminal")} ${connected ? "Open terminal" : "Connect"}</button>
      <button type="button" class="button button-quiet" data-action="library-host-files" data-library-host="${id}">${icon("folder")} Files</button>
      <button type="button" class="button button-quiet" data-action="open-mosh" data-library-host="${id}">${icon("terminalSmall")} Mosh</button>
      <button type="button" class="button button-quiet" data-server-action="edit" data-server-id="${id}">${icon("edit")} Edit</button>
    </div>
    ${details ? `<p>${escapeHtml(details)}</p>` : ""}
    ${lastConnected && Number.isFinite(lastConnected.getTime()) ? `<p>Last connected <time datetime="${escapeHtml(lastConnected.toISOString())}">${escapeHtml(lastConnected.toLocaleString())}</time></p>` : ""}
    ${server.notes ? `<p class="hosts-inspector-notes">${escapeHtml(server.notes)}</p>` : ""}
    <button type="button" class="button button-quiet" data-action="remote-host-details" data-remote-host-id="${id}">${icon("info")} Host details</button>
    <button type="button" class="button button-quiet" data-action="open-server-monitor" data-library-host="${id}">${icon("activity")} Server monitor</button>
    <button type="button" class="button button-quiet" data-action="open-desktop-screen" data-library-host="${id}">${icon("server")} Remote desktop through host</button>
  </aside>`;
}
