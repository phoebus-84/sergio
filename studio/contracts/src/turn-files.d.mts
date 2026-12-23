// What an agent writes by itself in a turn, in the history (ADR-0090).
// Kept alongside turn-files.mjs so TypeScript consumers get the same contract.

// Its types name none of file-history.d.mts, as unit-outputs.d.mts says why.

import type { EpisodeRef } from "./journal.mjs";
import type { WriteLedger } from "./write-ledger.mjs";
import type { HeldLocks, LibraryLockOptions } from "./file-locks.mjs";

export interface BaselineLimits {
  /** The largest file whose content is copied, in bytes. */
  fileBytes: number;
  /** The most all the copies hold together, in bytes; the files changed last are copied first. */
  totalBytes: number;
  /** How long the copying, by itself, may take, in milliseconds. */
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
  /** Texts with no copy, past a bound: their earlier content will not be kept. */
  uncopied: number;
  copiedBytes: number;
  ms: number;
  dir: string;
  /** Renewed until it is let go: while it is, no other gateway ends the turn. */
  lease: { letGo(): void };
}

/** Take a unit's baseline, as the turn `id` starts; null when the unit is not in the library. */
export declare function takeBaseline(root: string, unit: EpisodeRef, id: string, options?: { limits?: Partial<BaselineLimits>; clock?: TurnClock }): Promise<Baseline | null>;

/** What became of a turn: closed, all of it said; left, to be ended again; or still open, what could not be said put off. */
export interface TurnEnd {
  outcome: "closed" | "left" | "open";
  /** The files that differed. */
  changed: number;
  /** Those that could not be said. */
  left: number;
}

/** End a turn: say, and keep, what differs. It is closed only once each change is said, or a `turn-unrecorded` line says how many are not and which. */
export declare function reconcileTurn(root: string, unit: EpisodeRef, id: string, options?: {
  warn?: (message: string) => void;
  /** How long to go on while nothing of it can be said: files other processes are changing. */
  waitMs?: number;
  /** What cannot be said is told not to be recorded, and the turn is closed. */
  last?: boolean;
  /** Say what differs until now, and put off what cannot be: the turn stays open. */
  open?: boolean;
  /** What `takeOver` answered, of a turn whose gateway died. */
  dead?: TakenOver | null;
  /** When, by performance.now(), to stop. */
  until?: () => number;
  /** Told each time a part of the work is done. */
  progress?: () => void;
}): Promise<TurnEnd>;

/** Close a turn of which nothing can be told, saying so in the unit's journal; false when that cannot be written, and the turn stays marked. */
export declare function closeUnrecorded(root: string, unit: EpisodeRef, id: string, reason: string, warn?: (message: string) => void): Promise<boolean>;

/** Put a turn off as `reconcileTurn` left it, after its lease is let go: what its unit's files become from now on is another turn's. */
export declare function letBe(root: string, unit: EpisodeRef, id: string): Promise<void>;

/** The units of the library a turn is open on, whoever's. */
export declare function unitsWithTurns(root: string): Promise<EpisodeRef[]>;

/** The turns open on a unit, with a baseline or without, `mine` left out: a living gateway's, and those left by one that died. `seen` is kept by the caller from one look to the next. */
export declare function turnsLeft(root: string, unit: EpisodeRef, options?: { mine?: string | null; seen?: Map<string, unknown> } & TurnClock): Promise<{ living: string[]; dead: string[] }>;

export interface TakenOver { says: string | null }
/** Take over a dead gateway's turn; null when another has. */
export declare function takeOver(root: string, unit: EpisodeRef, id: string, clock?: TurnClock): Promise<TakenOver | null>;

/** For file-history.mjs: say what the agent did to files (or, with `tree`, in folders) whose lock is held, and answer what to call once they are changed. */
export declare function besideTurns(history: { root: string; warn?: ((message: string) => void) | undefined }, held: HeldLocks, files: readonly string[], options?: { tree?: boolean }): Promise<() => Promise<void>>;

/**
 * The ledger of one request made for a person: hand it to `withLedger`
 * (write-ledger.mjs) around the request's work. What its writers report is
 * theirs; nothing else is. `settled` resolves once it is all noted, or after `waitMs`.
 */
export declare function requestLedger(root: string, options?: { warn?: (message: string) => void; origin?: "human" | "agent" }): WriteLedger & { settled(waitMs: number): Promise<void> };

/** Run `work`, which writes files of the unit for a person and cannot report them: what is last changed as it ran is said to be of `unknown` origin. */
export declare function besideUnreported<T>(root: string, unit: EpisodeRef, id: string, work: () => Promise<T>): Promise<T>;

/** Remove the marks of turns whose unit is in the library no more. */
export declare function dropGone(root: string): Promise<void>;
