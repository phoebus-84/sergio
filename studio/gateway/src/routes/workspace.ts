import type { FastifyInstance } from "fastify";
import type { WorkspaceService } from "../workspace/service";
import type { PipelineStage } from "../contracts/types.js";
import { makeExecutionService, DEFAULT_PIPELINE } from "../runtime/service.js";
import type { FastifyReply } from "fastify";
import {
  channelNotFound,
  notInLibrary,
  WorkspaceError,
} from "../workspace/service";
import { refuse } from "../errors/index.js";

/** A refusal of the workspace's, in the one shape, with its level and unit when it is about what is not there. */
function refuseWorkspace(reply: FastifyReply, error: WorkspaceError): FastifyReply {
  return refuse(reply, error.statusCode, error.code, error.message, error.details);
}

/**
 * Register workspace discovery routes.
 */
export function registerWorkspaceRoutes(
  app: FastifyInstance,
  workspace: WorkspaceService,
  /**
   * The library this gateway serves, resolved by the server.
   *
   * Its presence is also the switch for the pipeline enrichment below, which
   * is what the `if (runtime)` guard used to be: a caller that supplies no
   * library is a caller with no execution service behind it, and must not pay
   * for a pipeline resolution and a journal read on every episode-detail
   * request to be told so.
   */
  libraryRoot: string | undefined,
  /**
   * The operator's credential (avg-qr4.3), threaded through to the execution
   * service like `libraryRoot`. This enrichment only reads status, but the
   * review gate needs the key to verify a human receipt it finds. `null` for
   * a caller with none.
   *
   * Required, not optional, for the reason `makeExecutionService` gives: an
   * optional key is an invitation for one caller to keep quietly passing
   * `undefined` while every other one threads the resolved key. The review
   * gate verifies human receipts with it, so the caller that forgot would
   * report every operator approval as unverifiable — awaiting review
   * forever — and nobody would notice until an operator asked why.
   *
   * (`libraryRoot` above is `string | undefined` rather than optional only
   * because a required parameter cannot follow an optional one.)
   */
  operatorKey: string | null,
): void {
  /* eslint-disable @typescript-eslint/no-explicit-any */

  app.get("/api/channels", {
    schema: {} as any,
  }, async () => {
    return workspace.listChannels();
  });

  app.get("/api/channels/:channel/series", {
    schema: {
      params: {
        type: "object",
        required: ["channel"],
        properties: { channel: { type: "string" } },
      },
    } as any,
  }, async (request, reply) => {
    const { channel } = request.params as { channel: string };
    const result = await workspace.listSeries(channel);
    if (result.length === 0) {
      const channels = await workspace.listChannels();
      if (!channels.some((c) => c.slug === channel)) return refuseWorkspace(reply, channelNotFound(channel));
    }
    return result;
  });

  app.get("/api/channels/:channel/series/:series/episodes", {
    schema: {
      params: {
        type: "object",
        required: ["channel", "series"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
        },
      },
    } as any,
  }, async (request, reply) => {
    const { channel, series } = request.params as {
      channel: string;
      series: string;
    };
    const episodes = await workspace.listEpisodes(channel, series);
    // Empty is a series or a scene that holds none, or one that is not there:
    // which, is said (#200). It was answered [] either way.
    if (episodes.length === 0) {
      const missing = await workspace.missing({ channel, series });
      if (missing) return refuseWorkspace(reply, missing);
    }
    return episodes;
  });

  app.get("/api/channels/:channel/series/:series/episodes/:episode", {
    schema: {
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
    } as any,
  }, async (request, reply) => {
    const { channel, series, episode: epSlug } = request.params as {
      channel: string;
      series: string;
      episode: string;
    };
    try {
      const epData = await workspace.getEpisode(channel, series, epSlug);

      // ── Enrich with pipeline status from the execution service ────────
      //
      // The same `service.status()` the /status route reports, so the
      // episode list and the production panel cannot describe one episode
      // two ways. It used to shell out to `vpr status` and read `s.id` off
      // each stage; the service reports `stageId`, so every stage in this
      // projection had been arriving with `id: undefined` since the status
      // shape changed underneath it — and nothing here had a test.
      //
      // The key stays `id`: that is what this route has always published and
      // what studio/web/src/lib/episode-store.svelte.ts reads.
      //
      // An episode that is not there is refused below: there is nothing to enrich.
      if (libraryRoot && epData) {
        try {
          const pipelineName = epData.pipeline || DEFAULT_PIPELINE;
          const service = makeExecutionService((message) => request.log.info(message), libraryRoot, operatorKey);
          // For who asks, as the /status route answers (#218).
          const status = await service.status(
            { channel, series, episode: epSlug }, pipelineName, { principal: request.principal ?? "agent" },
          );
          if (status.ok) {
            epData.pipeline = status.value.pipeline ?? epData.pipeline;
            epData.stages = status.value.stages.map((s): PipelineStage => ({
              id: s.stageId,
              name: s.name || s.stageId,
              status: s.state,
              dependsOn: s.dependsOn,
              produces: s.produces,
            }));
          } else {
            // Said out loud, not discarded. The fallback below is correct —
            // an episode whose pipeline will not resolve still has a detail
            // page — but a silent one turns "this pipeline is misspelled in
            // the series manifest" into "the studio shows stale stages and
            // nobody knows why".
            request.log.warn(
              `episode detail: no pipeline status for ${channel}/${series}/${epSlug} ` +
              `(${status.error.code}: ${status.error.message}); showing the workspace's own stages`,
            );
          }
        } catch (err) {
          request.log.warn(
            `episode detail: pipeline status failed for ${channel}/${series}/${epSlug}: ` +
            `${err instanceof Error ? err.message : String(err)}; showing the workspace's own stages`,
          );
        }
      }

      if (!epData) {
        // What is not there is said, with the level it is missing at (#200):
        // it was answered 200 null.
        const missing = await workspace.missing({ channel, series, episode: epSlug });
        return refuseWorkspace(reply, missing ?? notInLibrary("channel", "episode", { channel, series, episode: epSlug }));
      }
      return epData;
    } catch (err) {
      if (err instanceof WorkspaceError) return refuseWorkspace(reply, err);
      throw err;
    }
  });

  // ── Narrations: list/regenerate per-scene audio ────────────────────────
  app.get("/api/channels/:channel/series/:series/episodes/:episode/narrations", {
    schema: {
      params: {
        type: "object",
        required: ["channel", "series", "episode"],
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
      },
    } as any,
  }, async (request, reply) => {
    const { channel, series, episode } = request.params as any;
    try {
      const epData = await workspace.getEpisode(channel, series, episode);
      if (!epData) {
        return refuse(reply, 404, "NOT_FOUND", "Episode not found");
      }
      // Return narrations from enriched scenes
      const narrations = ((epData as any).scenes ?? [])
        .filter((s: any) => s.narration)
        .map((s: any) => ({
          sceneId: s.id,
          title: s.title,
          ...s.narration,
        }));
      return reply.send({ narrations, count: narrations.length });
    } catch (err: any) {
      // The system's message is logged, not sent: it can name where the library is (#255).
      request.log.error({ err }, "narrations could not be read");
      return refuse(reply, 500, "UNEXPECTED", "The episode's narrations could not be read: see the gateway's log.");
    }
  });
}
