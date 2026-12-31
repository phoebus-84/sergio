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
// shorter, or another file is not the one that was read. Where what has its name
// is no file that can be written, or none could be made, what was moved cannot
// be told, and the agent changes nothing.
//
// It is told of twice. A look begun before a move finds it changed by the first
// time alone, also when whoever moves ends before the second. The second is for
// a look begun between the first and the move, which had read it changed already.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { LOCKS_DIR } from "./engine-records.mjs";

/** The file, in the library's `.locks`. */
export const MOVES_FILE = "moves";

/** The count of the library at `root` (its real path). */
export const movesFile = (root) => path.join(root, LOCKS_DIR, MOVES_FILE);
/** How it is told of: added to, never through a link, and never waited for. */
export const TOLD = Object.freeze({ flag: fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0) });

/** What a look at the file says of the count, to be compared with itself: null where it is no file. */
export const countOf = (stat) => (stat.isFile() ? `${stat.dev} ${stat.ino} ${stat.size} ${stat.ctimeNs}` : null);

/** Which folder a look at a place found, by what no other folder there is has. */
export const folderOf = (stat) => (stat ? `${stat.dev} ${stat.ino}` : null);

/** Which folder the library at `root` is now; null where it is not there yet. */
export const whichLibrary = (root) => fs.stat(root, { bigint: true }).then(folderOf, () => null);

let asked = 0;
/** A count that cannot be told: never the same as another, nor as itself read again. */
export const uncounted = () => `unknown ${(asked += 1)}`;
export const isCounted = (count) => !count.startsWith("unknown ");
/** Why the agent changes nothing then. */
export const UNCOUNTED = `What was moved in the library cannot be told: ${LOCKS_DIR}/${MOVES_FILE}, where the engine counts it, is no file it can write. Nothing was changed. A person looks at what is there, takes it away or lets it be written, and the same can be asked again`;

/** No move was told of yet, where one can be. */
export const NONE = "none 0 0";

/** Whether anything has the name `at`, a link that leads nowhere too; only that nothing is there is an answer, and any other error is thrown. */
const isThere = (at) => fs.lstat(at).then(() => true, (error) => (error.code === "ENOENT" ? false : Promise.reject(error)));

/** Whether what is on the way to `file` is, as far as it is there, a link that leads nowhere: what is made by that name is made where it leads. */
async function leadsNowhere(file) {
  for (let at = file; ; at = path.dirname(at)) {
    if (await isThere(at)) return (await fs.lstat(at)).isSymbolicLink() && !(await fs.stat(at).then(() => true, () => false));
    if (path.dirname(at) === at) return false;
  }
}

/**
 * The count of the library at `root`, its real path, as it is now; `named`, the
 * path it was asked by. A look writes nothing: where there is none, it is asked
 * whether it could be made.
 */
export async function movesRead(root, named = root) {
  const file = movesFile(root);
  try {
    const count = countOf(await fs.lstat(file, { bigint: true }));
    if (count === null) return uncounted();
    await fs.access(file, fs.constants.W_OK);
    return count;
  } catch (error) {
    if (error.code !== "ENOENT") return uncounted();
  }
  try {
    const kept = path.dirname(file);
    if (await isThere(kept)) await fs.access(kept, fs.constants.W_OK);
    else await fs.access(root, fs.constants.W_OK);
    return NONE;
  } catch (error) {
    // The library is not there yet: nothing of it was moved, and the first thing made in it makes it.
    return error.code === "ENOENT" && !(await isThere(path.dirname(file))) && !(await leadsNowhere(named).catch(() => true)) ? NONE : uncounted();
  }
}

/** Whether `after` is `before` with nothing told since but `times`. */
function isToldSince(before, after, times) {
  const [was, now] = [before, after].map((count) => count.split(" "));
  return (before === NONE || (was[0] === now[0] && was[1] === now[1])) && Number(now[2]) === Number(was[2]) + times;
}
/** Whether `after` is `before` with one move told since, before it and after it. */
const isOwn = (before, after) => isToldSince(before, after, 2);
/**
 * Asked of whoever goes by `before`, once it has told of its own move and before
 * it makes it: whether nothing else was told since. Of two that tell and then
 * ask, the second finds the first, in whatever process each is.
 */
export const isAlone = (before, after) => isToldSince(before, after, 1);
/** What is answered in place of a move that was not made, as another was told of since it was judged. */
export const OVERTAKEN = Symbol("overtaken");
/** What whoever had read `before` goes on by after a move of its own, begun at `from`: the count as it is now, or `before` when another process moved something too. */
export const goOn = (before, from, now) => (from === before && isOwn(before, now) ? now : before);

/** Never throws: a count that cannot be told of cannot be read either. */
async function tell(root) {
  try {
    await fs.mkdir(path.dirname(movesFile(root)), { recursive: true });
    await fs.appendFile(movesFile(root), ".", TOLD);
  } catch { /* no file it can write */ }
}

/**
 * Move, or take away, something of the library at `root` by `work`, and tell
 * of it. `moved` is handed the count to go on by, for whoever had read
 * `before`, whether or not `work` throws. `judged`: `work` is done only where
 * nothing else was told of since `before`, else OVERTAKEN is answered.
 */
export async function movedLater(root, before, work, moved, { judged = false } = {}) {
  const from = await movesRead(root);
  await tell(root);
  if (judged && !isAlone(before, await movesRead(root))) return OVERTAKEN;
  try {
    return await work();
  } finally {
    await tell(root);
    moved(goOn(before, from, await movesRead(root)));
  }
}
