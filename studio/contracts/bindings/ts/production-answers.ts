/**
 * TypeScript bindings generated from production-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/production-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Decider } from "./people.js";

export interface UnitRef {
  channel: string;
  series: string;
  episode: string;
}

export type StageState = "pending" | "runnable" | "running" | "blocked" | "failed" | "completed" | "awaiting_review" | "stale";

export type StageReasonCode = "dependencies" | "attendance" | "review" | "budget" | "stale" | "stale-upstream" | "completed" | "retry-limit" | "operator" | "changed" | "holder" | "spec-sent-back" | "no-browser" | "unfinished" | "stage-held";

export interface BudgetRefusal {
  /** `BUDGET_EXHAUSTED`: it is used up. `BUDGET_UNREADABLE`: a file that says what may be spent, or what was, is there and cannot be read; a person has to mend it, and asking again changes nothing. */
  code: "BUDGET_EXHAUSTED" | "BUDGET_UNREADABLE";
  /** Of a `BUDGET_UNREADABLE`: whose file it is. It may be a level above the unit, whose own files are then fine. */
  level?: "episode" | "series" | "channel" | "shot" | "scene" | "film" | "library";
  /** And which, by its path inside the library: never an absolute one, nor one that leads out of it. */
  file?: string;
}

export interface SpecHold {
  code: "spec-sent-back";
  /** `<channel>/<series>/<episode>`. */
  unit: string;
  /** The stage whose decision holds, and frees. */
  stage: "spec";
  /** Who sent it back: a person. The agent's own rejection holds nothing by this. */
  origin: "human";
  /** When the spec was sent back. */
  at: string;
  /** What the person who sent it back said. */
  note?: string;
  /** What an approval made now is about, sent with it to the approve route: it is there also where the pipeline has no `spec` stage to say it. Absent when the spec cannot be read. */
  reviewOf?: ReviewOf;
  /** The stages of the unit's pipeline whose claim or run is refused `spec-sent-back`. Empty when the pipeline has none of them, or cannot be read. */
  stages: string[];
  /** The tools refused on the unit, by name. */
  tools: string[];
  /** Why an approval a person gave since does not count (#398). Absent when none was given. */
  lapsed?: {
    why: "unverified";
  } | {
    why: "renamed";
    /** The name it was given under, `<channel>/<series>/<episode>`. */
    as: string;
  };
  /** What is held, why, and what frees it: a sentence to show. */
  message: string;
}

export type ClaimKind = "first" | "retry" | "rerun";

export type OutcomeStatus = "completed" | "requested" | "approved" | "rejected" | "would-run" | "failed" | "blocked" | "idle" | "awaiting_review" | "claimed" | "selected" | "retry_granted" | "released";

export type Sha256 = string;

export type ReviewOf = string;

export interface TakeDriftEntry {
  /** Relative to the unit's folder. */
  path: string;
  kind: "changed" | "missing";
}

export interface TakeSummary {
  attemptNumber: number;
  /** `policy` for a completion that selected itself; `human` or `agent` for a selection. */
  origin: "human" | "agent" | "policy";
  /** The operator selected it: a later attempt is kept as a candidate instead of replacing it. */
  locked: boolean;
  /** The take's files that changed or are missing, found cheaply; absent when there are none. */
  drift?: TakeDriftEntry[];
}

export type ReviewReasonCode = "no-operator-key" | "unsigned" | "bad-signature" | "other-episode" | "superseded" | "type-mismatch" | "stage-changed" | "names-nothing" | "files-changed" | "reviewer" | "journal-unreadable";

export interface StageReview {
  /** Whose the decision is: only in a channel that several people decide in (ADR-0127). */
  who?: Decider;
  /** `unreviewed`: nobody asked and nobody decided. `changed`: the files are no longer the ones the decision was made on. `invalid`: the decision on record does not hold for another reason. `unverifiable`: the reader holds no operator key. */
  state: "unreviewed" | "requested" | "approved" | "rejected" | "changed" | "invalid" | "unverifiable";
  /** What a decision made now is about, sent back with it; its attempt is 0 when no claim made the files. Absent when a file cannot be read. */
  reviewOf?: ReviewOf;
  /** The files a decision is about, each with its revision as the file routes answer it: how a client knows that what it shows is what `reviewOf` names. */
  files: {
    path: string;
    revision: string;
  }[];
  /** The last decision on record, whether or not it holds. */
  decision?: "approved" | "rejected";
  at?: string;
  origin?: "human" | "agent" | "policy";
  note?: string;
  /** Why it is `changed`, `invalid` or `unverifiable`, or whose a rejection is that holds with nothing to show it is a person's of the channel: a sentence to show. */
  reason?: string;
  reasonCode?: ReviewReasonCode;
  /** The engine's own words of why, alone: `reason` without what it is said of. Absent when there is no more to say than the code does. */
  detail?: string;
}

export type StageAcceptance = {
    by: "nobody" | "person" | "agent" | "files" | "unknown";
  } | {
    by: "rule";
    /** Its name: the series rules' `<id>@<version>`, or `render-audit`. */
    rule: string;
  };

export interface StageStatusReport {
  stageId: string;
  name: string;
  /** What the journal can say of the stage on its own; `state` says where it stands in its pipeline. */
  status: "pending" | "running" | "completed" | "failed";
  attempts: number;
  /** What the journal recorded as written. */
  outputArtifacts: string[];
  lease: {
    state: "none" | "live" | "expired";
    holder?: string;
    expiresAt?: string;
    /** The operator took the stage for the agent (#216); `expiresAt` is then when that claim lapses. */
    forAgent?: true;
    /** The open claim's id, in the operator's status only (#216): what completes the claim or gives it back. Never in the agent's. */
    leaseId?: string;
  };
  /** Whether what the stage is built on is done and accepted. On a stage that follows the unit's files, false beside `completed` does not hide it: its files are there, and the spec under it is not accepted (ADR-0099). What is held is in the `spec` stage's `hold`. */
  dependenciesMet: boolean;
  state: StageState;
  /** Why the stage is in its state, a sentence to show; absent when there is nothing to say. */
  stateReason?: string;
  stateReasonCode?: StageReasonCode;
  /** With `stateReasonCode: budget`: which refusal of the budget it is. */
  budgetRefusal?: BudgetRefusal;
  /** The stage declares `autopilot: false`: a person has to take it. */
  attended?: true;
  acceptance: StageAcceptance;
  claimKind?: ClaimKind;
  /** What a review of the stage is about now (#215), on a stage in `awaiting_review` whose take's files can all be read; absent otherwise. */
  reviewOf?: ReviewOf;
  /** Where the review of a stage that follows the unit's files stands (an episode's spec, ADR-0099); absent on every other stage, whose review `state` says. */
  review?: StageReview;
  /** On the `spec` stage alone, while a person's rejection of it stands: what waits for a person's approval (ADR-0107). Nothing else ends it. */
  hold?: SpecHold;
  dependsOn: string[];
  /** On a stale stage: the stages that depend on it directly, each refused `stale-upstream` until it has run again (#169). Absent otherwise. */
  holds?: string[];
  /** The labels the manifest says the stage writes. */
  produces: string[];
  /** What the stage's history is missing, a sentence each; absent when nothing is. */
  gaps?: string[];
  take?: TakeSummary;
}

export interface JournalRoom {
  /** Whose it is, `<channel>/<series>/<episode>`. */
  unit: string;
  /** How long it is. */
  bytes: number;
  /** The length at which work stops: what is past it is kept for what was already paid and for what a person decides. */
  room: number;
  /** `full`: nothing new is claimed, done or reserved until it is set aside. */
  state: "near" | "full";
}

export interface StatusAnswer {
  ok: true;
  data: {
    pipeline: string;
    /** While a person's rejection of the unit's spec stands (ADR-0107): the same as its `spec` stage's, said here because the pipeline may have no such stage. */
    hold?: SpecHold;
    /** Whether the stages follow the unit's journal or its files (a spec-driven series episode). */
    source: "journal" | "files";
    stages: StageStatusReport[];
    /** The journals this unit's work is written in that have taken three quarters of their room (ADR-0142): its own, and, in a film, the one of the level it pays from. Absent while none has. */
    journals?: JournalRoom[];
  };
}

export interface StageOutcome {
  /** Null when nothing was selected. */
  stageId: string | null;
  status: OutcomeStatus;
  /** Why, a sentence to show. */
  reason?: string;
  reasonCode?: StageReasonCode;
  /** With `reasonCode: budget`: which refusal of the budget it is. */
  budgetRefusal?: BudgetRefusal;
  claimKind?: ClaimKind;
  /** On a decision refused as `changed`: what a review of the stage is about now. */
  reviewOf?: ReviewOf;
  outputs: string[];
  attemptNumber?: number;
  leaseId?: string;
  expiresAt?: string;
  /** On `claimed` and `would-run`: the claim is the one the operator took for the agent (#216). */
  forAgent?: true;
  durationMs: number;
  /** On a person's approval of a stage that asks a model for work (ADR-0102): what it proved. The approval stands whatever is here. */
  pairings?: {
    /** Each model now proven in the stage, or proven there already, in a sentence. */
    made: string[];
    /** Why another proves nothing: which link of its evidence is missing, in a sentence. */
    missing: string[];
  };
  /** True when this was a dry run: nothing was leased, dispatched or written (the agent's dry run of a stage held for it says so too, #216). */
  dryRun?: boolean;
}

export interface OutcomeAnswer {
  ok: true;
  outcome: StageOutcome;
}

export interface CandidateReport {
  attemptNumber: number;
  at: string;
  outputs: {
    path: string;
    sha256: Sha256;
  }[];
  selected: boolean;
}

export interface SelectedTake {
  /** Whose the selection is: only in a channel that several people decide in (ADR-0127). */
  who?: Decider;
  attemptNumber: number;
  origin: "human" | "agent" | "policy";
  locked: boolean;
  at: string;
  paths: string[];
  /** False when an operator selection's signature did not verify; null when nothing was checked. */
  verified: boolean | null;
  /** True for a completion from before candidates were kept: it cannot be restored. */
  legacy: boolean;
}

export interface StageTakesReport {
  stageId: string;
  selected: SelectedTake | null;
  candidates: CandidateReport[];
  /** How many takes more the stage had that are in a journal set aside (ADR-0142): they can no longer be chosen, and their files are still under `attempts/`. Absent when there is none. */
  left?: number;
  /** The selected take's files not as recorded; `drift` says how each is not. */
  drifted: string[];
  drift: TakeDriftEntry[];
  reviewOf?: ReviewOf;
  /** Journal records that would have replaced the operator's take and that the service did not write (a line appended by hand): skipped while the operator's take is locked, listed here so someone sees they were tried. */
  refused?: {
    /** The record's type: `take-selected` or `stage-completed`. */
    "type": string;
    attemptNumber: number;
    at: string;
    reason: string;
  }[];
}

export interface TakesAnswer {
  ok: true;
  ref: UnitRef;
  pipeline: string;
  stages: StageTakesReport[];
}

export interface ExecutionError {
  /** `JOURNAL_MERGED`: the unit's journal took the place of one set aside, and was merged with another copy of it, so what is in force cannot be told: nothing goes on until a person sets the journal aside, whatever its length, which makes one of the two (ADR-0142). `INPUT_INVALID`: a value not of the form it must have; a decision answers it 400 `VALIDATION` in the gateway's envelope instead (#215). */
  code: "PIPELINE_UNRESOLVED" | "JOURNAL_UNREADABLE" | "JOURNAL_MERGED" | "REPLAY_INVALID" | "STAGE_UNKNOWN" | "MODE_UNSUPPORTED" | "EVIDENCE_UNREADABLE" | "INPUT_INVALID";
  message: string;
  /** What ran before a hard error stopped a rerun partway. */
  partialOutcomes?: StageOutcome[];
}

export interface ProductionRefusal {
  ok: false;
  error: ExecutionError;
}
