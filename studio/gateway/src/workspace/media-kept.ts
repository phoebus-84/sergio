// ---------------------------------------------------------------------------
// What is kept of a project's measures and proxies, as it is read
// ---------------------------------------------------------------------------
// A part of the store (media-store.ts) is a file the engine made there, with
// that one name. It is opened through no link and looked at as it was opened:
// one that has another name too, is empty, or is no file, is taken for not made. It is
// not answered with, and is made again, which takes the name away and leaves
// the other as it is.
// ---------------------------------------------------------------------------

import { randomBytes } from "node:crypto";
import { constants, type BigIntStats, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

export interface KeptPart {
  handle: fs.FileHandle;
  stat: Stats;
}

/** For its tests: a moment of looking at a part, once it is opened and once the open file was looked at, and doing as on a platform that cannot say where an open file is. */
export interface LookTest {
  step?: (step: "opened" | "counted") => void;
  kernelPlace?: false;
}

/** The one file on the disk a part is, with that one name and something in it. (A file system that counts no names says none.) */
const isOwn = (stat: BigIntStats): boolean => stat.isFile() && stat.nlink <= 1n && stat.size > 0n;

/**
 * Whether `file` still leads to what was opened by that name, and so did when
 * `opened` was looked at: its count of names had this one in it.
 *
 * On Linux by the kernel's own path of the open file, which is no such path any
 * more once the name was given to another, even if it is given back. Elsewhere
 * (macOS, Windows) by the name, looked at once more: that is not one act of the
 * disk's, and a name given away and back within it may pass for one that stood.
 */
async function stillNamed(file: string, handle: fs.FileHandle, opened: BigIntStats, test: LookTest): Promise<boolean> {
  // As the kernel writes it, whole: of a name given to another it says `(deleted)` after it.
  const kernel = test.kernelPlace === false || process.platform !== "linux" ? null : await fs.readlink(`/proc/self/fd/${handle.fd}`).catch(() => null);
  if (kernel !== null) return kernel === path.join(await fs.realpath(path.dirname(file)), path.basename(file));
  const named = await fs.lstat(file, { bigint: true });
  return isOwn(named) && named.dev === opened.dev && named.ino === opened.ino;
}

/** A part of the store, open to be read, or null when none is there that the engine made. Who asks closes it. A pipe at its name holds nobody. */
export async function openKept(file: string, test: LookTest = {}): Promise<KeptPart | null> {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!handle) return null;
  try {
    test.step?.("opened");
    const opened = await handle.stat({ bigint: true });
    test.step?.("counted");
    if (isOwn(opened) && await stillNamed(file, handle, opened, test)) return { handle, stat: await handle.stat() };
  } catch {
    // Gone meanwhile: there is none.
  }
  await handle.close().catch(() => undefined);
  return null;
}

/** Whether a part is there. */
export async function isMade(file: string): Promise<boolean> {
  const kept = await openKept(file);
  await kept?.handle.close().catch(() => undefined);
  return kept !== null;
}

/** What a part says, or null when there is none. */
export async function readPart(file: string): Promise<string | null> {
  const kept = await openKept(file);
  try {
    return kept && await kept.handle.readFile("utf-8");
  } finally {
    await kept?.handle.close().catch(() => undefined);
  }
}

let made = 0;

/** In the name of what is being made: which process makes it, which of its own it is, and what none can work out. */
export const ofThisMaking = (): string => `${process.pid}.${(made += 1)}.${randomBytes(16).toString("hex")}`;

/** The same, as a sweep reads it: the process is the first group. What an earlier version left has no random part. */
export const MAKING = String.raw`([0-9]+)\.[0-9]+(?:\.[0-9a-f]{32})?`;

/** What is being made, in what is said to a client: its name is told to none. */
export const unnamed = (said: string): string => said.replace(/(?:[^\s"']*[\\/])?[^\s"'\\/]*\.partial(?:\.(?:mp4|jpg))?(?:[\\/][\w.]+)?(?![\w.])/g, "what is being made");
