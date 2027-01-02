import type { People } from "./people.mjs";

/** The most bytes that are carried. */
export declare const MOST_CARRIED: number;

/** Why a journal is not set aside: `message` says what a person does about it. */
export declare class NotSetAside extends Error {
  readonly code: "JOURNAL_HAS_ROOM" | "JOURNAL_TOO_LONG" | "JOURNAL_TOO_MUCH_TO_CARRY" | "JOURNAL_NOT_A_FILE" | "JOURNAL_LINE_UNREADABLE" | "JOURNAL_CARRIED_DIFFERS" | "JOURNAL_STAGE_UNTOLD" | "UNIT_NOT_FOUND" | "TURN_UNDER_WAY" | "FILE_BUSY";
  readonly details: Record<string, unknown>;
}

export interface KeptJournal { file: string; bytes: number; lines: number }
export interface JournalSetAside {
  unit: string;
  dryRun: boolean;
  /** Whether it was the journal of two copies merged. */
  merged: boolean;
  /** Where the old one is kept, by its path from the unit's folder; what it would be called, of a dry run. */
  aside: KeptJournal;
  carried: {
    lines: number; bytes: number; spentBytes: number; runs: number;
    stages: { stageId: string; status: "pending" | "running" | "completed" | "failed"; take: number | null; decision: "requested" | "approved" | "rejected" | null; again?: true; stale?: true; attempts: number; claimOpen: boolean; takesLeft: number[] }[];
  };
  inGit: boolean;
  /** Of copies merged: what was spent, which is the same before and after; null where it cannot be read. */
  money?: { currency: string; spentMicros: number; reservedMicros: number; open: number } | null;
  /** How long the new one is, and may be: absent of a dry run. */
  journal?: { bytes: number; room: number };
}

/** Set aside the journal of the unit at `dir`; with `dryRun`, say what would be. Throws NotSetAside. Who may ask is the caller's to hold. */
export declare function setJournalAside(
  root: string, dir: string, ref: { channel: string; series: string; episode: string },
  options: {
    people: People; dryRun?: boolean; now?: () => Date;
    /** The stages that are built on what these make, by the unit's pipeline; null where it cannot be told, and every other is taken for one. */
    after?: (stageIds: string[]) => Promise<string[] | null>;
  },
): Promise<JournalSetAside>;

/** Why the events of a journal that took the place of one are not one journal's, as a sentence with the way on; null when they are. */
export declare function whyMerged(events: readonly { id: string; type: string; data?: object }[], now?: Date): string | null;

export interface JournalAsideThere { file: string; bytes: number | null; state: "kept" | "changed" | "gone" | "unnamed" }
/** The journals of a unit that were set aside, oldest first, by the first line of its journal and by its folder. */
export declare function journalsAside(unitDir: string, first: { type: string; data: object } | null | undefined): Promise<JournalAsideThere[]>;
