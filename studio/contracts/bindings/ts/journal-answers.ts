/**
 * TypeScript bindings generated from journal-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/journal-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { UnitKey, UnitLevel } from "./agent-session";
import type { JournalEvent } from "./journal-event";

export type EventId = string;

export type Limit = number;

export interface JournalQuery {
  limit?: Limit;
  /** The page that ends just before this event of the unit's journal: what `earlier` named. An id the journal does not hold is refused. */
  before?: EventId;
  /** Only the events of this kind; a kind the journal does not hold matches none. */
  "type"?: string;
}

export interface FilmJournalQuery {
  limit?: Limit;
  /** The page of the events whose id is lower than this one, newest first: what `earlier` named. */
  before?: EventId;
}

export interface UnitJournal {
  unit: UnitKey;
  /** The `limit` events (of `type`, when asked) just before `before`, or the last ones, oldest first. */
  events: JournalEvent[];
  /** The id of this page's oldest event when the journal holds older ones (of `type`): ask `before` with it for the page before. Null when the page starts at the journal's start, and for a page with no event. */
  earlier: EventId | null;
  /** How many lines of the whole journal are not an event this version reads (not JSON, or not held by journal-event.schema.json): left out of every page, and counted here. */
  malformed: number;
}

export interface UnitLines {
  unit: UnitKey;
  lines: number;
}

export interface UnreadJournal {
  unit: UnitKey;
  /** Why, with no path of the machine in it. */
  reason: string;
}

export interface RestoreFile {
  kind: "restore";
  method: "POST";
  path: string;
  body: {
    path: string;
    id: string;
    expectedRevision?: string;
  };
}

export interface SelectTake {
  kind: "select";
  method: "POST";
  path: string;
  body: {
    attempt: number;
    expected: number;
  };
}

export type Undo = RestoreFile | SelectTake;

export interface FilmJournalEntry {
  unit: UnitKey;
  level: UnitLevel;
  event: JournalEvent;
  /** Null when the engine keeps nothing to put back: a cut (the one before is overwritten), a manifest, a stage's run, a file made, moved or not kept. */
  undo: Undo | null;
}

export interface FilmJournal {
  film: string;
  entries: FilmJournalEntry[];
  /** The id of this page's oldest entry when there are older ones: ask `before` with it. Null when the page holds the oldest. */
  earlier: EventId | null;
  /** The units whose journal could not be read, and why: their events are in no page. */
  unread: UnreadJournal[];
  /** The units whose journal holds lines that are not an event this version reads, and how many. */
  malformed: UnitLines[];
}

export type JournalErrorCode = "BAD_REQUEST" | "UNIT_NOT_FOUND" | "JOURNAL_UNREADABLE";

export interface JournalRefusal {
  error: JournalErrorCode;
  message: string;
  correlationId: string;
  /** What was wrong: a query's problems, each with its path. */
  details?: Record<string, unknown>;
}
