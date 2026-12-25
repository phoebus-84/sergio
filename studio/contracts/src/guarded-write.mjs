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
import { chmodSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { askTheDoors } from "./doors.mjs";
import { reportWrite } from "./write-ledger.mjs";
import { temporaryFor } from "./write-temporary.mjs";
import { realPathOfSync } from "./write-place.mjs";

/** File systems with no hard links: a new file is then made by its own name, exclusively. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EXDEV"]);

const entryOf = (file) => path.join(realPathOfSync(path.dirname(path.resolve(file))), path.basename(file));

/** Only blank lines and comments: a settings file made with its unit, which sets nothing. */
const saysNothing = (content) => typeof content === "string" && content.split(/\r?\n/).every((line) => /^\s*(#.*)?$/.test(line));

/** Make `real` by `make(temporary)`; `fresh`, only where nothing is (EEXIST, as the disk says it). */
function putAt(real, make, { fresh = false } = {}) {
  mkdirSync(path.dirname(real), { recursive: true });
  const temporary = temporaryFor(real);
  try {
    make(temporary);
    const kept = fresh ? undefined : statSync(real, { throwIfNoEntry: false })?.mode;
    if (kept !== undefined) chmodSync(temporary, kept & 0o7777);
    reportWrite(real, () => {
      if (!fresh) return renameSync(temporary, real);
      try {
        linkSync(temporary, real);
      } catch (error) {
        if (!NO_HARD_LINKS.has(error.code)) throw error;
        copyFileSync(temporary, real, constants.COPYFILE_EXCL);
      }
    });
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
  askTheDoors(file, real, { own, quiet: saysNothing(content) && !statSync(real, { throwIfNoEntry: false }) });
  putAt(real, (temporary) => writeFileSync(temporary, content, { flag: "wx" }), { fresh });
}

/**
 * Write several files, or none: the doors are asked for every one first, each
 * is made beside its place, and then all take their names; those that did are
 * put back when one cannot.
 */
export function putFiles(files) {
  const made = files.map(({ file, content }) => {
    const real = realPathOfSync(path.resolve(file));
    askTheDoors(file, real);
    return { real, content, temporary: temporaryFor(real), was: statSync(real, { throwIfNoEntry: false }) ? readFileSync(real) : null };
  });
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

/** Copy the file at `from` as the one at `file`. */
export function putCopy(from, file) {
  const real = realPathOfSync(path.resolve(file));
  askTheDoors(file, real);
  putAt(real, (temporary) => copyFileSync(from, temporary, constants.COPYFILE_FICLONE));
}

/** What a folder holds, by the names below it, links not followed; nothing for a file. */
function filesIn(folder, names = []) {
  if (!lstatSync(path.join(folder, ...names), { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(path.join(folder, ...names), { withFileTypes: true }).flatMap((entry) => {
    const below = [...names, entry.name];
    return [path.join(...below), ...(entry.isDirectory() ? filesIn(folder, below) : [])];
  });
}

/** Give a file, or a folder, made beside its place, on the same disk, the name it was made for; a link there is replaced and not followed. `own` as of putFile. */
export function putMade(temporary, file, { own } = {}) {
  const entry = entryOf(file);
  askTheDoors(file, entry, { gone: true, own });
  for (const each of filesIn(temporary)) askTheDoors(path.join(file, each), path.join(entry, each));
  reportWrite(entry, () => renameSync(temporary, entry));
}

/** Ask for a place that something else is about to make a file or a folder at (a link, a program's output). Answers where it is. `own` as of putFile. */
export function placeAsked(file, { own } = {}) {
  const real = realPathOfSync(path.resolve(file));
  askTheDoors(file, real, { own });
  return real;
}

/** Take away the file or the link at `file`; nothing when none is there. `own` as of putFile. */
export function takeAway(file, { own } = {}) {
  const entry = entryOf(file);
  askTheDoors(file, entry, { gone: true, own });
  reportWrite(entry, () => rmSync(entry, { force: true }));
}

/** Move a folder to a place where nothing is; `files`, what it holds, is what the ledger is told. */
export function moveFolder(from, to, files) {
  const [taken, put] = [entryOf(from), realPathOfSync(path.resolve(to))];
  askTheDoors(from, taken, { gone: true });
  askTheDoors(to, put);
  for (const each of filesIn(taken)) {
    askTheDoors(path.join(from, each), path.join(taken, each));
    askTheDoors(path.join(to, each), path.join(put, each));
  }
  mkdirSync(path.dirname(put), { recursive: true });
  reportWrite(files.flatMap((each) => [path.join(taken, each), path.join(put, each)]), () => renameSync(taken, put));
}
