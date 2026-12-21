import { icon } from "../icons";
import { currentInterfaceFont, renderInterfaceFontSelect } from "./interface-font";
import { appearanceSelection, INTERFACE_DENSITIES, INTERFACE_MOTION, INTERFACE_TEXT_SIZES, selectedAppearanceThemes, type AppearanceField } from "./interface-preferences";
import { DEFAULT_INTERFACE_SCALE, INTERFACE_SCALE_LEVELS, platform, state } from "./state";
import { ANSI_NAMES, type ColorMode } from "./theme-colors";
import { customThemeColors, customThemeName, customThemePreset, THEME_PRESETS, themePreset, type CustomTheme, type CustomThemeColor } from "./theme-presets";
import { renderThemePicker, renderThemePreview } from "./theme-picker";

export const APPEARANCE_PAGES = [["themes", "Themes"], ["interface", "Interface"]] as const;
export type AppearancePage = typeof APPEARANCE_PAGES[number][0];
export interface CustomThemeEditor {
  mode: ColorMode;
  draft: CustomTheme;
  saving?: boolean;
}

export function renderAppearance(): string {
  const page = state.appearancePage;
  return `<section class="settings-group appearance-page" id="settings-appearance" tabindex="-1" aria-labelledby="settings-appearance-title">
    <div class="appearance-header">
      <h3 id="settings-appearance-title">Appearance</h3>
      <div class="appearance-tabs" role="tablist" aria-label="Appearance sections">
        ${APPEARANCE_PAGES.map(([id, label]) => `<button id="appearance-tab-${id}" type="button" role="tab" data-action="appearance-page" data-appearance-page="${id}" aria-controls="appearance-panel-${id}" aria-selected="${page === id}" tabindex="${page === id ? 0 : -1}">${label}</button>`).join("")}
      </div>
    </div>
    ${APPEARANCE_PAGES.map(([id]) => `<div id="appearance-panel-${id}" class="appearance-panel" role="tabpanel" aria-labelledby="appearance-tab-${id}"${page === id ? "" : " hidden"}>
      ${page === id ? id === "themes" ? renderThemes() : renderInterface() : ""}
    </div>`).join("")}
  </section>`;
}

function appearanceRow(field: AppearanceField, label: string, help: string, values: readonly string[], labels: readonly string[]): string {
  const selected = appearanceSelection(state.terminalConfig.config, state.pendingThemeMode)[field];
  return `<div class="settings-row">
    <div class="settings-row-copy"><h4>${label}</h4><p>${help}</p></div>
    <div class="appearance-control"><select aria-label="${label}" data-appearance-field="${field}">${values.map((value, i) => `<option value="${value}" ${value === selected ? "selected" : ""}>${labels[i]}</option>`).join("")}</select></div>
  </div>`;
}

function renderThemes(): string {
  if (state.customThemeEditor) return renderCustomThemeEditor(state.customThemeEditor);
  const config = state.terminalConfig.config;
  const followsSystem = appearanceSelection(config, state.pendingThemeMode)["theme-mode"] === "system";
  const activeMode = state.themePickerMode ?? themePreset(state.themeId, config.customThemes).mode;
  return `<div class="appearance-theme-mode">
    ${appearanceRow("theme-mode", "Theme mode", "Follow your system with a theme for each mode, or keep one theme active.", ["manual", "system"], ["Choose a theme", "Follow system"])}
  </div>
  ${renderThemePicker(selectedAppearanceThemes(config, state.themeId, followsSystem), followsSystem, activeMode, config.customThemes)}
  <p class="appearance-note">The terminal follows these colors by default. Choose a separate theme in Terminal settings.</p>`;
}

function renderInterface(): string {
  const scale = state.interfaceScale;
  const scaleIndex = INTERFACE_SCALE_LEVELS.indexOf(scale as typeof INTERFACE_SCALE_LEVELS[number]);
  return `<section class="appearance-section" aria-labelledby="appearance-typography">
    <h4 id="appearance-typography">Typography</h4>
    <div class="settings-row">
      <div class="settings-row-copy"><h4>Interface font</h4><p>Choose the font for menus, panels and settings.</p></div>
      <div class="interface-font-actions">
        <div class="interface-font-control">${renderInterfaceFontSelect(currentInterfaceFont(document))}</div>
        <button type="button" class="button button-quiet" data-action="browse-interface-fonts" aria-controls="installed-interface-fonts" aria-expanded="false">Browse installed fonts</button>
      </div>
      <div id="installed-interface-fonts" class="installed-font-picker" data-installed-fonts hidden>
        <input type="search" data-field="installed-font-search" data-installed-font-search placeholder="Search installed fonts…" aria-label="Search installed fonts" />
        <p data-installed-font-status role="status"></p>
        <div class="installed-font-list" data-installed-font-list role="group" aria-label="Installed font families"></div>
      </div>
    </div>
    ${appearanceRow("interface-text-size", "Interface text size", "Resize text in menus, panels and settings.", INTERFACE_TEXT_SIZES, INTERFACE_TEXT_SIZES.map(size => `${size}%`))}
  </section>
  <section class="appearance-section" aria-labelledby="appearance-layout">
    <h4 id="appearance-layout">Layout and motion</h4>
    ${appearanceRow("interface-density", "Interface density", "Adjust spacing in lists, toolbars and settings.", INTERFACE_DENSITIES, ["Compact", "Default", "Comfortable"])}
    <div class="settings-row">
      <div class="settings-row-copy"><h4>Interface scale</h4><p>Resize the interface. Use ${platform === "macos" ? "Command" : "Ctrl"} +/− or 0 outside the terminal.</p></div>
      <div class="interface-scale-control" role="group" aria-label="Interface scale">
        <button class="icon-button" type="button" data-action="interface-scale-decrease" aria-label="Decrease interface scale" ${scaleIndex <= 0 ? "disabled" : ""}>${icon("minus")}</button>
        <output data-interface-scale-value aria-live="polite">${Math.round(scale * 100)}%</output>
        <button class="icon-button" type="button" data-action="interface-scale-increase" aria-label="Increase interface scale" ${scaleIndex >= INTERFACE_SCALE_LEVELS.length - 1 ? "disabled" : ""}>${icon("plus")}</button>
        <button class="button button-quiet scale-reset" type="button" data-action="interface-scale-reset" ${scale === DEFAULT_INTERFACE_SCALE ? "disabled" : ""}>Reset</button>
      </div>
    </div>
    ${appearanceRow("interface-motion", "Interface motion", "Control animations and transitions.", INTERFACE_MOTION, ["Follow system", "Reduce motion", "Full motion"])}
  </section>`;
}

function renderCustomThemeEditor({ mode, draft, saving }: CustomThemeEditor): string {
  const colors = customThemeColors(draft);
  const preset = customThemePreset(mode, draft);
  colors.background = preset.terminal.background ?? colors.background;
  colors.foreground = preset.terminal.foreground ?? colors.foreground;
  const paint = (key: CustomThemeColor, label: string) => `<label class="theme-color-field">
    <input type="color" data-theme-color="${key}" value="${colors[key]}"><span>${label}</span>
  </label>`;
  return `<form class="custom-theme-editor" data-form="custom-theme">
    <div class="custom-theme-header"><h4 tabindex="-1" data-theme-editor-heading>${customThemeName(mode)}</h4></div>
    ${renderThemePreview(preset)}
    <fieldset class="custom-theme-fields" data-theme-editor-fields${saving ? " disabled" : ""}>
      <label class="field custom-theme-base"><span>Start from a preset</span>
        <select data-theme-base aria-describedby="custom-theme-base-hint">${THEME_PRESETS.filter(theme => theme.mode === mode).map(theme => `<option value="${theme.id}" ${theme.id === draft.base ? "selected" : ""}>${theme.name}</option>`).join("")}</select>
        <small id="custom-theme-base-hint">Choosing a preset resets the draft colors.</small>
      </label>
      <div class="custom-theme-groups">
        <fieldset><legend>Workspace</legend><div class="theme-color-list">${paint("canvas", "Background")}${paint("ink", "Text")}${paint("accent", "Accent")}</div></fieldset>
        <fieldset><legend>Terminal</legend><div class="theme-color-list">${paint("background", "Background")}${paint("foreground", "Text")}</div></fieldset>
      </div>
      <details class="custom-theme-ansi"><summary>Terminal ANSI colors</summary>
        <div class="theme-color-list">${ANSI_NAMES.map(key => paint(key, key.replace(/^bright/, "Bright ").replace(/^./, char => char.toUpperCase()))).join("")}</div>
      </details>
    </fieldset>
    <div class="custom-theme-footer">
      <button type="button" class="button button-quiet" data-action="cancel-custom-theme">Cancel</button>
      <button type="submit" class="button button-primary"${saving ? " disabled" : ""}>Save theme</button>
    </div>
  </form>`;
}
