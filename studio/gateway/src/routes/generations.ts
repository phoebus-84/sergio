// ---------------------------------------------------------------------------
// How a unit's assets were made, each time (ADR-0105)
// ---------------------------------------------------------------------------
//   GET  {unit}/generations          ?asset=&kind=&limit=&before=
//   POST {unit}/generations/choose   { asset, run, result?, expectedRevision }
//   POST {unit}/generations/undo     { step }
//   POST {unit}/generations/finish   { step }
//   POST {unit}/generations/drop     { step }
//
// `{unit}` is /api/channels/:channel/series/:series/episodes/:episode, an
// episode or a film's unit with `_` for a level itself. A person's runs and
// the agent's, newest first, read from the journal, the records and the kept
// versions (generations/listing.ts): it changes nothing, and either credential
// reads. Answers: generations.schema.json.
//
// Choosing puts a result in place with its record, and undoing puts back every
// file a step changed (ADR-0106): each one step of the history, made whole or
// not at all by the contracts' own functions, which the agent's tool calls too.
// A step a process was stopped in is said by the listing and by the journal
// (generations/unfinished.ts), and finished by the third, or dropped by the
// fourth when it can be finished no more.
// The last three are asked at a series' and a channel's address too, of a step of
// the level's own files: never of an episode's.
// All are a person's here: the agent has its tool.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { GenerationChoice, GenerationChosen, Generations, GenerationsErrorCode, GenerationsQuery, StepDropped, StepFinished, StepToDrop, StepToFinish, StepToUndo, StepUndone } from "@studio/contracts/bindings/ts/generations.ts";
import { makesAsset } from "@studio/agent/mcp/made-assets.mjs";
import { chooseResult, dropStep, finishStep, undoStep, whyNot } from "@studio/contracts/src/generation-results.mjs";
import { GENERATIONS_PAGE_LIMIT, validateGenerations } from "@studio/contracts/src/generations.mjs";
import { SELF, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { isAsset } from "@studio/contracts/src/generation-assets.mjs";
import { takesAlongside, type TakesChosen } from "@studio/episode";
import { isName, unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { refuse as refuseInOneShape } from "../errors/index.js";
import { NoSuchPlace, NoSuchUnit, listGenerations, type ListingOptions } from "../generations/listing.js";
import { historyOf } from "../journal/edits.js";
import { historyFolder } from "../journal/levels.js";
import { JournalUnreadable } from "../journal/reader.js";
import { problems, queryOf } from "./journal.js";

type UnitParams = { channel: string; series: string; episode: string };
type LevelParams = { channel: string; series?: string; episode?: string };

const refuse = (reply: FastifyReply, status: number, error: GenerationsErrorCode, message: string, details?: Record<string, unknown>, options?: { retryable?: boolean }) =>
  refuseInOneShape(reply, status, error, message, details, options);

/** The status and the code of each reason a choice or an undo is refused for (whyNot says it in words). */
const REFUSED: Readonly<Record<Refusal["outcome"], [status: number, code: GenerationsErrorCode, retryable?: true]>> = {
  "no-unit": [404, "UNIT_NOT_FOUND"], "no-result": [404, "RESULT_NOT_FOUND"], "no-step": [404, "STEP_NOT_FOUND"],
  stale: [409, "CONFLICT"], "not-kept": [410, "REVISION_NOT_KEPT"], unknown: [410, "REVISION_NOT_KEPT"], damaged: [409, "REVISION_DAMAGED"],
  unfinished: [409, "STEP_UNFINISHED"], making: [409, "TOOL_RUNNING", true], nothing: [409, "NOTHING_TO_UNDO"], "not-undoable": [409, "NOT_UNDOABLE"], busy: [409, "FILE_BUSY", true],
  record: [403, "ENGINE_RECORD"], outside: [403, "FORBIDDEN"], "not-a-file": [409, "CONFLICT"], overlap: [409, "CONFLICT"],
};
type Refusal = Parameters<typeof whyNot>[0];

function refused(reply: FastifyReply, why: Refusal): FastifyReply {
  const [status, code, retryable] = REFUSED[why.outcome];
  return refuse(reply, status, code, whyNot(why), {
    ...("path" in why && why.path !== undefined ? { path: why.path } : {}), ...("run" in why ? { run: why.run } : {}),
    ...(why.outcome === "stale" ? { currentRevision: why.stale.currentRevision, changedBy: why.by, ...("takes" in why && why.takes ? { takes: why.takes } : {}) } : {}), ...(why.outcome === "unfinished" ? { step: why.step, ...("waiting" in why && why.waiting ? { waiting: why.waiting } : {}) } : {}), ...("droppedAt" in why ? { droppedAt: why.droppedAt } : {}),
  }, retryable ? { retryable } : undefined);
}

export function registerGenerationRoutes(app: FastifyInstance, options: ListingOptions): void {
  const { root } = options;
  const noUnit = (ref: UnitRef, reply: FastifyReply) => refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
  /** The unit the route names, or null with the refusal sent. */
  const unitOf = ({ channel, series, episode }: UnitParams, reply: FastifyReply): UnitRef | null => {
    const ref = { channel, series, episode };
    if (![channel, series, episode].every(isName)) refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    else if (!unitFolder(root, ref)) noUnit(ref, reply);
    else return ref;
    return null;
  };

  app.get<{ Params: UnitParams; Querystring: Record<string, unknown> }>("/api/channels/:channel/series/:series/episodes/:episode/generations", {
    schema: {
      description:
        "How the unit's assets were made, each time, newest first, a person's runs and the agent's alike: the prompt and its version, the parameters, what was put aside " +
        "and settled, and each result with where its bytes are now. `asset` (`assets/images/s1`) or `kind` keep only theirs; `limit` (1 to 100, 20 by default); `before` what `earlier` named. " +
        "Generations in generations.schema.json.",
      tags: ["tools"],
    } as never,
  }, async (request, reply) => {
    const ref = unitOf(request.params, reply);
    if (!ref) return reply;
    const query = queryOf(request.query ?? {});
    const found = validateGenerations("GenerationsQuery", query);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "The query is not one this route takes.", problems(found));
    if (query.asset !== undefined && !isAsset(query.asset)) return refuse(reply, 400, "BAD_REQUEST", "An asset is named by its path in the unit, with no extension: assets/images/s1.");
    const { asset, kind, limit = GENERATIONS_PAGE_LIMIT.default, before } = query as GenerationsQuery;
    try {
      return await listGenerations(options, ref, { asset, kind, limit, before }) satisfies Generations;
    } catch (error) {
      if (error instanceof NoSuchPlace) return refuse(reply, 400, "BAD_REQUEST", `The journal of ${unitKeyOf(ref)} does not hold ${before}.`);
      if (error instanceof NoSuchUnit) return noUnit(ref, reply);
      if (error instanceof JournalUnreadable) return refuse(reply, 500, "JOURNAL_UNREADABLE", `The journal of ${unitKeyOf(ref)} cannot be read: ${error.reason}.`);
      throw error;
    }
  });

  /** The series or the channel itself that an address with no episode names, or null with the refusal sent: a film has its unit's. */
  const levelOf = ({ channel, series }: LevelParams, reply: FastifyReply): UnitRef | null => {
    const ref = { channel, series: series ?? SELF, episode: SELF };
    if (series !== undefined) seriesPath(root, channel, series); // `_` is the name of no series, and stands for no channel
    if (projectKind(root, channel) !== "film" && historyFolder(root, ref)) return ref;
    noUnit(ref, reply);
    return null;
  };

  /** A person's change of the unit, asked with a body held to `definition`; null with the refusal sent. */
  const asked = <T>(request: FastifyRequest<{ Params: LevelParams }>, reply: FastifyReply, definition: "GenerationChoice" | "StepToUndo" | "StepToFinish" | "StepToDrop", takes: string) => {
    if (request.principal !== "operator") {
      refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator does this here: send the operator key, not the gateway's token. The agent chooses a result by its tool.");
      return null;
    }
    const ref = request.params.episode === undefined ? levelOf(request.params, reply) : unitOf(request.params as UnitParams, reply);
    if (!ref) return null;
    const found = validateGenerations(definition, request.body ?? null);
    if (found.length > 0) {
      refuse(reply, 400, "BAD_REQUEST", `This route takes ${takes}.`, problems(found));
      return null;
    }
    const dir = historyFolder(root, ref)!;
    return { ref, dir, body: request.body as T, history: { ...historyOf(root, dir, ref, request), unit: ref } };
  };
  const CHANNEL = "/api/channels/:channel";
  const SERIES = `${CHANNEL}/series/:series`;
  const UNIT = `${SERIES}/episodes/:episode`;

  app.post<{ Params: UnitParams }>(`${UNIT}/generations/choose`, {
    schema: {
      description:
        "Put a result of a run in place as its asset's, with its record, operator only: { asset, run, result?, expectedRevision } (GenerationChoice in generations.schema.json), the revision being the asset's as the listing says it, null for none. " +
        "One step of the history, made whole or not at all: GenerationChosen. 409 CONFLICT when the file moved on; 409 TOOL_RUNNING while a run makes the asset; 410 REVISION_NOT_KEPT when its space was freed.",
      tags: ["tools"],
    } as never,
  }, async (request, reply) => {
    const call = asked<GenerationChoice>(request, reply, "GenerationChoice", "{ asset, run, result?, expectedRevision }: a result the listing says, and what the asset's file held when it was read, null for none");
    if (!call) return reply;
    const { asset, run, result = 1, expectedRevision } = call.body;
    if (!isAsset(asset)) return refuse(reply, 400, "BAD_REQUEST", "An asset is named by its path in the unit, with no extension: assets/images/s1.");
    const chosen = await chooseResult<TakesChosen>(call.history, {
      asset, run, result, expected: expectedRevision, makes: (started) => makesAsset(started, asset), alongside: takesAlongside,
    });
    if (chosen.outcome === "in-place") return { asset, run, result, step: null, files: [], takes: [], takesLeft: null } satisfies GenerationChosen;
    if (chosen.outcome !== "chosen") return refused(reply, chosen);
    return { asset, run, result, step: chosen.step, files: chosen.files, takes: chosen.said?.takes ?? [], takesLeft: chosen.said?.left ?? null } satisfies GenerationChosen;
  });

  for (const address of [UNIT, SERIES, CHANNEL]) app.post<{ Params: LevelParams }>(`${address}/generations/undo`, {
    schema: {
      description:
        "Put back every file a step changed, together or not at all, operator only: { step } (StepToUndo in generations.schema.json), a run's id, the `step` of a choice, or that of an undo, which makes the first again. " +
        "StepUndone, whose `step` is this undo's. 409 CONFLICT when a file is not as the step left it: nothing is then changed.",
      tags: ["tools"],
    } as never,
  }, async (request, reply) => {
    const call = asked<StepToUndo>(request, reply, "StepToUndo", "{ step }: a run's id, or the step a choice or an undo answered with");
    if (!call) return reply;
    const undone = await undoStep(call.history, call.body.step);
    if (undone.outcome !== "undone") return refused(reply, undone);
    return { undone: call.body.step, step: undone.step, files: undone.files } satisfies StepUndone;
  });

  for (const address of [UNIT, SERIES, CHANNEL]) app.post<{ Params: LevelParams }>(`${address}/generations/finish`, {
    schema: {
      description:
        "Finish a step a process was stopped in before it was made whole, operator only: { step } (StepToFinish in generations.schema.json), as `unfinished` of the listing and of the journal names it. " +
        "The files it owes are put as it was to put them, and the journal says it under its own id: StepFinished. 409 CONFLICT when something else changed one of its files since.",
      tags: ["tools"],
    } as never,
  }, async (request, reply) => {
    const call = asked<StepToFinish>(request, reply, "StepToFinish", "{ step }: a step that `unfinished` names");
    if (!call) return reply;
    const finished = await finishStep(call.history, call.body.step);
    if (finished.outcome !== "finished") return refused(reply, finished);
    return { step: finished.step, files: finished.files } satisfies StepFinished;
  });

  for (const address of [UNIT, SERIES, CHANNEL]) app.post<{ Params: LevelParams }>(`${address}/generations/drop`, {
    schema: {
      description:
        "Drop a step a process was stopped in and that can be finished no more, operator only: { step } (StepToDrop in generations.schema.json), as `drop` of `unfinished` says it. " +
        "No file is changed, and the journal says what the step had made: StepDropped. 409 STEP_UNFINISHED when it can be finished.",
      tags: ["tools"],
    } as never,
  }, async (request, reply) => {
    const call = asked<StepToDrop>(request, reply, "StepToDrop", "{ step }: a step that `unfinished` names, with what drops it");
    if (!call) return reply;
    const dropped = await dropStep(call.history, call.body.step);
    if (dropped.outcome !== "dropped") return refused(reply, dropped);
    return { step: dropped.step, files: dropped.files } satisfies StepDropped;
  });
}
