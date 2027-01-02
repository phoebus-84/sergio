// ---------------------------------------------------------------------------
// The execution service
// ---------------------------------------------------------------------------
// One meaning for run/status/rerun, shared by every caller.
//
// Three paths each had their own: the CLI persisted nothing and printed an
// instruction, the gateway executed handlers and wrote artifacts, the agent
// described tools as executing and waiting. Meanwhile the engine built for this
// — leases, attempts, validated transitions — had no production callers at all.
//
// State comes from replaying the episode journal, never from which files happen
// to exist. The service writes through @studio/contracts' journal, which is the
// log replay reads; studio/runtime/src/journal/ is a separate, unwired
// implementation with a different vocabulary and must not be used here.
// ---------------------------------------------------------------------------

import { stat } from "node:fs/promises";
import * as path from "node:path";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { parseJournal, JOURNAL_FULL, JOURNAL_RELATIVE_PATH, LEDGER_BUSY, MOST_LINE, SET_ASIDE, appendJournalEvent, journalFull, textTooLong } from "@studio/contracts/src/journal.mjs";
import type { JournalEvent, JournalNotAdded } from "@studio/contracts/src/journal.mjs";
import { whyMerged } from "@studio/contracts/src/journal-aside.mjs";
import type { JournalSetAsideData } from "@studio/contracts/bindings/ts/journal-event.ts";
import { deriveExecutionState, leaseState, nextAttempt } from "@studio/contracts/src/execution-state.mjs";
import type { LeftBehind, StageAttempt, StageInstance } from "@studio/contracts/src/execution-state.mjs";
import { appendDecision } from "@studio/contracts/src/budget.mjs";
import { buildGateReview, deriveGateState, governingReview, hashArtifacts, reviewOfTake, REVIEW_EVENT_FOR, REVIEW_OF_PATTERN } from "@studio/contracts/src/gate-review.mjs";
import { peopleOf, type People } from "@studio/contracts/src/people.mjs";
import { canonicalJson, signReceipt, planHashOf } from "@studio/contracts/src/receipt.mjs";
import { UNDECIDED, deriveTakes, buildTakeSelection } from "@studio/contracts/src/takes.mjs";
import { realPlaceWithin } from "@studio/contracts/src/path-guard.mjs";
import type { ArtifactHash, GateReview } from "@studio/contracts/src/gate-review.mjs";
import { expandOutputs, preserveCandidate, verifyCandidate, materialize, removeDisplaced, notAStages, leftAsTheyWere, pathsOf, driftOf, quickDriftOf, currentFilesOf, whoseInPlace, whyNotInPlace, whyNot, keepEdits, saidKept, revisionIn, type KeptEdit, type Left, type Replacing, type Stuck } from "./takes.js";
import { PipelineUntold, resolvePipeline } from "../pipeline/resolver.js";
import { createDefaultLoader } from "../pipeline/fs-loader.js";
import type { ResolvedPipeline, ResolvedStage } from "../pipeline/types.js";
import { addPin, describePins, pinStaleness, removePin, renewPin, verifyPins } from "./pins.js";
import type { PinActor, PinGuards, PinRefusal, PinReport } from "./pins.js";
import type { PinChange, SourcePin, SourceRef } from "@studio/contracts/src/source-pins.mjs";
import { ok, err, type Result } from "../result.js";
import { StageStateMachine, LeaseError, attemptsSinceLastSuccess } from "../engine/state-machine.js";
import { DEFAULT_ENGINE_CONFIG, type StageInstance as EngineStageInstance } from "../engine/types.js";
import { FileLock } from "../ports/file-lock.js";
import { currentRetryGrant, retryBinding } from "./retry-grant.js";
import { declaredOutputsProblem } from "./declared-outputs.js";
import { provenBy } from "./pairings.js";
import { acceptanceOf, REVIEW_SATISFIED_BY } from "./journal-review-gate.js";
import { decisionTime, isSpecSentBack, journalLines, personsRejection } from "@studio/contracts/src/spec-hold.mjs";
import { attemptDecided, SPEC_STAGE, specHold, specUnderReview, type SpecHold } from "./spec-hold.js";
import { journalsNear } from "./journal-room.js";
import { stalenessOf } from "./staleness-report.js";
import { wasEverRejected } from "./unasked-review.js";
import { pipelineSurelyOf, unreadDeclaration } from "../pipeline/declared.js";
// Loaded, it says the judge that what a stage writes for the agent is asked by (ADR-0136).
import "../pipeline/who-decides.js";
import { planRerun } from "../rerun/index.js";
import type { RerunMode, RerunPlan } from "../rerun/index.js";
import { propagate } from "../staleness/index.js";
import type {
  EpisodeRef, EpisodeStatus, ExecutionError, ExecutionServiceOptions, StageStatusReport,
  StageState, CompleteInput, DispatchContext, StageOutcome, ReviewVerdict, ReviewInput, Principal, ReviewContext,
  OutcomeStatus, SelectInput, EpisodeTakes, StageTakesReport, StageReasonCode, BudgetRefusal, ClaimKind, ClaimOptions,
  StageAcceptance, StageEvidenceVerdict, StageReviewReport,
} from "./types.js";
import { readHeldText } from "@studio/contracts/src/held-files.mjs";
import { whyNotRead } from "@studio/contracts/src/regular-file.mjs";

/** A pipeline as resolved, with what of its folders is there and could not be read as a manifest. */
/** What a decision says, as one text: all but when it was signed. Null for one that names nothing it was shown. */
const saidOf = (decision: object): string | null => {
  const { at: _at, signature: _signature, ...said } = decision as Record<string, unknown>;
  return typeof said.reviewOf === "string" ? canonicalJson(said) : null;
};
type Resolved = ResolvedPipeline & { unread: readonly string[] };

/** Why a stage may not run: the sentence, and its code (#218). */
interface Refusal {
  code: StageReasonCode;
  reason: string;
}

/** Why a completed stage is stale. `marked`: the journal says so, rather than a pinned source's hashes. */
interface Staleness { reason: string; marked: boolean }

/**
 * The completed stages that no longer describe what they depend on, and why,
 * by `stalenessOfStage`.
 *
 * One answer for `status`, which reports it of the stage, and for a claim,
 * which refuses the stage's dependents for it: the two disagreeing is how
 * "stale" came to be a word on a report that nothing acted on. A stage that
 * never completed has nothing to be stale about.
 */
function staleStages(
  events: readonly JournalEvent[],
  stages: ResolvedStage[],
  derived: Map<string, { status: string }>,
  pinned: Map<string, string>,
  people: People,
): Map<string, Staleness> {
  const stale = new Map<string, Staleness>();
  for (const stage of stages) {
    const id = stage.definition.id;
    if (derived.get(id)?.status !== "completed") continue;
    const staleness = stalenessOfStage(events, id, pinned, people);
    if (staleness) stale.set(id, staleness);
  }
  return stale;
}

/**
 * The refusal of a stage held by a stale stage it depends on, or null: one
 * sentence, naming that stage, and one code, `stale-upstream`, whatever the
 * held stage's own state (pending, failed, completed, stale itself). Shared
 * by `whyBlocked`, a claim of finished work and `status`, so a claim is
 * refused for it exactly where the status says so.
 *
 * The stale stage itself is not held by this (its own dependencies are what
 * this asks about), so the way out is always open: run it again. A reviewed
 * stage that the journal marked stale has a second one, because a grant that
 * lands after the mark reads as the operator accepting it as it stands.
 */
function heldByStale(
  stage: ResolvedStage, stages: ResolvedStage[], stale: Map<string, Staleness>,
): Refusal | null {
  const stageId = stage.definition.id;
  for (const depId of stage.definition.dependsOn ?? []) {
    const staleness = stale.get(depId);
    if (!staleness) continue;
    const reviewed = stages.find((s) => s.definition.id === depId)?.definition.gates.review !== "none";
    return {
      code: "stale-upstream",
      reason: `"${stageId}" cannot run: ${staleness.reason}; run "${depId}" again first` +
        (staleness.marked && reviewed ? `, or have it approved as it stands` : ""),
    };
  }
  return null;
}

/**
 * The stage upstream whose change marked `stageId` stale after the claim
 * `leaseId` was taken, or null: the trigger of the first `staleness-marked`
 * naming it that comes after the claim's `stage-leased`.
 */
function changedSinceClaim(events: readonly JournalEvent[], stageId: string, leaseId: string): string | null {
  const leased = events.findIndex((e) => e.type === "stage-leased" &&
    (e.data as { stageId?: string; leaseId?: string } | undefined)?.stageId === stageId &&
    (e.data as { leaseId?: string } | undefined)?.leaseId === leaseId);
  if (leased < 0) return null;
  for (const event of events.slice(leased + 1)) {
    if (event.type !== "staleness-marked") continue;
    const data = event.data as { trigger?: string; affected?: { stageId: string }[] } | undefined;
    if ((data?.affected ?? []).some((a) => a.stageId === stageId)) return data?.trigger ?? "a stage upstream";
  }
  return null;
}

/** Whether two takes are the same files with the same bytes. */
function sameFiles(a: ArtifactHash[], b: ArtifactHash[]): boolean {
  if (a.length !== b.length) return false;
  const hashes = new Map(a.map((d) => [d.path, d.sha256]));
  return b.every((d) => hashes.get(d.path) === d.sha256);
}

/** What `claimInternal` hands back: the outcome, plus what a caller needs to perform the stage. */
interface ClaimInternal {
  outcome: StageOutcome;
  /** The selected stage. Absent when nothing was selected. */
  stage?: ResolvedStage;
  /** Ready for dispatch, with `attemptNumber` set. Absent when nothing was selected. */
  ctx?: DispatchContext;
  episodeDir: string;
}

/**
 * The refusal a composition with no budget guard earns.
 *
 * Shared by `claimInternal` and `status` so the two say the same sentence
 * about the same stage.
 */
function noBudgetGuardRefusal(stageId: string): string {
  return `no budget guard is configured, so "${stageId}" may not spend`;
}

/** The refusal a budget guard's "no" becomes — the same sentence from `claim` and `status`. */
function budgetRefusal(stageId: string, message: string): string {
  return `budget refused "${stageId}": ${message}`;
}

/** The guard's refusal as an answer carries it, its sentence apart: undefined for one by a code an answer has no word for. */
const budgetRefusalSaid = ({ code, level, file }: Omit<BudgetRefusal, "code"> & { code: string }): BudgetRefusal | undefined =>
  (code === "BUDGET_EXHAUSTED" || code === "BUDGET_UNREADABLE" ? { code, ...(level ? { level } : {}), ...(file ? { file } : {}) } : undefined);

/** The refusal a stage at its retry limit earns — the same sentence from `claim` and `status`. */
function retryLimitRefusal(stageId: string, failures: number, limit: number): string {
  return `"${stageId}" has failed ${failures} time(s) in a row, ` +
    `reaching its retry limit of ${limit}; it will not be retried ` +
    `automatically. An operator may grant one further attempt with vpr retry; ` +
    `only a successful attempt clears the failure count`;
}

/**
 * What a claim of a stage in this replayed state would be (#235): its first
 * run, a retry of an attempt that failed or lapsed, or a rerun of finished
 * work. Null while it runs.
 */
function claimKindOf(instance: { status: string; attempts: { outcome?: string }[] }): ClaimKind | null {
  if (instance.status === "running") return null;
  if (instance.status === "completed") return "rerun";
  // A claim given back (#237) is not a try: a stage whose only claims were given back is run for the first time.
  return instance.attempts.every((a) => a.outcome === "released") ? "first" : "retry";
}

/** Whether an `approval-granted` line is an approval here: in a shared channel a person's is when it is shown to be of somebody who decides there. */
const isApproval = (event: JournalEvent, people: People): boolean =>
  !people.shared || (event.data as { origin?: string } | undefined)?.origin !== "human" || people.standingOf(event.data).permits === true;

/**
 * Why a completed stage is stale, or null (avg-qr4.3, avg-7zp.5): a
 * `staleness-marked` naming it that came after both its last completion and
 * its last approval (`marked`), or a pinned source that changed under it.
 * Shared by `status` and a claim's refusal (#235), so the two say the same.
 */
function stalenessOfStage(events: readonly JournalEvent[], id: string, pinned: Map<string, string>, people: People): Staleness | null {
  // Reverse loops rather than `Array.prototype.findLastIndex`: that needs
  // `lib: es2023`, which this tsconfig does not declare.
  const last = (test: (e: JournalEvent) => boolean): number => {
    for (let i = events.length - 1; i >= 0; i--) if (test(events[i]!)) return i;
    return -1;
  };
  const of = (type: string) => last((e) => e.type === type && (e.data as { stageId?: string })?.stageId === id);
  const marked = last((e) => e.type === "staleness-marked" &&
    ((e.data as { affected?: { stageId: string }[] })?.affected ?? []).some((a) => a.stageId === id));
  // In a shared channel an approval that does not count ends nothing.
  const approved = last((e) => e.type === "approval-granted" && (e.data as { stageId?: string })?.stageId === id && isApproval(e, people));
  if (marked > of("stage-completed") && marked > approved) {
    const { trigger, removed } = (events[marked]!.data ?? {}) as { trigger?: string; removed?: boolean };
    return {
      marked: true,
      reason: trigger?.startsWith("pin:")
        ? `"${id}" is stale: source pin "${trigger.slice(4)}" was ${removed ? "removed" : "renewed"} after it ran`
        : `"${id}" is stale: an upstream stage changed after it ran`,
    };
  }
  const pin = pinned.get(id);
  return pin === undefined ? null : { marked: false, reason: `"${id}" is stale: ${pin}` };
}

/** How long `select()` holds a stage's lock: enough to verify and copy a large take. */
const SELECT_LOCK_TTL_MS = 10 * 60_000;

/**
 * How long `review()` holds a stage's lock: it hashes the take's files under
 * it (#215), and a take can be a rendered video.
 */
const REVIEW_LOCK_TTL_MS = SELECT_LOCK_TTL_MS;

/**
 * How long a claim the operator takes for the agent lasts (#216, ADR-0068):
 * the agent's work on an attended stage (a film's development, say) runs
 * longer than a dispatch, and no claim is renewed yet. Bounded both ways: a
 * claim nobody finishes still lapses, the same day.
 */
export const DEFAULT_AGENT_CLAIM_TTL_MS = 2 * 60 * 60 * 1000;
export const DEFAULT_AGENT_CLAIM_MAX_TTL_MS = 8 * 60 * 60 * 1000;
export const MIN_AGENT_CLAIM_TTL_MS = 60 * 1000;
/** The longest a timer waits, and so the longest any claim may last: about 24.8 days. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** Whether `ms` is a claim's life this service can keep: whole milliseconds, a minute at least, a timer's at most. */
const isClaimLength = (ms: number): boolean =>
  Number.isSafeInteger(ms) && ms >= MIN_AGENT_CLAIM_TTL_MS && ms <= MAX_TIMER_MS;

/**
 * The longest a claim taken for the agent may last, read from its setting
 * (`AVG_AGENT_CLAIM_MAX_TTL_MS`, gateway and CLI alike). A value that is not
 * a whole number of milliseconds, of a minute at least and a timer's at most,
 * is not used: the default is, and `warning` says why, for the caller to say
 * once.
 */
export function agentClaimMaxTtl(raw: string | undefined): { ms: number; warning?: string } {
  if (raw === undefined || raw.trim() === "") return { ms: DEFAULT_AGENT_CLAIM_MAX_TTL_MS };
  const ms = Number(raw);
  if (isClaimLength(ms)) return { ms };
  return {
    ms: DEFAULT_AGENT_CLAIM_MAX_TTL_MS,
    warning:
      `AVG_AGENT_CLAIM_MAX_TTL_MS is "${raw}", which is not a whole number of milliseconds between ` +
      `${MIN_AGENT_CLAIM_TTL_MS} and ${MAX_TIMER_MS}; a claim taken for the agent lasts at most ` +
      `${DEFAULT_AGENT_CLAIM_MAX_TTL_MS} ms instead`,
  };
}

/**
 * What a review of a take is about now (#215), from the digests its record
 * holds and the drift found in its files: a changed file is hashed again, so
 * the value names the bytes there now. Null when a file cannot be read: no
 * decision can be signed on it. Cheap where nothing drifted, which is what
 * lets the polled `status` say it.
 */
async function reviewOfNow(
  episodeDir: string, take: { attemptNumber: number; outputs: ArtifactHash[] }, drift: { path: string; kind: string }[],
): Promise<string | null> {
  if (drift.some((d) => d.kind === "missing")) return null;
  let files = take.outputs;
  const changed = drift.map((d) => d.path);
  if (changed.length > 0) {
    try {
      const fresh = new Map((await hashArtifacts(episodeDir, changed)).map((f) => [f.path, f.sha256]));
      files = take.outputs.map((o) => ({ path: o.path, sha256: fresh.get(o.path) ?? o.sha256 }));
    } catch {
      return null;
    }
  }
  return reviewOfTake(take.attemptNumber, files);
}

/**
 * What claims of a stage kept of what somebody had changed of its files
 * `paths`, since it last completed or a take of it was chosen: by the claim that
 * is completed, or by one given back or failed before it, which said it.
 */
function keptByClaims(events: readonly JournalEvent[], stageId: string, paths: readonly string[]): KeptEdit[] {
  const kept = new Map<string, KeptEdit>();
  for (const event of events) {
    const { stageId: of, change, path: file, previous } = event.data as { stageId?: string; change?: string; path?: string; previous?: string | null };
    if ((event.type === "stage-completed" || event.type === "take-selected") && of === stageId) kept.clear();
    if (event.type !== "file-changed" || change !== "kept" || event.correlationId !== undefined || !file || !previous || !paths.includes(file)) continue;
    kept.set(`${previous} ${file}`, { path: file, id: previous });
  }
  return [...kept.values()];
}

/** Who accepts a stage: what its manifest asks, or a person for a spec one of them sent back, whatever it asks (ADR-0107). */
const acceptedNow = (stage: ResolvedStage, hold: SpecHold | null): StageAcceptance =>
  hold && stage.definition.id === SPEC_STAGE ? { by: "person" } : acceptanceOf(stage.definition.gates.review);

export class ExecutionService {
  constructor(private readonly options: ExecutionServiceOptions) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** Whose decisions count in the unit's channel, or its film (ADR-0127): every reader of a person's decision here asks this. */
  private people(ref: EpisodeRef): People {
    return peopleOf(this.options.libraryRoot, ref.channel, {
      key: this.options.operatorKey ?? null, ...(this.options.log ? { warn: this.options.log } : {}),
    });
  }

  /** The same, for a replay: whether a stage was taken for the agent by a person of the channel. */
  private whose(ref: EpisodeRef): { people: People; episode: string } {
    return { people: this.people(ref), episode: episodeSlug(ref) };
  }

  /**
   * What the review gate is told of the unit, and of the pipeline its stages
   * are judged by (ADR-0135). It is the unit's own only when everything that
   * says so was read: with a declaration or a manifest that is there and could
   * not be, what was found may ask less than what the library says, and every
   * review asked for holds.
   */
  private reviewContext(ref: EpisodeRef, pipeline: string, resolved: Resolved): ReviewContext {
    const root = path.resolve(this.options.libraryRoot);
    const said = pipelineSurelyOf(root, ref);
    // From the library's top, and never where the engine is on the machine.
    const manifests = resolved.unread.map((file) => {
      const inside = path.relative(root, file);
      return inside.startsWith("..") || path.isAbsolute(inside) ? `${path.basename(file)} of the engine's own` : inside;
    });
    const unread = [...said.unread, ...manifests];
    if (unread.length === 0) return { episode: episodeSlug(ref), own: said.name === pipeline };
    // Of a pipeline that is another's whatever those files say, nothing they hold is the reason.
    return { episode: episodeSlug(ref), own: false, ...(said.name === null || said.name === pipeline ? { unread } : {}) };
  }

  private episodeDir(ref: EpisodeRef): string {
    return episodePath(this.options.libraryRoot, ref.channel, ref.series, ref.episode);
  }

  /** `status` for an episode whose stages follow its files (avg-qwc). */
  private async statusFromFiles(
    ref: EpisodeRef, pipeline: string, stages: ResolvedStage[], episodeDir: string,
  ): Promise<Result<EpisodeStatus, ExecutionError>> {
    let verdicts: Record<string, { state: StageState; reason: string }>;
    try {
      verdicts = await this.options.stageEvidence!.stages({ ref, episodeDir, operatorKey: this.options.operatorKey ?? null });
    } catch (e) {
      return err({ code: "EVIDENCE_UNREADABLE", message: `${episodeSlug(ref)}: its files cannot be read: ${e instanceof Error ? e.message : String(e)}` });
    }
    const of = (id: string) => verdicts[id] ?? { state: "pending" as const, reason: "the episode's files say nothing about this stage" };
    const reports: StageStatusReport[] = stages.map((stage) => {
      const id = stage.definition.id;
      const verdict = of(id);
      const dependsOn = stage.definition.dependsOn ?? [];
      return {
        stageId: id,
        name: stage.definition.name,
        status: verdict.state === "failed" ? "failed" : verdict.state === "pending" ? "pending" : "completed",
        attempts: 0,
        outputArtifacts: [],
        lease: { state: "none" },
        dependenciesMet: dependsOn.every((d) => of(d).state === "completed"),
        state: verdict.state,
        stateReason: verdict.reason,
        acceptance: this.options.stageEvidence!.acceptance?.({ stageId: id, episodeDir }) ?? { by: "files" },
        dependsOn,
        produces: (stage.definition.produces ?? []).map((artifact) => artifact.label),
      };
    });
    const hold = await this.reviewsOfFiles(ref, stages, reports, episodeDir);
    return ok({ ref, pipeline, stages: reports, source: "files", ...(hold ? { hold } : {}), ...(await journalsNear(this.options.libraryRoot, ref, episodeDir)) });
  }

  /**
   * Say where the review of each stage that has one stands (ADR-0099). A
   * stage nobody was asked about, or decided on, keeps the state its files
   * give it, as before a decision could be made; one that was is accepted
   * only while the approval holds. The stages after it keep what their files
   * show: that is there whatever is decided, and only `dependenciesMet` says
   * that what they are built on is not accepted.
   */
  private async reviewsOfFiles(ref: EpisodeRef, stages: ResolvedStage[], reports: StageStatusReport[], episodeDir: string): Promise<SpecHold | null> {
    const events = await this.readJournal(episodeDir);
    const hold = await this.holdOf(ref, stages, events.ok ? events.value : null);
    const waiting = new Set<string>();
    for (const [i, stage] of stages.entries()) {
      const paths = this.options.stageEvidence!.reviewed?.(stage.definition.id);
      // A person's rejection of the spec stands whatever the pipeline asks of it now (ADR-0107).
      const sentBack = stage.definition.id === SPEC_STAGE ? hold : null;
      if (!paths || (stage.definition.gates.review === "none" && !sentBack)) continue;
      const report = reports[i]!;
      const review = events.ok
        ? await this.reviewOfFiles(ref, stage, stages.map((s) => s.definition.id), episodeDir, paths, events.value)
        : { state: "invalid" as const, files: [], reason: events.error.message, reasonCode: "journal-unreadable" as const };
      report.review = review;
      // Nobody asked and nobody decided: its files alone complete it.
      if (sentBack || review.state !== "unreviewed") report.acceptance = acceptedNow(stage, sentBack);
      // Said whatever the files show of the spec: one sent back, then half rewritten, holds all the same.
      if (sentBack) report.hold = sentBack;
      if (report.state !== "completed" || (!sentBack && (review.state === "unreviewed" || review.state === "approved"))) continue;
      report.state = "awaiting_review";
      report.stateReasonCode = "review";
      report.stateReason = `"${stage.definition.id}" ${
        review.state === "requested" ? "is awaiting review"
          : review.state === "rejected" ? `was sent back: ${review.note ?? "no note given"}`
          : review.reason ?? "was sent back by a person, and no person has approved it since"}. ${sentBack
        ? `What was built before stays; ${sentBack.stages.map((id) => `"${id}", `).join("")}and the tools that build and render are held until a person approves it`
        : "What the files show of the later stages stands: the later stages are not held for it, nor are the tools that build and render"}`;
      waiting.add(stage.definition.id);
    }
    for (const report of reports) {
      if (report.dependsOn.some((id) => waiting.has(id))) report.dependenciesMet = false;
    }
    return hold;
  }

  /** What a spec sent back holds of the unit (ADR-0107); `events` null: a journal the service could not read strictly, read for this alone. */
  private async holdOf(ref: EpisodeRef, stages: ResolvedStage[], events: JournalEvent[] | null): Promise<SpecHold | null> {
    const asked = { libraryRoot: this.options.libraryRoot, ref, stages, people: this.people(ref) };
    // Not readable at all: the status says so already, in the stage's review.
    return events ? specHold({ ...asked, events }) : specHold(asked).catch(() => null);
  }

  /** The person's rejection of the unit's spec that stands, or null (ADR-0107). */
  private rejectionOf(ref: EpisodeRef, episodeDir: string): GateReview | null {
    try {
      return personsRejection(journalLines(episodeDir), { unit: episodeSlug(ref), people: this.people(ref) });
    } catch {
      // A journal that cannot be read at all: the reading below refuses for it.
      return null;
    }
  }

  /** Where the review of one stage's files stands, from the journal and the files as they are now. */
  private async reviewOfFiles(
    ref: EpisodeRef, stage: ResolvedStage, stageIds: string[], episodeDir: string, paths: string[], events: JournalEvent[],
  ): Promise<StageReviewReport> {
    const stageId = stage.definition.id;
    const people = this.people(ref);
    let now: ArtifactHash[] = [];
    let unread: string | null = null;
    try {
      now = await hashArtifacts(episodeDir, paths);
    } catch (e) {
      unread = e instanceof Error ? e.message : String(e);
    }
    const about = {
      ...(unread ? {} : { reviewOf: reviewOfTake(this.attemptOf(events, stageIds, stageId, ref), now) }),
      files: now.map(({ path: file, sha256 }) => ({ path: file, revision: sha256.slice(0, 16) })),
    };
    const gate = await deriveGateState(events, stageId, episodeDir, { people, planHash: planHashOf(stage.definition), episode: episodeSlug(ref) });
    if (gate.state === "none") return { state: "unreviewed", ...about };
    const governing = governingReview(events, stageId, { people, episode: episodeSlug(ref) });
    const last = (governing.event ?? governing.passed?.event)!;
    const record = last.data as unknown as GateReview;
    if (gate.state === "requested") {
      return { state: "requested", ...about, at: gate.at ?? last.at, origin: gate.origin ?? "agent", ...(record.note ? { note: record.note } : {}) };
    }
    const said = {
      ...about,
      ...(record.decision === "approved" || record.decision === "rejected" ? { decision: record.decision } : {}),
      at: record.at ?? last.at,
      ...(record.origin ? { origin: record.origin } : {}),
      ...(record.note ? { note: record.note } : {}),
      ...(gate.who ? { who: gate.who } : {}),
    };
    if (gate.state === "unverifiable") return { state: "unverifiable", ...said, reason: `has a decision that cannot be verified: ${gate.reason}`, reasonCode: gate.code!, detail: gate.reason! };
    // A decision is about the bytes it was made on: one that is what it says
    // it is, on other bytes, is told from one that never held.
    const made = new Map((record.binding?.outputs ?? []).map((o) => [o.path, o.sha256]));
    const same = !unread && made.size === now.length && now.every((o) => made.get(o.path) === o.sha256);
    const genuine = record.origin !== "human" || (people.standingOf(record).permits === true && record.episode === episodeSlug(ref));
    if (!same && genuine) {
      return { state: "changed", ...said, reason: `changed since it was ${record.decision === "rejected" ? "sent back" : "approved"}: it is to be read again`, reasonCode: "files-changed" };
    }
    if (gate.state === "invalidated") return { state: "invalid", ...said, reason: `has a decision that does not hold: ${gate.reason}`, reasonCode: gate.code!, detail: gate.reason! };
    if (gate.state === "approved" && !(REVIEW_SATISFIED_BY[stage.definition.gates.review] ?? []).includes(gate.origin ?? "agent")) {
      return { state: "invalid", ...said, reason: `requires ${stage.definition.gates.review} review, and the approval on record is from ${gate.origin ?? "agent"}`, reasonCode: "reviewer" };
    }
    return { state: gate.state, ...said, ...(gate.reason ? { reason: gate.reason } : {}) };
  }

  /** The attempt a stage of files stands on: the journal's, when a claim made one; 0 when its files were written by no claim. */
  private attemptOf(events: JournalEvent[], stageIds: string[], stageId: string, ref: EpisodeRef): number {
    const selected = deriveTakes(events, stageIds, { people: this.people(ref), episode: episodeSlug(ref) }).get(stageId)?.selected ?? null;
    return attemptDecided(selected, this.attemptsIn(events, stageIds, stageId, ref));
  }

  /** A stage's attempts, as the journal replays them; none when it does not. */
  private attemptsIn(events: JournalEvent[], stageIds: string[], stageId: string, ref: EpisodeRef): StageInstance["attempts"] {
    try {
      return deriveExecutionState(events, stageIds, this.now(), this.whose(ref)).get(stageId)?.attempts ?? [];
    } catch {
      return [];
    }
  }

  /**
   * The lock the state machine arbitrates a stage with.
   *
   * Built here rather than inline so the service's injected clock governs the
   * lockfile's expiry as well as replay's. On the wall clock they disagree: a
   * caller that moves `now` past a lease's TTL sees replay call the attempt
   * timed out while the lockfile it left behind is still live, and the stage
   * stays unclaimable until real time catches up.
   */
  private lock(episodeDir: string): FileLock {
    return new FileLock(path.join(episodeDir, ".locks"), () => this.now().getTime());
  }

  /** Resolve the pipeline, failing rather than guessing when it cannot be read. */
  protected async resolve(pipeline: string, ref: EpisodeRef): Promise<Result<Resolved, ExecutionError>> {
    // What says which pipeline the unit runs and cannot be read is never taken for a file that is not there: nothing is judged or run by another (ADR-0139).
    const unread = this.options.isPipelineNamed ? null : unreadDeclaration(path.resolve(this.options.libraryRoot), ref);
    if (unread) return err({ code: "PIPELINE_UNRESOLVED", message: unread.message });
    try {
      // A loader per call, reading only the folders where pipelines live for
      // this unit (#253): nothing is kept, so a pipeline edited in the
      // library is the one the next call reads.
      const loader = createDefaultLoader(
        this.options.libraryRoot,
        this.options.builtinPipelines || undefined,
        ref,
      );
      const resolved = await resolvePipeline(loader, pipeline);
      if (!resolved || resolved.stages.length === 0) {
        return err({ code: "PIPELINE_UNRESOLVED", message: `Pipeline "${pipeline}" resolved to no stages` });
      }
      return ok({ ...resolved, unread: loader.unread });
    } catch (e) {
      if (e instanceof PipelineUntold) return err({ code: "PIPELINE_UNRESOLVED", message: e.message });
      return err({
        code: "PIPELINE_UNRESOLVED",
        message: `Pipeline "${pipeline}" could not be resolved: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  /**
   * Read the journal strictly.
   *
   * A malformed line is surfaced, not skipped: this log is the only record of
   * what ran, so a line nobody can read is a gap in the history rather than a
   * cosmetic problem.
   */
  protected async readJournal(episodeDir: string): Promise<Result<JournalEvent[], ExecutionError>> {
    const file = path.join(episodeDir, JOURNAL_RELATIVE_PATH);
    let contents: string;
    try {
      contents = await readHeldText("journal", file);
    } catch (e) {
      // Absent is a new episode. Anything else — a permissions error, an
      // unreadable mount, a directory sitting where the file should be — is
      // a real failure and must not be reported as "everything pending":
      // that would be the same file-existence inference this module exists
      // to remove, just inverted (absence of a readable file taken as
      // affirmative evidence of state).
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
        return ok([]); // No journal yet is a new episode, not a broken one.
      }
      return err({
        code: "JOURNAL_UNREADABLE",
        message: `Journal for this episode could not be read: ${whyNotRead(e)}`,
      });
    }
    try {
      const events = parseJournal(contents, { strict: true });
      // One that took the place of another and was merged with it says twice, or in no order, what is in force.
      const merged = whyMerged(events, this.now());
      return merged === null ? ok(events) : err({ code: "JOURNAL_MERGED", message: merged });
    } catch (e) {
      return err({
        code: "JOURNAL_UNREADABLE",
        message: `Journal for this episode could not be read: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  /**
   * Each stage's place in the episode, as a claim by `opts.principal` would
   * see it (#218): to the operator, a stage that declares `autopilot: false`
   * and has nothing else holding it reads `runnable`; to the agent (the
   * default), `blocked` by attendance.
   */
  async status(
    ref: EpisodeRef, pipeline: string, opts: { principal?: Principal } = {},
  ): Promise<Result<EpisodeStatus, ExecutionError>> {
    const principal = opts.principal ?? "agent";
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;

    const episodeDir = this.episodeDir(ref);
    if (this.options.stageEvidence?.appliesTo({ ref, episodeDir, stageIds: resolved.value.stages.map((s) => s.definition.id) })) {
      return this.statusFromFiles(ref, pipeline, resolved.value.stages, episodeDir);
    }
    const events = await this.readJournal(episodeDir);
    if (!events.ok) return events;

    const stages = resolved.value.stages;
    const stageIds = stages.map((s) => s.definition.id);
    const now = this.now();

    let derived;
    try {
      derived = deriveExecutionState(events.value, stageIds, now, this.whose(ref));
    } catch (e) {
      return err({
        code: "REPLAY_INVALID",
        message: `Journal and pipeline disagree: ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    // One review verdict per dependency per `status()` call, shared by every
    // stage in the loop below. See `whyBlocked`.
    const verdicts = new Map<string, ReviewVerdict>();
    // Which episode a human receipt must be signed for (avg-qr4.3 final review).
    const reviewCtx = this.reviewContext(ref, pipeline, resolved.value);

    // Which take each stage stands on (avg-qr4.6). Polled, so its files are
    // compared by `quickDriftOf` (#232): stat-ed, and hashed only when
    // modified since the take was recorded; except a stage that waits for its
    // review, whose every file is read through its remembered digest (#215).
    const takes = deriveTakes(events.value, stageIds, {
      people: this.people(ref), episode: episodeSlug(ref),
    });

    // Shared material this episode pinned (avg-7zp.5): a changed source makes
    // the stages that read it, and their downstream, stale. Read-only — stat
    // first, hash only what moved.
    const pinned = await pinStaleness(this.options.libraryRoot, ref, episodeDir, resolved.value);
    // Which completed stages are stale, computed once: the report below says
    // so of the stage itself, and `whyBlocked` refuses its dependents for it.
    const stale = staleStages(events.value, stages, derived, pinned, this.people(ref));
    // What a spec sent back holds (ADR-0107), read once: said of the `spec`
    // stage, and what refuses the stages it holds.
    const hold = await this.holdOf(ref, stages, events.value);

    // The budget guard's verdict, as a claim asks it below the gates: a read
    // since avg-91o (the spend is reserved by the paid call itself), so a
    // polled status mints nothing by asking.
    const budgetRefusalOf = async (
      stage: ResolvedStage, attemptNumber: number,
    ): Promise<{ reason: string; code: StageReasonCode; budget?: BudgetRefusal } | null> => {
      if (!this.options.budget) return { reason: noBudgetGuardRefusal(stage.definition.id), code: "budget" };
      try {
        const permitted = await this.options.budget.maySpend(stage, { episodeDir, ref, attemptNumber, log: () => {} });
        if (permitted.ok) return null;
        const said = budgetRefusalSaid(permitted.error);
        return { reason: budgetRefusal(stage.definition.id, permitted.error.message), code: "budget", ...(said ? { budget: said } : {}) };
      } catch (e) {
        return { reason: budgetRefusal(stage.definition.id, e instanceof Error ? e.message : String(e)), code: "budget" };
      }
    };

    const reports: StageStatusReport[] = [];
    for (const stage of stages) {
      const instance = derived.get(stage.definition.id)!;
      const held = leaseState(instance, now);
      // The open claim's id, to the operator alone (#216): it is what gives a
      // claim back, and the operator closes any claim of an attended stage.
      const openId = principal === "operator" && held.state === "live"
        ? instance.attempts.find((a) => a.outcome === undefined)?.leaseId
        : undefined;
      const lease = openId ? { ...held, leaseId: openId } : held;
      const depsMet = dependenciesMet(stage, derived);
      // Only a stage that has not run yet has a question to ask: the rest are
      // described by what the journal already recorded.
      let stateReason: string | null = null;
      let stateReasonCode: StageReasonCode | null = null;
      let refusedBudget: BudgetRefusal | undefined;
      if (instance.status === "pending") {
        try {
          const refusal = await this.whyBlocked(stage, stages, derived, stale, episodeDir, reviewCtx, hold, verdicts, principal);
          stateReason = refusal?.reason ?? null;
          stateReasonCode = refusal?.code ?? null;
        } catch (e) {
          // An injected gate that throws instead of returning a verdict used
          // to escape `status` as an unhandled rejection. Every other failure
          // here is a typed refusal, and this is the read-only path a CLI
          // polls: a gate nobody can get an answer out of is a stage nobody
          // should be told is runnable, not a crash in the poller.
          stateReason =
            `"${stage.definition.id}" cannot be judged: its review gate failed: ` +
            `${e instanceof Error ? e.message : String(e)}`;
          stateReasonCode = "review";
        }
        // The budget guard, which `claimInternal` asks below the gates above.
        // Ordered after `whyBlocked` so both paths name the same first
        // problem, and so this never masks a dependency or review refusal.
        // Its verdict is asked for too, since avg-91o made `maySpend` a
        // read: the spend is reserved by the paid call itself, so a polled
        // status no longer mints anything by asking.
        if (!stateReason) {
          const refused = await budgetRefusalOf(stage, nextAttempt(instance));
          if (refused) ({ reason: stateReason, code: stateReasonCode, budget: refusedBudget } = refused);
        }
      }

      let state: StageState;
      if (instance.status === "completed") {
        // Staleness wraps the review question rather than replacing it: a
        // stage a `staleness-marked` outruns since it both last ran AND last
        // won an approval is stale regardless of what the review gate would
        // say about it — the gate answers "did this get accepted", not
        // "does that acceptance still describe what it depends on".
        const staleness = stale.get(stage.definition.id);
        const unasked = stage.definition.gates.review === "none" && !(hold && stage.definition.id === SPEC_STAGE);
        if (staleness) {
          state = "stale";
          stateReasonCode = "stale";
          stateReason = staleness.reason;
        } else if (unasked && !reviewCtx.unread && !(reviewCtx.own && wasEverRejected(events.value, stage.definition.id))) {
          state = "completed";
        } else {
          // avg-qr4.3 defined what an approval is, so status no longer has to
          // guess: ask the gate, as a dependent would — through the same memo,
          // so a dependent judged below reuses this answer.
          let verdict = verdicts.get(stage.definition.id);
          if (!verdict && this.options.review) {
            try {
              verdict = await this.options.review.isOutstanding(stage.definition.id, episodeDir, stage, reviewCtx);
              verdicts.set(stage.definition.id, verdict);
            } catch (e) {
              // Same reasoning as the `whyBlocked` catch above: a gate that
              // throws is a stage nobody can call accepted, not a crash in
              // the poller.
              stateReason =
                `"${stage.definition.id}" cannot be judged: its review gate failed: ` +
                `${e instanceof Error ? e.message : String(e)}`;
              stateReasonCode = "review";
            }
          }
          // A stage nobody is asked about waits for nobody (ADR-0135): one a
          // rejection still holds is done, and says why nothing goes on from it.
          state = unasked || verdict?.state === "approved" ? "completed" : "awaiting_review";
          if (verdict?.state === "outstanding" && verdict.reason) {
            stateReason = `"${stage.definition.id}" ${verdict.reason}`;
            stateReasonCode = "review";
          }
        }
        // Held by a stale stage upstream, whatever else is said of it: a
        // claim of it is refused for that first, rerun asked or not.
        const held = heldByStale(stage, stages, stale);
        if (held) {
          stateReason = held.reason;
          stateReasonCode = held.code;
        }
      } else if (instance.status === "running") {
        state = "running";
        // Taken or running on top of a stage that has since gone stale: its
        // claim is refused for that, whoever asks and however it was taken,
        // and so is its completion.
        const held = heldByStale(stage, stages, stale);
        if (held) {
          stateReason = held.reason;
          stateReasonCode = held.code;
        }
      } else if (instance.status === "failed") {
        state = "failed";
        // What a claim of it would be refused for, for who asks, in the
        // claim's order: the gates (an attended stage the agent may not take,
        // #218), the budget guard, then its retry limit (#235), with the
        // sentence the claim gives.
        let refusal: { reason: string; code: StageReasonCode; budget?: BudgetRefusal } | null = null;
        try {
          refusal = await this.whyBlocked(stage, stages, derived, stale, episodeDir, reviewCtx, hold, verdicts, principal);
        } catch {
          refusal = null;
        }
        refusal ??= await budgetRefusalOf(stage, nextAttempt(instance));
        const engine = this.toEngineInstance(instance, stage);
        const failures = attemptsSinceLastSuccess(engine).length;
        if (refusal) {
          stateReason = refusal.reason;
          stateReasonCode = refusal.code;
          refusedBudget = refusal.budget;
        } else if (failures >= DEFAULT_ENGINE_CONFIG.maxAttempts &&
            !currentRetryGrant(events.value, episodeSlug(ref), stage, engine, this.people(ref))) {
          stateReason = retryLimitRefusal(stage.definition.id, failures, DEFAULT_ENGINE_CONFIG.maxAttempts);
          stateReasonCode = "retry-limit";
        }
      } else if (!depsMet) {
        // Waiting its turn, not stuck. `blocked` is reserved for a refusal
        // somebody has to clear — an outstanding review, `autopilot: false` —
        // because that is the distinction a caller acts on. `stateReason`
        // still carries what it is waiting for.
        state = "pending";
      } else {
        state = stateReason ? "blocked" : "runnable";
      }

      const { selected: take, undecided } = takes.get(stage.definition.id)!;
      // What a claim of it is refused for: said of one that could be taken, and of one that could be tried again.
      if (undecided && (state === "runnable" || state === "failed")) {
        if (state === "runnable") state = "blocked";
        stateReason = UNDECIDED;
        stateReasonCode = "operator";
      }
      // What a decision about it would be about (#215), for a stage a person
      // or the agent decides on: every file of its take as it is now, as
      // `review()` hashes them, so what the status names is what a decision
      // with it is compared with. The quick reading (#232) skipped a file not
      // modified after the take, and named a value `review()` refused for
      // ever. Each file is hashed once, then again only when its stamp moves.
      // Only a stage that waits for its review can be decided on, so only its
      // files are read in full: an approved one keeps the quick reading, and
      // its files are verified by the review gate itself.
      const decided = state === "awaiting_review" && take?.outputs;
      const current = decided ? await currentFilesOf(episodeDir, take.outputs!) : null;
      const drift = current
        ? current.drift
        : take?.outputs ? await quickDriftOf(episodeDir, take.outputs, new Date(take.at)) : [];
      const reviewOf = current?.files ? reviewOfTake(attemptDecided(take, instance.attempts), current.files) : null;
      const claimKind = claimKindOf(instance);
      const gaps = instance.attempts
        .filter((a) => a.startRecorded === false)
        .map((a) => `attempt ${a.number} has no recorded start`);

      reports.push({
        stageId: stage.definition.id,
        name: stage.definition.name,
        status: instance.status,
        attempts: (instance.before?.attempts ?? 0) + instance.attempts.length,
        outputArtifacts: instance.outputArtifacts,
        lease,
        dependenciesMet: depsMet,
        state,
        dependsOn: stage.definition.dependsOn ?? [],
        // The manifest's declared labels, which is what lets a caller ask
        // "which stage produces artifacts/script.md?" of a stage that has
        // never run. `outputArtifacts` above is the journal's record of what
        // was actually written.
        produces: (stage.definition.produces ?? []).map((artifact) => artifact.label),
        ...(gaps.length > 0 ? { gaps } : {}),
        ...(stateReason ? { stateReason } : {}),
        ...(stateReason && stateReasonCode ? { stateReasonCode } : {}),
        ...(stateReason && stateReasonCode === "budget" && refusedBudget ? { budgetRefusal: refusedBudget } : {}),
        ...(stage.definition.gates.autopilot ? {} : { attended: true as const }),
        acceptance: acceptedNow(stage, hold),
        ...(claimKind ? { claimKind } : {}),
        ...(reviewOf ? { reviewOf } : {}),
        ...(take ? {
          take: {
            attemptNumber: take.attemptNumber, origin: take.origin, locked: take.locked,
            ...(drift.length > 0 ? { drift } : {}),
          },
        } : {}),
        ...(hold && stage.definition.id === SPEC_STAGE ? { hold } : {}),
      });
    }

    // What each stale stage holds: the stages a claim is refused for it.
    const { holds } = stalenessOf(reports);
    for (const report of reports) {
      if (holds[report.stageId]) report.holds = holds[report.stageId];
    }

    return ok({ ref, pipeline, stages: reports, ...(hold ? { hold } : {}), ...(await journalsNear(this.options.libraryRoot, ref, episodeDir)) });
  }

  /** Pin shared material for this episode (avg-7zp.5): inventory it and write source/pins/<id>.json. */
  async addPin(
    ref: EpisodeRef, pipeline: string,
    input: { id: string; source: SourceRef; usedBy: string[]; paths?: string[] } & Pick<PinGuards, "by" | "expectedSource">,
  ): Promise<Result<{ ok: true; pin: SourcePin } | { ok: false; refusal: PinRefusal }, ExecutionError>> {
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;
    return ok(await addPin(this.options.libraryRoot, ref, this.episodeDir(ref), resolved.value, { ...input, now: this.now() }));
  }

  /** Every pin of the episode and what changed in its source. Writes nothing. */
  async verifyPins(ref: EpisodeRef): Promise<{ id: string; source?: SourceRef; changed: PinChange[]; problem?: string }[]> {
    return verifyPins(this.options.libraryRoot, ref, this.episodeDir(ref));
  }

  /** Every pin of the episode as it is, and its source as it is now. Writes nothing. */
  async describePins(ref: EpisodeRef): Promise<PinReport[]> {
    return describePins(this.options.libraryRoot, ref, this.episodeDir(ref));
  }

  /** Take a pin away: the stages that read its source are to be done again (ADR-0099). */
  async removePin(
    ref: EpisodeRef, pipeline: string, id: string, actor: PinActor, guards: { by: NonNullable<PinGuards["by"]>; expectedHash?: string },
  ): Promise<Result<{ ok: true; affected: string[] } | { ok: false; refusal: PinRefusal }, ExecutionError>> {
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;
    return ok(await removePin(ref, this.episodeDir(ref), resolved.value, { ...guards, id, actor }));
  }

  /**
   * Accept a pinned source's current version: rewrite the inventory and journal
   * which stages must be redone. Any actor may: renewal hides nothing.
   */
  async renewPin(
    ref: EpisodeRef, pipeline: string, id: string, actor: PinActor, guards: PinGuards = {},
  ): Promise<Result<{ ok: true; changed: PinChange[]; affected: string[] } | { ok: false; refusal: PinRefusal }, ExecutionError>> {
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;
    return ok(await renewPin(this.options.libraryRoot, ref, this.episodeDir(ref), resolved.value, { ...guards, id, actor, now: this.now() }));
  }

  /**
   * Bridge replay's stage instance to the engine's.
   *
   * Replay produces a deliberate subset — it receives stage ids and cannot
   * invent a human-readable name, and it leaves createdAt null for a stage the
   * journal has never mentioned. The pipeline supplies the name; a stage with
   * no history is created now.
   */
  private toEngineInstance(
    derived: { stageId: string; status: string; attempts: unknown[]; outputArtifacts: string[]; createdAt: string | null; before?: LeftBehind },
    stage: ResolvedStage,
  ): EngineStageInstance {
    return {
      stageId: derived.stageId,
      name: stage.definition.name,
      status: derived.status as EngineStageInstance["status"],
      attempts: derived.attempts.map((a) => ({ ...(a as object) })) as EngineStageInstance["attempts"],
      outputArtifacts: [...derived.outputArtifacts],
      createdAt: derived.createdAt ?? this.now().toISOString(),
      ...(derived.before ? { before: derived.before } : {}),
    };
  }

  /**
   * Every declared output exists, has bytes in it, and stays inside the
   * episode; together they are what the stage's manifest says it makes, and a
   * document among them reads as one. Returns why not, or the files they name.
   *
   * None is a person's file or a record of the engine's (`notAStages`): a take
   * is put in place and taken away by whoever chooses one, and those are
   * neither the stage's nor the chooser's to lose. One in a folder that a stage
   * names is no part of its take, and is answered in `left`.
   *
   * A dispatcher's returned path is trusted enough to `stat`, not enough to
   * record blind: `path.join`/`path.resolve` silently collapse a leading
   * `../..`, so a relative path that climbs out of the episode — or an
   * absolute one naming a file elsewhere on disk — would otherwise validate
   * against a real file and land in `stage-completed.outputs` verbatim. The
   * same defect @studio/contracts' `hashArtifacts` closed with a `..` guard;
   * this checks the resolved path rather than the string, since dispatchers
   * are allowed to return absolute paths where hashArtifacts's callers are not.
   */
  private async validateOutputs(episodeDir: string, stage: ResolvedStage, outputs: string[]): Promise<string | { files: string[]; left: Left[] }> {
    if (outputs.length === 0) return "the stage produced no outputs";
    const relative: string[] = [];
    for (const file of outputs) {
      const absolute = path.isAbsolute(file) ? path.resolve(file) : path.resolve(episodeDir, file);
      const rel = path.relative(episodeDir, absolute);
      if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        return `declared output "${file}" resolves outside the episode directory`;
      }
      if (rel !== "" && !(await realPlaceWithin(episodeDir, absolute)).inside) {
        return `declared output "${file}" leads outside the episode directory through a symbolic link`;
      }
      let info;
      try {
        info = await stat(absolute);
      } catch {
        return `declared output "${path.relative(episodeDir, absolute)}" was not written`;
      }
      if (info.size === 0) {
        return `declared output "${path.relative(episodeDir, absolute)}" is empty`;
      }
      relative.push(rel);
    }
    const named = pathsOf(await notAStages(episodeDir, relative));
    if (named.length > 0) return `declared output "${named.join('", "')}" is a person's file, or a record of the engine's: no stage makes it`;
    // And they are what the manifest says this stage makes (declared-outputs.ts).
    // Asked of the files: a performer may name a directory, and a directory
    // answers nothing by itself.
    let files: string[];
    try {
      files = await expandOutputs(episodeDir, relative);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    const left = await notAStages(episodeDir, files);
    files = files.filter((file) => !pathsOf(left).includes(file));
    if (files.length === 0) return `declared output "${relative.join('", "')}" holds nothing but a person's files, or records of the engine's: no stage makes those`;
    return await declaredOutputsProblem(episodeDir, stage.definition.id, stage.definition.produces ?? [], files) ?? { files, left };
  }

  /**
   * Why this stage may not run, or null.
   *
   * Shared by `claimInternal` and `status` so the two cannot disagree. They
   * did: `status` used the exported `dependenciesMet`, which tests only for
   * `completed`, while a run also consulted the review gate — so status
   * reported a stage as ready that a run then refused.
   *
   * `verdicts` memoises the review gate for the length of one caller's
   * question. `status` asks this of every stage, and a fan-in of eight behind
   * one reviewed stage asked `isOutstanding` about that stage eight times for
   * a single poll — and `JournalReviewGate.isOutstanding` re-reads the whole
   * journal and sha256s every artifact the review covered, which for the
   * shipped pipeline includes the narration wav and the final mp4. Sharing
   * one map across the loop also stops a report contradicting itself when an
   * artifact changes mid-loop. `claimInternal` passes none: a claim asks
   * about one stage, once.
   */
  /**
   * How long a claim taken for the agent lasts: what it asks for, within
   * bounds, or the default. A sentence when what it asks for is out of them.
   */
  private agentClaimTtl(asked: number | undefined): number | string {
    // A bound or a default that is not a claim's length is not used: the
    // composition says so where it reads them (`agentClaimMaxTtl`).
    const configuredMax = this.options.agentClaimMaxTtlMs;
    const max = configuredMax !== undefined && isClaimLength(configuredMax) ? configuredMax : DEFAULT_AGENT_CLAIM_MAX_TTL_MS;
    const configured = this.options.agentClaimTtlMs;
    const fallback = configured !== undefined && isClaimLength(configured) ? configured : DEFAULT_AGENT_CLAIM_TTL_MS;
    const ttl = asked ?? Math.min(fallback, max);
    if (!Number.isSafeInteger(ttl) || ttl < MIN_AGENT_CLAIM_TTL_MS || ttl > max) {
      return `a claim taken for the agent lasts between ${MIN_AGENT_CLAIM_TTL_MS} and ${max} ms, ` +
        `not ${asked ?? ttl}; nothing was claimed`;
    }
    return ttl;
  }

  private async whyBlocked(
    stage: ResolvedStage,
    stages: ResolvedStage[],
    derived: Map<string, { status: string }>,
    stale: Map<string, Staleness>,
    episodeDir: string,
    reviewCtx: ReviewContext,
    hold: SpecHold | null,
    verdicts?: Map<string, ReviewVerdict>,
    principal: Principal = "agent",
  ): Promise<Refusal | null> {
    const stageId = stage.definition.id;

    // ── A spec sent back ──────────────────────────────────────────────────
    // Before everything else, and whoever asks: a stage two steps below the
    // spec depends on stages that completed and were accepted, and none of
    // the gates below looks further than those (ADR-0107).
    if (hold?.stages.includes(stageId)) {
      return { code: hold.code, reason: `"${stageId}" cannot run: ${hold.message}` };
    }

    // A dependency is satisfied when it completed AND its review, if one is
    // required, is not outstanding. Completion is what happened; acceptance is
    // whether it counts. Conflating them is how downstream stages came to build
    // on artifacts nobody had accepted.
    const unmet = (stage.definition.dependsOn ?? [])
      .filter((id) => derived.get(id)?.status !== "completed");
    if (unmet.length > 0) {
      return {
        code: "dependencies",
        reason: `"${stageId}" depends on ${unmet.map((m) => `"${m}"`).join(", ")}, ` +
          `which ${unmet.length === 1 ? "has" : "have"} not completed`,
      };
    }

    // ── A dependency that no longer describes what it depends on ───────────
    // A stale stage completed, and may even be accepted, against inputs that
    // have changed since: building on it carries the old inputs one stage
    // further. `status` has said "stale" since avg-qr4.3 and nothing acted on
    // it — a claim went through, so the word described a problem the service
    // then helped make worse. It is a refusal now, on the same footing as an
    // unmet dependency, and for the operator too: who is asking does not
    // change what the dependency was made from. See `heldByStale`.
    const held = heldByStale(stage, stages, stale);
    if (held) return held;

    // ── Attendance ────────────────────────────────────────────────────────
    // `gates.autopilot: false` means "a person has to be at the controls for
    // this". The service has no notion of attendance, so the only honest
    // answer is to refuse: it cannot run this stage on anyone's behalf.
    //
    // This was enforced by nothing at all — "autopilot" appeared nowhere in
    // this file. It merely looked enforced, because every `autopilot: false`
    // stage in the shipped manifests (script, compose, safety-review) also
    // happens to have no adapter and so stopped at `canDispatch`.
    // Give one an adapter — or ship a manifest that gates an ordinary stage —
    // and it ran unattended, which is the one thing the flag exists to
    // prevent.
    //
    // Below the unmet-dependency check, which names an earlier and more
    // useful problem, and above everything that leases, dispatches or spends.
    //
    // avg-qr4.3 gave the service a way to know a person is at the controls:
    // the operator principal, resolved from a credential Pi is never given.
    if (!stage.definition.gates.autopilot && principal !== "operator") {
      return {
        code: "attendance",
        reason: `"${stageId}" declares autopilot: false and may not run unattended; ` +
          `sign in as the operator to take this stage`,
      };
    }

    for (const depId of stage.definition.dependsOn ?? []) {
      const depStage = stages.find((s) => s.definition.id === depId);
      if (this.options.review) {
        // An injected gate is authoritative only where it actually knows
        // something. It used to be authoritative for everything, including
        // stages it had never heard of — and since "I have no record" came
        // back as `outstanding: false`, injecting a gate SUPPRESSED the
        // manifest fallback below and made the service more permissive than
        // having no gate at all. That is precisely backwards, and it was the
        // gateway — the only composition that ships — that got the weak path.
        let verdict = verdicts?.get(depId);
        if (!verdict) {
          // The dependency's definition travels with the question: a receipt
          // is bound to its plan hash (avg-qr4.3), and a gate asked without
          // it refuses rather than guessing.
          verdict = await this.options.review.isOutstanding(depId, episodeDir, depStage, reviewCtx);
          verdicts?.set(depId, verdict);
        }
        if (verdict.state === "approved") {
          // A current, satisfied record beats the manifest: this dependency
          // is accepted even if its manifest declares a review.
          continue;
        }
        if (verdict.state === "outstanding") {
          return { code: "review", reason: `"${stageId}" cannot run: "${depId}" ${verdict.reason ?? "has an outstanding review"}` };
        }
        // "no-record": the gate is not evidence either way, so fall through
        // to the manifest rule rather than reading silence as acceptance.
      }

      // The manifest rule, reached with no gate configured or with a gate
      // that holds nothing on this dependency. The service cannot know
      // whether a required review happened, so it does not guess. Absence is
      // refusal exactly where something is protected — a dependency the
      // manifest never asked to be reviewed proceeds untouched.
      const depNeedsReview = depStage?.definition.gates.review !== "none";
      if (depNeedsReview) {
        return {
          code: "review",
          reason: `"${stageId}" cannot run: "${depId}" declares ${depStage!.definition.gates.review} ` +
            `review and no accepted review is recorded for it, so whether it was accepted ` +
            `cannot be known`,
        };
      }
    }

    return null;
  }

  /**
   * Select a stage, check every gate, take the lease, and record that the
   * stage has started — then stop.
   *
   * `run` and `claim` are the same code up to this point, and deliberately so:
   * a synchronous dispatcher and an out-of-process performer that each wrote
   * their own `stage-leased` would be the next instance of the split this
   * epic exists to close, and the hardest to notice, because both would be
   * correct in isolation.
   *
   * `precheck` runs after selection and the manifest's own gates, and before
   * anything is leased or spent. `run` uses it to refuse a stage its
   * dispatcher does not handle, so that no stage is ever leased by a caller
   * that cannot perform it — and so that a stage nothing here can perform
   * never reaches the budget guard and mints a reservation for work that is
   * then refused.
   *
   * A bare `claim` passes none: a claim is a promise to perform from
   * somewhere else, and requiring a dispatcher for one would defeat the
   * point. The precheck can only ever make `run` refuse sooner than `claim`
   * does — every gate above it applies to both.
   */
  private async claimInternal(
    ref: EpisodeRef,
    pipeline: string,
    opts: ClaimOptions = {},
    precheck?: (stage: ResolvedStage) => string | null,
    answerHeld = false,
  ): Promise<Result<ClaimInternal, ExecutionError>> {
    const startedAt = Date.now();
    const log = this.options.log ?? (() => {});

    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;

    const episodeDir = this.episodeDir(ref);
    const events = await this.readJournal(episodeDir);
    if (!events.ok) return events;

    const stages = resolved.value.stages;
    const stageIds = stages.map((s) => s.definition.id);
    const now = this.now();

    let derived;
    try {
      derived = deriveExecutionState(events.value, stageIds, now, this.whose(ref));
    } catch (e) {
      return err({
        code: "REPLAY_INVALID",
        message: `Journal and pipeline disagree: ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    // ── Select ────────────────────────────────────────────────────────────
    let stage: ResolvedStage | undefined;
    if (opts.stage) {
      stage = stages.find((s) => s.definition.id === opts.stage);
      if (!stage) {
        return err({ code: "STAGE_UNKNOWN", message: `Pipeline "${pipeline}" declares no stage "${opts.stage}"` });
      }
    } else {
      stage = stages.find((s) =>
        derived.get(s.definition.id)!.status !== "completed" && dependenciesMet(s, derived));
    }

    if (!stage) {
      return ok({
        outcome: { stageId: null, status: "idle", outputs: [], durationMs: Date.now() - startedAt },
        episodeDir,
      });
    }

    const stageId = stage.definition.id;
    const blocked = (reason: string, reasonCode?: StageReasonCode, budget?: BudgetRefusal): Result<ClaimInternal, ExecutionError> =>
      ok({
        outcome: {
          stageId, status: "blocked", reason, ...(reasonCode ? { reasonCode } : {}), ...(budget ? { budgetRefusal: budget } : {}),
          outputs: [], durationMs: Date.now() - startedAt, dryRun: opts.dryRun,
        },
        episodeDir,
      });

    const principal = opts.principal ?? "agent";
    const attended = !stage.definition.gates.autopilot;

    // ── Taken for the agent (#216, ADR-0068) ──────────────────────────────
    // The operator takes an attended stage for the agent to perform: a
    // person at the controls hands it over, and the lease says so. Only the
    // operator hands over, and only what a person has to take: anything else
    // the agent claims itself.
    if (opts.forAgent && principal !== "operator") {
      return blocked(
        `only the operator takes "${stageId}" for the agent; nothing was claimed`,
        "operator",
      );
    }
    if (opts.forAgent && !attended) {
      return blocked(
        `"${stageId}" does not declare autopilot: false, so the agent claims it itself; nothing was claimed`,
      );
    }
    if (opts.ttlMs !== undefined && !opts.forAgent) {
      return blocked(`a claim's length is said only when the operator takes "${stageId}" for the agent; nothing was claimed`);
    }
    const agentTtl = this.agentClaimTtl(opts.ttlMs);
    if (opts.forAgent && typeof agentTtl === "string") return blocked(agentTtl);

    // A stage built on a stage that is now stale is held by it, as `status`
    // says: finished work, whether a rerun is asked or not, since running it
    // again would build on the same stale inputs; and a stage taken or
    // running, whoever asks and however it was taken, since its work is on
    // inputs that have changed under it. The way out is to run that stage first.
    const stale = staleStages(
      events.value, stages, derived,
      await pinStaleness(this.options.libraryRoot, ref, episodeDir, resolved.value),
      this.people(ref),
    );
    const kind = claimKindOf(derived.get(stageId)!);
    const taken = derived.get(stageId)!.status === "running";
    const held = kind === "rerun" || taken ? heldByStale(stage, stages, stale) : null;
    if (held) return blocked(held.reason, held.code);

    // The agent's claim of a stage the operator took for it is answered with
    // that claim: the agent is not handed an id by anyone, and nothing is
    // written, since nothing new was taken. A run is not answered so.
    if (answerHeld && principal !== "operator") {
      const open = derived.get(stageId)!.attempts.find((a) => a.outcome === undefined);
      if (open?.forAgent && open.expiresAt && Date.parse(open.expiresAt) > now.getTime()) {
        // A dry run says it is one, and what a claim would be answered
        // with, not the claim itself.
        if (opts.dryRun) {
          return ok({
            outcome: {
              stageId, status: "would-run", outputs: [], forAgent: true, dryRun: true,
              attemptNumber: open.number, expiresAt: open.expiresAt,
              reason:
                `dry run: the operator took "${stageId}" for the agent until ${open.expiresAt}; ` +
                `a claim would be answered with that claim`,
              durationMs: Date.now() - startedAt,
            },
            episodeDir,
          });
        }
        return ok({
          outcome: {
            stageId, status: "claimed", outputs: [], forAgent: true,
            attemptNumber: open.number, leaseId: open.leaseId, expiresAt: open.expiresAt,
            reason:
              `the operator took "${stageId}" for the agent: this is that claim, until ${open.expiresAt}; ` +
              `perform the stage and complete it`,
            durationMs: Date.now() - startedAt,
          },
          episodeDir,
        });
      }
    }

    // Which take is the stage's is a person's to say first: what is made now could not be put beside it.
    const { undecided } = deriveTakes(events.value, [stageId], { people: this.people(ref), episode: episodeSlug(ref) }).get(stageId)!;
    if (undecided) return blocked(`${UNDECIDED}. Nothing was claimed`, "operator");

    // ── Finished work ─────────────────────────────────────────────────────
    // A completed stage — one that waits for its review is one — is run
    // again only when the caller asks for a rerun in so many words (#235).
    // It used to be reset and run whatever the caller meant: a claim sent
    // twice, or from a view a moment out of date, ran finished work again,
    // with what it spends, or a stage a person was about to approve. Asked
    // before every gate, so a dry run says it too and nothing is spent.
    if (kind === "rerun" && !opts.rerun) {
      let waits = false;
      if (stage.definition.gates.review !== "none") {
        try {
          waits = this.options.review
            ? (await this.options.review.isOutstanding(stageId, episodeDir, stage, { episode: episodeSlug(ref) })).state !== "approved"
            : true;
        } catch {
          waits = true;
        }
      }
      // A stale stage is refused as stale, as `status` names it: a rerun is
      // what brings it up to date.
      const staleness = stale.get(stageId);
      if (staleness) return blocked(`${staleness.reason}; a rerun brings it up to date: ask for one`, "stale");
      return blocked(
        `"${stageId}" has completed${waits ? " and waits for its review" : ""}; ` +
        `a claim runs it again only when a rerun is asked for`,
        "completed",
      );
    }

    // ── Gate ──────────────────────────────────────────────────────────────
    // Dependencies, attendance and review, answered by the same code `status`
    // uses, so the two cannot report different things about one stage.
    const refusal = await this.whyBlocked(stage, stages, derived, stale, episodeDir, this.reviewContext(ref, pipeline, resolved.value),
      await this.holdOf(ref, stages, events.value), undefined, principal);
    if (refusal) return blocked(refusal.reason, refusal.code);

    const ctx: DispatchContext = {
      episodeDir, ref,
      attemptNumber: nextAttempt(derived.get(stageId)!),
      log,
    };

    // Whatever the caller needs true before a lease is taken. Placed here so
    // it sees a stage the manifest's own gates have already cleared, and so a
    // refusal costs nothing: nothing has been leased, written or spent yet.
    const precheckRefusal = precheck?.(stage);
    if (precheckRefusal) return blocked(precheckRefusal);

    if (!this.options.budget) {
      return blocked(noBudgetGuardRefusal(stageId), "budget");
    }
    const permitted = await this.options.budget.maySpend(stage, ctx);
    if (!permitted.ok) {
      return blocked(budgetRefusal(stageId, permitted.error.message), "budget", budgetRefusalSaid(permitted.error));
    }

    // ── The state the stage is actually in ────────────────────────────────
    // The retry cap and the current state are checked ABOVE the dry-run
    // return, not below it. A dry run exists to answer the same question a
    // real call would; one that reported "would have dispatched" for a stage
    // the real call refuses — because it is out of retries, or because
    // another process is holding it right now — answers a different question
    // and is worse than no dry run at all. Only the lease acquisition and the
    // writes belong below the return.
    const ttlMs = opts.forAgent && typeof agentTtl === "number"
      ? agentTtl
      : this.options.leaseTtlMs ?? DEFAULT_ENGINE_CONFIG.leaseTtlMs;
    const engineConfig = { ...DEFAULT_ENGINE_CONFIG, leaseTtlMs: ttlMs };
    const sm = new StageStateMachine(this.lock(episodeDir), engineConfig);

    let instance = this.toEngineInstance(derived.get(stageId)!, stage);

    // `running` after replay means a lease that has not expired yet: someone
    // else is on it. There is no path from `running` to `running`, so the
    // transition below would throw and land in the same `blocked` — this
    // just says so before the dry-run return, where a dry run can see it.
    if (instance.status === "running") {
      return blocked(`"${stageId}" cannot start from its current state ("running")`);
    }
    const retryGrant = currentRetryGrant(events.value, episodeSlug(ref), stage, instance, this.people(ref));
    if (instance.status === "failed" && !sm.canRetry(instance) && !retryGrant) {
      return blocked(
        retryLimitRefusal(stageId, attemptsSinceLastSuccess(instance).length, engineConfig.maxAttempts),
        "retry-limit",
      );
    }
    // A completed stage named explicitly is a rerun: reset it before leasing.
    // A failed one is a retry, and needs the same reset — `failed` has no
    // direct path to `running` in the transition table, only to `pending`.
    // Selecting a failed stage and then transitioning it straight to
    // `running` (skipping this reset) is exactly what used to deadlock the
    // episode: the transition threw on every call, `blocked` never leases,
    // and unnamed selection keeps re-picking the same stage forever because
    // its filter only excludes `completed`.
    //
    // Both are in-memory only: `transition` writes no journal line and takes
    // no lease except when moving to `running`, so a dry run can take them.
    if (instance.status === "completed" || instance.status === "failed") {
      instance = (await sm.transition(instance, "pending")).instance;
    }

    // ── Dry run stops here: everything above is free, everything below writes.
    // `would-run` rather than `completed`: the stage has NOT completed, and a
    // caller looping while the outcome is `completed` — the loop this service
    // is built for — would never terminate under dryRun, since nothing is
    // journaled and the same stage is selected again on every pass. The
    // `dryRun` flag stays too, for callers that switch on it.
    if (opts.dryRun) {
      return ok({
        outcome: {
          stageId, status: "would-run", reason: "dry run — would have dispatched",
          ...(kind ? { claimKind: kind } : {}),
          outputs: [], durationMs: Date.now() - startedAt, dryRun: true,
        },
        episodeDir, stage, ctx,
      });
    }

    // A journal that takes no more lines could not say that the stage is held.
    const full = await journalFull(episodeDir);
    if (full) return blocked(`"${stageId}" was not started: ${full}`);

    // ── Lease ─────────────────────────────────────────────────────────────
    let leaseId: string;
    try {
      const started = await sm.transition(instance, "running");
      instance = started.instance;
      leaseId = started.transition.leaseId!;
    } catch (e) {
      if (e instanceof LeaseError) {
        return blocked(`"${stageId}" is already held by another run`);
      }
      // Reaching here means a state the reset above did not anticipate — not
      // the `failed` case, which is handled before this transition is
      // attempted. Describe the stage's situation rather than repeating the
      // machine's transition-table wording.
      log(`unexpected transition failure for "${stageId}": ${e instanceof Error ? e.message : String(e)}`);
      return blocked(`"${stageId}" cannot start from its current state ("${instance.status}")`);
    }

    // A grant is single-use even if two callers read it before either acquired
    // the lock. Re-read under the acquired lease before committing its use.
    if (retryGrant) {
      try {
        const latest = await this.readJournal(episodeDir);
        if (!latest.ok) { await sm.releaseAll(); return latest; }
        const fresh = deriveExecutionState(latest.value, stages.map((s) => s.definition.id), this.now(), this.whose(ref));
        const freshInstance = this.toEngineInstance(fresh.get(stageId)!, stage);
        const freshGrant = currentRetryGrant(latest.value, episodeSlug(ref), stage, freshInstance, this.people(ref));
        if (freshGrant?.id !== retryGrant.id || freshInstance.attempts.length + 1 !== instance.attempts.length) {
          await sm.releaseAll();
          return blocked(`the retry grant for "${stageId}" is no longer current; nothing was started`);
        }
      } catch (e) {
        await sm.releaseAll();
        return err({ code: "REPLAY_INVALID", message: `Cannot recheck retry grant: ${e instanceof Error ? e.message : String(e)}` });
      }
    }

    // What somebody changed of the take's files since is kept before the stage
    // is performed again: its performer writes over them. Where it cannot be
    // kept nothing is started, and the files are as they were.
    let edits: Awaited<ReturnType<typeof keepEdits>> | null = null;
    try {
      const current = deriveTakes(events.value, stageIds, { people: this.people(ref), episode: episodeSlug(ref) }).get(stageId)!.selected;
      if (current?.outputs) edits = await keepEdits(episodeDir, current.outputs, { ref, origin: principal === "operator" ? "human" : "agent", known: [current.outputs] }, keptByClaims(events.value, stageId, current.paths));
    } catch (e) {
      await sm.releaseAll();
      return blocked(`"${stageId}" was not started: ${whyNot(episodeDir, e)}`);
    }

    // A malformed event below throws rather than returning null (see
    // appendJournalEvent's doc comment) — that is a caller bug and must still
    // propagate. But the lease was just taken above and nothing has run yet
    // to depend on it, so a throw would leak the lockfile with no journal
    // event to explain it. Catching only to release-and-rethrow keeps the
    // throw a throw — it must never become a silent `blocked`, or a code bug
    // reads as a busy stage.
    //
    // The region covers everything between taking the lease and the
    // `stage-leased` append, the three statements that open it included: a bad
    // injected clock makes `toISOString()` raise, and by then the lockfile
    // exists. It stops at that append, and the boundary is the same one the
    // whole design turns on — whether the journal already claims the stage.
    // Up to here it does not, so releasing is what keeps the two records
    // agreeing. The moment `stage-leased` lands it does, and releasing would
    // make them contradict, which is why the `stage-started` append below
    // sits OUTSIDE this try and why the `!started` branch releases nothing.
    // A throw from there propagates with the lease held, and the lease lapses.
    let attemptNumber: number;
    let expiresAt: string;
    let leased: JournalEvent | null;
    let isBusy = false;
    try {
      attemptNumber = instance.attempts.at(-1)!.number;
      expiresAt = new Date(this.now().getTime() + ttlMs).toISOString();
      const holder = this.options.holder ?? `runtime/pid-${process.pid}`;
      leased = await appendJournalEvent(episodeDir, {
        type: "stage-leased", actor: "runtime", episode: ref,
        data: {
          stageId, leaseId, attemptNumber, ttlMs, expiresAt, holder,
          ...(retryGrant ? { retryGrantId: retryGrant.id } : {}),
          // Present only for an operator's own claim: `attended` is a
          // positive assertion that a person is at the controls, so an
          // agent's ordinary lease must not carry it, even as `false`
          // (avg-qr4.3).
          ...(principal === "operator" ? { attended: true as const } : {}),
          // The operator took it for the agent (#216): the agent's claim is
          // answered with this lease, and the agent may close it.
          ...(opts.forAgent ? { forAgent: true as const } : {}),
        },
      }, { told: (why) => { isBusy = why === "busy"; } });
    } catch (e) {
      await sm.releaseAll();
      throw e;
    }
    if (!leased) {
      // Release and stop. This is the ONE append where releasing is right:
      // the write did not land, so the journal says nothing about this stage,
      // and dropping the lockfile is what keeps the two agreeing. Every append
      // after this one has a lease event in the log behind it.
      await sm.releaseAll();
      if (isBusy) return blocked(`"${stageId}" was not started: ${LEDGER_BUSY}`, "stage-held");
      return blocked(`"${stageId}" could not be leased: the journal write for its lease did not land`);
    }

    const started = await appendJournalEvent(episodeDir, {
      type: "stage-started", actor: "runtime", episode: ref,
      data: { stageId, leaseId, attemptNumber },
    });
    if (!started) {
      // Stop, but do NOT release: the `stage-leased` event above landed, so
      // the journal says this stage is held. Dropping the lockfile now would
      // leave the lockfile and the journal disagreeing, which is the failure
      // this service exists to prevent. The lease lapses on its own and the
      // stage becomes claimable again then — the same path a process that
      // dies right after leasing already takes.
      //
      // Replay survives this gap: it records `startRecorded: false` rather
      // than throwing. Surviving it is not a licence to create it. A lost
      // write here means writes are failing on this machine, and dispatching
      // anyway produces work whose record is already incomplete.
      return blocked(`"${stageId}" could not be started: the journal write for its start did not land`);
    }
    await edits?.sayKept();

    return ok({
      outcome: {
        stageId, status: "claimed", outputs: [],
        ...(kind ? { claimKind: kind } : {}),
        ...(opts.forAgent ? { forAgent: true as const } : {}),
        ...(edits && edits.kept.length > 0 ? { reason: saidKept(edits.kept) } : {}),
        attemptNumber, leaseId, expiresAt,
        durationMs: Date.now() - startedAt,
      },
      episodeDir, stage,
      ctx: { ...ctx, attemptNumber },
    });
  }

  /**
   * Operator-only recovery from an exhausted retry cap. Append one signed,
   * attempt-bound permission; never rewrite history or mark a stage complete.
   */
  async grantRetry(
    ref: EpisodeRef, pipeline: string, stageId: string,
    input: { principal: Principal; afterAttempt: number; note: string; dryRun?: boolean },
  ): Promise<Result<StageOutcome, ExecutionError>> {
    const startedAt = Date.now();
    const blocked = (reason: string, reasonCode?: StageReasonCode): Result<StageOutcome, ExecutionError> =>
      ok({ stageId, status: "blocked", reason, ...(reasonCode ? { reasonCode } : {}), outputs: [], durationMs: Date.now() - startedAt, dryRun: input.dryRun });
    if (input.principal !== "operator" || !this.options.operatorKey) {
      return blocked("only an authenticated operator can grant another attempt; no retry was granted");
    }
    const long = textTooLong("note", input.note);
    if (long) return blocked(long);
    if (!input.note?.trim() || !Number.isInteger(input.afterAttempt) || input.afterAttempt < 1) {
      return blocked("a reason and the positive attempt number just inspected are required");
    }
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;
    const stage = resolved.value.stages.find((s) => s.definition.id === stageId);
    if (!stage) return err({ code: "STAGE_UNKNOWN", message: `Pipeline "${pipeline}" declares no stage "${stageId}"` });
    const episodeDir = this.episodeDir(ref);
    const lock = this.lock(episodeDir);
    // Dry runs do not even create a lockfile.
    const lease = input.dryRun ? undefined : await lock.acquire(`stage:${stageId}`, 30_000);
    if (lease && !lease.ok) return blocked(`"${stageId}" is held by a run; wait for it to finish`, "stage-held");
    try {
      const events = await this.readJournal(episodeDir);
      if (!events.ok) return events;
      let derived;
      try {
        derived = deriveExecutionState(events.value, resolved.value.stages.map((s) => s.definition.id), this.now(), this.whose(ref));
      } catch (e) {
        return err({ code: "REPLAY_INVALID", message: `Journal and pipeline disagree: ${e instanceof Error ? e.message : String(e)}` });
      }
      const instance = this.toEngineInstance(derived.get(stageId)!, stage);
      // The last try: a claim given back (#237) is passed over, as the grant's binding passes it over.
      const last = instance.attempts.filter((a) => a.outcome !== "released").at(-1);
      if (instance.status !== "failed" || !last) return blocked(`"${stageId}" is not failed`);
      if (last.number !== input.afterAttempt) return blocked(`"${stageId}" changed: last attempt is ${last.number}, not ${input.afterAttempt}`);
      const sm = new StageStateMachine(lock, DEFAULT_ENGINE_CONFIG);
      if (sm.canRetry(instance)) return blocked(`"${stageId}" still has ordinary retries; no grant is needed`);
      const prior = currentRetryGrant(events.value, episodeSlug(ref), stage, instance, this.people(ref));
      if (input.dryRun || prior) {
        return ok({ stageId, status: input.dryRun ? "would-run" : "retry_granted",
          reason: prior ? "one further attempt is already granted" : "would grant one further attempt",
          outputs: [], attemptNumber: retryBinding(stage, instance).nextAttempt,
          durationMs: Date.now() - startedAt, dryRun: input.dryRun });
      }
      const at = this.now().toISOString();
      const data = signReceipt({
        stageId, decision: "retry", origin: "human", episode: episodeSlug(ref),
        at, note: input.note.trim(), binding: retryBinding(stage, instance),
      }, this.options.operatorKey);
      const written = await appendJournalEvent(episodeDir, {
        type: "stage-retry-granted", actor: "human", episode: ref, at, data,
      });
      if (!written) return blocked("the retry grant could not be written; nothing was granted");
      return ok({ stageId, status: "retry_granted", outputs: [],
        // The try the grant permits, as its signed binding counts it: claims
        // given back are passed over (#237), so it can be lower than the
        // attempt number the claim on it is journaled with.
        attemptNumber: data.binding.nextAttempt, durationMs: Date.now() - startedAt,
        reason: "one further attempt granted; dependencies, attendance, budget and review gates still apply" });
    } finally {
      if (lease?.ok) await lock.release(lease.value);
    }
  }

  /**
   * Take a stage for a performer that is not this process.
   *
   * The stage is leased and recorded as started; the work happens elsewhere;
   * `complete` closes it. The lease bounds how long the claim is honoured —
   * an abandoned claim needs no command of its own, because replay derives
   * the timeout from the lease's own `expiresAt`.
   */
  async claim(
    ref: EpisodeRef,
    pipeline: string,
    opts: ClaimOptions = {},
  ): Promise<Result<StageOutcome, ExecutionError>> {
    // Only a claim is answered with a lease held for the agent (#216): a run
    // would dispatch the stage here, beside the agent performing it.
    const claimed = await this.claimInternal(ref, pipeline, opts, undefined, true);
    return claimed.ok ? ok(claimed.value.outcome) : claimed;
  }

  /**
   * Close a claim: validate what the performer wrote, record it, release the
   * lease.
   *
   * Runs in a process that may not be the one that claimed, so everything it
   * needs comes from the journal. The open attempt carries the lease id, the
   * attempt number and the expiry.
   */
  async complete(
    ref: EpisodeRef,
    pipeline: string,
    stageId: string,
    input: CompleteInput,
  ): Promise<Result<StageOutcome, ExecutionError>> {
    const startedAt = Date.now();
    const long = textTooLong("reason", input.reason) ?? textTooLong("error", input.error);
    if (long) return err({ code: "INPUT_INVALID", message: long });

    // A claim is given back by its holder only (#237): a release that names
    // no lease would free whatever claim is open, another holder's included.
    if (input.released && !input.leaseId) {
      return ok({
        stageId, status: "blocked",
        reason: `a claim on "${stageId}" is given back by its holder: name its leaseId`,
        outputs: [], durationMs: Date.now() - startedAt,
      });
    }

    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;

    const stage = resolved.value.stages.find((s) => s.definition.id === stageId);
    if (!stage) {
      return err({ code: "STAGE_UNKNOWN", message: `Pipeline "${pipeline}" declares no stage "${stageId}"` });
    }

    const episodeDir = this.episodeDir(ref);
    const events = await this.readJournal(episodeDir);
    if (!events.ok) return events;

    const now = this.now();
    let derived;
    try {
      derived = deriveExecutionState(
        events.value, resolved.value.stages.map((s) => s.definition.id), now, this.whose(ref),
      );
    } catch (e) {
      return err({
        code: "REPLAY_INVALID",
        message: `Journal and pipeline disagree: ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    const instanceState = derived.get(stageId)!;
    const open = instanceState.attempts.find((a) => a.outcome === undefined);

    /**
     * The one refusal a lapsed attempt is allowed to make, wherever it is
     * reached from: say so to the caller, write nothing to the journal.
     */
    const lapsed = (attempt: StageAttempt): Result<StageOutcome, ExecutionError> => ok({
      stageId,
      status: "failed",
      reason:
        `the lease on "${stageId}" lapsed at ${attempt.expiresAt} and nothing was recorded ` +
        `for it; the stage is retryable and may already have been taken by someone else`,
      outputs: [],
      attemptNumber: attempt.number,
      leaseId: attempt.leaseId,
      durationMs: Date.now() - startedAt,
    });

    /**
     * A terminal event did not land.
     *
     * `appendJournalEvent` returns null rather than throwing when the write
     * fails, and the caller of a TERMINAL write has nothing to roll back:
     * the stage ran, the outputs exist on disk, and the journal is the only
     * record of what ran. Saying "completed" anyway would report something
     * this process does not hold — replay reads an attempt still open, the
     * lease lapses, `closeIfExpired` turns it into a timeout, and the stage
     * that produced outputs comes back as `failed` with nothing anywhere
     * saying why. So the outcome says what is true: the work happened, the
     * record of it did not, and the stage will run again.
     *
     * The lease is deliberately NOT released. Releasing the lockfile while
     * the journal still shows the attempt open would let a second holder
     * take a stage replay reports as `running`, and be refused by the state
     * machine anyway. Letting the lease lapse on its own is what the journal
     * already describes.
     */
    // But one that only waited for the unit's ledger is asked again: nothing was
    // recorded, and the claim is open as it was.
    let notAdded: JournalNotAdded | null = null;
    const told = (why: JournalNotAdded): void => { notAdded = why; };
    const unrecorded = (what: string): Result<StageOutcome, ExecutionError> => notAdded === "busy" ? ok({
      stageId, status: "blocked", reasonCode: "stage-held",
      reason: `nothing was recorded of "${stageId}", and its claim is still open: ${LEDGER_BUSY}`,
      outputs: [], attemptNumber: open?.number ?? 0, leaseId: open?.leaseId, durationMs: Date.now() - startedAt,
    }) : ok({
      stageId,
      status: "failed",
      reason:
        `"${stageId}" ${what}, but the journal write recording that did not land; ` +
        `nothing outside this process knows it happened, so the stage will re-run ` +
        `once its lease lapses${notAdded === "full" ? `: ${JOURNAL_FULL}` : ""}`,
      outputs: [],
      attemptNumber: open?.number ?? 0,
      leaseId: open?.leaseId,
      durationMs: Date.now() - startedAt,
    });

    // A lapsed claim is not an open attempt. `deriveExecutionState` closes an
    // attempt whose lease has expired as a `timeout` and moves the stage to
    // `failed`, so the refusal below IS the lease expiring — there is no
    // separate clock comparison to get wrong.
    //
    // Which is what keeps a lapsed performer silent, and the silence is the
    // point. Once a lease expires another holder may already have reclaimed
    // the lockfile and appended its own lease, start and terminal event; a
    // terminal event for the stale lease landing after that makes replay
    // throw (`cannot go from completed to failed`), and because the journal
    // is append-only it throws on every future replay too — every later
    // `status()` and `run()` on the episode returns REPLAY_INVALID forever.
    // Nothing is lost by saying nothing: replay's `closeIfExpired` derives
    // the timeout from the lease's own `expiresAt`, which the `stage-leased`
    // event already carries.
    if (!open) {
      // Which attempt was this caller's: the one it names, or — for a
      // performer that kept no lease id — the stage's last. Not the last one
      // in both cases: by the time an overrunning holder reports, a second
      // holder may already have taken the stage and finished it, so the last
      // attempt would be the second holder's success. The first holder's own
      // claim still lapsed, and a lapse is what it has to be told about.
      const mine = input.leaseId
        ? instanceState.attempts.find((a) => a.leaseId === input.leaseId)
        : instanceState.attempts[instanceState.attempts.length - 1];
      if (mine?.outcome === "timeout") return lapsed(mine);
      return ok({
        stageId,
        status: "blocked",
        reason: `"${stageId}" has no open claim to complete`,
        outputs: [],
        durationMs: Date.now() - startedAt,
      });
    }

    // Who closes a claim on a stage a person has to take (#216, ADR-0068):
    // the operator, always; the agent, only a claim the operator took for it.
    // The agent used to complete the operator's own claim with its id, or
    // with none at all, since the open attempt stands in for a missing id.
    const principal = input.principal ?? "agent";
    if (principal !== "operator" && !stage.definition.gates.autopilot && !open.forAgent) {
      return ok({
        stageId, status: "blocked", reasonCode: "holder",
        reason:
          `the operator holds "${stageId}" and closes it; the agent closes a claim on it ` +
          `only when the operator took it for the agent. Nothing was recorded`,
        outputs: [], durationMs: Date.now() - startedAt,
      });
    }

    if (input.leaseId && input.leaseId !== open.leaseId) {
      // The open claim's id only to the operator (#216): to anyone else it
      // is the means to close a claim that is not theirs.
      return ok({
        stageId, status: "blocked", reasonCode: "holder",
        reason: principal === "operator"
          ? `the open claim on "${stageId}" is "${open.leaseId}", not "${input.leaseId}"`
          : `the open claim on "${stageId}" is not "${input.leaseId}"; nothing was recorded`,
        outputs: [], durationMs: Date.now() - startedAt,
      });
    }

    // The journal's lease id, never the caller's — the check above has just
    // established they agree, and adopting the caller's value would let any
    // process that can read the journal release the live holder's lockfile.
    const leaseId = open.leaseId;
    const attemptNumber = open.number;

    /**
     * Whether this attempt may still write, asked again immediately before
     * every append.
     *
     * The structural refusal above is only true at the instant
     * `deriveExecutionState` ran: `closeIfExpired` had proved the lease live
     * then, which is why there was an open attempt at all. Nothing holds the
     * lease still afterwards, and `validateOutputs` sits between there and
     * the writes below stat-ing a list of paths whose length the performer
     * chooses. A lease that dies in that gap must append nothing — if a
     * second holder reclaimed the stage and finished it, this line lands
     * after its terminal event and replay throws REPLAY_INVALID on every
     * future `status()` and `run()` for the life of the episode, because the
     * journal is append-only.
     *
     * Read off the journal's own `expiresAt`, not a deadline tracked
     * alongside it: there is exactly one record of when a claim dies.
     */
    const held = (): boolean =>
      !open.expiresAt || Date.parse(open.expiresAt) > this.now().getTime();

    const ttlMs = this.options.leaseTtlMs ?? DEFAULT_ENGINE_CONFIG.leaseTtlMs;
    const engineConfig = { ...DEFAULT_ENGINE_CONFIG, leaseTtlMs: ttlMs };
    const sm = new StageStateMachine(this.lock(episodeDir), engineConfig);
    // Adopted so the terminal transition below releases the lockfile. Without
    // it a stage claimed by one process and completed by another holds its
    // lock until the TTL, blocking a retry that should be immediate.
    if (open.expiresAt) {
      sm.adopt(stageId, { resource: `stage:${stageId}`, token: leaseId, expiresAt: new Date(open.expiresAt) });
    }
    const instance = this.toEngineInstance(instanceState, stage);

    // An open attempt on a stage replay still calls `pending` is an attempt
    // whose `stage-started` never landed: `stage-started` is the only event
    // that moves it to `running`. Replay tolerates that gap and records it;
    // the engine's table — untouched here, and pinned byte-identical to
    // replay's by test/unit/engine/transition-table-agreement.test.ts — does
    // not, and `sm.complete`/`sm.fail` below would throw `pending → completed`
    // AFTER the terminal event had already been appended. The work recorded,
    // the gap recorded, and the caller told it crashed.
    //
    // So carry the in-memory instance through `running` first, exactly as
    // replay's `noteMissingStart` does, rather than widening the table:
    // `pending → completed` does not become legal, this run is just known not
    // to have been healthy, and the journal already says so.
    //
    // Assigned, not `sm.transition(instance, "running")`: that overload
    // acquires a fresh lease for `stage:<id>` — which this very attempt is
    // holding, so it would fail — and pushes a second attempt onto an
    // instance whose attempt is already open.
    if (instance.status === "pending") instance.status = "running";

    if (input.released) {
      // A claim given back (#237): not a failure, so `stage-released`, which
      // the retry limit does not count and which leaves the stage as it was
      // before the claim. Only the lease is released.
      if (input.failed) {
        return ok({
          stageId, status: "blocked", reason: "a claim is either given back or reported failed, not both",
          outputs: [], durationMs: Date.now() - startedAt,
        });
      }
      if (!held()) return lapsed(open);
      const reason = input.reason?.trim();
      const written = await appendJournalEvent(episodeDir, {
        type: "stage-released", actor: "runtime", episode: ref,
        data: { stageId, leaseId, attemptNumber, ...(reason ? { reason } : {}) },
      }, { told });
      if (!written) return unrecorded("was given back");
      await sm.releaseAll();
      return ok({
        stageId, status: "released",
        reason: reason ? `"${stageId}" was given back: ${reason}` : `"${stageId}" was given back`,
        outputs: [], attemptNumber, leaseId, durationMs: Date.now() - startedAt,
      });
    }

    if (input.failed) {
      const message = input.error ?? "the performer reported failure without saying why";
      if (!held()) return lapsed(open);
      const recorded = await this.recordFailure(episodeDir, ref, sm, instance, stageId, leaseId, attemptNumber, message, told);
      if (!recorded) return unrecorded(`failed ("${message}")`);
      return ok({
        stageId, status: "failed", reason: message, outputs: [],
        attemptNumber, leaseId, durationMs: Date.now() - startedAt,
      });
    }

    // Work done on inputs that changed under it: a stage upstream completed
    // into other bytes after this attempt was claimed, and the journal marked
    // this stage stale for it. Recorded, the completion would read as newer
    // than that change, so neither stale nor holding anything below it, while
    // it rests on the inputs that were replaced. The attempt fails, as one
    // that does not deliver what its manifest declares does, and the stage
    // can be taken again on the inputs as they are now.
    const changedUnder = changedSinceClaim(events.value, stageId, leaseId);
    if (changedUnder) {
      // What the journal says happened: a stage ran again (into other bytes,
      // or the same bytes of a stage that had been approved), or a pin was renewed.
      const what = changedUnder.startsWith("pin:") ? `source pin "${changedUnder.slice(4)}" was renewed or removed` : `"${changedUnder}" ran again`;
      const reason = `"${stageId}" cannot be completed: ${what} after "${stageId}" was claimed, so this work may rest on ` +
        `inputs that are no longer the ones it read; take "${stageId}" again`;
      if (!held()) return lapsed(open);
      const recorded = await this.recordFailure(episodeDir, ref, sm, instance, stageId, leaseId, attemptNumber, reason, told);
      if (!recorded) return unrecorded(`failed ("${reason}")`);
      return ok({
        stageId, status: "failed", reason, reasonCode: "stale-upstream", outputs: [],
        attemptNumber, leaseId, durationMs: Date.now() - startedAt,
      });
    }

    const outputs = input.outputs ?? [];
    const valid = await this.validateOutputs(episodeDir, stage, outputs);
    if (typeof valid === "string") {
      const invalid = valid;
      if (!held()) return lapsed(open);
      const recorded = await this.recordFailure(episodeDir, ref, sm, instance, stageId, leaseId, attemptNumber, invalid, told);
      if (!recorded) return unrecorded(`failed ("${invalid}")`);
      return ok({
        stageId, status: "failed", reason: invalid, outputs: [],
        attemptNumber, leaseId, durationMs: Date.now() - startedAt,
      });
    }

    const relative = outputs.map((o) => path.isAbsolute(o) ? path.relative(episodeDir, o) : o);

    // ── Keep the candidate (avg-qr4.6) ────────────────────────────────────
    // Before anything is recorded: a completion whose bytes were not kept
    // would claim a take nothing can restore. Failing the attempt is the
    // honest outcome — the work may be fine, but it cannot be held to.
    let digests: ArtifactHash[];
    try {
      digests = await preserveCandidate(episodeDir, stageId, attemptNumber, valid.files);
    } catch (e) {
      const reason = `the outputs could not be kept as a candidate: ${e instanceof Error ? e.message : String(e)}`;
      if (!held()) return lapsed(open);
      const recorded = await this.recordFailure(episodeDir, ref, sm, instance, stageId, leaseId, attemptNumber, reason, told);
      if (!recorded) return unrecorded(`failed ("${reason}")`);
      return ok({
        stageId, status: "failed", reason, outputs: [],
        attemptNumber, leaseId, durationMs: Date.now() - startedAt,
      });
    }

    // Whether this candidate becomes the take. Read from the events loaded at
    // the top of this call: this attempt holds `stage:${stageId}` for its
    // whole lease, and `select()` takes the same lock, so no selection can
    // have landed since.
    const { selected: current, undecided, candidates } = deriveTakes(events.value, resolved.value.stages.map((s) => s.definition.id), {
      people: this.people(ref), episode: episodeSlug(ref),
    }).get(stageId)!;
    const lockedTake = current?.locked && current.outputs ? current : null;
    // What the take displaced had, and is not a stage's to take away: a take recorded before this was so.
    const going = !lockedTake && current?.outputs ? current.paths.filter((file) => !digests.some((d) => d.path === file)) : [];
    const left = [...valid.left, ...await notAStages(episodeDir, going, { going: true })];
    // What the claim kept of what somebody had changed, and the completion keeps still.
    // Not what this attempt made before it was claimed: its take has that.
    // With no take to tell, the one it was claimed over is among those made.
    const ofTakes = current?.paths ?? (undecided ? candidates.flatMap(({ outputs }) => outputs.map((o) => o.path)) : []);
    const kept = keptByClaims(events.value, stageId, ofTakes).filter((edit) => !digests.some((d) => d.path === edit.path && d.sha256.startsWith(revisionIn(edit))));
    const by = { ref, origin: principal === "operator" ? "human" as const : "agent" as const };

    // The journal is written before the lease is released. If this process
    // dies in between, the record says what happened and the lease expires on
    // its own; releasing first would leave a completed stage looking unstarted.
    if (!held()) return lapsed(open);
    // Each file is named in the line, and in that of the review asked for it: so many that a line could not hold them are not recorded.
    if (Buffer.byteLength(JSON.stringify([relative, digests])) > MOST_LINE * 0.75) {
      return ok({
        stageId, status: "blocked", outputs: [], attemptNumber, leaseId, durationMs: Date.now() - startedAt,
        reason: `"${stageId}" names ${digests.length} files, more than a line of a journal holds: put them together in fewer. Nothing was recorded, and the claim is still open`,
      });
    }
    const completed = await appendJournalEvent(episodeDir, {
      type: "stage-completed", actor: "runtime", episode: ref,
      data: { stageId, leaseId, attemptNumber, outputs: relative, digests, ...(lockedTake || undecided ? { selected: false } : {}), ...(left.length > 0 ? { left: pathsOf(left) } : {}) },
    }, { told });
    // The `stage-leased` append is checked and rolled back; this one is
    // checked and surfaced. Both are dropped writes; only the first can be
    // undone. Saying `completed` off a write that did not land is exactly
    // the thing this service exists to stop — reporting something other
    // than what the journal holds.
    if (!completed) return unrecorded("produced its outputs");

    // Completion is what happened; acceptance is whether it counts. The
    // journal says completed because that is true; the outcome says
    // awaiting_review because that is what the caller needs.
    const needsReview = stage.definition.gates.review !== "none";

    if (lockedTake || undecided) {
      return ok(await this.keepBesideLockedTake(
        episodeDir, ref, stage, sm, instance, lockedTake, digests,
        { stageId, outputs: relative, attemptNumber, leaseId, startedAt, kept, origin: by.origin },
      ));
    }

    // The candidate is the take now. Files only the displaced take had are
    // removed, so a directory output does not keep frames nobody selected;
    // that take's own copy under `attempts/` keeps them. Best-effort: the
    // completion is already recorded, and one that stays is said.
    let stuck: Stuck[] = [];
    if (current?.outputs) {
      try {
        const removed = await removeDisplaced(episodeDir, digests.map((d) => d.path), current.paths, { ...by, known: [current.outputs], kept });
        stuck = removed.stuck;
      } catch (error) {
        stuck = going.map((file) => ({ path: file, error }));
      }
    }
    const stayed = stuck.map(({ path: file, error }) => `${file}, of attempt ${current?.attemptNumber}, is still there: it could not be removed (${whyNot(episodeDir, error)})`);

    // avg-2n7 deleted the loop that used to write this, so nothing told an
    // operator a stage was waiting for them (avg-qr4.3 notes, point 1).
    //
    // Written HERE — after `stage-completed` lands, but BEFORE
    // `sm.complete(instance)` below, which is the call that releases the
    // `stage:${stageId}` file lock. `review()` takes that same lock, and the
    // only thing it waits on besides the lock is `status === "completed"` —
    // which replay already reports true the instant `stage-completed` is on
    // disk, one line above. Releasing the lock first would open a window
    // where a concurrent operator's `review()` acquires it, appends a signed
    // `approval-granted`, releases it, and only then sees this request land
    // on top: `deriveGateState` governs by the LAST review event in file
    // order, so a genuine human approval would be silently buried under an
    // unsigned, policy-authored request nobody asked for (fix round 1,
    // Important finding). Holding the lock across this write is what keeps
    // `review()` out until the request is on the journal (or given up on).
    //
    // The completion is already durable, so a request that fails to land is
    // reported, not treated as a failed stage: the gate then reads no record
    // and the manifest rule refuses dependents, which still fails closed.
    // A lease found lapsed here (`!held()`) is read the same way one level
    // up: something else may already hold `stage:${stageId}` — another
    // attempt, or another `review()` — so appending now would reopen the
    // very race this ordering exists to close. Skip the write rather than
    // race for it; the stage is still `awaiting_review`, and whichever
    // holder came next governs.
    let requestNote: string | undefined;
    if (needsReview) {
      if (!held()) {
        requestNote = `the review request for "${stageId}" was not attempted because its lease had already lapsed`;
      } else {
        try {
          // The candidate's digests rather than a fresh hash of `relative`:
          // they are the files, a directory output expanded, and the bytes
          // that were kept.
          const request = buildGateReview({
            stageId, decision: "requested", origin: "policy", actor: "runtime", episode: episodeSlug(ref),
            binding: { planHash: planHashOf(stage.definition), outputs: digests },
          });
          const asked = await appendJournalEvent(episodeDir, {
            type: "approval-requested", actor: "runtime", episode: ref, data: { ...request },
          });
          if (!asked) requestNote = `the review request for "${stageId}" could not be written to the journal`;
        } catch (e) {
          requestNote = `the review request for "${stageId}" could not be written: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    }

    // A re-completion of a stage the journal already holds an approval for.
    // `events` was read at the top of this call, before anything below wrote
    // to it, so an `approval-granted` found there predates this attempt — the
    // one thing that tells a first completion (nothing to be stale about yet)
    // apart from a stage that ran again after being accepted (everything
    // downstream of it now rests on artifacts nobody has looked at since).
    // Any of them, of whoever it is in a shared channel: what was built on it, here
    // or on another copy, is to be looked at again either way.
    // Best-effort and outside the lease: unlike the request above, nothing
    // here governs whether THIS stage counts as accepted.
    const hadApproval = events.value.some(
      (e) => e.type === "approval-granted" && (e.data as { stageId?: string })?.stageId === stageId,
    );
    // Or of a stage that ran again and came out different. An approval was
    // the only thing this looked for, so a `review: none` stage — which no
    // grant ever names — could be rerun into other bytes under everything
    // built on it and the journal recorded nothing: its dependents kept
    // reading `completed`. `current` is the take this attempt displaced, read
    // before anything here wrote; the same bytes again change nothing for
    // anyone downstream, and a take from before candidates were kept has no
    // hashes to compare, so it counts as changed.
    const replacedTake = current !== null && (current.outputs === null || !sameFiles(current.outputs, digests));
    // Or of one that begins again since its journal was set aside (ADR-0142): what it had made before is not here to be told from this.
    const isAgain = (instanceState.before?.takes ?? 0) > 0 && !events.value.some((e) => e.type === "stage-completed" && (e.data as { stageId?: string })?.stageId === stageId);
    if (hadApproval || replacedTake || isAgain) {
      await this.markStale(episodeDir, ref, resolved.value, stageId);
    }

    await sm.complete(instance);

    const base = needsReview
      ? `"${stageId}" declares ${stage.definition.gates.review} review and is not accepted yet`
      : undefined;

    return ok({
      stageId,
      status: needsReview ? "awaiting_review" : "completed",
      outputs: relative, attemptNumber, leaseId,
      durationMs: Date.now() - startedAt,
      ...(base || left.length > 0 || kept.length > 0 || stayed.length > 0
        ? { reason: [base, requestNote, left.length > 0 ? leftAsTheyWere(left) : undefined, saidKept(kept), ...stayed].filter(Boolean).join("; ") } : {}),
    });
  }

  /** The stages that are built, directly or not, on what these make; null where the unit's pipeline cannot be told, or declares none of them. */
  async stagesAfter(ref: EpisodeRef, pipeline: string, stageIds: string[]): Promise<string[] | null> {
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok || !stageIds.every((id) => resolved.value.stages.some(({ definition }) => definition.id === id))) return null;
    return propagate(resolved.value, stageIds, episodeSlug(ref)).stages.filter(({ stale, stageId }) => stale && !stageIds.includes(stageId)).map(({ stageId }) => stageId);
  }

  /**
   * Record which stages a change made stale (avg-33r's third, absorbed by
   * avg-qr4.3). The event says WHY a stage went stale; hash comparison still
   * decides WHETHER an approval stands. Neither replaces the other.
   *
   * Best-effort by design: a staleness record that fails to land loses an
   * explanation, not a safety property — the gate still re-hashes on read.
   */
  private async markStale(
    episodeDir: string, ref: EpisodeRef, pipeline: ResolvedPipeline, trigger: string,
  ): Promise<void> {
    const report = propagate(pipeline, [trigger], episodeSlug(ref));
    const affected = report.stages
      .filter((s) => s.stale && s.stageId !== trigger)
      .map((s) => ({ stageId: s.stageId, path: s.reasons[0]?.path ?? [trigger, s.stageId] }));
    if (affected.length === 0) return;
    const written = await appendJournalEvent(episodeDir, {
      type: "staleness-marked", actor: "runtime", episode: ref,
      data: { stageId: trigger, trigger, affected },
    });
    if (!written) this.options.log?.(`staleness for "${trigger}" could not be recorded`);
  }

  /**
   * Record a decision about a completed stage. The only code that writes a
   * review event, so every caller's approval means the same thing.
   *
   * Origin comes from the principal, never from the request: an `operator`
   * decides as `human` and the receipt is signed; an `agent` decides as
   * `agent`. An agent asking to approve a `review: human` stage is not
   * refused — it is downgraded to a request, so a headless caller stops
   * with an explicit ask instead of assuming yes (harness review, P0). An
   * agent's rejection of one is refused (`reasonCode: "operator"`) and writes
   * nothing (#210): a rejection is not a request to approve.
   *
   * `decision: "requested"` always writes a request, whatever the principal
   * and level (M1). An agent's request — explicit or downgraded — writes
   * nothing when the gate already reads the stage approved (I5), so asking
   * can never cancel a current approval.
   */
  async review(
    ref: EpisodeRef,
    pipeline: string,
    stageId: string,
    input: ReviewInput,
  ): Promise<Result<StageOutcome, ExecutionError>> {
    const startedAt = Date.now();
    // A `reviewOf` not of its form is a request got wrong, not a stage that
    // changed (#215): it could never name what is there.
    if (input.reviewOf !== undefined && !REVIEW_OF_PATTERN.test(input.reviewOf)) {
      return err({
        code: "INPUT_INVALID",
        message: `reviewOf "${input.reviewOf}" is not of the form <attempt>:<64 hex digits>: send the one ` +
          `the status or the takes' listing gives for "${stageId}". Nothing was recorded`,
      });
    }
    const long = textTooLong("note", input.note);
    if (long) return err({ code: "INPUT_INVALID", message: long });
    // A note of nothing but spaces says nothing: a rejection with one has none.
    const note = input.note?.trim() || undefined;
    const episodeDir = this.episodeDir(ref);
    // A spec a person sent back is a person's to approve, whatever the
    // pipeline asks of it now (ADR-0107): the agent's approval is a request, as
    // on a human gate, and a person decides on it from any pipeline, also one
    // with no such stage or that cannot be read. No other thing frees it, so
    // this always can.
    const sentBack = stageId === SPEC_STAGE ? this.rejectionOf(ref, episodeDir) : null;
    const always = sentBack !== null && input.principal === "operator" && input.decision !== "requested";
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok && !always) return resolved;
    const pipelineStages = resolved.ok ? resolved.value.stages : [];
    const stage = pipelineStages.find((s) => s.definition.id === stageId);
    if (!stage && !always) {
      return err({ code: "STAGE_UNKNOWN", message: `Pipeline "${pipeline}" declares no stage "${stageId}"` });
    }
    const blocked = (reason: string, reasonCode?: StageReasonCode): Result<StageOutcome, ExecutionError> =>
      ok({ stageId, status: "blocked", reason, ...(reasonCode ? { reasonCode } : {}), outputs: [], durationMs: Date.now() - startedAt });

    const level = sentBack ? "human" : stage!.definition.gates.review;
    if (level === "none") return blocked(`"${stageId}" declares no review, so there is nothing to decide`);

    // #210: a rejection of a human gate by anyone but the operator is refused,
    // and writes nothing. It used to be downgraded, as an approval is, to a
    // request to approve: the opposite of what was sent, answered as taken.
    // An approval stays a request (below): asking is what the agent may do.
    if (input.principal !== "operator" && level === "human" && input.decision === "rejected") {
      return ok({
        stageId, status: "blocked", reasonCode: "operator", outputs: [], durationMs: Date.now() - startedAt,
        reason: `"${stageId}" declares human review: only the operator rejects it; nothing was recorded`,
      });
    }

    // Only an approval reaches here as an agent's decision on a human gate: its rejection was refused above.
    const asAgentOnHumanGate = input.principal !== "operator" && level === "human" && input.decision === "approved";
    const decision = asAgentOnHumanGate ? "requested" : input.decision;
    const origin = input.principal === "operator" ? "human" : "agent";
    if (origin === "human" && decision !== "requested" && !this.options.operatorKey) {
      return blocked(`no operator key is configured to sign with, so a human decision about "${stageId}" cannot be recorded`);
    }

    const stageIds = stage ? pipelineStages.map((s) => s.definition.id) : [stageId];
    // A stage that follows the episode's files (ADR-0099): no claim completes
    // it, so whether there is something to decide, and what, is asked of the
    // files, as `status` asks them.
    const evidence = this.options.stageEvidence?.appliesTo({ ref, episodeDir, stageIds }) ? this.options.stageEvidence : null;
    const ownFiles = evidence?.reviewed?.(stageId) ?? null;
    /** Whether what is decided on is the spec as it was sent back, and not as the pipeline has it. */
    let bySpec = false;
    /** The journal replayed and what of the stage is under review, or the answer that there is nothing to decide. */
    const read = async (): Promise<
      { events: JournalEvent[]; instance: Pick<StageInstance, "attempts" | "outputArtifacts"> } | { answer: Result<StageOutcome, ExecutionError> }
    > => {
      const events = await this.readJournal(episodeDir);
      if (!events.ok) return { answer: events };
      // The spec sent back, where the pipeline has no way to say it is finished: its files say whether it is.
      const asSentBack = async () => {
        const { paths, attempts } = specUnderReview(events.value, sentBack!, { unit: episodeSlug(ref), people: this.people(ref), now: this.now() });
        const verdict = await this.options.stageEvidence?.stages({ ref, episodeDir, operatorKey: this.options.operatorKey ?? null }).then((all) => all[stageId], () => undefined);
        if (verdict && verdict.state !== "completed") return { answer: blocked(`"${stageId}" is not finished, so there is nothing to review: ${verdict.reason}`, "unfinished") };
        bySpec = true;
        return { events: events.value, instance: { attempts: attempts as StageInstance["attempts"], outputArtifacts: paths } };
      };
      if (!stage) return asSentBack();
      if (ownFiles) {
        let verdict: StageEvidenceVerdict | undefined;
        try {
          verdict = (await evidence!.stages({ ref, episodeDir, operatorKey: this.options.operatorKey ?? null }))[stageId];
        } catch (e) {
          return { answer: err({ code: "EVIDENCE_UNREADABLE", message: `${episodeSlug(ref)}: its files cannot be read: ${e instanceof Error ? e.message : String(e)}` }) };
        }
        if (verdict?.state !== "completed") {
          return { answer: blocked(`"${stageId}" is not finished, so there is nothing to review: ${verdict?.reason ?? "the episode's files say nothing about it"}`, "unfinished") };
        }
        return { events: events.value, instance: { attempts: this.attemptsIn(events.value, stageIds, stageId, ref), outputArtifacts: ownFiles } };
      }
      let derived;
      try {
        derived = deriveExecutionState(events.value, stageIds, this.now(), this.whose(ref));
      } catch (e) {
        if (always) return asSentBack();
        return { answer: err({ code: "REPLAY_INVALID", message: `Journal and pipeline disagree: ${e instanceof Error ? e.message : String(e)}` }) };
      }
      const instance = derived.get(stageId)!;
      if (always && instance.status !== "completed" && instance.status !== "running") return asSentBack();
      if (instance.status !== "completed") {
        return { answer: blocked(`"${stageId}" has not completed, so there is nothing to review`, "unfinished") };
      }
      if (instance.outputArtifacts.length === 0) {
        return { answer: blocked(`"${stageId}" recorded no outputs, and a decision about nothing cannot be invalidated by anything`) };
      }
      return { events: events.value, instance };
    };

    // Asked before the lock, so a stage that runs is refused as not completed
    // rather than as held, and asked again under it.
    const first = await read();
    if ("answer" in first) return first.answer;

    // Under the stage's own lock, so a decision cannot interleave with a
    // re-run of the stage it is about. A live lease means the stage is
    // running, and the reading above has already refused that; the lock
    // closes the window between that reading and this write. The journal is
    // read again under it, and the take's files hashed under it (#215): what
    // is compared with what the caller was shown is what is signed.
    const lock = this.lock(episodeDir);
    const lease = await lock.acquire(`stage:${stageId}`, REVIEW_LOCK_TTL_MS);
    if (!lease.ok) return blocked(`"${stageId}" is held by a run; try again when it finishes`, "stage-held");
    let written: JournalEvent | null;
    let isBusy = false;
    const told = (why: JournalNotAdded): void => { isBusy = why === "busy"; };
    let again = false;
    let signed: ArtifactHash[] = [];
    let instance: Pick<StageInstance, "attempts" | "outputArtifacts">;
    try {
      const fresh = await read();
      if ("answer" in fresh) return fresh.answer;
      instance = fresh.instance;

      // The selected take's files, not whatever the latest attempt reported:
      // an attempt kept beside an operator's locked take is not what the stage
      // stands on (avg-qr4.6). A completion from before candidates were kept
      // has only the paths it reported.
      const selected = deriveTakes(fresh.events, stageIds, {
        people: this.people(ref), episode: episodeSlug(ref),
      }).get(stageId)!.selected;
      const reviewed = selected?.outputs && !ownFiles && !bySpec ? selected.paths : instance.outputArtifacts;
      const attemptNumber = attemptDecided(selected, instance.attempts);

      let outputs;
      try {
        outputs = await hashArtifacts(episodeDir, reviewed);
        signed = outputs;
      } catch (e) {
        return blocked(`"${stageId}" cannot be reviewed: ${e instanceof Error ? e.message : String(e)}`);
      }

      // Asked once there is something to name (ADR-0099): a stage whose files
      // are gone, or that recorded none, has said above why it is not decided on.
      if (input.sayWhat && origin === "human" && decision !== "requested" && input.reviewOf === undefined) {
        return err({
          code: "INPUT_INVALID",
          message: `reviewOf is required: send the one the status or the takes' listing gave for "${stageId}", so that the decision is about what was seen. Nothing was recorded`,
        });
      }

      // #215: what the caller was shown, against what would be signed. A
      // decision about other bytes, or another take, writes nothing.
      const now = reviewOfTake(attemptNumber, outputs);
      if (input.reviewOf !== undefined && input.reviewOf !== now) {
        return ok({
          stageId, status: "blocked", reasonCode: "changed", reviewOf: now, ...(attemptNumber > 0 ? { attemptNumber } : {}),
          outputs: [], durationMs: Date.now() - startedAt,
          reason:
            `"${stageId}" changed since it was shown: ${attemptNumber > 0 ? `its take is attempt ${attemptNumber}, and ` : ""}` +
            `its files are not the ones the decision names; nothing was recorded: look at it again`,
        });
      }

      // avg-qr4.3 final review, I5: an agent's request used to land after
      // the operator's signed grant, and the gate governs by the LAST review
      // event — so Pi asking for a review cancelled a current human approval.
      // Asked under the stage lock, so no grant can land between this read
      // and the write it guards.
      if (decision === "requested" && origin === "agent" && this.options.review) {
        let verdict;
        try {
          verdict = sentBack ? undefined : await this.options.review.isOutstanding(stageId, episodeDir, stage, { episode: episodeSlug(ref) });
        } catch {
          // A gate that cannot answer is not evidence of an approval; the
          // request is written, which can only make the stage wait.
          verdict = undefined;
        }
        if (verdict?.state === "approved") {
          return ok({
            stageId, status: "approved", outputs: instance.outputArtifacts, durationMs: Date.now() - startedAt,
            reason: level === "human"
              ? `"${stageId}" is already approved by the operator; nothing was requested`
              : `"${stageId}" is already approved; nothing was requested`,
          });
        }
      }

      let record;
      try {
        record = buildGateReview({
          stageId, decision,
          origin,
          actor: "runtime",
          // A person's decision on the spec, of either kind, is dated after every one before it,
          // also on a clock put back since: they are told by when they were signed (ADR-0107).
          ...(stageId === SPEC_STAGE && origin === "human" && decision !== "requested" ? { at: decisionTime(fresh.events, undefined, this.people(ref)) } : {}),
          binding: { planHash: planHashOf(stage?.definition ?? { id: stageId }), outputs },
          // Signed with the decision (avg-qr4.3 final review), so the receipt
          // cannot be carried into a sibling episode that shares its plan.
          episode: episodeSlug(ref),
          ...(note !== undefined ? { note } : {}),
          // A decision says what it was about, or that its caller said
          // nothing (#215); signed with it. A request decides nothing.
          ...(decision !== "requested" ? { reviewOf: input.reviewOf ?? null } : {}),
        });
      } catch (e) {
        return blocked(e instanceof Error ? e.message : String(e));
      }
      if (decision !== "requested" && origin === "human") record = signReceipt(record, this.options.operatorKey!);

      // The same said again, as it stands: it is recorded already, and one line says it.
      const stands = decision !== "requested" && origin === "human" ? governingReview(fresh.events, stageId, { people: this.people(ref), episode: episodeSlug(ref) }).event : null;
      again = stands !== null && this.people(ref).standingOf(stands.data).permits === true && saidOf(record) !== null && saidOf(stands.data as object) === saidOf(record);
      const line = { type: REVIEW_EVENT_FOR[decision], actor: "runtime" as const, episode: ref, data: { ...record } };
      if (again) written = stands as JournalEvent;
      else written = decision !== "requested" && origin === "human" ? await appendDecision(episodeDir, line, { told }) : await appendJournalEvent(episodeDir, line, { told });
    } finally {
      await lock.release(lease.value);
    }
    if (!written) {
      if (isBusy) return blocked(`the ${decision} decision for "${stageId}" was not recorded: ${LEDGER_BUSY}`, "stage-held");
      const full = await journalFull(episodeDir);
      return blocked(`the ${decision} decision for "${stageId}" could not be written to the journal${full ? `: ${full}` : ""}`);
    }

    // What a person's approval proves of the models that made the files
    // (ADR-0102): here alone, so whoever asks for the approval makes the same.
    const pairings = decision === "approved" && origin === "human" && stage
      ? await provenBy({ libraryRoot: this.options.libraryRoot, ref, episodeDir, stage, outputs: signed, approvedAt: written.at })
      : undefined;

    // After releasing the stage's own lock, not before: `markStale` writes a
    // SEPARATE event about OTHER stages, so holding `stage:${stageId}` across
    // it would block a concurrent run or review of this stage for no benefit
    // — the write this decision itself needed to protect already landed above.
    // A request (`decision === "requested"`) is never signed and never
    // changes what a dependent accepted, so it triggers nothing here.
    // Nor on a stage of files: what its change makes stale is read from them.
    if (!again && decision !== "requested" && !ownFiles && !bySpec && resolved.ok) {
      await this.markStale(episodeDir, ref, resolved.value, stageId);
    }

    return ok({
      stageId,
      status: decision,
      outputs: instance.outputArtifacts,
      durationMs: Date.now() - startedAt,
      ...(pairings ? { pairings } : {}),
      ...(asAgentOnHumanGate
        ? { reason: `"${stageId}" declares human review; approval requested — an operator must approve it` }
        : {}),
    });
  }

  /** `whoseInPlace` for an answer, which is given all the same where the files cannot be read. */
  private async whoseInPlace(...asked: Parameters<typeof whoseInPlace>): Promise<string> {
    return whoseInPlace(...asked).catch(() => "which take's files are in place could not be read");
  }

  /**
   * Finish a completion whose candidate does not become the take, because the
   * operator selected one (avg-qr4.6).
   *
   * The performer has just written the canonical paths, so the locked take's
   * files are put back over them — still under this attempt's lease, so
   * nothing can read the canonical paths in between and nothing can select
   * in between. No review request is written: the take did not change, and a
   * request would bury the decision that stands on it.
   *
   * With no locked take, a person chose one and this program cannot tell which
   * (takes.mjs `undecided`): none is put in place.
   */
  private async keepBesideLockedTake(
    episodeDir: string, ref: EpisodeRef, stage: ResolvedStage, sm: StageStateMachine,
    instance: EngineStageInstance, lockedTake: { attemptNumber: number; outputs: ArtifactHash[] | null } | null,
    digests: ArtifactHash[],
    done: { stageId: string; outputs: string[]; attemptNumber: number; leaseId: string; startedAt: number; kept: KeptEdit[]; origin: "human" | "agent" },
  ): Promise<StageOutcome> {
    const { stageId } = done;
    const notes = [
      `"${stageId}" attempt ${done.attemptNumber} was kept as a candidate; ` +
      (lockedTake ? `the operator's take, attempt ${lockedTake.attemptNumber}, stays selected` : `${UNDECIDED}. Until then the files there are this attempt's`),
    ];
    const kept = [...done.kept];
    const whereItStands = async () => (lockedTake
      ? `now ${await this.whoseInPlace(episodeDir, { ...lockedTake, outputs: lockedTake.outputs! }, { attemptNumber: done.attemptNumber, outputs: digests })}` : "");
    if (lockedTake) try {
      const bad = await verifyCandidate(episodeDir, stageId, lockedTake.attemptNumber, lockedTake.outputs!);
      if (bad) {
        notes.push(`its files could not be put back: ${bad}`, await whereItStands());
      } else {
        const left = await materialize(episodeDir, stageId, lockedTake.attemptNumber, lockedTake.outputs!, digests.map((d) => d.path),
          { ref, origin: done.origin, known: [lockedTake.outputs!, digests], kept });
        if (left.length > 0) notes.push(leftAsTheyWere(left));
      }
    } catch (e) {
      notes.push(`its files could not be put back: ${whyNotInPlace(episodeDir, e)}`, await whereItStands());
    }
    if (kept.length > 0) notes.push(saidKept(kept));

    await sm.complete(instance);

    // The stage stands on the locked take, so it is accepted exactly when
    // that take is.
    let status: OutcomeStatus = "completed";
    if (stage.definition.gates.review !== "none") {
      let verdict: ReviewVerdict | undefined;
      try {
        verdict = await this.options.review?.isOutstanding(stageId, episodeDir, stage, { episode: episodeSlug(ref) });
      } catch {
        verdict = undefined;
      }
      if (verdict?.state !== "approved") status = "awaiting_review";
    }
    return {
      stageId, status, outputs: done.outputs, attemptNumber: done.attemptNumber, leaseId: done.leaseId,
      durationMs: Date.now() - done.startedAt, reason: notes.join("; "),
    };
  }

  /**
   * Make an earlier candidate a stage's take (avg-qr4.6).
   *
   * Under the stage's own lock — the one a running attempt holds for its
   * lease and `review()` takes — with the journal re-read inside it, so the
   * compare-and-swap on `expected` compares against the record as it is, not
   * as it was before the lock was won. The candidate's kept files are
   * verified before anything is touched, put in place, and only then
   * recorded: the append is the commit point, and a crash before it leaves
   * drift that `takes()` reports and selecting again repairs.
   */
  async select(
    ref: EpisodeRef,
    pipeline: string,
    stageId: string,
    input: SelectInput,
  ): Promise<Result<StageOutcome, ExecutionError>> {
    const startedAt = Date.now();
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;
    const stage = resolved.value.stages.find((s) => s.definition.id === stageId);
    if (!stage) {
      return err({ code: "STAGE_UNKNOWN", message: `Pipeline "${pipeline}" declares no stage "${stageId}"` });
    }
    const blocked = (reason: string, reasonCode?: StageReasonCode): Result<StageOutcome, ExecutionError> =>
      ok({ stageId, status: "blocked", reason, ...(reasonCode ? { reasonCode } : {}), outputs: [], durationMs: Date.now() - startedAt });

    const origin = input.principal === "operator" ? "human" : "agent";
    if (origin === "human" && !this.options.operatorKey) {
      return blocked(`no operator key is configured to sign with, so an operator's selection for "${stageId}" cannot be recorded`);
    }

    const episodeDir = this.episodeDir(ref);
    const lock = this.lock(episodeDir);
    // Longer than `review()`'s thirty seconds: a selection hashes and copies
    // a take, which can be a rendered video, and a lock that lapsed halfway
    // would let a run start on files still being replaced.
    const lease = await lock.acquire(`stage:${stageId}`, SELECT_LOCK_TTL_MS);
    if (!lease.ok) return blocked(`"${stageId}" is held by a run; try again when it finishes`, "stage-held");

    let changed = false;
    let outcome: Result<StageOutcome, ExecutionError>;
    try {
      outcome = await (async (): Promise<Result<StageOutcome, ExecutionError>> => {
        const events = await this.readJournal(episodeDir);
        if (!events.ok) return events;
        const stageIds = resolved.value.stages.map((s) => s.definition.id);
        let derived;
        try {
          derived = deriveExecutionState(events.value, stageIds, this.now(), this.whose(ref));
        } catch (e) {
          return err({ code: "REPLAY_INVALID", message: `Journal and pipeline disagree: ${e instanceof Error ? e.message : String(e)}` });
        }
        // The lock should make this unreachable; a lockfile lost under a
        // live lease must not let a selection land in the middle of an attempt.
        if (derived.get(stageId)!.status === "running") {
          return blocked(`"${stageId}" is running; select a take when it finishes`);
        }

        const takes = deriveTakes(events.value, stageIds, {
          people: this.people(ref), episode: episodeSlug(ref),
        }).get(stageId)!;
        const current = takes.selected;
        const currentNumber = current?.attemptNumber ?? null;
        const describe = (n: number | null) => (n === null ? "none" : `attempt ${n}`);

        if (input.expected !== undefined && input.expected !== currentNumber) {
          return blocked(
            `the selected take of "${stageId}" is ${describe(currentNumber)}, not ${describe(input.expected)}: ` +
            `it changed since it was read, so nothing was selected`,
          );
        }
        const candidate = takes.candidates.find((c) => c.attemptNumber === input.attemptNumber);
        if (!candidate) {
          // Its lines are in a journal that a person set aside (ADR-0142).
          const { before } = derived.get(stageId)!;
          const kept = events.value.find(({ type }) => type === SET_ASIDE)?.data as { kept?: { file: string }[] } | undefined;
          if (before && before.takes > 0 && input.attemptNumber <= before.highest && !derived.get(stageId)!.attempts.some(({ number }) => number === input.attemptNumber)) {
            return blocked(
              `attempt ${input.attemptNumber} of "${stageId}" is in a journal that was set aside (${kept?.kept?.map(({ file }) => file).join(", ")}), and can be chosen no more: ` +
              `what it made is under attempts/${stageId}/${input.attemptNumber}/, where its files can be taken from by hand`,
            );
          }
          return blocked(
            `"${stageId}" has no candidate from attempt ${input.attemptNumber}: it never completed, ` +
            `or it completed before candidates were kept`,
          );
        }
        if (takes.undecided && origin !== "human") return blocked(UNDECIDED, "operator");
        const same = currentNumber === candidate.attemptNumber;
        if (current?.locked && origin !== "human" && !same) {
          return blocked(`the operator selected attempt ${currentNumber} of "${stageId}"; only the operator can change it`);
        }

        // A take recorded before a completion was held to it may name a person's file: it is chosen without it.
        const foreign = await notAStages(episodeDir, candidate.outputs.map((o) => o.path));
        const chosen = candidate.outputs.filter((o) => !pathsOf(foreign).includes(o.path));
        if (chosen.length === 0) return blocked(`attempt ${candidate.attemptNumber} of "${stageId}" cannot be selected: it holds nothing else, and ${leftAsTheyWere(foreign)}`);
        const bad = await verifyCandidate(episodeDir, stageId, candidate.attemptNumber, chosen);
        if (bad) return blocked(`attempt ${candidate.attemptNumber} of "${stageId}" cannot be selected: ${bad}`);

        const displaced = !same && current?.outputs ? current.paths : [];
        // Whose files are there, and which take the record still has: nothing was written in it.
        const whereItStands = async () =>
          `Now ${await this.whoseInPlace(episodeDir, { attemptNumber: candidate.attemptNumber, outputs: chosen }, current)}; the selected take is still ${describe(currentNumber)}`;
        const kept: KeptEdit[] = [];
        const by: Replacing = { ref, origin, known: [chosen, ...(current?.outputs ? [current.outputs] : [])], kept };
        let left: Left[];
        try {
          const others = await materialize(episodeDir, stageId, candidate.attemptNumber, chosen, displaced, by);
          left = [...foreign, ...others.filter((file) => !pathsOf(foreign).includes(file.path))];
        } catch (e) {
          return blocked(
            `attempt ${candidate.attemptNumber} of "${stageId}" could not be put in place: ` +
            `${whyNotInPlace(episodeDir, e)}${kept.length > 0 ? `; ${saidKept(kept)}` : ""}. ${await whereItStands()}`,
          );
        }
        const paths = chosen.map((o) => o.path);

        // Already the take: its files are back in place, and there is
        // nothing new to record — unless the operator is locking a take that
        // policy or an agent selected.
        if (same && !(origin === "human" && !current!.locked)) {
          return ok({
            stageId, status: "selected", outputs: paths, attemptNumber: candidate.attemptNumber,
            durationMs: Date.now() - startedAt,
            reason: `attempt ${candidate.attemptNumber} of "${stageId}" was already selected; its files are in place${left.length > 0 ? `; ${leftAsTheyWere(left)}` : ""}${kept.length > 0 ? `; ${saidKept(kept)}` : ""}`,
          });
        }

        let record = buildTakeSelection({
          stageId, origin, actor: "runtime", attemptNumber: candidate.attemptNumber,
          leaseId: candidate.leaseId, outputs: chosen, episode: episodeSlug(ref), previous: currentNumber, left: pathsOf(left),
        });
        if (origin === "human") record = signReceipt(record, this.options.operatorKey!);
        const written = await appendJournalEvent(episodeDir, {
          type: "take-selected", actor: "runtime", episode: ref, data: { ...record },
        });
        if (!written) {
          // Put the files back, so they keep agreeing with the record.
          let note = "";
          if (!same) {
            if (current?.outputs && !(await verifyCandidate(episodeDir, stageId, current.attemptNumber, current.outputs))) {
              await materialize(episodeDir, stageId, current.attemptNumber, current.outputs, paths, by)
                .catch(() => { note = "; the previous take's files could not be put back"; });
            } else {
              note = "; the previous take has no kept copy to put back, so the files now differ from the record";
            }
          }
          return blocked(`the selection of attempt ${candidate.attemptNumber} for "${stageId}" could not be written to the journal${note}${kept.length > 0 ? `; ${saidKept(kept)}` : ""}. ${await whereItStands()}`);
        }
        changed = !same;

        // A new take is something nobody has reviewed. Written under the lock,
        // as `complete()` writes its request, so it cannot bury a grant that
        // lands after it; skipped when the gate already accepts these bytes.
        let requestNote: string | undefined;
        if (changed && stage.definition.gates.review !== "none") {
          let verdict: ReviewVerdict | undefined;
          try {
            verdict = await this.options.review?.isOutstanding(stageId, episodeDir, stage, { episode: episodeSlug(ref) });
          } catch {
            verdict = undefined;
          }
          if (verdict?.state !== "approved") {
            const request = buildGateReview({
              stageId, decision: "requested", origin: "policy", actor: "runtime", episode: episodeSlug(ref),
              binding: { planHash: planHashOf(stage.definition), outputs: chosen },
            });
            const asked = await appendJournalEvent(episodeDir, {
              type: "approval-requested", actor: "runtime", episode: ref, data: { ...request },
            });
            requestNote = asked
              ? `"${stageId}" declares ${stage.definition.gates.review} review and the selected take is not accepted yet`
              : `the review request for "${stageId}" could not be written to the journal`;
          }
        }

        return ok({
          stageId, status: "selected", outputs: paths, attemptNumber: candidate.attemptNumber,
          durationMs: Date.now() - startedAt,
          ...(requestNote || left.length > 0 || kept.length > 0
            ? { reason: [requestNote, left.length > 0 ? leftAsTheyWere(left) : undefined, saidKept(kept)].filter(Boolean).join("; ") } : {}),
        });
      })();
    } finally {
      await lock.release(lease.value);
    }

    // Outside the stage's lock, as in `review()`: staleness is a separate
    // record about OTHER stages.
    if (changed) await this.markStale(episodeDir, ref, resolved.value, stageId);
    return outcome;
  }

  /**
   * Every stage's candidates and selected take, and whether the selected
   * take's files on disk still match its record (avg-qr4.6).
   *
   * This hashes; `status()`, which is polled, does not.
   */
  async takes(ref: EpisodeRef, pipeline: string): Promise<Result<EpisodeTakes, ExecutionError>> {
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;
    const episodeDir = this.episodeDir(ref);
    const events = await this.readJournal(episodeDir);
    if (!events.ok) return events;

    const takes = deriveTakes(events.value, resolved.value.stages.map((s) => s.definition.id), {
      people: this.people(ref), episode: episodeSlug(ref),
    });
    const stageIds = resolved.value.stages.map((s) => s.definition.id);
    const stages: StageTakesReport[] = [];
    const [first] = events.value;
    const leftOf = (id: string): number => (first?.type === SET_ASIDE ? (first.data as Partial<JournalSetAsideData>).stages?.[id]?.takes ?? 0 : 0);
    for (const stage of resolved.value.stages) {
      const entry = takes.get(stage.definition.id)!;
      const selected = entry.selected;
      const drift = selected?.outputs ? await driftOf(episodeDir, selected.outputs) : [];
      // What a decision about it would be about (#215), as `status()` says it;
      // for a take from before candidates were kept, from its files hashed now.
      let reviewOf: string | null = null;
      if (selected && stage.definition.gates.review !== "none") {
        const attemptNumber = selected.attemptNumber ?? attemptDecided(null, this.attemptsIn(events.value, stageIds, stage.definition.id, ref));
        if (selected.outputs) {
          reviewOf = await reviewOfNow(episodeDir, { attemptNumber, outputs: selected.outputs }, drift);
        } else {
          reviewOf = await hashArtifacts(episodeDir, selected.paths)
            .then((files) => reviewOfTake(attemptNumber, files), () => null);
        }
      }
      stages.push({
        stageId: entry.stageId,
        selected: selected
          ? {
            attemptNumber: selected.attemptNumber, origin: selected.origin, locked: selected.locked,
            at: selected.at, paths: selected.paths, verified: selected.verified, legacy: selected.outputs === null,
            ...(selected.who ? { who: selected.who } : {}),
          }
          : null,
        ...(leftOf(entry.stageId) > 0 ? { left: leftOf(entry.stageId) } : {}),
        candidates: entry.candidates.map((c) => ({
          attemptNumber: c.attemptNumber, at: c.at, outputs: c.outputs,
          selected: selected?.attemptNumber === c.attemptNumber,
        })),
        // `drifted` as before, and `drift` with the kind of each (#232).
        drifted: drift.map((d) => d.path),
        drift,
        ...(reviewOf ? { reviewOf } : {}),
        refused: entry.refused,
      });
    }
    return ok({ ref, pipeline, stages });
  }

  /**
   * Perform one stage here and now.
   *
   * Exactly `claim`, then the configured dispatcher, then `complete` — not a
   * parallel implementation that happens to agree with them.
   */
  async run(
    ref: EpisodeRef,
    pipeline: string,
    opts: { stage?: string; dryRun?: boolean; principal?: Principal; rerun?: boolean } = {},
  ): Promise<Result<StageOutcome, ExecutionError>> {
    const startedAt = Date.now();

    const claimed = await this.claimInternal(ref, pipeline, opts, (stage) => {
      if (!this.options.dispatcher) {
        return `no dispatcher is configured, so "${stage.definition.id}" cannot be performed`;
      }
      if (this.options.dispatcher.canDispatch?.(stage) === false) {
        return `the configured dispatcher does not handle "${stage.definition.id}"`;
      }
      return null;
    });
    if (!claimed.ok) return claimed;

    const { outcome, stage, ctx } = claimed.value;
    if (outcome.status !== "claimed" || !stage || !ctx) return ok(outcome);

    const stageId = stage.definition.id;
    // What ran here cannot be sent again as a claim's holder would: a run whose end waited for the ledger in vain runs again.
    const ended = (value: StageOutcome): StageOutcome => value.reasonCode !== "stage-held" ? value
      : { ...value, status: "failed", reasonCode: undefined, reason: `"${stageId}" ran, and nothing of its end was recorded: another writer holds the unit's ledger for a moment. It will re-run once its lease lapses` };
    // Non-null rather than a destructure: `claimed` carries this on every
    // `claimed` outcome, but the type cannot say so.
    const leaseId = outcome.leaseId!;

    // ── Dispatch ──────────────────────────────────────────────────────────
    let outputs: string[];
    try {
      outputs = await this.options.dispatcher!.dispatch(stage, ctx);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // `complete` decides whether this failure may still be recorded — a
      // lapsed claim writes nothing at all. Either way the caller hears what
      // its dispatcher actually did, which is the one thing `complete`
      // cannot read back out of the journal.
      const failed = await this.complete(ref, pipeline, stageId, {
        leaseId, failed: true, error: message, ...(opts.principal ? { principal: opts.principal } : {}),
      });
      if (!failed.ok) return failed;
      const value = ended(failed.value);
      const reason = value.reason === message
        ? message
        : `${value.reason} (it then threw: ${message})`;
      // A stage that builds, whatever its name, refuses a spec a person sent back as it starts (ADR-0107): by the code a claim has.
      return ok({ ...value, reason, ...(isSpecSentBack(e) ? { reasonCode: e.code } : (e as { code?: unknown } | null)?.code === "no-browser" ? { reasonCode: "no-browser" as const } : {}), durationMs: Date.now() - startedAt });
    }

    // The claimer closes its own claim: an operator's run of an attended
    // stage is the operator's to complete (#216).
    const done = await this.complete(ref, pipeline, stageId, {
      outputs, leaseId, ...(opts.principal ? { principal: opts.principal } : {}),
    });
    return done.ok ? ok({ ...ended(done.value), durationMs: Date.now() - startedAt }) : done;
  }

  /**
   * Record a failed attempt and release its lease, in that order.
   *
   * Only ever reached with an attempt this process still holds: both call
   * sites ask `held()` immediately before calling, which reads the lease's
   * own `expiresAt` off the journal. That guard, not the structural "no open
   * attempt" refusal higher up, is what keeps a lapsed holder from appending
   * a terminal event after a second holder has already closed the stage —
   * the structural check was only true at the instant `deriveExecutionState`
   * ran, and `validateOutputs` sits between there and here.
   *
   * Returns whether the journal write landed. `appendJournalEvent` returns
   * null instead of throwing, and a dropped `stage-failed` means the lease
   * is still open as far as every other reader is concerned; the lease is
   * left to lapse rather than released, so the journal and the lockfile
   * agree. The caller says so out loud.
   */
  private async recordFailure(
    episodeDir: string, ref: EpisodeRef, sm: StageStateMachine,
    instance: EngineStageInstance, stageId: string, leaseId: string,
    attemptNumber: number, error: string, told?: (why: JournalNotAdded) => void,
  ): Promise<boolean> {
    const recorded = await appendJournalEvent(episodeDir, {
      type: "stage-failed", actor: "runtime", episode: ref,
      data: { stageId, leaseId, attemptNumber, error, retryable: true },
    }, { told });
    if (!recorded) return false;
    await sm.fail(instance, error, true);
    return true;
  }

  /**
   * Run named stages again.
   *
   * There is no separate machinery: a completed stage that is named explicitly
   * takes a fresh lease, which replay reads as a new attempt — `completed ->
   * pending` is a legal transition precisely because the journal is cumulative
   * across runs.
   *
   * Every id is validated against the resolved pipeline before any of them
   * runs. A typo in the third of three ids must not leave the first two
   * reran with no way for the caller to know it happened — a caller asking
   * for three reruns and getting one, undocumented, is worse than getting
   * none plus a clear error.
   *
   * Stops at the first stage that does not complete, so a caller is not left
   * guessing which of several reruns is responsible for the state they see.
   * A hard error partway through (the journal becoming unreadable, say) does
   * not discard what already ran: it rides along on the error as
   * `partialOutcomes`.
   */
  async rerun(
    ref: EpisodeRef,
    pipeline: string,
    stageIds: string[],
  ): Promise<Result<StageOutcome[], ExecutionError>> {
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;

    const declared = new Set(resolved.value.stages.map((s) => s.definition.id));
    for (const stageId of stageIds) {
      if (!declared.has(stageId)) {
        return err({ code: "STAGE_UNKNOWN", message: `Pipeline "${pipeline}" declares no stage "${stageId}"` });
      }
    }

    const outcomes: StageOutcome[] = [];
    for (const stageId of stageIds) {
      // A rerun is what this asks for, in so many words (#235).
      const outcome = await this.run(ref, pipeline, { stage: stageId, rerun: true });
      if (!outcome.ok) return err({ ...outcome.error, partialOutcomes: outcomes });
      outcomes.push(outcome.value);
      if (outcome.value.status !== "completed") break;
    }
    return ok(outcomes);
  }

  /**
   * Which stages a rerun would touch.
   *
   * The stage map `planRerun` needs is exactly what replay produces, so this
   * is replay plus the planner — no new machinery, and no second notion of
   * what a rerun covers.
   *
   * A `StalenessReport` is computed here — via `propagate`, the same function
   * `markStale` calls — only for `rerun-affected-downstream`, the one mode
   * that reads one; the other three derive their rerun set from the stage map
   * alone and would silently plan nothing against a report that named stages
   * they never asked about. With no `selectedStages` there is nothing to
   * propagate FROM, so that case is refused before the planner is even asked,
   * with a message naming what is missing rather than the planner's generic
   * "not computed yet". The episode slug is built from `ref` and passed
   * through explicitly, so the plan names the episode it was actually
   * computed for rather than falling back to the pipeline's name.
   */
  async planRerun(
    ref: EpisodeRef,
    pipeline: string,
    mode: RerunMode,
    selectedStages: string[] = [],
  ): Promise<Result<RerunPlan, ExecutionError>> {
    const resolved = await this.resolve(pipeline, ref);
    if (!resolved.ok) return resolved;

    // Validated before anything else — including before the journal is read
    // — for the same reason `rerun()` validates every id up front: an
    // unknown id silently dropped from the rerun set is not a smaller rerun,
    // it is a rerun of the wrong thing with no record that anything was
    // refused. Without this, `rerun-selected --stages typo-id` planned zero
    // stages and reported "0 stage(s)" at exit 0 — this task's own defect,
    // recreated one layer up from where Task 3 already closed it in
    // `rerun()`.
    const declared = new Set(resolved.value.stages.map((s) => s.definition.id));
    for (const stageId of selectedStages) {
      if (!declared.has(stageId)) {
        return err({ code: "STAGE_UNKNOWN", message: `Pipeline "${pipeline}" declares no stage "${stageId}"` });
      }
    }

    const episodeDir = this.episodeDir(ref);
    const events = await this.readJournal(episodeDir);
    if (!events.ok) return events;

    const stageIds = resolved.value.stages.map((s) => s.definition.id);
    let derived;
    try {
      derived = deriveExecutionState(events.value, stageIds, this.now(), this.whose(ref));
    } catch (e) {
      return err({
        code: "REPLAY_INVALID",
        message: `Journal and pipeline disagree: ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    const engineInstances = new Map(
      resolved.value.stages.map((s) => [
        s.definition.id, this.toEngineInstance(derived.get(s.definition.id)!, s),
      ]),
    );

    const slug = episodeSlug(ref);

    let report;
    if (mode === "rerun-affected-downstream") {
      if (selectedStages.length === 0) {
        // Refused here, before the planner (and before `propagate`, which has
        // nothing to compute FROM with no changed stages): a mode this build
        // implements but a caller who forgot to name what changed. Not
        // STAGE_UNKNOWN — nothing named here is unknown, a required argument
        // is simply absent.
        return err({
          code: "MODE_UNSUPPORTED",
          message: 'mode "rerun-affected-downstream" needs the stages that changed (--stages a,b)',
        });
      }
      report = propagate(resolved.value, selectedStages, slug);
    }

    try {
      return ok(planRerun(report, resolved.value, engineInstances, mode, selectedStages, slug));
    } catch (e) {
      // The planner still throws for a mode this switch does not otherwise
      // reach with a report — kept as a catch-all rather than trusted to
      // never fire twice for the same reason.
      return err({
        code: "MODE_UNSUPPORTED",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/** Every stage this one is built on has completed. */
export function dependenciesMet(
  stage: ResolvedStage,
  derived: Map<string, { status: string }>,
): boolean {
  return (stage.definition.dependsOn ?? []).every(
    (id) => derived.get(id)?.status === "completed",
  );
}

/**
 * The "channel/series/episode" slug a human receipt signs and the review gate
 * compares against (avg-qr4.3 final review), and staleness reports name.
 */
export function episodeSlug(ref: EpisodeRef): string {
  return `${ref.channel}/${ref.series}/${ref.episode}`;
}
