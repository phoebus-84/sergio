// The history of a channel's and of a series' own files: whose a file is, what
// its journal takes, and what is written in one go said and undone as a step.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import fsp, { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import { parse as parseYaml } from "yaml";
import { markCache } from "../src/cache-mark.mjs";
import { MovedMeanwhile, askedThrough, atTheDoors, whoAsks } from "../src/doors.mjs";
import { FilesBusyError, fileLockAsked, withLibraryLocks } from "../src/file-locks.mjs";
import { journalChange, moveFile, writeFiles } from "../src/file-history.mjs";
import { ownerOf, placeIn } from "../src/file-place.mjs";
import { listRevisions, recordRevision, storedFiles } from "../src/file-revisions.mjs";
import { finishStep, undoStep } from "../src/generation-results.mjs";
import { putFile, putMade, takeAway, takeFolder } from "../src/guarded-write.mjs";
import { parseJournal } from "../src/journal.mjs";
import { keptInOneGo } from "../src/kept-in-one-go.mjs";
import { UnitNameError, episodePath, historyPath } from "../src/layout.mjs";
import { LEVEL_EVENTS, appendLevelEvent, levelItself, levelJournal } from "../src/level-journal.mjs";
import { unfinishedSteps } from "../src/step-record.mjs";
import { freeSpace, sayLeftFreeing, unitSpace } from "../src/unit-space.mjs";
import { validateUnitSpace } from "../src/unit-space-answers.mjs";
import { changeOutputs, placeOutputs } from "../src/unit-outputs.mjs";

const CHANNEL = { channel: "lessons", series: "_", episode: "_" };
const SERIES = { channel: "lessons", series: "physics", episode: "_" };

async function library(t) {
  const root = await mkdtemp(path.join(tmpdir(), "level-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const channel = path.join(root, "lessons");
  const series = path.join(channel, "series", "physics");
  const episode = path.join(series, "episodes", "tides");
  const film = path.join(root, "tide");
  await mkdir(episode, { recursive: true });
  await mkdir(path.join(film, "scenes", "shore"), { recursive: true });
  await writeFile(path.join(film, "film.yaml"), "title: Tide\n");
  const lines = async (dir) => parseJournal(await readFile(path.join(dir, "journal", "events.jsonl"), "utf-8").catch(() => ""), { strict: true });
  return { root, channel, series, episode, film, lines };
}
const history = (at, levelDir, more = {}) => ({ root: at.root, levelDir, unit: null, origin: "human", asked: true, ...more });

const KILLED = fileURLToPath(new URL("../scripts/lib/killed-step.mjs", import.meta.url));
/** Put files in a folder together in a process that is killed just before the nth. */
async function stopped(at, dir, put, n) {
  const killed = spawnSync(process.execPath, [KILLED, at.root, "null", JSON.stringify({ dir, put }), String(n)], { encoding: "utf-8" });
  assert.equal(killed.signal, "SIGKILL", killed.stderr);
}

test("what is asked for as a step, by a writer, is said so in the history, after a look at the doors too", async (t) => {
  const at = await library(t);
  const asked = { by: "agent", entry: "a test", step: "step_theirs", writer: "gateway" };
  await askedThrough(asked, () => atTheDoors(at.root, async () => {
    assert.deepEqual(whoAsks(), { origin: "agent", step: "step_theirs", writer: "gateway" });
    await keptInOneGo(at.root, at.series, ["a.md"], () => putFile(path.join(at.series, "a.md"), "a"));
  }));
  const said = (await at.lines(at.series)).map(({ actor, correlationId, data }) => [actor, correlationId, data.path]);
  assert.deepEqual(said, [["gateway", "step_theirs", "a.md"]]);
});

test("a level itself is named for its history alone: it is no unit's folder", async (t) => {
  const at = await library(t);
  assert.equal(historyPath(at.root, CHANNEL), at.channel);
  assert.equal(historyPath(at.root, SERIES), at.series);
  for (const { channel, series, episode } of [CHANNEL, SERIES]) assert.throws(() => episodePath(at.root, channel, series, episode), UnitNameError);
  assert.equal(await levelItself(at.root, SERIES), at.series);
  // A film's levels are units, and a series that is not there is nothing.
  for (const ref of [{ channel: "tide", series: "_", episode: "_" }, { channel: "tide", series: "shore", episode: "_" }, { channel: "lessons", series: "none", episode: "_" }, { channel: "lessons", series: "..", episode: "_" }, { channel: "lessons", series: "physics", episode: "tides" }]) assert.equal(await levelItself(at.root, ref), null);
});

test("a file is the deepest level's that holds it, whichever folder it is named from", async (t) => {
  const at = await library(t);
  const own = async (dir, key) => {
    const found = await ownerOf(at.root, dir, key);
    return found && [found.ref.series, found.key];
  };
  assert.deepEqual(await own(at.channel, "references/a.png"), ["_", "references/a.png"]);
  assert.deepEqual(await own(path.join(at.channel, "sources", "storm"), "README.md"), ["_", "sources/storm/README.md"]);
  assert.deepEqual(await own(at.channel, "series/physics/cast.yaml"), ["physics", "cast.yaml"]);
  assert.deepEqual(await own(at.channel, "series/physics"), ["_", "series/physics"]);
  assert.deepEqual(await own(at.series, "episodes/tides"), ["physics", "episodes/tides"]);
  assert.deepEqual(await own(at.series, "episodes/_old/a.md"), ["physics", "episodes/_old/a.md"]);
  assert.deepEqual(await own(at.channel, "series/_old/a.md"), ["_", "series/_old/a.md"]);
  for (const [dir, key] of [[at.series, "episodes/tides/a.md"], [at.channel, "series/physics/episodes/tides/a.md"], [at.episode, "a.md"], [at.film, "a.md"], [path.join(at.film, "sources", "x"), "a.md"], [at.root, "lessons/a.md"], [path.join(at.root, "_styles"), "a.md"]]) assert.equal(await own(dir, key), null, key);
});

test("a level's journal takes the lines of its files, and no unit's", async (t) => {
  const at = await library(t);
  const data = { reserveId: "r", capability: "c", provider: "p", estimate: {}, origin: "human", stageId: "s", leaseId: "l", attemptNumber: 1 };
  for (const type of ["spend-reserved", "spend-settled", "stage-started", "tool-run", "unit-created", "manifest-changed", "cut-changed", "result-chosen", "turn-unrecorded"]) {
    assert.ok(!LEVEL_EVENTS.includes(type));
    await assert.rejects(appendLevelEvent(at.root, SERIES, { type, actor: "human", data }), /neither is a unit/);
    const warned = [];
    assert.equal(await journalChange(at.root, SERIES, { type, data }, { warn: (message) => warned.push(message) }), false);
    assert.equal(warned.length, 1);
  }
  await assert.rejects(appendLevelEvent(at.root, { channel: "lessons", series: "physics", episode: "tides" }, { type: "file-changed", actor: "human", data: { change: "created", path: "a", kind: "file", previous: null, origin: "human" } }), /no channel or series/);
  assert.ok(!existsSync(path.join(at.series, "journal")));
});

test("what is no file in a real folder, in the place of a level's journal, is neither opened nor written; the change stands", async (t) => {
  for (const [what, put] of [
    ["a pipe", async (dir) => { await mkdir(path.join(dir, "journal")); execFileSync("mkfifo", [path.join(dir, "journal/events.jsonl")]); }],
    ["a link", async (dir) => { await mkdir(path.join(dir, "journal")); await symlink("../../elsewhere", path.join(dir, "journal/events.jsonl")); }],
    ["a device", async (dir) => { await mkdir(path.join(dir, "journal")); await symlink("/dev/full", path.join(dir, "journal/events.jsonl")); }],
    ["a folder that is a link", async (dir) => { await mkdir(path.join(dir, "apart")); await symlink("apart", path.join(dir, "journal")); }],
    ["a folder", (dir) => mkdir(path.join(dir, "journal/events.jsonl"), { recursive: true })],
    ["a file in the folder's place", (dir) => writeFile(path.join(dir, "journal"), "")],
  ]) {
    const at = await library(t);
    await put(at.series);
    await assert.rejects(levelJournal(at.series), { code: "LEVEL_JOURNAL" }, what);
    const warned = [];
    const done = await writeFiles(history(at, at.series, { warn: (message) => warned.push(message) }), [{ path: "a.md", content: Buffer.from("a") }]);
    assert.equal(done.outcome, "written", what);
    assert.match(warned.join(), /was not journaled/, what);
    assert.ok(!existsSync(path.join(at.channel, "elsewhere")) && (!existsSync(path.join(at.series, "apart")) || (await readdir(path.join(at.series, "apart"))).length === 0));
    assert.deepEqual(await undoStep({ ...history(at, at.series), unit: SERIES }, "step_1"), { outcome: "outside", path: "journal" }, what);
  }
});

test("a source's files are its channel's: one journal, and one store of what they held", async (t) => {
  const at = await library(t);
  const source = path.join(at.channel, "sources", "storm");
  await placeOutputs(source, [{ path: "README.md", content: "one" }], { origin: "agent", correlationId: "run_1" });
  await placeOutputs(source, [{ path: "README.md", content: "two" }], { origin: "human", correlationId: "run_2" });
  assert.deepEqual((await at.lines(at.channel)).map(({ actor, episodeRef, data }) => [actor, episodeRef, data.path]), [["pi", CHANNEL, "sources/storm/README.md"], ["human", CHANNEL, "sources/storm/README.md"]]);
  assert.equal((await listRevisions([{ levelDir: at.channel, key: "sources/storm/README.md" }])).length, 1);
  assert.equal((await undoStep({ ...history(at, at.channel), unit: CHANNEL }, "run_2")).outcome, "undone");
  assert.equal(readFileSync(path.join(source, "README.md"), "utf-8"), "one");
});

test("a step stopped in a source is its channel's to list and to finish, and until then keeps its files", async (t) => {
  const at = await library(t);
  const source = path.join(at.channel, "sources", "storm");
  await placeOutputs(source, [{ path: "a.md", content: "a1" }], { origin: "agent", correlationId: "run_1" });
  const put = [{ path: "a.md", put: { content: "a2" } }, { path: "b.md", put: { content: "b2" } }];
  await stopped(at, source, put, 1);
  const names = ["sources/storm/a.md", "sources/storm/b.md"];
  const [left, ...others] = await unfinishedSteps(at.root, at.channel);
  assert.deepEqual([left?.step, left?.finishable, left?.files.map((file) => file.path).sort(), others], ["run_killed", true, names, []]);
  assert.ok(!existsSync(path.join(source, "journal")));
  // Neither the source's folder nor the channel changes the same files meanwhile.
  await assert.rejects(changeOutputs(source, [{ path: "b.md", put: { content: Buffer.from("b3") } }], { origin: "agent" }, "result"), /run_killed/);
  assert.equal((await undoStep({ ...history(at, at.channel), unit: CHANNEL }, "run_killed")).outcome, "unfinished");
  const done = await finishStep({ ...history(at, at.channel), unit: CHANNEL }, "run_killed");
  assert.deepEqual([done.outcome, done.files?.map((file) => file.path).sort()], ["finished", names]);
  assert.deepEqual(["a.md", "b.md"].map((name) => readFileSync(path.join(source, name), "utf-8")), ["a2", "b2"]);
  assert.deepEqual([(await unfinishedSteps(at.root, at.channel)).length, (await at.lines(at.channel)).filter((line) => line.correlationId === "run_killed").map(({ actor, data }) => [actor, data.path ?? data.step])], [0, [...names.map((name) => ["pi", name]), ["human", "run_killed"]]]);
  assert.equal((await undoStep({ ...history(at, at.channel), unit: CHANNEL }, "run_killed")).outcome, "undone");
  assert.deepEqual([readFileSync(path.join(source, "a.md"), "utf-8"), existsSync(path.join(source, "b.md"))], ["a1", false]);
  // Whoever puts them is told of each as it named them.
  const told = [];
  await changeOutputs(source, [{ path: "b.md", put: { content: Buffer.from("b4") } }], { origin: "agent", placed: (name) => told.push(name) }, "result");
  assert.deepEqual(told, ["b.md"]);
});

test("a step given up in a source, over which another is made, is said to be, by whoever made the other", async (t) => {
  const at = await library(t);
  const source = path.join(at.channel, "sources", "storm");
  await placeOutputs(source, [{ path: "a.md", content: "a0" }, { path: "b.md", content: "b0" }], { origin: "agent", correlationId: "run_1" });
  await stopped(at, source, [{ path: "a.md", put: { content: "a1" } }, { path: "b.md", put: { content: "b1" } }], 2);
  // The file it had made was changed since: it can be finished no more.
  const [name] = ["a.md", "b.md"].filter((one) => readFileSync(path.join(source, one), "utf-8").endsWith("1"));
  await writeFile(path.join(source, name), "theirs");
  await changeOutputs(source, [{ path: name, put: { content: Buffer.from("anew") } }], { origin: "human", correlationId: "run_2" }, "result");
  assert.deepEqual(await unfinishedSteps(at.root, at.channel), []);
  assert.deepEqual((await at.lines(at.channel)).slice(2).map(({ type, actor, correlationId, data }) => [type, actor, correlationId, data.step ?? data.path]), [["step-dropped", "human", "run_2", "run_killed"], ["file-changed", "human", "run_2", `sources/storm/${name}`]]);
});

test("a folder of a level's that says no library is told one, and its files are the level's", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.series, "music", "themes"), { recursive: true });
  await placeOutputs(path.join(at.series, "music", "themes"), [{ path: "a.wav", content: "a" }], { origin: "human", library: at.root });
  assert.deepEqual((await at.lines(at.series)).map(({ data }) => data.path), ["music/themes/a.wav"]);
  // In an episode or a film, it is as it was.
  for (const dir of [at.episode, at.film]) {
    await mkdir(path.join(dir, "music", "themes"), { recursive: true });
    await placeOutputs(path.join(dir, "music", "themes"), [{ path: "a.wav", content: "a" }], { origin: "human", library: at.root });
    assert.deepEqual(await at.lines(dir), []);
  }
});

test("a folder of work of no library has no channel in it: nothing is said", async (t) => {
  const at = await library(t);
  const alone = path.join(at.root, "..", `${path.basename(at.root)}-alone`);
  t.after(() => rm(alone, { recursive: true, force: true }));
  for (const content of ["one", "two"]) await placeOutputs(alone, [{ path: "assets/a.wav", content }]);
  assert.ok(!(await readdir(alone, { recursive: true })).some((name) => path.basename(name) === "journal"));
});

test("what goes from one level to another is said once, by the level that holds both", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.channel, "series", "other"), { recursive: true });
  for (const file of ["series/physics/a.md", "series/physics/b.md", "series/physics/episodes/tides/c.md"]) await writeFile(path.join(at.channel, file), "x");
  await moveFile(history(at, at.channel), { from: "series/physics/a.md", to: "series/other/a.md" });
  await moveFile(history(at, at.series), { from: "b.md", to: "episodes/tides/b.md" });
  // An episode's into another's is no level's own: as before, no journal says it.
  await moveFile(history(at, at.series), { from: "episodes/tides/c.md", to: "episodes/later/c.md" });
  assert.deepEqual((await at.lines(at.channel)).map(({ data }) => [data.path, data.to]), [["series/physics/a.md", "series/other/a.md"]]);
  assert.deepEqual((await at.lines(at.series)).map(({ data }) => [data.path, data.to]), [["b.md", "episodes/tides/b.md"]]);
  assert.deepEqual([await at.lines(at.episode), await at.lines(path.join(at.channel, "series", "other"))], [[], []]);
});

test("what is written in one go in a level is one step, of who asked, and is undone whole", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.series, "style"));
  for (const name of ["kept.md", "gone.md", "same.md"]) await writeFile(path.join(at.series, "style", name), name);
  const work = () => {
    putFile(path.join(at.series, "style/kept.md"), "anew");
    putFile(path.join(at.series, "style/same.md"), "same.md");
    takeAway(path.join(at.series, "style/gone.md"));
    putFile(path.join(at.series, "style/made.md"), "1");
    putFile(path.join(at.series, "style/made.md"), "2");
    return "done";
  };
  assert.equal(await askedThrough({ by: "human", entry: "a test", step: "step_1", writer: "gateway" }, () => keptInOneGo(at.root, at.series, ["style"], work)), "done");
  const said = await at.lines(at.series);
  assert.deepEqual(said.map(({ actor, correlationId, data }) => [actor, correlationId, data.change, data.path, data.previous !== null]).sort(), [
    ["human", "step_1", "deleted", "style/gone.md", true], ["human", "step_1", "written", "style/kept.md", true], ["human", "step_1", "written", "style/made.md", false],
  ]);
  assert.equal((await undoStep({ ...history(at, at.series), unit: SERIES }, "step_1")).outcome, "undone");
  assert.deepEqual((await readdir(path.join(at.series, "style"))).sort(), ["gone.md", "kept.md", "same.md"]);
  assert.equal(readFileSync(path.join(at.series, "style/kept.md"), "utf-8"), "kept.md");
});

test("a work that fails is said for what it left, and nothing is changed that could not be kept", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.channel, "a.md"), "a");
  await assert.rejects(askedThrough({ by: "agent", entry: "a test" }, () => keptInOneGo(at.root, at.channel, ["a.md"], () => {
    putFile(path.join(at.channel, "a.md"), "b");
    throw new Error("stopped");
  })), /stopped/);
  assert.deepEqual((await at.lines(at.channel)).map(({ actor, data }) => [actor, data.origin, data.path]), [["pi", "agent", "a.md"]]);
  // The store of what files held is a link: the file is left as it is.
  await mkdir(path.join(at.root, "apart"));
  await rm(path.join(at.channel, ".revisions"), { recursive: true });
  await symlink("../apart", path.join(at.channel, ".revisions"));
  await assert.rejects(askedThrough({ by: "human", entry: "a test" }, () => keptInOneGo(at.root, at.channel, ["a.md"], () => putFile(path.join(at.channel, "a.md"), "c"))), { code: "ENGINE_FOLDER" });
  assert.equal(readFileSync(path.join(at.channel, "a.md"), "utf-8"), "b");
  assert.deepEqual(await readdir(path.join(at.root, "apart")), []);
});

test("a folder put in place says each of its files", async (t) => {
  const at = await library(t);
  const aside = path.join(at.series, ".v1.making");
  await mkdir(path.join(aside, "sheets"), { recursive: true });
  await writeFile(path.join(aside, "rig.glb"), "rig");
  await writeFile(path.join(aside, "sheets/poses.png"), "png");
  await askedThrough({ by: "agent", entry: "a test" }, () => keptInOneGo(at.root, at.series, ["characters/guide"], () => putMade(aside, path.join(at.series, "characters/guide/forms/rig/v1"))));
  assert.deepEqual((await at.lines(at.series)).map(({ data }) => [data.path, data.fromNothing]).sort(), [["characters/guide/forms/rig/v1/rig.glb", true], ["characters/guide/forms/rig/v1/sheets/poses.png", true]]);
});

test("the same work in a film, a scene or an episode is as it was: nothing is kept, and nothing said", async (t) => {
  const at = await library(t);
  for (const dir of [at.film, path.join(at.film, "scenes", "shore"), at.episode]) {
    await writeFile(path.join(dir, "a.md"), "a");
    await askedThrough({ by: "human", entry: "a test" }, () => keptInOneGo(at.root, dir, ["a.md"], () => putFile(path.join(dir, "a.md"), "b")));
    assert.ok(!existsSync(path.join(dir, ".revisions")) && !existsSync(path.join(dir, "journal")), dir);
  }
});

test("a channel its owner keeps on another disk, through a link, has one history a level, whichever route changed the file", async (t) => {
  const at = await library(t);
  const far = await mkdtemp(path.join(tmpdir(), "level-far-"));
  t.after(() => rm(far, { recursive: true, force: true }));
  await rename(at.channel, path.join(far, "lessons"));
  await symlink(path.join(far, "lessons"), at.channel);
  const source = path.join(at.channel, "sources", "storm");
  await writeFile(path.join(at.series, "series.md"), "1");
  await writeFiles({ ...history(at, at.channel), correlationId: "step_1" }, [{ path: "series/physics/series.md", content: Buffer.from("2") }]);
  await writeFiles({ ...history(at, at.series), correlationId: "step_2" }, [{ path: "series.md", content: Buffer.from("3") }]);
  await placeOutputs(source, [{ path: "a.md", content: "one" }], { origin: "agent", correlationId: "run_1" });
  await placeOutputs(source, [{ path: "a.md", content: "two" }], { origin: "agent", correlationId: "run_2" });
  assert.deepEqual([(await at.lines(at.series)).map(({ data }) => data.path), (await at.lines(at.channel)).map(({ data }) => data.path)], [["series.md", "series.md"], ["sources/storm/a.md", "sources/storm/a.md"]]);
  for (const [dir, key, kept] of [[at.series, "series.md", 2], [at.channel, "sources/storm/a.md", 1]]) assert.equal((await listRevisions([{ levelDir: dir, key }])).length, kept, key);
  for (const step of ["step_2", "step_1"]) assert.equal((await undoStep({ ...history(at, at.series), unit: SERIES }, step)).outcome, "undone", step);
  assert.equal((await undoStep({ ...history(at, at.channel), unit: CHANNEL }, "run_2")).outcome, "undone");
  assert.deepEqual([readFileSync(path.join(at.series, "series.md"), "utf-8"), readFileSync(path.join(source, "a.md"), "utf-8")], ["1", "one"]);
});

test("what a source's own folder kept, before its files were its channel's, is in the channel's space and is freed with it", async (t) => {
  const at = await library(t);
  const source = path.join(at.channel, "sources", "storm");
  await mkdir(source, { recursive: true });
  const kept = async (dir, key, text) => {
    await writeFile(path.join(source, "a.md"), text);
    await recordRevision([{ levelDir: dir, key }], path.join(source, "a.md"), "edit");
  };
  await kept(source, "a.md", "older");
  await kept(at.channel, "sources/storm/a.md", "old!");
  await writeFile(path.join(source, "a.md"), "now");
  assert.deepEqual((await unitSpace(at.root, CHANNEL, { as: "level" })).keptVersions.files.map(({ unit, path: name, count, bytes }) => [unit, name, count, bytes]), [["lessons/_/_", "sources/storm/a.md", 2, 9]]);
  const free = (keepLast) => freeSpace(at.root, CHANNEL, { dryRun: false, olderThanDays: 1, keepLast }, { as: "level", origin: "human", correlationId: "step_1", now: () => Date.now() + 40 * 24 * 60 * 60 * 1000, parseYaml });
  await free(1);
  // The oldest goes, wherever it was kept.
  assert.deepEqual([(await storedFiles(source)).files, (await storedFiles(at.channel)).files], [[], ["sources/storm/a.md"]]);
  assert.deepEqual((await at.lines(at.channel)).filter(({ type }) => type === "space-freed").map(({ data }) => data.keptVersions?.count ?? data), [1]);
});

/** A change of a level's in one go, its lines the test's. */
const inOne = (at, dir, places, work, options) => askedThrough({ by: "human", entry: "a test", step: "step_1" }, () => keptInOneGo(at.root, dir, places, work, options));

test("what is written in one go waits for whoever is changing one of its files, and replaces what they wrote", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.series, "style"));
  const file = path.join(at.series, "style", "a.md");
  await writeFile(file, "first");
  const { lock } = await placeIn(at.root, at.series, file);
  const beside = await placeIn(at.root, at.series, path.join(at.series, "style", "b.md"));
  const order = [];
  let going;
  await withLibraryLocks(at.root, [lock], async () => {
    let over = false;
    going = inOne(at, at.series, ["style"], () => { order.push(`over ${readFileSync(file, "utf-8")}`); putFile(file, "ours"); }).finally(() => { over = true; });
    // Until it asks for the folder, which a file beside this one tells, or is done without.
    while (!over && !fileLockAsked(beside.lock)) await new Promise((resolve) => setImmediate(resolve));
    order.push("theirs");
    await writeFile(file, "theirs");
  });
  await going;
  assert.deepEqual(order, ["theirs", "over theirs"]);
  assert.equal((await at.lines(at.series)).length, 1);
});

test("what is written in one go writes nothing once its locks are another's, however long the look at the library took", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.series, "a.md"), "first");
  let taken = 0;
  await assert.rejects(inOne(at, at.series, ["a.md"], () => {
    taken += 1;
    if (taken > 1) return putFile(path.join(at.series, "a.md"), "ours");
    // While the library is looked at again, the locks go.
    for (const name of readdirSync(path.join(at.root, ".locks"))) if (name.endsWith(".lock")) rmSync(path.join(at.root, ".locks", name));
    throw new MovedMeanwhile();
  }), FilesBusyError);
  assert.deepEqual([taken, readFileSync(path.join(at.series, "a.md"), "utf-8"), await at.lines(at.series)], [1, "first", []]);
});

test("a folder taken away in one go has each of its files kept and said, and is put back whole; what is outside the level is not its history's", async (t) => {
  const at = await library(t);
  await mkdir(path.join(at.series, "old", "deep"), { recursive: true });
  for (const [name, text] of [["old/a.md", "a"], ["old/deep/b.md", "b"]]) await writeFile(path.join(at.series, name), text);
  await writeFile(path.join(at.channel, "beside.md"), "beside");
  await inOne(at, at.series, ["old"], () => {
    takeFolder(path.join(at.series, "old"));
    putFile(path.join(at.channel, "beside.md"), "anew");
  });
  assert.deepEqual((await at.lines(at.series)).map(({ data }) => [data.change, data.path]).sort(), [["deleted", "old/a.md"], ["deleted", "old/deep/b.md"]]);
  assert.deepEqual([readFileSync(path.join(at.channel, "beside.md"), "utf-8"), await at.lines(at.channel), (await storedFiles(at.series)).files, existsSync(path.join(at.channel, ".revisions"))], ["anew", [], ["old/a.md", "old/deep/b.md"], false]);
  assert.equal((await undoStep({ ...history(at, at.series), unit: SERIES }, "step_1")).outcome, "undone");
  assert.deepEqual(["old/a.md", "old/deep/b.md"].map((name) => readFileSync(path.join(at.series, name), "utf-8")), ["a", "b"]);
});

test("a change made in one go stands whatever stops its lines: whoever asked is answered, and told", async (t) => {
  const at = await library(t);
  await writeFile(path.join(at.series, "journal"), "no folder");
  const told = [];
  const warn = (message) => {
    told.push(message);
    if (told.length === 1) throw new Error("nobody listens");
  };
  assert.equal(await inOne(at, at.series, ["a.md"], () => { putFile(path.join(at.series, "a.md"), "made"); return "done"; }, { warn }), "done");
  assert.equal(readFileSync(path.join(at.series, "a.md"), "utf-8"), "made");
  assert.deepEqual([told.length, /physics could not all be said in its journal: nobody listens/.test(told[1])], [2, true]);
});

for (const [what, put] of [
  ["a link", (file, apart) => symlinkSync(apart, file)],
  ["a pipe", (file) => execFileSync("mkfifo", [file])],
  ["a folder", (file) => mkdirSync(file)],
]) {
  // One that waited for the pipe's other end would never be answered: the bound is what says so.
  test(`${what} put in a journal's place once it was looked at is not written through, and the change stands`, { timeout: 60_000 }, async (t) => {
    let release;
    t.after(() => release());
    const at = await library(t);
    const [file, apart] = [path.join(at.series, "journal/events.jsonl"), path.join(at.root, "apart.jsonl")];
    await writeFile(apart, "");
    const real = fsp.mkdir;
    fsp.mkdir = async (dir, options) => {
      const made = await real(dir, options);
      if (dir === path.dirname(file)) put(file, apart);
      return made;
    };
    syncBuiltinESMExports();
    release = () => {
      fsp.mkdir = real;
      syncBuiltinESMExports();
      if (what === "a pipe") closeSync(openSync(file, constants.O_RDONLY | constants.O_NONBLOCK)); // lets go one that waits
    };
    const warned = [];
    const data = { change: "created", path: "a.md", kind: "file", previous: null, origin: "human" };
    const said = await journalChange(at.root, SERIES, { type: "file-changed", data }, { warn: (message) => warned.push(message) });
    assert.deepEqual([said, warned.length, /could not be appended/.test(warned[0])], [false, 1, true]);
    assert.equal(readFileSync(apart, "utf-8"), "");
  });
}

test("a level's journal says nothing of its own folder", async (t) => {
  const at = await library(t);
  for (const data of [{ change: "created", path: "journal/notes.md" }, { change: "created", path: "Journal" }, { change: "moved", path: "a.md", to: "journal/a.md" }]) {
    assert.equal(await journalChange(at.root, SERIES, { type: "file-changed", data: { ...data, kind: "file", previous: null, origin: "human" } }), false);
  }
  assert.ok(!existsSync(path.join(at.series, "journal")));
  assert.equal(await journalChange(at.root, SERIES, { type: "file-changed", data: { change: "created", path: "journals/a.md", kind: "file", previous: null, origin: "human" } }), true);
});

test("a file is its level's by the library's real place as by a link to it", async (t) => {
  const at = await library(t);
  const link = `${at.root}-link`;
  await symlink(at.root, link);
  t.after(() => rm(link));
  await writeFile(path.join(at.series, "a.md"), "a");
  assert.deepEqual((await ownerOf(link, at.series, "a.md"))?.ref, SERIES);
  await writeFiles({ ...history(at, at.series), root: link, correlationId: "step_1" }, [{ path: "a.md", content: Buffer.from("b") }]);
  assert.deepEqual((await at.lines(at.series)).map(({ data }) => data.path), ["a.md"]);
});

test("what goes between two levels by the channel's address is said by the deepest that holds both", async (t) => {
  const at = await library(t);
  for (const [dir, name] of [[at.series, "a.md"], [at.episode, "b.md"], [at.channel, "c.md"], [at.series, "d.md"]]) await writeFile(path.join(dir, name), name);
  const move = (from, to) => moveFile(history(at, at.channel), { from, to });
  await move("series/physics/a.md", "series/physics/episodes/tides/a.md");
  await move("series/physics/episodes/tides/b.md", "series/physics/b.md");
  await move("c.md", "series/physics/c.md");
  await move("series/physics/d.md", "d.md");
  assert.deepEqual((await at.lines(at.series)).map(({ data }) => [data.path, data.to]), [["a.md", "episodes/tides/a.md"], ["episodes/tides/b.md", "b.md"]]);
  assert.deepEqual((await at.lines(at.channel)).map(({ data }) => [data.path, data.to]), [["c.md", "series/physics/c.md"], ["series/physics/d.md", "d.md"]]);
});

test("a channel's space has its series' own kept versions and their episodes'; a series' has not the channel's", async (t) => {
  const at = await library(t);
  for (const dir of [at.channel, at.series, at.episode]) for (const text of ["1", "22"]) await writeFiles(history(at, dir), [{ path: "a.md", content: Buffer.from(text) }]);
  const units = async (ref) => (await unitSpace(at.root, ref, { as: "level" })).keptVersions.files.map(({ unit }) => unit);
  assert.deepEqual(await units(CHANNEL), ["lessons/_/_", "lessons/physics/_", "lessons/physics/tides"]);
  assert.deepEqual(await units(SERIES), ["lessons/physics/_", "lessons/physics/tides"]);
});

test("what freed a level's space and could not be said is said once the journal is one, and not taken as said by what is in its place", async (t) => {
  const at = await library(t);
  for (const text of ["1", "2", "3"]) await writeFiles(history(at, at.series), [{ path: "a.md", content: Buffer.from(text) }]);
  const [journal, apart] = [path.join(at.series, "journal/events.jsonl"), path.join(at.root, "apart.jsonl")];
  await rm(journal);
  await writeFile(apart, "");
  await symlink(apart, journal);
  const freed = await freeSpace(at.root, SERIES, { dryRun: false, olderThanDays: 1, keepLast: 1 }, { as: "level", origin: "human", correlationId: "step_1", now: () => Date.now() + 40 * 24 * 60 * 60 * 1000, parseYaml });
  assert.deepEqual([freed.keptVersions.count, freed.journaled], [1, false]);
  // It names the run, and is no journal of the level's.
  await writeFile(apart, `"${freed.run}"\n`);
  assert.equal(await sayLeftFreeing(at.root), 1);
  await rm(journal);
  assert.equal(await sayLeftFreeing(at.root), 0);
  assert.deepEqual((await at.lines(at.series)).map(({ type, data }) => [type, data.run]), [["space-freed", freed.run]]);
});

test("the files of an episode's sections are counted and freed from its series and its channel, and said in the level's journal", async (t) => {
  for (const [ref, level] of [[SERIES, "series"], [CHANNEL, "channel"]]) {
    const at = await library(t);
    const hash = createHash("sha256").update("opening").digest("hex");
    for (const folder of ["output/sections", ".cut/sections"]) await mkdir(path.join(at.episode, folder), { recursive: true });
    await writeFile(path.join(at.episode, "output/sections/opening.mp4"), "opening");
    await writeFile(path.join(at.episode, `.cut/sections/opening~${hash.slice(0, 16)}.json`), JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "SectionRender", section: "opening", file: { path: "output/sections/opening.mp4", bytes: 7, hash: `sha256:${hash}` } }));
    // Until the engine has marked the episode as its own, its records are believed from here no more than from itself.
    const asked = { keptVersions: false, sections: true };
    const by = { as: "level", origin: "human", correlationId: "step_1", parseYaml };
    const stays = [{ what: "sections", of: "lessons/physics/tides", path: "output/sections/opening.mp4" }];
    const unmarked = await unitSpace(at.root, ref, { as: "level" });
    assert.deepEqual([unmarked.sections.files, unmarked.strays], [0, stays], level);
    const left = await freeSpace(at.root, ref, { dryRun: false, ...asked }, by);
    assert.deepEqual([left.sections.files, left.strays, left.journaled, existsSync(path.join(at.episode, "output/sections/opening.mp4"))], [0, stays, false, true], level);
    const record = await readFile(path.join(at.episode, `.cut/sections/opening~${hash.slice(0, 16)}.json`));
    await markCache(at.root, at.episode);
    await writeFile(path.join(at.episode, `.cut/sections/opening~${hash.slice(0, 16)}.json`), record);
    const space = await unitSpace(at.root, ref, { as: "level" });
    assert.deepEqual([space.sections.files, space.sections.bytes], [1, 7], level);
    const freed = await freeSpace(at.root, ref, { dryRun: false, ...asked }, by);
    assert.deepEqual([freed.sections.files, freed.journaled, existsSync(path.join(at.episode, "output/sections/opening.mp4"))], [1, true, false], level);
    assert.deepEqual((await at.lines(at[level])).map(({ type, data }) => [type, data.sections]), [["space-freed", { files: 1, bytes: 7 }]]);
    assert.deepEqual(await at.lines(at.episode), []);
  }
});

test("asked of a series or a channel, each episode's sections go by that episode's own mark", async (t) => {
  const names = ["ebb", "flow", "tides"];
  for (const [ref, level] of [[SERIES, "series"], [CHANNEL, "channel"]]) {
    for (const marked of names) {
      const at = await library(t);
      const file = (name) => path.join(at.series, "episodes", name, "output/sections/opening.mp4");
      for (const name of names) {
        const dir = path.join(at.series, "episodes", name);
        await mkdir(dir, { recursive: true });
        if (name === marked) await markCache(at.root, dir);
        const hash = createHash("sha256").update(name).digest("hex");
        for (const folder of ["output/sections", ".cut/sections"]) await mkdir(path.join(dir, folder), { recursive: true });
        await writeFile(file(name), name);
        await writeFile(path.join(dir, `.cut/sections/opening~${hash.slice(0, 16)}.json`), JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "SectionRender", section: "opening", file: { path: "output/sections/opening.mp4", bytes: name.length, hash: `sha256:${hash}` } }));
      }
      const others = names.filter((name) => name !== marked);
      const strays = others.map((name) => `lessons/physics/${name}`);
      const space = await unitSpace(at.root, ref, { as: "level" });
      assert.deepEqual([space.sections.files, space.sections.bytes, space.strays.map(({ of }) => of).sort()], [1, marked.length, strays], `${level}, ${marked}`);
      const freed = await freeSpace(at.root, ref, { dryRun: false, keptVersions: false, sections: true }, { as: "level", origin: "human", correlationId: "step_1", parseYaml });
      assert.deepEqual([freed.sections.files, freed.strays.map(({ of }) => of).sort(), names.filter((name) => existsSync(file(name)))], [1, strays, others], `${level}, ${marked}`);
    }
  }
});

test("freed from its series, its channel or itself, a section that an episode's cut cites stays, and all of one whose cut cannot be read, until a person asks for them too", async (t) => {
  for (const [ref, as] of [[SERIES, "level"], [CHANNEL, "level"], [{ channel: "lessons", series: "physics", episode: "tides" }, "unit"]]) {
    const at = await library(t);
    const what = `${ref.series}/${ref.episode}`;
    const more = as === "level";
    const waves = path.join(at.series, "episodes/waves");
    const section = async (dir, id) => {
      const hash = createHash("sha256").update(id).digest("hex");
      for (const folder of ["output/sections", ".cut/sections", "artifacts"]) await mkdir(path.join(dir, folder), { recursive: true });
      await writeFile(path.join(dir, `output/sections/${id}.mp4`), id);
      await writeFile(path.join(dir, `.cut/sections/${id}~${hash.slice(0, 16)}.json`), JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "SectionRender", section: id, file: { path: `output/sections/${id}.mp4`, bytes: id.length, hash: `sha256:${hash}` } }));
    };
    // Both marked as the engine's own (ADR-0117): the records of one that is not name no file.
    for (const dir of [at.episode, waves]) {
      await mkdir(dir, { recursive: true });
      await markCache(at.root, dir);
    }
    for (const id of ["cup", "opening"]) await section(at.episode, id);
    await section(waves, "opening");
    // Of the same name in both: each is its own episode's.
    await writeFile(path.join(at.episode, "artifacts/cut.json"), JSON.stringify({ tracks: [{ clips: [{ source: { path: "output/sections/opening.mp4" } }] }] }));
    await writeFile(path.join(waves, "artifacts/cut.json"), "{");
    // An episode that has a second name is one, and so are its files.
    await symlink("tides", path.join(at.series, "episodes/zz-again"));
    const opening = (unit) => ({ unit: `lessons/physics/${unit}`, path: "output/sections/opening.mp4" });
    const space = await unitSpace(at.root, ref, { as });
    assert.deepEqual(validateUnitSpace("UnitSpace", space), []);
    assert.deepEqual([space.sections.files, space.sections.citedByCut, space.sections.cited, space.sections.unread], more ? [3, null, [opening("tides")], ["lessons/physics/waves"]] : [2, 1, [opening("tides")], []], what);
    const ask = async (more = {}) => {
      const run = (dryRun) => freeSpace(at.root, ref, { dryRun, keptVersions: false, sections: true, ...more }, { as, origin: dryRun ? "agent" : "human", correlationId: "step_1", parseYaml });
      const planned = await run(true);
      const freed = await run(false);
      for (const one of [planned, freed]) assert.deepEqual(validateUnitSpace("SpaceFreed", one), []);
      assert.deepEqual([freed.sections, freed.bytes], [planned.sections, planned.bytes], what);
      const { again, ...said } = freed.sections;
      return said;
    };
    const there = () => [[at.episode, "cup"], [at.episode, "opening"], [waves, "opening"]].map(([dir, id]) => existsSync(path.join(dir, `output/sections/${id}.mp4`)));
    const each = [{ ...opening("tides"), why: "cited" }, ...(more ? [{ ...opening("waves"), why: "unread" }] : [])];
    assert.deepEqual(await ask(), { files: 1, bytes: 3, kept: { files: each.length, bytes: 7 * each.length, each }, citedByCut: 0, cited: [], unread: more ? ["lessons/physics/waves"] : [] }, what);
    assert.deepEqual(there(), [false, true, true], what);
    const all = await ask({ citedSections: true });
    assert.deepEqual([all.files, all.kept, all.citedByCut, all.cited], [each.length, { files: 0, bytes: 0, each: [] }, more ? null : 1, [opening("tides")]], what);
    assert.deepEqual(there(), [false, false, !more], what);
  }
});
