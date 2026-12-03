import type { AuthMethod, FolderDefaults, FolderInheritance } from "../types";
import { CONNECTION_ACCENTS } from "./connection-appearance";
import { folderPath } from "./connection-folders";
import { mutateConnectionLibrary } from "./connection-sidebar";
import { errorText } from "./command-client";
import { escapeHtml } from "./format";
import { render } from "./render";
import { state } from "./state";

const fields = [
  ["username", "SSH username", "inheritUsername"],
  ["identity", "SSH agent identity", "inheritIdentity"],
  ["bastion", "Jump host", "inheritBastion"],
  ["appearance", "Connection label and accent", "inheritAppearance"],
] as const;

export function effectiveFolderDefaults(path: string): FolderDefaults {
  const values: FolderDefaults = Object.create(null);
  const folders = state.snapshot.connectionFolderDefaults ?? {};
  const parts = path.split("/");
  while (parts.length) {
    const current = folders[parts.join("/").toLowerCase()];
    values.username ??= current?.username;
    values.identityId ??= current?.identityId;
    values.jumpHostId ??= current?.jumpHostId;
    values.appearance ??= current?.appearance;
    parts.pop();
  }
  return values;
}

function defaultSummary(path: string): Record<keyof FolderInheritance, string> {
  const values = effectiveFolderDefaults(path);
  return {
    username: values.username ?? "",
    identity: values.identityId ? state.snapshot.identities.find(identity => identity.id === values.identityId)?.name ?? "" : "",
    bastion: values.jumpHostId ? state.snapshot.servers.find(server => server.id === values.jumpHostId)?.name ?? "" : values.jumpHostId === "" ? "Direct connection" : "",
    appearance: [values.appearance?.label, CONNECTION_ACCENTS.find(([id]) => id && id === values.appearance?.accent)?.[1]].filter(Boolean).join(" · "),
  };
}

function supports(field: keyof FolderInheritance, auth: AuthMethod): boolean {
  if (field === "appearance") return true;
  if (field === "identity") return auth === "sshAgent";
  if (field === "bastion") return auth !== "openSsh";
  return auth === "password" || auth === "privateKey";
}

export function renderFolderInheritance(path: string, auth: AuthMethod, saved: FolderInheritance | undefined, creating: boolean): string {
  const summary = defaultSummary(path);
  const defaults = effectiveFolderDefaults(path);
  return `<fieldset class="connection-inheritance">
    <legend>Follow folder defaults</legend>
    ${fields.map(([key, label, name]) =>
      `<label class="favorite-check" data-inherit-row="${key}" ${supports(key, auth) ? "" : "hidden"}>
        <input type="checkbox" name="${name}" ${(creating ? !!summary[key] || (key === "appearance" && defaults.appearance != null) : saved?.[key]) ? "checked" : ""} ${supports(key, auth) ? "" : "disabled"}>
        <span></span>${label}<small data-inherit-value>${escapeHtml(summary[key])}</small>
      </label>`).join("")}
    <p class="field-hint">Clear a checkbox to use this connection’s own setting. Checked fields follow changes to the folder.</p>
  </fieldset>`;
}

/** Keep manually chosen overrides while recalculating defaults for a new connection. */
export function syncFolderInheritance(form: HTMLFormElement, changed?: HTMLInputElement): void {
  if (changed?.closest("[data-inherit-row]")) changed.dataset.userChoice = "true";
  const group = form.querySelector<HTMLInputElement>('[name="groupName"]')?.value ?? "";
  let path: string;
  try { path = folderPath(group); } catch { return; }
  const summary = defaultSummary(path);
  const values = effectiveFolderDefaults(path);
  const auth = form.querySelector<HTMLSelectElement>('[name="authMethod"]')?.value as AuthMethod;
  for (const [key, , name] of fields) {
    const input = form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    const row = input.closest<HTMLElement>("[data-inherit-row]")!;
    input.disabled = row.hidden = !supports(key, auth);
    if (form.dataset.connectionId === "new" && !input.dataset.userChoice) {
      input.checked = !!summary[key] || (key === "appearance" && values.appearance != null);
    }
    row.querySelector("[data-inherit-value]")!.textContent = summary[key];
    if (key === "username") {
      const field = form.querySelector<HTMLInputElement>('[name="username"]')!;
      field.required = !input.disabled && !input.checked;
      field.placeholder = input.checked && summary.username ? summary.username : "e.g. deploy";
    }
    if (key === "identity") {
      const field = form.querySelector<HTMLSelectElement>('[name="identityId"]');
      if (field) field.required = !input.checked;
    }
  }
}

function options(items: { id: string; name: string }[], current: string | null | undefined, clear: string, inherit: string): string {
  return `<option value="">${inherit}</option><option value="@clear" ${current === "" ? "selected" : ""}>${clear}</option>${items.map(item =>
    `<option value="${escapeHtml(item.id)}" ${current === item.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}`;
}

export function folderDefaultsContent(): string {
  const path = state.defaultsFolderPath;
  const values = state.snapshot.connectionFolderDefaults?.[path.toLowerCase()] ?? {};
  const child = path.includes("/");
  const inherit = child ? "Inherit from parent" : "No default";
  const identities = state.snapshot.identities.filter(identity => identity.provider === "sshAgent");
  const servers = state.snapshot.servers.filter(server => server.authMethod !== "openSsh");
  return `<form class="modal-body form-stack" data-form="folder-defaults">
    <p>Subfolders inherit these settings. Individual connections can override them.</p>
    <label class="field"><span>SSH username</span><input name="username" value="${escapeHtml(values.username ?? "")}" placeholder="${inherit}" spellcheck="false"></label>
    <label class="field"><span>SSH agent identity</span><select name="identityId">${options(identities, values.identityId, "No folder identity", inherit)}</select></label>
    <label class="field"><span>Jump host</span><select name="jumpHostId">${options(servers, values.jumpHostId, "Direct connection", inherit)}</select></label>
    <label class="favorite-check"><input name="inheritAppearance" type="checkbox" ${values.appearance == null ? "checked" : ""}><span></span>${child ? "Inherit label and accent from parent" : "Use no default label or accent"}</label>
    <div class="form-grid" data-folder-appearance ${values.appearance == null ? "hidden" : ""}>
      <label class="field"><span>Connection label</span><input name="label" maxlength="24" value="${escapeHtml(values.appearance?.label ?? "")}" placeholder="No label"></label>
      <label class="field"><span>Accent color</span><select name="accent">${CONNECTION_ACCENTS.map(([id, label]) => `<option value="${id}" ${(values.appearance?.accent ?? "") === id ? "selected" : ""}>${label}</option>`).join("")}</select></label>
    </div>
    <div class="inline-error" data-folder-default-error role="alert" hidden></div>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button class="button button-primary">Save defaults</button></div>
  </form>`;
}

export async function saveFolderDefaults(form: HTMLFormElement): Promise<void> {
  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) ?? "").trim();
  const choice = (name: string) => text(name) === "@clear" ? "" : text(name) || null;
  const defaults: FolderDefaults = {
    username: text("username") || null,
    identityId: choice("identityId"),
    jumpHostId: choice("jumpHostId"),
    appearance: data.has("inheritAppearance") ? null : { label: text("label") || null, accent: text("accent") || null },
  };
  const submit = form.querySelector<HTMLButtonElement>(".button-primary")!;
  submit.disabled = true;
  try {
    await mutateConnectionLibrary("save_folder_defaults", { path: state.defaultsFolderPath, defaults });
    if (state.modal === "folder-defaults") {
      state.modal = null;
      render();
    }
  } catch (error) {
    const notice = form.querySelector<HTMLElement>("[data-folder-default-error]")!;
    notice.hidden = false;
    notice.textContent = errorText(error);
  } finally { submit.disabled = false; }
}
