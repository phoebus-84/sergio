// A file of the library, written by whoever writes one beside the history.
// Kept alongside guarded-write.mjs so TypeScript consumers get the same contract.

import type { Guarded } from "./guarded-names.mjs";

export interface PutOptions {
  /** Only where nothing is, else the disk's EEXIST. */
  fresh?: boolean;
  /** The record of the engine's, or a cut's, that this writer keeps, at its own name. */
  own?: Guarded;
}
/** Write `content` as the file at `file`, making its folders; a link there is followed, and stays. Throws DoorRefused. */
export declare function putFile(file: string, content: string | Uint8Array, options?: PutOptions): void;
/** Write several files, or none: the doors are asked for every one first. */
export declare function putFiles(files: readonly { file: string; content: string | Uint8Array }[]): void;
/** Copy the file at `from` as the one at `file`. */
export declare function putCopy(from: string, file: string, options?: Pick<PutOptions, "own">): void;
/** Give a file, or a folder with all that is in it, made beside its place, on the same disk, the name it was made for; a link there is replaced and not followed. `fresh` is for a file. */
export declare function putMade(temporary: string, file: string, options?: PutOptions): void;
/** Make the folder at `dir`, only where nothing is, else the disk's EEXIST; asked for before, as a file is. */
export declare function makeFolder(dir: string, options?: Pick<PutOptions, "own">): void;
/** Ask for a place that something else is about to make a file or a folder at. Answers where it is. */
export declare function placeAsked(file: string, options?: Pick<PutOptions, "own"> & {
  /** What is to be written there, where it is known: a settings file that sets nothing is made with its unit. */
  content?: string | Uint8Array;
  /** It is written by one of these functions, which says so as it does; so it is where `content` is given. */
  here?: boolean;
}): string;
/** Take away the file or the link at `file`; nothing when none is there. */
export declare function takeAway(file: string, options?: Pick<PutOptions, "own"> & {
  /** What a call takes back of a unit it made: a settings file goes too, while it sets nothing. */
  quiet?: boolean;
}): void;
/** Take away a folder with all that is in it, or, with `empty`, only when nothing is (ENOTEMPTY); nothing when none is there. */
export declare function takeFolder(folder: string, options?: Pick<PutOptions, "own"> & { empty?: boolean }): void;
/** Move a folder to a place where nothing is; `files`, what it holds, is what the ledger is told. */
export declare function moveFolder(from: string, to: string, files: readonly string[]): void;
/** A file was put in place, and the record the engine keeps of it could not be written: what was there is back, or, with `isWritten`, could not be put back. */
export declare class RecordNotKept extends Error {
  constructor(named: string, isWritten: boolean, cause?: unknown);
  readonly path: string;
  readonly isWritten: boolean;
}
/** How a file is put in place, and what was there put back; `named` as a refusal names it. */
export interface PutInPlace {
  named: string;
  put: () => void;
  back: () => void;
}
/** Put a file in place and write the record kept of it, or neither (RecordNotKept). */
export declare function putWithRecord<T>(put: PutInPlace & { record: () => T }): T;
/** Give `temporary` the name `real` with the record `keep` writes of its bytes (null for what holds none), or do neither: the history's, which has asked for both. */
export declare function placeWithRecord<T>(temporary: string, real: string, options: { named: string; fresh?: boolean; keep: (bytes: Buffer | null, put: PutInPlace) => T }): T;
