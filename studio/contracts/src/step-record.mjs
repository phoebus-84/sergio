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
// that are kept nowhere else. An engine's record: no file route changes it.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { engineFolder, makeEngineFolder } from "./engine-folder.mjs";
import { STEPS_DIR } from "./engine-records.mjs";
import { revisionOfFile } from "./file-revisions.mjs";
import { LOCK_TTL_MS } from "./lock-file.mjs";
import { temporaryFor } from "./write-temporary.mjs";

const FOLDER = STEPS_DIR.split("/");
const nameOf = (step) => createHash("sha256").update(step).digest("hex").slice(0, 32);

/** Write down a step: its files each `{ path, from, to, previous, restored, mode, content }`, where `content` names a file ready beside its place. */
export async function writeStep(dir, step) {
  const folder = await makeEngineFolder(dir, ...FOLDER);
  const name = nameOf(step.step);
  const files = [];
  for (const [n, { ready, ...file }] of step.files.entries()) {
    // What is kept is found by its id; other bytes are nowhere but in the file made ready, which the next change removes.
    if (ready !== undefined && file.restored === null) await fs.copyFile(ready, path.join(folder, `${name}.${n}`), fs.constants.COPYFILE_FICLONE);
    files.push({ ...file, content: ready !== undefined && file.restored === null ? `${name}.${n}` : null });
  }
  const at = path.join(folder, `${name}.json`);
  const temporary = temporaryFor(at);
  try {
    await fs.writeFile(temporary, JSON.stringify({ ...step, at: new Date().toISOString(), owner: `${process.pid}@${os.hostname()}`, files }, null, 2));
    await fs.rename(temporary, at);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** The step is made, or put back whole: nothing is owed. Its contents first, so that what is left without them is never read. */
export async function dropStep(dir, step) {
  const folder = await engineFolder(dir, ...FOLDER);
  if (!folder) return;
  const name = nameOf(step);
  await fs.rm(path.join(folder, `${name}.json`), { force: true });
  for (const other of await fs.readdir(folder)) if (other.startsWith(`${name}.`)) await fs.rm(path.join(folder, other), { force: true });
}

const isFile = (one) => one && typeof one === "object" && typeof one.path === "string" && [one.from, one.to].every((revision) => revision === null || typeof revision === "string");

/** The steps written down in a unit; `folder` says where their contents are. One that cannot be read is no step. */
export async function readRecorded(dir) {
  const folder = await engineFolder(dir, ...FOLDER);
  if (!folder) return [];
  const found = [];
  for (const name of (await fs.readdir(folder)).filter((one) => /^[0-9a-f]{32}\.json$/.test(one)).sort()) {
    try {
      const step = JSON.parse(await fs.readFile(path.join(folder, name), "utf-8"));
      if (typeof step?.step === "string" && nameOf(step.step) === name.slice(0, 32) && Array.isArray(step.files) && step.files.length > 0 && step.files.every(isFile)) found.push({ ...step, folder });
    } catch { /* it went meanwhile, or is half a record: written whole, by a rename */ }
  }
  return found;
}

/** What became of each file of a step, by what it holds: `done`, `owed`, or `changed` by something else since. */
export async function statesOf(dir, step) {
  return Promise.all(step.files.map(async ({ path: at, from, to }) => {
    const file = path.join(dir, at);
    const there = await fs.lstat(file).catch(() => null);
    const now = there?.isFile() ? await revisionOfFile(file).catch(() => null) : there ? "" : null;
    return { path: at, state: now === to ? "done" : now === from ? "owed" : "changed", now };
  }));
}

/** Whether whoever began a step may still be at it: its process is there, and it began no longer ago than a lock lives. */
function isAtWork({ owner, at }) {
  const [, pid, host] = /^(\d+)@(.*)$/.exec(owner ?? "") ?? [];
  if (pid === undefined || !(Date.now() - Date.parse(at) < LOCK_TTL_MS)) return false;
  if (host !== os.hostname()) return true;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

const WHAT = { choice: "The choice of a result", undo: "The undo of a step", result: "Putting the first of several results in place" };

/** What a person is told of a step left undone: each file as it stands, and what comes next. */
function wordsOf(what, files) {
  const named = (state) => files.filter((file) => file.state === state).map((file) => file.path).join(", ");
  const [done, owed, changed] = [named("done"), named("owed"), named("changed")];
  const stands = [
    ...(done ? [`as it was to leave them: ${done}`] : []), ...(owed ? [`as they were before it: ${owed}`] : []), ...(changed ? [`changed by something else since: ${changed}`] : []),
  ].join("; ");
  return `${WHAT[what] ?? "A step"} was stopped before it was made whole. Its files stand so: ${stands}. ${changed
    ? "It can be finished no more, and nothing is put back by itself: the step is dropped by the next result chosen, or step undone, over one of these files."
    : "It can be finished; until then no other result is chosen, and no step undone, over these files."}`;
}

/**
 * The steps of a unit a process was stopped in, oldest first: what each was,
 * who asked, each file's state, and what a person is told (`message`). `finishable` while none was changed by
 * something else.
 */
export async function unfinishedSteps(dir) {
  const found = [];
  for (const step of await readRecorded(dir)) {
    if (isAtWork(step)) continue;
    const files = (await statesOf(dir, step)).map(({ path: at, state }) => ({ path: at, state }));
    found.push({ step: step.step, what: step.what, by: step.origin, at: step.at, files, message: wordsOf(step.what, files), finishable: files.every(({ state }) => state !== "changed") });
  }
  return found.sort((a, b) => (a.at < b.at ? -1 : 1));
}
