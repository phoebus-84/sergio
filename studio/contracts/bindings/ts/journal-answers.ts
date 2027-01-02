/**
 * TypeScript bindings generated from journal-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/journal-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { UnitKey } from "./agent-session.js";
import type { Origin, KeptJournal, JournalEvent } from "./journal-event.js";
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
  /** Of a journal of the unit that a person set aside (ADR-0142), by the name `UnitJournal.aside` has, and not of the one in use: its pages are read the same way, and nothing of it is put back from there. */
  aside?: AsideFile;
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
  /** For each of `events`, in its place: why a `cut-changed` entry has no `undo` (ADR-0112); null for every other entry, and for the entry of the cut's last step, whose `undo` takes it back. */
  cutStep: (CutStepStanding | null)[];
  /** This page's oldest event when the journal holds older ones (of `type`), as `<id>#<offset>`: ask `before` with it for the page before. Null when the page starts at the journal's start, and for a page with no event. */
  earlier: Cursor | null;
  /** How many lines of the whole journal are not an event this version reads (not JSON, or not held by journal-event.schema.json): left out of every page, and counted here. */
  malformed: number;
  /** The steps of the unit a process was stopped in before they were made whole (ADR-0106), oldest first, whatever the page: no line, or not every line, says them. Empty when there is none. */
  unfinished: UnfinishedStep[];
  /** With `correlationId`, and only then: the other journals of the film, or of the channel's episodes, that hold events of the step, and how many (a shot's run pays on its film's ledger; a film's render writes in each unit it goes through). Whatever `type` was asked. Empty when this journal has all of it there; a step can go on in another film or channel, or in a channel's or a series' own files, which this does not say. */
  elsewhere?: StepElsewhere[];
  /** The journals of the unit that a person set aside (ADR-0142), oldest first, whatever the page: what came before this one's first line is in them, and is asked with `aside`. Absent when there is none. In an answer to `aside`, all of them still. */
  aside?: JournalAside[];
}

export type AsideFile = string;

export interface JournalAside {
  file: AsideFile;
  /** How long it is; null when it is not there. */
  bytes: number | null;
  /** `kept`: it is there as it was set aside. `changed`: what is there has another length. `gone`: nothing is there, and what it alone said is lost. `unnamed`: it is there, and no journal in use says that it was set aside: what it says is not taken for the unit's. */
  state: "kept" | "changed" | "gone" | "unnamed";
}

export interface JournalAsideRequest {
  /** Say what would be, and change nothing. */
  dryRun?: boolean;
}

export interface JournalSetAside {
  unit: UnitKey;
  dryRun: boolean;
  /** Whether the journal was that of two copies of the channel, merged: the new one is one journal again, and `money` says what was spent. */
  merged: boolean;
  /** The old one, kept; of a dry run, what it would be called. */
  aside: KeptJournal;
  carried: {
    lines: number;
    bytes: number;
    /** Of those, what was spent and put aside: always carried whole. */
    spentBytes: number;
    /** Runs of a tool that began and have no end in the journal: carried whole. */
    runs: number;
    stages: ({
    stageId: string;
    /** How its last attempt stands. */
    status: "pending" | "running" | "completed" | "failed";
    /** The take it stands on, by its attempt's number. */
    take: number | null;
    /** What the review that governs it says. */
    decision: "requested" | "approved" | "rejected" | null;
    /** Its lines told no one story, as two copies at work on it at once leave them: it begins again, with nothing accepted. What was sent back stays sent back, and its tries since it was last done stay tries. */
    again?: true;
    /** It was done on what a stage that begins again had made: it reads stale from then on. */
    stale?: true;
    /** How many of its attempts were carried. */
    attempts: number;
    /** Whether one of them is at work still: it ends in the new journal. */
    claimOpen: boolean;
    /** The takes, by their attempts' numbers, that cannot be chosen once it is done: their files stay under `attempts/`. Choose first the one that is wanted. */
    takesLeft: number[];
  })[];
  };
  /** With `merged`: what the journal says was spent and put aside, every copy's counted once: the same before and after. Null where it cannot be read. */
  money?: {
    currency: string;
    spentMicros: number;
    reservedMicros: number;
    open: number;
  } | null;
  /** Whether the unit is in a folder of git. Another copy of the channel that goes on with the old journal and is then merged leaves one that nobody reads until a person mends it: take in what the others did before, and send this at once after. */
  inGit: boolean;
  /** How long the new one is, and the length at which work stops. Absent of a dry run. */
  journal?: {
    bytes: number;
    room: number;
  };
}

export type JournalLevel = "episode" | "film" | "scene" | "shot" | "channel" | "series";

export interface NoLongerKept {
  /** The id it was kept under: the entry's `previous`. */
  id: string;
  /** When a person freed its space (a `space-freed` line says the run); null when nothing says when it went: it was removed by hand. */
  droppedAt: string | null;
}

export interface UnfinishedStep {
  /** The `correlationId` its lines have, or will have; of one that is `unreadable`, the name of its record. */
  step: string;
  /** `choice`: a result being put in place; `undo`: a step being undone; `result`: the first of several results being put in place by the run that made them; `take`: a take being registered; `unreadable`: what it wrote down does not hold, so that nothing of it is known but its name. */
  what: "choice" | "undo" | "result" | "take" | "unreadable";
  /** Who asked for it; null when it is `unreadable`. */
  by: Origin | null;
  /** When it began to change files; null when it is `unreadable`. */
  at: string | null;
  /** Each file of the step; none when it is `unreadable`. */
  files: ({
    path: string;
    /** `done`: it is as the step was to leave it; `owed`: it is as it was before the step; `lost`: as `owed`, and what it was to hold is no longer kept, or is damaged; `changed`: it is neither, something else changed it since. */
    state: "done" | "owed" | "lost" | "changed";
  })[];
  /** What a person is told of it: that it was stopped, which files are as it was to leave them and which are not, and what comes next. When it can be finished no more: that every file stands as it is, which one was changed since or cannot be made any more, and that the step is dropped when a person says so (`drop`), or by the next result chosen, or step undone, over one of its files. */
  message: string;
  /** What a person's client asks to finish it, whole. Null when it can be finished no more: a file of it is `lost` or `changed`, or it is `unreadable`. */
  finish: StepRequest | null;
  /** What a person's client asks to drop it, changing no file, when it can be finished no more; null while it can. */
  drop: StepRequest | null;
}

export interface StepRequest {
  method: "POST";
  path: string;
  body: {
    step: string;
  };
}

export interface StepElsewhere {
  unit: UnitKey;
  level: JournalLevel;
  /** How many; null when that journal cannot be read, and may hold some. */
  events: number | null;
}

export interface UnitUnfinished {
  unit: UnitKey;
  steps: UnfinishedStep[];
}

export interface UnitLines {
  unit: UnitKey;
  lines: number;
}

export interface UnitAside {
  unit: UnitKey;
  journals: JournalAside[];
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

export interface UndoCutStep {
  kind: "cut-undo";
  method: "POST";
  /** The unit's own: a film's, or an episode's (ADR-0116). */
  path: string;
  body: {
    /** The cut's revision when the page was read. */
    expectedRevision: number;
  };
}

export interface CutStepStanding {
  /** `earlier`: a later step is to be taken back first (`last` says which); `taken-back`: the step was taken back already, and the cut's redo does it again; `not-a-step`: the entry is itself an undo or a redo, which moves along the steps and is none; `not-kept`: the cut before it is no longer kept (the last 200 steps are), or it was the unit's first cut, with nothing before it; `changed-outside`: the cut was changed outside the studio's tools since, and that change is what an undo would take back; `held`: the cut is held for a change against a person's lock, and no step is taken until a person keeps it; `persons`: it is the cut's last step, and not the agent's to take back, whose credential asked: a person's, or one not known to be the agent's alone. */
  reason: "earlier" | "taken-back" | "not-a-step" | "not-kept" | "changed-outside" | "held" | "persons";
  /** Of a step `taken-back`: who took it back. One of the agent's that a person took back is a person's to do again. */
  takenBackBy?: "person" | "agent";
  /** The revision the cut's last step gave it, the one an undo takes back now; null when there is none. */
  last: number | null;
}

export type Undo = RestoreFile | SelectTake | DeleteFile | UndoCutStep;

export interface FilmJournalEntry {
  unit: UnitKey;
  level: JournalLevel;
  event: JournalEvent;
  /** What puts back what this entry changed. A step is every entry whose event has one `correlationId`, and is undone as one by asking the `undo` of each, newest first, all under one new `X-Correlation-Id`: the entries that makes are one step too, undone the same way (redo). Each is guarded by itself and they are not atomic: one refused (409) leaves the others as they are, and a step can go on in the page before (`earlier`). Null when the engine keeps nothing to put back: a step of a cut that is not its last (`cutStep` says why), a manifest, a stage's run, a file made, moved or not kept, one no longer kept (`noLongerKept`), space freed. */
  undo: Undo | null;
  /** The earlier content the undo would have put back, when that is no longer kept (ADR-0094): `undo` is null then. Null for every other entry. */
  noLongerKept: NoLongerKept | null;
  /** Why a `cut-changed` entry has no `undo` (ADR-0112); null for every other entry, and for the entry of the cut's last step. */
  cutStep: CutStepStanding | null;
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
  /** The units with journals set aside, whatever the page, whose events are not in this list: each is read at its unit's own journal, with `aside`. Absent when there is none. */
  aside?: UnitAside[];
  /** The units with steps a process was stopped in before they were made whole (ADR-0106), as each unit's own journal says them, whatever the page. Empty when there is none. */
  unfinished: UnitUnfinished[];
}

export type JournalErrorCode = "BAD_REQUEST" | "UNIT_NOT_FOUND" | "JOURNAL_UNREADABLE" | "OPERATOR_REQUIRED" | "JOURNAL_HAS_ROOM" | "JOURNAL_TOO_LONG" | "JOURNAL_TOO_MUCH_TO_CARRY" | "JOURNAL_NOT_A_FILE" | "JOURNAL_LINE_UNREADABLE" | "JOURNAL_CARRIED_DIFFERS" | "JOURNAL_STAGE_UNTOLD" | "TURN_UNDER_WAY" | "FILE_BUSY";

export type JournalRefusal = GatewayError & {
  error?: JournalErrorCode;
};
