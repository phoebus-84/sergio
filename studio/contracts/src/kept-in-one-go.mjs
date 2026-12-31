// ---------------------------------------------------------------------------
// What is written in one go in a channel's or a series' own files, in its history
// ---------------------------------------------------------------------------
// A style, a character, a cast, a source are written at once, several files by
// one work that reads what it wrote (guarded-write.mjs, inside doors.mjs
// `inOneGo`). Here such a work is done as history keeps a change of files
// (file-history.mjs): under the files' locks, each kept in the one store
// before it is replaced or taken away, and each said in the level's journal,
// all as one step, whose undo puts the whole back.
//
// Which files a work writes is told by what writes them, as it does
// (write-ledger.mjs `reportWrite`): nobody lists them beforehand. What it says
// of each is by comparing what it was with what it is: one put back, or written
// the same, is no change. A work that fails is said too, for what it left.
//
// A film's documents, and an episode's, are written by the same functions and
// are no level's own: for them the work is done as `inOneGo` does it, and
// nothing more, but where the caller names the unit whose history it is. A
// unit may have an agent's turn open on it: what is written is then told from
// what the agent did to the same files by itself, as a file's change is
// (`besideTurns`, turn-files.mjs).
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { inOneGo, whoAsks } from "./doors.mjs";
import { withLibraryLocks } from "./file-locks.mjs";
import { say } from "./file-history.mjs";
import { ownerOf, placeIn, realPathOf } from "./file-place.mjs";
import { revisionOfFile } from "./file-revisions.mjs";
import { recordRevisionNow } from "./file-revisions-now.mjs";
import { newStepId } from "./step-id.mjs";
import { besideTurns } from "./turn-files.mjs";
import { withKeeping } from "./write-ledger.mjs";

const isIn = (dir, file) => file.startsWith(dir + path.sep);

/** The files under a folder, links not followed. */
const filesUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

/**
 * Do `work` in one go (`inOneGo`), as a change of the files of the level that
 * the folder `dir` is, or is in. `places`: the files and folders below `dir`
 * that it writes, held while it does; `aside`, folders of the level where the
 * work sets a copy aside of what it replaces, which the history keeps itself:
 * what is made there is not said. `unit`: the film's unit that `dir` is the folder of, whose journal says it.
 * `copied`: of a file that is made by it, by its path in the level, what it is a copy of, said in its line.
 */
export async function keptInOneGo(root, dir, places, work, { aside = [], unit = null, copied = null, warn = (message) => console.warn(message) } = {}) {
  const owner = unit ? { dir } : await ownerOf(root, dir, "x");
  if (!owner) return inOneGo(root, work);
  const { origin, step = newStepId(), writer = "pi" } = whoAsks();
  const level = await realPathOf(owner.dir);
  const history = { root, unit, levelDir: owner.dir, origin, writer, correlationId: step, warn };
  const locks = [];
  const reals = [];
  for (const place of places) {
    const found = await placeIn(root, owner.dir, path.resolve(dir, place));
    if (!found) continue; // one that leads out is refused as it is written
    locks.push(found.lock);
    reals.push(found.real);
  }
  return withLibraryLocks(root, [...new Set(locks)], async (held) => {
    /** Each file first met, by its path: what it is kept under, or null where nothing was. A folder is told by its files (guarded-write.mjs). */
    const before = new Map();
    const keep = (files) => {
      for (const file of files) {
        if (before.has(file) || !isIn(level, file)) continue;
        const stat = lstatSync(file, { throwIfNoEntry: false });
        before.set(file, stat?.isFile() ? recordRevisionNow(level, path.relative(level, file).split(path.sep).join("/"), file) : null);
      }
    };
    const noted = unit ? await besideTurns(history, held, reals, { tree: true }) : async () => undefined;
    try {
      return await withKeeping(keep, () => inOneGo(root, () => {
        held.checkNow(); // the look taken for the work may take a while
        return work();
      }));
    } finally {
      // The change is made, whatever comes of this.
      await sayWritten(history, level, before, aside, copied).catch((error) => warn(`what was changed in ${path.basename(level)} could not all be said in its journal: ${error.message}`));
      await noted().catch((error) => warn(`what was changed in ${path.basename(level)} could not be told from an agent's own work there: ${error.message}`));
    }
  });
}

/** Say what became of each file: made, written over or taken away; nothing of one that is as it was. */
async function sayWritten(history, level, before, aside, copied) {
  const now = new Map();
  for (const file of before.keys()) {
    const stat = await fs.lstat(file).catch(() => null);
    if (stat?.isDirectory()) for (const each of filesUnder(file)) if (!before.has(each)) now.set(each, null);
    if (!stat?.isDirectory()) now.set(file, before.get(file));
  }
  for (const [file, was] of now) {
    const at = path.relative(level, file).split(path.sep);
    if (was === null && aside.includes(at[0])) continue;
    const there = await fs.lstat(file).catch(() => null);
    const revision = there?.isFile() ? await revisionOfFile(file) : null;
    if (revision === (was?.revision ?? null)) continue;
    const key = at.join("/");
    if (revision === null) await say(history, { change: "deleted", path: key, kind: "file", previous: was.id });
    else await say(history, { change: "written", path: key, kind: "file", revision, ...(was ? { previous: was.id } : { previous: null, fromNothing: true, ...(copied?.path === key ? { copiedFrom: copied.from } : {}) }) });
  }
}
