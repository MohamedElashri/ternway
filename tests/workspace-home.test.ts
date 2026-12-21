import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { installHostContextMenus } from "../src/app/host-menu.ts";
import { initialHostsView, positionHostInspector, renderWorkspaceHome } from "../src/app/workspace-home.ts";
import type { ServerProfile } from "../src/types.ts";

function profile(id: string, favorite = false, lastConnectedAt?: string): ServerProfile {
  return {
    id, name: id, host: "example.test", username: "qa", port: 22,
    authMethod: "password", tags: [], notes: "", favorite, lastConnectedAt,
    createdAt: "", updatedAt: "",
  };
}

test("the Hosts grid sorts by recency without changing library order", () => {
  const library = [profile("untouched"), profile("yesterday", false, "2026-03-01"), profile("today", false, "2026-03-02"), profile("favorite", true)];
  const dom = new JSDOM(renderWorkspaceHome(library, () => false, { ...initialHostsView, order: library.map(server => server.id) }));
  assert.deepEqual([...dom.window.document.querySelectorAll<HTMLButtonElement>(".host-card")].map(card => card.dataset.libraryHost),
    ["today", "yesterday", "untouched", "favorite"]);
  assert.deepEqual(library.map(server => server.id), ["untouched", "yesterday", "today", "favorite"]);
  dom.window.close();
});

test("the Hosts toolbar exposes launch actions and the grid escapes saved names", () => {
  const server = profile("<img>", true);
  const dom = new JSDOM(renderWorkspaceHome([server], () => true));
  const document = dom.window.document;
  assert.equal(document.querySelector(".host-card strong")?.textContent, server.name);
  assert.equal(document.querySelector(".host-card img"), null);
  assert.equal(document.querySelector('.host-card [aria-label="Connected"]')?.getAttribute("role"), "img");
  assert.deepEqual([...document.querySelectorAll<HTMLElement>(".hosts-library-toolbar [data-action]")].map(button => button.dataset.action), ["add-server", "open-local"]);
  assert.ok(document.querySelector('[data-form="quick-connect-hosts"] button[type="submit"][disabled]'));
  dom.window.close();
});

test("group tiles include empty groups and filter nested connections without losing favorites", () => {
  const library = [
    { ...profile("Production app", true), groupName: "Production/Web" },
    { ...profile("Production DB"), groupName: "Production" },
    profile("Ungrouped", true),
  ];
  const dom = new JSDOM(renderWorkspaceHome(library, () => false, {
    ...initialHostsView, folders: ["Empty"], folder: "production", favoritesOnly: true,
  }));
  const document = dom.window.document;
  assert.equal(document.querySelector('[data-host-group="production"]')?.getAttribute("aria-pressed"), "true");
  assert.equal(document.querySelector('[data-host-group="empty"] small')?.textContent, "0");
  assert.deepEqual([...document.querySelectorAll(".host-card strong")].map(title => title.textContent), ["Production app"]);
  dom.window.close();
});

test("the host card and its separate actions button expose different actions", () => {
  const server = profile("Build host");
  const dom = new JSDOM(renderWorkspaceHome([server], () => false));
  const card = dom.window.document.querySelector<HTMLButtonElement>(".host-card")!;
  const actions = dom.window.document.querySelector<HTMLButtonElement>(".host-card-actions")!;
  assert.equal(card.dataset.action, "connect-library-host");
  assert.match(card.getAttribute("aria-label")!, /^Connect to Build host/);
  assert.equal(actions.dataset.action, "inspect-library-host");
  assert.equal(actions.getAttribute("aria-label"), "Actions for Build host");
  assert.equal(actions.getAttribute("aria-haspopup"), "dialog");
  assert.equal(actions.parentElement, card.parentElement);
  dom.window.close();
});

test("host actions stay in the visible area when neither side of the card has room", () => {
  const server = profile("Build host");
  const dom = new JSDOM(`<main class="content-area">${renderWorkspaceHome([server], () => false, {
    ...initialHostsView, selectedId: server.id,
  })}</main>`);
  const { document, DOMRect } = dom.window;
  const content = document.querySelector<HTMLElement>(".content-area")!;
  const card = content.querySelector<HTMLElement>(".host-card-entry")!;
  const panel = content.querySelector<HTMLElement>(".hosts-inspector")!;
  content.getBoundingClientRect = () => new DOMRect(48, 90, 272, 150);
  card.getBoundingClientRect = () => new DOMRect(58, 140, 250, 60);
  Object.defineProperties(panel, {
    offsetParent: { value: content },
    scrollHeight: { value: 260 },
  });

  positionHostInspector(content);

  assert.equal(panel.style.top, "6px");
  assert.equal(panel.style.maxHeight, "100px");
  assert.ok(panel.hasAttribute("data-positioned"));
  dom.window.close();
});

test("host context click and Shift-F10 open actions without invoking the primary click", () => {
  const server = profile("Build host");
  const dom = new JSDOM(`<main>${renderWorkspaceHome([server], () => false)}
    <div class="server-item" data-server-id="build" role="button" tabindex="0">Build host</div></main>`);
  const { document, KeyboardEvent, MouseEvent } = dom.window;
  const root = document.querySelector("main")!;
  const card = root.querySelector<HTMLButtonElement>(".host-card")!;
  const sidebar = root.querySelector<HTMLElement>(".server-item")!;
  const opened: { host: HTMLElement; position?: { x: number; y: number } }[] = [];
  let primaryClicks = 0;
  installHostContextMenus(root, (host, position) => opened.push({ host, position }));
  card.addEventListener("click", () => { primaryClicks++; });

  assert.equal(card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 45, clientY: 72 })), false);
  card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  assert.equal(primaryClicks, 0);
  card.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  card.click();
  assert.equal(primaryClicks, 1);

  assert.equal(sidebar.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "F10", shiftKey: true })), false);
  sidebar.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "F10" }));
  assert.deepEqual(opened, [{ host: card, position: { x: 45, y: 72 } }, { host: sidebar, position: undefined }]);
  dom.window.close();
});
