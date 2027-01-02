/**
 * TypeScript bindings generated from journal-event.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/journal-event.schema.json
 * Auto-generated — do not edit directly.
 */

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

export type Actor = "pi" | "gateway" | "runtime" | "human" | "system";

export type EventType = "stage-leased" | "stage-started" | "stage-completed" | "stage-failed" | "stage-released" | "stage-retry-granted" | "attempt-recorded" | "approval-granted" | "approval-requested" | "approval-rejected" | "comment-added" | "artifact-written" | "staleness-marked" | "take-selected" | "spend-reserved" | "spend-settled" | "spend-released" | "spend-carried" | "supersession-recorded" | "deliverable-current-changed" | "cut-changed" | "file-changed" | "manifest-changed" | "unit-created" | "tool-run" | "tool-run-started" | "result-chosen" | "step-undone" | "step-dropped" | "step-finished" | "turn-unrecorded" | "space-freed" | "pairing-made" | "journal-set-aside" | "episode.created" | "episode.status_changed" | "stage.started" | "stage.completed" | "stage.failed" | "artifact.created" | "artifact.updated" | "budget.updated" | "review.created" | "review.resolved" | "settings.changed" | "snapshot.created";

export type EventData = Record<string, unknown>;

export type Origin = "human" | "agent";

export type ChangedBy = "human" | "agent" | "unknown";

export interface CutChangedData {
  /** An edit of the cut, an assembly from what is under the unit, a person keeping the cut as it is on disk (`accept`: the gateway wrote no cut, only the cut's record), or a step of the cut's history taken back (`undo`) or done again (`redo`), written as a new revision (ADR-0112). */
  change: "edit" | "assemble" | "accept" | "undo" | "redo";
  /** The cut's revision once written; for `accept`, the revision of the cut kept. */
  revision: number;
  /** The revision it had before; 0 when there was no cut, or one with no revision a cut can have. For `accept`, the revision the studio had last stored. */
  previousRevision: number;
  /** How many clips the written cut holds, on all its tracks. */
  clips: number;
  /** How many tracks it holds. */
  tracks: number;
  /** Only on `accept`: what a person had locked that the kept change went against, a phrase each; empty when it touched nothing locked. */
  touched?: string[];
  /** Only on `undo` and `redo` (ADR-0112): the step taken back or done again, by the revision it gave the cut when it was made and who made it (film-cut.schema.json's CutHistoryEntry). */
  step?: {
    revision: number;
    by: "person" | "agent" | "assemble" | "outside" | "unknown";
  };
  origin: Origin;
}

export interface FileChangedData {
  /** `kept` (ADR-0106): a content a run made for the file, one of several results, was put among its kept versions and not in place: no file changed, and `revision` is the content's. Or what somebody had changed of a take's file, kept before its stage is performed again: `previous` is then the id it is kept under. */
  change: "created" | "written" | "uploaded" | "moved" | "deleted" | "restored" | "kept";
  /** The file or folder changed; for a move, where it was. */
  path: string;
  kind: "file" | "directory";
  /** Where it was moved to; only on `moved`. */
  to?: string;
  /** The file's revision once written, created, uploaded or restored (the first 16 hex digits of its bytes' SHA-256); absent for a move, a delete and a folder, and for an upload before ADR-0084. */
  revision?: string;
  /** The id of the earlier content the gateway kept in the unit's `.revisions/`, which `POST {level}/revisions/restore` takes; null when none was kept: a new file, a folder, a move, a link; before ADR-0084, an upload and a content over 8 MiB too; and one that was there and could not be kept, which `notKept` says. */
  previous: string | null;
  /** Present, and true, when a file was there before and its earlier content was not kept (ADR-0090): the agent replaced or deleted it by itself, not through a tool, and it was no small text the engine had a copy of (a picture, a sound, a clip). On `written` and `deleted`, where `previous` is then null; nothing puts it back. */
  notKept?: true;
  /** Present, and true, when the file is there and its `revision` is not given because its bytes were not read (ADR-0090): a picture, a sound or a clip the agent made or replaced by itself. */
  revisionUnknown?: true;
  /** Present, and true, when nothing was at the path before (ADR-0084): on `written`, `uploaded` and `restored`, where `previous` is then null. A `created` file or folder is always from nothing, and says so by its kind. Absent from an older line, whose null `previous` does not tell a new file from one that was not kept. */
  fromNothing?: true;
  /** The id of the kept content put back; only on `restored`. */
  restored?: string;
  /** Present on the record of something that was copied whole from the level above, with the files it names (ADR-0134): a series' own copy of a character. Where it was, by the channel or the film and the path in its folder, and the revision it was copied at. */
  copiedFrom?: {
    channel: string;
    path: string;
    revision: string;
  };
  origin: ChangedBy;
}

export interface UnitCreatedData {
  kind: "episode";
  /** What it was called when it was made. */
  title: string;
  origin: Origin;
}

export interface ManifestChangedData {
  document: "manifest" | "control";
  /** The top-level keys whose value changed, was added or was removed, in name order. */
  keys: string[];
  origin: Origin;
}

export interface TurnUnrecordedData {
  /** `turn`: nothing is known of what changed in it beyond the lines it has already; `part`: some of its changes are not recorded; `touched`: files that were not read have a newer time and are otherwise as they were, and may or may not have changed. */
  scope: "turn" | "part" | "touched";
  /** What was not recorded and why, in sentences a person reads. */
  reason: string;
  /** How many files it is about, when they are known. */
  count?: number;
  /** The first of them, by path from the unit's folder: 20 at most. */
  paths?: string[];
  /** The file of the unit that has them all, by its path from the unit's folder (`journal/turns/<turn>.json`); absent when it could not be written. */
  list?: string;
  origin: Origin;
}

export interface FreedFiles {
  files: number;
  bytes: number;
}

export interface SpaceFreedData {
  /** Only a person frees space. */
  origin: "human";
  /** The run's id, which the record of each version it dropped has too. */
  run: string;
  /** Which kept versions went: those replaced more than `olderThanDays` days before, but never the last `keepLast` of a file. Absent when none were asked to go. */
  rule?: {
    olderThanDays: number;
    keepLast: number;
  };
  /** How many versions went, of how many files, and their bytes. */
  keptVersions?: {
    count: number;
    files: number;
    bytes: number;
  };
  /** The frames an editor was shown that went; absent when they were not asked to. */
  previews?: FreedFiles;
  /** The channel's or the film's index of what its media show; absent when it was not asked to go. */
  mediaIndex?: FreedFiles;
  /** The proxies of the channel's or the film's files that went (ADR-0111); absent when they were not asked to. */
  proxies?: FreedFiles;
  /** What was measured of the channel's or the film's files that went: posters, sheets and the drawings of sounds (ADR-0081); absent when it was not asked to. */
  mediaMeasures?: FreedFiles;
  /** The files of the episode's sections that went (ADR-0117); absent when they were not asked to. */
  sections?: FreedFiles;
  /** All that went. */
  bytes: number;
  /** The run did not go through all it was asked: it was `stopped` with the gateway, or was `interrupted` (killed, or it broke, as when a disk does not answer). The counts are of what did go. Absent when it went through. */
  partial?: "stopped" | "interrupted";
  /** What the run asked to be removed, by its path in the library, and could not confirm, since a disk did not answer or the gateway stopped: it may go all the same, and is in none of the counts. A kept version's own record says that it was dropped once it is gone. Absent when there is none. */
  unconfirmed?: string;
  /** That it cannot be undone, in a sentence a person reads. */
  note: string;
}

export interface KeptJournal {
  file: string;
  bytes: number;
  lines: number;
}

export interface JournalSetAsideData {
  /** Only a person sets one aside. */
  origin: "human";
  /** Every journal of the unit that was set aside, oldest first: the last is the one this took the place of. */
  kept: KeptJournal[];
  /** How many lines were carried, and the SHA-256 of their events' ids in order, by which a journal merged with another is told. */
  carried: {
    lines: number;
    ids: string;
  };
  /** The lines that a stage is told by and that are in the journals set aside alone, by the last 12 characters of their events' ids, one after another: one of them that comes back, of another copy of the channel merged, is told by it. `whole` false where they were too many to be named, and none is. */
  left: {
    ids: string;
    whole: boolean;
  };
  /** Of each stage, by its id, what is in the journals set aside alone: how many `attempts`, how many of them were `tries` (not given back), how many left a take (`takes`), and the `highest` number any attempt had, which the next is numbered past. `again` of one that began again when copies merged were made one: it does so whenever this journal is merged and made one once more. */
  stages: Record<string, {
    attempts: number;
    tries: number;
    highest: number;
    takes: number;
    again?: boolean;
  }>;
}

export interface PairingMadeData {
  /** Only a person's approval makes one. */
  origin: "human";
  stageId: string;
  /** Its id: the name of its file in the library's `.pairings/`. */
  pairing: string;
  /** The pipeline the stage is declared in. */
  pipeline: string;
  /** The kind of work. */
  role: string;
  model: string;
  revision: string;
}

export interface ToolRunData {
  /** The tool's name, as the agent calls it. */
  tool: string;
  origin: Origin;
  /** `completed`: it gave its result; `failed`: it refused or broke; `cancelled`: it was asked to stop, and ended because of that. */
  outcome: "completed" | "failed" | "cancelled";
  /** The run's id: the event's own `correlationId` too (ADR-0088), where the lines of the files it made carry it. An older line has it here only. */
  correlationId: string;
  /** The parameters as they were sent: the prompt a person typed. A text too long for a line is not there, and `left` says it. */
  params: Record<string, unknown>;
  left?: LeftOut;
  waitsFor?: WaitsFor;
  /** When it started, as its `tool-run-started` line says; absent when it left none (a tool that generates no asset, and a run made before there were any). */
  startedAt?: string;
  /** When it was asked to stop, whatever came of it; absent when it was not. */
  cancelRequestedAt?: string;
  /** Why it did not complete; absent when it did. */
  error?: string;
  /** How many files the run changed, in every unit it went through: the ones its `file-changed` lines name, each counted once (ADR-0088), but for the prompts it was given (`assets`). The lines themselves are asked of the journal with `correlationId`. Absent from a line written before it was counted. */
  files?: number;
  /** The assets the run was asked to make (ADR-0105), whatever became of it. Absent from a line written before it was said, and of a run whose tool makes no asset by a name it is given. */
  assets?: RunAsset[];
  /** Of a run that did not complete: the files it had changed all the same, which stay as it left them (the first 20 of `files`). By their paths in the unit; one of another unit has that unit's key before it. Absent when there are none. */
  partial?: string[];
  /** What the run made and could not put in its unit, kept by the engine: the first 20 of the files, by their paths in the library (`…/.cache/recovered/<run>/<n>`; the `files.jsonl` beside them says what each was to be called). No file of the unit, and no address serves them. A file no place in the library could hold is in the system's temporary folder, by its whole path. Absent when there are none. */
  recovered?: string[];
  /** What was made for the run, or a provider was paid to make, and is neither in its unit nor kept anywhere: the first 20. Absent when there is none. */
  lost?: LostFile[];
}

export interface ResultNotMade {
  outcome: "failed" | "cancelled";
  /** Why: 1,000 characters at most. */
  error: string;
  /** The spend it was asked on; absent when nothing was put aside for it. */
  reserveId?: string;
}

export interface ResultChosenData {
  origin: Origin;
  /** Where it is in the unit, without its extension: `assets/images/s1`. */
  asset: string;
  /** The run that made it. */
  run: string;
  /** Which of the run's results, from 1. */
  result: number;
  /** Its file, in the unit. */
  path: string;
  revision: string;
}

export interface StepUndoneData {
  origin: Origin;
  /** The `correlationId` of the step undone. */
  step: string;
}

export interface StepDroppedData {
  /** Who dropped it, or asked for the step that made it go. */
  origin: Origin;
  /** The `correlationId` of the step dropped; the name of its record when that could not be read. */
  step: string;
}

export interface StepFinishedData {
  /** Who finished it. */
  origin: Origin;
  /** The `correlationId` of the step finished, and this line's. */
  step: string;
}

export interface ToolRunStartedData {
  tool: string;
  origin: Origin;
  /** The parameters as they were sent, as the `tool-run` line has them. */
  params: Record<string, unknown>;
  left?: LeftOut;
  /** The assets it is asked to make, as far as the parameters say them. Absent when they say none yet (a workflow's folder). */
  assets?: RunAsset[];
}

export type WaitsFor = "cost-approval";

export type LeftOut = {
    /** Where it was: `$.images[0].prompt`; `$` for all of them. */
    at: string;
    bytes: number;
    sha256: string;
    /** The file that has it, at the revision that is the first 16 digits of `sha256`: the asset's prompt when it is that, else beside it (`prompts/<asset>.<parameter>.txt`), or the run's own when it makes no asset by name (`prompts/runs/<run>.<parameter>.txt`); all of them, for `$`, in one `.params.json`. Absent when it could not be kept. */
    path?: string;
  }[];

export type AssetKind = "image" | "video" | "voice" | "music" | "sound" | "model3d" | "unknown";

export interface RunAsset {
  /** Where it is in the unit, without its extension: `assets/images/s1`. */
  asset: string;
  kind?: AssetKind;
  /** What became of this one, of a run that makes several, when it was not made. Absent for one that was, and when the run's own outcome is all there is to say. */
  outcome?: "failed" | "cancelled";
  /** Why it was not made: with `outcome`, 1,000 characters at most. */
  error?: string;
  /** Of a run asked for several results of the asset (ADR-0106): those it could not make, in the order it met them. Absent when it made them all, or was asked for one. */
  notMade?: ResultNotMade[];
  /** The file of the unit that held the text when the run started. Absent when the asset is made from none, and when the text could not be put there. */
  prompt?: {
    /** `prompts/<asset>.txt`; for a piece of music, its code. */
    path: string;
    /** The revision of the file that is the text sent. */
    revision: string;
    /** Whether the run wrote it; false when the file held that text already. */
    written: boolean;
  };
}

export interface LostFile {
  /** The path it was to have in the unit, or what it is. */
  file: string;
  /** The provider's id of the request that made it: what to ask for it again by. */
  requestId?: string;
  /** Where the provider has it, for as long as it keeps it: scheme, host and path, never a query or a fragment. Absent when the address was signed. */
  address?: string;
}

export interface JournalEvent {
  apiVersion: "studio.video/v1alpha1";
  kind: "JournalEvent";
  id: string;
  episodeRef: EpisodeRef;
  at: string;
  actor: Actor;
  "type": EventType;
  data: EventData;
  /** The step the event is part of: the events that share one were made as one step, and are undone as one (ADR-0084, journal-answers.schema.json). On the `file-changed` lines of the gateway's file routes, the `X-Correlation-Id` of the request that asked, or the one made for it; on the lines of a tool's run (its files', its spends', its `tool-run`), the run's id, or the one made for the agent's call (ADR-0088). */
  correlationId?: string;
  /** Optional causation ID — the event that directly caused this one. */
  causationId?: string;
}
