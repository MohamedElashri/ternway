import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initialHostsView, renderWorkspaceHome } from "../src/app/workspace-home.ts";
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
