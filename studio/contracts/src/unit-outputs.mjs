// ---------------------------------------------------------------------------
// What a tool makes, put in its unit as history keeps it (ADR-0088)
// ---------------------------------------------------------------------------
// A tool writes nothing in a unit while it works: what it makes, and the
// records it writes beside it, are made elsewhere (in memory, or in a hidden
// folder of the unit: `withStaging`) and put in place at the end, in one call
// (`placeOutputs`), by the function every change of a unit's file goes
// through (file-history.mjs). So what they replace is kept, each has its line
// in the journal, the lines of one run share its id, and a run that fails or
// is stopped leaves the unit as it was.
//
// `by` says who asked and which run it is: a tool reads both from its run
// (studio/agent/src/run-context.ts) and hands them to whatever writes for it.
// Without one it is who the gateway's request in progress is made for
// (write-ledger.mjs: a stage a person executes), else the agent, and the call a
// step of its own.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import { statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { changeTogether, deleteFile, keepContents, overlapOf, revisionOf, writeFiles } from "./file-history.mjs";
import { engineFolder, makeEngineFolder } from "./engine-folder.mjs";
import { STAGING_DIR } from "./engine-records.mjs";
import { entryLockIn, placeIn, recordTouched } from "./file-place.mjs";
import { revisionOfFile } from "./file-revisions.mjs";
import { EPISODES_CONTAINER, FILM_MANIFEST, SCENES_CONTAINER, SELF, SERIES_CONTAINER, SHOTS_CONTAINER, WORKSPACE_DIR } from "./layout.mjs";
import { LOCK_TTL_MS, readLock, renewLock, takeLock } from "./lock-file.mjs";
import { keepRecovered } from "./recovered.mjs";
import { isStepId, newStepId } from "./step-id.mjs";
import { askedBy } from "./write-ledger.mjs";

export { isStepId, newStepId };

const isFilm = (dir) => {
  try {
    return statSync(path.join(dir, FILM_MANIFEST)).isFile();
  } catch {
    return false;
  }
};

/** The folders that tell a channel from a folder of work of no library. */
const OF_A_CHANNEL = [SERIES_CONTAINER, "sources", "references", "research", WORKSPACE_DIR];

const isFolder = (dir) => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The library a folder of work is in, and the unit it is: null for a folder
 * that is no unit (a channel, a series, a channel's source), whose files are
 * said in the journal of the channel or the series they belong to
 * (file-history.mjs `say`). Read from the layout, from the folder up; a folder that is in no
 * library stands for one of its own.
 */
export function whereUnitIs(dir) {
  const at = path.resolve(dir);
  const up = (n) => path.resolve(at, ...Array(n).fill(".."));
  const name = (n) => path.basename(up(n));
  if (name(1) === EPISODES_CONTAINER && name(3) === SERIES_CONTAINER) return { root: up(5), unit: { channel: name(4), series: name(2), episode: name(0) } };
  if (name(1) === SHOTS_CONTAINER && name(3) === SCENES_CONTAINER) return { root: up(5), unit: { channel: name(4), series: name(2), episode: name(0) } };
  if (name(1) === SCENES_CONTAINER && isFilm(up(2))) return { root: up(3), unit: { channel: name(2), series: name(0), episode: SELF } };
  if (isFilm(at)) return { root: up(1), unit: { channel: name(0), series: SELF, episode: SELF } };
  if (name(1) === "sources") return { root: up(3), unit: null };
  // A series, and a channel, told by any folder a channel has: in their library all the same, whose locks their files are held by.
  if (name(1) === SERIES_CONTAINER) return { root: up(3), unit: null };
  if (OF_A_CHANNEL.some((folder) => isFolder(path.join(at, folder)))) return { root: up(1), unit: null };
  return { root: at, unit: null };
}

const WORDS = {
  "no-unit": () => "its unit is not in the library",
  record: ({ hit }) => `it is a record only the engine writes (${hit.record})`,
  outside: () => "it leads out of its unit through a symbolic link",
  "not-a-file": () => "no file can be there: a folder has its name, or a file has the name of one of its folders",
  unfinished: ({ step, waiting }) => (waiting ? `${waiting} steps that were stopped wait to be finished in its unit, which keeps no more: finish the oldest, ${step}, first` : `the step ${step} was stopped before it was made whole, and is over it: finish it first`),
  busy: ({ why }) => why ?? "another request or process is changing it and it did not come free: try again",
  stale: ({ stale }) => stale.message,
  "too-large": ({ size, limit }) => `it is ${size} bytes, over the ${limit} it may be`,
  exists: () => "something is there already",
  overlap: ({ path: named, other }) => (named === other ? "it was given twice" : `it and ${other} cannot both be written: they are one file, or one is a folder the other is in`),
  root: () => "it is the unit's own folder",
  "not-empty": () => "it is a folder that holds something",
};

/** What became of files that could not be put in place, each by its name: kept, and where, or not. */
export const describeRescued = (rescued) => rescued.map((file) => (file.at === null ? `${file.path} is NOT kept (${file.why})` : `${file.path} is kept at ${file.at}`)).join(", ");

/**
 * What a tool made, or a file it had to take away, was not put in place.
 * Nothing of that call was but the files `written` names: placed, or taken
 * away, and in the journal. `rescued` is what became of each of the others, of
 * a call that asked for them to be kept (`rescue`): where it is, or that it is
 * nowhere. The words say each, and never "kept" of what was not.
 */
export class OutputRefused extends Error {
  constructor(refusal, { written = [], removing = false, rescued = [], cause } = {}) {
    const why = refusal.outcome === "failed" ? cause.message : WORDS[refusal.outcome]?.(refusal) ?? refusal.outcome;
    const said = [`${refusal.path} was not ${removing ? "taken away" : "written"}: ${why}`];
    if (written.length > 0) said.push(`only part of the step was made, before it: ${written.join(", ")}`);
    if (rescued.length > 0) said.push(describeRescued(rescued));
    super(said.join("; "), cause === undefined ? undefined : { cause });
    this.name = "OutputRefused";
    this.code = `OUTPUT_${refusal.outcome.toUpperCase().replaceAll("-", "_")}`;
    this.refusal = refusal;
    this.written = written;
    this.rescued = rescued;
  }
}

function historyFor(dir, by = {}) {
  const where = whereUnitIs(dir);
  const { root, unit } = where.unit || by.library === undefined ? where : { root: path.resolve(by.library), unit: null };
  return {
    root, unit, levelDir: path.resolve(dir),
    origin: by.origin ?? askedBy() ?? "agent", writer: by.writer ?? "pi", correlationId: by.correlationId ?? newStepId(),
    warn: by.warn ?? ((message) => console.warn(message)), signal: by.signal, ...(by.waitMs === undefined ? {} : { waitMs: by.waitMs }), placed: by.placed, recovered: by.recovered, lost: by.lost, run: by.run,
  };
}

/** Whether a file holds already what it is to hold: made again and found the same, it is no change. */
async function isAlready(dir, { path: at, content, temporary, expected }) {
  if (expected !== undefined) return false;
  const target = path.resolve(dir, at);
  const there = await fs.lstat(target).catch(() => null);
  if (!there?.isFile()) return false;
  const size = temporary === undefined ? Buffer.byteLength(content) : await fs.stat(temporary).then((stat) => stat.size);
  if (there.size !== size) return false;
  return (await revisionOfFile(target)) === (temporary === undefined ? revisionOf(content) : await revisionOfFile(temporary));
}

/** Why files cannot all be put, and `remove` taken away, in one step; null when they can. */
async function refusedTogether(history, files, remove) {
  const taken = [];
  for (const gone of remove) {
    const target = path.resolve(history.levelDir, gone);
    const hit = await recordTouched(history.levelDir, target, gone, { root: history.root, origin: history.origin, persons: history.origin !== "human", tree: true });
    if (hit) return { outcome: "record", path: gone, hit };
    if (!(await placeIn(history.root, history.levelDir, target))) return { outcome: "outside", path: gone };
    if ((await fs.lstat(target).catch(() => null))?.isDirectory()) return { outcome: "not-a-file", path: gone };
    taken.push({ named: gone, lock: await entryLockIn(history.levelDir, target) });
  }
  const put = [];
  for (const { path: named } of files) {
    const place = await placeIn(history.root, history.levelDir, path.resolve(history.levelDir, named));
    if (place) put.push({ named, lock: place.lock }); // one that leads out is refused as it is written
  }
  return overlapOf([...put, ...taken]);
}

/**
 * Put files in the unit at `dir`, in the order given, each kept, placed and
 * journaled (`writeFiles`); then take away those of `remove` that are there.
 * All are decided before any is written. One that holds the same already is
 * left as it is: nothing changed, so nothing is kept or said. Whatever stops
 * it is thrown as OutputRefused, a system's error too (`cause`), which says
 * what of the step was made.
 *
 * With `rescue`, for what was paid or slow to make, the files that could not
 * be put in place are kept in its `.cache/recovered/`, and the error says where.
 *
 * One of `remove` is its path, or `{ path, expected }`: taken away only while it
 * is at that revision, asked under the file's lock. One changed since, or gone,
 * is refused (`stale`).
 */
export async function placeOutputs(dir, files, by, { remove: asked = [], rescue = false } = {}) {
  const removing = asked.map((one) => (typeof one === "string" ? { path: one } : one));
  const remove = removing.map((one) => one.path);
  const history = historyFor(dir, by);
  const given = files.map(({ content, ...file }) => ({ ...file, ...(content === undefined ? {} : { content: Buffer.isBuffer(content) ? content : Buffer.from(content) }) }));
  const written = [];
  const placed = [];
  const stop = async (refusal, options) => {
    const left = given.filter((file) => !placed.includes(file.path));
    const rescued = rescue && left.length > 0 ? await keepAside(history, left) : [];
    throw new OutputRefused(refusal, { ...options, written, rescued });
  };
  let result;
  let at = given[0]?.path ?? remove[0] ?? "";
  try {
    await fs.mkdir(history.levelDir, { recursive: true });
    for (const file of given) {
      at = file.path;
      await isStagedHere(history.levelDir, file);
    }
    at = given[0]?.path ?? remove[0] ?? "";
    const refusal = await refusedTogether(history, given, remove);
    if (refusal) result = refusal;
    else {
      const changes = [];
      for (const file of given) if (!(await isAlready(history.levelDir, file))) changes.push(file);
      result = changes.length > 0 ? await writeFiles(history, changes) : { outcome: "written", files: [] };
    }
  } catch (cause) {
    for (const file of cause.step?.written ?? []) { placed.push(file.path); written.push(file.key); }
    return stop({ outcome: "failed", path: cause.step?.path ?? at }, { cause });
  }
  for (const file of result.files ?? result.written ?? []) { placed.push(file.path); written.push(file.key); }
  if (result.outcome !== "written") return stop(result);
  placed.push(...given.map((file) => file.path)); // those that were the same already too
  for (const { path: gone, expected } of removing) {
    at = gone;
    let taken;
    try {
      taken = await deleteFile(history, { path: gone, ...(expected === undefined ? {} : { expected }) });
    } catch (cause) {
      return stop({ outcome: "failed", path: at }, { cause, removing: true });
    }
    if (taken.outcome === "deleted") written.push(path.relative(history.levelDir, path.resolve(history.levelDir, gone)).split(path.sep).join("/"));
    else if (taken.outcome !== "missing") return stop(taken, { removing: true });
  }
  return result.files;
}

/**
 * Keep files of the unit at `dir`, one of several results of a run, among the
 * kept versions of the files they are, and put none in place (ADR-0106).
 * Answers the id each is kept under. What cannot be kept so is kept in
 * `.cache/recovered/`, and the error says where, as of what cannot be placed.
 */
export async function keepOutputs(dir, files, by) {
  const history = historyFor(dir, by);
  const inUnit = files.map(({ path: at, content }) => ({ path: path.relative(history.levelDir, path.resolve(history.levelDir, at)).split(path.sep).join("/"), content: Buffer.from(content) }));
  const stop = async (refusal, cause) => { throw new OutputRefused(refusal, { cause, rescued: await keepAside(history, inUnit) }); };
  let kept;
  try {
    kept = await keepContents(history, inUnit);
  } catch (cause) {
    return stop({ outcome: "failed", path: inUnit[0]?.path ?? "" }, cause);
  }
  return kept.outcome === "kept" ? kept.files : stop(kept);
}

/** Put files kept so (`keepOutputs`) in place, together or not at all, as the step they were made in. */
export const putKept = (dir, kept, by) => changeOutputs(dir, kept.map(({ path: at, id }) => ({ path: at, put: { id } })), by, "result");

/** Change files of the unit at `dir` together or not at all (`changeTogether`), as a step of the kind `what`. Throws OutputRefused, with nothing changed. */
export async function changeOutputs(dir, changes, by, what) {
  let put;
  try {
    put = await changeTogether(historyFor(dir, by), changes, { what });
  } catch (cause) {
    throw new OutputRefused({ outcome: "failed", path: changes[0]?.path ?? "" }, { cause });
  }
  if (put.outcome !== "changed" && put.outcome !== "same") throw new OutputRefused(put);
}

/** Keep files that cannot be put in their unit (recovered.mjs); what became of each. */
export const rescueOutputs = (dir, files, by) => keepAside(historyFor(dir, by), files);

async function keepAside(history, files) {
  const known = []; // by its bytes: whoever paid for it knows it by them (`recovered`, `lost`)
  for (const file of files) {
    try {
      // What was staged is taken from the unit's own `.making`, or not at all.
      await isStagedHere(history.levelDir, file);
      known.push({ file, revision: file.temporary === undefined ? revisionOf(file.content) : await revisionOfFile(file.temporary) });
    } catch (error) {
      known.push({ file, why: error.message });
    }
  }
  const whole = known.filter((one) => one.why === undefined);
  const kept = await keepRecovered({ root: history.root, dir: history.levelDir, run: history.run, step: history.correlationId }, whole.map((one) => one.file));
  whole.forEach((one, i) => { one.rescued = kept[i]; });
  return known.map(({ file, revision, why, rescued = { path: file.path, at: null, why } }) => {
    const inUnit = path.relative(history.levelDir, path.resolve(history.levelDir, file.path)).split(path.sep).join("/");
    const said = { ...rescued, path: inUnit };
    if (said.at === null) history.lost?.({ path: inUnit, revision, why: said.why });
    else history.recovered?.(fromRoot(history.root, said.at), revision);
    return said;
  });
}

/** A place as the library names it; one outside it (the system's temporary folder), as the machine does. */
const fromRoot = (root, at) => {
  const below = path.relative(root, at);
  return below.startsWith("..") || path.isAbsolute(below) ? at : below.split(path.sep).join("/");
};

/**
 * Do `work` with `files` made already and not yet in place: when it fails,
 * those that are still there are kept (recovered.mjs), and the error says so
 * of each. For what took a machine or an hour to make, between its making and
 * its placing.
 */
export async function orRescue(dir, files, by, work) {
  try {
    return await work();
  } catch (error) {
    const at = (file) => path.resolve(dir, file.path);
    const said = new Set((error.rescued ?? []).map(at));
    const still = await Promise.all(files.map((file) => !said.has(at(file)) && (file.temporary === undefined || fs.lstat(file.temporary).then(() => true, () => false))));
    const left = files.filter((_file, i) => still[i]);
    if (left.length > 0) error.message += `; ${describeRescued(await rescueOutputs(dir, left, by))}`;
    throw error;
  }
}

// ── Where a tool at work makes things ───────────────────────────────────────
// `<unit>/.making/<id>/`, a record only the engine writes, and `<id>.lock`
// beside it, a lock file (lock-file.mjs) its owner renews. The id is made here
// and nothing a caller gives is in it. The folder is looked at each time it is
// used, and a link is refused (engine-folder.mjs).
//
// Whoever starts work in the unit removes what a dead owner left, and nothing
// else: a name of the shape made here, in the unit's own `.making`, whose lock
// says who made it, that it lapsed, and that the owner's process is gone (a
// program run in the owner's own thread stops it from renewing for as long as
// it runs, so a lapsed lease is not enough). What cannot be proven is left,
// and said once.

/** The owners at work in this process: a process id is given again, to this one too. */
const atWork = new Set();

/** How long past its lease the work of another machine is left: its process cannot be asked for. */
const ELSEWHERE_MS = 24 * 60 * 60 * 1000;

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
};

const STAGING_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Whether the owner a lock names is `alive`, `dead`, or cannot be told (`unknown`: no lock, one that is a link, or one that does not say). */
async function ownerOf(lock) {
  if (!(await fs.lstat(lock).catch(() => null))?.isFile()) return "unknown";
  const held = await readLock(lock);
  const [, pid, host] = /^(\d+)@(.*)$/.exec(held?.resource ?? "") ?? [];
  if (pid === undefined || Number.isNaN(held.until)) return "unknown";
  if (held.until > Date.now()) return "alive";
  if (host !== os.hostname()) return Date.now() - held.until > ELSEWHERE_MS ? "dead" : "alive";
  return (Number(pid) === process.pid ? atWork.has(held.token) : isRunning(Number(pid))) ? "alive" : "dead";
}

/** What was left because nobody could say whose it is, said once by this process. */
const left = new Set();

/** Say once, of something in a `.making`, why it is left there. */
function leave(at, why) {
  if (left.has(at)) return;
  left.add(at);
  console.warn(`${at} is left as it is: ${why}`);
}

/**
 * Remove what dead owners left in the unit's `.making`, and say what is left
 * there. Only a `.making` that is a link stops the tool that asks: a leftover
 * that cannot be read or removed is said and left, and one that is gone by the
 * time it is looked at was another tool's, which ended.
 */
async function sweep(unit) {
  const making = await engineFolder(unit, STAGING_DIR);
  if (!making) return;
  const names = await fs.readdir(making).catch(() => []);
  for (const id of new Set(names.map((name) => name.replace(/\.lock$/, "")))) {
    const at = path.join(making, id);
    try {
      await sweepOne(unit, id, at);
    } catch (error) {
      if (error.code === "ENGINE_FOLDER") throw error;
      if (error.code !== "ENOENT") leave(at, `what a tool that ended left there could not be removed (${error.message})`);
    }
  }
}

async function sweepOne(unit, id, at) {
  const lock = `${at}.lock`;
  const owner = STAGING_ID.test(id) ? await ownerOf(lock) : "unknown";
  if (owner === "alive") return;
  if (owner === "dead") {
    // Looked at again just before: a link put there since is not gone through.
    if (await engineFolder(unit, STAGING_DIR)) await fs.rm(at, { recursive: true, force: true });
    if (await engineFolder(unit, STAGING_DIR)) await fs.rm(lock, { force: true });
    return;
  }
  // One that began while this looked has a whole lock by the time its folder is
  // there; one that ended is gone, its folder before its lock. Neither is said.
  const there = () => fs.lstat(at).catch(() => null);
  if (await there() && (!STAGING_ID.test(id) || await ownerOf(lock) === "unknown") && await there()) leave(at, "nothing says which tool made it, or that it has ended. Remove it by hand if it is nobody's");
}

/** Take a place of its own in a unit's `.making`, its lock first: its folder is never there without one. */
async function takeStaging(unit) {
  const id = randomUUID();
  for (let tries = 0; ; tries++) {
    const making = await makeEngineFolder(unit, STAGING_DIR);
    try {
      const lock = await takeLock(path.join(making, `${id}.lock`), `${process.pid}@${os.hostname()}`);
      atWork.add(lock.token);
      return { lock, staging: path.join(making, id) };
    } catch (error) {
      if (error.code !== "ENOENT" || tries === 9) throw error; // the last to leave removed the folder meanwhile
    }
  }
}

/** Refuse a staged file whose way from the unit goes through a link: it is not what the tool made. */
async function isStagedHere(levelDir, { temporary }) {
  if (temporary === undefined) return;
  const names = path.relative(levelDir, path.dirname(path.resolve(temporary))).split(path.sep);
  if (names[0] === STAGING_DIR) await engineFolder(levelDir, ...names);
}

/**
 * Take a folder of the unit for what a program writes itself: on the unit's
 * file system, so that putting a file in place moves it and copies nothing;
 * no listing shows it, no watcher says it and no route changes it. Answers it
 * with `close`, which removes it. Throws EngineFolderRefused, and leaves
 * nothing, when the unit's `.making` is a link; and the system's error when
 * nothing can be written there: a tool that pays takes it first. A file in it
 * has a name of the tool's own, never a parameter's: the name it was asked by
 * is where it is put, which is guarded, and not where it is made.
 */
export async function openStaging(dir) {
  const unit = path.resolve(dir);
  await fs.mkdir(unit, { recursive: true });
  await sweep(unit);
  const { lock, staging } = await takeStaging(unit);
  const renewing = setInterval(() => void renewLock(lock).catch(() => undefined), LOCK_TTL_MS / 3);
  renewing.unref();
  const close = async () => {
    clearInterval(renewing);
    atWork.delete(lock.token);
    // Not through a link put there meanwhile. The lock goes last, and only once the folder is gone: left, the next sweep knows whose it was.
    await engineFolder(unit, STAGING_DIR).then(async (making) => {
      if (!making) return;
      await fs.rm(staging, { recursive: true, force: true });
      await fs.rm(lock.file, { force: true });
      await fs.rmdir(making).catch(() => undefined); // others at work in it
    }).catch((error) => console.warn(`what was made in ${staging} could not be removed: ${error.message}`));
  };
  try {
    await fs.mkdir(staging);
    const proof = path.join(staging, "proof");
    await fs.writeFile(proof, "it can be written here\n");
    await fs.rm(proof);
  } catch (error) {
    await close();
    throw error;
  }
  return { staging, close };
}

/** Do `work` with a folder of the unit (`openStaging`), removed after, whatever came of the work. */
export async function withStaging(dir, work) {
  const { staging, close } = await openStaging(dir);
  try {
    return await work(staging);
  } finally {
    await close();
  }
}

/** A folder of its own in one that is open, for a tool that keeps the whole until it ends; refused when a link has come on its way. */
export async function stagingIn(dir, staging) {
  await engineFolder(dir, STAGING_DIR, path.basename(staging));
  const within = path.join(staging, randomUUID());
  await fs.mkdir(within);
  return within;
}

/**
 * Move a file a tool staged into a cache of its unit, the folder `names` of
 * it, over what has its name there: for what can be made again at no cost,
 * of which nothing is kept and nothing said. Neither its way from `.making`
 * nor its way there may go through a link. Answers where it is.
 */
export async function cacheOutput(dir, temporary, ...names) {
  const unit = path.resolve(dir);
  await isStagedHere(unit, { temporary });
  const at = path.join(await makeEngineFolder(unit, ...names), path.basename(temporary));
  await fs.rename(temporary, at);
  return at;
}

/** Every file under `from`, as files to put under `to`: what a program left in a staged folder, whole. */
export async function stagedFiles(from, to) {
  const found = [];
  const walk = async (at, below) => {
    for (const entry of (await fs.readdir(at, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) await walk(path.join(at, entry.name), [...below, entry.name]);
      else if (entry.isFile()) found.push({ path: path.join(to, ...below, entry.name), temporary: path.join(at, entry.name) });
    }
  };
  await walk(from, []);
  return found;
}
