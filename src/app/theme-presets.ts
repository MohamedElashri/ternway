import data from "./theme-data.json" with { type: "json" };
import palettes from "./theme-palettes.json" with { type: "json" };
import type { TerminalTheme } from "./config.ts";
import { ANSI_NAMES, HEX_COLOR, contrast, readableColor, terminalColors, workspaceAccent, workspaceColors, type ColorMode } from "./theme-colors.ts";

export interface ThemePreset {
  id: string;
  name: string;
  mode: ColorMode;
  description: string;
  pair?: string;
  chrome: Record<string, string>;
  terminal: TerminalTheme;
}

const addedPresets: ThemePreset[] = palettes.map(palette => {
  const { id, name, mode, description, pair, background, accent, ansi } = palette;
  const foreground = readableColor(palette.foreground, [background]);
  const selectionBackground = palette["selection-background"] ?? background;
  const chrome = workspaceColors(mode as ColorMode, background, foreground, accent, ansi);
  const terminal: TerminalTheme = {
    background,
    foreground,
    cursor: palette["cursor-color"] ?? foreground,
    cursorAccent: palette["cursor-text"] ?? background,
    selectionBackground,
    selectionForeground: readableColor(palette["selection-foreground"] ?? foreground, [selectionBackground]),
  };
  ANSI_NAMES.forEach((key, index) => {
    terminal[key] = mode === "light" ? readableColor(ansi[index], [background]) : ansi[index];
  });
  return { id, name, mode: mode as ColorMode, description, pair, chrome: { ...chrome, ...terminalColors(chrome, background, foreground) }, terminal };
});

export const THEME_PRESETS = [...(data as ThemePreset[]), ...addedPresets];
export const DEFAULT_THEME_ID = "ternway-dark";
export const LIGHT_THEME_ID = "ternway-light";
export const THEME_STORAGE_KEY = "ternway-color-theme";
export const CUSTOM_THEME_IDS = { light: "custom-light", dark: "custom-dark" } as const;

/** Use the app surface and text colors with the selected preset's terminal palette. */
export function matchingTerminalTheme(preset: ThemePreset): TerminalTheme {
  if (preset.id === CUSTOM_THEME_IDS.light || preset.id === CUSTOM_THEME_IDS.dark) return preset.terminal;
  const background = preset.chrome.canvas;
  const theme: TerminalTheme = { ...preset.terminal, background, foreground: preset.chrome.ink };
  const previous = preset.terminal.background;
  if (previous && background !== previous) {
    const minimum = preset.id.endsWith("-high-contrast") ? 7 : 4.5;
    for (const key of ANSI_NAMES) {
      const color = preset.terminal[key];
      if (typeof color === "string" && contrast(color, previous) >= minimum) {
        theme[key] = readableColor(color, [background], minimum);
      }
    }
  }
  return theme;
}

const CUSTOM_COLOR_KEYS = ["canvas", "ink", "accent", "background", "foreground", ...ANSI_NAMES] as const;
export type CustomThemeColor = typeof CUSTOM_COLOR_KEYS[number];
export interface CustomTheme {
  base: string;
  colors: Partial<Record<CustomThemeColor, string>>;
}
export type CustomThemes = Partial<Record<ColorMode, CustomTheme>>;

export function parseCustomTheme(value: string, mode: ColorMode): CustomTheme | undefined {
  try {
    const theme: CustomTheme = JSON.parse(value);
    if (findTheme(theme?.base)?.mode !== mode || !theme.colors || typeof theme.colors !== "object" || Array.isArray(theme.colors)) return;
    const colors: CustomTheme["colors"] = {};
    for (const key of CUSTOM_COLOR_KEYS) {
      const color = theme.colors[key];
      if (color === undefined) continue;
      if (typeof color !== "string" || !HEX_COLOR.test(color)) return;
      colors[key] = color.toLowerCase();
    }
    return { base: theme.base, colors };
  } catch { return; }
}

export function customThemeName(mode: ColorMode): string {
  return mode === "light" ? "Custom Light" : "Custom Dark";
}

export function customThemeColors(theme: CustomTheme): Record<CustomThemeColor, string> {
  const base = themePreset(theme.base);
  const { chrome } = base;
  const terminal = matchingTerminalTheme(base);
  const ansi = Object.fromEntries(ANSI_NAMES.map(key => [key, terminal[key]])) as Record<typeof ANSI_NAMES[number], string>;
  return {
    canvas: chrome.canvas,
    ink: chrome.ink,
    accent: chrome.accent,
    background: theme.colors.canvas ?? chrome.canvas,
    foreground: theme.colors.ink ?? chrome.ink,
    ...ansi,
    ...theme.colors,
  };
}

export function customThemePreset(mode: ColorMode, theme: CustomTheme): ThemePreset {
  const base = themePreset(theme.base);
  const { canvas, ink, accent, ...terminalColorsFromDraft } = customThemeColors(theme);
  const overrides = theme.colors;
  const workspace = overrides.canvas || overrides.ink
    ? workspaceColors(mode, canvas, ink, accent, ANSI_NAMES.map(key => base.terminal[key] as string))
    : overrides.accent ? { ...base.chrome, ...workspaceAccent(accent, canvas, base.chrome.paper, base.chrome["canvas-deep"]) }
    : base.chrome;
  const background = overrides.background ?? workspace.canvas;
  const foreground = overrides.foreground ?? workspace.ink;
  const terminal = { ...base.terminal, ...terminalColorsFromDraft, background, foreground };
  if (overrides.background || overrides.foreground) {
    Object.assign(terminal, { cursor: foreground, cursorAccent: background, selectionBackground: foreground, selectionForeground: background });
  }
  const chrome = { ...workspace, ...terminalColors(workspace, background, foreground) };
  return { id: CUSTOM_THEME_IDS[mode], mode, name: customThemeName(mode), description: `Based on ${base.name}`, chrome, terminal };
}

function customMode(id: unknown): ColorMode | undefined {
  if (id === CUSTOM_THEME_IDS.light) return "light";
  if (id === CUSTOM_THEME_IDS.dark) return "dark";
}

export function findTheme(id: unknown, customThemes?: CustomThemes): ThemePreset | undefined {
  const mode = customMode(id);
  if (!mode) return THEME_PRESETS.find(theme => theme.id === id);
  const custom = customThemes?.[mode];
  if (custom) return customThemePreset(mode, custom);
}

export function themeMode(id: unknown): ColorMode | undefined {
  return customMode(id) ?? findTheme(id)?.mode;
}

export function themePreset(id: unknown, customThemes?: CustomThemes): ThemePreset {
  return findTheme(id, customThemes) ?? findTheme(customMode(id) === "light" ? LIGHT_THEME_ID : DEFAULT_THEME_ID)!;
}

export function namedTheme(name: string): ThemePreset | undefined {
  const normalize = (value: string) => value.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  const normalized = normalize(name);
  return THEME_PRESETS.find(theme => normalize(theme.name) === normalized || theme.id === normalized);
}

export function restoredTheme(storage: Pick<Storage, "getItem">, customThemes?: CustomThemes): ThemePreset {
  try {
    return findTheme(storage.getItem(THEME_STORAGE_KEY), customThemes) ?? themePreset(storage.getItem("ternway-theme") === "light" ? LIGHT_THEME_ID : DEFAULT_THEME_ID);
  } catch { return themePreset(DEFAULT_THEME_ID); }
}
export function oppositeTheme(current: ThemePreset, remembered?: string | null, customThemes?: CustomThemes): ThemePreset {
  const previous = findTheme(remembered, customThemes);
  if (previous && previous.mode !== current.mode) return previous;
  const custom = customMode(current.id);
  if (custom) return themePreset(CUSTOM_THEME_IDS[custom === "light" ? "dark" : "light"], customThemes);
  const pair = current.pair ?? (current.id.includes("high-contrast") ? `github-${current.mode === "dark" ? "light" : "dark"}-high-contrast`
    : current.id.includes("colorblind") ? `github-${current.mode === "dark" ? "light" : "dark"}-colorblind`
    : current.id === "github-dark" ? "github-light"
    : current.id === "github-light" ? "github-dark"
    : current.mode === "dark" ? LIGHT_THEME_ID : DEFAULT_THEME_ID);
  return themePreset(pair);
}
export function rememberTheme(storage: Pick<Storage, "setItem">, preset: ThemePreset): void {
  try {
    storage.setItem(THEME_STORAGE_KEY, preset.id);
    storage.setItem("ternway-theme", preset.mode);
    storage.setItem(`ternway-last-${preset.mode}-theme`, preset.id);
  } catch { /* An unavailable preference store must not block a live preview. */ }
}
export function applyThemeTokens(root: HTMLElement, preset: ThemePreset): void {
  for (const [name, value] of Object.entries(preset.chrome)) {
    const property = `--${name}`;
    if (root.style.getPropertyValue(property) !== value) root.style.setProperty(property, value);
  }
  if (root.style.colorScheme !== preset.mode) root.style.colorScheme = preset.mode;
}
