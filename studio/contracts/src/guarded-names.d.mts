// The names a library's guarded files are read by, and where each leads.
// Kept alongside guarded-names.mjs so TypeScript consumers get the same contract.

import type { EngineRecord } from "./engine-records.mjs";

/** What a guarded name is: a record only the engine writes, or a file of a person's. */
export type Guarded = EngineRecord | "settings" | "cut-record" | "reference-picture";

/** A name the engine reads a guarded file by. */
export interface GuardedName {
  /** Where the engine reads it, below the library's real root. */
  place: string;
  record: Guarded;
  /** The level it is of, by its place. */
  level: string;
  /** Where it really is, or would be made: every link followed. */
  real: string;
  /** The file that is read now, on the disk as it is; null when none is. */
  origin: string | null;
  /** Whether a link is on the way to it. */
  linked: boolean;
  /** A folder of the engine's, with all it holds. */
  folder?: true;
  /** A folder of which the files so named are guarded. */
  holds?: (name: string) => boolean;
}

/** An entry that a move or a delete takes, and where a move puts it: their folders' links followed. */
export interface TreeChange {
  taken: string;
  put: string | null;
}

export interface GuardedLibrary {
  /** The library's root, where it really is. */
  root: string;
  names: Map<string, GuardedName>;
  levels: Map<string, { kind: "channel" | "series" | "episode" | "film" | "scene" | "shot"; place: string; real: string; origin: string | null }>;
  /** How many entries and links the disk was asked about, one by one. */
  asked(): number;
}

/** Every level of the library, its settings, and the guarded names of each level where a link is on the way to one, as it is or, with `op`, as it would be after it. */
export declare function guardedNames(root: string, op?: TreeChange | null): Promise<GuardedLibrary>;
/** The guarded names, kept through a link, that a file written at the real place `real` would be read by. */
export declare function guardedAt(library: GuardedLibrary, real: string): GuardedName[];
/** The guarded names that a move or a delete changes, before and after it. */
export declare function changedNames(before: GuardedLibrary, after: GuardedLibrary): Promise<{ before: GuardedName | undefined; after: GuardedName | undefined }[]>;
