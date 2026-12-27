// Where a path of a level really is, its one key and its store (#251, #264).
// Kept alongside file-place.mjs so TypeScript consumers get the same contract.

import { type EngineRecord } from "./engine-records.mjs";
import { type Guarded, type Looks } from "./guarded-names.mjs";

/**
 * A path with every symbolic link in it resolved, whether or not it is there
 * yet: the real path of its nearest folder that is, and the rest as written.
 * A link to nothing is followed to where it points.
 */
export declare function realPathOf(target: string, depth?: number): Promise<string>;
/** A path's entry itself: its folders' links resolved, its last name as written (a link stays the link). */
export declare function entryPathOf(target: string): Promise<string>;
/** What the probe of a folder looks at: the file system, or a test's stand-in for one. */
export interface CaseProbeFs {
  readdir(dir: string): Promise<string[]>;
  lstat(file: string): Promise<{
    ino: number;
    dev: number;
  }>;
  writeFile(file: string, data: string, options: {
    flag: "wx";
  }): Promise<void>;
  rm(file: string, options: {
    force: true;
  }): Promise<void>;
}
/**
 * Whether the file system that holds `dir` folds case there: whether a name
 * and the same name in the other case are one entry. Asked of the disk, not
 * guessed from the platform (a Mac can have a volume that keeps case, Linux a
 * folder that folds it): an entry of the folder that has an ASCII letter is
 * looked up with its ASCII letters in the other case; failing one, the folder's own name; failing that, a
 * file made for it beside the others, named as a save's temporary file is so
 * the watcher does not say it, and removed. Null when nothing could tell; throws when a plan of freeing space it is part of was cut short.
 */
export declare function probeCaseFolding(dir: string, look?: CaseProbeFs): Promise<boolean | null>;
/** Whether the file system folds case in a level's folder, probed once per folder; `untold` (false) for a folder that cannot tell. */
export declare function foldsCaseAt(dir: string, untold?: boolean): Promise<boolean>;
/** A whole path as a file system compares it: case folded where it folds case. */
export declare const foldPath: (file: string, folds: boolean) => string;
/** A level's folder as the routes decide about it: where it really is, and whether its file system folds case. */
export interface RealLevel {
  dir: string;
  folds: boolean;
}
/** A level's folder, where it really is, and whether its file system folds case. */
export declare function realLevelOf(levelDir: string): Promise<RealLevel>;
/** The names of `file` below the level, compared as the file system does; null when it is not in the level. */
export declare function namesIn(level: RealLevel, file: string): string[] | null;
/** A record a change would touch: which, and its path in the level as the request names it (or as it is, for one inside a folder). */
export interface RecordHit {
  record: EngineRecord;
  path: string;
  /** For one kept through a link: the unit that reads it there, as the library names it. */
  reader?: string;
}
/**
 * Whether `file` is an episode's render, or its report, that a reference of
 * the series names and that is not withdrawn: its signed approval binds the
 * file's hash (contracts series-references.mjs), so the file is the
 * reference's, read and never changed here (#264). The reference's owner is
 * the series, four names above the file. A descriptor that cannot be read
 * names nothing.
 */
export declare function namedByReference(file: string, folds: boolean): Promise<boolean>;
/** The names, in the output folder of the episode at `place`, of the renders and reports a reference of its series names and that is not withdrawn, there or not. */
export declare function rendersNamed(place: string, folds: boolean): Promise<string[]>;
/** The same of every episode of the series at `series`, by its name. */
export declare function rendersNamedIn(series: string, folds: boolean): Promise<Map<string, string[]>>;
/**
 * The record a change of `target` would touch, if any: `target` itself,
 * reached through a link or not (but a link itself, with `tree`, is judged by
 * its own place: a delete or a move takes the link); with `tree`, a file or folder under it (a
 * folder deleted or moved takes what it holds), but for one whose owner is
 * in the folder too (a unit deleted or renamed whole keeps its journal as it
 * was, with it); with `to`, the same at the place a move takes it, and every
 * file under it there. Null when none would.
 */
export declare function recordTouched(levelDir: string, target: string, named: string, options?: {
  tree?: boolean;
  to?: {
    target: string;
    named: string;
    /** It is a file that is moved, and no folder or link. */
    file?: boolean;
  };
  /** What is made is a folder, and no file. */
  folder?: boolean;
  /** The library's root: with it, a record a person keeps through links is known too. Whoever changes a file of a library gives it. */
  root?: string;
  /** Held between the calls of one step, which is judged by one look at the library. */
  names?: Looks;
  /** Ask for a person's files too, for the agent: throws DoorRefused. */
  persons?: boolean;
  /** The person's record that the writer keeps for them, as the tool that saves a reference picture does. */
  own?: Guarded;
  /** Where the target was found to be, and is written: what is judged. */
  real?: string | undefined;
  /** Whose credential asks: a person takes away the link of a unit kept elsewhere. */
  origin?: "human" | "agent" | "unknown";
}): Promise<RecordHit | null>;
/** Where earlier contents of a file are kept: a level's folder, and the file's path in it. */
export interface StorePlace {
  levelDir: string;
  key: string;
}
/** A file as every route that changes it names it. */
export interface FilePlace {
  /** Where the path really leads: every link in it resolved. */
  real: string;
  /** Its path in the level, forward-slashed, as it is on disk: what the journal and the answers say. */
  key: string;
  /** The one key of the file, for its lock: the real path, case folded where the file system folds it. */
  lock: string;
  /** Whether the file system folds case there. */
  folds: boolean;
  /**
   * Where its earlier contents are, newest place first: the store of the
   * level that holds the file, where new ones are kept, then the stores of
   * the levels around it, where a write through their routes kept them
   * before (read, never written again).
   */
  store: StorePlace[];
}
/** The channel (`<channel>/_/_`) or the series (`<channel>/<series>/_`) whose own file is at `key` below `levelDir`, its folder and the file's path in it; null for a file of an episode or a film, and for one in no channel. */
export declare function ownerOf(root: string, levelDir: string, key: string): Promise<{ ref: { channel: string; series: string; episode: string }; dir: string; key: string } | null>;
/** Whether a path of the library is in a unit's journal folder (`<unit>/journal/…`), or is that folder. */
export declare function inUnitJournal(root: string, absolute: string): boolean;
/**
 * Where a path of a level really is, and its one key (#251); null when it
 * leads out of the level. Two spellings of one file, or a link to it, have
 * one lock and one store of earlier contents: the store of the level that
 * holds the file, whichever level's route names it.
 */
export declare function placeIn(root: string, levelDir: string, target: string, options?: {
  folds?: boolean;
}): Promise<FilePlace | null>;
/** The same of a path that is not followed: `real` is where it is, a link itself included. */
export declare function placeAt(root: string, levelDir: string, real: string, options?: {
  folds?: boolean;
}): Promise<FilePlace | null>;
/**
 * The one key of a path's entry itself, for a change that takes the entry
 * and not what it leads to (a move, a delete of a link): its folders' links
 * resolved, its own name as it is, case folded where the file system folds
 * it. The key of a file that is no link is its FilePlace.lock.
 */
export declare function entryLockIn(levelDir: string, target: string): Promise<string>;
/** `projectKind` of layout.mjs, for a caller that can wait for the disk. */
export declare function projectKindOf(root: string, project: string): Promise<"channel" | "film">;
