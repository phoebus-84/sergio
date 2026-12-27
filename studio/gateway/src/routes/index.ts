import type { FastifyInstance } from "fastify";
import type { Config } from "../config/schema.js";
import type { WorkspaceService } from "../workspace/service.js";
import type { RuntimeClient } from "../runtime/client.js";
import { collectHealth, gatewayHealth } from "../health/index.js";
import { ErrorCode, GatewayError, refuse } from "../errors/index.js";
import { guardUnitNames } from "@studio/contracts/src/unit-address.mjs";
import { canonicalizeRoots } from "../lib/roots.js";
import { engineVersions } from "../lib/versions.js";
import { registerWorkspaceRoutes } from "./workspace.js";
import { registerProductionRoutes } from "./production.js";
import { registerJournalRoutes } from "./journal.js";
import type { JournalReader } from "../journal/reader.js";
import { registerSeriesEpisodeRoutes } from "./series-episode.js";
import type { PiRpcHealth } from "../rpc/health.js";
import type { AdapterBridge } from "../rpc/adapter-bridge.js";
import type { AgentSessionManager } from "../rpc/agent-sessions.js";
import { withoutMachinePlaces } from "../health/shown.js";
import { resolveRepoRoot } from "../rpc/claude-manager.js";
import type { GatewayInfo } from "../contracts/types.js";
import { agentRun } from "./agent-run.js";

/**
 * Register all REST API routes.
 */
export function registerRoutes(
  app: FastifyInstance,
  config: Config,
  /**
   * The library this gateway serves, already resolved by the server from
   * `AVG_LIBRARY_ROOT ?? config.libraryRoots[0] ?? "./library"`.
   *
   * Passed rather than re-derived, and required rather than optional: every
   * route that composes an ExecutionService writes the episode journal, and
   * the journal is the only record of what ran. A route that fell back to
   * `AVG_LIBRARY_ROOT ?? "./library"` on its own would, on a gateway
   * configured purely through `libraryRoots` — which is every gateway in this
   * repo, since nothing sets the variable — lease and journal a stage into a
   * `./library` beside the process's cwd while the configured episode
   * directory stayed empty. See the comment on `libraryRoots` below: a full
   * episode has already been produced into a library this gateway does not
   * serve, and that was only a display problem. This would make the journal
   * authoritative about the wrong tree.
   */
  libraryRoot: string,
  /**
   * The operator's credential (avg-qr4.3), resolved once by the server like
   * `libraryRoot` and threaded to every registrar that composes an
   * execution service: `/approve` and `/reject` sign with it, and the
   * status-reading paths carry it for the review gate to verify with.
   */
  operatorKey: string | null,
  workspace: WorkspaceService,
  runtime: RuntimeClient,
  piHealth?: PiRpcHealth,
  adapterBridge?: AdapterBridge,
  /** Owns Pi processes; created once by the server, not per request. */
  piManager?: AgentSessionManager,
  /** The library's journals, read once for every route that pages them. */
  journals?: JournalReader,
): void {
  // ── Health ────────────────────────────────────────────────────────────────
  app.get("/health", {
    schema: {
      description: "Gateway health check. Reports gateway, runtime, agent, and adapter readiness: HealthReport in gateway-info.schema.json.",
      tags: ["health"],
      response: {
        200: {
          type: "object",
          properties: {
            overall: { type: "string", enum: ["healthy", "unhealthy"] },
            timestamp: { type: "string" },
            gateway: { $ref: "#/$defs/ComponentHealth" },
            runtime: { $ref: "#/$defs/ComponentHealth" },
            agent: { type: ["object", "null"], properties: { backend: { type: "string" }, label: { type: "string" }, askedAt: { type: ["string", "null"] } } },
            pi: { $ref: "#/$defs/ComponentHealth" },
            adapter: { $ref: "#/$defs/ComponentHealth" },
          },
          $defs: {
            ComponentHealth: {
              type: "object",
              properties: {
                status: { type: "string", enum: ["ready", "degraded", "down", "unknown"] },
                detail: { type: "string" },
                lastChecked: { type: "string" },
              },
            },
          },
        },
      },
    },
  }, async (_request, _reply) => {
    return collectHealth({
      gateway: gatewayHealth,
      runtime: async () => {
        const h = await runtime.health();
        // The runtime answering is the runtime being ready. What its doctor
        // found in the library is said beside it, not instead of it.
        const findings = h.library
          ? `; the library has ${h.library.errors} error(s) and ${h.library.warnings} warning(s): run \`vpr doctor\``
          : "";
        return {
          status: h.reachable ? "ready" as const : "down" as const,
          detail: h.reachable
            ? `vpr ${h.version ?? "unknown"}${findings}`
            : (h.error ?? "Runtime not reachable"),
          lastChecked: new Date().toISOString(),
        };
      },
      pi: () => piHealth?.check() ?? { status: "unknown" as const, detail: "This gateway runs no agent.", lastChecked: new Date().toISOString() },
      adapter: () => adapterBridge?.check() ?? { status: "unknown" as const, detail: "Adapter bridge not yet wired (vsg-e57.9)", lastChecked: new Date().toISOString() },
    }, {
      agent: piManager ? { backend: piManager.backend, label: piManager.label, askedAt: piManager.askedAt ?? null } : null,
      // No token is asked here: what a part says names no place of this machine (#308).
      shown: (detail) => withoutMachinePlaces(detail, { libraryRoot, engineRoot: resolveRepoRoot() }),
    });
  });

  // ── API info ──────────────────────────────────────────────────────────────
  app.get("/", {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    schema: {
      description: "Gateway API root. Returns the API's version, the release of Sergio and the contracts it runs with, the libraries it serves, and its endpoints: GatewayInfo in gateway-info.schema.json.",
      tags: ["meta"],
    } as any,
  }, async (): Promise<GatewayInfo> => {
    return {
      service: "sergio-gateway",
      // This API's version (docs/API.md), not the release of Sergio: that is
      // `engine`, below.
      version: "0.1.0",
      // The release of Sergio this gateway runs from, and the contracts it was
      // built against: what a client compares with its own before it trusts
      // what it reads here (ADR-0062).
      ...engineVersions(),
      docs: "/docs",
      health: "/health",
      openapi: "/openapi.json",
      ws: "/ws",
      // Which libraries this gateway actually serves. The agent resolves its
      // own library root independently -- from AVG_LIBRARY_ROOT, or `./library`
      // relative to wherever Pi was started -- and the two can disagree without
      // either side erroring. A full episode was once produced into a library
      // this gateway does not serve, so the studio showed an empty workspace
      // while the work sat on disk. Publishing the roots lets a client detect
      // that instead of guessing.
      libraryRoots: canonicalizeRoots(config.libraryRoots),
      // Which agent the studio's intents reach (AVG_AGENT_BACKEND), and the
      // model and effort the studio chose for it (ADR-0078).
      agent: piManager ? agentRun(piManager) : null,
    };
  });

  // ── Workspace discovery ──────────────────────────────────────────────────
  registerWorkspaceRoutes(app, workspace, libraryRoot, operatorKey);

  // ── Production orchestration ─────────────────────────────────────────────
  registerProductionRoutes(app, runtime, workspace, { libraryRoot, operatorKey });
  // A unit's journal and a film's, a page at a time (#228).
  registerJournalRoutes(app, { root: libraryRoot, ...(journals ? { reader: journals } : {}) });
  registerSeriesEpisodeRoutes(app, { libraryRoot, operatorKey });

  // ── Pi agent lifecycle ───────────────────────────────────────────────────
  if (piHealth) {
    app.post("/api/pi/start", {
      schema: {
        description: "Start the Pi agent process and connect via RPC.",
        tags: ["pi"],
      } as any,
    }, async (request, reply) => {
      // This used to construct a manager, call nothing on it, and report "Pi
      // agent process spawned and RPC connected" — while handing it
      // EventBus.prototype instead of the bus. Nothing was ever spawned.
      if (!piManager) {
        return refuse(reply, 503, "PI_UNAVAILABLE", "No Pi process manager is configured on this gateway.");
      }

      const body = (request.body ?? {}) as { episode?: string };
      if (!body.episode || typeof body.episode !== "string") {
        return refuse(reply, 400, ErrorCode.BAD_REQUEST, "episode is required, as <channel>/<series>/<episode>: Pi sessions are per episode.");
      }

      // The session's folder is made of these names: a unit of the library, as one in the path is.
      const [channel, series, episode] = body.episode.split("/");
      guardUnitNames({ channel, series, episode });

      try {
        const session = await piManager.session(body.episode);
        piHealth.started();
        return reply.send({
          status: "started",
          episode: body.episode,
          sessionId: session.identity.sessionId,
          pid: session.identity.pid,
          backend: piManager.backend,
        });
      } catch (err: any) {
        piHealth.setError(err.message);
        // Said in the gateway's words: the agent's own may name where the library is (#255).
        request.log.error({ err }, "agent did not start");
        return refuse(reply, 500, "PI_START_FAILED", `${piManager.label} did not start for ${body.episode}: see the gateway's log.`);
      }
    });

    app.post("/api/pi/stop", {
      schema: {
        description: "Stop a Pi agent session, or all of them.",
        tags: ["pi"],
      } as any,
    }, async (request, reply) => {
      const body = (request.body ?? {}) as { episode?: string };
      if (body.episode && typeof body.episode !== "string") {
        return refuse(reply, 400, ErrorCode.BAD_REQUEST, "episode is a text, <channel>/<series>/<episode>: left out, every session is stopped.");
      }

      if (piManager) {
        // Actually stop the process. Reporting "stopped" while it kept running
        // left orphaned agents holding episode leases.
        if (body.episode) await piManager.shutdownSession(body.episode);
        else await piManager.stop();
      }

      // One unit's session stopped is not the agent stopped.
      if (!body.episode) piHealth.setError(`${piManager?.label ?? "The agent"} was stopped by the operator: the next message starts it again.`);
      return reply.send({ status: "stopped", episode: body.episode ?? "all" });
    });

    app.get("/api/pi/sessions", {
      schema: { description: "List running Pi sessions.", tags: ["pi"] } as any,
    }, async (_request, reply) => {
      return reply.send({ sessions: piManager?.listSessions() ?? [] });
    });
  }

  // ── 404 catch-all ─────────────────────────────────────────────────────────
  app.setNotFoundHandler((_request, reply) => {
    const err = new GatewayError({
      code: ErrorCode.NOT_FOUND,
      message: "The requested resource was not found.",
    });
    reply.status(err.statusCode).send(err.toJSON());
  });
}
