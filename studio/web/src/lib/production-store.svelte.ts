/**
 * Driving a production from the studio.
 *
 * The studio could read and edit but never act: it called thirteen endpoints
 * and none of them were /execute, /approve or /snapshot. You could comment on
 * a scene and have no way to ask for it again.
 *
 * This is the acting half — stage status, and the four things you can do about
 * it. Every action reports what the service actually said; nothing here
 * pretends to have succeeded.
 */

import { getGatewayClient } from "./gateway.svelte.ts";
import { GatewayClientError } from "$contracts/client";

/**
 * A stage's place in its pipeline, as the execution service reports it.
 *
 * Seven members and no synonyms. The previous set carried `awaiting_approval`
 * beside `awaiting_review` and `complete` beside `completed` — two spellings
 * for one state each, from two vocabularies, of which the runtime emitted
 * neither pair consistently.
 *
 * `stale` joined afterward (avg-qr4.3, task 11): a completed stage an
 * upstream decision has outrun since it ran. Type only, like the rest of
 * this set — the projection that produces it is the execution service's.
 */
export type StageState =
  | "pending" | "runnable" | "running" | "blocked" | "failed" | "completed" | "awaiting_review"
  | "stale";

// This mirrors `StageState` in studio/runtime/src/execution/types.ts. The
// studio cannot import from the runtime package, so the two are separate
// declarations of one vocabulary and must be changed together. `actionsFor`'s
// `default` branch is what keeps a drift safe rather than silent: a member
// added there and not here yields no buttons, never the wrong ones.

export interface StageStatus {
  /**
   * `stageId`, NOT `id`. The gateway's /status returns the execution
   * service's report verbatim, and its field is `stageId`. While this said
   * `id`, `runStage(stage.id)` posted to `/stages/undefined/execute` — the
   * same defect that silently broke `routes/workspace.ts` and
   * `events/publisher.ts`.
   */
  stageId: string;
  state: StageState;
  dependsOn: string[];
  /** Artifact labels this stage produces, e.g. ["script.md"]. */
  produces: string[];
  /**
   * Why the stage is in this state, when there is something to say. Set for
   * `blocked` and `pending`. It is the only thing a stage with no available
   * action has to offer a reader, so the panel shows it.
   */
  stateReason?: string;
  /**
   * What a claim of it would be (#235): `first`, `retry`, or `rerun` for
   * finished work (completed, stale, waiting for its review), which the
   * service runs again only when asked for a rerun. Absent from a gateway
   * before it, and while the stage runs.
   */
  claimKind?: "first" | "retry" | "rerun";
  /**
   * What a decision about this stage is about (#215): its selected take's
   * attempt and its files' bytes, opaque. Sent back with approve and reject,
   * so a take that changed after the page showed it is not decided unseen.
   * Absent where there is nothing to decide, and from a gateway before it.
   */
  reviewOf?: string;
  /** What holds it, as a code (#218): `attendance` when a person has to take it. */
  stateReasonCode?: string;
  /** Present, and true, on a stage that declares `autopilot: false` (#218). */
  attended?: true;
  /** Its claim, while one is held: `forAgent` when the operator took it for the agent (#216). */
  lease?: { state: "none" | "live" | "expired"; holder?: string; expiresAt?: string; forAgent?: true; leaseId?: string };
}

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

/**
 * What a route says went wrong.
 *
 * Two shapes, because two kinds of route answer here. The execution service's
 * routes — execute, claim, complete, rerun-plan, status — return
 * `ExecutionError`, `{ code, message }`. The two that still shell out through
 * `RuntimeClient` — approve, and snapshot on its success path — return a bare
 * string. Anything that renders one of these must handle both: while this was
 * typed `string`, `res.error` for /execute rendered as `[object Object]`.
 */
export type RouteError = string | { code?: string; message?: string };

/** The error as a sentence, whichever of the two shapes arrived. */
export function errorText(error: RouteError | undefined): string | null {
  if (typeof error === "string") return error.length > 0 ? error : null;
  return error?.message ?? null;
}

/** The error's code, when the route returned the structured shape. */
function errorCode(error: RouteError | undefined): string | null {
  return typeof error === "object" && error !== null ? (error.code ?? null) : null;
}

/**
 * What a single-stage call reports back.
 *
 * Mirrors `StageOutcome` in studio/runtime/src/execution/types.ts, narrowed to
 * the fields the studio reads.
 */
interface StageOutcomeView {
  stageId?: string | null;
  status: string;
  reason?: string;
  outputs?: string[];
  attemptNumber?: number;
  leaseId?: string;
  expiresAt?: string;
  /** The operator took the stage for the agent (#216). */
  forAgent?: true;
}

/**
 * The outcome statuses that mean the stage moved forward.
 *
 * `claimed` is here even though nothing in the studio calls /claim yet: a
 * successful claim IS the stage advancing — it is leased and a performer is
 * on it — and leaving it out would have made the one thing a future claim
 * button does correctly render as an error. Anything absent from this set is
 * a verdict that the work did not happen (`blocked`, `failed`, `idle`),
 * delivered inside an `ok: true` envelope because the service reached it
 * deliberately. A status added to `OutcomeStatus` and not here reports as a
 * refusal, which is the safe direction to be wrong in.
 *
 * `approved` and `rejected` joined it in avg-qr4.3, task 11: `/approve` and
 * `/reject` answer `{ ok: true, outcome }` like every other single-stage
 * route, and a recorded review decision is the gate reached deliberately,
 * not a stage that failed to run. `requested` joins them for a different
 * reason — nothing was approved, the caller held only the agent token — but
 * its `reason` is exactly what that caller needs to read, and only members
 * of this set reach `lastMessage` rather than `error`. Leaving it out
 * rendered the studio's own expected, safe-failure outcome as if the request
 * itself had gone wrong.
 *
 * `selected` (avg-qr4.6) is `/select` putting a kept candidate in place: the
 * stage now stands on the take the caller chose. Nothing in the studio calls
 * it yet; it is here for the same reason `claimed` is.
 */
const ADVANCED = new Set([
  "completed", "awaiting_review", "would-run", "claimed", "approved", "rejected", "requested", "selected",
  // A claim given back (#237), which is what Take it back asks for (#216).
  "released",
]);

/** What happened, for an outcome that carries no reason of its own. */
function describeOutcome(outcome: StageOutcomeView): string {
  const who = outcome.stageId ?? "The stage";
  if (outcome.status === "completed") {
    return (outcome.outputs ?? []).length > 0
      ? `${who} completed — wrote ${(outcome.outputs ?? []).join(", ")}`
      : `${who} completed`;
  }
  if (outcome.status === "awaiting_review") return `${who} completed and is awaiting review`;
  if (outcome.status === "would-run") return `${who} would run — nothing was written`;
  // Taken for the agent (#216): the agent's own claim of the stage is
  // answered with this one, so there is no id to hand over.
  if (outcome.status === "claimed" && outcome.forAgent) {
    return `${who} is taken for the agent until ${outcome.expiresAt ?? "it lapses"} — no work has run yet. ` +
      `Ask the agent to claim the stage, perform it and complete it; it finds this claim itself. ` +
      `Review is still yours where the stage asks for one.`;
  }
  if (outcome.status === "claimed") return `${who} is claimed — no work has run yet. Give the agent this leaseId: ${outcome.leaseId ?? "missing (do not complete)"}. Expires: ${outcome.expiresAt ?? "unknown"}. Perform the work, then complete this exact lease; review is still required where configured.`;
  if (outcome.status === "released") return `${who}: the claim was given back; the stage is as it was before it`;
  if (outcome.status === "approved") return `${who} approved`;
  if (outcome.status === "rejected") return `${who} rejected`;
  if (outcome.status === "selected") {
    return outcome.attemptNumber !== undefined
      ? `${who} now stands on attempt ${outcome.attemptNumber}`
      : `${who} take selected`;
  }
  return `${who}: ${outcome.status}`;
}

/**
 * What the studio is allowed to offer for a stage in a given state.
 *
 * Only what the service will accept. A button the service refuses is worse
 * than no button: the Run Stage button used to report success for a request
 * that printed advice to a log and executed nothing.
 */
export function actionsFor(state: string, source: "journal" | "files" = "journal"): Array<"run" | "approve" | "reject"> {
  // A series episode's stages follow its files (avg-qwc): Pi's tools make
  // them and the operator approves its sheet in the Storyboard. Its spec can
  // be approved or sent back by the same routes as any stage (ADR-0099), and
  // this page does not offer it yet: a button for it sends the stage's
  // `review.reviewOf`, not `reviewOf`. The other stages are not decided on.
  if (source === "files") return [];
  switch (state) {
    // Runnable now; completed and failed are reruns, which the service
    // supports for an explicitly named stage. `stale` (avg-qr4.3, task 11)
    // is a completed stage an upstream decision has outrun — re-running it
    // is the same action as any other rerun. A run of finished work asks
    // for it (`rerun: true`, #235): see `runStage`.
    case "runnable":
    case "completed":
    case "failed":
    case "stale":
      return ["run"];
    // `reject` (task 11) is the other half of a manual gate: a note
    // recorded instead of an approval. A button the service refuses is
    // worse than none, and /reject requires the same stage state /approve
    // does.
    case "awaiting_review":
      return ["approve", "reject"];
    // pending, blocked, running — and anything this build does not know.
    default:
      return [];
  }
}

/**
 * Only an operator may take a stage for the agent, and only one a person has
 * to take (#216): the agent claims any other itself. The server still checks
 * every gate.
 */
export function canClaimForAgent(stage: StageStatus | undefined, source: "journal" | "files", operator: boolean): boolean {
  if (!operator || source !== "journal" || !stage || !stage.attended) return false;
  return stage.state === "runnable" || (stage.state === "blocked" && stage.stateReasonCode === "attendance");
}

class ProductionStore {
  ref = $state<EpisodeRef | null>(null);
  stages = $state<StageStatus[]>([]);
  pipeline = $state<string | null>(null);
  /** Where the stages' states come from: the journal, or a series episode's files (avg-qwc). */
  source = $state<"journal" | "files">("journal");

  loading = $state(false);
  /** Stage id currently running an action, so the UI can disable it. */
  busyStage = $state<string | null>(null);
  error = $state<string | null>(null);
  /** Last thing the service said, shown verbatim rather than summarised. */
  lastMessage = $state<string | null>(null);
  /** True when the episode has no resolved pipeline snapshot yet. */
  needsSnapshot = $state(false);

  #base(): string {
    const r = this.ref!;
    return (
      `/api/channels/${encodeURIComponent(r.channel)}` +
      `/series/${encodeURIComponent(r.series)}` +
      `/episodes/${encodeURIComponent(r.episode)}`
    );
  }

  async load(ref: EpisodeRef): Promise<void> {
    this.ref = ref;
    this.loading = true;
    this.error = null;
    this.needsSnapshot = false;

    try {
      const res = await getGatewayClient().fetchJSON<{
        ok: boolean;
        data?: { pipeline?: string; source?: "journal" | "files"; stages?: StageStatus[] };
        error?: RouteError;
      }>(`${this.#base()}/status`);

      if (!res.ok) {
        // An episode with no snapshot is a normal state, not a failure: it has
        // simply never been resolved. Say so, and offer the fix.
        //
        // Matched on the code, not on the prose: the message is free text and
        // was never a contract. While this tested /pipeline not found/ against
        // `res.error`, the object stringified to "[object Object]" and could
        // never match, so a fresh episode showed a raw error where the offer
        // to resolve it belongs.
        this.needsSnapshot = errorCode(res.error) === "PIPELINE_UNRESOLVED";
        this.error = this.needsSnapshot ? null : (errorText(res.error) ?? "Status failed");
        this.stages = [];
        return;
      }

      this.pipeline = res.data?.pipeline ?? null;
      this.source = res.data?.source === "files" ? "files" : "journal";
      this.stages = (res.data?.stages ?? []).map((s) => ({
        ...s,
        produces: (s.produces ?? []).map((p: unknown) =>
          typeof p === "string" ? p : ((p as { label?: string }).label ?? ""),
        ),
      }));
      await this.#fillReviewOf();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.stages = [];
    } finally {
      this.loading = false;
    }
  }

  /**
   * What a decision is about, for a stage that waits for one and whose status
   * does not say it: one completed before its files' digests were recorded.
   * The takes' listing hashes them and does. The gateway takes no decision of
   * the operator's without it (ADR-0099), so it is read when the stage is
   * shown, not when the button is pressed. Without the takes the stage is
   * shown all the same, and the gateway says what a decision lacks.
   */
  async #fillReviewOf(): Promise<void> {
    if (this.source !== "journal" || !this.stages.some((s) => s.state === "awaiting_review" && !s.reviewOf)) return;
    try {
      const takes = await getGatewayClient().fetchJSON<{ ok: boolean; stages?: { stageId: string; reviewOf?: string }[] }>(`${this.#base()}/takes`);
      this.stages = this.stages.map((s) => {
        const reviewOf = s.state === "awaiting_review" && !s.reviewOf ? takes?.stages?.find((take) => take.stageId === s.stageId)?.reviewOf : undefined;
        return reviewOf ? { ...s, reviewOf } : s;
      });
    } catch { /* the status is shown as it was read */ }
  }

  async #act(stageId: string | null, path: string, body: unknown = {}): Promise<void> {
    if (!this.ref || this.busyStage) return;
    this.busyStage = stageId ?? "*";
    this.error = null;
    this.lastMessage = null;

    try {
      const res = await getGatewayClient().fetchJSON<{
        ok?: boolean;
        error?: RouteError;
        outcome?: StageOutcomeView;
        data?: { message?: string };
        message?: string;
        snapshot?: { message?: string };
      }>(`${this.#base()}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

      if (res.ok === false) {
        this.error = errorText(res.error) ?? "The service refused that";
        return;
      }

      // `ok: true` means the service reached a verdict, not that the work
      // happened. The single-stage routes answer `{ ok: true, outcome: {
      // status: "blocked", reason } }` for a stage they declined to run, and
      // this used to set lastMessage to "Done" for it — a button reporting
      // success for work that never took place, which is what Run Stage did
      // for its entire life.
      const outcome = res.outcome;
      const refusal = outcome && !ADVANCED.has(outcome.status)
        ? (outcome.reason ?? describeOutcome(outcome))
        : null;
      const said = refusal
        ? null
        : outcome
          ? (outcome.reason ?? describeOutcome(outcome))
          : (res.data?.message ?? res.snapshot?.message ?? res.message ?? "Done");

      // Reloaded before the verdict is applied, not after: a refused or failed
      // attempt still changes the stage list, and `load` clears `error` on the
      // way in, so setting it first would erase what we are here to report.
      await this.load(this.ref);
      if (refusal) {
        // The refusal answers what the user clicked, so it is never dropped.
        // `??=` did drop it whenever the reload set an error of its own — the
        // reader then saw a status failure with no hint that their run had
        // been refused, which is the exact substitution this task exists to
        // close. A reload error is a second, separate fact; both are shown.
        this.error = this.error && this.error !== refusal
          ? `${refusal}\n\nReading status afterwards also failed: ${this.error}`
          : refusal;
      } else {
        this.lastMessage = said;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // #215: the stage is no longer what the page showed when the decision
      // was made, and nothing was recorded. Show it as it is now, so the
      // next click is about what the person sees.
      if (err instanceof GatewayClientError && err.code === "CONFLICT" && this.ref) {
        await this.load(this.ref);
        // The status read again should name what the gateway says is there
        // now. If it does not, another click would be refused the same way:
        // say so, rather than offer a decision that cannot land.
        const current = err.details?.currentReviewOf;
        const shownNow = stageId ? this.stages.find((s) => s.stageId === stageId)?.reviewOf : undefined;
        this.error = typeof current === "string" && shownNow !== current
          ? `${message}\n\nThe stage's status does not yet show what is there now, so a decision from this page ` +
            `would be refused again. Read the stage again in a moment; if this stays, report it.`
          : `${message}\n\nThe stage is shown again as it is now.`;
      } else {
        this.error = message;
      }
    } finally {
      this.busyStage = null;
    }
  }

  /** What a decision about the stage is about, as the page shows it (#215). */
  #reviewOf(stageId: string): { reviewOf?: string } {
    const reviewOf = this.stages.find((s) => s.stageId === stageId)?.reviewOf;
    return reviewOf ? { reviewOf } : {};
  }

  /** Freeze the pipeline this episode is produced under. */
  resolveSnapshot(): Promise<void> {
    return this.#act(null, "/snapshot");
  }

  /**
   * What a run or a claim of the stage asks for: a rerun where the status
   * says a claim of it would be one (#235). The service refuses to run
   * finished work again unless asked; the button that offers "run" on a
   * completed or stale stage, and "regenerate" on one waiting for review,
   * means exactly that. Nothing more for a first run or a retry.
   */
  #runBody(stageId: string): Record<string, unknown> {
    return this.stages.find((s) => s.stageId === stageId)?.claimKind === "rerun" ? { rerun: true } : {};
  }

  /** Run one stage. */
  runStage(stageId: string): Promise<void> {
    return this.#act(stageId, `/stages/${encodeURIComponent(stageId)}/execute`, this.#runBody(stageId));
  }

  /**
   * Take an attended stage for the agent (#216): the agent's own claim of it
   * is then answered with this one. Does not execute or approve it.
   */
  claimStage(stageId: string): Promise<void> {
    return this.#act(stageId, `/stages/${encodeURIComponent(stageId)}/claim`, { ...this.#runBody(stageId), forAgent: true });
  }

  /**
   * Give back a claim the operator took for the agent (#216): the release
   * a holder makes (#237), with the claim's id from the operator's own
   * status, which is the only place the page reads it.
   */
  takeBack(stageId: string): Promise<void> {
    const leaseId = this.stages.find((s) => s.stageId === stageId)?.lease?.leaseId;
    if (!leaseId) {
      this.lastMessage = null;
      this.error = "This status does not carry the claim's id, which giving it back needs: sign in as operator, " +
        "or read the stage again. Nothing was given back.";
      return Promise.resolve();
    }
    return this.#act(stageId, `/stages/${encodeURIComponent(stageId)}/complete`, {
      leaseId, released: true, reason: "taken back by the operator",
    });
  }

  /** Approve a stage waiting at a gate. */
  approveStage(stageId: string): Promise<void> {
    return this.#act(stageId, `/stages/${encodeURIComponent(stageId)}/approve`, this.#reviewOf(stageId));
  }

  /** Reject a stage's output. The note is what the next attempt has to fix. */
  rejectStage(stageId: string, note: string): Promise<void> {
    return this.#act(stageId, `/stages/${encodeURIComponent(stageId)}/reject`, { note, ...this.#reviewOf(stageId) });
  }

  /**
   * The stage that produces an artifact.
   *
   * This is what turns a comment into an action: a review anchored to
   * `artifacts/script.md` can offer to run the stage that produced it, because
   * stages declare what they produce.
   */
  stageProducing(targetPath: string): StageStatus | null {
    if (!targetPath) return null;
    const file = targetPath.split("/").pop() ?? targetPath;
    return this.stages.find((s) => s.produces.includes(file)) ?? null;
  }
}

export const production = new ProductionStore();
