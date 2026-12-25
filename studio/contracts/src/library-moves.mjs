// ---------------------------------------------------------------------------
// The count of a library's moves, for every process of the engine
// ---------------------------------------------------------------------------
// What the agent writes is judged by a look at the whole library (doors.mjs,
// file-history.mjs), and a move, a removal or a link made changes what paths
// lead to. The gateway, a tool's own process and the command line all work on
// one library, so the count of what was moved is kept in it: a file of its
// `.locks`, to which each of them appends as it moves something, before and
// after. A look reads it first, and a change made by that look is made only
// while it is as it was read; otherwise the library is looked at again, or the
// change is answered FILE_BUSY.
//
// It is one of the engine's own records (engine-records.mjs `locks`): nobody
// writes it but through a move. It is compared by the file it is, its size and
// the time it was last changed, which nothing sets back: one that is gone,
// shorter, or another file is not the one that was read. Where it cannot be
// written, as in a library that is read only, a look hears of the moves of its
// own process alone (one-at-a-time.mjs).
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { LOCKS_DIR } from "./engine-records.mjs";

/** The file, in the library's `.locks`. */
export const MOVES_FILE = "moves";

/** The count of the library at `root` (its real path). */
export const movesFile = (root) => path.join(root, LOCKS_DIR, MOVES_FILE);
/** How it is told of: added to, and never through a link. */
export const TOLD = Object.freeze({ flag: fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0) });

/** What a look at the file says of the count, to be compared with itself. */
export const countOf = (stat) => (stat ? `${stat.dev} ${stat.ino} ${stat.size} ${stat.ctimeNs}` : "none");
/** What an error of the disk stands for: the same each time, so that it stops nothing by itself. */
export const unread = (error) => (error.code === "ENOENT" || error.code === "ENOTDIR" ? "none" : `unread ${error.code}`);

/** The count of the library at `root` as it is now. */
export const movesRead = (root) => fs.lstat(movesFile(root), { bigint: true }).then(countOf, unread);

const sizeOf = (count) => Number(count.split(" ")[2] ?? 0);
/** Whether `after` is `before` with one move told since, before and after it; or nothing could be told. */
const isOwn = (before, after) => after === before || (sizeOf(after) === sizeOf(before) + 2 && (before === "none" || before.split(" ")[1] === after.split(" ")[1]));
/** What whoever had read `before` goes on by after a move of its own, begun at `from`: the count as it is now, or `before` when another process moved something too. */
export const goOn = (before, from, now) => (from === before && isOwn(before, now) ? now : before);

/** Never throws: how a library that cannot be written is told of is above. */
async function tell(root) {
  try {
    await fs.mkdir(path.dirname(movesFile(root)), { recursive: true });
    await fs.appendFile(movesFile(root), ".", TOLD);
  } catch { /* read only, or full */ }
}

/**
 * Move, or take away, something of the library at `root` by `work`, and tell
 * of it. `moved` is handed the count to go on by, for whoever had read
 * `before`, whether or not `work` throws.
 */
export async function movedLater(root, before, work, moved) {
  const from = await movesRead(root);
  await tell(root);
  try {
    return await work();
  } finally {
    await tell(root);
    moved(goOn(before, from, await movesRead(root)));
  }
}
