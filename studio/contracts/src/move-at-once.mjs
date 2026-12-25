// ---------------------------------------------------------------------------
// A move of the library made at once, told to every process of the engine
// ---------------------------------------------------------------------------
// The count of library-moves.mjs, for what cannot wait: the helper
// (guarded-write.mjs), and what moves something beside it.
// ---------------------------------------------------------------------------

import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import * as path from "node:path";
import { NONE, TOLD, countOf, folderOf, goOn, movesFile, uncounted } from "./library-moves.mjs";

/** The count of the library at `root` (its real path) as it is now, to be compared with itself. */
export function movesOf(root) {
  const file = movesFile(root);
  try {
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    // None is told of in a folder there is not, or that is one: a link to nothing has the name of one that cannot be made.
    if (!stat) return lstatSync(path.dirname(file), { throwIfNoEntry: false })?.isSymbolicLink() && !existsSync(path.dirname(file)) ? uncounted() : NONE;
    const count = countOf(stat);
    if (count !== null) accessSync(file, constants.W_OK);
    return count ?? uncounted();
  } catch {
    return uncounted();
  }
}

/** Which folder is at a place, whatever it is called: null when none is, or it cannot be told. */
export function whichFolder(dir) {
  try {
    return folderOf(statSync(dir, { bigint: true, throwIfNoEntry: false }));
  } catch {
    return null;
  }
}

/** Whether `folder` is one with nothing in it, as it is now. */
export function holdsNothing(folder) {
  try {
    return readdirSync(folder).length === 0;
  } catch {
    return false;
  }
}

/** Never throws: a count that cannot be told of cannot be read either. */
function tell(root) {
  const file = movesFile(root);
  try {
    try {
      appendFileSync(file, ".", TOLD);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, ".", TOLD);
    }
  } catch { /* no file it can write */ }
}

/**
 * Move, take away or link something of the library at `root` by `work`, at
 * once, and tell of it. `moved` is handed the count to go on by, for whoever
 * had read `before`, whether or not `work` throws.
 */
export function movedAt(root, before, work, moved) {
  const from = movesOf(root);
  tell(root);
  try {
    return work();
  } finally {
    tell(root);
    moved(goOn(before, from, movesOf(root)));
  }
}

/**
 * Move, take away or link the file or folder at `file` by `work`, at once,
 * telling the library at `root`: for what moves one beside guarded-write.mjs.
 * The caller says which library it is, and none is looked for: with none given
 * it throws, and nothing is done.
 */
export function movingIn(file, work, root) {
  if (!root) throw new Error(`${path.basename(file)} was not moved or taken away: which library it is in was not said. It is a fault of the engine's, to be reported`);
  if (!existsSync(root)) return work();
  const real = realpathSync(root);
  tell(real);
  try {
    return work();
  } finally {
    tell(real);
  }
}
