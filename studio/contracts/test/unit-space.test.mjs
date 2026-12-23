// What a unit takes beside its files, and freeing it by a person's hand (ADR-0094).

import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import fsp, { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deleteFile, restoreFile, writeFiles } from "../src/file-history.mjs";
import { withLibraryLocks } from "../src/file-locks.mjs";
import { listRevisions, noLongerKept } from "../src/file-revisions.mjs";
import { appendJournalEvent, parseJournal } from "../src/journal.mjs";
import { isJournalEvent } from "../src/journal-answers.mjs";
import { validateLevelFiles } from "../src/level-files.mjs";
import { FREE_SPACE_DEFAULTS, freeSpace, sayLeftFreeing, sourceSpace, unitSpace } from "../src/unit-space.mjs";
import { UNIT_SPACE_DEFINITIONS, UNIT_SPACE_ROUTES, UNIT_SPACE_TOOLS, validateUnitSpace } from "../src/unit-space-answers.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const FILM = { channel: "tide", series: "_", episode: "_" };
const SCENE = { channel: "tide", series: "010-shore", episode: "_" };
const SHOT = { channel: "tide", series: "010-shore", episode: "020-close" };
const EVERY = [["an episode", EPISODE], ["a film's shot", SHOT]];
const DAY = 24 * 60 * 60 * 1000;
const sha = (text) => createHash("sha256").update(text).digest("hex");

async function library(t) {
  const root = await mkdtemp(path.join(tmpdir(), "unit-space-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const film = path.join(root, "tide");
  const dirs = {
    lessons: path.join(root, "lessons/series/physics/episodes/tides"), tide: film,
    "010-shore": path.join(film, "scenes/010-shore"), "020-close": path.join(film, "scenes/010-shore/shots/020-close"),
  };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  await writeFile(path.join(film, "film.yaml"), "title: Tide\n");
  await writeFile(path.join(root, "lessons/channel.json"), "{}");
  const dirOf = (unit) => (unit.channel === "lessons" ? dirs.lessons : dirs[unit.episode] ?? dirs[unit.series] ?? film);
  const history = (unit, origin = "human") => ({ root, unit, origin, waitMs: 5_000 });
  const write = async (unit, name, ...texts) => {
    for (const text of texts) assert.equal((await writeFiles(history(unit), [{ path: name, content: Buffer.from(text) }])).outcome, "written");
  };
  const put = async (unit, name, text) => {
    await mkdir(path.dirname(path.join(dirOf(unit), name)), { recursive: true });
    await writeFile(path.join(dirOf(unit), name), text);
  };
  const places = (unit, name) => [{ levelDir: dirOf(unit), key: name }];
  /** What is kept of a file, as text, whatever its order. */
  const kept = async (unit, name) => {
    const store = path.join(dirOf(unit), ".revisions", name);
    const ids = (await readdir(store).catch(() => [])).filter((id) => /__[0-9a-f]{16}$/.test(id));
    return (await Promise.all(ids.map((id) => readFile(path.join(store, id), "utf-8")))).sort();
  };
  const lines = async (unit, type = "space-freed") => parseJournal(await readFile(path.join(dirOf(unit), "journal/events.jsonl"), "utf-8").catch(() => ""), { type });
  /** Freed by a person forty days from now, so that all there is is old. */
  const free = (unit, request, by = {}) => freeSpace(root, unit, { dryRun: false, keepLast: 1, ...request }, { origin: "human", correlationId: "step_1", now: () => Date.now() + 40 * DAY, ...by });
  const plan = (unit, request = {}, by = {}) => free(unit, { ...request, dryRun: true }, { origin: "agent", ...by });
  return { root, dirOf, history, write, put, places, kept, lines, free, plan };
}
const held = (definition, doc) => assert.deepEqual(validateUnitSpace(definition, doc), []);
const why = (answer) => Object.fromEntries(answer.spared.map(({ why: reason, count }) => [reason, count]));
/** Everything under a folder, by name and content. */
async function everything(dir) {
  const all = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) if (entry.isFile()) all[path.join(entry.parentPath, entry.name)] = await readFile(path.join(entry.parentPath, entry.name), "latin1");
  return all;
}

test("each route and tool names its answer; the fixtures hold, and every invalid one is refused by the rule it names", () => {
  const read = (name) => JSON.parse(readFileSync(new URL(`../fixtures/unit-space/${name}.json`, import.meta.url), "utf-8"));
  const valid = read("valid");
  assert.deepEqual(Object.keys(valid).sort(), [...UNIT_SPACE_DEFINITIONS].sort());
  for (const name of [...Object.values(UNIT_SPACE_ROUTES), ...Object.values(UNIT_SPACE_TOOLS)]) assert.ok(UNIT_SPACE_DEFINITIONS.includes(name));
  for (const [name, docs] of Object.entries(valid)) for (const doc of docs) held(name, doc);
  for (const entry of read("invalid")) {
    const codes = validateUnitSpace(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch)).map(({ code }) => code);
    assert.ok(codes.includes(entry.code), `${entry.name}: ${codes}`);
  }
  const { properties } = JSON.parse(readFileSync(new URL("../schemas/v1alpha1/unit-space.schema.json", import.meta.url), "utf-8")).$defs.SpaceFreeRequest;
  assert.deepEqual({ olderThanDays: properties.olderThanDays.default, keepLast: properties.keepLast.default }, FREE_SPACE_DEFAULTS);
});

test("a film's space is its own with its scenes' and its shots'; a shot's is its own; each thing says whether it can be made again", async (t) => {
  const at = await library(t);
  await at.write(FILM, "film.md", "1", "22");
  await at.write(SCENE, "scene.md", "1", "22");
  await at.write(SHOT, "shot.md", "1", "22", "333");
  await at.put(SHOT, ".cache/previews/frame-000001-r1.jpg", "xxxx");
  await at.put(FILM, ".cache/previews/frame-000001-r1.jpg", "xx");
  await at.put(FILM, ".cache/media-index/vectors.1.f32", "x".repeat(10));
  await at.put(FILM, ".cache/media-index/stills/a.jpg", "x");
  await at.put(SHOT, "journal/turns/turn_1.json", "{}");
  await at.put(SHOT, ".cache/recovered/step_1/1.png", "xxxxx");
  const all = await unitSpace(at.root, FILM);
  held("UnitSpace", all);
  assert.deepEqual(all.keptVersions.files.map(({ unit, path: name, count, bytes }) => [unit, name, count, bytes]), [
    ["tide/010-shore/020-close", "shot.md", 2, 3], ["tide/_/_", "film.md", 1, 1], ["tide/010-shore/_", "scene.md", 1, 1],
  ].sort((a, b) => b[3] - a[3] || a[0].localeCompare(b[0])));
  assert.ok(Math.abs(Date.parse(all.keptVersions.oldest) - Date.now()) < 60_000);
  assert.deepEqual([all.previews, all.mediaIndex, all.turnRecords, all.recovered].map(({ files, bytes, again }) => [files, bytes, again.possible]), [[2, 6, true], [2, 11, true], [1, 2, false], [1, 5, false]]);
  assert.equal(all.bytes, 5 + 6 + 11 + 2 + 5);
  // The total is not all there is, and says what it leaves out.
  assert.deepEqual(all.notMeasured.map(({ what }) => what), ["cutPieces", "otherCaches"]);
  assert.deepEqual((await unitSpace(at.root, EPISODE)).notMeasured.map(({ what }) => what), ["levelFiles", "otherCaches"]);
  const shot = await unitSpace(at.root, SHOT);
  assert.deepEqual([shot.level, shot.keptVersions.count, shot.previews.files, shot.mediaIndex.of], ["shot", 2, 1, "tide"]);
  assert.equal(await unitSpace(at.root, { ...SHOT, episode: "none" }), null);
  await mkdir(path.join(at.root, "lessons/sources/harbour"), { recursive: true });
  held("UnitSpace", await sourceSpace(at.root, "lessons", "harbour"));
});

for (const [name, unit] of EVERY) {
  test(`${name}: a dry run says file by file what the same request then drops, and changes nothing`, async (t) => {
    const at = await library(t);
    await at.write(unit, "script.md", "1", "22", "333", "4444");
    await at.write(unit, "assets/a.png", "one", "two");
    await deleteFile(at.history(unit), { path: "assets/a.png" });
    const before = await everything(at.root);
    const planned = await at.plan(unit);
    held("SpaceFreed", planned);
    assert.deepEqual(await everything(at.root), before);
    assert.deepEqual(planned.keptVersions.files.map(({ path: file, count, bytes }) => [file, count, bytes]), [["assets/a.png", 1, 3], ["script.md", 2, 3]]);
    assert.deepEqual(why(planned), { last: 2 });

    const freed = await at.free(unit);
    held("SpaceFreed", freed);
    const { dryRun: _d, ...same } = planned;
    const { dryRun: _r, run, stopped, journaled, ...did } = freed;
    assert.deepEqual(did, same);
    assert.deepEqual([stopped, journaled], [false, true]);
    assert.deepEqual([await at.kept(unit, "script.md"), await at.kept(unit, "assets/a.png")], [["333"], ["two"]]);
    assert.equal(await readFile(path.join(at.dirOf(unit), "script.md"), "utf-8"), "4444");

    const [line, ...more] = await at.lines(unit);
    assert.equal(more.length, 0);
    assert.ok(isJournalEvent(line));
    assert.partialDeepStrictEqual(line, { actor: "human", correlationId: "step_1", data: { origin: "human", run, rule: { olderThanDays: 30, keepLast: 1 }, keptVersions: { count: 3, files: 2, bytes: 6 }, bytes: 6 } });
    assert.match(line.data.note, /no undo/);
    assert.deepEqual(await readdir(path.join(at.root, ".locks/space")), []);

    // Asked again there is nothing left to drop, and nothing is said of nothing.
    assert.partialDeepStrictEqual(await at.free(unit), { bytes: 0, journaled: false });
    assert.equal((await at.lines(unit)).length, 1);
  });

  test(`${name}: a restore of a dropped version answers that it is no longer kept, and when; the list marks it`, async (t) => {
    const at = await library(t);
    await at.write(unit, "script.md", "1", "22", "333");
    const [last, first] = await listRevisions(at.places(unit, "script.md"));
    await at.free(unit);
    const answer = await restoreFile(at.history(unit), { path: "script.md", id: first.id });
    assert.partialDeepStrictEqual(answer, { outcome: "not-kept", path: "script.md", id: first.id });
    assert.ok(!Number.isNaN(Date.parse(answer.droppedAt)));
    assert.deepEqual(await noLongerKept(at.places(unit, "script.md"), first.id), { droppedAt: answer.droppedAt });
    assert.deepEqual((await restoreFile(at.history(unit), { path: "script.md", id: "never" })).outcome, "unknown");
    const listed = await listRevisions(at.places(unit, "script.md"));
    assert.deepEqual(listed.map(({ id, contentAvailable, droppedAt }) => [id, contentAvailable, droppedAt]), [[last.id, true, undefined], [first.id, false, answer.droppedAt]]);
    assert.deepEqual(validateLevelFiles("RevisionList", { path: "script.md", revisions: listed }), []);
    assert.equal(await readFile(path.join(at.dirOf(unit), "script.md"), "utf-8"), "333");
    // One removed by hand is said not to be kept too, with no date.
    await rm(path.join(at.dirOf(unit), ".revisions/script.md", last.id));
    assert.partialDeepStrictEqual(await restoreFile(at.history(unit), { path: "script.md", id: last.id }), { outcome: "not-kept", droppedAt: null });
    assert.equal((await listRevisions(at.places(unit, "script.md")))[0].contentAvailable, false);
  });
}

test("age is since the file stopped holding a content, not since it was written: one written long ago and replaced today stays", async (t) => {
  const at = await library(t);
  for (const text of ["1", "2", "3"]) {
    await at.put(EPISODE, "script.md", text);
    await fsp.utimes(path.join(at.dirOf(EPISODE), "script.md"), 1_000_000 + Number(text), 1_000_000 + Number(text));
    // As where a copy is a clone, which has its source's times.
    const real = fsp.copyFile;
    fsp.copyFile = async (from, to, mode) => {
      await real(from, to, mode);
      const { atime, mtime } = await stat(from);
      await fsp.utimes(to, atime, mtime);
    };
    syncBuiltinESMExports();
    try { await at.write(EPISODE, "script.md", "next"); } finally { fsp.copyFile = real; syncBuiltinESMExports(); }
  }
  assert.deepEqual(await at.kept(EPISODE, "script.md"), ["1", "2", "3"]);
  assert.partialDeepStrictEqual(await at.plan(EPISODE, {}, { now: Date.now }), { bytes: 0 });
  assert.deepEqual(why(await at.plan(EPISODE, {}, { now: () => Date.now() + 29 * DAY })), { last: 1, recent: 2 });
  assert.equal((await at.plan(EPISODE, {}, { now: () => Date.now() + 31 * DAY })).keptVersions.count, 2);
});

test("only a person frees space: a drop whose origin is the agent's, or nobody's, is refused and drops nothing", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "script.md", "1", "2", "3");
  for (const origin of ["agent", undefined]) await assert.rejects(at.free(EPISODE, {}, { origin }), /Only a person/);
  assert.equal((await at.kept(EPISODE, "script.md")).length, 2);
  for (const bad of [{ keepLast: 0 }, { olderThanDays: 0 }, { olderThanDays: 1.5 }]) await assert.rejects(at.free(EPISODE, bad), RangeError);
});

test("what a file holds now, and what something points at, stay, each said by why", async (t) => {
  const at = await library(t);
  const event = (type, data) => appendJournalEvent(at.dirOf(EPISODE), { type, actor: "human", episode: EPISODE, data });
  const binds = (stageId, text) => ({ stageId, decision: "approved", origin: "human", binding: { inputs: [], outputs: [{ path: "x", sha256: sha(text) }] } });
  // Versions a to h of one file; h is there now, and so is what a was, put back.
  await at.write(EPISODE, "script.md", "held", "plain", "approved", "superseded", "rejected", "taken", "recorded", "asked", "last", "held");
  await event("approval-granted", binds("script", "superseded"));
  await event("approval-granted", binds("script", "approved"));
  await event("approval-rejected", binds("other", "rejected"));
  await event("approval-requested", binds("third", "asked"));
  await event("take-selected", { ...binds("voice", "taken"), decision: "selected" });
  // Another episode's record of the same channel, hash and prefix as the engine writes them.
  await mkdir(path.join(at.root, "lessons/series/physics/episodes/moons/source/pins"), { recursive: true });
  await writeFile(path.join(at.root, "lessons/series/physics/episodes/moons/source/pins/p.json"), JSON.stringify({ pad: "x".repeat(65_500), files: { "script.md": { hash: `sha256:${sha("recorded")}` } } }));
  const freed = await at.free(EPISODE);
  assert.deepEqual(why(freed), { last: 1, held: 1, approval: 2, take: 1, record: 1 });
  assert.deepEqual(await at.kept(EPISODE, "script.md"), ["approved", "asked", "held", "last", "recorded", "taken"]);
  // The approved bytes can be put back.
  const approved = (await listRevisions(at.places(EPISODE, "script.md"))).find(({ revision }) => revision === sha("approved").slice(0, 16));
  assert.equal((await restoreFile(at.history(EPISODE), { path: "script.md", id: approved.id })).outcome, "restored");
});

test("a hash is found in a record wherever a read of it is cut", async (t) => {
  const at = await library(t);
  for (const pad of [65_536 - 90, 65_536 - 64, 65_536 - 30, 65_536 - 10, 65_536 + 1]) {
    await at.write(EPISODE, "a.md", `old ${pad}`, "2", "3");
    await at.put(EPISODE, "notes.json", `${" ".repeat(pad)}"${sha(`old ${pad}`)}"`);
    assert.equal(why(await at.plan(EPISODE)).record, 1, `${pad}`);
  }
});

test("a released form's files, and a take's in attempts/, stay", async (t) => {
  const at = await library(t);
  await at.write(FILM, "characters/ada/forms/doll/1/ada.glb", "released", "2", "3");
  await at.write(FILM, "characters/ada/forms/doll/draft/ada.glb", "1", "2", "3");
  await at.put(FILM, "characters/ada/character.yaml", `forms:\n  - id: doll\n    releases:\n      - id: "1"\n        path: forms/doll/1\n        tree:\n          sha256: ${sha("folder")}\n`);
  await at.write(FILM, "attempts/script/1/script.md", "taken", "2", "3");
  await at.write(FILM, "script.md", "taken", "2", "3");
  await appendJournalEvent(at.dirOf(FILM), { type: "stage-completed", actor: "runtime", episode: FILM, data: { stageId: "script", leaseId: "l", attemptNumber: 1, outputs: ["script.md"], digests: [{ path: "script.md", sha256: sha("taken") }] } });
  assert.deepEqual((await at.free(FILM)).keptVersions.files.map((file) => file.path), ["characters/ada/forms/doll/draft/ada.glb", "script.md"].sort((a) => (a === "script.md" ? -1 : 1)));
});

test("a record that is there and cannot be read stops the drop before anything goes", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "script.md", "1", "2", "3");
  await at.put(EPISODE, "review.json", "{}");
  const real = (await import("node:fs")).default.createReadStream;
  const fs = (await import("node:fs")).default;
  const { Readable } = await import("node:stream");
  fs.createReadStream = (file, ...rest) => (String(file).endsWith("review.json") ? new Readable({ read() { this.destroy(Object.assign(new Error("EIO"), { code: "EIO" })); } }) : real(file, ...rest));
  syncBuiltinESMExports();
  try { await assert.rejects(at.free(EPISODE), { code: "EIO" }); } finally { fs.createReadStream = real; syncBuiltinESMExports(); }
  assert.equal((await at.kept(EPISODE, "script.md")).length, 2);
  assert.deepEqual(await at.lines(EPISODE), []);
  assert.deepEqual(await readdir(path.join(at.root, ".locks/space")), []);
});

test("previews and the media index go whole when asked, and not otherwise; the turns' records and the recovered never", async (t) => {
  const at = await library(t);
  await at.put(SHOT, ".cache/previews/frame-000001-r1.jpg", "xxxx");
  await at.put(FILM, ".cache/media-index/index.json", "xx");
  await at.put(FILM, ".cache/media-index/stills/a.jpg", "x");
  await at.put(SHOT, "journal/turns/turn_1.json", "{}");
  await at.put(SHOT, ".cache/recovered/step_1/1.png", "xxxxx");
  assert.partialDeepStrictEqual(await at.free(FILM), { bytes: 0, previews: null, mediaIndex: null, journaled: false });
  const request = { previews: true, mediaIndex: true, keptVersions: false };
  assert.partialDeepStrictEqual(await at.plan(FILM, request), { bytes: 7, previews: { files: 1, bytes: 4 }, mediaIndex: { files: 2, bytes: 3 } });
  // An index another process writes is left, and said; the rest goes.
  const busy = await at.free(FILM, { mediaIndex: true, keptVersions: false }, { removeMediaIndex: async () => { throw Object.assign(new Error("busy"), { code: "busy" }); } });
  held("SpaceFreed", busy);
  assert.deepEqual([busy.skipped, busy.mediaIndex.files, busy.journaled], [[{ what: "mediaIndex", why: "busy" }], 0, false]);
  const freed = await at.free(FILM, request, { removeMediaIndex: (dir) => rm(path.join(dir, "index.json")) });
  held("SpaceFreed", freed);
  assert.partialDeepStrictEqual(freed, { bytes: 7, previews: { files: 1, bytes: 4 }, mediaIndex: { files: 2, bytes: 3 } });
  const [line] = await at.lines(FILM);
  assert.ok(isJournalEvent(line));
  assert.deepEqual([line.data.previews, line.data.mediaIndex, line.data.rule], [{ files: 1, bytes: 4 }, { files: 2, bytes: 3 }, undefined]);
  assert.partialDeepStrictEqual(await unitSpace(at.root, FILM), { previews: { files: 0 }, mediaIndex: { files: 0 }, turnRecords: { files: 1 }, recovered: { files: 1 } });
});

test("a link where the engine keeps its work is refused: nothing goes through it", async (t) => {
  const at = await library(t);
  const outside = path.join(at.root, "outside");
  await mkdir(outside);
  await writeFile(path.join(outside, "frame-000001-r1.jpg"), "theirs");
  await mkdir(path.join(at.dirOf(FILM), ".cache"));
  await symlink(outside, path.join(at.dirOf(FILM), ".cache/previews"));
  await assert.rejects(at.free(FILM, { previews: true }), { code: "ENGINE_FOLDER" });
  assert.deepEqual(await readdir(outside), ["frame-000001-r1.jpg"]);
});

test("what an outer level kept of an episode's file before it had one store is the episode's too", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "script.md", "2", "3");
  const old = path.join(at.root, "lessons/.revisions/series/physics/episodes/tides/script.md");
  await mkdir(old, { recursive: true });
  const id = `2020-01-01T00-00-00-000Z__${sha("1").slice(0, 16)}`;
  await writeFile(path.join(old, id), "1");
  await writeFile(path.join(old, `${id}.meta.json`), JSON.stringify({ id, createdAt: "2020-01-01T00:00:00.000Z", size: 1, revision: sha("1").slice(0, 16), contentAvailable: true, reason: "edit" }));
  assert.equal((await unitSpace(at.root, EPISODE)).keptVersions.count, 2);
  // Another episode's in the same store is not.
  await mkdir(path.join(at.root, "lessons/series/physics/episodes/moons"));
  assert.equal((await unitSpace(at.root, { ...EPISODE, episode: "moons" })).keptVersions.count, 0);
  assert.equal((await at.free(EPISODE)).keptVersions.count, 1);
});

for (const [name, unit] of EVERY) {
  test(`${name}: a file held by a change is skipped and said, and the others go`, async (t) => {
    const at = await library(t);
    await at.write(unit, "busy.md", "1", "2", "3");
    await at.write(unit, "free.md", "1", "2", "3");
    const lock = path.join(await fsp.realpath(at.dirOf(unit)), "busy.md");
    const freed = await withLibraryLocks(at.root, [lock], () => at.free(unit));
    held("SpaceFreed", freed);
    assert.deepEqual(freed.skipped, [{ what: "keptVersions", unit: `${unit.channel}/${unit.series}/${unit.episode}`, path: "busy.md", why: "busy" }]);
    assert.deepEqual([(await at.kept(unit, "busy.md")).length, (await at.kept(unit, "free.md")).length], [2, 1]);
    assert.equal((await at.lines(unit))[0].data.keptVersions.count, 1);
  });
}

test("a person's and a tool's writes going on beside it lose nothing: every content of them is in the file or kept", async (t) => {
  const at = await library(t);
  const names = Array.from({ length: 8 }, (_, i) => `f${i}.md`);
  for (const name of names) await at.write(SHOT, name, "a", "b", "c", "d");
  const start = Date.now();
  // By its true clock, one day: what is written meanwhile is of today.
  const freeing = at.free(FILM, { olderThanDays: 1 }, { now: () => start + DAY });
  const written = new Map(names.map((name) => [name, []]));
  await Promise.all(names.map(async (name, i) => {
    for (let n = 0; n < 5; n++) {
      const text = `${name} ${n}`;
      const result = await writeFiles({ ...at.history(SHOT, i % 2 ? "agent" : "human") }, [{ path: name, content: Buffer.from(text) }]);
      assert.equal(result.outcome, "written");
      written.get(name).push(text);
    }
  }));
  await freeing;
  for (const name of names) {
    const there = [...await at.kept(SHOT, name), await readFile(path.join(at.dirOf(SHOT), name), "utf-8")];
    for (const text of written.get(name)) assert.ok(there.includes(text), `${text} of ${name}`);
  }
  // And every line's earlier content is either there or said not to be.
  for (const { data } of await at.lines(SHOT, "file-changed")) {
    if (!data.previous) continue;
    const { contentAvailable } = (await listRevisions(at.places(SHOT, data.path))).find(({ id }) => id === data.previous);
    assert.equal(contentAvailable, (await noLongerKept(at.places(SHOT, data.path), data.previous)) === null);
  }
});

test("a second run on the same film is refused at once, with nothing dropped", async (t) => {
  const at = await library(t);
  await at.write(FILM, "a.md", "1", "2", "3");
  await at.put(FILM, ".cache/media-index/index.json", "x");
  let going;
  const reached = new Promise((resolve) => { going = resolve; });
  let letGo;
  const first = at.free(FILM, { mediaIndex: true }, { removeMediaIndex: () => { going(); return new Promise((resolve) => { letGo = resolve; }); } });
  await reached;
  await assert.rejects(at.free(SHOT), { code: "FILE_BUSY" });
  assert.equal(await sayLeftFreeing(at.root), 1); // still at work: its line is its own to write
  assert.deepEqual(await at.lines(FILM), []);
  letGo();
  await first;
  assert.equal((await at.lines(FILM)).length, 1);
});

test("stopped, it ends after the file it is at and says what went until then", async (t) => {
  const at = await library(t);
  for (const name of ["a.md", "b.md", "c.md"]) await at.write(EPISODE, name, "1", "2", "3");
  const stop = new AbortController();
  const real = fsp.rename;
  fsp.rename = async (from, to) => { if (String(to).endsWith(".meta.json")) stop.abort(); return real(from, to); };
  syncBuiltinESMExports();
  let freed;
  try { freed = await at.free(EPISODE, {}, { signal: stop.signal }); } finally { fsp.rename = real; syncBuiltinESMExports(); }
  held("SpaceFreed", freed);
  assert.deepEqual([freed.stopped, freed.keptVersions.count], [true, 1]);
  assert.partialDeepStrictEqual((await at.lines(EPISODE))[0].data, { partial: "stopped", keptVersions: { count: 1 } });
  assert.equal((await unitSpace(at.root, EPISODE)).keptVersions.count, 5);
});

test("a line that cannot be written is written later, once", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "a.md", "1", "2", "3");
  const real = fsp.appendFile;
  fsp.appendFile = async () => { throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); };
  syncBuiltinESMExports();
  let freed;
  try { freed = await at.free(EPISODE); } finally { fsp.appendFile = real; syncBuiltinESMExports(); }
  assert.deepEqual([freed.journaled, freed.keptVersions.count, await at.lines(EPISODE)], [false, 1, []]);
  assert.equal(await sayLeftFreeing(at.root), 0);
  assert.equal(await sayLeftFreeing(at.root), 0);
  const lines = await at.lines(EPISODE);
  assert.deepEqual(lines.map(({ data }) => [data.run, data.partial, data.keptVersions]), [[freed.run, "interrupted", { count: 1, files: 1, bytes: 1 }]]);
});

for (const [when, step] of [["between a version's record and its bytes", "before-bytes"], ["between two versions", "after-bytes"], ["before its line", "before-line"], ["after its line", "after-line"]]) {
  test(`killed ${when}: what is read is true to the files, and the journal says once what went`, async (t) => {
    const at = await library(t);
    await at.write(SHOT, "a.md", "1", "22", "333", "4444");
    await at.put(SHOT, ".cache/previews/frame-000001-r1.jpg", "xxxx");
    const child = fork(fileURLToPath(new URL("../scripts/lib/killed-freeing.mjs", import.meta.url)), [at.root, step], { stdio: "inherit" });
    const signal = await new Promise((resolve) => child.once("exit", (_code, by) => resolve(by)));
    assert.equal(signal, "SIGKILL");

    const left = await at.kept(SHOT, "a.md");
    assert.equal(left.length, { "before-bytes": 3, "after-bytes": 2, "before-line": 1, "after-line": 1 }[step]);
    const listed = await listRevisions(at.places(SHOT, "a.md"));
    assert.deepEqual([listed.length, listed.filter((one) => one.contentAvailable).length], [3, left.length]);
    assert.equal((await unitSpace(at.root, FILM)).keptVersions.count, left.length);
    for (const { id, contentAvailable } of listed) assert.equal((await restoreFile({ ...at.history(SHOT), waitMs: 40_000 }, { path: "a.md", id })).outcome, contentAvailable ? "restored" : "not-kept");

    // The dead one's hold lapses by its time, which has not come: as if it had.
    for (const name of await readdir(path.join(at.root, ".locks"))) if (name.endsWith(".name")) await rm(path.join(at.root, ".locks", name));
    assert.equal(await sayLeftFreeing(at.root), 0);
    assert.equal(await sayLeftFreeing(at.root), 0);
    const lines = await at.lines(FILM);
    const went = { "before-bytes": 0, "after-bytes": 1, "before-line": 2, "after-line": 2 }[step];
    assert.equal(lines.length, went === 0 ? 0 : 1);
    if (went > 0) {
      assert.ok(isJournalEvent(lines[0]));
      assert.equal(lines[0].data.keptVersions.count, went);
      assert.equal(lines[0].data.partial, step === "after-line" ? undefined : "interrupted");
      assert.equal(lines[0].data.previews.files, step === "after-bytes" ? 0 : 1);
    }
    assert.deepEqual(await readdir(path.join(at.root, ".locks/space")), []);
  });
}
