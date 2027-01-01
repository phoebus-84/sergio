import type { JournalEvent } from "./journal.d.mts";
import type { People } from "./people.mjs";

/** The most bytes that are carried. */
export declare const MOST_CARRIED: number;
export declare const MERGED: string;

/** Why a journal is not set aside: `message` says what a person does about it. */
export declare class NotSetAside extends Error {
  readonly code: "JOURNAL_HAS_ROOM" | "JOURNAL_TOO_LONG" | "JOURNAL_TOO_MUCH_TO_CARRY" | "JOURNAL_NOT_A_FILE" | "JOURNAL_LINE_UNREADABLE" | "JOURNAL_MERGED" | "TURN_UNDER_WAY" | "FILE_BUSY";
  readonly details: Record<string, unknown>;
}

export interface KeptJournal { file: string; bytes: number; lines: number }
export interface JournalSetAside {
  unit: string;
  dryRun: boolean;
  /** Where the old one is kept, by its path from the unit's folder; what it would be called, of a dry run. */
  aside: KeptJournal;
  carried: {
    lines: number; bytes: number; spentBytes: number; runs: number;
    stages: { stageId: string; attempts: number; claimOpen: boolean; takesLeft: number[] }[];
  };
  inGit: boolean;
  /** How long the new one is, and may be: absent of a dry run. */
  journal?: { bytes: number; room: number };
}

/** Set aside the journal of the unit at `dir`; with `dryRun`, say what would be. Throws NotSetAside. Who may ask is the caller's to hold. */
export declare function setJournalAside(
  root: string, dir: string, ref: { channel: string; series: string; episode: string },
  options: { people: People; dryRun?: boolean; now?: () => Date },
): Promise<JournalSetAside>;

/** What is wrong with a journal that took the place of one set aside, by its events; null when nothing is. */
export declare function mergedIn(events: readonly JournalEvent[]): { merged: boolean; late: string[] } | null;
/** The same of the unit at `dir`, as a sentence. */
export declare function whyMerged(dir: string, events: readonly JournalEvent[]): Promise<string | null>;

export interface JournalAsideThere { file: string; bytes: number | null; state: "kept" | "changed" | "gone" | "unnamed" }
/** The journals of a unit that were set aside, oldest first, by the first line of its journal and by its folder. */
export declare function journalsAside(unitDir: string, first: { type: string; data: object } | null | undefined): Promise<JournalAsideThere[]>;
