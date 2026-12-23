/**
 * TypeScript bindings generated from journal-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/journal-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { UnitKey, UnitLevel } from "./agent-session.js";
import type { JournalEvent } from "./journal-event.js";
import type { GatewayError } from "./gateway-error.js";

export type EventId = string;

export type Cursor = string;

export type Limit = number;

export interface JournalQuery {
  limit?: Limit;
  /** The page that ends just before this event of the unit's journal: what `earlier` named (`<id>#<offset>`), or an id (its last line). An event the journal does not hold is refused. */
  before?: Cursor;
  /** Only the events of this kind; a kind the journal does not hold matches none. */
  "type"?: string;
  /** Only the events of this step: those whose `correlationId` it is (a `tool-run` line older than ADR-0088 has it in its data). A step the journal does not hold matches none. With `type`, both hold. */
  correlationId?: string;
}

export interface FilmJournalQuery {
  limit?: Limit;
  /** The page of the events after this one in the film's order, newest first (by id, then unit, then line): what `earlier` named (`<id>@<unit>#<offset>`), or an id (the events whose id is lower). */
  before?: Cursor;
  /** Only the events of this step: those whose `correlationId` it is (a `tool-run` line older than ADR-0088 has it in its data). A step the journal does not hold matches none. A run that went through several units of the film has its events in each. */
  correlationId?: string;
}

export interface UnitJournal {
  unit: UnitKey;
  /** The `limit` events (of `type`, when asked) just before `before`, or the last ones, oldest first. */
  events: JournalEvent[];
  /** For each of `events`, in its place, what puts back what it changed, as a film's journal says it for each entry (`FilmJournalEntry`), or null; as many as there are events (ADR-0084). */
  undo: (Undo | null)[];
  /** For each of `events`, in its place: the earlier content its undo would have put back, when that is no longer kept (ADR-0094), and `undo` is then null; null for every other. */
  noLongerKept: (NoLongerKept | null)[];
  /** This page's oldest event when the journal holds older ones (of `type`), as `<id>#<offset>`: ask `before` with it for the page before. Null when the page starts at the journal's start, and for a page with no event. */
  earlier: Cursor | null;
  /** How many lines of the whole journal are not an event this version reads (not JSON, or not held by journal-event.schema.json): left out of every page, and counted here. */
  malformed: number;
  /** With `correlationId`, and only then: the other journals of the film, or of the channel, that hold events of the step, and how many (a shot's run pays on its film's ledger; a film's render writes in each unit it goes through). Whatever `type` was asked. Empty when this journal has all of it there; a step can go on in another film or channel, which this does not say. */
  elsewhere?: StepElsewhere[];
}

export interface NoLongerKept {
  /** The id it was kept under: the entry's `previous`. */
  id: string;
  /** When a person freed its space (a `space-freed` line says the run); null when nothing says when it went: it was removed by hand. */
  droppedAt: string | null;
}

export interface StepElsewhere {
  unit: UnitKey;
  level: UnitLevel;
  /** How many; null when that journal cannot be read, and may hold some. */
  events: number | null;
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
    expectedRevision: string | null;
  };
}

export interface DeleteFile {
  kind: "delete";
  method: "DELETE";
  path: string;
  body: null;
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

export type Undo = RestoreFile | SelectTake | DeleteFile;

export interface FilmJournalEntry {
  unit: UnitKey;
  level: UnitLevel;
  event: JournalEvent;
  /** What puts back what this entry changed. A step is every entry whose event has one `correlationId`, and is undone as one by asking the `undo` of each, newest first, all under one new `X-Correlation-Id`: the entries that makes are one step too, undone the same way (redo). Each is guarded by itself and they are not atomic: one refused (409) leaves the others as they are, and a step can go on in the page before (`earlier`). Null when the engine keeps nothing to put back: a cut (the one before is overwritten), a manifest, a stage's run, a file made, moved or not kept, one no longer kept (`noLongerKept`), space freed. */
  undo: Undo | null;
  /** The earlier content the undo would have put back, when that is no longer kept (ADR-0094): `undo` is null then. Null for every other entry. */
  noLongerKept: NoLongerKept | null;
}

export interface FilmJournal {
  film: string;
  entries: FilmJournalEntry[];
  /** This page's oldest entry when there are older ones, as `<id>@<unit>#<offset>`: ask `before` with it. Null when the page holds the oldest. */
  earlier: Cursor | null;
  /** The units whose journal could not be read, and why: their events are in no page. */
  unread: UnreadJournal[];
  /** The units whose journal holds lines that are not an event this version reads, and how many. */
  malformed: UnitLines[];
}

export type JournalErrorCode = "BAD_REQUEST" | "UNIT_NOT_FOUND" | "JOURNAL_UNREADABLE";

export type JournalRefusal = GatewayError & {
  error?: JournalErrorCode;
};
