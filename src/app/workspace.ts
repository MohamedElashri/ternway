import { confirmTerminalClose } from "./terminal-close";
import { remainingTab } from "./tab-order";
import { closeConnectionsOverlay } from "./sidebar-layout";
import { invoke } from "@tauri-apps/api/core";
import type { AccountSnapshot, AppStateSnapshot, AuthorizedKey, CommandResult, ComposeProject, CronJob, DiskExplorerSnapshot, FirewallSnapshot, PackagePage, Page, PortInfo, ProcessInfo, SavedCommand, SecuritySnapshot, ServerCapabilities, ServiceInfo, TunnelConfig, TunnelStatus } from "../types";
import { ensureDockerContainersForLogs } from "./actions/containers";
import { loadLogFileChoices, loadLogViewer, stopLogViewer, updateLogTargetLabel } from "./actions/logs";
import { loadDashboard, loadDockerSection, loadFiles } from "./actions/remote";
import { errorText, OperationCancelledError } from "./command-client";
import { render } from "./render";
import { cancelCurrentOperation, invokeCommand, setError } from "./session";
import { activeServer, activeCapabilities, activeDock, activeTerminalTabByWorkspace, activeTerminalTabs, activeWorkspaceTab, connectedServerIds, hostHealth, isLocalWorkspace, LOCAL_SERVER_ID, LOCAL_WORKSPACE_ID, createLogViewer, dashboardSnapshots, directoryHistories, PORT_PAGE_SIZE, PROCESS_PAGE_SIZE, root, serverTabViews, SERVICE_PAGE_SIZE, state, terminalDocks } from "./state";
import { closeTerminalPanes, disposeTerminalSurfaces, openNewTerminal, splitTerminalOnHost } from "./terminal";
import type { View } from "./types";
import { ensureLocalFiles, forgetFilePanes } from "./file-panes";
import { confirmCloseFileEditors, forgetFileEditors } from "./file-editor";
import { showToast } from "./toasts";
import { refreshSavedWorkspaceEntries } from "./workspace-library";
import { refreshSnippets } from "./snippets";

export function clearRefreshTimer(): void {
  if (state.refreshTimer !== undefined) window.clearInterval(state.refreshTimer);
  state.refreshTimer = undefined;
}

export function resetPaginationState(): void {
  state.processesHasMore = false;
  state.servicesHasMore = false;
  state.filesHaveMore = false;
  state.portsHaveMore = false;
  state.dockerLoaded = { containers: false, images: false, volumes: false, networks: false };
  state.dockerHasMore = { containers: false, images: false, volumes: false, networks: false };
}

export function clearContainerLogs(): void {
  if (state.containerLogViewer?.streamId) void invoke("close_log_stream", { sessionId: state.containerLogViewer.streamId }).catch(() => undefined);
  state.containerLogViewer = null;
  state.shouldScrollToContainerLogs = false;
}

export function viewRequestIsCurrent(serverId: string, view: View, version: number): boolean {
  return state.activeServerId === serverId && state.activeView === view && state.navigationVersion === version;
}

export function viewTransitionIsCurrent(): boolean {
  return Boolean(state.viewTransition && viewRequestIsCurrent(state.viewTransition.serverId, state.viewTransition.view, state.viewTransition.version));
}

export function shortId(value: string): string { return value.slice(0, 12); }

export function scrollPanelIntoView(selector: string): boolean {
  const content = root.querySelector<HTMLElement>(".content-area");
  const panel = root.querySelector<HTMLElement>(selector);
  if (!content || !panel) return false;
  const contentRect = content.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const targetTop = content.scrollTop + panelRect.top - contentRect.top - 18;
  content.scrollTo({
    top: Math.max(0, targetTop),
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
  return true;
}

export function scrollContainerLogsIntoView(): boolean { return scrollPanelIntoView(".container-log-panel"); }

export function scrollCommandResultsIntoView(): boolean { return scrollPanelIntoView("[data-command-results]"); }

export function setCommandResults(results: CommandResult[], focus = true): void {
  state.commandResults = results;
  state.shouldScrollToCommandResults = focus && results.length > 0;
}

export function clearCommandResults(): void {
  state.commandResults = [];
  state.shouldScrollToCommandResults = false;
}

let workspaceSelection = 0;
let libraryTunnelRequest = 0;
const fileLocations = new Map<string, { path: string; query: string }>();

export async function selectServer(serverId: string, openAnother = false, startShell = true): Promise<void> {
  closeConnectionsOverlay(root);
  const tab = (!openAnother ? state.openServerTabs.find((item) => item.serverId === serverId) : undefined)
    ?? { id: crypto.randomUUID(), serverId };
  if (!state.openServerTabs.includes(tab)) state.openServerTabs.push(tab);
  await selectWorkspaceTab(tab.id, startShell);
}

export async function openSelectedHostSplits(): Promise<void> {
  const selected = state.hostsView.selectedHosts;
  const ids = [...new Set(selected ?? [])].filter(id => state.snapshot.servers.some(host => host.id === id)).slice(0, 4);
  if (state.activeWorkspaceTabId || state.libraryPage !== "hosts" || ids.length < 2) return;
  const [first, second, third, fourth] = ids;
  const workspace = { id: crypto.randomUUID(), serverId: first, label: `${ids.length} hosts` };
  state.openServerTabs.push(workspace);
  await selectWorkspaceTab(workspace.id);
  const left = state.terminalTabs.find(tab => tab.workspaceTabId === workspace.id && tab.serverId === first);
  if (!left || state.activeWorkspaceTabId !== workspace.id) return;
  const right = await splitTerminalOnHost(left, second, "right");
  if (third && state.activeWorkspaceTabId === workspace.id) await splitTerminalOnHost(left, third, "down");
  if (fourth && right && state.activeWorkspaceTabId === workspace.id) await splitTerminalOnHost(right, fourth, "down");
  state.hostsView.selectedHosts = undefined;
}

async function leaveActiveWorkspace(): Promise<void> {
  cancelCurrentOperation();
  if (state.activeWorkspaceTabId) {
    if (state.activeServerId) fileLocations.set(state.activeWorkspaceTabId, { path: state.remotePath, query: state.remoteFileSearch });
    if (state.dashboard) dashboardSnapshots.set(state.activeWorkspaceTabId, state.dashboard);
    serverTabViews.set(state.activeWorkspaceTabId, state.activeView);
    if (state.activeTerminalTabId) activeTerminalTabByWorkspace.set(state.activeWorkspaceTabId, state.activeTerminalTabId);
  }
  const logs = state.logsViewer;
  const containerLogs = state.containerLogViewer;
  await Promise.all([
    logs.streamId && stopLogViewer(logs, "paused"),
    containerLogs?.streamId && stopLogViewer(containerLogs, "paused"),
  ]);
}

/** Show the workspace launcher while keeping shells, SSH connections, and layouts open. */
export async function showWorkspaceHome(page: typeof state.libraryPage = "hosts", focus = true): Promise<void> {
  closeConnectionsOverlay(root);
  const selection = ++workspaceSelection;
  if (state.activeWorkspaceTabId) await leaveActiveWorkspace();
  if (selection !== workspaceSelection) return;
  clearRefreshTimer();
  state.navigationVersion += 1;
  state.activeWorkspaceTabId = null;
  state.libraryPage = page;
  state.activeServerId = null;
  state.activeTerminalTabId = null;
  state.activeView = "terminal";
  state.connection = null;
  state.detectedCapabilities = null;
  state.dashboard = null;
  state.errorMessage = "";
  state.viewTransition = null;
  render();
  if (page === "hosts") void refreshSavedWorkspaceEntries().catch(error => showToast(errorText(error), "info"));
  if (page === "forwarding") await loadLibraryTunnels();
  if (page === "snippets") await refreshSnippets();
  if (focus && selection === workspaceSelection) root.querySelector<HTMLElement>(page === "hosts" ? '[data-field="hosts-search"]' : ".workspace-home-intro h1")?.focus({ preventScroll: true });
}

export async function loadLibraryTunnels(): Promise<void> {
  if (state.activeWorkspaceTabId || state.libraryPage !== "forwarding") return;
  const version = state.navigationVersion;
  const request = ++libraryTunnelRequest;
  state.libraryTunnelsLoading = true;
  render();
  try {
    const data = await invoke<{ tunnels: TunnelConfig[]; statuses: TunnelStatus[] }>("list_library_tunnels");
    if (request !== libraryTunnelRequest || version !== state.navigationVersion) return;
    state.tunnels = data.tunnels;
    state.tunnelStatuses = data.statuses;
  } catch (error) {
    if (request === libraryTunnelRequest && version === state.navigationVersion) state.errorMessage = errorText(error);
  } finally {
    if (request === libraryTunnelRequest) {
      state.libraryTunnelsLoading = false;
      if (version === state.navigationVersion) render();
    }
  }
}

export function filesUnavailableReason(server = activeServer()): string | undefined {
  if (server?.authMethod !== "openSsh") return;
  if (server.openSsh?.shareConnection === false) return "Enable OpenSSH connection sharing to open Files.";
  if (!connectedServerIds.has(server.id)) return "Finish authenticating in Terminal to open Files.";
}

export async function dockFiles(serverId = state.activeServerId): Promise<void> {
  if (!serverId) return;
  if (state.activeServerId !== serverId) await selectServer(serverId);
  const workspaceId = state.activeWorkspaceTabId;
  if (!workspaceId || state.activeServerId !== serverId) return;
  const unavailable = filesUnavailableReason();
  if (unavailable) {
    showToast(unavailable, "info");
    return;
  }
  const previous = terminalDocks.get(workspaceId);
  terminalDocks.set(workspaceId, {
    open: true, terminalFirst: true, position: previous?.position ?? "right", ratio: previous?.ratio ?? 0.48,
  });
  if (state.activeView === "files") render();
  else await setView("files");
  if (state.activeWorkspaceTabId === workspaceId && state.activeView === "files" && !activeTerminalTabs().length) {
    await openNewTerminal();
  }
}

export async function showFullWorkspaceView(view: "terminal" | "files"): Promise<void> {
  const dock = activeDock();
  if (dock?.open) {
    dock.open = false;
    if (state.activeView === view) { render(); return; }
  }
  if (state.activeView !== view) await setView(view);
}

/** Switches to the local workspace, starting a shell if none is open. */
export async function selectLocalWorkspace(startShell = true): Promise<void> {
  const selection = ++workspaceSelection;
  state.localWorkspaceOpen = true;
  if (!isLocalWorkspace()) {
    await leaveActiveWorkspace();
    if (selection !== workspaceSelection) return;
    clearRefreshTimer();
    state.navigationVersion += 1;
    state.activeWorkspaceTabId = LOCAL_WORKSPACE_ID;
    state.activeServerId = null;
    state.connection = null;
    state.detectedCapabilities = null;
    state.dashboard = null;
    state.viewTransition = null;
  }
  state.activeView = "terminal";
  const savedTerminalId = activeTerminalTabByWorkspace.get(LOCAL_WORKSPACE_ID);
  state.activeTerminalTabId = savedTerminalId && activeTerminalTabs().some((tab) => tab.id === savedTerminalId)
    ? savedTerminalId
    : activeTerminalTabs().at(-1)?.id ?? null;
  if (startShell && !activeTerminalTabs().length) await openNewTerminal();
  else render();
}

export async function selectWorkspaceTab(workspaceTabId: string, startShell = true): Promise<void> {
  if (workspaceTabId === LOCAL_WORKSPACE_ID) return selectLocalWorkspace(startShell);
  const selection = ++workspaceSelection;
  if (workspaceTabId === state.activeWorkspaceTabId) return;
  const nextTab = state.openServerTabs.find((tab) => tab.id === workspaceTabId);
  if (!nextTab) return;
  await leaveActiveWorkspace();
  if (selection !== workspaceSelection || !state.openServerTabs.includes(nextTab)) return;
  state.activeWorkspaceTabId = workspaceTabId;
  state.activeServerId = nextTab.serverId;
  state.activeView = serverTabViews.get(workspaceTabId) ?? "terminal";
  const savedTerminalId = activeTerminalTabByWorkspace.get(workspaceTabId);
  state.activeTerminalTabId = savedTerminalId && state.terminalTabs.some((tab) => tab.id === savedTerminalId && tab.workspaceTabId === workspaceTabId)
    ? savedTerminalId
    : activeTerminalTabs().at(-1)?.id ?? null;
  state.connection = null;
  state.detectedCapabilities = null;
  state.dashboard = dashboardSnapshots.get(workspaceTabId) ?? null;
  state.processes = [];
  state.services = [];
  state.docker = null;
  state.composeProjects = [];
  state.composeProjectsServerId = null;
  state.ports = [];
  state.cronJobs = [];
  state.packagePage = null;
  state.accounts = null;
  state.remoteFiles = [];
  const fileLocation = fileLocations.get(workspaceTabId);
  state.remotePath = fileLocation?.path ?? "/";
  state.remoteFileSearch = fileLocation?.query ?? "";
  state.logsViewer = createLogViewer({ source: "system", label: "System logs" }, 100);
  clearContainerLogs();
  resetPaginationState();
  state.viewTransition = null;
  clearRefreshTimer();
  await setView(state.activeView, startShell);
}

/** Closes SSH terminals for one server, or for every server. Local shells are left open. */
export async function closeInteractiveSessions(serverId?: string): Promise<void> {
  const closingTabs = state.terminalTabs.filter((tab) => serverId ? tab.serverId === serverId : tab.serverId !== LOCAL_SERVER_ID);
  for (const tab of closingTabs) {
    if (tab.sessionId) await invoke("close_terminal", { sessionId: tab.sessionId }).catch(() => undefined);
  }
  state.terminalTabs = state.terminalTabs.filter((tab) => !closingTabs.includes(tab));
  if (!isLocalWorkspace() && (!serverId || state.activeServerId === serverId)) state.activeTerminalTabId = null;
  for (const tab of state.openServerTabs.filter((item) => !serverId || item.serverId === serverId)) activeTerminalTabByWorkspace.delete(tab.id);
  disposeTerminalSurfaces(closingTabs);
}

const workspaceOrder = (): string[] => [
  ...(state.localWorkspaceOpen ? [LOCAL_WORKSPACE_ID] : []),
  ...state.openServerTabs.map(tab => tab.id),
];

export function closeWorkspaceTab(workspaceTabId: string): Promise<void> {
  return closeWorkspaceTabs([workspaceTabId]);
}

let closingWorkspaces = false;
export async function closeWorkspaceTabs(workspaceTabIds: readonly string[], title?: string): Promise<void> {
  if (closingWorkspaces || !workspaceTabIds.length) return;
  const requested = new Set(workspaceTabIds);
  const known = new Set(workspaceOrder().filter(id => requested.has(id)));
  if (!known.size) return;
  const tabs = state.terminalTabs.filter(tab => known.has(tab.workspaceTabId));
  const prompt = title ?? (known.has(LOCAL_WORKSPACE_ID) ? "Close local workspace" : "Close server workspace");
  closingWorkspaces = true;
  try {
    if (!await confirmTerminalClose(tabs, prompt)) return;
    if (!await confirmCloseFileEditors(prompt, known)) return;
    if (known.has(state.activeWorkspaceTabId ?? "")) cancelCurrentOperation();
    await closeTerminalPanes(tabs);

    // A pane that could not finish saving remains in its workspace for retry.
    const order = workspaceOrder();
    const removed = new Set(order.filter(id => known.has(id) && !state.terminalTabs.some(tab => tab.workspaceTabId === id)));
    if (!removed.size) { render(); return; }
    if (removed.has(state.activeWorkspaceTabId ?? "")) await leaveActiveWorkspace();

    const servers = new Set(state.openServerTabs.filter(tab => removed.has(tab.id)).map(tab => tab.serverId));
    for (const pane of tabs) if (removed.has(pane.workspaceTabId) && pane.serverId !== LOCAL_SERVER_ID) servers.add(pane.serverId);
    state.openServerTabs = state.openServerTabs.filter(tab => !removed.has(tab.id));
    if (removed.has(LOCAL_WORKSPACE_ID)) state.localWorkspaceOpen = false;
    for (const id of removed) {
      activeTerminalTabByWorkspace.delete(id);
      serverTabViews.delete(id);
      dashboardSnapshots.delete(id);
      fileLocations.delete(id);
      directoryHistories.delete(id);
      forgetFilePanes(id);
      forgetFileEditors(id);
      terminalDocks.delete(id);
    }
    const disconnects = [...servers].filter(id => !state.openServerTabs.some(tab => tab.serverId === id) && !state.terminalTabs.some(tab => tab.serverId === id)).map(async serverId => {
      connectedServerIds.delete(serverId);
      await invoke("disconnect_server", { serverId }).catch(() => undefined);
    });

    const active = state.activeWorkspaceTabId;
    if (active && removed.has(active)) {
      const next = remainingTab(order, active, new Set(workspaceOrder()));
      workspaceSelection++;
      state.navigationVersion++;
      clearRefreshTimer();
      state.activeWorkspaceTabId = null;
      state.activeServerId = null;
      state.activeTerminalTabId = null;
      state.connection = null;
      state.detectedCapabilities = null;
      state.dashboard = null;
      state.viewTransition = null;
      if (next) await selectWorkspaceTab(next, false);
      else render();
    } else render();
    await Promise.all(disconnects);
  } finally {
    closingWorkspaces = false;
  }
}

let snapshotVersion = 0;
export function invalidateSnapshot(): void { snapshotVersion++; }

export async function refreshSnapshot(loadView = true): Promise<void> {
  const version = ++snapshotVersion;
  const snapshot = await invokeCommand<AppStateSnapshot>("get_state");
  if (version !== snapshotVersion) return;
  await applySnapshot(snapshot, loadView);
}

export async function applySnapshot(snapshot: AppStateSnapshot, loadView = false): Promise<void> {
  invalidateSnapshot();
  state.snapshot = snapshot;
  const activeTabIndex = state.activeWorkspaceTabId ? state.openServerTabs.findIndex((tab) => tab.id === state.activeWorkspaceTabId) : -1;
  const removed = state.openServerTabs.filter(tab => !snapshot.servers.some(server => server.id === tab.serverId));
  state.openServerTabs = state.openServerTabs.filter(tab => !removed.includes(tab));
  for (const tab of removed) {
    forgetFileEditors(tab.id);
    forgetFilePanes(tab.id);
    hostHealth.delete(tab.serverId);
  }
  for (const id of directoryHistories.keys()) {
    if (!state.openServerTabs.some(tab => tab.id === id)) {
      directoryHistories.delete(id);
      forgetFilePanes(id);
    }
  }
  if (state.activeServerId && !state.snapshot.servers.some((server) => server.id === state.activeServerId)) {
    const nextTab = state.openServerTabs[Math.min(Math.max(activeTabIndex, 0), state.openServerTabs.length - 1)] ?? null;
    state.activeWorkspaceTabId = nextTab?.id ?? null;
    state.activeServerId = nextTab?.serverId ?? null;
    if (!nextTab) { await selectLocalWorkspace(); return; }
  }
  if (state.activeServerId && !activeWorkspaceTab()) {
    const tab = { id: crypto.randomUUID(), serverId: state.activeServerId };
    state.openServerTabs.push(tab);
    state.activeWorkspaceTabId = tab.id;
  }
  if (loadView && state.activeServerId) await loadActiveView();
}

export async function setView(view: View, startShell = true): Promise<void> {
  const serverId = state.activeServerId;
  if (!serverId) return;
  const server = activeServer();
  if (server?.authMethod === "openSsh" && view !== "terminal" &&
    (!["files", "tunnels"].includes(view) || server.openSsh?.shareConnection === false || !connectedServerIds.has(serverId))) view = "terminal";
  cancelCurrentOperation();
  const version = ++state.navigationVersion;
  if (state.activeView !== view) clearCommandResults();
  if (state.activeView === "logs" && view !== "logs") {
    state.logsViewer.following = false;
    await stopLogViewer(state.logsViewer, "paused");
    if (version !== state.navigationVersion || serverId !== state.activeServerId) return;
  }
  if (state.activeView === "docker" && view !== "docker") clearContainerLogs();
  state.activeView = view;
  if (state.activeWorkspaceTabId) serverTabViews.set(state.activeWorkspaceTabId, view);
  state.errorMessage = "";
  clearRefreshTimer();
  const reuseDashboardSnapshot = view === "dashboard" && state.dashboard !== null;
  const reuseContainerSnapshot = view === "docker" && (state.containerPlatformTab === "compose"
    ? state.composeProjectsServerId === state.activeServerId
    : state.dockerLoaded[state.dockerTab]);
  state.viewTransition = view === "terminal" || reuseDashboardSnapshot || reuseContainerSnapshot ? null : { serverId, view, version };
  render();
  if (view === "terminal") {
    if (startShell && !activeTerminalTabs().length) await openNewTerminal();
    return;
  }
  await loadActiveView(!reuseDashboardSnapshot && !reuseContainerSnapshot);
}

function scheduleViewRefresh(interval: number): void {
  state.refreshTimer = window.setInterval(() => {
    if (!state.activeOperation && !state.modal && !state.appDialogPrompt
      && !root.querySelector(".workspace-menu, .custom-select.open")) void loadActiveView();
  }, interval);
}

export async function loadActiveView(showTransition = false, forceRefresh = false): Promise<void> {
  if (!state.activeServerId || state.activeView === "terminal") { render(); return; }
  const serverId = state.activeServerId;
  const view = state.activeView;
  const version = state.navigationVersion;
  if (showTransition) state.viewTransition = { serverId, view, version };
  state.errorMessage = ""; clearRefreshTimer(); render();
  try {
    switch (view) {
      case "dashboard": {
        if (!state.dashboard || forceRefresh) await loadDashboard(serverId, version);
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        break;
      }
      case "processes": {
        const nextProcesses = await invokeCommand<Page<ProcessInfo>>("get_processes", { serverId, offset: 0, limit: Math.max(PROCESS_PAGE_SIZE, state.processes.length) });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.processes = nextProcesses.items; state.processesHasMore = nextProcesses.hasMore; scheduleViewRefresh(5_000); break;
      }
      case "services": {
        const nextServices = await invokeCommand<Page<ServiceInfo>>("get_services", { serverId, offset: 0, limit: Math.max(SERVICE_PAGE_SIZE, state.services.length) });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.services = nextServices.items; state.servicesHasMore = nextServices.hasMore; break;
      }
      case "disk": {
        const nextSnapshot = await invokeCommand<DiskExplorerSnapshot>("get_disk_snapshot", { serverId });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.diskSnapshot = nextSnapshot;
        if (!nextSnapshot.dockerUsage && state.diskTab === "docker") state.diskTab = "mounts";
        state.diskVarLog = null;
        state.diskVarLogLoading = false;
        break;
      }
      case "files":
        void ensureLocalFiles();
        await loadFiles(serverId, version);
        break;
      case "docker": {
        if (state.containerPlatformTab === "compose" && (forceRefresh || state.composeProjectsServerId !== serverId)) {
          state.composeProjects = await invokeCommand<ComposeProject[]>("get_compose_projects", { serverId });
          state.composeProjectsServerId = serverId;
        }
        else if (state.containerPlatformTab === "runtime" && (forceRefresh || !state.dockerLoaded[state.dockerTab])) {
          await loadDockerSection(false, serverId, version);
        }
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        break;
      }
      case "logs": {
        if (!activeCapabilities()) {
          const capabilities = await invokeCommand<ServerCapabilities>("get_server_capabilities", { serverId });
          if (!viewRequestIsCurrent(serverId, view, version)) return;
          state.detectedCapabilities = capabilities;
        }
        const capabilities = activeCapabilities();
        if (state.logsViewer.target.source === "system" && !capabilities?.journalctl && !capabilities?.logread) {
          state.logsViewer = createLogViewer({ source: "file", label: "Log file" }, state.logsViewer.lines);
        }
        updateLogTargetLabel(state.logsViewer);
        if (state.logsViewer.target.source === "container" || (state.logsViewer.target.source === "file" && Boolean(capabilities?.docker || capabilities?.podman))) {
          await ensureDockerContainersForLogs(serverId, version);
        }
        if (state.logsViewer.target.source === "file") await loadLogFileChoices(serverId, version);
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        if (state.logsViewer.target.source === "file" && !state.logsViewer.target.filePath) break;
        await loadLogViewer(state.logsViewer, "workspace", false);
        break;
      }
      case "network": {
        const nextPorts = await invokeCommand<Page<PortInfo>>("get_ports", { serverId, offset: 0, limit: Math.max(PORT_PAGE_SIZE, state.ports.length) });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.ports = nextPorts.items; state.portsHaveMore = nextPorts.hasMore; scheduleViewRefresh(8_000); break;
      }
      case "cron": {
        const next = await invokeCommand<CronJob[]>("get_cron_jobs", { serverId });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.cronJobs = next; break;
      }
      case "packages": {
        const next = await invokeCommand<PackagePage>("get_packages", { serverId, query: state.packageQuery, upgradesOnly: state.packageUpgradesOnly, offset: 0, limit: Math.max(100, state.packagePage?.packages.items.length ?? 0) });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.packagePage = next; break;
      }
      case "accounts": {
        const next = await invokeCommand<AccountSnapshot>("get_accounts", { serverId });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.accounts = next; break;
      }
      case "administration": await loadAdministrationTab(serverId, version); break;
      case "commands": {
        const nextCommands = await invokeCommand<SavedCommand[]>("get_saved_commands", { serverId });
        if (!viewRequestIsCurrent(serverId, view, version)) return;
        state.savedCommands = nextCommands;
        break;
      }
      case "tunnels": {
        state.tunnels = await invokeCommand<TunnelConfig[]>("get_tunnels", { serverId });
        state.tunnelStatuses = await invokeCommand<TunnelStatus[]>("get_tunnel_statuses", { serverId });
        break;
      }
    }
  } catch (error) {
    if (!(error instanceof OperationCancelledError) && !errorText(error).toLowerCase().includes("operation cancelled") && viewRequestIsCurrent(serverId, view, version)) {
      state.errorMessage = errorText(error);
    }
  } finally {
    if (state.viewTransition?.serverId === serverId && state.viewTransition.view === view && state.viewTransition.version === version) state.viewTransition = null;
    if (viewRequestIsCurrent(serverId, view, version)) render();
  }
}

export async function loadAdministrationTab(expectedServerId = state.activeServerId, expectedVersion = state.navigationVersion): Promise<void> {
  if (!expectedServerId) return;
  try {
    if (state.administrationTab === "firewall") state.firewallSnapshot = await invokeCommand<FirewallSnapshot>("get_firewall", { serverId: expectedServerId });
    else if (state.administrationTab === "keys") state.authorizedKeys = await invokeCommand<AuthorizedKey[]>("get_authorized_keys", { serverId: expectedServerId });
    else if (state.administrationTab === "security") state.securitySnapshot = await invokeCommand<SecuritySnapshot>("get_security_snapshot", { serverId: expectedServerId });
    if (viewRequestIsCurrent(expectedServerId, "administration", expectedVersion)) render();
  } catch (error) { if (viewRequestIsCurrent(expectedServerId, "administration", expectedVersion)) setError(error); }
}
