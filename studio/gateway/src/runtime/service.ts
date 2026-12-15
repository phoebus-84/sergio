// ---------------------------------------------------------------------------
// The execution service, composed for the gateway
// ---------------------------------------------------------------------------
// Every gateway path that executes or reports on a stage needs this
// composition — /execute, the single-stage execute, claim, complete, status,
// rerun-plan, the episode-detail enrichment and the event publisher's poll.
// It lives here rather than inline in each caller because a copy is how the
// builtinPipelines bug got in: the route that omitted it resolved every
// built-in pipeline to nothing on an ordinary install, and looked fine in a
// test that supplied its own manifests.
// ---------------------------------------------------------------------------

import { ExecutionService, JournalReviewGate, JournalBudgetGuard, agentClaimMaxTtl } from "@studio/runtime";
import { createStudioDispatcher, createStudioStageEvidence } from "@studio/adapters";
import { builtinPipelinesPath } from "./client.js";

/**
 * The pipeline a caller gets when neither the request nor the episode names
 * one. Stated once here so the routes, the episode-detail enrichment and the
 * publisher's poll cannot drift onto different defaults and report on
 * different pipelines for the same episode.
 */
export const DEFAULT_PIPELINE = "narrated-illustrated-video";

export function makeExecutionService(
  log: (message: string) => void,
  /**
   * Where the library lives, resolved by the server and passed down.
   *
   * Required, and deliberately so. This used to be optional with an
   * `AVG_LIBRARY_ROOT ?? "./library"` fallback, on the theory that "the
   * routes omit it and take the environment" — which stopped being true when
   * `registerRoutes` started requiring the root and every caller started
   * threading it. An optional parameter with that fallback is an invitation
   * to omit it again, and omitting it is the branch's worst defect: nothing
   * in this repo sets AVG_LIBRARY_ROOT, so a caller that fell back would
   * lease and journal stages into a `./library` beside the process's cwd
   * while the configured library stayed empty. The journal is the only
   * record of what ran; there is one library, and the caller knows it.
   */
  libraryRoot: string,
  /**
   * The key a human decision is signed and verified with (avg-qr4.3), or
   * `null` for a caller with no operator credential to hand it — a headless
   * caller can still request approval, it just cannot grant one.
   *
   * Required, same reasoning as `libraryRoot`: an optional parameter here is
   * an invitation for one call site to keep quietly passing `undefined`
   * while every other one threads the resolved key, so `review()` would sign
   * for every caller but that one and nobody would notice until an operator
   * tried it.
   */
  operatorKey: string | null,
): ExecutionService {
  return new ExecutionService({
    libraryRoot,
    // `|| undefined` rather than the bare call: builtinPipelinesPath()
    // returns "" when package resolution fails, and createDefaultLoader's
    // `??` does not fall back on an empty string — so AVG_BUILTIN_PIPELINES,
    // the operator's escape hatch, would be dead exactly when it is needed.
    // Without this the loader searches only the library root, and every
    // built-in pipeline resolves to nothing: the same reasoning the deleted
    // loadGates carried.
    builtinPipelines: builtinPipelinesPath() || undefined,
    // The studio's adapters perform the stages that run here; the gateway
    // only carries the request to them (ADR-0027, avg-qr4.4).
    dispatcher: createStudioDispatcher(),
    // A spec-driven series episode is made with the studio's tools, which write
    // files and no journal: its status is read from them (avg-qwc).
    stageEvidence: createStudioStageEvidence(),
    // The same gate the CLI composes (avg-qr4.3). It needs the key to
    // verify a human receipt: composed with `null`, every human approval
    // reads as unverifiable and its dependents stay blocked.
    review: new JournalReviewGate(operatorKey),
    // The journal's spend ledger (avg-91o), the same guard the CLI composes:
    // a stage that declares a paid capability is refused once the episode's
    // budget is used up. It reserves nothing — Pi's paid tools do, per call.
    budget: new JournalBudgetGuard(libraryRoot),
    holder: `gateway/pid-${process.pid}`,
    // Stated, not inherited — the same reasoning as the CLI's composition.
    // The engine's 5-minute default was sized for a synchronous dispatcher;
    // the claim routes hand stages to Pi, which thinks for minutes.
    leaseTtlMs: Number(process.env.AVG_CLAIM_TTL_MS ?? 15 * 60 * 1000),
    // A claim the operator takes for the agent lasts longer (#216, ADR-0068):
    // two hours unless the claim says, never more than this.
    // A value that is not a length is not used (the server says so at its start).
    agentClaimMaxTtlMs: agentClaimMaxTtl(process.env.AVG_AGENT_CLAIM_MAX_TTL_MS).ms,
    log,
    operatorKey,
  });
}
