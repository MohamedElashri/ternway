import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { SidebarLayout, sidebarSeparator, type SidebarLayoutConfig } from "../src/app/sidebar-layout.ts";
import { DEFAULT_CONFIG, parseConfig } from "../src/app/config.ts";
import { renderConfigFields, updatesFromFields } from "../src/app/config-settings.ts";

const defaults: SidebarLayoutConfig = { sidebarWidth: 260, sidebarCollapsed: false };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture(persist?: (key: string, value: string) => Promise<void>) {
  const dom = new JSDOM(`<div id="app"><div class="app-shell"><aside class="server-rail" data-sidebar="connections">
    <div data-library-rail hidden><button data-sidebar-search>Open connection tree</button></div>
    <div data-sidebar-expanded><input data-field="server-search"/><div class="server-list"><button>Server</button></div><button data-sidebar-toggle="connections">Hide</button><button data-sidebar-reset="connections">Reset</button></div>
    <div data-sidebar-compact hidden><button data-sidebar-toggle="connections">Expand</button><button data-sidebar-search>Search</button><button data-action="add-server">New connection</button><button>Settings</button></div>
    ${sidebarSeparator()}</aside><main class="content-area"><div class="terminal-host"><canvas></canvas></div><input value="draft"/></main></div></div>`);
  const root = dom.window.document.querySelector<HTMLElement>('#app')!;
  let viewport = 1200, capture: number | undefined, frameId = 0;
  const frames = new Map<number, FrameRequestCallback>(), operations: string[] = [];
  dom.window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  dom.window.cancelAnimationFrame = id => { frames.delete(id); };
  Object.defineProperty(dom.window, 'innerWidth', { get: () => { operations.push('read'); return viewport; } });
  Object.defineProperty(root.querySelector('.app-shell'), 'clientWidth', { get: () => { throw Error('sidebar sync must not flush element layout'); } });
  const style = root.querySelector<HTMLElement>('.app-shell')!.style, setProperty = style.setProperty.bind(style);
  style.setProperty = (key, value, priority) => { operations.push('write'); setProperty(key, value, priority); };
  root.setPointerCapture = id => { capture = id; }; root.hasPointerCapture = id => capture === id; root.releasePointerCapture = () => { capture = undefined; };
  const writes: [string, string][] = [], errors: unknown[] = [];
  const layout = new SidebarLayout(root, { persist: async (key, value) => { writes.push([key, value]); await persist?.(key, value); }, error: error => { errors.push(error); } });
  layout.setConfig(defaults);
  const handle = () => root.querySelector<HTMLElement>('[data-sidebar-resize]')!;
  const pointer = (name: string, target: Element | Window, x: number, id = 1) => {
    const event = new dom.window.Event(name, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerId: id, button: 0, isPrimary: true, clientX: x, clientY: x }); target.dispatchEvent(event);
  };
  const key = (name: string, value: string) => handle().dispatchEvent(new dom.window.KeyboardEvent(name, { key: value, bubbles: true, cancelable: true }));
  const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  return { dom, root, layout, writes, errors, operations, frames, flush: () => { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(0); }, pointer, key, click, handle, capture: () => capture, viewport: (value: number) => { viewport = value; layout.sync(); } };
}

test("the connection list can collapse independently and its height is saved after dragging", () => {
  const f = fixture();
  const flyout = f.root.querySelector<HTMLElement>("[data-sidebar-expanded]")!;
  flyout.innerHTML = `<section class="server-section"><button data-sidebar-tree-toggle>Connections</button>
    <div id="connections-tree"><input data-field="server-search"></div></section>${sidebarSeparator("height")}
    <footer class="server-rail-foot"><div class="rail-foot-controls"></div><div class="rail-links"><button>Server monitor</button></div></footer>`;
  Object.defineProperty(flyout, "clientHeight", { value: 680 });
  Object.defineProperty(flyout.querySelector(".server-section"), "offsetHeight", { value: 320 });
  Object.defineProperty(flyout.querySelector(".rail-links"), "offsetHeight", { value: 260 });
  f.layout.sync();
  const divider = flyout.querySelector<HTMLElement>('[data-sidebar-resize="height"]')!;
  assert.equal(divider.getAttribute("aria-valuemax"), "384");
  f.pointer("pointerdown", divider, 320);
  f.pointer("pointermove", f.root, 500);
  f.flush();
  assert.equal(divider.getAttribute("aria-valuenow"), "384");
  assert.deepEqual(f.writes, []);
  f.pointer("pointerup", f.dom.window, 500);
  assert.deepEqual(f.writes, [["sidebar-connections-height", "384"]]);
  flyout.querySelector("input")!.focus();
  f.click("[data-sidebar-tree-toggle]");
  assert.equal(f.root.querySelector<HTMLElement>("#connections-tree")!.hidden, true);
  assert.equal(divider.hidden, true);
  assert.equal(f.dom.window.document.activeElement, flyout.querySelector("[data-sidebar-tree-toggle]"));
  assert.ok(!flyout.querySelector(".rail-links")?.closest("[hidden]"));
  assert.deepEqual(f.writes.at(-1), ["sidebar-tree-collapsed", "true"]);
  f.dom.window.close();
});

test('collapse/expand retains content DOM, draft, scroll and accessible compact actions', async () => {
  const f = fixture();
  const terminal = f.root.querySelector('.terminal-host'), content = f.root.querySelector<HTMLElement>('.content-area')!, list = f.root.querySelector<HTMLElement>('.server-list')!;
  content.scrollTop = 125; list.scrollTop = 88;
  f.root.querySelector<HTMLInputElement>('[data-field="server-search"]')!.focus();
  f.layout.toggle();
  assert.equal(f.root.querySelector('[data-sidebar-expanded]')!.hasAttribute('hidden'), true);
  assert.equal(f.root.querySelector('[data-sidebar-compact] [data-sidebar-toggle]')!.getAttribute('aria-expanded'), 'false');
  assert.equal(f.dom.window.document.activeElement, f.root.querySelector('[data-sidebar-compact] [data-sidebar-toggle]'));
  assert.equal(f.handle().tabIndex, -1); assert.equal(f.handle().hidden, true);
  assert.equal(f.root.querySelector('[data-sidebar-compact]')!.hasAttribute('hidden'), false);
  assert.ok(f.root.querySelector('[data-sidebar-compact] [data-action="add-server"]'));
  f.click('[data-sidebar-search]');
  assert.equal(f.root.querySelector('.server-rail')?.getAttribute('data-compact'), 'false');
  assert.equal(f.dom.window.document.activeElement, f.root.querySelector('[data-field="server-search"]'));
  assert.equal(f.root.querySelector('.terminal-host'), terminal); assert.equal(content.scrollTop, 125); assert.equal(list.scrollTop, 88);
  assert.equal(content.querySelector('input')!.value, 'draft');
  await tick(); assert.deepEqual(f.writes, [['sidebar-collapsed', 'true'], ['sidebar-collapsed', 'false']]); f.dom.window.close();
});

test('pointer resizing writes once on release, keeps capture on stable root, and applies matching ARIA range', () => {
  const f = fixture(), terminal = f.root.querySelector('.terminal-host');
  f.pointer('pointerdown', f.handle(), 260); f.pointer('pointermove', f.root, 320); f.pointer('pointermove', f.root, 350);
  assert.equal(f.capture(), 1); assert.equal(f.operations.at(-1), 'read'); assert.deepEqual(f.writes, []);
  f.flush(); assert.equal(f.handle().getAttribute('aria-valuenow'), '350'); assert.equal(f.handle().getAttribute('aria-valuemax'), '600');
  f.pointer('pointerup', f.dom.window, 350); f.pointer('pointerup', f.dom.window, 350);
  assert.deepEqual(f.writes, [['sidebar-width', '350']]); assert.equal(f.capture(), undefined);
  assert.equal(f.root.querySelector('.terminal-host'), terminal);
  f.dom.window.close();
});

test('Escape, pointer cancel, capture loss and window blur roll back without persistence', () => {
  for (const cancellation of ['Escape', 'pointercancel', 'lostpointercapture', 'blur']) {
    const f = fixture(); f.pointer('pointerdown', f.handle(), 260); f.pointer('pointermove', f.root, 400);
    if (cancellation === 'Escape') f.key('keydown', 'Escape');
    else if (cancellation === 'blur') f.dom.window.dispatchEvent(new f.dom.window.Event('blur'));
    else f.pointer(cancellation, f.root, 400);
    assert.equal(f.handle().getAttribute('aria-valuenow'), '260', cancellation); assert.deepEqual(f.writes, []); assert.equal(f.capture(), undefined);
    f.pointer('pointerup', f.root, 400); assert.deepEqual(f.writes, []); f.dom.window.close();
  }
});

test('keyboard repeat commits at keyup, Home/End clamp, blur cancels, and GUI/double-click reset widths', () => {
  const f = fixture();
  f.key('keydown', 'ArrowRight'); f.key('keydown', 'ArrowRight'); assert.deepEqual(f.writes, []);
  f.key('keyup', 'ArrowRight'); assert.deepEqual(f.writes, [['sidebar-width', '280']]);
  f.key("keydown", "Home"); f.key("keyup", "Home"); assert.equal(f.handle().getAttribute("aria-valuenow"), "160");
  f.key("keydown", "End"); f.key("keyup", "End"); assert.equal(f.handle().getAttribute("aria-valuenow"), "600");
  f.key("keydown", "ArrowLeft"); f.dom.window.dispatchEvent(new f.dom.window.Event("blur")); assert.equal(f.handle().getAttribute("aria-valuenow"), "600");
  f.click("[data-sidebar-reset]");
  assert.deepEqual(f.writes.at(-1), ["sidebar-width", "238"]);
  f.handle().dispatchEvent(new f.dom.window.MouseEvent("dblclick", { bubbles: true }));
  assert.deepEqual(f.writes.at(-1), ["sidebar-width", "238"]); f.dom.window.close();
});

test("live config does not clobber a gesture or a pending commit", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const f = fixture(() => pending);
  f.pointer("pointerdown", f.handle(), 260);
  f.pointer("pointermove", f.root, 330);
  f.layout.setConfig({ ...defaults, sidebarWidth: 180 });
  assert.equal(f.handle().getAttribute("aria-valuenow"), "330");
  f.pointer("pointerup", f.root, 330);
  f.layout.setConfig(defaults);
  assert.equal(f.handle().getAttribute("aria-valuenow"), "330");
  finish();
  await tick();
  f.layout.setConfig({ ...defaults, sidebarWidth: 350, sidebarCollapsed: true });
  assert.equal(f.root.querySelector(".server-rail")?.getAttribute("data-compact"), "true");
  f.dom.window.close();
});

test("a failed commit restores the last durable width and reports the error", async () => {
  const f = fixture(async () => { throw Error("disk unavailable"); });
  f.key("keydown", "ArrowRight");
  f.key("keyup", "ArrowRight");
  await tick();
  assert.equal(f.handle().getAttribute("aria-valuenow"), "260");
  assert.equal(f.errors.length, 1);
  f.dom.window.close();
});

test('sidebar GUI values round-trip to the main config and are disabled in profiles', () => {
  const fields: [string, string][] = [['sidebar-width', '310'], ['sidebar-collapsed', 'true'], ['tools-sidebar-width', '220'], ['tools-sidebar-collapsed', 'true']];
  const updates = updatesFromFields(fields, DEFAULT_CONFIG);
  const parsed = parseConfig(updates.flatMap(update => update.values.map(value => ({ key: update.key, value, file: 'test', line: 1 }))));
  assert.deepEqual(parsed.errors, []); assert.equal(parsed.config.sidebarWidth, 310); assert.equal(parsed.config.toolsSidebarWidth, 220); assert.equal(parsed.config.sidebarCollapsed, true); assert.equal(parsed.config.toolsSidebarCollapsed, true);
  for (const [key, value] of [['sidebar-width', '159'], ['sidebar-width', '601'], ['tools-sidebar-width', '139'], ['tools-sidebar-width', '401'], ['sidebar-collapsed', 'yes']]) assert.throws(() => updatesFromFields([[key, value]], DEFAULT_CONFIG));
  const dom = new JSDOM(renderConfigFields(parsed.config, undefined, true));
  for (const [key] of fields.slice(0, 2)) assert.equal(dom.window.document.querySelector<HTMLInputElement>(`[data-config-key="${key}"]`)!.disabled, true);
  assert.equal(dom.window.document.querySelector('[data-config-key^="tools-sidebar-"]'), null);
  dom.window.close();
});


test('pointer moves coalesce into one animation frame with all geometry reads before writes; release flushes the newest delta', () => {
  const f = fixture();
  f.pointer('pointerdown', f.handle(), 260); f.operations.length = 0;
  for (const x of [270, 290, 320]) f.pointer('pointermove', f.root, x);
  assert.equal(f.frames.size, 1); assert.deepEqual(f.operations, [], 'pointer movement performs no immediate layout reads or writes');
  f.flush();
  assert.deepEqual(f.operations, ['read', 'write'], 'one viewport snapshot precedes every track write');
  assert.equal(f.handle().getAttribute('aria-valuenow'), '320');
  f.operations.length = 0;
  f.pointer('pointermove', f.root, 350); assert.equal(f.frames.size, 1);
  f.pointer('pointerup', f.root, 350);
  assert.equal(f.frames.size, 0); assert.equal(f.handle().getAttribute('aria-valuenow'), '350');
  assert.deepEqual(f.writes, [['sidebar-width', '350']]);
  assert.deepEqual(f.operations, ['read', 'write']); f.dom.window.close();
});

test("narrow windows use a temporary search overlay and restore the desktop width", () => {
  const f = fixture();
  f.layout.setConfig({ ...defaults, sidebarWidth: 310 });
  f.viewport(640);
  const panel = f.root.querySelector(".server-rail")!;
  assert.equal(panel.getAttribute("data-compact"), "true");
  f.click("[data-sidebar-compact] [data-sidebar-search]");
  assert.equal(panel.getAttribute("data-overlay"), "true");
  assert.equal(f.dom.window.document.activeElement, f.root.querySelector('[data-field="server-search"]'));
  f.dom.window.document.activeElement!.dispatchEvent(new f.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(panel.getAttribute("data-overlay"), "false");
  assert.equal(f.dom.window.document.activeElement, panel.querySelector("[data-sidebar-compact] [data-sidebar-toggle]"));
  f.viewport(1200);
  assert.equal(f.handle().getAttribute("aria-valuenow"), "310");
  assert.deepEqual(f.writes, []);
  f.dom.window.close();
});

test('unchanged layout sync avoids all retained-subtree mutations and uses only viewport geometry', () => {
  const f = fixture(), observer = new f.dom.window.MutationObserver(() => {});
  observer.observe(f.root, { subtree: true, attributes: true, characterData: true, childList: true });
  f.operations.length = 0; f.layout.sync(); f.layout.sync();
  assert.deepEqual(f.operations, ['read', 'read']);
  assert.equal(observer.takeRecords().length, 0, 'unchanged preferences must not invalidate retained library ancestors or replace toggle text');
  observer.disconnect(); f.dom.window.close();
});

test("the library rail opens the connection tree without changing the saved sidebar preference", () => {
  const f = fixture();
  const shell = f.root.querySelector<HTMLElement>(".app-shell")!;
  const rail = f.root.querySelector<HTMLElement>("[data-library-rail]")!;
  const tree = f.root.querySelector<HTMLElement>("[data-sidebar-expanded]")!;
  shell.classList.add("library-shell");
  f.layout.sync();
  assert.equal(rail.hidden, false);
  assert.equal(tree.hidden, true);
  assert.equal(f.handle().hidden, true);
  f.click("[data-library-rail] [data-sidebar-search]");
  assert.equal(rail.hidden, true);
  assert.equal(tree.hidden, false);
  assert.equal(f.dom.window.document.activeElement, tree.querySelector("input"));
  f.layout.dismissOverlay();
  assert.equal(f.dom.window.document.activeElement, rail.querySelector("button"));
  shell.classList.remove("library-shell");
  f.layout.sync();
  assert.equal(f.handle().getAttribute("aria-valuenow"), "260");
  assert.deepEqual(f.writes, []);
  f.dom.window.close();
});
