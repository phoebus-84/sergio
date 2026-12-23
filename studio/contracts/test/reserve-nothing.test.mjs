// A process that can be ended at any moment reserves no money (ADR-0093). In a file of its own: it is said once, for the whole process.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reserveNothingHere, reserveSpend, withSpend } from "../src/budget.mjs";

test("a process that reserves nothing throws why, before a line is written and before the work is done", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reserve-nothing-"));
  const call = {
    episode: { channel: "c", series: "s", episode: "e" }, capability: "image.generate", provider: "fake", profile: "fake@v1", purpose: "a test",
    estimate: { currency: "USD", micros: 1 }, priced: true, envelope: null,
  };
  try {
    assert.equal((await reserveSpend(dir, call)).ok, true);
    rmSync(join(dir, "journal"), { recursive: true });
    reserveNothingHere("not from here");
    await assert.rejects(reserveSpend(dir, call), /not from here/);
    let done = false;
    await assert.rejects(withSpend(dir, call, async () => { done = true; return { value: 1 }; }), /not from here/);
    assert.equal(done, false);
    assert.equal(existsSync(join(dir, "journal")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
