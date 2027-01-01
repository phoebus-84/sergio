// ---------------------------------------------------------------------------
// A file of the library, written by whoever writes one beside the history
// ---------------------------------------------------------------------------
// The history function (file-history.mjs) writes what a route of files or a
// tool puts in a unit. What else writes there does it here: the doors are asked
// for the real place (doors.mjs), a new file is made beside it and takes its
// name in one rename, so that no reader sees half of it and no other name of
// the file it replaces changes, and the write is reported to the ledger of the
// request it serves (ADR-0090). A link at the path is followed, and stays.
//
// All of it is done at once: for code that cannot wait, and for code that can,
// inside `atTheDoors`.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import { chmodSync, constants, linkSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { DoorRefused, askNoUnit, askTheDoors, askWhereFrom, mayDecideHere, movedHere, askTogether } from "./doors.mjs";
import { NotRegularFile } from "./disk.mjs";
import { FilesBusyError } from "./file-locks.mjs";
import { readHeldSync, readHeldTextSync } from "./held-files.mjs";
import { FileTooLarge, copyRegularFileSync } from "./regular-file.mjs";
import { reportWrite } from "./write-ledger.mjs";
import { temporaryFor } from "./write-temporary.mjs";
import { realPathOfSync } from "./write-place.mjs";
import { engineRecordAt, guardedName } from "./engine-records.mjs";
import { isPersons } from "./guarded-names.mjs";
import { saysSpend } from "./older-spend.mjs";
import { isReadForIt, neverRead } from "./who-decides.mjs";

/** File systems with no hard links: a new file is then made by its own name, exclusively. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EXDEV"]);

const entryOf = (file) => path.join(realPathOfSync(path.dirname(path.resolve(file))), path.basename(file));

/** The record a writer keeps, where `real` is that one by its own name; of what it writes beside it, nothing is its own. */
const ownAt = (real, own) => (own === undefined || isPersons(own) || engineRecordAt(real.split(path.sep), true) === own ? own : undefined);

const saysNothing = (content) => typeof content === "string" && content.split(/\r?\n/).every((line) => /^\s*(#.*)?$/.test(line));

/** Whether `file` is a settings file by its own name, of only blank lines and comments, as one is made with its unit: it sets nothing. Any other file that is only a heading is a text, whatever reads it. */
const isQuiet = (file, content) => guardedName(path.basename(file)) === "settings.yaml" && saysNothing(content);
/** The same, where nothing is at `real`: it takes the place of nothing. */
const makesQuiet = (file, content, real) => isQuiet(file, content) && !statSync(real, { throwIfNoEntry: false });

/** Whether to say where a file is written is to say all that it changes: not of settings that say something, which are read by what they say. */
const tellsAll = (file, quiet) => quiet || guardedName(path.basename(file)) !== "settings.yaml";

const MANIFEST = "manifest.json";
/** Whether writing `content` as `file` may bring older spend: only a manifest does, and one, or the folder it is in, whose content is not known may. */
const bringsSpend = (file, content) => {
  const name = guardedName(path.basename(file));
  return content === undefined ? name === MANIFEST || name === "assets" : name === MANIFEST && saysSpend(content);
};
/** The same of what is at `made`, a file or a folder, given the name `file`. */
const bringsSpendFrom = (made, file) => {
  const name = guardedName(path.basename(file));
  if (name !== MANIFEST && name !== "assets") return false;
  try {
    return saysSpend(readHeldSync("assets", name === MANIFEST ? made : path.join(made, MANIFEST)));
  } catch (error) {
    return error.code !== "ENOENT"; // an empty folder brings none
  }
};

/** What `file` will hold, given what is at `from`: read of settings and of what says who decides, for the doors; not known of what is no file. */
function heldFrom(from, file) {
  const isSettings = guardedName(path.basename(file)) === "settings.yaml";
  if (!(isSettings || isReadForIt(file)) || lstatSync(from).isSymbolicLink()) return undefined;
  const text = textAt(isSettings ? "settings" : "pipeline", from);
  // Nobody is given a pipeline's file that the engine would not read.
  const unread = text === undefined && !isSettings ? neverRead(path.join(...file.split(path.sep).slice(-2)), statSync(from).size) : null;
  if (unread !== null) throw new DoorRefused("FORBIDDEN", unread, { path: file });
  return text;
}

/** What the file of `kind` at `file` says; undefined where what is there is no file, or is longer than one: nothing is known of it. */
function textAt(kind, file) {
  try {
    return readHeldTextSync(kind, file);
  } catch (error) {
    if (error instanceof NotRegularFile || error instanceof FileTooLarge) return undefined;
    throw error;
  }
}

/** Give what is at `temporary` the name `real`, only where nothing is: EEXIST, as the disk says it. */
export function nameFresh(temporary, real) {
  try {
    linkSync(temporary, real);
  } catch (error) {
    if (!NO_HARD_LINKS.has(error.code)) throw error;
    copyRegularFileSync(temporary, real, constants.COPYFILE_EXCL);
  }
}

/** Write `file`, whose real place is `real`, by `work`; where it says who decides, the library's other processes are told, as of a move, and it is written only while none of them told of one since it was judged. */
const told = (file, real, work) => (mayDecideHere(real) ? movedHere(file, work, { judged: true }) : work());

/** Make `real` by `make(temporary)`; `fresh`, only where nothing is (EEXIST, as the disk says it). */
function putAt(real, make, { fresh = false } = {}) {
  mkdirSync(path.dirname(real), { recursive: true });
  const temporary = temporaryFor(real);
  try {
    make(temporary);
    const kept = fresh ? undefined : statSync(real, { throwIfNoEntry: false })?.mode;
    if (kept !== undefined) chmodSync(temporary, kept & 0o7777);
    reportWrite(real, () => (fresh ? nameFresh(temporary, real) : renameSync(temporary, real)));
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Write `content` as the file at `file`, making its folders. `fresh`: only
 * where nothing is, else the disk's EEXIST. `own`: the record of the engine's,
 * or a cut's, that this writer keeps, at its own name.
 */
export function putFile(file, content, { fresh, own } = {}) {
  const real = realPathOfSync(path.resolve(file));
  const quiet = makesQuiet(file, content, real);
  askTheDoors(file, real, { own: ownAt(real, own), quiet, tells: tellsAll(file, quiet), brings: bringsSpend(file, content), content, file: true });
  told(file, real, () => putAt(real, (temporary) => writeFileSync(temporary, content, { flag: "wx" }), { fresh }));
}

/**
 * Write several files, or none: the doors are asked for every one first, and who decides for all of them together, each
 * is made beside its place, and then all take their names; those that did are
 * put back when one cannot.
 */
export function putFiles(files) {
  const made = files.map(({ file, content }) => {
    const real = realPathOfSync(path.resolve(file));
    askTheDoors(file, real, { brings: bringsSpend(file, content), content, file: true });
    return { file, real, content, temporary: temporaryFor(real), was: statSync(real, { throwIfNoEntry: false }) ? readHeldSync("media", real) : null };
  });
  askTogether(made);
  try {
    for (const { real, content, temporary } of made) {
      mkdirSync(path.dirname(real), { recursive: true });
      writeFileSync(temporary, content, { flag: "wx" });
    }
    reportWrite(made.map(({ real }) => real), () => {
      const done = [];
      try {
        for (const each of made) {
          renameSync(each.temporary, each.real);
          done.push(each);
        }
      } catch (error) {
        for (const { real, temporary, was } of done) {
          if (was === null) rmSync(real, { force: true });
          else {
            writeFileSync(temporary, was, { flag: "wx" });
            renameSync(temporary, real);
          }
        }
        throw error;
      }
    });
  } finally {
    for (const { temporary } of made) rmSync(temporary, { force: true });
  }
}

/** Copy the file at `from` as the one at `file`; `own` as putFile's. */
export function putCopy(from, file, { own } = {}) {
  const real = realPathOfSync(path.resolve(file));
  askWhereFrom(from, realPathOfSync(path.resolve(from)));
  askTheDoors(file, real, { own: ownAt(real, own), tells: tellsAll(file, false), brings: bringsSpendFrom(from, file), content: heldFrom(from, file), file: true });
  told(file, real, () => putAt(real, (temporary) => copyRegularFileSync(from, temporary, constants.COPYFILE_FICLONE)));
}

/** What a folder holds, by the names below it, links not followed; nothing for a file. */
function filesIn(folder, names = []) {
  if (!lstatSync(path.join(folder, ...names), { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(path.join(folder, ...names), { withFileTypes: true }).flatMap((entry) => {
    const below = [...names, entry.name];
    return [path.join(...below), ...(entry.isDirectory() ? filesIn(folder, below) : [])];
  });
}

/** Whether a file, and no folder nor link, is at `at`. */
const isFile = (at) => lstatSync(at, { throwIfNoEntry: false })?.isFile() ?? false;

/** Whether anything but an empty folder is at `entry`. */
function holdsAnything(entry) {
  const there = lstatSync(entry, { throwIfNoEntry: false });
  return Boolean(there) && !(there.isDirectory() && readdirSync(entry).length === 0);
}

/** A settings file of a folder just made, that sets nothing, where none is yet. */
const quietIn = (made, put) => guardedName(path.basename(made)) === "settings.yaml" && !lstatSync(made).isSymbolicLink() && makesQuiet(made, textAt("settings", made), put);

/**
 * Give a file, or a folder, made beside its place, on the same disk, the name
 * it was made for, making its folders; a link there is replaced and not followed. A folder is asked
 * for with all that is in it. `fresh`, for a file: only where nothing is, else
 * the disk's EEXIST; `own` as putFile's, for what it holds.
 */
export function putMade(temporary, file, { fresh = false, own } = {}) {
  const entry = entryOf(file);
  askWhereFrom(temporary, realPathOfSync(path.resolve(temporary)));
  const held = filesIn(temporary);
  // Where nothing is, or an empty folder, it takes the place of nothing; and it brings no link.
  const isLink = (at) => lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  const alone = !fresh && (holdsAnything(entry) || [temporary, ...held.map((each) => path.join(temporary, each))].some(isLink));
  askTheDoors(file, entry, { own: ownAt(entry, own), gone: !fresh, alone, tells: tellsAll(file, false), brings: bringsSpendFrom(temporary, file), content: heldFrom(temporary, file), file: isFile(temporary) });
  const puts = held.map((each) => ({ each, file: path.join(file, each), real: path.join(entry, each), content: heldFrom(path.join(temporary, each), path.join(entry, each)) }));
  for (const { each, file: named, real: put, content } of puts) {
    const quiet = quietIn(path.join(temporary, each), put);
    askTheDoors(named, put, { own: ownAt(put, own), quiet, tells: tellsAll(put, quiet), brings: bringsSpendFrom(path.join(temporary, each), put), content, file: isFile(path.join(temporary, each)) });
  }
  // A folder among them is none of its files.
  askTogether(puts.filter(({ each }) => isFile(path.join(temporary, each))));
  mkdirSync(path.dirname(entry), { recursive: true });
  if (fresh) reportWrite(entry, () => nameFresh(temporary, entry));
  // Each file under it is written by the rename too: whose it is, is told of it by its own name.
  else movedHere(file, () => reportWrite([entry, ...held.map((each) => path.join(entry, each))], () => renameSync(temporary, entry)));
  if (fresh) rmSync(temporary, { force: true });
}

/**
 * Make the folder at `dir`, only where nothing is (EEXIST, as the disk says
 * it), and those on the way to it. For a work done in one go (doors.mjs
 * `inOneGo`) it is written, as a file is: what goes in it goes by the same look.
 */
export function makeFolder(dir, { own } = {}) {
  const real = realPathOfSync(path.resolve(dir));
  askTheDoors(dir, real, { own: ownAt(real, own), tells: true, brings: false });
  mkdirSync(path.dirname(real), { recursive: true });
  mkdirSync(real);
}

/** Ask for a place that something else is about to make a file or a folder at (a link, a program's output). Answers where it is. `own` as putFile's; `content`, what is to be written there, where it is known; `here`, that it is written by one of these functions, which says so as it does. */
export function placeAsked(file, { own, content, here = content !== undefined } = {}) {
  const real = realPathOfSync(path.resolve(file));
  askTheDoors(file, real, { own: ownAt(real, own), only: true, quiet: makesQuiet(file, content, real), tells: here, brings: bringsSpend(file, content), content });
  return real;
}

/**
 * Take away the file or the link at `file`; nothing when none is there. `own`
 * as putFile's; `quiet`, for what a call takes back of a unit it made: a
 * settings file goes too, while it sets nothing.
 */
export function takeAway(file, { own, quiet = false } = {}) {
  const entry = entryOf(file);
  const isSettings = quiet && guardedName(path.basename(file)) === "settings.yaml" && isFile(entry);
  askTheDoors(file, entry, { own: ownAt(entry, own), gone: true, quiet: isSettings && isQuiet(file, textAt("settings", entry)) });
  if (lstatSync(entry, { throwIfNoEntry: false })) movedHere(file, () => reportWrite(entry, () => rmSync(entry, { force: true })));
}

/**
 * Take away the folder at `folder`: asked for with all that is in it, or, with
 * `empty`, only when nothing is (the disk's ENOTEMPTY). A link there is taken
 * away as it is.
 */
export function takeFolder(folder, { empty = false, own } = {}) {
  const entry = entryOf(folder);
  if (!lstatSync(entry, { throwIfNoEntry: false })) return;
  if (!empty) askNoUnit(folder, entry);
  const held = empty ? [] : filesIn(entry);
  askTheDoors(folder, entry, { own: ownAt(entry, own), gone: true });
  for (const each of held) askTheDoors(path.join(folder, each), path.join(entry, each), { own: ownAt(path.join(entry, each), own), brings: false, content: null });
  const told = held.length > 0 ? held.map((each) => path.join(entry, each)) : entry;
  movedHere(folder, () => reportWrite(told, () => (empty ? rmdirSync(entry) : rmSync(entry, { recursive: true, force: true }))));
}

/** Move a folder to a place where nothing is; `files`, what it holds, is what the ledger is told. */
export function moveFolder(from, to, files) {
  const [taken, put] = [entryOf(from), realPathOfSync(path.resolve(to))];
  // Told before anything is made on the way to it (#501).
  const itself = lstatSync(taken);
  for (let at = path.dirname(put); itself.isDirectory(); at = path.dirname(at)) {
    const { dev, ino } = statSync(at, { throwIfNoEntry: false }) ?? {};
    if (dev === itself.dev && ino === itself.ino) throw Object.assign(new Error(`${path.basename(from)} cannot be moved into itself: ${path.basename(to)} would be inside it. Nothing was changed`), { code: "INSIDE_ITSELF" });
    if (at === path.dirname(at)) break;
  }
  askNoUnit(from, taken);
  askTheDoors(from, taken, { gone: true });
  askTheDoors(to, put);
  for (const each of filesIn(taken)) {
    askTheDoors(path.join(from, each), path.join(taken, each), { brings: false, content: null });
    askTheDoors(path.join(to, each), path.join(put, each), { content: heldFrom(path.join(taken, each), path.join(to, each)), file: isFile(path.join(taken, each)) });
  }
  askTogether([], { op: { file: from, taken, put } });
  mkdirSync(path.dirname(put), { recursive: true });
  movedHere(to, () => reportWrite(files.flatMap((each) => [path.join(taken, each), path.join(put, each)]), () => renameSync(taken, put)));
}

/** A file was put in place, and the record the engine keeps of it could not be written. `isWritten`: nor could what was there be put back, and the file is as it was asked. */
export class RecordNotKept extends Error {
  constructor(named, isWritten, cause) {
    super(isWritten
      ? `${named} was written, and the engine's record of it was not: it reads as changed outside the studio's tools until a person keeps it`
      : `${named} was not written: the engine's record of it could not be, and what was there is back`, { cause });
    this.name = "RecordNotKept";
    this.path = named;
    this.isWritten = isWritten;
  }
}

/** Put a file in place and write the record kept of it, or neither: `put`, then `record`, and `back` where that fails. All of it at once, with nothing awaited between. */
export function putWithRecord({ named, put, back, record }) {
  put();
  try {
    return record();
  } catch (cause) {
    try {
      back();
    } catch {
      throw new RecordNotKept(named, true, cause);
    }
    throw new RecordNotKept(named, false, cause);
  }
}

/**
 * Give `temporary` the name `real` with the record that `keep` writes of its
 * bytes, or do neither. `fresh`, only where nothing is (EEXIST). For the
 * history, which has asked for both: nothing is asked for here.
 */
export function placeWithRecord(temporary, real, { named, fresh, keep }) {
  const aside = temporaryFor(real);
  try {
    let bytes = null;
    try {
      bytes = readHeldSync("media", temporary);
    } catch { /* a link that leads to nothing there */ }
    return keep(bytes, {
      named,
      put: () => {
        if (fresh) {
          try {
            return nameFresh(temporary, real);
          } catch (error) {
            throw error.code === "EEXIST" ? new FilesBusyError() : error;
          }
        }
        nameFresh(real, aside);
        renameSync(temporary, real);
      },
      back: () => (fresh ? rmSync(real) : renameSync(aside, real)),
    });
  } finally {
    rmSync(aside, { force: true });
  }
}
