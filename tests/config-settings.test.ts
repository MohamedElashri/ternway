import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { CONFIG_SETTINGS, ghosttyConfigFields, renderConfigFields, settingValue, updatesFromFields, updateTerminalThemeChoice } from "../src/app/config-settings.ts";
import { DEFAULT_CONFIG, parseConfig } from "../src/app/config.ts";
import { applyInterfaceFont, currentInterfaceFont, findInterfaceFont, renderInterfaceFontSelect } from "../src/app/interface-font.ts";

const entries = (updates: { key: string; values: string[] }[]) => updates.flatMap(update => update.values.map((value, i) => ({ key: update.key, value, file: "test", line: i + 1 })));
test("interpreted options have GUI controls in the config form or custom theme editor", () => {
  const source = readFileSync(new URL("../src/app/config.ts", import.meta.url), "utf8");
  const ignored = new Set(["quick-terminal-screen", "quick-terminal-animation-duration", "quick-terminal-space-behavior", "shell-integration-features"]);
  const keys = [...source.matchAll(/case "([a-z-]+)"/g)].map(match => match[1]).filter(key => !ignored.has(key));
  const defined = new Set(CONFIG_SETTINGS.map(field => field.key));
  const customThemeKeys = new Set(["app-custom-theme-light", "app-custom-theme-dark"]);
  for (const key of keys) assert.ok(defined.has(key) || customThemeKeys.has(key), `Missing GUI setting: ${key}`);
  for (const key of ["background", "foreground", "cursor-color", "cursor-text", "selection-background", "selection-foreground", "palette"]) assert.ok(defined.has(key));
  assert.equal(defined.size, CONFIG_SETTINGS.length, "No duplicate controls");
});

test("settings render accessible labeled controls and escape command/environment values", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.command = '<script>alert("x")</script>';
  config.env = [["KEY", "<tag>&\"value"]];
  const dom = new JSDOM(`<form>${renderConfigFields(config)}</form>`);
  const document = dom.window.document;
  assert.equal(document.querySelectorAll("[data-config-key]").length, CONFIG_SETTINGS.filter(field => !field.key.startsWith("tools-sidebar-")).length);
  assert.equal(document.querySelector("script"), null);
  assert.equal(document.querySelector<HTMLInputElement>('[name="config:command"]')?.value, config.command);
  assert.equal(document.querySelector<HTMLTextAreaElement>('[name="config:env"]')?.value, 'KEY=<tag>&"value');
  for (const control of document.querySelectorAll<HTMLInputElement>("[data-config-key]")) assert.ok(control.labels?.length);
  dom.window.close();
});

test("saving only changed fields round-trips scalars, repeated fields, and inherited resets", () => {
  const baseline = parseConfig(entries([{ key: "font-family", values: ["Inherited"] }, { key: "palette", values: ["1=#ff0000"] }, { key: "env", values: ["OLD=keep"] }, { key: "keybind", values: ["ctrl+a=copy_to_clipboard"] }])).config;
  const fields = new Map(CONFIG_SETTINGS.map(field => [field.key, settingValue(field, baseline)]));
  assert.deepEqual(updatesFromFields(fields, baseline), []);
  fields.set("font-family", "Custom Font\nFallback");
  fields.set("env", "EDITOR=vim\nTOKEN=a=b");
  fields.set("palette", "2=#00ff00");
  fields.set("keybind", "ctrl+b=paste_from_clipboard");
  fields.set("font-size", "17");
  const updates = updatesFromFields(fields, baseline);
  assert.equal(updates.length, 5);
  const parsed = parseConfig([...entries([{ key: "env", values: ["OLD=keep"] }, { key: "font-family", values: ["Inherited"] }, { key: "palette", values: ["1=#ff0000"] }, { key: "keybind", values: ["ctrl+a=copy_to_clipboard"] }]), ...entries(updates)]);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.config.fontFamily, ["Custom Font", "Fallback"]);
  assert.deepEqual(parsed.config.env, [["EDITOR", "vim"], ["TOKEN", "a=b"]]);
  assert.deepEqual(parsed.config.colors.palette, { 2: "#00ff00" });
  assert.deepEqual(parsed.config.keybinds, ["ctrl+b=paste_from_clipboard"]);
  assert.equal(parsed.config.fontSize, 17);
  fields.set("env", "");
  assert.deepEqual(updatesFromFields(fields, baseline).find(update => update.key === "env")?.values, [""]);
});

test("the app theme is the default and built-in terminal themes are discoverable before editing colors", () => {
  const dom = new JSDOM(renderConfigFields(DEFAULT_CONFIG, undefined, false, "display"));
  const { document } = dom.window;
  const select = document.querySelector<HTMLSelectElement>('[data-field="config-terminal-theme"]')!;
  const theme = document.querySelector<HTMLInputElement>('[data-config-key="theme"]')!;
  assert.equal(select.labels?.[0].textContent, "Terminal theme");
  assert.equal(select.selectedOptions[0].textContent, "Match app theme");
  assert.equal(theme.closest<HTMLElement>("[data-config-theme-name]")?.hidden, true);
  assert.equal(theme.closest("details")?.open, true);
  assert.equal(document.querySelector('[data-config-key="font-size"]')?.closest("details")?.open, true);
  assert.equal(document.querySelector('[data-config-key="background"]')?.closest("details")?.open, false);
  assert.deepEqual(updatesFromFields([["theme", theme.value]], DEFAULT_CONFIG), []);
  const pending = new JSDOM(renderConfigFields(DEFAULT_CONFIG, undefined, false, "display", true));
  assert.equal(pending.window.document.querySelector<HTMLSelectElement>('[data-field="config-terminal-theme"]')?.value, "@custom");
  assert.equal(pending.window.document.querySelector<HTMLElement>("[data-config-theme-name]")?.hidden, false);
  pending.window.close();

  select.value = "dracula";
  assert.equal(select.selectedOptions[0].textContent, "Dracula");
  assert.equal(updateTerminalThemeChoice(select), theme);
  assert.deepEqual(updatesFromFields([["theme", theme.value]], DEFAULT_CONFIG), [{ key: "theme", values: ["dracula"] }]);
  dom.window.close();
});

test("switching terminal themes preserves Ghostty names and separate color overrides", () => {
  const name = "light:Ghostty & Light,dark:A \"Dark\" Theme";
  const saved = entries([
    { key: "theme", values: [name] },
    { key: "background", values: ["#123456"] },
    { key: "palette", values: ["42=#abcdef"] },
  ]);
  const baseline = parseConfig(saved).config;
  const dom = new JSDOM(renderConfigFields(baseline, undefined, true, "display"));
  const { document } = dom.window;
  const select = document.querySelector<HTMLSelectElement>('[data-field="config-terminal-theme"]')!;
  const theme = document.querySelector<HTMLInputElement>('[data-config-key="theme"]')!;
  const customField = theme.closest<HTMLElement>("[data-config-theme-name]")!;
  assert.equal(select.selectedOptions[0].textContent, "Theme name or light/dark pair");
  assert.equal(customField.hidden, false);
  assert.equal(theme.value, name);
  assert.equal(document.querySelector('[data-config-reset="theme"]')?.textContent, "Use inherited theme");
  const fields = () => [...document.querySelectorAll<HTMLInputElement>("[data-config-key]")].map<[string, string]>(field => [field.dataset.configKey!, field.value]);
  assert.deepEqual(updatesFromFields(fields(), baseline), []);

  select.value = "";
  assert.equal(updateTerminalThemeChoice(select), theme);
  assert.equal(customField.hidden, true);
  const updates = updatesFromFields(fields(), baseline);
  assert.deepEqual(updates, [{ key: "theme", values: [""] }]);
  const { config } = parseConfig([...saved, ...entries(updates)]);
  assert.equal(config.theme, null);
  assert.deepEqual(config.colors, baseline.colors);

  select.selectedIndex = 1;
  assert.equal(updateTerminalThemeChoice(select), null);
  assert.equal(customField.hidden, false);
  assert.equal(document.activeElement, theme);
  theme.value = "Original Custom Theme";
  assert.deepEqual(updatesFromFields(fields(), baseline), [{ key: "theme", values: [theme.value] }]);
  theme.value = "";
  const draft = new Map(fields());
  document.body.innerHTML = renderConfigFields(baseline, draft, true, "display");
  assert.equal(document.querySelector<HTMLSelectElement>('[data-field="config-terminal-theme"]')?.value, "");
  assert.deepEqual(updatesFromFields(draft, baseline), updates);
  dom.window.close();
});

test("GUI edits reject invalid values and newline injection before writing", () => {
  for (const [key, value] of [["font-size", "0"], ["font-size", "NaN"], ["background", "nope"], ["copy-on-select", "yes"], ["env", "MISSING_EQUALS"], ["command", "sh\nenv = INJECTED=1"]]) {
    assert.throws(() => updatesFromFields([[key, value]], DEFAULT_CONFIG), undefined, `${key}=${value}`);
  }
});

test("workspace preferences and repeated resets use the same config parser", () => {
  const parsed = parseConfig(entries([{ key: "app-theme", values: ["github-light"] }, { key: "interface-font", values: ["arial"] }, { key: "interface-scale", values: ["1.4"] }]));
  assert.equal(parsed.config.appTheme, "github-light");
  assert.equal(parsed.config.interfaceFont, "arial");
  assert.equal(parsed.config.interfaceScale, 1.4);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parseConfig(entries([{ key: "app-theme", values: ["unknown"] }, { key: "interface-font", values: ["unknown"] }, { key: "interface-scale", values: ["0"] }])).errors.length, 3);
  assert.equal(parseConfig(entries([{ key: "interface-font", values: ["arial", ""] }])).config.interfaceFont, "system");
});

test("appearance preferences validate theme modes, density, text size and motion in the main config", () => {
  const values = [["app-theme", "system"], ["app-theme-light", "github-light"], ["app-theme-dark", "dracula"],
    ["interface-density", "compact"], ["interface-text-size", "120"], ["interface-motion", "reduce"]] as const;
  const { config, errors } = parseConfig(entries(updatesFromFields(values.map(([key, value]) => [key, value]), DEFAULT_CONFIG)));
  assert.deepEqual(errors, []);
  assert.deepEqual([config.appTheme, config.appThemeLight, config.appThemeDark, config.interfaceDensity, config.interfaceTextSize, config.interfaceMotion], values.map(([, value]) => value));
  const invalid = [["app-theme-light", "dracula"], ["app-theme-dark", "github-light"], ["interface-density", "tiny"],
    ["interface-text-size", "190"], ["interface-motion", "off"]];
  for (const [key, value] of invalid) assert.throws(() => updatesFromFields([[key, value]], DEFAULT_CONFIG));
  const reset = parseConfig(entries([...values.map(([key, value]) => ({ key, values: [value] })), ...values.map(([key]) => ({ key, values: [""] }))]));
  assert.deepEqual(reset.config, DEFAULT_CONFIG);
});

test("profile controls disable global preferences and preserve custom config values", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.shellIntegration = "custom-shell";
  const dom = new JSDOM(renderConfigFields(config, undefined, true));
  const document = dom.window.document;
  assert.equal(document.querySelector<HTMLSelectElement>('[name="config:shell-integration"]')?.value, "custom-shell");
  assert.equal(document.querySelector<HTMLSelectElement>('[name="config:app-theme"]')?.disabled, true);
  assert.equal(document.querySelector<HTMLInputElement>('[name="config:interface-font"]')?.disabled, true);
  assert.equal(document.querySelector<HTMLInputElement>('[name="config:font-size"]')?.disabled, false);
  dom.window.close();
});

test("installed font family names persist and are escaped in both CSS and the picker", () => {
  const family = 'installed:Amiri "Book", \\Edition <Display>';
  const updates = updatesFromFields([["interface-font", family]], DEFAULT_CONFIG);
  const { config, errors } = parseConfig(entries(updates));
  assert.deepEqual(errors, []);
  assert.equal(config.interfaceFont, family);
  assert.equal(findInterfaceFont(family)?.family, '"Amiri \\"Book\\", \\\\Edition <Display>", system-ui, sans-serif');
  assert.equal(findInterfaceFont("installed:\nAnother setting = no"), undefined);
  assert.equal(findInterfaceFont("installed:Example\ninvalid"), undefined);

  const dom = new JSDOM(`<div class="interface-font-control">${renderInterfaceFontSelect("system")}</div>`);
  const document = dom.window.document;
  applyInterfaceFont(document, family);
  assert.equal(currentInterfaceFont(document), family);
  assert.equal(document.querySelector<HTMLSelectElement>("select")?.value, family);
  assert.equal(document.querySelector("[data-installed-font-option]")?.textContent, 'Amiri "Book", \\Edition <Display>');
  assert.equal(document.querySelector("display"), null);
  applyInterfaceFont(document, "verdana");
  assert.equal(document.querySelector("[data-installed-font-option]"), null);
  assert.equal(document.querySelector<HTMLSelectElement>("select")?.value, "verdana");
  dom.window.close();
});
test("Ghostty import copies compatible values and only opts into color overrides", () => {
  const entries = [
    ["font-size", "18"], ["font-family", "Mono"], ["background", "#fedcba"], ["theme", "Ghostty Dark"],
    ["adjust-underline-position", "2"], ["click-repeat-interval", "500"],
    ["window-width", "80"], ["app-theme", "dracula"], ["cursor-style", "unsupported"],
  ].map(([key, value]) => ({ key, value, file: "ghostty/config.ghostty", line: 1 }));
  const behavior = { "font-size": "18", "font-family": "Mono", "adjust-underline-position": "2", "click-repeat-interval": "500" };
  assert.deepEqual(Object.fromEntries(ghosttyConfigFields(entries, false)), behavior);
  assert.deepEqual(Object.fromEntries(ghosttyConfigFields(entries, true)), { ...behavior, background: "#fedcba" });
});
