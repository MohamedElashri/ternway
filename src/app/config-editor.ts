import { enhanceSelects, openCustomSelect } from "./select-controls";
import { invoke } from "@tauri-apps/api/core";
import { parseConfig, themeName, type ConfigEntry, type TerminalConfig } from "./config";
import { CONFIG_SETTINGS, MAIN_ONLY_SETTINGS, TERMINAL_SECTIONS, ghosttyConfigFields, renderConfigFields, settingValue, updatesFromFields, updateTerminalThemeChoice, type TerminalSection } from "./config-settings";
import { escapeHtml } from "./format";
import { state, root } from "./state";
import { loadTerminalConfig, resolvedProfile } from "./terminal-config";
import { render, renderSettingsDialog } from "./render";
import { confirm, requestTextInput } from "./modals";
import { errorText } from "./command-client";

interface EditorDraft { profile: string; revision: string; baseline: TerminalConfig; values: Map<string, string>; resets: Set<string>; includes: string; originalIncludes: string; saving: boolean; message: string; enteringThemeName: boolean }
let selectedProfile = "";
let section: TerminalSection = "display";
let draft: EditorDraft | null = null;
function editor(): EditorDraft {
  if (selectedProfile && !state.terminalConfig.profiles.has(selectedProfile)) {
    if (draft?.profile === selectedProfile && dirty(draft)) {
      draft.message = "This profile was removed outside Settings. Your unsaved fields are kept here; reload to choose another profile.";
      return draft;
    }
    selectedProfile = "";
  }
  const sourceNow = selectedProfile ? state.terminalConfig.sources.get(selectedProfile) : state.terminalConfig;
  const configNow = (selectedProfile ? state.terminalConfig.profiles.get(selectedProfile) : state.terminalConfig)!.config;
  const unchanged = (baseline: TerminalConfig): boolean => CONFIG_SETTINGS.every(field => settingValue(field, baseline) === settingValue(field, configNow));
  if (!draft || draft.profile !== selectedProfile || (!draft.saving && !dirty(draft) && (draft.revision !== sourceNow?.revision || !unchanged(draft.baseline)))) {
    const source = selectedProfile ? state.terminalConfig.sources.get(selectedProfile) : state.terminalConfig;
    const config = structuredClone((selectedProfile ? state.terminalConfig.profiles.get(selectedProfile) : state.terminalConfig)!.config);
    const includes = (source?.includes ?? []).join("\n");
    const enteringThemeName = draft?.profile === selectedProfile && draft.enteringThemeName;
    draft = { profile: selectedProfile, revision: source?.revision ?? "", baseline: config, values: new Map(CONFIG_SETTINGS.map(field => [field.key, settingValue(field, config)])), resets: new Set(), includes, originalIncludes: includes, saving: false, message: "", enteringThemeName };
  }
  return draft;
}
function dirty(current: EditorDraft): boolean { return current.resets.size > 0 || current.includes !== current.originalIncludes || CONFIG_SETTINGS.some(field => current.values.get(field.key) !== settingValue(field, current.baseline)); }
function conflictNotice(current: EditorDraft): string | undefined {
  const source = current.profile ? state.terminalConfig.sources.get(current.profile) : state.terminalConfig;
  if (source?.revision !== current.revision) return "The file changed outside this form. Reload before saving; your edits are kept here.";
}
function configNotice(current: EditorDraft, message: string): string {
  const { config, themeError } = resolvedProfile(current.profile);
  return themeError && !current.resets.has("theme") && current.values.get("theme") === (config.theme ?? "")
    ? `${message}\nTerminal theme unavailable. ${themeError}` : message;
}
export function renderConfigEditor(): string {
  const current = editor();
  const sources = state.terminalConfig.sources;
  const notice = current.message || conflictNotice(current) || (current.saving ? "Saving…" : dirty(current) ? "Unsaved changes"
    : "Changes apply when saved. Shell command, environment and starting directory changes apply to new sessions.");
  const locked = current.saving ? "disabled" : "";
  const files = section === "files";
  const profilePicker = sources.size || current.profile ? `<label class="field"><span>Edit settings for</span><select data-field="config-profile" ${locked}>
    <option value="">Default terminal settings</option>${[...sources.keys()].map(name => `<option value="${escapeHtml(name)}" ${name === selectedProfile ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select></label>` : "";
  const manageProfiles = files ? `<button type="button" class="button button-quiet" data-action="config-profile-create" ${locked}>New profile</button>
    ${current.profile ? `<button type="button" class="button button-danger" data-action="config-profile-delete" ${locked}>Delete profile</button>` : ""}` : "";
  const includeFiles = `<details class="config-setting-group"><summary>Included files</summary><label class="field"><span>Config files in load order</span><textarea name="config-includes" data-field="config-includes" rows="3" spellcheck="false">${escapeHtml(current.includes)}</textarea><small>Use one path per line. Prefix a path with ? to make it optional. Relative paths start at this file’s directory.</small></label></details>`;
  return `<form data-form="config-settings" class="config-editor form-stack">
    <nav class="config-nav" aria-label="Terminal settings">${TERMINAL_SECTIONS.map(tab => `<button type="button" class="button button-quiet" data-action="config-section" data-config-section="${tab.id}" aria-pressed="${tab.id === section}" ${locked}>${tab.label}</button>`).join("")}</nav>
    ${profilePicker || manageProfiles ? `<div class="config-profile-toolbar">${profilePicker}${manageProfiles}</div>` : ""}
    <fieldset ${locked}>
      ${files ? `<section class="config-import">
        <h4>Import from Ghostty</h4>
        <p>Copy compatible preferences into this draft. Saving writes them to Ternway only.</p>
        <label class="config-import-option"><input type="checkbox" data-ghostty-import-colors/> Copy terminal colors for the current appearance</label>
        <button type="button" class="button" data-action="import-ghostty-config">Import Ghostty settings</button>
      </section>` : ""}
      ${renderConfigFields(current.baseline, current.values, Boolean(current.profile), section, current.enteringThemeName)}
      ${files ? includeFiles + renderConfigFile() : ""}
    </fieldset>
    <div class="config-commit"><p data-config-notice role="status" aria-live="polite">${escapeHtml(configNotice(current, notice))}</p><div class="config-actions">
      <button class="button button-quiet" type="button" data-action="config-discard" ${locked}>Reload / discard changes</button>
      <button class="button button-primary" type="submit" ${current.saving || !current.revision ? "disabled" : ""}>Save settings</button>
    </div></div>
  </form>`;
}

function renderConfigFile(): string {
  const { path, errors, ignored } = state.terminalConfig;
  return `<details class="config-setting-group"><summary>Ternway configuration file</summary><code class="config-path">${escapeHtml(path || "Not loaded")}</code>
    ${errors.length ? `<ul class="config-problems">${errors.map(error => `<li>${escapeHtml(error)}</li>`).join("")}</ul>` : ""}
    ${ignored.length ? `<p class="field-hint">Unsupported settings</p><ul class="config-ignored">${ignored.map(key => `<li><code>${escapeHtml(key)}</code></li>`).join("")}</ul>` : ""}
    <div class="config-actions config-file-actions"><button class="button button-quiet" type="button" data-action="open-config">Open config file</button><button class="button button-quiet" type="button" data-action="reload-config">Reload</button></div>
  </details>`;
}

export function selectConfigSection(value: string | undefined): void {
  const next = TERMINAL_SECTIONS.find(tab => tab.id === value);
  if (!next || next.id === section || editor().saving) return;
  section = next.id;
  renderSettingsDialog(true);
  root.querySelector<HTMLButtonElement>(`[data-config-section="${section}"]`)?.focus({ preventScroll: true });
}

export async function importGhosttyConfig(): Promise<void> {
  const current = editor();
  if (current.saving) return;
  const includeColors = root.querySelector<HTMLInputElement>("[data-ghostty-import-colors]")?.checked ?? false;
  current.saving = true;
  renderSettingsDialog();
  try {
    const source = await invoke<ConfigEntry[]>("import_ghostty_config");
    const theme = includeColors ? parseConfig(source.filter(entry => entry.key === "theme")).config.theme : null;
    const palette = theme ? await invoke<ConfigEntry[]>("load_theme", { name: themeName(theme, state.darkMode) }) : [];
    const imported = ghosttyConfigFields([...palette, ...source], includeColors);
    for (const [key, value] of imported) {
      current.resets.delete(key);
      current.values.set(key, value);
    }
    current.message = imported.size ? `${imported.size} settings copied into the draft. Save settings to apply them.` : "There are no compatible settings to copy.";
  } catch (error) {
    current.message = errorText(error);
  } finally {
    current.saving = false;
    renderSettingsDialog();
  }
}

export function updateConfigField(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): boolean {
  if (input.dataset.field === "config-terminal-theme") {
    const theme = updateTerminalThemeChoice(input as HTMLSelectElement);
    editor().enteringThemeName = !theme;
    if (!theme) return true;
    input = theme;
  }
  if (!input.dataset.configKey && input.dataset.field !== "config-includes") return false;
  const current = editor();
  if (current.saving || (current.profile && input.dataset.configKey && MAIN_ONLY_SETTINGS.has(input.dataset.configKey))) return true;
  if (input.dataset.configKey === "theme") current.enteringThemeName = false;
  if (input.dataset.configKey) { current.resets.delete(input.dataset.configKey); current.values.set(input.dataset.configKey, input.value); }
  else current.includes = input.value;
  current.message = "";
  const notice = root.querySelector<HTMLElement>("[data-config-notice]");
  if (notice) notice.textContent = configNotice(current, conflictNotice(current) ?? (dirty(current) ? "Unsaved changes" : "No changes"));
  return true;
}
export async function selectConfigProfile(profile: string): Promise<void> {
  const current = editor();
  if (profile === selectedProfile) return;
  if (dirty(current) && !await confirm("Discard unsaved settings before switching profiles?", { title: "Unsaved settings" })) { render(); return; }
  selectedProfile = profile;
  draft = null;
  render();
}
export async function discardConfigChanges(): Promise<void> {
  if (dirty(editor()) && !await confirm("Reload from disk and discard unsaved settings?", { title: "Reload settings" })) return;
  await loadTerminalConfig();
  draft = null;
  render();
}
export async function saveConfigForm(form: HTMLFormElement): Promise<void> {
  const current = editor();
  if (current.saving || !form.reportValidity()) return;
  // Include fields filled programmatically and assistive technology changes.
  for (const input of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("[data-config-key], [data-field='config-includes']")) { if (!input.dataset.configKey || !current.resets.has(input.dataset.configKey)) updateConfigField(input); }
  current.saving = true;
  try {
    const updates = updatesFromFields([...current.values].filter(([key]) => !current.resets.has(key) && !(current.profile && MAIN_ONLY_SETTINGS.has(key))), current.baseline);
    for (const key of current.resets) updates.push({ key, values: [] });
    if (current.includes !== current.originalIncludes) updates.push({ key: "config-file", values: current.includes.split("\n").map(line => line.trim()).filter(Boolean) });
    if (!updates.length) { current.saving = false; return; }
    render();
    await invoke("save_config_settings", { profile: current.profile || null, expectedRevision: current.revision, updates });
    await loadTerminalConfig();
    draft = null;
    editor().message = "Settings saved.";
  } catch (error) { current.message = errorText(error); }
  finally { current.saving = false; render(); }
}
export async function createConfigProfile(): Promise<void> {
  if (dirty(editor()) && !await confirm("Discard unsaved settings before creating a profile?", { title: "Unsaved settings" })) return;
  const name = await requestTextInput({ title: "New terminal profile", label: "Profile name", defaultValue: "", placeholder: "Work" });
  state.modal = "security";
  if (!name) { render(); return; }
  try {
    await invoke("create_config_profile", { name });
    await loadTerminalConfig();
    selectedProfile = name;
    section = "files";
    draft = null;
  } catch (error) { editor().message = errorText(error); }
  render();
}
export async function deleteConfigProfile(): Promise<void> {
  const current = editor();
  if (!current.profile || !await confirm(`Delete profile “${current.profile}”? Existing connections will fall back to the main settings.`, { title: "Delete terminal profile" })) return;
  try {
    await invoke("delete_config_profile", { name: current.profile, expectedRevision: current.revision });
    await loadTerminalConfig();
    selectedProfile = "";
    draft = null;
  } catch (error) { current.message = errorText(error); }
  render();
}

export function inheritConfigField(key: string): void {
  if (!CONFIG_SETTINGS.some(field => field.key === key)) return;
  const current = editor();
  if (current.saving || (current.profile && MAIN_ONLY_SETTINGS.has(key))) return;
  if (key === "theme") current.enteringThemeName = false;
  current.resets.add(key);
  current.message = "";
  const notice = root.querySelector<HTMLElement>("[data-config-notice]");
  if (notice) notice.textContent = configNotice(current, conflictNotice(current) ?? `${key}: override will be removed when saved.`);
}

/** Hot reload clean forms; a dirty form keeps every keystroke and reports conflicts. */
export function refreshConfigEditor(): void {
  const form = root.querySelector<HTMLFormElement>('[data-form="config-settings"]');
  if (!form) return;
  const current = editor();
  if (current.saving) return;
  if (dirty(current)) {
    const notice = form.querySelector<HTMLElement>("[data-config-notice]");
    const conflict = conflictNotice(current);
    if (notice && conflict) notice.textContent = configNotice(current, conflict);
    return;
  }
  const focused = form.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null;
  const picker = focused?.closest(".custom-select");
  const select = picker?.querySelector("select");
  const optionsScroll = picker?.querySelector<HTMLElement>(".custom-select-options:not([hidden])")?.scrollTop;
  const { configKey, field } = (select ?? focused)?.dataset ?? {};
  const start = focused?.selectionStart;
  const end = focused?.selectionEnd;
  const opened = [...form.querySelectorAll<HTMLDetailsElement>("details")].map(details => details.open);
  form.outerHTML = renderConfigEditor();
  const next = root.querySelector<HTMLFormElement>('[data-form="config-settings"]')!;
  next.querySelectorAll<HTMLDetailsElement>("details").forEach((details, i) => details.open = opened[i] ?? details.open);
  enhanceSelects(root, next);
  if (configKey || field) {
    const control = [...next.querySelectorAll<HTMLInputElement>("[data-config-key], [data-field]")].find(control =>
      configKey ? control.dataset.configKey === configKey : control.dataset.field === field);
    const nextPicker = select ? control?.closest<HTMLElement>(".custom-select") : null;
    if (nextPicker) {
      if (optionsScroll != null) {
        openCustomSelect(root, nextPicker, focused?.dataset.value);
        const options = nextPicker.querySelector<HTMLElement>(".custom-select-options");
        if (options && (document.activeElement as HTMLElement)?.dataset.value === focused?.dataset.value) {
          options.scrollTop = optionsScroll;
        }
      } else nextPicker.querySelector<HTMLButtonElement>(".custom-select-trigger")?.focus({ preventScroll: true });
    } else control?.focus({ preventScroll: true });
    if (control && !nextPicker && start != null && end != null) {
      try { control.setSelectionRange(start, end); } catch { /* Number inputs have no caret. */ }
    }
  }
}
