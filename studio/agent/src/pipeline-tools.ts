// ---------------------------------------------------------------------------
// Pipeline execution and policy tools
// ---------------------------------------------------------------------------
// Registered by pi-video-agent to let Pi execute and manage pipeline stages.
// Connects to the runtime API through the gateway.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { gatewayOf, resolveConfig } from "../src/config.js";
import { JOURNAL_PAGE_LIMIT } from "@studio/contracts/src/journal-answers.mjs";
import { gatewayRefusal } from "./gateway-refusal.js";

// ── Gateway client (extended) ────────────────────────────────────────────────

interface GatewayClient {
  fetch(path: string, init?: RequestInit): Promise<any>;
}

function createClient(baseUrl: string, token: string): GatewayClient {
  return {
    async fetch(path, init = {}) {
      const headers: Record<string, string> = {};
      if (token) headers["Authorization"] = `Bearer ${token}`;
      const res = await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: { ...headers, ...(init.headers as Record<string, string> || {}) },
      });
      if (!res.ok) throw await gatewayRefusal(res);
      return res.json();
    },
  };
}

// ── Tools ───────────────────────────────────────────────────────────────────

export function registerPipelineTools(pi: ExtensionAPI): void {
  let gwClient: GatewayClient | null = null;

  async function getClient(): Promise<GatewayClient> {
    if (!gwClient) {
      const config = await resolveConfig();
      const gateway = gatewayOf(config);
      gwClient = createClient(gateway.url, gateway.token);
    }
    return gwClient;
  }

  // --- Tool: pva_snapshot ------------------------------------------------

  pi.registerTool({
    name: "pva_snapshot",
    label: "Pipeline Snapshot",
    description:
      "Create an immutable pipeline snapshot for an episode. Resolves settings, pipeline, and dependencies.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      label: Type.Optional(Type.String({ description: "Human-readable label for the snapshot" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        // Pipeline snapshot creation goes through the gateway
        const result = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/snapshot`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label: params.label }),
          },
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { snapshot: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Snapshot creation failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_run_stage -----------------------------------------------

  pi.registerTool({
    name: "pva_run_stage",
    label: "Run Stage",
    description:
      "Run a single pipeline stage through the studio's stage adapter for it — today the " +
      "illustrations, captions, timing and qa stages of the narrated pipelines. Returns when the " +
      "stage has finished. Stages no adapter performs come back blocked rather than running: " +
      "claim those with pva_claim_stage and perform them yourself. A stage that has completed, " +
      "or waits for its review, comes back blocked (reasonCode completed) unless you pass " +
      "rerun: true to run it again; a stale stage likewise (reasonCode stale): rerun: true is " +
      "what brings it up to date.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      stageId: Type.String({ description: "Stage ID to execute" }),
      dryRun: Type.Optional(Type.Boolean({ description: "Preview execution without running" })),
      rerun: Type.Optional(Type.Boolean({
        description: "Run a stage that has completed, waits for its review, or is stale, again",
      })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const result = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/stages/${params.stageId}/execute`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dryRun: params.dryRun ?? false, ...(params.rerun ? { rerun: true } : {}) }),
          },
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { execution: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Stage execution failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_claim_stage -----------------------------------------------

  pi.registerTool({
    name: "pva_claim_stage",
    label: "Claim Stage",
    description:
      "Take a pipeline stage so you can perform it yourself. Leases the stage, records that it " +
      "has started, and returns a leaseId and a deadline. Use this for stages the gateway has no " +
      "automated handler for — brief, script, art-direction — then do the work and call " +
      "pva_complete_stage with the leaseId this returns. The claim expires on its own if you " +
      "abandon it. A stage that has completed, or waits for its review, is not taken again " +
      "(blocked, reasonCode completed) unless you pass rerun: true: redo finished work only " +
      "when that is what you mean to do. A stale stage needs rerun: true too (blocked, " +
      "reasonCode stale): a rerun is what brings it up to date. The answer's claimKind says " +
      "what the claim is: first, retry or rerun. A stage that declares autopilot: false (most of " +
      "a film: development, screenplay…) is a person's to take: your claim is refused (blocked, " +
      "reasonCode attendance) until the operator takes it for you. Then the same call answers " +
      "with that claim (claimed, forAgent: true, its leaseId and expiresAt) and writes nothing: " +
      "nobody hands you an id. So, in order: ask for the stage, the person takes it for you, " +
      "you do the work, you complete it, and the person reviews it.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      stageId: Type.String({ description: "Stage ID to claim" }),
      dryRun: Type.Optional(Type.Boolean({ description: "Preview the claim without leasing" })),
      rerun: Type.Optional(Type.Boolean({
        description: "Take a stage that has completed, waits for its review, or is stale, to do it again",
      })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const result = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/stages/${params.stageId}/claim`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dryRun: params.dryRun ?? false, ...(params.rerun ? { rerun: true } : {}) }),
          },
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { claim: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Claim failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_complete_stage --------------------------------------------

  pi.registerTool({
    name: "pva_complete_stage",
    label: "Complete Stage",
    description:
      "Close a stage you claimed. leaseId is required on every call, including a failure report " +
      "— pass the leaseId that pva_claim_stage's response returned. The gateway refuses a call " +
      "without it: completing with no lease id closes whatever open claim it finds, which could " +
      "close a different holder's live claim if yours had already lapsed. Name the files you " +
      "wrote — the runtime checks they exist and are non-empty, that they are what the stage " +
      "declares (a file of the declared kind for each declared file; a .json must parse, and a " +
      "cut, an edit timeline and narration takes must meet their contracts), and records them; a " +
      "completion that does not hold fails the attempt with the reason. outputs is " +
      "required unless failed or released is set. Pass failed with an error instead if the work " +
      "did not succeed. Pass released (with a reason) to give the claim back when you are not " +
      "going to do the work and nothing failed — the stage is left as it was and its retry " +
      "limit does not count it. A claim that has already expired is refused: take the stage " +
      "again with pva_claim_stage before redoing the work. On a stage that declares autopilot: " +
      "false you close only a claim the operator took for you (forAgent); the operator's own " +
      "claim is theirs to close (blocked, reasonCode holder).",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      stageId: Type.String({ description: "Stage ID to complete" }),
      leaseId: Type.String({
        description: "The lease id returned by pva_claim_stage for this stage. Required on every call.",
      }),
      outputs: Type.Optional(Type.Array(Type.String(), {
        description: "Paths written, relative to the episode directory. Required unless failed or released.",
      })),
      failed: Type.Optional(Type.Boolean({ description: "The work did not succeed" })),
      error: Type.Optional(Type.String({ description: "Why, when failed" })),
      released: Type.Optional(Type.Boolean({
        description: "Give the claim back without the work having failed; not counted toward the retry limit",
      })),
      reason: Type.Optional(Type.String({ description: "Why, when released" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const result = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/stages/${params.stageId}/complete`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              outputs: params.outputs ?? [],
              leaseId: params.leaseId,
              failed: params.failed ?? false,
              error: params.error,
              ...(params.released ? { released: true, ...(params.reason ? { reason: params.reason } : {}) } : {}),
            }),
          },
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { completion: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Completion failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_run_pipeline --------------------------------------------

  pi.registerTool({
    name: "pva_run_pipeline",
    label: "Run Pipeline",
    description:
      "Run pending stages in dependency order, stopping at the first stage that is blocked, " +
      "fails, or is awaiting review. Stops at any stage no adapter performs — " +
      "claim that stage and perform it, then call this again to continue.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      dryRun: Type.Optional(Type.Boolean({ description: "Preview execution without running" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const result = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/execute`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ dryRun: params.dryRun ?? false }),
          },
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { pipelineRun: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Pipeline execution failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_check_staleness -----------------------------------------

  pi.registerTool({
    name: "pva_check_staleness",
    label: "Check Staleness",
    description:
      "Which stages of a unit are stale, each with why and which stages it holds: read from the unit's status (GET …/status), " +
      "where a stage is stale when something it read changed since it ran (a stage upstream re-ran, " +
      "a pinned source changed) and the change was not accepted. A stage that depends on a stale " +
      "stage cannot run until that stage has run again (or, for a reviewed stage, been approved as " +
      "it stands): a claim of it is refused, rerun asked or not, with reasonCode stale-upstream. What it does not see: a take whose files changed on disk since it was selected (GET …/takes says `drifted`), and a file changed " +
      "by hand that no stage or pin records. (#212: the staleness route this called always answered " +
      "that nothing was stale, and is gone.)",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const status = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/status`,
        ) as { ok?: boolean; error?: { message?: string }; data?: { stages?: { stageId: string; state: string; stateReason?: string; holds?: string[] }[] } };
        if (status.ok !== true) {
          return {
            content: [{ type: "text", text: `Staleness check failed: ${status.error?.message ?? "the gateway refused the unit's status"}` }],
            details: {},
            isError: true as unknown as boolean,
          };
        }
        const stale = (status.data?.stages ?? [])
          .filter((stage) => stage.state === "stale")
          // What each holds is the status's (`holds`, #169): the stages a
          // claim is refused for it (`stale-upstream`) until it has run again.
          .map((stage) => ({
            stageId: stage.stageId, reason: stage.stateReason ?? "no reason given",
            ...(stage.holds && stage.holds.length > 0 ? { holds: stage.holds } : {}),
          }));
        const text = stale.length === 0
          ? "No stage is stale. Not seen here: a selected take whose files drifted (GET …/takes), a file changed by hand that no stage or pin records."
          : [
            `${stale.length} stale stage(s):`,
            ...stale.map((s) => `- ${s.stageId}: ${s.reason}${s.holds ? `; holds ${s.holds.join(", ")} until it has run again` : ""}`),
          ].join("\n");
        return {
          content: [{ type: "text", text }],
          details: { staleness: { stale } },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Staleness check failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_plan_rerun ----------------------------------------------

  pi.registerTool({
    name: "pva_plan_rerun",
    label: "Plan Rerun",
    // No "cost estimates": the plan's `estimatedCost` is a unitless weight
    // derived from attempt counts (studio/runtime/src/rerun/planner.ts), and
    // a description that calls it money is how Pi comes to quote a price
    // nothing in this repo can compute.
    description:
      "Plan a targeted rerun: which stages would re-run, and which prior work is preserved.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      mode: Type.Optional(
        Type.Union([
          Type.Literal("retry-current"),
          Type.Literal("rerun-selected"),
          Type.Literal("rerun-affected-downstream"),
          Type.Literal("full-rebuild"),
        ], {
          description:
            "Rerun mode. rerun-affected-downstream computes a staleness report from the stages " +
            "named in stageIds (what changed) — pass stageIds with this mode, or the gateway " +
            "refuses it with MODE_UNSUPPORTED (nothing to propagate from).",
        }),
      ),
      stageIds: Type.Optional(Type.Array(Type.String(), {
        description: "Specific stages: which to rerun (rerun-selected mode), or which changed " +
          "(rerun-affected-downstream mode, where it is required).",
      })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const result = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/rerun-plan`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: params.mode ?? "retry-current", stageIds: params.stageIds ?? [] }),
          },
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { rerunPlan: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Rerun plan failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_request_approval ------------------------------------------
  // Pi may ask for a review; it cannot grant one (avg-qr4.3). The gateway
  // resolves Pi's token to the agent principal, and the service turns an
  // agent's approval of a human gate into a request — so even calling the
  // approve route cannot mint a human approval. This tool says so up front
  // rather than letting Pi believe it approved something, and sends
  // `request: true` so it asks on every review level, `skill` included.

  pi.registerTool({
    name: "pva_request_approval",
    label: "Request Approval",
    description:
      "Ask the operator to review a completed stage. This does NOT approve it: a human gate " +
      "is satisfied only by the operator. Stop and tell the user what is waiting for them.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      stageId: Type.String({ description: "Stage ID to request review for" }),
      note: Type.Optional(Type.String({ description: "Note to leave for the operator" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const result = await client.fetch(
          `/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/stages/${params.stageId}/approve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // `request: true`, not a bare POST (avg-qr4.3 final review, M1):
            // the route reads a bare POST as "approve", which on a
            // `review: skill` stage an agent is allowed to grant — so asking
            // used to approve. A request is written whatever the level.
            body: JSON.stringify({ request: true, ...(params.note !== undefined ? { note: params.note } : {}) }),
          },
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { approval: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Approval request failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_budget_status -------------------------------------------

  pi.registerTool({
    name: "pva_budget_status",
    label: "Budget Status",
    // BudgetReport (studio/gateway/src/routes/budget.ts) is the journal's
    // spend ledger since avg-91o: paid tools reserve before they call a
    // provider and settle after, so "reserved" is a real figure now — the
    // estimates of calls still open, which count against the limit.
    description:
      "Get the episode's budget from its spend ledger: the limit, what has been spent, what is reserved by " +
      "calls still open, and what remains. Paid tools (pva_generate_image on fal, pva_generate_flux3_max_video, " +
      "pva_generate_minimax_h3_video, pva_generate_wan_video) " +
      "are refused once a call would pass the limit; only the operator can raise it or release a reservation. " +
      "Every run on a rented machine is in it too (rentedMachines: machine, type, region, seconds, price per hour, job, units, cost). " +
      "Without channel, series and episode: the library's own ledger, where rented runs tied to no unit are recorded. " +
      "`machines`, when present, says a rented machine may still be running, a stopped one's cost is not settled, or a retired prepared image still bills: " +
      "you cannot fix these; tell the operator and ask them to run the command it names.",
    parameters: Type.Object({
      channel: Type.Optional(Type.String({ description: "Channel slug" })),
      series: Type.Optional(Type.String({ description: "Series slug" })),
      episode: Type.Optional(Type.String({ description: "Episode slug" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const { join } = await import("node:path");
        const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
        // Rented machines that need the operator: read from the library's files only, never a provider.
        const machines = async (): Promise<{ machines?: string }> => {
          try {
            const { rentedNotice } = await import("./rented-admin.js");
            const notice = rentedNotice(libraryRoot);
            return notice ? { machines: notice.say } : {};
          } catch {
            return {};
          }
        };
        if (!params.channel && !params.series && !params.episode) {
          const { readBudget, resolveLibraryBudget } = await import("@studio/contracts/src/budget.mjs");
          const { load } = await import("js-yaml");
          const { envelope, ledgerDir } = await resolveLibraryBudget(libraryRoot, (t) => load(t));
          const result = { scope: "library", ledger: ledgerDir, ...(await readBudget(ledgerDir, { envelope, root: libraryRoot })), ...(await machines()) };
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: { budget: result } };
        }
        if (!params.channel || !params.series || !params.episode) throw new Error("give channel, series and episode for a unit's budget, or none of them for the library's ledger");
        const client = await getClient();
        const result = {
          ...(await client.fetch(`/api/channels/${params.channel}/series/${params.series}/episodes/${params.episode}/budget`)),
          ...(await machines()),
        };

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { budget: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Budget status failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_journal -------------------------------------------------

  pi.registerTool({
    name: "pva_journal",
    label: "Episode Journal",
    description:
      "Read a page of a unit's event journal: its last events, oldest first, at most `limit` (1 to " +
      `${JOURNAL_PAGE_LIMIT.most}, ${JOURNAL_PAGE_LIMIT.default} when not given). The answer's \`earlier\` names the oldest event ` +
      "when there are older ones: pass it as `before` for the page before. `malformed` counts the lines that are no event. " +
      "`aside`, where the answer has it, names the unit's journals that a person set aside when they were full: what is older is there, " +
      "and is read by passing one's `file` as `aside`. Optionally filter by event type. A journal that cannot be read is an error, not an empty page.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      eventType: Type.Optional(Type.String({ description: "Filter by event type" })),
      limit: Type.Optional(Type.Integer({
        description: "Most events in the page",
        minimum: JOURNAL_PAGE_LIMIT.least,
        maximum: JOURNAL_PAGE_LIMIT.most,
        default: JOURNAL_PAGE_LIMIT.default,
      })),
      before: Type.Optional(Type.String({ description: "A page's `earlier`, as it is: the page of events just before it" })),
      aside: Type.Optional(Type.String({ description: "A `file` of the answer's `aside`: read that journal, which was set aside, and not the one in use" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const queryParams = new URLSearchParams();
        if (params.eventType) queryParams.set("type", params.eventType);
        if (params.limit !== undefined) queryParams.set("limit", String(params.limit));
        if (params.before) queryParams.set("before", params.before);
        if (params.aside) queryParams.set("aside", params.aside);

        const result = await client.fetch(
          `/api/channels/${encodeURIComponent(params.channel)}/series/${encodeURIComponent(params.series)}` +
            `/episodes/${encodeURIComponent(params.episode)}/journal?${queryParams}`,
        );

        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: { journal: result },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Journal read failed: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });
}
