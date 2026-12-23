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
// Without one it is the agent, and the call a step of its own.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import { statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { deleteFile, overlapOf, revisionOf, writeFiles } from "./file-history.mjs";
import { STAGING_DIR } from "./engine-records.mjs";
import { entryLockIn, placeIn, recordTouched } from "./file-place.mjs";
import { revisionOfFile } from "./file-revisions.mjs";
import { EPISODES_CONTAINER, FILM_MANIFEST, SCENES_CONTAINER, SELF, SERIES_CONTAINER, SHOTS_CONTAINER } from "./layout.mjs";
import { LOCK_TTL_MS, readLock, renewLock, takeLock } from "./lock-file.mjs";

/** An id for a step nobody named: an agent's call of a tool. */
export const newStepId = () => `step_${randomUUID()}`;

const isFilm = (dir) => {
  try {
    return statSync(path.join(dir, FILM_MANIFEST)).isFile();
  } catch {
    return false;
  }
};

/**
 * The library a folder of work is in, and the unit it is: null for a folder
 * that is no unit (a channel's source), whose files are kept and not
 * journaled. Read from the layout, from the folder up; a folder that is in no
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
  return { root: at, unit: null };
}

const WORDS = {
  "no-unit": () => "its unit is not in the library",
  record: ({ hit }) => `it is a record only the engine writes (${hit.record})`,
  outside: () => "it leads out of its unit through a symbolic link",
  "not-a-file": () => "no file can be there: a folder has its name, or a file has the name of one of its folders",
  busy: () => "another process is changing it and it did not come free: try again",
  stale: ({ stale }) => stale.message,
  "too-large": ({ size, limit }) => `it is ${size} bytes, over the ${limit} it may be`,
  exists: () => "something is there already",
  overlap: ({ path: named, other }) => (named === other ? "it was given twice" : `it and ${other} cannot both be written: they are one file, or one is a folder the other is in`),
  root: () => "it is the unit's own folder",
  "not-empty": () => "it is a folder that holds something",
};

/**
 * What a tool made, or a file it had to take away, was not put in place.
 * Nothing of that call was but the files `written` names: placed, or taken
 * away, and in the journal. `keptAt` is where the rest was put for the person
 * to have, of a call that asked for it (`rescue`).
 */
export class OutputRefused extends Error {
  constructor(refusal, { written = [], removing = false, keptAt = null, cause } = {}) {
    const why = refusal.outcome === "failed" ? cause.message : WORDS[refusal.outcome]?.(refusal) ?? refusal.outcome;
    const said = [`${refusal.path} was not ${removing ? "taken away" : "written"}: ${why}`];
    if (written.length > 0) said.push(`only part of the step was made, before it: ${written.join(", ")}`);
    if (keptAt) said.push(`what was made is not lost, it is kept at ${keptAt.join(", ")}`);
    super(said.join("; "), cause === undefined ? undefined : { cause });
    this.name = "OutputRefused";
    this.code = `OUTPUT_${refusal.outcome.toUpperCase().replaceAll("-", "_")}`;
    this.refusal = refusal;
    this.written = written;
    this.keptAt = keptAt;
  }
}

function historyFor(dir, by = {}) {
  const { root, unit } = whereUnitIs(dir);
  return {
    root, unit, levelDir: path.resolve(dir),
    origin: by.origin ?? "agent", writer: by.writer ?? "pi", correlationId: by.correlationId ?? newStepId(),
    warn: by.warn ?? ((message) => console.warn(message)), signal: by.signal, placed: by.placed,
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
    const hit = await recordTouched(history.levelDir, target, gone, { tree: true });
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
 * be put in place are kept outside the unit, and the error says where.
 */
export async function placeOutputs(dir, files, by, { remove = [], rescue = false } = {}) {
  const history = historyFor(dir, by);
  const given = files.map(({ content, ...file }) => ({ ...file, ...(content === undefined ? {} : { content: Buffer.isBuffer(content) ? content : Buffer.from(content) }) }));
  const written = [];
  const placed = [];
  const stop = async (refusal, options) => {
    const left = given.filter((file) => !placed.includes(file.path));
    const keptAt = rescue && left.length > 0 ? await keepOutside(history, left) : null;
    throw new OutputRefused(refusal, { ...options, written, keptAt });
  };
  let result;
  let at = given[0]?.path ?? remove[0] ?? "";
  try {
    await fs.mkdir(history.levelDir, { recursive: true });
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
  for (const gone of remove) {
    at = gone;
    let taken;
    try {
      taken = await deleteFile(history, { path: gone });
    } catch (cause) {
      return stop({ outcome: "failed", path: at }, { cause, removing: true });
    }
    if (taken.outcome === "deleted") written.push(path.relative(history.levelDir, path.resolve(history.levelDir, gone)).split(path.sep).join("/"));
    else if (taken.outcome !== "missing") return stop(taken, { removing: true });
  }
  return result.files;
}

/** The folder of a library where what could not be put in its unit is kept: no channel, by its name (listed.ts, units.ts). */
const RESCUED_DIR = "_recovered";

/**
 * Keep files that could not be put in their unit somewhere a person finds
 * them: beside the library's channels, else where the system keeps temporary
 * files. Answers where each is; one that can be kept nowhere is left out.
 */
export const rescueOutputs = (dir, files, by) => keepOutside(historyFor(dir, by), files);

async function keepOutside(history, files) {
  const kept = [];
  for (const file of files) {
    const below = path.relative(history.levelDir, path.resolve(history.levelDir, file.path));
    for (const place of [path.join(history.root, RESCUED_DIR), path.join(os.tmpdir(), "sergio-recovered")]) {
      const at = path.join(place, history.correlationId, below.split(path.sep).includes("..") || path.isAbsolute(below) ? path.basename(below) : below);
      try {
        await fs.mkdir(path.dirname(at), { recursive: true });
        if (file.temporary === undefined) await fs.writeFile(at, file.content);
        else await fs.rename(file.temporary, at).catch(() => fs.copyFile(file.temporary, at, fs.constants.COPYFILE_FICLONE));
        kept.push(at);
        break;
      } catch { await fs.rm(at, { force: true }).catch(() => undefined); /* the next place */ }
    }
  }
  return kept.length > 0 ? kept : null;
}

// ── Where a tool at work makes things ───────────────────────────────────────
// `<unit>/.making/<id>/`, a record only the engine writes, and `<id>.lock`
// beside it, a lock file (lock-file.mjs) its owner renews: whoever starts work
// in the unit removes what a dead owner left, and nothing else. A program run
// in the owner's own thread stops it from renewing for as long as it runs, so
// a lease that lapsed is not enough: the owner's process must be gone too.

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

async function ownerIsDead(lock) {
  const held = await readLock(lock);
  if (!held) return true;
  const until = Number.isNaN(held.until) ? await fs.stat(lock).then((at) => at.mtimeMs + LOCK_TTL_MS, () => 0) : held.until;
  if (until > Date.now()) return false;
  const [, pid, host] = /^(\d+)@(.*)$/.exec(held.resource ?? "") ?? [];
  if (pid === undefined) return true;
  if (host !== os.hostname()) return Date.now() - until > ELSEWHERE_MS;
  return Number(pid) === process.pid ? !atWork.has(held.token) : !isRunning(Number(pid));
}

/** Remove what dead owners left in a unit's folder of work. */
async function sweep(making) {
  const names = await fs.readdir(making).catch(() => []);
  for (const id of new Set(names.map((name) => name.replace(/\.lock(\.reclaim)?$/, "")))) {
    const lock = path.join(making, `${id}.lock`);
    if (!(await ownerIsDead(lock).catch(() => false))) continue;
    await fs.rm(path.join(making, id), { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(lock, { force: true }).catch(() => undefined);
  }
}

/** Take a place of its own in a unit's folder of work, its lock first: a folder with none is a dead owner's. */
async function takeStaging(making) {
  const id = randomUUID();
  for (let tries = 0; ; tries++) {
    await fs.mkdir(making, { recursive: true });
    try {
      const lock = await takeLock(path.join(making, `${id}.lock`), `${process.pid}@${os.hostname()}`);
      atWork.add(lock.token);
      return { lock, staging: path.join(making, id) };
    } catch (error) {
      if (error.code !== "ENOENT" || tries === 9) throw error; // the last to leave removed the folder meanwhile
    }
  }
}

/**
 * Do `work` with a folder of the unit for what a program writes itself: on
 * the unit's file system, so that putting a file in place moves it and copies
 * nothing; no listing shows it, no watcher says it and no route changes it;
 * removed after, whatever came of the work.
 */
export async function withStaging(dir, work) {
  const making = path.join(path.resolve(dir), STAGING_DIR);
  await sweep(making);
  const { lock, staging } = await takeStaging(making);
  const renewing = setInterval(() => void renewLock(lock).catch(() => undefined), LOCK_TTL_MS / 3);
  renewing.unref();
  try {
    await fs.mkdir(staging, { recursive: true });
    return await work(staging);
  } finally {
    clearInterval(renewing);
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(lock.file, { force: true }).catch(() => undefined);
    atWork.delete(lock.token);
    await fs.rmdir(making).catch(() => undefined); // others at work in it
  }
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
