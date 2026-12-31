// Changes of one library, judged as if one were made after the other
// (one-at-a-time.mjs): a move alone, writes side by side, in the order asked.

import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { judgements, moveFile, restoreFile, writeFiles } from "../src/file-history.mjs";
import { TurnBusy, madeAtOnce, madeInTurn, madeSoFar, waits } from "../src/one-at-a-time.mjs";
import { decidesBy } from "../src/who-decides.mjs";

// Nothing here is of who decides (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

/** Works that end when told to, and what is under way. */
function works(root) {
  const under = [];
  const begin = (name, alone) => {
    let end;
    const ended = new Promise((resolve, reject) => { end = (error) => (error ? reject(error) : resolve(name)); });
    const done = madeInTurn(root, { alone }, async () => {
      under.push(name);
      try {
        return await ended;
      } finally {
        under.splice(under.indexOf(name), 1);
      }
    });
    done.catch(() => undefined);
    return { end, done };
  };
  return { under, begin };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("writes go side by side, and a move alone, in the order they were asked", async () => {
  const root = "/library/one";
  const { under, begin } = works(root);
  const [a, b, move, c, last] = [begin("a"), begin("b"), begin("move", true), begin("c"), begin("last", true)];
  await turn();
  assert.deepEqual(under, ["a", "b"], "what comes after a move waits for it");
  a.end();
  await a.done;
  await turn();
  assert.deepEqual(under, ["b"]);
  b.end();
  await b.done;
  await turn();
  assert.deepEqual(under, ["move"]);
  assert.deepEqual(madeSoFar(root), { alone: 0, beside: 2, deciding: 0 });
  move.end(new Error("stopped"));
  await assert.rejects(move.done, /stopped/);
  await turn();
  assert.deepEqual(under, ["c"], "one that fails lets the next in");
  assert.deepEqual(madeSoFar(root), { alone: 1, beside: 2, deciding: 0 }, "and counts: some of it may be made");
  c.end();
  last.end();
  assert.equal(await last.done, "last");
  madeAtOnce(root);
  madeAtOnce(root, { alone: true });
  assert.deepEqual(madeSoFar(root), { alone: 3, beside: 4, deciding: 0 });
});

test("libraries do not wait for one another", async () => {
  const [one, two] = [works("/library/two"), works("/library/three")];
  const move = one.begin("move", true);
  const other = two.begin("other", true);
  await turn();
  assert.deepEqual([one.under, two.under], [["move"], ["other"]]);
  move.end();
  other.end();
  await Promise.all([move.done, other.done]);
});

test("a turn is waited for so long and no longer: a change that never ends stops none for good", async (t) => {
  const root = "/library/four";
  const { mostMs } = waits;
  waits.mostMs = 40;
  t.after(() => { waits.mostMs = mostMs; });
  const { under, begin } = works(root);
  const never = begin("never");
  const move = begin("move", true);
  // Behind the move, and beside what never ends once the move has given up.
  const after = begin("after");
  await assert.rejects(move.done, (error) => error instanceof TurnBusy && error.code === "FILE_BUSY" && /try again/.test(error.why));
  await turn();
  assert.deepEqual(under, ["never", "after"]);
  after.end();
  await after.done;
  // One made alone that never ends: each of those behind it is told, in its time.
  never.end();
  await never.done;
  const alone = begin("alone", true);
  await Promise.all([begin("one"), begin("two", true)].map(({ done }) => assert.rejects(done, TurnBusy)));
  assert.deepEqual(under, ["alone"]);
  alone.end();
  await alone.done;
  const last = begin("last", true);
  last.end();
  assert.equal(await last.done, "last", "when it ends, all is as before");
  assert.deepEqual(madeSoFar(root), { alone: 2, beside: 2, deciding: 0 }, "what gave up was not made");
});

test("a turn asked inside a turn of the same library is a fault, said at once and not waited for", async () => {
  await assert.rejects(madeInTurn("/library/five", {}, () => madeInTurn("/library/five", {}, async () => "never")), /inside the turn of another/);
  await assert.rejects(madeInTurn("/library/five", { alone: true }, async () => { await turn(); return madeInTurn("/library/five", { alone: true }, async () => "never"); }), /inside the turn/);
  assert.equal(await madeInTurn("/library/five", { alone: true }, () => madeInTurn("/library/six", { alone: true }, async () => "another library")), "another library");
  assert.equal(await madeInTurn("/library/five", { alone: true }, async () => "free"), "free");
});

test("what is long of a change, a copy, is made before its turn: other changes are made meanwhile", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "one-at-a-time-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "c"));
  const history = { root, levelDir: join(root, "c"), unit: null, origin: "human", writer: "gateway" };
  const write = (path, content) => writeFiles(history, [{ path, content: Buffer.from(content) }]);
  await write("long.mov", "one");
  const [{ previous }] = (await write("long.mov", "two")).files;
  writeFileSync(join(root, "c", "a.md"), "a");
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  // The copy of what is put back, that ends when told to.
  const { copyFile, link } = fs.promises;
  let copying, end;
  const [begun, ended] = [new Promise((resolve) => { copying = resolve; }), new Promise((resolve) => { end = resolve; })];
  const held = t.mock.method(fs.promises, "copyFile", async (from, to, ...rest) => {
    if (String(from).endsWith(previous.id)) {
      copying();
      await ended;
    }
    return copyFile(from, to, ...rest);
  });
  syncBuiltinESMExports();
  const restored = restoreFile(history, { path: "long.mov", id: previous.id });
  await begun;
  assert.equal((await moveFile(history, { from: "a.md", to: "made/b.md" })).outcome, "moved");
  assert.equal((await write("small.md", "x")).outcome, "written");
  assert.equal(readFileSync(join(root, "c", "long.mov"), "utf-8"), "two", "not put yet");
  end();
  assert.equal((await restored).outcome, "restored");
  assert.equal(readFileSync(join(root, "c", "long.mov"), "utf-8"), "one");
  held.mock.restore();

  // A file moved on such a disk is a copy too.
  let second;
  const again = new Promise((resolve) => { second = resolve; });
  let go;
  const told = new Promise((resolve) => { go = resolve; });
  t.mock.method(fs.promises, "link", async (from, to) => {
    if (String(from).endsWith("long.mov")) throw Object.assign(new Error("no hard links"), { code: "EPERM" });
    return link(from, to);
  });
  t.mock.method(fs.promises, "copyFile", async (from, to, ...rest) => {
    if (String(from).endsWith("long.mov")) {
      second();
      await told;
    }
    return copyFile(from, to, ...rest);
  });
  syncBuiltinESMExports();
  const moved = moveFile(history, { from: "long.mov", to: "there/long.mov" });
  await again;
  assert.equal((await moveFile(history, { from: "made/b.md", to: "c.md" })).outcome, "moved");
  assert.equal((await write("small.md", "y")).outcome, "written");
  go();
  assert.equal((await moved).outcome, "moved");
  assert.equal(existsSync(join(root, "c", "long.mov")), false);
  assert.equal(readFileSync(join(root, "c", "there", "long.mov"), "utf-8"), "one");
});

test("a file made while a move is judged has it judged again when it would be a guarded one by then, and else not", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "one-at-a-time-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "f", "scenes", "a", "shots"), { recursive: true });
  writeFileSync(join(root, "f", "film.yaml"), "");
  mkdirSync(join(root, "f", "kept", "artifacts"), { recursive: true });
  symlinkSync(join(root, "f", "kept"), join(root, "f", "alias"));
  const history = { root, levelDir: join(root, "f"), unit: null, origin: "agent", writer: "pi" };
  for (const [path, outcome, times] of [["kept/notes.md", "moved", 1], ["kept/artifacts/cut-record.json", "busy", 2]]) {
    let asked = 0;
    const done = await moveFile(history, {
      from: "alias", to: "scenes/a/shots/x",
      // Judged, and then, before it is made, a file is written where the link leads.
      allow: async () => {
        asked += 1;
        if (asked === 1) assert.equal((await writeFiles({ ...history, origin: "human" }, [{ path, content: Buffer.from("x") }])).outcome, "written");
        else return existsSync(join(root, "f", path)) && "a record is there";
        return null;
      },
    });
    assert.equal(asked >= times, true, path);
    assert.equal(done.outcome === "moved", outcome === "moved", `${path}: ${done.outcome}`);
    if (done.outcome === "moved") await moveFile({ ...history, origin: "human" }, { from: "scenes/a/shots/x", to: "alias" });
  }
});

test("a step of many files is judged as often as it takes while it goes on: what is made is not counted against the next", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "one-at-a-time-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "c"));
  const files = Array.from({ length: judgements.most * 3 }, (_, i) => ({ path: `${i}.md`, content: Buffer.from("x") }));
  // Something is moved in the library as each is put.
  const placed = () => madeAtOnce(root, { alone: true });
  const { outcome, files: written } = await writeFiles({ root, levelDir: join(root, "c"), unit: null, origin: "agent", writer: "pi", placed }, files);
  assert.equal(outcome, "written");
  assert.equal(written.length, files.length);
});
