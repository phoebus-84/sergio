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
import { askOf, threads } from "../src/look-threads.mjs";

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
    /** Lets go what is held now, and holds what comes after. */
    openOnce: () => { for (const go of held.splice(0)) go(); },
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

for (const [what, change] of Object.entries({
  move: (one, from) => moveFile(one.history("agent"), { from, to: `made/${from}` }),
  delete: (one, from) => deleteFile(one.history("agent"), { path: from }),
})) {
  test(`an agent's ${what} that waits for a slow disk holds no turn: a person's writes beside it are answered`, async (t) => {
    const one = latched(t);
    for (const path of ["a.md", "b.md"]) assert.equal((await one.write("human", path)).outcome, "written");
    one.shut();
    const agent = watched(change(one, "a.md"));
    for (let i = 0; i < 5; i += 1) assert.equal((await one.write("human", `new${i}.md`)).outcome, "written");
    assert.equal((await moveFile(one.history("human"), { from: "new0.md", to: "other0.md" })).outcome, "moved");
    assert.equal(agent.ended, false);
    // Judged by what is not so any more, it is judged again, as often as it may: outside its turn each time, so that every one of these is answered with the latch shut on it again.
    for (let i = 5; !agent.ended; i += 1) {
      one.openOnce();
      for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setImmediate(resolve));
      assert.equal((await one.write("human", `new${i}.md`)).outcome, "written", `${i}`);
    }
    one.open();
    // Ended with the latch never open for long: by so many tries.
    assert.ok(["moved", "deleted", "busy"].includes((await agent.promise).outcome));
  });

  test(`an agent's ${what} is made while a person makes files without pause: they are nothing to it`, async (t) => {
    const one = latched(t);
    await one.write("human", "a.md");
    let on = true;
    let made = 0;
    const person = (async () => { while (on) { assert.equal((await one.write("human", `p${made}.md`)).outcome, "written"); made += 1; } })();
    const { outcome } = await change(one, "a.md");
    on = false;
    await person;
    assert.ok(made > 0);
    assert.ok(["moved", "deleted"].includes(outcome), outcome);
  });

  test(`an agent's ${what} ends while the library is moved about without pause: refused in words after so many tries, with nothing changed`, async (t) => {
    const one = latched(t);
    for (const path of ["a.md", "m0.md"]) await one.write("human", path);
    one.shut();
    const agent = watched(change(one, "a.md"));
    // Each time it has been judged, something was moved.
    for (let i = 0; !agent.ended; i += 1) {
      assert.equal((await moveFile(one.history("human"), { from: `m${i}.md`, to: `m${i + 1}.md` })).outcome, "moved");
      one.openOnce();
      for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setImmediate(resolve));
    }
    const { outcome, why } = await agent.promise;
    one.open();
    assert.equal(outcome, "busy");
    assert.match(why, /^The library was changed by others each time this was judged: nothing was changed, ask again$/);
    assert.equal(one.text("near/a.md"), "human");
  });

  test(`a person who saves over what is there does not have an agent's ${what} judged again`, async (t) => {
    const one = latched(t);
    for (const path of ["a.md", "saved.md"]) await one.write("human", path);
    let on = true;
    const person = (async () => { while (on) await one.write("human", "saved.md"); })();
    const { outcome } = await change(one, "a.md");
    on = false;
    await person;
    assert.ok(["moved", "deleted"].includes(outcome), outcome);
  });
}

test("a move is judged by one look of a slow disk: the look after it asks that disk nothing more", async (t) => {
  const one = latched(t);
  await one.write("human", "a.md");
  one.shut();
  const agent = watched(moveFile(one.history("agent"), { from: "a.md", to: "made/a.md" }));
  while (held.length === 0) await new Promise((resolve) => setImmediate(resolve));
  one.openOnce();
  // The latch is shut again: anything more it asked would never be answered.
  assert.equal((await agent.promise).outcome, "moved");
  one.open();
});

test("what is asked beside the looks waits behind none of them", async (t) => {
  const one = latched(t);
  one.shut();
  const lane = { key: "a slow project", leads: "elsewhere" };
  const look = watched(askOf(lane, { what: "kind", memory: "a look", of: join(one.root, "..", "slow", "far") }));
  while (held.length === 0) await new Promise((resolve) => setImmediate(resolve));
  const next = watched(askOf(lane, { what: "kind", memory: "a look", of: join(one.root, "near") }));
  assert.equal(await askOf(lane, { what: "kind", of: join(one.root, "near") }), "d");
  assert.deepEqual([look.ended, next.ended], [false, false]);
  one.open();
  assert.deepEqual([await look.promise, await next.promise], ["d", "d"]);
});
