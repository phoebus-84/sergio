// A small JSON file that several processes rewrite (the images record, the
// executor measurements: two builds, a build and a clean-up, two runs ending
// together) is read and rewritten under a lock file next to it, and written
// through a temporary name of this process's own, renamed over it: no writer
// loses another's entry, and no reader sees half a file.
//
// The lock is a file created exclusively, naming its holder. One whose
// holder is gone (a process of this computer that no longer runs), that is
// older than a minute (the work under it takes milliseconds), or that never
// said who holds it after two seconds (its holder died making it) is taken
// over, by one waiter at a time.

import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { MachineError } from "./errors.js";

const STALE_MS = 60_000;
/** A lock that does not say who holds it (its holder died between making it and writing it) is stale after this. */
const UNSAID_MS = 2_000;
/** The break lock (see `takeOver`) is held for microseconds: one this old was left by a crash. */
const BREAK_STALE_MS = 10_000;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const age = (file: string, now: number): number | null => {
  try {
    return now - statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

/** Whether a lock file's holder may still hold it. */
function held(lock: string, now: number): { by: string } | null {
  let body: { pid?: number; host?: string; at?: number };
  try {
    body = JSON.parse(readFileSync(lock, "utf-8")) as typeof body;
  } catch {
    const old = age(lock, now);
    if (old !== null && old > UNSAID_MS) return null;
    return { by: "a holder that has not said who it is yet" };
  }
  if (typeof body.at === "number" && now - body.at > STALE_MS) return null;
  if (body.host === hostname() && typeof body.pid === "number") {
    try {
      process.kill(body.pid, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") return null;
    }
  }
  return { by: `process ${body.pid ?? "?"} on ${body.host ?? "?"}` };
}

/**
 * Removes a stale lock under a second one (`.break`), judging it again there:
 * two waiters that both found it stale would otherwise both remove it, the
 * second removing the lock the first had just made, and both would hold it.
 */
function takeOver(lock: string): boolean {
  const brk = `${lock}.break`;
  let fd: number;
  try {
    fd = openSync(brk, "wx");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    // another waiter is taking it over; a break lock this old was left by a crash
    const old = age(brk, Date.now());
    if (old !== null && old > BREAK_STALE_MS) rmSync(brk, { force: true });
    else pause(5);
    return false;
  }
  closeSync(fd);
  try {
    if (!held(lock, Date.now())) rmSync(lock, { force: true });
  } finally {
    rmSync(brk, { force: true });
  }
  return true;
}

/**
 * Runs `work` (a read and a rewrite of `file`) holding `file`.lock, waiting
 * up to `waitMs` (default 10 s) for another holder; refused with
 * `lock-failed` past it.
 */
export function withFileLock<T>(file: string, work: () => T, options: { waitMs?: number } = {}): T {
  const lock = `${file}.lock`;
  const until = Date.now() + (options.waitMs ?? 10_000);
  mkdirSync(path.dirname(file), { recursive: true });
  for (;;) {
    let fd: number;
    try {
      fd = openSync(lock, "wx");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const holder = held(lock, Date.now());
      if (!holder) {
        if (takeOver(lock) || Date.now() < until) continue;
        throw new MachineError("lock-failed", `${file}: another process is taking over its stale lock (${lock}.break): try again`);
      }
      if (Date.now() >= until) throw new MachineError("lock-failed", `${file} is being written by ${holder.by} (its lock is ${lock}): try again`);
      pause(10 + Math.floor(Math.random() * 20));
      continue;
    }
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now() }));
    } finally {
      closeSync(fd);
    }
    try {
      return work();
    } finally {
      rmSync(lock, { force: true });
    }
  }
}

/** Writes `text` whole: to a temporary file of this process, renamed over `file`. */
export function writeWhole(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}
