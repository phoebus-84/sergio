// A project of the library on a disk that does not answer (look-threads.mjs):
// what holds then for a person and for the agent, elsewhere and in it, and when
// the disk is back. The thread that looks is really held (scripts/lib/silent-disk.mjs).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test as testOf } from "node:test";
import { askedThrough, atTheDoors } from "../src/doors.mjs";
import { deleteFile, moveFile, writeFiles } from "../src/file-history.mjs";
import { guardedAt, guardedNames } from "../src/guarded-names.mjs";
import { putFile } from "../src/guarded-write.mjs";
import { askOf, beginThread, threads } from "../src/look-threads.mjs";

/** None of these goes on without end: a thread that is never heard is said, and not waited for. */
const test = (name, work) => testOf(name, { timeout: 120_000 }, work);
const HELD = new URL("../scripts/lib/silent-disk.mjs", import.meta.url).href;
const was = { ...threads };
let begun = 0;
let messages = 0;
before(() => Object.assign(threads, { silentMs: 300, begin: () => {
  begun += 1;
  const thread = beginThread(["--import", HELD]);
  return { ...thread, askAll: (...asked) => { messages += 1; thread.askAll(...asked); } };
} }));
after(() => Object.assign(threads, was));

/** A channel `near`, and `far`, kept on another disk through a link: one of its episodes keeps its journal in `near`. */
function library(t) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "looks-silent-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const root = join(top, "library");
  const put = (at, text = "as it was") => { mkdirSync(dirname(join(top, at)), { recursive: true }); writeFileSync(join(top, at), text); };
  put("library/near/notes.md");
  put("library/near/series/s/episodes/e/journal/events.jsonl");
  put("library/near/kept/lines.jsonl");
  put("silent-disk/far/series/s/episodes/e/notes.md");
  mkdirSync(join(top, "silent-disk/far/series/s/episodes/e/journal"));
  symlinkSync(join(root, "near/kept/lines.jsonl"), join(top, "silent-disk/far/series/s/episodes/e/journal/events.jsonl"));
  symlinkSync(join(top, "silent-disk/far"), join(root, "far"));
  const history = (origin) => ({ root, levelDir: join(root, "near"), unit: null, origin, writer: "pi" });
  return {
    top, root, history,
    silent: () => writeFileSync(join(top, "silent"), ""),
    back: () => rmSync(join(top, "silent"), { force: true }),
    write: (origin, path = "notes.md", content = origin) => writeFiles(history(origin), [{ path, content: Buffer.from(content) }]),
    text: (at) => readFileSync(join(root, at), "utf-8"),
  };
}
/** Until the disk that answers again is heard: the thread that waited says so by itself. */
async function heard(root) {
  for (const until = Date.now() + 100_000; ;) {
    assert.ok(Date.now() < until, "the disk that answers again was not heard");
    const look = await guardedNames(root);
    if (look.unknown.length === 0) return look;
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const several = /^far, x0, x1, x10.* do not answer: the disk they are on .*the agent changes nothing/s;
const words = /^far does not answer: .*(asleep|connected).*the agent changes nothing.*Nothing was changed.*try again$/s;

test("on a disk that does not answer, a person's changes elsewhere are made and the agent's refused, saying what to do; when it is back, all is known again", async (t) => {
  const one = library(t);
  t.after(one.back);
  one.silent();
  assert.equal((await one.write("human")).outcome, "written");
  assert.equal(one.text("near/notes.md"), "human");
  assert.equal((await moveFile(one.history("human"), { from: "notes.md", to: "moved.md" })).outcome, "moved");
  assert.equal((await deleteFile(one.history("human"), { path: "moved.md" })).outcome, "deleted");
  for (const [what, change] of Object.entries({
    write: () => one.write("agent"),
    move: () => moveFile(one.history("agent"), { from: "kept/lines.jsonl", to: "stolen.jsonl" }),
    delete: () => deleteFile(one.history("agent"), { path: "kept/lines.jsonl" }),
  })) {
    const refused = await change();
    assert.equal(refused.outcome, "busy", what);
    assert.match(refused.why, words, what);
  }
  await assert.rejects(askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(one.root, () => putFile(join(one.root, "near/notes.md"), "x"))), (error) => error.code === "FILE_BUSY" && words.test(error.message));
  await askedThrough({ by: "human", entry: "a route" }, () => atTheDoors(one.root, () => putFile(join(one.root, "near/notes.md"), "a person's")));
  assert.equal(one.text("near/notes.md"), "a person's");
  assert.equal(one.text("near/kept/lines.jsonl"), "as it was");

  one.back();
  const look = await heard(one.root);
  assert.equal(guardedAt(look, join(one.root, "near/kept/lines.jsonl"))[0]?.record, "journal");
  assert.equal((await one.write("agent")).outcome, "written");
  for (const origin of ["agent", "human"]) assert.equal((await one.write(origin, "kept/lines.jsonl")).outcome, "record", origin);
});

test("what was last seen of it stands in: a record it keeps elsewhere is still held from everyone", async (t) => {
  const one = library(t);
  t.after(one.back);
  assert.deepEqual((await guardedNames(one.root)).unknown, []);
  one.silent();
  assert.equal((await one.write("human", "kept/lines.jsonl")).outcome, "record");
  assert.equal((await moveFile(one.history("human"), { from: "kept", to: "elsewhere" })).outcome, "record");
  assert.equal((await one.write("human")).outcome, "written");
  assert.deepEqual((await guardedNames(one.root)).unknown, ["far"]);
});

test("a silent disk is asked once: it holds one thread, and nobody waits for it again", async (t) => {
  const one = library(t);
  t.after(one.back);
  await guardedNames(one.root);
  one.silent();
  await one.write("human");
  const { silentMs } = threads;
  // From here on a wait for it would be seen: no look would end.
  threads.silentMs = 2 ** 30;
  t.after(() => { threads.silentMs = silentMs; });
  const before = begun;
  for (let i = 0; i < 20; i += 1) assert.equal((await one.write("human", `n${i}.md`)).outcome, "written");
  assert.ok(begun - before <= 1, `${begun - before} threads more`);
  // Led elsewhere by its link, it is asked anew at once, whatever became of the old disk.
  mkdirSync(join(one.top, "other/far"), { recursive: true });
  symlinkSync(join(one.top, "other/far"), join(one.top, "new"));
  renameSync(join(one.top, "new"), join(one.root, "far"));
  assert.deepEqual((await guardedNames(one.root)).unknown, []);
  assert.equal((await one.write("agent")).outcome, "written");
});

test("several projects on it are not waited for one after another, nor the rest of the library read as silent", async (t) => {
  const one = library(t);
  t.after(one.back);
  const all = ["far"];
  for (let i = 0; i < 11; i += 1) {
    mkdirSync(join(one.top, `silent-disk/x${i}/series`), { recursive: true });
    symlinkSync(join(one.top, `silent-disk/x${i}`), join(one.root, `x${i}`));
    all.push(`x${i}`);
  }
  one.silent();
  assert.equal((await one.write("human")).outcome, "written");
  assert.deepEqual((await guardedNames(one.root)).unknown, all.sort());
  assert.match((await one.write("agent")).why, several);
  one.back();
  const whole = await heard(one.root);
  assert.equal(whole.levels.get(join(one.root, "x10"))?.kind, "channel");
  assert.ok(existsSync(join(one.root, "near")));
});

/** A library of folders, with no link: `silent-disk` among them is a disk connected there. */
function manyFolders(t, n) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "looks-many-")));
  const back = () => rmSync(join(root, "silent"), { force: true });
  t.after(() => { back(); rmSync(root, { recursive: true, force: true }); });
  const names = [...Array.from({ length: n }, (_, i) => `a${i}`), "silent-disk", ...Array.from({ length: n }, (_, i) => `z${i}`)];
  for (const name of names) mkdirSync(join(root, name, "series/s/episodes/e/journal"), { recursive: true });
  return { root, names, back, silent: () => writeFileSync(join(root, "silent"), "") };
}

test("a look at a library of many projects asks of them in few messages, first and later", async (t) => {
  const { root, names } = manyFolders(t, 200);
  for (const [which, most] of [["first", names.length / 4], ["later", 10]]) {
    messages = 0;
    const look = await guardedNames(root);
    assert.ok(messages > 0 && messages <= most, `${which}: ${messages} messages of ${names.length} projects`);
    assert.deepEqual([look.unknown, names.filter((name) => look.levels.get(join(root, name))?.kind !== "channel")], [[], []]);
  }
});

for (const known of [false, true]) {
  test(`of many projects asked of in one message, the one whose disk does not answer is told, and no other: ${known ? "seen before" : "never seen"}`, async (t) => {
    const { root, names, silent, back } = manyFolders(t, 40);
    if (known) await guardedNames(root);
    silent();
    const look = await guardedNames(root);
    assert.deepEqual(look.unknown, ["silent-disk"]);
    assert.deepEqual(names.filter((name) => look.levels.get(join(root, name, "series/s/episodes/e"))?.kind !== "episode"), known ? [] : ["silent-disk"]);
    const history = (origin) => ({ root, levelDir: join(root, "z0"), unit: null, origin, writer: "pi" });
    assert.equal((await writeFiles(history("human"), [{ path: "n.md", content: Buffer.from("x") }])).outcome, "written");
    assert.match((await writeFiles(history("agent"), [{ path: "n.md", content: Buffer.from("x") }])).why, /^silent-disk does not answer/);
    back();
    assert.equal((await heard(root)).levels.get(join(root, "silent-disk/series/s"))?.kind, "series");
    assert.equal((await writeFiles(history("agent"), [{ path: "n.md", content: Buffer.from("x") }])).outcome, "written");
  });
}

test("what was asked behind a slow question, in the same message, is asked of another thread, and answered while that one goes on", async (t) => {
  const { root, silent, back } = manyFolders(t, 6);
  const { silentMs, slowMs } = threads;
  Object.assign(threads, { silentMs: 2 ** 30, slowMs: 20 });
  t.after(() => Object.assign(threads, { silentMs, slowMs }));
  const lane = (name) => ({ key: join(root, name), leads: "" });
  const kind = (name) => askOf(lane(name), { what: "kind", of: join(root, name) });
  // A thread that is begun, and has nothing to do.
  assert.equal(await kind("a0"), "d");
  silent();
  let isOver = false;
  const before = kind("a1");
  const slow = kind("silent-disk").finally(() => { isOver = true; });
  const after = ["a2", "a3", "z0", "z1", "z2"].map(kind);
  // Of the same project, it waits for its turn.
  const same = askOf(lane("silent-disk"), { what: "kind", of: join(root, "silent-disk/series") });
  assert.deepEqual([await before, await Promise.all(after), isOver], ["d", Array(5).fill("d"), false]);
  back();
  assert.deepEqual([await slow, await same], ["d", "d"]);
});

test("a person's change in any other project of the same message is made while a slow one goes on", async (t) => {
  const { root, names, silent, back } = manyFolders(t, 40);
  await guardedNames(root);
  const { silentMs, slowMs } = threads;
  // It is never said to be silent: whoever waited for it would wait for ever.
  Object.assign(threads, { silentMs: 2 ** 30, slowMs: 20 });
  t.after(() => Object.assign(threads, { silentMs, slowMs }));
  silent();
  const every = names.filter((name) => name !== "silent-disk");
  const written = await Promise.all(every.map((name) => writeFiles({ root, levelDir: join(root, name), unit: null, origin: "human", writer: "gateway" }, [{ path: "n.md", content: Buffer.from("x") }])));
  assert.deepEqual(new Set(written.map(({ outcome }) => outcome)), new Set(["written"]));
  back();
  await heard(root);
});
