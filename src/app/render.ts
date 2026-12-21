import { applySidebarLayout, sidebarSeparator } from "./sidebar-layout";
import { renderWorkspaceTab, restoreTabFocus, tabFocusKey } from "./tab-view";
import { hasActiveFileEditor, renderFileTabs, revealActiveFileEditorTab } from "./file-editor";
import { renderForwardingLibrary, renderKeysLibrary } from "./library-access";
import { HostsGrid, hostSorts, positionHostInspector, renderWorkspaceHome, updateHostInspector } from "./workspace-home";
import { savedWorkspaceEntries } from "./workspace-library";
import { renderServerMonitor } from "./server-monitor";
import { renderSnippets } from "./snippets";
import { renderTabActions } from "./tab-menu";
import { hostDetailsSummary, hostEndpoint } from "./host-details-view";
import { renderUpdateNotice } from "./update-view";
import { updates } from "./updater";
import { ConnectionList, ConnectionSearch } from "./connection-list";
import { folderPath } from "./connection-folders";
import { settingsFocusKey, restoreSettingsFocus } from "./settings-pages";
import { shortcutLabel } from "./keybindings";
import { renderTerminalControls } from "./terminal-controls";
import { restoreWorkspaceNavigationMenu, workspaceMenu, workspaceMenuItem, workspaceNavigationMenuState } from "./workspace-menu";
import { renderTransferBadge, renderTransferDrawer, syncDrawerProgress } from "./transfer-queue";

import { applyThemeTokens, themePreset } from "./theme-presets";
import { connectionAccent, renderConnectionLabel } from "./connection-appearance";
import { collapsedGroups } from "./connection-groups";
import { syncFolderInheritance } from "./folder-defaults";
import { unavailableToolReason } from "./navigation";
import { icon } from "../icons";
import { AGENT_APPROVAL_HINT } from "./connection-lifecycle";
import type { ServerProfile } from "../types";
import { escapeHtml, formatDate } from "./format";
import { profileRouteLabel, renderAppDialog, renderModal } from "./modals";
import { enhanceSelects } from "./select-controls";
import { focusModal, restoreConnectionForm } from "./modal-state";
import { hostResourceAccessory } from "./host-resource-view";
import { hostResourceInventory } from "./host-resource-inventory";
import { activeCapabilities, activeDock, activeServer, activeServerIsConnected, activeTerminalGroup, activeTerminalTabs, connectedServerIds, DOCK_MAX_PERCENT, DOCK_MIN_PERCENT, dockShown, hasInteractiveSession, hostHealth, isLocalWorkspace, platform, quickMode, root, sidebarScrollPositions, state, viewScrollPositions } from "./state";
import { renderErrorView, renderInlineErrorView, renderLoadingView, renderTitlebarView } from "./static-views";
import { groupTitle, mountTerminal } from "./terminal";
import { renderAppToast, renderTransferToast } from "./toasts";
import type { View } from "./types";
import { renderAccounts, renderAdministration, renderCommands, renderCron, renderNetwork, renderPackages, renderTunnels } from "./views/admin";
import { renderDisk } from "./views/disk";
import { renderDocker } from "./views/docker";
import { renderLogs } from "./views/logs";
import { renderDashboard, renderTabStrip, renderFiles, renderFileActions, renderProcesses, renderServices, renderTerminal } from "./views/system";
import { scrollCommandResultsIntoView, scrollContainerLogsIntoView, viewTransitionIsCurrent } from "./workspace";

let tabSizeObserver: ResizeObserver | undefined;
function revealActiveTabs(): void {
  root.querySelectorAll<HTMLElement>(".workspace-tabs .workspace-tab.active, .terminal-tab-list .term-tab.active").forEach(tab => tab.scrollIntoView({ block: "nearest", inline: "nearest" }));
  revealActiveFileEditorTab();
}

/** Keep the mounted connection library in the document during workspace redraws. */
function replaceWorkspace(shell: HTMLElement, html: string): void {
  const template = document.createElement("template");
  template.innerHTML = html;
  const nextShell = template.content.querySelector<HTMLElement>(".app-shell")!;
  const before: ChildNode[] = [];
  const after: ChildNode[] = [];
  let siblings = before;
  for (const child of template.content.childNodes) {
    if (child === nextShell) siblings = after;
    else siblings.push(child);
  }
  if (shell.className !== nextShell.className) shell.className = nextShell.className;
  for (const part of [".workspace-header", ".main-area", "#transfer-drawer"]) {
    shell.querySelector(`:scope > ${part}`)!.replaceWith(nextShell.querySelector(`:scope > ${part}`)!);
  }
  const retained = root.querySelector<HTMLElement>("[data-retain-modal]");
  const revision = retained?.dataset.retainModal;
  const keepModal = revision && template.content.querySelector(`[data-retain-modal="${revision}"]`)
    ? retained?.closest("[data-backdrop]") : undefined;
  for (const child of Array.from(root.childNodes)) if (child !== shell && child !== keepModal) child.remove();
  shell.before(...before);
  shell.after(...after.filter(child => !keepModal || !(child instanceof HTMLElement && child.querySelector("[data-retain-modal]"))));
}

export function render(): void {
  const navigationMenu = workspaceNavigationMenuState(root);
  root.dispatchEvent(new Event("workspace-menu-reset"));
  tabSizeObserver?.disconnect();
  const previousFocus = document.activeElement;
  const hostFocus = previousFocus instanceof HTMLElement && previousFocus.closest("[data-hosts-results]") ? hostsFocusKey(previousFocus) : undefined;
  const editorFocus = previousFocus instanceof HTMLTextAreaElement && previousFocus.dataset.editorId
    ? { id: previousFocus.dataset.editorId, start: previousFocus.selectionStart, end: previousFocus.selectionEnd, scroll: previousFocus.scrollTop }
    : undefined;
  const tabFocus = previousFocus?.matches(":focus-visible") ? tabFocusKey(previousFocus) : undefined;
  const navFocus = previousFocus instanceof HTMLButtonElement && previousFocus.matches(".workspace-nav [data-view], .workspace-nav .workspace-dock-toggle")
    && previousFocus.matches(":focus-visible") ? previousFocus.dataset.view ?? previousFocus.dataset.action : undefined;
  const dockFocus = previousFocus?.matches(":focus-visible")
    ? ["[data-dock-divider]", ".workspace-dock-layout"].find(selector => previousFocus.matches(selector)) : undefined;
  const shell = !quickMode && !state.loading ? root.querySelector<HTMLElement>(":scope > .app-shell") : null;
  const settingsFocus = settingsFocusKey(previousFocus);
  const previousConnectionForm = root.querySelector<HTMLFormElement>('form[data-form="server"]');
  const previousImportForm = root.querySelector<HTMLFormElement>('form[data-form="ssh-import"], form[data-form="tailscale-import"]');
  const previousScriptForm = root.querySelector<HTMLFormElement>('form[data-form="script-run"], form[data-form="command"], form[data-form="snippet"]');
  const previousPasswordForm = root.querySelector<HTMLFormElement>('form[data-form="ssh-password"]');
  const settingsPanel = root.querySelector<HTMLElement>(".settings-content[data-settings-page-panel]");
  const settingsScroll = settingsPanel ? { page: settingsPanel.dataset.settingsPagePanel, top: settingsPanel.scrollTop } : undefined;
  const previousContent = root.querySelector<HTMLElement>(".dock-main") ?? root.querySelector<HTMLElement>(".content-area");
  const previousTable = previousContent?.querySelector<HTMLElement>(".tool-table-scroll");
  const previousServerList = root.querySelector<HTMLElement>(".server-list");
  if (previousContent && state.renderedLocation) viewScrollPositions.set(state.renderedLocation, {
    top: previousContent.scrollTop,
    table: previousTable ? { top: previousTable.scrollTop, left: previousTable.scrollLeft, path: previousTable.dataset.tablePath } : undefined,
  });
  if (previousServerList && !previousServerList.closest("[hidden]")) sidebarScrollPositions.servers = previousServerList.scrollTop;
  const locationView = state.activeView === "files" && hasActiveFileEditor() ? "files:editor" : state.activeView;
  const nextLocation = state.activeWorkspaceTabId ? `${state.activeWorkspaceTabId}:${locationView}` : `library:${state.libraryPage}`;
  applyThemeTokens(document.documentElement, themePreset(state.themeId, state.terminalConfig.config.customThemes));
  const mode = state.darkMode ? "dark" : "light";
  if (root.dataset.theme !== mode) root.dataset.theme = mode;
  if (root.dataset.colorTheme !== state.themeId) root.dataset.colorTheme = state.themeId;
  if (root.dataset.platform !== platform) root.dataset.platform = platform;
  const html = quickMode ? renderQuickShell() : `${renderTitlebar()}${state.loading ? renderLoading() : renderShell(!shell)}`;
  if (shell) {
    replaceWorkspace(shell, html);
    const search = shell.querySelector<HTMLInputElement>('.server-rail [data-field="server-search"]');
    if (search && search.value !== state.serverQuery) search.value = state.serverQuery;
  } else {
    root.innerHTML = html;
  }
  applySidebarLayout(root);
  if (!quickMode) renderConnectionSidebar(undefined, false);
  const hostsResults = root.querySelector<HTMLElement>("[data-hosts-results]");
  if (hostsResults) {
    hostGrids.set(hostsResults, new HostsGrid(hostsResults, state.snapshot.servers, rowConnected, hostsPresentation()));
    clearHiddenHostInspector(hostsResults);
  }
  restoreConnectionForm(root, previousConnectionForm);
  restoreConnectionForm(root, previousPasswordForm);
  restoreConnectionForm(root, previousImportForm);
  const connectionForm = root.querySelector<HTMLFormElement>('form[data-form="server"]');
  if (connectionForm) syncFolderInheritance(connectionForm);
  restoreConnectionForm(root, previousScriptForm);
  const nextSettings = root.querySelector<HTMLElement>(".settings-content[data-settings-page-panel]");
  if (nextSettings && settingsScroll && settingsScroll.page === nextSettings.dataset.settingsPagePanel) nextSettings.scrollTop = settingsScroll.top;
  root.querySelector(".settings-nav [aria-current='page']")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const nextContent = root.querySelector<HTMLElement>(".dock-main") ?? root.querySelector<HTMLElement>(".content-area");
  const nextTable = nextContent?.querySelector<HTMLElement>(".tool-table-scroll");
  const nextServerList = root.querySelector<HTMLElement>(".server-list");
  const viewScroll = viewScrollPositions.get(nextLocation);
  if (nextContent) nextContent.scrollTop = viewScroll?.top ?? 0;
  if (nextTable && viewScroll?.table && nextTable.dataset.tablePath === viewScroll.table.path) {
    nextTable.scrollTop = viewScroll.table.top;
    nextTable.scrollLeft = viewScroll.table.left;
    if (nextLocation === state.renderedLocation && previousFocus === previousTable) nextTable.focus({ preventScroll: true });
  }
  if (nextServerList) nextServerList.scrollTop = sidebarScrollPositions.servers;
  positionHostInspector(root);
  if (state.shouldScrollToContainerLogs && nextContent) {
    window.setTimeout(() => {
      if (scrollContainerLogsIntoView()) state.shouldScrollToContainerLogs = false;
    }, 0);
  }
  if (state.shouldScrollToCommandResults && nextContent) {
    window.setTimeout(() => {
      if (scrollCommandResultsIntoView()) state.shouldScrollToCommandResults = false;
    }, 0);
  }
  revealActiveTabs();
  tabSizeObserver ??= new ResizeObserver(revealActiveTabs);
  root.querySelectorAll(".workspace-tabs, .terminal-tab-list, .file-editor-tabs").forEach(list => tabSizeObserver!.observe(list));
  enhanceSelects(root);
  const sameLocation = nextLocation === state.renderedLocation;
  const restoreHostFocus = hostFocus && hostsResults && sameLocation;
  state.renderedLocation = nextLocation;
  if (!state.modal && !state.appDialogPrompt) {
    restoreTabFocus(root, tabFocus);
    if (navFocus) root.querySelector<HTMLElement>(`.workspace-nav :is([data-view="${navFocus}"], [data-action="${navFocus}"])`)?.focus({ preventScroll: true });
    if (dockFocus) root.querySelector<HTMLElement>(dockFocus)?.focus({ preventScroll: true });
    if (restoreHostFocus) focusHostsControl(hostsResults, hostFocus);
  }
  mountTerminal();
  if (sameLocation && !state.modal && !state.appDialogPrompt) restoreWorkspaceNavigationMenu(root, navigationMenu);
  syncDrawerProgress();
  focusModal(root, previousFocus);
  restoreSettingsFocus(root, settingsFocus);
  if (editorFocus && !state.modal && !state.appDialogPrompt) {
    const textarea = root.querySelector<HTMLTextAreaElement>('textarea[data-editor-id]');
    if (textarea?.dataset.editorId === editorFocus.id) {
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(editorFocus.start, editorFocus.end);
      textarea.scrollTop = editorFocus.scroll;
    }
  }
}

/** Opening Settings or switching pages changes only the dialog. */
export function renderSettingsDialog(resetScroll = false): void {
  root.dispatchEvent(new Event("workspace-menu-reset"));
  const backdrop = root.querySelector(":scope > [data-backdrop]");
  const previousPage = backdrop?.querySelector<HTMLElement>(".settings-content");
  const scrollTop = !resetScroll && previousPage?.dataset.settingsPagePanel === state.settingsPage ? previousPage.scrollTop : 0;
  const html = renderModal();
  if (backdrop) backdrop.outerHTML = html;
  else {
    const overlay = root.querySelector(":scope > [data-app-dialog], :scope > .transfer-toast, :scope > .app-toast");
    if (overlay) overlay.insertAdjacentHTML("beforebegin", html);
    else root.insertAdjacentHTML("beforeend", html);
  }
  const dialog = root.querySelector<HTMLElement>(".modal-settings")!;
  if (scrollTop) dialog.querySelector<HTMLElement>(".settings-content")!.scrollTop = scrollTop;
  enhanceSelects(root, dialog);
  focusModal(root);
  const nav = dialog.querySelector<HTMLElement>(".settings-nav")!;
  if (nav.scrollHeight > nav.clientHeight) nav.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
}

/** Organization changes must not rebuild terminals, dialogs, or the active tool view. */
let sidebarRenderDeferred = false;
const connectionLists = new WeakMap<HTMLElement, ConnectionList>();
const noFolderPaths: string[] = [];
export function syncConnectionTree(visible: boolean, previousScroll?: number): void {
  if (previousScroll !== undefined) sidebarScrollPositions.servers = previousScroll;
  renderConnectionSidebar(undefined, false);
  const list = visible ? root.querySelector<HTMLElement>(".server-list") : null;
  if (list) list.scrollTop = sidebarScrollPositions.servers;
}

export function renderConnectionSidebar(focus?: string, restoreScroll = true): void {
  if (root.dataset.sidebarDragging) {
    if (!sidebarRenderDeferred) {
      sidebarRenderDeferred = true;
      root.addEventListener("sidebar-drag-ended", () => { sidebarRenderDeferred = false; renderConnectionSidebar(); }, { once: true });
    }
    return;
  }
  const list = root.querySelector<HTMLElement>(".server-list");
  if (!list) return;
  if (list.closest("[hidden]")) {
    connectionLists.get(list)?.suspend();
    syncLibraryControls(state.snapshot.servers.length);
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  const requestedFocus = focus;
  const retainedFocus = active && list.contains(active) ? active : null;
  const resourceControl = retainedFocus?.closest<HTMLElement>(".host-resources [data-resource-host][data-action]");
  if (!focus && active && list.contains(active)) {
    const server = active.closest<HTMLElement>("[data-server-id]");
    const folder = active.closest<HTMLElement>("[data-action=folder-actions]");
    if (server) focus = `.server-item[data-server-id="${CSS.escape(server.dataset.serverId!)}"]`;
    else if (folder) focus = `[data-action="folder-actions"][data-folder="${CSS.escape(folder.dataset.folder ?? "")}"]`;
  }
  const scroll = restoreScroll ? list.scrollTop : undefined;
  hostResourceInventory.prune(state.snapshot.servers);
  const servers = filteredServers();
  syncLibraryControls(servers.length);
  let controller = connectionLists.get(list);
  if (!controller) { controller = new ConnectionList(list); connectionLists.set(list, controller); }
  controller.update(state.snapshot.servers, servers, {
    paths: state.snapshot.connectionFolders ?? noFolderPaths,
    collapsed: collapsedGroups,
    searching: libraryNarrowed(),
    emptyMessage: libraryEmptyMessage(),
    defaultName: state.snapshot.defaultConnectionFolder,
    order: state.snapshot.connectionFolderOrder,
    menuFolder: state.folderMenuPath,
  }, renderServerItem, connectionRowRevision, hostResourceAccessory);
  // A list at the top stays there. Writing zero forces WebKit to lay out all
  // reattached folders synchronously during the input event.
  if (scroll) list.scrollTop = scroll;
  if (!requestedFocus && retainedFocus?.isConnected) {
    if (document.activeElement !== retainedFocus) retainedFocus.focus({ preventScroll: true });
  } else if (!requestedFocus && resourceControl) {
    const { resourceHost, action, resourceContainer, resourceProject } = resourceControl.dataset;
    const controls = list.querySelectorAll<HTMLButtonElement>(".host-resources button[data-resource-host][data-action]");
    const next = [...controls].find(button => !button.disabled && button.dataset.resourceHost === resourceHost
      && button.dataset.action === action && button.dataset.resourceContainer === resourceContainer && button.dataset.resourceProject === resourceProject);
    (next ?? list.querySelector<HTMLElement>(`.server-item[data-server-id="${CSS.escape(resourceHost!)}"]`))?.focus({ preventScroll: true });
  } else if (focus) list.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
}

function activeGroupTitle(): string | undefined {
  const group = activeTerminalGroup();
  return group ? groupTitle(group) : undefined;
}

export function renderTitlebar(): string {
  const server = activeServer();
  const context = isLocalWorkspace()
    ? { title: "Local", detail: activeGroupTitle() ?? "shell" }
    : server ? { title: server.name, detail: server.host } : undefined;
  return renderTitlebarView({ platform, context });
}

export function renderLoading(): string {
  return renderLoadingView();
}

/** The quick terminal window: just the local terminal, plus dialogs and toasts. */
function renderQuickShell(): string {
  return `<div class="quick-shell"><section class="content-area content-area-local">${state.loading ? "" : renderTerminal()}</section></div>${state.appDialogPrompt ? renderAppDialog() : ""}${state.appToast ? renderAppToast() : ""}`;
}

export function renderShell(includeRail = true): string {
  const server = activeServer();
  return `<div class="app-shell${state.activeWorkspaceTabId ? "" : " library-shell"}${state.transferQueueOpen ? " queue-open" : ""}">
    <header class="workspace-header">${renderWordmark()}${renderGlobalActions()}</header>
    ${includeRail ? renderServerRail() : ""}
    <main class="main-area">
      <div class="update-notice-host" data-update-notice>${renderUpdateNotice(updates.state)}</div>
      ${server ? renderServerNavigation(server) : ""}
      ${isLocalWorkspace()
        ? `<section class="content-area content-area-local">${state.errorMessage ? `<div class="local-error">${renderInlineError()}</div>` : ""}${renderTerminal()}</section>`
        : dockShown()
          ? `<section class="content-area content-area-docked">${renderDockLayout()}</section>`
          : `<section class="content-area${server ? (state.activeView === "terminal" ? " content-area-terminal" : "") : " content-area-home"}">${server ? renderConnectedContent() : renderEmptyWorkspace()}</section>`}
      ${renderOperationBanner()}
    </main>
    ${renderTransferDrawer()}
  </div>${state.modal ? renderModal() : ""}${state.appDialogPrompt ? renderAppDialog() : ""}${state.transfer && !state.transfer.done && !state.transferQueueOpen ? renderTransferToast() : ""}${state.appToast ? renderAppToast() : ""}`;
}

function renderWordmark(): string {
  return `<button type="button" class="workspace-brand" data-action="workspace-home" aria-label="Hosts" title="Hosts">
    <span class="workspace-brand-mark" aria-hidden="true">${icon("logo")}</span><span class="workspace-brand-name">Ternway</span><span class="workspace-brand-home">Hosts</span>
  </button>`;
}

function renderGlobalActions(): string {
  const shortcut = shortcutLabel(state.keybindings, "toggle_command_palette", platform === "macos");
  const settings = platform === "macos" ? "Settings" : "Preferences";
  return `<div class="workspace-commandbar">
    ${renderTabBar()}
    <button type="button" class="workspace-command" data-action="command-search" title="Search commands${shortcut ? ` (${escapeHtml(shortcut)})` : ""}" aria-label="Search commands">
      ${icon("search")}<span>Search</span>${shortcut ? `<kbd>${escapeHtml(shortcut)}</kbd>` : ""}
    </button>
    <div class="workspace-global-actions">
      <button type="button" class="workspace-transfers" data-action="toggle-transfer-queue" aria-controls="transfer-drawer" aria-expanded="${state.transferQueueOpen}" aria-label="Transfers" title="Transfers">${icon("transfer")}<span>Transfers</span>${renderTransferBadge()}</button>
      <button type="button" class="workspace-global-settings" data-action="credential-settings" aria-keyshortcuts="${platform === "macos" ? "Meta+," : "Control+,"}" aria-label="${settings}" title="${settings} (${platform === "macos" ? "⌘," : "Ctrl+,"})">${icon("settings")}<span>${settings}</span></button>
    </div>
  </div>`;
}

export function renderOperationBanner(): string {
  if (!state.activeOperation) return "";
  const server = state.activeOperation.serverId ? state.snapshot.servers.find((item) => item.id === state.activeOperation?.serverId) : activeServer();
  return `<div class="operation-banner" role="status" aria-live="polite"><span class="operation-spinner"></span><div class="operation-copy"><strong>${escapeHtml(state.activeOperation.label)}</strong><span>${escapeHtml(server?.host ? `SSH can take a moment on ${server.host}. Your workspace is still available.` : "Your workspace is still available while this finishes.")}</span></div><button class="operation-cancel" data-action="cancel-operation">Cancel</button></div>`;
}

const connectionSearch = new ConnectionSearch();
export function filteredServers(): ServerProfile[] {
  const results = connectionSearch.filter(state.snapshot.servers, state.snapshot.connectionOrder, state.serverQuery);
  const servers = state.connectionFilter === "active" ? results.filter(rowConnected)
    : state.connectionFilter === "favorites" ? results.filter(server => server.favorite) : results;
  if (state.sidebarCopyPlacement) {
    const sourceIndex = servers.findIndex((server) => server.id === state.sidebarCopyPlacement?.sourceId);
    const copyIndex = servers.findIndex((server) => server.id === state.sidebarCopyPlacement?.copyId);
    if (sourceIndex >= 0 && copyIndex >= 0 && groupKey(servers[sourceIndex].groupName) === groupKey(servers[copyIndex].groupName)) {
      const [copy] = servers.splice(copyIndex, 1);
      servers.splice(copyIndex < sourceIndex ? sourceIndex : sourceIndex + 1, 0, copy);
    }
  }
  return servers;
}

export function normalizedGroupName(groupName?: string): string {
  return folderPath(groupName);
}

export function groupKey(groupName?: string): string {
  const path = normalizedGroupName(groupName);
  return path ? `folder:${path.toLowerCase()}` : "ungrouped";
}

function libraryNarrowed(): boolean {
  return state.connectionFilter !== "all" || Boolean(state.serverQuery.trim());
}

function libraryEmptyMessage(): string {
  if (state.serverQuery.trim()) return "No connections match your search.";
  if (state.connectionFilter === "active") return "No active connections.";
  if (state.connectionFilter === "favorites") return "No starred connections yet.";
  return "No connections yet.";
}

const filters = [["all", "All"], ["active", "Active"], ["favorites", "Starred"]] as const;

function libraryCount(count: number): string {
  return libraryNarrowed() ? `${count} of ${state.snapshot.servers.length} connections` : `${count} ${count === 1 ? "connection" : "connections"}`;
}

function syncLibraryControls(count: number): void {
  for (const link of root.querySelectorAll<HTMLElement>("[data-library-page]")) {
    const active = !state.activeWorkspaceTabId && state.libraryPage === link.dataset.libraryPage;
    if (active && link.getAttribute("aria-current") !== "page") link.setAttribute("aria-current", "page");
    else if (!active && link.hasAttribute("aria-current")) link.removeAttribute("aria-current");
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-connection-filter]")) {
    const pressed = String(button.dataset.connectionFilter === state.connectionFilter);
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
  }
  const countText = root.querySelector("[data-library-count]");
  const message = libraryCount(count);
  if (countText && countText.textContent !== message) countText.textContent = message;
  const railCount = root.querySelector("[data-rail-host-count]");
  const total = state.snapshot.servers.length;
  const hostCount = `${total} ${total === 1 ? "host" : "hosts"}`;
  if (railCount && railCount.textContent !== hostCount) railCount.textContent = hostCount;
  const clear = root.querySelector<HTMLButtonElement>('[data-action="clear-connection-search"]');
  if (clear && clear.hidden === Boolean(state.serverQuery)) clear.hidden = !state.serverQuery;
}

export function renderServerRail(): string {
  const libraryMenu = workspaceMenu("Connection library actions", "more",
    workspaceMenuItem("Connection libraries…", "layout", 'data-action="library-profiles"') +
    workspaceMenuItem("Git library sync", "refresh", 'data-action="git-library"') +
    workspaceMenuItem("Import SSH config", "download", 'data-action="import-ssh-config"') +
    workspaceMenuItem("Import Tailscale devices", "network", 'data-action="import-tailscale"') +
    workspaceMenuItem("New folder", "folder", 'data-action="create-connection-folder"') +
    workspaceMenuItem("Manage library", "settings", 'data-action="library-tools"'), "", "icon-button library-icon");
  const active = state.librarySelection.profiles.find(profile => profile.id === state.librarySelection.activeId);
  const libraryName = active && state.librarySelection.profiles.length > 1
    ? `<button type="button" class="library-profile-name" data-action="library-profiles" title="Switch connection library">${escapeHtml(active.name)}</button>` : "";
  return `<aside class="server-rail" id="connections-sidebar" data-sidebar="connections" aria-label="Connections">
    <div class="management-rail" data-library-rail hidden>
      <div class="management-switch"><button type="button" class="icon-button" data-sidebar-search aria-label="Open connection tree" title="Open connection tree">${icon("sidebar")}</button></div>
      ${renderRailNavigation()}
      <div class="management-status"><span data-rail-host-count></span></div>
    </div>
    <div class="sidebar-layout-controls" data-sidebar-compact hidden>
      <button type="button" class="icon-button sidebar-toggle" data-sidebar-toggle="connections" aria-controls="connections-sidebar" aria-label="Expand connections">${icon("sidebar")}</button>
    </div>
    <div class="compact-library" data-sidebar-compact hidden>
      <button class="icon-button" type="button" data-sidebar-search aria-label="Search connections" title="Search connections">${icon("search")}</button>
      <button class="icon-button" type="button" data-action="add-server" aria-label="New connection" title="New connection">${icon("plus")}</button>
      ${renderRailNavigation()}
    </div>
    <div class="server-rail-flyout" data-sidebar-expanded>
      <div class="sidebar-section server-section">
        <div class="library-heading">
          <button class="icon-button tree-toggle" type="button" data-sidebar-tree-toggle aria-controls="connections-tree" aria-expanded="true" aria-label="Hide connection list">${icon("chevron")}</button>
          <div class="library-heading-copy"><h2>Connections</h2><span data-library-count role="status">${libraryCount(state.snapshot.servers.length)}</span>${libraryName}</div>
          <button type="button" class="icon-button library-icon library-add" data-action="add-server" aria-label="New connection" title="New connection">${icon("plus")}</button>${libraryMenu}
        </div>
        <div class="connections-tree" id="connections-tree">
        <div class="sidebar-search"><span>${icon("search")}</span><input data-field="server-search" value="${escapeHtml(state.serverQuery)}" placeholder="Find a connection" aria-label="Search connections and notes"/><button type="button" class="icon-button" data-action="clear-connection-search" aria-label="Clear connection search" ${state.serverQuery ? "" : "hidden"}>${icon("close")}</button></div>
        <div class="library-filters" role="group" aria-label="Filter connections">${filters.map(([id, label]) => `<button type="button" data-action="filter-connections" data-connection-filter="${id}" aria-pressed="${state.connectionFilter === id}">${label}</button>`).join("")}</div>
        <div class="server-list"></div>
        </div>
      </div>
      ${sidebarSeparator("height")}
      <div class="server-rail-foot">
        <div class="rail-foot-controls">
          <button class="icon-button sidebar-hide" type="button" data-sidebar-toggle="connections" aria-controls="connections-sidebar" title="Collapse connections">${icon("sidebar")}</button>
          <button class="icon-button sidebar-width-reset" type="button" data-sidebar-reset="connections" aria-label="Reset connections width" title="Reset width">${icon("refresh")}</button>
        </div>
        ${renderRailNavigation()}
      </div>
    </div>
    ${sidebarSeparator()}
  </aside>`;
}

function renderRailNavigation(): string {
  return `<div class="rail-links">
    <nav class="library-navigation" aria-label="Manage">
        <p>Manage</p>
        ${railLink("Hosts", "server", "library-page", 'data-library-page="hosts"')}
        ${railLink("Keys", "key", "library-page", 'data-library-page="keys"')}
        ${railLink("Port forwarding", "network", "library-page", 'data-library-page="forwarding"')}
        ${railLink("Libraries", "folder", "library-profiles")}
      </nav>
      <nav class="library-navigation" aria-label="Utilities">
        <p>Utilities</p>
        ${railLink("Snippets", "terminalSmall", "library-page", 'data-library-page="snippets"')}
        ${railLink("Server monitor", "activity", "library-page", 'data-library-page="monitor"')}
        ${railLink("Workspaces", "layout", "workspace-library")}
        ${railLink("Remote desktop", "square", "open-desktop-screen")}
        ${railLink("FTPS", "files", "open-ftps")}
        ${railLink(platform === "macos" ? "Settings" : "Preferences", "settings", "credential-settings")}
      </nav>
  </div>`;
}

function railLink(label: string, glyph: string, action: string, attributes = ""): string {
  return `<button class="utility-link" type="button" data-action="${action}" ${attributes} aria-label="${label}" title="${label}">${icon(glyph)}<span>${label}</span></button>`;
}

const primaryViews = [
  ["terminal", "Terminal", "terminal"], ["files", "Files", "folder"],
  ["dashboard", "Overview", "dashboard"], ["logs", "Logs", "logs"],
] as const;
const toolGroups = [
  ["System", [["processes", "Processes", "processes"], ["services", "Services", "services"], ["disk", "Disk usage", "disk"], ["network", "Network", "network"]]],
  ["Runtime", [["docker", "Containers", "docker"], ["packages", "Packages", "packages"], ["cron", "Cron jobs", "cron"]]],
  ["Access", [["tunnels", "SSH tunnels", "network"], ["accounts", "Users & groups", "users"], ["commands", "Saved commands", "terminalSmall"], ["administration", "Administration", "shield"]]],
] as const;

function renderServerNavigation(server: ServerProfile): string {
  const linked = server.authMethod === "openSsh";
  const connected = activeServerIsConnected();
  const phase = activeTerminalTabs().find(tab => tab.id === state.activeTerminalTabId)?.phase;
  const label = connected ? "Connected" : phase === "launching" ? "Connecting…" : phase === "authenticating" ? "Awaiting authentication" :
    phase === "interactive" ? "OpenSSH running" : phase === "failed" ? "Connection failed" : "Disconnected";
  const sharingReason = !linked ? undefined : server.openSsh?.shareConnection === false ? "Enable connection sharing to use this view" :
    !connected ? "Authenticate in Terminal first" : undefined;
  const groups = linked ? [["Access", [toolGroups[2][1][0]]]] as const : toolGroups;
  const tools = groups.map(([title, items]) => `<span class="workspace-menu-label">${title}</span>${items.map(([view, name, glyph]) =>
    workspaceMenuItem(name, glyph, `data-view="${view}"${state.activeView === view ? ' aria-current="page"' : ""}`, sharingReason ?? unavailableToolReason(view, activeCapabilities(), server.authMethod))
  ).join("")}`).join("");
  const primary = linked ? primaryViews.slice(0, 2) : primaryViews;
  const activeTool = groups.flatMap(([, items]) => [...items]).find(([view]) => view === state.activeView);
  const address = (linked ? "OpenSSH · " : "") + hostEndpoint(server);
  const dockVisible = dockShown();
  const filesDock = state.activeView === "files" && dockVisible;
  const filesControl = state.activeView === "terminal" || state.activeView === "files";
  const dockLabel = dockVisible ? "Hide Terminal" : "Show Terminal";
  const dock = dockVisible ? activeDock() : undefined;
  const moveBelow = dock?.position === "right";
  const trailingPane = filesDock && dock?.terminalFirst ? "Files" : "Terminal";
  const dockLayout = dock ? workspaceMenu("Dock layout", "layout",
    workspaceMenuItem(`Move ${trailingPane} ${moveBelow ? "below" : "to the right"}`, moveBelow ? "down" : "chevron", 'data-action="dock-position"'),
    "Layout", "workspace-nav-link workspace-dock-layout") : "";
  const hostMenu = workspaceMenu("Connection actions", "more",
    `<div class="workspace-menu-address">${escapeHtml(address)}</div>${serverActions(server, true)}`);
  return `<div class="workspace-context">
  <div class="workspace-host"${connectionAccent(server.appearance)}>
    <div class="workspace-host-icon">${icon("server")}</div>
    <div class="workspace-host-name"><h1 title="${escapeHtml(server.name)}">${escapeHtml(server.name)}</h1><button type="button" class="workspace-endpoint" data-action="copy-host-address" data-address="${escapeHtml(hostEndpoint(server))}" title="Copy SSH endpoint"><span>${escapeHtml(address)}</span>${icon("copy")}</button></div>
    <div class="workspace-host-actions"><span class="workspace-connection-status" data-phase="${connected ? "connected" : phase ?? "idle"}" role="status"><i class="connection-dot${connected ? " online" : ""}"></i><span>${label}</span></span><button type="button" class="icon-button workspace-host-details" data-action="remote-host-details" data-remote-host-id="${escapeHtml(server.id)}" aria-label="Host details" title="Host details">${icon("info")}<span>Host details</span></button>${hostMenu}</div>
  </div>
  <nav class="workspace-nav" aria-label="Server views">
    <div class="workspace-primary-views">${primary.map(([view, name, glyph]) => `<button type="button" class="workspace-nav-link" data-view="${view}" aria-label="${name}" title="${escapeHtml(view === "files" && sharingReason ? sharingReason : name)}"${state.activeView === view && !filesDock ? ' aria-current="page"' : ""}${view === "files" && sharingReason ? " disabled" : ""}>${icon(glyph)}<span>${name}</span></button>`).join("")}</div>
    ${workspaceMenu("Server tools", "activity", tools, activeTool ? activeTool[1] : "Tools", `workspace-nav-link workspace-tools${activeTool ? " active" : ""}`)}
    <div class="workspace-dock-actions">${filesControl ? `<button type="button" class="button workspace-dock-toggle" data-action="dock-files" aria-pressed="${filesDock}" aria-label="Dock Files" title="${escapeHtml(filesDock ? "Return to full Terminal" : sharingReason ?? "Show Terminal and Files together")}"${sharingReason && !filesDock ? " disabled" : ""}>${icon("split")} <span>Dock Files</span><span class="workspace-dock-short">Dock</span></button>` :
      `<button type="button" class="button workspace-dock-toggle" data-action="toggle-dock" aria-pressed="${dockVisible}" aria-label="Dock terminal" title="${dockLabel}">${icon("split")} <span>${dockLabel}</span></button>`}${dockLayout}</div>
  </nav></div>`;
}

function rowConnected(server: ServerProfile): boolean {
  return connectedServerIds.has(server.id) || state.terminalTabs.some(tab => tab.serverId === server.id && Boolean(tab.sessionId) && !tab.closed && !tab.connecting && (server.authMethod !== "openSsh" || tab.phase === "ready"));
}
function connectionRowRevision(server: ServerProfile): string {
  return JSON.stringify([server.name, server.host, server.username, server.authMethod, server.openSsh?.alias, server.favorite, server.appearance, hostDetailsSummary(server), server.id === state.activeServerId, rowConnected(server)]);
}

function serverActions(server: ServerProfile, active = false): string {
  const id = escapeHtml(server.id);
  const action = (name: string, glyph: string, type: string) => workspaceMenuItem(name, glyph, `data-server-action="${type}" data-server-id="${id}"`);
  const resources = hostResourceInventory.get(server);
  const discovery = active ? "" : resources
    ? workspaceMenuItem(resources.expanded ? "Hide resources" : "Show resources", "docker", `data-action="discover-host-resources" data-resource-host="${id}"`)
    : workspaceMenuItem("Discover resources", "docker", `data-action="discover-host-resources" data-resource-host="${id}"`,
        server.authMethod === "openSsh" ? "Select a managed SSH connection to use container tools" : undefined);
  return (active ? "" : workspaceMenuItem("Host details", "info", `data-action="remote-host-details" data-remote-host-id="${id}"`)) +
    action("Edit connection", "edit", "edit") + action("Open another workspace", "plus", "new-tab") + discovery +
    workspaceMenuItem("Service and desktop shortcuts", "network", `data-action="service-shortcuts" data-shortcut-server-id="${id}"`) +
    workspaceMenuItem("Create desktop shortcut…", "plus", `data-action="save-host-launch" data-launch-id="${id}"`) +
    action("Duplicate connection", "copy", "duplicate") +
    workspaceMenuItem("Move to folder", "folder", `data-action="move-connection-folder" data-connection-id="${id}"`) +
    (active && (rowConnected(server) || activeTerminalTabs().some(tab => !tab.closed))
      ? workspaceMenuItem("Disconnect", "disconnect", 'data-action="disconnect"') : "") +
    `<div class="workspace-menu-divider"></div>${action("Delete connection…", "trash", "delete")}`;
}

export function renderRowMenu(anchor: HTMLElement): string | undefined {
  const row = anchor.closest<HTMLElement>(".server-item[data-server-id]");
  if (row) {
    const server = state.snapshot.servers.find(server => server.id === row.dataset.serverId);
    return server ? serverActions(server) : undefined;
  }
  const fileRow = anchor.closest<HTMLElement>("[data-remote-path]");
  const file = fileRow && state.remoteFiles.find(file => file.path === fileRow.dataset.remotePath);
  return file ? renderFileActions(file) : undefined;
}

export function renderServerItem(server: ServerProfile): string {
  const connected = rowConnected(server);
  const selected = server.id === state.activeServerId;
  const name = server.appearance?.label ? `${server.name} · ${server.appearance.label}` : server.name;
  const endpoint = server.authMethod === "openSsh" ? `OpenSSH · ${hostEndpoint(server)}` : server.host;
  const details = hostDetailsSummary(server);
  return `<div class="server-item ${selected ? "active" : ""}" data-server-id="${escapeHtml(server.id)}"${connectionAccent(server.appearance)} data-connection-revision="${escapeHtml(connectionRowRevision(server))}" role="button" tabindex="0"${selected ? ' aria-current="true"' : ""} aria-label="Open ${escapeHtml(name)} at ${escapeHtml(server.host)} (${connected ? "connected" : "idle"})" aria-keyshortcuts="Shift+F10" title="${escapeHtml(`${name} · ${server.host}`)}">
    <span class="server-avatar">${icon("server")}</span><span class="server-item-copy"><strong>${server.favorite ? icon("star") : ""}<span class="server-item-name">${escapeHtml(server.name)}</span></strong><span class="server-item-meta">${renderConnectionLabel(server.appearance)}<small title="${escapeHtml([endpoint, details].filter(Boolean).join(" · "))}">${escapeHtml(details || endpoint)}</small></span></span>
    <span class="connection-dot ${connected ? "online" : ""}" aria-hidden="true" title="${connected ? "Connected" : "Idle"}"></span><span class="server-item-actions">${workspaceMenu(`Actions for ${server.name}`, "more", null, "", "server-action")}</span>
  </div>`;
}

export function renderTabBar(): string {
  const firstRemote = state.localWorkspaceOpen ? undefined : state.openServerTabs[0]?.id;
  const remote = state.openServerTabs.map(tab => {
    const server = state.snapshot.servers.find(server => server.id === tab.serverId);
    return server ? renderWorkspaceTab({ id: tab.id, label: tab.label || server.name, appearance: server.appearance, active: tab.id === state.activeWorkspaceTabId, focusable: !state.activeWorkspaceTabId && tab.id === firstRemote, status: connectedServerIds.has(server.id) || hasInteractiveSession(server.id) ? "online" : undefined }) : "";
  }).join("");
  const local = state.localWorkspaceOpen ? renderWorkspaceTab({ id: "local", label: "Local", active: isLocalWorkspace(), focusable: !state.activeWorkspaceTabId, local: true, status: state.terminalTabs.some(tab => tab.workspaceTabId === "local" && !tab.closed) ? "online" : undefined }) : "";
  const newWorkspace = workspaceMenu("Open workspace", "plus",
    (!state.localWorkspaceOpen ? workspaceMenuItem("Local shell", "terminal", 'data-action="open-local"') : "") +
    workspaceMenuItem("New SSH connection", "server", 'data-action="add-server"') +
    workspaceMenuItem("Saved workspaces", "layout", 'data-action="workspace-library"') +
    workspaceMenuItem("New window", "square", 'data-action="new-workspace-window"'), "", "workspace-launcher");
  return `<div class="workspace-tabbar"><button type="button" class="workspace-home-tab" data-action="library-page" data-library-page="hosts" aria-label="Hosts" title="Hosts">${icon("server")}<span>Hosts</span></button><div class="workspace-tabs" role="tablist" aria-label="Open workspaces" data-tab-scroll>${local}${remote}</div>
    <div class="workspace-tab-tools">${newWorkspace}${renderTabActions("workspace", Boolean(local || remote))}</div>
  </div>`;
}

export function renderWelcome(fromEmpty = false): string {
  return `${fromEmpty && state.errorMessage ? renderInlineError() : ""}${renderWorkspaceHome(state.snapshot.servers, rowConnected, hostsPresentation(), savedWorkspaceEntries())}`;
}

function hostsPresentation() {
  return { ...state.hostsView, order: state.snapshot.connectionOrder, defaultFolder: state.snapshot.defaultConnectionFolder,
    folders: state.snapshot.connectionFolders, folderOrder: state.snapshot.connectionFolderOrder, health: hostHealth };
}

const hostGrids = new WeakMap<HTMLElement, HostsGrid>();

function hostsFocusKey(element: HTMLElement): string {
  const { action, hostGroup, libraryHost, serverId, serverAction, selectLibraryHost, remoteHostId } = element.dataset;
  return JSON.stringify([Boolean(element.closest(".hosts-inspector")), action, hostGroup, libraryHost, serverId, serverAction, selectLibraryHost, remoteHostId]);
}

function focusHostsControl(results: HTMLElement, key: string): void {
  const next = [...results.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")].find(element => hostsFocusKey(element) === key);
  (next ?? root.querySelector<HTMLElement>('[data-field="hosts-search"]'))?.focus({ preventScroll: true });
}

function clearHiddenHostInspector(results: HTMLElement): void {
  if (state.hostsView.selectedId && !results.querySelector(".hosts-inspector")) state.hostsView.selectedId = null;
}

export function updateSelectedHost(): void {
  const host = state.snapshot.servers.find(server => server.id === state.hostsView.selectedId);
  updateHostInspector(root, host, rowConnected);
}

export function updateHostsResults(retainFocus = false): void {
  const results = root.querySelector<HTMLElement>("[data-hosts-results]");
  if (!results) return;
  const current = document.activeElement;
  const focused = retainFocus && current instanceof HTMLElement && results.contains(current) ? hostsFocusKey(current) : undefined;
  const view = hostsPresentation();
  let grid = hostGrids.get(results);
  if (!grid) { grid = new HostsGrid(results, state.snapshot.servers, rowConnected, view); hostGrids.set(results, grid); }
  grid.update(state.snapshot.servers, rowConnected, view);
  clearHiddenHostInspector(results);
  if (focused && (!current?.isConnected || current !== document.activeElement)) focusHostsControl(results, focused);
  const connect = root.querySelector<HTMLButtonElement>("[data-hosts-connect]");
  if (connect) connect.disabled = !state.hostsView.query.trim();
  const sort = root.querySelector('[aria-label="Sort hosts"] > span');
  const label = `Sort: ${hostSorts.find(([id]) => id === (state.hostsView.sort ?? "recent"))?.[1]}`;
  if (sort && sort.textContent !== label) sort.textContent = label;
  root.querySelector(".hosts-filter-menu")?.setAttribute("data-filtered", String(state.hostsView.favoritesOnly || Boolean(state.hostsView.selectedHosts)));
}

export function renderEmptyWorkspace(): string {
  if (state.libraryPage === "keys") return renderKeysLibrary();
  if (state.libraryPage === "forwarding") return `${state.errorMessage ? renderInlineError() : ""}${renderForwardingLibrary()}`;
  if (state.libraryPage === "monitor") return renderServerMonitor();
  if (state.libraryPage === "snippets") return `${state.errorMessage ? renderInlineError() : ""}${renderSnippets()}`;
  return renderWelcome(true);
}

/** The current server view with the server's terminals docked beside it (terminal.ts mounts them). */
function renderDockLayout(): string {
  const dock = activeDock()!;
  const filesDock = state.activeView === "files" && dock.terminalFirst;
  const current = activeTerminalTabs().find(tab => tab.id === state.activeTerminalTabId);
  const content = `<div class="dock-main">${renderConnectedContent()}</div>`;
  const terminal = `<section class="terminal-dock" id="terminal-dock"><div class="terminal-session-bar">${renderTabStrip()}${renderTerminalControls(current?.remoteEditId ? undefined : current)}</div><div class="terminal-surface" data-terminal-surface></div></section>`;
  const divider = `<div class="dock-divider" data-dock-divider role="separator" tabindex="0" aria-label="Terminal pane size" aria-controls="terminal-dock" aria-orientation="${dock.position === "right" ? "vertical" : "horizontal"}" aria-valuemin="${DOCK_MIN_PERCENT}" aria-valuemax="${DOCK_MAX_PERCENT}" aria-valuenow="${Math.round(dock.ratio * 100)}"></div>`;
  return `<div class="dock-layout dock-${dock.position}${filesDock ? " dock-files" : ""}" style="--dock-ratio: ${dock.ratio}">${filesDock ? terminal + divider + content : content + divider + terminal}</div>`;
}

export function renderConnectedContent(): string {
  const server = activeServer();
  if (!server) return renderWelcome();
  if (state.activeView === "terminal") return renderView();
  const titles: Record<Exclude<View, "terminal">, string> = {
    dashboard: "Overview",
    processes: "Processes",
    services: "Systemd services",
    files: "Files",
    disk: "Disk usage",
    docker: "Container platform",
    logs: "System logs",
    network: "Network sockets",
    cron: "Cron jobs",
    packages: "Packages",
    accounts: "Users & groups",
    administration: "Administration",
    commands: "Saved commands",
    tunnels: "SSH tunnels",
  };
  const title = titles[state.activeView];
  if (state.activeView === "files" || state.activeView === "logs") return renderView();
  const timestamp = state.dashboard?.profile?.connectedAt;
  const snapshotNotice = state.activeView === "dashboard" && timestamp
    ? `<span class="overview-snapshot-note">Snapshot at ${escapeHtml(formatDate(timestamp))}</span>` : "";
  return `<div class="page-head"><h2>${title === "Overview" ? "System overview" : title}</h2><div class="page-actions">${snapshotNotice}<button class="button button-quiet" data-action="refresh">${icon("refresh")} Refresh</button></div></div>${renderView()}`;
}

export function renderView(): string {
  if (viewTransitionIsCurrent()) return renderViewLoading();
  if (state.activeView === "dashboard" && !state.activeOperation && !state.dashboard && !activeServerIsConnected()) return `${state.errorMessage ? renderInlineError() : ""}${renderConnectPrompt()}`;
  if (state.errorMessage && state.activeView !== "dashboard") return `${renderError()}${renderViewBody()}`;
  return `${state.errorMessage ? renderInlineError() : ""}${renderViewBody()}`;
}

export function renderConnectPrompt(): string {
  const server = activeServer();
  if (!server) return renderWelcome();
  const bastion = state.snapshot.servers.find((candidate) => candidate.id === server.jumpHostId);
  const route = bastion
    ? ` The connection routes through ${escapeHtml(profileRouteLabel(bastion))}.`
    : "";
  const savedDetails = server.hostInfo ? `<button class="button button-quiet" data-action="remote-host-details" data-remote-host-id="${escapeHtml(server.id)}">${icon("info")} View last observed details</button>` : "";
  return `<div class="connect-prompt"><div class="connect-prompt-art">${icon("terminalSmall")}</div><h2>Connect to ${escapeHtml(server.name)}</h2><p>${escapeHtml(server.host)}${route}</p><button class="button button-primary" type="button" data-action="connect">${icon("play")} Connect</button>${savedDetails}</div>`;
}

export function renderViewBody(): string {
  switch (state.activeView) {
    case "dashboard": return renderDashboard();
    case "terminal": return renderTerminal();
    case "processes": return renderProcesses();
    case "services": return renderServices();
    case "files": return renderFileTabs(renderFiles);
    case "disk": return renderDisk();
    case "docker": return renderDocker();
    case "logs": return renderLogs();
    case "network": return renderNetwork();
    case "cron": return renderCron();
    case "packages": return renderPackages();
    case "accounts": return renderAccounts();
    case "administration": return renderAdministration();
    case "commands": return renderCommands();
    case "tunnels": return renderTunnels();
  }
}

export function renderViewLoading(): string {
  const server = activeServer();
  const firstConnection = !activeServerIsConnected();
  const title = state.activeOperation?.label ?? (firstConnection ? "Establishing a secure connection…" : "Loading this view…");
  const detail = firstConnection
    ? `Connecting to ${server?.host ?? "the server"} to load this view. ${server?.authMethod === "sshAgent" ? AGENT_APPROVAL_HINT : "SSH can take a moment on the first connection."}`
    : `Reading fresh information from ${server?.host ?? "the server"}. You can switch views or cancel at any time.`;
  return `<div class="view-loading" role="status" aria-live="polite" aria-busy="true"><div class="view-loading-card"><div class="view-loading-mark"><div class="spinner"></div>${icon("logo")}</div><div><strong>${escapeHtml(title)}</strong><p>${escapeHtml(detail)}</p></div></div><div class="view-loading-skeleton" aria-hidden="true"><span></span><span></span><span></span><span></span></div></div>`;
}

export function renderError(): string {
  return renderErrorView(state.errorMessage);
}

export function renderInlineError(): string {
  return renderInlineErrorView(state.errorMessage);
}
