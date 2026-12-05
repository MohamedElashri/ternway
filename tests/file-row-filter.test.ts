import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { filterFileTable } from "../src/app/file-row-filter.ts";

test("a narrow file search restores the same selected row when cleared", () => {
  const dom = new JSDOM(`<table><tbody>${Array.from({ length: 10 }, (_, index) =>
    `<tr data-file-row="file-${index}"><td><input type="checkbox"></td></tr>`).join("")}
    <tr hidden><td>No matches</td></tr></tbody></table>`);
  const body = dom.window.document.querySelector("tbody")!;
  const empty = body.rows[10];
  const selected = body.rows[5];
  const checkbox = selected.querySelector("input")!;
  checkbox.checked = true;

  assert.equal(filterFileTable(empty, "data-file-row", "file-9"), 1);
  assert.equal(body.rows.length, 2);
  assert.equal(selected.isConnected, false);
  assert.equal(filterFileTable(empty, "data-file-row", "absent"), 0);
  assert.equal(empty.hidden, false);
  assert.equal(filterFileTable(empty, "data-file-row", ""), 10);
  assert.equal(body.rows[5], selected);
  assert.equal(checkbox.checked, true);
  assert.equal(empty.hidden, true);
  dom.window.close();
});
