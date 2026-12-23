// What an agent writes by itself in a turn, in the history (ADR-0090).
// Kept alongside turn-files.mjs so TypeScript consumers get the same contract.

import type { EpisodeRef } from "./journal.mjs";
import type { FileHistory } from "./file-history.mjs";

/** Where a unit's open turns are kept, in the unit's folder. */
export declare const TURNS_DIR: string;

export interface BaselineLimits {
  /** The largest file whose content is copied, in bytes. */
  fileBytes: number;
  /** The most all the copies hold together, in bytes; the smallest files are copied first. */
  totalBytes: number;
  /** How long copying may take, in milliseconds. */
  copyMs: number;
}
export declare const BASELINE_LIMITS: Readonly<BaselineLimits>;

/** What a baseline took. */
export interface Baseline {
  id: string;
  files: number;
  copied: number;
  copiedBytes: number;
  ms: number;
  dir: string;
}

/** Take a unit's baseline, as the turn `id` starts; null when the unit is not in the library. */
export declare function takeBaseline(root: string, unit: EpisodeRef, id: string, limits?: Partial<BaselineLimits>): Promise<Baseline | null>;

/** End a turn: say, and keep, what differs. `left`: changes that could not be said, for which the baseline stays. Null when there is no such turn. */
export declare function reconcileTurn(root: string, unit: EpisodeRef, id: string, options?: {
  warn?: (message: string) => void;
  /** How long to wait for a file another process is changing. */
  waitMs?: number;
}): Promise<{ changed: number; left: number } | null>;

/** The ids of the turns of a unit whose baseline is on disk. */
export declare function openTurns(root: string, unit: EpisodeRef): Promise<string[]>;

/** For file-history.mjs: say what the agent did to files whose lock is held, and answer what to call once they are changed. */
export declare function besideTurns(history: FileHistory, held: { check(): Promise<void> }, files: readonly string[]): Promise<(revision?: string) => Promise<void>>;

/** Before a change made for a person that does not go through file-history.mjs, of files or folders by their whole paths. */
export declare function settleTurns(root: string, files: readonly string[], options?: { warn?: (message: string) => void; waitMs?: number }): Promise<void>;
/** After it: they are as they are by that change, not by the agent. */
export declare function noteTurns(root: string, files: readonly string[], options?: { waitMs?: number }): Promise<void>;
