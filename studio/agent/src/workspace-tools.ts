// ---------------------------------------------------------------------------
// Workspace and artifact tools
// ---------------------------------------------------------------------------
// Registered by pi-video-agent to let Pi navigate and manipulate
// the canonical workspace data through the gateway.
// ---------------------------------------------------------------------------

import { withFileMutationQueue, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join, relative } from "node:path";
import { journalChange } from "@studio/contracts/src/file-history.mjs";
import { channelPath, seriesPath, episodePath } from "@studio/contracts/src/layout.mjs";
import type { StudioConfig } from "../src/config.js";
import { gatewayOf, resolveConfig } from "../src/config.js";
import {
  createChannelWorkspace,
  createEpisodeWorkspace,
  createSeriesWorkspace,
  type WorkspaceCreateResult,
} from "../src/workspace-authoring.js";
import { approachParam } from "../src/approach-tools.js";
import { runBy } from "../src/run-context.js";
import { styleAfterCreate } from "../src/style-tools.js";
import { gatewayRefusal } from "./gateway-refusal.js";

// ── Helpers ──────────────────────────────────────────────────────────────────

interface GatewayClient {
  // A title is null when the unit's manifest has none: the slug names it (#207).
  listChannels(): Promise<{ slug: string; title: string | null; seriesCount: number }[]>;
  listSeries(channel: string): Promise<{ slug: string; title: string | null; episodeCount: number }[]>;
  listEpisodes(channel: string, series: string): Promise<{ slug: string; title: string | null; status: string }[]>;
  getEpisode(channel: string, series: string, episode: string): Promise<Record<string, unknown>>;
}

function createGatewayClient(config: StudioConfig): GatewayClient {
  const { url: base, token } = gatewayOf(config);

  async function gw(path: string): Promise<any> {
    const res = await fetch(`${base}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw await gatewayRefusal(res);
    return res.json();
  }

  return {
    listChannels: () => gw("/api/channels"),
    listSeries: (c) => gw(`/api/channels/${c}/series`),
    listEpisodes: (c, s) => gw(`/api/channels/${c}/series/${s}/episodes`),
    getEpisode: (c, s, e) => gw(`/api/channels/${c}/series/${s}/episodes/${e}`),
  };
}

/** Said first of a unit that someone else made while the tool was making it. */
const lateLine = ({ late }: WorkspaceCreateResult): string[] => (late ? [`● ${late.message} (${late.code}). Read what is there before working in it.`] : []);

// ── Tools ────────────────────────────────────────────────────────────────────

export function registerWorkspaceTools(pi: ExtensionAPI): void {
  let gwClient: GatewayClient | null = null;

  async function getClient(): Promise<GatewayClient> {
    if (!gwClient) {
      const config = await resolveConfig();
      gwClient = createGatewayClient(config);
    }
    return gwClient;
  }

  // --- Tool: pva_create_channel -----------------------------------------

  pi.registerTool({
    name: "pva_create_channel",
    label: "Create Channel",
    description: "Create a new channel workspace without overwriting existing metadata.",
    parameters: Type.Object({
      slug: Type.String({ description: "Lowercase kebab-case channel slug" }),
      title: Type.String({ description: "Human-readable channel title" }),
      description: Type.String({ description: "Channel purpose and audience" }),
      pipelineYaml: Type.Optional(Type.String({ description: "Optional channel pipeline profile as YAML" })),
      style: Type.Optional(Type.String({ description: "Optional: a style template every series of the channel reads unless it has its own (pva_styles)" })),
    }),
    async execute(_toolCallId, params) {
      const config = await resolveConfig();
      const mutationPath = join(channelPath(config.libraryRoot, params.slug), "channel.json");
      return withFileMutationQueue(mutationPath, async () => {
        const { style, ...input } = params;
        const result = await createChannelWorkspace(input);
        const styled = await styleAfterCreate(config.libraryRoot, { target: { project: params.slug }, style, there: result.createdFiles.length === 0 });
        return {
          content: [{ type: "text", text: [...lateLine(result), JSON.stringify(result, null, 2), ...styled].join("\n") }],
          details: { workspace: result },
        };
      });
    },
  });

  // --- Tool: pva_create_series ------------------------------------------

  pi.registerTool({
    name: "pva_create_series",
    label: "Create Series",
    description: "Create a series inside an existing channel without overwriting existing metadata.",
    parameters: Type.Object({
      channel: Type.String({ description: "Existing channel slug" }),
      slug: Type.String({ description: "Lowercase kebab-case series slug" }),
      title: Type.String({ description: "Human-readable series title" }),
      description: Type.String({ description: "Series promise and format" }),
      pipelineYaml: Type.Optional(Type.String({ description: "Optional series pipeline selector/profile as YAML" })),
      style: Type.Optional(Type.String({
        description: "Optional: a style template the person asked for, by id or title (pva_styles). Copied into the series' style/; every episode reads it",
      })),
      approach: approachParam(
        "Optional, every part of it: how the person means the series' episodes to be made, for the most part — where the pictures and the sound come from, " +
        "and their directing notes. A preference the planning follows, not a rule; an episode may say its own parts, or its own sound fields",
      ),
    }),
    async execute(_toolCallId, params) {
      const config = await resolveConfig();
      const mutationPath = join(seriesPath(config.libraryRoot, params.channel, params.slug), "series.json");
      return withFileMutationQueue(mutationPath, async () => {
        const { style, ...input } = params;
        const result = await createSeriesWorkspace(input);
        const styled = await styleAfterCreate(config.libraryRoot, { target: { project: params.channel, series: params.slug }, style, there: result.createdFiles.length === 0 });
        return {
          content: [{ type: "text", text: [...lateLine(result), JSON.stringify(result, null, 2), ...styled].join("\n") }],
          details: { workspace: result },
        };
      });
    },
  });

  // --- Tool: pva_create_episode -----------------------------------------

  pi.registerTool({
    name: "pva_create_episode",
    label: "Create Episode",
    description: "Create a canonical episode workspace inside an existing series without overwriting existing metadata.",
    parameters: Type.Object({
      channel: Type.String({ description: "Existing channel slug" }),
      series: Type.String({ description: "Existing series slug" }),
      slug: Type.String({ description: "Lowercase kebab-case episode slug" }),
      title: Type.String({ description: "Human-readable episode title" }),
      description: Type.String({ description: "Episode test objective or editorial premise" }),
      episodeRequest: Type.Optional(Type.String({ description: "Optional initial episode-request markdown" })),
      pipelineYaml: Type.Optional(Type.String({ description: "Optional episode-level pipeline selector as YAML" })),
      approach: approachParam("Optional: the parts of its series' approach this episode makes otherwise. A part not given is the series'; " +
        "the sound is read field by field, so an episode that gives only its music keeps the series' voice, effects and ambience"),
    }),
    async execute(_toolCallId, params) {
      const config = await resolveConfig();
      const mutationPath = join(
        episodePath(config.libraryRoot, params.channel, params.series, params.slug),
        "episode.json",
      );
      return withFileMutationQueue(mutationPath, async () => {
        const result = await createEpisodeWorkspace(params);
        // Made by this call, not found there: the first line of its history says so (ADR-0098).
        if (result.createdFiles.includes(relative(config.libraryRoot, mutationPath))) {
          const by = runBy();
          await journalChange(config.libraryRoot, { channel: params.channel, series: params.series, episode: params.slug }, {
            type: "unit-created", data: { kind: "episode", title: params.title.trim(), origin: by.origin },
          }, { writer: by.writer, correlationId: by.correlationId });
        }
        const styled = await styleAfterCreate(config.libraryRoot, { unit: { channel: params.channel, series: params.series, episode: params.slug } });
        return {
          content: [{ type: "text", text: [...lateLine(result), JSON.stringify(result, null, 2), ...styled].join("\n") }],
          details: { workspace: result },
        };
      });
    },
  });

  // --- Tool: pva_channels -----------------------------------------------

  pi.registerTool({
    name: "pva_channels",
    label: "List Channels",
    description: "List all channels in the library.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const channels = await client.listChannels();
        return {
          content: [{ type: "text", text: JSON.stringify(channels, null, 2) }],
          details: { channels },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Failed to list channels: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_series -------------------------------------------------

  pi.registerTool({
    name: "pva_series",
    label: "List Series",
    description: "List all series in a channel.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug (e.g. 'tech-explainer')" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const series = await client.listSeries(params.channel);
        return {
          content: [{ type: "text", text: JSON.stringify(series, null, 2) }],
          details: { series },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Failed to list series: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_episodes -----------------------------------------------

  pi.registerTool({
    name: "pva_episodes",
    label: "List Episodes",
    description: "List all episodes in a series.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const episodes = await client.listEpisodes(params.channel, params.series);
        return {
          content: [{ type: "text", text: JSON.stringify(episodes, null, 2) }],
          details: { episodes },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Failed to list episodes: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });

  // --- Tool: pva_episode_detail -----------------------------------------

  pi.registerTool({
    name: "pva_episode_detail",
    label: "Episode Detail",
    description: "Get full detail for an episode including pipeline stages, budget, and status.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      try {
        const client = await getClient();
        const episode = await client.getEpisode(params.channel, params.series, params.episode);
        return {
          content: [{ type: "text", text: JSON.stringify(episode, null, 2) }],
          details: { episode },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Failed to get episode: ${err instanceof Error ? err.message : String(err)}` }],
          details: {},
          isError: true as unknown as boolean,
        };
      }
    },
  });
}
