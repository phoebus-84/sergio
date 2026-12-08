// A small JSON file that several processes rewrite (the images record, the
// executor measurements: two builds, a build and a clean-up, two runs ending
// together) is read and rewritten under a lock file next to it, and written
// through a temporary name of this process's own, renamed over it: no writer
// loses another's entry, and no reader sees half a file.
//
// The lock is a file created exclusively, naming its holder. One whose
// holder is gone (a process of this computer that no longer runs) or that is
// older than a minute (the work under it takes milliseconds) is taken over.

import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { MachineError } from "./errors.js";

const STALE_MS = 60_000;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Whether a lock file's holder may still hold it. */
function held(lock: string, now: number): { by: string } | null {
  let body: { pid?: number; host?: string; at?: number };
  try {
    body = JSON.parse(readFileSync(lock, "utf-8")) as typeof body;
  } catch {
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
        rmSync(lock, { force: true });
        continue;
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
