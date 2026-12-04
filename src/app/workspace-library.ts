import { invoke } from "@tauri-apps/api/core";
import { render } from "./render";
import { root, state } from "./state";
import { confirm, requestTextInput } from "./modals";
import { snapshotSession } from "./terminal";
import { showToast } from "./toasts";
import { renderWorkspaceRows, type SavedWorkspace } from "./workspace-library-view";
import { renderHostsWorkspaces } from "./workspace-home";

let entries: SavedWorkspace[] = [];
let skipped: string[] = [];
let listRequest = 0;
export function savedWorkspaceEntries(): readonly SavedWorkspace[] { return entries; }

export async function refreshSavedWorkspaceEntries(): Promise<void> {
  const request = ++listRequest;
  const result = await invoke<{entries: SavedWorkspace[]; skipped: string[]}>("list_workspaces");
  if (request !== listRequest) return;
  entries = result.entries;
  skipped = result.skipped;
  updateSavedWorkspaceCards();
}

export function updateSavedWorkspaceCards(): void {
  const band = root.querySelector("[data-hosts-workspaces]");
  if (!band) return;
  const focused = document.activeElement;
  const button = focused instanceof HTMLButtonElement && band.contains(focused) ? focused : undefined;
  const scroll = band.querySelector(".hosts-workspace-grid")?.scrollLeft ?? 0;
  band.innerHTML = renderHostsWorkspaces(entries, state.snapshot.servers);
  const grid = band.querySelector(".hosts-workspace-grid");
  if (grid && scroll) grid.scrollLeft = scroll;
  if (button) {
    const buttons = [...band.querySelectorAll<HTMLButtonElement>("button")];
    (buttons.find(next => next.dataset.action === button.dataset.action && next.dataset.workspaceId === button.dataset.workspaceId) ?? buttons[0])?.focus({ preventScroll: true });
  }
}
export function workspaceLibraryContent(): string {
  return `<div class="modal-body workspace-library"><p class="workspace-restore-note">Layouts reopen idle. Start each session when you’re ready. Running programs are not restored.</p><div class="workspace-library-list">${renderWorkspaceRows(entries)}</div>${skipped.length ? `<p role="status">${skipped.length} damaged layout file(s) could not be read. The files have been kept.</p>` : ""}<div class="modal-actions"><button class="button button-quiet" data-action="new-workspace-window">New window</button><button class="button button-primary" data-action="save-workspace-layout">Save current layout</button></div></div>`;
}
export async function openWorkspaceLibrary(): Promise<void> {
  await refreshSavedWorkspaceEntries();
  state.modal = "workspaces"; render();
}
export async function saveWorkspaceLayout(): Promise<void> {
  const fromManager = state.modal === "workspaces";
  const layout = await snapshotSession();
  const name = await requestTextInput({ title: "Save workspace", label: "Workspace name", defaultValue: "", placeholder: "Project or task" }, !fromManager);
  if (name === null) {
    if (fromManager) await openWorkspaceLibrary();
    return;
  }
  await invoke("save_workspace", { id: null, name, layout });
  if (fromManager) await openWorkspaceLibrary();
  else await refreshSavedWorkspaceEntries();
  showToast("Workspace saved", "info");
}
export async function openSavedWorkspace(id: string): Promise<void> {
  await invoke("new_workspace_window", { layoutId: id });
}
export async function deleteSavedWorkspace(id: string): Promise<void> {
  const entry = entries.find(entry => entry.id === id); if (!entry) return;
  if (!await confirm(`Delete the saved layout “${entry.name}”? Open windows and connections stay available.`, { title: "Delete workspace", kind: "warning", confirmLabel: "Delete layout" })) return;
  await invoke("delete_workspace", { id }); await openWorkspaceLibrary();
}
