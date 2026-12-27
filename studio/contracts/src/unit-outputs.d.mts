// What a tool makes, put in its unit as history keeps it (ADR-0088).
// Kept alongside unit-outputs.mjs so TypeScript consumers get the same contract.

// Its types name none of file-history.d.mts: @studio/film and @studio/episode
// are compiled with NodeNext, which does not resolve what those import.

import type { Guarded } from "./guarded-names.mjs";
import type { EpisodeRef, JournalActor } from "./journal.mjs";
import type { Rescued } from "./recovered.mjs";
export type { Rescued };

/** Who asked for a change, and the step it is part of: what a tool reads from its run and hands to whatever writes for it. */
export interface ChangeBy {
  /** Whose request it is: by default whoever the gateway's request in progress is made for, else the agent. */
  origin?: "human" | "agent" | undefined;
  /** Who writes the lines when a person did not ask: `pi` by default. */
  writer?: JournalActor | undefined;
  /** The step: a new one by default. */
  correlationId?: string | undefined;
  /** The library the folder is in, where it is a folder of a channel's or a series' own and its place alone does not say so. */
  library?: string | undefined;
  /** Told of a line that could not be written: the console by default. */
  warn?: ((message: string) => void) | undefined;
  /** The run's own id, made by the engine: it names the folder of what could not be put in place. Never an id a client sent. */
  run?: string | undefined;
  /** Told of each file kept in `.cache/recovered/`, by its path in the library. */
  recovered?: ((path: string, revision: string) => void) | undefined;
  /** Told of each file that could be kept nowhere, by the path it was to have in the unit. */
  lost?: ((file: { path: string; revision?: string | undefined; why: string }) => void) | undefined;
  /** The run's: once it says to stop, no file another change holds is waited for; what has begun is finished. */
  signal?: AbortSignal | undefined;
  /** How long a file another change holds is waited for, in milliseconds; longer than a lock left by a crash lasts, by default. */
  waitMs?: number | undefined;
  /** Told of each file changed, by its path in the unit, once it is; and its revision, of one written. */
  placed?: ((path: string, unit: EpisodeRef | null, revision?: string) => void) | undefined;
}

export { isStepId, newStepId } from "./step-id.mjs";

/** The library a folder of work is in, and the unit it is; null for one that is no unit. */
export declare function whereUnitIs(dir: string): { root: string; unit: EpisodeRef | null };

/** A file was not put in place, or not taken away. `code` is OUTPUT_ and the refusal's outcome; `failed` is a system's error, in `cause`. */
export declare class OutputRefused extends Error {
  readonly code: string;
  /** What refused it (FileRefusal of file-history.d.mts). */
  readonly refusal: { outcome: "no-unit" | "record" | "outside" | "not-a-file" | "unfinished" | "busy" | "stale" | "exists" | "too-large" | "overlap" | "root" | "not-empty" | "failed"; path: string };
  /** What of the step was made before it, by its path in the unit: placed, or taken away, and journaled. */
  readonly written: readonly string[];
  /** What became of each file that could not be put in place, for a call that asked `rescue`. */
  readonly rescued: readonly Rescued[];
}

export interface Output {
  /** Where, in the unit's folder (or absolute, inside it). */
  path: string;
  /** What it holds; or `temporary`, not both. */
  content?: Uint8Array | string;
  /** A file already on disk, moved into place. */
  temporary?: string;
  /** null: only where nothing is. */
  expected?: string | null;
  /** The person's record that the writer keeps for them (doors.mjs): a tool saving a reference picture. */
  own?: Guarded;
}

/** A file put in place: its path in the unit, its revision, and the id of what it replaced (null where nothing was). */
export interface PlacedOutput {
  key: string;
  revision: string;
  previous: { id: string } | null;
  size: number;
}

/** Put files in the unit at `dir`, each kept, placed and journaled, then take away those of `remove` that are there; one with `expected` only at that revision, asked under its lock, else refused (`stale`). One that holds the same already is left as it is, and not among those answered. With `rescue`, for what was paid or slow to make, what cannot be put in place is kept in the unit's `.cache/recovered/`, or the next place that can hold it, and the error says of each file where it is, or that it is not kept. Throws OutputRefused. */
export declare function placeOutputs(dir: string, files: readonly Output[], by?: ChangeBy, options?: { remove?: readonly (string | { path: string; expected?: string })[]; rescue?: boolean }): Promise<PlacedOutput[]>;

/** A content of a file of the unit kept, and not in place: the id it is kept under. */
export interface KeptOutput {
  path: string;
  revision: string;
  id: string;
}

/** Keep files made for the unit at `dir` among the kept versions of the files they are, and put none in place (ADR-0106): one of several results of a run. Throws OutputRefused, which says where what could not be kept is. */
export declare function keepOutputs(dir: string, files: readonly { path: string; content: Uint8Array | string }[], by?: ChangeBy): Promise<KeptOutput[]>;
/** Put files kept so in place, together or not at all. Throws OutputRefused. */
export declare function putKept(dir: string, kept: readonly KeptOutput[], by?: ChangeBy): Promise<void>;
/** Change files of the unit at `dir` together or not at all, as a step of the kind `what` (`changeTogether`, file-history.d.mts). Throws OutputRefused, with nothing changed. */
export declare function changeOutputs(dir: string, changes: readonly { path: string; put: { id: string } | { content: Uint8Array } | { as: string } | null; expected?: string | null }[], by: ChangeBy | undefined, what: "result" | "take"): Promise<void>;

/** Keep files that cannot be put in the unit at `dir` (recovered.mjs); what became of each, in their order. */
export declare function rescueOutputs(dir: string, files: readonly Output[], by?: ChangeBy): Promise<Rescued[]>;
/** That, in words: each file by its name. */
export declare function describeRescued(rescued: readonly Rescued[]): string;
/** Do `work` with `files` made already: when it fails before they are placed, they are kept, and the error says of each what became of it. */
export declare function orRescue<T>(dir: string, files: readonly Output[], by: ChangeBy | undefined, work: () => Promise<T>): Promise<T>;

/** Take a folder of the unit nothing else touches (`.making`, an engine's record), proven writable; `close` removes it. Throws EngineFolderRefused when `.making` is a link. */
export declare function openStaging(dir: string): Promise<{ staging: string; close: () => Promise<void> }>;
/** A folder of its own in an open one of the unit at `dir`. */
export declare function stagingIn(dir: string, staging: string): Promise<string>;

/** Do `work` with a folder of the unit nothing else touches (`.making`, an engine's record), removed after. Throws EngineFolderRefused when `.making` is a link. */
export declare function withStaging<T>(dir: string, work: (staging: string) => Promise<T>): Promise<T>;

/** Move a staged file into a cache of its unit, the folder `names` of it, over what is there: nothing is kept, and nothing said. Throws EngineFolderRefused when a link is on the way. */
export declare function cacheOutput(dir: string, temporary: string, ...names: string[]): Promise<string>;

/** Every file under `from`, as files to put under `to`. */
export declare function stagedFiles(from: string, to: string): Promise<{ path: string; temporary: string }[]>;
