// ---------------------------------------------------------------------------
// Execution service types
// ---------------------------------------------------------------------------

import type { Decider } from "@studio/contracts/src/people.mjs";
import type { BudgetLevel } from "@studio/contracts/src/budget.mjs";
import type { GateLapseCode } from "@studio/contracts/src/gate-review.mjs";
import type { SpecHold } from "./spec-hold.js";
import type { ResolvedStage } from "../pipeline/types.js";
import type { Result } from "../result.js";

/** Which episode a call is about. */
export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

/** What a stage's work needs in order to do it. */
export interface DispatchContext {
  /** Absolute path to the episode directory. */
  episodeDir: string;
  ref: EpisodeRef;
  /** Attempt number this dispatch belongs to, for logging and idempotency. */
  attemptNumber: number;
  log: (message: string) => void;
}

/**
 * Whatever actually performs a stage's work.
 *
 * Injected rather than owned: the service leases, gates, validates and records,
 * and what happens inside a stage is not its business. The gateway injects its
 * handlers, the agent path injects Pi, tests inject a fake. Keeping this a port
 * is what lets the service exist without absorbing the adapter registry.
 *
 * Returns the paths it wrote, absolute or relative to the episode directory.
 */
export interface StageDispatcher {
  dispatch(stage: ResolvedStage, ctx: DispatchContext): Promise<string[]>;
  /**
   * Whether this dispatcher performs this stage at all.
   *
   * A dispatcher that does not handle a stage is a refusal someone must clear —
   * no adapter exists, no handler is registered — not an attempt that broke.
   * Omit it to mean "I handle everything I am given".
   */
  canDispatch?(stage: ResolvedStage): boolean;
}

/**
 * What a review gate knows about a stage.
 *
 * Three answers, not two. A boolean cannot tell "I hold a current record and
 * it accepts this stage" apart from "I have never heard of this stage", and
 * the service needs that distinction. While this was a boolean, an injected
 * gate answering `false` for a stage it had no record of suppressed the
 * service's manifest fallback — which made injecting a gate strictly WEAKER
 * than injecting none, in the one composition that ships.
 */
export type ReviewGateState =
  /** A review exists, is current, and accepted what the stage produced. */
  | "approved"
  /** Asked for and not granted, or granted and since invalidated. */
  | "outstanding"
  /**
   * The gate holds nothing about this stage. Not evidence of acceptance and
   * not evidence of refusal — the service falls back to the manifest.
   */
  | "no-record";

export interface ReviewVerdict {
  state: ReviewGateState;
  /** Why, when `outstanding`. Written to go in front of a person. */
  reason?: string;
}

/**
 * Whether a stage's review is satisfied, outstanding, or unknown to the gate.
 *
 * Injected rather than owned, because what an approval IS belongs to
 * avg-qr4.3, and the service deciding it first is the mistake this epic exists
 * to close. `JournalReviewGate` (journal-review-gate.ts) is the one both the
 * CLI and the gateway compose, backed by signed gate-review records.
 */
export interface ReviewGate {
  /**
   * `stage` is the definition the receipt is bound to (avg-qr4.3). `ctx`
   * names the episode being judged, as the "channel/series/episode" slug a
   * human receipt signs (avg-qr4.3 final review): without it, a receipt
   * copied from a sibling episode with the same plan and bytes read approved.
   * Both are optional so test fakes that ignore them still satisfy the port;
   * a real gate refuses without either.
   */
  isOutstanding(
    stageId: string, episodeDir: string, stage?: ResolvedStage, ctx?: ReviewContext,
  ): Promise<ReviewVerdict>;
}

/** What the service tells a review gate about the episode it is judging. */
export interface ReviewContext {
  /** The "channel/series/episode" slug built from the service's `EpisodeRef`. */
  episode: string;
  /**
   * Whether the pipeline the stage is judged by is the one the library declares
   * for the unit (ADR-0135). Only then does its asking nobody about a stage let
   * go of a review another pipeline asked for: a caller that names a pipeline
   * the unit does not run changes nothing of who is asked. Absent, it is not.
   */
  own?: boolean;
  /**
   * With `own` false: the files that are there and could not be read, for which
   * it is not known what the unit's pipeline asks, from the library's top. To
   * be said where a review of a stage nobody is asked about holds.
   */
  unread?: readonly string[];
}

/**
 * What a budget guard's "yes" carries, opaque to the service.
 *
 * Since avg-91o nothing is reserved here — a paid call reserves its own
 * estimate in the journal's spend ledger (`@studio/contracts/src/budget.mjs`)
 * — so `JournalBudgetGuard` answers `{ reserveId: "none", estimatedCost: 0 }`.
 */
export interface Reservation {
  reserveId: string;
  estimatedCost: number;
}

/**
 * Which refusal of the budget holds a stage, beside the sentence that says it:
 * the ledger's own code, the same a route and a tool answer (#427).
 */
export interface BudgetRefusal {
  /** `BUDGET_EXHAUSTED`: it is used up. `BUDGET_UNREADABLE`: a file it is told by cannot be read, and a person has to mend it. */
  code: "BUDGET_EXHAUSTED" | "BUDGET_UNREADABLE";
  /** Of a `BUDGET_UNREADABLE`: whose file it is, which may be a level above the unit. */
  level?: BudgetLevel | "library";
  /** And which, by its path inside the library. */
  file?: string;
}

/**
 * Whether a stage may spend.
 *
 * Absence is refusal: a service with no guard does not run stages that could
 * cost money. "Missing budget reservations fail closed" is met by construction
 * rather than by remembering to check.
 *
 * A READ: `status` asks it on every poll, so an implementation must not mint
 * anything by answering. `JournalBudgetGuard` refuses a stage that declares a
 * paid capability once the episode's budget is used up.
 */
export interface BudgetGuard {
  maySpend(stage: ResolvedStage, ctx: DispatchContext): Promise<Result<Reservation, Omit<BudgetRefusal, "code"> & { code: string; message: string }>>;
}

/**
 * Who is asking. Resolved by the caller from a credential — the gateway from
 * which token a request carried, the CLI from whether it can read the
 * operator key — and never from anything the caller merely says about itself.
 * Omitted means `agent`: omission never grants.
 */
export type Principal = "operator" | "agent";

export interface ReviewInput {
  /**
   * A person's decision must name what it is about (`reviewOf`): asked by the
   * gateway's routes, whose client was shown it (ADR-0099). Without it here,
   * a decision with none is recorded as made without one (`vpr`).
   */
  sayWhat?: boolean;
  /**
   * `requested` always writes a request, for any principal and any review
   * level (avg-qr4.3 final review, M1): `pva_request_approval` sent
   * `approved`, so on a `review: skill` stage an agent "asking" granted.
   */
  decision: "approved" | "rejected" | "requested";
  principal: Principal;
  /** Required for a rejection. */
  note?: string;
  /**
   * What the caller was shown and decides about (#215): the `reviewOf` the
   * status or the takes' listing gave. The decision is recorded only when it
   * is what the service is about to sign, compared under the stage's lock;
   * otherwise nothing is written and the outcome is `blocked`, `changed`,
   * with what is there now. Omitted, the decision is made on the files as
   * they are, as before, and its record says `reviewOf: null`.
   */
  reviewOf?: string;
}

/** Why a call ended the way it did. */
export type OutcomeStatus =
  /** The stage ran and its declared outputs hold up. */
  | "completed"
  /** A human decision was asked for but not given; see `ReviewInput`. */
  | "requested"
  /** `review()` recorded an approval. */
  | "approved"
  /** `review()` recorded a rejection. */
  | "rejected"
  /**
   * A dry run: every gate passed and the stage would have been dispatched,
   * but nothing was leased, dispatched or written.
   *
   * Distinct from `completed` because a caller looping until nothing
   * advances — the loop this service is built for — would otherwise never
   * terminate under `dryRun`: nothing is journaled, so the same stage is
   * selected on every pass and reported complete on every pass.
   */
  | "would-run"
  /** The stage ran and did not produce what it declared, or threw. Retryable. */
  | "failed"
  /** The stage never started. Someone else's condition to clear. */
  | "blocked"
  /** Nothing was selectable — every stage is done, or none is runnable. */
  | "idle"
  /**
   * The stage ran and its outputs hold up, but it declares a review and is not
   * accepted yet. Its dependents must not treat it as done — completion is what
   * happened, acceptance is whether it counts.
   */
  | "awaiting_review"
  /**
   * The stage is leased and started, and something out of process is
   * performing it. Only `claim` returns this; `run` performs the work itself
   * and never leaves a stage in this state on return.
   *
   * A caller looping until nothing advances must treat this as a halt.
   */
  | "claimed"
  /** `select()` put a take in place, or found it already there (avg-qr4.6). */
  | "selected"
  /** The operator permitted one next attempt without accepting any outputs. */
  | "retry_granted"
  /**
   * `complete` with `released`: the claim was given back (#237). Not a
   * failure, so it does not count toward the stage's retry limit; the stage
   * is left as it was before the claim.
   */
  | "released";

export interface StageOutcome {
  /** Null when nothing was selected. */
  stageId: string | null;
  status: OutcomeStatus;
  /** Why, in a form worth putting in front of a person. */
  reason?: string;
  /**
   * On `blocked`, when the refusal is one `status` reports too: its code, as
   * `StageStatusReport.stateReasonCode` gives it (#218).
   */
  reasonCode?: StageReasonCode;
  /** With `reasonCode: "budget"`: which refusal of the budget it is (#427). */
  budgetRefusal?: BudgetRefusal;
  /** On `would-run` and `claimed`: what the claim is, a first run, a retry or a rerun (#235). */
  claimKind?: ClaimKind;
  /**
   * On a decision refused as `changed` (#215): what a review of the stage is
   * about now, to show and send back. `attemptNumber` is then its take's.
   */
  reviewOf?: string;
  outputs: string[];
  attemptNumber?: number;
  leaseId?: string;
  /**
   * When this claim lapses, ISO-8601. Set on `claimed`, so a performer knows
   * its deadline and `complete` can refuse a claim that has passed it.
   */
  expiresAt?: string;
  /**
   * On `claimed`: the operator took this attended stage for the agent (#216,
   * ADR-0068). To the operator, the claim they took; to the agent, the claim
   * held for it, answered without writing anything.
   */
  forAgent?: true;
  durationMs: number;
  /**
   * On a person's approval of a stage that asks a model for work (ADR-0102):
   * the models it has proven there, and why another proves nothing.
   */
  pairings?: { made: string[]; missing: string[] };
  /** True when this was a dry run: nothing was leased, dispatched or written. */
  dryRun?: boolean;
}

/** What a performer reports when it finishes a claimed stage. */
export interface CompleteInput {
  /**
   * The paths the performer wrote, absolute or relative to the episode
   * directory. Required unless `failed`.
   *
   * The performer names its outputs; the service does not go looking for
   * them. Resolving the manifest's labels to files would mean `artifactExists`
   * and its six-candidates-per-label search, which is the inference this
   * module exists to remove. A performer that cannot say what it wrote has
   * not finished.
   */
  outputs?: string[];
  /**
   * The claim being closed. When omitted, the stage's single open attempt is
   * used — and if there is none, the claim has lapsed and is refused.
   */
  leaseId?: string;
  /** The performer is reporting that the work failed. */
  failed?: boolean;
  /** Why, when `failed`. */
  error?: string;
  /**
   * The holder gives the claim back without the work having failed (#237):
   * a change of mind, a stage handed to someone else. Nothing is validated
   * or recorded as produced; the retry limit does not count it.
   */
  released?: boolean;
  /** Why, when `released`. */
  reason?: string;
  /**
   * Who closes the claim (#216, ADR-0068). On a stage that declares
   * `autopilot: false`, only the operator closes a claim the operator took
   * for themselves; the agent closes one only when it was taken for the
   * agent. Absent means the agent.
   */
  principal?: Principal;
}

/** What a claim asks for, beside the stage. */
export interface ClaimOptions {
  stage?: string;
  dryRun?: boolean;
  principal?: Principal;
  rerun?: boolean;
  /**
   * The operator takes an attended stage for the agent to perform (#216,
   * ADR-0068). The operator's alone, and only on a stage that declares
   * `autopilot: false`.
   */
  forAgent?: boolean;
  /**
   * How long a claim taken for the agent lasts, within the service's bounds
   * (`agentClaimTtlMs` by default, at most `agentClaimMaxTtlMs`). Only with
   * `forAgent`.
   */
  ttlMs?: number;
}

/**
 * A stage's place in its pipeline.
 *
 * `StageStatusReport.status` has four members, which is everything the journal
 * can say about a stage on its own. These seven are answers about a stage IN
 * its pipeline: `runnable`, `blocked` and `awaiting_review` need the
 * dependency check, the manifest's gates and the review gate.
 *
 * `status` answers the CLAIM question, and says so here rather than implying
 * more. A stage reported `runnable` has passed every gate a claim applies:
 * its dependencies have completed, their reviews are satisfied, it does not
 * declare `autopilot: false`, and the budget guard lets it spend. Those come
 * from the same code a claim runs, so the two cannot disagree about them.
 *
 * One thing it deliberately does not promise: whether THIS composition can
 * also perform the stage itself. `run` refuses a stage its injected
 * dispatcher does not handle, but that is a run-only gate, and `status`
 * cannot know whether its caller means to run or to claim. The CLI injects no
 * dispatcher at all and performs claimed stages by hand, so reporting "no
 * dispatcher is configured" as `blocked` would be false for that caller.
 */
export type StageState =
  | "pending" | "runnable" | "running" | "blocked" | "failed" | "completed" | "awaiting_review"
  /**
   * A completed stage whose upstream was decided on again after it ran — a
   * `staleness-marked` naming it is newer than both its last `stage-completed`
   * and its last `approval-granted` (avg-qr4.3, absorbing avg-33r's third).
   * The record explains WHY; the review gate's hash comparison still governs
   * WHETHER an approval stands — this is reporting, not a second gate.
   */
  | "stale";

/**
 * What holds a stage, beside the sentence that says it (#218): what a client
 * switches on, where `stateReason` is what it shows.
 *
 * - `dependencies`: a stage it depends on has not completed.
 * - `attendance`: it declares `autopilot: false` and the caller is not the
 *   operator: a person has to take it.
 * - `review`: a review is outstanding, on a stage it depends on or on its
 *   own work, or the review gate could not be asked. On a `completed` stage:
 *   nobody is asked about it now, and an earlier rejection still holds what
 *   follows until it is run again and gives something else in its
 *   place, or a file that says what is asked could not be read (ADR-0135).
 * - `budget`: no budget guard is configured, or the guard refuses.
 * - `stale`: what it was built on changed after it ran.
 * - `stale-upstream`: a stage it depends on is stale; the sentence names it.
 *   A claim of it is refused until that stage has run again (or, for a
 *   reviewed stage the journal marked stale, been approved as it stands),
 *   whatever its own state and whether a rerun is asked (#169): taken or
 *   running too, whoever asks and however it was taken. A completion after
 *   a stage above it ran again (or a source pin was renewed) since the claim
 *   fails with it.
 * - `completed`: a claim's alone: the stage has completed (it may wait for
 *   its review), and a claim runs it again only when asked for a rerun (#235).
 * - `retry-limit`: it failed as many times in a row as its retry limit
 *   allows, and no further attempt is granted (#235).
 * - `operator`: what was asked is the operator's to do, and the caller is not
 *   the operator (#210: the rejection of a human gate); of a stage too, where
 *   which take is its own is a person's to say first (ADR-0127).
 * - `changed`: a decision's alone (#215): what it says it is about is not
 *   what is there now; nothing was recorded.
 * - `holder`: a completion's or a release's alone (#216, ADR-0068): the
 *   claim is not the caller's to close: the operator took the attended
 *   stage for themselves, or the lease named is not the open one.
 * - `spec-sent-back`: a person sent the unit's spec back, and its timeline
 *   and what is built on it wait for a person's approval (ADR-0107), whoever
 *   asks. See `spec-hold.ts`.
 * - `no-browser`: on a stage that ran and failed: there was no headless Chrome
 *   to draw with, and nothing is wrong with the video. The sentence says what
 *   to do.
 * - `unfinished`, `stage-held`: on a decision, a selection or a retry refused:
 *   the stage has nothing whole to decide on, which its files have to change
 *   for; or a run holds it for a moment, and the same request may pass after.
 *   `stage-held` on a claim, a completion or a decision too, when another
 *   writer holds the unit's ledger: nothing was recorded, and a claim stays open.
 */
export type StageReasonCode =
  | "dependencies" | "attendance" | "review" | "budget" | "stale" | "stale-upstream" | "completed" | "retry-limit"
  | "operator" | "changed" | "holder" | "spec-sent-back" | "no-browser" | "unfinished" | "stage-held";

/**
 * What a claim of a stage would be, if it is taken (#235): its first run, a
 * retry of a failed or lapsed attempt, or a rerun of work that completed.
 */
export type ClaimKind = "first" | "retry" | "rerun";

/**
 * Who accepts what a stage makes (ADR-0126): said before it runs, while it
 * waits and after, beside `attended`, which is who may do it.
 *
 * - `nobody`: it is done when its work is done.
 * - `person`: only a decision signed by a person accepts it.
 * - `agent`: the agent's own approval is enough, and a person's counts too.
 * - `rule`: a check the engine runs, by its name.
 * - `files`: the stage follows the unit's files, and no gate is on it.
 * - `unknown`: the engine cannot say: the manifest asks for a review no
 *   approval satisfies, or what names the rule cannot be read.
 */
export type StageAcceptance =
  | { by: "nobody" | "person" | "agent" | "files" | "unknown" }
  | { by: "rule"; rule: string };

/** One stage's place in the episode, as the journal records it. */
export interface StageStatusReport {
  stageId: string;
  name: string;
  status: "pending" | "running" | "completed" | "failed";
  attempts: number;
  outputArtifacts: string[];
  /**
   * `forAgent` when the operator took the stage for the agent (#216), and
   * `leaseId`, the open claim's, in the operator's status only: what gives
   * the claim back.
   */
  lease: { state: "none" | "live" | "expired"; holder?: string; expiresAt?: string; forAgent?: true; leaseId?: string };
  /** True when every stage it depends on has completed. */
  dependenciesMet: boolean;
  /**
   * As a claim would see it. This is what a caller should switch on; see
   * `StageState` for what `runnable` does and does not promise.
   */
  state: StageState;
  /**
   * Why the stage is in the `state` it is in, when there is something to say.
   *
   * Set for `blocked` (the gate that refuses), for `pending` (what it is
   * still waiting on), and for `failed` at its retry limit (#235); absent
   * otherwise. Both come from the same refusal the
   * run path would give, so this is the sentence a caller can show verbatim.
   *
   * Not `blockedReason`: it is populated for stages that are not blocked, and
   * a field whose name reports something other than what it holds is the
   * defect this module exists to remove.
   */
  stateReason?: string;
  /**
   * What `stateReason` says, as a code (#218). Present when the journal is
   * what the stages follow and `stateReason` names one of the conditions of
   * `StageReasonCode`; absent when there is nothing to say.
   */
  stateReasonCode?: StageReasonCode;
  /** With `stateReasonCode: "budget"`: which refusal of the budget it is (#427). */
  budgetRefusal?: BudgetRefusal;
  /**
   * Present, and true, on a stage that declares `autopilot: false`: a person
   * has to take it, whoever asks (#218). Absent otherwise.
   */
  attended?: true;
  /** Who accepts what it makes, whatever its state (ADR-0126). */
  acceptance: StageAcceptance;
  /**
   * What a claim of this stage would be if it were taken (#235): `first`,
   * `retry` (it failed, or its claim lapsed) or `rerun` (it completed, waits
   * for its review, or is stale: a claim takes it only when asked for a
   * rerun). Absent while it runs. Whether a claim is taken at all is
   * `state`'s, and why not `stateReasonCode`'s.
   */
  claimKind?: ClaimKind;
  /**
   * What a review of this stage is about now (#215): its take's attempt and
   * the digest of its files, as one opaque value a decision sends back. On a
   * completed stage that declares a review; absent when a file of its take
   * is missing, and for a take from before candidates were kept (`takes()`
   * gives that one).
   */
  reviewOf?: string;
  /**
   * On a stage that follows the unit's files and has a decision to take
   * (ADR-0099, an episode's spec): where its review stands. Absent on every
   * other stage, whose review `state` says.
   */
  review?: StageReviewReport;
  /** The stage ids this stage is built on, as the manifest declares them. */
  dependsOn: string[];
  /**
   * On a stale stage: the stages that depend on it directly, which a claim is
   * refused for it (`stale-upstream`) until it has run again. Absent
   * otherwise.
   */
  holds?: string[];
  /**
   * The artifact labels the manifest says this stage will write.
   *
   * Not `outputArtifacts`, which is what the journal recorded as actually
   * written. A declaration and a record are different facts: `produces`
   * answers "which stage makes artifacts/script.md?" for a stage that has
   * never run, and `outputArtifacts` cannot.
   */
  produces: string[];
  /**
   * What this stage's history is missing, when it is missing something.
   *
   * One sentence per gap, in the same spirit as `stateReason`: text a caller
   * can show verbatim. Today the only gap is an attempt whose `stage-started`
   * event never landed, which replay records rather than throwing on.
   *
   * Absent when there is nothing to say. A gap means a journal write was lost
   * on the machine that ran this stage — the stage's own result may be fine,
   * but something else may have been lost at the same time.
   */
  gaps?: string[];
  /**
   * Which attempt's outputs this stage currently stands on (avg-qr4.6).
   * Absent when nothing has completed. Its `drift` is found cheaply, since
   * this is polled; `takes()` hashes every file.
   */
  take?: TakeSummary;
  /**
   * On the `spec` stage alone, while a person's rejection of it stands: what
   * waits for a person's approval (ADR-0107).
   */
  hold?: SpecHold;
}

/**
 * Why a decision on record does not hold: the check of the review gate it
 * failed (contracts gate-review.mjs), or, of the service's own, `reviewer`
 * (the stage asks for another's review) and `journal-unreadable`.
 */
export type ReviewReasonCode = GateLapseCode | "reviewer" | "journal-unreadable";

/** Where the review of a stage that follows the unit's files stands (ADR-0099). */
export interface StageReviewReport {
  /**
   * `unreviewed`: nobody asked and nobody decided. `changed`: a decision was
   * made, and the files are no longer the ones it was made on. `invalid`: the
   * decision on record does not hold for another reason (its signature, the
   * stage's definition, a journal that cannot be read). `unverifiable`: this
   * reader holds no operator key.
   */
  state: "unreviewed" | "requested" | "approved" | "rejected" | "changed" | "invalid" | "unverifiable";
  /** What a decision made now is about, to send back with it (#215). Absent when a file cannot be read. */
  reviewOf?: string;
  /** The files a decision is about, each with its revision as the file routes say it: how a reader knows it read these. */
  files: { path: string; revision: string }[];
  /** The last decision on record, whether or not it holds. */
  decision?: "approved" | "rejected";
  at?: string;
  origin?: "human" | "agent" | "policy";
  note?: string;
  /** Why it is `changed`, `invalid` or `unverifiable`: a sentence to show. */
  reason?: string;
  /** Whose the decision is, in a channel that several people decide in. */
  who?: Decider;
  /** The same as a code (#398). */
  reasonCode?: ReviewReasonCode;
  /** The engine's own words of it, alone: `reason` without what it is said of. Absent when there is no more to say than the code does. */
  detail?: string;
}

/** A file of a take that is not as its record says (#232). */
export interface TakeDriftEntry {
  /** Relative to the episode. */
  path: string;
  /** `changed`: its bytes differ from the take's; `missing`: it cannot be read. */
  kind: "changed" | "missing";
}

/** A stage's selected take, as `status()` reports it. */
export interface TakeSummary {
  attemptNumber: number;
  /** `policy` for a completion that selected itself; `human` or `agent` for an explicit selection. */
  origin: "human" | "agent" | "policy";
  /** The operator selected it: a later attempt is kept as a candidate instead of replacing it. */
  locked: boolean;
  /**
   * In `status()` only, and only when there is some (#232): the files of the
   * take that changed or are missing, found by a stat of each and a hash of
   * only what was modified since the take, remembered while the file keeps its
   * times, size and inode. Absent when the take
   * is as recorded, and for a take from before candidates were kept.
   */
  drift?: TakeDriftEntry[];
}

/** What `select()` is asked to do. */
export interface SelectInput {
  /** The attempt whose candidate becomes the stage's take. */
  attemptNumber: number;
  /**
   * The attempt the caller believes is selected now, or null for none. When
   * given and wrong, the selection is refused rather than silently winning —
   * this is what keeps two sessions from selecting conflicting takes.
   */
  expected?: number | null;
  principal: Principal;
}

/** One kept attempt of a stage. */
export interface CandidateReport {
  attemptNumber: number;
  at: string;
  outputs: { path: string; sha256: string }[];
  selected: boolean;
}

/** A stage's candidates and selected take, as `takes()` reports them. */
export interface StageTakesReport {
  stageId: string;
  selected: (TakeSummary & {
    at: string;
    paths: string[];
    /** False when an operator selection's signature did not verify; null when nothing was checked. */
    verified: boolean | null;
    /** True for a completion from before candidates were kept: it cannot be restored. */
    legacy: boolean;
  /** Whose the selection is, in a channel that several people decide in. */
  who?: Decider;
  }) | null;
  candidates: CandidateReport[];
  /** How many takes more it had that are in a journal set aside, and can be chosen no more (ADR-0142). */
  left?: number;
  /**
   * Files of the selected take whose bytes on disk differ from its record,
   * or are missing. Selecting the same attempt again restores them.
   */
  drifted: string[];
  /** The same files, each with what is wrong with it: `changed` or `missing` (#232). */
  drift: TakeDriftEntry[];
  /**
   * What a review of the stage is about now (#215), as `status()` names it:
   * for a stage that declares a review and has a take whose files can all be
   * read. Absent otherwise.
   */
  reviewOf?: string;
  /**
   * Journal records that would have replaced the operator's take and were
   * not written by this service: lines appended to the journal by hand. The
   * operator's take stands; these say that someone tried.
   */
  refused: { type: string; attemptNumber: number; at: string; reason: string }[];
}

export interface EpisodeTakes {
  ref: EpisodeRef;
  pipeline: string;
  stages: StageTakesReport[];
}

export interface EpisodeStatus {
  ref: EpisodeRef;
  pipeline: string;
  stages: StageStatusReport[];
  /** Where the stages' states come from: the journal, or the episode's files (avg-qwc). */
  source?: "journal" | "files";
  /** While a person's rejection of the unit's spec stands (ADR-0107), whatever stages the pipeline has. */
  hold?: SpecHold;
  /** The journals its work is written in that have taken three quarters of their room (ADR-0142). Absent while none has. */
  journals?: JournalRoom[];
}

/** A journal near its end, or at it: a person sets it aside. */
export interface JournalRoom { unit: string; bytes: number; room: number; state: "near" | "full" }

export interface ExecutionError {
  code:
    | "PIPELINE_UNRESOLVED"
    | "JOURNAL_UNREADABLE"
    /** It took the place of one set aside, and was merged with another copy of it (ADR-0142). */
    | "JOURNAL_MERGED"
    /**
     * The journal parsed cleanly but replay rejected it: an event names a
     * stage the pipeline does not declare, a lease id repeats, or a terminal
     * event closes an attempt that was never opened. The file is fine — the
     * journal and the pipeline definition disagree, which is a different
     * problem from a corrupt line and calls for a different response.
     */
    | "REPLAY_INVALID"
    | "STAGE_UNKNOWN"
    /**
     * The caller asked for something this build cannot compute as asked — a
     * `rerun-affected-downstream` plan with no `selectedStages` to propagate
     * staleness from (avg-qr4.3, task 9) — as distinct from `STAGE_UNKNOWN`,
     * which is asking for something that does not exist at all. Conflating
     * the two names the wrong fix: a caller told `STAGE_UNKNOWN` for an
     * argument it forgot would reasonably go looking for a typo in a stage id
     * that was never the problem.
     */
    | "MODE_UNSUPPORTED"
    /** An episode whose stages follow its files, and the files could not be read (avg-qwc). */
    | "EVIDENCE_UNREADABLE"
    /** The caller sent a value not of the form it must have (a `reviewOf`, #215); nothing was written. */
    | "INPUT_INVALID";
  message: string;
  /**
   * Set only when a hard error interrupts `rerun` partway through its list.
   * Whatever ran before the error — completed, blocked, or failed — is not
   * discarded; it is here instead of the caller's returned array. Not named
   * "completed": some of these outcomes may not be.
   */
  partialOutcomes?: StageOutcome[];
}

/** One stage as an episode's files show it (avg-qwc). */
export interface StageEvidenceVerdict {
  state: "pending" | "completed" | "awaiting_review" | "stale" | "failed";
  reason: string;
}

/**
 * Where an episode's stages come from when they are made by tools that write
 * files, not by claims: a spec-driven series episode (avg-qwc). Injected by
 * the composition roots, which know the studio's episodes; the runtime does not.
 */
export interface StageEvidence {
  /**
   * Whether this episode's stages, in this pipeline, follow its files rather
   * than the journal. Cheap: asked on every status. `stageIds` are the
   * pipeline's: evidence that does not know them all must say no.
   */
  appliesTo(input: { ref: EpisodeRef; episodeDir: string; stageIds: string[] }): boolean;
  /** Each stage's verdict, by stage id. */
  stages(input: { ref: EpisodeRef; episodeDir: string; operatorKey: string | null }): Promise<Record<string, StageEvidenceVerdict>>;
  /**
   * The files a decision on the stage is about, relative to the episode, for
   * a stage whose review is kept in the journal like any other (ADR-0099);
   * null for one that has none, or whose review is a file of its own.
   */
  reviewed?(stageId: string): string[] | null;
  /**
   * What accepts a stage as `stages` reads it (ADR-0126), whatever its state
   * now. Absent, nothing but its files. A stage of `reviewed` is a person's,
   * or the agent's, by its manifest, once somebody asked for its review or
   * decided on it: the service says so.
   */
  acceptance?(input: { stageId: string; episodeDir: string }): StageAcceptance;
}

export interface ExecutionServiceOptions {
  /** Root of the library tree episodes live under. */
  libraryRoot: string;
  /**
   * An episode whose stages follow its files (avg-qwc): `status` reads them
   * there. Claims and reviews keep the journal: the stages a dispatcher
   * performs write the same files, so the files stay the truth either way.
   * Absent, every episode's status follows the journal.
   */
  stageEvidence?: StageEvidence;
  /** Where the built-in pipeline manifests are, when not on the default path. */
  builtinPipelines?: string;
  /** Whether who asks names the pipeline themselves: what the unit declares is then not what it is run by, and need not be read. */
  isPipelineNamed?: boolean;
  dispatcher?: StageDispatcher;
  budget?: BudgetGuard;
  /**
   * Consulted for dependency acceptance. Its `approved` and `outstanding`
   * answers are authoritative; `no-record` falls through to the manifest rule,
   * which refuses where a dependency declares a review. So a gate can only
   * ever make the service stricter, never more permissive than having none —
   * see the dependency check in service.ts.
   */
  review?: ReviewGate;
  /** Recorded on every lease, so an expired one names who held it. */
  holder?: string;
  /**
   * The key human receipts are signed with (avg-qr4.3). Null or absent means
   * this composition cannot sign, so an operator review is refused rather than
   * written unsigned.
   */
  operatorKey?: string | null;
  /** How long a lease lasts. Defaults to the engine's default. */
  leaseTtlMs?: number;
  /**
   * How long a claim the operator takes for the agent lasts when the claim
   * does not say (#216, ADR-0068): the agent's work on an attended stage is
   * longer than a run's. Default two hours.
   */
  agentClaimTtlMs?: number;
  /** The longest such a claim may ask for. Default eight hours. */
  agentClaimMaxTtlMs?: number;
  /** Injected so tests can control time. */
  now?: () => Date;
  log?: (message: string) => void;
}
