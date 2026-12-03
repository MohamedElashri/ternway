import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import type { ComposeProject, ContainerInfo, DockerPage, ServerProfile } from "../src/types.ts";
import { OperationCancelledError } from "../src/app/command-client.ts";
import { ConnectionList } from "../src/app/connection-list.ts";
import { renderConnectionFolders } from "../src/app/connection-folders.ts";
import { hostResourceInventory, HostResourceInventory, publishedTcpPorts } from "../src/app/host-resource-inventory.ts";
import { hostResourceAccessory } from "../src/app/host-resource-view.ts";

const server = (id: string): ServerProfile => ({
  id, name: "Host " + id, host: id + ".example.test", port: 22, username: "user", authMethod: "privateKey",
  favorite: false, tags: [], notes: "", createdAt: "", updatedAt: "",
});
const container = (id: string, values: Partial<ContainerInfo> = {}): ContainerInfo => ({
  id, name: id, image: "example", state: "running", status: "Up", ports: "", ...values,
});
const page = (containers: ContainerInfo[], hasMore = false, runtime = "docker"): DockerPage => ({
  runtime, section: "containers", containers, images: [], volumes: [], networks: [], hasMore,
});
const project = (name: string): ComposeProject => ({
  name, path: "/app/" + name + "/compose.yaml", services: ["app"], running: 1, topology: [], environment: [],
});
const source = {
  containers: async () => page([]),
  compose: async () => [],
  current: () => true,
  changed: () => {},
};

test("remote resource inventories stay scoped to the saved host across overlapping replies", async () => {
  const inventory = new HostResourceInventory();
  const a = server("a");
  const b = server("b");
  inventory.toggle(a);
  inventory.toggle(b);
  let calls = 0;
  let finishA!: (result: DockerPage) => void;
  const loadingA = inventory.load(a, {
    ...source,
    containers: () => {
      calls++;
      return new Promise(resolve => { finishA = resolve; });
    },
    compose: async () => [project("first")],
  });
  await inventory.load(a, { ...source, containers: async () => { calls++; return page([]); } });
  assert.equal(calls, 1, "duplicate refreshes share the pending state");
  await inventory.load(b, { ...source, containers: async () => page([container("b-db")], false, "podman") });
  assert.equal(inventory.get(a)?.loading, true);
  assert.equal(inventory.get(b)?.containers?.runtime, "podman");
  finishA(page([container("a-db")]));
  await loadingA;
  assert.deepEqual(inventory.get(a)?.containers?.containers.map(row => row.id), ["a-db"]);
  assert.deepEqual(inventory.get(a)?.projects?.map(row => row.name), ["first"]);
  assert.deepEqual(inventory.get(b)?.containers?.containers.map(row => row.id), ["b-db"]);
  assert.deepEqual(inventory.get(b)?.projects, []);
  assert.equal(inventory.toggle(a).expanded, false);
  assert.equal(inventory.toggle(a).expanded, true);
  assert.deepEqual(inventory.get(a)?.containers?.containers.map(row => row.id), ["a-db"]);
});

test("container pagination counts remote records, preserves order, and reports Compose errors separately", async () => {
  const inventory = new HostResourceInventory();
  const host = server("a");
  inventory.toggle(host);
  const offsets: number[] = [];
  let composeCalls = 0;
  const remote = {
    ...source,
    containers: async (offset: number) => {
      offsets.push(offset);
      if (offset === 0) return page([container("a"), container("b")], true);
      if (offset === 2) return page([container("b", { state: "exited" }), container("c")], true);
      return page([], true);
    },
    compose: async () => { composeCalls++; throw new Error("Compose unavailable"); },
  };
  await inventory.load(host, remote);
  await inventory.load(host, remote, true);
  await inventory.load(host, remote, true);
  assert.deepEqual(offsets, [0, 2, 4]);
  assert.equal(composeCalls, 1);
  assert.equal(inventory.get(host)?.composeError, "Compose unavailable");
  assert.deepEqual(inventory.get(host)?.containers?.containers.map(row => [row.id, row.state]), [
    ["a", "running"], ["b", "exited"], ["c", "running"],
  ]);
  assert.equal(inventory.get(host)?.containers?.hasMore, false);
});

test("cancelled and obsolete requests cannot follow up with discovery against another profile", async () => {
  const inventory = new HostResourceInventory();
  const host = server("a");
  inventory.toggle(host);
  let composeCalls = 0;
  const compose = async () => { composeCalls++; return []; };
  await inventory.load(host, { ...source, compose, containers: async () => { throw new OperationCancelledError(); } });
  assert.equal(inventory.get(host)?.containerError, "Discovery cancelled.");
  let finish!: (result: DockerPage) => void;
  const pending = inventory.load(host, {
    ...source, compose, containers: () => new Promise(resolve => { finish = resolve; }),
  });
  const edited = { ...host, host: "different.example.test" };
  inventory.prune([edited]);
  inventory.toggle(edited);
  finish(page([container("old")]));
  await pending;
  assert.equal(composeCalls, 0);
  assert.equal(inventory.get(host), undefined);
  assert.equal(inventory.get(edited)?.containers, undefined);
});

test("only published TCP bindings appear as tunnel targets", () => {
  const bindings = [
    "0.0.0.0:8080->80/tcp", ":::8080->80/tcp", "127.0.0.1:8081->80/tcp",
    "[fd7a:115c:a1e0::1]:5432->5432/tcp", "1234/tcp", "0.0.0.0:53->53/udp", "127.0.0.1:65536->80/tcp",
  ].join(", ");
  assert.deepEqual(publishedTcpPorts(bindings), [":::8080", "127.0.0.1:8081", "[fd7a:115c:a1e0::1]:5432"]);
});

test("the library keeps existing rows and filters scoped resource siblings with the host", async () => {
  const a = server("resource-a");
  const b = server("resource-b");
  const servers = [a, b];
  const render = (s: ServerProfile) => `<div class="server-item" data-server-id="${s.id}" data-connection-revision="${s.id}" tabindex="0">${s.name}</div>`;
  const presentation = { paths: [], collapsed: new Set<string>(), searching: false };
  const dom = new JSDOM(`<main>${renderConnectionFolders(servers, [], presentation.collapsed, false, render)}</main>`);
  const list = dom.window.document.querySelector<HTMLElement>("main")!;
  const controller = new ConnectionList(list);
  const originalA = list.querySelector<HTMLElement>('[data-server-id="resource-a"]')!;
  const originalB = list.querySelector<HTMLElement>('[data-server-id="resource-b"]')!;
  originalA.focus();
  hostResourceInventory.toggle(a);
  const update = (matching = servers, searching = false) => controller.update(servers, matching, { ...presentation, searching }, render, s => s.id, hostResourceAccessory);
  update();
  assert.equal(originalA.nextElementSibling?.getAttribute("data-host-resources"), a.id);
  assert.equal(dom.window.document.activeElement, originalA);
  await hostResourceInventory.load(a, {
    ...source,
    containers: async () => page([container("web", { name: '<img src=x onerror=alert(1)>', ports: "0.0.0.0:8080->80/tcp" })]),
    compose: async () => [project("app")],
    changed: update,
  });
  const resources = originalA.nextElementSibling!;
  assert.equal(resources.querySelector("img"), null);
  assert.match(resources.textContent!, /<img src=x onerror=alert\(1\)>/);
  assert.ok(resources.querySelector('button[data-action="host-resource-shell"][data-resource-host="resource-a"][data-resource-container="web"]'));
  assert.ok(resources.querySelector('button[data-action="host-resource-compose-logs"][data-resource-project="/app/app/compose.yaml"]'));
  assert.equal(resources.nextElementSibling, originalB);
  assert.equal(dom.window.document.activeElement, originalA);
  update([b], true);
  assert.equal(resources.isConnected, false);
  assert.equal(originalB.isConnected, true);
  update();
  assert.equal(originalA.nextElementSibling, resources, "matching the host restores the cached resource node");
  dom.window.close();
  hostResourceInventory.prune([]);
});

test("many host inventories retain ordered pages and clear deleted hosts", async context => {
  const size = 900;
  const pageSize = 60;
  const inventory = new HostResourceInventory();
  const hosts = Array.from({ length: 12 }, (_, index) => server(`stress-${index}`));
  const started = performance.now();

  await Promise.all(hosts.map(async host => {
    inventory.toggle(host);
    const discovery = {
      ...source,
      containers: async (offset: number) => {
        assert.equal(offset % pageSize, 0);
        const items = Array.from({ length: pageSize }, (_, index) => container(`${host.id}-${offset + index}`));
        return page(items, offset + pageSize < size);
      },
      compose: async () => [project(host.id)],
    };
    await inventory.load(host, discovery);
    for (let offset = pageSize; offset < size; offset += pageSize) {
      await inventory.load(host, discovery, true);
    }
    const result = inventory.get(host)!;
    assert.equal(result.containers?.hasMore, false);
    assert.deepEqual(result.containers?.containers.map(row => row.id), Array.from(
      { length: size }, (_, index) => `${host.id}-${index}`,
    ));
    assert.equal(result.projects?.[0].name, host.id);
  }));
  inventory.prune(hosts.slice(6));
  assert.ok(hosts.slice(0, 6).every(host => inventory.get(host) === undefined));
  assert.ok(hosts.slice(6).every(host => inventory.get(host)?.containers?.containers.length === size));
  context.diagnostic(`Paged ${hosts.length * size} container rows in ${Math.round(performance.now() - started)} ms`);
});
