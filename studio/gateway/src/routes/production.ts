// ── Production Routes ───────────────────────────────────────────────────────
//
// Orchestration endpoints that map Pi agent tools to the pipeline runtime.
// All POST/DELETE operations require authentication.
// GET operations are read-only projections.

import type { FastifyInstance, FastifyReply } from "fastify";
import { runtimeRefusal, type RuntimeClient, type EpisodeRef } from "../runtime/client.js";
import type { WorkspaceService, NotInLibrary } from "../workspace/service.js";
import { ErrorCode, GatewayError, refuse, withoutPlaces, type ErrorCodeType } from "../errors/index.js";
import { EPISODE_SKELETON, pipelineTold, whyNotNamed, type ExecutionError, type Result, type StageOutcome } from "@studio/runtime";
import type { RerunMode } from "@studio/runtime";
import { EVERY_STAGE, workBegins } from "../requests/keys.js";
import { makeExecutionService, DEFAULT_PIPELINE } from "../runtime/service.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { placeAsked } from "@studio/contracts/src/guarded-write.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { besideUnreported } from "@studio/contracts/src/turn-files.mjs";
import { originOf } from "../journal/edits.js";
import { isName, unitFolder } from "../agent/session-record.js";
import { FilmError, existingUnitDir, filmUnit, levelOf, listScenes, listShots, sceneUnit, shotUnit, unitKey, unitOf } from "@studio/film";
import type { ReviewsWaiting, WaitingReview } from "../contracts/types.js";
import type { OutcomeAnswer, ProductionRefusal, StatusAnswer, TakesAnswer } from "@studio/contracts/bindings/ts/production-answers.ts";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { readReviewRecords, readStandingRejections, type UnitReviewRecord } from "../runtime/reviews.js";

/** A single execute call advances at most this many stages before returning. */
const MAX_STAGES_PER_EXECUTE = 20;

/**
 * Why a run ended, when the reason is not visible in the stage list.
 *
 * `truncated` is the one a summary cannot be allowed to omit: if the cap is
 * reached with every stage completing, the loop exits the same way it would
 * after a finished pipeline, and "20 completed, 0 failed, 20 total" reads as
 * a finish. It is not one — more stages may remain.
 *
 * `halted` carries the service's error for a run that could not even select
 * a stage. Without it a pipeline that failed to resolve produced "Nothing to
 * do", which is what a genuinely finished episode produces. That distinction
 * is the one avg-qr4.1's `sawCompletion` bought, and it has to survive here.
 */
interface RunNote {
  truncated?: boolean;
  limit?: number;
  halted?: string;
}

/** The shape the web UI already reads. Kept deliberately unchanged. */
function report(
  ref: { channel: string; series: string; episode: string },
  pipeline: string,
  stages: StageOutcome[],
  startedAt: number,
  note: RunNote = {},
) {
  const totalDurationMs = Date.now() - startedAt;
  const seconds = (totalDurationMs / 1000).toFixed(1);
  const count = (status: StageOutcome["status"]) => stages.filter((s) => s.status === status).length;
  const parts = [`${count("completed")} completed`, `${count("failed")} failed`];
  // A run that halted is not a run that finished.
  if (count("awaiting_review") > 0) parts.push(`${count("awaiting_review")} awaiting review`);
  if (count("blocked") > 0) parts.push(`${count("blocked")} blocked`);
  parts.push(`${stages.length} total`);
  if (note.truncated) {
    parts.push(
      `stopped at this call's limit of ${note.limit ?? MAX_STAGES_PER_EXECUTE} stages — ` +
      `the pipeline may have more`,
    );
  }
  if (note.halted) parts.push(`halted: ${note.halted}`);

  return {
    episodeSlug: `${ref.channel}/${ref.series}/${ref.episode}`,
    pipeline,
    stages: stages.map((s) => ({
      stageId: s.stageId,
      status: s.status,
      outputs: s.outputs,
      durationMs: s.durationMs,
      ...(s.reason ? { error: s.reason } : {}),
    })),
    totalDurationMs,
    summary: stages.length > 0
      ? `${parts.join(", ")} (${seconds}s)`
      : note.halted
        ? `Nothing ran — ${note.halted} (${seconds}s)`
        : `Nothing to do (${seconds}s)`,
  };
}

/**
 * Route params come from find-my-way, which matches an empty path segment
 * (e.g. a request URL containing `//`) as a present-but-empty string — so
 * fastify's `required: [...]` schema check, which only tests for key
 * presence, does not catch it. An empty segment reaching the journal as an
 * episode ref makes `buildJournalEvent` throw after a lease is already held
 * (see journal.mjs), so it is rejected here instead, before any lease is
 * taken.
 */
function parseEpisode(params: Record<string, string>): EpisodeRef {
  const ref = {
    channel: params.channel!,
    series: params.series!,
    episode: params.episode!,
  };
  if (!ref.channel || !ref.series || !ref.episode) {
    throw new GatewayError({
      code: ErrorCode.BAD_REQUEST,
      message: "channel, series and episode must all be non-empty",
    });
  }
  return ref;
}

/**
 * The unit the route names, when it is in the library (#219).
 *
 * The default pipeline is for a unit that exists and declares none: before
 * this, a film or a scene that is not there read as a new unit with the
 * default pipeline's first stage runnable, and a claim of it was taken. A
 * film's shot named without its scene is the layout's 400 (#233), so the
 * layout is asked before the folder is looked for.
 */
function existingUnit(root: string, params: Record<string, string>): EpisodeRef {
  const ref = parseEpisode(params);
  if (![ref.channel, ref.series, ref.episode].every(isName)) {
    throw new GatewayError({
      code: ErrorCode.BAD_REQUEST,
      message: "A unit is named by three folder names: channel, series, episode.",
    });
  }
  // Of a project that is not there, what `_` would name in it cannot be told: it is not found.
  if (existsSync(join(root, ref.channel))) episodePath(root, ref.channel, ref.series, ref.episode);
  if (!unitFolder(root, ref)) {
    throw new GatewayError({
      code: ErrorCode.UNIT_NOT_FOUND,
      message: `There is no unit ${ref.channel}/${ref.series}/${ref.episode} in the library.`,
    });
  }
  return ref;
}

/** Refuse a unit that is not in the library, 404 with the first missing level's code (#200). */
function refuseMissing(missing: NotInLibrary | null): void {
  if (!missing) return;
  throw new GatewayError({ code: missing.code as ErrorCodeType, message: missing.message, details: missing.details, statusCode: 404 });
}

/** `reviewOf` in the body of `…/approve` and `…/reject` (#215). */
const REVIEW_OF_BODY = {
  type: "string",
  pattern: "^[0-9]+:[0-9a-f]{64}$",
  description:
    "What the decision is about: the stage's reviewOf, as the status or the takes' listing gave it, " +
    "of the form <attempt>:<64 hex digits>; another form is 400. " +
    "Required of a person's decision (400 VALIDATION without it): it is about what they were shown.",
} as const;

/**
 * The answer to a decision (#215): a decision about a stage that is no longer
 * as the caller was shown it is a conflict, in the gateway's envelope, with
 * what is there now; anything else is the service's outcome, as before.
 */
function decided(reply: FastifyReply, stageId: string, sent: string | undefined, outcome: Result<StageOutcome, ExecutionError>) {
  if (!outcome.ok && outcome.error.code === "INPUT_INVALID") {
    // The service's own check of a reviewOf's form, behind the schema's (#215).
    const invalid = new GatewayError({ code: ErrorCode.VALIDATION, message: outcome.error.message });
    return reply.status(invalid.statusCode).send(invalid.toJSON());
  }
  if (!outcome.ok) return { ok: false, error: outcome.error } satisfies ProductionRefusal;
  if (outcome.value.status === "blocked" && outcome.value.reasonCode === "changed") {
    const conflict = new GatewayError({
      code: ErrorCode.CONFLICT,
      message: outcome.value.reason ?? `"${stageId}" changed since it was shown`,
      details: {
        stageId,
        reviewOf: sent ?? null,
        currentReviewOf: outcome.value.reviewOf ?? null,
        attemptNumber: outcome.value.attemptNumber ?? null,
      },
    });
    return reply.status(conflict.statusCode).send(conflict.toJSON());
  }
  return { ok: true, outcome: outcome.value } satisfies OutcomeAnswer;
}

async function inheritedPipeline(workspace: WorkspaceService, ref: EpisodeRef, explicit?: string): Promise<string | undefined> {
  if (explicit) return explicit;
  const episode = await workspace.getEpisode(ref.channel, ref.series, ref.episode);
  const pipeline = episode?.pipeline;
  return typeof pipeline === "string" && pipeline.length > 0 ? pipeline : undefined;
}

export function registerProductionRoutes(
  app: FastifyInstance,
  runtime: RuntimeClient,
  workspace: WorkspaceService,
  options: {
    /**
     * How much work one /execute call may do. Configurable because it is a
     * deployment choice, and because the truncation branch below is otherwise
     * only reachable by a pipeline with more than twenty runnable stages.
     */
    maxStagesPerExecute?: number;
    /**
     * The library this gateway serves, resolved by the server.
     *
     * Required: every handler below composes an ExecutionService, and an
     * execution service writes the journal. See the comment on
     * `registerRoutes`' parameter of the same name for what a route that
     * guesses its own root does to the journal.
     */
    libraryRoot: string;
    /**
     * The operator's credential (avg-qr4.3): what a human decision on
     * `/approve` or `/reject` is signed with. `null` for a gateway with no
     * key configured, or a test that supplies none — such a caller can
     * still record a request, it just cannot grant or refuse one on a human
     * gate. It is also what the review gate verifies a human receipt with.
     *
     * Required, not optional, for the reason `makeExecutionService` gives: an
     * optional key is an invitation for one caller to keep quietly passing
     * `undefined` while every other one threads the resolved key. The review
     * gate verifies human receipts with it, so the caller that forgot would
     * report every operator approval as unverifiable — awaiting review
     * forever — and nobody would notice until an operator asked why.
     */
    operatorKey: string | null;
  },
): void {
  const maxStagesPerExecute = options.maxStagesPerExecute ?? MAX_STAGES_PER_EXECUTE;

  /**
   * The gateway's composition, pointed at the library the server serves.
   *
   * Seven handlers below need it. Routed through one function for the same
   * reason `makeExecutionService` exists at all: the site that forgets an
   * argument is the one that writes the journal somewhere nobody is looking.
   */
  const serviceFor = (request: { log: { info: (message: string) => void } }) =>
    makeExecutionService((message) => request.log.info(message), options.libraryRoot, options.operatorKey);
  // ── Snapshot ──────────────────────────────────────────────────────────────
  app.post("/api/channels/:channel/series/:series/episodes/:episode/snapshot", {
    schema: {
      description: "Create an immutable pipeline snapshot for an episode.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
      body: {
        type: "object",
        properties: {
          label: { type: "string" },
        },
      },
    },
  }, async (request) => {
    const ref = parseEpisode(request.params as Record<string, string>);
    // The runtime makes the folders of what it is asked: a unit not in the
    // library would be made by its snapshot (#200).
    refuseMissing(await workspace.missing(ref));
    const { untold } = pipelineTold(options.libraryRoot, ref);
    if (untold !== null) throw new GatewayError({ code: ErrorCode.RUNTIME_REFUSED, message: untold });
    const pipeline = await inheritedPipeline(workspace, ref);
    const resolve = () => runtime.resolve(ref, pipeline);
    // Another process writes it: whose a file changed meanwhile is is not known (ADR-0090).
    const result = await (originOf(request) === "human" ? besideUnreported(options.libraryRoot, ref, `snapshot_${randomUUID()}`, resolve) : resolve());
    if (!result.ok) throw runtimeRefusal(result, options.libraryRoot);
    return { ok: true, snapshot: result.data, message: "Snapshot created" };
  });

  // ── Execute stage ─────────────────────────────────────────────────────────
  app.post("/api/channels/:channel/series/:series/episodes/:episode/stages/:stage/execute", {
    schema: {
      description:
        "Execute a single pipeline stage. A stage that has completed (or waits for its review) " +
        "runs again only with rerun: true; without it the outcome is blocked, reasonCode completed.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode", "stage"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          stage: { type: "string" },
        },
      },
      body: {
        type: "object",
        properties: {
          dryRun: { type: "boolean", default: false },
          rerun: {
            type: "boolean",
            default: false,
            description: "Run a stage that has completed, or waits for its review, again. Without it such a stage is refused (#235).",
          },
        },
      },
    },
  }, async (request) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const stageId = (request.params as Record<string, string>).stage!;
    const { dryRun, rerun } = request.body as { dryRun?: boolean; rerun?: boolean };
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;

    const service = serviceFor(request);
    if (!dryRun) await workBegins(request, { what: "stage", id: stageId });
    const outcome = await service.run(ref, pipeline, {
      stage: stageId, dryRun: dryRun ?? false, principal: request.principal ?? "agent", rerun: rerun ?? false,
    });

    // `ok` means the service reached a verdict. A `blocked` outcome is
    // `ok: true` with a `blocked` status — the same convention /execute uses,
    // and it is safe here because the outcome is in the body for the caller
    // to read. This route used to shell out to `vpr run`, which printed
    // "Ready to execute: <stage>" and exited 0: the studio's Run Stage button
    // reported success and nothing had happened.
    return outcome.ok
      ? { ok: true, outcome: outcome.value }
      : { ok: false, error: outcome.error };
  });

  // ── Claim a stage for an out-of-process performer ─────────────────────────
  app.post("/api/channels/:channel/series/:series/episodes/:episode/stages/:stage/claim", {
    schema: {
      description:
        "Lease a stage and record that it has started, for a performer that is not this process. " +
        "The caller must close it with the matching complete call, passing back the leaseId this " +
        "returns; an abandoned claim expires on its own. A stage that has completed (or waits for " +
        "its review) is claimed again only with rerun: true; without it the outcome is blocked, " +
        "reasonCode completed. A dry run and a claim say claimKind: first, retry or rerun. " +
        "With forAgent: true the operator takes a stage that declares autopilot: false for the agent " +
        "(#216, ADR-0068), for ttlMs or two hours; the agent's own claim of it is then answered with " +
        "that lease, and writes nothing.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode", "stage"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          stage: { type: "string" },
        },
      },
      body: {
        type: "object",
        properties: {
          dryRun: { type: "boolean", default: false },
          rerun: {
            type: "boolean",
            default: false,
            description: "Run a stage that has completed, or waits for its review, again. Without it such a stage is refused (#235).",
          },
          forAgent: {
            type: "boolean",
            default: false,
            description:
              "The operator takes a stage that declares autopilot: false for the agent to perform (#216). " +
              "Refused to another credential (blocked, reasonCode operator) and on any other stage.",
          },
          ttlMs: {
            type: "integer",
            minimum: 60000,
            description:
              "How long a claim taken for the agent lasts, at most AVG_AGENT_CLAIM_MAX_TTL_MS (eight hours " +
              "when unset); two hours when absent. Only with forAgent.",
          },
        },
      },
    },
  }, async (request) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const stageId = (request.params as Record<string, string>).stage!;
    const { dryRun, rerun, forAgent, ttlMs } = request.body as {
      dryRun?: boolean; rerun?: boolean; forAgent?: boolean; ttlMs?: number;
    };
    if (ttlMs !== undefined && !forAgent) {
      throw new GatewayError({
        code: ErrorCode.VALIDATION,
        message: "ttlMs is said only with forAgent: a claim's length is the operator's to choose when taking a stage for the agent",
      });
    }
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;

    const service = serviceFor(request);
    const outcome = await service.claim(ref, pipeline, {
      stage: stageId, dryRun: dryRun ?? false, principal: request.principal ?? "agent", rerun: rerun ?? false,
      ...(forAgent ? { forAgent: true } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
    });
    return outcome.ok ? { ok: true, outcome: outcome.value } satisfies OutcomeAnswer : { ok: false, error: outcome.error } satisfies ProductionRefusal;
  });

  // ── Complete a claimed stage ──────────────────────────────────────────────
  app.post("/api/channels/:channel/series/:series/episodes/:episode/stages/:stage/complete", {
    schema: {
      description:
        "Close a claimed stage with the outputs the performer wrote, or report that it failed. " +
        "leaseId is REQUIRED on every call, including a failure report: without it the service " +
        "closes whatever open claim it finds, so a performer whose lease lapsed could close a " +
        "second holder's claim. Pass the one the matching claim returned — a caller over HTTP " +
        "has the claim response in hand and has no excuse to omit it. " +
        "outputs is required too, unless failed is set. " +
        "On a stage that declares autopilot: false only the operator closes the operator's own claim; " +
        "the agent closes one only when it was taken for the agent (blocked, reasonCode holder; #216). " +
        "A wrong leaseId is refused naming the open claim's id to the operator only. " +
        "Both are enforced by the handler rather than by this schema, so the refusal arrives " +
        "as a sentence explaining why; a client generated from this spec must still send them.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode", "stage"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          stage: { type: "string" },
        },
      },
      body: {
        type: "object",
        properties: {
          outputs: { type: "array", items: { type: "string" } },
          // Required, but by the handler rather than by this schema, so the
          // refusal reads as one sentence about why rather than as a schema
          // violation naming a field the caller has never heard of.
          leaseId: { type: "string" },
          failed: { type: "boolean", default: false },
          error: { type: "string" },
          released: {
            type: "boolean",
            default: false,
            description:
              "Give the claim back without the work having failed (#237): the stage is left as it " +
              "was before the claim, and its retry limit does not count it. Needs no outputs.",
          },
          reason: { type: "string", description: "Why the claim is given back." },
        },
      },
    },
  }, async (request) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const stageId = (request.params as Record<string, string>).stage!;
    const body = (request.body ?? {}) as {
      outputs?: string[]; leaseId?: string; failed?: boolean; error?: string; released?: boolean; reason?: string;
    };
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;

    // The performer names what it wrote; the service does not go looking.
    // A completion with neither outputs nor a failure report is the caller
    // asking the gateway to infer which files count, which is the inference
    // this whole path exists to remove.
    if (!body.failed && !body.released && (body.outputs ?? []).length === 0) {
      throw new GatewayError({
        code: ErrorCode.VALIDATION,
        message: "outputs is required: name the files the performer wrote, or set failed, or released to give the claim back",
      });
    }

    // Required here, optional in the service. `complete()` without a lease id
    // closes whatever open claim it finds, which is what lets a performer
    // whose lease lapsed close a second holder's claim. The CLI is allowed to
    // omit it because a human cannot recover a lease id — `LeaseState` carries
    // none. An HTTP caller has the claim response in hand, so refusing is what
    // makes the route's own description true.
    //
    // Enforced for a failure report too, not only for outputs: a `failed`
    // completion appends `stage-failed` against the claim it closes, so an
    // omitted lease id fails somebody else's live attempt. Same hazard, and
    // nothing legitimate needs the looser path — a genuinely abandoned claim
    // self-heals when its lease expires.
    if (!body.leaseId) {
      throw new GatewayError({
        code: ErrorCode.VALIDATION,
        message:
          "leaseId is required: pass the one this stage's claim returned. Without it the " +
          "service closes whichever claim is open, which may not be yours",
      });
    }

    const service = serviceFor(request);
    const outcome = await service.complete(ref, pipeline, stageId, {
      ...(body.released
        ? { released: true, ...(body.failed ? { failed: true } : {}), ...(body.reason ? { reason: body.reason } : {}) }
        : body.failed ? { failed: true, error: body.error } : { outputs: body.outputs }),
      leaseId: body.leaseId,
      // Who closes the claim (#216): the token's principal, never the body's.
      principal: request.principal ?? "agent",
    });
    return outcome.ok ? { ok: true, outcome: outcome.value } satisfies OutcomeAnswer : { ok: false, error: outcome.error } satisfies ProductionRefusal;
  });

  // ── Execute full pipeline ─────────────────────────────────────────────────
  app.post("/api/channels/:channel/series/:series/episodes/:episode/execute", {
    schema: {
      description: "Execute pending pipeline stages in dependency order, stopping at the first stage that is blocked, fails, or is awaiting review.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
      body: {
        type: "object",
        properties: {
          pipeline: { type: "string" },
          dryRun: { type: "boolean", default: false },
        },
      },
    },
  }, async (request, reply) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const { pipeline: requestedPipeline, dryRun } = request.body as { pipeline?: string; dryRun?: boolean };
    // The agent has a unit run by another pipeline than its own only where that asks a person as much (ADR-0136).
    const less = requestedPipeline && request.principal !== "operator" ? whyNotNamed(options.libraryRoot, ref, requestedPipeline) : null;
    if (less !== null) return refuse(reply, 403, "operator", less);
    const pipeline = await inheritedPipeline(workspace, ref, requestedPipeline) ?? DEFAULT_PIPELINE;

    const service = serviceFor(request);

    if (dryRun) {
      const outcome = await service.run(ref, pipeline, { dryRun: true, principal: request.principal ?? "agent" });
      return outcome.ok
        ? { ok: true, dryRun: true, outcome: outcome.value }
        : { ok: false, dryRun: true, error: outcome.error };
    }

    await workBegins(request, { what: "stage", id: EVERY_STAGE });
    // The loop the gateway used to own is now just a caller's choice: keep
    // going while stages complete, stop at the first one that does not.
    const startedAt = Date.now();
    const stages: StageOutcome[] = [];
    // Tracked, not inferred: a loop that exits by exhausting the cap looks
    // exactly like one that exits because the pipeline is done — same stage
    // count, same statuses — and the summary must not report the first as the
    // second. `i` is read after the loop for that reason alone.
    let i = 0;
    for (; i < maxStagesPerExecute; i++) {
      const outcome = await service.run(ref, pipeline, { principal: request.principal ?? "agent" });
      if (!outcome.ok) {
        return {
          ok: false,
          error: outcome.error,
          report: report(ref, pipeline, stages, startedAt, { halted: outcome.error.message }),
        };
      }
      if (outcome.value.status === "idle") break;
      stages.push(outcome.value);
      if (outcome.value.status !== "completed") break;
    }
    const truncated = i === maxStagesPerExecute;

    return {
      ok: stages.every((s) => s.status !== "failed"),
      report: report(ref, pipeline, stages, startedAt, { truncated, limit: maxStagesPerExecute }),
    };
  });

  // ── Status ────────────────────────────────────────────────────────────────
  app.get("/api/channels/:channel/series/:series/episodes/:episode/status", {
    schema: {
      description:
        "Show pipeline status, stages, and projections, as a claim by the caller would see them: " +
        "a stage that declares autopilot: false reads runnable to the operator and blocked by " +
        "attendance to the agent.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
    },
  }, async (request) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;

    const service = serviceFor(request);
    // For who asks, as a claim is (#218): to the operator, a stage that
    // declares `autopilot: false` and has nothing else holding it is
    // `runnable`; to the agent's token it stays `blocked` by attendance.
    const status = await service.status(ref, pipeline, { principal: request.principal ?? "agent" });
    if (!status.ok) return { ok: false, error: status.error } satisfies ProductionRefusal;
    // The `data` envelope stays: the studio reads `res.data.stages`
    // (studio/web/src/lib/production-store.svelte.ts). Returning the
    // service's report at the top level would be tidier and would show the
    // studio an empty pipeline. There is no response schema on this route,
    // deliberately — Fastify strips properties a response schema does not
    // declare, and an out-of-date one here would silently delete `state` and
    // `stateReason`, which is what a caller switches on.
    // `source`: whether the stages were read from the episode's files (a spec-driven series episode, avg-qwc) or the journal.
    // Its answer is StatusAnswer of production-answers.schema.json (#195): the
    // gateway's tests hold it there, where a response schema would strip.
    return { ok: true, data: { pipeline: status.value.pipeline, source: status.value.source ?? "journal", stages: status.value.stages, ...(status.value.hold ? { hold: status.value.hold } : {}), ...(status.value.journals ? { journals: status.value.journals } : {}) } } satisfies StatusAnswer;
  });

  // ── What waits for a review (#209) ───────────────────────────────────────
  // A client that shows what waits for a person asked every unit's status in
  // turn and matched the journal's approval records to its stages by hand.
  // This reads them all, the film's, its scenes' and its shots', in running
  // order, as the status route does (for the caller), and says beside each
  // stage that waits the request it waits on and, when its last answer was a
  // rejection, that rejection. `review.requested` and `review.answered` say
  // when either changes.
  app.get("/api/films/:film/reviews/waiting", {
    schema: {
      description:
        "The stages of a film, its scenes and its shots that wait for a person's review: each with its unit, " +
        "what it produced, the last request for its review and, when its last answer was a rejection, that rejection.",
      tags: ["production"],
      params: { type: "object", required: ["film"], properties: { film: { type: "string" } } },
    },
  }, async (request): Promise<ReviewsWaiting> => {
    const { film } = request.params as { film: string };
    let units: { channel: string; series: string; episode: string }[];
    try {
      unitOf(film);
      existingUnitDir(options.libraryRoot, filmUnit(film));
      units = [filmUnit(film)];
      for (const { scene } of listScenes(options.libraryRoot, film).scenes) {
        units.push(sceneUnit(film, scene));
        for (const shot of listShots(options.libraryRoot, film, scene).order) units.push(shotUnit(film, scene, shot));
      }
    } catch (error) {
      if (!(error instanceof FilmError)) throw error;
      throw new GatewayError({
        code: error.code === "bad-slug" ? ErrorCode.BAD_REQUEST : ErrorCode.UNIT_NOT_FOUND,
        message: error.code === "bad-slug" ? error.message : `There is no film ${film} in the library.`,
      });
    }

    const service = serviceFor(request);
    const people = peopleOf(options.libraryRoot, film, { key: options.operatorKey });
    const answer: ReviewsWaiting = { waiting: [], unread: [] };
    const recordOf = (record: UnitReviewRecord | undefined) =>
      record ? { at: record.at, origin: record.origin, note: record.note ?? null, ...(record.who ? { who: record.who } : {}) } : null;
    for (const ref of units) {
      const unit = unitKey(ref);
      try {
        const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;
        const status = await service.status(ref, pipeline, { principal: request.principal ?? "agent" });
        if (!status.ok) {
          answer.unread.push({ unit, reason: withoutPlaces(status.error.message, [options.libraryRoot]) });
          continue;
        }
        const stages = status.value.stages.filter((s) => s.state === "awaiting_review");
        if (stages.length === 0) continue;
        const records = await readReviewRecords(options.libraryRoot, ref, people);
        // The rejection of the work under review only: not one of earlier work
        // since completed again or replaced by another take.
        const rejections = await readStandingRejections(options.libraryRoot, ref, people);
        for (const stage of stages) {
          const own = records.filter((r) => r.stageId === stage.stageId);
          const lastRequest = own.filter((r) => r.decision === "requested").at(-1);
          const entry: WaitingReview = {
            unit,
            ref: { ...ref },
            level: levelOf(ref),
            stageId: stage.stageId,
            name: stage.name || stage.stageId,
            outputArtifacts: stage.outputArtifacts,
            request: recordOf(lastRequest),
            rejection: recordOf(rejections.get(stage.stageId)),
          };
          answer.waiting.push(entry);
        }
      } catch (error) {
        answer.unread.push({ unit, reason: withoutPlaces(error instanceof Error ? error.message : String(error), [options.libraryRoot]) });
      }
    }
    return answer;
  });

  // ── Staleness ─────────────────────────────────────────────────────────────
  // There is no staleness route (#212). One answered `stale: []` for every
  // unit, whatever its stages were. Which stages are stale, and why, is the
  // status route's (`state: "stale"`, `stateReason`); a selected take whose
  // files drifted is the takes route's (`drifted`).

  // ── Rerun plan ────────────────────────────────────────────────────────────
  app.post("/api/channels/:channel/series/:series/episodes/:episode/rerun-plan", {
    schema: {
      description: "Plan a targeted rerun: which stages would re-run, and which prior work is preserved.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
      body: {
        type: "object",
        properties: {
          // The four RerunMode members, spelled as the type spells them.
          // This enum used to offer "rerun-affected", which matches no
          // RerunMode and never has — the real fourth is
          // "rerun-affected-downstream". The studio sent the phantom on
          // every staleness rerun, and it reached a CLI that shrugged.
          //
          // "rerun-affected-downstream" is declared here, and the service
          // computes a staleness report for it (avg-33r's third, absorbed by
          // avg-qr4.3) — but only when the caller names what changed via
          // stageIds. Omit stageIds and the service refuses with
          // MODE_UNSUPPORTED rather than propagating from nothing.
          mode: {
            type: "string",
            enum: ["retry-current", "rerun-selected", "rerun-affected-downstream", "full-rebuild"],
          },
          stageIds: { type: "array", items: { type: "string" } },
        },
      },
    },
  }, async (request) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const { mode, stageIds } = (request.body ?? {}) as { mode?: RerunMode; stageIds?: string[] };
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;

    const service = serviceFor(request);
    const plan = await service.planRerun(ref, pipeline, mode ?? "retry-current", stageIds ?? []);
    return plan.ok ? { ok: true, plan: plan.value } : { ok: false, error: plan.error };
  });

  // ── Approve stage ─────────────────────────────────────────────────────────
  // Used to shell out to `vpr approve` and hand back the subprocess's own
  // `{ ok, data, error }`. It now goes through `ExecutionService.review` in
  // process (avg-qr4.3) — the same call the CLI makes — and its verdict
  // depends on `request.principal`, which the auth middleware set from
  // which credential authenticated the request: the operator key signs a
  // grant, anything else (including no credential — see the decorated
  // default in server.ts) only requests one.
  app.post("/api/channels/:channel/series/:series/episodes/:episode/stages/:stage/approve", {
    schema: {
      description:
        "Approve a manual gate for a stage. Signed when the caller holds the operator key; otherwise recorded as a request " +
        "for an operator to decide. With reviewOf, the value the status or the takes' listing gave for the stage, it is " +
        "recorded only when the stage is still as it was shown; otherwise 409 CONFLICT, with what is there now (#215).",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode", "stage"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          stage: { type: "string" },
        },
      },
      // avg-qr4.3 final review, M1: this declared only `justification`,
      // which nothing read, and Fastify strips undeclared properties — so a
      // note never arrived, and `pva_request_approval` could not ask without
      // the route treating the call as an approval (a grant, on a
      // `review: skill` stage). `justification` is gone: nothing sent it.
      body: {
        type: "object",
        properties: {
          note: { type: "string" },
          request: {
            type: "boolean",
            description: "Ask an operator to decide, rather than approve. Always writes a request, whoever the caller is.",
          },
          reviewOf: REVIEW_OF_BODY,
        },
      },
    },
  }, async (request, reply) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const stageId = (request.params as Record<string, string>).stage!;
    const { note, request: asking, reviewOf } = (request.body ?? {}) as { note?: string; request?: boolean; reviewOf?: string };
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;
    const outcome = await serviceFor(request).review(ref, pipeline, stageId, {
      decision: asking ? "requested" : "approved",
      sayWhat: true,
      principal: request.principal ?? "agent",
      ...(note !== undefined ? { note } : {}),
      ...(reviewOf !== undefined ? { reviewOf } : {}),
    });
    return decided(reply, stageId, reviewOf, outcome);
  });

  // ── Reject stage ──────────────────────────────────────────────────────────
  // New alongside the approve rewrite: the same `review()` call the CLI's
  // `vpr reject` makes, with `decision: "rejected"`. A rejection without a
  // note is refused before it reaches the service — noise nobody can act on
  // — by `body.required`, so Fastify answers 400 rather than the service
  // having to reject its own refusal.
  app.post("/api/channels/:channel/series/:series/episodes/:episode/stages/:stage/reject", {
    schema: {
      description:
        "Reject a manual gate for a stage, with a note explaining why. On a stage that declares " +
        "human review only the operator rejects: with another credential the outcome is blocked, " +
        "reasonCode operator, and nothing is recorded (#210). With reviewOf, as for approve: 409 CONFLICT " +
        "when the stage is no longer as it was shown (#215).",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode", "stage"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          stage: { type: "string" },
        },
      },
      body: {
        type: "object",
        required: ["note"],
        properties: {
          note: { type: "string", minLength: 1, pattern: "\\S", description: "What is to be put right; one of spaces alone is none." },
          reviewOf: REVIEW_OF_BODY,
        },
      },
    },
  }, async (request, reply) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const stageId = (request.params as Record<string, string>).stage!;
    const { note, reviewOf } = request.body as { note: string; reviewOf?: string };
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;
    const outcome = await serviceFor(request).review(ref, pipeline, stageId, {
      decision: "rejected", principal: request.principal ?? "agent", note, sayWhat: true,
      ...(reviewOf !== undefined ? { reviewOf } : {}),
    });
    return decided(reply, stageId, reviewOf, outcome);
  });

  // ── Takes (avg-qr4.6) ─────────────────────────────────────────────────────
  // Every completed attempt is kept as a candidate; these list them and pick
  // which one a stage stands on. The principal comes from the token, as for
  // approve: an operator's selection is signed and locks the take against
  // automatic replacement, an agent's is not and cannot displace one.
  app.get("/api/channels/:channel/series/:series/episodes/:episode/takes", {
    schema: {
      description: "List each stage's kept candidates, its selected take, and any drift between that take's record and the files on disk.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
    },
  }, async (request) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;
    const takes = await serviceFor(request).takes(ref, pipeline);
    return takes.ok ? { ok: true, ...takes.value } satisfies TakesAnswer : { ok: false, error: takes.error } satisfies ProductionRefusal;
  });

  app.post("/api/channels/:channel/series/:series/episodes/:episode/stages/:stage/select", {
    schema: {
      description: "Make a kept candidate the stage's take. With `expected`, refused when the selected take changed since the caller read it.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode", "stage"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          stage: { type: "string" },
        },
      },
      body: {
        type: "object",
        required: ["attempt"],
        properties: {
          attempt: { type: "integer", minimum: 1 },
          expected: {
            type: ["integer", "null"],
            minimum: 1,
            description: "The attempt the caller saw selected, or null for none.",
          },
        },
      },
    },
  }, async (request) => {
    const ref = existingUnit(options.libraryRoot, request.params as Record<string, string>);
    const stageId = (request.params as Record<string, string>).stage!;
    const body = request.body as { attempt: number; expected?: number | null };
    const pipeline = await inheritedPipeline(workspace, ref) ?? DEFAULT_PIPELINE;
    const outcome = await serviceFor(request).select(ref, pipeline, stageId, {
      attemptNumber: body.attempt,
      principal: request.principal ?? "agent",
      ...(body.expected !== undefined ? { expected: body.expected } : {}),
    });
    return outcome.ok ? { ok: true, outcome: outcome.value } satisfies OutcomeAnswer : { ok: false, error: outcome.error } satisfies ProductionRefusal;
  });

  // The journal's route is in journal.ts (#228): paged by event id, refused when it cannot be read.

  // ── Init workspace ────────────────────────────────────────────────────────
  app.post("/api/channels/:channel/series/:series/episodes/:episode/init", {
    schema: {
      description: "Initialize a new episode workspace.",
      tags: ["production"],
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
    },
  }, async (request) => {
    const ref = parseEpisode(request.params as Record<string, string>);
    // An episode is made in a series that is there: init made the channel and
    // the series of any names it was asked (#200).
    refuseMissing(await workspace.missing({ channel: ref.channel, series: ref.series }));
    // Another process makes it: what it makes is asked for here, before (contracts doors.mjs).
    const dir = episodePath(options.libraryRoot, ref.channel, ref.series, ref.episode);
    if (!existsSync(dir)) await inOneGo(options.libraryRoot, () => EPISODE_SKELETON.forEach((file) => placeAsked(join(dir, file), file.startsWith("journal/") ? { own: "journal" } : {})));
    // Made file by file: what it refuses, or fails at, may be there in part (ADR-0125).
    await workBegins(request, { what: "unit", id: `${ref.channel}/${ref.series}/${ref.episode}` });
    const result = await runtime.init(ref);
    if (!result.ok) throw runtimeRefusal(result, options.libraryRoot);
    // Its place in the library, never where that is on the machine.
    return { ok: true, data: { ...(result.data as object), path: relative(options.libraryRoot, dir) } };
  });
}
