// ---------------------------------------------------------------------------
// A channel and a series, made through the gateway (#299, ADR-0083)
// ---------------------------------------------------------------------------
// POST /api/channels and POST /api/channels/:channel/series make a unit with
// a name and a title, once: a name taken is refused, never written over, so a
// person who asks for a new channel never lands on one that is there. (The
// agent's pva_create_channel and pva_create_series ensure a unit instead.)
//
// A style asked for is found before anything is made and applied once the
// unit is there (ADR-0054). When it cannot be applied, the unit stays, and the
// answer says why (`styleNotApplied`), as when somebody else applied the same
// style first; but for a style that does not hold, or
// one of whose files would be a person's, what this call wrote is taken back,
// and only that: the style's copy of the template and its
// binding, then the unit's files, each folder only when empty; a folder something else wrote into stays, and the
// refusal says which (`details.left`). A unit made is said on the event
// stream, `workspace` `unit-created`. A channel and a series keep no journal
// (journal/edits.ts), so the making is journaled nowhere.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { DoorRefused } from "@studio/contracts/src/doors.mjs";
import { StyleError, findStyle, type StyleSummary } from "@studio/style";
import type { ChannelCreated, SeriesCreated } from "../contracts/types.js";
import { refuse, refuseCarried, withoutLibraryPlace } from "../errors/index.js";
import { EventBus, createEvent } from "../events/bus.js";
import { notMade, onceMade, unitStarts } from "../requests/making.js";
import { MadeUnfinished, MakingNotKnown, UnitCreationError, createChannel, createSeries, type UnitInput } from "../workspace/create-units.js";
import { TakenBack, applyToMade } from "../workspace/made-style.js";

interface LibraryCreationOptions {
  root: string;
  bus?: EventBus;
}

/** What a client sends: a name and a title; the rest is optional. */
interface UnitBody extends UnitInput {
  style?: unknown;
}

const STATUS_OF: Record<string, number> = { "bad-slug": 400, "bad-input": 400, "name-taken": 409, "outside-library": 403, "write-failed": 500 };
const STYLE_STATUS: Record<string, number> = { "bad-input": 400, "no-style": 404, "ambiguous-style": 409 };

function sendError(reply: FastifyReply, error: unknown, root: string, details: Record<string, unknown> = {}): FastifyReply {
  if (error instanceof UnitCreationError) {
    // A series in a channel that is not there is refused as the listing refuses it.
    if (error.code === "no-channel") return refuse(reply, 404, "CHANNEL_NOT_FOUND", error.message, error.details);
    return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error, { ...error.details, ...details });
  }
  if (error instanceof MadeUnfinished || error instanceof MakingNotKnown) return refuseCarried(reply, 500, root, error, error.details);
  if (error instanceof StyleError) return refuseCarried(reply, STYLE_STATUS[error.code] ?? 422, root, error, details);
  if (error instanceof DoorRefused) return refuse(reply, 403, error.code, withoutLibraryPlace(error.message, root), { ...error.details, ...details });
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

function refuseMaking(reply: FastifyReply, error: unknown, root: string): FastifyReply {
  if (!(error instanceof TakenBack)) return sendError(reply, error, root);
  if (error.left.length === 0) return sendError(reply, error.refusal, root);
  const refusal = error.refusal as { message?: unknown };
  if (refusal && typeof refusal.message === "string") {
    refusal.message = `${refusal.message}. What this call wrote was taken back, but ${error.left.join(", ")} stayed: something else wrote into it${error.stays}`;
  }
  return sendError(reply, error.refusal, root, { left: error.left });
}

export function registerLibraryCreationRoutes(app: FastifyInstance, options: LibraryCreationOptions): void {
  const { root, bus } = options;
  const said = (kind: "channel" | "series", channel: string, series: string | null) =>
    bus?.publish(createEvent("workspace", "unit-created", { kind, channel, series, unit: series ? `${channel}/${series}` : channel }));

  app.post("/api/channels", {
    schema: {
      description: "Make a channel with a name (`slug`) and a `title`; `description`, `pipeline` (the text of a pipeline.yaml) and `style` optional. Never overwrites: a name taken is 409 name-taken. Answers 201 ChannelCreated in library-answers.schema.json.",
      tags: ["library"],
    } as any,
  }, async (request, reply) => {
    try {
      const body = (request.body ?? {}) as UnitBody;
      // The name, the title and the pipeline are refused before a style is looked for.
      let chosen: StyleSummary | null = null;
      const made = await createChannel(root, body, (unit) => {
        chosen = chosenStyle(root, body.style, body.slug as string, "channel");
        return unitStarts(request)(unit);
      });
      const answer = await onceMade({ root, kind: "channel", unit: made.slug, dir: made.dir, folder: made.folder, createdFiles: made.createdFiles }, async (): Promise<ChannelCreated> => {
        const worn = await applyToMade(root, { project: made.slug }, { kind: "channel", dir: made.dir, folder: made.folder, unit: made.slug, made }, chosen, request.log);
        said("channel", made.slug, null);
        return { kind: "channel", slug: made.slug, title: made.title, createdFiles: made.createdFiles, ...worn };
      });
      return reply.status(201).send(answer);
    } catch (error) {
      notMade(request, error);
      return refuseMaking(reply, error, root);
    }
  });

  app.post("/api/channels/:channel/series", {
    schema: {
      description: "Make a series in a channel the listing shows, with a name (`slug`) and a `title`; `description`, `pipeline` (the text of a pipeline.yaml), `style` and `approach` (how its episodes are meant to be made: film.schema.json's Approach, ADR-0082) optional. Never overwrites: a name taken is 409 name-taken; a channel that is not there, or a film, 404 CHANNEL_NOT_FOUND. Answers 201 SeriesCreated in library-answers.schema.json.",
      tags: ["library"],
    } as any,
  }, async (request, reply) => {
    try {
      const { channel } = request.params as { channel: string };
      const body = (request.body ?? {}) as UnitBody;
      let chosen: StyleSummary | null = null;
      const made = await createSeries(root, channel, body, (unit) => {
        chosen = chosenStyle(root, body.style, channel, "series");
        return unitStarts(request)(unit);
      });
      const unit = `${channel}/${made.slug}`;
      const answer = await onceMade({ root, kind: "series", unit, dir: made.dir, folder: made.folder, createdFiles: made.createdFiles }, async (): Promise<SeriesCreated> => {
        const worn = await applyToMade(root, { project: channel, series: made.slug }, { kind: "series", dir: made.dir, folder: made.folder, unit, made }, chosen, request.log);
        said("series", channel, made.slug);
        return { kind: "series", channel, slug: made.slug, title: made.title, createdFiles: made.createdFiles, ...worn };
      });
      return reply.status(201).send(answer);
    } catch (error) {
      notMade(request, error);
      return refuseMaking(reply, error, root);
    }
  });
}
