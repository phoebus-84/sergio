// A file changed as history keeps it: kept, changed, journaled, in one call (ADR-0084).
// Kept alongside file-history.mjs so TypeScript consumers get the same contract.

import type { PutInPlace } from "./guarded-write.mjs";
import { type Guarded, type Looks } from "./guarded-names.mjs";
import type { CutChangedData, FileChangedData, ManifestChangedData, UnitCreatedData, Origin, ResultChosenData, StepDroppedData, StepFinishedData, StepUndoneData, ToolRunData, ToolRunStartedData } from "../bindings/ts/journal-event.ts";
import type { RevisionMeta } from "../bindings/ts/level-files.ts";
import type { EpisodeRef, JournalActor } from "./journal.mjs";
import type { LibraryLockOptions } from "./file-locks.mjs";
import type { RecordHit } from "./file-place.mjs";
import type { SetJobNoted } from "./set-jobs.mjs";

/** Whose history a change goes into, and who asked for it. */
export interface FileHistory {
  /** The library's root. */
  root: string;
  /** The unit whose journal says the change; null for a level that is none, whose change is said in the journal of the channel or the series the file belongs to. A channel itself (`<channel>/_/_`) and a series itself (`<channel>/<series>/_`) are named for a step of their own files (generation-results.mjs). */
  unit: EpisodeRef | null;
  /** The folder the paths are in; the unit's own by default. */
  levelDir?: string;
  /** Whose credential asked: a person's is `human`. */
  origin: Origin;
  /** Who writes the line when a person did not ask (its `actor`): `gateway` by default, `pi` from the agent's process. */
  writer?: JournalActor;
  /** The step the change is part of: the lines that share it are one step, undone as one (ADR-0084). */
  correlationId?: string;
  /** How long to wait for a file another change holds, in milliseconds; longer than a lock left by a crash lasts, by default. */
  waitMs?: number;
  /** A person's files were asked for already, as the file routes do; else the agent's change of one throws DoorRefused (doors.mjs). */
  asked?: boolean;
  /** Stops that wait (`busy`); never a change that has begun. */
  signal?: AbortSignal | undefined;
  /** Told of each file changed, by its path in the level, once it is; and its revision, of one written. */
  placed?: ((path: string, unit: EpisodeRef | null, revision?: string) => void) | undefined;
  /**
   * The record the engine keeps of a file, beside it, where it keeps one of
   * the file asked as `target`, which really is at `real` (`folder`, of one that
   * comes with a folder moved there): the two stand or fall together.
   */
  recordOf?: ((file: { target: string; real: string; folder?: boolean; from?: string }) => FileRecord | null) | undefined;
  /** The record kept beside a file that is taken away (deleted, moved elsewhere), by where it is: told once it is gone. */
  recordGone?: ((file: { target: string; real: string }) => GoneRecord | null) | undefined;
  /** The lock's lease and clocks: a test's to give. */
  lockClock?: Pick<LibraryLockOptions, "ttlMs" | "now" | "monotonic">;
  /** Told of a line that could not be written: the change stands. */
  warn?: (message: string) => void;
}

export interface GoneRecord {
  ask: () => void;
  hold?: <T>(work: () => Promise<T>) => Promise<T>;
  /** Say in the record that the file was taken away, at once, after it was; nothing where it is there. */
  gone: () => void;
}

export interface FileRecord {
  /** Do `work`, in which the file is put in place, while no other writer of it is at work; refused when that does not come. Left out, nobody is waited for. */
  hold?: <T>(work: () => Promise<T>) => Promise<T>;
  /** Ask whether the record may be written, at once, before the file is changed; refused by a throw, as the doors refuse (doors.mjs). */
  ask: () => void;
  /** Put the file in place by `put.put()` and write the record of what it then holds, `bytes`, or neither (guarded-write.mjs `putWithRecord`), at once. `bytes` null: read what is there. Answers what puts the record back as it was. */
  keep: (bytes: Buffer | null, put: PutInPlace) => () => void;
}

/** The state a change is made against: a revision, or several any of which will do; `"*"`, whatever is there but something; null, nothing there. None: no guard. */
export type Expected = string | readonly string[] | null;

/** Why a change is refused over a file that moved on: it is at `currentRevision`, or is gone (null). */
export interface Stale {
  message: string;
  currentRevision: string | null;
}

/** Of several files, `written`: those written, and journaled, before the one refused. None when it is absent. */
export type FileRefusal =
  /** The unit named is not in the library. */
  | { outcome: "no-unit"; path: string }
  /** The path is a record only the engine writes. */
  | { outcome: "record"; path: string; hit: RecordHit }
  /** The path leads out of the level through a link. */
  | { outcome: "outside"; path: string }
  /** The path names a folder, or goes through a file; or, with `temporary`, the caller's file is a link or no regular file. */
  | { outcome: "not-a-file"; path: string; temporary?: string; written?: WrittenFile[] }
  /**
   * Another process is changing the file, or a folder of it, and it did not come free, or took it while this one
   * changed it: the same change may pass later. With `why`, it is something else that is waited for, in words to show:
   * another change of the library, or a project on a disk that does not answer.
   */
  | { outcome: "busy"; path: string; why?: string; written?: WrittenFile[] }
  /** Two paths of the call are one file, or `other` is a folder `path` is in: nothing was written. */
  | { outcome: "overlap"; path: string; other: string }
  /** The file is not at the state expected. */
  | { outcome: "stale"; path: string; stale: Stale };

export interface FileToWrite {
  /** Where, in the level's folder (or absolute, inside it). */
  path: string;
  /** The path as a caller named it, said in a refusal; `path` by default. */
  named?: string;
  /** The bytes; or `temporary`, not both. */
  content?: Buffer;
  /** The bytes, already on disk: a regular file of the caller's (not a link), moved into place. Whenever the write is refused or fails it is where it was; `warn` is told of one that could not be removed after. */
  temporary?: string;
  expected?: Expected;
  /** Make the file, refused (`exists`) when something is at its path. */
  create?: boolean;
  /** The largest `content` written, in bytes; none by default. */
  limit?: number;
  /** What the line calls it, unless it is made with `create` (`created`); `written` by default. */
  change?: "written" | "uploaded";
  /** The person's record that the writer keeps for them (doors.mjs): a tool saving a reference picture. */
  own?: Guarded;
}

export interface WrittenFile {
  /** As it was named. */
  path: string;
  /** Its path in the level, as it is on disk: what the journal says. */
  key: string;
  revision: string;
  /** What it replaced, as kept; null when nothing was there. */
  previous: RevisionMeta | null;
  size: number;
  mtime: Date;
}

export type FilesWritten<R = never> =
  | { outcome: "written"; files: WrittenFile[] }
  | { outcome: "exists"; path: string }
  | { outcome: "too-large"; path: string; size: number; limit: number }
  | { outcome: "refused"; path: string; refusal: R }
  | FileRefusal;

/** On an error `writeFiles` throws once it writes (a full disk): the file it was at, and those written, and journaled, before it. */
export interface StepStopped {
  step?: { path: string; written: WrittenFile[] };
}

/**
 * Write files of a unit as one change each, every one decided before any is
 * written: what each replaces is kept, it is put in place whole, and the
 * unit's journal says it.
 */
export declare function writeFiles<R = never>(history: FileHistory, files: readonly FileToWrite[], options?: {
  /** Asked under the locks before any is written, and again when the library was changed meanwhile, with the look at it and where each file is written; what it answers stops them all, unless null. */
  allow?: ((at: { looks: Looks; files: { named: string; real: string }[] }) => R | null | Promise<R | null>) | undefined;
}): Promise<FilesWritten<R>>;

/** How often a change is judged before it is made: after that it is refused as busy, since others change the library each time. A test may give its own. */
export declare const judgements: { most: number };

/** Why files, each by its one key (FilePlace.lock), cannot all be written in one step; null when they can. */
export declare function overlapOf(files: readonly { named: string; lock: string }[]): { outcome: "overlap"; path: string; other: string } | null;

export type FileRestored<R = never> =
  | { outcome: "restored"; path: string; key: string; previous: RevisionMeta | null }
  /** No such kept content of the file. */
  | { outcome: "unknown"; path: string }
  /** It was kept and is no longer: when a person freed its space (ADR-0094), null when nothing says so. Nothing was changed. */
  | { outcome: "not-kept"; path: string; id: string; droppedAt: string | null }
  /** The kept content's bytes are no longer those its id says: nothing was changed. */
  | { outcome: "damaged"; path: string; id: string }
  | { outcome: "refused"; path: string; refusal: R }
  | FileRefusal;

/** Put a kept content back over the file, keeping what it replaces. */
export declare function restoreFile<R = never>(history: FileHistory, change: {
  path: string;
  named?: string;
  /** The kept content's id. */
  id: string;
  expected?: Expected;
  /** Asked under the lock with where the kept content is, and the look at the library; what it answers stops the restore, unless null. */
  allow?: (at: { kept: string; real: string; looks: Looks }) => R | null | Promise<R | null>;
}): Promise<FileRestored<R>>;

export type FileDeleted<R = never> =
  | { outcome: "deleted"; path: string; previous: RevisionMeta | null }
  | { outcome: "missing"; path: string }
  /** A folder that holds something, and `recursive` was not asked. */
  | { outcome: "not-empty"; path: string; entries: number }
  /** The level's own folder. */
  | { outcome: "root"; path: string }
  | { outcome: "refused"; path: string; refusal: R }
  /** A job is noted for a 3D set that is the folder, or in it (ADR-0138). */
  | { outcome: "set-job"; path: string; job: SetJobNoted }
  | FileRefusal;

/** Delete a file, keeping its content; or a folder, whose content is not kept. */
export declare function deleteFile<R = never>(history: FileHistory, change: {
  path: string;
  named?: string;
  /** The revision read: only the file at it is deleted. */
  expected?: string;
  /** A folder that is not empty goes with everything in it. */
  recursive?: boolean;
  /** Asked under the lock before anything is done, with where the path really leads; what it answers stops the delete, unless null. */
  allow?: (at: { real: string; looks: Looks }) => R | null | Promise<R | null>;
}): Promise<FileDeleted<R>>;

/** What a file is to hold: one of its kept contents, these bytes, or null, no file. `as`: it is not changed, and must be at that revision still. */
export type FilePut = { id: string } | { content: Uint8Array } | { as: string } | null;

export interface FileToChange {
  /** Where, in the level's folder; not through a link. */
  path: string;
  put: FilePut;
  expected?: string | null | undefined;
}

export interface ChangedFile {
  path: string;
  /** What it holds now; null when it was taken away. */
  revision: string | null;
  /** The id what it held is kept under; null when nothing was there. */
  previous: string | null;
}

export type FilesChanged =
  | { outcome: "changed"; files: ChangedFile[] }
  /** Each holds already what it was to hold: nothing was changed, nor said. */
  | { outcome: "same"; files: [] }
  | { outcome: "unknown"; path: string }
  | { outcome: "not-kept"; path: string; id: string; droppedAt: string | null }
  | { outcome: "damaged"; path: string; id: string }
  /** A step stopped before it was made whole is over one of the files, and can be finished: it is, first. With `waiting`, it is not over them: the unit has as many to be finished as it keeps, and this is the oldest. */
  | { outcome: "unfinished"; path: string; step: string; waiting?: number }
  | FileRefusal;

/** Change several files of a unit together or none, each kept, and say each in its journal as one step, with `lines` after them (ADR-0106). It is written down before the first file is changed, so that one a process is stopped in is told (`unfinishedSteps`) and finished. An error it throws, or a refusal, leaves them as they were; one that could not be put back says so. */
export declare function changeTogether(history: FileHistory & { unit: EpisodeRef }, changes: readonly FileToChange[], options?: {
  /** What the step is, for whoever finds it left undone. */
  what?: "choice" | "undo" | "result" | "take";
  lines?: readonly ({ type: "result-chosen"; data: Omit<ResultChosenData, "origin"> } | { type: "step-undone"; data: Omit<StepUndoneData, "origin"> })[];
}): Promise<FilesChanged>;

/** Finish a step a process was stopped in, from what it wrote down: the files it owes, then its lines, as whoever asked for it. */
export declare function finishStep(history: FileHistory & { unit: EpisodeRef }, step: string): Promise<
  | { outcome: "finished"; step: string; files: ChangedFile[] }
  | { outcome: "no-step" }
  | Exclude<FilesChanged, { outcome: "changed" | "same" }>
>;

/** Wait for the steps being made in the unit to end, each made whole or not at all. */
export declare function stepsEnded(history: FileHistory & { unit: EpisodeRef }): Promise<{ outcome: "ended" } | FileRefusal>;

/** Drop a step left undone that can be finished no more, or a record that cannot be read, by its name: no file is changed, and the journal says it (`step-dropped`). */
export declare function giveUpStep(history: FileHistory & { unit: EpisodeRef }, step: string): Promise<
  | { outcome: "dropped"; step: string; files: { path: string; state: "done" | "owed" | "lost" | "changed" }[] }
  | { outcome: "no-step" }
  /** It can be finished: it is, and not dropped. */
  | { outcome: "unfinished"; path: string; step: string; message?: string }
  | Exclude<FileRefusal, { outcome: "stale" }>
>;

/** Keep contents made for files of a unit, one result's, without putting any in place (ADR-0106); the id each is kept under. */
export declare function keepContents(history: FileHistory, files: readonly { path: string; content: Uint8Array }[]): Promise<
  | { outcome: "kept"; files: { path: string; revision: string; id: string }[] }
  | FileRefusal
>;

export type FolderMade<R = never> =
  | { outcome: "made"; path: string; key: string }
  | { outcome: "refused"; path: string; refusal: R }
  | { outcome: "exists"; path: string }
  | FileRefusal;

/** Make a folder where nothing is, and say it in the unit's journal. */
export declare function makeFolder<R = never>(history: FileHistory, folder: {
  path: string;
  named?: string;
  /** Asked under the lock, with where the folder is made; what it answers stops it, unless null. */
  allow?: (at: { looks: Looks; real: string }) => R | null | Promise<R | null>;
}): Promise<FolderMade<R>>;

export type FileMovedTo<R = never> =
  | { outcome: "moved"; path: string; directory: boolean }
  | { outcome: "missing"; path: string }
  /** Something is where it would go. */
  | { outcome: "exists"; path: string }
  | { outcome: "refused"; path: string; refusal: R }
  /** A folder, and `other`, where it would go, is in it: nothing was made. */
  | { outcome: "inside-itself"; path: string; other: string }
  /** Where it would go is through a link that leads to nothing: nothing was made. */
  | { outcome: "leads-nowhere"; path: string }
  /** A job is noted for a 3D set that is the folder, or in it, or would be where it goes (ADR-0138). */
  | { outcome: "set-job"; path: string; job: SetJobNoted }
  | FileRefusal;

/** Move or rename a file, a link (as the link) or a folder of the level to a path where nothing is; what comes there meanwhile is never replaced. */
export declare function moveFile<R = never>(history: FileHistory, move: {
  from: string;
  to: string;
  namedFrom?: string;
  namedTo?: string;
  /** Asked under the lock before anything is moved; what it answers stops the move, unless null. */
  allow?: (at: { looks: Looks }) => R | null | Promise<R | null>;
}): Promise<FileMovedTo<R>>;

/** Put back what a delete killed midway left at `hidden` (a `.sergio-removing` name); false, never waiting, while a change of it is under way, or when its name does not say whose it is. */
export declare function putBackLeft(history: FileHistory, hidden: string): Promise<boolean>;

/** Say a file's change, by its path in the level, in the unit's journal; or, at a level that is none, in that of the channel or the series whose own file it is (file-place.mjs `ownerOf`), and in none for an episode's. */
export declare function say(history: FileHistory, data: Omit<FileChangedData, "origin">): Promise<void>;

/** Append one line about a change made through the gateway or a tool to the unit's journal: after the change, never instead of it. Never throws. */
export declare function journalChange(
  root: string,
  ref: EpisodeRef,
  line:
    | { type: "cut-changed"; data: CutChangedData }
    | { type: "file-changed"; data: FileChangedData }
    | { type: "manifest-changed"; data: ManifestChangedData }
    | { type: "unit-created"; data: UnitCreatedData }
    /** Not an edit: a tool the operator ran, once it ended (ADR-0085). */
    | { type: "tool-run"; data: ToolRunData }
    /** Nor this: a run that generates an asset, as it starts (ADR-0105). */
    | { type: "tool-run-started"; data: ToolRunStartedData }
    /** What a step that puts files in place, or back, is (ADR-0106). */
    | { type: "result-chosen"; data: ResultChosenData }
    | { type: "step-undone"; data: StepUndoneData }
    /** A step left undone was given up. */
    | { type: "step-dropped"; data: StepDroppedData }
    /** One a process was stopped in was made whole, and by whom. */
    | { type: "step-finished"; data: StepFinishedData },
  options?: Pick<FileHistory, "writer" | "warn" | "correlationId">,
): Promise<boolean>;

/** The revision of some bytes: the first 16 hex digits of their SHA-256. */
export declare function revisionOf(bytes: Buffer | string): string;

/** A step that stopped, and could not be put back whole: its message says what stayed. */
export declare class StepNotPutBack extends Error {}
