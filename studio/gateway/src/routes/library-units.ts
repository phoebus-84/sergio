// ---------------------------------------------------------------------------
// A channel and a series, made through the gateway (#299, ADR-0083)
// ---------------------------------------------------------------------------
// POST /api/channels and POST /api/channels/:channel/series make a unit with
// a name and a title, once: a name taken is refused, never written over, so a
// person who asks for a new channel never lands on one that is there. (The
// agent's pva_create_channel and pva_create_series ensure a unit instead.)
//
// A style asked for is found before anything is made and applied once the
// unit is there (ADR-0054). When it cannot be applied, what this call wrote
// is taken back, and only that: the style's copy of the template and its
// binding, then the unit's files, each folder only when empty; a folder something else wrote into stays, and the
// refusal says which (`details.left`). A unit made is said on the event
// stream, `workspace` `unit-created`. A channel and a series keep no journal
// (journal/edits.ts), so the making is journaled nowhere.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { MovedMeanwhile, atTheDoors, inOneGo, isRefusal } from "@studio/contracts/src/doors.mjs";
import { takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { join, relative } from "node:path";
import { StyleError, applyStyle, findStyle, folderFiles, type StyleSummary, type StyleTarget } from "@studio/style";
import { STYLE_BINDING, STYLE_DIR } from "@studio/contracts/src/style.mjs";
import type { ChannelCreated, SeriesCreated } from "../contracts/types.js";
import { refuse, refuseCarried } from "../errors/index.js";
import { EventBus, createEvent } from "../events/bus.js";
import { UnitCreationError, createChannel, createSeries, type MadeUnit, type UnitInput } from "../workspace/create-units.js";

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
  if (error instanceof StyleError) return refuseCarried(reply, STYLE_STATUS[error.code] ?? 422, root, error, details);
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

/**
 * Take back what the style's application wrote in the unit this call made,
 * and nothing else: applyStyle copies the template's files into the unit's
 * style/ and writes its binding there (STYLE_BINDING), and says no list of
 * them, so a file is taken back when it is at a template file's place with
 * the template file's bytes, or is the binding. Then the folders under
 * style/, deepest first, each only when empty. A file another writer put
 * there stays, and so does its folder.
 */
async function undoStyle(root: string, dir: string, template: string): Promise<string[]> {
  const styleDir = join(dir, STYLE_DIR);
  if (!existsSync(styleDir)) return [];
  const copies: string[] = [];
  for (const file of [...folderFiles(template).filter((f) => f !== STYLE_BINDING), STYLE_BINDING]) {
    const copy = join(styleDir, file);
    if (!existsSync(copy)) continue;
    if (file !== STYLE_BINDING && !(await readFile(copy)).equals(await readFile(join(template, file)))) continue;
    copies.push(copy);
  }
  const folders: string[] = [];
  const walk = async (at: string): Promise<void> => {
    folders.push(at);
    for (const entry of await readdir(at, { withFileTypes: true })) if (entry.isDirectory()) await walk(join(at, entry.name));
  };
  await walk(styleDir);
  const stayed: string[] = [];
  await inOneGo(root, () => {
    for (const copy of copies) {
      try {
        takeAway(copy);
      } catch (error) {
        if (error instanceof MovedMeanwhile || !isRefusal(error)) throw error; // refused, it stays, and so does its folder
      }
    }
    for (const folder of [...folders].reverse()) {
      try {
        takeFolder(folder, { empty: true });
      } catch (error) {
        if (error instanceof MovedMeanwhile) throw error;
        stayed.push(relative(root, folder));
      }
    }
  });
  return stayed;
}

/** A refusal after the unit was made and taken back, with what stayed of it because something else wrote into it. */
class TakenBack extends Error {
  /** `whole`: the unit, as this refusal names it, when nothing of it could be taken back. */
  constructor(readonly refusal: unknown, readonly left: string[], readonly whole: string | null = null) {
    super("taken back");
  }
}

/** Apply the style to the unit just made; when it cannot be, take back what this call wrote and refuse with the style's error. */
async function styled(root: string, made: MadeUnit, target: StyleTarget, chosen: StyleSummary | null) {
  if (!chosen) return null;
  try {
    const applied = await atTheDoors(root, () => applyStyle(root, target, { style: chosen.id }));
    return { id: applied.template.id, title: applied.template.title, scaffold: applied.scaffold };
  } catch (error) {
    // Looked at again: the unit and its style were made since.
    const styleLeft = await undoStyle(root, made.dir, chosen.path).catch((refused: unknown) => {
      if (!isRefusal(refused)) throw refused;
      return [relative(root, join(made.dir, STYLE_DIR))];
    });
    const left = [...styleLeft, ...(await made.undo())].sort();
    const isWhole = left.length > 0 && made.createdFiles.every((file) => existsSync(join(root, file)));
    throw new TakenBack(error, left, isWhole ? made.slug : null);
  }
}

function refuseMaking(reply: FastifyReply, error: unknown, root: string): FastifyReply {
  if (!(error instanceof TakenBack)) return sendError(reply, error, root);
  if (error.left.length === 0) return sendError(reply, error.refusal, root);
  const refusal = error.refusal as { message?: unknown };
  if (refusal && typeof refusal.message === "string") {
    refusal.message = error.whole !== null ? `${refusal.message}. ${error.whole} is made, without its style: apply one to it` : `${refusal.message}. What this call wrote was taken back, but ${error.left.join(", ")} stayed: something else wrote into it`;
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
      const made = await createChannel(root, body, () => {
        chosen = chosenStyle(root, body.style, body.slug as string, "channel");
      });
      const style = await styled(root, made, { project: made.slug }, chosen);
      const answer: ChannelCreated = { kind: "channel", slug: made.slug, title: made.title, createdFiles: made.createdFiles, style };
      said("channel", made.slug, null);
      return reply.status(201).send(answer);
    } catch (error) {
      return refuseMaking(reply, error, root);
    }
  });

  app.post("/api/channels/:channel/series", {
    schema: {
      description: "Make a series in a channel the listing shows, with a name (`slug`) and a `title`; `description`, `pipeline` (the text of a pipeline.yaml) and `style` optional. Never overwrites: a name taken is 409 name-taken; a channel that is not there, or a film, 404 CHANNEL_NOT_FOUND. Answers 201 SeriesCreated in library-answers.schema.json.",
      tags: ["library"],
    } as any,
  }, async (request, reply) => {
    try {
      const { channel } = request.params as { channel: string };
      const body = (request.body ?? {}) as UnitBody;
      let chosen: StyleSummary | null = null;
      const made = await createSeries(root, channel, body, () => {
        chosen = chosenStyle(root, body.style, channel, "series");
      });
      const style = await styled(root, made, { project: channel, series: made.slug }, chosen);
      const answer: SeriesCreated = { kind: "series", channel, slug: made.slug, title: made.title, createdFiles: made.createdFiles, style };
      said("series", channel, made.slug);
      return reply.status(201).send(answer);
    } catch (error) {
      return refuseMaking(reply, error, root);
    }
  });
}
