// ---------------------------------------------------------------------------
// One writer at a time on a unit's cut, across processes
// ---------------------------------------------------------------------------
// The gateway writes a person's edit and the agent writes its own, from two
// processes, sometimes in the same second. A revision check and a write that
// are not held together let both read revision 5, both pass, and both write
// revision 6: the second replaces the first and nobody is told.
//
// The lock is one name in the filesystem, which decides who holds the cut, not
// the caller. It is held for the few milliseconds a read, a check and a write
// take, so a holder that waited longer than HOLD_MS crashed; its lockfile is
// then reclaimed. A holder verifies it still holds the lock before it writes,
// so a reclaimed holder that was only slow refuses its own write rather than
// land on top of the one that replaced it.
//
// The file is the engine's (contracts engine-records.mjs, `cut-work`): no route
// and no tool writes it. It takes its name whole, so whoever finds one that
// says no holder, that is no regular file, or that would hold for longer than
// any writer asks, finds something no writer made: it is left behind, at once,
// and the log says so.
//
// What is done under it is done at once, so `withCutLock` is synchronous, and
// so is its wait: for a program that does nothing else. Where others are
// answered meanwhile, in the gateway and in the agent's tools, the wait is
// `whenCutIsFree`'s or `holdingCut`'s, which hold nobody up: inside them
// `withCutLock` never waits.
//
// Per-machine, like the runtime's lock.
// ---------------------------------------------------------------------------

import { constants, copyFileSync, linkSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { setTimeout as pass } from "node:timers/promises";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { temporaryFor } from "@studio/contracts/src/write-temporary.mjs";
import { FilmError } from "./units.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

/** Longer than any write of a cut takes; a lockfile older than this was left by a crash. */
const HOLD_MS = 15_000;
/** How long a writer waits for another to finish before it gives up. */
const WAIT_MS = 10_000;
const STEP_MS = 15;

interface Holder {
  token: string;
  pid: number;
  expiresAt: number;
}

/** The cut is held by another writer, and nothing was done. */
class CutHeld extends FilmError {
  constructor(label: string) {
    super(`the cut of ${label} is being written by someone else and did not come free: try again`, "cut-busy");
  }
}

/** The wait of the work under way: none is taken here, by whoever waits outside it (`null`), or the cut is held for it already. */
const waiting = new AsyncLocalStorage<null | { file: string; stillHeld: () => void; writing: boolean; over: boolean }>();

const step = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms: number): void => void Atomics.wait(step, 0, 0, ms);

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

/** Who holds the lock at `file`; null when there is none; in words, why what is there is no writer's. */
function holderIn(file: string): Holder | null | string {
  const there = lstatSync(file, { throwIfNoEntry: false });
  if (!there) return null;
  if (!there.isFile()) return "it is no regular file";
  let said: Partial<Holder> | null;
  try {
    said = JSON.parse(readHeldTextSync("record", file)) as Partial<Holder> | null;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    if (codeOf(error) !== undefined && codeOf(error) !== "NOT_A_REGULAR_FILE" && codeOf(error) !== "FILE_TOO_LARGE") throw error;
    return "it says no holder";
  }
  const { token, pid, expiresAt } = said ?? {};
  if (typeof token !== "string" || typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return "it says no holder";
  if (expiresAt > Date.now() + HOLD_MS) return "it would hold for longer than any writer does";
  return { token, pid: Number(pid), expiresAt };
}

/** Take the lock, whole: false when something has its name. */
function take(file: string, token: string): boolean {
  if (lstatSync(file, { throwIfNoEntry: false })) return false;
  const made = temporaryFor(file);
  try {
    writeFileSync(made, JSON.stringify({ token, pid: process.pid, expiresAt: Date.now() + HOLD_MS } satisfies Holder), { flag: "wx" });
    try {
      linkSync(made, file);
    } catch (error) {
      if (codeOf(error) === "EEXIST") return false;
      // No hard links here: a copy, which another may see half made and take away; then `stillHeld` refuses this one's write.
      copyFileSync(made, file, constants.COPYFILE_EXCL);
    }
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(made, { force: true });
  }
}

/** Remove a lock nobody holds. Whoever removes it, exactly one of the waiting writers takes the next. A folder there with something in it is somebody's: it is put beside, whole. */
function reclaim(file: string, label: string): void {
  try {
    if (!lstatSync(file).isDirectory()) unlinkSync(file);
    else if (readdirSync(file).length === 0) rmdirSync(file);
    else renameSync(file, `${file}.left-${randomUUID().slice(0, 8)}`);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return; // another writer removed it first
    throw new FilmError(`the cut of ${label} was not written: ${basename(file)}, in its ${basename(dirname(file))} folder, stands where its writers' lock goes and could not be taken away. Remove it`, "cut-busy");
  }
}

/** Take the lock, or answer that another holds it: nothing is waited for. */
function tryTake(file: string, token: string, label: string): boolean {
  // Twice at the most: what was left behind, once out of the way, is no more.
  for (let left = 2; !take(file, token); left -= 1) {
    const there = holderIn(file);
    if (there === null) {
      if (left <= 0) return false;
      continue;
    }
    if (typeof there !== "string" && there.expiresAt > Date.now()) return false;
    if (left <= 0) return false;
    if (typeof there === "string") console.warn(`[cut] the lock of the cut of ${label}, ${basename(file)}, is taken as left behind: ${there}`);
    reclaim(file, label);
  }
  return true;
}

const isMine = (file: string, token: string): boolean => {
  const there = holderIn(file);
  return there !== null && typeof there !== "string" && there.token === token;
};

const stillHeldBy = (file: string, token: string, label: string) => (): void => {
  if (!isMine(file, token)) {
    throw new FilmError(`the cut of ${label} was not written: this write took too long and another took its place. Read the cut again and repeat the edit`, "cut-busy");
  }
};

function giveBack(file: string, token: string): void {
  if (!isMine(file, token)) return;
  try {
    unlinkSync(file);
  } catch { /* already gone */ }
}

export interface CutLockOptions {
  /** How long to wait for another writer. Default ten seconds. */
  waitMs?: number;
}

const lockOf = (target: string): string => join(dirname(target), `${basename(target)}.lock`);

/**
 * Run `work` as the only writer of `target` on this machine. `work` is given
 * `stillHeld`, to call just before it writes: it throws when the lock was
 * taken from a holder that overstayed.
 */
export function withCutLock<T>(target: string, label: string, work: (stillHeld: () => void) => T, options: CutLockOptions = {}): T {
  const file = lockOf(target);
  const outside = waiting.getStore();
  if (outside && !outside.over && outside.file === file) {
    // One write at a time all the same: what asks while one is made here is another writer.
    if (outside.writing) throw new CutHeld(label);
    outside.writing = true;
    try {
      return work(outside.stillHeld);
    } finally {
      outside.writing = false;
    }
  }
  const token = randomUUID();
  const deadline = Date.now() + (options.waitMs ?? WAIT_MS);
  mkdirSync(dirname(target), { recursive: true });
  while (!tryTake(file, token, label)) {
    if (outside !== undefined || Date.now() >= deadline) throw new CutHeld(label);
    sleep(STEP_MS);
  }
  try {
    return work(stillHeldBy(file, token, label));
  } finally {
    giveBack(file, token);
  }
}

/**
 * Do `work`, which writes a cut at once, when no other writer holds it: asked
 * again after each short wait, which holds nobody up, until `waitMs` have
 * passed. Nothing of a try that found the cut held was done. After a wait, or
 * from the first with `looked`, it is done in one go, by a look at the library
 * taken for it (contracts doors.mjs): one taken before the wait is of before.
 */
export async function whenCutIsFree<T>(root: string, work: () => T, { waitMs = WAIT_MS, looked = false }: CutLockOptions & { looked?: boolean } = {}): Promise<T> {
  const deadline = Date.now() + waitMs;
  for (let again = looked; ; again = true) {
    try {
      return await waiting.run(null, () => (again ? inOneGo(root, work) : work()));
    } catch (error) {
      if (!(error instanceof CutHeld) || Date.now() >= deadline) throw error;
    }
    await pass(STEP_MS);
  }
}

/**
 * Hold the cut at `target` while `work` is done, for a writer that puts it in
 * place itself and may wait for its turn to: what it writes of the cut goes
 * under the lock it holds (`withCutLock`). The wait holds nobody up.
 */
export async function holdingCut<T>(target: string, label: string, work: () => Promise<T>, { waitMs = WAIT_MS }: CutLockOptions = {}): Promise<T> {
  const file = lockOf(target);
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  mkdirSync(dirname(target), { recursive: true });
  while (!tryTake(file, token, label)) {
    if (Date.now() >= deadline) throw new CutHeld(label);
    await pass(STEP_MS);
  }
  const mine = { file, stillHeld: stillHeldBy(file, token, label), writing: false, over: false };
  try {
    return await waiting.run(mine, work);
  } finally {
    mine.over = true;
    giveBack(file, token);
  }
}

/** Do `work` once no writer holds the cut at `target`, which goes elsewhere with its folder; what it writes of a cut waits for nobody. */
export async function onceCutIsFree<T>(target: string, label: string, work: () => Promise<T>, { waitMs = WAIT_MS }: CutLockOptions = {}): Promise<T> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const there = holderIn(lockOf(target));
    if (there === null || typeof there === "string" || there.expiresAt <= Date.now()) return waiting.run(null, work);
    if (Date.now() >= deadline) throw new CutHeld(label);
    await pass(STEP_MS);
  }
}
