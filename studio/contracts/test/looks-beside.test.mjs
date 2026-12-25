// What a look asks of the disk, counted and not timed: of each project of the
// library a few calls, whoever asks; of what lies beside the library's root,
// nothing; and what it does in the process itself grows as the projects do.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { A_LOOK, BESIDE, askedOfTheDisk, beside, forEach } from "../scripts/lib/questions-asked.mjs";
import { askedThrough, atTheDoors, inOneGo } from "../src/doors.mjs";
import { moveFile, writeFiles } from "../src/file-history.mjs";
import { goneFrom } from "../src/guarded-names.mjs";
import { putFile } from "../src/guarded-write.mjs";
import { Line } from "../src/look-threads.mjs";

/** A library, and `count` folders in `where`: "in" it, projects of it, or "above", beside its root. */
function crowded(t, where) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "looks-beside-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const root = join(top, "library");
  const unit = join(root, "c/series/s/episodes/e");
  mkdirSync(join(unit, "journal"), { recursive: true });
  for (let i = 0; i < BESIDE; i += 1) mkdirSync(join(where === "in" ? root : top, beside(i)));
  const history = (origin) => ({ root, levelDir: unit, unit: { channel: "c", series: "s", episode: "e" }, origin, writer: "gateway" });
  let n = 0;
  const as = (by, work) => () => askedThrough({ by, entry: "a test" }, () => work());
  return {
    "a write at once, for the agent": as("agent", () => atTheDoors(root, () => putFile(join(unit, "b.md"), `${n += 1}`))),
    "a work in one go, for a person": as("human", () => inOneGo(root, () => putFile(join(unit, "b.md"), `${n += 1}`))),
    "a work in one go, for nobody that is known": () => inOneGo(root, () => putFile(join(unit, "b.md"), `${n += 1}`)),
    "a write by the history, for the agent": () => writeFiles(history("agent"), [{ path: "a.md", content: Buffer.from(`${n += 1}`) }]),
    "a write by the history, for a person": () => writeFiles(history("human"), [{ path: "a.md", content: Buffer.from(`${n += 1}`) }]),
    "a move, for the agent": async () => assert.equal((await moveFile(history("agent"), { from: "a.md", to: "c.md" })).outcome, "moved"),
  };
}

test("each project of the library costs a few calls a look, whoever asks, and what lies beside its root none", async (t) => {
  const asked = askedOfTheDisk();
  t.after(() => asked.end());
  for (const [what, work] of Object.entries(crowded(t, "above"))) assert.equal(forEach(await asked.of(work)), 0, `${what}: beside the root`);
  for (const [what, work] of Object.entries(crowded(t, "in"))) {
    const cost = forEach(await asked.of(work));
    assert.ok(cost > 0 && cost <= A_LOOK, `${what}: ${cost} calls for each project`);
  }
});

test("what a look does in the process itself grows as the projects of the library, not as their square", () => {
  const steps = (projects) => {
    let read = 0;
    const named = Array.from({ length: projects }, (_, i) => ({ get name() { read += 1; return `p${i}`; } }));
    assert.deepEqual(goneFrom(named, [null, ...Array.from({ length: projects }, (_, i) => `p${i}`), "gone"]), ["gone"]);
    const line = new Line();
    for (let i = 0; i < projects; i += 1) line.push(i);
    for (let i = 0; i < projects; i += 1) assert.equal(line.shift(), i);
    assert.deepEqual([line.length, line.shift()], [0, undefined]);
    return { read, moved: line.moved };
  };
  const [few, many] = [steps(2_000), steps(4_000)];
  for (const [what, count] of Object.entries(few)) assert.ok(many[what] <= count * 2.2, `${what}: ${count} for 2,000 projects, ${many[what]} for 4,000`);
});

test("a line gives up those that are asked for, and keeps the others in their order", () => {
  const line = new Line();
  for (let i = 0; i < 9; i += 1) line.push(i);
  assert.equal(line.shift(), 0);
  assert.deepEqual(line.take((i) => i % 2 === 0), [2, 4, 6, 8]);
  line.push(10);
  assert.deepEqual([line.length, line.shift(), line.take(), line.length], [5, 1, [3, 5, 7, 10], 0]);
});
