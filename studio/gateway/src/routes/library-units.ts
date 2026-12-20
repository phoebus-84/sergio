// ---------------------------------------------------------------------------
// A channel and a series, made through the gateway (#299)
// ---------------------------------------------------------------------------
// POST /api/channels and POST /api/channels/:channel/series make a unit with
// a name and a title, as the agent's pva_create_channel and
// pva_create_series do: both call @studio/episode's createChannelWorkspace
// and createSeriesWorkspace, so they cannot make a different thing or refuse
// a different one. A unit is made once; a name taken is refused, never
// written over. A style asked for is found before anything is made and
// applied once the unit is there (ADR-0054); when it cannot be applied, the
// unit is taken away and the refusal is the style's. A unit made is said on
// the event stream, `workspace` `unit-created`. A channel and a series keep
// no journal (journal/edits.ts), so the making is journaled nowhere.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { rm } from "node:fs/promises";
import { LibraryUnitError, createChannelWorkspace, createSeriesWorkspace, type WorkspaceCreateResult } from "@studio/episode";
import { StyleError, applyStyle, findStyle, type StyleSummary, type StyleTarget } from "@studio/style";
import type { ChannelCreated, SeriesCreated } from "../contracts/types.js";
import { refuse, refuseCarried } from "../errors/index.js";
import { EventBus, createEvent } from "../events/bus.js";

interface LibraryCreationOptions {
  root: string;
  bus?: EventBus;
}

/** What a client sends: a name and a title; the rest is optional. */
interface UnitBody {
  slug?: unknown;
  title?: unknown;
  description?: unknown;
  pipeline?: unknown;
  style?: unknown;
}

const STATUS_OF: Record<string, number> = { "bad-slug": 400, "bad-input": 400, "name-taken": 409, "outside-library": 403 };
const STYLE_STATUS: Record<string, number> = { "bad-input": 400, "no-style": 404, "ambiguous-style": 409 };

function sendError(reply: FastifyReply, error: unknown, root: string): FastifyReply {
  if (error instanceof LibraryUnitError) {
    // A series in a channel that is not there is refused as the listing refuses it.
    if (error.code === "no-channel") return refuse(reply, 404, "CHANNEL_NOT_FOUND", error.message, error.details);
    return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error, error.details);
  }
  if (error instanceof StyleError) return refuseCarried(reply, STYLE_STATUS[error.code] ?? 422, root, error);
  throw error;
}

/** The style asked for, found before anything is made: a style there is not, or one not made for the level, makes nothing. */
function chosenStyle(root: string, style: unknown, project: string, level: "channel" | "series"): StyleSummary | null {
  if (style === undefined || style === null) return null;
  if (typeof style !== "string") throw new StyleError("a style is named by its id or its title", "bad-input");
  const found = findStyle(root, style, { project });
  if (found.levels.length > 0 && !found.levels.includes(level)) {
    throw new StyleError(`"${found.title}" is made for ${found.levels.join(", ")}, not a ${level}`, "wrong-level");
  }
  return found;
}

/** Apply the style to the unit just made; when it cannot be, take the unit away so nothing is left of the call. */
async function styled(root: string, made: WorkspaceCreateResult, target: StyleTarget, chosen: StyleSummary | null) {
  if (!chosen) return null;
  try {
    const applied = await applyStyle(root, target, { style: chosen.id });
    return { id: applied.template.id, title: applied.template.title, scaffold: applied.scaffold };
  } catch (error) {
    await rm(made.path, { recursive: true, force: true });
    throw error;
  }
}

const pipelineOf = (body: UnitBody) => (body.pipeline === undefined ? undefined : (body.pipeline as string));

export function registerLibraryCreationRoutes(app: FastifyInstance, options: LibraryCreationOptions): void {
  const { root, bus } = options;
  const said = (kind: "channel" | "series", channel: string, series: string | null) =>
    bus?.publish(createEvent("workspace", "unit-created", { kind, channel, series, unit: series ? `${channel}/${series}` : channel }));

  app.post("/api/channels", {
    schema: {
      description: "Make a channel with a name (`slug`) and a `title`; `description`, `pipeline` (YAML) and `style` optional. Never overwrites: a name taken is 409 name-taken. Answers 201 ChannelCreated in library-answers.schema.json.",
      tags: ["library"],
    } as any,
  }, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as UnitBody;
      // The name and the title are refused before a style is looked for.
      let chosen: StyleSummary | null = null;
      const made = await createChannelWorkspace(root, {
        slug: body.slug as string, title: body.title as string, description: body.description as string | undefined, pipelineYaml: pipelineOf(body),
      }, () => {
        chosen = chosenStyle(root, body.style, body.slug as string, "channel");
      });
      const style = await styled(root, made, { project: made.slug }, chosen);
      const answer: ChannelCreated = {
        kind: "channel", slug: made.slug, title: (body.title as string).trim(), createdFiles: made.createdFiles, style,
      };
      said("channel", made.slug, null);
      return reply.status(201).send(answer);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.post("/api/channels/:channel/series", {
    schema: {
      description: "Make a series in a channel that is there, with a name (`slug`) and a `title`; `description`, `pipeline` (YAML) and `style` optional. Never overwrites: a name taken is 409 name-taken; a channel that is not there, or a film, 404 CHANNEL_NOT_FOUND. Answers 201 SeriesCreated in library-answers.schema.json.",
      tags: ["library"],
    } as any,
  }, async (request, reply) => {
    try {
      const { channel } = request.params as { channel: string };
      const body = (request.body ?? {}) as UnitBody;
      const input = {
        channel, slug: body.slug as string, title: body.title as string, description: body.description as string | undefined, pipelineYaml: pipelineOf(body),
      };
      // The name, the title and the channel are refused before a style is looked for.
      let chosen: StyleSummary | null = null;
      const made = await createSeriesWorkspace(root, input, () => {
        chosen = chosenStyle(root, body.style, channel, "series");
      });
      const style = await styled(root, made, { project: channel, series: body.slug as string }, chosen);
      const answer: SeriesCreated = {
        kind: "series", channel, slug: body.slug as string, title: (body.title as string).trim(), createdFiles: made.createdFiles, style,
      };
      said("series", channel, body.slug as string);
      return reply.status(201).send(answer);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });
}
