import { test } from "node:test";
import assert from "node:assert/strict";
import { DirectoryHistory } from "../src/app/directory-history.ts";

test("directory history starts with the current path and supports back and forward", () => {
  const history = new DirectoryHistory("/");
  assert.equal(history.target(-1), undefined);
  history.record("/etc");
  history.record("/var/log");
  assert.equal(history.target(-1), "/etc");
  history.step(-1);
  assert.equal(history.target(-1), "/");
  assert.equal(history.target(1), "/var/log");
  history.record("/etc");
  assert.equal(history.target(1), "/var/log", "revisiting the same entry does not truncate history");
  history.record("/home/user");
  assert.equal(history.target(1), undefined);
  assert.equal(history.target(-1), "/etc");
});

test("directory history is bounded and keeps navigation at its bounds", () => {
  const history = new DirectoryHistory("/");
  for (let index = 0; index < 110; index++) history.record(`/test/${index}`);
  for (let count = 0; count < 120; count++) history.step(-1);
  assert.equal(history.target(-1), undefined);
  assert.equal(history.target(1), "/test/11");
});
