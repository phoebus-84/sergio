import { test } from "node:test";
import assert from "node:assert/strict";
import { mulberry32 } from "../src/index.js";

test("a seed gives the same numbers every time, all within [0, 1)", () => {
  const a = mulberry32(41), b = mulberry32(41);
  const xs = Array.from({ length: 50 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 50 }, () => b()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test("another seed gives other numbers", () => {
  assert.notEqual(mulberry32(41)(), mulberry32(42)());
});
