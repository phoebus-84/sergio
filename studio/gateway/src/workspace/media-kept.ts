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

export interface KeptPart {
  handle: fs.FileHandle;
  stat: Stats;
}

/** A moment of looking at a part: once it is opened, and once the open file was looked at. What a test does something at. */
export type LookStep = "opened" | "counted";

/** The one file on the disk a part is, with that one name and something in it. (A file system that counts no names says none.) */
const isOwn = (stat: BigIntStats): boolean => stat.isFile() && stat.nlink <= 1n && stat.size > 0n;

/**
 * A part of the store, open to be read, or null when none is there that the
 * engine made. Who asks closes it.
 *
 * The open file is looked at, then its name: that still leads to that file,
 * and the file has no other. The count alone would say so of another's file
 * whose second name this was when it was opened, and is not any more.
 */
export async function openKept(file: string, step?: (step: LookStep) => void): Promise<KeptPart | null> {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!handle) return null;
  try {
    step?.("opened");
    const opened = await handle.stat({ bigint: true });
    step?.("counted");
    const named = await fs.lstat(file, { bigint: true });
    if (isOwn(opened) && isOwn(named) && named.dev === opened.dev && named.ino === opened.ino) return { handle, stat: await handle.stat() };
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
