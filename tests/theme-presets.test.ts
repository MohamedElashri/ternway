import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { DEFAULT_THEME, parseConfig, terminalTheme } from "../src/app/config.ts";
import { preferredSystemTheme } from "../src/app/interface-preferences.ts";
import { ANSI_NAMES } from "../src/app/theme-colors.ts";
import { THEME_PRESETS, THEME_STORAGE_KEY, applyThemeTokens, findTheme, matchingTerminalTheme, namedTheme, oppositeTheme, rememberTheme, restoredTheme, themePreset } from "../src/app/theme-presets.ts";
import { installThemePreview, renderThemePicker, showThemePickerMode, syncThemePicker } from "../src/app/theme-picker.ts";

function contrast(a: string, b: string): number {
  const lum = (hex: string) => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((sum,v,i) => sum+v*[.2126,.7152,.0722][i],0);
  const [dark,light] = [lum(a),lum(b)].sort((x,y)=>x-y); return (light+.05)/(dark+.05);
}
const store = (entries: Record<string,string> = {}) => {
  const values = new Map(Object.entries(entries));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key,value); } };
};
const read = (key: string, value: string) => ({ key, value, file: "config", line: 1 });

test("Ternway Dark and Light use the Graphite and Daylight palettes", () => {
  assert.equal(restoredTheme(store()).id, "ternway-dark");
  assert.equal(DEFAULT_THEME.background, "#0f1115");
  assert.equal(DEFAULT_THEME.foreground, "#e9e7e2");
  assert.equal(themePreset("github-light").terminal.background, "#ffffff");
  assert.equal(themePreset("github-dark").terminal.red, "#ff7b72");
  assert.equal(namedTheme("GitHub Dark")?.id, "github-dark");
  for (const [id, canvas, foreground, background] of [
    ["ternway-dark", "#0f1115", "#e9e7e2", "#0a0a0b"],
    ["ternway-light", "#f5f6f8", "#15171c", "#f5f5f5"],
  ]) {
    const preset = themePreset(id);
    assert.equal(preset.chrome.canvas, canvas);
    assert.equal(preset.chrome.ink, foreground);
    assert.equal(preset.chrome.accent, "#ff7a1a");
    assert.equal(preset.terminal.background, background);
    assert.equal(preset.terminal.cursor, "#ff7a1a");
    assert.ok(contrast(preset.chrome["accent-strong"], canvas) >= 4.5);
  }
  assert.equal(findTheme("unknown"), undefined);
});

test("the matching terminal uses app colors and preserves ANSI contrast", () => {
  for (const preset of THEME_PRESETS) {
    const theme = matchingTerminalTheme(preset);
    assert.equal(theme.background, preset.chrome.canvas, preset.id);
    assert.equal(theme.foreground, preset.chrome.ink, preset.id);
    const minimum = preset.id.endsWith("-high-contrast") ? 7 : 4.5;
    for (const key of ANSI_NAMES) {
      const original = String(preset.terminal[key]);
      if (contrast(original, preset.terminal.background!) >= minimum && contrast(original, theme.background!) < minimum) {
        assert.ok(contrast(String(theme[key]), theme.background!) >= minimum, `${preset.id}: ${key}`);
      } else {
        assert.equal(theme[key], original, `${preset.id}: ${key}`);
      }
    }
  }
});

test("saved default selections pick up the new palettes across manual and system mode", () => {
  const systemDefault = parseConfig([read("app-theme", "system")]).config;
  const systemSaved = parseConfig([
    read("app-theme", "system"), read("app-theme-light", "ternway-light"), read("app-theme-dark", "ternway-dark"),
  ]).config;
  for (const [mode, background] of [["light", "#f5f5f5"], ["dark", "#0a0a0b"]]) {
    const id = `ternway-${mode}`;
    const manual = parseConfig([read("app-theme", id)]).config;
    assert.equal(manual.appTheme, id);
    const presets = [
      themePreset(manual.appTheme),
      restoredTheme(store({ [THEME_STORAGE_KEY]: id })),
      restoredTheme(store({ "ternway-theme": mode })),
      themePreset(preferredSystemTheme(systemDefault, mode === "dark")),
      themePreset(preferredSystemTheme(systemSaved, mode === "dark")),
    ];
    for (const preset of presets) {
      assert.equal(preset.id, id);
      assert.equal(preset.terminal.background, background);
    }
  }
  const systemCustom = parseConfig([read("app-theme", "system"), read("app-theme-light", "github-light")]).config;
  assert.equal(preferredSystemTheme(systemCustom, false), "github-light");
});

test("all light ANSI colors remain legible on the original and matching terminal backgrounds", () => {
  for (const preset of THEME_PRESETS.filter(theme => theme.mode === "light")) {
    const threshold = preset.id.includes("high-contrast") ? 7 : 4.5;
    for (const theme of [preset.terminal, matchingTerminalTheme(preset)]) {
      for (const key of ANSI_NAMES) {
        assert.ok(contrast(String(theme[key]), theme.background!) >= threshold, `${preset.id}: ${key}`);
      }
    }
  }
});

test("all presets have complete terminal palettes, readable text and readable primary buttons", () => {
  const tokens = Object.keys(THEME_PRESETS[0].chrome).sort();
  assert.equal(THEME_PRESETS.length, 30);
  assert.equal(THEME_PRESETS.filter(theme => theme.mode === "light").length, 14);
  assert.equal(THEME_PRESETS.filter(theme => theme.mode === "dark").length, 16);
  assert.equal(new Set(THEME_PRESETS.map(theme=>theme.id)).size, THEME_PRESETS.length);
  for (const theme of THEME_PRESETS) {
    assert.deepEqual(Object.keys(theme.chrome).sort(), tokens);
    for (const color of ["black","red","green","yellow","blue","magenta","cyan","white"]) {
      assert.match(String(theme.terminal[color]), /^#[0-9a-f]{6}$/i);
      assert.match(String(theme.terminal[`bright${color[0].toUpperCase()}${color.slice(1)}`]), /^#[0-9a-f]{6}$/i);
    }
    for (const background of ["paper","canvas","canvas-deep"]) {
      for (const text of ["ink","muted","faint"]) assert.ok(contrast(theme.chrome[text],theme.chrome[background])>=4.5, `${theme.id}: ${text} on ${background}`);
    }
    for (const token of theme.pair ? ["accent", "accent-strong"] : ["accent"]) {
      assert.ok(contrast(theme.chrome["on-accent"],theme.chrome[token])>=4.5, `${theme.id}: button contrast on ${token}`);
    }
  }
});

test("preset preferences survive restoration and light/dark switches retain the chosen variants", () => {
  const storage = store(); const preset = themePreset("github-dark-dimmed");
  rememberTheme(storage,preset);
  assert.equal(restoredTheme(storage).id,preset.id);
  const light = oppositeTheme(preset); rememberTheme(storage,light);
  assert.equal(oppositeTheme(light,storage.getItem("ternway-last-dark-theme")).id,preset.id);
  assert.equal(oppositeTheme(themePreset("github-dark-high-contrast")).id,"github-light-high-contrast");
  assert.equal(oppositeTheme(themePreset("tokyo-night-day")).id, "tokyo-night");
  assert.equal(restoredTheme(store({[THEME_STORAGE_KEY]:"invalid", "ternway-theme":"light"})).id,"ternway-light");
  assert.equal(restoredTheme({getItem:()=>{throw Error("denied");}}).id,"ternway-dark");
  assert.doesNotThrow(()=>rememberTheme({setItem:()=>{throw Error("full");}},preset));
});

test("terminal config and profile colors keep priority over the selected workspace preset", () => {
  const base = themePreset("github-light").terminal;
  const configured = terminalTheme(base,{background:"#123456",palette:{1:"#abcdef"}});
  assert.equal(configured.background,"#123456"); assert.equal(configured.red,"#abcdef");
  assert.equal(base.background,"#ffffff");
});

test("picker previews presets from one mode at a time without changing the applied theme", () => {
  const dom = new JSDOM(`<main>${renderThemePicker(["github-light"], false, "light")}</main>`);
  const root=dom.window.document.querySelector("main")!;
  const picker = root.querySelector<HTMLElement>(".theme-picker")!;
  const preview = picker.querySelector<HTMLElement>("[data-theme-preview]")!;
  assert.equal(root.querySelectorAll('.theme-card').length, THEME_PRESETS.length);
  assert.equal(root.querySelectorAll('[aria-pressed="true"]').length,1);
  assert.equal((root.querySelector('[aria-pressed="true"]') as HTMLElement).dataset.themeId,"github-light");
  applyThemeTokens(root,themePreset("github-light"));
  assert.equal(root.style.getPropertyValue("--paper"),"#ffffff");
  assert.equal(root.style.colorScheme,"light");
  installThemePreview(root);
  showThemePickerMode(picker, "dark");
  assert.equal(picker.querySelector('[role="tabpanel"]:not([hidden])')?.id, "theme-options-dark");
  assert.equal(picker.querySelector('[role="tab"][tabindex="0"]')?.id, "theme-tab-dark");
  picker.querySelector<HTMLButtonElement>('[data-theme-id="github-dark"]')!.focus();
  assert.equal(preview.dataset.themePreview, "github-dark");
  assert.equal(preview.style.getPropertyValue("--paper"), "#0d1117");
  assert.equal(preview.style.colorScheme, "dark");
  assert.equal(root.style.colorScheme, "light");
  assert.equal(picker.querySelector('[aria-pressed="true"]')?.getAttribute("data-theme-id"), "github-light");
  dom.window.close();
});

test("custom palettes validate colors and inherit their preset before terminal overrides", () => {
  const value = JSON.stringify({ base: "catppuccin-latte", colors: { accent: "#663399", background: "#ffffff", red: "#aa2222", shadow: "ignored" } });
  const { config, errors } = parseConfig([read("app-theme-light", "custom-light"), read("app-custom-theme-light", value)]);
  assert.deepEqual(errors, []);
  assert.equal(config.appThemeLight, "custom-light");
  const preset = themePreset(config.appThemeLight, config.customThemes);
  assert.equal(preset.chrome.accent, "#663399");
  assert.equal(preset.chrome["term-bg"], "#ffffff");
  assert.equal(matchingTerminalTheme(preset).background, "#ffffff");
  assert.equal(preset.terminal.red, "#aa2222");
  assert.equal(preset.terminal.blue, themePreset("catppuccin-latte").terminal.blue);
  assert.equal(terminalTheme(preset.terminal, { background: "#eeeeee", palette: { 1: "#993322" } }).red, "#993322");
  assert.equal(parseConfig([read("app-custom-theme-dark", value)]).errors.length, 1);
  assert.equal(parseConfig([read("app-custom-theme-light", value.replace("#663399", "red;display:none"))]).errors.length, 1);
  assert.equal(themePreset("custom-light").id, "ternway-light");
});

test("custom app surface and text colors carry through unless the custom theme sets them separately", () => {
  const custom = { dark: { base: "ternway-dark", colors: { canvas: "#20242c", ink: "#eeeeee" } } };
  const preset = themePreset("custom-dark", custom);
  assert.equal(matchingTerminalTheme(preset).background, preset.chrome.canvas);
  assert.equal(matchingTerminalTheme(preset).foreground, preset.chrome.ink);
  const styled = themePreset("custom-dark", { dark: { ...custom.dark, colors: { ...custom.dark.colors, background: "#121212" } } });
  assert.equal(matchingTerminalTheme(styled).background, "#121212");
  assert.equal(matchingTerminalTheme(styled).foreground, "#eeeeee");
});

test("the picker updates its custom card and preview when the saved palette changes", () => {
  const dom = new JSDOM(renderThemePicker(["ternway-dark"], false, "dark"));
  const picker = dom.window.document.querySelector<HTMLElement>(".theme-picker")!;
  const preview = picker.querySelector<HTMLElement>("[data-theme-preview]")!;
  assert.equal(picker.querySelector('[data-theme-id="custom-dark"]'), null);
  syncThemePicker(picker, ["custom-dark"], false, { dark: { base: "dracula", colors: { accent: "#bb88ff" } } });
  assert.equal(preview.dataset.themePreview, "custom-dark");
  assert.equal(preview.style.getPropertyValue("--accent"), "#bb88ff");
  assert.equal(picker.querySelector('[aria-pressed="true"]')?.getAttribute("data-theme-id"), "custom-dark");
  syncThemePicker(picker, ["custom-dark"], false, { dark: { base: "dracula", colors: { accent: "#aaaaee" } } });
  assert.equal(preview.style.getPropertyValue("--accent"), "#aaaaee");
  dom.window.close();
});
