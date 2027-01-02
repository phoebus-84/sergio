// ---------------------------------------------------------------------------
// A file changed as history keeps it (ADR-0084)
// ---------------------------------------------------------------------------
// One mechanism makes a file's change one a person can see in the history and
// put back: what the change replaces is kept in the store of its earlier
// contents (file-revisions.mjs), the file is changed, and one `file-changed`
// line says it in the unit's journal, with the id the earlier content is kept
// under (ADR-0065, ADR-0070). The three were done by each of the gateway's
// routes for itself, in code nothing but the gateway could call.
//
// Here they are one call: `writeFiles`, `restoreFile`, `deleteFile`. Each
// names the library, the unit whose history it is, the files by their paths
// in it, and who asked; each resolves a path to the file it really is
// (file-place.mjs), refuses the records only the engine writes, and does the
// rest under the file's lock (file-locks.mjs), the line included, so the
// journal says the changes of a file in the order they were made. Whoever
// changes a unit's file calls these, and keeps, writes and journals nothing
// itself.
//
// A holder that lost its lock (frozen past its lease, or the clock jumped)
// changes nothing, though nothing can compare a lock and rename a file in one
// step. Every change of a file goes in one order: take the lock, remove what
// earlier changes of the file left beside it (`clear`), keep what the file
// holds, make the new file beside it, ask the lock, rename. Whoever takes the
// lock after that last question removes the new file before it keeps anything,
// so the late rename has nothing to rename and fails; and whoever held it
// before had its own removed the same way. So what a rename replaces is what
// was kept. And where nothing was kept, nothing being there, the new file is
// given its name only if that is free still (`nameIfFree`). A delete has no
// new file to remove, so it asks again after: see `takeAway`.
//
// A change made while an agent works on the unit is told apart from what the
// agent did to the same file by itself: under the lock, before the file is
// kept, that is said first, and after the change its state is noted
// (`besideTurns`, turn-files.mjs, ADR-0090). With no turn open it does nothing.
//
// A refusal is an answer, `{ outcome, path }`, never a throw: nothing was
// changed. What throws is the system's (a full disk): when the earlier
// content cannot be kept, the file is not changed. Of several files, those
// already written stay written, and whatever stopped the rest says them: a
// refusal by `written`, an error by `step`.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import { linkSync, lstatSync, readlinkSync, renameSync, statSync, symlinkSync } from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, parseJournal } from "./journal.mjs";
import { SELF, episodePath } from "./layout.mjs";
import { appendLevelEvent, levelItself } from "./level-journal.mjs";
import { entryLockIn, entryPathOf, inUnitJournal, ownerOf, placeIn, realLevelOf, realPathOf, recordTouched } from "./file-place.mjs";
import { NotRegularFile } from "./disk.mjs";
import { isSettings, isUntouchedBy } from "./guarded-names.mjs";
import { DoorRefused, askForBudget, askForCut, askWhoDecides, askedFirst, refuseWhereGone } from "./doors.mjs";
import { isReadAt, isReadForIt, isUnitRecord, mayDecide, neverRead, neverReadMoved } from "./who-decides.mjs";
import { readHeldText } from "./held-files.mjs";
import { guardedName } from "./engine-records.mjs";
import { RecordNotKept, nameFresh, placeWithRecord } from "./guarded-write.mjs";
import { movedAt } from "./move-at-once.mjs";
import { OVERTAKEN, UNCOUNTED, isCounted, movedLater, movesRead, whichLibrary } from "./library-moves.mjs";
import { madeInTurn, madeSince, madeSoFar } from "./one-at-a-time.mjs";
import { FilesBusyError, fileLockAsked, withLibraryLocks } from "./file-locks.mjs";
import { setJobAt } from "./set-jobs.mjs";
import { damagedRevision, noLongerKept, recordCopy, recordRevision, removeHalfKept, revisionFile, revisionOfFile } from "./file-revisions.mjs";
import { newStepId } from "./step-id.mjs";
import { MOST_LEFT, bytesOwed, canBeFinished, clearSteps, dropStep, readSteps, statesOf, stepsLock, writeStep } from "./step-record.mjs";
import { besideTurns } from "./turn-files.mjs";
import { isTemporaryOf, isWriteTemporary, removedFor, removingFor, temporaryFor, temporaryOf } from "./write-temporary.mjs";

/** Whether the change is the agent's and nobody asked yet for a person's files: a route of files did, by what the settings would say. */
const persons = (history) => history.origin !== "human" && history.asked !== true;

/** The revision of some bytes: the first 16 hex digits of their SHA-256. */
export const revisionOf = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

// ── The journal's line ──────────────────────────────────────────────────────

/** One folder's name, never a way out of the library. */
const isName = (part) => typeof part === "string" && part.length > 0 && part !== "." && part !== ".." && !/[/\\\u0000]/.test(part);

/** The unit's folder when it is in the library, else null. */
function unitDir(root, ref) {
  if (![ref.channel, ref.series, ref.episode].every(isName)) return null;
  try {
    const dir = episodePath(root, ref.channel, ref.series, ref.episode);
    return statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null; // a name that is none, a film's shot outside a scene, or nothing there
  }
}

/**
 * Append one line about a change made to the unit's journal (ADR-0070): after
 * the change, never instead of it. Resolves whether it was written; never
 * throws: a line that cannot be appended leaves the change as it was made,
 * and `warn` is told which was lost.
 */
export async function journalChange(root, ref, line, { writer = "gateway", warn, correlationId } = {}) {
  const level = unitDir(root, ref) === null ? await levelItself(root, ref) : null;
  const dir = level ?? unitDir(root, ref);
  // A unit's journal folder changed through the file routes says nothing of
  // itself: a line about it would be written into the journal it replaced,
  // and offered an undo that could never hold.
  if (dir && line.type === "file-changed" && [line.data.path, line.data.to].some((at) => at !== undefined && (level ? /^journal(?:\/|$)/i.test(at) : inUnitJournal(root, path.join(dir, at))))) {
    return false;
  }
  const what = `${line.type} of ${ref.channel}/${ref.series}/${ref.episode}`;
  if (!dir) {
    warn?.(`the ${what} was not journaled: the unit's folder is gone`);
    return false;
  }
  try {
    const event = {
      type: line.type,
      actor: line.data.origin === "human" ? "human" : writer,
      episode: { channel: ref.channel, series: ref.series, episode: ref.episode },
      data: { ...line.data },
      correlationId,
    };
    const written = level ? await appendLevelEvent(root, event.episode, event) : await appendJournalEvent(dir, event);
    if (!written) warn?.(`the ${what} could not be appended to its journal: the change stands, and the journal does not say it`);
    return written !== null;
  } catch (error) {
    warn?.(`the ${what} was not journaled, the line was refused: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Say a file's change in the unit's journal; of a level that is none, in that of the channel or the series whose own file it is. */
export async function say(history, data) {
  history.placed?.(data.path, history.unit, data.revision);
  const isUnit = history.unit && (history.unit.episode !== SELF || !(await levelItself(history.root, history.unit)));
  const line = isUnit ? { ref: history.unit, data } : await levelLine(history, data);
  if (line) await journalChange(history.root, line.ref, { type: "file-changed", data: { ...line.data, origin: history.origin } }, history);
}

/**
 * The line of a change made at a channel's or a series' level: in the journal
 * of the level the file belongs to, by its path there (`ownerOf`); null for a
 * file of an episode, which no level around it says. What is moved from one
 * level to another is said once, by the level that holds both.
 */
async function levelLine(history, data) {
  const levelDir = history.levelDir ?? (history.unit ? await levelItself(history.root, history.unit) : null);
  if (!levelDir) return null;
  const from = await ownerOf(history.root, levelDir, data.path);
  if (data.to === undefined) return from && { ref: from.ref, data: { ...data, path: from.key } };
  const to = await ownerOf(history.root, levelDir, data.to);
  if (!from && !to) return null;
  if (from && to && from.dir === to.dir) return { ref: from.ref, data: { ...data, path: from.key, to: to.key } };
  // Between two levels, one may be an episode: the outer of the two, or the level that was asked, holds both.
  const holder = [from, to].find((one, i) => one && !path.relative(one.dir, path.resolve(levelDir, i === 0 ? data.to : data.path)).startsWith("..")) ?? await ownerOf(history.root, levelDir, "x");
  if (!holder) return null;
  const inHolder = (at) => path.relative(holder.dir, path.resolve(levelDir, at)).split(path.sep).join("/");
  return { ref: holder.ref, data: { ...data, path: inHolder(data.path), to: inHolder(data.to) } };
}

// ── What a change is refused for ────────────────────────────────────────────

/**
 * Why a change made against `expected` is refused; null when it is not. A
 * revision, or several any of which will do: the file is at it. `"*"`:
 * something is there. `null`: nothing is. Undefined, or an empty list: no
 * guard. What is there and is no file is at no revision, and is refused too:
 * it is `noFile`, which each change says in its own way (`refusedAgainst`).
 */
async function staleAgainst(target, expected) {
  if (expected === null) return presentAt(target);
  if (!expected || (Array.isArray(expected) && expected.length === 0)) return null;
  if (expected === "*") {
    const there = await fs.stat(target).then(() => true, () => false);
    return there ? null : { message: "No file to write over: * asks for one that is there", currentRevision: null };
  }
  let actual;
  try {
    actual = await revisionOfFile(target);
  } catch (error) {
    // The caller read the file at `expected`; it has gone since. Writing would
    // bring a deleted file back without a word (#239).
    if (error.code === "ENOENT") {
      return { message: `File is gone since it was read at ${expected}`, currentRevision: null };
    }
    if (isNoFile(error)) return { noFile: true, message: `What is there is not the file read at ${expected}`, currentRevision: null };
    throw error;
  }
  const any = typeof expected === "string" ? [expected] : expected;
  return any.includes(actual)
    ? null
    : { message: `File changed since it was read (expected ${expected}, found ${actual})`, currentRevision: actual };
}

/** Whether a file was not read since there is none at its path: a folder, a pipe, a socket or a device is; or none can be, the path going through a file, leading to itself, or having too long a name. */
const isNoFile = (error) => error instanceof NotRegularFile || ["EISDIR", "ENOTDIR", "ELOOP", "ENAMETOOLONG"].includes(error.code);

/** The refusal of a change over what is not as it was read; `stale` when its file moved on. */
const refusedAgainst = ({ noFile, ...stale }, named) => (noFile ? { outcome: "not-a-file", path: named } : { outcome: "stale", path: named, stale });

/**
 * A change asked over no file (the undo of a delete) refused when something
 * is at the path now: it would replace work made since the delete.
 */
async function presentAt(target) {
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const currentRevision = stat.isFile() ? await revisionOfFile(target).catch((error) => {
    if (isNoFile(error) || error.code === "ENOENT") return null; // it is something else by now
    throw error;
  }) : null;
  return { message: "A file is at this path now: the restore asked that none be", currentRevision };
}

/**
 * Whether a file can be written at `real`: nothing is there but a regular
 * file, whose content can be kept, and the nearest of its folders that is
 * there is a folder (not a file the path goes through). What `putAt`
 * refuses, asked before anything is written.
 */
async function writableAt(real) {
  const there = await fs.lstat(real).catch(() => null);
  if (there) return there.isFile();
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    const stat = await fs.stat(dir).catch(() => null);
    if (stat) return stat.isDirectory();
    if (path.dirname(dir) === dir) return false;
  }
}

/** Whether a folder is at a path, links followed. */
const isFolder = (at) => fs.stat(at).then((stat) => stat.isDirectory(), () => false);

/** Whether anything is at a path, a link to nothing included. */
const isThere = (at) => fs.lstat(at).then(() => true, () => false);

/**
 * Remove what a change of `file` left beside it and in its store when it was
 * stopped: a file written and not yet in place, one deleted and not yet
 * removed. One taken away by a delete that had not made sure it stood is put
 * back: it may be another's. Under the file's lock, where the only change that
 * can have one is one that lost it, and is stopped by this. Any other file's
 * is left: it may be being written.
 *
 * A folder the file is in may be the one taken away: the delete held its
 * lock, which is this file's too, so it is put back first.
 */
async function clear(history, levelDir, held, { file, folds, store }, look = leftovers()) {
  const root = await fs.realpath(history.root);
  const above = [];
  for (let at = path.dirname(file); at.startsWith(root + path.sep); at = path.dirname(at)) above.unshift(at);
  for (const folder of above) await clearName(history, levelDir, held, folder, folds, ["removing"], look);
  await clearName(history, levelDir, held, file, folds, ["write", "removing", "removed"], look);
  if (store) await removeHalfKept(store, () => held.check());
}

/**
 * What changes that were stopped left in a folder, read once for all the
 * files of a step: whoever left it lost the lock before this step took it,
 * and what they make since they cannot give a name (the lock is asked first).
 */
function leftovers() {
  const seen = new Map();
  const read = async (dir) => {
    const entries = await fs.readdir(dir).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    });
    return entries.filter(isWriteTemporary).map((entry) => ({ at: path.join(dir, entry), ...temporaryOf(entry) }));
  };
  return (dir) => {
    if (!seen.has(dir)) seen.set(dir, read(dir));
    return seen.get(dir);
  };
}

async function clearName(history, levelDir, held, file, folds, kinds, look) {
  const name = path.basename(file);
  const dir = path.dirname(file);
  const left = (await look(dir))
    .filter(({ at, what }) => kinds.includes(what) && isTemporaryOf(path.basename(at), name, folds));
  if (left.length > 0) await held.check();
  for (const { at, of, what } of left) {
    if (what === "removing") await putBack(history, levelDir, at, path.join(dir, of ?? name));
    else await fs.rm(at, { recursive: true, force: true });
  }
}

/** What `clear` needs of a file's place. */
const leftOf = (place, file = place.real) => ({ file, folds: place.folds, store: place.store });

/**
 * Give `target` what is at `at`, unless something is there: false then, and
 * `at` stays. In one step, by a second name: nothing is ever replaced. Where
 * the file system has no hard links, a rename once nothing is seen there.
 */
async function nameIfFree(at, target) {
  try {
    if ((await fs.lstat(at)).isSymbolicLink()) await fs.symlink(await fs.readlink(at), target);
    else await fs.link(at, target);
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw error;
    if (await isThere(target)) return false;
    await fs.rename(at, target);
    return true;
  }
}

/** The same at once, for what waits for nothing between the last look at the library and the name. */
function nameNowIfFree(at, target) {
  try {
    if (lstatSync(at).isSymbolicLink()) symlinkSync(readlinkSync(at), target);
    else linkSync(at, target);
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw error;
    if (lstatSync(target, { throwIfNoEntry: false })) return false;
    renameSync(at, target);
    return true;
  }
}

/**
 * Put back what a delete that does not stand took away. Where something is at
 * its place again, a file's content is kept as that place's earlier one; a
 * folder is put back file by file. Nothing to do when whoever took the lock
 * did it first.
 */
async function putBack(history, levelDir, aside, target) {
  const stat = await fs.lstat(aside).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) return;
  if (stat.isDirectory()) {
    if (await fs.rename(aside, target).then(() => true, () => false)) return;
    const gone = (error) => { // put back meanwhile by another
      if (error.code !== "ENOENT") throw error;
      return [];
    };
    for (const entry of await fs.readdir(aside).catch(gone)) await putBack(history, levelDir, path.join(aside, entry), path.join(target, entry));
    await fs.rmdir(aside).catch(gone);
    return;
  }
  let back = false;
  try {
    back = await nameIfFree(aside, target);
  } catch (error) {
    // Gone since: put back by another. A file where its folder was: kept below.
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    if (!(await isThere(aside))) return;
  }
  if (!back && stat.isFile()) {
    const there = await fs.lstat(target).catch(() => null);
    const same = there !== null && there.ino === stat.ino && there.dev === stat.dev;
    const place = same ? null : await placeIn(history.root, levelDir, target);
    if (place) await recordRevision(place.store, aside, "delete");
  }
  await fs.rm(aside, { force: true });
}

/**
 * Take a file, a link or a folder away from `target`, and only what is there
 * while the lock is held. It is moved beside itself, and the lock asked after:
 * held still, no other process changed it since it was kept. Then its second
 * name says that the delete stands, which fails when whoever took the lock
 * since has put it back (`clear`). When it does not stand it is put back
 * here, and the change is refused. Answers how to remove what was taken, once
 * the delete is said. In the three steps of a change made alone (`make`).
 */
function taking(history, levelDir, held, target) {
  const aside = removingFor(target);
  return { work: () => held.check(), put: () => renameSync(target, aside), rest: () => tookAway(history, levelDir, held, target, aside) };
}

/** The same, one step after the other: of a file among several. */
async function takeAway(history, levelDir, held, target) {
  const { work, put, rest } = taking(history, levelDir, held, target);
  await work();
  put();
  return rest();
}

async function tookAway(history, levelDir, held, target, aside) {
  const removed = removedFor(target);
  try {
    await held.check();
    await fs.rename(aside, removed);
  } catch (cause) {
    try {
      await putBack(history, levelDir, aside, target);
    } catch (error) {
      if (await isThere(aside)) {
        throw new Error(`The file's lock was lost while it was being deleted, and it could not be put back whole: what was not is at ${aside}`, { cause: error });
      }
    }
    throw cause.code === "ENOENT" ? new FilesBusyError() : cause;
  }
  // Deleted, whatever comes of this: what is left is removed by the next change of it.
  return () => fs.rm(removed, { recursive: true, force: true })
    .catch((error) => history.warn?.(`what was deleted could not be removed whole, and the rest is at ${removed}: ${error.message}`));
}

/**
 * Write a file through a temporary one beside it, making its folders; null
 * when the path cannot be a file's: it names a folder, or one of its folders
 * is a file (#242). A reader never sees half a file, and a write that fails
 * leaves the file as it was (#211). The file keeps the mode of the one it
 * replaces (a script stays executable); a new one takes the default. A rename
 * makes a new file: another hard link to the old one keeps the old content.
 * The bytes are given, or the caller's file (moved: it stays where it is
 * until the change is made, and as it was if it is not), or a kept one (copied:
 * it stays kept). With `fresh`, nothing was at the path, and nothing that came
 * since is replaced. Answers what the file is once in place; refused, by a
 * throw, when the lock is not held at the last moment.
 */
async function putAt(target, { content, temporary: given, kept, fresh, settings = false, decides = false, named = target, record = null }, held, make, warn) {
  const temporary = temporaryFor(target);
  let lent;
  try {
    const mode = await fs.stat(target).then((stat) => (stat.isFile() ? stat.mode & 0o7777 : null), () => null);
    // A folder made is a change of the library: in its turn, as the name given at the end is. What is long, a copy, is made between, and holds nobody.
    if (!(await isFolder(path.dirname(target)))) await make(() => fs.mkdir(path.dirname(target), { recursive: true }), { places: [path.dirname(target)] });
    if (kept !== undefined) await fs.copyFile(kept, temporary, fs.constants.COPYFILE_FICLONE);
    else if (given !== undefined) lent = await lend(given, temporary, target);
    else await fs.writeFile(temporary, content);
    if (lent && !(await fs.lstat(temporary)).isFile()) { // changed for a link since it was looked at
      await fs.rm(temporary, { force: true });
      return null;
    }
    if (mode !== null) await fs.chmod(temporary, mode);
    const stat = await fs.stat(temporary);
    const giveName = () => {
      try {
        if (fresh) nameFresh(temporary, target);
        else renameSync(temporary, target);
      } catch (error) {
        throw fresh && error.code === "EEXIST" ? new FilesBusyError() : error;
      }
    };
    if (decides && !record) await make(() => held.check(), { places: [target], put: giveName });
    else await holding([record], () => make(async () => {
      await held.check();
      if (record) placeWithRecord(temporary, target, { named, fresh, keep: record.keep });
      else if (!fresh) await fs.rename(temporary, target);
      else if (!(await nameIfFree(temporary, target))) throw new FilesBusyError();
    }, { places: settings ? null : [target] })); // a move is judged by what is there, and by no text but settings'
    // The change is made, whatever comes of this.
    if (lent) await takeGiven(given, lent, target).catch((error) => warn?.(`the file moved into place could not be removed from ${given}: ${error.message}`));
    if (fresh) await fs.rm(temporary, { force: true }).catch(() => undefined);
    return stat;
  } catch (error) {
    // One file by two names until then: its mode was changed under both.
    if (lent?.linked) await fs.chmod(given, lent.mode).catch(() => undefined);
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    const code = error.code;
    // Removed under us, by a change that took the lock, or one that lost it as this one took it.
    if (code === "ENOENT" && ["rename", "link", "lstat"].includes(error.syscall)) throw new FilesBusyError();
    if (code === "EISDIR" || code === "ENOTDIR" || code === "EEXIST") return null;
    throw error;
  }
}

/**
 * Make a change of files, each `{ target, real }`, some of which the engine
 * keeps a record of beside them (`history.recordOf`): each such record is asked
 * for first, and refused, nothing is changed. `work` is handed them, in the
 * files' order, null for one of which none is kept; each writes its record
 * with its file, or neither.
 */
async function withRecords(history, files, work) {
  const records = files.map(({ gone, ...file }) => (gone ? null : history.recordOf?.(file) ?? null));
  if (!records.some((one) => one !== null)) return work(records);
  return askedFirst(history.root, () => { for (const one of records) one?.ask(); }, () => work(records));
}

/** Do `work`, in which files are put in place with their records, while whoever else writes one of them waits. Outside the turn a change is made in, which is not held for it. */
const holding = (records, work) => records.filter((one) => one?.hold).reduceRight((inner, one) => () => one.hold(inner), work)();

/**
 * Take a file away, by `work`, and have the record kept of it say so
 * (`history.recordGone`): asked for first, and refused, nothing is taken. One
 * that could not say it is told: the file reads as gone by nobody known.
 */
async function takingFrom(history, files, work) {
  const records = files.map((file) => history.recordGone?.(file) ?? null).filter(Boolean);
  if (records.length === 0) return work();
  return askedFirst(history.root, () => { for (const one of records) one.ask(); }, () => holding(records, async () => {
    const done = await work();
    try {
      for (const one of records) one.gone();
    } catch (error) {
      history.warn?.(`a cut was taken away, and its record does not say by whom: ${error.message}`);
    }
    return done;
  }));
}

/** The agent takes away no cut that the engine keeps a record of (doors.mjs). */
const askTaken = async (history, named, target) => { if (history.origin !== "human") askForCut(named, await entryPathOf(target)); };

/** The error to say of a change that stopped: that its lock was lost, unless a file was left written with no record of it. */
const stoppedBy = async (error, held) => (!(error instanceof RecordNotKept && error.isWritten) && (await held.lost()) ? new FilesBusyError() : error);

/**
 * Put the caller's file at `to` too, and leave it where it is: a second name
 * for it (a hard link) on one file system, else a copy. A copy also of the
 * file being replaced given as its own new content: a rename over another
 * name of itself does nothing.
 */
async function lend(given, to, target) {
  const [own, there] = await Promise.all([fs.lstat(given), fs.stat(target).catch(() => null)]);
  const same = there !== null && own.ino === there.ino && own.dev === there.dev;
  if (!same && (await fs.link(given, to).then(() => true, () => false))) return { linked: true, mode: own.mode & 0o7777 };
  await fs.copyFile(given, to, fs.constants.COPYFILE_FICLONE);
  return { linked: false };
}

/** Remove the caller's file once its content is in place at `target`, unless it is that file. */
async function takeGiven(given, lent, target) {
  if (!lent.linked) {
    const [left, now] = await Promise.all([fs.lstat(given), fs.lstat(target)]);
    if (left.ino === now.ino && left.dev === now.dev) return;
  }
  await fs.rm(given, { force: true });
}

/** The history's level: its folder, the unit's own when none is named; null when the unit is not in the library. */
const levelOf = (history) => history.levelDir ?? (history.unit ? unitDir(history.root, history.unit) : null);

/** Make a change under the locks of its files, held against every process; refused when another keeps one. */
async function locked(history, named, locks, change) {
  try {
    return await withLibraryLocks(history.root, locks, change, { ...history.lockClock, signal: history.signal, ...(history.waitMs === undefined ? {} : { waitMs: history.waitMs }) });
  } catch (error) {
    // Of several files, those written stay, and the rest is told as a file another took.
    if (error instanceof JudgedAnew && !(error.step?.written.length > 0)) return AGAIN;
    if (error instanceof FilesBusyError) return { outcome: "busy", path: named, ...(error.why === undefined ? {} : { why: error.why }) };
    throw error;
  }
}

/**
 * A path is asked for as it leads when its change is begun; the locks are of
 * where that is, and what waits for them may find that it leads elsewhere by
 * then. Then nothing was judged, and it is begun again (`again`).
 */
async function begunAgain(history, named, once) {
  const judging = { ...history, judged: { times: 0 } };
  for (let i = 0; i < 5; i += 1) {
    const done = await once(judging);
    if (done.outcome !== "again") return done;
  }
  return { outcome: "busy", path: named, why: CHANGED }; // others kept changing where it leads
}
const AGAIN = { outcome: "again" };
const CHANGED = "The library was changed by others each time this was judged: nothing was changed, ask again";
/** What was allowed is not any more, as it was about to be made: begun again, the change is told why. */
class JudgedAnew extends FilesBusyError {}

/** How often a change is judged before it is made, or, of several files, before the next of them is; a test may give its own. */
export const judgements = { most: 3 };

/**
 * Ask whether a change may be made, by `judge`: why not, or null. It is asked
 * under the locks, of the very places that are changed. Then the change is made
 * in its turn (`make`), where nothing is judged, since that asks disks that may
 * be slow while others wait: it is only told whether anything it was judged by
 * was changed since (one-at-a-time.mjs), or the places lead elsewhere (`still`). If so the turn is
 * left, and it is judged again outside; one that is then refused is begun
 * again, and is told why. After `judgements.most` it is refused as busy, whoever
 * asks: others change the library faster than it is judged. `alone`: a move or a delete.
 *
 * Files written meanwhile that are nothing to the change, by the looks it was judged by
 * (`looks`), before it and after it, are no reason to judge it again: they
 * could as well have been written after it.
 *
 * What the other processes of the engine move is counted in the library
 * (library-moves.mjs): the agent's change is judged again for it. A person's
 * goes on by the look it has: a person is not stopped by what is elsewhere.
 */
async function judged(history, { alone = false, still = async () => true, looks = () => ({}) }, judge) {
  const root = await realPathOf(path.resolve(history.root));
  const { judged: so } = history;
  const byAgent = history.origin !== "human";
  let at, taken;
  /**
   * Told from memory alone: it is asked in the turn. It leans on the lock of
   * what is moved or deleted, and of where it goes, which hold all that is
   * under them (file-locks.mjs): what is written there waits for this change,
   * and is never among `places`. The look after the change could not tell it:
   * it knows those files by their new place, not by the one written. Whoever
   * loosens those locks has such a write judge the change again.
   */
  const isAsJudged = () => {
    const now = madeSoFar(root);
    if (now.alone !== at.alone) return false;
    if (!alone || now.beside === at.beside) return true;
    const places = madeSince(root, at.beside);
    return places !== null && taken.length === 2 && places.every((place) => taken.every((look) => isUntouchedBy(look, place)));
  };
  let folder = null;
  const ask = async () => {
    folder ??= await whichLibrary(root);
    if (so.times >= judgements.most) throw Object.assign(new FilesBusyError(CHANGED), { why: CHANGED });
    so.times += 1;
    at = { ...madeSoFar(root), moves: byAgent ? await movesRead(root, path.resolve(history.root)) : "a person's" };
    if (!isCounted(at.moves)) throw Object.assign(new FilesBusyError(UNCOUNTED), { why: UNCOUNTED });
    const no = (await still()) ? await judge() : AGAIN;
    taken = await Promise.all(Object.values(looks()));
    return no;
  };
  const refusal = await ask();
  /**
   * A move, a removal, and a file that says who decides, are told of
   * (library-moves.mjs) and made only while nothing else was told of since they
   * were judged. What waits for the disk before is `work`; `put` gives or takes
   * the name at once after that look, so that no other process judges and
   * writes between the two; `rest` is what is done after, and where it puts
   * back what was taken, that is told of too.
   */
  const make = async (work, { put, rest, ...how } = {}) => {
    for (;;) {
      let done;
      const isMade = await madeInTurn(root, { alone, ...how }, async () => {
        // In the turn, just before it is made: the one place where this is asked, whatever was waited for.
        refuseWhereGone(root, folder);
        if (!isAsJudged() || (byAgent && (await movesRead(root)) !== at.moves) || !(await still())) return false;
        if (put === undefined) {
          done = alone ? await movedLater(root, at.moves, work, (moves) => { at.moves = moves; }, { judged: byAgent }) : await work();
        } else {
          await work();
          const goOn = (moves) => { if (byAgent) at.moves = moves; };
          done = movedAt(root, at.moves, put, goOn, { judged: byAgent });
          if (done === OVERTAKEN || rest === undefined) return done !== OVERTAKEN;
          try {
            done = await rest(done);
          } catch (error) {
            movedAt(root, at.moves, () => undefined, goOn);
            throw error;
          }
        }
        return done !== OVERTAKEN;
      });
      if (isMade) {
        // Its own is no change of what it was judged by; and what is made is not to be judged as often again.
        if (alone) at = { ...at, alone: at.alone + 1 };
        so.times = 0;
        return done;
      }
      if (await ask()) throw new JudgedAnew();
    }
  };
  return { refusal, make };
}

/** What a door is asked with for a history's change: with `looks`, by the library as it is; without, by the names of the path alone. */
const doorOf = (history, looks) => (looks ? { root: history.root, origin: history.origin, persons: persons(history), names: looks } : {});

/** Refuse, to whoever asks, what would put a pipeline's file where the engine does not read it (who-decides.mjs): `why`, given what tells a real place's path in the library. */
async function askWhetherRead(history, named, why) {
  const library = await realPathOf(path.resolve(history.root));
  const said = why((real) => path.relative(library, real));
  if (said !== null) throw new DoorRefused("FORBIDDEN", said, { path: named });
}

/** What tells whether a caller's file was written since: with its `ctime`, which nothing sets back. */
const stampOf = async (file) => {
  const { ino, size, mtimeNs, ctimeNs } = await fs.stat(file, { bigint: true });
  return `${ino} ${size} ${mtimeNs} ${ctimeNs}`;
};

/** What the line says of what was there: the id it is kept under, or that nothing was. */
const replaced = (previous) => (previous ? { previous: previous.id } : { previous: null, fromNothing: true });

// ── The changes ─────────────────────────────────────────────────────────────

/**
 * Write files of a unit, or of a level that is none: the one way (#211,
 * ADR-0084). Every one is decided before any is written, under all their
 * locks at once: one that cannot be leaves none of the others written, nor
 * journaled. Then each, in the order given, has what it replaces kept, is
 * put in place whole, and is said in the unit's journal. Whatever stops it
 * between two says which were written before: a refusal in `written`, an error
 * in `step`, with the file it was at. Two paths that are one file, or one a
 * folder of the other, cannot both be written: refused before anything is.
 *
 * A path that is a symbolic link, or goes through one, is written where it
 * leads: the link stays a link, and the lock and the earlier contents are
 * the real file's. Where it leads out of the level, the write is refused.
 *
 * `allow` is asked under the locks, with the look at the library and where each
 * file is written (`files`), and stops them all with what it answers, unless null.
 */
export async function writeFiles(history, files, { allow } = {}) {
  return begunAgain(history, files[0]?.named ?? files[0]?.path ?? "", (judging) => writeOnce(judging, files, allow));
}

async function writeOnce(history, files, allow) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: files[0]?.path ?? "" };
  const asked = [];
  for (const file of files) {
    const named = file.named ?? file.path;
    const target = path.resolve(levelDir, file.path);
    if (file.limit !== undefined && file.content !== undefined && file.content.length > file.limit) {
      return { outcome: "too-large", path: named, size: file.content.length, limit: file.limit };
    }
    const place = await placeIn(history.root, levelDir, target);
    const hit = await recordTouched(levelDir, target, named, { real: place?.real });
    if (hit) return { outcome: "record", path: named, hit };
    if (!place) {
      // Refused either way: what `allow` says of it says more.
      const at = await Promise.all(files.map(async (each) => ({ named: each.named ?? each.path, real: await realPathOf(path.resolve(levelDir, each.path)) })));
      const refusal = allow ? await allow({ looks: {}, files: at }) : null;
      return refusal ? { outcome: "refused", path: named, refusal } : { outcome: "outside", path: named };
    }
    // A link moved into the unit would lead out of it.
    if (file.temporary !== undefined && !(await fs.lstat(file.temporary)).isFile()) return { outcome: "not-a-file", path: named, temporary: file.temporary };
    await askWhetherRead(history, named, (at) => neverRead(at(place.real), file.temporary === undefined ? Buffer.byteLength(file.content) : statSync(file.temporary).size));
    const hashed = file.temporary === undefined ? null : await stampOf(file.temporary);
    const revision = file.temporary === undefined ? revisionOf(file.content) : await revisionOfFile(file.temporary);
    asked.push({ file, named, target, place, hashed, revision });
  }
  const both = overlapOf(asked.filter(({ place }) => place.key).map(({ named, place }) => ({ named, lock: place.lock })));
  if (both) return both;
  const written = [];
  let at = asked[0]?.named ?? "";
  const result = await locked(history, at, asked.map(({ place }) => place.lock), async (held) => {
    const still = async () => {
      for (const { target, place } of asked) if ((await realPathOf(target)) !== place.real) return false;
      return true;
    };
    const { refusal: no, make } = await judged(history, { still }, async () => {
      const looks = {};
      for (const { file, named, target, place } of asked) {
        const hit = await recordTouched(levelDir, target, named, { ...doorOf(history, looks), own: file.own, real: place.real });
        if (hit) return { outcome: "record", path: named, hit };
        if (persons(history)) askForBudget(await looks.library, target, place.real, file.temporary === undefined ? file.content : guardedName(path.basename(place.real)) === "settings.yaml" ? await fs.readFile(file.temporary) : undefined);
        place.settings = isSettings(await looks.library, place.real);
        place.decides = mayDecide(await looks.library, place.real);
      }
      // All of them together: one of two says nothing by itself of what both come to.
      if (persons(history)) askWhoDecides(await looks.library, asked[0]?.target ?? levelDir, { writes: await Promise.all(asked.map(async ({ file, place }) => ({ real: place.real, content: file.temporary === undefined ? file.content : isReadForIt(place.real) ? await fs.readFile(file.temporary) : undefined }))) });
      const refusal = allow ? await allow({ looks, files: asked.map(({ named, place }) => ({ named, real: place.real })) }) : null;
      return refusal ? { outcome: "refused", path: at, refusal } : null;
    });
    if (no) return no;
    const look = leftovers();
    for (const { file, named, place } of asked) {
      if (place.key) await clear(history, levelDir, held, leftOf(place), look); // the level's own folder is refused below
      if (file.create && (await fs.lstat(place.real).then(() => true, () => false))) return { outcome: "exists", path: named };
      const stale = await staleAgainst(place.real, file.expected);
      if (stale) return refusedAgainst(stale, named);
      if (!(await writableAt(place.real))) return { outcome: "not-a-file", path: named };
    }
    const turns = new Map(); // what is read of the open turns, once for the step
    return withRecords(history, asked.map(({ target, place }) => ({ target, real: place.real })), async (records) => {
      for (const [i, { file, named, place, hashed, revision: first }] of asked.entries()) {
        at = named;
        let previous, stat, changed, revision;
        try {
          changed = await besideTurns(history, held, [place.real], { turns });
          previous = await recordRevision(place.store, place.real, "edit");
          // Written again since it was hashed: the line says what is put there.
          revision = hashed === null || hashed === await stampOf(file.temporary) ? first : await revisionOfFile(file.temporary);
          stat = await putAt(place.real, { ...file, fresh: previous === null, settings: place.settings, decides: place.decides, named, record: records[i] }, { check: () => held.check(place.lock) }, make, history.warn);
        } catch (error) {
          const why = await stoppedBy(error, held);
          throw why === error ? Object.assign(error, { step: { path: named, written } }) : why;
        }
        if (!stat) return { outcome: "not-a-file", path: named };
        await say(history, {
          ...(file.create ? { change: "created", previous: null } : { change: file.change ?? "written", ...replaced(previous) }),
          path: place.key, kind: "file", revision,
        });
        await changed();
        written.push({ path: named, key: place.key, revision, previous, size: stat.size, mtime: stat.mtime });
      }
      return { outcome: "written", files: written };
    });
  });
  if (result.outcome === "written") return result;
  return { ...result, ...(result.outcome === "busy" ? { path: at } : {}), ...(written.length > 0 ? { written } : {}) };
}

/**
 * Why the files of one step (each `{ named, lock }`, its one key) cannot all
 * be written: two of them are one file, or one is a folder the other is in.
 * Null when they can.
 */
export function overlapOf(files) {
  const all = new Map();
  for (const { named, lock } of files) {
    if (all.has(lock)) return { outcome: "overlap", path: named, other: all.get(lock) };
    all.set(lock, named);
  }
  for (const { named, lock } of files) {
    for (let at = path.dirname(lock); at !== path.dirname(at); at = path.dirname(at)) {
      if (all.has(at)) return { outcome: "overlap", path: named, other: all.get(at) };
    }
  }
  return null;
}

/**
 * Put a kept content back over the file, keeping the one it replaces: a
 * restore is a change like any other, and is undone like one. `allow` is
 * asked under the lock, with the kept content's file, and stops the restore
 * with what it answers, unless null. A kept content whose bytes are no longer
 * those its id says is not put back (`damaged`); one whose bytes are no
 * longer kept is said so, with when a person freed its space (`not-kept`,
 * ADR-0094).
 */
export async function restoreFile(history, change) {
  return begunAgain(history, change.named ?? change.path, (judging) => restoreOnce(judging, change));
}

async function restoreOnce(history, { path: asked, named = asked, id, expected, allow }) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: named };
  const target = path.resolve(levelDir, asked);
  if (target === path.resolve(levelDir)) return { outcome: "not-a-file", path: named };
  // The real file, as a write names it: one lock and one store of earlier
  // contents however the path is spelled (#251), and no restore through a
  // link out of the level (#211).
  const place = await placeIn(history.root, levelDir, target);
  const own = await recordTouched(levelDir, target, named, { real: place?.real });
  if (own) return { outcome: "record", path: named, hit: own };
  if (!place) return { outcome: "outside", path: named };
  if (!place.key) return { outcome: "not-a-file", path: named };
  return locked(history, named, [place.lock], async (held) => {
    let kept = null;
    let looks;
    const allowed = async () => {
      if (kept && persons(history)) askWhoDecides(await looks.library, target, { writes: [{ real: place.real, content: isReadForIt(place.real) ? await fs.readFile(kept.file) : undefined }] });
      const refusal = allow && kept ? await allow({ kept: kept.file, real: place.real, looks }) : null;
      return refusal ? { outcome: "refused", path: named, refusal } : null;
    };
    const { refusal: no, make } = await judged(history, { still: async () => (await realPathOf(target)) === place.real }, async () => {
      looks = {};
      const hit = await recordTouched(levelDir, target, named, { ...doorOf(history, looks), real: place.real });
      return hit ? { outcome: "record", path: named, hit } : allowed();
    });
    if (no) return no;
    await clear(history, levelDir, held, leftOf(place));
    // Refused as a write is when the file moved on from the state the caller saw (#239).
    const stale = await staleAgainst(place.real, expected);
    if (stale && !stale.noFile) return refusedAgainst(stale, named);
    kept = await revisionFile(place.store, id);
    if (!kept) {
      const dropped = await noLongerKept(place.store, id);
      return dropped ? { outcome: "not-kept", path: named, id, ...dropped } : { outcome: "unknown", path: named };
    }
    if (await damagedRevision(kept.file, id)) return { outcome: "damaged", path: named, id };
    await askWhetherRead(history, named, (at) => neverRead(at(place.real), statSync(kept.file).size));
    const refused = await allowed();
    if (refused) return refused;
    if (stale || !(await writableAt(place.real))) return { outcome: "not-a-file", path: named };
    return withRecords(history, [{ target, real: place.real }], async ([record]) => {
      const revision = await revisionOfFile(kept.file);
      const changed = await besideTurns(history, held, [place.real]);
      const previous = await recordRevision(place.store, place.real, "restore");
      if (!(await putAt(place.real, { kept: kept.file, fresh: previous === null, settings: isSettings(await looks.library, place.real), decides: mayDecide(await looks.library, place.real), named, record }, held, make))) return { outcome: "not-a-file", path: named };
      await say(history, { change: "restored", path: place.key, kind: "file", revision, ...replaced(previous), restored: id });
      await changed();
      return { outcome: "restored", path: named, key: place.key, previous };
    });
  });
}

/**
 * Delete a file, its content kept so that a delete is recoverable; or a
 * folder, whose content is not, and which must be empty unless `recursive`.
 * With `expected`, only the file at that revision: a file changed since, one
 * gone, and a folder or a link in its place are refused.
 * `allow` is asked under the lock, with where the path really leads, and
 * stops the delete with what it answers, unless null.
 */
export async function deleteFile(history, change) {
  return begunAgain(history, change.named ?? change.path, (judging) => deleteOnce(judging, change));
}

async function deleteOnce(history, { path: asked, named = asked, expected, recursive = false, allow }) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: named };
  const target = path.resolve(levelDir, asked);
  if (target === path.resolve(levelDir)) return { outcome: "root", path: named };
  const own = await recordTouched(levelDir, target, named, { tree: true, mends: history.origin === "human" });
  if (own) return { outcome: "record", path: named, hit: own };
  const [place, entry] = [await placeIn(history.root, levelDir, target), await entryPathOf(target)];
  if (!place) return { outcome: "outside", path: named };
  if (!place.key) return { outcome: "root", path: named };
  // The lock is the real file's, as a write's is, and the entry's (a link
  // removed is the link); a folder's holds every file under it, so a folder
  // deleted whole waits for a change of one of its files (#251).
  return locked(history, named, [place.lock, await entryLockIn(levelDir, target)], async (held) => {
    await clear(history, levelDir, held, leftOf(place));
    const still = async () => (await realPathOf(target)) === place.real && (await entryPathOf(target)) === entry;
    let looks = {};
    const { refusal: no, make } = await judged(history, { alone: true, still, looks: () => looks }, async () => {
      looks = {};
      // A record only the engine writes, or a folder that holds one (#264).
      const hit = await recordTouched(levelDir, target, named, { ...doorOf(history, looks), tree: true, mends: history.origin === "human" });
      if (hit) return { outcome: "record", path: named, hit };
      const job = await jobNoted(history, levelDir, [target]);
      if (job) return { outcome: "set-job", path: named, job };
      const refusal = allow ? await allow({ real: place.real, looks }) : null;
      if (refusal) return { outcome: "refused", path: named, refusal };
      await askTaken(history, named, target);
      if (persons(history)) askWhoDecides(await looks.library, target, { op: { taken: entry, put: null } });
      return null;
    });
    if (no) return no;
    if (expected !== undefined) {
      const there = await fs.lstat(target).catch(() => null);
      const stale = there && !there.isFile()
        ? { message: `What is at this path is not the file read at ${expected}`, currentRevision: null }
        : await staleAgainst(place.real, expected);
      if (!there && stale?.noFile) return { outcome: "missing", path: named };
      if (stale) return { outcome: "stale", path: named, stale: { message: stale.message, currentRevision: stale.currentRevision } };
    }
    const taken = (at) => {
      const { work, ...how } = taking(history, levelDir, held, at);
      return make(work, how);
    };
    // A path that is itself a link: the link is removed, never what it names.
    if ((await fs.lstat(target).catch(() => null))?.isSymbolicLink()) {
      await clear(history, levelDir, held, leftOf(place, target));
      const changed = await besideTurns(history, held, [await entryPathOf(target)]);
      const remove = await takingFrom(history, [{ target, real: entry }], () => taken(entry));
      await say(history, { change: "deleted", path: path.relative(path.resolve(levelDir), target).split(path.sep).join("/"), kind: "file", previous: null });
      await changed();
      await remove();
      return { outcome: "deleted", path: named, previous: null };
    }
    const stat = await fs.stat(place.real).catch(() => null);
    if (!stat) return { outcome: "missing", path: named };
    if (stat.isDirectory()) {
      // Deleting an episode's artifacts by accident is not recoverable from here.
      const entries = (await fs.readdir(place.real)).length;
      if (entries > 0 && !recursive) return { outcome: "not-empty", path: named, entries };
      const changed = await besideTurns(history, held, [place.real], { tree: true });
      const remove = await taken(place.real);
      await say(history, { change: "deleted", path: place.key, kind: "directory", previous: null });
      await changed();
      await remove();
      return { outcome: "deleted", path: named, previous: null };
    }
    const changed = await besideTurns(history, held, [place.real]);
    const previous = await recordRevision(place.store, place.real, "delete");
    const remove = await takingFrom(history, [{ target, real: place.real }], () => taken(place.real));
    await say(history, { change: "deleted", path: place.key, kind: "file", previous: previous?.id ?? null });
    await changed();
    await remove();
    return { outcome: "deleted", path: named, previous };
  });
}

/** The job noted for a 3D set that a folder, or a link to one, is or holds; or would be, moved there: a file is none's (set-jobs.mjs). */
async function jobNoted(history, levelDir, [target, ...to]) {
  const stat = await fs.lstat(target).catch(() => null);
  return stat && !stat.isFile() ? setJobAt(history.root, levelDir, [target, ...to]) : null;
}

/** The revision a kept content's id says. */
const revisionIn = (id) => /__([0-9a-f]{16})$/.exec(id)?.[1] ?? null;

/** What a file is to hold after `changeTogether`; null for no file. */
const revisionToBe = (put) => (put === null ? null : put.as ?? (put.id === undefined ? revisionOf(put.content) : revisionIn(put.id)));

/**
 * Change several files of a unit together, or none (ADR-0106): each is to
 * hold a kept content of its own (`put: { id }`), or bytes given (`{ content }`),
 * or is to be gone (`null`). One that the step only counts on is named by the
 * revision it is at (`{ as }`): it is not changed, and must be so still.
 *
 * Every one is decided under all their locks: one that is not at the revision
 * `expected` (null, no file; undefined, no guard), or whose kept content is
 * gone or damaged, refuses them all. Then what each holds is kept, what it
 * will hold is made ready beside it, and the step is written down
 * (step-record.mjs), so that what is left is a rename a file. One that fails
 * puts back those before it, and nothing is said. A process killed between two
 * leaves the step written down, for `finishStep`: until it is finished, a
 * change of one of its files by a step is refused (`unfinished`), unless it can
 * be finished no more: then it is given up. When each file holds already what
 * it is to hold, nothing changes: `same`. The steps of a unit are made one at a
 * time.
 *
 * The journal then says each, and `lines` after them, under the history's one
 * id: one step, whose kind is `what`. A path that goes through a link, or is
 * one, is refused.
 */
export async function changeTogether(history, changes, options) {
  return begunAgain(history, changes[0]?.path ?? "", (judging) => changeOnce(judging, changes, options));
}

/**
 * Where a step made in the folder `levelDir` is written down, whose files the
 * paths of its record name, by `keyOf`: in the folder itself; but for one of a
 * channel's or a series' own (a channel's source), in the level it is of, as
 * its history is, where the step is listed and finished.
 */
async function stepsHome(history, levelDir) {
  const owner = history.unit ? null : await ownerOf(history.root, levelDir, "x");
  if (owner && path.dirname(owner.key) !== ".") {
    const [{ dir: level }, { dir: folder }] = [await realLevelOf(owner.dir), await realLevelOf(levelDir)];
    const under = path.relative(level, folder).split(path.sep).join("/");
    // One that a link takes out of the level is none of its folders.
    if (under !== "" && under.split("/")[0] !== ".." && !path.isAbsolute(under)) {
      // Whoever asked is told of the files as they named them.
      const placed = history.placed && ((at, ...rest) => history.placed(path.posix.relative(under, at), ...rest));
      return { dir: owner.dir, keyOf: (key) => `${under}/${key}`, history: { ...history, levelDir: owner.dir, placed } };
    }
  }
  return { dir: levelDir, keyOf: (key) => key, history };
}

async function changeOnce(history, changes, { lines = [], what = "result" } = {}) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: changes[0]?.path ?? "" };
  const step = history.correlationId ?? newStepId();
  const asked = await placesOf(history, levelDir, changes);
  if (!Array.isArray(asked)) return asked;
  const home = await stepsHome(history, levelDir);
  const steps = await stepsLock(home.dir);
  if (steps === null) return { outcome: "outside", path: "journal" };
  return withLeft(history, asked[0]?.named ?? "", [steps, ...asked.map(({ place }) => place.lock)], async (held, isHeld) => {
    const { refusal: no, make } = await judgedStep(history, levelDir, changes);
    if (no) return no;
    const look = leftovers();
    const todo = [];
    for (const one of asked) {
      const { named, put, expected, place } = one;
      await clear(history, levelDir, held, leftOf(place), look);
      const there = await fs.lstat(place.real).catch(() => null);
      if (there && !there.isFile()) return { outcome: "not-a-file", path: named };
      // Looked at again as it is opened: one that became a pipe since is refused, and never waited on under these locks.
      const now = there ? await revisionOfFile(place.real).catch((error) => {
        if (isNoFile(error)) return undefined;
        throw error;
      }) : null;
      if (now === undefined) return { outcome: "not-a-file", path: named };
      if (put?.as !== undefined && now !== put.as) return { outcome: "stale", path: named, stale: { message: `File changed since it was read (expected ${put.as}, found ${now ?? "none"})`, currentRevision: now } };
      one.revision = revisionToBe(put);
      if (now === one.revision) continue;
      const stale = await staleAgainst(place.real, expected);
      if (stale) return refusedAgainst(stale, named);
      if (put?.id !== undefined) {
        const kept = await revisionFile(place.store, put.id);
        if (!kept) {
          const dropped = await noLongerKept(place.store, put.id);
          return dropped ? { outcome: "not-kept", path: named, id: put.id, ...dropped } : { outcome: "unknown", path: named };
        }
        if (await damagedRevision(kept.file, put.id)) return { outcome: "damaged", path: named, id: put.id };
        one.from = kept.file;
      }
      if (put !== null && !(await writableAt(place.real))) return { outcome: "not-a-file", path: named };
      todo.push({ ...one, now, mode: there ? there.mode & 0o7777 : null, restored: put?.id ?? null });
    }
    // The lock on the unit's steps is ours, so nobody is at work on one: each that is there was left.
    const { steps: others, unreadable } = await readSteps(home.dir);
    const givenUp = [], kept = [];
    for (const left of others) {
      const states = await statesOf(history.root, home.dir, left);
      const isOver = left.files.some((file) => asked.some(({ place }) => home.keyOf(place.key) === file.path));
      if (isOver && canBeFinished(states)) return { outcome: "unfinished", path: left.files[0].path, step: left.step };
      (isOver ? givenUp : kept).push({ left, states });
    }
    if (todo.length === 0) return { outcome: "same", files: [] };
    // Bounded: those that can be finished no more go, the oldest first; and when every one can be, one is to be before another is made.
    const going = [...unreadable.map((name) => ({ name })), ...kept.filter(({ states }) => !canBeFinished(states)).sort((a, b) => (a.left.at < b.left.at ? -1 : 1))];
    for (let over = kept.length + unreadable.length - (MOST_LEFT - 1); over > 0; over -= 1) {
      const one = going.shift();
      if (!one) {
        const [oldest] = kept.map(({ left }) => left).sort((a, b) => (a.at < b.at ? -1 : 1));
        return { outcome: "unfinished", path: oldest.files[0].path, step: oldest.step, waiting: kept.length };
      }
      givenUp.push(one);
    }
    const more = await locksToGiveUp(history, home.dir, givenUp, isHeld);
    if (more) return more;
    for (const one of givenUp) await giveUp({ ...home.history, correlationId: step }, home.dir, one);
    await clearSteps(home.dir);

    const records = todo.map(({ put, target, place }) => ({ target, real: place.real, gone: put === null }));
    return withRecords(history, records, async (kept) => {
      kept.forEach((one, i) => { todo[i].record = one; });
      const changed = await besideTurns(history, held, todo.map(({ place }) => place.real));
      const record = { step, what, unit: history.unit, origin: history.origin, writer: history.writer ?? "gateway", lines };
      const made = [];
      try {
        for (const one of todo) {
          const { put, place } = one;
          one.previous = await recordRevision(place.store, place.real, put === null ? "delete" : put.id !== undefined ? "restore" : "edit");
          if (put === null) continue;
          await makeReady(one, put.content ?? one.from);
        }
        record.files = todo.map(({ place, now, revision, previous, restored, mode, ready }) => ({ path: home.keyOf(place.key), from: now, to: revision, previous: previous?.id ?? null, restored, mode, ready }));
        await writeStep(home.dir, record);
        await takingFrom(history, goneOf(todo), () => holding(kept, () => make(() => putInPlace(history, levelDir, held, todo, made))));
      } catch (error) {
        const left = error instanceof RecordNotKept && error.isWritten ? [`${error.path} (its record could not be written)`] : [];
        for (const one of made.reverse()) await takeBack(one).catch((cause) => { left.push(`${one.named} (${cause.message})`); });
        for (const { ready } of todo) if (ready !== undefined) await fs.rm(ready, { force: true }).catch(() => undefined);
        await changed();
        // Written down still: what stayed is told, and the step can be finished.
        if (left.length > 0) throw new StepNotPutBack(left, error);
        await dropStep(home.dir, step);
        throw await stoppedBy(error, held);
      }
      await sayStep(home.history, record);
      await changed();
      for (const { remove } of todo) await remove?.();
      await dropStep(home.dir, step).catch((error) => history.warn?.(`the step ${step} is made, and its record could not be removed: ${error.message}`));
      return { outcome: "changed", files: todo.map(({ place, revision, previous }) => ({ path: place.key, revision, previous: previous?.id ?? null })) };
    });
  });
}

/** Wait for the steps being made in the unit to end, each made whole or not at all; refused as a change is when they cannot be waited for. */
export async function stepsEnded(history) {
  const steps = await stepsLock(levelOf(history));
  return steps === null ? { outcome: "outside", path: "journal" } : locked(history, "journal/steps", [steps], async () => ({ outcome: "ended" }));
}

/**
 * Make a change under `keys`, and under the locks of the files of the steps it
 * gives up too: which those are is known only once the unit's steps are held,
 * so it is then begun again under all (`locksToGiveUp`), with nothing changed.
 */
async function withLeft(history, named, keys, change) {
  const all = new Set(keys);
  for (let i = 0; i < 5; i += 1) {
    const done = await locked(history, named, [...all], (held) => change(held, (lock) => all.has(lock)));
    if (done.outcome !== "more") return done;
    for (const lock of done.locks) all.add(lock);
  }
  return { outcome: "busy", path: named }; // others kept leaving steps meanwhile
}

/** The locks still to be had before steps are given up; null when there is none. */
async function locksToGiveUp(history, levelDir, givenUp, isHeld) {
  const { dir: realLevel } = await realLevelOf(levelDir);
  const files = givenUp.flatMap(({ left }) => left?.files ?? []);
  const places = await Promise.all(files.map((file) => placeIn(history.root, levelDir, path.resolve(realLevel, file.path))));
  const locks = places.flatMap((place) => (place && !isHeld(place.lock) ? [place.lock] : []));
  return locks.length > 0 ? { outcome: "more", locks } : null;
}

/**
 * Give up a step that can be finished no more, or a record that cannot be read
 * (`name`): what it had made is said, then that it was dropped, and by whom;
 * the rest will not be made. Under the lock on the unit's steps, and those of
 * its files: a write of one is said before or after, and never in between.
 */
async function giveUp(history, levelDir, { left, states, name }) {
  if (left) {
    const done = new Set(states.filter(({ state }) => state === "done").map((one) => one.path));
    await sayStep(history, { ...left, lines: [], files: left.files.filter((file) => done.has(file.path)) }, await stepLines(levelDir, left.step));
  }
  const step = left?.step ?? name;
  await dropStep(levelDir, step);
  // Made in a folder of a channel's or a series' own, it is of no unit: said where its files are.
  const ref = history.unit ?? (await ownerOf(history.root, levelDir, "x"))?.ref;
  if (ref) await journalChange(history.root, ref, { type: "step-dropped", data: { origin: history.origin, step } }, history);
}

/** A step that stopped, and could not be put back whole: `left`, what stayed of it. Said to whoever asked, whatever stopped it. */
export class StepNotPutBack extends Error {
  constructor(left, cause) {
    super(`The step stopped, and could not be put back whole: ${left.join(", ")} stayed as the step made it, and what it held is kept`, { cause });
    this.name = "StepNotPutBack";
  }
}

/** Those of a step's files that it takes away. */
const goneOf = (todo) => todo.filter(({ revision }) => revision === null).map(({ place }) => ({ target: place.real, real: place.real }));

/** Whether a file of a step is taken away by it, as it is asked for (`put`), or as it was written down (`to`). */
const isGone = ({ put, to }) => put === null || (put === undefined && to === null);

/**
 * The judgement of a step's files, under their locks: each is where it is named, through no link, so that it leads there still is asked with the rest.
 * Who decides is asked for the agent of all of them at once, as of any change of files: what each would hold, and each that goes.
 */
function judgedStep(history, levelDir, changes) {
  // One that says who decides, or what a folder is, is told of as a move is: nothing else was judged by it meanwhile.
  const alone = persons(history) && changes.some((one) => one.put?.as === undefined && (isReadForIt(one.path) || (isGone(one) && isUnitRecord(one.path))));
  return judged(history, { alone }, async () => {
    const looks = {};
    const asked = await placesOf(history, levelDir, changes, looks);
    if (!Array.isArray(asked)) return asked;
    if (!persons(history)) return null;
    const look = await looks.library;
    const changed = asked.filter(({ put }) => put?.as === undefined);
    if (changed.length === 0) return null;
    const writes = await Promise.all(changed.map(async (one) => ({ real: one.place.real, content: isGone(one) ? null : await textToBe(look, one) })));
    askWhoDecides(look, (changed.find(({ place }) => isReadForIt(place.real)) ?? changed[0]).target, { writes });
    for (const one of changed) if (isGone(one)) askWhoDecides(look, one.target, { op: { taken: one.place.real, put: null } });
    return null;
  });
}

/** What a file of a step is to hold, where it is to be known before it does: undefined for what cannot be told, and for any other file. */
async function textToBe(look, { put, place }) {
  if (put?.content !== undefined) return put.content;
  if (put?.id === undefined || !isReadAt(look, place.real)) return undefined;
  const kept = await revisionFile(place.store, put.id);
  return kept ? readHeldText("pipeline", kept.file).catch(() => undefined) : undefined;
}

/** Where each file of a step is, by the names of its path and, with `looks`, by the library, or why the step is refused: one not in the unit, reached through a link, a record of the engine's, or named twice. */
async function placesOf(history, levelDir, changes, looks) {
  const { dir: realLevel } = await realLevelOf(levelDir);
  const asked = [];
  for (const change of changes) {
    const named = change.path;
    const target = path.resolve(levelDir, named);
    const place = await placeIn(history.root, levelDir, target);
    // One the step only counts on (`as`) is read, and a record may be.
    const hit = change.put?.as === undefined ? await recordTouched(levelDir, target, named, { ...doorOf(history, looks), real: place?.real }) : null;
    if (hit) return { outcome: "record", path: named, hit };
    if (change.put === null) await askTaken(history, named, target);
    if (!place || place.real !== path.resolve(realLevel, named)) return { outcome: "outside", path: named };
    if (!place.key) return { outcome: "not-a-file", path: named };
    asked.push({ ...change, named, target, place });
  }
  return overlapOf(asked.map(({ named, place }) => ({ named, lock: place.lock }))) ?? asked;
}

/** Make what a file will hold ready beside it, from bytes or a file on disk, with the mode of what it replaces. */
async function makeReady(one, from) {
  one.ready = temporaryFor(one.place.real);
  await fs.mkdir(path.dirname(one.place.real), { recursive: true });
  if (typeof from === "string") await fs.copyFile(from, one.ready, fs.constants.COPYFILE_FICLONE);
  else await fs.writeFile(one.ready, from);
  await fs.chmod(one.ready, one.mode ?? 0o666 & ~process.umask());
}

/** Give each file what was made ready for it, or take it away; `made` has those that were, in order. */
async function putInPlace(history, levelDir, held, todo, made) {
  await held.check();
  // One with a record beside it last: what comes after it could stop, and that is put back with it.
  for (const one of [...todo].sort((a, b) => Number(Boolean(a.record)) - Number(Boolean(b.record)))) {
    const { named, place, ready, previous, record } = one;
    if (ready === undefined) one.remove = await takeAway(history, levelDir, held, place.real);
    else {
      await held.check(place.lock);
      if (record) one.unrecord = placeWithRecord(ready, place.real, { named, fresh: !previous, keep: record.keep });
      else if (previous) await fs.rename(ready, place.real);
      else if (!(await nameIfFree(ready, place.real))) throw new FilesBusyError();
    }
    made.push(one);
  }
  for (const { ready, previous } of todo) if (ready !== undefined && !previous) await fs.rm(ready, { force: true }).catch(() => undefined);
}

/** Say a step's files in the unit's journal, then its lines; but for those `said` has: whoever was stopped may have said some. */
async function sayStep(history, { step, origin, writer, files, lines }, said = []) {
  const by = { ...history, origin, writer, correlationId: step };
  for (const { path: key, to, previous, restored } of files) {
    if (said.some(({ type, data }) => type === "file-changed" && data.path === key && (data.revision ?? null) === to && data.previous === previous)) continue;
    if (to === null) await say(by, { change: "deleted", path: key, kind: "file", previous });
    else await say(by, { change: restored === null ? "written" : "restored", path: key, kind: "file", revision: to, ...replaced(previous === null ? null : { id: previous }), ...(restored === null ? {} : { restored }) });
  }
  for (const line of lines) {
    if (!said.some(({ type }) => type === line.type)) await journalChange(history.root, history.unit, { ...line, data: { ...line.data, origin } }, by);
  }
}

/** The lines of one step in the journal of the unit at `dir`. */
async function stepLines(dir, step) {
  const text = await fs.readFile(path.join(dir, JOURNAL_RELATIVE_PATH), "utf-8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return parseJournal(text.split("\n").filter((line) => line.includes(step)).join("\n")).filter((event) => event?.correlationId === step && event.data);
}

/**
 * Finish a step a process was stopped in, from what it wrote down before it
 * began: the files it owes are put as it was to put them, and the journal says
 * the whole step, as whoever asked for it, under its own id; then that it was
 * finished after a stop, and by whom (`step-finished`), which whoever it was of
 * never said: a run that generates has no other end (#430). A file that holds
 * neither what it held nor what it was to hold was changed since: nothing is
 * then done (`stale`), and the step can be finished no more.
 */
export async function finishStep(history, step) {
  return begunAgain(history, "", (judging) => finishOnce(judging, step));
}

async function finishOnce(history, step) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: "" };
  const steps = await stepsLock(levelDir);
  if (steps === null) return { outcome: "outside", path: "journal" };
  const found = async () => (await readSteps(levelDir)).steps.find((one) => one.step === step);
  const first = await found();
  if (!first) return { outcome: "no-step" };
  const asked = await placesOf(history, levelDir, first.files);
  if (!Array.isArray(asked)) return asked;
  return locked(history, first.files[0].path, [steps, ...asked.map(({ place }) => place.lock)], async (held) => {
    const record = await found();
    if (!record) return { outcome: "no-step" }; // finished meanwhile, by whoever was at it
    const { refusal: no, make } = await judgedStep(history, levelDir, first.files);
    if (no) return no;
    const look = leftovers();
    for (const { place } of asked) await clear(history, levelDir, held, leftOf(place), look);
    const states = new Map((await statesOf(history.root, levelDir, record)).map((one) => [one.path, one]));
    for (const { path: named, state, now } of states.values()) {
      if (state === "changed") return { outcome: "stale", path: named, stale: { message: "It is neither as the step found it nor as it was to leave it", currentRevision: now } };
      if (state === "lost") return { outcome: "not-kept", path: named, id: record.files.find((one) => one.path === named).restored ?? "", droppedAt: null };
    }
    const todo = [];
    for (const { place, path: named, from, to, previous, mode } of asked) {
      if (states.get(named).state === "done") continue;
      const file = record.files.find((one) => one.path === named);
      todo.push({ named, place, now: from, revision: to, previous: previous === null ? null : { id: previous }, mode, ...(to === null ? {} : { source: await bytesOwed(place.store, record, file) }) });
    }
    return withRecords(history, asked.map(({ target, place, to }) => ({ target, real: place.real, gone: to === null })), async (kept) => {
      for (const one of todo) one.record = kept[asked.findIndex(({ named }) => named === one.named)];
      const made = [];
      const changed = await besideTurns(history, held, todo.map(({ place }) => place.real));
      try {
        for (const one of todo) if (one.source !== undefined) await makeReady(one, one.source);
        await takingFrom(history, goneOf(todo), () => holding(kept, async () => {
          await make(() => putInPlace(history, levelDir, held, todo, made));
          // One that was put in place before it was stopped may have been left with no record.
          for (const [i, { named, place }] of asked.entries()) {
            if (kept[i] && states.get(named).state === "done") kept[i].keep(await fs.readFile(place.real), { named, put: () => undefined, back: () => { throw new Error("it was there before"); } });
          }
        }));
      } catch (error) {
        // Still written down: what was made is made, and it can be asked again; but nothing it made now stays with no record.
        if (error instanceof RecordNotKept) for (const one of made.reverse()) await takeBack(one).catch((cause) => history.warn?.(`${one.named} could not be put back: ${cause.message}`));
        for (const { ready } of todo) if (ready !== undefined) await fs.rm(ready, { force: true }).catch(() => undefined);
        await changed();
        throw await stoppedBy(error, held);
      }
      const said = await stepLines(levelDir, step);
      await sayStep(history, record, said);
      // As dropping one is said, where its files are. Stopped here in turn, it is said once all the same.
      const ref = history.unit ?? (await ownerOf(history.root, levelDir, "x"))?.ref;
      if (ref && !said.some(({ type }) => type === "step-finished")) await journalChange(history.root, ref, { type: "step-finished", data: { origin: history.origin, step } }, { ...history, correlationId: step });
      await changed();
      for (const { remove } of todo) await remove?.();
      await dropStep(levelDir, step);
      return { outcome: "finished", step, files: record.files.map(({ path: key, to, previous }) => ({ path: key, revision: to, previous })) };
    });
  });
}

/** Undo one of the changes of a step that stopped, while the file is still as the step made it: whoever changed it since keeps theirs. */
async function takeBack({ place, revision, previous, remove, mode, record, unrecord }) {
  if (unrecord) await holding([record], async () => unrecord());
  const now = await fs.lstat(place.real).then((stat) => (stat.isFile() ? revisionOfFile(place.real) : ""), () => null);
  if (now !== revision) return;
  if (!previous) return fs.rm(place.real, { force: true });
  const kept = await revisionFile(place.store, previous.id);
  const ready = temporaryFor(place.real);
  await fs.copyFile(kept.file, ready, fs.constants.COPYFILE_FICLONE);
  if (mode !== null) await fs.chmod(ready, mode);
  if (now === null) await nameIfFree(ready, place.real);
  else await fs.rename(ready, place.real);
  await fs.rm(ready, { force: true });
  await remove?.();
}

/**
 * Drop a step a process was stopped in and that can be finished no more, or a
 * record that cannot be read, by its name: no file is changed, and the journal
 * says what the step had made. One that can be finished is not dropped
 * (`unfinished`): its files would stay half made.
 */
export async function giveUpStep(history, step) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: "" };
  const steps = await stepsLock(levelDir);
  if (steps === null) return { outcome: "outside", path: "journal" };
  const by = { ...history, correlationId: history.correlationId ?? newStepId() };
  return withLeft(history, "journal/steps", [steps], async (held, isHeld) => {
    const { steps: all, unreadable } = await readSteps(levelDir);
    await held.check();
    if (unreadable.includes(step)) {
      await giveUp(by, levelDir, { name: step });
      return { outcome: "dropped", step, files: [] };
    }
    const left = all.find((one) => one.step === step);
    if (!left) return { outcome: "no-step" };
    const more = await locksToGiveUp(history, levelDir, [{ left }], isHeld);
    if (more) return more;
    const states = await statesOf(history.root, levelDir, left);
    if (canBeFinished(states)) return { outcome: "unfinished", path: left.files[0].path, step };
    await giveUp(by, levelDir, { left, states });
    return { outcome: "dropped", step, files: states.map(({ path: at, state }) => ({ path: at, state })) };
  });
}

/**
 * Keep contents made for files of a unit without putting any in place
 * (ADR-0106): one of several results of a run. Each is a kept content of its
 * file from then on, as one it had held, and the journal says it (`kept`). The
 * files are one result's, so their lines are next to one another.
 */
export async function keepContents(history, files) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: files[0]?.path ?? "" };
  const asked = [];
  const looks = {};
  for (const { path: named, content } of files) {
    const target = path.resolve(levelDir, named);
    const place = await placeIn(history.root, levelDir, target);
    // Kept in the store of the very place that is judged; put in place, it is judged as a change is.
    const hit = await recordTouched(levelDir, target, named, { ...doorOf(history, looks), real: place?.real });
    if (hit) return { outcome: "record", path: named, hit };
    if (!place) return { outcome: "outside", path: named };
    if (!place.key) return { outcome: "not-a-file", path: named };
    asked.push({ named, content, place });
  }
  const both = overlapOf(asked.map(({ named, place }) => ({ named, lock: place.lock })));
  if (both) return both;
  return locked(history, asked[0]?.named ?? "", asked.map(({ place }) => place.lock), async (held) => {
    const kept = [];
    for (const { content, place } of asked) {
      const revision = revisionOf(content);
      await held.check();
      const { id } = await recordCopy(place.store, content, { mtimeMs: Date.now(), size: content.length, revision }, "edit");
      kept.push({ path: place.key, revision, id });
    }
    for (const { path: key, revision } of kept) await say(history, { change: "kept", path: key, kind: "file", revision, previous: null });
    return { outcome: "kept", files: kept };
  });
}

/**
 * Make a folder where nothing is, and the folders it is in. A path through a
 * link is made where it leads, inside the level. `allow` is asked under the lock,
 * and stops it with what it answers, unless null.
 */
export async function makeFolder(history, change) {
  return begunAgain(history, change.named ?? change.path, (judging) => makeFolderOnce(judging, change));
}

async function makeFolderOnce(history, { path: asked, named = asked, allow }) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: named };
  const target = path.resolve(levelDir, asked);
  const place = await placeIn(history.root, levelDir, target);
  const own = await recordTouched(levelDir, target, named, { real: place?.real });
  if (own) return { outcome: "record", path: named, hit: own };
  if (!place) {
    const refusal = allow ? await allow({ looks: {}, real: await realPathOf(target) }) : null;
    return refusal ? { outcome: "refused", path: named, refusal } : { outcome: "outside", path: named };
  }
  if (!place.key) return { outcome: "exists", path: named };
  return locked(history, named, [place.lock], async (held) => {
    const { refusal: no, make } = await judged(history, { still: async () => (await realPathOf(target)) === place.real }, async () => {
      const looks = {};
      const hit = await recordTouched(levelDir, target, named, { ...doorOf(history, looks), real: place.real, folder: true });
      if (hit) return { outcome: "record", path: named, hit };
      const refusal = allow ? await allow({ looks, real: place.real }) : null;
      return refusal ? { outcome: "refused", path: named, refusal } : null;
    });
    if (no) return no;
    await clear(history, levelDir, held, leftOf(place));
    if (await isThere(place.real)) return { outcome: "exists", path: named };
    if (await goesThroughFile(place.real)) return { outcome: "not-a-file", path: named };
    await held.check();
    await make(() => fs.mkdir(place.real, { recursive: true }), { places: [place.real] });
    await say(history, { change: "created", path: place.key, kind: "directory", previous: null });
    return { outcome: "made", path: named, key: place.key };
  });
}

/**
 * Put back what a delete killed midway left at `hidden`, a path in the level
 * of a name that says so. False, and nothing done, when a change of it is
 * under way in any process (never waited for: a reader asks this), or when
 * the name was too long to say whose it is (its next change finds it).
 */
export async function putBackLeft(history, hidden) {
  const levelDir = levelOf(history);
  const left = temporaryOf(path.basename(hidden));
  if (!levelDir || left?.what !== "removing" || left.of === null) return false;
  const file = path.join(path.dirname(path.resolve(levelDir, hidden)), left.of);
  // A folder reached through a link out of the level is not the level's to change.
  if (!(await placeIn(history.root, levelDir, path.dirname(file)))) return false;
  const { folds } = await realLevelOf(levelDir);
  const lock = await entryLockIn(levelDir, file);
  if (fileLockAsked(lock)) return false;
  const result = await locked({ ...history, waitMs: 0 }, file, [lock], async (held) => {
    await clear(history, levelDir, held, { file, folds });
    return { outcome: "back" };
  });
  return result.outcome === "back";
}

/**
 * Remove a file (or a link) that has been given its new place from its old
 * one, `from`, if it is that one still (`isIt`): one written there since by
 * whoever took the lock stays. `taken`, where it was put beside itself already.
 */
async function removeMoved(history, levelDir, from, isIt, taken = null) {
  for (;;) {
    const aside = taken ?? removingFor(from);
    const removed = removedFor(from);
    try {
      if (taken === null) await fs.rename(from, aside);
      taken = null;
      if (!(await isIt(aside))) {
        await putBack(history, levelDir, aside, from);
        return;
      }
      await fs.rename(aside, removed);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (await isThere(from)) continue; // put back by whoever took the lock: taken again
      return;
    }
    await fs.rm(removed, { force: true });
    return;
  }
}

/**
 * Give a file (or a link) a new name, where nothing is: made ready beside its
 * new place as a written file is, so that whoever takes the lock stops it,
 * and removed from the old place last, so that it is never at neither. Where
 * it has to be copied, it is before its turn (`make`).
 */
async function moveOne(history, levelDir, held, from, to, stat, make, { named, record }) {
  const temporary = temporaryFor(to);
  // Held open, so that no file made since can have its number.
  const open = stat.isFile() ? await fs.open(from, "r").catch(() => null) : null;
  try {
    const link = stat.isSymbolicLink() ? await fs.readlink(from) : null;
    const own = open ? await open.stat() : stat;
    if (!(await isFolder(path.dirname(to)))) await make(() => fs.mkdir(path.dirname(to), { recursive: true }));
    if (link !== null) await fs.symlink(link, temporary);
    else if (!(await lend(from, temporary, to)).linked) {
      await fs.chmod(temporary, own.mode & 0o7777);
      await fs.utimes(temporary, own.atime, own.mtime);
    }
    const put = () => {
      if (record) placeWithRecord(temporary, to, { named, fresh: true, keep: record.keep });
      else if (!nameNowIfFree(temporary, to)) throw new FilesBusyError();
      // Moved, whatever comes of this: one that cannot be taken from there now is asked again below.
      const aside = removingFor(from);
      try {
        renameSync(from, aside);
        return aside;
      } catch {
        return null;
      }
    };
    await holding([record], () => make(() => held.check(), { put, rest: async (aside) => {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
      await removeMoved(history, levelDir, from, async (at) => {
        const now = await fs.lstat(at);
        return link !== null ? now.isSymbolicLink() && (await fs.readlink(at)) === link : now.ino === own.ino && now.dev === own.dev;
      }, aside).catch((error) => history.warn?.(`the file moved to ${to} could not be removed from ${from}: ${error.message}`));
    } }));
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    if (error.code === "ENOENT") throw new FilesBusyError(); // it, or what was made ready, went
    throw error;
  } finally {
    await open?.close();
  }
}

/**
 * Move or rename a file, a link or a folder of a level to a path where
 * nothing is. The entry is moved: a link moved is the link. `allow` is asked
 * under the lock and stops the move with what it answers, unless null.
 *
 * A folder is renamed in one step, which replaces no file and no folder that
 * holds something. It is not moved into itself (`inside-itself`). Nothing is
 * moved through a link that leads to nothing (`leads-nowhere`).
 */
export async function moveFile(history, change) {
  return begunAgain(history, change.namedFrom ?? change.from, (judging) => moveAsked(judging, change));
}

/** Where a folder moved may bring a file the engine keeps a record of: a unit's cut, with its artifacts or with the unit. */
const HELD_IN_FOLDER = ["cut.json", "artifacts/cut.json"];

/** Whether the nearest thing there is on the way to a path is no folder: nothing can be put at it. */
async function goesThroughFile(file) {
  for (let at = path.dirname(file); at !== path.dirname(at); at = path.dirname(at)) {
    const stat = await fs.stat(at).catch((error) => (error.code === "ENOENT" || error.code === "ENOTDIR" ? null : Promise.reject(error)));
    if (stat) return !stat.isDirectory();
  }
  return false;
}

/** Whether the nearest thing there is on the way to a path is a link that leads to nothing. */
async function goesThroughLost(file) {
  const at = (place, read) => read(place).catch((error) => (error.code === "ENOENT" || error.code === "ENOTDIR" ? null : Promise.reject(error)));
  let on = path.dirname(file);
  while (on !== path.dirname(on) && (await at(on, fs.lstat)) === null) on = path.dirname(on);
  return (await at(on, fs.stat)) === null;
}

/** Whether a path is in the folder at `folder`, by where each really is, however it is spelled; what is not there yet, by the nearest thing on its way that is. */
async function isInside(folder, file) {
  const at = async (place, read) => read(place).catch((error) => (error.code === "ENOENT" || error.code === "ENOTDIR" ? null : Promise.reject(error)));
  const it = await at(folder, (place) => fs.lstat(place));
  if (!it?.isDirectory()) return false;
  // From where the path really leads: what a link is in is not what it leads to.
  const up = async (place) => {
    const stat = await at(place, (each) => fs.stat(each));
    if (stat === null) return place === path.dirname(place) ? false : up(path.dirname(place));
    for (let real = await fs.realpath(place); ; real = path.dirname(real)) {
      const { dev, ino } = await fs.stat(real);
      if (dev === it.dev && ino === it.ino) return true;
      if (real === path.dirname(real)) return false;
    }
  };
  return up(path.dirname(file));
}

async function moveAsked(history, { from: source, to: destination, namedFrom = source, namedTo = destination, allow }) {
  const levelDir = levelOf(history);
  if (!levelDir) return { outcome: "no-unit", path: namedFrom };
  const base = path.resolve(levelDir);
  const [from, to] = [path.resolve(base, source), path.resolve(base, destination)];
  if (from === base) return { outcome: "not-a-file", path: namedFrom };
  // The folders they are in, links followed (ADR-0104): the entry itself is moved as it is, a link included.
  for (const [file, named] of [[from, namedFrom], [to, namedTo]]) {
    if (!(await placeIn(history.root, levelDir, path.dirname(file)))) return { outcome: "outside", path: named };
  }
  // Told before anything is made on the way to it (#501).
  if (await isInside(from, to)) return { outcome: "inside-itself", path: namedFrom, other: namedTo };
  if (await goesThroughLost(to)) return { outcome: "leads-nowhere", path: namedTo };
  // Both paths under their locks, taken at once (#251): a move of a file a
  // write waits on, or onto a path being made, waits its turn.
  const { folds } = await realLevelOf(levelDir);
  const entries = [await entryPathOf(from), await entryPathOf(to)];
  return locked(history, namedFrom, [await entryLockIn(levelDir, from), await entryLockIn(levelDir, to)], async (held) => {
    const still = async () => (await entryPathOf(from)) === entries[0] && (await entryPathOf(to)) === entries[1];
    if (!(await still())) return AGAIN;
    for (const file of [from, to]) await clear(history, levelDir, held, { file, folds });
    const stat = await fs.lstat(from).catch(() => null);
    if (!stat) return { outcome: "missing", path: namedFrom };
    if (await isThere(to)) return { outcome: "exists", path: namedTo };
    // A record only the engine writes, or a folder that holds one, moved
    // away; a file moved onto one's place (#264).
    let looks = {};
    const { refusal: no, make } = await judged(history, { alone: true, still, looks: () => looks }, async () => {
      looks = {};
      const hit = await recordTouched(levelDir, from, namedFrom, { ...doorOf(history, looks), tree: true, mends: history.origin === "human", to: { target: to, named: namedTo, file: stat.isFile() } });
      if (hit) return { outcome: "record", path: hit.path, hit };
      const job = await jobNoted(history, levelDir, [from, to]);
      if (job) return { outcome: "set-job", path: namedFrom, job };
      const refusal = allow ? await allow({ looks }) : null;
      if (refusal) return { outcome: "refused", path: namedFrom, refusal };
      await askTaken(history, namedFrom, from);
      if (persons(history)) askWhoDecides(await looks.library, from, { op: { taken: entries[0], put: entries[1] } });
      await askWhetherRead(history, namedTo, (at) => neverReadMoved(from, at(entries[0]), at(entries[1])));
      return null;
    });
    if (no) return no;
    if (await goesThroughFile(to)) return { outcome: "not-a-file", path: namedTo };

    const directory = stat.isDirectory();
    // Of a folder, the file it brings that has a record: a unit's own, or its artifacts'.
    const places = directory ? HELD_IN_FOLDER.map((name) => ({ target: path.join(to, name), real: path.join(entries[1], name), folder: true, from: path.join(entries[0], name) })) : [{ target: to, real: entries[1] }];
    return withRecords(history, places, async (records) => {
      const record = records.find((one) => one !== null) ?? null;
      const changed = await besideTurns(history, held, entries, { tree: directory });
      if (stat.isFile() || stat.isSymbolicLink()) await takingFrom(history, [{ target: from, real: entries[0] }], () => moveOne(history, levelDir, held, from, to, stat, make, { named: namedTo, record }));
      else {
        await holding([record], () => make(async () => {
          await fs.mkdir(path.dirname(to), { recursive: true });
          await held.check();
        }, { put: () => {
          const put = () => renameSync(from, to);
          if (record) record.keep(null, { named: namedTo, put, back: () => renameSync(to, from) });
          else put();
        } }));
      }
      const key = (at) => path.relative(base, at).split(path.sep).join("/");
      await say(history, { change: "moved", path: key(from), to: key(to), kind: directory ? "directory" : "file", previous: null });
      await changed();
      return { outcome: "moved", path: namedFrom, directory };
    });
  });
}
