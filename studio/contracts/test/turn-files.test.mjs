// What an agent writes by itself in a turn, in the history (ADR-0090): plain
// file operations between a turn's baseline and its end, on an episode and on
// a film, with changes made through the history function among them.

import { test } from "node:test";
import assert from "node:assert/strict";
import fsp, { chmod, cp, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { deleteFile, journalChange, moveFile, restoreFile, revisionOf, writeFiles } from "../src/file-history.mjs";
import { withLibraryLocks } from "../src/file-locks.mjs";
import { appendJournalEvent, parseJournal } from "../src/journal.mjs";
import { closeTurn, noteTurns, reconcileTurn, settleTurns, takeBaseline, takeOver, turnsLeft } from "../src/turn-files.mjs";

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
    assert.deepEqual(await end(), { changed: 4, left: 0 });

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
  await writeFile(at("replaced.mp4"), "other siz");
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
  await utimes(at(".cache/turns/.turn_0"), 1, 1);
  await rm(at(".cache/turns/turn_1/owner.lock"));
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
  assert.deepEqual(await end("turn_1", { waitMs: 50, warn: (message) => warned.push(message) }), { changed: 2, left: 1 });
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
    ".cache/remotion/a.png", ".cut/w.mp4", "node_modules/x/index.js", ".locks/a.lock", ".revisions/a.md/1", "attempts/script/1/script.md",
    "journal/agent-session.jsonl", "journal/notes.md", ".a.md.1.2.sergio-write",
  ]) await put(name, "x");
  await put("2026-01-02T03-04-05-678Z_pi-1-abcd.jsonl", '{"type":"session","version":3}\n');
  await appendJournalEvent(dir, { type: "staleness-marked", actor: "pi", episode: EPISODE, data: {} });
  assert.deepEqual(await end(), { changed: 0, left: 0 });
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
  await assert.rejects(begin("turn_2"), /through a link/);
  assert.deepEqual(await readdir(path.join(root, "elsewhere")), []);
});

test("a change made for a person outside the history function is set apart by who makes it", async (t) => {
  const { root, at, begin, end, lines, put } = await library(t);
  await put("artifacts/cut.json", "{}");
  await begin();
  await writeFile(at("artifacts/cut.json"), '{"agent":1}');
  await settleTurns(root, [at("artifacts/cut.json"), at("reviews")]);
  await put("artifacts/cut.json", '{"person":1}');
  await put("reviews/r.json", "{}");
  await noteTurns(root, [at("artifacts/cut.json"), at("reviews/r.json")]);
  await end();
  assert.deepEqual((await lines()).map((line) => [...brief(line), line.data.revision]), [["written", "artifacts/cut.json", revisionOf('{"agent":1}')]]);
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
    assert.equal(await end("turn_1", { warn: (message) => warned.push(message) }), null);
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
  assert.equal(await end("turn_debris"), null);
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
  assert.deepEqual(await end("turn_1", { last: true, until: () => ((looks += 1) > 4 ? 0 : Infinity) }), { changed: 100, left: 0 });
  const said = await lines();
  const files = said.filter(({ type }) => type === "file-changed").length;
  assert.ok(files > 0 && files < 100, `${files}`);
  assert.equal(said.at(-1).data.scope, "part");
  assert.match(said.at(-1).data.reason, new RegExp(`^${100 - files} changed files were not recorded .*: the next message to the agent could wait no longer\\.$`));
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
  await begin("turn_2");
  await closeTurn(root, EPISODE, "turn_2");
  assert.deepEqual(await turnsLeft(root, EPISODE), { living: [], dead: [] });
});
