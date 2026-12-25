// ---------------------------------------------------------------------------
// A move of the library made at once, told to every process of the engine
// ---------------------------------------------------------------------------
// The count of library-moves.mjs, for what cannot wait: the helper
// (guarded-write.mjs), and what moves something beside it.
// ---------------------------------------------------------------------------

import { appendFileSync, existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import * as path from "node:path";
import { FILM_MANIFEST, SCENES_CONTAINER, SERIES_CONTAINER, WORKSPACE_DIR } from "./layout.mjs";
import { TOLD, countOf, goOn, movesFile, unread } from "./library-moves.mjs";

/** The count of the library at `root` (its real path) as it is now, to be compared with itself. */
export function movesOf(root) {
  try {
    return countOf(lstatSync(movesFile(root), { bigint: true, throwIfNoEntry: false }));
  } catch (error) {
    return unread(error);
  }
}

/** Never throws: how a library that cannot be written is told of is said in library-moves.mjs. */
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
  } catch { /* read only, or full */ }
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

/** Whether a folder is a channel or a film, by what one has. */
const isProject = (dir) => [FILM_MANIFEST, WORKSPACE_DIR, SERIES_CONTAINER, SCENES_CONTAINER].some((name) => existsSync(path.join(dir, name)));

/** The library a file is in, by the outermost folder on its way that is a channel or a film: for what moves a file and was told of no library. Null when it is in none. */
export function libraryOf(file) {
  let dir = path.dirname(path.resolve(file));
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  let root = null;
  for (dir = realpathSync(dir); path.dirname(dir) !== dir; dir = path.dirname(dir)) if (isProject(dir)) root = path.dirname(dir);
  return root;
}

/** Move, take away or link the file or folder at `file` by `work`, at once, telling the library it is in: for what moves one beside guarded-write.mjs. */
export function movingIn(file, work) {
  const root = libraryOf(file);
  if (root === null) return work();
  tell(root);
  try {
    return work();
  } finally {
    tell(root);
  }
}
