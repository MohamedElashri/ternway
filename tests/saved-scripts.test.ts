import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { RemoteFile } from "../src/types.ts";
import { isParameterizedScript, parameterLabels, renderScriptRunForm, scriptArguments, scriptFiles, updateScriptRunForm, type ScriptRun } from "../src/app/saved-scripts.ts";

function remoteFile(path: string): RemoteFile {
  return { path, name: path.split("/").at(-1)!, kind: "file", sizeBytes: 0, hidden: false };
}

const plain = { id: "plain", name: "Plain command", command: "hostname" };
const log = { id: "log", name: "Log search", command: 'printf "%s\n" "$@"', parameters: ["Search text <script>"], acceptsPaths: true };
const list = { id: "list", name: "List", command: 'printf "%s\n" "$@"', acceptsPaths: true };
const paths = ["/logs/one file.log", "/logs/two's file.log"];
const baseRun: ScriptRun = {
  id: "test", serverId: "remote", workspaceId: "workspace", navigationVersion: 1,
  target: "Logs · user@host:22", files: paths.map(remoteFile), scripts: [log, list],
};

test("legacy commands remain eligible for terminal insertion and labels follow line order", () => {
  assert.equal(isParameterizedScript(plain), false);
  assert.equal(isParameterizedScript({ ...plain, parameters: ["Service"] }), true);
  assert.equal(isParameterizedScript(list), true);
  assert.deepEqual(parameterLabels(" First label \r\n\r\nSecond label "), ["First label", "Second label"]);
});

test("a row action preselects its path and a run captures values and multiple paths independently", () => {
  const run = { ...baseRun, initialPath: paths[0] };
  const dom = new JSDOM(renderScriptRunForm(run));
  const form = dom.window.document.querySelector("form")!;
  const value = '  $(printf "literal")  ';
  form.querySelector<HTMLInputElement>('input[name="scriptArgument"]')!.value = value;
  assert.equal(form.querySelector("script"), null);
  const checkboxes = [...form.querySelectorAll<HTMLInputElement>('input[name="scriptPath"]')];
  assert.equal(checkboxes[0].checked, true);
  assert.equal(checkboxes[1].checked, false);
  checkboxes[1].checked = true;
  updateScriptRunForm(form, run);
  assert.deepEqual(scriptArguments(form, run), { serverId: "remote", commandId: "log", values: [value], paths });
  form.querySelector("select")!.value = "list";
  updateScriptRunForm(form, run);
  assert.deepEqual(scriptArguments(form, run), { serverId: "remote", commandId: "list", values: [], paths });
  dom.window.close();
});

test("Files offers absolute loaded matches and a path script requires a selection", () => {
  const files = [remoteFile("invalid.log"), remoteFile("/logs/no.txt"), ...baseRun.files];
  assert.deepEqual(scriptFiles(files, ".LOG").map(file => file.path), paths);
  const dom = new JSDOM(renderScriptRunForm(baseRun));
  const form = dom.window.document.querySelector("form")!;
  assert.equal(form.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled, true);
  assert.equal(scriptArguments(form, baseRun), null);
  const checkbox = form.querySelector<HTMLInputElement>('input[name="scriptPath"]')!;
  checkbox.checked = true;
  checkbox.value = "/unreviewed";
  assert.equal(scriptArguments(form, baseRun), null);
  dom.window.close();
});
