import { applyThemeTokens, DEFAULT_THEME_ID, findTheme, LIGHT_THEME_ID, THEME_PRESETS, themePreset, type ThemePreset } from "./theme-presets.ts";
import { escapeHtml } from "./format.ts";
import { icon } from "../icons.ts";

const MODES = ["light", "dark"] as const;
type Mode = ThemePreset["mode"];

function promptColor(theme: ThemePreset): string {
  const color = theme.terminal.brightBlue;
  return typeof color === "string" ? color : theme.chrome["accent-strong"];
}

function defaultPreview(picker: HTMLElement): void {
  const panel = picker.querySelector(".theme-options:not([hidden])");
  const card = panel?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel?.querySelector<HTMLElement>(".theme-card");
  const theme = findTheme(card?.dataset.themeId);
  if (theme) previewTheme(picker, theme);
}

function previewTheme(picker: HTMLElement, theme: ThemePreset): void {
  const preview = picker.querySelector<HTMLElement>("[data-theme-preview]")!;
  if (preview.dataset.themePreview === theme.id) return;
  applyThemeTokens(preview, theme);
  preview.style.setProperty("--preview-prompt", promptColor(theme));
  preview.dataset.themePreview = theme.id;
  preview.querySelector("[data-theme-preview-name]")!.textContent = theme.name;
}

export function showThemePickerMode(picker: HTMLElement, mode: Mode): void {
  for (const tab of picker.querySelectorAll<HTMLButtonElement>("[data-theme-picker-mode]")) {
    const active = tab.dataset.themePickerMode === mode;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of picker.querySelectorAll<HTMLElement>("[data-theme-options]")) {
    panel.hidden = panel.dataset.themeOptions !== mode;
  }
  defaultPreview(picker);
}

export function syncThemePicker(picker: HTMLElement, selectedIds: readonly string[], followsSystem: boolean): void {
  for (const card of picker.querySelectorAll<HTMLButtonElement>(".theme-card[data-theme-id]")) {
    const theme = themePreset(card.dataset.themeId);
    card.setAttribute("aria-pressed", String(selectedIds.includes(theme.id)));
    if (followsSystem) card.setAttribute("aria-label", `Use ${theme.name} for ${theme.mode} mode`);
    else card.removeAttribute("aria-label");
  }
  defaultPreview(picker);
}

export function installThemePreview(root: HTMLElement): void {
  const preview = (event: PointerEvent | FocusEvent) => {
    const card = (event.target as Element).closest<HTMLButtonElement>(".theme-card[data-theme-id]");
    const picker = card?.closest<HTMLElement>(".theme-picker");
    const theme = findTheme(card?.dataset.themeId);
    if (picker && theme) previewTheme(picker, theme);
  };
  root.addEventListener("pointerover", preview);
  root.addEventListener("focusin", preview);
}

export function renderThemePicker(selectedIds: readonly string[], followsSystem: boolean, activeMode: Mode): string {
  const initial = selectedIds.map(findTheme).find(theme => theme?.mode === activeMode)
    ?? themePreset(activeMode === "light" ? LIGHT_THEME_ID : DEFAULT_THEME_ID);
  const previewStyle = Object.entries(initial.chrome).map(([name, value]) => `--${name}:${value}`).join(";");
  return `<section class="theme-picker" aria-labelledby="theme-picker-title">
    <div class="theme-picker-head">
      <div class="settings-row-copy"><h4 id="theme-picker-title">Color theme</h4><p>Applies to the workspace and the default terminal palette. Terminal config colors take priority.</p></div>
      <div class="theme-mode-tabs" role="tablist" aria-label="Theme presets">
        ${MODES.map(mode => `<button id="theme-tab-${mode}" type="button" role="tab" data-action="theme-picker-mode" data-theme-picker-mode="${mode}" aria-controls="theme-options-${mode}" aria-selected="${mode === activeMode}" tabindex="${mode === activeMode ? 0 : -1}">${mode === "light" ? "Light" : "Dark"}</button>`).join("")}
      </div>
    </div>
    <div class="theme-grid">
      <figure class="theme-preview" data-theme-preview="${initial.id}" style="color-scheme:${initial.mode};--preview-prompt:${promptColor(initial)};${previewStyle}">
        <figcaption>Preview <strong data-theme-preview-name>${escapeHtml(initial.name)}</strong></figcaption>
        <div class="theme-preview-workspace" aria-hidden="true">
          <div class="theme-preview-connection">${icon("server")}<span>Production</span><i></i></div>
          <span class="button button-primary small-button">${icon("terminalSmall")} Connect</span>
        </div>
        <code class="theme-preview-terminal" aria-hidden="true"><b>$</b> ssh deploy@production</code>
      </figure>
      ${MODES.map(mode => `<div class="theme-options" id="theme-options-${mode}" data-theme-options="${mode}" role="tabpanel" aria-labelledby="theme-tab-${mode}"${mode === activeMode ? "" : " hidden"}>
        ${THEME_PRESETS.filter(theme => theme.mode === mode).map(({ id, name }) => `<button type="button" class="theme-card" data-action="select-color-theme" data-theme-id="${id}" aria-pressed="${selectedIds.includes(id)}"${followsSystem ? ` aria-label="Use ${escapeHtml(name)} for ${mode} mode"` : ""}>
          <span>${escapeHtml(name)}</span>${icon("check")}
        </button>`).join("")}
      </div>`).join("")}
    </div>
  </section>`;
}
