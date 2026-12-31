// The names a library's guarded files are read by, and where each leads.
// Kept alongside guarded-names.mjs so TypeScript consumers get the same contract.

import type { EngineRecord } from "./engine-records.mjs";
import type { FilesBusyError } from "./file-locks.mjs";

/** What a guarded name is: a record only the engine writes, or a file of a person's. */
export type Guarded = EngineRecord | "settings" | "cut-record" | "reference-picture" | "prices" | "review-thread" | "people" | "cast" | "location" | "character";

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
  /** Those links, each an entry with no link on its own way. */
  hops: string[];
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
  /** The projects whose disk does not answer, or not in time for a person's change elsewhere: what was last seen of them stands in, if anything was. */
  unknown: string[];
  /** The library's root, where it really is. */
  root: string;
  names: Map<string, GuardedName>;
  /** The disk as it was looked at: `key`, a place in the one spelling the disk takes it by; `holds`, whether a folder is, or has in it, a place. */
  disk: { key(place: string): string; holds(folder: string, place: string): boolean };
  levels: Map<string, { kind: "library" | "channel" | "series" | "episode" | "film" | "scene" | "shot"; place: string; real: string; origin: string | null; record: boolean }>;
  /** Folders kept through a link in which a file so placed is guarded, whether or not it is there. */
  patterns: { place: string; real: string; level: string; at: (names: string[]) => Guarded | null }[];
  /** Where links lead, to nothing yet, that a level would be read by. */
  lost: string[];
  /** Of each channel, where a file would make it a film. */
  marks: { level: string; at: string[] }[];
  /** How many entries and links the disk was asked about, one by one. */
  asked(): number;
}

/** The looks one operation takes: the library as it is and, for a move or a delete, as it would be. Handed from one door to the other, so that each is taken once. */
export interface Looks {
  library?: Promise<GuardedLibrary>;
  after?: Promise<GuardedLibrary>;
}
/** Every level of the library, its settings, and the guarded names of each level where a link is on the way to one, as it is or, with `op`, as it would be after it. */
export declare function guardedNames(root: string, op?: TreeChange | null, before?: GuardedLibrary | null, options?: {
  /** The places a person's change is of: a project they are not in is not waited for when it takes long, and is `unknown` then. */
  touches?: readonly string[] | undefined;
}): Promise<GuardedLibrary>;
/** A project of the library is on a disk that does not answer: the agent changes nothing meanwhile. */
export declare class NotAnsweringYet extends FilesBusyError {
  /** In words to show. */
  why: string;
  projects: string[];
}
/** Refuse the agent a change while a project does not answer: throws NotAnsweringYet. */
export declare function refuseWhileUnknown(look: GuardedLibrary): void;
/** Whether a guarded name is a person's, held to the agent alone, and not the engine's. */
export declare function isPersons(record: Guarded): boolean;
/** Whether what is made at `place` is nothing to anything guarded in the library as `library` has it. */
export declare function isUntouchedBy(library: GuardedLibrary, place: string | { quiet: string }): boolean;
/** Whether a level's settings are read from the file at `real`, by whatever name. */
export declare function isSettings(library: GuardedLibrary, real: string): boolean;
/** The guarded names, kept through a link, that a file written at the real place `real` would be read by. */
export declare function guardedAt(library: GuardedLibrary, real: string): GuardedName[];
/** What a file or a folder made at `real`, where nothing is, would change beside being a guarded name: a channel made a film (`mark`), or a file of a level that a link, leading to nothing yet, would then make (`lost`). */
export declare function madeAt(library: GuardedLibrary, real: string): { mark: string } | { mark?: undefined; lost: true } | null;
/** The engine's records that the levels of the project at `project` read through a link. */
export declare function keptThroughLinks(library: GuardedLibrary, project: string): GuardedName[];
/** Whether a file at `real` would be where what is kept of a unit's renders has its folders. */
export declare function isInCacheWay(library: GuardedLibrary, real: string): boolean;
/** The places below a folder at `real` where a file would be so, each by its names below it. */
export declare function cacheWaysIn(library: GuardedLibrary, real: string): string[][];
/** The guarded names that a move or a delete changes, before and after it. With `strict`, as the agent is judged: also a level that comes with a guarded thing in it (`came`, and what it is), and a project whose kind changes (`mark`). */
export declare function changedNames(before: GuardedLibrary, after: GuardedLibrary, options?: { strict?: boolean; /** Refuse also that a unit come to have a link on the way to what is kept of its renders. */ linkless?: boolean }): Promise<{ before: GuardedName | undefined; after: GuardedName | undefined; left?: string; came?: string; mark?: string; record?: Guarded }[]>;
