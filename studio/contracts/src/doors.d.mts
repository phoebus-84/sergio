// Whether a file may be written where it would be, asked wherever one is.
// Kept alongside doors.mjs so TypeScript consumers get the same contract.

import type { Guarded, GuardedLibrary } from "./guarded-names.mjs";

/** A write refused by one of the doors: `operator` for a person's file, `ENGINE_RECORD` for the engine's. Nothing was written. */
export declare class DoorRefused extends Error {
  readonly code: "operator" | "ENGINE_RECORD";
  readonly details: { path: string; record?: string };
}
/** Say that this process is the agent's own: what writes in it with no context is the agent's. */
export declare function agentsProcess(): void;
/** Run `work` as asked by `by`, through `entry` (a route, a tool). */
export declare function askedThrough<T>(asked: { by: "human" | "agent"; entry: string }, work: () => T): T;
/** Take the look at the library, unless one was just taken, and do `work` with it. */
export declare function atTheDoors<T>(root: string, work: () => T): Promise<Awaited<T>>;
/** Throw (DoorRefused) when the agent may not change the file at `real`, a person's by any of its names. */
export declare function askForPerson(look: GuardedLibrary, asked: string, real: string, own?: Guarded): void;
/** Throw (DoorRefused) when what is being served may not change the file at `real`. */
export declare function askTheDoors(asked: string, real: string, options?: { own?: Guarded; quiet?: boolean; gone?: boolean }): void;
