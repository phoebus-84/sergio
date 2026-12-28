// What a unit takes beside its files, and freeing it by a person's hand (ADR-0094).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, fork } from "node:child_process";
import { readFileSync, readdir as list } from "node:fs";
import fsp, { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { AT_ONCE } from "../src/disk-gate.mjs";
import { deleteFile, restoreFile, writeFiles } from "../src/file-history.mjs";
import { markCache } from "../src/cache-mark.mjs";
import { sectionsHold } from "../src/engine-records.mjs";
import { withLibraryLocks, withNameHeld } from "../src/file-locks.mjs";
import { listRevisions, noLongerKept } from "../src/file-revisions.mjs";
import { appendJournalEvent, parseJournal } from "../src/journal.mjs";
import { isJournalEvent } from "../src/journal-answers.mjs";
import { validateLevelFiles } from "../src/level-files.mjs";
import { referenceLook, referenceRecordPath, researchReferences, researchSources, sourceRecordPath, stillsOfProviders } from "../src/research.mjs";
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
  const free = (unit, request, by = {}) => freeSpace(root, unit, { dryRun: false, keepLast: 1, ...request }, { origin: "human", correlationId: "step_1", now: () => Date.now() + 40 * DAY, parseYaml, ...by });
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
  await at.put(FILM, `.cache/media-index/stills/${sha("a")}.jpg`, "x");
  await at.put(SHOT, "journal/turns/turn_1.json", "{}");
  await at.put(SHOT, ".cache/recovered/step_1/1.png", "xxxxx");
  await at.put(SHOT, ".cut/history/1.json", "xxxxxxx");
  await at.put(SHOT, ".cut/history/index.json", "xxx");
  await at.put(SCENE, ".cut/history/1.json", "x");
  await at.put(SHOT, ".cut/history/notes.txt", "mine");
  await at.put(SHOT, ".cut/pieces/a.mp4", "xxxxxxxxxxxx");
  const all = await unitSpace(at.root, FILM);
  held("UnitSpace", all);
  // The cuts an undo goes back to are counted, and are no pieces of a render.
  assert.deepEqual([all.cutHistory.files, all.cutHistory.bytes, all.cutHistory.again.possible], [3, 11, false]);
  assert.deepEqual(all.strays, [{ what: "cutHistory", of: "tide/010-shore/020-close", path: ".cut/history/notes.txt" }]);
  assert.match(all.notMeasured[0].why, /\.cache\/media\/cut-pieces\/.*\.cut\/pieces\/.*\.cut\/history\/ is what an undo puts back/);
  assert.deepEqual(all.keptVersions.files.map(({ unit, path: name, count, bytes }) => [unit, name, count, bytes]), [
    ["tide/010-shore/020-close", "shot.md", 2, 3], ["tide/_/_", "film.md", 1, 1], ["tide/010-shore/_", "scene.md", 1, 1],
  ].sort((a, b) => b[3] - a[3] || a[0].localeCompare(b[0])));
  assert.ok(Math.abs(Date.parse(all.keptVersions.oldest) - Date.now()) < 60_000);
  assert.deepEqual([all.previews, all.mediaIndex, all.turnRecords, all.recovered].map(({ files, bytes, again }) => [files, bytes, again.possible]), [[2, 6, true], [2, 11, true], [1, 2, false], [1, 5, false]]);
  assert.equal(all.bytes, 5 + 6 + 11 + 2 + 5 + 11);
  // The total is not all there is, and says what it leaves out.
  assert.deepEqual(all.notMeasured.map(({ what }) => what), ["cutPieces", "otherCaches"]);
  assert.deepEqual((await unitSpace(at.root, EPISODE)).notMeasured.map(({ what }) => what), ["levelFiles", "otherCaches"]);
  // An episode that has rendered its cut has pieces too, and the cuts its edits replaced are counted (ADR-0116).
  await at.put(EPISODE, ".cut/history/1.json", "xxxxxxx");
  // By where they are, and by where an earlier version kept them.
  for (const pieces of [".cut/pieces", ".cache/media/cut-pieces"]) {
    await at.put(EPISODE, `${pieces}/a.mp4`, "xxxxxxxxxxxx");
    const has = await unitSpace(at.root, EPISODE);
    assert.deepEqual([has.notMeasured.map(({ what }) => what), has.strays], [["cutPieces", "levelFiles", "otherCaches"], []], pieces);
    await rm(path.join(at.dirOf(EPISODE), pieces), { recursive: true });
  }
  await at.put(EPISODE, ".cache/media/cut-pieces/a.mp4", "xxxxxxxxxxxx");
  // What else the engine keeps in `.cut/` is neither counted here nor taken for somebody's.
  await at.put(EPISODE, ".cut/sections/intro~attempt.json", "{}");
  const episode = await unitSpace(at.root, EPISODE);
  held("UnitSpace", episode);
  assert.deepEqual([episode.cutHistory.files, episode.cutHistory.bytes, episode.strays], [1, 7, []]);
  assert.deepEqual(episode.notMeasured.map(({ what }) => what), ["cutPieces", "levelFiles", "otherCaches"]);
  const shot = await unitSpace(at.root, SHOT);
  assert.deepEqual([shot.level, shot.keptVersions.count, shot.previews.files, shot.mediaIndex.of], ["shot", 2, 1, "tide"]);
  assert.equal(await unitSpace(at.root, { ...SHOT, episode: "none" }), null);
  await mkdir(path.join(at.root, "lessons/sources/harbour"), { recursive: true });
  held("UnitSpace", await sourceSpace(at.root, "lessons", "harbour"));
});

/** A section's file, and the record that names its bytes, as the engine writes one, in an episode it has marked (cache-mark.mjs). */
async function rendered(at, id, bytes, { named = bytes, section = id, marked = true } = {}) {
  if (marked) await markCache(at.root, at.dirOf(EPISODE));
  await at.put(EPISODE, `output/sections/${id}.mp4`, bytes);
  const hash = createHash("sha256").update(named).digest("hex");
  await at.put(EPISODE, `.cut/sections/${id}~${hash.slice(0, 16)}.json`, JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "SectionRender", section, file: { path: `output/sections/${id}.mp4`, bytes: named.length, hash: `sha256:${hash}` } }));
}

test("the files of an episode's sections are counted, can be made again, and go when a person asks", async (t) => {
  const at = await library(t);
  await rendered(at, "opening", "xxxxxxxx");
  await at.put(EPISODE, ".cut/sections/opening~attempt.json", "{}");
  await rendered(at, "gone", "xxxx"); // of a section the episode has no more
  await at.put(EPISODE, "output/sections/by-hand.mp4", "someone's own");
  await at.put(EPISODE, "output/sections/notes.txt", "mine");
  await at.put(EPISODE, "output/render-1.mp4", "the episode's");
  const space = await unitSpace(at.root, EPISODE);
  held("UnitSpace", space);
  assert.deepEqual([space.sections.files, space.sections.bytes, space.sections.citedByCut, space.sections.cited, space.sections.again.possible], [2, 12, 0, [], true]);
  assert.match(space.sections.again.how, /no money.*the time its render takes/);
  assert.deepEqual(space.strays.map(({ what, of, path: name }) => [what, of, name]).sort(), ["by-hand.mp4", "notes.txt"].map((name) => ["sections", "lessons/physics/tides", `output/sections/${name}`]));
  const before = await everything(at.root);
  const planned = await at.plan(EPISODE, { sections: true });
  held("SpaceFreed", planned);
  assert.deepEqual([planned.sections.files, planned.sections.bytes, planned.bytes], [2, 12, 12]);
  assert.deepEqual(await everything(at.root), before);
  assert.equal((await at.free(EPISODE, {})).sections, null, "not asked, they stay");
  // One being made is not taken from under who makes it.
  await withNameHeld(at.root, sectionsHold(await realpath(at.dirOf(EPISODE))), async () => {
    const left = await at.free(EPISODE, { sections: true });
    held("SpaceFreed", left);
    assert.deepEqual([left.sections.files, left.skipped], [0, [{ what: "sections", unit: planned.unit, why: "busy" }]]);
  }, () => new Error("held"));
  const freed = await at.free(EPISODE, { sections: true });
  held("SpaceFreed", freed);
  assert.deepEqual(freed.sections, planned.sections);
  assert.deepEqual(Object.keys(await everything(path.join(at.dirOf(EPISODE), "output"))).map((file) => path.basename(file)).sort(), ["by-hand.mp4", "notes.txt", "render-1.mp4"]);
  assert.deepEqual((await at.lines(EPISODE)).map(({ data }) => data.sections), [{ files: 2, bytes: 12 }]);
  assert.equal((await readdir(path.join(at.dirOf(EPISODE), ".cut/sections"))).length, 3, "the records stay, and say what was freed");
});

test("the files of sections that the episode's cut cites stay, and are said; and go when a person asks for them too", async (t) => {
  const at = await library(t);
  const unit = "lessons/physics/tides";
  const cut = (...paths) => at.put(EPISODE, "artifacts/cut.json", JSON.stringify({ tracks: [{ clips: paths.map((source, i) => ({ id: `c${i}`, source, ...(i === 1 ? { enabled: false } : {}) })) }, { clips: [{ source: { color: "#000000" } }] }] }));
  const there = async () => (await readdir(path.join(at.dirOf(EPISODE), "output/sections"))).sort();
  const named = (...ids) => ids.map((id) => ({ unit, path: `output/sections/${id}.mp4` }));
  const kept = (reason, ...ids) => named(...ids).map((one) => ({ ...one, why: reason }));
  /** What a dry run says of the sections, held to what the real one then does: the two are one. */
  const going = async (asked) => {
    const planned = await at.plan(EPISODE, { keptVersions: false, sections: true, ...asked });
    held("SpaceFreed", planned);
    return planned;
  };
  const both = async (asked = {}) => {
    const planned = await going(asked);
    const freed = await at.free(EPISODE, { keptVersions: false, sections: true, ...asked });
    held("SpaceFreed", freed);
    assert.deepEqual([freed.sections, freed.bytes, freed.rule], [planned.sections, planned.bytes, planned.rule]);
    const { again, ...said } = freed.sections;
    return said;
  };
  for (const id of ["cat", "cup", "dog", "opening"]) await rendered(at, id, id);
  await symlink("output/sections", path.join(at.dirOf(EPISODE), "laid"));
  // By its path, by one written otherwise, turned off, and through a link of the episode's own; the same one twice.
  await cut({ path: "output/sections/opening.mp4" }, { path: "./output//sections/cat.mp4" }, { path: "laid/dog.mp4" }, { path: "output/sections/opening.mp4" }, { path: "output/sections/none.mp4" }, { project: "output/sections/cup.mp4" });
  const space = await unitSpace(at.root, EPISODE);
  held("UnitSpace", space);
  assert.deepEqual([space.sections.files, space.sections.citedByCut, space.sections.cited, space.sections.unread], [4, 3, named("cat", "dog", "opening"), []]);
  assert.deepEqual(await both(), { files: 1, bytes: 3, kept: { files: 3, bytes: 13, each: kept("cited", "cat", "dog", "opening") }, citedByCut: 0, cited: [], unread: [] });
  assert.deepEqual(await there(), ["cat.mp4", "dog.mp4", "opening.mp4"]);
  assert.deepEqual((await at.lines(EPISODE)).at(-1).data.sections, { files: 1, bytes: 3 });
  // Of a cut that is there and cannot be read, it is not known: each is taken as cited; and no pipe is waited on.
  const file = path.join(at.dirOf(EPISODE), "artifacts/cut.json");
  const unread = async (what) => {
    const { sections } = await unitSpace(at.root, EPISODE);
    assert.deepEqual([sections.files, sections.citedByCut, sections.cited, sections.unread], [3, null, [], [unit]], what);
    assert.deepEqual(await both(), { files: 0, bytes: 0, kept: { files: 3, bytes: 13, each: kept("unread", "cat", "dog", "opening") }, citedByCut: 0, cited: [], unread: [unit] }, what);
    const { sections: all } = await going({ citedSections: true });
    assert.deepEqual([all.files, all.kept, all.citedByCut, all.cited, all.unread], [3, { files: 0, bytes: 0, each: [] }, null, [], [unit]], what);
    assert.equal((await there()).length, 3, what);
  };
  for (const text of ["{", "null", '{"tracks":5}', '{"tracks":[{"clips":5}]}', '{"tracks":[null]}']) {
    await at.put(EPISODE, "artifacts/cut.json", text);
    await unread(text);
  }
  await rm(file);
  await mkdir(file);
  await unread("a folder");
  await rm(file, { recursive: true });
  if (process.platform !== "win32") {
    execFileSync("mkfifo", [file]);
    await unread("a pipe");
    await rm(file);
  }
  await rendered(at, "cup", "cup");
  await cut({ path: "output/sections/opening.mp4" }, { path: "output/sections/cat.mp4" }, { path: "laid/dog.mp4" });
  // Asked for with nothing of the sections' to go, it is no request; and the agent has none go.
  await assert.rejects(at.plan(EPISODE, { citedSections: true }), TypeError);
  await assert.rejects(at.free(EPISODE, { sections: true, citedSections: true }, { origin: "agent" }), /Only a person/);
  // Those that stay, since they are being made, are not among those that went.
  await withNameHeld(at.root, sectionsHold(await realpath(at.dirOf(EPISODE))), async () => {
    const left = await at.free(EPISODE, { sections: true, citedSections: true });
    held("SpaceFreed", left);
    assert.deepEqual([left.sections.files, left.sections.citedByCut, left.sections.cited, left.skipped], [0, 0, [], [{ what: "sections", unit, why: "busy" }]]);
  }, () => new Error("held"));
  assert.deepEqual(await both({ citedSections: true }), { files: 4, bytes: 16, kept: { files: 0, bytes: 0, each: [] }, citedByCut: 3, cited: named("cat", "dog", "opening"), unread: [] });
  assert.deepEqual([await there(), (await at.lines(EPISODE)).at(-1).data.sections], [[], { files: 4, bytes: 16 }]);
  // With no file of a section left: none is cited, and that a cut cannot be read is said still.
  const none = async () => [(await unitSpace(at.root, EPISODE)).sections, (await going()).sections].map(({ files, citedByCut, cited, unread: of }) => [files, citedByCut, cited, of]);
  assert.deepEqual(await none(), [[0, 0, [], []], [0, 0, [], []]]);
  await at.put(EPISODE, "artifacts/cut.json", "{");
  assert.deepEqual(await none(), [[0, null, [], [unit]], [0, 0, [], [unit]]]);
});

test("a section that a cut comes to cite while others are freed stays", async (t) => {
  const at = await library(t);
  for (const id of ["cat", "cup", "dog"]) await rendered(at, id, id);
  await at.put(EPISODE, "artifacts/cut.json", JSON.stringify({ tracks: [] }));
  const { rm: real } = fsp;
  const gone = [];
  fsp.rm = async (file, ...rest) => {
    if (`${file}`.endsWith(".mp4") && gone.push(path.basename(`${file}`)) === 1) {
      const next = ["cat.mp4", "cup.mp4", "dog.mp4"].filter((name) => name !== gone[0]);
      await at.put(EPISODE, "artifacts/cut.json", JSON.stringify({ tracks: [{ clips: next.map((name) => ({ source: { path: `output/sections/${name}` } })) }] }));
    }
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => { fsp.rm = real; syncBuiltinESMExports(); });
  const freed = await at.free(EPISODE, { keptVersions: false, sections: true });
  assert.deepEqual([freed.sections.files, freed.sections.kept.files, gone.length], [1, 2, 1]);
});

test("a file at a section's name whose bytes no record names is a person's: it is named, never counted, and never goes", async (t) => {
  const at = await library(t);
  await rendered(at, "opening", "xxxxxxxx");
  await rendered(at, "cup", "a person's cut of it", { named: "what was rendered" }); // written over since
  await rendered(at, "cat", "same size", { named: "same_size" });
  await rendered(at, "dog", "the opening's", { section: "opening" }); // a record of another section
  await at.put(EPISODE, "output/sections/half.mp4", "half");
  await at.put(EPISODE, `.cut/sections/half~${createHash("sha256").update("half").digest("hex").slice(0, 16)}.json`, "{");
  const strays = ["cat", "cup", "dog", "half"].map((id) => `output/sections/${id}.mp4`);
  const namedIn = (answer) => answer.strays.map((stray) => stray.path).sort();
  const space = await unitSpace(at.root, EPISODE);
  assert.deepEqual([space.sections.files, space.sections.bytes, namedIn(space)], [1, 8, strays]);
  const planned = await at.plan(EPISODE, { sections: true });
  assert.deepEqual([planned.sections.files, planned.sections.bytes, namedIn(planned)], [1, 8, strays]);
  const freed = await at.free(EPISODE, { sections: true });
  assert.deepEqual([freed.sections.files, freed.sections.bytes, namedIn(freed)], [1, 8, strays]);
  assert.deepEqual((await readdir(path.join(at.dirOf(EPISODE), "output/sections"))).sort(), ["cat.mp4", "cup.mp4", "dog.mp4", "half.mp4"]);
  assert.equal(await readFile(path.join(at.dirOf(EPISODE), "output/sections/cup.mp4"), "utf-8"), "a person's cut of it");
});

test("a record that is there from before the engine marked the episode names no file: it stays, and is named", async (t) => {
  const at = await library(t);
  await rendered(at, "opening", "someone's own", { marked: false });
  const planned = await at.plan(EPISODE, { sections: true });
  assert.deepEqual([planned.sections.files, planned.strays.map(({ path: name }) => name)], [0, ["output/sections/opening.mp4"]]);
  await at.free(EPISODE, { sections: true });
  assert.equal(await readFile(path.join(at.dirOf(EPISODE), "output/sections/opening.mp4"), "utf-8"), "someone's own");
});

test("a file written over between the count and the drop stays, and the drop's answer names it", async (t) => {
  const at = await library(t);
  await rendered(at, "cat", "the cat's");
  await rendered(at, "cup", "the cup's");
  const own = (id) => path.join(at.dirOf(EPISODE), `output/sections/${id}.mp4`);
  const { rm: real } = fsp;
  t.after(() => { fsp.rm = real; syncBuiltinESMExports(); });
  // As the first goes, a person puts theirs at the name of the second.
  fsp.rm = async (file, ...rest) => {
    if (String(file).endsWith("cat.mp4")) await writeFile(own("cup"), "a person's");
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  const freed = await at.free(EPISODE, { sections: true });
  held("SpaceFreed", freed);
  assert.deepEqual([freed.sections.files, freed.sections.bytes], [1, 9]);
  assert.deepEqual(freed.strays, [{ what: "sections", of: "lessons/physics/tides", path: "output/sections/cup.mp4" }]);
  assert.deepEqual(await readdir(path.dirname(own("cup"))), ["cup.mp4"]);
  assert.equal(await readFile(own("cup"), "utf-8"), "a person's");
});

test("a file of a section too large to be read at once is read all the same, and freed as any", async (t) => {
  const at = await library(t);
  await rendered(at, "opening", "xxxxxxxx");
  const { readFile: real } = fsp;
  t.after(() => { fsp.readFile = real; syncBuiltinESMExports(); });
  // What Node answers of a file over 2 GiB.
  fsp.readFile = async (file, ...rest) => {
    if (String(file).endsWith(".mp4")) throw Object.assign(new RangeError("File size is greater than 2 GiB"), { code: "ERR_FS_FILE_TOO_LARGE" });
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  assert.deepEqual([(await unitSpace(at.root, EPISODE)).sections.files, (await at.free(EPISODE, { sections: true })).sections.files], [1, 1]);
});

test("a folder of sections, or of renders, that is a link is none of the engine's: it is not counted, and nothing in it goes", async (t) => {
  const at = await library(t);
  await rendered(at, "opening", "xxxxxxxx");
  const dir = at.dirOf(EPISODE);
  await fsp.rename(path.join(dir, "output"), path.join(dir, "elsewhere"));
  await symlink(path.join(dir, "elsewhere"), path.join(dir, "output"), "junction");
  assert.equal((await unitSpace(at.root, EPISODE)).sections.files, 0);
  assert.equal((await at.free(EPISODE, { sections: true })).sections.files, 0);
  assert.equal(await readFile(path.join(dir, "elsewhere/sections/opening.mp4"), "utf-8"), "xxxxxxxx");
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
  try { await assert.rejects(at.free(EPISODE), { code: "RECORD_UNREADABLE", record: "lessons/series/physics/episodes/tides/review.json" }); } finally { fs.createReadStream = real; syncBuiltinESMExports(); }
  assert.equal((await at.kept(EPISODE, "script.md")).length, 2);
  assert.deepEqual(await at.lines(EPISODE), []);
  assert.deepEqual(await readdir(path.join(at.root, ".locks/space")), []);
});

test("previews and the media index go whole when asked, and not otherwise; the turns' records and the recovered never", async (t) => {
  const at = await library(t);
  await at.put(SHOT, ".cache/previews/frame-000001-r1.jpg", "xxxx");
  await at.put(FILM, ".cache/media-index/index.json", "xx");
  await at.put(FILM, `.cache/media-index/stills/${sha("a")}.jpg`, "x");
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

// ── Links, releases and what is not the engine's ────────────────────────────

/** Move a folder or a file elsewhere, and leave a link to it: in the library, or on another disk. */
async function linked(at, from, to) {
  await mkdir(path.dirname(to), { recursive: true });
  await fsp.rename(from, to);
  await symlink(to, from);
}
async function elsewhere(t) {
  const disk = await mkdtemp(path.join(tmpdir(), "unit-space-disk-"));
  t.after(() => rm(disk, { recursive: true, force: true }));
  return disk;
}
const approve = (at, text) => appendJournalEvent(at.dirOf(EPISODE), { type: "approval-granted", actor: "human", episode: EPISODE, data: { stageId: "script", decision: "approved", origin: "human", binding: { inputs: [], outputs: [{ path: "a.md", sha256: sha(text) }] } } });

const LINKED = {
  "the episode's folder": async (at) => { await approve(at, "approved"); await linked(at, at.dirOf(EPISODE), path.join(at.root, "store/tides")); return "approval"; },
  "its series' folder": async (at) => { await approve(at, "approved"); await linked(at, path.join(at.root, "lessons/series/physics"), path.join(at.root, "store/physics")); return "approval"; },
  "its artifacts/ folder": async (at) => { await at.put(EPISODE, "artifacts/cut-record.json", JSON.stringify({ hash: sha("approved") })); await linked(at, path.join(at.dirOf(EPISODE), "artifacts"), path.join(at.root, "store/artifacts")); return "record"; },
  "a JSON of it": async (at) => { await at.put(EPISODE, "artifacts/cut-record.json", JSON.stringify({ hash: sha("approved") })); await linked(at, path.join(at.dirOf(EPISODE), "artifacts/cut-record.json"), path.join(at.root, "store/kept.json")); return "record"; },
  "a folder called as a file is": async (at) => { await at.put(EPISODE, "pins.old/p.json", JSON.stringify({ hash: sha("approved") })); await linked(at, path.join(at.dirOf(EPISODE), "pins.old"), path.join(at.root, "store/pins")); return "record"; },
  "a folder, to one called as one of the engine's": async (at) => { await at.put(EPISODE, "pins/p.json", JSON.stringify({ hash: sha("approved") })); await linked(at, path.join(at.dirOf(EPISODE), "pins"), path.join(at.root, "store/.cache")); return "record"; },
  "its media, to another disk": async (at, disk) => { await at.put(EPISODE, "assets/video/a.mp4.source.json", JSON.stringify({ file: { hash: `sha256:${sha("approved")}` } })); await linked(at, path.join(at.dirOf(EPISODE), "assets"), path.join(disk, "assets")); return "record"; },
  "a JSON of it, to another disk": async (at, disk) => { await at.put(EPISODE, "r.json", JSON.stringify({ hash: sha("approved") })); await linked(at, path.join(at.dirOf(EPISODE), "r.json"), path.join(disk, "r.json")); return "record"; },
  "its channel's folder": async (at) => { await approve(at, "approved"); await linked(at, path.join(at.root, "lessons"), path.join(at.root, "really")); return "approval"; },
};
for (const [what, link] of Object.entries(LINKED)) {
  test(`a link at ${what}: the version its record names stays`, async (t) => {
    const at = await library(t);
    await at.write(EPISODE, "a.md", "approved", "2", "3");
    const reason = await link(at, await elsewhere(t));
    const freed = await at.free(EPISODE);
    held("SpaceFreed", freed);
    assert.deepEqual([freed.keptVersions.count, why(freed)], [0, { last: 1, [reason]: 1 }]);
    assert.deepEqual(await at.kept(EPISODE, "a.md"), ["2", "approved"]);
  });
}

for (const [what, make] of Object.entries({
  "a link to the whole disk": async (at) => { await symlink("/", path.join(at.dirOf(EPISODE), "assets")); return "lessons/series/physics/episodes/tides/assets"; },
  "a link to a folder the library is in": async (at) => { await symlink(path.dirname(await fsp.realpath(at.root)), path.join(at.dirOf(EPISODE), "assets")); return "lessons/series/physics/episodes/tides/assets"; },
  "media on a disk that is not there": async (at, disk) => { await symlink(path.join(disk, "gone"), path.join(at.dirOf(EPISODE), "assets")); return "lessons/series/physics/episodes/tides/assets"; },
  "a link to nothing, called as a clip is": async (at, disk) => { await symlink(path.join(disk, "gone.mov"), path.join(at.dirOf(EPISODE), "take.mov")); return "lessons/series/physics/episodes/tides/take.mov"; },
  "a release whose path climbs out of its character": async (at) => { await at.put(EPISODE, "character.yaml", "forms: [{ releases: [{ path: ../../../../../../../../../../usr/share }] }]"); return "lessons/series/physics/episodes/tides/character.yaml"; },
  "a release whose path is a whole one": async (at) => { await at.put(EPISODE, "character.yaml", "forms: [{ releases: [{ path: /usr/share }] }]"); return "lessons/series/physics/episodes/tides/character.yaml"; },
  "an episode's folder on a disk that is not there": async (at, disk) => { await symlink(path.join(disk, "gone"), path.join(at.root, "lessons/series/physics/episodes/moons")); return "lessons/series/physics/episodes/moons"; },
  "a character's manifest that does not parse": async (at) => { await at.put(EPISODE, "character.yaml", "forms: [}"); return "lessons/series/physics/episodes/tides/character.yaml"; },
})) {
  test(`${what} stops the drop, and the plan, with nothing gone, and is named`, async (t) => {
    const at = await library(t);
    await at.write(EPISODE, "a.md", "1", "2", "3");
    const record = await make(at, await elsewhere(t));
    await assert.rejects(at.plan(EPISODE), { code: "RECORD_UNREADABLE", record });
    await assert.rejects(at.free(EPISODE), { code: "RECORD_UNREADABLE", record });
    assert.equal((await at.kept(EPISODE, "a.md")).length, 2);
  });
}

test("a link to a medium, in the library or out of it, is no record and stops nothing; nor does a loop", async (t) => {
  const at = await library(t);
  const disk = await elsewhere(t);
  await at.write(EPISODE, "a.md", "1", "2", "3");
  await writeFile(path.join(disk, "take.mp4"), "x");
  await symlink(path.join(disk, "take.mp4"), path.join(at.dirOf(EPISODE), "take.mp4"));
  await symlink(path.join(at.root, "lessons"), path.join(at.dirOf(EPISODE), "round"));
  assert.equal((await at.free(EPISODE)).keptVersions.count, 1);
});

test("a film's space has its shots and scenes that are links, as its lists do, and one reached twice once", async (t) => {
  const at = await library(t);
  await at.write(SHOT, "a.md", "1", "2", "3");
  await linked(at, at.dirOf(SHOT), path.join(at.root, "store/close"));
  await symlink(at.dirOf(SHOT), path.join(at.dirOf(SCENE), "shots/030-again"));
  assert.deepEqual([(await unitSpace(at.root, SHOT)).keptVersions.count, (await unitSpace(at.root, SCENE)).keptVersions.count, (await unitSpace(at.root, FILM)).keptVersions.count], [2, 2, 2]);
  await linked(at, at.dirOf(SCENE), path.join(at.root, "store/shore"));
  assert.equal((await unitSpace(at.root, FILM)).keptVersions.count, 2);
  assert.equal((await at.free(FILM)).keptVersions.count, 1);
});

const RELEASE = {
  flow: 'forms: [{ id: doll, releases: [{ id: "1", path: forms/doll/1 }] }]\n',
  JSON: JSON.stringify({ forms: [{ id: "doll", releases: [{ id: "1", path: "forms/doll/1" }] }] }),
  block: "forms:\n  - id: doll\n    releases:\n      - path: 'forms/doll/1'\n        id: '1'\n",
};
for (const [style, text] of Object.entries(RELEASE)) {
  test(`a release said in ${style} style holds its files, those a link in it leads to too`, async (t) => {
    const at = await library(t);
    const ada = "characters/ada/forms/doll";
    for (const file of [`${ada}/1/ada.glb`, "shared/skin.png", "shared/all/hair.png", `${ada}/draft/ada.glb`]) await at.write(FILM, file, "released", "2", "3");
    await symlink(path.join(at.dirOf(FILM), "shared/skin.png"), path.join(at.dirOf(FILM), ada, "1/skin.png"));
    await symlink(path.join(at.dirOf(FILM), "shared/all"), path.join(at.dirOf(FILM), ada, "1/all"));
    await at.put(FILM, "characters/ada/character.yaml", text);
    const freed = await at.free(FILM);
    assert.deepEqual([freed.keptVersions.files.map((file) => file.path), why(freed).release], [[`${ada}/draft/ada.glb`], 3]);
  });
}

test("a lock lost between two versions stops the drop there: what is another's to change is left", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "a.md", "1", "22", "333", "4444");
  const real = fsp.rename;
  let dropped = 0;
  fsp.rename = async (from, to) => {
    await real(from, to);
    if (!String(to).endsWith(".meta.json") || (dropped += 1) !== 1) return;
    // Another takes the lock, as when this process was frozen past its lease.
    const locks = path.join(at.root, ".locks");
    for (const name of await readdir(locks)) if (name.endsWith(".lock")) await rm(path.join(locks, name));
  };
  syncBuiltinESMExports();
  let freed;
  try { freed = await at.free(EPISODE); } finally { fsp.rename = real; syncBuiltinESMExports(); }
  assert.deepEqual([freed.keptVersions.count, freed.skipped.map((one) => one.why)], [1, ["busy"]]);
  assert.equal((await at.kept(EPISODE, "a.md")).length, 2);
});

test("what goes is chosen under the lock, not before it: a content put back meanwhile is what the file holds, and stays", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "a.md", "1", "22", "333");
  const real = fsp.writeFile;
  let once = true;
  fsp.writeFile = async (file, ...rest) => {
    if (once && String(file).endsWith(".lock")) { once = false; await real(path.join(at.dirOf(EPISODE), "a.md"), "1"); }
    return real(file, ...rest);
  };
  syncBuiltinESMExports();
  let freed;
  try { freed = await at.free(EPISODE); } finally { fsp.writeFile = real; syncBuiltinESMExports(); }
  assert.equal(once, false);
  assert.deepEqual([freed.keptVersions.count, why(freed)], [0, { last: 1, held: 1 }]);
  assert.deepEqual(await at.kept(EPISODE, "a.md"), ["1", "22"]);
});

test("a file that is not the engine's, in any of its folders, is no version, no preview and no part of the index: left, and named", async (t) => {
  const at = await library(t);
  await at.write(SHOT, "a.md", "1", "2", "3");
  const mine = [[SHOT, ".revisions/a.md/notes-of-mine.txt"], [SHOT, ".revisions/a.md/mine.meta.json"], [SHOT, ".revisions/loose.txt"], [SHOT, ".cache/previews/poster.jpg"], [FILM, ".cache/media-index/notes.md"], [FILM, ".cache/media-index/stills/mine.jpg"]];
  for (const [unit, name] of mine) await at.put(unit, name, "mine");
  const strays = [
    ...["a.md/mine.meta.json", "a.md/notes-of-mine.txt", "loose.txt"].map((name) => ({ what: "keptVersions", of: "tide/010-shore/020-close", path: `.revisions/${name}` })),
    { what: "previews", of: "tide/010-shore/020-close", path: ".cache/previews/poster.jpg" },
    ...["notes.md", "stills/mine.jpg"].map((name) => ({ what: "mediaIndex", of: "tide", path: `.cache/media-index/${name}` })),
  ];
  const space = await unitSpace(at.root, FILM);
  held("UnitSpace", space);
  assert.deepEqual([space.keptVersions.count, space.previews.files, space.mediaIndex.files, space.strays], [2, 0, 0, strays]);
  const all = { previews: true, mediaIndex: true };
  assert.deepEqual((await at.plan(FILM, all)).strays, strays);
  const freed = await at.free(FILM, all, { removeMediaIndex: async () => undefined });
  held("SpaceFreed", freed);
  assert.deepEqual([freed.keptVersions.count, freed.strays], [1, strays]);
  for (const [unit, name] of mine) assert.equal(await readFile(path.join(at.dirOf(unit), name), "utf-8"), "mine");
});

/** Numbers that are the same each time for a seed (mulberry32). */
function dice(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return { below: (n) => Math.floor(next() * n), odds: (p) => next() < p, of: (all) => all[Math.floor(next() * all.length)] };
}

for (let seed = 1; seed <= 12; seed++) {
  test(`a random film with links and strays (${seed}): the plan is the drop to the byte, and no version goes that a record anywhere in reach names`, async (t) => {
    const at = await library(t);
    const disk = await elsewhere(t);
    const { below, odds, of } = dice(seed);
    const film = at.dirOf(FILM);
    const units = [{ dir: film, level: 0 }];
    for (let s = 0; s < 1 + below(3); s++) {
      const scene = path.join(film, `scenes/s${s}`);
      units.push({ dir: scene, level: 1 });
      for (let k = 0; k < below(3); k++) units.push({ dir: path.join(scene, `shots/k${k}`), level: 2 });
    }
    const put = async (file, text) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };
    const named = new Set();
    let made = 0;
    for (const { dir } of units) {
      await mkdir(dir, { recursive: true });
      for (let f = 0; f < 1 + below(3); f++) {
        const texts = Array.from({ length: 2 + below(4) }, () => `text ${made += 1} ${"x".repeat(below(40))}`);
        const name = of(["a.md", "deep/b.md", "c.png"]);
        const result = [];
        for (const content of texts) result.push(await writeFiles({ root: at.root, levelDir: await fsp.realpath(dir), unit: null, origin: "human" }, [{ path: name, content: Buffer.from(content) }]));
        assert.ok(result.every(({ outcome }) => outcome === "written"));
        if (odds(0.6)) {
          const text = of(texts.slice(0, -1));
          named.add(text);
          await (of([
            () => put(path.join(dir, `artifacts/r${made}.json`), JSON.stringify({ hash: `sha256:${sha(text)}` })),
            () => put(path.join(of(units).dir, `notes/r${made}.yaml`), `hash: ${sha(text)}\n`),
            () => appendJournalEvent(dir, { type: "approval-granted", actor: "human", episode: FILM, data: { stageId: `s${made}`, binding: { inputs: [], outputs: [{ path: name, sha256: sha(text) }] } } }),
          ])());
        }
      }
      if (odds(0.5)) await put(path.join(dir, `.cache/previews/frame-00000${below(9)}-r1.jpg`), "x".repeat(below(30)));
      if (odds(0.4)) await put(path.join(dir, of([".cache/previews/mine.jpg", ".revisions/a.md/mine.txt", ".cache/previews/sub/mine.jpg"])), "mine");
    }
    for (const name of ["index.json", "rows.1.jsonl", "vectors.1.f32", `stills/${sha("s")}.jpg`]) if (odds(0.8)) await put(path.join(film, ".cache/media-index", name), "x".repeat(below(50)));
    if (odds(0.6)) await put(path.join(film, ".cache/media-index", of(["mine.md", "stills/mine.jpg", "sub/index.json"])), "mine");
    // Deepest first, so that what is moved has its own links already.
    for (const [i, { dir, level }] of [...units.entries()].reverse()) {
      for (const inner of ["artifacts", "journal", "notes"]) if (odds(0.3) && (await stat(path.join(dir, inner)).catch(() => null))) await linked(at, path.join(dir, inner), path.join(of([disk, at.root]), `store/${i}-${inner}${of(["", ".png"])}`));
      if (level > 0 && odds(0.4)) await linked(at, dir, path.join(of([disk, path.join(at.root, "store")]), `unit-${i}${of(["", ".v2", ".old"])}`));
    }
    const request = { previews: true, mediaIndex: true };
    const planned = await at.plan(FILM, request);
    // As the index's package does: its own files at the top of its folder, and no other.
    const removeMediaIndex = async (dir) => { for (const name of await readdir(dir).catch(() => [])) if (/^(index\.json|rows\.1\.jsonl|vectors\.1\.f32)$/.test(name)) await rm(path.join(dir, name)); };
    const space = await unitSpace(at.root, FILM);
    const disks = await everything(disk);
    const freed = await at.free(FILM, request, { removeMediaIndex });
    held("SpaceFreed", planned);
    held("SpaceFreed", freed);
    const { dryRun: _d, ...would } = planned;
    const { dryRun: _r, run: _run, stopped: _s, journaled: _j, ...did } = freed;
    assert.deepEqual(did, would);
    const after = await unitSpace(at.root, FILM);
    assert.equal(space.bytes - after.bytes, freed.bytes);
    if (freed.skipped.length === 0) assert.equal(after.previews.files, 0);
    assert.deepEqual([after.mediaIndex.files, after.strays], [0, space.strays]);
    // What is on another disk is left as it is, but for the run's line where the film's own journal is there.
    const out = await everything(disk);
    assert.deepEqual(Object.keys(out).sort(), Object.keys(disks).sort());
    for (const [file, text] of Object.entries(disks)) assert.equal(file.endsWith("events.jsonl") ? out[file].slice(0, text.length) : out[file], text, file);
    // Every version that went, by its bytes' hash: none is one a record names.
    const left = new Set();
    for (const top of [at.root, disk]) for (const [file, text] of Object.entries(await everything(top))) if (/__[0-9a-f]{16}$/.test(file)) left.add(text);
    for (const text of named) assert.ok(left.has(text), `${text} is named by a record, and went`);
  });
}

test("a folder of a release that cannot be read stops the drop: what its links lead to is not known", async (t) => {
  const at = await library(t);
  await at.write(FILM, "shared/skin.png", "released", "2", "3");
  await at.put(FILM, "characters/ada/character.yaml", RELEASE.JSON);
  const folder = path.join(at.dirOf(FILM), "characters/ada/forms/doll/1/skins");
  await mkdir(folder, { recursive: true });
  await symlink(path.join(at.dirOf(FILM), "shared/skin.png"), path.join(folder, "skin.png"));
  const real = fsp.readdir;
  let reads = 0;
  // Readable as links are looked for, and not when the release is.
  fsp.readdir = async (dir, ...rest) => {
    if (String(dir).endsWith("doll/1/skins") && (reads += 1) === 1) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return real(dir, ...rest);
  };
  syncBuiltinESMExports();
  try { await assert.rejects(at.free(FILM), { code: "RECORD_UNREADABLE", record: "tide/characters/ada/character.yaml" }); } finally { fsp.readdir = real; syncBuiltinESMExports(); }
  assert.equal((await at.kept(FILM, "shared/skin.png")).length, 2);
});

test("a character whose manifest is a link has its releases in its own folder, as its readers have them", async (t) => {
  const at = await library(t);
  await at.write(FILM, "characters/ada/forms/doll/1/ada.glb", "released", "2", "3");
  await at.put(FILM, "characters/ada/character.yaml", RELEASE.block);
  await linked(at, path.join(at.dirOf(FILM), "characters/ada/character.yaml"), path.join(at.root, "store/ada.yaml"));
  assert.deepEqual(why(await at.free(FILM)), { last: 1, release: 1 });
  assert.deepEqual(await at.kept(FILM, "characters/ada/forms/doll/1/ada.glb"), ["2", "released"]);
});

test("a folder outside the library is read up to so many folders and records, its loops once; other files cost nothing; past that the run stops and names the link", async (t) => {
  const at = await library(t);
  const disk = await elsewhere(t);
  for (let i = 0; i < 20; i++) {
    await mkdir(path.join(disk, `d${i}`));
    await writeFile(path.join(disk, `d${i}/r.json`), JSON.stringify(sha(`${i}`)));
    for (let f = 0; f < 5; f++) await writeFile(path.join(disk, `d${i}/${f}.mp4`), "x");
  }
  await symlink(disk, path.join(disk, "d0/round"));
  await symlink(disk, path.join(at.dirOf(SHOT), "assets"));
  const { keptPointers } = await import("../src/kept-pointers.mjs");
  const why = await keptPointers(at.root, ["tide"], { parseYaml, most: 41 });
  assert.equal(why(sha("19").slice(0, 16), path.join(at.dirOf(SHOT), "a.md")), "record");
  await assert.rejects(keptPointers(at.root, ["tide"], { parseYaml, most: 40 }), { code: "RECORD_UNREADABLE", record: "tide/scenes/010-shore/shots/020-close/assets", message: /more than 40 folders and records/ });
});

test("nothing is written or dropped through a link that is no unit's folder, whatever is behind it", async (t) => {
  const at = await library(t);
  const disk = await elsewhere(t);
  await at.write(SHOT, "a.md", "1", "2", "3");
  // What the engine's own folders look like, on another disk, reached from every kind of place.
  await fsp.cp(path.join(at.dirOf(SHOT), ".revisions"), path.join(disk, "media/.revisions"), { recursive: true });
  await mkdir(path.join(disk, "media/.cache/previews"), { recursive: true });
  await writeFile(path.join(disk, "media/.cache/previews/frame-000001-r1.jpg"), "x");
  await writeFile(path.join(disk, "media/a.md"), "theirs");
  for (const unit of [FILM, SCENE, SHOT]) await symlink(path.join(disk, "media"), path.join(at.dirOf(unit), "assets"));
  await symlink(path.join(disk, "media"), path.join(at.root, "tide/media.v2"));
  const before = await everything(disk);
  const freed = await at.free(FILM, { previews: true });
  assert.deepEqual([freed.keptVersions.files.map((file) => file.path), freed.previews.files], [["a.md"], 0]);
  assert.deepEqual(await everything(disk), before);
});

test("an episode whose folder is a link called as a file is: the version its approval names stays", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "a.md", "approved", "2", "3");
  await approve(at, "approved");
  await mkdir(path.join(at.root, "store"));
  await fsp.rename(at.dirOf(EPISODE), path.join(at.root, "store/tides"));
  await symlink(path.join(at.root, "store/tides"), path.join(path.dirname(at.dirOf(EPISODE)), "tides.v2"));
  assert.deepEqual(why(await at.free({ ...EPISODE, episode: "tides.v2" })), { last: 1, approval: 1 });
});

// ── A unit that is another channel's, or no library's ───────────────────────

const ALIAS = { channel: "two", series: "s", episode: "e" };
/** `two/s/e` is a link to the episode of `lessons`. */
async function aliased(at) {
  const from = path.join(at.root, "two/series/s/episodes/e");
  await mkdir(path.dirname(from), { recursive: true });
  await symlink(at.dirOf(EPISODE), from);
}
const pin = async (dir, text) => { await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, "pin.json"), JSON.stringify({ hash: `sha256:${sha(text)}` })); };

for (const [asked, unit] of [["by its own name", EPISODE], ["by the name of a link in another channel", ALIAS]]) {
  test(`an episode another channel has a link to, freed ${asked}: what a record of either names stays, and the line is in its journal`, async (t) => {
    const at = await library(t);
    await at.write(EPISODE, "a.md", "ours", "theirs", "third", "nobody's", "last", "now");
    await aliased(at);
    await pin(path.join(at.root, "lessons/series/physics"), "ours");
    await pin(path.join(at.root, "two/series/s"), "theirs");
    // And one that comes to it by a folder of the second's.
    await mkdir(path.join(at.root, "three"), { recursive: true });
    await symlink(path.join(at.root, "two/series"), path.join(at.root, "three/seen"));
    await pin(path.join(at.root, "three"), "third");
    // One that has nothing to do with it is not asked: a link to nothing there stops nothing.
    await mkdir(path.join(at.root, "four"), { recursive: true });
    await symlink(path.join(at.root, "gone"), path.join(at.root, "four/gone"));
    const planned = await at.plan(unit);
    const freed = await at.free(unit);
    held("SpaceFreed", planned);
    held("SpaceFreed", freed);
    assert.deepEqual([freed.keptVersions.count, why(freed)], [1, { last: 1, record: 3 }]);
    assert.deepEqual(planned.keptVersions, freed.keptVersions);
    assert.equal(freed.keptVersions.files[0].folder, unit === ALIAS ? "lessons/series/physics/episodes/tides" : undefined);
    assert.deepEqual(await at.kept(EPISODE, "a.md"), ["last", "ours", "theirs", "third"].sort());
    assert.equal((await at.lines(EPISODE)).length, 1);
  });
}

test("two runs that reach one episode by two names are not at work at once, and neither waits for the other", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "a.md", "1", "2", "3");
  await aliased(at);
  await at.put(EPISODE, "../../../../.cache/media-index/index.json", "x");
  let going, letGo;
  const reached = new Promise((resolve) => { going = resolve; });
  const first = at.free(EPISODE, { mediaIndex: true }, { removeMediaIndex: () => { going(); return new Promise((resolve) => { letGo = resolve; }); } });
  await reached;
  await assert.rejects(at.free(ALIAS), { code: "FILE_BUSY" });
  letGo();
  await first;
  // Many at once, by both names: each ends, freed or refused.
  await at.write(EPISODE, "a.md", "4", "5", "6");
  const ended = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => at.free(i % 2 ? EPISODE : ALIAS)));
  assert.ok(ended.some(({ status }) => status === "fulfilled"));
  for (const { reason } of ended) if (reason) assert.equal(reason.code, "FILE_BUSY");
});

for (const [what, link] of Object.entries({
  "an episode on another disk": async (at, disk) => linked(at, at.dirOf(EPISODE), path.join(disk, "tides")),
  "an episode of another library": async (at, disk) => linked(at, at.dirOf(EPISODE), path.join(disk, "lessons/series/physics/episodes/tides")),
  "an episode whose channel is on another disk": async (at, disk) => linked(at, path.join(at.root, "lessons"), path.join(disk, "lessons")),
})) {
  test(`${what} is measured, and is refused to be freed or planned, by name: its locks are not this library's, nor all its records`, async (t) => {
    const at = await library(t);
    const disk = await elsewhere(t);
    await at.write(EPISODE, "a.md", "1", "2", "3");
    await link(at, disk);
    const before = await everything(disk);
    const space = await unitSpace(at.root, EPISODE);
    held("UnitSpace", space);
    assert.deepEqual([space.keptVersions.count, space.keptVersions.files[0].folder], [2, null]);
    for (const ask of [at.plan, at.free]) await assert.rejects(ask(EPISODE), { code: "UNIT_ELSEWHERE", unit: "lessons/physics/tides" });
    assert.deepEqual(await everything(disk), before);
  });
}

test("a film's shot on another disk is left, and said; the rest of the film is freed", async (t) => {
  const at = await library(t);
  await at.write(SHOT, "a.md", "1", "2", "3");
  await at.write(FILM, "b.md", "1", "2", "3");
  await linked(at, at.dirOf(SHOT), path.join(await elsewhere(t), "close"));
  const skipped = [{ what: "unit", unit: "tide/010-shore/020-close", why: "elsewhere" }];
  const planned = await at.plan(FILM);
  held("SpaceFreed", planned);
  assert.deepEqual(planned.skipped, skipped);
  const freed = await at.free(FILM);
  held("SpaceFreed", freed);
  assert.deepEqual([freed.skipped, freed.keptVersions.files.map((file) => file.path)], [skipped, ["b.md"]]);
  assert.equal((await at.kept(SHOT, "a.md")).length, 2);
});

test("every link to what is not there is named, not the first alone", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "a.md", "1", "2", "3");
  const records = [];
  for (const name of ["assets", "notes", "z.json"]) {
    await symlink(path.join(at.root, "gone", name), path.join(at.dirOf(EPISODE), name));
    records.push(`lessons/series/physics/episodes/tides/${name}`);
  }
  await assert.rejects(at.free(EPISODE), (error) => {
    assert.deepEqual([error.code, [...error.records].sort()], ["RECORD_UNREADABLE", records]);
    for (const record of records) assert.ok(error.message.includes(record));
    return true;
  });
});

test("one record outside the library is read up to so many bytes, by a folder's link or its own; in the library, whole", async (t) => {
  const at = await library(t);
  const disk = await elsewhere(t);
  const { keptPointers } = await import("../src/kept-pointers.mjs");
  const text = JSON.stringify({ pad: "x".repeat(1000), hash: sha("far") });
  await at.put(EPISODE, "near.json", text);
  await writeFile(path.join(disk, "far.json"), text);
  const read = () => keptPointers(at.root, ["lessons"], { parseYaml, mostBytes: 1000 });
  await read();
  for (const [name, to, record] of [["assets", disk, "assets/far.json"], ["far.json", path.join(disk, "far.json"), "far.json"]]) {
    await symlink(to, path.join(at.dirOf(EPISODE), name));
    await assert.rejects(read(), { code: "RECORD_UNREADABLE", record: `lessons/series/physics/episodes/tides/${record}`, message: /more than 1000 bytes/ });
    await rm(path.join(at.dirOf(EPISODE), name));
  }
});

const HISTORIES = ["references/harbour.reference.json", "research/sources/almanac.json"];
for (const [name, unit] of [["an episode", EPISODE], ["a film", FILM], ["a scene", SCENE], ["a shot", SHOT]]) {
  test(`${name}'s records whose history another guarantee reads are never dropped, and the plan says why`, async (t) => {
    const at = await library(t);
    const versions = Array.from({ length: 12 }, (_, i) => `version ${i}`);
    // The same names elsewhere are any file's.
    const others = ["assets/movie.reference.json", "notes/references/harbour.reference.json", "references/old/harbour.reference.json", "references/harbour.json", "notes/research/sources/almanac.json", "research/sources/old/almanac.json", "research/almanac.json"];
    for (const file of [...HISTORIES, ...others]) await at.write(unit, file, ...versions);
    // Gone, its history is read all the same.
    await deleteFile(at.history(unit), { path: HISTORIES[0] });
    const space = await unitSpace(at.root, unit);
    held("UnitSpace", space);
    assert.deepEqual(space.keptVersions.files.filter((file) => file.why).map((file) => [file.path, file.why]).sort(), HISTORIES.map((file) => [file, "history"]));
    for (const ask of [at.plan, at.free]) {
      const answer = await ask(unit, FREE_SPACE_DEFAULTS);
      held("SpaceFreed", answer);
      assert.deepEqual(answer.keptVersions.files.map(({ path: file, count }) => [file, count]).sort(), others.map((file) => [file, 6]).sort());
      assert.deepEqual(why(answer), { last: 45, history: 13 });
    }
    assert.deepEqual([(await at.kept(unit, HISTORIES[0])).length, (await at.kept(unit, HISTORIES[1])).length], [12, 11]);
  });
}

test("a research source's record stays whichever folder research/ or research/sources/ is a link to", async (t) => {
  const at = await library(t);
  for (const [link, to, file] of [["research/sources", "shared", "shared/a.json"], ["research", "about", "about/sources/a.json"]]) {
    await rm(path.join(at.dirOf(FILM), "research"), { recursive: true, force: true });
    await at.write(FILM, file, "1", "2", "3");
    await mkdir(path.dirname(path.join(at.dirOf(FILM), link)), { recursive: true });
    await symlink(path.join(at.dirOf(FILM), to), path.join(at.dirOf(FILM), link));
    const freed = await at.free(FILM);
    assert.deepEqual([freed.keptVersions.files.filter((one) => one.path === file), why(freed).history], [[], 1], link);
    await rm(path.join(at.dirOf(FILM), ".revisions"), { recursive: true });
  }
});

/**
 * List every folder under `root` as the looking does, `AT_ONCE` at a time and
 * by the call that answers to a callback, and do nothing else: the least such a walk can cost here.
 */
const bareListing = (root) => new Promise((resolve, reject) => {
  const left = [root];
  let busy = 0;
  const next = () => {
    if (left.length === 0 && busy === 0) return resolve();
    while (busy < AT_ONCE && left.length > 0) {
      const at = left.pop();
      busy += 1;
      list(at, { withFileTypes: true }, (error, entries) => {
        if (error) return reject(error);
        busy -= 1;
        for (const entry of entries) if (entry.isDirectory()) left.push(path.join(at, entry.name));
        next();
      });
    }
  };
  next();
});

test("looking the library through for links costs little more than listing its folders, and holds nobody for long", async (t) => {
  const at = await library(t);
  for (let c = 0; c < 10; c++) for (let e = 0; e < 60; e++) for (const dir of ["assets/images", "artifacts", "journal"]) await mkdir(path.join(at.root, `c${c}/series/s/episodes/e${e}/${dir}`), { recursive: true });
  const { projectsAbout } = await import("../src/kept-pointers.mjs");
  const looking = [], listing = [];
  const timed = async (took, work) => { const from = performance.now(); await work(); took.push(performance.now() - from); };
  const middle = (took) => took.toSorted((a, b) => a - b)[Math.floor(took.length / 2)];
  // Warm, then in turns: what changes on the machine meanwhile changes both.
  await projectsAbout(at.root, ["tide"]);
  await bareListing(at.root);
  for (let i = 0; i < 15; i++) {
    await timed(listing, () => bareListing(at.root));
    await timed(looking, () => projectsAbout(at.root, ["tide"]));
  }
  const times = middle(looking) / middle(listing);
  // One walk was 1.24 times at most, quiet or loaded, and the same walk done twice 2.00 at least.
  assert.ok(times < 1.7, `looking takes ${times} times what listing the same folders does`);
  let turns = 0;
  const beside = setInterval(() => { turns += 1; }, 1);
  await projectsAbout(at.root, ["tide"]);
  clearInterval(beside);
  assert.ok(turns >= 1, "nothing else had a turn while it looked");
});

test("a link of another channel that leaves the library and comes back in stops the drop, and is named; one that does not come back stops nothing", async (t) => {
  for (const [what, make] of Object.entries({
    "by a folder on another disk": async (at, disk) => { await symlink(path.join(at.root, "lessons/series"), path.join(disk, "deep")); return disk; },
    "by two": async (at, disk) => { await mkdir(path.join(disk, "a/b"), { recursive: true }); await mkdir(path.join(disk, "c")); await symlink(path.join(disk, "c"), path.join(disk, "a/b/on")); await symlink(at.dirOf(EPISODE), path.join(disk, "c/back")); return path.join(disk, "a"); },
    "to the library itself": async (at, disk) => { await symlink(at.root, path.join(disk, "all")); return disk; },
    "to a folder the library is in": async (at) => path.dirname(await fsp.realpath(at.root)),
  })) {
    const at = await library(t);
    await at.write(EPISODE, "a.md", "1", "2", "3");
    await mkdir(path.join(at.root, "three/notes"), { recursive: true });
    const out = await elsewhere(t);
    await symlink(out, path.join(at.root, "three/media"));
    assert.equal((await at.plan(EPISODE)).keptVersions.count, 1, what);
    await symlink(await make(at, await elsewhere(t)), path.join(at.root, "three/notes/seen"));
    await pin(path.join(at.root, "three"), "1");
    for (const ask of [at.plan, at.free]) {
      await assert.rejects(ask(EPISODE), (error) => {
        assert.deepEqual([error.code, error.unit], ["UNIT_ELSEWHERE", "lessons/physics/tides"], what);
        assert.match(error.message, /three\/notes\/seen/);
        return true;
      });
    }
    assert.equal((await at.kept(EPISODE, "a.md")).length, 2, what);
  }
});

test("a link of another channel to the library itself has its records read", async (t) => {
  const at = await library(t);
  await at.write(EPISODE, "a.md", "1", "2", "3");
  await pin(path.join(at.root, "three"), "1");
  await symlink(at.root, path.join(at.root, "three/all"));
  assert.deepEqual(why(await at.free(EPISODE)), { last: 1, record: 1 });
});

test("the media index of a channel out of the library is left, and said, though its episode is a link back in and is freed", async (t) => {
  const at = await library(t);
  const disk = await elsewhere(t);
  await at.write(EPISODE, "a.md", "1", "2", "3");
  await mkdir(path.join(disk, "two/series/s/episodes"), { recursive: true });
  await symlink(at.dirOf(EPISODE), path.join(disk, "two/series/s/episodes/e"));
  await mkdir(path.join(disk, "two/.cache/media-index/stills"), { recursive: true });
  for (const name of ["index.json", `stills/${sha("s")}.jpg`]) await writeFile(path.join(disk, "two/.cache/media-index", name), "x");
  await symlink(path.join(disk, "two"), path.join(at.root, "two"));
  const before = await everything(path.join(disk, "two/.cache"));
  const skipped = [{ what: "mediaIndex", why: "elsewhere" }];
  const planned = await at.plan(ALIAS, { mediaIndex: true });
  held("SpaceFreed", planned);
  const freed = await at.free(ALIAS, { mediaIndex: true }, { removeMediaIndex: (dir) => rm(dir, { recursive: true }) });
  held("SpaceFreed", freed);
  for (const answer of [planned, freed]) assert.deepEqual([answer.keptVersions.count, answer.mediaIndex.files, answer.skipped], [1, 0, skipped]);
  assert.deepEqual(await everything(path.join(disk, "two/.cache")), before);
});

test("the looking leaves no folder out: a link is found in every kind of place of a channel and of a film, and in no folder of the engine's", async (t) => {
  const at = await library(t);
  const { projectsAbout } = await import("../src/kept-pointers.mjs");
  const inUnit = ["", "assets", "assets/images", "assets/video/a/b/c/d", "artifacts", "artifacts/narration", "attempts/script/1", "journal", "output", "reviews/references/r1", "source/pins", "references", "research/sources", ".snapshots", ".style-history/one", "folder.with.dots", "9"];
  const places = {
    c: ["", "sources/harbour", "characters/ada/forms/doll/1", "templates/t/references", "series", "series/s", "series/s/templates", "series/s/episodes", "series/node_modules/episodes/e", ...inUnit.map((name) => `series/s/episodes/e/${name}`)],
    f: ["", "locations/shore/sets/one", "footage", "style/params", "scenes", "scenes/010", "scenes/010/shots", ...inUnit.map((name) => `scenes/010/${name}`), ...inUnit.map((name) => `scenes/010/shots/020/${name}`)],
  };
  await mkdir(path.join(at.root, "f"));
  await writeFile(path.join(at.root, "f/film.yaml"), "title: F\n");
  // Every folder there at once, so that one that hides another is seen; and one link at a time.
  for (const [project, names] of Object.entries(places)) for (const name of names) await mkdir(path.join(at.root, project, name), { recursive: true });
  const missed = [];
  for (const [project, names] of Object.entries(places)) {
    for (const name of names) {
      const link = path.join(at.root, project, name, "zz-link");
      await symlink(path.join(at.root, "tide/film.yaml"), link);
      if (!(await projectsAbout(at.root, ["tide"])).includes(project)) missed.push(`${project}/${name}`);
      await rm(link);
    }
  }
  assert.deepEqual(missed, []);
  assert.deepEqual(await projectsAbout(at.root, ["tide"]), ["tide"]);
  // What is the engine's, or a tool's store, holds no record that is read.
  for (const name of [".revisions/x", ".cache/turns", ".making/x", ".cut", ".locks", ".git/x", "node_modules/x"]) {
    await mkdir(path.join(at.root, "c", name), { recursive: true });
    await symlink(path.join(at.root, "tide"), path.join(at.root, "c", name, "zz-link"));
  }
  assert.deepEqual(await projectsAbout(at.root, ["tide"]), ["tide"]);
});

/** The plan of a process of its own, which can have a slow disk or be another user. */
const planBeside = (root, { env = {}, preload, user = "" } = {}) => new Promise((resolve, reject) => {
  const script = (name) => fileURLToPath(new URL(`../scripts/lib/${name}`, import.meta.url));
  execFile(process.execPath, [...(preload ? ["--import", script(preload)] : []), script("plan-beside.mjs"), root, user], { env: { ...process.env, ...env } }, (error, stdout, stderr) => (error ? reject(new Error(stderr, { cause: error })) : resolve(JSON.parse(stdout))));
});

for (const [what, make] of Object.entries({
  "a folder of another channel": async (at) => { await mkdir(path.join(at.root, "three/slow-one"), { recursive: true }); },
  "another channel's own folder, on another disk": async (at, disk) => { await mkdir(path.join(disk, "slow-one")); await symlink(path.join(disk, "slow-one"), path.join(at.root, "three")); },
  "a folder out of the library another channel has a link to": async (at, disk) => { await mkdir(path.join(disk, "slow-one")); await mkdir(path.join(at.root, "three")); await symlink(disk, path.join(at.root, "three/media")); },
})) {
  test(`${what} that takes seconds to be listed does not hold the thread that plans`, async (t) => {
    const at = await library(t);
    await at.write(EPISODE, "a.md", "1", "2", "3");
    await make(at, await fsp.realpath(await elsewhere(t)));
    const rest = await planBeside(at.root, { preload: "slow-listing.mjs", env: { SLOW_FOLDER: "slow-one", SLOW_MS: "0" } });
    const slow = await planBeside(at.root, { preload: "slow-listing.mjs", env: { SLOW_FOLDER: "slow-one", SLOW_MS: "3000" } });
    assert.deepEqual([rest.count, slow.count], [1, 1]);
    assert.ok(slow.took > 2_900, "the listing was not slow");
    assert.ok(slow.held < 10 * rest.held, `held ${slow.held} ms, ${rest.held} at rest`);
  });
}

test("a disk of footage another channel has a link to stops nothing, however many files it holds; one of more folders than are walked is said so, and never that it leads back", async (t) => {
  const at = await library(t);
  const disk = await elsewhere(t);
  await at.write(EPISODE, "a.md", "1", "2", "3");
  for (let d = 0; d < 6; d++) {
    await mkdir(path.join(disk, `day-${d}`));
    for (let f = 0; f < 60; f++) await writeFile(path.join(disk, `day-${d}/${f}.mp4`), "");
  }
  await mkdir(path.join(at.root, "three"));
  await symlink(disk, path.join(at.root, "three/media"));
  const { projectsAbout } = await import("../src/kept-pointers.mjs");
  assert.deepEqual(await projectsAbout(at.root, ["lessons"], { most: 7 }), ["lessons"]);
  await assert.rejects(projectsAbout(at.root, ["lessons"], { most: 6 }), (error) => {
    assert.deepEqual([error.name, error.link], ["LinkNotTold", "three/media"]);
    assert.match(error.message, /could not be told whether three\/media leads back into the library: it holds more than 6 folders/);
    assert.doesNotMatch(error.message, /is a link .* leads back/);
    return true;
  });
  assert.equal((await at.plan(EPISODE)).keptVersions.count, 1);
});

test("stopped while it looks, a run ends without waiting for a disk that does not answer", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.root, "three"));
  const { projectsAbout } = await import("../src/kept-pointers.mjs");
  await assert.rejects(projectsAbout(at.root, ["lessons"], { signal: AbortSignal.abort() }), { name: "AbortError" });
});

// What a user cannot list, asked as one that is not root, whom nothing stops.
const nobody = process.getuid?.() === 0 ? "65534" : "";
for (const [what, { name, mode, said }] of Object.entries({
  "that can neither be listed nor entered, as a disk's lost+found": { name: "lost+found", mode: 0o000, said: null },
  "that can be entered and not listed, of a system's name, as macOS's .Trashes": { name: ".Trashes", mode: 0o311, said: null },
  "that can be entered and not listed": { name: "episodes", mode: 0o311, said: /could not be told whether three\/media leads back into the library: episodes in it can be entered but not listed.*make it listable/ },
})) {
  test(`a folder on another channel's disk ${what}: ${said ? "refused, with why and what to do" : "stops nothing"}`, { skip: process.platform === "win32" }, async (t) => {
    const at = await library(t);
    const disk = await elsewhere(t);
    await at.write(EPISODE, "a.md", "1", "2", "3");
    await mkdir(path.join(disk, name));
    // What a gateway would find by its name, and no listing shows.
    if (said) await symlink(at.dirOf(EPISODE), path.join(disk, name, "e"));
    await mkdir(path.join(at.root, "three"));
    await symlink(disk, path.join(at.root, "three/media"));
    for (const dir of [at.root, disk]) await fsp.chmod(dir, 0o755);
    if (nobody) for (const each of [at.root, disk, ...(await readdir(at.root, { recursive: true })).map((one) => path.join(at.root, one)), path.join(disk, name)]) await fsp.lchown(each, 65534, 65534);
    await fsp.chmod(path.join(disk, name), mode);
    const plan = await planBeside(at.root, { user: nobody }).finally(() => fsp.chmod(path.join(disk, name), 0o755));
    if (!said) return assert.deepEqual([plan.count, plan.message], [1, undefined]);
    assert.deepEqual([plan.code, plan.link], ["LINK_NOT_TOLD", "three/media"]);
    assert.match(plan.message, said);
  });
}

// A link is listed behind when another channel has it, and asked what it leads to when the unit's own has it.
for (const [call, whose] of [["readdir", "another channel"], ["realpath", "another channel"], ["stat", "the unit's own channel"]]) {
  for (const folders of [1, 5]) {
    test(`a disk that never answers a ${call}, by ${folders} link${folders === 1 ? "" : "s"} of ${whose}: every plan ends with the reason, and what else is asked is answered`, { skip: process.platform === "win32", timeout: 60_000 }, async (t) => {
      const at = await library(t);
      const disk = await elsewhere(t);
      const moons = path.join(at.root, "other/series/physics/episodes/moons");
      await mkdir(moons, { recursive: true });
      await at.write(EPISODE, "a.md", "1", "2", "3");
      await fsp.cp(path.join(at.dirOf(EPISODE), ".revisions"), path.join(moons, ".revisions"), { recursive: true });
      for (let i = 0; i < folders; i++) {
        await mkdir(path.join(disk, `hung-${i}`));
        for (const link of call === "stat" ? [`lessons/hung-${i}`, `other/hung-${i}`] : [`c${i}/hung-media`]) {
          await mkdir(path.dirname(path.join(at.root, link)), { recursive: true });
          await symlink(path.join(disk, `hung-${i}`), path.join(at.root, link));
        }
      }
      const pipe = path.join(disk, "pipe");
      await new Promise((resolve, reject) => execFile("mkfifo", [pipe], (error) => (error ? reject(error) : resolve())));
      const said = await new Promise((resolve, reject) => execFile(process.execPath, [fileURLToPath(new URL("../scripts/lib/hung-disk.mjs", import.meta.url)), at.root, pipe, call], (_killed, stdout, stderr) => (stdout ? resolve(JSON.parse(stdout)) : reject(new Error(stderr)))));
      for (const [name, value] of [["revisions", 2], ["space", 2], ["after", 2]]) assert.deepEqual([name, said[name].ended, said[name].value], [name, true, value]);
      for (const name of ["first", "second", "again0", "again1", "again2", "again3", "again4", "drop"]) {
        const { ended, code, message, link, unit } = said[name];
        assert.deepEqual([name, ended, code], [name, true, "LINK_NOT_TOLD"], message);
        assert.match(link, /^(c\d\/hung-media|(lessons|other)\/hung-\d)$/);
        assert.ok(message.includes(`: ${link} did not answer in 1 s`) && message.includes("remove the link"), message);
        assert.match(unit, /^(lessons\/physics\/tides|other\/physics\/moons)$/);
      }
      assert.deepEqual([said.left.ended, said.left.kind], [true, "AbortError"]);
      // Once it is known not to answer, a plan is refused at once: in less than a quarter of what the first waited.
      assert.ok(Math.min(said.again3.took, said.again4.took) < said.first.took / 4, `${said.again3.took} and ${said.again4.took} of ${said.first.took}`);
    });
  }
}

/** An episode, and another channel's, each with six kept versions of a.md, and what `scripts/lib/hung-unit.mjs` says of `what`. */
async function hungUnit(t, what, more = async () => {}) {
  const at = await library(t);
  const disk = await elsewhere(t);
  const tides = at.dirOf(EPISODE), moons = path.join(at.root, "other/series/physics/episodes/moons");
  await at.write(EPISODE, "a.md", "1", "2", "3", "4", "5", "6", "7");
  await mkdir(moons, { recursive: true });
  await fsp.cp(path.join(tides, ".revisions"), path.join(moons, ".revisions"), { recursive: true });
  await more({ at, disk, tides });
  const pipe = path.join(disk, "pipe");
  await new Promise((resolve, reject) => execFile("mkfifo", [pipe], (error) => (error ? reject(error) : resolve())));
  const said = await new Promise((resolve, reject) => execFile(process.execPath, [fileURLToPath(new URL("../scripts/lib/hung-unit.mjs", import.meta.url)), at.root, pipe, what], (_killed, stdout, stderr) => (stdout ? resolve(JSON.parse(stdout)) : reject(new Error(stderr)))));
  return { at, said };
}

test("the unit's own assets/ on a disk that never answers: the drop and every plan end with the reason, nothing gone, and another channel is answered", { skip: process.platform === "win32", timeout: 60_000 }, async (t) => {
  const { at, said } = await hungUnit(t, "assets", async ({ disk, tides }) => {
    // Only versions of what is in assets/ can go.
    await rm(path.join(tides, ".revisions"), { recursive: true });
    await assetsElsewhere(disk, tides);
  });
  for (const name of ["drop", "plan0", "plan1", "plan2", "plan3", "again"]) {
    assert.deepEqual([name, said[name].ended, said[name].code], [name, true, "LINK_NOT_TOLD"], said[name].message);
    assert.match(said[name].message, /lessons\/series\/physics\/episodes\/tides\/assets.* did not answer in 1 s.*remove the link/);
    assert.equal(said[name].after, undefined);
  }
  assert.deepEqual([said.revisions.ended, said.space.ended, said.space.value, said.after.ended], [true, true, 6, true]);
  assert.equal((await readdir(path.join(at.dirOf(EPISODE), ".revisions/assets/a.png"))).length, 12);
  assert.ok(said.drop.took < 3_000, `${said.drop.took}`);
});
async function assetsElsewhere(disk, tides) {
  await mkdir(path.join(disk, "media"));
  await writeFile(path.join(disk, "media/a.png"), "now");
  await rm(path.join(tides, "assets"), { recursive: true, force: true });
  await symlink(path.join(disk, "media"), path.join(tides, "assets"));
  await mkdir(path.join(tides, ".revisions"));
  await fsp.cp(path.join(tides, "../../../../../other/series/physics/episodes/moons/.revisions/a.md"), path.join(tides, ".revisions/assets/a.png"), { recursive: true });
}

test("a removal that a disk does not answer ends the drop: the line says what went and what is not confirmed, the unit is let go, and the rest goes once the disk is back", { skip: process.platform === "win32", timeout: 60_000 }, async (t) => {
  const { at, said } = await hungUnit(t, "removal");
  assert.deepEqual([said.drop.ended, said.drop.code, said.drop.after.count, said.drop.after.journaled], [true, "LINK_NOT_TOLD", 2, true], said.drop.message);
  assert.match(said.drop.after.removing, /^lessons\/series\/physics\/episodes\/tides\/\.revisions\/a\.md\/.*__[0-9a-f]{16}$/);
  assert.match(said.drop.message, /was ended: .*did not answer in 1 s.*2 kept versions went before, and its journal says so\. .*was asked to go and is not confirmed: it may still go/);
  // Until it goes it is kept, and says so; the unit is not held by the run that ended.
  assert.equal(said.held.value.filter(([kept]) => kept).length, 4);
  assert.notEqual(said.again.code, "FILE_BUSY");
  assert.deepEqual([said.back.ended, said.rest.ended], [true, true]);
  assert.equal((await readdir(path.join(at.dirOf(EPISODE), ".revisions/a.md"))).filter((name) => !name.endsWith(".json")).length, 1);
  const lines = (await readFile(path.join(at.dirOf(EPISODE), "journal/events.jsonl"), "utf-8")).trim().split("\n").map((line) => JSON.parse(line)).filter(({ type }) => type === "space-freed");
  assert.deepEqual(lines[0].data.keptVersions.count, 2);
  assert.deepEqual([lines[0].data.partial, lines[0].data.unconfirmed], ["interrupted", said.drop.after.removing]);
  // Every version that went is in a line: counted, or named.
  assert.equal(lines.reduce((sum, { data }) => sum + data.keptVersions.count, 0) + 1, 5, JSON.stringify(lines.map(({ data }) => data)));
  assert.deepEqual(await readdir(path.join(at.root, ".locks/space")), []);
});

test("stopped while the media index waits for its writer, a run gives up at once: the line says the index is not confirmed", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.root, "tide/.cache/media-index"), { recursive: true });
  await writeFile(path.join(at.root, "tide/.cache/media-index/index.json"), "{}");
  const stop = new AbortController();
  const from = performance.now();
  const freed = await at.free(FILM, { mediaIndex: true, keptVersions: false }, { signal: stop.signal, removeMediaIndex: () => { setImmediate(() => stop.abort()); return new Promise(() => {}); } });
  assert.ok(performance.now() - from < 5_000);
  assert.deepEqual([freed.stopped, freed.mediaIndex.files, freed.journaled], [true, 0, true]);
  const line = parseJournal(await readFile(path.join(at.root, "tide/journal/events.jsonl"), "utf-8")).find(({ type }) => type === "space-freed");
  assert.deepEqual([line.data.partial, line.data.unconfirmed], ["stopped", "tide/.cache/media-index"]);
  assert.deepEqual(await readdir(path.join(at.root, ".locks/space")), []);
});

for (const [name, unit] of [["an episode", EPISODE], ["a film's shot", SHOT]]) {
  test(`${name}'s research (ADR-0095) is its own: the earlier pictures and texts go as any file's, the records' history never, and a still kept to look at is refused as before`, async (t) => {
    const at = await library(t);
    const hash = (text) => `sha256:${sha(text)}`;
    const picture = (bytes, more) => JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "still", use: "reference-only", useSetBy: "human",
      file: { path: "references/still.jpg", hash: hash(bytes), bytes: bytes.length, mime: "image/jpeg", width: 10, height: 10 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human", ...more,
    });
    const source = (title) => JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "ResearchSource", id: "book", type: "book", title, addedAt: "2026-01-10T10:00:00Z", addedBy: "agent" });
    const still = "the still a provider gave";
    // A provider's still, then six pictures of a person's own in its place, each said free.
    await at.write(unit, "references/still.jpg", still);
    await at.write(unit, referenceRecordPath("still"), picture(still, { useSetBy: "engine", addedBy: "agent", from: { kind: "film", title: "A made-up film", provider: "made-up", itemId: "1", pageUrl: "https://example.org/1" } }));
    for (let i = 0; i < 6; i++) {
      await at.write(unit, "references/still.jpg", `own ${i}`);
      await at.write(unit, referenceRecordPath("still"), picture(`own ${i}`, { use: "free" }));
      await at.write(unit, sourceRecordPath("book"), source(`Title ${i}`));
      await at.write(unit, "research/notes.md", `note ${i}`);
    }
    await at.write(unit, "cut.jpg", still);
    const records = [referenceRecordPath("still"), sourceRecordPath("book")];
    const now = () => Promise.all([...records, "references/still.jpg", "research/notes.md"].map((one) => readFile(path.join(at.dirOf(unit), one), "utf-8")));
    const before = await now();
    const guarded = () => {
      const look = referenceLook(at.root, unit.channel);
      assert.equal(researchReferences(at.root, unit).references[0].reference.use, "free");
      assert.equal(researchSources(at.root, unit).sources[0].source.title, "Title 5");
      assert.deepEqual(stillsOfProviders(at.root, unit.channel).map((one) => one.hash), [hash(still)]);
      assert.match(look.refusal(path.join(at.dirOf(unit), "cut.jpg")), /is kept as a reference only/);
      assert.equal(look.refusal(path.join(at.dirOf(unit), "references/still.jpg")), null);
    };
    guarded();
    const space = await unitSpace(at.root, unit);
    const measured = Object.fromEntries(space.keptVersions.files.map((file) => [file.path, [file.count, file.why]]));
    assert.deepEqual(measured, { "references/still.jpg": [6, undefined], [records[0]]: [6, "history"], [records[1]]: [5, "history"], "research/notes.md": [5, undefined] });

    const freed = await at.free(unit, { keepLast: 1, olderThanDays: 1 });
    // The still's own bytes too: its record's history, not they, says what it is.
    assert.deepEqual(freed.keptVersions.files.map((file) => [file.path, file.count]).sort(), [["references/still.jpg", 5], ["research/notes.md", 4]]);
    assert.equal(freed.spared.find(({ why }) => why === "history").count, 9);
    assert.deepEqual(await now(), before);
    guarded();
    assert.deepEqual(Object.fromEntries((await unitSpace(at.root, unit)).keptVersions.files.map((file) => [file.path, file.count])), { "references/still.jpg": 1, [records[0]]: 6, [records[1]]: 5, "research/notes.md": 1 });
    // Its record gone too, a person's own act, what it said is kept, and the next run leaves it.
    await rm(path.join(at.dirOf(unit), records[0]));
    await at.free(unit, { keepLast: 1, olderThanDays: 1 });
    assert.match(referenceLook(at.root, unit.channel).refusal(path.join(at.dirOf(unit), "cut.jpg")), /is kept as a reference only/);
  });
}
