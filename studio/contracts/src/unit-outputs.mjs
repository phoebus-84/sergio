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
import * as path from "node:path";
import { deleteFile, revisionOf, writeFiles } from "./file-history.mjs";
import { revisionOfFile } from "./file-revisions.mjs";
import { EPISODES_CONTAINER, FILM_MANIFEST, SCENES_CONTAINER, SELF, SERIES_CONTAINER, SHOTS_CONTAINER } from "./layout.mjs";
import { temporaryFor, temporaryOf } from "./write-temporary.mjs";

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
};

/** What a tool made, or a file it had to take away, was not put in place: nothing of that call was, but for the files `written` names. */
export class OutputRefused extends Error {
  constructor(refusal) {
    const written = refusal.written?.length ? ` (written before it: ${refusal.written.map((file) => file.key).join(", ")})` : "";
    super(`${refusal.path} was not written: ${WORDS[refusal.outcome]?.(refusal) ?? refusal.outcome}${written}`);
    this.name = "OutputRefused";
    this.code = `OUTPUT_${refusal.outcome.toUpperCase().replaceAll("-", "_")}`;
    this.refusal = refusal;
  }
}

function historyFor(dir, by = {}) {
  const { root, unit } = whereUnitIs(dir);
  return {
    root, unit, levelDir: path.resolve(dir),
    origin: by.origin ?? "agent", writer: by.writer ?? "pi", correlationId: by.correlationId ?? newStepId(),
    warn: by.warn ?? ((message) => console.warn(message)),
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

/**
 * Put files in the unit at `dir`, in the order given, each kept, placed and
 * journaled (`writeFiles`); then take away those of `remove` that are there.
 * All are decided before any is written. One that holds the same already is
 * left as it is: nothing changed, so nothing is kept or said. Throws
 * OutputRefused.
 */
export async function placeOutputs(dir, files, by, { remove = [] } = {}) {
  const history = historyFor(dir, by);
  await fs.mkdir(history.levelDir, { recursive: true });
  const changes = [];
  for (const { content, ...given } of files) {
    const file = { ...given, ...(content === undefined ? {} : { content: Buffer.isBuffer(content) ? content : Buffer.from(content) }) };
    if (!(await isAlready(history.levelDir, file))) changes.push(file);
  }
  const placed = changes.length > 0 ? await writeFiles(history, changes) : { outcome: "written", files: [] };
  if (placed.outcome !== "written") throw new OutputRefused(placed);
  for (const gone of remove) {
    const result = await deleteFile(history, { path: gone });
    if (result.outcome !== "deleted" && result.outcome !== "missing") throw new OutputRefused(result);
  }
  return placed.files;
}

/** How old a hidden folder is before it is one that a stopped process left. */
const LEFT_AFTER_MS = 24 * 60 * 60 * 1000;

/** Remove the hidden folders of work that stopped processes left in a unit. */
async function sweep(dir) {
  for (const name of await fs.readdir(dir).catch(() => [])) {
    const left = temporaryOf(name);
    if (left?.of !== STAGING || left.what !== "write") continue;
    const at = path.join(dir, name);
    const stat = await fs.stat(at).catch(() => null);
    if (stat?.isDirectory() && Date.now() - stat.mtimeMs > LEFT_AFTER_MS) await fs.rm(at, { recursive: true, force: true }).catch(() => undefined);
  }
}

const STAGING = "making";

/**
 * Do `work` with a hidden folder of the unit, for what a program writes
 * itself: on the unit's file system, so that putting a file in place moves it
 * and copies nothing; seen by no listing and no watcher; removed after,
 * whatever came of the work.
 */
export async function withStaging(dir, work) {
  const unit = path.resolve(dir);
  await fs.mkdir(unit, { recursive: true });
  await sweep(unit);
  const staging = temporaryFor(path.join(unit, STAGING));
  await fs.mkdir(staging);
  try {
    return await work(staging);
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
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
