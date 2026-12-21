import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { icon } from "../icons";
import type { Page, RemoteFile } from "../types";
import { DirectoryHistory } from "./directory-history";
import { errorText, OperationCancelledError } from "./command-client";
import { filterFileTable } from "./file-row-filter";
import { escapeHtml, formatBytes, formatDate } from "./format";
import { requestTextInput } from "./modals";
import { render } from "./render";
import { enqueueTransfer, refreshTransferQueue, runQueue } from "./transfer-queue";
import { FILE_PAGE_SIZE, root, state } from "./state";
import { showToast } from "./toasts";
import { cancelCurrentOperation, invokeCommand, setError } from "./session";

interface LocalPane {
  path?: string;
  history?: DirectoryHistory;
  files: RemoteFile[];
  selected: Set<string>;
  remoteSelected: Set<string>;
  remotePath?: string;
  query: string;
  hasMore: boolean;
  showHidden: boolean;
  request: number;
  loading: boolean;
  error?: string;
}

const panes = new Map<string, LocalPane>();

interface FolderSyncPlan {
  source: string;
  destination: string;
  unchanged: number;
  skipped: number;
  remoteOnly: string[];
  direction: "push" | "pull";
  entries: { relative: string; guard: { localHash?: string; remoteHash?: string } }[];
}

let syncPlan: FolderSyncPlan | null = null;
let committingSync = false;
let previewingSync = false;
let syncReviewVersion = 0;

function active(): LocalPane | undefined {
  const id = state.activeWorkspaceTabId;
  if (!id) return;
  let pane = panes.get(id);
  if (!pane) {
    pane = { files: [], selected: new Set(), remoteSelected: new Set(), query: "", hasMore: false, showHidden: false, request: 0, loading: false };
    panes.set(id, pane);
  }
  if (state.remotePath !== pane.remotePath) {
    pane.remotePath = state.remotePath;
    pane.remoteSelected.clear();
  }
  return pane;
}

export function forgetFilePanes(id: string): void { panes.delete(id); }

export async function loadLocalFiles(destination?: string | -1 | 1, append = false): Promise<void> {
  const pane = active();
  if (!pane) return;
  const path = typeof destination === "number" ? pane.history?.target(destination) : destination ?? pane.path;
  if (typeof destination === "number" && !path) return;
  const request = ++pane.request;
  const id = state.activeWorkspaceTabId;
  const visible = () => state.activeWorkspaceTabId === id && state.activeView === "files";
  pane.loading = true;
  pane.error = undefined;
  if (visible()) updateLocalFilePane();
  try {
    const result = await invoke<{ path: string; entries: Page<RemoteFile> }>("list_local_files", {
      path, showHidden: pane.showHidden, offset: append ? pane.files.length : 0, limit: FILE_PAGE_SIZE,
    });
    if (pane.request !== request) return;
    const moved = pane.path !== result.path;
    pane.path = result.path;
    if (!pane.history) pane.history = new DirectoryHistory(result.path);
    else if (typeof destination === "number") pane.history.step(destination);
    else pane.history.record(result.path);
    if (moved) { pane.query = ""; pane.selected.clear(); }
    if (append) {
      const loaded = new Set(pane.files.map(file => file.path));
      pane.files = [...pane.files, ...result.entries.items.filter(file => !loaded.has(file.path))];
    } else {
      pane.files = result.entries.items;
      const visiblePaths = new Set(pane.files.map(file => file.path));
      for (const selected of pane.selected) if (!visiblePaths.has(selected)) pane.selected.delete(selected);
    }
    pane.hasMore = result.entries.hasMore;
  } catch (error) {
    if (pane.request === request) pane.error = errorText(error);
  } finally {
    if (pane.request === request) {
      pane.loading = false;
      if (visible()) updateLocalFilePane();
    }
  }
}

export function ensureLocalFiles(): Promise<void> | undefined {
  const pane = active();
  if (pane && !pane.path && !pane.loading && !pane.error) return loadLocalFiles();
}

export async function chooseLocalFolder(): Promise<void> {
  const workspaceId = state.activeWorkspaceTabId;
  try {
    const path = await open({ directory: true, multiple: false, defaultPath: active()?.path });
    if (typeof path === "string" && state.activeWorkspaceTabId === workspaceId && state.activeView === "files") await loadLocalFiles(path);
  } catch (error) { showToast(errorText(error), "info"); }
}

export async function goToLocalDirectory(): Promise<void> {
  const workspaceId = state.activeWorkspaceTabId;
  const path = await requestTextInput({
    title: "Go to local folder", label: "Absolute local path", defaultValue: active()?.path ?? "",
  }, true);
  if (path && state.activeWorkspaceTabId === workspaceId && state.activeView === "files") await loadLocalFiles(path);
}

function localRows(pane: LocalPane): string {
  const query = pane.query.trim().toLowerCase();
  let visible = 0;
  const rows = pane.files.map(file => {
    const directory = file.kind === "directory";
    const label = escapeHtml(file.name);
    const searchName = file.name.toLowerCase();
    const matches = searchName.includes(query);
    if (matches) visible++;
    const path = escapeHtml(file.path);
    return `<tr data-local-file-row="${escapeHtml(searchName)}"${matches ? "" : " hidden"}${file.kind === "symlink" ? "" : ` draggable="true" data-file-drag="local" data-file-drag-path="${path}"`}><td>${selectionCheckbox("local", file, pane.selected.has(file.path))}</td>
      <td>${directory ? `<button type="button" class="file-name-button directory" data-action="local-folder" data-path="${path}">${icon("folder")}<strong>${label}</strong></button>` : `<span class="local-file-name">${icon("file")}<strong>${label}</strong></span>`}</td>
      <td class="table-number muted-text">${directory ? "—" : formatBytes(file.sizeBytes)}</td><td class="muted-text">${formatDate(file.modifiedAt)}</td></tr>`;
  }).join("");
  return `${rows}<tr data-local-file-empty${visible ? " hidden" : ""}><td colspan="4" class="empty-table">${localEmptyMessage(pane, query)}</td></tr>`;
}

function localEmptyMessage(pane: LocalPane, query: string): string {
  return pane.loading ? "Loading…" : query ? "No matching files." : pane.path ? "This folder is empty." : "Choose a local folder.";
}

function selectionCheckbox(side: "local" | "remote", file: RemoteFile, checked: boolean): string {
  if (file.kind === "symlink") return "";
  return `<input type="checkbox" class="file-selection" data-file-side="${side}" data-file-selection="${escapeHtml(file.path)}" aria-label="Select ${escapeHtml(file.name)}" ${checked ? "checked" : ""}/>`;
}

export function remoteFileSelection(file: RemoteFile): string {
  return selectionCheckbox("remote", file, active()?.remoteSelected.has(file.path) ?? false);
}

function upPath(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

function localPathControls(pane: LocalPane): string {
  const crumbs = (pane.path ?? "").split("/").filter(Boolean);
  return `<div class="file-path-controls">
    <button type="button" class="icon-button" data-action="local-back" aria-label="Back one local directory" title="Back"${pane.history?.target(-1) ? "" : " disabled"}>${icon("back")}</button>
    <button type="button" class="icon-button" data-action="local-forward" aria-label="Forward one local directory" title="Forward"${pane.history?.target(1) ? "" : " disabled"}>${icon("chevron")}</button>
    <nav class="breadcrumbs" aria-label="Local path">${pane.path ? ["root", ...crumbs].map((name, index) => {
      const label = escapeHtml(name);
      return index === crumbs.length ? `<span aria-current="location">${label}</span>`
        : `<button type="button" data-action="local-folder" data-path="/${escapeHtml(crumbs.slice(0, index).join("/"))}">${label}</button>${icon("chevron")}`;
    }).join("") : ""}</nav>
    <button type="button" class="icon-button" data-action="go-to-local-directory" aria-label="Go to local folder" title="Go to local folder">${icon("edit")}</button>
    <button type="button" class="icon-button file-parent" data-action="local-folder" data-path="${escapeHtml(upPath(pane.path ?? "/"))}" aria-label="Parent local directory" title="Parent folder"${!pane.path || pane.path === "/" ? " disabled" : ""}>${icon("down")}</button>
  </div>`;
}

export function renderLocalFiles(): string {
  const pane = active();
  if (!pane) return "";
  return `<section class="files-side local-files" data-local-files aria-label="Local files">
    <div class="file-pane-heading"><h2>Local</h2><button class="button button-quiet" type="button" data-action="choose-local-folder">${icon("folder")} Choose folder</button></div>
    ${localPathControls(pane)}
    <div class="panel table-panel local-files-table">
      <div class="file-table-search"><span>${icon("search")}</span><input data-field="local-file-search" aria-label="Filter local files" type="search" value="${escapeHtml(pane.query)}" placeholder="Filter local files…"/>
        <label class="toggle-control"><input type="checkbox" data-field="local-show-hidden" ${pane.showHidden ? "checked" : ""}/><span></span>Show hidden</label>
        <button class="icon-button" type="button" data-action="refresh-local-files" aria-label="Refresh local files" title="Refresh local files">${icon("refresh")}</button></div>
      ${pane.error ? `<p class="local-files-error" role="alert">${escapeHtml(pane.error)}</p>` : ""}
      <div class="table-scroll local-files-scroll" tabindex="0" role="region" aria-label="Local files"><table><thead><tr><th aria-label="Selection"></th><th>Name</th><th>Size</th><th>Modified</th></tr></thead><tbody data-local-file-rows>${localRows(pane)}</tbody></table></div>
      ${pane.hasMore ? `<div class="collection-footer"><button type="button" class="button button-quiet" data-action="more-local-files"${pane.loading ? " disabled" : ""}>Load more</button></div>` : ""}
    </div>
  </section>`;
}

function updateLocalFilePane(): void {
  const panel = root.querySelector("[data-local-files]");
  if (!panel) return;
  const focused = document.activeElement as HTMLElement | null;
  const action = focused && panel.contains(focused) ? focused.dataset.action : undefined;
  const searchFocused = focused && panel.contains(focused) && focused.dataset.field === "local-file-search";
  const template = document.createElement("template");
  template.innerHTML = renderLocalFiles();
  panel.replaceWith(template.content);
  if (action) root.querySelector<HTMLElement>(`[data-local-files] [data-action="${CSS.escape(action)}"]:not(:disabled)`)?.focus({ preventScroll: true });
  if (searchFocused) root.querySelector<HTMLElement>('[data-field="local-file-search"]')?.focus({ preventScroll: true });
  updateFileSelectionActions();
}

export function filterLocalFiles(query: string): void {
  const pane = active();
  if (!pane) return;
  pane.query = query;
  const empty = root.querySelector<HTMLTableRowElement>("[data-local-file-empty]");
  if (!empty) return;
  const normalized = query.trim().toLowerCase();
  filterFileTable(empty, "data-local-file-row", normalized);
  const message = localEmptyMessage(pane, normalized);
  if (empty.cells[0].textContent !== message) empty.cells[0].textContent = message;
}

export async function showHiddenLocalFiles(visible: boolean): Promise<void> {
  const pane = active();
  if (!pane) return;
  pane.showHidden = visible;
  await loadLocalFiles();
}

export function changeFileSelection(side: string, path: string, checked: boolean): void {
  const pane = active();
  if (!pane || (side !== "local" && side !== "remote")) return;
  const selection = side === "local" ? pane.selected : pane.remoteSelected;
  if (checked) selection.add(path);
  else selection.delete(path);
  updateFileSelectionActions();
}

export function renderFileSelectionActions(): string {
  const pane = active();
  const upload = pane?.selected.size ?? 0;
  const download = pane?.remoteSelected.size ?? 0;
  return `<div class="file-selection-actions" aria-label="Copy selected files between panes">
    <button class="button button-quiet" type="button" data-action="upload-selection"${upload ? "" : " disabled"}>${icon("upload")} <span>Upload selected${upload ? ` (${upload})` : ""}</span></button>
    <button class="button button-quiet" type="button" data-action="download-selection"${download && pane?.path ? "" : " disabled"}>${icon("download")} <span>Download selected${download ? ` (${download})` : ""}</span></button>
    <button class="button button-quiet" type="button" data-action="preview-folder-sync"${pane?.path ? "" : " disabled"}>${icon("refresh")} Sync folder</button>
  </div>`;
}

export async function previewFolderSync(direction: FolderSyncPlan["direction"] = "push"): Promise<void> {
  const source = active()?.path;
  const { activeServerId: serverId, activeWorkspaceTabId: workspaceId, remotePath: destination, navigationVersion } = state;
  if (!source || !serverId || previewingSync || committingSync) return;
  const version = ++syncReviewVersion;
  previewingSync = true;
  try {
    const plan = await invokeCommand<FolderSyncPlan>("preview_folder_sync", { source, destination, serverId, direction });
    if (version !== syncReviewVersion || (state.modal !== null && state.modal !== "folder-sync")
      || state.activeWorkspaceTabId !== workspaceId || state.navigationVersion !== navigationVersion
      || state.remotePath !== destination || active()?.path !== source) return;
    syncPlan = plan;
    state.modal = "folder-sync";
  } catch (error) {
    if (version === syncReviewVersion && !(error instanceof OperationCancelledError)) setError(error);
  } finally {
    if (version === syncReviewVersion) {
      previewingSync = false;
      if (state.modal === "folder-sync") render();
    }
  }
}

export function closeFolderSyncReview(): void {
  ++syncReviewVersion;
  previewingSync = false;
  syncPlan = null;
  if (state.activeOperation?.command === "preview_folder_sync") cancelCurrentOperation();
}

export function folderSyncReview(): string {
  if (!syncPlan) return "";
  const { entries, source, destination, unchanged, skipped, remoteOnly, direction } = syncPlan;
  const pull = direction === "pull";
  const replace = (entry: FolderSyncPlan["entries"][number]): boolean => Boolean(pull ? entry.guard.localHash : entry.guard.remoteHash);
  const replaced = entries.filter(replace).length;
  return `<div class="modal-body form-stack">
    <div class="folder-sync-paths"><code>${escapeHtml(pull ? destination : source)}</code>${icon("chevron")}<code>${escapeHtml(pull ? source : destination)}</code></div>
    <div class="row-actions"><button type="button" class="button button-quiet" data-action="preview-folder-sync" data-sync-direction="push" aria-pressed="${!pull}"${previewingSync || committingSync ? " disabled" : ""}>Local to remote</button>
      <button type="button" class="button button-quiet" data-action="preview-folder-sync" data-sync-direction="pull" aria-pressed="${pull}"${previewingSync || committingSync ? " disabled" : ""}>Remote to local</button></div>
    ${previewingSync ? '<p role="status">Comparing folders…</p>' : ""}
    <p>${entries.length - replaced} new · ${replaced} changed · ${unchanged} unchanged · ${remoteOnly.length} ${pull ? "local" : "remote"} only${skipped ? ` · ${skipped} skipped` : ""}</p>
    ${entries.length || remoteOnly.length ? `<div class="folder-sync-list" tabindex="0" role="region" aria-label="Folder sync preview">
      ${entries.map(entry => `<div><code>${escapeHtml(entry.relative)}</code><span>${replace(entry) ? "Replace" : pull ? "Download" : "Upload"}</span></div>`).join("")}
      ${remoteOnly.map(path => `<div><code>${escapeHtml(path)}</code><span>${pull ? "Keep locally" : "Keep on server"}</span></div>`).join("")}</div>` : ""}
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">${entries.length ? "Cancel" : "Close"}</button>
      <button type="button" class="button button-primary" data-action="apply-folder-sync"${previewingSync || committingSync || !entries.length ? " disabled" : ""}>${pull ? "Queue downloads" : "Queue uploads"}</button></div>
  </div>`;
}

export async function applyFolderSync(): Promise<void> {
  if (!syncPlan?.entries.length || previewingSync || committingSync || state.modal !== "folder-sync") return;
  const plan = syncPlan;
  committingSync = true;
  render();
  try {
    const count = await invoke<number>("enqueue_folder_sync", { plan });
    syncPlan = null;
    if (state.modal === "folder-sync") state.modal = null;
    render();
    showToast(`${count} sync ${plan.direction === "pull" ? "downloads" : "uploads"} queued.`);
    await refreshTransferQueue();
    void runQueue();
  } catch (error) { showToast(errorText(error), "info"); }
  finally {
    committingSync = false;
    if (state.modal === "folder-sync") render();
  }
}

export function updateFileSelectionActions(): void {
  const controls = root.querySelector(".file-selection-actions");
  if (controls) controls.outerHTML = renderFileSelectionActions();
}

export async function transferFileSelection(direction: "upload" | "download", draggedPath?: string): Promise<void> {
  const pane = active();
  const serverId = state.activeServerId;
  const workspaceId = state.activeWorkspaceTabId;
  if (!pane || !serverId || !pane.path) return;
  const selected = direction === "upload" ? pane.selected : pane.remoteSelected;
  const localFolder = pane.path.replace(/\/$/, "");
  const remoteFolder = state.remotePath.replace(/\/$/, "");
  const files = (direction === "upload" ? pane.files : state.remoteFiles).filter(file =>
    (draggedPath && !selected.has(draggedPath) ? file.path === draggedPath : selected.has(file.path))
    && file.kind !== "symlink" && !/[\/\x00]/.test(file.name) && file.name !== "." && file.name !== "..");
  try {
    for (const file of files) {
      const localPath = direction === "upload" ? file.path : file.kind === "directory" ? pane.path : `${localFolder}/${file.name}`;
      const remotePath = direction === "download" ? file.path : file.kind === "directory" ? `${remoteFolder}/${file.name}` : remoteFolder || "/";
      await enqueueTransfer(serverId, direction, localPath, remotePath);
      selected.delete(file.path);
    }
    if (files.length) showToast(`${files.length} ${files.length === 1 ? "transfer" : "transfers"} queued.`);
  } catch (error) { showToast(errorText(error), "info"); }
  if (state.activeWorkspaceTabId === workspaceId && state.activeView === "files") render();
}

export function installFilePaneDrag(): void {
  let drag: { side: string; path: string; workspace: string | null } | undefined;
  const clear = () => {
    drag = undefined;
    root.querySelector(".file-pane-drop-target")?.classList.remove("file-pane-drop-target");
  };
  const destination = (event: DragEvent) => drag && state.activeWorkspaceTabId === drag.workspace && state.activeView === "files"
    ? (event.target as HTMLElement).closest(drag.side === "local" ? ".remote-files" : ".local-files") : null;
  root.addEventListener("dragstart", event => {
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-file-drag-path]");
    if (!row?.dataset.fileDrag || !row.dataset.fileDragPath || !event.dataTransfer) return;
    drag = { side: row.dataset.fileDrag, path: row.dataset.fileDragPath, workspace: state.activeWorkspaceTabId };
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("application/x-ternway-file", "copy");
  });
  root.addEventListener("dragover", event => {
    const target = destination(event);
    if (!target || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    target.classList.add("file-pane-drop-target");
  });
  root.addEventListener("dragleave", event => {
    const target = destination(event);
    if (target && !target.contains(event.relatedTarget as Node | null)) target.classList.remove("file-pane-drop-target");
  });
  root.addEventListener("drop", event => {
    if (!drag || !destination(event)) return;
    event.preventDefault();
    const { side, path } = drag;
    clear();
    void transferFileSelection(side === "local" ? "upload" : "download", path);
  });
  root.addEventListener("dragend", clear);
}
