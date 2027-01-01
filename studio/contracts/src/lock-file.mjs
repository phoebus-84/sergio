// ---------------------------------------------------------------------------
// A lock two processes can both see: a file made with `wx`
// ---------------------------------------------------------------------------
// The spend ledger's lock (budget.mjs) and a file's (file-locks.mjs) are one
// means: the process that makes the file holds the lock, the file says until
// when (`{ token, expiresAt, resource }`), and one whose holder died is taken
// once it lapses. It is the format the runtime's FileLock writes, which this
// package cannot import.
//
// Taking a lapsed lock is two steps, reading it and removing it, and two
// waiters could both have read it: the second would remove the lock the first
// had just made. It is removed under a lock of its own, and only if it is
// still the lapsed one.
// ---------------------------------------------------------------------------

import { open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { readHeldTextSync } from "./held-files.mjs";

/** How long a lock holds from when it was taken, or last renewed. */
export const LOCK_TTL_MS = 30_000;

/**
 * What a lock's file says: null when there is none. `until` is NaN when it
 * cannot be read, which is what a holder between making the file and writing
 * it looks like, as well as what a crash there leaves. Such a one says nothing
 * to be known by: `at` is which file it is, and since when. One that is gone
 * by then is no lock, and never one that lapsed.
 */
export async function readLock(file) {
  let held;
  try {
    held = parseLock(await readFile(file, "utf-8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    held = { token: null, resource: null, until: NaN };
  }
  if (held.token !== null) return held;
  try {
    const { dev, ino, mtimeMs, ctimeMs } = await stat(file);
    return { ...held, at: { dev, ino, mtimeMs, ctimeMs } };
  } catch (error) {
    return error.code === "ENOENT" ? null : held;
  }
}

/** Whether two locks that say nothing are one file, unchanged since. */
const isSameFile = (a, b) => a !== undefined && b !== undefined && ["dev", "ino", "mtimeMs", "ctimeMs"].every((each) => a[each] === b[each]);

/** `readLock`, with nothing of this process's between it and what is done next: for the last look before a change made at once. */
export function readLockNow(file) {
  try {
    return parseLock(readHeldTextSync("record", file));
  } catch {
    return null;
  }
}

function parseLock(text) {
  try {
    const held = JSON.parse(text);
    if (typeof held?.token === "string") {
      return { token: held.token, resource: typeof held.resource === "string" ? held.resource : null, until: new Date(held.expiresAt).getTime(), ...(typeof held.holder === "string" ? { holder: held.holder } : {}) };
    }
  } catch { /* half written */ }
  return { token: null, resource: null, until: NaN };
}

const lease = (token, resource, now, ttlMs, holder) => JSON.stringify({ token, expiresAt: new Date(now() + ttlMs).toISOString(), resource, ...(holder === undefined ? {} : { holder }) });

/** Take the lock if it is free: `{ file, token, resource }`, or null when its file is there. `holder`: the process that takes it, and the table it is in, where who waits is to know that it is gone (file-locks.mjs). */
export async function takeLock(file, resource, now = Date.now, ttlMs = LOCK_TTL_MS, holder = undefined) {
  const token = randomUUID();
  const from = performance.now();
  try {
    await writeFile(file, lease(token, resource, now, ttlMs, holder), { flag: "wx" });
    return { file, token, resource };
  } catch (error) {
    if (error.code === "EEXIST") return null;
    // Made, and not written: a full disk does so, and an empty one would hold for a whole lease what nobody does. One that could not be opened may be another's.
    // Nobody else takes it away before it is as old as a lease: sooner than that, what is there is this one.
    if (error.syscall !== undefined && error.syscall !== "open" && performance.now() - from < ttlMs / 2) await unlink(file).catch(() => undefined);
    throw error;
  }
}

/**
 * Hold a lock for longer: false when it is no longer ours. Never makes the
 * file, and throws when the system refuses the write: the lock may be ours
 * still, and was not renewed.
 *
 * Read and written through one handle: a lock taken by another between the
 * two is another file, and what is written goes to the one that was removed,
 * never over theirs.
 */
export async function renewLock(lock, now = Date.now, ttlMs = LOCK_TTL_MS) {
  let handle;
  try {
    handle = await open(lock.file, "r+");
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  try {
    const held = parseLock(await handle.readFile("utf-8"));
    if (held.token !== lock.token) return false;
    // One write of the same length: a reader never sees it cut short. What it says it is of stays: an open turn's says how far it is.
    await handle.write(lease(lock.token, held.resource, now, ttlMs, held.holder), 0);
    return true;
  } finally {
    await handle.close();
  }
}

/** Give a lock back; one that lapsed and was taken by another is left to them. */
export async function releaseLock(lock) {
  if ((await readLock(lock.file))?.token === lock.token) await unlink(lock.file).catch(() => undefined);
}

/** Remove a lock whose holder let it lapse, unless another waiter does, or has taken it since. One that says nothing is removed for its own age: when it is the very file that was read (`lapsed.at`), and that is as old as a lease. */
export async function reclaimLock(file, lapsed, ttlMs = LOCK_TTL_MS) {
  const guard = `${file}.reclaim`;
  try {
    await writeFile(guard, "", { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    // Held for two file operations: one that has been there this long, or
    // that the clock moved back says is of a time to come, was left by a crash.
    const made = await stat(guard).then((at) => at.mtimeMs, () => null);
    if (made !== null && Math.abs(Date.now() - made) >= ttlMs) await unlink(guard).catch(() => undefined);
    return;
  }
  try {
    const now = await readLock(file);
    const isIt = now !== null && now.token === lapsed.token && (now.token !== null || (isSameFile(now.at, lapsed.at) && Math.abs(Date.now() - now.at.mtimeMs) >= ttlMs));
    if (isIt) await unlink(file).catch(() => undefined);
  } finally {
    await unlink(guard).catch(() => undefined);
  }
}
