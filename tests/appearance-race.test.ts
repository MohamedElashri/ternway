import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { JSDOM } from "jsdom";
import * as themes from "../src/app/theme-presets.ts";
import * as config from "../src/app/config.ts";
import * as fonts from "../src/app/interface-font.ts";
import * as preferences from "../src/app/interface-preferences.ts";

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

/** Load the actual application modules with only their desktop/DOM boundaries replaced. */
function fixture() {
  const dom = new JSDOM('<main id="app"></main>', { url: 'https://ternway.test' });
  const storage = dom.window.localStorage;
  themes.rememberTheme(storage, themes.themePreset('github-dark-dimmed'));
  const state = { themeId: 'github-dark-dimmed', darkMode: true, interfaceScale: 1,
    terminalConfig: { config: structuredClone(config.DEFAULT_CONFIG), theme: {} as config.TerminalTheme,
      profiles: new Map<string, { theme: config.TerminalTheme }>(), errors: [] } };
  const root = dom.window.document.querySelector<HTMLElement>('main')!;
  const mediaQuery = () => Object.assign(new dom.window.EventTarget(), { matches: false });
  const colorScheme = mediaQuery(), motion = mediaQuery();
  dom.window.matchMedia = (query: string) => query === preferences.REDUCED_MOTION_QUERY ? motion : colorScheme;
  const setSystemDark = (value: boolean) => {
    colorScheme.matches = value;
    colorScheme.dispatchEvent(new dom.window.Event('change'));
  };
  const setSystemReducedMotion = (value: boolean) => {
    motion.matches = value;
    motion.dispatchEvent(Object.assign(new dom.window.Event('change'), { matches: value }));
  };
  const writes: { key: string; value: string; finish: ReturnType<typeof deferred> }[] = [];
  const reads: string[] = [], renders: string[] = [];
  const settings = new Map([['app-theme', state.themeId], ['interface-font', 'system']]);
  const profiles: { name: string; revision: string; includes: string[]; entries: config.ConfigEntry[] }[] = [];
  let desktopDark: boolean | null = null;
  const invoke = async (command: string, args?: { key: string; value: string; name?: string }) => {
    if (command === 'load_config') {
      reads.push(settings.get('app-theme')!);
      return { path: 'fixture', revision: String(writes.length), includes: [], errors: [], profiles,
        entries: [...settings].map(([key, value], i) => ({ file: 'fixture', line: i + 1, key, value })) };
    }
    if (command === 'save_workspace_preference') {
      const { key, value } = args!;
      const write = { key, value, finish: deferred() };
      writes.push(write);
      await write.finish.promise;
      settings.set(key, write.value);
      return;
    }
    if (command === 'system_prefers_dark') return desktopDark;
    if (command === 'load_theme' && args?.name === 'External theme') {
      return [{ file: 'theme fixture', line: 1, key: 'background', value: '#123456' }];
    }
    throw Error(`Unexpected IPC: ${command}`);
  };
  const dependencies: Record<string, unknown> = {
    './theme-presets': themes, './config': config, './interface-font': fonts, '@tauri-apps/api/core': { invoke },
    './interface-preferences': preferences,
    './state': { state, root, platform: 'linux', quickMode: true },
    './render': { render: () => { renders.push(state.themeId); root.dataset.colorTheme = state.themeId; } },
    './command-client': { errorText: String },
    './keybindings': { LINUX_DEFAULTS: [], MACOS_DEFAULTS: [], parseKeybindings: () => [], quickTerminalShortcut: () => '' },
    './terminal': { applyTerminalAppearance: () => {} },
    './toasts': { setInterfaceScale: async (scale: number) => { state.interfaceScale = scale; }, waitForInterfaceScaleChanges: async () => {}, showToast: () => {} },
    './sidebar-layout': { configureSidebarLayout: () => {} },
    './window-config': { applyWindowConfig: async () => {} }, './updater': { configureAutomaticUpdates: () => {} },
  };
  function load(name: string): Record<string, (...args: any[]) => Promise<void>> {
    const source = readFileSync(new URL(`../src/app/${name}.ts`, import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    const module = { exports: {} };
    runInNewContext(compiled, { module, exports: module.exports, localStorage: storage,
      window: dom.window, document: dom.window.document, console,
      require: (id: string) => { assert.ok(id in dependencies, `Unexpected import: ${id}`); return dependencies[id]; } }, { filename: name });
    return module.exports;
  }
  const terminal = load('terminal-config');
  dependencies['./terminal-config'] = terminal;
  const appearance = load('appearance');
  return { dom, state, root, writes, reads, renders, storage, terminal, appearance, settings, profiles, setSystemDark, setSystemReducedMotion,
    setDesktopDark: (value: boolean) => { desktopDark = value; void appearance.refreshSystemTheme(); },
    savedTheme: () => settings.get('app-theme'), savedFont: () => settings.get('interface-font') };
}

test('system theme switches live between preferred palettes and keeps the manual choice in storage', async () => {
  const f = fixture();
  try {
    f.settings.set('app-theme', 'system');
    f.settings.set('app-theme-light', 'github-light-high-contrast');
    f.settings.set('app-theme-dark', 'dracula');
    f.appearance.watchAppearance();
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.themeId, 'github-light-high-contrast');
    assert.equal(f.state.terminalConfig.theme.background, themes.themePreset('github-light-high-contrast').chrome.canvas);
    f.setSystemDark(true);
    await tick();
    assert.equal(f.root.dataset.colorTheme, 'dracula');
    assert.equal(f.state.terminalConfig.theme.background, themes.themePreset('dracula').chrome.canvas);
    assert.equal(f.storage.getItem(themes.THEME_STORAGE_KEY), 'github-dark-dimmed');
    const manual = f.appearance.setAppearancePreference('theme-mode', 'manual');
    await tick();
    f.writes[0].finish.resolve();
    await manual;
    f.setSystemDark(false);
    await tick();
    assert.equal(f.root.dataset.colorTheme, 'dracula');
    assert.equal(f.savedTheme(), 'dracula');
  } finally { f.dom.window.close(); }
});

test('named and per-color overrides take priority and a profile can reset the inherited theme', async () => {
  const f = fixture();
  try {
    f.settings.set('theme', 'light:External theme,dark:GitHub Dark');
    f.profiles.push({
      name: 'Match', revision: '1', includes: [],
      entries: [{ file: 'profile fixture', line: 1, key: 'theme', value: '' }],
    });
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.terminalConfig.theme.background, themes.themePreset('github-dark').terminal.background);
    assert.equal(f.state.terminalConfig.profiles.get('Match')?.theme.background, themes.themePreset('github-dark-dimmed').chrome.canvas);
    f.settings.set('app-theme', 'ternway-light');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.terminalConfig.theme.background, '#123456');
    assert.equal(f.state.terminalConfig.profiles.get('Match')?.theme.background, themes.themePreset('ternway-light').chrome.canvas);
    f.settings.set('background', '#101820');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.terminalConfig.theme.background, '#101820');
    assert.equal(f.state.terminalConfig.profiles.get('Match')?.theme.background, '#101820');
  } finally { f.dom.window.close(); }
});

test('system motion changes update the interface immediately and respect explicit overrides', async () => {
  const f = fixture();
  try {
    const root = f.dom.window.document.documentElement;
    const reduced = () => root.hasAttribute('data-reduce-motion');
    f.appearance.watchAppearance();
    assert.equal(reduced(), false);
    f.setSystemReducedMotion(true);
    assert.equal(reduced(), true);
    f.settings.set('interface-motion', 'full');
    await f.terminal.loadTerminalConfig();
    assert.equal(reduced(), false);
    f.setSystemReducedMotion(false);
    f.setSystemReducedMotion(true);
    assert.equal(reduced(), false);
    f.settings.set('interface-motion', 'reduce');
    await f.terminal.loadTerminalConfig();
    f.setSystemReducedMotion(false);
    assert.equal(reduced(), true);
    f.settings.set('interface-motion', 'system');
    await f.terminal.loadTerminalConfig();
    assert.equal(reduced(), false);
  } finally { f.dom.window.close(); }
});

test('zoom uses legacy storage until the config takes over, then clearing the setting restores 100%', async () => {
  const f = fixture();
  try {
    f.storage.setItem('ternway-interface-scale', '1.2');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.interfaceScale, 1.2);
    f.settings.set('interface-scale', '1.4');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.interfaceScale, 1.4);
    assert.equal(f.storage.getItem('ternway-interface-scale'), null);
    f.settings.delete('interface-scale');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.interfaceScale, 1);
    assert.equal(preferences.legacyInterfaceScale(f.storage), 1);

    f.storage.setItem('ternway-interface-scale', '1.6');
    f.settings.set('interface-scale', '');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.interfaceScale, 1);
    assert.equal(f.storage.getItem('ternway-interface-scale'), null);
  } finally { f.dom.window.close(); }
});

test('a forced native window theme does not override the system color scheme', async () => {
  const f = fixture();
  try {
    f.settings.set('app-theme', 'system');
    f.settings.set('window-theme', 'dark');
    f.setSystemDark(true);
    f.setDesktopDark(false);
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.themeId, 'ternway-light');
    f.setDesktopDark(true);
    await tick();
    assert.equal(f.state.themeId, 'ternway-dark');
    f.setDesktopDark(false);
    await tick();
    assert.equal(f.state.themeId, 'ternway-light');
  } finally { f.dom.window.close(); }
});

test('a saved custom palette reloads in system mode and updates an active theme with the same ID', async () => {
  const f = fixture();
  try {
    f.settings.set('app-theme', 'system');
    f.settings.set('app-theme-dark', 'custom-dark');
    f.settings.set('app-custom-theme-dark', JSON.stringify({ base: 'catppuccin-mocha', colors: { background: '#101820' } }));
    f.setSystemDark(true);
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.themeId, 'custom-dark');
    assert.equal(f.state.terminalConfig.theme.background, '#101820');
    const saved = f.appearance.saveCustomTheme('dark', { base: 'catppuccin-mocha', colors: { background: '#223344' } });
    await tick();
    assert.equal(f.writes[0].key, 'app-custom-theme-dark');
    assert.equal(f.state.terminalConfig.theme.background, '#101820');
    f.writes[0].finish.resolve();
    await saved;
    assert.equal(f.savedTheme(), 'system');
    assert.equal(f.root.dataset.colorTheme, 'custom-dark');
    assert.equal(f.state.terminalConfig.theme.background, '#223344');
    assert.equal(f.dom.window.document.documentElement.style.getPropertyValue('--term-bg'), '#223344');
  } finally { f.dom.window.close(); }
});

test('fast palette picks after switching to manual mode stay manual through redraws', async () => {
  const f = fixture();
  try {
    f.settings.set('app-theme', 'system');
    f.settings.set('app-theme-light', 'github-light-high-contrast');
    await f.terminal.loadTerminalConfig();
    const mode = f.appearance.setAppearancePreference('theme-mode', 'manual');
    const first = f.appearance.selectAppearanceTheme('github-light');
    const second = f.appearance.selectAppearanceTheme('github-light-colorblind');
    for (const value of ['github-light-high-contrast', 'github-light', 'github-light-colorblind']) {
      await tick();
      const last = f.writes.at(-1)!;
      assert.equal(last.key, 'app-theme');
      assert.equal(last.value, value);
      last.finish.resolve();
    }
    await Promise.all([mode, first, second]);
    assert.equal(f.savedTheme(), 'github-light-colorblind');
    assert.equal(f.settings.get('app-theme-light'), 'github-light-high-contrast');
    assert.equal(f.state.themeId, 'github-light-colorblind');
  } finally { f.dom.window.close(); }
});

test('removing the system theme config restores the last manual palette immediately', async () => {
  const f = fixture();
  try {
    f.settings.set('app-theme', 'system');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.state.themeId, 'ternway-light');
    f.settings.delete('app-theme');
    await f.terminal.loadTerminalConfig();
    assert.equal(f.root.dataset.colorTheme, 'github-dark-dimmed');
  } finally { f.dom.window.close(); }
});

test('two immediate theme toggles return to the original variant while their writes remain pending', async () => {
  const f = fixture();
  try {
    const first = f.appearance.toggleColorTheme();
    assert.equal(f.state.themeId, 'ternway-light');
    const second = f.appearance.toggleColorTheme();
    assert.equal(f.state.themeId, 'github-dark-dimmed');
    assert.deepEqual(f.renders, ['ternway-light', 'github-dark-dimmed']);
    await tick();
    assert.equal(f.writes.length, 1);
    const watcher = f.terminal.loadTerminalConfig();
    await tick();
    assert.equal(f.reads.length, 0, 'watcher must not read the intermediate saved preference');
    f.writes[0].finish.resolve();
    await tick();
    assert.equal(f.writes.length, 2);
    assert.equal(f.storage.getItem(themes.THEME_STORAGE_KEY), 'github-dark-dimmed', 'intermediate light choice must not publish a cross-window storage event');
    assert.equal(f.state.themeId, 'github-dark-dimmed');
    f.writes[1].finish.resolve();
    await Promise.all([first, second, watcher]);
    assert.equal(f.savedTheme(), 'github-dark-dimmed');
    assert.equal(f.state.themeId, 'github-dark-dimmed');
    assert.equal(f.root.dataset.colorTheme, 'github-dark-dimmed');
  } finally { f.dom.window.close(); }
});

test('a failed latest theme choice rolls back to the preceding successful write', async () => {
  const f = fixture();
  try {
    const first = f.appearance.setColorTheme('github-light');
    const failed = f.appearance.setColorTheme('dracula');
    const rejection = assert.rejects(failed, /disk unavailable/);
    await tick();
    f.writes[0].finish.resolve();
    await tick();
    f.writes[1].finish.reject(Error('disk unavailable'));
    await Promise.all([first, rejection]);
    assert.equal(f.savedTheme(), 'github-light');
    assert.equal(f.state.themeId, 'github-light');
    assert.equal(f.state.darkMode, false);
    assert.equal(f.state.terminalConfig.config.appTheme, 'github-light');
    assert.equal(f.storage.getItem(themes.THEME_STORAGE_KEY), 'github-light');
  } finally { f.dom.window.close(); }
});

test('a superseded failed write cannot roll back a newer optimistic theme', async () => {
  const f = fixture();
  try {
    const failed = f.appearance.setColorTheme('github-light');
    const rejection = assert.rejects(failed, /disk unavailable/);
    const latest = f.appearance.setColorTheme('dracula');
    await tick();
    f.writes[0].finish.reject(Error('disk unavailable'));
    await tick();
    assert.equal(f.state.themeId, 'dracula');
    f.writes[1].finish.resolve();
    await Promise.all([rejection, latest]);
    assert.equal(f.savedTheme(), 'dracula');
    assert.equal(f.state.themeId, 'dracula');
  } finally { f.dom.window.close(); }
});

test('a failed interface font change restores the latest saved choice without changing terminal fonts', async () => {
  const f = fixture();
  const document = f.dom.window.document;
  try {
    const first = f.appearance.setInterfaceFont('georgia');
    const failed = f.appearance.setInterfaceFont('arial');
    const rejection = assert.rejects(failed, /disk unavailable/);
    assert.equal(fonts.currentInterfaceFont(document), 'arial');
    await tick();
    assert.equal(f.writes.length, 1);
    const watcher = f.terminal.loadTerminalConfig();
    f.writes[0].finish.resolve();
    await tick();
    assert.equal(fonts.currentInterfaceFont(document), 'arial');
    f.writes[1].finish.reject(Error('disk unavailable'));
    await Promise.all([first, rejection, watcher]);
    assert.equal(f.savedFont(), 'georgia');
    assert.equal(fonts.currentInterfaceFont(document), 'georgia');
    assert.match(document.documentElement.style.getPropertyValue('--interface-font'), /^Georgia/);
    assert.deepEqual(f.state.terminalConfig.config.fontFamily, []);
  } finally { f.dom.window.close(); }
});
