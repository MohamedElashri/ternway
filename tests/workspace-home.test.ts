import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { homeConnections, renderWorkspaceHome } from "../src/app/workspace-home.ts";
import type { ServerProfile } from "../src/types.ts";

function profile(id: string, favorite = false, lastConnectedAt?: string): ServerProfile {
  return {
    id, name: id, host: "example.test", username: "qa", port: 22,
    authMethod: "password", tags: [], notes: "", favorite, lastConnectedAt,
    createdAt: "", updatedAt: "",
  };
}

test("workspace home prioritizes favorites and recency without changing library order", () => {
  const library = [profile("untouched"), profile("yesterday", false, "2026-03-01"), profile("today", false, "2026-03-02"), profile("favorite", true)];
  assert.deepEqual(homeConnections(library).map(server => server.id), ["favorite", "today", "yesterday"]);
  assert.deepEqual(library.map(server => server.id), ["untouched", "yesterday", "today", "favorite"]);
});

test("workspace home exposes launch actions and escapes names from saved connections", () => {
  const server = profile("<img>", true);
  const dom = new JSDOM(renderWorkspaceHome([server], true, () => true));
  const document = dom.window.document;
  assert.equal(document.querySelector(".home-connection strong")?.textContent, server.name);
  assert.equal(document.querySelector(".home-connection img"), null);
  assert.equal(document.querySelector('.home-connection [aria-label="Connected"]')?.getAttribute("role"), "img");
  assert.deepEqual([...document.querySelectorAll<HTMLElement>(".home-action")].map(button => button.dataset.action), ["open-local", "add-server", "workspace-library"]);
  dom.window.close();
});
