// What a caller's bound does to a file read as the one that was checked. How it
// is held to its unit is tried with the agent's guards (trust-guards-links.test.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readCheckedFile } from "../src/read-checked.mjs";

test("a file is read up to a bound, and one past it is refused", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "read-checked-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "a.wav");
  writeFileSync(file, "12345");
  assert.equal((await readCheckedFile(root, file, { maxBytes: 5 })).toString(), "12345");
  assert.equal((await readCheckedFile(root, file)).toString(), "12345");
  await assert.rejects(readCheckedFile(root, file, { maxBytes: 4 }), /is 5 bytes, over the 4/);
  await assert.rejects(readCheckedFile(root, file, { maxBytes: 5, beforeOpen: () => appendFileSync(file, "6") }), /is 6 bytes/);
  writeFileSync(file, "");
  assert.equal((await readCheckedFile(root, file, { maxBytes: 4 })).length, 0);
});
