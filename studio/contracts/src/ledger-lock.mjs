// ---------------------------------------------------------------------------
// The lock of a unit's ledger, which is its journal
// ---------------------------------------------------------------------------
// The runtime's FileLock, for the one resource `budget`, from a package that
// cannot import the runtime. Same file name (base64url of the resource), same
// JSON, same `wx` arbitration, same refusal to reclaim a lockfile it cannot
// read, so the two would agree if the runtime ever took this resource itself.
//
// Money is put aside and closed under it (budget.mjs), and so is every line
// added near the end of a journal, or long (journal.mjs). Who waits in one
// process waits in turn, and asks the disk one at a time.
// ---------------------------------------------------------------------------

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readLock, readLockNow, reclaimLock, releaseLock, takeLock } from "./lock-file.mjs";

/** The lock resource every ledger write takes. */
export const BUDGET_LOCK_RESOURCE = "budget";
const NAME = `${Buffer.from(BUDGET_LOCK_RESOURCE).toString("base64url")}.lock`;
const LOCKS_DIR = ".locks";
const WAIT_MS = 5_000;
const POLL_MS = 25;

/** Another writer held the ledger for as long as this one waited, or has taken it since. */
export class LedgerBusy extends Error {}

/** What is in the place of the lock cannot be read, for as long as this one waited: `file`, from the unit's folder. */
export class LedgerLockUnreadable extends Error {
  file = `${LOCKS_DIR}/${NAME}`;
}

/** Waits briefly instead of refusing at once: a ledger's writes hold the lock for one read and one line, and two tools reserving a second apart is normal. */
async function acquire(dir, now, deadline) {
  await mkdir(path.join(dir, LOCKS_DIR), { recursive: true });
  const file = path.join(dir, LOCKS_DIR, NAME);
  for (;;) {
    const lock = await takeLock(file, BUDGET_LOCK_RESOURCE, now);
    if (lock) return lock;
    const held = await readLock(file);
    if (!held) continue;
    if (held.until <= now()) {
      await reclaimLock(file, held);
      if (!(await readLock(file))) continue;
    }
    // An unreadable lock is never reclaimed (its holder may be running), but
    // waited on like a held one: only at the deadline does it become a refusal.
    if (now() >= deadline) {
      if (Number.isNaN(held.until)) throw new LedgerLockUnreadable("is a lock that cannot be read, so whether another writer holds the ledger is not known: it is removed once nothing of Sergio's is at work there");
      throw new LedgerBusy(`The ledger is locked by another writer until ${new Date(held.until).toISOString()}: try again in a moment`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** The last of this process that waits for each ledger, by its folder. */
const waiting = new Map();

/** Do `work`, which is given the lock, while the ledger of the unit at `dir` is held. */
export async function underLedgerLock(dir, now, work) {
  const key = path.resolve(dir);
  const before = waiting.get(key);
  let done;
  const mine = new Promise((resolve) => { done = resolve; });
  waiting.set(key, mine);
  try {
    await before;
    const lock = await acquire(dir, now, now() + WAIT_MS);
    try {
      return await work(lock);
    } finally {
      await releaseLock(lock);
    }
  } finally {
    done();
    if (waiting.get(key) === mine) waiting.delete(key);
  }
}

/** Throw when the ledger is not held by `lock` any more: at once, for the last look before a line. */
export function stillHeld(lock) {
  if (readLockNow(lock.file)?.token !== lock.token) throw new LedgerBusy("The ledger's lock lapsed, and may be another writer's now: try again in a moment");
}
