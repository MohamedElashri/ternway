import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSavedLayout } from "../src/app/saved-layout.ts";

const group = () => ({ title: "Work", focusedId: "a", root: { kind: "leaf", terminalId: "a" }, panes: { a: { cwd: "/work", profile: "dev", snapshot: "historical output" } } });

test("old local layouts migrate as inert data and strip commands and input", () => {
  const saved = group();
  Object.assign(saved.panes.a, { command: "must-not-run", input: "must-not-replay" });
  const layout = parseSavedLayout({ version: 1, activeGroup: 0, groups: [saved] });
  assert.equal(layout.version, 2); assert.equal(layout.groups[0].workspace, "local");
  assert.deepEqual(layout.groups[0].panes.a, { cwd: "/work", profile: "dev", snapshot: "historical output" });
});

test("remote layouts preserve profile references and labels without credentials", () => {
  const layout = parseSavedLayout({ version: 2, activeGroup: 0, activeWorkspace: "remote", workspaces: [{ id: "remote", serverId: "profile-id", label: "Production", password: "not-retained" }], groups: [{ ...group(), workspace: "remote" }] });
  assert.deepEqual(layout.workspaces, [{ id: "remote", serverId: "profile-id", label: "Production" }]);
  assert.equal(layout.activeWorkspace, "remote");
});

test("saved tmux panes retain a remote session name and discard executable fields", () => {
  const saved = group();
  Object.assign(saved.panes.a, { tmuxSession: "my 'session'", command: "must-not-run" });
  const input = {
    version: 2, groups: [{ ...saved, workspace: "remote" }],
    workspaces: [{ id: "remote", serverId: "profile-id" }],
  };
  const pane = parseSavedLayout(input).groups[0].panes.a;
  assert.equal(pane.tmuxSession, "my 'session'");
  assert.equal("command" in pane, false);
  assert.throws(() => parseSavedLayout({ ...input, groups: [saved] }), /tmux/);
  Object.assign(saved.panes.a, { tmuxSession: "first\nsecond" });
  assert.throws(() => parseSavedLayout(input), /tmux/);
});

test("invalid, oversized and ambiguous layout trees are rejected before restoration", () => {
  const bad = (root: unknown) => ({ version: 1, groups: [{ ...group(), root }] });
  for (const root of [null, { kind: "unknown" }, { kind: "split", direction: "right", ratio: NaN }, { kind: "split", direction: "down", ratio: .5, first: group().root, second: group().root }]) assert.throws(() => parseSavedLayout(bad(root)));
  let deep: unknown = group().root;
  for (let n = 0; n < 14; n++) deep = { kind: "split", direction: "right", ratio: .5, first: deep, second: { kind: "leaf", terminalId: `b${n}` } };
  assert.throws(() => parseSavedLayout(bad(deep)), /deep/);
  assert.throws(() => parseSavedLayout({ version: 4, groups: [] }));
  assert.throws(() => parseSavedLayout({ version: 1, groups: Array.from({ length: 129 }, group) }));
  assert.throws(() => parseSavedLayout({ version: 2, groups: [{ ...group(), workspace: "missing" }] }));
});

test("multi-host layouts keep each pane's destination and reject it in older layouts", () => {
  const saved = group();
  Object.assign(saved.panes.a, { serverId: "secondary", command: "must-not-run" });
  const input = {
    groups: [{ ...saved, workspace: "remote" }],
    workspaces: [{ id: "remote", serverId: "primary" }],
  };
  const layout = parseSavedLayout({ ...input, version: 3 });
  assert.equal(layout.version, 3);
  assert.equal(layout.groups[0].panes.a.serverId, "secondary");
  assert.equal("command" in layout.groups[0].panes.a, false);
  assert.throws(() => parseSavedLayout({ ...input, version: 2 }), /pane host/);
});


test("closing the local workspace survives an empty layout round trip", () => {
  const saved = parseSavedLayout({ version: 2, localOpen: false, groups: [], workspaces: [] });
  assert.equal(saved.localOpen, false);
  assert.equal(saved.activeWorkspace, undefined);
  assert.deepEqual(parseSavedLayout(JSON.parse(JSON.stringify(saved))), saved);
  const old = parseSavedLayout({ version: 2, groups: [] });
  assert.equal(old.localOpen, true);
  assert.equal(old.activeWorkspace, "local");
  assert.throws(() => parseSavedLayout({ version: 2, localOpen: false, groups: [{...group(), workspace:"local"}] }), /Closed local workspace/);
});
