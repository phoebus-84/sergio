// A claim that had lapsed when another was taken is lapsed for whoever reads the
// journal, with their clock behind too: it is ended by the clock the next claim
// was taken on, where that is later.

import assert from "node:assert/strict";
import test from "node:test";
import { deriveExecutionState } from "../src/execution-state.mjs";

const T = Date.parse("2027-01-01T12:00:00.000Z"), TTL = 60_000;
const at = (ms) => new Date(T + ms).toISOString();
const line = (type, n, ms, data = {}) => ({ type, at: at(ms), actor: "runtime", data: { stageId: "spec", leaseId: `l${n}`, attemptNumber: n, ...data } });
const claim = (n, ms) => line("stage-leased", n, ms, { ttlMs: TTL, expiresAt: at(ms + TTL), holder: "h" });
const done = (n, ms) => [claim(n, ms), line("stage-started", n, ms), line("stage-completed", n, ms + 1, { outputs: ["spec.md"] })];
const told = (events, ms) => deriveExecutionState(events, ["spec"], new Date(T + ms)).get("spec");

test("the clock put back after a lapsed claim was taken again: the work is done still", () => {
  const events = [claim(1, 0), line("stage-started", 1, 0), ...done(2, 10 * TTL)];
  assert.equal(told(events, 20 * TTL).status, "completed");
  assert.equal(told(events, -TTL).status, "completed");
});

test("a claim never started, and another taken a second before it ran out, started and given back: read with a clock before all, it is as it is at the time the last was taken", () => {
  const events = [...done(6, 0), claim(9, 10 * TTL), claim(10, 11 * TTL - 1_000), line("stage-started", 10, 11 * TTL - 900), line("stage-released", 10, 11 * TTL - 800)];
  const then = told(events, 11 * TTL - 1_000), before = told(events, -TTL);
  assert.deepEqual([before.status, before.attempts.map(({ number, outcome }) => [number, outcome])], [then.status, then.attempts.map(({ number, outcome }) => [number, outcome])]);
});
