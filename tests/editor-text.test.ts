import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEditorText } from "../src/app/editor-text.ts";

test("typing in a mixed-ending file retains untouched separators", () => {
  const initial = "one\r\ntwo\nthree\rfour";
  assert.equal(applyEditorText(initial, "one\nTWO\nthree\nfour"), "one\r\nTWO\nthree\rfour");
  assert.equal(applyEditorText(initial, "one\ntwo\nthree\nfour"), initial);
});

test("inserting or removing a line preserves adjacent original endings", () => {
  assert.equal(applyEditorText("first\r\nsecond\nthird", "first\nnew\nsecond\nthird"), "first\r\nnew\r\nsecond\nthird");
  assert.equal(applyEditorText("a\r\nb\r\nc\nd", "a\nc\nd"), "a\r\nc\nd");
  assert.equal(applyEditorText("", "a\nb"), "a\nb");
});
