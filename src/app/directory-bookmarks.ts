import { invoke } from "@tauri-apps/api/core";
import { errorText } from "./command-client";
import { escapeHtml } from "./format";
import { requestTextInput } from "./modals";
import { render } from "./render";
import { state } from "./state";
import { showToast } from "./toasts";
import { workspaceMenu, workspaceMenuItem } from "./workspace-menu";

interface DirectoryBookmark { label: string; path: string }

const saved = new Map<string, DirectoryBookmark[]>();
const reads = new Map<string, object>();

function apply(serverId: string, bookmarks: DirectoryBookmark[]): void {
  if (JSON.stringify(saved.get(serverId)) === JSON.stringify(bookmarks)) return;
  saved.set(serverId, bookmarks);
  if (state.activeServerId === serverId && state.activeView === "files") render();
}

export async function refreshDirectoryBookmarks(serverId: string): Promise<void> {
  const request = {};
  reads.set(serverId, request);
  try {
    const bookmarks = await invoke<DirectoryBookmark[]>("list_directory_bookmarks", { serverId });
    if (reads.get(serverId) === request) apply(serverId, bookmarks);
  } finally {
    if (reads.get(serverId) === request) reads.delete(serverId);
  }
}

async function changeBookmark(serverId: string, path: string, label: string | null): Promise<void> {
  try {
    await invoke("set_directory_bookmark", { serverId, path, label });
    await refreshDirectoryBookmarks(serverId);
    showToast(label ? "Directory bookmark saved." : "Directory bookmark removed.");
  } catch (error) { showToast(errorText(error), "info"); }
}

export async function bookmarkCurrentDirectory(): Promise<void> {
  const serverId = state.activeServerId;
  if (!serverId) return;
  const path = state.remotePath;
  const existing = saved.get(serverId)?.find(bookmark => bookmark.path === path);
  const label = await requestTextInput({
    title: existing ? "Rename bookmark" : "Bookmark directory",
    label: "Bookmark name",
    defaultValue: existing?.label ?? (path.split("/").filter(Boolean).at(-1) || "Root"),
  }, true);
  if (label?.trim()) await changeBookmark(serverId, path, label);
}

export async function removeDirectoryBookmark(): Promise<void> {
  const serverId = state.activeServerId;
  if (!serverId) return;
  const bookmarks = saved.get(serverId) ?? [];
  if (!bookmarks.length) return;
  const options = bookmarks.map(item => `${item.label} · ${item.path}`);
  const result = await requestTextInput({ title: "Remove directory bookmark", label: "Bookmark", defaultValue: options[0], choices: options }, true);
  const selected = result && bookmarks[options.indexOf(result)];
  if (selected) await changeBookmark(serverId, selected.path, null);
}

export async function openDirectoryInVsCode(): Promise<void> {
  if (!state.activeServerId) return;
  try {
    await invoke("open_remote_directory_in_vscode", { serverId: state.activeServerId, path: state.remotePath });
  } catch (error) { showToast(errorText(error), "info"); }
}

export function renderDirectoryMenu(serverId: string, path: string): string {
  const bookmarks = saved.get(serverId) ?? [];
  const existing = bookmarks.some(bookmark => bookmark.path === path);
  const entries = bookmarks.map(bookmark => workspaceMenuItem(bookmark.label, "folder",
    `data-file-path="${escapeHtml(bookmark.path)}" title="${escapeHtml(bookmark.path)}"${bookmark.path === path ? ' aria-current="page"' : ""}`)).join("");
  return workspaceMenu("Directory actions", "star",
    workspaceMenuItem("Go to path…", "folder", 'data-action="go-to-directory"')
    + workspaceMenuItem(existing ? "Rename this bookmark…" : "Bookmark this directory…", "star", 'data-action="bookmark-directory"')
    + (entries ? workspaceMenuItem("Remove bookmark…", "trash", 'data-action="remove-directory-bookmark"') : "")
    + workspaceMenuItem("Open in VS Code Remote", "edit", 'data-action="open-directory-vscode"')
    + workspaceMenuItem("Create desktop shortcut…", "plus", 'data-action="save-directory-launch"')
    + (entries ? `<div class="workspace-menu-divider"></div><span class="workspace-menu-label">Bookmarks</span>${entries}` : ""),
    "Directories", "button button-quiet");
}
