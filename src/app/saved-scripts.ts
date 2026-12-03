import type { RemoteFile, SavedCommand } from "../types.ts";
import { escapeHtml } from "./format.ts";

export interface ScriptRun {
  id: string;
  serverId: string;
  workspaceId: string | null;
  navigationVersion: number;
  target: string;
  scripts: SavedCommand[];
  files: RemoteFile[];
  initialPath?: string;
}

export function isParameterizedScript(item: SavedCommand): boolean {
  return Boolean(item.acceptsPaths || item.parameters?.length);
}

export function parameterLabels(value: string): string[] {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

export function scriptFiles(files: RemoteFile[], query: string, initialPath?: string): RemoteFile[] {
  const search = query.toLowerCase();
  return files.filter(file => file.path.startsWith("/") && (file.path === initialPath || file.name.toLowerCase().includes(search)));
}

function renderParameters(script: SavedCommand): string {
  return (script.parameters ?? []).map((label, index) =>
    `<label class="field"><span>${escapeHtml(label)} <small>$${index + 1}</small></span><input name="scriptArgument" maxlength="4096" autocomplete="off" spellcheck="false" /></label>`,
  ).join("");
}

export function renderScriptRunForm(run: ScriptRun): string {
  const { scripts, files, initialPath } = run;
  const script = scripts[0];
  if (!script) return "";
  const choices = scripts.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join("");
  return `<form class="modal-body form-stack script-run" data-form="script-run" data-connection-id="${escapeHtml(run.id)}">
    ${scripts.length > 1
      ? `<label class="field"><span>Script</span><select name="scriptId" autofocus>${choices}</select></label>`
      : `<input type="hidden" name="scriptId" value="${escapeHtml(script.id)}" />`}
    <div class="form-stack" data-script-parameters data-script-id="${escapeHtml(script.id)}">${renderParameters(script)}</div>
    ${script.acceptsPaths ? `<fieldset class="script-paths">
      <legend>Remote paths</legend>
      <p class="field-hint">Select up to 64 paths from this folder. They’re passed in the order shown.</p>
      <div class="script-path-list">${files.map(file => `<label title="${escapeHtml(file.path)}"><input type="checkbox" name="scriptPath" value="${escapeHtml(file.path)}" ${file.path === initialPath ? "checked" : ""} /><span>${escapeHtml(file.name)}${file.kind === "directory" ? "/" : ""}</span></label>`).join("") || `<p class="field-hint">No paths match the current file list.</p>`}</div>
    </fieldset>` : ""}
    <p class="field-hint" data-script-selection role="status">${initialPath ? "1 path selected" : ""}</p>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">Cancel</button><button type="submit" class="button button-primary" ${script.acceptsPaths && !initialPath ? "disabled" : ""}>Run script</button></div>
  </form>`;
}

export function updateScriptRunForm(form: HTMLFormElement, run: ScriptRun): void {
  const id = (form.elements.namedItem("scriptId") as HTMLSelectElement | HTMLInputElement).value;
  const script = run.scripts.find(item => item.id === id);
  if (!script) return;
  const parameters = form.querySelector<HTMLElement>("[data-script-parameters]")!;
  if (parameters.dataset.scriptId !== id) {
    parameters.dataset.scriptId = id;
    parameters.innerHTML = renderParameters(script);
  }
  const count = form.querySelectorAll('input[name="scriptPath"]:checked').length;
  form.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled = Boolean(script.acceptsPaths && (!count || count > 64));
  form.querySelector<HTMLElement>("[data-script-selection]")!.textContent = count > 64
    ? "Select at most 64 paths."
    : count ? `${count} ${count === 1 ? "path" : "paths"} selected` : "";
}

export function scriptArguments(form: HTMLFormElement, run: ScriptRun): { serverId: string; commandId: string; values: string[]; paths: string[] } | null {
  const id = (form.elements.namedItem("scriptId") as HTMLSelectElement | HTMLInputElement).value;
  const script = run.scripts.find(item => item.id === id);
  if (!script) return null;
  const values = [...form.querySelectorAll<HTMLInputElement>('input[name="scriptArgument"]')].map(input => input.value);
  const paths = [...form.querySelectorAll<HTMLInputElement>('input[name="scriptPath"]:checked')].map(input => input.value);
  if (values.length !== (script.parameters?.length ?? 0)
    || (script.acceptsPaths ? !paths.length || paths.length > 64 : paths.length)
    || paths.some(path => !run.files.some(file => file.path === path))) return null;
  return { serverId: run.serverId, commandId: id, values, paths };
}
