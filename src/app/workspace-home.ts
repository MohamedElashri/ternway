import { icon } from "../icons.ts";
import type { ServerProfile } from "../types.ts";
import { connectionAccent, renderConnectionLabel } from "./connection-appearance.ts";
import { escapeHtml } from "./format.ts";
import { hostDetailsSummary, hostEndpoint } from "./host-details-view.ts";
import { ConnectionSearch, reconcileChildren } from "./connection-list.ts";
import { connectionFolderTree, folderPath } from "./connection-folders.ts";
import { workspaceMenu, workspaceMenuItem } from "./workspace-menu.ts";
import { renderWorkspaceCards, type SavedWorkspace } from "./workspace-library-view.ts";

const search = new ConnectionSearch();
const hostNames = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
type HostGroup = { path: string; name: string; count: number };
const groupCache = new WeakMap<ServerProfile[], { paths?: string[]; order?: string[]; defaultName?: string; groups: HostGroup[] }>();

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

function hostGroups(servers: ServerProfile[], view: HostsView): HostGroup[] {
  const cached = groupCache.get(servers);
  if (cached && cached.paths === view.folders && cached.order === view.folderOrder && cached.defaultName === view.defaultFolder) return cached.groups;
  const tree = connectionFolderTree(servers, view.folders, view.folderOrder);
  const groups = [...tree.children, { path: "", name: view.defaultFolder ?? "Default", count: tree.servers.length }];
  groupCache.set(servers, { paths: view.folders, order: view.folderOrder, defaultName: view.defaultFolder, groups });
  return groups;
}

function hostsResults(servers: ServerProfile[], view: HostsView) {
  const groups = hostGroups(servers, view);
  const active = groups.find(group => group.path.toLowerCase() === view.folder);
  const matches = search.filter(servers, view.order, view.query).filter(server => {
    if (view.favoritesOnly && !server.favorite) return false;
    if (!active) return true;
    const path = folderPath(server.groupName).toLowerCase();
    return path === view.folder || Boolean(view.folder && path.startsWith(view.folder + "/"));
  });
  if (view.sort === "name") {
    matches.sort((a, b) => hostNames.compare(a.name, b.name));
  } else if (view.sort !== "library") {
    matches.sort((a, b) => (b.lastConnectedAt ?? "").localeCompare(a.lastConnectedAt ?? ""));
  }
  const selected = matches.find(server => server.id === view.selectedId);
  const selectedIds = view.selectedHosts;
  const selectedCount = selectedIds?.filter(id => servers.some(server => server.id === id)).length ?? 0;
  return { groups, active, matches, selected, selectedIds, selectedCount };
}

type HostsResults = ReturnType<typeof hostsResults>;
function renderHostGroups({ groups, active }: HostsResults): string {
  return `<div class="hosts-band-head">${bandTitle("Groups", "hosts-groups-title", groups.length)}
    ${active ? '<button type="button" class="hosts-plain-control" data-action="clear-library-group">Show all hosts</button>' : ""}
  </div>
  <div class="hosts-group-grid">${groups.map(group => `<button type="button" class="hosts-group-tile" data-action="filter-library-group" data-host-group="${escapeHtml(group.path.toLowerCase())}" aria-pressed="${group === active}">${icon("folder")}<strong>${escapeHtml(group.name)}</strong><small>${group.count}</small></button>`).join("")}
    <button type="button" class="hosts-group-tile hosts-new-group" data-action="create-connection-folder">${icon("plus")} New group</button>
  </div>`;
}

function renderHostSelection({ selectedIds, selectedCount }: HostsResults, favorites: boolean): string {
  return `${favorites ? `<button type="button" class="hosts-plain-control" data-action="hosts-favorites" aria-pressed="true">${icon("star")} Favorites ${icon("close")}</button>` : ""}
    ${selectedIds ? `<span role="status">${selectedCount} selected</span><button type="button" class="hosts-tool" data-action="open-host-splits"${selectedCount < 2 ? " disabled" : ""}>${icon("split")} Open in splits</button><button type="button" class="hosts-plain-control" data-action="select-library-hosts">Done</button>` : ""}`;
}

function emptyHostsMessage(servers: ServerProfile[]): string {
  return servers.length ? "No hosts match this filter." : "Add a host or import your SSH config to get started.";
}

function renderHostCell(server: ServerProfile, connected: boolean, selected: boolean, health: HostHealth | undefined, model: HostsResults): string {
  const selecting = Boolean(model.selectedIds);
  const checked = model.selectedIds?.includes(server.id) ?? false;
  const input = selecting ? `<input type="checkbox" data-select-library-host="${escapeHtml(server.id)}" aria-label="Select ${escapeHtml(server.name)}"${checked ? " checked" : ""}${!checked && model.selectedCount >= 4 ? " disabled" : ""}/>` : "";
  const actionsLabel = `Actions for ${server.name}`;
  return `<div class="host-card-cell">${input}<div class="host-card-entry">${renderHostCard(server, connected, selecting, health)}
    <button type="button" class="icon-button host-card-actions" data-action="inspect-library-host" data-library-host="${escapeHtml(server.id)}" aria-label="${escapeHtml(actionsLabel)}" title="${escapeHtml(actionsLabel)}" aria-haspopup="dialog" aria-expanded="${selected}"${selected ? ' aria-controls="hosts-inspector"' : ""}>${icon("more")}</button>
  </div></div>`;
}

export function renderHostsResults(servers: ServerProfile[], connected: (server: ServerProfile) => boolean, view: HostsView): string {
  const model = hostsResults(servers, view);
  const { matches, selected } = model;
  return `<section class="hosts-band" data-host-groups aria-labelledby="hosts-groups-title">${renderHostGroups(model)}</section>
  <section class="hosts-band" aria-labelledby="hosts-grid-title">
    <div class="hosts-band-head">${bandTitle("Hosts", "hosts-grid-title", matches.length)}
      <div class="hosts-selection-tools">${renderHostSelection(model, view.favoritesOnly)}</div>
    </div>
    <div class="hosts-library-layout">
      <div class="host-card-grid">${matches.map(server => renderHostCell(server, connected(server), selected?.id === server.id, view.health?.get(server.id), model)).join("")}</div>
      <p class="hosts-empty" data-hosts-empty${matches.length ? " hidden" : ""}>${emptyHostsMessage(servers)}</p>
      ${selected ? renderHostInspector(selected, connected(selected)) : ""}
    </div>
  </section>`;
}

type HostHealth = { memory?: number; disk?: number };
function healthLabel(health?: HostHealth): string {
  return [health?.memory !== undefined && health.memory >= 85 ? `RAM ${Math.round(health.memory)}%` : "",
    health?.disk !== undefined && health.disk >= 85 ? `Disk ${Math.round(health.disk)}%` : ""].filter(Boolean).join(" · ");
}

interface CachedHost { node: HTMLElement; server: ServerProfile; connected: boolean; health: string; selecting: boolean }

export class HostsGrid {
  private cards = new Map<string, CachedHost>();
  private groups = "";
  private selection = "";
  private results: HTMLElement;
  private servers: ServerProfile[];

  constructor(results: HTMLElement, servers: ServerProfile[], connected: (server: ServerProfile) => boolean, view: HostsView) {
    this.results = results;
    this.servers = servers;
    const model = hostsResults(servers, view);
    const byId = new Map(model.matches.map(server => [server.id, server]));
    for (const card of results.querySelectorAll<HTMLElement>(".host-card")) {
      const server = byId.get(card.dataset.libraryHost!);
      if (!server) continue;
      const node = card.closest<HTMLElement>(".host-card-cell")!;
      this.cards.set(server.id, { node, server, connected: connected(server), health: healthLabel(view.health?.get(server.id)), selecting: Boolean(model.selectedIds) });
    }
    this.groups = renderHostGroups(model);
    this.selection = renderHostSelection(model, view.favoritesOnly);
  }

  update(servers: ServerProfile[], connected: (server: ServerProfile) => boolean, view: HostsView): void {
    if (this.servers !== servers) {
      const ids = new Set(servers.map(server => server.id));
      for (const id of this.cards.keys()) if (!ids.has(id)) this.cards.delete(id);
      this.servers = servers;
    }
    const model = hostsResults(servers, view);
    const grid = this.results.querySelector<HTMLElement>(".host-card-grid")!;
    const groups = renderHostGroups(model);
    if (groups !== this.groups) {
      const band = this.results.querySelector<HTMLElement>("[data-host-groups]")!;
      const scroll = band.querySelector(".hosts-group-grid")?.scrollLeft ?? 0;
      band.innerHTML = groups;
      band.querySelector<HTMLElement>(".hosts-group-grid")!.scrollLeft = scroll;
      this.groups = groups;
    }
    const selection = renderHostSelection(model, view.favoritesOnly);
    if (selection !== this.selection) {
      this.results.querySelector(".hosts-selection-tools")!.innerHTML = selection;
      this.selection = selection;
    }
    const count = this.results.querySelector("#hosts-grid-title > span")!;
    if (count.textContent !== String(model.matches.length)) count.textContent = String(model.matches.length);
    const empty = this.results.querySelector<HTMLElement>("[data-hosts-empty]")!;
    const message = emptyHostsMessage(servers);
    if (empty.textContent !== message) empty.textContent = message;
    if (empty.hidden !== Boolean(model.matches.length)) empty.hidden = Boolean(model.matches.length);
    const template = grid.ownerDocument.createElement("template");
    const selecting = Boolean(model.selectedIds);
    const nodes = model.matches.map(server => {
      const online = connected(server);
      const health = view.health?.get(server.id);
      const label = healthLabel(health);
      let card = this.cards.get(server.id);
      if (!card || card.server !== server || card.connected !== online || card.health !== label || card.selecting !== selecting) {
        template.innerHTML = renderHostCell(server, online, server.id === view.selectedId, health, model);
        card = { node: template.content.firstElementChild as HTMLElement, server, connected: online, health: label, selecting };
        this.cards.set(server.id, card);
      }
      if (selecting) {
        const input = card.node.querySelector("input")!;
        const checked = model.selectedIds!.includes(server.id);
        if (input.checked !== checked) input.checked = checked;
        const disabled = !checked && model.selectedCount >= 4;
        if (input.disabled !== disabled) input.disabled = disabled;
      }
      return card.node;
    });
    reconcileChildren(grid, nodes);
    updateHostInspector(this.results, model.selected, connected);
  }
}

export function updateHostInspector(root: HTMLElement, host: ServerProfile | undefined, connected: (server: ServerProfile) => boolean): void {
  const layout = root.querySelector<HTMLElement>(".hosts-library-layout");
  if (!layout) return;
  const current = host ? layout.querySelector<HTMLElement>(`.host-card-actions[data-library-host="${CSS.escape(host.id)}"]`) : null;
  for (const previous of layout.querySelectorAll<HTMLElement>('.host-card-actions[aria-expanded="true"]')) {
    if (previous === current) continue;
    previous.setAttribute("aria-expanded", "false");
    previous.removeAttribute("aria-controls");
  }
  const inspector = layout.querySelector<HTMLElement>(".hosts-inspector");
  if (!host || !current) {
    inspector?.remove();
    return;
  }
  if (current.getAttribute("aria-expanded") !== "true") {
    current.setAttribute("aria-expanded", "true");
    current.setAttribute("aria-controls", "hosts-inspector");
  }
  if (inspector?.dataset.host !== host.id) {
    inspector?.remove();
    layout.insertAdjacentHTML("beforeend", renderHostInspector(host, connected(host)));
  }
  positionHostInspector(root);
}

function renderHostCard(server: ServerProfile, connected: boolean, selecting: boolean, health?: HostHealth): string {
  const activity = healthLabel(health);
  const action = selecting ? "Toggle selection for" : connected ? "Open workspace for" : "Connect to";
  const label = escapeHtml(`${action} ${server.name} (${hostEndpoint(server)})`);
  return `<button type="button" class="host-card" data-action="connect-library-host" data-library-host="${escapeHtml(server.id)}"
    aria-label="${label}" title="${label}" aria-keyshortcuts="Shift+F10"${connectionAccent(server.appearance)}>
    <span class="home-connection-icon">${icon(server.favorite ? "star" : "server")}</span>
    <span class="home-connection-copy"><span class="host-card-caption"><strong>${escapeHtml(server.name)}</strong>${renderConnectionLabel(server.appearance)}${activity ? `<span class="hosts-health" title="Last observed from Overview">${activity}</span>` : ""}</span><small>${escapeHtml(hostEndpoint(server))}</small></span>
    ${connected ? '<span class="connection-dot online" role="img" aria-label="Connected"></span>' : ""}
  </button>`;
}

function renderHostInspector(server: ServerProfile, connected: boolean): string {
  const id = escapeHtml(server.id);
  const details = hostDetailsSummary(server);
  const lastConnected = server.lastConnectedAt ? new Date(server.lastConnectedAt) : null;
  return `<aside class="hosts-inspector" id="hosts-inspector" data-host="${id}" role="dialog" aria-labelledby="hosts-inspector-title">
    <div class="hosts-inspector-heading"><h2 id="hosts-inspector-title">${escapeHtml(server.name)}</h2><button type="button" class="icon-button" data-action="close-library-host" aria-label="Close host details">${icon("close")}</button></div>
    <code>${escapeHtml(hostEndpoint(server))}</code>
    <div class="hosts-inspector-actions">
      <button type="button" class="button button-primary" data-action="connect-library-host" data-library-host="${id}">${icon("terminal")} ${connected ? "Open workspace" : "Connect"}</button>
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

export function positionHostInspector(root: HTMLElement): void {
  const inspector = root.querySelector<HTMLElement>(".hosts-inspector");
  const anchor = root.querySelector('.host-card-actions[aria-expanded="true"]')?.closest<HTMLElement>(".host-card-entry");
  const content = inspector?.closest(".content-area");
  if (!inspector || !anchor || !content) return;
  const bounds = content.getBoundingClientRect();
  const card = anchor.getBoundingClientRect();
  const origin = inspector.offsetParent?.getBoundingClientRect();
  if (!origin) return;
  const gap = 6;
  const width = Math.min(290, bounds.width - gap * 2);
  inspector.style.width = `${width}px`;
  const left = Math.max(bounds.left + gap, Math.min(card.left, bounds.right - width - gap));
  const above = card.top - bounds.top - gap * 2;
  const below = bounds.bottom - card.bottom - gap * 2;
  const opensAbove = below < inspector.scrollHeight && above > below;
  const height = Math.min(inspector.scrollHeight + 2, bounds.height - gap * 2, Math.max(100, opensAbove ? above : below));
  const anchorTop = opensAbove ? card.top - gap - height : card.bottom + gap;
  const top = Math.max(bounds.top + gap, Math.min(anchorTop, bounds.bottom - height - gap));
  inspector.style.maxHeight = `${height}px`;
  inspector.style.left = `${left - origin.left}px`;
  inspector.style.top = `${top - origin.top}px`;
  inspector.dataset.positioned = "";
}
