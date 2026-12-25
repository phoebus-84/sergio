// ---------------------------------------------------------------------------
// What is being made of a project's measures and proxies, by its name
// ---------------------------------------------------------------------------
// What is half-made in the store (media-store.ts) is told by its name, which
// says the process that makes it and has a random part, told to no client.
// ---------------------------------------------------------------------------

import { randomBytes } from "node:crypto";

let made = 0;

/** In the name of what is being made: which process makes it, which of its own it is, and what none can work out. */
export const ofThisMaking = (): string => `${process.pid}.${(made += 1)}.${randomBytes(16).toString("hex")}`;

/** The same, as a sweep reads it: the process is the first group. What an earlier version left has no random part. */
export const MAKING = String.raw`([0-9]+)\.[0-9]+(?:\.[0-9a-f]{32})?`;

/** What is being made, in what is said to a client: its name is told to none. */
export const unnamed = (said: string): string => said.replace(/(?:[^\s"']*[\\/])?[^\s"'\\/]*\.partial(?:\.(?:mp4|jpg))?(?:[\\/][\w.]+)?(?![\w.])/g, "what is being made");
