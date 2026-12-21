import { TerminalClipboardRequests } from "./terminal-clipboard";
import { reconnectSession } from "./terminal-reconnect";
import { shutdownFrozen } from "./shutdown-freeze";
import { ClipboardHistory } from "./clipboard-history";
import { confirmTerminalClose } from "./terminal-close";
import { remainingTab } from "./tab-order";
import { discoverHostDetails } from "./host-details";
import { parseSavedLayout, type SavedPane, type SavedSession } from "./saved-layout";
export type { SavedPane, SavedSession } from "./saved-layout";
import { freshSessionRequest } from "./connection-lifecycle";
import { icon } from "../icons";
import { updateTerminalTabTitle } from "./tab-view";
import { invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "./clipboard";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { TerminalStarted, TerminalTab } from "../types";
import { errorText, OperationCancelledError } from "./command-client";
import { quoteShellArgument } from "./format";
import type { KeyAction } from "./keybindings";
import { transferUpload } from "./actions/remote";
import { completions, wordBeforeCursor } from "./completion";
import { confirm, requestTextInput } from "./modals";
import { openPicker, type PaletteItem } from "./palette";
import { layoutPanes, leaf, leaves, mapLeaves, MIN_RATIO, neighbor, removeLeaf, replaceLeaf, splitLeaf, type Divider, type FocusDirection, type PaneNode, type Rect, type SplitDirection } from "./panes";
import { render } from "./render";
import { cancelCurrentOperation, invokeCommand, setError } from "./session";
import { activeDock, activeTerminalGroup, activeTerminalGroups, activeTerminalTabByWorkspace, connectedServerIds, DOCK_MAX_PERCENT, DOCK_MIN_PERCENT, dockShown, isLocalWorkspace, LOCAL_SERVER_ID, LOCAL_WORKSPACE_ID, quickMode, root, serverTabViews, state, terminalDocks, terminalGroupOf, terminalInputChains, terminalSurfaces, type TerminalDock } from "./state";
import { TerminalSurface, type TerminalAppearance } from "./terminal-surface";
import { showToast } from "./toasts";
import { loadTerminalConfig, profileConfig, profileForServer, terminalAppearance } from "./terminal-config";
import type { TerminalGroup } from "./types";

const closingPanes = new Set<string>();

/** The surface of the focused pane, if any. */
export const focusedSurface = (): TerminalSurface | undefined => state.activeTerminalTabId ? terminalSurfaces.get(state.activeTerminalTabId) : undefined;

export function createTerminalSurface(tab: TerminalTab): TerminalSurface {
  const appearance = terminalAppearance(tab.profile);
  const clipboard = new TerminalClipboardRequests({
    session: () => state.terminalTabs.includes(tab) && !tab.closed && !shutdownFrozen() ? tab.sessionId ?? null : null,
    permission: read => read ? profileConfig(tab.profile).clipboardRead : profileConfig(tab.profile).clipboardWrite,
    confirm: read => confirm(`Allow the program in this terminal to ${read ? "read" : "write"} your clipboard?`, { title: "Terminal clipboard access", kind: "warning" }),
    read: readText,
    write: writeText,
    reply: (session, data) => queueTerminalInput(session, data),
  });
  const surface = new TerminalSurface({
    // New panes inherit the focused pane's font size, like Ghostty's window-inherit-font-size.
    appearance: { ...appearance, fontSize: profileConfig(tab.profile).windowInheritFontSize ? focusedSurface()?.fontSize ?? appearance.fontSize : appearance.fontSize },
    onSelection: () => {
      const { copyOnSelect, trimTrailingSpaces } = profileConfig(tab.profile);
      // Webviews share the system clipboard; map Ghostty's primary-selection mode to it.
      if (copyOnSelect === "false") return;
      const text = surface.selectionText(trimTrailingSpaces);
      rememberClipboard(text);
      void writeText(text).catch(() => undefined);
    },
    onClipboard: request => { void clipboard.enqueue(request).catch(setError); },
    onPaste: text => { void pasteWithProtection(surface, text).catch(setError); },
    onPasteError: error => showToast(errorText(error), "info"),
    onFocus: () => focusPane(tab.id, false),
    onOpenUrl: (url) => { void openUrl(url).catch(setError); },
    imageStorageMb: profileConfig(tab.profile).imageStorageLimit / 1_000_000,
    triggers: () => profileConfig(tab.profile).triggers,
    onTriggerNotify: (title, line) => { void notify(title, line); },
    pathLinks: tab.serverId === LOCAL_SERVER_ID ? {
      cwd: () => tab.cwd,
      resolve: (base, candidates) => invoke<(string | null)[]>("resolve_paths", { base, candidates }),
      open: (path, line, column) => { void openFileInEditor(tab, path, line, column); },
    } : undefined,
    onDirectory: (path) => {
      if (tab.cwd === path) return;
      tab.cwd = path;
      updatePaneHeading(tab);
    },
    onTitle: (title) => {
      const next = title.trim() || undefined;
      if (tab.paneTitle === next) return;
      tab.paneTitle = next;
      updatePaneHeading(tab);
      const group = terminalGroupOf(tab.id);
      if (group?.focusedId === tab.id && group.workspaceTabId === state.activeWorkspaceTabId) scheduleTabTitle(group);
    },
    onFinished: (command, seconds) => notifyCommandFinished(tab, command.exitCode ?? 0, seconds),
    onInput: (data) => {
      if (shutdownFrozen()) return;
      // After the process exits, any key closes the pane (Ghostty's wait-after-command).
      if (tab.closed) { if (tab.phase !== "dormant" && !tab.connecting && tab.serverId === LOCAL_SERVER_ID) void closeTerminal(tab.id); return; }
      const group = terminalGroupOf(tab.id);
      if (group?.broadcast) {
        for (const id of leaves(group.root)) {
          const target = state.terminalTabs.find((item) => item.id === id);
          if (target?.sessionId && !target.closed && !target.connecting) queueTerminalInput(target.sessionId, data);
        }
        return;
      }
      if (tab.sessionId) queueTerminalInput(tab.sessionId, data);
    },
    onResize: (cols, rows) => {
      if (tab.sessionId && !tab.connecting && !tab.closed) void invoke("terminal_resize", { request: { sessionId: tab.sessionId, cols, rows } }).catch(() => undefined);
    },
    onAck: (bytes) => { if (tab.sessionId) void invoke("terminal_ack", { sessionId: tab.sessionId, bytes }).catch(() => undefined); },
    onClosed: (message) => {
      if (!state.terminalTabs.includes(tab) || tab.closed) return;
      tab.closed = true; tab.connecting = false; tab.phase = "disconnected";
      if (closingPanes.has(tab.id)) return;
      // A shell exiting does not close the cached SSH connection used by remote
      // tools. Connection health, rather than pane count, owns that status.
      finishRemoteEdit(tab);
      if (tab.serverId === LOCAL_SERVER_ID && !profileConfig(tab.profile).waitAfterCommand) { void closeTerminal(tab.id); return; }
      surface.notice(message);
      surface.write(tab.serverId === LOCAL_SERVER_ID ? "\x1b[2mPress any key to close.\x1b[0m" : "\x1b[2mReconnect opens a fresh session; previous commands are not replayed.\x1b[0m");
      render();
    },
  });
  terminalSurfaces.set(tab.id, surface);
  appliedAppearances.set(tab.id, appearance);
  return surface;
}

const editFinishes = new Map<string, Promise<boolean>>();
/** A failed save retains the local copy and remains retryable. */
export function finishRemoteEdit(tab: TerminalTab): Promise<boolean> {
  const id = tab.remoteEditId;
  if (!id) return Promise.resolve(true);
  const pending = editFinishes.get(id);
  if (pending) return pending;
  const finish = invoke("finish_remote_edit", { id }).then(() => { tab.remoteEditId = undefined; return true; }).catch(error => { showToast(String(error?.message ?? error), "info"); return false; }).finally(() => { editFinishes.delete(id); });
  editFinishes.set(id, finish);
  return finish;
}

export async function flushRemoteEdits(tabs: TerminalTab[]): Promise<boolean> {
  for (const tab of tabs) if (tab.remoteEditId) { const pending = editFinishes.get(tab.remoteEditId); if (pending && !await pending) return false; if (!tab.remoteEditId) continue; try { await invoke("flush_remote_edit", { id: tab.remoteEditId }); } catch (error) { showToast(String(error), "info"); return false; } }
  return true;
}

const pendingTabTitles = new Set<TerminalGroup>();

/** Shell reports can arrive with every prompt. Update labels without disturbing the live workspace. */
function scheduleTabTitle(group: TerminalGroup): void {
  if (!pendingTabTitles.size) {
    requestAnimationFrame(() => {
      for (const pending of pendingTabTitles) {
        if (pending.workspaceTabId !== state.activeWorkspaceTabId) continue;
        const label = groupTitle(pending);
        const tab = root.querySelector<HTMLElement>(`.term-tab[data-tab-group="${CSS.escape(pending.id)}"]`);
        if (tab) updateTerminalTabTitle(tab, label);
        if (isLocalWorkspace() && pending.focusedId === state.activeTerminalTabId) {
          const caption = root.querySelector(".titlebar-context span");
          if (caption && caption.textContent !== label) caption.textContent = label;
        }
      }
      pendingTabTitles.clear();
    });
  }
  pendingTabTitles.add(group);
}

/** The tab's name: the focused pane's program title (OSC 2) when it has one. */
export function groupTitle(group: TerminalGroup): string {
  if (group.customTitle) return group.title;
  const configured = profileConfig(state.terminalTabs.find(tab => tab.id === group.focusedId)?.profile).title;
  if (configured) return configured;
  return state.terminalTabs.find((tab) => tab.id === group.focusedId)?.paneTitle ?? group.title;
}

/** Moves a tab within its workspace (Ghostty's move_tab), or to the position of another tab. */
export function moveTab(groupId: string, to: number | { before: string }): void {
  const group = state.terminalGroups.find((item) => item.id === groupId);
  if (!group) return;
  const siblings = state.terminalGroups.filter((item) => item.workspaceTabId === group.workspaceTabId);
  const others = siblings.filter((item) => item !== group);
  const index = typeof to === "number"
    ? Math.min(others.length, Math.max(0, siblings.indexOf(group) + to))
    : (() => { const target = others.findIndex((item) => item.id === to.before); return target < 0 ? others.length : target; })();
  others.splice(index, 0, group);
  // Keep other workspaces' tabs where they were.
  const rest = state.terminalGroups.filter((item) => item.workspaceTabId !== group.workspaceTabId);
  state.terminalGroups = [...rest, ...others];
  render();
}

export async function renameTab(groupId: string): Promise<void> {
  const group = state.terminalGroups.find((item) => item.id === groupId);
  if (!group) return;
  const title = await requestTextInput({ title: "Rename tab", label: "Tab name (empty to follow the program title)", defaultValue: group.customTitle ? group.title : groupTitle(group), allowEmpty: true });
  if (title === null) return;
  group.customTitle = Boolean(title.trim());
  if (group.customTitle) group.title = title.trim();
  render();
  focusedSurface()?.focus();
}

/** Ghostty's notify-on-command-finish: a desktop notification when a long command ends. */
async function notifyCommandFinished(tab: TerminalTab, exitCode: number, seconds: number): Promise<void> {
  const { notifyOnCommandFinish, notifyOnCommandFinishAfter } = profileConfig(tab.profile);
  if (notifyOnCommandFinish === "never" || seconds < notifyOnCommandFinishAfter) return;
  const watched = document.hasFocus() && tab.id === state.activeTerminalTabId && Boolean(terminalPlaceholder());
  if (notifyOnCommandFinish === "unfocused" && watched) return;
  const group = terminalGroupOf(tab.id);
  const duration = seconds < 90 ? `${Math.round(seconds)}s` : `${Math.round(seconds / 60)} min`;
  await notify(exitCode === 0 ? "Command finished" : `Command failed (exit ${exitCode})`, `${tab.paneTitle ?? (group ? groupTitle(group) : tab.title)} · ${duration}`);
}

async function notify(title: string, body: string): Promise<void> {
  if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") return;
  sendNotification({ title, body });
}

/** Disposes sessions' terminals and removes their panes; empty tabs are removed. */
export function disposeTerminalSurfaces(tabs: TerminalTab[]): void {
  for (const tab of tabs) {
    const surface = terminalSurfaces.get(tab.id);
    shownSurfaces.delete(surface!);
    surface?.dispose();
    terminalSurfaces.delete(tab.id);
    appliedAppearances.delete(tab.id);
    finishRemoteEdit(tab);
    if (tab.sessionId) terminalInputChains.delete(tab.sessionId);
    const group = state.terminalGroups.find((item) => item.id === tab.groupId);
    if (!group) continue;
    const remaining = removeLeaf(group.root, tab.id);
    if (!remaining) {
      state.terminalGroups = state.terminalGroups.filter((item) => item !== group);
      continue;
    }
    group.root = remaining;
    if (group.focusedId === tab.id) group.focusedId = leaves(remaining)[0];
    if (leaves(remaining).length === 1) group.zoomed = false;
  }
  const removed = new Set(tabs.map((tab) => tab.id));
  state.terminalTabs = state.terminalTabs.filter((tab) => !removed.has(tab.id));
  if (state.activeTerminalTabId && removed.has(state.activeTerminalTabId)) {
    const sameGroup = state.terminalGroups.find((group) => group.id === tabs.find((tab) => tab.id === state.activeTerminalTabId)?.groupId);
    state.activeTerminalTabId = sameGroup?.focusedId ?? activeTerminalGroups().at(-1)?.focusedId ?? null;
  }
}

type Placement =
  | { kind: "tab" }
  | { kind: "split"; from: TerminalTab; direction: SplitDirection }
  | { kind: "replace"; tab: TerminalTab }
  /** A pane of a restored tab; the group already holds the layout. */
  | { kind: "restore"; group: TerminalGroup; id: string; pane: SavedPane };

/** Opens a terminal in a new tab of the active workspace (local shell or SSH session). */
export async function openNewTerminal(command?: string, title?: string, profile?: string, serverId?: string): Promise<void> {
  await openTerminal({ kind: "tab" }, command, title, profile, { serverId });
}

export async function openLocalTool(command: string, title: string): Promise<void> {
  await openTerminal({ kind: "tab" }, command, title, undefined, { serverId: LOCAL_SERVER_ID, toolSession: true });
}

export async function openMoshTerminal(serverId: string): Promise<void> {
  await openTerminal({ kind: "tab" }, undefined, "Mosh", undefined, { serverId, transport: "mosh" });
}
export async function openX11Terminal(serverId: string): Promise<void> {
  await openTerminal({ kind: "tab" }, undefined, "X11", undefined, { serverId, transport: "x11" });
}
export async function openTmuxTerminal(serverId: string, name: string, create: boolean): Promise<void> {
  const command = create ? `tmux new-session -s ${quoteShellArgument(name)}` : undefined;
  await openTerminal({ kind: "tab" }, command, `tmux · ${name}`, undefined, { serverId, tmuxSession: name });
}

export async function splitTerminalOnHost(from: TerminalTab, serverId: string, direction: "right" | "down"): Promise<TerminalTab | undefined> {
  await openTerminal({ kind: "split", from, direction }, undefined, undefined, undefined, { serverId });
  return state.terminalTabs.find(tab => tab.groupId === from.groupId && tab.serverId === serverId);
}

/**
 * Opens a `file:line` link in the editor: GUI editors start on their own, terminal editors open in
 * a split next to the pane the link was clicked in.
 */
export async function openFileInEditor(from: TerminalTab, path: string, line?: number, column?: number): Promise<void> {
  try {
    const command = await invoke<string | null>("open_in_editor", { path, line, column, editor: profileConfig(from.profile).editor });
    if (command) await openTerminal({ kind: "split", from, direction: "right" }, command);
  } catch (error) {
    setError(error);
  }
}

/** Opens a local editor pane for a remote file, as a tab of the current workspace. */
export async function openRemoteEditor(command: string, title: string, remoteEditId: string): Promise<void> {
  await openTerminal({ kind: "tab" }, command, title, undefined, { serverId: LOCAL_SERVER_ID, remoteEditId });
}

/** Where a new local shell starts: Ghostty's working-directory, where `inherit` follows the focused pane. */
function localWorkingDirectory(placement: Placement, profile?: string): string {
  if (placement.kind === "restore") return placement.pane.cwd ?? "home";
  const configured = profileConfig(profile).workingDirectory;
  if (configured !== "inherit") return configured;
  const source = placement.kind === "split" ? placement.from : placement.kind === "replace" ? placement.tab
    : state.terminalTabs.find((tab) => tab.id === state.activeTerminalTabId && tab.serverId === LOCAL_SERVER_ID);
  return source?.cwd ?? "home";
}

/** For SSH: the directory the source pane's shell reported (with remote-shell-integration). */
function remoteWorkingDirectory(placement: Placement, serverId: string): string | undefined {
  const source = placement.kind === "split" ? placement.from : placement.kind === "replace" ? placement.tab
    : state.terminalTabs.find((tab) => tab.id === state.activeTerminalTabId);
  return source?.serverId === serverId ? source.cwd : undefined;
}

async function openTerminal(placement: Placement, command?: string, title?: string, requestedProfile?: string, extra: { serverId?: string; remoteEditId?: string; toolSession?: boolean; transport?: TerminalTab["transport"]; tmuxSession?: string } = {}): Promise<void> {
  const workspaceTabId = placement.kind === "tab" ? state.activeWorkspaceTabId
    : placement.kind === "split" ? placement.from.workspaceTabId
    : placement.kind === "restore" ? placement.group.workspaceTabId
    : placement.tab.workspaceTabId;
  const serverId = extra.serverId ?? (placement.kind === "restore" ? placement.pane.serverId : undefined) ?? (workspaceTabId === LOCAL_WORKSPACE_ID ? LOCAL_SERVER_ID
    : placement.kind === "tab" || placement.kind === "restore" ? state.activeServerId
    : placement.kind === "split" ? placement.from.serverId : placement.tab.serverId);
  if (!workspaceTabId || !serverId) return;
  const local = serverId === LOCAL_SERVER_ID;
  const server = state.snapshot.servers.find((item) => item.id === serverId);
  // Splits keep their pane's profile; SSH tabs pick one by match-host.
  const profile = placement.kind === "split" && placement.from.serverId === serverId ? placement.from.profile : placement.kind === "replace" ? placement.tab.profile
    : placement.kind === "restore" ? placement.pane.profile
    : requestedProfile ?? (server ? profileForServer(server) : undefined);
  const cols = focusedSurface()?.cols ?? 110;
  const rows = focusedSurface()?.rows ?? 28;
  const id = placement.kind === "restore" ? placement.id : crypto.randomUUID();

  let group: TerminalGroup;
  if (placement.kind === "restore") {
    group = placement.group;
  } else if (placement.kind === "tab") {
    const prefix = profile ?? (local ? "shell" : "session");
    const used = new Set(state.terminalGroups.filter((item) => item.workspaceTabId === workspaceTabId).map((item) => item.title));
    let number = 1;
    while (used.has(`${prefix} ${number}`)) number += 1;
    group = { id: crypto.randomUUID(), workspaceTabId, title: title ?? `${prefix} ${number}`, root: leaf(id), focusedId: id, zoomed: false };
    state.terminalGroups.push(group);
  } else {
    const source = placement.kind === "split" ? placement.from : placement.tab;
    group = state.terminalGroups.find((item) => item.id === source.groupId)!;
    group.root = placement.kind === "split" ? splitLeaf(group.root, source.id, id, placement.direction) : replaceLeaf(group.root, source.id, id);
    group.focusedId = id;
    if (placement.kind === "split") group.zoomed = false;
  }
  // A split runs the given command (an editor) or a plain shell, even next to a container exec pane.
  const tmuxSession = extra.tmuxSession ?? (placement.kind === "restore" ? placement.pane.tmuxSession
    : placement.kind === "replace" ? placement.tab.tmuxSession : undefined);
  const tabCommand = command ?? (tmuxSession ? `tmux attach-session -t ${quoteShellArgument(`=${tmuxSession}`)}` : undefined);
  const transport = extra.transport ?? (placement.kind === "restore" ? placement.pane.transport
    : placement.kind === "replace" ? placement.tab.transport : placement.kind === "split" && placement.from.serverId === serverId && !command ? placement.from.transport : undefined);
  const tab: TerminalTab = { id, serverId, workspaceTabId, groupId: group.id, profile, title: group.title, command: tabCommand, phase: local ? "launching" : "authenticating", connecting: true, sessionId: id, remoteEditId: extra.remoteEditId, toolSession: extra.toolSession, transport, tmuxSession };
  const config = profileConfig(profile);
  const localRequest = { sessionId: id, cols, rows, cwd: localWorkingDirectory(placement, profile), command: tabCommand ?? config.command, env: config.env, shellIntegration: config.shellIntegration };
  if (placement.kind === "replace") disposeTerminalSurfaces([placement.tab]);
  const surface = createTerminalSurface(tab);
  if (placement.kind === "restore" && placement.pane.snapshot) {
    surface.write(`${placement.pane.snapshot}\r\n\x1b[0m\x1b[2m── restored session ──\x1b[0m\r\n`);
  }
  state.terminalTabs.push(tab);
  const startSession = async (): Promise<void> => {
    try {
      const engineId = await surface.ready;
      if (!state.terminalTabs.includes(tab)) return;
      if (!local && workspaceTabId !== state.activeWorkspaceTabId) throw new OperationCancelledError();
      const started = local
        ? await invoke<TerminalStarted>("start_local_terminal", { request: localRequest, engineId })
        : await invokeCommand<TerminalStarted>("start_terminal", { request: { ...freshSessionRequest(id, serverId, cols, rows, config.remoteShellIntegration && !tabCommand, remoteWorkingDirectory(placement, serverId)), command: tabCommand }, engineId, moshSession: transport === "mosh", x11Session: transport === "x11" });
      if (!state.terminalTabs.includes(tab)) {
        await invoke("close_terminal", { sessionId: started.sessionId }).catch(() => undefined);
        return;
      }
      if (!local && !tab.closed && transport !== "x11" && server?.authMethod !== "openSsh") connectedServerIds.add(serverId);
      tab.sessionId = started.sessionId; tab.connecting = false;
      if (!tab.closed) tab.phase = transport === "x11" ? "interactive" : !transport && server?.authMethod === "openSsh" ? server.openSsh?.shareConnection === false ? "interactive" : "authenticating" : "ready";
      if (!local && tab.phase === "ready") discoverHostDetails(serverId);
      // The terminal may have been fitted to its real size while the session was opening.
      if (surface.cols !== cols || surface.rows !== rows) void invoke("terminal_resize", { request: { sessionId: tab.sessionId, cols: surface.cols, rows: surface.rows } }).catch(() => undefined);
      render();
    } catch (error) {
      if (error instanceof OperationCancelledError || errorText(error).toLowerCase().includes("operation cancelled")) {
        tab.phase = "cancelled";
        tab.connecting = false;
        tab.closed = true;
        await invoke("close_terminal", { sessionId: id }).catch(() => undefined);
        if (!state.terminalTabs.includes(tab)) return;
        if (!await finishRemoteEdit(tab)) { render(); return; }
        if (placement.kind === "replace") {
          tab.phase = "disconnected";
          tab.sessionId = undefined;
          surface.notice("Reconnect cancelled. Select Reconnect to try again.");
        } else {
          disposeTerminalSurfaces([tab]);
        }
        render();
        return;
      }
      tab.phase = "failed"; tab.connecting = false; tab.closed = true; surface.notice(`Unable to open terminal: ${errorText(error)}`); setError(error);
    }
  };
  if (placement.kind === "restore") {
    tab.phase = "dormant"; tab.closed = true; tab.connecting = false; tab.sessionId = undefined;
    tab.cwd = placement.pane.cwd;
    surface.notice(placement.pane.snapshot ? "Saved layout. This is historical output; start the session when ready." : "Saved layout. Start a new session when ready.");
    return;
  }
  state.activeTerminalTabId = id;
  activeTerminalTabByWorkspace.set(workspaceTabId, id);
  // With the dock open the page stays on its view; the new terminal appears in the dock.
  if (!dockShown()) state.activeView = "terminal";
  render();
  surface.focus();
  await startSession();
}

/** Close the confirmed panes together, keeping a failed remote edit available for retry. */
export async function closeTerminalPanes(tabs: readonly TerminalTab[]): Promise<void> {
  const pending = tabs.filter(tab => state.terminalTabs.includes(tab) && !closingPanes.has(tab.id));
  for (const tab of pending) closingPanes.add(tab.id);
  const completed: TerminalTab[] = [];
  try {
    for (const tab of pending) {
      if (tab.connecting && (!state.activeOperation || state.activeOperation.serverId === tab.serverId)) cancelCurrentOperation();
      if (tab.sessionId && !tab.closed) await invoke("close_terminal", { sessionId: tab.sessionId }).catch(() => undefined);
      if (await finishRemoteEdit(tab)) completed.push(tab);
      else tab.closed = true;
    }
    const selected = activeTerminalGroup();
    const order = activeTerminalGroups().map(group => group.id);
    disposeTerminalSurfaces(completed);
    if (selected) {
      const groups = activeTerminalGroups();
      const next = remainingTab(order, selected.id, new Set(groups.map(group => group.id)));
      state.activeTerminalTabId = groups.find(group => group.id === next)?.focusedId ?? null;
    }
    if (state.activeWorkspaceTabId) {
      if (state.activeTerminalTabId) activeTerminalTabByWorkspace.set(state.activeWorkspaceTabId, state.activeTerminalTabId);
      else activeTerminalTabByWorkspace.delete(state.activeWorkspaceTabId);
    }
  } finally {
    for (const tab of pending) closingPanes.delete(tab.id);
  }
}

/** Closes one pane, including the last local shell. A new shell needs an explicit action. */
export async function closeTerminal(tabId: string): Promise<void> {
  const tab = state.terminalTabs.find((item) => item.id === tabId);
  if (!tab || closingPanes.has(tabId) || !await confirmTerminalClose([tab], "Close terminal pane")) return;
  await closeTerminalPanes([tab]);
  render();
}

/** Closes a whole tab with all of its panes. */
export function closeTerminalGroup(groupId: string): Promise<void> {
  return closeTerminalGroups([groupId]);
}

let closingTerminalGroups = false;
export async function closeTerminalGroups(groupIds: readonly string[], title = "Close terminal tab"): Promise<void> {
  if (closingTerminalGroups || !groupIds.length) return;
  const ids = new Set(groupIds);
  const groups = new Set(activeTerminalGroups().filter(group => ids.has(group.id)).map(group => group.id));
  const tabs = state.terminalTabs.filter(tab => groups.has(tab.groupId) && !closingPanes.has(tab.id));
  if (!tabs.length) return;
  closingTerminalGroups = true;
  try {
    if (!await confirmTerminalClose(tabs, title)) return;
    await closeTerminalPanes(tabs);
    render();
  } finally {
    closingTerminalGroups = false;
  }
}

export function clearActiveTerminal(): void {
  focusedSurface()?.clear();
}

export function queueTerminalInput(sessionId: string, data: string): void {
  const tab = state.terminalTabs.find(item => item.sessionId === sessionId);
  if (!tab || tab.closed) return;
  const previous = terminalInputChains.get(sessionId) ?? Promise.resolve();
  const next = previous
    .then(async () => {
      if (!tab.closed && state.terminalTabs.includes(tab)) {
        await invoke("terminal_input", { sessionId, data });
      }
    })
    .catch(error => {
      if (!tab.closed && !tab.connecting && state.terminalTabs.includes(tab)) {
        showToast(errorText(error), "info");
      }
    });
  terminalInputChains.set(sessionId, next);
  void next.then(() => {
    if (terminalInputChains.get(sessionId) === next) terminalInputChains.delete(sessionId);
  });
}

/** Restarts the focused pane's session in the same place. */
export async function reconnectTerminal(): Promise<void> {
  const current = state.terminalTabs.find((tab) => tab.id === state.activeTerminalTabId);
  if (!current || current.toolSession) return;
  try {
    await reconnectSession(current, {
      close: sessionId => invoke("close_terminal", { sessionId }),
      replace: () => openTerminal({ kind: "replace", tab: current }),
      present: render,
      exists: () => state.terminalTabs.includes(current),
    });
  } catch (error) { setError(error); }
}

/** Makes a pane the focused one; `moveFocus` also moves keyboard focus into it. */
export function focusPane(terminalId: string, moveFocus = true): void {
  const group = terminalGroupOf(terminalId);
  if (!group) return;
  const changed = state.activeTerminalTabId !== terminalId;
  group.focusedId = terminalId;
  state.activeTerminalTabId = terminalId;
  activeTerminalTabByWorkspace.set(group.workspaceTabId, terminalId);
  if (moveFocus) terminalSurfaces.get(terminalId)?.focus();
  if (changed) render();
}

const appliedAppearances = new Map<string, TerminalAppearance>();

/** Applies the loaded config to every open terminal, keeping per-pane font zoom if its font is unchanged. */
export function applyTerminalAppearance(): void {
  updateSurroundings();
  for (const [id, surface] of terminalSurfaces) {
    const next = terminalAppearance(state.terminalTabs.find((tab) => tab.id === id)?.profile);
    const previous = appliedAppearances.get(id);
    const fontChanged = !previous || previous.fontSize !== next.fontSize || previous.fontFamily !== next.fontFamily;
    appliedAppearances.set(id, next);
    surface.configure(fontChanged ? next : { ...next, fontSize: surface.fontSize });
  }
}

// --- Session restore (window-save-state) ------------------------------------------------------

const SNAPSHOT_LINES = 1000;

/** Layouts hold session metadata and optional historical output, never commands or credentials. */
export async function snapshotSession(): Promise<SavedSession> {
  const groups: SavedSession["groups"] = [];
  const snapshots: Promise<void>[] = [];
  let activeGroup = 0;
  let multiHost = false;
  for (const group of state.terminalGroups) {
    let root: PaneNode | null = structuredClone(group.root);
    const panes: Record<string, SavedPane> = {};
    for (const id of leaves(group.root)) {
      const tab = state.terminalTabs.find(item => item.id === id);
      if (!tab || tab.remoteEditId || tab.toolSession) { root = root && removeLeaf(root, id); continue; }
      const pane: SavedPane = { cwd: tab.cwd, profile: tab.profile, transport: tab.transport, tmuxSession: tab.tmuxSession };
      const workspaceHost = state.openServerTabs.find(workspace => workspace.id === group.workspaceTabId)?.serverId;
      if (workspaceHost && tab.serverId !== LOCAL_SERVER_ID && tab.serverId !== workspaceHost) {
        pane.serverId = tab.serverId;
        multiHost = true;
      }
      panes[id] = pane;
      const surface = terminalSurfaces.get(id);
      if (surface && state.terminalConfig.config.saveScrollback) snapshots.push(surface.snapshot(SNAPSHOT_LINES).then(text => { pane.snapshot = text; }));
    }
    if (!root) continue;
    if (state.activeTerminalTabId && leaves(root).includes(state.activeTerminalTabId)) activeGroup = groups.length;
    groups.push({ workspace: group.workspaceTabId, title: group.title, customTitle: group.customTitle, root, focusedId: panes[group.focusedId] ? group.focusedId : leaves(root)[0], panes });
  }
  const saved: SavedSession = { version: multiHost ? 3 : 2, activeGroup, activeWorkspace: state.activeWorkspaceTabId ?? undefined, localOpen: state.localWorkspaceOpen, workspaces: state.openServerTabs.map(tab => ({ ...tab })), groups };
  await Promise.all(snapshots);
  return saved;
}

/** Restore only dormant panes. Starting any local/remote process requires an explicit action. */
export async function restoreSession(value: unknown): Promise<void> {
  const saved = parseSavedLayout(value);
  state.localWorkspaceOpen = saved.localOpen !== false;
  const workspaceIds = new Map<string, string>([[LOCAL_WORKSPACE_ID, LOCAL_WORKSPACE_ID]]);
  for (const old of saved.workspaces ?? []) {
    if (!state.snapshot.servers.some(server => server.id === old.serverId)) continue;
    const tab = { id: crypto.randomUUID(), serverId: old.serverId, label: old.label };
    state.openServerTabs.push(tab); workspaceIds.set(old.id, tab.id); serverTabViews.set(tab.id, "terminal");
  }
  const restored: TerminalGroup[] = [];
  for (const savedGroup of saved.groups) {
    const workspaceTabId = workspaceIds.get(savedGroup.workspace ?? LOCAL_WORKSPACE_ID);
    if (!workspaceTabId) continue;
    let restoredRoot: PaneNode | null = savedGroup.root;
    for (const id of leaves(savedGroup.root)) {
      const serverId = savedGroup.panes[id]?.serverId;
      if (serverId && !state.snapshot.servers.some(server => server.id === serverId) && restoredRoot) restoredRoot = removeLeaf(restoredRoot, id);
    }
    if (!restoredRoot) continue;
    state.activeWorkspaceTabId = workspaceTabId;
    state.activeServerId = state.openServerTabs.find(tab => tab.id === workspaceTabId)?.serverId ?? null;
    const ids = new Map<string, string>();
    const root = mapLeaves(restoredRoot, oldId => { const id = crypto.randomUUID(); ids.set(oldId, id); return id; });
    const group: TerminalGroup = { id: crypto.randomUUID(), workspaceTabId, title: savedGroup.title, customTitle: savedGroup.customTitle, root, focusedId: ids.get(savedGroup.focusedId) ?? leaves(root)[0], zoomed: false };
    state.terminalGroups.push(group); restored.push(group);
    for (const [oldId, id] of ids) await openTerminal({ kind: "restore", group, id, pane: savedGroup.panes[oldId] ?? {} });
    activeTerminalTabByWorkspace.set(workspaceTabId, group.focusedId);
  }
  state.activeWorkspaceTabId = saved.activeWorkspace ? workspaceIds.get(saved.activeWorkspace) ?? null : null;
  if (!state.activeWorkspaceTabId) state.activeWorkspaceTabId = state.localWorkspaceOpen ? LOCAL_WORKSPACE_ID : state.openServerTabs[0]?.id ?? null;
  state.activeServerId = state.openServerTabs.find(tab => tab.id === state.activeWorkspaceTabId)?.serverId ?? null;
  const active = restored[saved.activeGroup];
  if (active?.workspaceTabId === state.activeWorkspaceTabId) activeTerminalTabByWorkspace.set(active.workspaceTabId, active.focusedId);
  state.activeTerminalTabId = activeTerminalTabByWorkspace.get(state.activeWorkspaceTabId ?? "") ?? null;
  state.activeView = "terminal";
}

// --- Terminal layer ---------------------------------------------------------------------------

/**
 * Terminals are drawn in a fixed layer outside `root`, positioned over the
 * `[data-terminal-surface]` placeholder of the current render. The layer is never re-rendered and
 * panes are only repositioned, never moved in the DOM, so terminals keep their canvas, focus
 * and scroll position across renders.
 */
const terminalLayer = document.createElement("div");
terminalLayer.className = "terminal-layer";
terminalLayer.hidden = true;
const layerInner = document.createElement("div");
layerInner.className = "terminal-layer-inner";
terminalLayer.append(layerInner);
const paneHeadings = new Map<string, HTMLDivElement>();
const PANE_HEADING_HEIGHT = 30;

function updatePaneHeading(tab: TerminalTab): void {
  const heading = paneHeadings.get(tab.id);
  if (!heading) return;
  const group = terminalGroupOf(tab.id);
  const multiHost = group && state.terminalTabs.some(other => other.groupId === group.id && other.serverId !== tab.serverId);
  const host = multiHost ? state.snapshot.servers.find(server => server.id === tab.serverId)?.name : undefined;
  const detail = tab.cwd ?? tab.paneTitle ?? (tab.serverId === LOCAL_SERVER_ID ? "Local shell" : "SSH shell");
  const label = host ? `${host} · ${detail}` : detail;
  if (heading.title === label) return;
  heading.querySelector("span")!.textContent = label;
  heading.title = label;
}
document.body.append(terminalLayer);

const shownSurfaces = new Set<TerminalSurface>();
let lastPaneRects = new Map<string, Rect>();
let dividerElements: HTMLElement[] = [];
/** Current layout data for each divider element; elements are reused so a drag keeps its pointer capture. */
const dividerData = new WeakMap<HTMLElement, Divider>();
let placeholderObserver: ResizeObserver | null = null;
let observedPlaceholder: HTMLElement | null = null;
new ResizeObserver(() => layoutPanesInLayer()).observe(layerInner);

function terminalPlaceholder(): HTMLElement | null {
  return state.activeView === "terminal" || dockShown() ? root.querySelector<HTMLElement>("[data-terminal-surface]") : null;
}

/** Opens or closes the terminal dock of the current server workspace (Ctrl+` / palette). */
export async function toggleTerminalDock(): Promise<boolean> {
  const workspaceTabId = state.activeWorkspaceTabId;
  if (!workspaceTabId || isLocalWorkspace() || !state.activeServerId) return false;
  if (state.activeView === "terminal") return false;
  const dock = terminalDocks.get(workspaceTabId) ?? { open: false, position: "right", ratio: 0.45 };
  dock.open = !dock.open;
  terminalDocks.set(workspaceTabId, dock);
  if (dock.open && !activeTerminalGroups().length) await openNewTerminal();
  else render();
  if (dock.open) focusedSurface()?.focus();
  return true;
}

export function toggleDockPosition(): void {
  const dock = activeDock();
  if (!dock) return;
  dock.position = dock.position === "right" ? "bottom" : "right";
  render();
}

function resizeDock(dock: TerminalDock, divider: HTMLElement, layout: HTMLElement, percent: number): void {
  const size = Math.min(DOCK_MAX_PERCENT, Math.max(DOCK_MIN_PERCENT, percent));
  dock.ratio = size / 100;
  layout.style.setProperty("--dock-ratio", String(dock.ratio));
  divider.setAttribute("aria-valuenow", String(Math.round(size)));
}

/** Resize the terminal pane without remounting either side of the dock. */
export function installDockDivider(): void {
  root.addEventListener("keydown", (event) => {
    const divider = (event.target as HTMLElement).closest<HTMLElement>("[data-dock-divider]");
    const layout = divider?.closest<HTMLElement>(".dock-layout");
    const dock = activeDock();
    if (!divider || !layout || !dock || event.altKey || event.ctrlKey || event.metaKey) return;
    const [backward, forward] = dock.position === "right" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    const step = layout.classList.contains("dock-files") ? 5 : -5;
    let size = Math.round(dock.ratio * 100);
    if (event.key === backward) size -= step;
    else if (event.key === forward) size += step;
    else if (event.key === "Home") size = DOCK_MIN_PERCENT;
    else if (event.key === "End") size = DOCK_MAX_PERCENT;
    else return;
    event.preventDefault();
    resizeDock(dock, divider, layout, size);
  });
  root.addEventListener("pointerdown", (event) => {
    const divider = (event.target as HTMLElement).closest<HTMLElement>("[data-dock-divider]");
    const layout = divider?.closest<HTMLElement>(".dock-layout");
    const dock = activeDock();
    if (!divider || !layout || !dock || event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      const rect = layout.getBoundingClientRect();
      const trailingFraction = dock.position === "right" ? (rect.right - moveEvent.clientX) / rect.width : (rect.bottom - moveEvent.clientY) / rect.height;
      const fraction = layout.classList.contains("dock-files") ? 1 - trailingFraction : trailingFraction;
      resizeDock(dock, divider, layout, fraction * 100);
    };
    const finish = () => { divider.removeEventListener("pointermove", move); focusedSurface()?.focus(); };
    divider.addEventListener("pointermove", move);
    divider.addEventListener("pointerup", finish, { once: true });
    divider.addEventListener("pointercancel", finish, { once: true });
  });
}

/** Positions the layer over the placeholder, clipped to the scrolling content area. */
export function positionTerminalLayer(): void {
  const placeholder = terminalPlaceholder();
  if (!placeholder || !shownSurfaces.size) { terminalLayer.hidden = true; return; }
  const rect = placeholder.getBoundingClientRect();
  const bounds = (placeholder.closest(".terminal-dock, .content-area") ?? placeholder).getBoundingClientRect();
  const style = getComputedStyle(placeholder);
  const inset = [bounds.top - rect.top, rect.right - bounds.right, rect.bottom - bounds.bottom, bounds.left - rect.left].map((value) => Math.max(0, value));
  Object.assign(terminalLayer.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    padding: style.padding,
    // Only clip when needed: a clip path changes how WebKit composites the terminal canvas.
    clipPath: inset.some((value) => value > 0) ? `inset(${inset.map((value) => `${value}px`).join(" ")})` : "none",
  });
  terminalLayer.hidden = false;
}

/** Padding around the panes and the Local tab take the visible tab's terminal background. */
function updateSurroundings(): void {
  const focused = state.terminalTabs.find((tab) => tab.id === activeTerminalGroup()?.focusedId);
  const { theme } = terminalAppearance(focused?.profile);
  document.documentElement.style.setProperty("--terminal-background", theme.background ?? "");
  document.documentElement.style.setProperty("--terminal-foreground", theme.foreground ?? "");
}

/** Positions the active tab's panes and dividers inside the layer. */
function layoutPanesInLayer(): Map<string, Rect> {
  const group = terminalPlaceholder() ? activeTerminalGroup() : undefined;
  const area = { x: 0, y: 0, width: layerInner.clientWidth, height: layerInner.clientHeight };
  const ids = group ? leaves(group.root) : [];
  const layout = group && !group.zoomed ? layoutPanes(group.root, area) : { panes: new Map(group ? [[group.focusedId, area]] : []), dividers: [] };
  const split = !quickMode && layout.panes.size > 1;
  for (const [id, heading] of paneHeadings) {
    if (!split || (layout.panes.get(id)?.height ?? 0) < PANE_HEADING_HEIGHT * 2) {
      heading.remove();
      paneHeadings.delete(id);
    }
  }
  for (const surface of shownSurfaces) {
    if (![...layout.panes.keys()].some((id) => terminalSurfaces.get(id) === surface)) { surface.hide(); shownSurfaces.delete(surface); }
  }
  for (const [id, rect] of layout.panes) {
    const surface = terminalSurfaces.get(id);
    if (!surface) continue;
    const titleHeight = split && rect.height >= PANE_HEADING_HEIGHT * 2 ? PANE_HEADING_HEIGHT : 0;
    if (titleHeight) {
      let heading = paneHeadings.get(id);
      if (!heading) {
        heading = document.createElement("div");
        heading.className = "terminal-pane-heading";
        heading.innerHTML = icon("terminal") + "<span></span>";
        heading.addEventListener("click", () => focusPane(id));
        paneHeadings.set(id, heading);
        layerInner.append(heading);
      }
      const tab = state.terminalTabs.find(candidate => candidate.id === id);
      if (tab) updatePaneHeading(tab);
      heading.classList.toggle("active", id === group?.focusedId);
      Object.assign(heading.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${titleHeight}px` });
    }
    surface.show(layerInner, { ...rect, y: rect.y + titleHeight, height: rect.height - titleHeight });
    surface.setDimmed(ids.length > 1 && !group?.zoomed && id !== group?.focusedId);
    surface.host.classList.toggle("broadcasting", Boolean(group?.broadcast));
    surface.host.classList.toggle("focused-split", split && id === group?.focusedId);
    shownSurfaces.add(surface);
  }
  while (dividerElements.length > layout.dividers.length) dividerElements.pop()!.remove();
  while (dividerElements.length < layout.dividers.length) dividerElements.push(createDividerElement());
  layout.dividers.forEach((divider, index) => {
    const element = dividerElements[index];
    const vertical = divider.split.direction === "right";
    dividerData.set(element, divider);
    element.className = `pane-divider ${vertical ? "vertical" : "horizontal"}${element.classList.contains("dragging") ? " dragging" : ""}`;
    Object.assign(element.style, { left: `${divider.rect.x}px`, top: `${divider.rect.y}px`, width: vertical ? "" : `${divider.rect.width}px`, height: vertical ? `${divider.rect.height}px` : "" });
  });
  lastPaneRects = layout.panes;
  positionSearchBar();
  updateSurroundings();
  return layout.panes;
}

function createDividerElement(): HTMLElement {
  const element = document.createElement("div");
  element.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    element.classList.add("dragging");
    const move = (moveEvent: PointerEvent) => {
      const divider = dividerData.get(element);
      if (!divider) return;
      const origin = layerInner.getBoundingClientRect();
      const vertical = divider.split.direction === "right";
      const position = vertical ? moveEvent.clientX - origin.left - divider.area.x : moveEvent.clientY - origin.top - divider.area.y;
      const size = vertical ? divider.area.width : divider.area.height;
      divider.split.ratio = Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, position / size));
      layoutPanesInLayer();
    };
    const finish = () => {
      element.removeEventListener("pointermove", move);
      element.classList.remove("dragging");
      focusedSurface()?.focus();
    };
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", finish, { once: true });
    element.addEventListener("pointercancel", finish, { once: true });
  });
  layerInner.append(element);
  return element;
}

/** Shows the active tab's panes over the freshly rendered view, if the terminal view is showing. */
export function mountTerminal(): void {
  const placeholder = terminalPlaceholder();
  if (placeholder !== observedPlaceholder) {
    placeholderObserver?.disconnect();
    observedPlaceholder = placeholder;
    if (placeholder) {
      placeholderObserver ??= new ResizeObserver(() => positionTerminalLayer());
      placeholderObserver.observe(placeholder);
    }
  }
  // Size the layer before opening restored panes; the renderer cannot measure a zero-size host.
  terminalLayer.hidden = !placeholder;
  positionTerminalLayer();
  layoutPanesInLayer();
  const surface = placeholder ? focusedSurface() : undefined;
  if (!surface) return;
  const focused = document.activeElement;
  if (!searchBar.hidden && searchBar.contains(focused)) return;
  if (!state.modal && (!focused || focused === document.body || terminalLayer.contains(focused))) surface.focus();
}

window.addEventListener("resize", positionTerminalLayer);
// Server terminal views scroll with the content area.
root.addEventListener("scroll", positionTerminalLayer, { capture: true, passive: true });

// --- Scrollback search ------------------------------------------------------------------------

const searchBar = document.createElement("div");
searchBar.className = "terminal-search";
searchBar.hidden = true;
searchBar.innerHTML = `<input type="text" placeholder="Find" spellcheck="false" autocomplete="off" aria-label="Find in scrollback"><span class="terminal-search-count" aria-live="polite"></span><button type="button" data-search="caseSensitive" title="Match case" aria-pressed="false">Aa</button><button type="button" data-search="regex" title="Regular expression" aria-pressed="false">.*</button><button type="button" data-search="previous" title="Previous match (Shift+Enter)">↑</button><button type="button" data-search="next" title="Next match (Enter)">↓</button><button type="button" data-search="close" title="Close (Escape)">✕</button>`;
layerInner.append(searchBar);
const searchInput = searchBar.querySelector("input")!;
const searchCount = searchBar.querySelector<HTMLElement>(".terminal-search-count")!;
const searchOptions = { caseSensitive: false, regex: false };
let searchSurface: TerminalSurface | null = null;
let searchSubscription: { dispose(): void } | null = null;

async function runSearch(backwards: boolean): Promise<void> {
  if (!searchSurface) return;
  await searchSurface.find(searchInput.value, backwards, searchOptions);
}

function openSearch(surface: TerminalSurface): void {
  if (searchSurface !== surface) {
    closeSearch(false);
    searchSurface = surface;
    searchSubscription = surface.search.onDidChangeResults(({ resultIndex, resultCount, error }) => {
      searchCount.textContent = error ? `Search: ${error}` : resultCount ? `${resultIndex + 1}/${resultCount}` : searchInput.value ? "No matches" : "";
    });
  }
  searchBar.hidden = false;
  positionSearchBar();
  // Start from the current selection, like most terminals.
  const selection = surface.selectionText(true);
  if (selection && !selection.includes("\n")) searchInput.value = selection;
  searchInput.focus();
  searchInput.select();
  if (searchInput.value) runSearch(false);
}

function closeSearch(refocus = true): void {
  searchSurface?.clearSearch();
  searchSubscription?.dispose();
  searchSubscription = null;
  searchSurface = null;
  searchBar.hidden = true;
  searchCount.textContent = "";
  if (refocus) focusedSurface()?.focus();
}

/** Keeps the bar at the top right of the pane it searches; closes it when that pane is hidden. */
function positionSearchBar(): void {
  if (!searchSurface) return;
  const id = [...terminalSurfaces].find(([, surface]) => surface === searchSurface)?.[0];
  const rect = id ? lastPaneRects.get(id) : undefined;
  if (!rect) { closeSearch(false); return; }
  const margin = 8;
  searchBar.style.right = `${layerInner.clientWidth - rect.x - rect.width + margin}px`;
  searchBar.style.maxWidth = `${Math.max(0, rect.width - margin * 2)}px`;
  const layerTop = layerInner.getBoundingClientRect().top;
  const preferredTop = rect.y + (id && paneHeadings.has(id) ? PANE_HEADING_HEIGHT : 0) + margin;
  const bottomLimit = window.innerHeight - layerTop - searchBar.offsetHeight - margin;
  searchBar.style.top = `${Math.max(margin - layerTop, Math.min(preferredTop, bottomLimit))}px`;
}

searchInput.addEventListener("input", () => runSearch(false));
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); runSearch(event.shiftKey); }
  else if (event.key === "Escape") { event.preventDefault(); closeSearch(); }
});
searchBar.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-search]");
  if (!button) return;
  const command = button.dataset.search;
  if (command === "close") { closeSearch(); return; }
  if (command === "caseSensitive" || command === "regex") {
    searchOptions[command] = !searchOptions[command];
    button.setAttribute("aria-pressed", String(searchOptions[command]));
  }
  runSearch(command === "previous");
  searchInput.focus();
});

// --- Keybinding actions -----------------------------------------------------------------------

function cycleTab(step: number): void {
  const groups = activeTerminalGroups();
  const index = groups.findIndex((group) => group === activeTerminalGroup());
  const next = groups[(index + step + groups.length) % groups.length];
  if (next) focusPane(next.focusedId);
}

async function pasteFromClipboard(surface: TerminalSurface): Promise<void> {
  const text = await readText().catch(() => "");
  if (!text) return;
  rememberClipboard(text);
  await pasteWithProtection(surface, text);
}

/** Pastes, asking first for multi-line text unless bracketed paste makes it safe. */
async function pasteWithProtection(surface: TerminalSurface, text: string): Promise<void> {
  // Multi-line text runs commands unless the program asked for bracketed paste (Ghostty's
  // clipboard-paste-protection with clipboard-paste-bracketed-safe).
  const tab = state.terminalTabs.find((item) => terminalSurfaces.get(item.id) === surface);
  const { pasteProtection, pasteBracketedSafe } = profileConfig(tab?.profile);
  if (pasteProtection && /[\r\n]/.test(text) && !(pasteBracketedSafe && surface.bracketedPaste)) {
    const preview = text.length > 400 ? `${text.slice(0, 400)}…` : text;
    if (!(await confirm(`This text contains line breaks, so pasting it may run commands immediately:\n\n${preview}`, { title: "Paste multiple lines?", kind: "warning" }))) {
      surface.focus();
      return;
    }
  }
  surface.paste(text);
  surface.focus();
}

/** The pane under a point in window (CSS pixel) coordinates, if the terminal view shows one. */
export function paneAt(x: number, y: number): TerminalTab | undefined {
  if (terminalLayer.hidden) return undefined;
  const origin = layerInner.getBoundingClientRect();
  for (const [id, rect] of lastPaneRects) {
    const left = origin.left + rect.x;
    const top = origin.top + rect.y;
    if (x >= left && x < left + rect.width && y >= top && y < top + rect.height) return state.terminalTabs.find((tab) => tab.id === id);
  }
  return undefined;
}

const shellQuote = (value: string): string => /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;

/**
 * Files dropped on a pane: a local pane gets their quoted paths typed in (like Ghostty), an SSH
 * pane uploads them to its directory (reported by remote shell integration) or the home directory.
 */
export async function dropOnPane(tab: TerminalTab, paths: string[]): Promise<void> {
  const surface = terminalSurfaces.get(tab.id);
  if (!surface || !paths.length) return;
  focusPane(tab.id);
  if (tab.serverId === LOCAL_SERVER_ID) {
    surface.paste(`${paths.map(shellQuote).join(" ")} `);
    return;
  }
  const server = state.snapshot.servers.find((item) => item.id === tab.serverId);
  const directory = tab.cwd ?? ".";
  const where = directory === "." ? "your home directory" : directory;
  const names = paths.map((path) => path.split("/").pop()).join(", ");
  if (!(await confirm(`Upload ${names} to ${where} on ${server?.name ?? "the server"}?`, { title: "Upload to server" }))) return;
  for (const path of paths) await transferUpload(path, directory, tab.serverId);
  surface.focus();
}

/** Types text into the focused pane (bracketed, so it is not run until the user presses Enter). */
export function pasteIntoFocused(text: string): boolean {
  const surface = terminalPlaceholder() ? focusedSurface() : undefined;
  if (!surface) return false;
  surface.paste(text);
  surface.focus();
  return true;
}

// Copies and pastes made in ternway, newest first; kept in memory only.
const clipboardHistory = new ClipboardHistory();
export function clearClipboardHistory(): void { clipboardHistory.clear(); }
function rememberClipboard(text: string): void { clipboardHistory.remember(text, state.terminalConfig.config.clipboardHistory); }

function showPasteHistory(surface: TerminalSurface): void {
  if (!state.terminalConfig.config.clipboardHistory) { clearClipboardHistory(); showToast("Clipboard history is disabled. Enable clipboard-history in your config to opt in.", "info"); return; }
  const values = clipboardHistory.values();
  if (!values.length) { showToast("Nothing copied or pasted in Ternway yet.", "info"); return; }
  openPicker("Paste from history…", values.map((text): PaletteItem => {
    const lines = text.split("\n");
    return {
      title: (lines.find((line) => line.trim()) ?? "").trim().slice(0, 120),
      detail: lines.length > 1 ? `${lines.length} lines` : `${text.length} characters`,
      kind: "Clipboard",
      run: () => pasteWithProtection(surface, text),
    };
  }));
}

/** Completes the word before the cursor from the pane's recent output (iTerm2's Cmd+;). */
async function showCompletions(surface: TerminalSurface, tab: TerminalTab): Promise<void> {
  const { beforeCursor, recent } = await surface.completionText();
  const prefix = wordBeforeCursor(beforeCursor);
  const lines = recent.split("\n");
  const words = completions(lines, prefix);
  const insert = (word: string) => { if (tab.sessionId) queueTerminalInput(tab.sessionId, word.slice(prefix.length)); surface.focus(); };
  if (!words.length) { showToast(prefix ? `No completions for “${prefix}” in this pane's output.` : "No words in this pane's output yet.", "info"); return; }
  if (words.length === 1) { insert(words[0]); return; }
  openPicker(prefix ? `Complete “${prefix}”…` : "Insert a word from the output…", words.map((word): PaletteItem => ({ title: word, kind: "Word", run: () => insert(word) })));
}

/** Runs a keybinding action. Returns false when it does not apply right now. */
export function runTerminalAction(action: KeyAction): boolean {
  if (action === "new_window") { void invoke("new_workspace_window", { layoutId: null }).catch(setError); return true; }
  if (action === "toggle_quick_terminal") {
    void invoke("toggle_quick_terminal");
    return true;
  }
  if (action === "reload_config") {
    void loadTerminalConfig(true);
    return true;
  }
  if (action === "toggle_terminal_dock") {
    void toggleTerminalDock().then((toggled) => { if (!toggled) showToast("The terminal dock is for server views like Files or Logs.", "info"); });
    return true;
  }
  if (action === "new_tab") {
    if (!isLocalWorkspace() && !state.activeServerId) return false;
    void openNewTerminal();
    return true;
  }
  const surface = terminalPlaceholder() ? focusedSurface() : undefined;
  const tab = state.terminalTabs.find((item) => item.id === state.activeTerminalTabId);
  const group = activeTerminalGroup();
  if (!surface || !tab || !group) return false;
  switch (action) {
    case "copy_to_clipboard": {
      void surface.selectionTextNow(profileConfig(tab.profile).trimTrailingSpaces).then(text => { if (text) { rememberClipboard(text); return writeText(text); } }).catch(setError);
      return true;
    }
    case "paste_from_clipboard": void pasteFromClipboard(surface); return true;
    case "select_all": surface.selectAll(); return true;
    case "start_search": openSearch(surface); return true;
    case "jump_to_prompt:-1": case "jump_to_prompt:1":
      void surface.jumpToPrompt(action === "jump_to_prompt:1" ? 1 : -1).then(found => { if (!found && !surface.commands.active) showToast("Jumping between prompts needs shell integration.", "info"); }).catch(setError);
      return true;
    case "copy_last_output": {
      void surface.commands.lastOutput().then(text => {
        if (text === null) showToast(surface.commands.active ? "No finished command to copy yet." : "Copying command output needs shell integration.", "info");
        else { rememberClipboard(text); void writeText(text).then(() => showToast("Copied the last command's output.", "success")).catch(setError); }
      }).catch(setError);
      return true;
    }
    case "clear_screen": surface.clear(); return true;
    case "close_surface": void closeTerminal(tab.id); return true;
    case "new_split:right": case "new_split:down":
      void openTerminal({ kind: "split", from: tab, direction: action === "new_split:right" ? "right" : "down" });
      return true;
    case "toggle_split_zoom":
      if (leaves(group.root).length > 1) { group.zoomed = !group.zoomed; layoutPanesInLayer(); surface.focus(); }
      return true;
    case "goto_split:left": case "goto_split:right": case "goto_split:up": case "goto_split:down": {
      if (group.zoomed) return true;
      const target = neighbor(layoutPanesInLayer(), tab.id, action.slice("goto_split:".length) as FocusDirection);
      if (target) focusPane(target);
      return true;
    }
    case "toggle_broadcast":
      group.broadcast = !group.broadcast;
      layoutPanesInLayer();
      render();
      showToast(group.broadcast ? `Typing now goes to all ${leaves(group.root).length} panes of this tab.` : "Broadcast input is off.", "info");
      return true;
    case "paste_history": showPasteHistory(surface); return true;
    case "autocomplete": void showCompletions(surface, tab).catch(setError); return true;
    case "move_tab:-1": case "move_tab:1": moveTab(group.id, action === "move_tab:1" ? 1 : -1); return true;
    case "rename_tab": void renameTab(group.id); return true;
    case "next_tab": cycleTab(1); return true;
    case "previous_tab": cycleTab(-1); return true;
    case "last_tab": { const last = activeTerminalGroups().at(-1); if (last) focusPane(last.focusedId); return true; }
    case "increase_font_size:1": surface.setFontSize(surface.fontSize + 1); return true;
    case "decrease_font_size:1": surface.setFontSize(surface.fontSize - 1); return true;
    case "reset_font_size": surface.setFontSize(terminalAppearance(tab.profile).fontSize); return true;
    default: {
      const index = /^goto_tab:(\d+)$/.exec(action)?.[1];
      const target = index ? activeTerminalGroups()[Number(index) - 1] : undefined;
      if (target) focusPane(target.focusedId);
      return true;
    }
  }
}
