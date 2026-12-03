import { findTheme, oppositeTheme, rememberTheme, restoredTheme, themePreset, THEME_STORAGE_KEY, type CustomTheme } from "./theme-presets";
import type { ColorMode } from "./theme-colors";
import { state, root } from "./state";
import { render } from "./render";
import { loadTerminalConfig, persistWorkspaceSetting } from "./terminal-config";
import { applyInterfaceFont, currentInterfaceFont, DEFAULT_INTERFACE_FONT, findInterfaceFont, type InterfaceFont } from "./interface-font";
import { applyInterfaceMotion, REDUCED_MOTION_QUERY, syncAppearanceControls, type AppearanceField } from "./interface-preferences";

let interfaceFontChangeVersion = 0;
let pendingInterfaceFontWrites = 0;
let committedInterfaceFont: InterfaceFont = DEFAULT_INTERFACE_FONT;

export async function setInterfaceFont(id: string): Promise<void> {
  const next = findInterfaceFont(id);
  const previous = currentInterfaceFont(document);
  if (!next || next.id === previous) return;
  const version = ++interfaceFontChangeVersion;
  if (!pendingInterfaceFontWrites) committedInterfaceFont = previous;
  applyInterfaceFont(document, next.id);
  pendingInterfaceFontWrites++;
  try {
    await persistWorkspaceSetting("interface-font", next.id);
    committedInterfaceFont = next.id;
  } catch (error) {
    if (version === interfaceFontChangeVersion) applyInterfaceFont(document, committedInterfaceFont);
    throw error;
  } finally {
    pendingInterfaceFontWrites--;
  }
}

let themeChangeVersion = 0;
let pendingThemeWrites = 0;
let committedTheme = state.themeId;
const requestedThemes: Partial<Record<"dark" | "light", string>> = {};

export async function setColorTheme(id: string, persist = true, focusPicker = false): Promise<void> {
  const preset = findTheme(id, state.terminalConfig.config.customThemes);
  if (!preset) return;
  const version = ++themeChangeVersion;
  if (!pendingThemeWrites) committedTheme = state.themeId;
  state.themeId = preset.id;
  state.darkMode = preset.mode === "dark";
  requestedThemes[preset.mode] = preset.id;
  render();
  if (focusPicker) root.querySelector<HTMLButtonElement>(`[data-theme-id="${preset.id}"]`)?.focus({ preventScroll: true });
  if (persist) {
    pendingThemeWrites++;
    try {
      await persistWorkspaceSetting("app-theme", preset.id);
      committedTheme = preset.id;
    } catch (error) {
      if (version === themeChangeVersion) {
        const previous = themePreset(committedTheme, state.terminalConfig.config.customThemes);
        state.themeId = previous.id;
        state.darkMode = previous.mode === "dark";
        delete requestedThemes[preset.mode];
        requestedThemes[previous.mode] = previous.id;
        rememberTheme(localStorage, previous);
        render();
        await loadTerminalConfig();
      }
      throw error;
    } finally { pendingThemeWrites--; }
    if (version !== themeChangeVersion) return;
    rememberTheme(localStorage, preset);
  } else committedTheme = preset.id;
  await loadTerminalConfig();
}
export async function toggleColorTheme(): Promise<void> {
  const customThemes = state.terminalConfig.config.customThemes;
  const current = themePreset(state.themeId, customThemes);
  requestedThemes[current.mode] = current.id;
  const opposite = current.mode === "dark" ? "light" : "dark";
  let remembered: string | null = requestedThemes[opposite] ?? null;
  try { remembered ??= localStorage.getItem(`ternway-last-${opposite}-theme`); } catch { /* optional */ }
  await setColorTheme(oppositeTheme(current, remembered, customThemes).id);
}

async function saveAppearancePreference(key: string, value: string): Promise<void> {
  try {
    await persistWorkspaceSetting(key, value);
  } finally {
    await loadTerminalConfig();
    syncAppearanceControls(root, state.terminalConfig.config, state.themeId, state.pendingThemeMode);
  }
}

let themeModeChangeVersion = 0;
export async function setAppearancePreference(field: AppearanceField, value: string): Promise<void> {
  if (field !== "theme-mode") return saveAppearancePreference(field, value);
  const version = ++themeModeChangeVersion;
  const mode = value === "system" ? "system" : "manual";
  state.pendingThemeMode = mode;
  try {
    syncAppearanceControls(root, state.terminalConfig.config, state.themeId, mode);
    await saveAppearancePreference("app-theme", mode === "system" ? "system" : state.themeId);
  } finally {
    if (version === themeModeChangeVersion) {
      state.pendingThemeMode = undefined;
      syncAppearanceControls(root, state.terminalConfig.config, state.themeId);
    }
  }
}

export async function selectAppearanceTheme(id: string): Promise<void> {
  const preset = findTheme(id, state.terminalConfig.config.customThemes);
  if (!preset) return;
  const followsSystem = state.pendingThemeMode ? state.pendingThemeMode === "system" : state.terminalConfig.config.appTheme === "system";
  if (followsSystem) await saveAppearancePreference(`app-theme-${preset.mode}`, preset.id);
  else await setColorTheme(preset.id, true, true);
}

export async function saveCustomTheme(mode: ColorMode, theme: CustomTheme): Promise<void> {
  await saveAppearancePreference(`app-custom-theme-${mode}`, JSON.stringify(theme));
}

export function refreshSystemTheme(): void {
  if (state.terminalConfig.config.appTheme === "system") void loadTerminalConfig();
}

export function watchAppearance(): void {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", refreshSystemTheme);
  const motion = window.matchMedia(REDUCED_MOTION_QUERY);
  applyInterfaceMotion(document.documentElement, motion.matches);
  motion.addEventListener("change", event => applyInterfaceMotion(document.documentElement, event.matches));
  window.addEventListener("storage", event => {
    if (state.terminalConfig.config.appTheme !== "system" && (event.key === THEME_STORAGE_KEY || event.key === null)) {
      const preset = restoredTheme(localStorage, state.terminalConfig.config.customThemes);
      if (state.themeId !== preset.id) void setColorTheme(preset.id, false);
    }
  });
}
