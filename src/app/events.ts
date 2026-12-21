import { searchConnections } from "./sidebar-layout";
import { editLibraryProfile, showLibraryProfiles, switchLibraryProfile } from "./library-profiles";
import { applyGitLibrary, returnGitLibrary, reviewGitLibrary, showGitLibrary } from "./git-library";
import { saveLaunchShortcut } from "./launch-shortcuts";
import { backToServiceShortcuts, editServiceShortcut, newServiceShortcut, preserveServiceShortcutDraft, runServiceShortcut, saveServiceShortcutForm, showServiceShortcuts } from "./actions/service-shortcuts";
import { bookmarkCurrentDirectory, openDirectoryInVsCode, removeDirectoryBookmark } from "./directory-bookmarks";
import { createConfigProfile, deleteConfigProfile, discardConfigChanges, importGhosttyConfig, inheritConfigField, saveConfigForm, selectConfigProfile, selectConfigSection, updateConfigField } from "./config-editor";
import { mutateConnectionLibrary, refreshConnectionLibrary } from "./connection-sidebar";
import { discoverInfrastructure, openHostResource, refreshHostResources, toggleHostResources } from "./host-resource-actions";
import { revealConnectionFolder, remapCollapsedFolders } from "./connection-groups";
import { folderPath } from "./connection-folders";
import { isSettingsPage, settingsPageForKey } from "./settings-pages";
import { previewTheme, showThemePickerMode } from "./theme-picker";
import { APPEARANCE_PAGES } from "./appearance-view";
import { openHostDetails, refreshHostDetails } from "./host-details";
import { HEX_COLOR } from "./theme-colors";
import { CUSTOM_THEME_IDS, customThemeColors, customThemePreset, DEFAULT_THEME_ID, findTheme, LIGHT_THEME_ID, type CustomThemeColor } from "./theme-presets";

import { saveCustomTheme, selectAppearanceTheme, setAppearancePreference, setInterfaceFont, toggleColorTheme } from "./appearance";
import type { AppearanceField } from "./interface-preferences";
import { moveInstalledFontFocus, toggleInstalledFonts, updateInstalledFontList } from "./installed-font-picker";
import { openLibraryTools, applyBulkConnections, exportLibraryBackup, restoreLibraryBackup, retryEditRecovery } from "./library-tools";
import { closeTransferQueue, openTransferQueue, pauseTransfer, refreshTransferQueue, transferAction, runQueue, toggleTransferHistory } from "./transfer-queue";
import { updateScriptRunForm } from "./saved-scripts";
import { togglePalette } from "./palette";
import { filterSnippets, runSnippet, saveSnippet, snippetsAction } from "./snippets";
import { saveMonitorThresholds, selectMonitoredHost, serverMonitorAction } from "./server-monitor";
import { showToast } from "./toasts";
import { clearClipboardHistory } from "./terminal";
import { composingText } from "./keybindings";
import { openWorkspaceLibrary, saveWorkspaceLayout, openSavedWorkspace, deleteSavedWorkspace } from "./workspace-library";
import { loadAboutMetadata, aboutBuildSummary } from "./about";
import { BRAND } from "./brand";
import { SshImportController } from "./ssh-import-controller";
import { TailscaleImportController } from "./tailscale-import";
import { open } from "@tauri-apps/plugin-dialog";
import { escapeHtml } from "./format";
import { errorText } from "./command-client";
import { refreshSnapshot } from "./workspace";
import { invoke } from "@tauri-apps/api/core";
import { addAuthorizedKey, closeModal, copyText, deleteSavedCommand, deleteTunnel, forwardPort, openFileScript, removeAuthorizedKey, runComposeAction, runFirewallAction, runQuickAction, runSavedCommand, saveCommandForm, saveTunnelForm, submitComposeScaleForm, submitFirewallForm, submitScriptRunForm, toggleTunnel } from "./actions/admin";
import { createDocker, createDockerResource, dockerAction, ensureDockerContainersForLogs, loadDockerLogs, openDockerTerminal, openInspect, openServiceDetails, pullDockerImage, runProcessAction, runServiceAction } from "./actions/containers";
import { loadLogFileChoices, loadLogViewer, logViewerForScope, setLogFollowing, stopLogViewer, updateLogTargetLabel, updateLogViewerDom } from "./actions/logs";
import { changeRemoteMode, changeRemoteOwner, createFolder, deleteRemote, downloadRemote, editInLocalEditor, goToDirectory, loadMoreActiveView, navigateFiles, selectDockerSection, uploadLocal, uploadLocalFolder } from "./actions/remote";
import { closeEditor, openEditor, resolveEditorReview, reviewRemoteVersion, saveEditorForm, selectEditorTab, updateEditorDraft } from "./file-editor";
import { attachTmux, generateSshKey, openEternalTerminal, openMosh, openTmuxSessions, openX11, quickConnect } from "./session-tools";
import { chooseFtpsCa, connectFtps, openFtps, transferFtps, visitFtps } from "./ftps";
import { chooseProxmoxCa, connectDesktopScreen, copyDesktopClipboard, openDesktopScreen, openProxmoxConsole, stageDesktopCertificate, toggleDesktopScale, updateDesktopScreenForm } from "./desktop-screen";
import { changeMasterPasswordForm, createGroup, createUserForm, deleteActiveServer, deleteGroup, deleteServer, disconnectActiveServer, duplicateServer, openPackageDetails, resetCredentialsForm, resetUserPasswordForm, runCronAction, runPackageAction, runUserAction, saveCronForm, saveServerForm, saveWorkspaceTabRenameForm, submitMasterPasswordForm } from "./actions/servers";
import { saveFolderDefaults, syncFolderInheritance } from "./folder-defaults";
import { confirm, requestTextInput, finishAppDialog, finishTextInput, message, renderAuthFieldsForForm, syncPasswordSource } from "./modals";
import { groupKey, render, renderConnectionSidebar, renderSettingsDialog, updateHostsResults, updateSelectedHost } from "./render";
import { closeCustomSelects, syncCustomSelect } from "./select-controls";
import { cancelCurrentOperation, finishHostKeyPrompt, finishSshPasswordPrompt, setError } from "./session";
import { activeCapabilities, activeTerminalTabByWorkspace, appWindow, createLogViewer, DEFAULT_INTERFACE_SCALE, dockShown, root, state } from "./state";
import { clearActiveTerminal, closeTerminalGroup, focusPane, openNewTerminal, reconnectTerminal, runTerminalAction, toggleDockPosition, toggleTerminalDock } from "./terminal";
import { dismissToast, setInterfaceScale, stepInterfaceScale } from "./toasts";
import type { AdministrationTab, ContainerPlatformTab, DiskTab, DockerSection, LogSource, LogTarget, LogViewerState, View } from "./types";
import { ensureDiskVarLog, openDiskPathInFiles, selectDiskTab } from "./views/disk";
import { filterFileRows } from "./views/system";
import { applyFolderSync, changeFileSelection, chooseLocalFolder, filterLocalFiles, goToLocalDirectory, loadLocalFiles, previewFolderSync, showHiddenLocalFiles, transferFileSelection } from "./file-panes";
import { clearCommandResults, clearContainerLogs, clearRefreshTimer, closeWorkspaceTab, dockFiles, loadActiveView, loadAdministrationTab, loadLibraryTunnels, openSelectedHostSplits, selectLocalWorkspace, selectServer, selectWorkspaceTab, setView, showFullWorkspaceView, showWorkspaceHome, viewRequestIsCurrent } from "./workspace";
import { loadTerminalConfig } from "./terminal-config";
import { checkForUpdates, RELEASES_URL, updates } from "./updater";
import { openUrl } from "@tauri-apps/plugin-opener";
import { createWorkspaceTabDragController } from "./workspace-tab-drag";

const sshImport = new SshImportController({
  read: path => invoke("read_ssh_config", { path }),
  inspect: (source, aliases) => invoke("inspect_import_source", { source, aliases }),
  save: (draft, source, alias, updateExisting) => invoke("import_connection", { draft, source, alias, updateExisting }),
  refresh: () => refreshSnapshot(false),
  current: form => state.modal === "ssh-import" && root.querySelector('form[data-form="ssh-import"]') === form,
  browse: async () => {
    const selected = await open({ title: "Choose SSH configuration", multiple: false, directory: false });
    return typeof selected === "string" ? selected : null;
  },
});

const tailscaleImport = new TailscaleImportController({
  read: () => invoke("list_tailscale_peers"),
  save: (selections, username, group) => invoke("import_tailscale_peers", { selections, username, group }),
  refresh: refreshConnectionLibrary,
  current: form => state.modal === "tailscale-import" && root.contains(form),
});

let libraryHostActionsFromButton = false;

export function showLibraryHostActions(target: HTMLElement, toggle = false): void {
  const id = target.dataset.libraryHost;
  if (!id) return;
  libraryHostActionsFromButton = target.classList.contains("host-card-actions");
  if (toggle && id === state.hostsView.selectedId) {
    closeLibraryHostActions(true);
    return;
  }
  state.hostsView.selectedId = id;
  updateSelectedHost();
  root.querySelector<HTMLElement>('.hosts-inspector [data-action="connect-library-host"]')?.focus({ preventScroll: true });
}

function closeLibraryHostActions(restoreFocus = false): void {
  const id = state.hostsView.selectedId;
  if (!id) return;
  state.hostsView.selectedId = null;
  updateSelectedHost();
  if (restoreFocus) {
    const selector = libraryHostActionsFromButton ? ".host-card-actions" : ".host-card";
    const trigger = root.querySelector<HTMLElement>(`${selector}[data-library-host="${CSS.escape(id)}"]`);
    (trigger ?? root.querySelector<HTMLElement>('[data-field="hosts-search"]'))?.focus({ preventScroll: true });
  }
}

export async function handleClick(event: MouseEvent): Promise<void> {
  const clickedElement = event.target as HTMLElement;
  if (state.hostsView.selectedId && !clickedElement.closest(".hosts-inspector, .host-card-actions")) closeLibraryHostActions();
  if (workspaceTabDrag.suppressesClick() && clickedElement.closest(".workspace-tab[data-workspace-tab]")) {
    event.preventDefault();
    return;
  }
  const customOption = clickedElement.closest<HTMLButtonElement>(".custom-select-option");
  if (customOption) {
    const picker = customOption.closest<HTMLElement>(".custom-select");
    const select = picker?.querySelector<HTMLSelectElement>("select");
    if (picker && select && !customOption.disabled) {
      select.value = customOption.dataset.value ?? "";
      syncCustomSelect(picker);
      closeCustomSelects(root);
      picker.querySelector<HTMLButtonElement>(".custom-select-trigger")?.focus();
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return;
  }
  const customTrigger = clickedElement.closest<HTMLButtonElement>(".custom-select-trigger");
  if (customTrigger) {
    const picker = customTrigger.closest<HTMLElement>(".custom-select");
    const options = picker?.querySelector<HTMLElement>(".custom-select-options");
    if (picker && options) {
      const opening = !picker.classList.contains("open");
      closeCustomSelects(root, opening ? picker : undefined);
      picker.classList.toggle("open", opening);
      customTrigger.setAttribute("aria-expanded", String(opening));
      options.hidden = !opening;
      if (opening) picker.querySelector<HTMLButtonElement>(".custom-select-option.selected")?.focus();
    }
    return;
  }
  closeCustomSelects(root);
  const target = (event.target as HTMLElement).closest<HTMLElement>("[data-window], [data-server-action], [data-action], [data-view], [data-server-id], [data-workspace-tab], [data-workspace-rename], [data-workspace-close], [data-terminal-tab], [data-terminal-close], [data-file-path], [data-file-edit], [data-file-edit-local], [data-file-download], [data-file-delete], [data-file-chmod], [data-file-chown], [data-disk-tab], [data-disk-varlog], [data-disk-open-path], [data-container-platform-tab], [data-docker-tab], [data-docker-action], [data-docker-logs], [data-docker-exec], [data-docker-inspect], [data-logs-source], [data-process-action], [data-service-action], [data-service-details], [data-cron-edit], [data-cron-action], [data-package-action], [data-package-details], [data-account-tab], [data-user-action], [data-group-delete], [data-administration-tab], [data-compose-action], [data-firewall-action], [data-key-remove], [data-quick-action], [data-command-run], [data-command-edit], [data-command-delete], [data-tunnel-toggle], [data-port-forward], [data-tunnel-edit], [data-tunnel-delete]");
  if (!target) return;
  if (target.dataset.action === "rename-connection-group" || target.dataset.action && target.closest(".server-group-label")) event.preventDefault();
  if (target.dataset.serverAction) {
    event.preventDefault();
    event.stopPropagation();
    const server = state.snapshot.servers.find((item) => item.id === target.dataset.serverId);
    if (!server) return;
    if (target.dataset.serverAction === "new-tab") {
      await selectServer(server.id, true);
    } else if (target.dataset.serverAction === "edit") {
      state.editingServer = server;
      state.errorMessage = "";
      state.modal = "server";
      render();
    } else if (target.dataset.serverAction === "duplicate") {
      await duplicateServer(server.id);
    } else if (target.dataset.serverAction === "delete") {
      await deleteServer(server.id);
    }
    return;
  }
  if (target.dataset.terminalClose) {
    event.stopPropagation();
    await closeTerminalGroup(target.dataset.terminalClose);
    return;
  }
  if (target.dataset.workspaceRename) {
    event.preventDefault();
    event.stopPropagation();
    renameWorkspaceTab(target.dataset.workspaceRename);
    return;
  }
  if (target.dataset.workspaceClose) {
    event.preventDefault();
    event.stopPropagation();
    await closeWorkspaceTab(target.dataset.workspaceClose);
    return;
  }
  if (target.dataset.workspaceTab) {
    if (target.dataset.workspaceTab !== "local" && target.dataset.workspaceTab === state.activeWorkspaceTabId) return;
    await selectWorkspaceTab(target.dataset.workspaceTab);
    return;
  }
  if (target.dataset.window) {
    event.preventDefault();
    event.stopPropagation();
    try {
      if (target.dataset.window === "minimize") await appWindow.minimize();
      else if (target.dataset.window === "maximize") await appWindow.toggleMaximize();
      else await appWindow.close();
    } catch (error) {
      setError(error);
    }
    return;
  }
  if (target.dataset.view) {
    const view = target.dataset.view as View;
    if (view === "terminal" || view === "files") await showFullWorkspaceView(view);
    else if (view !== state.activeView) await setView(view);
    return;
  }
  if (target.dataset.serverId) {
    await selectServer(target.dataset.serverId);
    return;
  }
  if (target.dataset.terminalTab) {
    focusPane(target.dataset.terminalTab);
    return;
  }
  if (target.dataset.filePath) {
    await navigateFiles(target.dataset.filePath);
    return;
  }
  if (target.dataset.fileEditLocal) {
    await editInLocalEditor(target.dataset.fileEditLocal);
    return;
  }
  if (target.dataset.fileEdit) {
    await openEditor(target.dataset.fileEdit);
    return;
  }
  if (target.dataset.fileDownload) {
    await downloadRemote(target.dataset.fileDownload);
    return;
  }
  if (target.dataset.fileDelete) {
    await deleteRemote(target.dataset.fileDelete);
    return;
  }
  if (target.dataset.fileChmod) {
    await changeRemoteMode(target.dataset.fileChmod);
    return;
  }
  if (target.dataset.fileChown) {
    await changeRemoteOwner(target.dataset.fileChown);
    return;
  }
  if (target.dataset.diskVarlog !== undefined) {
    await ensureDiskVarLog(true);
    return;
  }
  if (target.dataset.diskTab) {
    await selectDiskTab(target.dataset.diskTab as DiskTab);
    return;
  }
  if (target.dataset.diskOpenPath) {
    await openDiskPathInFiles(target.dataset.diskOpenPath);
    return;
  }
  if (target.dataset.containerPlatformTab) {
    const nextTab = target.dataset.containerPlatformTab as ContainerPlatformTab;
    if (state.containerPlatformTab !== nextTab) clearContainerLogs();
    state.containerPlatformTab = nextTab;
    clearCommandResults();
    await loadActiveView(true);
    return;
  }
  if (target.dataset.dockerTab) {
    await selectDockerSection(target.dataset.dockerTab as DockerSection);
    return;
  }
  if (target.dataset.dockerAction) {
    await dockerAction(target.dataset.dockerAction, target.dataset.dockerTarget ?? "");
    return;
  }
  if (target.dataset.dockerLogs) {
    await loadDockerLogs(target.dataset.dockerLogs);
    return;
  }
  if (target.dataset.dockerExec) {
    await openDockerTerminal(target.dataset.dockerExec);
    return;
  }
  if (target.dataset.dockerInspect) {
    await openInspect(target.dataset.dockerInspect, target.dataset.dockerKind ?? "container");
    return;
  }
  if (target.dataset.logsSource) {
    const serverId = state.activeServerId;
    if (!serverId) return;
    cancelCurrentOperation();
    const version = ++state.navigationVersion;
    const current = () => viewRequestIsCurrent(serverId, "logs", version);
    await stopLogViewer(state.logsViewer, "idle");
    if (!current()) return;
    const source = target.dataset.logsSource as LogSource;
    const lines = state.logsViewer.lines;
    const targetBySource: Record<"system" | "container" | "file", LogTarget> = {
      system: { source: "system", label: "System logs" },
      container: { source: "container", label: "Container logs" },
      file: { source: "file", label: "Log file", filePath: "/var/log/" },
    };
    if (source !== "system" && source !== "container" && source !== "file") return;
    state.logsViewer = createLogViewer(targetBySource[source], lines);
    state.errorMessage = "";
    clearRefreshTimer();
    render();
    if (source === "container" || source === "file") {
      try {
        if (source === "container" || (source === "file" && Boolean(activeCapabilities()?.docker || activeCapabilities()?.podman))) {
          await ensureDockerContainersForLogs(serverId, version);
        }
        if (source === "file" && current()) await loadLogFileChoices(serverId, version);
        if (current()) render();
      } catch (error) {
        if (current()) setError(error);
      }
    }
    return;
  }
  if (target.dataset.processAction) {
    const pid = Number(target.dataset.pid);
    const force = target.dataset.processAction === "kill";
    const proceed = await confirm(`${force ? "Force kill" : "Stop"} process ${pid}?`, { title: "Confirm process action", kind: "warning" });
    if (proceed) await runProcessAction(pid, force);
    return;
  }
  if (target.dataset.serviceAction) {
    await runServiceAction(target.dataset.serviceAction, target.dataset.service ?? "");
    return;
  }
  if (target.dataset.serviceDetails) {
    await openServiceDetails(target.dataset.serviceDetails);
    return;
  }
  if (target.dataset.cronEdit) {
    state.editingCron = state.cronJobs.find((job) => job.id === target.dataset.cronEdit) ?? null;
    state.modal = "cron"; render(); return;
  }
  if (target.dataset.cronAction) { await runCronAction(target.dataset.cronId ?? "", target.dataset.cronAction); return; }
  if (target.dataset.packageDetails) { await openPackageDetails(target.dataset.packageDetails); return; }
  if (target.dataset.packageAction) { await runPackageAction(target.dataset.packageAction, target.dataset.packageName); return; }
  if (target.dataset.accountTab) { state.accountTab = target.dataset.accountTab as typeof state.accountTab; render(); return; }
  if (target.dataset.userAction) { await runUserAction(target.dataset.userAction, target.dataset.userName ?? ""); return; }
  if (target.dataset.groupDelete) { await deleteGroup(target.dataset.groupDelete); return; }
  if (target.dataset.administrationTab) { state.administrationTab = target.dataset.administrationTab as AdministrationTab; clearCommandResults(); await loadAdministrationTab(); return; }
  if (target.dataset.composeAction) { await runComposeAction(target.dataset.composePath ?? "", target.dataset.composeAction); return; }
  if (target.dataset.firewallAction) { await runFirewallAction(target.dataset.firewallAction); return; }
  if (target.dataset.keyRemove) { await removeAuthorizedKey(target.dataset.keyRemove); return; }
  if (target.dataset.quickAction) { await runQuickAction(target.dataset.quickAction); return; }
  if (target.dataset.commandRun) { await runSavedCommand(target.dataset.commandRun); return; }
  if (target.dataset.commandEdit) { state.editingCommand = state.savedCommands.find((item) => item.id === target.dataset.commandEdit) ?? null; state.modal = "command"; render(); return; }
  if (target.dataset.commandDelete) { await deleteSavedCommand(target.dataset.commandDelete); return; }
  if (target.dataset.portForward) { await forwardPort(target.dataset.portForward); return; }
  if (target.dataset.tunnelToggle) { await toggleTunnel(target.dataset.tunnelToggle, target.dataset.tunnelRunning === "true"); return; }
  if (target.dataset.tunnelEdit) { state.editingTunnel = state.tunnels.find((item) => item.id === target.dataset.tunnelEdit) ?? null; state.modal = "tunnel"; render(); return; }
  if (target.dataset.tunnelDelete) { await deleteTunnel(target.dataset.tunnelDelete); return; }
  const action = target.dataset.action;
  if (action) await runAction(action, target);
}

export function renameWorkspaceTab(id: string): void {
  if (id === "local" || !state.openServerTabs.some(tab => tab.id === id)) return;
  state.renamingWorkspaceTabId = id;
  state.modal = "workspace-tab-rename";
  render();
  window.setTimeout(() => {
    const input = root.querySelector<HTMLInputElement>('form[data-form="workspace-tab-rename"] input[name="label"]');
    input?.focus(); input?.select();
  }, 0);
}

/** Runs a `data-action`; `target` carries extra data attributes for actions that need them. */
export async function runAction(action: string, target: HTMLElement = document.createElement("button")): Promise<void> {
  switch (action) {
    case "snippet-refresh":
    case "snippet-select":
    case "snippet-new":
    case "snippet-edit":
    case "snippet-copy":
    case "snippet-delete": await snippetsAction(action, target); break;
    case "monitor-auto":
    case "monitor-refresh":
    case "monitor-watch":
    case "monitor-check":
    case "monitor-detail":
    case "monitor-close":
    case "monitor-filter": await serverMonitorAction(action, target); break;
    case "remote-host-details": if (target.dataset.remoteHostId) openHostDetails(target.dataset.remoteHostId); break;
    case "refresh-host-details": await refreshHostDetails(); break;
    case "check-host-public-ip": await refreshHostDetails(true); break;
    case "copy-host-address": if (target.dataset.address) await copyText(target.dataset.address); break;
    case "workspace-home": await showWorkspaceHome(); break;
    case "library-page": {
      const page = target.dataset.libraryPage;
      if (page === "hosts" || page === "keys" || page === "forwarding" || page === "snippets" || page === "monitor") await showWorkspaceHome(page);
      break;
    }
    case "open-snippets": await showWorkspaceHome("snippets"); break;
    case "open-server-monitor":
      if (target.dataset.libraryHost) selectMonitoredHost(target.dataset.libraryHost);
      await showWorkspaceHome("monitor");
      break;
    case "refresh-forwarding": await loadLibraryTunnels(); break;
    case "quick-connect": await quickConnect(); break;
    case "open-ftps": openFtps(); break;
    case "ftps-choose-ca": await chooseFtpsCa(); break;
    case "open-desktop-screen": openDesktopScreen(target.dataset.libraryHost); break;
    case "desktop-copy": await copyDesktopClipboard(false); break;
    case "desktop-paste": await copyDesktopClipboard(true); break;
    case "desktop-scale": toggleDesktopScale(target); break;
    case "desktop-stage-certificate": stageDesktopCertificate(); break;
    case "desktop-proxmox-ca": await chooseProxmoxCa(); break;
    case "open-proxmox-console": {
      const { resourceHost, node, vmKind, vmid } = target.dataset;
      const host = state.snapshot.servers.find(item => item.id === resourceHost);
      if (host && node && vmid && (vmKind === "qemu" || vmKind === "lxc")) openProxmoxConsole(host.host, node, vmKind, Number(vmid));
      else if (!resourceHost) openProxmoxConsole();
      break;
    }
    case "ftps-folder": if (target.dataset.ftpsPath) await visitFtps(target.dataset.ftpsPath); break;
    case "ftps-upload": await transferFtps(true); break;
    case "ftps-download": await transferFtps(false, target.dataset.ftpsPath); break;
    case "generate-ssh-key": await generateSshKey(); break;
    case "tmux-sessions": await openTmuxSessions(); break;
    case "attach-tmux": if (target.dataset.tmuxId) await attachTmux(target.dataset.tmuxId); break;
    case "new-tmux": await attachTmux(); break;
    case "eternal-terminal": await openEternalTerminal(); break;
    case "open-mosh": await openMosh(target.dataset.libraryHost); break;
    case "open-x11": await openX11(); break;
    case "inspect-local-key": {
      if (!target.dataset.keyPath) break;
      const certificate = target.dataset.certificate === "true";
      try {
        const detail = await invoke<string>("inspect_ssh_key", { path: target.dataset.keyPath, certificate });
        await message(detail.trim(), { title: certificate ? "OpenSSH certificate" : "SSH fingerprint" });
      } catch (error) { setError(error); }
      break;
    }
    case "hosts-favorites":
      state.hostsView.favoritesOnly = !state.hostsView.favoritesOnly;
      updateHostsResults();
      root.querySelector<HTMLElement>('[aria-label="Filter hosts"]')?.focus({ preventScroll: true });
      break;
    case "select-library-hosts":
      state.hostsView.selectedHosts = state.hostsView.selectedHosts ? undefined : [];
      updateHostsResults();
      root.querySelector<HTMLElement>(state.hostsView.selectedHosts ? '[data-select-library-host]:not(:disabled)' : '[aria-label="Filter hosts"]')?.focus({ preventScroll: true });
      break;
    case "filter-library-group":
    case "clear-library-group": {
      const group = target.dataset.hostGroup ?? state.hostsView.folder;
      state.hostsView.folder = action === "clear-library-group" || group === state.hostsView.folder ? undefined : group;
      state.hostsView.selectedId = null;
      updateHostsResults();
      [...root.querySelectorAll<HTMLButtonElement>("[data-host-group]")].find(button => button.dataset.hostGroup === group)?.focus({ preventScroll: true });
      break;
    }
    case "sort-library-hosts": {
      const sort = target.dataset.hostSort;
      if (sort !== "recent" && sort !== "name" && sort !== "library") break;
      state.hostsView.sort = sort;
      updateHostsResults();
      break;
    }
    case "open-host-splits": await openSelectedHostSplits(); break;
    case "connect-library-host": {
      const checkbox = target.closest(".host-card-cell")?.querySelector<HTMLInputElement>("[data-select-library-host]");
      if (checkbox) checkbox.click();
      else if (target.dataset.libraryHost) {
        closeLibraryHostActions();
        await selectServer(target.dataset.libraryHost);
      }
      break;
    }
    case "inspect-library-host": showLibraryHostActions(target, true); break;
    case "close-library-host": closeLibraryHostActions(true); break;
    case "library-host-files":
      if (target.dataset.libraryHost) {
        closeLibraryHostActions();
        await dockFiles(target.dataset.libraryHost);
      }
      break;
    case "find-connection":
      state.connectionFilter = "all";
      renderConnectionSidebar();
      searchConnections(root);
      break;
    case "filter-connections": {
      const filter = target.dataset.connectionFilter;
      if (filter !== "all" && filter !== "active" && filter !== "favorites") break;
      state.connectionFilter = filter;
      state.folderMenuPath = null;
      renderConnectionSidebar(undefined, false);
      const list = root.querySelector(".server-list");
      if (list) list.scrollTop = 0;
      break;
    }
    case "clear-connection-search":
      state.serverQuery = "";
      root.querySelectorAll<HTMLInputElement>('[data-field="server-search"]').forEach(input => { input.value = ""; });
      renderConnectionSidebar();
      searchConnections(root);
      break;
    case "library-profiles": await showLibraryProfiles().catch(setError); break;
    case "add-library-profile": await editLibraryProfile(); break;
    case "rename-library-profile":
      if (target.dataset.profileId) await editLibraryProfile(target.dataset.profileId);
      break;
    case "switch-library-profile":
      if (target.dataset.profileId) await switchLibraryProfile(target.dataset.profileId);
      break;
    case "git-library": showGitLibrary(); break;
    case "return-git-library": returnGitLibrary(); break;
    case "discover-proxmox":
    case "discover-kubernetes":
      if (target.dataset.resourceHost) {
        const panel = target.closest("[data-host-resources]");
        const context = panel?.querySelector<HTMLSelectElement>('[data-infrastructure-choice="context"]')?.value;
        const namespace = panel?.querySelector<HTMLSelectElement>('[data-infrastructure-choice="namespace"]')?.value;
        await discoverInfrastructure(target.dataset.resourceHost, action === "discover-proxmox" ? "proxmox" : "kubernetes", { context, namespace });
      }
      break;
    case "discover-host-resources":
      if (target.dataset.resourceHost) await toggleHostResources(target.dataset.resourceHost);
      break;
    case "refresh-host-resources":
    case "more-host-containers":
      if (target.dataset.resourceHost) await refreshHostResources(target.dataset.resourceHost, action === "more-host-containers");
      break;
    case "host-resource-shell":
    case "host-resource-forward":
    case "host-resource-container-view":
    case "host-resource-container-logs":
    case "host-resource-compose-view":
    case "host-resource-compose-logs":
      await openHostResource(action, target.dataset);
      break;
    case "save-host-launch": {
      const server = state.snapshot.servers.find(item => item.id === target.dataset.launchId);
      if (server) await saveLaunchShortcut({ kind: "host", serverId: server.id }, server.name);
      break;
    }
    case "save-directory-launch": {
      const server = state.snapshot.servers.find(item => item.id === state.activeServerId);
      if (server) await saveLaunchShortcut({ kind: "directory", serverId: server.id, path: state.remotePath }, `${server.name} Files`);
      break;
    }
    case "save-workspace-launch":
      if (target.dataset.workspaceId && target.dataset.launchName) await saveLaunchShortcut(
        { kind: "workspace", workspaceId: target.dataset.workspaceId }, target.dataset.launchName,
      );
      break;
    case "save-service-launch": {
      const item = state.shortcutDialog?.items?.find(entry => entry.id === target.dataset.shortcutId);
      if (item) await saveLaunchShortcut({ kind: "service", serverId: item.serverId, shortcutId: item.id }, item.name);
      break;
    }
    case "folder-actions": {
      const path = target.dataset.folder ?? "";
      state.folderMenuPath = state.folderMenuPath === path ? null : path;
      renderConnectionSidebar();
      root.querySelector<HTMLElement>(`[data-action="folder-actions"][data-folder="${CSS.escape(path)}"]`)?.focus();
      break;
    }
    case "edit-folder-defaults":
      state.defaultsFolderPath = target.dataset.folder ?? "";
      state.folderMenuPath = null;
      state.modal = "folder-defaults";
      render();
      break;
    case "create-connection-folder":
    case "rename-connection-folder":
    case "delete-connection-folder":
    case "move-connection-folder": {
      const path = target.dataset.folder ?? "";
      state.folderMenuPath = null;
      renderConnectionSidebar();
      try {
        if (action === "delete-connection-folder") {
          if (!path) break;
          const destination = state.snapshot.defaultConnectionFolder ?? "Default";
          if (!await confirm(`Delete “${path}” and its subfolders? Its connections will move to “${destination}”.`, { title: "Delete folder", kind: "warning", confirmLabel: "Delete folder" })) break;
          await mutateConnectionLibrary("delete_connection_folder", { path });
          remapCollapsedFolders(path, null);
        } else if (action === "move-connection-folder") {
          const server = state.snapshot.servers.find(server => server.id === target.dataset.connectionId);
          if (!server) break;
          const value = await requestTextInput({ title: "Move connection", label: `Folder (empty for ${state.snapshot.defaultConnectionFolder ?? "Default"})`, defaultValue: server.groupName ?? "", allowEmpty: true }, true);
          if (value === null) break;
          await mutateConnectionLibrary("set_connection_group", { serverIds: [server.id], groupName: folderPath(value) });
          revealConnectionFolder(folderPath(value));
        } else {
          const creating = action === "create-connection-folder";
          const parent = creating ? target.dataset.parent ?? "" : path.split("/").slice(0, -1).join("/");
          const value = await requestTextInput({ title: creating ? "New folder" : "Rename folder", label: "Folder name", defaultValue: creating ? "" : path ? (path.split("/").at(-1) ?? "") : state.snapshot.defaultConnectionFolder ?? "Default", placeholder: "Production" }, true);
          if (value === null) break;
          if (value.includes("/")) throw new Error("Use a folder name without /. Create subfolders with the folder’s + control.");
          const destination = folderPath(parent ? `${parent}/${value}` : value);
          if (creating) {
            await mutateConnectionLibrary("create_connection_folder", { path: destination });
            revealConnectionFolder(parent);
          } else {
            await mutateConnectionLibrary("rename_connection_folder", { path, destination });
            remapCollapsedFolders(path, destination);
          }
        }
        renderConnectionSidebar();
      } catch (error) { setError(error); }
      break;
    }

    case "rename-connection-group": {
      const ids = state.snapshot.servers.filter(s => groupKey(s.groupName) === target.dataset.group).map(s => s.id);
      const name = await requestTextInput({ title: "Move group connections", label: "Destination group (leave empty to ungroup)", defaultValue: target.dataset.label || "", allowEmpty: true });
      if (name === null || name === undefined) break;
      try {
        await invoke("set_connection_group", { serverIds: ids, groupName: name.normalize("NFKC").trim().replace(/\s+/gu, " ") });
        await refreshSnapshot(false); render();
      } catch (error) { setError(error); }
      break;
    }
    case "import-ssh-config": sshImport.reset(); state.modal = "ssh-import"; render(); break;
    case "import-tailscale": {
      tailscaleImport.reset();
      state.modal = "tailscale-import";
      render();
      const form = root.querySelector<HTMLFormElement>('form[data-form="tailscale-import"]');
      if (form) void tailscaleImport.load(form);
      break;
    }
    case "refresh-tailscale": void tailscaleImport.load(target.closest<HTMLFormElement>("form")!); break;
    case "select-visible-tailscale": tailscaleImport.select(target.closest<HTMLFormElement>("form")!, true); break;
    case "clear-tailscale-selection": tailscaleImport.select(target.closest<HTMLFormElement>("form")!, false); break;
    case "reload-ssh-config":
    case "load-ssh-config": await sshImport.scan(target.closest<HTMLFormElement>("form")!); break;
    case "browse-ssh-config": await sshImport.browse(target.closest<HTMLFormElement>("form")!); break;
    case "change-import-file": sshImport.changeFile(target.closest<HTMLFormElement>("form")!); break;
    case "set-import-intent": sshImport.setIntent(target.closest<HTMLFormElement>("form")!, target.dataset.importIntent as "new" | "updates" | "all"); break;
    case "select-all-import-hosts": sshImport.select(target.closest<HTMLFormElement>("form")!, true, true); break;
    case "select-import-hosts": sshImport.select(target.closest<HTMLFormElement>("form")!, true); break;
    case "clear-import-hosts": sshImport.select(target.closest<HTMLFormElement>("form")!, false); break;
    case "cancel-ssh-import": sshImport.cancel(target.closest<HTMLFormElement>("form")!); break;
    case "add-server":
      state.editingServer = null;
      state.newServerFolder = target.dataset.folder ?? "";
      state.folderMenuPath = null;
      state.modal = "server";
      state.errorMessage = "";
      render();
      break;
    case "restart-app": await invoke("request_app_restart"); break;
    case "show-about":
      state.modal = "about"; render();
      try { await loadAboutMetadata(); if (state.modal === "about") render(); } catch (error) { setError(error); }
      break;
    case "copy-build-info": await copyText(aboutBuildSummary()); break;
    case "open-project-link": {
      const key = target.dataset.projectLink;
      if (key === "website" || key === "source" || key === "guide" || key === "issues" || key === "releases" || key === "license" || key === "support") {
        await openUrl(BRAND[key]).catch(setError);
      }
      break;
    }
    case "settings-page": {
      const page = target.dataset.settingsPage;
      if (!isSettingsPage(page)) break;
      state.settingsPage = page;
      if (page !== "appearance") state.customThemeEditor = undefined;
      renderSettingsDialog();
      if (page === "about") {
        try { await loadAboutMetadata(); if (state.modal === "security" && state.settingsPage === page) renderSettingsDialog(); } catch (error) { setError(error); }
      }
      break;
    }
    case "appearance-page": {
      const page = APPEARANCE_PAGES.find(([id]) => id === target.dataset.appearancePage)?.[0];
      if (!page || page === state.appearancePage) break;
      state.appearancePage = page;
      state.customThemeEditor = undefined;
      renderSettingsDialog(true);
      root.querySelector<HTMLButtonElement>(`[data-appearance-page="${page}"]`)?.focus({ preventScroll: true });
      break;
    }
    case "library-tools": await openLibraryTools(); break;
    case "command-search": togglePalette(); break;
    case "toggle-transfer-queue": if (state.transferQueueOpen) closeTransferQueue(); else await openTransferQueue(); break;
    case "close-transfer-queue": closeTransferQueue(); break;
    case "transfer-queue-history": toggleTransferHistory(); break;
    case "transfer-queue": await openTransferQueue(); break;
    case "run-transfer-queue": void runQueue(); break;
    case "refresh-transfer-queue": await refreshTransferQueue(); break;
    case "queue-job": await transferAction(target.dataset.jobId!, target.dataset.jobAction!); break;
    case "export-library-backup": await exportLibraryBackup(root.querySelector<HTMLInputElement>("[data-backup-secrets]")?.checked ?? false); break;
    case "restore-library-backup": await restoreLibraryBackup(); break;
    case "retry-edit-recovery": await retryEditRecovery(target.dataset.recoveryId!, target.dataset.serverId!); break;
    case "lock-vault": await invoke("lock_credentials"); break;
    case "clear-private-history":
      clearClipboardHistory();
      for (const viewer of [state.logsViewer, state.containerLogViewer]) { if (viewer) { await stopLogViewer(viewer, "stopped"); viewer.text = ""; } }
      render(); showToast("Clipboard and log history cleared.", "info"); break;
    case "credential-settings":
      state.credentialSettingsError = "";
      state.credentialSettingsNotice = "";
      state.themePickerMode = undefined;
      state.customThemeEditor = undefined;
      state.modal = "security";
      renderSettingsDialog();
      break;
    case "change-master-password": state.credentialSettingsError = ""; state.credentialSettingsNotice = ""; state.modal = "change-password"; render(); break;
    case "reset-credentials": state.credentialSettingsError = ""; state.credentialSettingsNotice = ""; state.modal = "reset-credentials"; render(); break;
    case "connect": await setView("dashboard"); break;
    case "workspace-library": await openWorkspaceLibrary(); break;
    case "save-workspace-layout": await saveWorkspaceLayout(); break;
    case "open-saved-workspace": if (target.dataset.workspaceId) await openSavedWorkspace(target.dataset.workspaceId); break;
    case "delete-saved-workspace": if (target.dataset.workspaceId) await deleteSavedWorkspace(target.dataset.workspaceId); break;
    case "new-workspace-window": await invoke("new_workspace_window", { layoutId: null }); break;
    case "close-modal": closeModal(); break;
    case "accept-app-dialog": finishAppDialog(true); break;
    case "cancel-app-dialog": finishAppDialog(false); break;
    case "dismiss-toast": dismissToast(); break;
    case "reject-host-key": finishHostKeyPrompt(false); break;
    case "trust-host-key": finishHostKeyPrompt(true); break;
    case "file-browser-tab": selectEditorTab(null); break;
    case "file-editor-tab": if (target.dataset.editorId) selectEditorTab(target.dataset.editorId); break;
    case "close-editor": if (target.dataset.editorId) await closeEditor(target.dataset.editorId); break;
    case "editor-review-remote": await reviewRemoteVersion(); break;
    case "editor-resolve-review": {
      const choice = target.dataset.editorChoice;
      if (choice === "reload" || choice === "keep" || choice === "dismiss") await resolveEditorReview(choice);
      break;
    }
    case "cancel-operation": cancelCurrentOperation(); break;
    case "cancel-transfer": {
      const id = target.dataset.transferId ?? state.transfer?.transferId;
      if (id) await pauseTransfer(id);
      break;
    }
    case "find-terminal": runTerminalAction("start_search"); break;
    case "split-terminal-right": runTerminalAction("new_split:right"); break;
    case "split-terminal-down": runTerminalAction("new_split:down"); break;
    case "close-terminal-pane": runTerminalAction("close_surface"); break;
    case "copy-terminal-output": runTerminalAction("copy_last_output"); break;
    case "disconnect": await disconnectActiveServer(); break;
    case "use-system-ssh-agent":
    case "find-onepassword-agent":
    case "check-ssh-agent": {
      const form = target.closest<HTMLFormElement>('form[data-form="identity"]');
      const input = form?.elements.namedItem("reference") as HTMLInputElement | null;
      const status = form?.querySelector<HTMLElement>("[data-agent-status]");
      if (!input || !status) break;
      const button = target as HTMLButtonElement;
      button.disabled = true;
      status.textContent = "Checking agent…";
      try {
        if (target.dataset.action === "use-system-ssh-agent") input.value = "env:SSH_AUTH_SOCK";
        if (target.dataset.action === "find-onepassword-agent") input.value = await invoke<string>("find_onepassword_agent");
        const count = await invoke<number>("check_ssh_agent", { reference: input.value.trim() });
        if (status.isConnected) status.textContent = count ? `Agent reachable: ${count} public key${count === 1 ? "" : "s"} available. Signing approval is checked when you connect.` : "Agent reachable, but no keys are available. Load an SSH key into your agent and check again.";
      } catch (error) { if (status.isConnected) status.textContent = errorText(error); }
      finally { button.disabled = false; }
      break;
    }
    case "manage-identities": state.modal = "identities"; render(); break;
    case "delete-identity": {
      try {
        await invoke("delete_identity", { identityId: target.dataset.identityId });
        await refreshSnapshot(false); render();
      } catch (error) {
        const notice = root.querySelector<HTMLElement>("[data-identity-error]");
        if (notice) { notice.hidden = false; notice.textContent = errorText(error); }
      }
      break;
    }
    case "save-and-test": { const form = root.querySelector<HTMLFormElement>('form[data-form="server"]'); if (form) await saveServerForm(form, true); break; }
    case "delete-server": await deleteActiveServer(); break;
    case "refresh": state.composeProjectsServerId = null; await loadActiveView(false, true); break;
    case "load-more": await loadMoreActiveView(); break;
    case "retry": state.errorMessage = ""; await loadActiveView(false, true); break;
    case "dismiss-error": state.errorMessage = ""; render(); break;
    case "select-color-theme": {
      if (target.dataset.themeId) await selectAppearanceTheme(target.dataset.themeId).catch(error => showToast(`Could not save the color theme: ${errorText(error)}`, "info"));
      break;
    }
    case "theme-picker-mode": {
      const picker = target.closest<HTMLElement>(".theme-picker");
      const mode = target.dataset.themePickerMode;
      if (picker && (mode === "light" || mode === "dark")) {
        state.themePickerMode = mode;
        showThemePickerMode(picker, mode, state.terminalConfig.config.customThemes);
        target.focus({ preventScroll: true });
      }
      break;
    }
    case "edit-custom-theme": {
      const mode = target.dataset.themeMode;
      if (mode !== "light" && mode !== "dark") break;
      const custom = state.terminalConfig.config.customThemes[mode];
      const selected = target.closest(".theme-picker")?.querySelector<HTMLElement>('.theme-options:not([hidden]) [aria-pressed="true"]');
      const base = findTheme(selected?.dataset.themeId);
      const draft = custom ? structuredClone(custom) : {
        base: base?.mode === mode ? base.id : mode === "light" ? LIGHT_THEME_ID : DEFAULT_THEME_ID,
        colors: {},
      };
      state.customThemeEditor = { mode, draft };
      renderSettingsDialog(true);
      root.querySelector<HTMLElement>("[data-theme-editor-heading]")?.focus({ preventScroll: true });
      break;
    }
    case "cancel-custom-theme": closeCustomThemeEditor(); break;
    case "theme": await toggleColorTheme(); break;
    case "browse-interface-fonts": await toggleInstalledFonts(target); break;
    case "choose-interface-font": {
      const browse = target.closest(".settings-row")?.querySelector<HTMLElement>('[data-action="browse-interface-fonts"]');
      if (browse) void toggleInstalledFonts(browse);
      if (target.dataset.interfaceFont) await saveInterfaceFont(target.dataset.interfaceFont);
      break;
    }
    case "interface-scale-decrease": await stepInterfaceScale(-1); break;
    case "interface-scale-increase": await stepInterfaceScale(1); break;
    case "interface-scale-reset": await setInterfaceScale(DEFAULT_INTERFACE_SCALE); break;
    case "open-local": await selectLocalWorkspace(); break;
    case "dock-files":
      if (state.activeView === "files" && dockShown()) await showFullWorkspaceView("terminal");
      else await dockFiles();
      break;
    case "toggle-dock": await toggleTerminalDock(); break;
    case "dock-position": toggleDockPosition(); break;
    case "open-config": await invoke("open_config_file").catch(setError); break;
    case "check-updates":
      state.modal = "updates";
      render();
      await checkForUpdates();
      break;
    case "install-update": await updates.install(); break;
    case "restart-update":
      if (await confirm("Restarting ends the programs running in your terminals.", { title: "Restart Ternway?" })) await updates.restartNow();
      break;
    case "open-releases": await openUrl(RELEASES_URL).catch(setError); break;
    case "config-inherit": if (target.dataset.configReset) inheritConfigField(target.dataset.configReset); break;
    case "config-profile-create": await createConfigProfile(); break;
    case "config-profile-delete": await deleteConfigProfile(); break;
    case "config-section": selectConfigSection(target.dataset.configSection); break;
    case "import-ghostty-config": await importGhosttyConfig(); break;
    case "config-discard": await discardConfigChanges(); break;
    case "reload-config": await loadTerminalConfig(true); render(); break;
    case "new-terminal": await openNewTerminal(); break;
    case "reconnect-terminal": await reconnectTerminal(); break;
    case "clear-terminal": clearActiveTerminal(); break;
    case "new-folder": state.modal = "folder"; render(); break;
    case "upload-file": await uploadLocal(); break;
    case "upload-folder": await uploadLocalFolder(); break;
    case "file-back": await navigateFiles(-1); break;
    case "file-forward": await navigateFiles(1); break;
    case "choose-local-folder": await chooseLocalFolder(); break;
    case "go-to-local-directory": await goToLocalDirectory(); break;
    case "local-folder": if (target.dataset.path) await loadLocalFiles(target.dataset.path); break;
    case "local-back": await loadLocalFiles(-1); break;
    case "local-forward": await loadLocalFiles(1); break;
    case "refresh-local-files": await loadLocalFiles(); break;
    case "more-local-files": await loadLocalFiles(undefined, true); break;
    case "upload-selection": await transferFileSelection("upload"); break;
    case "download-selection": await transferFileSelection("download"); break;
    case "preview-folder-sync": await previewFolderSync(target.dataset.syncDirection === "pull" ? "pull" : "push"); break;
    case "apply-folder-sync": await applyFolderSync(); break;
    case "go-to-directory": await goToDirectory(); break;
    case "bookmark-directory": await bookmarkCurrentDirectory(); break;
    case "remove-directory-bookmark": await removeDirectoryBookmark(); break;
    case "open-directory-vscode": await openDirectoryInVsCode(); break;
    case "download-current": await downloadRemote(state.remotePath); break;
    case "load-log-viewer": { const viewer = logViewerForScope(target.dataset.logScope); if (viewer) await loadLogViewer(viewer, target.dataset.logScope === "container" ? "container" : "workspace"); break; }
    case "copy-log-viewer": { const viewer = logViewerForScope(target.dataset.logScope); if (viewer) await copyText(viewer.text); break; }
    case "clear-log-viewer": { const viewer = logViewerForScope(target.dataset.logScope); if (viewer) { viewer.text = ""; updateLogViewerDom(viewer, target.dataset.logScope === "container" ? "container" : "workspace"); } break; }
    case "docker-pull": await pullDockerImage(); break;
    case "docker-create": state.modal = "docker"; render(); break;
    case "docker-create-volume": await createDockerResource("volume-create", "volume"); break;
    case "docker-create-network": await createDockerResource("network-create", "network"); break;
    case "new-cron": state.editingCron = null; state.modal = "cron"; render(); break;
    case "search-packages": await loadActiveView(true); break;
    case "new-user": state.modal = "user"; render(); break;
    case "new-group": await createGroup(); break;
    case "copy-package-details": await copyText(state.packageDetailsText); break;
    case "copy-inspect": await copyText(state.inspectText); break;
    case "add-authorized-key": await addAuthorizedKey(); break;
    case "run-file-script": await openFileScript(target.dataset.scriptPath); break;
    case "new-command": state.editingCommand = null; state.modal = "command"; render(); break;
    case "new-tunnel": state.editingTunnel = null; state.modal = "tunnel"; render(); break;
    case "service-shortcuts": {
      const serverId = target.dataset.shortcutServerId ?? state.activeServerId;
      if (serverId) showServiceShortcuts(serverId);
      break;
    }
    case "new-service-shortcut": newServiceShortcut(target.dataset.shortcutAddress, target.dataset.shortcutName); break;
    case "cancel-service-shortcut": backToServiceShortcuts(); break;
    case "edit-service-shortcut": editServiceShortcut(target.dataset.shortcutId ?? ""); break;
    case "open-service-shortcut": await runServiceShortcut("open", target.dataset.shortcutId ?? ""); break;
    case "stop-service-shortcut": await runServiceShortcut("stop", target.dataset.shortcutId ?? ""); break;
    case "delete-service-shortcut": await runServiceShortcut("delete", target.dataset.shortcutId ?? ""); break;
    case "show-help": await message("The Local tab is a shell on this machine. Open a saved host from Connections for an SSH shell. Files, Overview, Logs and Tools are in the host’s workspace.", { title: "How Ternway works" }); break;
  }
}

export function handleInput(event: Event): void {
  const input = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (input.dataset.themeColor) { updateCustomThemeColor(input); return; }
  const form = input.closest<HTMLFormElement>('form[data-form="server"]');
  if (form && (input.name === "groupName" || input.closest("[data-inherit-row]"))) {
    syncFolderInheritance(form, input as HTMLInputElement);
  }
  preserveServiceShortcutDraft(input);
  const tailscaleForm = input.closest<HTMLFormElement>('form[data-form="tailscale-import"]');
  if (tailscaleForm && input.name === "query") {
    tailscaleImport.update(tailscaleForm);
    return;
  }
  if (updateConfigField(input)) return;
  if (!input.dataset.field) return;
  if (input.dataset.field === "installed-font-search") {
    updateInstalledFontList(input as HTMLInputElement);
    return;
  }
  if (input.dataset.field === "import-search" || input.dataset.field === "import-path") {
    sshImport.change(input.closest<HTMLFormElement>("form")!, input as HTMLInputElement);
    return;
  }
  if (input.dataset.field === "server-search") {
    state.serverQuery = input.value;
    if (root.querySelector(".server-list")) renderConnectionSidebar();
    else render();
  } else if (input.dataset.field === "hosts-search") {
    closeLibraryHostActions();
    state.hostsView.query = input.value;
    updateHostsResults();
  } else if (input.dataset.field === "snippet-search") {
    filterSnippets(input.value);
  } else if (input.dataset.field === "service-search") {
    const query = input.value.toLowerCase();
    root.querySelectorAll<HTMLElement>("[data-service-row]").forEach((row) => { row.hidden = !row.dataset.serviceRow!.toLowerCase().includes(query); });
  } else if (input.dataset.field === "file-search") {
    state.remoteFileSearch = input.value;
    const panel = input.closest(".file-table-panel");
    if (panel) filterFileRows(panel, input.value);
  } else if (input.dataset.field === "local-file-search") {
    filterLocalFiles(input.value);
  } else if (input.dataset.field === "editor-content") {
    updateEditorDraft(input as HTMLTextAreaElement);
  } else if (input.dataset.field === "log-service") {
    const viewer = logViewerForScope(input.dataset.logScope);
    if (viewer) { viewer.target.service = input.value || undefined; updateLogTargetLabel(viewer); }
  } else if (input.dataset.field === "log-file-path") {
    state.logsViewer.target.filePath = input.value;
    updateLogTargetLabel(state.logsViewer);
  } else if (input.dataset.field === "log-query") {
    const viewer = logViewerForScope(input.dataset.logScope);
    if (viewer) { viewer.query = input.value; updateLogViewerDom(viewer, input.dataset.logScope === "container" ? "container" : "workspace"); }
  } else if (input.dataset.field === "package-query") {
    state.packageQuery = input.value;
  }
}

function updateCustomThemeColor(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): void {
  const editor = state.customThemeEditor;
  const form = input.closest("form");
  const preview = form?.querySelector<HTMLElement>("[data-theme-preview]");
  if (!editor || editor.saving || !preview || !HEX_COLOR.test(input.value)) return;
  const color = input.dataset.themeColor as CustomThemeColor;
  editor.draft.colors[color] = input.value.toLowerCase();
  const preset = customThemePreset(editor.mode, editor.draft);
  const linked = color === "canvas" ? "background" : color === "ink" ? "foreground" : undefined;
  if (linked && !editor.draft.colors[linked]) {
    const field = form?.querySelector<HTMLInputElement>(`[data-theme-color="${linked}"]`);
    const value = preset.terminal[linked];
    if (field && value) field.value = value;
  }
  previewTheme(preview, preset);
}

function resetCustomThemeBase(select: HTMLSelectElement): void {
  const editor = state.customThemeEditor;
  const form = select.closest("form");
  if (!editor || editor.saving || !form || findTheme(select.value)?.mode !== editor.mode) return;
  editor.draft = { base: select.value, colors: {} };
  const colors = customThemeColors(editor.draft);
  for (const input of form.querySelectorAll<HTMLInputElement>("[data-theme-color]")) {
    input.value = colors[input.dataset.themeColor as CustomThemeColor];
  }
  previewTheme(form.querySelector<HTMLElement>("[data-theme-preview]")!, customThemePreset(editor.mode, editor.draft));
}

function closeCustomThemeEditor(savedId?: string): void {
  state.customThemeEditor = undefined;
  renderSettingsDialog(true);
  const target = savedId ? `[data-theme-id="${savedId}"]` : '[data-action="edit-custom-theme"]';
  root.querySelector<HTMLButtonElement>(target)?.focus();
}

async function saveInterfaceFont(id: string): Promise<void> {
  try { await setInterfaceFont(id); }
  catch (error) { showToast(`Could not save the interface font: ${errorText(error)}`, "info"); }
}

export function handleChange(event: Event): void {
  const fileInput = event.target as HTMLInputElement;
  const selectedHost = fileInput.dataset.selectLibraryHost;
  if (selectedHost && state.hostsView.selectedHosts) {
    const selected = state.hostsView.selectedHosts.filter(id => id !== selectedHost);
    state.hostsView.selectedHosts = fileInput.checked && selected.length < 4 ? [...selected, selectedHost] : selected;
    updateHostsResults();
    [...root.querySelectorAll<HTMLInputElement>("[data-select-library-host]")].find(input => input.dataset.selectLibraryHost === selectedHost)?.focus();
    return;
  }
  if (fileInput.dataset.fileSelection !== undefined && fileInput.dataset.fileSide) {
    changeFileSelection(fileInput.dataset.fileSide, fileInput.dataset.fileSelection, fileInput.checked);
    return;
  }
  if (fileInput.dataset.field === "local-show-hidden") {
    void showHiddenLocalFiles(fileInput.checked);
    return;
  }
  const input = event.target as HTMLInputElement | HTMLSelectElement;
  if (input instanceof HTMLSelectElement && input.form?.dataset.form === "desktop-screen") { updateDesktopScreenForm(input); return; }
  if (input.dataset.themeColor) { updateCustomThemeColor(input); return; }
  if (input.hasAttribute("data-theme-base")) { resetCustomThemeBase(input as HTMLSelectElement); return; }
  if (input.name === "inheritAppearance") {
    const appearance = input.closest('form[data-form="folder-defaults"]')?.querySelector<HTMLElement>("[data-folder-appearance]");
    if (appearance) appearance.hidden = (input as HTMLInputElement).checked;
  }
  if (input.dataset.infrastructureChoice && input.dataset.resourceHost) {
    const panel = input.closest("[data-host-resources]");
    const context = panel?.querySelector<HTMLSelectElement>('[data-infrastructure-choice="context"]')?.value;
    const namespace = input.dataset.infrastructureChoice === "namespace" ? input.value : undefined;
    void discoverInfrastructure(input.dataset.resourceHost, "kubernetes", { context, namespace });
    return;
  }
  preserveServiceShortcutDraft(input);
  const scriptForm = input.closest<HTMLFormElement>('form[data-form="script-run"]');
  if (scriptForm && state.scriptRun) { updateScriptRunForm(scriptForm, state.scriptRun); return; }
  const tailscaleForm = input.closest<HTMLFormElement>('form[data-form="tailscale-import"]');
  if (tailscaleForm) {
    tailscaleImport.update(tailscaleForm);
    return;
  }
  if (updateConfigField(input)) return;
  if (input.dataset.field === "interface-font") {
    void saveInterfaceFont(input.value);
    return;
  }
  if (input.dataset.appearanceField) {
    void setAppearancePreference(input.dataset.appearanceField as AppearanceField, input.value).catch(error => showToast(`Could not save the appearance setting: ${errorText(error)}`, "info"));
    return;
  }
  if (input.dataset.field === "config-profile") { void selectConfigProfile(input.value); return; }
  if (input.dataset.field === "cron-preset") {
    const schedule = input.closest<HTMLFormElement>("form")?.elements.namedItem("schedule") as HTMLInputElement | null;
    if (schedule && input.value) schedule.value = input.value;
    return;
  }
  if (input.dataset.field === "package-upgrades") {
    state.packageUpgradesOnly = (input as HTMLInputElement).checked;
    void loadActiveView(true);
    return;
  }
  if (input.closest('form[data-form="ssh-import"]')) {
    sshImport.change(input.closest<HTMLFormElement>("form")!, input);
    return;
  }
  if (input.name === "authMethod" || input.name === "passwordProvider") {
    const form = input.closest<HTMLFormElement>('form[data-form="server"]');
    if (form) {
      if (input.name === "authMethod") renderAuthFieldsForForm(form);
      else syncPasswordSource(form);
    }
    return;
  }
  if (input.dataset.field === "show-hidden") { state.showHidden = (input as HTMLInputElement).checked; state.remoteFiles = []; state.filesHaveMore = false; void loadActiveView(true); }
  const logViewer = logViewerForScope(input.dataset.logScope);
  const logScope = input.dataset.logScope === "container" ? "container" : "workspace";
  if (input.dataset.field === "log-follow" && logViewer) { logViewer.following = (input as HTMLInputElement).checked; void setLogFollowing(logViewer, logScope); }
  if (input.dataset.field === "log-container" && logViewer) { logViewer.target.container = input.value || undefined; updateLogTargetLabel(logViewer); }
  if (input.dataset.field === "log-file-container" && logViewer) { logViewer.target.container = input.value || undefined; updateLogTargetLabel(logViewer); }
  if (input.dataset.field === "log-lines" && logViewer) { logViewer.lines = Number(input.value) || 100; }
  if (input.dataset.field === "log-since" && logViewer) { logViewer.since = input.value; }
  if (input.dataset.field === "log-severity" && logViewer) { logViewer.severity = input.value as LogViewerState["severity"]; updateLogViewerDom(logViewer, logScope); }
  if (logViewer && ["log-service", "log-container", "log-file-container", "log-file-path"].includes(input.dataset.field ?? "")) {
    const targetReady = logViewer.target.source === "system"
      || logViewer.target.source === "compose"
      || (logViewer.target.source === "container" && Boolean(logViewer.target.container))
      || (logViewer.target.source === "file" && Boolean(logViewer.target.filePath));
    if (targetReady) {
      logViewer.text = "";
      void loadLogViewer(logViewer, logScope);
    }
  }
}

export async function handleSubmit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  const kind = form.dataset.form;
  if (kind === "quick-connect-hosts") await quickConnect(String(new FormData(form).get("destination") ?? ""));
  else if (kind === "monitor-thresholds") saveMonitorThresholds(form);
  else if (kind === "snippet") await saveSnippet(form);
  else if (kind === "snippet-run") await runSnippet(form, (event.submitter as HTMLButtonElement | null)?.value ?? "run");
  else if (kind === "config-settings") await saveConfigForm(form);
  else if (kind === "custom-theme") {
    const editor = state.customThemeEditor;
    if (!editor || editor.saving) return;
    editor.saving = true;
    const fields = form.querySelector<HTMLFieldSetElement>("[data-theme-editor-fields]")!;
    const save = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    fields.disabled = save.disabled = true;
    try {
      await saveCustomTheme(editor.mode, editor.draft);
      if (state.customThemeEditor === editor && state.modal === "security") closeCustomThemeEditor(CUSTOM_THEME_IDS[editor.mode]);
    } catch (error) {
      editor.saving = false;
      if (state.customThemeEditor === editor) {
        const current = root.querySelector<HTMLFormElement>('form[data-form="custom-theme"]');
        if (current) {
          current.querySelector<HTMLFieldSetElement>("[data-theme-editor-fields]")!.disabled = false;
          current.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled = false;
        }
      }
      showToast(`Could not save the custom theme: ${errorText(error)}`, "info");
    }
  }
  else if (kind === "ssh-import") await sshImport.submit(form);
  else if (kind === "tailscale-import") await tailscaleImport.submit(form);
  else if (kind === "bulk-connections") { try { await applyBulkConnections(form); } catch (error) { setError(error); } }
  else if (kind === "identity") {
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    try {
      await invoke("create_identity", { name: String(data.get("name") ?? ""), username: String(data.get("username") ?? ""), reference: String(data.get("reference") ?? "").trim() });
      await refreshSnapshot(false); render();
    } catch (error) {
      const notice = form.querySelector<HTMLElement>("[data-identity-error]");
      if (notice) { notice.hidden = false; notice.textContent = errorText(error); }
    }
  }
  else if (kind === "ssh-password") {
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    finishSshPasswordPrompt({ password: String(data.get("password") ?? ""), remember: data.get("remember") === "on" });
  }
  else if (kind === "master-password") await submitMasterPasswordForm(form);
  else if (kind === "change-password") await changeMasterPasswordForm(form);
  else if (kind === "reset-credentials") await resetCredentialsForm(form);
  else if (kind === "server") await saveServerForm(form, false);
  else if (kind === "ftps") await connectFtps(form);
  else if (kind === "desktop-screen") await connectDesktopScreen(form);
  else if (kind === "folder-defaults") await saveFolderDefaults(form);
  else if (kind === "editor") await saveEditorForm();
  else if (kind === "folder") await createFolder(form);
  else if (kind === "docker") await createDocker(form);
  else if (kind === "input-prompt") finishTextInput(String(new FormData(form).get("value") ?? ""));
  else if (kind === "compose-scale") await submitComposeScaleForm(form);
  else if (kind === "cron") await saveCronForm(form);
  else if (kind === "user") await createUserForm(form);
  else if (kind === "user-password") await resetUserPasswordForm(form);
  else if (kind === "firewall") await submitFirewallForm(form, event.submitter as HTMLButtonElement | null);
  else if (kind === "command") await saveCommandForm(form);
  else if (kind === "script-run") await submitScriptRunForm(form);
  else if (kind === "tunnel") await saveTunnelForm(form);
  else if (kind === "preview-git-library") await reviewGitLibrary(form);
  else if (kind === "apply-git-library") await applyGitLibrary(form);
  else if (kind === "service-shortcut") await saveServiceShortcutForm(form);
  else if (kind === "workspace-tab-rename") saveWorkspaceTabRenameForm(form);
}

export function handleKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s"
    && (event.target as HTMLElement).matches('[data-field="editor-content"]')) {
    event.preventDefault();
    event.stopPropagation();
    void saveEditorForm();
    return;
  }
  const themeTab = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-theme-picker-mode], [data-appearance-page]");
  if (themeTab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    const tabs = [...themeTab.parentElement!.querySelectorAll<HTMLButtonElement>("[role=tab]")];
    const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : tabs.find(tab => tab !== themeTab);
    event.preventDefault();
    event.stopPropagation();
    next?.click();
    return;
  }
  const settingsTab = (event.target as HTMLElement).closest<HTMLElement>("[data-settings-page]");
  if (settingsTab && isSettingsPage(settingsTab.dataset.settingsPage)) {
    const next = settingsPageForKey(settingsTab.dataset.settingsPage, event.key);
    if (next) { event.preventDefault(); event.stopPropagation(); settingsTab.dataset.settingsPage = next; void runAction("settings-page", settingsTab); return; }
  }

  if (composingText(event)) return;
  if (event.key === "Escape" && !state.modal && root.querySelector(".hosts-inspector")) {
    event.preventDefault();
    event.stopPropagation();
    root.querySelector<HTMLButtonElement>('[data-action="close-library-host"]')?.click();
    return;
  }
  if (moveInstalledFontFocus(event)) return;
  if (event.key === "Escape" && state.folderMenuPath !== null && !state.modal) {
    const path = state.folderMenuPath; state.folderMenuPath = null;
    event.preventDefault(); renderConnectionSidebar();
    root.querySelector<HTMLElement>(`[data-action="folder-actions"][data-folder="${CSS.escape(path)}"]`)?.focus();
    return;
  }
  const customPicker = (event.target as HTMLElement).closest<HTMLElement>(".custom-select");
  if (customPicker) {
    const trigger = customPicker.querySelector<HTMLButtonElement>(".custom-select-trigger");
    const options = [...customPicker.querySelectorAll<HTMLButtonElement>(".custom-select-option:not(:disabled)")];
    const currentIndex = options.indexOf(event.target as HTMLButtonElement);
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && event.target === trigger) {
      event.preventDefault();
      trigger?.click();
      return;
    }
    if (currentIndex >= 0 && (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      options[nextIndex]?.focus();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // Consume the picker dismissal before the window handler closes the form.
      event.stopPropagation();
      closeCustomSelects(root);
      trigger?.focus();
      return;
    }
  }
  if (event.key !== "Enter" && event.key !== " ") return;
  const target = event.target as HTMLElement;
  if (!target.matches(".server-item[data-server-id]")) return;
  event.preventDefault();
  void selectServer(target.dataset.serverId!);
}

export const workspaceTabDrag = createWorkspaceTabDragController(
  root,
  () => state.openServerTabs,
  (tabs) => { state.openServerTabs = tabs; },
);
