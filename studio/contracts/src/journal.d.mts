// Type declarations for the episode journal contract.
// Kept alongside journal.mjs so TypeScript consumers get the same contract the
// runtime and gateway rely on at runtime.

export type JournalActor = "pi" | "gateway" | "runtime" | "human" | "system";

export type JournalEventType =
  | "stage-leased"
  | "stage-started"
  | "stage-completed"
  | "stage-failed"
  | "stage-released"
  | "stage-retry-granted"
  | "attempt-recorded"
  | "approval-granted"
  | "approval-requested"
  | "approval-rejected"
  | "artifact-written"
  | "staleness-marked"
  | "take-selected"
  | "spend-reserved"
  | "spend-settled"
  | "spend-released"
  | "spend-carried"
  | "deliverable-current-changed"
  | "cut-changed"
  | "file-changed"
  | "manifest-changed"
  | "unit-created"
  | "tool-run"
  | "tool-run-started"
  | "result-chosen"
  | "step-undone"
  | "step-dropped"
  | "step-finished"
  | "turn-unrecorded"
  | "pairing-made"
  | "journal-set-aside";

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

export interface JournalEvent {
  apiVersion: "studio.video/v1alpha1";
  kind: "JournalEvent";
  /** `evt_` followed by a 26-character Crockford base32 ULID. */
  id: string;
  episodeRef: EpisodeRef;
  at: string;
  actor: JournalActor;
  type: JournalEventType;
  data: Record<string, unknown>;
  /** Shared by the events of one step (ADR-0084). */
  correlationId?: string;
}

export interface JournalEventInput {
  type: JournalEventType;
  actor: JournalActor;
  episode: EpisodeRef;
  stageId?: string;
  data?: Record<string, unknown>;
  /** Shared by the events of one step (ADR-0084). */
  correlationId?: string;
  /** Defaults to now. Supply only to record an event that already happened. */
  at?: string;
}

export declare const JOURNAL_ACTORS: readonly JournalActor[];
export declare const JOURNAL_EVENTS: readonly JournalEventType[];
export declare const JOURNAL_RELATIVE_PATH: string;

export declare function ulid(now?: number): string;

export declare function buildJournalEvent(input: JournalEventInput): JournalEvent;

/** The longest line of a journal. */
export declare const MOST_LINE: number;
/** The longest text that whoever asks gives for a line: a reason, an error, a note. */
export declare const MOST_TEXT: number;
/** What is kept free at the end of a journal for the lines that close a reservation, and for a person's decisions. */
export declare const JOURNAL_ROOM: number;
/** How long a journal is at the most, for whatever is counted. */
export declare const JOURNAL_COUNTED: number;
/** Why a line was not added. */
export type JournalNotAdded = "full" | "busy" | "failed";
/** What is said of a line that waited for the unit's ledger, and did not have it. */
export declare const LEDGER_BUSY: string;
/** Why a text given for a line is not taken, naming its field; null when it is. */
export declare function textTooLong(field: string, text: unknown): string | null;
/** Why a journal took no line: it has no room for it. */
export declare const JOURNAL_FULL: string;
export declare const SET_ASIDE: "journal-set-aside";
/** Whether `name` is one that a journal set aside is given. */
export declare const isAsideName: (name: string) => boolean;
/** How much of its room a unit's journal has taken, once that is past three quarters; null before. */
export declare function journalRoom(dir: string): Promise<{ bytes: number; room: number; state: "near" | "full" } | null>;
/** Why the journal of the unit at `dir` takes no more lines but those that close a reservation and a person's decisions, or null. */
export declare function journalFull(dir: string): Promise<string | null>;

/**
 * Returns the event that was written, or null when the filesystem refused it.
 *
 * Throws when `input` is malformed — that is a caller bug, not a failed write.
 */
export declare function appendJournalEvent(
  episodeDir: string,
  input: JournalEventInput,
  /** Whether a journal near its end takes the line. */
  options?: { takes?: (asked: { event: JournalEvent; after: number; open: () => number }) => boolean; /** Why it is null: the journal is full, another holds the ledger for a moment, or the write failed. */ told?: (why: JournalNotAdded) => void },
): Promise<JournalEvent | null>;

export declare function parseJournal(
  contents: string,
  options?: { type?: JournalEventType; limit?: number; strict?: boolean },
): JournalEvent[];
