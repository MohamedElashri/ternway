import type { TerminalConfig } from "./config.ts";
import { DEFAULT_THEME_ID, LIGHT_THEME_ID, themePreset } from "./theme-presets.ts";
import { syncCustomSelect } from "./select-controls.ts";

export const INTERFACE_DENSITIES = ["compact", "default", "comfortable"] as const;
export const INTERFACE_TEXT_SIZES = ["90", "100", "110", "120", "130"] as const;
export const INTERFACE_MOTION = ["system", "reduce", "full"] as const;
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export const INTERFACE_SCALE_LEVELS = [0.8, 1, 1.2, 1.4, 1.6, 1.8, 2] as const;
export const DEFAULT_INTERFACE_SCALE = 1;
const LEGACY_SCALE_KEY = "ternway-interface-scale";
export type AppearanceField = "theme-mode" | "interface-density" | "interface-text-size" | "interface-motion";
export type ThemeMode = "system" | "manual";

export function legacyInterfaceScale(storage: Pick<Storage, "getItem">): number {
  try {
    const stored = Number(storage.getItem(LEGACY_SCALE_KEY));
    return INTERFACE_SCALE_LEVELS.find(level => level === stored) ?? DEFAULT_INTERFACE_SCALE;
  } catch { return DEFAULT_INTERFACE_SCALE; }
}

export function clearLegacyInterfaceScale(storage: Pick<Storage, "removeItem">): void {
  try { storage.removeItem(LEGACY_SCALE_KEY); } catch { /* Optional migration storage. */ }
}

export function preferredSystemTheme(config: TerminalConfig, dark: boolean): string {
  return dark ? config.appThemeDark ?? DEFAULT_THEME_ID : config.appThemeLight ?? LIGHT_THEME_ID;
}

export function selectedAppearanceThemes(config: TerminalConfig, activeTheme: string, followsSystem = config.appTheme === "system"): string[] {
  return followsSystem
    ? [preferredSystemTheme(config, false), preferredSystemTheme(config, true)]
    : [activeTheme];
}

export function appearanceSelection(config: TerminalConfig, mode?: ThemeMode): Record<AppearanceField, string> {
  return {
    "theme-mode": mode ?? (config.appTheme === "system" ? "system" : "manual"),
    "interface-density": config.interfaceDensity,
    "interface-text-size": config.interfaceTextSize,
    "interface-motion": config.interfaceMotion,
  };
}

export function applyInterfacePreferences(root: HTMLElement, config: TerminalConfig): void {
  root.dataset.interfaceDensity = config.interfaceDensity;
  root.dataset.interfaceMotion = config.interfaceMotion;
  applyInterfaceMotion(root, root.ownerDocument.defaultView?.matchMedia(REDUCED_MOTION_QUERY).matches ?? false);
  root.style.setProperty("--interface-text-scale", String(Number(config.interfaceTextSize) / 100));
}

export function applyInterfaceMotion(root: HTMLElement, systemReducesMotion: boolean): void {
  const preference = root.dataset.interfaceMotion;
  root.toggleAttribute("data-reduce-motion", preference === "reduce" || (preference !== "full" && systemReducesMotion));
}

export function syncAppearanceControls(root: HTMLElement, config: TerminalConfig, activeTheme: string, mode?: ThemeMode): void {
  const selection = appearanceSelection(config, mode);
  for (const [field, value] of Object.entries(selection)) {
    const select = root.querySelector<HTMLSelectElement>(`select[data-appearance-field="${field}"]`);
    if (!select || select.value === value) continue;
    select.value = value;
    const picker = select.closest<HTMLElement>(".custom-select");
    if (picker) syncCustomSelect(picker);
  }
  const followsSystem = selection["theme-mode"] === "system";
  const selected = selectedAppearanceThemes(config, activeTheme, followsSystem);
  for (const card of root.querySelectorAll<HTMLButtonElement>(".theme-card[data-theme-id]")) {
    const theme = themePreset(card.dataset.themeId);
    card.setAttribute("aria-pressed", String(selected.includes(theme.id)));
    if (followsSystem) card.setAttribute("aria-label", `Use ${theme.name} for ${theme.mode} mode`);
    else card.removeAttribute("aria-label");
  }
}
