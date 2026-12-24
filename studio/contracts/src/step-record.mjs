// ---------------------------------------------------------------------------
// What a step of several files is about to do, written before it does it
// ---------------------------------------------------------------------------
// Files of a unit are changed together (file-history.mjs, changeTogether,
// ADR-0106), and what puts each in place is a rename: no file system makes
// several at once. So before the first, the step is written down here: every
// file, what it held, what it is to hold and where those bytes are. It goes
// once the last is made and the journal says them all. One that is still there,
// with nobody at work on it, is a step a process was stopped in: which of its
// files are made and which it owes is told by what each holds now, and it can
// be finished from what is written here alone.
//
// `<unit>/journal/steps/<name>.json`, and beside it `<name>.<n>`, the contents
// that are kept nowhere else. An engine's record: no file route changes it, and
// freeing space keeps the versions it names (unit-space.mjs). `journal/` may be
// a link that stays in the unit, as the journal's writer follows one; one that
// leads out is refused, and `steps/` is the engine's own folder.
//
// The steps of a unit are made one at a time, under a lock on this folder. So
// whoever holds it knows that what is here was left: what is no whole record,
// and no record's content, is removed then, and the records are bounded.
//
// A record is read back from a place anyone with a shell can write. It is held
// whole to its schema, and its paths to the unit, before anything of it is told
// or done; one that does not hold is `unreadable`: told by its name, and dropped
// when a person says so.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import { createHash } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "./disk.mjs";
import { EngineFolderRefused, engineFolder, makeEngineFolder } from "./engine-folder.mjs";
import { engineRecordIn } from "./engine-records.mjs";
import { placeIn, realPathOf } from "./file-place.mjs";
import { revisionFile, revisionOfFile } from "./file-revisions.mjs";
import { LOCK_TTL_MS } from "./lock-file.mjs";
import { PATH_LINK_ESCAPE, guardPath } from "./path-guard.mjs";
import { temporaryFor } from "./write-temporary.mjs";

/** The most steps left undone that a unit keeps: past it, those that can be finished no more go first, the oldest first. */
export const MOST_LEFT = 50;
/** The largest record that is read: one of some thousands of files is a mebibyte. */
const MOST_BYTES = 8 * 1024 * 1024;

const NAME = /^[0-9a-f]{32}$/;
const nameOf = (step) => createHash("sha256").update(step).digest("hex").slice(0, 32);

// ── The record ──────────────────────────────────────────────────────────────

const revision = { oneOf: [{ type: "string", pattern: "^[0-9a-f]{16}$" }, { type: "null" }] };
const id = { oneOf: [{ type: "string", pattern: "^[^/\\\\]{1,200}$" }, { type: "null" }] };
const name = { type: "string", minLength: 1, maxLength: 1024 };
const closed = (properties) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const SCHEMA = closed({
  step: { type: "string", minLength: 1, maxLength: 200 },
  what: { enum: ["choice", "undo", "result", "take"] },
  unit: { oneOf: [closed({ channel: name, series: name, episode: name }), { type: "null" }] },
  origin: { enum: ["human", "agent"] },
  writer: { enum: ["pi", "gateway", "runtime", "human", "system"] },
  lines: { type: "array", maxItems: 4, items: closed({ type: { enum: ["result-chosen", "step-undone"] }, data: { type: "object" } }) },
  at: { type: "string", pattern: "^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$" },
  owner: { type: "string", pattern: "^\\d+@" },
  files: {
    type: "array", minItems: 1,
    items: closed({
      path: name, from: revision, to: revision, previous: id, restored: id,
      mode: { oneOf: [{ type: "integer", minimum: 0, maximum: 0o7777 }, { type: "null" }] },
      content: { oneOf: [{ type: "string", pattern: "^[0-9a-f]{32}\\.\\d+$" }, { type: "null" }] },
    }),
  },
});
let holds;

/**
 * Whether a file is one a step names: by the studio's one guard (ADR-0104), as
 * its path is on disk, and no record of the engine's. A folder on the way that
 * was made a link since is no fault of the record: its file is `changed`.
 */
async function isOwnPath(dir, at) {
  if (path.isAbsolute(at) || at.includes("\\") || path.posix.normalize(at) !== at || at === "." || engineRecordIn(at.split("/")) !== null) return false;
  const guard = await guardPath(dir, at, "its unit");
  return guard.allowed || guard.code === PATH_LINK_ESCAPE;
}

/** Whether a document is a whole record of the step its file is named by, in the unit at `dir`. */
async function isWhole(dir, doc, called) {
  holds ??= new Ajv2020({ strict: true }).compile(SCHEMA);
  const whole = holds(doc) && nameOf(doc.step) === called && new Set(doc.files.map((file) => file.path)).size === doc.files.length
    && doc.files.every((file) => file.from !== file.to && (file.from === null) === (file.previous === null)
      // What it is to hold is in one place: kept, or beside the record.
      && (file.to === null ? file.restored === null && file.content === null : (file.restored === null) !== (file.content === null))
      && (file.content === null || file.content.startsWith(`${called}.`)));
  if (!whole) return false;
  for (const file of doc.files) if (!(await isOwnPath(dir, file.path))) return false;
  return true;
}

// ── The folder ──────────────────────────────────────────────────────────────

/** Where the unit's steps are written, and the key of the lock on them. Throws EngineFolderRefused when `journal/` leads out of the unit. */
async function placeOfSteps(dir) {
  const guard = await guardPath(dir, "journal", "its unit");
  const [unit, journal] = [await realPathOf(path.resolve(dir)), await realPathOf(path.join(path.resolve(dir), "journal"))];
  if (!guard.allowed || journal === unit) throw new EngineFolderRefused(path.join(dir, "journal"));
  return { journal, lock: path.join(journal, "steps") };
}

/** The key of the lock the steps of a unit are made under; null when none can be, since their folder leads out of the unit. */
export async function stepsLock(dir) {
  try {
    const { journal, lock } = await placeOfSteps(dir);
    await engineFolder(journal, "steps");
    return lock;
  } catch (error) {
    if (error instanceof EngineFolderRefused) return null;
    throw error;
  }
}

async function folderOf(dir) {
  const { journal } = await placeOfSteps(dir);
  return engineFolder(journal, "steps");
}

/** Write down a step: its files each `{ path, from, to, previous, restored, mode, ready }`, where `ready` is what was made ready beside its place. Under the lock. */
export async function writeStep(dir, step) {
  const { journal } = await placeOfSteps(dir);
  await fs.mkdir(journal, { recursive: true });
  const folder = await makeEngineFolder(journal, "steps");
  const called = nameOf(step.step);
  const files = [];
  for (const [n, { ready, ...file }] of step.files.entries()) {
    // What is kept is found by its id; other bytes are nowhere but in the file made ready, which the next change removes.
    const content = ready !== undefined && file.restored === null ? `${called}.${n}` : null;
    if (content !== null) await fs.copyFile(ready, path.join(folder, content), fs.constants.COPYFILE_FICLONE);
    files.push({ ...file, content });
  }
  const at = path.join(folder, `${called}.json`);
  const temporary = temporaryFor(at);
  await fs.writeFile(temporary, JSON.stringify({ ...step, at: new Date().toISOString(), owner: `${process.pid}@${os.hostname()}`, files }, null, 2));
  await fs.rename(temporary, at);
}

/** The step is made, put back whole, or given up: its record goes first, so that its contents are never read without it. Under the lock. */
export async function dropStep(dir, step) {
  const folder = await folderOf(dir);
  if (!folder) return;
  const called = NAME.test(step) ? step : nameOf(step);
  await fs.rm(path.join(folder, `${called}.json`), { recursive: true, force: true });
  await clearSteps(dir);
}

/** Remove what is no record and no record's content: what a process stopped as it wrote, or removed, one left. Under the lock. */
export async function clearSteps(dir) {
  const folder = await folderOf(dir);
  if (!folder) return;
  const names = await fs.readdir(folder);
  const records = new Set(names.filter((one) => one.endsWith(".json")).map((one) => one.slice(0, -5)).filter((one) => NAME.test(one)));
  for (const one of names) if (!records.has(one.replace(/\.(?:json|\d+)$/, ""))) await fs.rm(path.join(folder, one), { recursive: true, force: true });
}

/**
 * What is written down in a unit: the whole records, each with the `folder` its
 * contents are in, and the names of those that cannot be read as one.
 */
export async function readSteps(dir) {
  const folder = await folderOf(dir);
  const found = { steps: [], unreadable: [] };
  for (const file of folder ? (await fs.readdir(folder)).filter((one) => one.endsWith(".json") && NAME.test(one.slice(0, -5))).sort() : []) {
    const called = file.slice(0, -5);
    let doc = null;
    try {
      const stat = await fs.lstat(path.join(folder, file));
      if (stat.isFile() && stat.size <= MOST_BYTES) doc = JSON.parse(await fs.readFile(path.join(folder, file), "utf-8"));
    } catch (error) {
      if (error.code === "ENOENT") continue; // made whole meanwhile
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (doc !== null && await isWhole(dir, doc, called)) found.steps.push({ ...doc, folder });
    else found.unreadable.push(called);
  }
  return found;
}

// ── What became of a step ───────────────────────────────────────────────────

/** The bytes a file of a step is to hold, by where they are now; null when they are not there, or are not those any more. */
export async function bytesOwed(store, step, { restored, content, to }) {
  const file = content === null ? (await revisionFile(store, restored))?.file : path.join(step.folder, content);
  if (!file) return null;
  const now = await fs.lstat(file).then((stat) => (stat.isFile() ? revisionOfFile(file) : null)).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return now === to ? file : null;
}

/**
 * What became of each file of a step, by what it holds: `done`; `owed`, still
 * as it was before; `lost`, owed, and what it is to hold is not kept any more;
 * or `changed` by something else since, or reached through a link now.
 */
export async function statesOf(root, dir, step) {
  const unit = await realPathOf(path.resolve(dir));
  const states = [];
  for (const file of step.files) {
    const at = path.join(unit, ...file.path.split("/"));
    const guard = await guardPath(unit, file.path, "its unit");
    const place = guard.allowed && guard.resolved === at ? await placeIn(root, dir, at) : null;
    if (!place || place.real !== at) {
      states.push({ path: file.path, state: "changed", now: null });
      continue;
    }
    const there = await fs.lstat(at).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    });
    const now = there === null ? null : there.isFile() ? await revisionOfFile(at) : undefined;
    const state = now === file.to ? "done" : now !== file.from ? "changed" : file.to === null || (await bytesOwed(place.store, step, file)) ? "owed" : "lost";
    states.push({ path: file.path, state, now: now ?? null });
  }
  return states;
}

export const canBeFinished = (states) => states.every(({ state }) => state === "done" || state === "owed");

/** The ids of the versions of a file that the steps left in its level name: put back by one, or what an undo of it would. */
export async function versionsNamed(dir, key) {
  let read;
  try {
    read = await readSteps(dir);
  } catch (error) {
    if (error instanceof EngineFolderRefused) return new Set(); // nothing is written there
    throw error;
  }
  return new Set(read.steps.flatMap((step) => step.files.filter((file) => file.path === key).flatMap(({ restored, previous }) => [restored, previous])));
}

const isWritten = ({ folder, step }) => fs.lstat(path.join(folder, `${nameOf(step)}.json`)).then(() => true, (error) => {
  if (error.code === "ENOENT") return false;
  throw error;
});

/** Whether whoever began a step may still be at it: its process is there, and it began no longer ago than a lock lives. */
function isAtWork({ owner, at }) {
  const [, pid, host] = /^(\d+)@(.*)$/.exec(owner);
  if (!(Date.now() - Date.parse(at) < LOCK_TTL_MS)) return false;
  if (host !== os.hostname()) return true;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

const WHAT = { choice: "The choice of a result", undo: "The undo of a step", result: "Putting the first of several results in place", take: "Registering a take" };

/** What a person is told of a step left undone: each file as it stands, and what comes next. */
function wordsOf(what, files) {
  const named = (state) => files.filter((file) => file.state === state).map((file) => file.path).join(", ");
  const SAYS = { done: "as it was to leave them", owed: "as they were before it", lost: "as they were before it, and what they were to hold is no longer kept", changed: "changed by something else since" };
  const stands = Object.entries(SAYS).filter(([state]) => named(state)).map(([state, says]) => `${says}: ${named(state)}`).join("; ");
  return `${WHAT[what]} was stopped before it was made whole. Its files stand so: ${stands}. ${canBeFinished(files)
    ? "It can be finished; until then no other result is chosen, and no step undone, over these files."
    : "It can be finished no more, and nothing is put back by itself: it is dropped when a person says so, or by the next result chosen, or step undone, over one of these files."}`;
}

/**
 * The steps of a unit a process was stopped in, oldest first: what each was,
 * who asked, each file's state, and what a person is told (`message`).
 * `finishable` while every file is made or can be. A record that cannot be read
 * is told by its name (`unreadable`), with nothing of what it says.
 */
export async function unfinishedSteps(root, dir) {
  const { steps, unreadable } = await readSteps(dir);
  const found = [];
  for (const step of steps) {
    if (isAtWork(step)) continue;
    const files = (await statesOf(root, dir, step)).map(({ path: at, state }) => ({ path: at, state }));
    // It may have been made whole since it was read, by whoever was at it or finished it: it was left, and its files stand so, only when it is written down still.
    if (!(await isWritten(step))) continue;
    found.push({ step: step.step, what: step.what, by: step.origin, at: step.at, files, message: wordsOf(step.what, files), finishable: canBeFinished(files) });
  }
  found.sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const called of unreadable) {
    found.push({
      step: called, what: "unreadable", by: null, at: null, files: [], finishable: false,
      message: `The record ${called} of a step that was stopped cannot be read: which files it was to change is not known, and it can be finished no more. It is dropped when a person says so; look at what was last changed in the unit's history.`,
    });
  }
  return found;
}
