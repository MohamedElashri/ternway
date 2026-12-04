import { test } from "node:test";
import assert from "node:assert/strict";
import { DesktopInputQueue, type DesktopPointer } from "../src/app/desktop-input.ts";

const pointer = (x: number, buttons = 0): DesktopPointer => ({ kind: "pointer", x, y: 0, buttons });

test("desktop input coalesces motion without relocating button transitions", () => {
  const queue = new DesktopInputQueue();
  for (const event of [pointer(0), pointer(1), pointer(2, 1), pointer(3, 1), pointer(4, 1), pointer(5), pointer(6)]) {
    assert.equal(queue.push(event), true);
  }
  assert.deepEqual(queue.take(64), [pointer(1), pointer(2, 1), pointer(4, 1), pointer(5), pointer(6)]);
});

test("desktop input evicts motion before reporting an overloaded reliable queue", () => {
  const queue = new DesktopInputQueue(2);
  const key = { kind: "key", keysym: 32, scancode: 0, down: true } as const;
  queue.push(pointer(0));
  queue.push(pointer(1, 1));
  assert.equal(queue.push(key), true);
  assert.equal(queue.push(pointer(2)), false);
  assert.deepEqual(queue.take(64), [pointer(1, 1), key]);
});

test("desktop input sends clipboard entries separately from key and pointer batches", () => {
  const queue = new DesktopInputQueue();
  const clip = { kind: "clipboard", text: "remote draft" } as const;
  queue.push(pointer(10));
  queue.push(clip);
  queue.push(clip);
  assert.deepEqual(queue.take(64), [pointer(10)]);
  assert.deepEqual(queue.take(64), [clip]);
  assert.deepEqual(queue.take(64), [clip]);
});
