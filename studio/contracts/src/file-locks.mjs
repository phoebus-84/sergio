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
// read, never across a wait on a person, the network or a program, and it is
// released however the change ends, a thrown error included. Whoever holds
// one takes no other: what a change needs it takes at once. Every wait for
// one has an end, in this process as across them, and ends in
// FilesBusyError: a holder that never lets go stops itself, and no one else.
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
import { readFileSync, readlinkSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { LOCKS_DIR } from "./engine-records.mjs";
import { LOCK_TTL_MS, readLock, readLockNow, reclaimLock, releaseLock, renewLock, takeLock } from "./lock-file.mjs";

/** The changes asked and not yet ended, in the order they were asked. */
const asked = [];

/** The folders a key is in, nearest first. */
function* foldersOf(key) {
  for (let at = path.dirname(key); ; at = path.dirname(at)) {
    yield at;
    if (path.dirname(at) === at) return;
  }
}

/**
 * Whether a key is one of `keys`, a folder holding one, or in one: asked of a
 * set, so that two changes of thousands of files are not compared file by file.
 */
function overlapping(keys) {
  const own = new Set(keys);
  const folders = new Set();
  for (const key of own) for (const folder of foldersOf(key)) folders.add(folder);
  return (key) => {
    if (own.has(key) || folders.has(key)) return true;
    for (const folder of foldersOf(key)) if (own.has(folder)) return true;
    return false;
  };
}

/** Added to a lease, longer than a lock left by a crash lasts: a change asked just after one is made, not refused. */
const WAIT_BEYOND_MS = 5_000;

/** Resolves when `work` does, or once `waitMs` have passed or `signal` says to stop: whether it did. */
async function within(work, waitMs, signal) {
  if (waitMs <= 0 || signal?.aborted) return false;
  let timer, stop;
  const end = new Promise((resolve) => {
    stop = () => resolve(false);
    timer = setTimeout(stop, waitMs);
    signal?.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work.then(() => true), end]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * Run `work` once no change asked before it holds one of `keys` or a folder
 * of one; release them however it ends. Refused with FilesBusyError when they
 * do not come free in `waitMs`, or `signal` stops the wait.
 */
export async function withFileLocks(keys, work, { waitMs = LOCK_TTL_MS + WAIT_BEYOND_MS, signal } = {}) {
  const mine = [...new Set(keys)].sort();
  const isMine = overlapping(mine);
  const before = asked.filter((held) => held.keys.some(isMine));
  let release;
  const entry = { keys: mine, done: new Promise((resolve) => (release = resolve)) };
  asked.push(entry);
  try {
    if (before.length > 0 && !(await within(Promise.all(before.map((held) => held.done)), waitMs, signal))) {
      throw new FilesBusyError("The file is being changed and did not come free: nothing was changed, try again");
    }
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

/** Whether a change asked in this process holds or waits for `key`, or for a folder of it or a file in it. */
export function fileLockAsked(key) {
  const isIt = overlapping([key]);
  return asked.some((held) => held.keys.some(isIt));
}

// ── Across processes ────────────────────────────────────────────────────────

/** The folder of the library's lock files, at its root. */
export const LIBRARY_LOCKS_DIR = LOCKS_DIR;

const POLL_MS = 25;
const monotonicNow = () => performance.now();

/** A file, or a folder of it, is held by another process and did not come free, or was taken by one while it was held here: nothing was changed, and the same change may pass later. */
export class FilesBusyError extends Error {
  constructor(message = "The file is being changed by another request or process and did not come free: nothing was changed, try again") {
    super(message);
    this.name = "FilesBusyError";
    this.code = "FILE_BUSY";
  }
}

const LOST = "The file's lock was lost while it was being changed, and another process may be changing it: nothing was changed, try again";

/** How many lock files are read or written at once: a step of thousands of files must not open them all. */
const AT_ONCE = 32;

/** Do `work` for each of `items`, a few at a time; its answers in their order. */
async function eachOf(items, work) {
  const answers = [];
  for (let i = 0; i < items.length; i += AT_ONCE) answers.push(...await Promise.all(items.slice(i, i + AT_ONCE).map(work)));
  return answers;
}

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
  // One of which nothing can be told is taken to be held.
  const until = Number.isNaN(held.until) ? (held.at?.mtimeMs ?? Infinity) + ttlMs : held.until;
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
  const isMine = overlapping(keys);
  const letGo = async () => {
    await eachOf(mine, releaseLock);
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
      if (held && (held.resource === null || isMine(held.resource))) return await letGo();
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
    this.of = new Map(locks.map((lock) => [lock.resource, lock]));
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
      const ours = await eachOf(this.locks, (lock) => renewLock(lock, this.clock.now, this.clock.ttlMs));
      if (!ours.every(Boolean)) this.gone = true;
      else if (!this.ranOut()) this.until = from + this.clock.ttlMs;
    } catch { /* not renewed: tried again, until the lease runs out */ }
  }

  /** Whether the lease ran out by this process's own clock: for good, whatever a late renewal wrote. */
  ranOut() {
    if (this.clock.monotonic() >= this.until) this.gone = true;
    return this.gone;
  }

  /**
   * Whether the locks are no longer held: the lease ran out, or a lock's file
   * is not ours now. With `key`, only that one's file is read: whoever takes
   * the file, or a folder of it, removes its lock first.
   */
  async lost(key) {
    if (this.ranOut()) return true;
    const locks = key === undefined ? this.locks : [this.of.get(key)];
    const ours = await eachOf(locks, async (lock) => (await readLock(lock.file))?.token === lock.token);
    if (!ours.every(Boolean)) this.gone = true;
    return this.ranOut();
  }

  /** Throws FilesBusyError when the locks (or `key`'s) are no longer held: asked just before what changes a file. */
  async check(key) {
    if (await this.lost(key)) throw new FilesBusyError(LOST);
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
 * change, of this process or another, holds one for longer than `waitMs`, or
 * `signal` stops the wait: a stopped run waits for nothing, and one that has
 * its locks finishes what it began.
 *
 * `work` is handed what is held, and asks its `check` just before it changes
 * anything. A `work` that meets a system's error once its locks are lost is
 * refused the same: what it met is another process's change under it.
 *
 * `ttlMs`, `now` (the wall clock) and `monotonic` are a test's to give.
 */
export async function withLibraryLocks(root, keys, work, options = {}) {
  const { ttlMs = LOCK_TTL_MS, now = Date.now, monotonic = monotonicNow } = options;
  const { waitMs = ttlMs + WAIT_BEYOND_MS, signal } = options;
  const deadline = monotonic() + waitMs;
  return withFileLocks(keys, async () => {
    const wanted = [...new Set(keys)].sort();
    // One folder for a library, however its root is spelled: its real path's.
    const dir = path.join(await fs.realpath(root), LIBRARY_LOCKS_DIR);
    await fs.mkdir(dir, { recursive: true });
    const clock = { ttlMs, now, monotonic, seen: new Map() };
    let from = monotonic();
    let locks;
    while (!(locks = await takeAll(dir, wanted, clock))) {
      if (monotonic() >= deadline || signal?.aborted) throw new FilesBusyError();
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
      await eachOf(locks, releaseLock);
    }
  }, { waitMs, signal });
}

// ── A name held while something is made for it ──────────────────────────────

const nameFile = async (root, name) => path.join(await fs.realpath(root), LIBRARY_LOCKS_DIR, `${createHash("sha256").update(name).digest("hex")}.name`);

/**
 * The table of processes this one is in, by the start of the system and the
 * namespace; null where it cannot be told. A pid says something only in its
 * own: two containers, Windows and what runs in its WSL, or two computers may
 * have one host name and not one table. Asked of Linux alone: on macOS and
 * Windows nothing a file holds tells it, and it is not told. Nor is it where
 * either is not what Linux writes there: half of it would be another's too.
 */
let table;
const processTable = () => (table === undefined ? (table = tableRead()) : table);
function tableRead() {
  if (process.platform !== "linux") return null;
  try {
    const [boot, namespace] = [readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim(), readlinkSync("/proc/self/ns/pid")];
    return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(boot) && /^pid:\[\d+\]$/.test(namespace) ? `linux:${boot}:${namespace}` : null;
  } catch {
    return null;
  }
}

/**
 * Whether who holds a name is surely gone: a process of this very table, that
 * is not in it. Of any other, of one that does not say, and of one that may not
 * be asked for, nothing is known, and its lease says how long it holds.
 */
function isGone(held) {
  const [, pid, of] = /^(\d+)@(.+)$/.exec(held?.holder ?? "") ?? [];
  if (pid === undefined || processTable() === null || of !== processTable()) return false;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

/**
 * Whether a name is held now, by any process of the machine (`withNameHeld`):
 * its lease has not run out; with `freedWhenGone`, nor is its process surely
 * gone. Only read: one that lapsed is left to whoever takes the name next.
 */
export async function isNameHeld(root, name, now = Date.now, { freedWhenGone = false } = {}) {
  const held = await readLock(await nameFile(root, name));
  return (held?.until ?? 0) > now() && !(freedWhenGone && isGone(held));
}

/** The names held by this process. */
const heldNames = new Set();

/**
 * Run `work` while `name` is held against every process of the machine: a
 * second holder is refused at once (`taken`), and nobody ever waits. It is no
 * lock on a file or a folder: whoever writes, moves or deletes there does not
 * see it. So it can be held for as long as a provider or a program takes, for
 * two runs not to make the same thing at once, and says nothing of what is at
 * the name when the work is put there.
 *
 * `work` is handed what holds the name for longer and says whether it is held
 * still: a process that was stopped for a while may have lost it, and asks
 * before what is not to be done twice.
 *
 * One whose process ended without letting go is held until its lease runs out.
 * With `freedWhenGone` it is free as soon as that process is surely gone: never
 * for a name something paid for is made under, where a second holder that was
 * wrong would pay for it twice.
 */
export async function withNameHeld(root, name, work, taken, { freedWhenGone = false } = {}) {
  const own = await nameFile(root, name);
  if (heldNames.has(own)) throw taken();
  heldNames.add(own);
  try {
    await fs.mkdir(path.dirname(own), { recursive: true });
    const held = await isLive(own, { now: Date.now, monotonic: monotonicNow, ttlMs: LOCK_TTL_MS, seen: new Map() }); // a lapsed one goes
    if (freedWhenGone && isGone(held)) await reclaimLock(own, held);
    const holder = freedWhenGone && processTable() !== null ? `${process.pid}@${processTable()}` : undefined;
    const lock = await takeLock(own, name, Date.now, LOCK_TTL_MS, holder);
    if (!lock) throw taken();
    const renewing = setInterval(() => void renewLock(lock).catch(() => undefined), LOCK_TTL_MS / 3);
    renewing.unref();
    try {
      return await work(() => renewLock(lock));
    } finally {
      clearInterval(renewing);
      await releaseLock(lock);
    }
  } finally {
    heldNames.delete(own);
  }
}
