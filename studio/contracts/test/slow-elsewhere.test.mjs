// A project of the library on a disk that is slow (look-threads.mjs): it holds a
// person who changes nothing there for a moment, and no longer. Held here by a
// latch that the test opens, so that what waits is told by order and not by time.

import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askedThrough, atTheDoors } from "../src/doors.mjs";
import { deleteFile, moveFile, writeFiles } from "../src/file-history.mjs";
import { guardedNames } from "../src/guarded-names.mjs";
import { putFile } from "../src/guarded-write.mjs";
import { answering } from "../src/look-thread.mjs";
import { threads } from "../src/look-threads.mjs";

/** The latch, one for the file: threads outlive a test. */
let open = true;
let asksIt = false;
const held = [];
for (const name of ["lstatSync", "readdirSync", "readlinkSync"]) {
  const call = fs[name];
  fs[name] = (at, ...rest) => {
    if (String(at).includes("/slow/")) asksIt = true;
    return call(at, ...rest);
  };
}
Object.assign(threads, {
  silentMs: 60, othersMs: 20, slowMs: 5,
  begin: () => {
    const answer = answering();
    let calls = 1;
    return {
      ask: (question, done) => setImmediate(() => {
        asksIt = false;
        const value = answer(question);
        if (asksIt && !open) held.push(() => done(null, value));
        else done(null, value);
      }),
      beats: () => (calls += 1), leave: () => assert.fail("it is not silent"), end: () => undefined,
    };
  },
});

/**
 * A library with a channel `near`, and `far`, a link to a disk whose calls are
 * answered while a latch is open. A question that asks anything of it is held till
 * then, and counts calls all the while: it is slow, never silent.
 */
function latched(t) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "slow-disk-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const root = join(top, "library");
  mkdirSync(join(root, "near", "kept"), { recursive: true });
  writeFileSync(join(root, "near", "kept", "lines.jsonl"), "as it was");
  mkdirSync(join(top, "slow", "far", "series", "s", "episodes", "e", "journal"), { recursive: true });
  symlinkSync(join(root, "near", "kept", "lines.jsonl"), join(top, "slow", "far", "series", "s", "episodes", "e", "journal", "events.jsonl"));
  symlinkSync(join(top, "slow", "far"), join(root, "far"));
  const history = (origin, channel = "near") => ({ root, levelDir: join(root, channel), unit: null, origin, writer: "pi" });
  return {
    root, history,
    shut: () => { open = false; },
    open: () => { open = true; for (const go of held.splice(0)) go(); },
    write: (origin, path, channel) => writeFiles(history(origin, channel), [{ path, content: Buffer.from(origin) }]),
    text: (at) => readFileSync(join(root, at), "utf-8"),
  };
}
/** Whether a promise has ended once others have, and what it ended in. */
const watched = (promise) => {
  const one = { ended: false, promise };
  promise.then(() => { one.ended = true; }, () => { one.ended = true; });
  return one;
};

test("a person's change is not held by a slow disk it is not of: by what was last seen of it; the agent's, and one on it, wait", async (t) => {
  const one = latched(t);
  // A project that is a link has a thread apart: nothing is ever held up behind its questions.
  threads.slowMs = 2 ** 30;
  t.after(() => { threads.slowMs = 5; });
  assert.equal((await one.write("human", "notes.md")).outcome, "written");
  one.shut();
  const agent = watched(one.write("agent", "agent.md"));
  const there = watched(one.write("human", "notes.md", "far"));
  // All of these are answered with the latch shut.
  assert.equal((await one.write("human", "notes.md")).outcome, "written");
  assert.equal((await moveFile(one.history("human"), { from: "notes.md", to: "moved.md" })).outcome, "moved");
  assert.equal((await deleteFile(one.history("human"), { path: "moved.md" })).outcome, "deleted");
  await askedThrough({ by: "human", entry: "a route", touches: [join(one.root, "near")] }, () => atTheDoors(one.root, async () => {
    putFile(join(one.root, "near", "put.md"), "x");
    // What a request does in a tool is of the same places.
    await askedThrough({ by: "human", entry: "a tool" }, () => atTheDoors(one.root, () => putFile(join(one.root, "near", "put.md"), "y")));
  }));
  assert.equal(one.text("near/put.md"), "y");
  // It took long, so nobody waits for it any more, for however short a time: a wait would be seen, no change would end.
  threads.othersMs = 2 ** 30;
  assert.equal((await one.write("human", "at-once.md")).outcome, "written");
  // What was last seen of it holds.
  assert.equal((await one.write("human", "kept/lines.jsonl")).outcome, "record");
  assert.equal((await moveFile(one.history("human"), { from: "kept", to: "elsewhere" })).outcome, "record");
  assert.deepEqual([agent.ended, there.ended], [false, false]);
  threads.othersMs = 20;
  one.open();
  assert.equal((await agent.promise).outcome, "written");
  assert.equal((await there.promise).outcome, "written");
  assert.deepEqual((await guardedNames(one.root)).unknown, []);
});

test("what a person does not wait for goes on being asked, and serves the next look", async (t) => {
  const one = latched(t);
  one.shut();
  // Nothing was ever seen of it: the change goes on.
  assert.equal((await one.write("human", "notes.md")).outcome, "written");
  one.open();
  // No other look is asked for all of it: the one left behind has ended, and is what the next has seen.
  await guardedNames(one.root);
  one.shut();
  assert.equal((await one.write("human", "kept/lines.jsonl")).outcome, "record");
  one.open();
});

test("a slow disk that a project leads to further down holds that project, and not the others beside it", async (t) => {
  const one = latched(t);
  // `near` keeps a series there; `beside` has nothing of it, and is asked by the same thread.
  mkdirSync(join(one.root, "near", "series"));
  symlinkSync(join(one.root, "..", "slow", "far", "series", "s"), join(one.root, "near", "series", "s"));
  mkdirSync(join(one.root, "beside"));
  await guardedNames(one.root);
  one.shut();
  const there = watched(one.write("human", "notes.md"));
  for (let i = 0; i < 3; i += 1) assert.equal((await one.write("human", `n${i}.md`, "beside")).outcome, "written");
  assert.equal(there.ended, false);
  one.open();
  assert.equal((await there.promise).outcome, "written");
});
