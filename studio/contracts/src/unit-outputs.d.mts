// What a tool makes, put in its unit as history keeps it (ADR-0088).
// Kept alongside unit-outputs.mjs so TypeScript consumers get the same contract.

// Its types name none of file-history.d.mts: @studio/film and @studio/episode
// are compiled with NodeNext, which does not resolve what those import.

import type { EpisodeRef, JournalActor } from "./journal.mjs";

/** Who asked for a change, and the step it is part of: what a tool reads from its run and hands to whatever writes for it. */
export interface ChangeBy {
  /** Whose request it is: the agent's by default. */
  origin?: "human" | "agent" | undefined;
  /** Who writes the lines when a person did not ask: `pi` by default. */
  writer?: JournalActor | undefined;
  /** The step: a new one by default. */
  correlationId?: string | undefined;
  /** Told of a line that could not be written: the console by default. */
  warn?: ((message: string) => void) | undefined;
}

export declare function newStepId(): string;

/** The library a folder of work is in, and the unit it is; null for one that is no unit. */
export declare function whereUnitIs(dir: string): { root: string; unit: EpisodeRef | null };

/** A file was not put in place. `code` is OUTPUT_ and the refusal's outcome. */
export declare class OutputRefused extends Error {
  readonly code: string;
  /** What refused it (FileRefusal of file-history.d.mts). */
  readonly refusal: { outcome: "no-unit" | "record" | "outside" | "not-a-file" | "busy" | "stale" | "exists" | "too-large"; path: string };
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
}

/** A file put in place: its path in the unit, its revision, and the id of what it replaced (null where nothing was). */
export interface PlacedOutput {
  key: string;
  revision: string;
  previous: { id: string } | null;
  size: number;
}

/** Put files in the unit at `dir`, each kept, placed and journaled, then take away those of `remove` that are there. One that holds the same already is left as it is, and not among those answered. Throws OutputRefused. */
export declare function placeOutputs(dir: string, files: readonly Output[], by?: ChangeBy, options?: { remove?: readonly string[] }): Promise<PlacedOutput[]>;

/** Do `work` with a hidden folder on the unit's file system, removed after. */
export declare function withStaging<T>(dir: string, work: (staging: string) => Promise<T>): Promise<T>;

/** Every file under `from`, as files to put under `to`. */
export declare function stagedFiles(from: string, to: string): Promise<{ path: string; temporary: string }[]>;
