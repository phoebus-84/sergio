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
//
// A lock file can be lost while its holder still runs: a process frozen past
// its lease, or a machine whose clock jumped, finds another has taken it. So
// the holder is handed what it holds (`check`), and asks it at the last
// moment before it changes anything: a holder that lost its lock is refused
// and changes nothing (file-history.mjs says what that is worth when it is
// frozen just after it asked).
//
// Two clocks. Whether a lock has lapsed is compared through its file, by the
// wall clock, which every process shares and which can jump. Whether a
// holder's own lease has run out, and how long a waiter has seen a lock not
// renewed, are durations of one process, by its monotonic clock.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { LOCKS_DIR } from "./engine-records.mjs";
import { LOCK_TTL_MS, readLock, readLockNow, reclaimLock, releaseLock, renewLock, takeLock } from "./lock-file.mjs";

/** The changes asked and not yet ended, in the order they were asked. */
const asked = [];

/** Whether two keys are one file, or one is a folder holding the other. */
function overlap(a, b) {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.startsWith(short.endsWith(path.sep) ? short : short + path.sep);
}

/**
 * Run `work` once no change asked before it holds one of `keys` or a folder of
 * one; release them however it ends. With `waitMs`, refused with
 * FilesBusyError when one still does after it.
 */
export async function withFileLocks(keys, work, { waitMs = Infinity } = {}) {
  const mine = [...new Set(keys)].sort();
  const before = asked.filter((held) => held.keys.some((key) => mine.some((own) => overlap(key, own))));
  let release;
  const entry = { keys: mine, done: new Promise((resolve) => (release = resolve)) };
  asked.push(entry);
  try {
    if (before.length > 0) await inTime(Promise.all(before.map((held) => held.done)), waitMs);
    return await work();
  } finally {
    asked.splice(asked.indexOf(entry), 1);
    release();
  }
}

/** Wait for `done`, `waitMs` at most. */
async function inTime(done, waitMs) {
  if (waitMs === Infinity) return done;
  let timer;
  const late = new Promise((_, refuse) => { timer = setTimeout(() => refuse(new FilesBusyError()), waitMs); });
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** How many changes hold or wait for a lock now: none once every request has ended. */
export function fileLocksAsked() {
  return asked.length;
}

/** Whether a change asked in this process holds or waits for `key`, or for a folder of it or a file in it. */
export function fileLockAsked(key) {
  return asked.some((held) => held.keys.some((own) => overlap(own, key)));
}

// ── Across processes ────────────────────────────────────────────────────────

/** The folder of the library's lock files, at its root. */
export const LIBRARY_LOCKS_DIR = LOCKS_DIR;

/** Added to a lease, longer than a lock left by a crash lasts: a change asked just after one is made, not refused. */
const WAIT_BEYOND_MS = 5_000;
const POLL_MS = 25;
const monotonicNow = () => performance.now();

/** A file, or a folder of it, is held by another process and did not come free, or was taken by one while it was held here: nothing was changed, and the same change may pass later. */
export class FilesBusyError extends Error {
  constructor(message = "The file is being changed by another process and did not come free: nothing was changed, try again") {
    super(message);
    this.name = "FilesBusyError";
    this.code = "FILE_BUSY";
  }
}

const LOST = "The file's lock was lost while it was being changed, and another process may be changing it: nothing was changed, try again";

/** What a lock's file is called: its key is a path, which can be longer than a name may be. */
const lockName = (key) => `${createHash("sha256").update(key).digest("hex")}.lock`;

/**
 * Whether a lock that is not ours is live; one that lapsed is removed. One
 * that cannot be read is taken to lapse as long after it was written as any.
 *
 * It lapsed when the wall clock is past the time it says, or when this waiter
 * has itself seen it unchanged for a whole lease (`seen`): a live holder
 * renews three times in one, and a clock set back would keep a dead one's
 * lock for as long as it was set back by.
 */
async function isLive(file, { now, monotonic, ttlMs, seen }) {
  const held = await readLock(file);
  if (!held) return null;
  const until = Number.isNaN(held.until) ? await fs.stat(file).then((at) => at.mtimeMs + ttlMs, () => 0) : held.until;
  const says = `${held.token} ${until}`;
  if (seen.get(file)?.says !== says) seen.set(file, { says, since: monotonic() });
  if (until > now() && monotonic() - seen.get(file).since < ttlMs) return held;
  await reclaimLock(file, held, ttlMs);
  return null;
}

/**
 * Take every one of `keys`, or none. Each lock is made first and the others
 * looked at after, so of two processes that take a folder and a file in it at
 * once, one at least sees the other: both may, and then both let go and try
 * again, each after a time of its own.
 */
async function takeAll(dir, keys, clock) {
  const mine = [];
  const letGo = async () => {
    await Promise.all(mine.map(releaseLock));
    return null;
  };
  try {
    for (const key of keys) {
      const lock = await takeLock(path.join(dir, lockName(key)), key, clock.now, clock.ttlMs);
      if (!lock) {
        await isLive(path.join(dir, lockName(key)), clock); // a lapsed one is gone by the next try
        return await letGo();
      }
      mine.push(lock);
    }
    const names = new Set(mine.map((lock) => path.basename(lock.file)));
    for (const name of await fs.readdir(dir)) {
      if (!name.endsWith(".lock") || names.has(name)) continue;
      const held = await isLive(path.join(dir, name), clock);
      // One that cannot be read yet could be of anything.
      if (held && (held.resource === null || keys.some((key) => overlap(key, held.resource)))) return await letGo();
    }
    return mine;
  } catch (error) {
    await letGo();
    throw error;
  }
}

/**
 * Locks held, renewed until `end`. `until` is when the lease runs out by this
 * process's own clock, counted from before each renewal was asked: never
 * later than what the files say.
 */
class HeldLocks {
  constructor(locks, until, clock) {
    this.locks = locks;
    this.until = until;
    this.clock = clock;
    this.gone = false;
    let renewing = Promise.resolve();
    const timer = setInterval(() => {
      renewing = renewing.then(() => this.renew());
    }, clock.ttlMs / 3);
    timer.unref();
    this.end = () => {
      clearInterval(timer);
      return renewing;
    };
  }

  async renew() {
    if (this.ranOut()) return;
    const from = this.clock.monotonic();
    try {
      const ours = await Promise.all(this.locks.map((lock) => renewLock(lock, this.clock.now, this.clock.ttlMs)));
      if (!ours.every(Boolean)) this.gone = true;
      else if (!this.ranOut()) this.until = from + this.clock.ttlMs;
    } catch { /* not renewed: tried again, until the lease runs out */ }
  }

  /** Whether the lease ran out by this process's own clock: for good, whatever a late renewal wrote. */
  ranOut() {
    if (this.clock.monotonic() >= this.until) this.gone = true;
    return this.gone;
  }

  /** Whether the locks are no longer held: the lease ran out, or a lock's file is not ours now. */
  async lost() {
    if (this.ranOut()) return true;
    const held = await Promise.all(this.locks.map((lock) => readLock(lock.file)));
    if (held.some((now, i) => now?.token !== this.locks[i].token)) this.gone = true;
    return this.ranOut();
  }

  /** Throws FilesBusyError when the locks are no longer held: asked just before what changes a file. */
  async check() {
    if (await this.lost()) throw new FilesBusyError(LOST);
  }

  /**
   * The same of the lock of one key (or of every one, when none is its own),
   * at once: for a change made in the same breath, a line appended, which
   * nothing after could stop. What is left is a process stopped between two
   * of its system calls.
   */
  checkNow(key) {
    const own = this.locks.filter((lock) => lock.resource === key);
    if (this.ranOut() || (own.length > 0 ? own : this.locks).some((lock) => readLockNow(lock.file)?.token !== lock.token)) {
      this.gone = true;
      throw new FilesBusyError(LOST);
    }
  }
}

/**
 * Run `work` as the only change, in any process of this machine, of the files
 * of the library at `root` that `keys` name: under `withFileLocks`, then
 * under a lock file for each key. Refused with FilesBusyError when another
 * process holds one for longer than `waitMs`.
 *
 * `work` is handed what is held, and asks its `check` just before it changes
 * anything. A `work` that meets a system's error once its locks are lost is
 * refused the same: what it met is another process's change under it.
 *
 * `queueMs` bounds the wait for a change of this same process, which has no
 * bound otherwise. `ttlMs`, `now` (the wall clock) and `monotonic` are a
 * test's to give.
 */
export async function withLibraryLocks(root, keys, work, options = {}) {
  const { ttlMs = LOCK_TTL_MS, now = Date.now, monotonic = monotonicNow } = options;
  const { waitMs = ttlMs + WAIT_BEYOND_MS, queueMs } = options;
  return withFileLocks(keys, async () => {
    const wanted = [...new Set(keys)].sort();
    // One folder for a library, however its root is spelled: its real path's.
    const dir = path.join(await fs.realpath(root), LIBRARY_LOCKS_DIR);
    await fs.mkdir(dir, { recursive: true });
    const clock = { ttlMs, now, monotonic, seen: new Map() };
    const deadline = monotonic() + waitMs;
    let from = monotonic();
    let locks;
    while (!(locks = await takeAll(dir, wanted, clock))) {
      if (monotonic() >= deadline) throw new FilesBusyError();
      await new Promise((resolve) => setTimeout(resolve, POLL_MS * (0.5 + Math.random())));
      from = monotonic();
    }
    const held = new HeldLocks(locks, from + ttlMs, clock);
    try {
      return await work(held);
    } catch (error) {
      if (error?.syscall !== undefined) await held.check();
      throw error;
    } finally {
      await held.end();
      await Promise.all(locks.map(releaseLock));
    }
  }, { waitMs: queueMs });
}
