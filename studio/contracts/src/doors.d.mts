// Whether a file may be written where it would be, asked wherever one is.
// Kept alongside doors.mjs so TypeScript consumers get the same contract.

import type { FilesBusyError } from "./file-locks.mjs";
import type { Guarded, GuardedLibrary } from "./guarded-names.mjs";

/** A write refused by one of the doors: `operator` for a person's file, `ENGINE_RECORD` for the engine's. Nothing was written. */
export declare class DoorRefused extends Error {
  constructor(code: "operator" | "ENGINE_RECORD" | "FORBIDDEN", message: string, details: { path?: string; record?: string });
  readonly code: "operator" | "ENGINE_RECORD" | "FORBIDDEN";
  readonly details: { path?: string; record?: string };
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
export declare function askTheDoors(asked: string, real: string, options?: { own?: Guarded; quiet?: boolean; gone?: boolean; only?: boolean }): void;
/** Why the agent may not make what is not there yet at `real`, beside its being a guarded name: what makes a channel a film, or a person's file where a link leads to nothing yet; null when it may. */
export declare function refusedToMake(look: GuardedLibrary, real: string): string | null;
/** Something of the library was moved since it was looked at: looked at again, the same may pass. */
export declare class MovedMeanwhile extends FilesBusyError {}
/** How often the library is looked at for a work done in one go; a test may give its own. */
export declare const looks: { most: number };
/** Do `work`, which writes at once, by a look taken for it; the library is looked at again while something was moved meanwhile and nothing is written yet. */
export declare function inOneGo<T>(root: string, work: () => T): Promise<T>;
/** Whether an error is the doors' answer: a refusal, or what says to ask again (FILE_BUSY). */
export declare function isRefusal(error: unknown): boolean;
/** The library was there as what is served looked at it, and is not as it would write: nothing makes it again. */
export declare class LibraryGone extends FilesBusyError {}
/** Ask at once (`placeAsked`) for what is to be written beside something that takes a while, by a look taken for it, and then do that by the same look. */
export declare function askedFirst<T>(root: string, ask: () => void, work: () => T | Promise<T>): Promise<T>;
/** Why, of a refusal said about something that was made all the same: its message without that nothing was changed, and without to try again. */
export declare function reasonOf(message: string): string;
/** Move, take away or link what was asked for, at `file`, by `work`, at once, telling the library's other processes. */
export declare function movedHere<T>(file: string, work: () => T): T;
/** The library that what is being served has looked at; undefined where it has not. */
export declare function lookedAt(): string | undefined;
