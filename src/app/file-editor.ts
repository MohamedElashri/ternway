import { icon } from "../icons";
import { errorText } from "./command-client";
import { applyEditorText } from "./editor-text";
import { escapeHtml, formatBytes } from "./format";
import { confirm, message } from "./modals";
import { render } from "./render";
import { invokeCommand } from "./session";
import { root, state } from "./state";
import { viewRequestIsCurrent } from "./workspace";

interface DocumentSnapshot {
  content: string;
  revision: string;
  route: string;
}

interface RemoteDocument extends DocumentSnapshot {
  id: string;
  path: string;
  serverId: string;
  draft: string;
  saving: boolean;
  reviewing?: boolean;
  reviewed?: DocumentSnapshot;
  error?: string;
}

interface EditorTabs {
  activeId: string | null;
  documents: RemoteDocument[];
}

const workspaces = new Map<string, EditorTabs>();
const loading = new Set<string>();

function activeTabs(): EditorTabs | undefined {
  return workspaces.get(state.activeWorkspaceTabId ?? "");
}

function activeDocument(): RemoteDocument | undefined {
  const tabs = activeTabs();
  return tabs?.documents.find(file => file.id === tabs.activeId);
}

export function hasActiveFileEditor(): boolean { return Boolean(activeDocument()); }

export function revealActiveFileEditorTab(): void {
  const active = root.querySelector<HTMLElement>('.file-tab:has([data-action="file-editor-tab"][aria-pressed="true"])');
  if (!active) return;
  const strip = active.parentElement!;
  const tab = active.getBoundingClientRect();
  const port = strip.getBoundingClientRect();
  if (tab.left < port.left) strip.scrollLeft += tab.left - port.left;
  else if (tab.right > port.right) strip.scrollLeft += tab.right - port.right;
}

export async function openEditor(path: string): Promise<void> {
  const { activeServerId: serverId, activeWorkspaceTabId: workspaceId, navigationVersion } = state;
  if (!serverId || !workspaceId) return;
  const tabs = activeTabs() ?? { activeId: null, documents: [] };
  workspaces.set(workspaceId, tabs);
  const existing = tabs.documents.find(file => file.path === path);
  if (existing) { selectEditorTab(existing.id); return; }
  if (tabs.documents.length >= 12) {
    await message("Close a file before opening another editor tab.", { title: "Editor tabs are full" });
    return;
  }
  const key = JSON.stringify([workspaceId, path]);
  if (loading.has(key)) return;
  loading.add(key);
  try {
    const snapshot = await invokeCommand<DocumentSnapshot>("open_remote_text", { serverId, path });
    if (!viewRequestIsCurrent(serverId, "files", navigationVersion) || state.activeWorkspaceTabId !== workspaceId
      || workspaces.get(workspaceId) !== tabs || tabs.documents.length >= 12) return;
    const id = crypto.randomUUID();
    tabs.documents.push({ ...snapshot, id, path, serverId, draft: snapshot.content, saving: false });
    selectEditorTab(id);
  } catch (error) {
    if (viewRequestIsCurrent(serverId, "files", navigationVersion)) {
      state.errorMessage = errorText(error);
      render();
    }
  } finally { loading.delete(key); }
}

export function selectEditorTab(id: string | null): void {
  const tabs = activeTabs();
  if (!tabs || (id && !tabs.documents.some(file => file.id === id))) return;
  tabs.activeId = id;
  render();
  if (id) {
    const body = root.querySelector<HTMLElement>(".dock-main") ?? root.querySelector<HTMLElement>(".content-area");
    if (body?.querySelector("[data-form=editor]")) body.scrollTop = 0;
  }
  const focus = id ? '[data-field="editor-content"]' : '[data-action="file-browser-tab"]';
  root.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
}

export async function closeEditor(id: string): Promise<void> {
  const tabs = activeTabs();
  const file = tabs?.documents.find(document => document.id === id);
  if (!tabs || !file || file.saving) return;
  if (file.draft !== file.content && !await confirm(`Discard changes to ${file.path}?`, {
    title: "Unsaved file", confirmLabel: "Discard changes", kind: "warning",
  })) return;
  tabs.documents = tabs.documents.filter(document => document !== file);
  if (activeTabs() === tabs) {
    if (tabs.activeId === id) selectEditorTab(null);
    else render();
  }
}

export async function confirmCloseFileEditors(title: string, workspaceIds?: ReadonlySet<string>): Promise<boolean> {
  const files = [...workspaces].filter(([id]) => !workspaceIds || workspaceIds.has(id)).flatMap(([, tabs]) => tabs.documents);
  if (files.some(file => file.saving)) return false;
  const changed = files.filter(file => file.draft !== file.content);
  if (!changed.length) return true;
  return confirm(`Discard changes to ${changed.length === 1 ? changed[0].path : `${changed.length} open files`}?`, {
    title, confirmLabel: "Discard changes", kind: "warning",
  });
}

export function forgetFileEditors(workspaceId: string): void { workspaces.delete(workspaceId); }

export function updateEditorDraft(input: HTMLTextAreaElement): void {
  const file = activeDocument();
  if (!file || file.saving) return;
  file.draft = applyEditorText(file.draft, input.value);
  const form = input.form;
  const save = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  if (save) save.disabled = file.draft === file.content || Boolean(file.reviewing || file.reviewed);
  const status = form?.querySelector(".editor-status");
  if (status) status.textContent = editorStatus(file);
  root.querySelector(`[data-action="file-editor-tab"][data-editor-id="${file.id}"]`)?.classList.toggle("dirty", file.draft !== file.content);
}

export async function saveEditorForm(): Promise<void> {
  const file = activeDocument();
  if (!file || file.saving || file.reviewing || file.reviewed || file.draft === file.content) return;
  file.saving = true;
  file.error = undefined;
  render();
  try {
    file.revision = await invokeCommand<string>("save_remote_text", {
      serverId: file.serverId, path: file.path, content: file.draft, revision: file.revision, route: file.route,
    });
    file.content = file.draft;
  } catch (error) { file.error = errorText(error); }
  finally {
    file.saving = false;
    if (activeDocument() === file && state.activeView === "files") render();
  }
}

export async function reviewRemoteVersion(): Promise<void> {
  const file = activeDocument();
  if (!file || file.saving || file.reviewing) return;
  file.reviewing = true;
  render();
  try {
    const snapshot = await invokeCommand<DocumentSnapshot>("open_remote_text", { serverId: file.serverId, path: file.path });
    if (snapshot.route !== file.route) {
      file.error = "This host connection changed. Copy your draft before opening the file on the new connection.";
      return;
    }
    file.reviewed = snapshot;
  } catch (error) {
    file.error = errorText(error);
  } finally {
    file.reviewing = false;
    if (activeDocument() === file && state.activeView === "files") render();
  }
}

export async function resolveEditorReview(action: "reload" | "keep" | "dismiss"): Promise<void> {
  const file = activeDocument();
  const reviewed = file?.reviewed;
  if (!file || !reviewed || file.reviewing) return;
  if (action === "reload" && file.draft !== file.content
    && !await confirm("Replace your draft with the reviewed server version?", {
      title: "Discard this draft?", confirmLabel: "Use server version", kind: "warning",
    })) return;
  if (activeDocument() !== file || file.reviewed !== reviewed) return;
  if (action !== "dismiss") {
    file.revision = reviewed.revision;
    file.content = reviewed.content;
    if (action === "reload") file.draft = reviewed.content;
    file.error = undefined;
  }
  file.reviewed = undefined;
  render();
  root.querySelector<HTMLTextAreaElement>('[data-field="editor-content"]')?.focus({ preventScroll: true });
}

function editorStatus(file: RemoteDocument): string {
  return `${file.saving ? "Saving…" : file.draft === file.content ? "Saved" : "Unsaved changes"} · ${formatBytes(new Blob([file.draft]).size)}`;
}

export function renderFileTabs(content: () => string): string {
  const tabs = activeTabs();
  if (!tabs?.documents.length) return content();
  const file = activeDocument();
  return `<div class="file-tab-strip" role="group" aria-label="Files and editors">
    <button type="button" class="button button-quiet" data-action="file-browser-tab" aria-pressed="${!file}">${icon("folder")} Files</button>
    <div class="file-editor-tabs" data-tab-scroll>${tabs.documents.map(document => `<span class="file-tab">
      <button type="button" class="button button-quiet${document.draft === document.content ? "" : " dirty"}" data-action="file-editor-tab" data-editor-id="${document.id}" title="${escapeHtml(document.path)}" aria-pressed="${document.id === file?.id}">${icon("file")} <span>${escapeHtml(document.path.split("/").at(-1) ?? document.path)}</span></button>
      <button type="button" class="icon-button" data-action="close-editor" data-editor-id="${document.id}" aria-label="Close ${escapeHtml(document.path)}" title="Close editor"${document.saving ? " disabled" : ""}>${icon("close")}</button>
    </span>`).join("")}</div></div>${file ? `<form class="file-editor" data-form="editor">
      <div class="editor-toolbar">
        <button type="submit" class="button button-primary"${file.saving || file.reviewing || file.reviewed || file.draft === file.content ? " disabled" : ""}>${icon("check")} Save remotely</button>
        ${!file.reviewed && (file.error || file.reviewing) ? `<button type="button" class="button button-quiet" data-action="editor-review-remote"${file.reviewing ? " disabled" : ""}>${file.reviewing ? "Loading server version…" : "Review server version"}</button>` : ""}
        <span class="editor-status" role="status">${editorStatus(file)}</span>
      </div>
      <label class="editor-path" for="file-editor-content">${escapeHtml(file.path)}</label>
      <textarea id="file-editor-content" data-field="editor-content" data-editor-id="${file.id}" spellcheck="false"${file.saving ? " readonly" : ""}>
${escapeHtml(file.draft)}</textarea>
      ${file.error && !file.reviewed ? `<p class="inline-error" role="alert">${escapeHtml(file.error)}</p>` : ""}
      ${file.reviewed ? `<section class="editor-review" aria-label="Review server version">
        <label for="editor-reviewed-content">Server version</label>
        <textarea id="editor-reviewed-content" readonly spellcheck="false">
${escapeHtml(file.reviewed.content)}</textarea>
        <p>Keep your draft to use this version as the starting point for the next save.</p>
        <div class="row-actions">
          <button type="button" class="button button-quiet" data-action="editor-resolve-review" data-editor-choice="dismiss">Close review</button>
          <button type="button" class="button button-quiet" data-action="editor-resolve-review" data-editor-choice="reload">Use server version</button>
          <button type="button" class="button button-primary" data-action="editor-resolve-review" data-editor-choice="keep">Keep my draft</button>
        </div></section>` : ""}
    </form>` : content()}`;
}
