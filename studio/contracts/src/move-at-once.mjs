// ---------------------------------------------------------------------------
// A move of the library made at once, told to every process of the engine
// ---------------------------------------------------------------------------
// The count of library-moves.mjs, for what cannot wait: the helper
// (guarded-write.mjs), and what moves something beside it.
// ---------------------------------------------------------------------------

import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import * as path from "node:path";
import { EPISODES_CONTAINER, FILM_MANIFEST, SCENES_CONTAINER, SERIES_CONTAINER, SHOTS_CONTAINER, WORKSPACE_DIR } from "./layout.mjs";
import { NONE, TOLD, countOf, goOn, movesFile, uncounted } from "./library-moves.mjs";

/** The count of the library at `root` (its real path) as it is now, to be compared with itself. */
export function movesOf(root) {
  const file = movesFile(root);
  try {
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    // One that could not be made then was told by the look.
    if (!stat) return NONE;
    const count = countOf(stat);
    if (count !== null) accessSync(file, constants.W_OK);
    return count ?? uncounted();
  } catch {
    return uncounted();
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

/** Whether a folder is a channel or a film, by what one has. */
const isProject = (dir) => [FILM_MANIFEST, WORKSPACE_DIR, SERIES_CONTAINER, SCENES_CONTAINER].some((name) => existsSync(path.join(dir, name)));

/** The folders that hold levels: what is in one is a series, an episode, a scene or a shot, and no project. */
const OF_LEVELS = new Set([SERIES_CONTAINER, EPISODES_CONTAINER, SCENES_CONTAINER, SHOTS_CONTAINER]);

/**
 * The library a file is in, by the channel or the film nearest on its way, as
 * the path is asked, no link followed: a project kept elsewhere is of the
 * library that names it. For what was told of no library; null when it is in none.
 */
export function libraryOf(file) {
  for (let dir = path.dirname(path.resolve(file)); path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    if (!OF_LEVELS.has(path.basename(path.dirname(dir))) && isProject(dir)) return path.dirname(dir);
  }
  return null;
}

/** Move, take away or link the file or folder at `file` by `work`, at once, telling its library, `root` where the caller knows it: for what moves one beside guarded-write.mjs. */
export function movingIn(file, work, root = libraryOf(file)) {
  if (root === null || !existsSync(root)) return work();
  const real = realpathSync(root);
  tell(real);
  try {
    return work();
  } finally {
    tell(real);
  }
}
