// ---------------------------------------------------------------------------
// One file, one lock (#239, #251)
// ---------------------------------------------------------------------------
// A route that changes a file checks it, keeps what it held and changes it,
// each after an `await`: two such changes of one file must not interleave
// (#239). A lock is by the file's one key (file-place.mjs: the real path,
// case folded where the file system folds it), never by a path as a request
// spelled it.
//
// One gateway process serves a library, but it is not the only one that
// writes in it: the agent's tools run in another (ADR-0084). So a lock is
// both in memory, which orders the changes of one process, and a file in the
// library's `.locks/`, which every process on the machine sees
// (lock-file.mjs).
//
// A change takes all the keys it needs at once: a move its two paths, an
// upload every file it writes. A lock on a folder is a lock on everything
// under it, so a folder deleted with everything in it does not run under a
// write to one of its files. A change waits only for the changes asked
// before it that share a key with it, or hold a folder of one: none waits
// for one asked after it, so two moves in opposite directions cannot wait
// on each other for ever.
//
// A lock is held only while the change is made: after the request's body is
// read, never across a wait on a person or the network, and it is released
// however the change ends, a thrown error included.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { LOCK_TTL_MS, readLock, reclaimLock, releaseLock, renewLock, takeLock } from "./lock-file.mjs";

/** The changes asked and not yet ended, in the order they were asked. */
const asked = [];

/** Whether two keys are one file, or one is a folder holding the other. */
function overlap(a, b) {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.startsWith(short.endsWith(path.sep) ? short : short + path.sep);
}

/** Run `work` once no change asked before it holds one of `keys` or a folder of one; release them however it ends. */
export async function withFileLocks(keys, work) {
  const mine = [...new Set(keys)].sort();
  const before = asked.filter((held) => held.keys.some((key) => mine.some((own) => overlap(key, own))));
  let release;
  const entry = { keys: mine, done: new Promise((resolve) => (release = resolve)) };
  asked.push(entry);
  try {
    await Promise.all(before.map((held) => held.done));
    return await work();
  } finally {
    asked.splice(asked.indexOf(entry), 1);
    release();
  }
}

/** How many changes hold or wait for a lock now: none once every request has ended. */
export function fileLocksAsked() {
  return asked.length;
}

// ── Across processes ────────────────────────────────────────────────────────

/** The folder of the library's lock files, at its root. */
export const LIBRARY_LOCKS_DIR = ".locks";

/** Longer than a lock left by a crash lasts, so that a change asked just after one is made, not refused. */
const WAIT_MS = LOCK_TTL_MS + 5_000;
const POLL_MS = 25;

/** A file, or a folder of it, is held by another process and did not come free: nothing was changed, and the same change may pass later. */
export class FilesBusyError extends Error {
  constructor() {
    super("The file is being changed by another process and did not come free: nothing was changed, try again");
    this.name = "FilesBusyError";
    this.code = "FILE_BUSY";
  }
}

/** What a lock's file is called: its key is a path, which can be longer than a name may be. */
const lockName = (key) => `${createHash("sha256").update(key).digest("hex")}.lock`;

/** Whether a lock that is not ours is live; one that lapsed is removed. One that cannot be read is taken to lapse as long after it was written as any. */
async function isLive(file) {
  const held = await readLock(file);
  if (!held) return null;
  const until = Number.isNaN(held.until) ? await fs.stat(file).then((at) => at.mtimeMs + LOCK_TTL_MS, () => 0) : held.until;
  if (until > Date.now()) return held;
  await reclaimLock(file, held);
  return null;
}

/**
 * Take every one of `keys`, or none. Each lock is made first and the others
 * looked at after, so of two processes that take a folder and a file in it at
 * once, one at least sees the other: both may, and then both let go and try
 * again, each after a time of its own.
 */
async function takeAll(dir, keys) {
  const mine = [];
  const letGo = async () => {
    await Promise.all(mine.map(releaseLock));
    return null;
  };
  try {
    for (const key of keys) {
      const lock = await takeLock(path.join(dir, lockName(key)), key);
      if (!lock) {
        await isLive(path.join(dir, lockName(key))); // a lapsed one is gone by the next try
        return await letGo();
      }
      mine.push(lock);
    }
    const names = new Set(mine.map((lock) => path.basename(lock.file)));
    for (const name of await fs.readdir(dir)) {
      if (!name.endsWith(".lock") || names.has(name)) continue;
      const held = await isLive(path.join(dir, name));
      // One that cannot be read yet could be of anything.
      if (held && (held.resource === null || keys.some((key) => overlap(key, held.resource)))) return await letGo();
    }
    return mine;
  } catch (error) {
    await letGo();
    throw error;
  }
}

/** Renew locks while they are held; the answer stops it, once a renewal under way has ended. */
function keepHeld(locks) {
  let renewing = Promise.resolve();
  const timer = setInterval(() => {
    renewing = renewing.then(() => Promise.all(locks.map((lock) => renewLock(lock)))).then(() => undefined, () => undefined);
  }, LOCK_TTL_MS / 3);
  timer.unref();
  return () => {
    clearInterval(timer);
    return renewing;
  };
}

/**
 * Run `work` as the only change, in any process of this machine, of the files
 * of the library at `root` that `keys` name: under `withFileLocks`, then
 * under a lock file for each key. Refused with FilesBusyError when another
 * process holds one for longer than `waitMs`.
 */
export async function withLibraryLocks(root, keys, work, { waitMs = WAIT_MS } = {}) {
  return withFileLocks(keys, async () => {
    const wanted = [...new Set(keys)].sort();
    // One folder for a library, however its root is spelled: its real path's.
    const dir = path.join(await fs.realpath(root), LIBRARY_LOCKS_DIR);
    await fs.mkdir(dir, { recursive: true });
    const deadline = Date.now() + waitMs;
    let locks;
    while (!(locks = await takeAll(dir, wanted))) {
      if (Date.now() >= deadline) throw new FilesBusyError();
      await new Promise((resolve) => setTimeout(resolve, POLL_MS * (0.5 + Math.random())));
    }
    const stop = keepHeld(locks);
    try {
      return await work();
    } finally {
      await stop();
      await Promise.all(locks.map(releaseLock));
    }
  });
}
