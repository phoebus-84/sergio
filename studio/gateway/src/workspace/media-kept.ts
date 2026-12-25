// ---------------------------------------------------------------------------
// What is kept of a project's measures and proxies, as it is read
// ---------------------------------------------------------------------------
// A part of the store (media-store.ts) is a file the engine made there, with
// that one name. It is opened through no link and looked at as it was opened:
// one that has another name too, or is no file, is taken for not made. It is
// not answered with, and is made again, which takes the name away and leaves
// the other as it is.
// ---------------------------------------------------------------------------

import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";

export interface KeptPart {
  handle: fs.FileHandle;
  stat: Stats;
}

/** A part of the store, open to be read, or null when none is there that the engine made. Who asks closes it. */
export async function openKept(file: string): Promise<KeptPart | null> {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!handle) return null;
  const stat = await handle.stat().catch(() => null);
  if (stat?.isFile() && stat.nlink <= 1) return { handle, stat };
  await handle.close().catch(() => undefined);
  return null;
}

/** Whether a part is there, and holds something. */
export async function isMade(file: string): Promise<boolean> {
  const kept = await openKept(file);
  await kept?.handle.close().catch(() => undefined);
  return kept !== null && kept.stat.size > 0;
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
