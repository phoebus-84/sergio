// A source's files are hashed as a stream: one over 2 GiB, which no single
// read takes, is pinned like any other (ADR-0099).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventory } from "../src/source-pins.mjs";

test("a file over 2 GiB is inventoried", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "source-large-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const size = 2 ** 31 + 4096;
  const file = await open(join(dir, "original.mov"), "w");
  await file.truncate(size);
  await file.close();
  const files = await inventory(dir);
  assert.equal(files["original.mov"].size, size);
  assert.match(files["original.mov"].hash, /^sha256:[0-9a-f]{64}$/);
});
