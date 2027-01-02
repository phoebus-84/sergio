/**
 * TypeScript bindings generated from series-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/series-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Name, EpisodeSummary, UnitRef, MadeName, CreatedFiles, ApproachInForce, ReviewRecord } from "./library-answers.js";
import type { Approach } from "./film.js";
import type { StyleNotApplied } from "./film-units.js";
import type { GatewayError } from "./gateway-error.js";
import type { Slug } from "./place.js";
import type { UnitKey } from "./agent-session.js";
import type { StageStatusReport } from "./production-answers.js";
import type { Cursor, Limit, UnitUnfinished, UnitLines, UnitAside, UnreadJournal, FilmJournalEntry } from "./journal-answers.js";

export interface EpisodeCreation {
  /** What the episode is called, trimmed; not blank. */
  title: string;
  /** The episode's name, its folder. Left out, it is made from the title (`slugFromTitle` in src/unit-title.mjs); a title that gives none (no Latin letter or digit) is refused `bad-slug`, and one is asked. */
  slug?: MadeName;
  /** What it is about. */
  description?: string;
  /** The words it is asked for with, as Markdown: written in its artifacts/episode-request.md. Blank writes none. */
  request?: string;
  /** The text of the episode's own pipeline.yaml (`pipeline: <name>`), when it is not to run its series'. One that names a pipeline that cannot be found for it is refused. */
  pipeline?: string;
  /** The episode's own parts of how it is made; what it does not say is its series'. One that does not hold is refused `bad-input` with `details.field` `approach` and `details.problems`. */
  approach?: Approach;
}

export interface EpisodeCreated {
  kind: "episode";
  channel: Name;
  series: Name;
  /** The episode as the listing of its series gives it: its name is `slug`. */
  episode: EpisodeSummary;
  createdFiles: CreatedFiles;
  /** There only when the episode reads a style and its pin does not say so yet: it is noted when its style is next read for it. */
  styleNotApplied?: StyleNotApplied;
}

export type EpisodeCreationRefusal = GatewayError & {
  error?: "BAD_REQUEST" | "bad-slug" | "bad-input" | "name-taken" | "outside-library" | "write-failed" | "made-unfinished" | "making-not-known" | "operator" | "ENGINE_RECORD" | "FILE_BUSY" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND";
  details?: {
    /** With `bad-slug` and `bad-input`: what of the request is refused. */
    field?: string;
    /** With `made-unfinished` and `making-not-known`: what `unit` is. */
    kind?: "episode";
    /** With `made-unfinished`: `unit` is in the library. */
    made?: true;
    /** With `name-taken`: an episode the listing shows, or `folder` for anything else at its place. */
    takenBy?: "episode" | "folder";
    level?: "channel" | "series";
    /** The name refused, or what is not there. */
    unit?: string;
    /** What is at the unit's own place, by its place in the library, and is not the unit asked for. What stayed of a unit that was taken back: files in it that somebody else wrote meanwhile, or that the disk would not give up, and the folders they are in, its own first; a file is taken away only while it is as the refused call wrote it. Or, with `name-taken`, the folder that somebody else put there meanwhile, of which nothing was changed. Never the folder the unit was to be in. It has the name asked for, and the message says what the library shows there now: what it shows as a unit may be somebody's work, so ask with another name; only what is no unit is to be moved away or removed. The request's key is `kept`. Absent when nothing is there. */
    left?: string[];
  };
};

export type EpisodeManifestHash = string | null;

export interface EpisodeManifestProblem {
  file: "episode.json" | "episode.yaml" | ".workspace/metadata.json" | "series.json";
  /** `missing`: the file is not there. `unreadable`: it holds no mapping that parses, is no regular file, is too long (8 MiB; 256 KiB for series.json), is not UTF-8, is a link that leads to nothing, or, a series.json, leads out of its series. `differs`: it calls or describes the episode otherwise than episode.json, by hand or by an older writer; the next change brings what it sets in step. `invalid`: its `approach` does not hold, where `path` says, and that part is read as not given. */
  code: "missing" | "unreadable" | "differs" | "invalid";
  message: string;
  /** With `invalid`: where in the file, as `$.approach.picture.mostly`. */
  path?: string;
}

export interface EpisodeManifestAnswer {
  unit: UnitRef;
  level: "episode";
  /** What it is called: episode.json's title, as the listing has it; null when it has none, and a client shows the slug. */
  title: string | null;
  /** What it is about: episode.json's; null when it says nothing. */
  description: string | null;
  /** episode.json whole, as its file holds it, unchecked (open). Null when it is missing or unreadable. */
  manifest: unknown | null;
  /** episode.yaml whole, as its file holds it, unchecked (open). Null when it is missing or unreadable. */
  identity: unknown | null;
  /** How the episode is meant to be made, part by part: its own part, else its series', with where it comes from (`episode` or `series`); null for a part neither gives. A part that does not hold is read as not given, and `problems` says so. Where a file could not be read, `approachUnread` says it: a null is then not known, not unsaid. */
  approach: ApproachInForce;
  approachUnread: ApproachUnread;
  /** Empty when every file of the record is there, is read, and says the same, and its series' approach can be read. */
  problems: EpisodeManifestProblem[];
  problemsLeft: ProblemsLeft;
  /** What a change sends back as `expectedHash`. */
  hash: EpisodeManifestHash;
}

export interface EpisodeManifestChange {
  /** What to change; what is not named stays. */
  set?: {
    /** Trimmed; not blank. */
    title?: string;
    /** Trimmed; empty for none. */
    description?: string;
    /** How the episode is meant to be made, for the most part (film.schema.json's Approach): merged part by part, and inside `picture` and `sound` field by field. What is given replaces what it names (`sources` given replaces the sources), null removes it, what is not named stays; `approach: null` removes it all. One that would not hold is refused 422 `bad-manifest` with the problem located, as a film's is, and nothing is written. A part taken back is the series' again. */
    approach?: unknown;
    /** The places the episode uses, by the ids its series sees them by (`GET {series}/places`, ADR-0133): all of them; null or empty for none. Kept as `places` of episode.json. A place that is not there may be named. */
    places?: Slug[] | null;
  };
  /** The `hash` of the record as it was read. In another state, the change is refused 409 `revision-conflict` with `details: { expectedHash, hash }` and nothing is written. */
  expectedHash?: EpisodeManifestHash;
}

export type EpisodeManifestRefusal = GatewayError & {
  error?: "bad-input" | "BAD_REQUEST" | "bad-manifest" | "revision-conflict" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND" | "EPISODE_NOT_FOUND" | "operator" | "ENGINE_RECORD" | "FILE_BUSY";
  details?: {
    expectedHash?: EpisodeManifestHash;
    hash?: EpisodeManifestHash;
    /** With an approach refused, where it does not hold; with `bad-input`, where the body is not one it takes. The first 5. */
    problems?: {
    /** Of an approach's: the rule broken. */
    code?: string;
    path: string;
    message: string;
  }[];
    problemsLeft?: ProblemsLeft;
  };
};

export type ApproachUnread = ("episode" | "series")[];

export type ProblemsLeft = number;

export type SeriesManifestHash = string | null;

export interface SeriesManifestProblem {
  file: "series.json";
  /** As an episode's (EpisodeManifestProblem). */
  code: "missing" | "unreadable" | "invalid";
  message: string;
  /** With `invalid`: where in the file. */
  path?: string;
}

export interface SeriesManifestAnswer {
  unit: {
    channel: Name;
    series: Name;
  };
  level: "series";
  /** What it is called, as the listing has it; null when it has none. */
  title: string | null;
  /** What it is about; null when it says nothing. */
  description: string | null;
  /** series.json whole, as its file holds it, unchecked (open). Null when it is missing or unreadable. */
  manifest: unknown | null;
  /** How the series is meant to be made, part by part, each from `series`; null for a part it does not give. */
  approach: ApproachInForce;
  approachUnread: ApproachUnread;
  problems: SeriesManifestProblem[];
  problemsLeft: ProblemsLeft;
  /** What a change sends back as `expectedHash`. */
  hash: SeriesManifestHash;
}

export interface SeriesManifestChange {
  set?: {
    /** How the series' episodes are meant to be made, for the most part (film.schema.json's Approach): merged part by part, and inside `picture` and `sound` field by field. What is given replaces what it names (`sources` given replaces the sources), null removes it, what is not named stays; `approach: null` removes it all. One that would not hold is refused 422 `bad-manifest` with the problem located, as a film's is, and nothing is written. */
    approach?: unknown;
  };
  /** The `hash` read. In another state, the change is refused 409 `revision-conflict` with `details: { expectedHash, hash }` and nothing is written. */
  expectedHash?: SeriesManifestHash;
}

export type SeriesManifestRefusal = GatewayError & {
  error?: "bad-input" | "bad-unit" | "BAD_REQUEST" | "bad-manifest" | "revision-conflict" | "FILE_BUSY" | "FORBIDDEN" | "operator" | "ENGINE_RECORD" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND";
  details?: {
    expectedHash?: SeriesManifestHash;
    hash?: SeriesManifestHash;
    /** With an approach refused, where it does not hold; with `bad-input`, where the body is not one it takes. The first 5. */
    problems?: {
    /** Of an approach's: the rule broken. */
    code?: string;
    path: string;
    message: string;
  }[];
    problemsLeft?: ProblemsLeft;
  };
};

export interface SheetApproval {
  unit: {
    channel: Name;
    /** Null at a channel. */
    series: Name | null;
  };
  level: "channel" | "series";
  /** What is in force here: `review`, a person reviews the sheet; `auto`, the agent's own reading counts. At a channel, for the series that say nothing of their own. */
  approval: "review" | "auto";
  /** The level whose settings.yaml says it; `default`, none does, and a person reviews. */
  from: "series" | "channel" | "default";
  /** That file, from the library's top; null for the default. */
  file: string | null;
  /** `unreadable`: a file is there that cannot be taken at its word, so a person reviews; `problem` says why. */
  state: "said" | "default" | "unreadable";
  problem: string | null;
  /** What this level's own file says; null for nothing, or for what cannot be taken at its word. */
  declared: "review" | "auto" | null;
  /** Whether the agent's credential may have `auto` in force here now. Always in a GET's answer. In a PUT's, and in `details.sheetApproval`, only to the agent and where `auto` is in force: a change does not read the episodes' journals to say it. */
  agent?: {
    /** Whether the agent's credential may have `auto` in force here now. A person may at any time, and what has a person review is the agent's to set at any time. */
    auto: boolean;
    /** Why not, in the words of the refusal: work is under way in an episode that this is said of, and a person reviews. Null when it may. */
    why: string | null;
  };
  /** The state this was read in, but for `agent`: what a change sends back as `expected`. */
  revision: string;
}

export interface SheetApprovalChange {
  /** What this level's settings.yaml says from now on; null takes it away, and the level above says it, or the default. */
  approval: "review" | "auto" | null;
  /** The `revision` read. In another state the change is refused 409 `revision-conflict`, with what is there now in `details.sheetApproval`, and nothing is written. */
  expected?: string;
}

export type SheetApprovalRefusal = GatewayError & {
  error?: "bad-input" | "BAD_REQUEST" | "FORBIDDEN" | "operator" | "ENGINE_RECORD" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND" | "revision-conflict" | "unreadable" | "value-in-use" | "FILE_BUSY";
  details?: {
    sheetApproval?: SheetApproval;
    problems?: {
    path: string;
    message: string;
  }[];
  };
};

export type WaitingKind = "review" | "attendance" | "holder" | "retry-limit" | "budget";

export type WaitingCursor = string;

export interface SeriesWaitingQuery {
  /** How many stages at most. 0 is refused. */
  limit?: number;
  /** What comes after this in the order of the answer: what `next` named. */
  after?: WaitingCursor;
}

export interface WaitingStage {
  unit: UnitKey;
  ref: UnitRef;
  kind: WaitingKind;
  /** What the episode's stages follow, as its status says. */
  source: "journal" | "files";
  /** Since when it waits, as the records say (ISO-8601): for a review, when the work under it was made; for a claim, when it was taken; for the others, when what let the stage begin was done, or its last attempt ended. Null when nothing recorded says. */
  since: string | null;
  /** The stage as the episode's status gives it to the caller: its name, state, outputs, claim, and `reviewOf` to decide with. */
  stage: StageStatusReport;
  /** The stage's last request for a review; null when there is none. */
  request: ReviewRecord | null;
  /** The rejection that stands on the work under review; null when none does. */
  rejection: ReviewRecord | null;
}

export interface SeriesWaiting {
  channel: Name;
  series: Name;
  /** By the episodes' names, each one's stages in its pipeline's order. */
  waiting: WaitingStage[];
  /** Ask `after` with it for what comes next; null when every episode was read. A page may be short, or empty, and still have a `next`: a call reads a bounded number of episodes. */
  next: WaitingCursor | null;
  /** How many episodes this call read the status of. */
  episodesRead: number;
  /** The episodes of this page whose stages could not be read, and why: what waits in them is not in `waiting`. */
  unread: UnreadJournal[];
}

export interface SeriesJournalQuery {
  limit?: Limit;
  /** The page of the events after this one in the answer's order, newest first: what `earlier` named (`<id>@<unit>#<offset>`), or an id (the events whose id is lower). */
  before?: Cursor;
  /** Only the events of this kind. */
  "type"?: string;
  /** Only the events of this step. With `type`, both hold. */
  correlationId?: string;
  /** True: only the lines of the series' own files, and none of its episodes'. */
  own?: boolean;
}

export interface ChannelJournalQuery {
  limit?: Limit;
  /** The page of the events after this one in the answer's order, newest first: what `earlier` named (`<id>@<unit>#<offset>`), or an id (the events whose id is lower). */
  before?: Cursor;
  /** Only the events of this kind. */
  "type"?: string;
  /** Only the events of this step. With `type`, both hold. */
  correlationId?: string;
  /** True: only the lines of the channel's own files, and none of its series' nor of their episodes'. */
  own?: boolean;
}

export interface SeriesJournal {
  channel: Name;
  series: Name;
  /** Each event with whose it is, an episode or the series itself (`<channel>/<series>/_`, `level` `series`), and what puts it back (`undo`), as a film's journal has them. */
  entries: FilmJournalEntry[];
  /** This page's oldest entry when there are older ones: ask `before` with it. Lines added since are newer, and move no page. Null when the page holds the oldest. */
  earlier: Cursor | null;
  /** The episodes, or the series itself, whose journal could not be read, and why: their events are in no page. */
  unread: UnreadJournal[];
  /** The episodes, or the series itself, whose journal holds lines that are not an event this version reads, and how many. */
  malformed: UnitLines[];
  /** The episodes with journals set aside, as a film's journal says its units'. */
  aside?: UnitAside[];
  /** The episodes, or the series itself, with steps a process was stopped in before they were made whole (ADR-0106), as a film's journal says its units'. */
  unfinished: UnitUnfinished[];
}

export interface ChannelJournal {
  channel: Name;
  /** Each event with whose it is, an episode, a series itself (`<channel>/<series>/_`, `level` `series`) or the channel itself (`<channel>/_/_`, `level` `channel`), and what puts it back (`undo`), as a film's journal has them. */
  entries: FilmJournalEntry[];
  /** This page's oldest entry when there are older ones: ask `before` with it. Lines added since are newer, and move no page. Null when the page holds the oldest. */
  earlier: Cursor | null;
  /** The episodes, the series, or the channel itself, whose journal could not be read, and why: their events are in no page. */
  unread: UnreadJournal[];
  /** The episodes, the series, or the channel itself, whose journal holds lines that are not an event this version reads, and how many. */
  malformed: UnitLines[];
  /** The episodes with journals set aside, as a film's journal says its units'. */
  aside?: UnitAside[];
  /** The episodes, the series, or the channel itself, with steps a process was stopped in before they were made whole (ADR-0106), as a film's journal says its units'. */
  unfinished: UnitUnfinished[];
}

export type SeriesRefusal = GatewayError & {
  error?: "BAD_REQUEST" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND";
};
