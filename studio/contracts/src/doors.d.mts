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
export declare function askedThrough<T>(asked: { by: "human" | "agent"; entry: string; touches?: readonly string[] | undefined }, work: () => T): T;
/** Take a look at the library and do `work` with it. */
export declare function atTheDoors<T>(root: string, work: () => T): Promise<Awaited<T>>;
/** Throw (DoorRefused) when the agent may not change the file at `real`, a person's by any of its names. */
export declare function askForPerson(look: GuardedLibrary, asked: string, real: string, own?: Guarded): void;
/** Throw (DoorRefused) when what is being served may not change the file at `real`. */
export declare function askTheDoors(asked: string, real: string, options?: { own?: Guarded; quiet?: boolean; gone?: boolean }): void;
/** Why the agent may not make what is not there yet at `real`, beside its being a guarded name: what makes a channel a film, or a person's file where a link leads to nothing yet; null when it may. */
export declare function refusedToMake(look: GuardedLibrary, real: string): string | null;
/** Whether an error is the doors' answer: a refusal, or what says to ask again (FILE_BUSY). */
export declare function isRefusal(error: unknown): boolean;
/** Move, take away or link what was asked for, at `file`, by `work`, at once, telling the library's other processes. */
export declare function movedHere<T>(file: string, work: () => T): T;
/** The library that what is being served has looked at; undefined where it has not. */
export declare function lookedAt(): string | undefined;
