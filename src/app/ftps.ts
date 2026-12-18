import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { icon } from "../icons";
import type { RemoteFile } from "../types";
import { errorText, OperationCancelledError } from "./command-client";
import { escapeHtml, formatBytes, formatDate } from "./format";
import { render } from "./render";
import { cancelCurrentOperation, invokeCommand } from "./session";
import { root, state } from "./state";
import { showToast } from "./toasts";

interface Listing { path: string; files: RemoteFile[] }
let listing: Listing | null = null;
let endpoint = "";
let error = "";
let busy = false;
let lifetime = 0;
let sessionId: string | undefined;
let revision = 0;
const emptyDraft = { host: "", port: "", username: "", implicitTls: false, caFile: "" };
let draft = { ...emptyDraft };

function renderFtpsView(): void {
  revision++;
  render();
}

export function openFtps(): void {
  closeFtps();
  state.modal = "ftps";
  draft = { ...emptyDraft };
  renderFtpsView();
}

export function closeFtps(): void {
  lifetime++;
  if (busy && ["connect_ftps", "list_ftps", "transfer_ftps"].includes(state.activeOperation?.command ?? "")) cancelCurrentOperation();
  busy = false;
  listing = null;
  endpoint = "";
  error = "";
  const previous = sessionId;
  sessionId = undefined;
  if (previous) void invoke("disconnect_ftps", { sessionId: previous }).catch(() => undefined);
}

function update<T>(action: () => Promise<T>, apply: (result: T) => void): Promise<void> {
  if (busy || state.modal !== "ftps") return Promise.resolve();
  const instance = lifetime;
  busy = true;
  error = "";
  renderFtpsView();
  return action().then(result => {
    if (instance === lifetime) apply(result);
  }).catch(reason => {
    if (instance === lifetime && !(reason instanceof OperationCancelledError)) error = errorText(reason);
  }).finally(() => {
    if (instance === lifetime) {
      busy = false;
      if (state.modal === "ftps") renderFtpsView();
    }
  });
}

export async function connectFtps(form: HTMLFormElement): Promise<void> {
  if (busy || state.modal !== "ftps") return;
  const fields = new FormData(form);
  const text = (name: string) => String(fields.get(name) ?? "");
  const implicitTls = text("tls") === "implicit";
  draft = { host: text("host").trim(), username: text("username"), port: text("port"), implicitTls, caFile: text("caFile").trim() };
  const input = {
    ...draft, password: text("password"),
    port: Number(draft.port || (implicitTls ? 990 : 21)), caFile: draft.caFile || null,
  };
  const id = crypto.randomUUID();
  const instance = lifetime;
  sessionId = id;
  const password = form.elements.namedItem("password");
  if (password instanceof HTMLInputElement) password.value = "";
  await update(() => invokeCommand<Listing>("connect_ftps", { input, sessionId: id }), result => {
    listing = result;
    endpoint = `${input.host}:${input.port}`;
  });
  if (instance !== lifetime) await invoke("disconnect_ftps", { sessionId: id }).catch(() => undefined);
}

export async function chooseFtpsCa(): Promise<void> {
  if (busy || state.modal !== "ftps") return;
  const instance = lifetime;
  try {
    const path = await open({ title: "Choose an FTPS CA certificate", filters: [{ name: "PEM certificate", extensions: ["pem", "crt", "cer"] }] });
    if (typeof path === "string" && instance === lifetime && state.modal === "ftps") {
      const field = root.querySelector<HTMLInputElement>('[data-form="ftps"] [name="caFile"]');
      if (field) field.value = path;
    }
  } catch (reason) { showToast(errorText(reason), "info"); }
}

export async function visitFtps(path: string): Promise<void> {
  if (sessionId) await update(() => invokeCommand<Listing>("list_ftps", { path, sessionId }), result => { listing = result; });
}

export async function transferFtps(upload: boolean, path?: string): Promise<void> {
  const id = sessionId;
  if (!listing || busy || !id) return;
  const remote = upload ? listing.path : path;
  const instance = lifetime;
  if (!remote) return;
  try {
    const selection = upload ? await open({ multiple: false, directory: false }) : await save({ defaultPath: path?.split("/").at(-1) });
    if (typeof selection !== "string" || instance !== lifetime || state.modal !== "ftps") return;
    await update(async () => {
      await invokeCommand("transfer_ftps", { upload, remote, local: selection, sessionId: id });
      if (instance !== lifetime) return null;
      showToast(upload ? "Upload complete" : "Download complete");
      return upload ? await invokeCommand<Listing>("list_ftps", { path: remote, sessionId: id }) : null;
    }, result => { if (result) listing = result; });
  } catch (reason) { showToast(errorText(reason), "info"); }
}

export function renderFtps(): string {
  const failure = error ? `<p class="inline-error" role="alert">${escapeHtml(error)}</p>` : "";
  const working = busy ? `<p role="status">${escapeHtml(state.activeOperation?.label ?? "Working…")} <button type="button" class="button button-quiet" data-action="cancel-operation">Cancel operation</button></p>` : "";
  if (!listing) {
    return `<form class="modal-body form-stack" data-form="ftps" data-retain-modal="ftps-${revision}">
      <div class="form-grid">
        <label class="field"><span>Host</span><input name="host" required placeholder="files.example.com" value="${escapeHtml(draft.host)}" autofocus/></label>
        <label class="field"><span>Port <small>Optional</small></span><input name="port" type="number" min="1" max="65535" value="${escapeHtml(draft.port)}" placeholder="21 or 990"/></label>
        <label class="field"><span>Username</span><input name="username" required value="${escapeHtml(draft.username)}" autocomplete="username"/></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password"/></label>
      </div>
      <label class="field"><span>TLS mode</span><select name="tls"><option value="explicit">Explicit TLS (AUTH TLS)</option><option value="implicit"${draft.implicitTls ? " selected" : ""}>Implicit TLS</option></select></label>
      <label class="field"><span>CA certificate path <small>Optional</small></span><input name="caFile" value="${escapeHtml(draft.caFile)}" placeholder="Use system trusted certificates"/></label>
      <button type="button" class="button button-quiet" data-action="ftps-choose-ca"${busy ? " disabled" : ""}>Choose CA certificate</button>
      ${failure}${working}
      <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Close</button><button type="submit" class="button button-primary"${busy ? " disabled" : ""}>Connect</button></div>
    </form>`;
  }
  const disabled = busy ? " disabled" : "";
  const parent = listing.path.slice(0, listing.path.lastIndexOf("/")) || "/";
  return `<div class="modal-body form-stack ftps-browser">
    <div class="file-pane-heading"><h3>${escapeHtml(endpoint)}</h3><button type="button" class="button button-quiet" data-action="ftps-upload"${disabled}>${icon("upload")} Upload file</button></div>
    <div class="file-path-controls"><button type="button" class="icon-button" data-action="ftps-folder" data-ftps-path="${escapeHtml(parent)}" aria-label="Parent folder"${listing.path === "/" ? " disabled" : disabled}>${icon("back")}</button><code>${escapeHtml(listing.path)}</code><button type="button" class="icon-button" data-action="ftps-folder" data-ftps-path="${escapeHtml(listing.path)}" aria-label="Refresh FTPS folder"${disabled}>${icon("refresh")}</button></div>
    ${failure}${working}
    <div class="table-scroll ftps-table" role="region" aria-label="FTPS files" tabindex="0"><table><thead><tr><th>Name</th><th>Size</th><th>Modified</th><th aria-label="Actions"></th></tr></thead>
      <tbody>${listing.files.map(file => {
        const path = escapeHtml(file.path);
        const label = escapeHtml(file.name);
        const directory = file.kind === "directory";
        const name = directory ? `<button type="button" class="file-name-button directory" data-action="ftps-folder" data-ftps-path="${path}"${disabled}>${icon("folder")}${label}</button>`
          : `<span class="local-file-name">${icon("file")}${label}</span>`;
        return `<tr><td>${name}</td><td class="table-number">${directory ? "—" : formatBytes(file.sizeBytes)}</td><td>${formatDate(file.modifiedAt)}</td><td>
          ${directory ? "" : `<button type="button" class="icon-button" data-action="ftps-download" data-ftps-path="${path}" aria-label="Download ${label}"${disabled}>${icon("download")}</button>`}</td></tr>`;
      }).join("") || '<tr><td colspan="4" class="empty-table">This folder is empty.</td></tr>'}</tbody></table></div>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Disconnect</button></div>
  </div>`;
}
