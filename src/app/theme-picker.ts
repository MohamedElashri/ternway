import { applyThemeTokens, CUSTOM_THEME_IDS, DEFAULT_THEME_ID, findTheme, LIGHT_THEME_ID, matchingTerminalTheme, THEME_PRESETS, themePreset, type CustomThemes, type ThemePreset } from "./theme-presets.ts";
import { terminalColors, type ColorMode } from "./theme-colors.ts";
import { escapeHtml } from "./format.ts";
import { icon } from "../icons.ts";

const MODES = ["light", "dark"] as const;
const PREVIEW_COLORS = ["red", "green", "yellow", "blue", "magenta", "cyan"] as const;

function previewColors(theme: ThemePreset): Record<string, string> {
  const terminal = matchingTerminalTheme(theme);
  const tokens = { ...theme.chrome, ...terminalColors(theme.chrome, terminal.background!, terminal.foreground!) };
  for (const name of PREVIEW_COLORS) tokens[`preview-${name}`] = String(terminal[name]);
  return tokens;
}

export function previewTheme(preview: HTMLElement, theme: ThemePreset): void {
  applyThemeTokens(preview, { ...theme, chrome: previewColors(theme) });
  preview.dataset.themePreview = theme.id;
  preview.querySelector("[data-theme-preview-name]")!.textContent = theme.name;
}

export function renderThemePreview(theme: ThemePreset): string {
  const style = Object.entries(previewColors(theme)).map(([name, value]) => `--${name}:${value}`).join(";");
  return `<figure class="theme-preview" data-theme-preview="${theme.id}" style="color-scheme:${theme.mode};${style}">
    <figcaption>Preview <strong data-theme-preview-name>${escapeHtml(theme.name)}</strong></figcaption>
    <div class="theme-preview-content" aria-hidden="true">
      <div class="theme-preview-workspace">
        <div class="theme-preview-connection">${icon("server")}<span>Production</span><i></i></div>
        <span class="button button-primary small-button">${icon("terminalSmall")} Connect</span>
      </div>
      <code class="theme-preview-terminal"><span><b>$</b> ssh deploy@production</span><span class="theme-preview-colors">${PREVIEW_COLORS.map(color => `<i style="background:var(--preview-${color})"></i>`).join("")}</span></code>
    </div>
  </figure>`;
}

function defaultPreview(picker: HTMLElement, customThemes: CustomThemes): void {
  const panel = picker.querySelector(".theme-options:not([hidden])");
  const card = panel?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel?.querySelector<HTMLElement>(".theme-card");
  const theme = findTheme(card?.dataset.themeId, customThemes);
  if (theme) previewTheme(picker.querySelector<HTMLElement>("[data-theme-preview]")!, theme);
}

function customThemeButton(picker: HTMLElement, mode: ColorMode, customThemes: CustomThemes): void {
  const editor = picker.querySelector<HTMLButtonElement>("[data-action='edit-custom-theme']")!;
  editor.dataset.themeMode = mode;
  editor.textContent = customThemes[mode] ? "Edit custom theme" : "Create custom theme";
}

export function showThemePickerMode(picker: HTMLElement, mode: ColorMode, customThemes: CustomThemes = {}): void {
  for (const tab of picker.querySelectorAll<HTMLButtonElement>("[data-theme-picker-mode]")) {
    const active = tab.dataset.themePickerMode === mode;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of picker.querySelectorAll<HTMLElement>("[data-theme-options]")) {
    panel.hidden = panel.dataset.themeOptions !== mode;
  }
  customThemeButton(picker, mode, customThemes);
  defaultPreview(picker, customThemes);
}

function renderThemeCard(theme: ThemePreset, selected: boolean, followsSystem: boolean): string {
  const { id, name, mode, chrome } = theme;
  const terminal = matchingTerminalTheme(theme);
  return `<button type="button" class="theme-card" data-action="select-color-theme" data-theme-id="${id}" aria-pressed="${selected}"${followsSystem ? ` aria-label="Use ${escapeHtml(name)} for ${mode} mode"` : ""}>
    <span class="theme-swatch" aria-hidden="true" style="--swatch-bg:${terminal.background};--swatch-fg:${terminal.foreground};--swatch-accent:${chrome.accent}"></span>
    <span>${escapeHtml(name)}</span>${icon("check")}
  </button>`;
}

export function syncThemePicker(picker: HTMLElement, selectedIds: readonly string[], followsSystem: boolean, customThemes: CustomThemes): void {
  for (const mode of MODES) {
    const slot = picker.querySelector<HTMLElement>(`[data-custom-theme-slot="${mode}"]`)!;
    const custom = findTheme(CUSTOM_THEME_IDS[mode], customThemes);
    const signature = JSON.stringify(customThemes[mode] ?? null);
    if (slot.dataset.palette !== signature) {
      slot.innerHTML = custom ? renderThemeCard(custom, selectedIds.includes(custom.id), followsSystem) : "";
      slot.dataset.palette = signature;
    }
  }
  for (const card of picker.querySelectorAll<HTMLButtonElement>(".theme-card[data-theme-id]")) {
    const theme = themePreset(card.dataset.themeId, customThemes);
    card.setAttribute("aria-pressed", String(selectedIds.includes(theme.id)));
    if (followsSystem) card.setAttribute("aria-label", `Use ${theme.name} for ${theme.mode} mode`);
    else card.removeAttribute("aria-label");
  }
  const activeMode = picker.querySelector<HTMLElement>(".theme-options:not([hidden])")?.dataset.themeOptions as ColorMode;
  customThemeButton(picker, activeMode, customThemes);
  defaultPreview(picker, customThemes);
}

export function installThemePreview(root: HTMLElement, customThemes: () => CustomThemes = () => ({})): void {
  const preview = (event: PointerEvent | FocusEvent) => {
    const card = (event.target as Element).closest<HTMLButtonElement>(".theme-card[data-theme-id]");
    const figure = card?.closest(".theme-picker")?.querySelector<HTMLElement>("[data-theme-preview]");
    const theme = findTheme(card?.dataset.themeId, customThemes());
    if (figure && theme) previewTheme(figure, theme);
  };
  root.addEventListener("pointerover", preview);
  root.addEventListener("focusin", preview);
}

export function renderThemePicker(selectedIds: readonly string[], followsSystem: boolean, activeMode: ColorMode, customThemes: CustomThemes = {}): string {
  const initial = selectedIds.map(id => findTheme(id, customThemes)).find(theme => theme?.mode === activeMode)
    ?? themePreset(activeMode === "light" ? LIGHT_THEME_ID : DEFAULT_THEME_ID);
  return `<section class="theme-picker" aria-label="Color themes">
    ${renderThemePreview(initial)}
    <div class="theme-picker-head">
      <div class="theme-mode-tabs" role="tablist" aria-label="Theme presets">
        ${MODES.map(mode => `<button id="theme-tab-${mode}" type="button" role="tab" data-action="theme-picker-mode" data-theme-picker-mode="${mode}" aria-controls="theme-options-${mode}" aria-selected="${mode === activeMode}" tabindex="${mode === activeMode ? 0 : -1}">${mode === "light" ? "Light" : "Dark"}</button>`).join("")}
      </div>
      <button type="button" class="button button-quiet" data-action="edit-custom-theme" data-theme-mode="${activeMode}">${customThemes[activeMode] ? "Edit custom theme" : "Create custom theme"}</button>
    </div>
    ${MODES.map(mode => {
      const custom = findTheme(CUSTOM_THEME_IDS[mode], customThemes);
      return `<div class="theme-options" id="theme-options-${mode}" data-theme-options="${mode}" role="tabpanel" aria-labelledby="theme-tab-${mode}"${mode === activeMode ? "" : " hidden"}>
        ${THEME_PRESETS.filter(theme => theme.mode === mode).map(theme => renderThemeCard(theme, selectedIds.includes(theme.id), followsSystem)).join("")}
        <div class="custom-theme-slot" data-custom-theme-slot="${mode}" data-palette="${escapeHtml(JSON.stringify(customThemes[mode] ?? null))}">${custom ? renderThemeCard(custom, selectedIds.includes(custom.id), followsSystem) : ""}</div>
      </div>`;
    }).join("")}
  </section>`;
}
