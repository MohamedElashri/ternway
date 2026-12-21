import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { installTabNavigation, renderTerminalTab, renderWorkspaceTab, updateWorkspaceTabAppearance } from "../src/app/tab-view.ts";
import { installTabMenus, itemsForTabActions, renderTabActions } from "../src/app/tab-menu.ts";
import { remainingTab, tabsToClose } from "../src/app/tab-order.ts";
import { installWorkspaceMenus, restoreWorkspaceNavigationMenu, workspaceMenu, workspaceMenuItem, workspaceNavigationMenuState } from "../src/app/workspace-menu.ts";

test("Local and remote workspace tabs share structure with separate close buttons", () => {
  const document = new JSDOM(renderWorkspaceTab({id:'local',label:'Local',local:true,active:true}) + renderWorkspaceTab({id:'remote',label:'<script>unsafe</script>',active:false})).window.document;
  const tabs = [...document.querySelectorAll('[role=tab]')];
  assert.deepEqual([...tabs[0].children].map(element=>element.tagName), [...tabs[1].children].map(element=>element.tagName));
  assert.equal(tabs[0].getAttribute('tabindex'),'0'); assert.equal(tabs[1].getAttribute('tabindex'),'-1');
  assert.equal(document.querySelector('script,button button'),null);
  assert.equal(tabs[1].querySelector('.workspace-tab-copy')!.textContent,'<script>unsafe</script>');
  assert.ok(tabs[0].querySelector('[data-workspace-close=local]'));
  assert.ok(tabs[0].hasAttribute('data-workspace-fixed'));
});

test("terminal tabs reserve their close control and preserve group/pane identity", () => {
  const document = new JSDOM(renderTerminalTab({id:'group',paneId:'pane',label:'Shell',active:true,status:'saved',details:'<small>2</small>'})).window.document;
  assert.equal(document.querySelector('[data-terminal-tab]')!.getAttribute('data-terminal-tab'),'pane');
  assert.equal(document.querySelector('[data-terminal-close]')!.getAttribute('data-terminal-close'),'group');
  assert.ok(document.querySelector('.tab-symbol.saved'));
  assert.equal(document.querySelectorAll('button').length,1);
});

test("live connection appearance updates preserve tab focus, name and close control", () => {
  const document = new JSDOM(renderWorkspaceTab({ id: "remote", label: "Custom name", active: true,
    appearance: { label: "Staging", accent: "amber" } })).window.document;
  const tab = document.querySelector<HTMLElement>("[role=tab]")!;
  const close = tab.querySelector("button");
  tab.focus();
  updateWorkspaceTabAppearance(tab, { label: "Live <service>", accent: "red" });
  assert.equal(tab.dataset.connectionAccent, "red");
  assert.equal(tab.querySelector(".connection-label")?.textContent, "Live <service>");
  assert.equal(tab.getAttribute("aria-label"), "Custom name · Live <service>");
  assert.equal(tab.querySelector("service"), null);
  assert.equal(tab.querySelector("button"), close);
  assert.equal(document.activeElement, tab);
  updateWorkspaceTabAppearance(tab, null);
  assert.equal(tab.dataset.connectionAccent, undefined);
  assert.equal(tab.querySelector(".connection-label"), null);
  assert.equal(tab.getAttribute("aria-label"), "Custom name");
  assert.equal(close?.getAttribute("aria-label"), "Close Custom name workspace");
});

test("keyboard selection follows visible order and supports rename and close", async () => {
  const dom = new JSDOM(`<main>${renderWorkspaceTab({id:'local',label:'Local',local:true,active:true})}${renderWorkspaceTab({id:'b',label:'B',active:false})}${renderWorkspaceTab({id:'a',label:'A',active:false})}</main>`);
  const root = dom.window.document.querySelector('main')!;
  const calls: string[]=[];
  installTabNavigation(root,'workspace',{select:id=>{calls.push(`select:${id}`);},close:id=>{calls.push(`close:${id}`);},rename:id=>{calls.push(`rename:${id}`);}});
  const key=(id:string,key:string)=>root.querySelector(`[data-workspace-tab="${id}"]`)!.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  key('local','ArrowRight'); await Promise.resolve();
  assert.equal((dom.window.document.activeElement as HTMLElement).dataset.workspaceTab,'b');
  key('b','End'); key('a','Home'); key('local','F2'); key('b','F2'); key('local','Delete');
  assert.deepEqual(calls,['select:b','select:a','select:local','rename:b','close:local']);
  dom.window.close();
});

test("clicking tab close controls never triggers rename", () => {
  const dom = new JSDOM(`<main>${renderWorkspaceTab({id:'a',label:'A',active:true})}</main>`);
  const root=dom.window.document.querySelector('main')!; let renamed=0;
  installTabNavigation(root,'workspace',{select:()=>{},close:()=>{},rename:()=>{renamed++;}});
  root.querySelector('button')!.dispatchEvent(new dom.window.MouseEvent('dblclick',{bubbles:true}));
  assert.equal(renamed,0);
  root.querySelector('[role=tab]')!.dispatchEvent(new dom.window.MouseEvent('dblclick',{bubbles:true}));
  assert.equal(renamed,1); dom.window.close();
});

test("bulk close scopes and fallback selection use the displayed tab order", () => {
  const order = ["local", "c", "a", "b"];
  assert.deepEqual(tabsToClose(order, "a", "right"), ["b"]);
  assert.deepEqual(tabsToClose(order, "a", "left"), ["local", "c"]);
  assert.deepEqual(tabsToClose(order, "a", "others"), ["local", "c", "b"]);
  assert.deepEqual(tabsToClose(order, "a", "all"), order);
  assert.deepEqual(tabsToClose(order, "stale", "all"), []);
  assert.equal(remainingTab(order, "a", new Set(["c", "b"])), "b");
  assert.equal(remainingTab(order, "b", new Set(["local", "c"])), "c");
  assert.equal(remainingTab(order, "b", new Set()), undefined);
});

test("tab menus act within their strip, exclude disabled items and restore keyboard focus", () => {
  const workspace = ["local", "a", "c"].map((id, i) => renderWorkspaceTab({ id, label: id, local: i === 0, active: i === 0 })).join("");
  const terminal = ["one", "two"].map((id, i) => renderTerminalTab({ id, paneId: id + "-pane", label: id, active: i === 1 })).join("");
  const dom = new JSDOM(`<main><div class="workspace-tabs">${workspace}</div>${renderTabActions("workspace", true)}
    <div class="terminal-tab-list">${terminal}</div>${renderTabActions("terminal", true)}</main>`);
  const root = dom.window.document.querySelector("main")!;
  const open = installWorkspaceMenus(root, button => itemsForTabActions(root, button));
  const closed: [string, readonly string[]][] = [];
  installTabMenus(root, open, {
    workspace: { select: () => {}, rename: () => {}, close: async ids => { closed.push(["workspace", ids]); } },
    terminal: { select: () => {}, rename: () => {}, close: async ids => { closed.push(["terminal", ids]); } },
  });
  const button = root.querySelector<HTMLButtonElement>('[data-tab-actions="terminal"]')!;
  button.click();
  const panel = root.querySelector('[role="menu"]')!;
  assert.equal(panel.querySelector('[data-tab-command="right"]')?.getAttribute("aria-disabled"), "true");
  assert.equal(panel.querySelectorAll('[data-tab-command="select"]').length, 2);
  panel.querySelector<HTMLButtonElement>('[data-tab-command="right"]')!.click();
  assert.deepEqual(closed, []);
  const focused = dom.window.document.activeElement!;
  focused.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(dom.window.document.activeElement, button);
  assert.equal(root.querySelector('[role="menu"]'), null);
  const target = root.querySelector<HTMLElement>('[data-workspace-tab="a"]')!;
  target.dispatchEvent(new dom.window.MouseEvent("contextmenu", { button: 2, bubbles: true }));
  target.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  assert.ok(root.querySelector('[role="menu"]'));
  dom.window.document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  target.focus();
  target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
  root.querySelector<HTMLButtonElement>('[data-tab-command="right"]')!.click();
  assert.deepEqual(closed, [["workspace", ["c"]]]);
  dom.window.close();
});

test("redrawing workspace navigation restores the open menu and its focused item", () => {
  const items = workspaceMenuItem("Processes", "processes", 'data-view="processes"')
    + workspaceMenuItem("Disk usage", "disk", 'data-view="disk"');
  const html = `<nav class="workspace-nav">${workspaceMenu("Server tools", "activity", items)}</nav>`;
  const dom = new JSDOM(`<main>${html}</main>`);
  try {
    const root = dom.window.document.querySelector("main")!;
    installWorkspaceMenus(root, () => undefined);
    const toolbarButton = root.querySelector<HTMLButtonElement>("[data-workspace-menu]")!;
    toolbarButton.focus();
    const beforeOpening = workspaceNavigationMenuState(root);
    assert.ok(beforeOpening);
    root.innerHTML = html;
    const newToolbarButton = root.querySelector<HTMLButtonElement>("[data-workspace-menu]")!;
    Object.defineProperty(newToolbarButton, "getClientRects", { value: () => [{ width: 20, height: 20 }] });
    restoreWorkspaceNavigationMenu(root, beforeOpening);
    assert.equal(dom.window.document.activeElement, newToolbarButton);
    assert.equal(newToolbarButton.getAttribute("aria-expanded"), "false");
    newToolbarButton.click();
    root.querySelector<HTMLButtonElement>('.workspace-menu [data-view="disk"]')!.focus();
    const previous = workspaceNavigationMenuState(root);
    assert.ok(previous);

    root.dispatchEvent(new dom.window.Event("workspace-menu-reset"));
    root.innerHTML = html;
    const trigger = root.querySelector<HTMLButtonElement>("[data-workspace-menu]")!;
    Object.defineProperty(trigger, "getClientRects", { value: () => [{ width: 20, height: 20 }] });
    restoreWorkspaceNavigationMenu(root, previous);

    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(dom.window.document.activeElement, root.querySelector('.workspace-menu [data-view="disk"]'));
  } finally { dom.window.close(); }
});
