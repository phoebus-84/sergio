// ---------------------------------------------------------------------------
// A folder of work that is written in after a while
// ---------------------------------------------------------------------------
// A fetch, a comparison, an alignment, a job: the library may have been changed
// by the time they have something to write, and their folder may be elsewhere.
// ---------------------------------------------------------------------------

import { statSync } from "node:fs";
import * as path from "node:path";
import { inOneGo, lookedAt } from "./doors.mjs";
import { FilesBusyError } from "./file-locks.mjs";
import { whereUnitIs } from "./unit-outputs.mjs";

/** Which folder is at a place, whatever it is called: null when none is. */
function whichFolder(dir) {
  const stat = statSync(dir, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev} ${stat.ino}` : null;
}

/**
 * The folder of work `dir` as it is now, for what takes a while before it
 * writes in it (`root`, its library, where the caller knows it): the function answered does its `work` in one go, by a look taken
 * then (doors.mjs `inOneGo`), and only while `dir` is the same folder. One that was
 * renamed, moved or taken away meanwhile is not made again where it was:
 * FILE_BUSY, and nothing is written. Its `isStill` says whether it is the same.
 */
export function folderNow(dir, root = lookedAt() ?? whereUnitIs(dir).root) {
  const was = whichFolder(dir);
  const isStill = () => whichFolder(dir) === was;
  const here = (work) => inOneGo(root, () => {
    if (!isStill()) throw new FilesBusyError(`${path.basename(path.resolve(dir))} was renamed, moved or taken away while this was made for it: nothing was written where it was, try again`);
    return work();
  });
  return Object.assign(here, { isStill });
}
