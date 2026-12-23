// What an agent writes by itself in a turn, in the history (ADR-0090).
// Kept alongside turn-files.mjs so TypeScript consumers get the same contract.

import type { EpisodeRef } from "./journal.mjs";
import type { FileHistory } from "./file-history.mjs";
import type { HeldLocks, LibraryLockOptions } from "./file-locks.mjs";

export interface BaselineLimits {
  /** The largest file whose content is copied, in bytes. */
  fileBytes: number;
  /** The most all the copies hold together, in bytes; the smallest files are copied first. */
  totalBytes: number;
  /** How long copying may take, in milliseconds. */
  copyMs: number;
}
export declare const BASELINE_LIMITS: Readonly<BaselineLimits>;

/** The lease's length and the clocks: a test's to give. */
export type TurnClock = Pick<LibraryLockOptions, "ttlMs" | "now" | "monotonic">;

/** What a baseline took. */
export interface Baseline {
  id: string;
  files: number;
  copied: number;
  copiedBytes: number;
  ms: number;
  dir: string;
  /** Renewed until it is let go: while it is, no other gateway ends the turn. */
  lease: { letGo(): void };
}

/** Take a unit's baseline, as the turn `id` starts; null when the unit is not in the library. */
export declare function takeBaseline(root: string, unit: EpisodeRef, id: string, options?: { limits?: Partial<BaselineLimits>; clock?: TurnClock }): Promise<Baseline | null>;

/**
 * End a turn: say, and keep, what differs. `left`: changes that could not be said, for which the baseline stays.
 * Null when its baseline is not whole: the journal says that the turn is not recorded.
 */
export declare function reconcileTurn(root: string, unit: EpisodeRef, id: string, options?: {
  warn?: (message: string) => void;
  /** How long to wait for a file another process is changing. */
  waitMs?: number;
  /** What cannot be said is said not to be recorded, and the turn ends. */
  last?: boolean;
  /** Say what differs until now, and leave the turn open. */
  open?: boolean;
  /** When, by performance.now(), to leave the rest. */
  until?: () => number;
}): Promise<{ changed: number; left: number } | null>;

/** End a turn without a word: what it had to say has been said. */
export declare function closeTurn(root: string, unit: EpisodeRef, id: string): Promise<void>;

/** Say in the unit's journal that what the agent wrote in a turn, or a part of it, could not be recorded. */
export declare function sayUnrecorded(root: string, unit: EpisodeRef, id: string, scope: "turn" | "part", reason: string, warn?: (message: string) => void): Promise<boolean>;

/** The turns of a unit whose baseline is on disk, `mine` left out: a living gateway's, and those left by one that died. `seen` is kept by the caller from one look to the next. */
export declare function turnsLeft(root: string, unit: EpisodeRef, options?: { mine?: string | null; seen?: Map<string, unknown> } & TurnClock): Promise<{ living: string[]; dead: string[] }>;

/** Take over a dead gateway's turn; false when another has. */
export declare function takeOver(root: string, unit: EpisodeRef, id: string, clock?: TurnClock): Promise<boolean>;

/** For file-history.mjs: say what the agent did to files (or, with `tree`, in folders) whose lock is held, and answer what to call once they are changed. */
export declare function besideTurns(history: FileHistory, held: HeldLocks, files: readonly string[], options?: { tree?: boolean }): Promise<() => Promise<void>>;

/** Before a change made for a person that does not go through file-history.mjs, of files or folders by their whole paths. */
export declare function settleTurns(root: string, files: readonly string[], options?: { warn?: (message: string) => void; waitMs?: number }): Promise<void>;
/** After it, the files it wrote: they are as they are by that change, not by the agent. */
export declare function noteTurns(root: string, files: readonly string[], options?: { waitMs?: number }): Promise<void>;
