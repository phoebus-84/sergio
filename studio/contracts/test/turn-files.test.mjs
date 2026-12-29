// What an agent writes by itself in a turn, in the history (ADR-0090): plain
// file operations between a turn's baseline and its end, on an episode and on
// a film, with changes made through the history function among them.

import { test } from "node:test";
import assert from "node:assert/strict";
import fsp, { chmod, cp, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { deleteFile, journalChange, moveFile, restoreFile, revisionOf, writeFiles } from "../src/file-history.mjs";
import { placeOutputs, withStaging } from "../src/unit-outputs.mjs";
import { withLibraryLocks } from "../src/file-locks.mjs";
import { appendJournalEvent, parseJournal } from "../src/journal.mjs";
import { reportMaking, reportWrite, withLedger } from "../src/write-ledger.mjs";
import { besideUnreported, closeUnrecorded, dropGone, letBe, reconcileTurn, requestLedger, takeBaseline, takeOver, turnsLeft, unitsWithTurns } from "../src/turn-files.mjs";

const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const FILM = { channel: "tide", series: "_", episode: "_" };
const SCENE = { channel: "tide", series: "shore", episode: "_" };

async function library(t, unit = EPISODE) {
  const root = await mkdtemp(path.join(tmpdir(), "turn-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const episode = path.join(root, "lessons", "series", "physics", "episodes", "tides");
  const film = path.join(root, "tide");
  const scene = path.join(film, "scenes", "shore");
  await mkdir(episode, { recursive: true });
  await mkdir(scene, { recursive: true });
  await writeFile(path.join(film, "film.yaml"), "slug: tide\n");
  await writeFile(path.join(scene, "scene.yaml"), "slug: shore\n");
  const dir = unit === EPISODE ? episode : unit === FILM ? film : scene;
  const at = (name) => path.join(dir, name);
  const linesOf = async (folder) => parseJournal(await readFile(path.join(folder, "journal", "events.jsonl"), "utf-8").catch(() => ""), { strict: true });
  const person = { root, unit, origin: "human" };
  return {
    root, dir, scene, at, linesOf, person,
    lines: () => linesOf(dir),
    text: (name) => readFile(at(name), "utf-8"),
    put: async (name, content) => { await mkdir(path.dirname(at(name)), { recursive: true }); await writeFile(at(name), content); },
    begin: async (id = "turn_1", limits = {}, clock = {}) => {
      const taken = await takeBaseline(root, unit, id, { limits, clock });
      if (taken) t.after(() => taken.lease.letGo());
      return taken;
    },
    end: (id = "turn_1", options) => reconcileTurn(root, unit, id, options),
    /** Ask an entry's undo, as the gateway's journal offers it. */
    undo: (line) => restoreFile(person, { path: line.data.path, id: line.data.previous, expected: line.data.change === "deleted" ? null : line.data.revision }),
  };
}
/** A baseline whose lease is nobody's to renew. */
const begun = async (...args) => { const taken = await takeBaseline(...args); taken.lease.letGo(); return taken; };
const brief = ({ data }) => [data.change, data.path, ...(data.to ? [data.to] : [])];

for (const [name, unit] of [["an episode", EPISODE], ["a film", FILM]]) {
  test(`what the agent rewrites, deletes and makes in ${name} is one step, and each is put back`, async (t) => {
    const { at, begin, end, lines, put, text, undo } = await library(t, unit);
    await put("script.md", "one");
    await put("prompts/shot.json", "{}");
    await put("notes.md", "same");
    await begin();
    await writeFile(at("script.md"), "two");
    await writeFile(at("script.md"), "three");
    await rm(at("prompts/shot.json"));
    await put("bible/world.md", "new");
    await writeFile(at("notes.md"), "same"); // written again, and not changed
    assert.deepEqual(await end(), { outcome: "closed", changed: 4, left: 0 });

    const said = await lines();
    assert.deepEqual(said.map(brief), [["created", "bible/world.md"], ["deleted", "prompts/shot.json"], ["written", "script.md"]]);
    for (const line of said) assert.deepEqual([line.correlationId, line.data.origin, line.actor, line.episodeRef], ["turn_1", "agent", "gateway", unit]);
    assert.equal(said[2].data.revision, revisionOf("three"));
    assert.deepEqual([said[0].data.previous, "notKept" in said[0].data], [null, false]);
    for (const line of [said[2], said[1]]) assert.equal((await undo(line)).outcome, "restored");
    assert.deepEqual([await text("script.md"), await text("prompts/shot.json")], ["one", "{}"]);
    await assert.rejects(readdir(at(".cache/turns")), { code: "ENOENT" });
  });
}

test("a person's edit in the middle of a turn is theirs, and each of the three undoes to the right content", async (t) => {
  const { at, begin, end, lines, person, put, text } = await library(t);
  await put("script.md", "at the start");
  await begin();
  await writeFile(at("script.md"), "the agent's first");
  const mine = await writeFiles(person, [{ path: "script.md", content: Buffer.from("the person's"), expected: revisionOf("the agent's first") }]);
  assert.equal(mine.outcome, "written");
  await writeFile(at("script.md"), "the agent's second");
  await end();
  const said = await lines();
  assert.deepEqual(said.map(({ data }) => [data.origin, data.change, data.revision]), [
    ["agent", "written", revisionOf("the agent's first")],
    ["human", "written", revisionOf("the person's")],
    ["agent", "written", revisionOf("the agent's second")],
  ]);
  assert.deepEqual([said[0].correlationId, said[2].correlationId], ["turn_1", "turn_1"]);
  for (const [i, content] of [[2, "the person's"], [1, "the agent's first"], [0, "at the start"]]) {
    assert.equal((await restoreFile(person, { path: "script.md", id: said[i].data.previous, expected: said[i].data.revision })).outcome, "restored");
    assert.equal(await text("script.md"), content);
  }
});

test("what a person alone changed in a turn is never said to be the agent's", async (t) => {
  const { at, begin, end, lines, person, put } = await library(t);
  for (const name of ["a.md", "b.md", "c.md", "clip.mp4", "sub/d.md"]) await put(name, name);
  await begin();
  await writeFiles(person, [{ path: "a.md", content: Buffer.from("2") }, { path: "new.png", content: Buffer.from("x") }]);
  await deleteFile(person, { path: "b.md" });
  await moveFile(person, { from: "c.md", to: "moved.md" });
  await moveFile(person, { from: "clip.mp4", to: "clips/clip.mp4" });
  await deleteFile(person, { path: "sub", recursive: true });
  const before = await lines();
  assert.equal(before.every(({ data }) => data.origin === "human"), true);
  await end();
  assert.equal((await lines()).length, before.length);
  // Nor what the agent does after is told from anything but that.
  await begin("turn_2");
  await moveFile(person, { from: "moved.md", to: "again.md" });
  await writeFile(at("again.md"), "the agent's");
  await end("turn_2");
  const last = (await lines()).at(-1);
  assert.deepEqual([...brief(last), last.data.origin], ["written", "again.md", "agent"]);
  assert.equal(await readFile(at(`.revisions/again.md/${last.data.previous}`), "utf-8"), "c.md");
});

test("a folder a person deletes says first what the agent had done in it", async (t) => {
  const { at, begin, end, lines, person, put } = await library(t);
  await put("drafts/one.md", "one");
  await begin();
  await writeFile(at("drafts/one.md"), "two");
  await deleteFile(person, { path: "drafts", recursive: true });
  await end();
  assert.deepEqual((await lines()).map((line) => [line.data.origin, ...brief(line)]), [["agent", "written", "drafts/one.md"], ["human", "deleted", "drafts"]]);
});

test("a file a tool changed through the history function is not said twice, whether or not it knew of the turn", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  await put("a.md", "one");
  await put("b.md", "one");
  await begin();
  await writeFiles({ root, unit: EPISODE, origin: "agent", writer: "pi", correlationId: "run_1" }, [{ path: "a.md", content: Buffer.from("two") }]);
  // One that writes and says it by itself, as a later function of the engine's might.
  const say = (data) => journalChange(root, EPISODE, { type: "file-changed", data: { kind: "file", previous: null, origin: "agent", ...data } }, { correlationId: "run_2" });
  await writeFile(at("b.md"), "two");
  await say({ change: "written", path: "b.md", revision: revisionOf("two") });
  await writeFile(at("c.png"), "made");
  await say({ change: "created", path: "c.png", revision: revisionOf("made") });
  await end();
  assert.deepEqual((await lines()).map((line) => [line.correlationId, line.data.path]), [["run_1", "a.md"], ["run_2", "b.md"], ["run_2", "c.png"]]);
});

test("media the agent replaces or deletes by itself is said, and that its content was not kept", async (t) => {
  const { at, begin, end, lines, put } = await library(t);
  await put("clip.mp4", "one");
  await put("voice.wav", "one");
  await put("still.png", "same");
  await put("big.md", "a text over the bound");
  await begin("turn_1", { fileBytes: 10 });
  await writeFile(at("clip.mp4"), "another");
  await rm(at("voice.wav"));
  await writeFile(at("big.md"), "a text over the bound, changed");
  await end();
  assert.deepEqual((await lines()).map(({ data }) => [data.change, data.path, data.previous, data.notKept]), [
    ["written", "big.md", null, true], ["written", "clip.mp4", null, true], ["deleted", "voice.wav", null, true],
  ]);
});

test("media is told changed by its size and times, its bytes never read, and the line says its revision is not known", async (t) => {
  const { at, begin, end, lines, person, put } = await library(t);
  await writeFiles(person, [{ path: "moded.mp4", content: Buffer.from("frames") }, { path: "replaced.mp4", content: Buffer.from("same size") }]);
  await begin();
  await chmod(at("moded.mp4"), 0o600);
  await writeFile(at("replaced.mp4"), "another size");
  await put("made.png", "x");
  // A clip no one could read in the time of a test: 200 GB.
  const clip = await open(at("huge.mp4"), "w");
  await clip.truncate(200 * 2 ** 30);
  await clip.close();
  const from = performance.now();
  await end();
  assert.ok(performance.now() - from < 5_000);
  assert.deepEqual((await lines()).slice(2).map((line) => [...brief(line), line.data.revision, line.data.revisionUnknown, line.data.notKept]), [
    ["created", "huge.mp4", undefined, true, undefined], ["created", "made.png", undefined, true, undefined], ["written", "replaced.mp4", undefined, true, true],
  ]);
});

test("a rename is a delete and a create when the content is kept, and a move when it is not", async (t) => {
  const { at, begin, end, lines, put, text, undo } = await library(t);
  await put("draft.md", "words");
  await put("take.mp4", "frames");
  await begin();
  await rename(at("draft.md"), at("script.md"));
  await mkdir(at("clips"));
  await rename(at("take.mp4"), at("clips/take.mp4"));
  await end();
  const said = await lines();
  assert.deepEqual(said.map(brief), [["deleted", "draft.md"], ["created", "script.md"], ["moved", "take.mp4", "clips/take.mp4"]]);
  assert.equal(said.some(({ data }) => data.notKept), false);
  assert.equal((await undo(said[0])).outcome, "restored");
  assert.deepEqual([await text("draft.md"), await text("script.md")], ["words", "words"]);
});

test("a turn left by a crash is said once, whatever it had said before it stopped", async (t) => {
  const { root, at, begin, dir, end, lines, put } = await library(t);
  await put("a.md", "one");
  await put("b.md", "one");
  await begin();
  await writeFile(at("a.md"), "two");
  await writeFile(at("b.md"), "two");
  // Stopped after the first line, before the state was noted.
  const keep = path.join(root, "turn");
  await cp(path.join(dir, ".cache", "turns", "turn_1"), keep, { recursive: true });
  await end();
  const all = await readFile(at("journal/events.jsonl"), "utf-8");
  await writeFile(at("journal/events.jsonl"), all.slice(0, all.indexOf("\n") + 1));
  await cp(keep, path.join(dir, ".cache", "turns", "turn_1"), { recursive: true });
  // And one whose baseline never was whole.
  await mkdir(at(".cache/turns/.turn_0/content"), { recursive: true });
  await rm(path.join(root, ".locks/turns"), { recursive: true, force: true });
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: ["turn_1"] });
  assert.deepEqual(await readdir(at(".cache/turns")), ["turn_1"]);
  await end();
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"], ["written", "b.md"]]);
  await assert.rejects(readdir(at(".cache/turns")), { code: "ENOENT" });
});

test("what cannot be said yet keeps the baseline, and is said when the turn is ended again", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  await put("a.md", "one");
  await put("b.md", "one");
  await begin();
  await writeFile(at("a.md"), "two");
  await writeFile(at("b.md"), "two");
  const warned = [];
  const lock = await (await import("../src/file-place.mjs")).entryLockIn(at("."), at("a.md"));
  // Another process holds the first: a lock file, no change asked in this one.
  const { takeLock, releaseLock } = await import("../src/lock-file.mjs");
  await withLibraryLocks(root, [lock], async () => {});
  const held = await takeLock(path.join(root, ".locks", `${createHash("sha256").update(lock).digest("hex")}.lock`), lock, Date.now, 30_000);
  assert.deepEqual(await end("turn_1", { waitMs: 50, warn: (message) => warned.push(message) }), { outcome: "left", changed: 2, left: 1 });
  assert.deepEqual(warned, []);
  await releaseLock(held);
  assert.equal((await end()).left, 0);
  assert.deepEqual((await lines()).map(brief), [["written", "b.md"], ["written", "a.md"]]);
});

test("a film's turn and its scene's at once say a file of the scene once, in the journal of the first to end", async (t) => {
  const { root, linesOf, lines, put, scene } = await library(t, FILM);
  await put("scenes/shore/script.md", "one");
  await begun(root, FILM, "turn_film");
  await begun(root, SCENE, "turn_scene");
  await writeFile(path.join(scene, "script.md"), "two");
  await reconcileTurn(root, SCENE, "turn_scene");
  await reconcileTurn(root, FILM, "turn_film");
  assert.deepEqual((await linesOf(scene)).map(brief), [["written", "script.md"]]);
  assert.deepEqual(await lines(), []);
  // The film's own turn says it by its path in the film, and a person's edit through the scene's route is known to it.
  await begun(root, FILM, "turn_film_2");
  await writeFile(path.join(scene, "script.md"), "three");
  await writeFiles({ root, unit: SCENE, origin: "human" }, [{ path: "script.md", content: Buffer.from("four") }]);
  await reconcileTurn(root, FILM, "turn_film_2");
  assert.deepEqual((await lines()).map(brief), [["written", "scenes/shore/script.md"]]);
  assert.deepEqual((await linesOf(scene)).slice(1).map(({ data }) => data.origin), ["human"]);
});

test("the engine's records, caches, kept takes, files being written and Pi's transcripts are not the agent's work", async (t) => {
  const { begin, dir, end, lines, put } = await library(t);
  await begin();
  for (const name of [
    ".cache/remotion/a.png", ".cache/recovered/run_1/1.mp4", ".cache/previews/frame.jpg", ".making/8a/clip.mp4", ".making/8a.lock", "artifacts/.making/8b/x.md", ".cut/w.mp4", "node_modules/x/index.js", ".locks/a.lock", ".revisions/a.md/1", "attempts/script/1/script.md",
    "journal/agent-session.jsonl", "journal/notes.md", ".a.md.1.2.sergio-write",
  ]) await put(name, "x");
  await put("2026-01-02T03-04-05-678Z_pi-1-abcd.jsonl", '{"type":"session","version":3}\n');
  await appendJournalEvent(dir, { type: "staleness-marked", actor: "pi", episode: EPISODE, data: {} });
  assert.deepEqual(await end(), { outcome: "closed", changed: 0, left: 0 });
  assert.equal((await lines()).length, 1);
});

test("a link is said as a link, its target never read, and a cache that leads elsewhere takes no baseline", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  await writeFile(path.join(root, "outside.md"), "outside");
  await put("a.md", "one");
  await begin();
  await symlink(path.join(root, "outside.md"), at("link.md"));
  await rm(at("a.md"));
  await symlink(path.join(root, "outside.md"), at("a.md"));
  await end();
  const said = await lines();
  assert.deepEqual(said.map((line) => [...brief(line), line.data.revision]), [["written", "a.md", undefined], ["created", "link.md", undefined]]);
  assert.equal(await readFile(at(`.revisions/a.md/${said[0].data.previous}`), "utf-8"), "one");

  await rm(at(".cache"), { recursive: true });
  await mkdir(path.join(root, "elsewhere"));
  await symlink(path.join(root, "elsewhere"), at(".cache"));
  await assert.rejects(begin("turn_2"), /it is a link, or a file/);
  assert.deepEqual(await readdir(path.join(root, "elsewhere")), []);
});

/** Do `work` as a person's request does, its writers reporting, and note what they reported. */
async function asked(root, work) {
  const ledger = requestLedger(root);
  const answer = await withLedger(ledger, work);
  await ledger.settled(5_000);
  return answer;
}
const said = (line) => [line.data.origin, ...brief(line), line.data.revision];

test("what a request reports is a person's, told from what the agent did before and after, and nothing else is", async (t) => {
  const { root, at, begin, end, lines, put, text } = await library(t);
  for (const name of ["cut.json", "after.md", "quiet.md", "gone.md"]) await put(name, "at the start");
  for (const name of ["clip.mp4", "again.mp4"]) await put(name, "frames");
  await begin();
  await writeFile(at("cut.json"), "the agent's");
  await asked(root, async () => {
    reportWrite(at("cut.json"), () => writeFileSync(at("cut.json"), "the person's"));
    reportWrite(at("after.md"), () => writeFileSync(at("after.md"), "the person's"));
    reportWrite([at("made.md"), at("never.md")], () => writeFileSync(at("made.md"), "the person's"));
    reportWrite(at("gone.md"), () => rmSync(at("gone.md")));
    for (const name of ["clip.mp4", "again.mp4"]) reportWrite(at(name), () => writeFileSync(at(name), "a person's take"));
    // The agent, before any of it is noted, and while the request goes on.
    writeFileSync(at("after.md"), "the agent's after");
    writeFileSync(at("again.mp4"), "the agent's own take");
    writeFileSync(at("quiet.md"), "the agent's");
    writeFileSync(at("beside.md"), "the agent's");
  });
  await end();
  const all = await lines();
  assert.deepEqual(all.map(said), [
    ["agent", "written", "cut.json", revisionOf("the agent's")],
    ["agent", "written", "after.md", revisionOf("the agent's after")],
    ["agent", "written", "again.mp4", undefined],
    ["agent", "created", "beside.md", revisionOf("the agent's")],
    ["agent", "written", "quiet.md", revisionOf("the agent's")],
  ].sort((a, b) => all.findIndex((line) => line.data.path === a[2]) - all.findIndex((line) => line.data.path === b[2])));
  const previous = async (name) => text(`.revisions/${name}/${all.find((line) => line.data.path === name).data.previous}`);
  assert.deepEqual([await previous("cut.json"), await previous("after.md"), await previous("quiet.md")], ["at the start", "the person's", "at the start"]);
});

test("a file a request takes long to make is nobody's until it is made, and one it failed to make is not its own", async (t) => {
  const { root, at, begin, end, lines } = await library(t);
  await mkdir(at("output"));
  await begin();
  let go;
  const made = asked(root, () => reportMaking(at("output/a.mp4"), async () => {
    writeFileSync(at("output/a.mp4.partial.mp4"), "half");
    await new Promise((resolve) => { go = resolve; });
    renameSync(at("output/a.mp4.partial.mp4"), at("output/a.mp4"));
  }));
  writeFileSync(at("output/b.mp4"), "the agent's");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await end();
  await begin("turn_2");
  go();
  await made;
  await assert.rejects(asked(root, () => reportMaking(at("output/c.mp4"), async () => {
    writeFileSync(at("output/c.mp4"), "half");
    throw new Error("stopped");
  })), /stopped/);
  // In a folder of its own, under names its answer says: those, and no other that came there.
  await asked(root, () => reportMaking(at("got"), async () => {
    await mkdir(at("got"));
    writeFileSync(at("got/x.hdr"), "x");
    return { file: at("got/x.hdr") };
  }, { made: ({ file }) => [file] }));
  writeFileSync(at("got/y.hdr"), "the agent's");
  await end("turn_2");
  assert.deepEqual((await lines()).map(brief), [["created", "output/b.mp4"], ["created", "got/y.hdr"], ["created", "output/c.mp4"]]);
});

test("what a request writes as a turn's baseline is taken is a person's, whichever the baseline found", async (t) => {
  const { root, at, begin, end, lines, person, put } = await library(t);
  for (const name of ["before.md", "after.md", "both.md"]) await put(name, "one");
  const ledger = requestLedger(root);
  const write = (name, text) => withLedger(ledger, () => reportWrite(at(name), () => writeFileSync(at(name), text)));
  const real = { readdir: fsp.readdir, writeFile: fsp.writeFile };
  let looked = false;
  fsp.readdir = async (dir, ...rest) => {
    // Twice before the unit's files are looked at: the baseline finds the second.
    if (!looked && dir === at(".").replace(/\/$/, "")) {
      looked = true;
      write("before.md", "a person's first");
      write("before.md", "a person's");
    }
    return real.readdir(dir, ...rest);
  };
  fsp.writeFile = async (file, ...rest) => {
    // Once after: it finds what was there before. Its note waits for the baseline.
    if (path.basename(String(file)) === "turn.json") {
      write("after.md", "a person's");
      // Written by a request, then through the history: the first is noted last, and is not what stands.
      write("both.md", "a request's");
      await writeFiles(person, [{ path: "both.md", content: Buffer.from("the last") }]);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return real.writeFile(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await begin();
  } finally {
    Object.assign(fsp, real);
    syncBuiltinESMExports();
  }
  assert.ok(looked);
  await ledger.settled(5_000);
  await end();
  assert.deepEqual((await lines()).map(({ data }) => [data.origin, data.path]), [["human", "both.md"]]);
});

test("with no turn open a request's writers look at nothing", async (t) => {
  const { root, at } = await library(t);
  const added = [];
  const ledger = { ...requestLedger(root), add: (entry) => added.push(entry) };
  withLedger(ledger, () => reportWrite(at("a.md"), () => writeFileSync(at("a.md"), "a")));
  assert.deepEqual(added, []);
});

test("what changed while a writer that cannot report ran is said to be of unknown origin, and what changed after is the agent's", async (t) => {
  const { root, at, begin, end, lines, put, text } = await library(t);
  for (const name of ["during.md", "after.md", "both.md"]) await put(name, "one");
  await begin();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
  await put("before.md", "the agent's");
  await pause();
  let begun = false;
  const first = besideUnreported(root, EPISODE, "run_0", async () => { begun = true; });
  assert.ok(begun, "it starts at once");
  await first;
  await pause();
  await besideUnreported(root, EPISODE, "run_1", async () => {
    await put("during.md", "whose?");
    await put("both.md", "whose?");
    // The gateway may stop here: from when it ran is on disk already.
    await pause();
    assert.ok((await readdir(at(".cache/turns/turn_1/windows"))).includes("run_1.json"));
  });
  await pause();
  await put("after.md", "the agent's");
  await put("both.md", "the agent's");
  await end();
  const all = await lines();
  assert.deepEqual(all.map((line) => [line.data.path, line.data.origin]), [["after.md", "agent"], ["before.md", "agent"], ["both.md", "agent"], ["during.md", "unknown"]]);
  assert.equal(await text(`.revisions/during.md/${all[3].data.previous}`), "one");
  // One that runs already as a turn begins.
  await besideUnreported(root, EPISODE, "run_2", async () => {
    await begin("turn_2");
    await put("late.md", "whose?");
    await end("turn_2");
  });
  assert.equal((await lines()).at(-1).data.origin, "unknown");
});

test("a file taken away is of unknown origin only when it went while a writer that cannot report ran", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  for (const name of ["before/a.md", "during/a.md", "after/a.md", "whole/b/a.md"]) await put(name, "one");
  await begin();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
  await rm(at("before/a.md"));
  await pause();
  await besideUnreported(root, EPISODE, "run_1", async () => {
    await rm(at("during/a.md"));
    await pause();
  });
  await pause();
  await rm(at("after/a.md"));
  await rm(at("whole"), { recursive: true });
  await end();
  assert.deepEqual((await lines()).map(({ data }) => [data.path, data.origin]), [["after/a.md", "agent"], ["before/a.md", "agent"], ["during/a.md", "unknown"], ["whole/b/a.md", "agent"]]);
});

test("a turn's lines that count are said once, however often its end was cut short after them", async (t) => {
  const { root, at, begin, dir, end, lines, put } = await library(t);
  await put("clip.mp4", "frames");
  await begin();
  await utimes(at("clip.mp4"), 1, 1);
  const keep = path.join(root, "turn");
  await cp(path.join(dir, ".cache", "turns", "turn_1"), keep, { recursive: true });
  await end();
  for (let again = 0; again < 2; again += 1) {
    await mkdir(at(".cache/turns"), { recursive: true });
    await cp(keep, at(".cache/turns/turn_1"), { recursive: true });
    await end();
  }
  assert.equal(await closeUnrecorded(root, EPISODE, "turn_1", "why"), true);
  assert.equal(await closeUnrecorded(root, EPISODE, "turn_1", "why"), true);
  assert.deepEqual(unrecorded(await lines()).map(({ scope }) => scope), ["touched", "turn"]);
});

test("a turn that begins on one unit as another ends on its own is marked, and recorded", async (t) => {
  const { root, scene, begin, end, linesOf } = await library(t);
  await begin("turn_1");
  await writeFile(path.join(scene, "script.md"), "one");
  // The other's end takes its mark, the last, away just before this one's is written.
  const real = fsp.writeFile;
  let met = false;
  fsp.writeFile = async (file, ...rest) => {
    if (!met && path.basename(String(file)) === "turn_2.lock") {
      met = true;
      await end("turn_1");
    }
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    const taken = await takeBaseline(root, SCENE, "turn_2");
    t.after(() => taken.lease.letGo());
  } finally {
    fsp.writeFile = real;
    syncBuiltinESMExports();
  }
  assert.ok(met);
  await writeFile(path.join(scene, "script.md"), "two");
  await reconcileTurn(root, SCENE, "turn_2");
  assert.deepEqual((await linesOf(scene)).map(brief), [["written", "script.md"]]);
  assert.deepEqual(await readdir(path.join(root, ".locks", "turns")), [], "the folder of the marks stays");
});

test("a turn begins though the folder of the marks goes as it is marked", async (t) => {
  const { root, begin, end, lines, put } = await library(t);
  await put("a.md", "one");
  const real = fsp.writeFile;
  let taken = 0;
  fsp.writeFile = async (file, ...rest) => {
    if (path.basename(String(file)) === "turn_1.lock" && (taken += 1) <= 3) await rm(path.join(root, ".locks", "turns"), { recursive: true });
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await begin();
  } finally {
    fsp.writeFile = real;
    syncBuiltinESMExports();
  }
  assert.equal(taken, 4);
  await put("a.md", "two");
  await end();
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"]]);
});

test("a unit of any name a folder may have is told from the agent's work as another is", async (t) => {
  for (const name of ["my episode", "tab\there", "line\nthere", 'said "so"', "été 海", "open said"]) {
    const { root } = await library(t);
    const unit = { channel: "les sons", series: name, episode: name };
    const dir = path.join(root, "les sons", "series", name, "episodes", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "a.md"), "one");
    await begun(root, unit, "turn_1");
    assert.deepEqual(await unitsWithTurns(root), [unit]);
    await asked(root, async () => reportWrite(path.join(dir, "a.md"), () => writeFileSync(path.join(dir, "a.md"), "a person's")));
    await writeFile(path.join(dir, "b.md"), "the agent's");
    assert.deepEqual((await turnsLeft(root, unit)).living, ["turn_1"], name);
    await reconcileTurn(root, unit, "turn_1");
    const said = parseJournal(await readFile(path.join(dir, "journal", "events.jsonl"), "utf-8"), { type: "file-changed" });
    assert.deepEqual(said.map(brief), [["created", "b.md"]], name);
    assert.deepEqual(await turnsLeft(root, unit), { living: [], dead: [] }, name);
  }
});

test("a lock held in the same process is waited for no longer than the turn may be", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  for (const name of ["a.md", "b.md"]) await put(name, "one");
  await begin();
  for (const name of ["a.md", "b.md"]) await put(name, "two");
  const { entryLockIn } = await import("../src/file-place.mjs");
  let letGo;
  const holding = withLibraryLocks(root, [await entryLockIn(at("."), at("a.md"))], () => new Promise((resolve) => { letGo = resolve; }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const until = performance.now() + 400;
  assert.equal((await end("turn_1", { last: true, until: () => until })).outcome, "closed");
  assert.ok(performance.now() - until < 2_000);
  letGo();
  await holding;
  const all = await lines();
  assert.deepEqual(all.filter(({ type }) => type === "file-changed").map(brief), [["written", "b.md"]]);
  assert.deepEqual(unrecorded(all).map(({ count, paths }) => [count, paths]), [[1, ["a.md"]]]);
});

test("the copies are bounded, the smallest first, and a baseline of nothing in the library is none", async (t) => {
  const { root, begin, dir, end, put } = await library(t);
  for (const [name, size] of [["large.md", 60], ["small.md", 20], ["medium.md", 30]]) await put(name, "x".repeat(size));
  const clip = await open(path.join(dir, "clip.mp4"), "w");
  await clip.truncate(2 ** 32);
  await clip.close();
  const taken = await begin("turn_1", { totalBytes: 55 });
  assert.deepEqual([taken.files, taken.copied, taken.copiedBytes], [4, 2, 50]);
  assert.equal((await stat(path.join(taken.dir, "content", "1"))).size <= 30, true);
  await end();
  assert.equal(await takeBaseline(root, { ...EPISODE, episode: "nobody" }, "turn_1"), null);
});

for (const [how, spoil] of [
  ["gone", (dir) => rm(dir, { recursive: true })],
  ["without its list", (dir) => rm(path.join(dir, "files", "0.jsonl"))],
  ["with its list cut short", (dir) => writeFile(path.join(dir, "files", "0.jsonl"), "")],
  ["with its turn emptied", (dir) => writeFile(path.join(dir, "turn.json"), "")],
  ["with its list and the list's hash both written again", async (dir) => {
    const { doc } = JSON.parse(await readFile(path.join(dir, "turn.json"), "utf-8"));
    await writeFile(path.join(dir, "files", "0.jsonl"), "");
    doc.lists[0] = createHash("sha256").update("").digest("hex");
    await writeFile(path.join(dir, "turn.json"), JSON.stringify({ doc, seal: "0" }));
  }],
]) {
  test(`a baseline ${how} says nothing false, and loses nothing a person wrote`, async (t) => {
    const { at, begin, dir, end, lines, person, put, text } = await library(t);
    await put("a.md", "one");
    await begin();
    await writeFile(at("a.md"), "two");
    await spoil(path.join(dir, ".cache", "turns", "turn_1"));
    const mine = await writeFiles(person, [{ path: "a.md", content: Buffer.from("three") }, { path: "b.md", content: Buffer.from("new") }]);
    assert.equal(mine.outcome, "written");
    const warned = [];
    assert.equal((await end("turn_1", { warn: (message) => warned.push(message) })).outcome, "closed");
    assert.match(warned[0], /the turn turn_1: What the agent wrote by itself in this turn could not be recorded/);
    const all = await lines();
    // A person is told, in the history.
    const told = all.at(-1);
    assert.deepEqual([told.type, told.correlationId, told.data.scope, told.data.origin], ["turn-unrecorded", "turn_1", "turn", "agent"]);
    const said = all.slice(0, -1);
    assert.deepEqual(said.map((line) => [line.data.origin, ...brief(line)]), [["human", "written", "a.md"], ["human", "written", "b.md"]]);
    // What the person replaced is kept, by their own change.
    assert.equal(await readFile(at(`.revisions/a.md/${said[0].data.previous}`), "utf-8"), "two");
    assert.equal(await text("a.md"), "three");
    await assert.rejects(readdir(at(".cache/turns")), { code: "ENOENT" });
  });
}

test("a copy gone, cut short or forged is not kept as what the file held, and the line says so", async (t) => {
  const { at, begin, end, lines, put } = await library(t);
  await put("a.md", "one");
  await put("b.md", "longer");
  await put("c.md", "the oldest");
  const { dir } = await begin();
  await writeFile(at("a.md"), "two");
  await writeFile(at("b.md"), "two");
  await writeFile(at("c.md"), "two");
  await rm(path.join(dir, "content", "1"));
  await writeFile(path.join(dir, "content", "2"), "");
  await writeFile(path.join(dir, "content", "3"), "the forged"); // of the same size
  await end();
  assert.deepEqual((await lines()).map((line) => [...brief(line), line.data.previous, line.data.notKept]), [["written", "a.md", null, true], ["written", "b.md", null, true], ["written", "c.md", null, true]]);
  await assert.rejects(readdir(at(".revisions")), { code: "ENOENT" });
});

test("the files' own functions refuse the baseline, and the cache that holds it, while a turn is open", async (t) => {
  const { at, begin, end, person, put } = await library(t);
  await put(".cache/remotion/a.png", "x");
  await begin();
  const content = Buffer.from("x");
  for (const name of [".cache/turns/turn_1/turn.json", ".cache/turns/turn_2/turn.json"]) assert.equal((await writeFiles(person, [{ path: name, content }])).hit.record, "turns");
  for (const name of [".cache/turns/turn_1/files/0.jsonl", ".cache/turns", ".cache"]) {
    assert.equal((await deleteFile(person, { path: name, recursive: true })).outcome, "record");
    assert.equal((await moveFile(person, { from: name, to: "elsewhere" })).outcome, "record");
  }
  await end();
  assert.equal((await deleteFile(person, { path: ".cache", recursive: true })).outcome, "deleted");
  await assert.rejects(stat(at(".cache")));
});

test("a folder that becomes a link to another is not followed: what was in it is said deleted, and the other's files are nobody's", async (t) => {
  const { at, begin, end, lines, put } = await library(t);
  await put("n/x.md", "n's");
  await put("m/x.md", "m's");
  await begin();
  await rm(at("n"), { recursive: true });
  await symlink("m", at("n"));
  await end();
  const said = await lines();
  assert.deepEqual(said.map(brief), [["created", "n"], ["deleted", "n/x.md"]]);
  assert.equal(await readFile(at(`.revisions/n/x.md/${said[1].data.previous}`), "utf-8"), "n's");
});

test("a file made a link to another of the unit is kept and locked by its own path", async (t) => {
  const { at, begin, end, lines, put } = await library(t);
  await put("a.md", "a's");
  await put("b.md", "b's");
  await begin();
  await rm(at("a.md"));
  await symlink("b.md", at("a.md"));
  await end();
  const [line, ...rest] = await lines();
  assert.deepEqual([brief(line), rest], [["written", "a.md"], []]);
  assert.equal(await readFile(at(`.revisions/a.md/${line.data.previous}`), "utf-8"), "a's");
});

test("a name hides no change, but the engine's own temporaries and Pi's transcripts where Pi keeps them", async (t) => {
  const { begin, end, lines, put } = await library(t);
  const pi = "2026-01-02T03-04-05-678Z_x.jsonl";
  const session = '{"type":"session","version":3}\n';
  const names = ["notes.tmp", "drafts.tmp/a.md", `sub/${pi}`, `${pi}/a.md`, "scenes/x/journal/a.md", "scenes/x/attempts/a.md"];
  for (const name of names) await put(name, session);
  await put("2026-01-02T03-04-05-678Z_real.jsonl", session);
  await put("2026-01-02T03-04-05-678Z_script.jsonl", "not a transcript");
  await begin();
  for (const name of [...names, "2026-01-02T03-04-05-678Z_real.jsonl", "2026-01-02T03-04-05-678Z_script.jsonl"]) await put(name, `${session}more`);
  await end();
  assert.deepEqual((await lines()).map(({ data }) => data.path), [...names, "2026-01-02T03-04-05-678Z_script.jsonl"].sort());
});

test("a change to a file whose name is not UTF-8 is told once, in the turn's line", async (t) => {
  const { begin, dir, end, lines } = await library(t);
  const odd = (n) => Buffer.concat([Buffer.from(`${dir}/caf`), Buffer.from([0xe9, 0x30 + n])]);
  for (const n of [1, 2, 3]) await writeFile(odd(n), "one");
  await begin();
  await writeFile(odd(1), "more");
  await rm(odd(2));
  await end();
  const said = await lines();
  assert.deepEqual(said.map(({ type, data }) => [type, data.scope]), [["turn-unrecorded", "part"]]);
  assert.match(said[0].data.reason, /^2 files changed whose names are not UTF-8/);
  await begin("turn_2");
  await end("turn_2");
  assert.equal((await lines()).length, 1);
});

test("a living gateway's turn is told from a dead one's by its lease, and only the dead's is taken over, by one", async (t) => {
  const { root, begin } = await library(t);
  let now = 1_000_000;
  const clock = { ttlMs: 30_000, now: () => now, monotonic: () => now };
  const look = (seen = new Map()) => turnsLeft(root, EPISODE, { seen, ...clock });
  const { lease, dir } = await begin("turn_1", {}, clock);
  assert.deepEqual(await look(), { living: ["turn_1"], dead: [] });
  assert.deepEqual(await turnsLeft(root, EPISODE, { mine: "turn_1", ...clock }), { living: [], dead: [] });
  lease.letGo();
  now += 30_001;
  assert.deepEqual(await look(), { living: [], dead: ["turn_1"] });
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => takeOver(root, EPISODE, "turn_1", clock))).then((won) => won.filter(Boolean).length), 1);
  assert.deepEqual(await look(), { living: ["turn_1"], dead: [] });
  // A clock set back keeps a dead one's lease for ever: seen not renewed for a whole one, it is dead all the same.
  const seen = new Map();
  let mono = 0;
  const back = { seen, ttlMs: 30_000, now: () => 0, monotonic: () => mono };
  assert.deepEqual((await turnsLeft(root, EPISODE, back)).living, ["turn_1"]);
  mono = 30_000;
  assert.deepEqual((await turnsLeft(root, EPISODE, back)).dead, ["turn_1"]);
  assert.ok(await stat(dir));
});

test("a baseline being made is not removed by one who looks for turns left, and a removed one's remains are", async (t) => {
  const { root, at, begin, dir, end, lines, put } = await library(t);
  for (let i = 0; i < 300; i += 1) await put(`d/${i}.md`, "one");
  for (let n = 0; n < 10; n += 1) {
    const taking = begin(`turn_${n}`);
    let done = false;
    void taking.finally(() => { done = true; });
    while (!done) await turnsLeft(root, EPISODE);
    assert.ok(await taking);
    await writeFile(at("d/1.md"), `turn ${n}`);
    assert.equal((await end(`turn_${n}`)).left, 0);
  }
  assert.equal((await lines()).length, 10);
  await mkdir(path.join(dir, ".cache/turns/.closed-turn_1-1-1/notes"), { recursive: true });
  await mkdir(path.join(dir, ".cache/turns/turn_debris/notes"), { recursive: true });
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: ["turn_debris"] });
  assert.equal((await end("turn_debris")).outcome, "closed");
  await assert.rejects(readdir(at(".cache/turns")), { code: "ENOENT" });
});

test("a person's writes while a turn is being closed neither fail nor stop it", async (t) => {
  const { root, at, begin, end, lines, person, put } = await library(t);
  for (let n = 0; n < 12; n += 1) {
    await put("a.md", `${n}`);
    for (let i = 0; i < 60; i += 1) await put(`d/${i}.md`, `${n}`);
    await begin(`turn_${n}`);
    let ended = false;
    const ending = end(`turn_${n}`).finally(() => { ended = true; });
    let i = 0;
    while (!ended) assert.equal((await writeFiles(person, [{ path: `p/${n}-${(i += 1)}.md`, content: Buffer.from("mine") }])).outcome, "written");
    assert.deepEqual((await ending).left, 0);
    assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: [] });
  }
  assert.equal((await lines()).every(({ data }) => data.origin === "human"), true);
  await assert.rejects(readdir(at(".cache/turns")), { code: "ENOENT" });
});

test("a holder that lost its lock says nothing of the agent's, and the change is said once after", async (t) => {
  const { root, at, begin, end, lines, person, put } = await library(t);
  await put("a.md", "one");
  await begin();
  await writeFile(at("a.md"), "two");
  // Frozen once what the file held is kept, before its line: its lease ran out, and a person's write took the lock.
  const real = fsp.rename;
  let frozen = false;
  fsp.rename = async (from, to) => {
    await real(from, to);
    if (frozen || !String(to).includes(`${path.sep}.revisions${path.sep}`)) return;
    frozen = true;
    for (const name of (await readdir(path.join(root, ".locks"))).filter((each) => each.endsWith(".lock"))) await rm(path.join(root, ".locks", name));
    const write = `import { writeFiles } from ${JSON.stringify(new URL("../src/file-history.mjs", import.meta.url).href)};
      await writeFiles(${JSON.stringify(person)}, [{ path: "a.md", content: Buffer.from("three") }]);`;
    await promisify(execFile)(process.execPath, ["--input-type=module", "-e", write]);
  };
  syncBuiltinESMExports();
  try {
    assert.equal((await end("turn_1")).left, 0);
  } finally {
    fsp.rename = real;
    syncBuiltinESMExports();
  }
  assert.ok(frozen);
  assert.deepEqual((await lines()).map(({ data }) => [data.origin, data.revision]), [["agent", revisionOf("two")], ["human", revisionOf("three")]]);
});

test("what is left when the next message waits no longer is said not to be recorded, and the turn ends", async (t) => {
  const { at, begin, end, lines, put } = await library(t);
  for (let i = 0; i < 100; i += 1) await put(`d/${i}.md`, "one");
  await begin();
  for (let i = 0; i < 100; i += 1) await put(`d/${i}.md`, "two");
  let looks = 0;
  assert.deepEqual(await end("turn_1", { last: true, until: () => ((looks += 1) > 2 ? 0 : Infinity) }), { outcome: "closed", changed: 100, left: 0 });
  const said = await lines();
  const files = said.filter(({ type }) => type === "file-changed").length;
  assert.ok(files > 0 && files < 100, `${files}`);
  assert.equal(said.at(-1).data.scope, "part");
  assert.match(said.at(-1).data.reason, new RegExp(`^${100 - files} changed files were not recorded: the next message to the agent could wait no longer\\.`));
  assert.deepEqual([said.at(-1).data.count, said.at(-1).data.paths.length], [100 - files, Math.min(20, 100 - files)]);
  await assert.rejects(readdir(at(".cache/turns")), { code: "ENOENT" });
});

test("what an open turn has to say can be said without ending it, once", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  await put("a.md", "one");
  await put("clip.mp4", "one");
  await begin();
  await writeFile(at("a.md"), "two");
  await rename(at("clip.mp4"), at("take.mp4"));
  await end("turn_1", { open: true });
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"], ["moved", "clip.mp4", "take.mp4"]]);
  await writeFile(at("a.md"), "three");
  await end();
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"], ["moved", "clip.mp4", "take.mp4"], ["written", "a.md"]]);
  assert.equal(await readFile(at(`.revisions/a.md/${(await lines()).at(-1).data.previous}`), "utf-8"), "two");
});

/** Hold a file's lock as another process does, until it is let go. */
async function hold(t, root, dir, name) {
  const { entryLockIn } = await import("../src/file-place.mjs");
  const { releaseLock, takeLock } = await import("../src/lock-file.mjs");
  const key = await entryLockIn(dir, path.join(dir, name));
  await mkdir(path.join(root, ".locks"), { recursive: true });
  const held = await takeLock(path.join(root, ".locks", `${createHash("sha256").update(key).digest("hex")}.lock`), key);
  t.after(() => releaseLock(held));
  return () => releaseLock(held);
}
const unrecorded = (lines) => lines.filter(({ type }) => type === "turn-unrecorded").map(({ data }) => data);

test("a file another process holds does not keep the others from being said, and what is left is named", async (t) => {
  const { root, dir, begin, end, lines, put } = await library(t);
  for (let i = 0; i < 40; i += 1) await put(`d/${i}.md`, "one");
  await begin();
  for (let i = 0; i < 40; i += 1) await put(`d/${i}.md`, "two");
  await hold(t, root, dir, "d/7.md");
  assert.deepEqual(await end("turn_1", { last: true, waitMs: 300 }), { outcome: "closed", changed: 40, left: 0 });
  const all = await lines();
  assert.equal(all.filter(({ type }) => type === "file-changed").length, 39);
  assert.deepEqual(unrecorded(all).map(({ scope, count, paths }) => [scope, count, paths]), [["part", 1, ["d/7.md"]]]);
});

test("what an open turn could not say is put off, and said by whoever ends it, unless it changed again", async (t) => {
  const { root, at, dir, begin, end, lines, put } = await library(t);
  const clock = { ttlMs: 300 };
  for (const name of ["a.md", "b.md", "c.md", "d.md"]) await put(name, "one");
  const { lease } = await begin("turn_1", {}, clock);
  for (const name of ["a.md", "b.md", "c.md"]) await put(name, "two");
  lease.letGo(); // its gateway died here
  const free = [await hold(t, root, dir, "b.md"), await hold(t, root, dir, "c.md")];
  assert.deepEqual(await end("turn_1", { open: true, waitMs: 100 }), { outcome: "open", changed: 3, left: 2 });
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"]]);
  // Another turn's work from here on: none of it is the dead one's.
  for (const name of ["a.md", "c.md", "d.md"]) await put(name, "three");
  for (const let_go of free) await let_go();
  await new Promise((resolve) => setTimeout(resolve, 350));
  const dead = await takeOver(root, EPISODE, "turn_1", clock);
  assert.equal((await end("turn_1", { last: true, dead })).outcome, "closed");
  const all = await lines();
  assert.deepEqual(all.filter(({ type }) => type === "file-changed").map(brief), [["written", "a.md"], ["written", "b.md"]]);
  assert.equal(await readFile(at(`.revisions/b.md/${all[1].data.previous}`), "utf-8"), "one");
  assert.deepEqual(unrecorded(all).map(({ scope, count, paths }) => [scope, count, paths]), [["part", 1, ["c.md"]]]);
});

test("one put off whose gateway lived on is ended whole, by what it was when it was last noted", async (t) => {
  const { root, begin, end, lines, put } = await library(t);
  const clock = { ttlMs: 300 };
  await put("a.md", "one");
  await begin("turn_1", {}, clock);
  await end("turn_1", { open: true });
  await new Promise((resolve) => setTimeout(resolve, 250)); // renewed meanwhile
  await put("a.md", "two");
  assert.equal((await end("turn_1", { dead: { says: "what it said once" } })).outcome, "closed");
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"]]);
  assert.deepEqual(await unitsWithTurns(root), []);
});

test("a turn is never closed in silence: while its line cannot be written, it stays, and is said once it can", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  await put("a.md", "one");
  const { lease } = await begin("turn_1", {}, { ttlMs: 200 });
  await put("a.md", "two");
  await mkdir(at("journal/events.jsonl"), { recursive: true }); // no file: nothing can be appended
  assert.deepEqual(await end("turn_1", { last: true }), { outcome: "left", changed: 1, left: 1 });
  assert.equal(await closeUnrecorded(root, EPISODE, "turn_1", "why"), false);
  lease.letGo();
  await letBe(root, EPISODE, "turn_1");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual((await turnsLeft(root, EPISODE)).dead, ["turn_1"]);
  await rm(at("journal"), { recursive: true });
  assert.equal((await end("turn_1", { last: true, dead: await takeOver(root, EPISODE, "turn_1") })).outcome, "closed");
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"]]);
  assert.equal(await readFile(at(`.revisions/a.md/${(await lines())[0].data.previous}`), "utf-8"), "one");
  assert.deepEqual([await turnsLeft(root, EPISODE), await unitsWithTurns(root)], [{ living: [], dead: [] }, []]);
});

test("an open turn is marked beside the library's locks: with its baseline gone and its gateway dead, it is known, and said", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  const clock = { ttlMs: 200 };
  await put("a.md", "one");
  const { lease } = await begin("turn_1", {}, clock);
  assert.deepEqual(await unitsWithTurns(root), [EPISODE]);
  await put("a.md", "two");
  await rm(at(".cache"), { recursive: true });
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: ["turn_1"], dead: [] });
  lease.letGo();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: ["turn_1"] });
  assert.equal((await end("turn_1", { last: true, dead: await takeOver(root, EPISODE, "turn_1", clock) })).outcome, "closed");
  assert.deepEqual(unrecorded(await lines()).map(({ scope }) => scope), ["turn"]);
  assert.deepEqual(await unitsWithTurns(root), []);
  // One closed, and stopped before its mark was removed, says nothing more.
  await mkdir(at(".cache/turns/.closed-turn_2-1-1"), { recursive: true });
  await mkdir(path.join(root, ".locks/turns"), { recursive: true });
  await writeFile(path.join(root, ".locks/turns/turn_2.lock"), JSON.stringify({ token: "t", expiresAt: "2020-01-01T00:00:00.000Z", resource: JSON.stringify({ unit: EPISODE, stage: "said" }) }));
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: [] });
  assert.deepEqual(await unitsWithTurns(root), []);
});

test("media that has only a newer time is said in one line for the turn, never as changed", async (t) => {
  const { at, begin, end, lines, person, put } = await library(t);
  for (let i = 10; i < 40; i += 1) await put(`clips/${i}.mp4`, `clip ${i}`);
  for (const name of ["person.mp4", "grown.mp4", "new.mp4", "moded.mp4"]) await put(name, "frames");
  await begin();
  for (let i = 10; i < 40; i += 1) await utimes(at(`clips/${i}.mp4`), 1, 1);
  await utimes(at("person.mp4"), 1, 1);
  await writeFiles(person, [{ path: "person.mp4", content: Buffer.from("a person's") }]);
  await writeFile(at("grown.mp4"), "more frames");
  await writeFile(at("new.tmp.mp4"), "frames");
  await rename(at("new.tmp.mp4"), at("new.mp4")); // another file, of the same size
  await chmod(at("moded.mp4"), 0o600);
  await end();
  const all = await lines();
  assert.deepEqual(all.filter(({ type }) => type === "file-changed").map((line) => [line.data.origin, ...brief(line)]), [["human", "written", "person.mp4"], ["agent", "written", "grown.mp4"], ["agent", "written", "new.mp4"]]);
  const [touched, ...rest] = unrecorded(all);
  assert.deepEqual([rest, touched.scope, touched.count, touched.paths.length, touched.paths[0]], [[], "touched", 31, 20, "clips/10.mp4"]);
  assert.match(touched.reason, /^31 files were touched and not read: .* may or may not have changed\. The first 20 are named here, and all of them in journal\/turns\/turn_1\.json\.$/);
  assert.equal(touched.list, "journal/turns/turn_1.json");
  const record = JSON.parse(await readFile(at(touched.list), "utf-8"));
  assert.deepEqual([record.touched.length, record.touched.at(-1), record.unrecorded, record.textsWithNoCopy], [31, "person.mp4", [], 0]);
});

test("the time to copy is the copying's alone, and those changed last are copied first", async (t) => {
  const { at, begin, put } = await library(t);
  for (let i = 0; i < 60; i += 1) {
    await put(`d/${i}.md`, "0123456789");
    await utimes(at(`d/${i}.md`), 1_000 + i, 1_000 + i);
  }
  // The walk, which alone reads folders, takes longer than copying may.
  const real = fsp.readdir;
  fsp.readdir = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return real(...args);
  };
  syncBuiltinESMExports();
  let taken;
  try {
    taken = await begin("turn_1", { totalBytes: 200, copyMs: 500 });
  } finally {
    fsp.readdir = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual([taken.copied, taken.uncopied], [20, 40]);
  const listed = [];
  for (const name of await readdir(path.join(taken.dir, "files"))) for (const line of (await readFile(path.join(taken.dir, "files", name), "utf-8")).split("\n").filter(Boolean)) listed.push(JSON.parse(line));
  assert.deepEqual(listed.filter(([, state]) => state.copy).map(([name]) => Number(name.match(/\d+/)[0])).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => 40 + i));
});

test("a turn closed is taken away at once: a change under way finds it whole, or finds none", async (t) => {
  const { root, dir, begin, end, put } = await library(t);
  for (let i = 0; i < 20; i += 1) await put(`d/${i}.md`, "one");
  await begin();
  const turn = path.join(dir, ".cache", "turns", "turn_1");
  const real = fsp.rm;
  const seen = [];
  fsp.rm = async (target, ...rest) => {
    // What another process would find as each thing is removed.
    if (String(target).startsWith(path.join(dir, ".cache"))) seen.push([path.basename(target).startsWith("."), await stat(turn).then(() => true, () => false)]);
    return real(target, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await end();
  } finally {
    fsp.rm = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual(seen, [[true, false]]);
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: [] });
});

test("a person's move is told from the agent's work at both ends, for a file, a folder and a link", async (t) => {
  const { at, begin, end, lines, person, put, text } = await library(t);
  await put("a.md", "a");
  await put("clip.mp4", "clip");
  await put("sub/x.mp4", "x");
  await put("sub/y.md", "y");
  await symlink("a.md", at("link.md"));
  await begin();
  await moveFile(person, { from: "a.md", to: "b.md" });
  await moveFile(person, { from: "clip.mp4", to: "clips/clip.mp4" });
  await moveFile(person, { from: "sub", to: "other" });
  await moveFile(person, { from: "link.md", to: "linked.md" });
  // The agent goes on at the new places: what it replaces there is what the person's move brought.
  await writeFile(at("b.md"), "b");
  await writeFile(at("clips/clip.mp4"), "another clip");
  await writeFile(at("other/y.md"), "z");
  await end();
  const agents = (await lines()).filter(({ data }) => data.origin === "agent");
  assert.deepEqual(agents.map((line) => [...brief(line), line.data.previous === null]), [["written", "b.md", false], ["written", "clips/clip.mp4", true], ["written", "other/y.md", false]]);
  assert.equal(await text(`.revisions/b.md/${agents[0].data.previous}`), "a");
});

test("a link a person deletes is theirs, and one the agent makes is said once however often the turn is ended", async (t) => {
  const { root, at, begin, dir, end, lines, person, put } = await library(t);
  await put("a.md", "a");
  await symlink("a.md", at("old.md"));
  await begin();
  await deleteFile(person, { path: "old.md" });
  await symlink("a.md", at("new.md"));
  const keep = path.join(root, "turn");
  await cp(path.join(dir, ".cache", "turns", "turn_1"), keep, { recursive: true });
  await end();
  // As if it had stopped after its lines: ended again from the same baseline.
  await cp(keep, path.join(dir, ".cache", "turns", "turn_1"), { recursive: true });
  await end();
  assert.deepEqual((await lines()).map((line) => [line.data.origin, ...brief(line)]), [["human", "deleted", "old.md"], ["agent", "created", "new.md"]]);
});

test("a move said before the turn stopped is not said again as a file made", async (t) => {
  const { at, begin, dir, end, lines, put, root } = await library(t);
  await put("take.mp4", "frames");
  await begin();
  await rename(at("take.mp4"), at("best.mp4"));
  const keep = path.join(root, "turn");
  await cp(path.join(dir, ".cache", "turns", "turn_1"), keep, { recursive: true });
  await end();
  await cp(keep, path.join(dir, ".cache", "turns", "turn_1"), { recursive: true });
  await end();
  assert.deepEqual((await lines()).map(brief), [["moved", "take.mp4", "best.mp4"]]);
});

test("a turn's mark says how far it is: of one whose agent had no words yet, or all of which was said, a dead gateway leaves nothing to say", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  const clock = { ttlMs: 200 };
  const expired = () => new Promise((resolve) => setTimeout(resolve, 250));
  const mark = (id) => path.join(root, ".locks", "turns", `${id}.lock`);
  await put("a.md", "one");
  // Killed as it took the baseline.
  const real = fsp.rename;
  fsp.rename = async (from, to) => (path.basename(String(to)) === "turn_1" ? new Promise(() => {}) : real(from, to));
  syncBuiltinESMExports();
  void takeBaseline(root, EPISODE, "turn_1", { clock: { ttlMs: 200, now: () => Date.now() - 1_000 } });
  while (await stat(at(".cache/turns/.turn_1/turn.json")).then(() => false, () => true)) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 50));
  fsp.rename = real;
  syncBuiltinESMExports();
  // Its lease has run out by the clock it was given.
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: [] });
  await assert.rejects(readFile(mark("turn_1")), { code: "ENOENT" });

  // Killed once all was said, its baseline and its mark there still: a message within its lease, and one after.
  const { lease } = await begin("turn_2", {}, clock);
  await put("a.md", "two");
  const rm = fsp.rm;
  fsp.rm = async (target, ...rest) => (String(target) === mark("turn_2") ? undefined : rm(target, ...rest));
  fsp.rename = async (from, to) => { if (path.basename(String(to)).startsWith(".closed-")) throw new Error("killed"); return real(from, to); };
  syncBuiltinESMExports();
  await end("turn_2");
  Object.assign(fsp, { rm, rename: real });
  syncBuiltinESMExports();
  await put("a.md", "three"); // since: no work of that turn's
  assert.deepEqual((await turnsLeft(root, EPISODE)).living, ["turn_2"]);
  assert.deepEqual(await end("turn_2", { open: true }), { outcome: "open", changed: 0, left: 0 });
  await expired(); // renewed meanwhile, it says the same
  assert.equal(JSON.parse(JSON.parse(await readFile(mark("turn_2"), "utf-8")).resource).stage, "said");
  lease.letGo();
  await expired();
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: [] });
  assert.deepEqual(await readdir(path.join(root, ".locks", "turns")).catch(() => []), []);
  assert.deepEqual((await lines()).map(brief), [["written", "a.md"]]);
});

test("a turn whose baseline could not be taken stays marked until that is said", async (t) => {
  const { root, at, lines, put } = await library(t);
  await put("a.md", "one");
  await mkdir(at("journal/events.jsonl"), { recursive: true });
  const real = fsp.writeFile;
  fsp.writeFile = async (file, ...rest) => {
    if (path.basename(String(file)) === "turn.json") throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(takeBaseline(root, EPISODE, "turn_1", { clock: { ttlMs: 200 } }), /no space left/);
  } finally {
    fsp.writeFile = real;
    syncBuiltinESMExports();
  }
  assert.equal(await closeUnrecorded(root, EPISODE, "turn_1", "why"), false);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual((await turnsLeft(root, EPISODE)).dead, ["turn_1"]);
  await rm(at("journal"), { recursive: true });
  assert.equal((await reconcileTurn(root, EPISODE, "turn_1", { last: true, dead: await takeOver(root, EPISODE, "turn_1") })).outcome, "closed");
  assert.deepEqual(unrecorded(await lines()).map(({ scope }) => scope), ["turn"]);
});

test("the mark of a turn whose unit is deleted is removed, by its end or at the next start", async (t) => {
  const { root, dir, begin, end } = await library(t);
  for (const finish of [() => end(), () => dropGone(root)]) {
    await mkdir(dir, { recursive: true });
    await begin();
    await dropGone(root);
    assert.equal((await unitsWithTurns(root)).length, 1);
    await rm(dir, { recursive: true });
    await finish();
    assert.deepEqual(await unitsWithTurns(root), []);
  }
});

test("how many texts had no copy as a turn began is kept in its record", async (t) => {
  const { at, begin, end, person, put } = await library(t);
  for (let i = 0; i < 5; i += 1) await put(`${i}.md`, "0123456789");
  await begin("turn_1", { totalBytes: 20 });
  await end();
  assert.equal(JSON.parse(await readFile(at("journal/turns/turn_1.json"), "utf-8")).textsWithNoCopy, 3);
  assert.equal((await writeFiles(person, [{ path: "journal/turns/turn_1.json", content: Buffer.from("{}") }])).outcome, "record");
  for (const name of ["journal/turns/notes.md", "journal/turns/x/y.json"]) assert.equal((await writeFiles(person, [{ path: name, content: Buffer.from("x") }])).outcome, "record", name);
});

test("what a tool places in the agent's turn is said once, by its own line, and what the shell does to it after is told from it", async (t) => {
  const { at, begin, dir, end, lines, put, text } = await library(t);
  await put("notes.md", "at the start");
  await put("clip.mp4", "the first clip");
  await begin();
  await writeFile(at("notes.md"), "the shell's");
  const placed = await withStaging(dir, async (staging) => {
    await writeFile(path.join(staging, "clip.mp4"), "the tool's clip");
    // A turn that ends as a tool works finds nothing of what it is making.
    assert.ok((await readdir(at(".making"))).length > 0);
    return placeOutputs(dir, [{ path: "clip.mp4", temporary: path.join(staging, "clip.mp4") }, { path: "clip.json", content: "{}" }, { path: "notes.md", content: "the tool's" }], { correlationId: "run_1" });
  });
  assert.equal(placed.length, 3);
  await writeFile(at("notes.md"), "the shell's again");
  await end();
  const all = await lines();
  assert.deepEqual(all.map((line) => [line.correlationId, ...brief(line)]), [
    ["run_1", "written", "clip.mp4"], ["run_1", "written", "clip.json"],
    ["turn_1", "written", "notes.md"], ["run_1", "written", "notes.md"], ["turn_1", "written", "notes.md"],
  ]);
  const kept = async (name) => Promise.all((await readdir(at(`.revisions/${name}`))).filter((id) => !id.endsWith(".meta.json")).sort().map((id) => text(`.revisions/${name}/${id}`)));
  assert.deepEqual(await kept("clip.mp4"), ["the first clip"]);
  assert.deepEqual((await kept("notes.md")).sort(), ["at the start", "the shell's", "the tool's"]);
  const previous = await Promise.all(all.slice(2).map((line) => text(`.revisions/notes.md/${line.data.previous}`)));
  assert.deepEqual(previous, ["at the start", "the shell's", "the tool's"]);
});

test("keeping a file, or putting one back, for a person or a tool is no change of the agent's, nor of its times", async (t) => {
  const { at, begin, end, lines, person, put, text } = await library(t);
  for (const name of ["a.md", "clip.mp4", "beside.mp4"]) await put(name, "one");
  await begin();
  const before = await stat(at("clip.mp4"), { bigint: true });
  // Kept, and not replaced: the change is refused once the copy is made.
  const { recordRevision } = await import("../src/file-revisions.mjs");
  await recordRevision([{ levelDir: at("."), key: "clip.mp4" }], at("clip.mp4"), "edit");
  const after = await stat(at("clip.mp4"), { bigint: true });
  assert.deepEqual([after.ctimeNs, after.ino, after.nlink], [before.ctimeNs, before.ino, 1n]);
  for (const name of ["a.md", "clip.mp4"]) {
    const { files: [{ previous }] } = await writeFiles(person, [{ path: name, content: Buffer.from("two") }]);
    assert.equal((await restoreFile(person, { path: name, id: previous.id })).outcome, "restored");
    assert.equal(await text(name), "one");
  }
  await end();
  assert.deepEqual((await lines()).map((line) => [line.data.origin, ...brief(line)]), ["a.md", "clip.mp4"].flatMap((name) => [["human", "written", name], ["human", "restored", name]]));
  // And what is kept of the agent's own change is bytes of its own.
  await begin("turn_2");
  await writeFile(at("a.md"), "the agent's");
  await end("turn_2", { open: true }); // the turn's own copy is there still
  const { previous } = (await lines()).at(-1).data;
  assert.equal((await stat(at(`.revisions/a.md/${previous}`))).nlink, 1);
  await end("turn_2");
});

test("a link where a turn keeps its records is refused: nothing is written, read or removed through it", async (t) => {
  for (const [name, broken] of [["the turns' own records", "journal/turns"], ["the baseline", ".cache/turns"], ["the marks", null]]) {
    const { root, at, begin, end, lines, put } = await library(t);
    const elsewhere = path.join(root, "elsewhere");
    for (const folder of ["turn_9", ".closed-turn_8"]) await mkdir(path.join(elsewhere, folder), { recursive: true });
    await writeFile(path.join(elsewhere, "turn_1.lock"), "somebody's");
    const link = broken ? at(broken) : path.join(root, ".locks", "turns");
    await mkdir(path.dirname(link), { recursive: true });
    for (let i = 0; i < 3; i += 1) await put(`${i}.md`, "0123456789");
    await symlink(elsewhere, link);
    if (broken === "journal/turns") {
      await begin("turn_1", { totalBytes: 10 });
      for (let i = 0; i < 3; i += 1) await utimes(at(`${i}.md`), 1, 1);
      const warned = [];
      assert.equal((await end("turn_1", { warn: (message) => warned.push(message) })).outcome, "closed");
      assert.match(warned.join(), /it is a link, or a file/, name);
      assert.equal(unrecorded(await lines())[0]?.list, undefined, name);
    } else {
      await assert.rejects(begin(), { code: "ENGINE_FOLDER" }, name);
      assert.equal(await closeUnrecorded(root, EPISODE, "turn_1", "why"), true, name);
      assert.deepEqual(unrecorded(await lines()).map(({ scope }) => scope), ["turn"], name);
      await turnsLeft(root, EPISODE);
      await dropGone(root);
      await writeFiles({ root, unit: EPISODE, origin: "human" }, [{ path: "0.md", content: Buffer.from("a person's") }]);
    }
    assert.deepEqual((await readdir(elsewhere)).sort(), [".closed-turn_8", "turn_1.lock", "turn_9"], name);
    assert.equal(await readFile(path.join(elsewhere, "turn_1.lock"), "utf-8"), "somebody's", name);
  }
});

test("what is placed for a person's request with nobody named is a person's", async (t) => {
  const { root, dir, lines } = await library(t);
  await withLedger(requestLedger(root, { origin: "human" }), () => placeOutputs(dir, [{ path: "a.md", content: "a" }], { writer: "runtime" }));
  await placeOutputs(dir, [{ path: "b.md", content: "b" }], { writer: "runtime" });
  assert.deepEqual((await lines()).map(({ data }) => data.origin), ["human", "agent"]);
});

test("who is named for what is placed is who it is, whoever asked", async (t) => {
  const { root, dir, lines } = await library(t);
  const place = (name, by) => placeOutputs(dir, [{ path: name, content: name }], by);
  await withLedger(requestLedger(root, { origin: "human" }), () => place("a.md", { origin: "agent" }));
  await withLedger(requestLedger(root, { origin: "agent" }), () => place("b.md", { origin: "human" }));
  await place("c.md", { origin: "human" });
  assert.deepEqual((await lines()).map(({ data }) => [data.path, data.origin]), [["a.md", "agent"], ["b.md", "human"], ["c.md", "human"]]);
});

test("what is placed with nobody named and outside any request is the agent's, never a person's", async (t) => {
  const { root, dir, lines } = await library(t);
  // A request served before, and one that goes on meanwhile, say nothing of it.
  await withLedger(requestLedger(root, { origin: "human" }), () => placeOutputs(dir, [{ path: "a.md", content: "a" }]));
  let end;
  const going = withLedger(requestLedger(root, { origin: "human" }), () => new Promise((resolve) => { end = resolve; }));
  await placeOutputs(dir, [{ path: "b.md", content: "b" }], { writer: "runtime" });
  end();
  await going;
  assert.deepEqual((await lines()).map(({ data }) => [data.path, data.origin]), [["a.md", "human"], ["b.md", "agent"]]);
});

test("two requests at once are each told who asked for them", async (t) => {
  const { root, dir, lines } = await library(t);
  // Each places only once the other has begun, and then once the other has placed.
  const steps = { human: Promise.withResolvers(), agent: Promise.withResolvers() };
  const placed = { human: Promise.withResolvers(), agent: Promise.withResolvers() };
  const request = (origin, other) => withLedger(requestLedger(root, { origin }), async () => {
    steps[origin].resolve();
    await steps[other].promise;
    await placeOutputs(dir, [{ path: `${origin}-1.md`, content: "1" }], { writer: "runtime" });
    placed[origin].resolve();
    await placed[other].promise;
    await placeOutputs(dir, [{ path: `${origin}-2.md`, content: "2" }], { writer: "runtime" });
  });
  await Promise.all([request("human", "agent"), request("agent", "human")]);
  assert.deepEqual((await lines()).map(({ data }) => [data.path, data.origin]).sort(),
    [["agent-1.md", "agent"], ["agent-2.md", "agent"], ["human-1.md", "human"], ["human-2.md", "human"]]);
});

/** Run `work` with `name` of fs/promises as `by` makes it of the real one. */
async function withFs(name, by, work) {
  const real = fsp[name];
  fsp[name] = by(real);
  syncBuiltinESMExports();
  try {
    return await work();
  } finally {
    fsp[name] = real;
    syncBuiltinESMExports();
  }
}

test("a step of many files reads the turn once, and each file it has put in place once", async (t) => {
  const { dir, at, begin, end, lines, put } = await library(t);
  const names = Array.from({ length: 30 }, (_, i) => `d/${i}.md`);
  for (const name of names) await put(name, "one");
  await begin();
  const read = [];
  const counting = (real) => (file, ...rest) => { read.push(path.relative(dir, String(file))); return real(file, ...rest); };
  await withStaging(dir, async (staging) => {
    const files = [];
    for (const [i, name] of names.entries()) {
      if (i % 2 === 0) files.push({ path: name, content: "two" });
      else {
        const temporary = path.join(staging, `${i}.md`);
        await writeFile(temporary, "two");
        files.push({ path: name, temporary });
      }
    }
    await withFs("readFile", counting, () => placeOutputs(dir, files, { origin: "agent" }));
  });
  assert.equal(read.filter((file) => file.endsWith("turn.json")).length, 1);
  assert.equal(read.filter((file) => /turns\/turn_1\/files\//.test(file)).length, 1);
  assert.deepEqual(read.filter((file) => file.startsWith("d/")), names);
  // What was noted of each is whole: the agent's work after is told from it, and what it replaces is kept.
  for (const name of names) await writeFile(at(name), "three");
  assert.equal((await end()).left, 0);
  const said = await lines();
  assert.equal(said.length, 60);
  for (const { data } of said.slice(30)) assert.equal(await readFile(path.join(dir, ".revisions", data.path, data.previous), "utf-8"), "two");
});

test("a file the agent changes just as a tool has put it there is not noted with the tool's bytes", async (t) => {
  const { dir, at, begin, end, lines } = await library(t);
  await begin();
  await withFs("link", (real) => async (from, to) => {
    await real(from, to);
    if (to === at("a.md")) await writeFile(to, "the agent's");
  }, () => placeOutputs(dir, [{ path: "a.md", content: "the tool's" }], { origin: "agent" }));
  assert.equal(await readFile(at("a.md"), "utf-8"), "the agent's");
  await writeFile(at("a.md"), "later");
  await end();
  const { data } = (await lines()).at(-1);
  assert.equal(await readFile(path.join(dir, ".revisions", "a.md", data.previous), "utf-8"), "the agent's");
});

test("a writer that cannot report and runs between two files of a step is seen at the second", async (t) => {
  const { root, dir, at, begin, end, lines, put } = await library(t);
  for (const name of ["a.md", "b.md"]) await put(name, "one");
  await begin();
  await writeFile(at("a.md"), "the agent's");
  await withFs("rename", (real) => async (from, to) => {
    await real(from, to);
    if (to === at("a.md")) await besideUnreported(root, EPISODE, "w", () => writeFile(at("b.md"), "whose"));
  }, () => placeOutputs(dir, [{ path: "a.md", content: "two" }, { path: "b.md", content: "two" }], { origin: "human" }));
  await end();
  assert.deepEqual((await lines()).map(({ data }) => [data.path, data.origin]), [["a.md", "agent"], ["a.md", "human"], ["b.md", "unknown"], ["b.md", "human"]]);
});

test("a staged file rewritten as it is placed: what it held is kept, and the line says what is there", async (t) => {
  const { dir, at, begin, end, lines } = await library(t);
  await begin();
  await withStaging(dir, async (staging) => {
    const files = ["a.md", "b.md"].map((name) => ({ path: name, temporary: path.join(staging, name) }));
    for (const { temporary } of files) await writeFile(temporary, "staged");
    // The second as the first is placed, once both were hashed; the first at the last moment, once it was looked at again.
    await withFs("link", (real) => async (from, to) => {
      if (from === files[0].temporary) for (const { temporary } of files) await writeFile(temporary, "rewritten");
      return real(from, to);
    }, () => placeOutputs(dir, files, { origin: "agent" }));
  });
  assert.equal((await lines())[1].data.revision, revisionOf("rewritten"));
  for (const name of ["a.md", "b.md"]) await writeFile(at(name), "later");
  await end();
  const later = (await lines()).slice(2);
  assert.deepEqual(later.map(({ data }) => [data.path, data.revision, data.notKept]), [["a.md", revisionOf("later"), undefined], ["b.md", revisionOf("later"), undefined]]);
  for (const { data } of later) assert.equal(await readFile(path.join(dir, ".revisions", data.path, data.previous), "utf-8"), "rewritten");
});

test("a placed file rewritten at the same size, with its old time put back, is kept as it was then", async (t) => {
  const { root, dir, at, begin, end, lines } = await library(t);
  await begin();
  const touch = (from, to) => promisify(execFile)("touch", ["-r", from, to]);
  await withFs("link", (real) => async (from, to) => {
    await real(from, to);
    if (to !== at("a.md")) return;
    await touch(to, path.join(root, "time"));
    await writeFile(to, "agent");
    await touch(path.join(root, "time"), to);
  }, () => placeOutputs(dir, [{ path: "a.md", content: "tools" }], { origin: "agent" }));
  assert.equal(await readFile(at("a.md"), "utf-8"), "agent");
  await writeFile(at("a.md"), "later");
  await end();
  const { data } = (await lines()).at(-1);
  assert.equal(await readFile(path.join(dir, ".revisions", "a.md", data.previous), "utf-8"), "agent");
});

test("a placed file the agent rewrites as the turn reads it back is said as the agent's", async (t) => {
  const { dir, at, begin, end, lines } = await library(t);
  await begin();
  let once = true;
  await withFs("readFile", (real) => async (file, ...rest) => {
    if (once && file === at("a.md")) {
      once = false;
      await writeFile(file, "the agent's");
    }
    return real(file, ...rest);
  }, () => placeOutputs(dir, [{ path: "a.md", content: "the tool's" }], { origin: "human" }));
  assert.equal(once, false);
  await end();
  assert.deepEqual((await lines()).map(({ data }) => [data.origin, data.revision]), [["human", revisionOf("the tool's")], ["agent", revisionOf("the agent's")]]);
});

test("a turn whose mark cannot be read, nor looked at, is taken to live: nobody says it in its owner's place", async (t) => {
  const { root, begin } = await library(t);
  const { lease } = await begin("turn_1");
  lease.letGo();
  const mark = path.join(root, ".locks", "turns", "turn_1.lock");
  await fsp.rm(mark, { force: true });
  await fsp.symlink(mark, mark); // to itself
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: ["turn_1"], dead: [] });
});
