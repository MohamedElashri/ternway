import { DEFAULT_LIBRARY_ID } from "../types";
import { invoke } from "@tauri-apps/api/core";
import { errorText } from "./command-client";
import { escapeHtml } from "./format";
import { render } from "./render";
import { state } from "./state";
import { showToast } from "./toasts";

interface Settings { remote: string; folders: string[] }
interface Profile { name: string; host: string; port: number; user: string; group: string; tags: string[]; favorite: boolean; alias: string | null }
interface Change { id: string; local: Profile | null; git: Profile | null; canUseGit: boolean; locked: boolean }
interface Preview { token: string; changes: Change[]; skippedLocal: number }
type Choice = "local" | "git" | "skip";

let settings: Settings = { remote: "", folders: [] };
let preview: Preview | null = null;
let busy = false;
let error = "";
function storageKey(): string {
  const { activeId } = state.librarySelection;
  return activeId === DEFAULT_LIBRARY_ID ? "ternway-git-library-settings" : `ternway-git-library-settings:${activeId}`;
}

export function showGitLibrary(): void {
  if (busy) return;
  preview = null;
  error = "";
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()) ?? "null") as Settings | null;
    if (typeof saved?.remote === "string" && Array.isArray(saved.folders) && saved.folders.every(folder => typeof folder === "string")) settings = saved;
  } catch { /* The form can recover from invalid saved settings. */ }
  state.modal = "git-library";
  render();
}

function profileText(profile: Profile | null): string {
  if (!profile) return "—";
  const host = profile.host.includes(":") ? `[${profile.host}]` : profile.host;
  const route = profile.alias || `${profile.user ? `${profile.user}@` : ""}${host}:${profile.port}`;
  return `<strong>${escapeHtml(profile.name)}</strong><small>${escapeHtml(route)} · ${escapeHtml(profile.group || "Default")}</small>` +
    (profile.tags.length || profile.favorite ? `<small>${escapeHtml([...profile.tags, ...(profile.favorite ? ["Favorite"] : [])].join(", "))}</small>` : "");
}

function changeRow(change: Change): string {
  const localAllowed = Boolean(change.local && !change.locked && inScope(change.local.group));
  const choice: Choice = change.local ? change.git ? "skip" : localAllowed ? "local" : "skip"
    : change.canUseGit ? "git" : "skip";
  const reason = change.locked ? "This connection is outside the sync scope."
    : change.git && change.local && !change.canUseGit ? "Git has a different SSH route. You can publish the local route or skip this connection." : "";
  return `<tr>
    <td class="git-profile">${profileText(change.local)}</td>
    <td class="git-profile">${profileText(change.git)}</td>
    <td><select name="${escapeHtml(change.id)}" aria-label="Resolution for ${escapeHtml(change.local?.name ?? change.git?.name ?? "connection")}">
      <option value="skip" ${choice === "skip" ? "selected" : ""}>Skip</option>
      ${localAllowed ? `<option value="local" ${choice === "local" ? "selected" : ""}>Publish local</option>` : ""}
      ${change.canUseGit ? `<option value="git" ${choice === "git" ? "selected" : ""}>Import from Git</option>` : ""}
    </select>${reason ? `<small class="field-hint">${reason}</small>` : ""}</td>
  </tr>`;
}

function inScope(folder: string): boolean {
  return settings.folders.some(parent => parent === folder || parent !== "" && folder.startsWith(`${parent}/`));
}

export function gitLibraryContent(): string {
  const feedback = error ? `<p class="inline-error" role="alert">${escapeHtml(error)}</p>` : "";
  const disabled = busy ? "disabled" : "";
  if (preview) return `<form class="modal-body form-stack" data-form="apply-git-library" aria-busy="${busy}">
    ${feedback}
    <p>Review connection changes. Publishing writes to the <code>ternway-library</code> branch.</p>
    ${preview.skippedLocal ? `<p class="field-hint">${preview.skippedLocal} local connection(s) have routes or metadata that cannot be shared.</p>` : ""}
    ${preview.changes.length ? `<fieldset class="git-sync-fields" ${disabled}><div class="table-scroll git-sync-review" tabindex="0" role="region" aria-label="Connection changes">
      <table><thead><tr><th>Local</th><th>Git</th><th>Resolution</th></tr></thead><tbody>${preview.changes.map(changeRow).join("")}</tbody></table>
    </div></fieldset>` : '<p>No differences in the selected folders.</p>'}
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="return-git-library" ${disabled}>Back</button>
    <button class="button button-primary" type="submit" ${busy || !preview.changes.length ? "disabled" : ""}>${busy ? "Syncing…" : "Apply selected changes"}</button></div>
  </form>`;

  const folders = settings.folders.filter(Boolean).join("\n");
  return `<form class="modal-body form-stack" data-form="preview-git-library" aria-busy="${busy}">
    ${feedback}
    <p>Share selected folders through a private Git repository. This syncs connection names, SSH endpoints, folders, tags, and favorites.</p>
    <fieldset class="git-sync-fields" ${disabled}>
      <label class="field"><span>Git repository</span><input name="remote" value="${escapeHtml(settings.remote)}" required maxlength="2048" placeholder="git@github.com:org/private-library.git" /></label>
      <label class="field"><span>Folders</span><textarea name="folders" rows="4" placeholder="Lab&#10;Work/Development">${escapeHtml(folders)}</textarea><small class="field-hint">Enter one folder path per line. Each path includes its subfolders.</small></label>
      <label class="favorite-check"><input name="defaultFolder" type="checkbox" ${settings.folders.includes("") ? "checked" : ""}/><span></span>Include the default folder</label>
    </fieldset>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Close</button>
    <button class="button button-primary" type="submit" ${disabled}>${busy ? "Reading Git…" : "Review changes"}</button></div>
  </form>`;
}

export function returnGitLibrary(): void {
  if (busy) return;
  preview = null;
  error = "";
  render();
}

export async function reviewGitLibrary(form: HTMLFormElement): Promise<void> {
  if (busy) return;
  const data = new FormData(form);
  settings = {
    remote: String(data.get("remote") ?? "").trim(),
    folders: String(data.get("folders") ?? "").split(/\r?\n/).map(line => line.split("/").map(part => part.trim().replace(/\s+/g, " ")).join("/").trim()).filter(Boolean),
  };
  if (data.has("defaultFolder")) settings.folders.unshift("");
  busy = true;
  error = "";
  render();
  try {
    preview = await invoke<Preview>("preview_git_library", { settings });
    try { localStorage.setItem(storageKey(), JSON.stringify(settings)); } catch { /* Preview remains usable. */ }
  } catch (failure) { error = errorText(failure); }
  finally { busy = false; if (state.modal === "git-library") render(); }
}

export async function applyGitLibrary(form: HTMLFormElement): Promise<void> {
  if (busy || !preview) return;
  const choices: Record<string, Choice> = {};
  for (const [id, value] of new FormData(form)) {
    if (value === "local" || value === "git") choices[id] = value;
  }
  if (!Object.keys(choices).length) { error = "Choose a change to apply."; render(); return; }
  const token = preview.token;
  busy = true;
  error = "";
  render();
  try {
    const result = await invoke<{ imported: number; published: boolean }>("sync_git_library", { settings, token, choices });
    preview = null;
    showToast(result.published ? `Git library updated · ${result.imported} imported` : `${result.imported} connections imported`);
  } catch (failure) {
    // The preview may be stale. Return to the form so the user can load fresh data.
    preview = null;
    error = errorText(failure);
  } finally { busy = false; if (state.modal === "git-library") render(); }
}
