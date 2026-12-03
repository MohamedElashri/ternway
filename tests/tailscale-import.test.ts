import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { renderTailscaleImportForm, TailscaleImportController, type TailscalePeer } from "../src/app/tailscale-import.ts";

const peers: TailscalePeer[] = [
  { id: "lab", name: "Lab workstation", host: "lab.test.ts.net", addresses: ["100.64.0.4"], os: "Linux", online: true, savedAs: null },
  { id: "mac", name: "Mac", host: "100.64.0.5", addresses: ["100.64.0.5"], os: "macOS", online: false, savedAs: null },
  { id: "saved", name: "Database", host: "database.test.ts.net", addresses: ["100.64.0.6"], os: "Linux", online: true, savedAs: "Database SSH" },
];

function fixture() {
  const dom = new JSDOM(renderTailscaleImportForm("Default", ["Work", "Home lab"]));
  const form = dom.window.document.querySelector<HTMLFormElement>("form")!;
  const effects: ConstructorParameters<typeof TailscaleImportController>[0] = {
    read: async () => peers,
    save: async selections => ({ added: selections.map(selection => selection.id), skipped: [], error: null }),
    refresh: async () => {},
    current: candidate => candidate.isConnected,
  };
  return {
    dom, form, effects, controller: new TailscaleImportController(effects),
    input: (name: string) => form.elements.namedItem(name) as HTMLInputElement,
    folder: form.elements.namedItem("folder") as HTMLSelectElement,
    checkboxes: () => [...form.querySelectorAll<HTMLInputElement>('input[name="hosts"]')],
    submit: form.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    status: form.querySelector<HTMLElement>("[data-import-error]")!,
  };
}

test("import selects only shown unsaved peers and saves the reviewed destination and username", async () => {
  const f = fixture();
  await f.controller.load(f.form);
  assert.equal(f.submit.disabled, true);
  assert.equal(f.checkboxes()[2].disabled, true);
  assert.match(f.form.textContent!, /Offline/);
  assert.match(f.form.textContent!, /Saved as Database SSH/);
  f.input("query").value = "100.64.0.4";
  f.controller.update(f.form);
  f.controller.select(f.form, true);
  assert.equal(f.form.querySelectorAll("[data-tail-device]:not([hidden])").length, 1);
  assert.deepEqual(f.checkboxes().filter(input => input.checked).map(input => input.value), ["lab"]);
  f.folder.value = "new";
  f.controller.update(f.form);
  await f.controller.submit(f.form);
  assert.equal(f.input("groupName").validity.valueMissing, true);
  f.input("groupName").value = " Home lab / Tailscale ";
  f.input("username").value = " qa ";
  let saves = 0;
  f.effects.save = async (selections, username, group) => {
    saves++;
    assert.deepEqual(selections, [{ id: "lab", host: "lab.test.ts.net" }]);
    assert.equal(username, "qa");
    assert.equal(group, "Home lab / Tailscale");
    return { added: ["lab"], skipped: [], error: null };
  };
  let refreshes = 0;
  f.effects.refresh = async () => { refreshes++; };
  await f.controller.submit(f.form);
  await f.controller.submit(f.form);
  assert.equal(saves, 1);
  assert.equal(refreshes, 1);
  assert.equal(f.checkboxes()[0].disabled, true);
  assert.match(f.status.textContent!, /1 added/);
  f.dom.window.close();
});

test("refresh preserves a choice only while its destination still matches the preview", async () => {
  const f = fixture();
  await f.controller.load(f.form);
  f.controller.select(f.form, true);
  f.effects.read = async () => [{ ...peers[0], host: "100.64.0.4" }, ...peers.slice(1)];
  await f.controller.load(f.form);
  assert.deepEqual(f.checkboxes().filter(input => input.checked).map(input => input.value), ["mac"]);
  f.dom.window.close();
});

test("failed discovery leaves refresh available and distinguishes an empty tailnet", async () => {
  const f = fixture();
  f.effects.read = async () => { throw new Error("Sign in to Tailscale, then refresh the device list."); };
  await f.controller.load(f.form);
  assert.match(f.status.textContent!, /Sign in/);
  assert.equal(f.status.getAttribute("role"), "alert");
  assert.equal(f.submit.disabled, true);
  assert.equal(f.form.querySelector<HTMLButtonElement>('[data-action="refresh-tailscale"]')!.disabled, false);
  f.effects.read = async () => [];
  await f.controller.load(f.form);
  assert.match(f.status.textContent!, /No peer devices are visible/);
  assert.equal(f.status.getAttribute("role"), "status");
  f.dom.window.close();
});

test("large inventory filters and selects without losing the previous review", async context => {
  const subject = fixture();
  try {
    subject.effects.read = async () => Array.from({ length: 512 }, (_, index) => {
      const suffix = String(index).padStart(3, "0");
      return {
        id: `device-${suffix}`, name: `Host ${suffix}`, host: `host-${suffix}.example.invalid`,
        addresses: [`100.64.${Math.floor(index / 256)}.${index % 256}`], os: "Linux",
        online: index % 2 === 0, savedAs: index === 420 ? "Existing 420" : null,
      };
    });
    const started = performance.now();
    await subject.controller.load(subject.form);
    assert.equal(subject.checkboxes().length, 512);
    for (const prefix of ["Host 42", "Host 51"]) {
      subject.input("query").value = prefix;
      subject.controller.update(subject.form);
      subject.controller.select(subject.form, true);
    }
    await subject.controller.load(subject.form);
    assert.deepEqual(subject.checkboxes().filter(input => input.checked).map(input => input.value), [
      ...Array.from({ length: 9 }, (_, index) => `device-${421 + index}`), "device-510", "device-511",
    ]);
    assert.equal(subject.form.querySelectorAll("[data-tail-device]:not([hidden])").length, 2);
    context.diagnostic(`Rendered and reloaded 512 peers with filter and selection in ${Math.round(performance.now() - started)} ms`);
  } finally {
    subject.dom.window.close();
  }
});
