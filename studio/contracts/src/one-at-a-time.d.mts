// Changes of one library, judged as if one were made after the other.
// Kept alongside one-at-a-time.mjs so TypeScript consumers get the same contract.

import type { FilesBusyError } from "./file-locks.mjs";

/** How many changes were made: moves and deletes, and writes. */
export interface MadeSoFar {
  alone: number;
  beside: number;
  /** Of the files that say who decides. */
  deciding: number;
}
/** Say that a file that says who decides was written, in the same go as it was. */
export declare function madeDeciding(root: string): void;
/** What was changed in the library at `root` until now. */
export declare function madeSoFar(root: string): MadeSoFar;
/** The places of the files and folders written in the library since `beside` of its writes were; null when they are not all told. */
export declare function madeSince(root: string, beside: number): MadePlace[] | null;
/** Where something was written; `quiet`, a settings file made with its unit, which sets nothing. */
export type MadePlace = string | { quiet: string };
/** Say that a change of the library at `root` is made at once, by what does not make it here; `alone`, one that moves or takes something away. */
export declare function madeAtOnce(root: string, how?: { alone?: boolean; places?: MadePlace[] | null }): void;
/** How long a turn is waited for: a test gives its own. */
export declare const waits: { mostMs: number };
/** A turn did not come in time: nothing was changed, and the same change may pass later. */
export declare class TurnBusy extends FilesBusyError {
  why: string;
}
/** Make a change of the library at `root` (its real path); `alone`: nothing else is made meanwhile. Throws TurnBusy when its turn does not come, and an error when it is asked inside another's. */
export declare function madeInTurn<T>(root: string, how: { alone?: boolean; places?: readonly string[] | null }, work: () => Promise<T>): Promise<T>;
