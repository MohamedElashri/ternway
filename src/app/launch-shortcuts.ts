import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { navigateFiles } from "./actions/remote";
import { launchSavedService } from "./actions/service-shortcuts";
import { errorText } from "./command-client";
import { hasInteractiveSession, platform, state } from "./state";
import { openNewTerminal, reconnectTerminal } from "./terminal";
import { showToast } from "./toasts";
import { openSavedWorkspace } from "./workspace-library";
import { selectServer, setView } from "./workspace";

type LaunchRequest = { libraryId: string; target: LaunchTarget };

type LaunchTarget =
  | { kind: "host"; serverId: string }
  | { kind: "directory"; serverId: string; path: string }
  | { kind: "workspace"; workspaceId: string }
  | { kind: "service"; serverId: string; shortcutId: string };

export async function saveLaunchShortcut(target: LaunchTarget, name: string): Promise<void> {
  const extension = platform === "macos" ? "command" : "desktop";
  try {
    const path = await save({
      title: "Save desktop shortcut",
      defaultPath: `${name.replace(/[^\p{L}\p{N} _.()-]/gu, "_").slice(0, 100)}.${extension}`,
      filters: [{ name: "Desktop shortcut", extensions: [extension] }],
    });
    if (!path) return;
    await invoke("create_launch_shortcut", { target, name, path });
    showToast("Desktop shortcut saved.");
  } catch (error) { showToast(errorText(error), "info"); }
}

async function openTarget(target: LaunchTarget): Promise<void> {
  if (target.kind === "workspace") {
    await openSavedWorkspace(target.workspaceId);
    return;
  }
  if (!state.snapshot.servers.some(server => server.id === target.serverId)) {
    throw new Error("The shortcut’s saved connection is no longer available.");
  }
  if (target.kind === "service") {
    await launchSavedService(target.serverId, target.shortcutId);
    return;
  }
  await selectServer(target.serverId);
  if (state.activeServerId !== target.serverId) return;
  if (target.kind === "directory") {
    await setView("files");
    if (state.activeServerId === target.serverId && state.activeView === "files") await navigateFiles(target.path);
  } else {
    await setView("terminal");
    if (state.activeServerId !== target.serverId || hasInteractiveSession(target.serverId)) return;
    if (state.activeTerminalTabId) await reconnectTerminal();
    else await openNewTerminal();
  }
}

let draining = false;
let requested = false;
let deferred = 0;

export async function openPendingShortcuts(): Promise<void> {
  if (draining) { requested = true; return; }
  if (state.modal || state.appDialogPrompt) {
    if (!deferred) deferred = window.setTimeout(() => { deferred = 0; void openPendingShortcuts(); }, 500);
    return;
  }
  draining = true;
  try {
    for (;;) {
      const requests = await invoke<LaunchRequest[]>("take_launch_shortcuts");
      if (!requests.length) return;
      for (const { libraryId, target } of requests) {
        try {
          if (libraryId !== state.librarySelection.activeId) throw new Error("This shortcut belongs to a different connection library. Switch libraries and open it again.");
          await openTarget(target);
        }
        catch (error) { showToast(errorText(error), "info"); }
      }
    }
  } catch (error) { showToast(errorText(error), "info"); }
  finally {
    draining = false;
    if (requested) { requested = false; void openPendingShortcuts(); }
  }
}
