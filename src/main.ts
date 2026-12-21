import { refreshLibraryProfiles } from "./app/library-profiles";
import { openPendingShortcuts } from "./app/launch-shortcuts";
import { refreshDirectoryBookmarks } from "./app/directory-bookmarks";
import { installSidebarLayout, searchConnections } from "./app/sidebar-layout";
import { refreshConfigEditor } from "./app/config-editor";
import { positionHostInspector } from "./app/workspace-home";
import { installHostContextMenus } from "./app/host-menu";
import { installConnectionSidebar, refreshConnectionLibrary } from "./app/connection-sidebar";
import { installTabNavigation, installTabScrolling } from "./app/tab-view";
import { installTabMenus, itemsForTabActions } from "./app/tab-menu";
import { refreshSystemTheme, watchAppearance } from "./app/appearance";
import { installThemePreview } from "./app/theme-picker";
import { freezeShutdown, releaseShutdown, shutdownFrozen } from "./app/shutdown-freeze";
import { closeTransferQueue, refreshTransferQueue, syncDrawerProgress } from "./app/transfer-queue";
import { flushRemoteEdits } from "./app/terminal";
import { confirmCloseFileEditors } from "./app/file-editor";
import { installFilePaneDrag } from "./app/file-panes";
import { installCredentialPrivacy } from "./app/credential-privacy";
import { installWindowEvents } from "./app/window-events";
import { isSettingsShortcut, runNativeMenu } from "./app/native-menu";
import { confirmTerminalClose } from "./app/terminal-close";
import { cancelCurrentOperation, cancelCurrentTransfer, setError } from "./app/session";
import { watchSharedSsh } from "./app/shared-ssh";
import { rememberGroup } from "./app/connection-groups";
import { connectionFolderToggled } from "./app/connection-list";
import { closeCustomSelects } from "./app/select-controls";
import { containModalFocus, handleModalKeydown } from "./app/modal-state";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/400-italic.css";
import "@fontsource/jetbrains-mono/700.css";
import "@fontsource/jetbrains-mono/700-italic.css";
import { closeModal } from "./app/actions/admin";
import { appendLogOutput } from "./app/actions/logs";
import { transferUpload } from "./app/actions/remote";
import { errorText } from "./app/command-client";
import { handleChange, handleClick, renameWorkspaceTab, handleInput, handleKeydown, handleSubmit, runAction, showLibraryHostActions, workspaceTabDrag } from "./app/events";
import { render, renderConnectionSidebar, renderRowMenu, syncConnectionTree } from "./app/render";
import { composingText, matchKeybinding } from "./app/keybindings";
import { appWindow, DEFAULT_INTERFACE_SCALE, platform, quickMode, root, state } from "./app/state";
import { isPaletteOpen, togglePalette } from "./app/palette";
import { installWorkspaceMenus } from "./app/workspace-menu";
import { loadTerminalConfig, persistWorkspaceSetting } from "./app/terminal-config";
import { installTabStripHandlers } from "./app/terminal-tabs";
import { closeTerminalGroup, closeTerminalGroups, dropOnPane, focusPane, installDockDivider, moveTab, paneAt, renameTab, restoreSession, runTerminalAction, type SavedSession } from "./app/terminal";
import { dismissTransferToast, setInterfaceScale, showToast, stepInterfaceScale, syncTransferToast } from "./app/toasts";
import { refreshSnapshot, selectLocalWorkspace, selectWorkspaceTab, closeWorkspaceTab, closeWorkspaceTabs, showWorkspaceHome } from "./app/workspace";
import { saveSession, sessionSavingEnabled } from "./app/session-save";
import { confirm } from "./app/modals";
import "./styles.css";
import "./sidebar.css";
import "./sidebar-layout.css";
import "./ssh-import.css";
import "./tabs.css";
import "./buttons.css";
import "./workspace.css";
import type { CredentialStatus, TerminalEvent, TransferProgress } from "./types";

let finishBootstrap: () => void;
const windowReady = new Promise<void>(resolve => { finishBootstrap = resolve; });
let bootstrapSucceeded = false;
const preparedQuitTokens = new Set<string>();
async function prepareQuit(token: string, restart = false): Promise<void> {
  if (preparedQuitTokens.has(token)) return;
  preparedQuitTokens.add(token);
  if (preparedQuitTokens.size > 8) preparedQuitTokens.delete(preparedQuitTokens.values().next().value!);
  await windowReady;
  if (!await confirmTerminalClose(state.terminalTabs, restart ? "Restart Ternway" : "Quit Ternway", "quit")) {
    await invoke("acknowledge_quit", { token, ready: false }); return;
  }
  if (!await confirmCloseFileEditors(restart ? "Restart Ternway" : "Quit Ternway")) {
    await invoke("acknowledge_quit", { token, ready: false }); return;
  }
  freezeShutdown(token, restart);
  if (!await flushRemoteEdits(state.terminalTabs)) { await invoke("acknowledge_quit", { token, ready: false }); return; }
  cancelCurrentOperation();
  cancelCurrentTransfer();
  let ready = false;
  try { if (!quickMode && bootstrapSucceeded) await saveSession(); ready = true; }
  catch (error) { showToast(`Could not save the workspace: ${errorText(error)}`, "info"); }
  await invoke("acknowledge_quit", { token, ready });
}

async function installEventListeners(): Promise<void> {
  watchAppearance();
  if (!quickMode) state.terminalUnlisteners.push(await listen("launch-shortcut", () => { if (bootstrapSucceeded) void openPendingShortcuts(); }, { target: appWindow.label }));
  if (platform === "linux") state.terminalUnlisteners.push(await listen("desktop-theme-changed", refreshSystemTheme));
  await installCredentialPrivacy();
  state.terminalUnlisteners.push(...await installWindowEvents(appWindow.label, {
    quit: (token, restart) => { void prepareQuit(token, restart); },
    menu: id => { void runNativeMenu(id); },
  }, listen));
  if (!quickMode) state.terminalUnlisteners.push(await listen("library-profiles-changed", () => { void refreshLibraryProfiles().catch(setError); }));
  state.terminalUnlisteners.push(await listen("library-changed", () => { void refreshConnectionLibrary().catch(setError); }));
  state.terminalUnlisteners.push(await listen<string>("directory-bookmarks-changed", event => {
    if (state.activeServerId === event.payload && state.activeView === "files") {
      void refreshDirectoryBookmarks(event.payload).catch(setError);
    }
  }));
  state.terminalUnlisteners.push(await listen("transfer-queue-changed", () => { void refreshTransferQueue().catch(error => showToast(errorText(error), "info")); }));
  state.terminalUnlisteners.push(await listen<{token: string; message: string}>("shutdown-aborted", event => { releaseShutdown(event.payload.token); showToast(event.payload.message, "info"); }));
  // Quit can be requested before this webview has installed its event listener.
  const pending = await invoke<{token: string; restart: boolean} | null>("pending_quit");
  if (pending) void prepareQuit(pending.token, pending.restart);
  state.terminalUnlisteners.push(await listen<TerminalEvent>("log-stream-output", (event) => {
    if (state.logsViewer.streamId === event.payload.sessionId) appendLogOutput(state.logsViewer, event.payload.data, "workspace");
    else if (state.containerLogViewer?.streamId === event.payload.sessionId) appendLogOutput(state.containerLogViewer, event.payload.data, "container");
  }));
  state.terminalUnlisteners.push(await listen<TerminalEvent>("log-stream-closed", (event) => {
    const viewer = state.logsViewer.streamId === event.payload.sessionId ? state.logsViewer : state.containerLogViewer?.streamId === event.payload.sessionId ? state.containerLogViewer : null;
    if (!viewer) return;
    viewer.streamId = undefined;
    viewer.following = false;
    viewer.status = "stopped";
    render();
  }));
  state.terminalUnlisteners.push(await listen("config-changed", () => { void loadTerminalConfig().then(refreshConfigEditor); }));
  state.terminalUnlisteners.push(await listen<{ id: string; remotePath: string; status: string; message?: string }>("remote-edit", (event) => {
    const { id, remotePath, status, message } = event.payload;
    const name = remotePath.split("/").pop() || remotePath;
    if (status === "saved") showToast(`Saved ${name} to the server.`, "success");
    else if (status === "failed") showToast(`Could not upload ${name}: ${message ?? "unknown error"}. Save again to retry.`, "info");
    else if (status === "conflict") {
      void confirm(`${remotePath} changed on the server since you opened it. Overwrite it with your version?`, { title: "File changed on the server", kind: "warning" })
        .then((overwrite) => { if (overwrite) void invoke("overwrite_remote_edit", { id }); });
    }
  }, { target: appWindow.label }));
  state.terminalUnlisteners.push(await listen<TransferProgress>("transfer-progress", (event) => {
    state.transfer = event.payload;
    syncTransferToast();
    syncDrawerProgress();
    if (event.payload.done) dismissTransferToast(event.payload.transferId);
  }));
  state.terminalUnlisteners.push(await listen<{ paths?: string[]; position?: { x: number; y: number } }>("tauri://drag-drop", (event) => {
    const paths = event.payload?.paths ?? [];
    root.querySelector("[data-file-drag-over]")?.removeAttribute("data-file-drag-over");
    if (!paths.length || state.modal || state.appDialogPrompt) return;
    // The position is in physical pixels.
    const position = event.payload.position;
    const target = position && document.elementFromPoint(position.x / window.devicePixelRatio, position.y / window.devicePixelRatio);
    if (target?.closest(".transfer-drawer, .workspace-menu, .server-rail[data-overlay='true']")) return;
    const pane = position ? paneAt(position.x / window.devicePixelRatio, position.y / window.devicePixelRatio) : undefined;
    if (pane) { void dropOnPane(pane, paths); return; }
    if (state.activeView !== "files" || position && !fileDropTarget(position)) return;
    for (const path of paths) void transferUpload(path);
  }));
  for (const name of ["tauri://drag-enter", "tauri://drag-over"]) {
    state.terminalUnlisteners.push(await listen<{ position: { x: number; y: number } }>(name, event => {
      const highlighted = root.querySelector("[data-file-drag-over]");
      const target = !state.modal && !state.appDialogPrompt ? fileDropTarget(event.payload.position) : null;
      if (highlighted !== target) highlighted?.removeAttribute("data-file-drag-over");
      target?.setAttribute("data-file-drag-over", "");
    }));
  }
  state.terminalUnlisteners.push(await listen("tauri://drag-leave", () => {
    root.querySelector("[data-file-drag-over]")?.removeAttribute("data-file-drag-over");
  }));
}

function fileDropTarget(position: { x: number; y: number }): Element | null {
  return document.elementFromPoint(position.x / window.devicePixelRatio, position.y / window.devicePixelRatio)?.closest("[data-file-drop]") ?? null;
}

if (!quickMode) installSidebarLayout(root, { persist: persistWorkspaceSetting, error: setError, onTreeVisibilityChange: syncConnectionTree });
const openContextMenu = installWorkspaceMenus(root, button => itemsForTabActions(root, button) ?? renderRowMenu(button));
installHostContextMenus(root, (host, position) => {
  if (host.dataset.libraryHost) {
    root.dispatchEvent(new Event("workspace-menu-reset"));
    showLibraryHostActions(host);
    return;
  }
  const items = renderRowMenu(host);
  const label = host.querySelector(".server-action")?.getAttribute("aria-label");
  if (items && label) openContextMenu(host, items, label, position);
});
const selectTerminalTab = (id: string) => {
  const group = state.terminalGroups.find(group => group.id === id && group.workspaceTabId === state.activeWorkspaceTabId);
  if (group) focusPane(group.focusedId, false);
};
installTabMenus(root, openContextMenu, {
  workspace: { select: selectWorkspaceTab, close: closeWorkspaceTabs, rename: renameWorkspaceTab },
  terminal: { select: selectTerminalTab, close: closeTerminalGroups, rename: renameTab },
});
installTabScrolling(root);
installConnectionSidebar(root);
installTabNavigation(root, "workspace", { select: selectWorkspaceTab, close: closeWorkspaceTab, rename: renameWorkspaceTab });
installTabNavigation(root, "terminal", { select: selectTerminalTab, close: closeTerminalGroup, rename: renameTab });
installTabStripHandlers(root, { closeTerminalGroup, moveTab, renameTab });
installDockDivider();
if (!quickMode) installFilePaneDrag();
root.addEventListener("click", (event) => { void handleClick(event); });
window.addEventListener("resize", () => positionHostInspector(root));
root.addEventListener("scroll", event => {
  if ((event.target as Element).matches(".content-area")) positionHostInspector(root);
}, true);
installThemePreview(root, () => state.terminalConfig.config.customThemes);
root.addEventListener("toggle", (event) => {
  const details = event.target as HTMLDetailsElement;
  if (!connectionFolderToggled(details) || state.serverQuery.trim() || state.connectionFilter !== "all") return;
  rememberGroup(details.dataset.connectionGroup!, details.open);
  renderConnectionSidebar();
}, true);
root.addEventListener("input", handleInput);
root.addEventListener("change", handleChange);
root.addEventListener("submit", (event) => { void handleSubmit(event); });
root.addEventListener("keydown", handleKeydown);
root.addEventListener("pointerdown", workspaceTabDrag.pointerDown);
root.addEventListener("pointermove", workspaceTabDrag.pointerMove);
root.addEventListener("pointerup", workspaceTabDrag.finishPointerDrag);
root.addEventListener("pointercancel", workspaceTabDrag.finishPointerDrag);
root.addEventListener("lostpointercapture", workspaceTabDrag.lostPointerCapture);
root.addEventListener("click", (event) => {
  const backdrop = (event.target as HTMLElement).closest<HTMLElement>("[data-backdrop], [data-app-dialog]");
  if (backdrop && event.target === backdrop) closeModal();
});

window.addEventListener("contextmenu", (event) => { event.preventDefault(); }, { capture: true });
document.addEventListener("focusin", event => containModalFocus(root, event));
window.addEventListener("keydown", (event) => {
  if (shutdownFrozen() && !(event.target instanceof Element && event.target.closest(".shutdown-freeze"))) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  if (state.modal === "desktop-screen" && !state.appDialogPrompt
    && event.target instanceof Element && event.target.matches("[data-desktop-canvas]")) return;
  if (composingText(event)) return;
  // The webview can receive the shortcut before the app menu.
  if (!quickMode && isSettingsShortcut(event, platform === "macos")) {
    event.preventDefault();
    event.stopPropagation();
    void runNativeMenu("menu-settings");
    return;
  }
  // This listener runs in capture phase, before the picker's key handler.
  const openPicker = root.querySelector<HTMLElement>(".custom-select.open");
  if (event.key === "Escape" && openPicker) {
    event.preventDefault();
    event.stopPropagation();
    closeCustomSelects(root);
    openPicker.querySelector<HTMLButtonElement>(".custom-select-trigger")?.focus();
    return;
  }
  if (event.key === "Escape" && (state.modal || state.appDialogPrompt)) {
    event.preventDefault();
    event.stopPropagation();
    closeModal();
    return;
  }
  if (handleModalKeydown(root, event)) return;
  const target = event.target as HTMLElement;
  if (event.key === "Escape" && state.transferQueueOpen && !isPaletteOpen() && target.closest?.(".transfer-drawer, .workspace-transfers")) {
    event.preventDefault();
    closeTransferQueue();
    return;
  }
  if (target.closest?.(".server-list") && event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) return;
  const inTerminal = Boolean(target.closest?.(".terminal-host"));
  const inField = !inTerminal && target.matches?.("input, textarea, select, [contenteditable]");
  const action = matchKeybinding(state.keybindings, event);
  if (action === "toggle_command_palette" && !state.modal && !state.appDialogPrompt) {
    event.preventDefault();
    event.stopPropagation();
    togglePalette();
    return;
  }
  if (!state.modal && !state.appDialogPrompt && !inField) {
    if (action && runTerminalAction(action)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }
  // Every other key typed in a terminal belongs to the shell (Ctrl+K, Ctrl+-, …).
  if (inTerminal) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey) {
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      void stepInterfaceScale(1);
      return;
    }
    if (event.key === "-") {
      event.preventDefault();
      void stepInterfaceScale(-1);
      return;
    }
    if (event.key === "0") {
      event.preventDefault();
      void setInterfaceScale(DEFAULT_INTERFACE_SCALE);
      return;
    }
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    searchConnections(root);
  }
}, { capture: true });

const SESSION_SAVE_INTERVAL_MS = 30_000;

async function restoreSavedSession(): Promise<boolean> {
  const url = new URL(window.location.href);
  const layoutId = url.searchParams.get("layout");
  const restoreWindow = sessionSavingEnabled();
  if (!layoutId && !restoreWindow) return false;
  if (layoutId) {
    // A named layout seeds a new window. Subsequent launches restore that window's own session.
    url.searchParams.delete("layout");
    try { window.history.replaceState(null, "", url); }
    catch { /* An opaque webview origin can prevent replacing its current URL. */ }
  }
  try {
    if (restoreWindow) {
      const saved = await invoke<string | null>("load_session");
      if (saved) { await restoreSession(JSON.parse(saved) as SavedSession); return true; }
    }
    if (layoutId) {
      const saved = await invoke<{layout: unknown}>("load_workspace", { id: layoutId });
      await restoreSession(saved.layout); return true;
    }
  } catch (error) {
    state.activeWorkspaceTabId = "local"; state.activeView = "terminal";
    state.errorMessage = `Could not restore the workspace: ${errorText(error)}`;
    return true; // A damaged layout must not turn into an automatic command launch.
  }
  return false;
}

/** Saves local tabs periodically (so a crash loses little) and when the window closes. */
function startSessionSaving(): void {
  window.setInterval(() => {
    void saveSession().catch(error => showToast(`Could not save the workspace: ${errorText(error)}`, "info"));
  }, SESSION_SAVE_INTERVAL_MS);
  void appWindow.onCloseRequested(async event => {
    if (shutdownFrozen()) { event.preventDefault(); return; }
    if (!await confirmTerminalClose(state.terminalTabs, "Close window", "window")) { event.preventDefault(); return; }
    if (!await confirmCloseFileEditors("Close window")) { event.preventDefault(); return; }
    if (!await flushRemoteEdits(state.terminalTabs)) { event.preventDefault(); return; }
    cancelCurrentOperation();
    cancelCurrentTransfer();
    try {
      await saveSession();
      await Promise.all(state.terminalTabs.filter(tab => tab.sessionId).map(tab => invoke("close_terminal", { sessionId: tab.sessionId }).catch(() => undefined)));
    } catch (error) {
      event.preventDefault();
      if (await confirm(`This window’s layout could not be saved. Close without saving it?\n${errorText(error)}`, { title: "Session could not be saved", kind: "warning", confirmLabel: "Close without saving" })) await appWindow.destroy();
    }
  });
}

async function bootstrap(): Promise<void> {
  await setInterfaceScale(state.interfaceScale, false);
  render();
  try {
    await installEventListeners();
    watchSharedSsh();
    if (!quickMode) await refreshLibraryProfiles();
    await refreshSnapshot(false);
    state.credentialStatus = await invoke<CredentialStatus>("get_credential_status");
    state.loading = false;
    // Load the config first so the first shell already uses it, and the bundled font (Ghostty's
    // default, not installed on macOS) before the terminal measures its cell size.
    await loadTerminalConfig();
    if (!quickMode) await invoke("set_window_restore", { enabled: sessionSavingEnabled() });
    await Promise.all(["400", "700"].map((weight) => document.fonts.load(`${weight} 16px "JetBrains Mono"`))).catch(() => undefined);
    const restored = !quickMode && await restoreSavedSession();
    if (restored && state.activeWorkspaceTabId) render();
    else if (quickMode) await selectLocalWorkspace();
    else {
      if (!restored) state.localWorkspaceOpen = false;
      await showWorkspaceHome("hosts", false);
    }
    if (!quickMode) {
      startSessionSaving();
      void refreshTransferQueue().catch(error => showToast(errorText(error), "info"));
    }
    bootstrapSucceeded = true;
    if (!quickMode) void openPendingShortcuts();
  } catch (error) {
    state.loading = false; state.errorMessage = errorText(error); render();
  } finally { finishBootstrap(); }
}

void bootstrap();
