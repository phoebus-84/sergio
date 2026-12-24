// ---------------------------------------------------------------------------
// How a unit's assets were made, each time (ADR-0105)
// ---------------------------------------------------------------------------
//   GET {unit}/generations   ?asset=&kind=&limit=&before=
//
// `{unit}` is /api/channels/:channel/series/:series/episodes/:episode, an
// episode or a film's unit with `_` for a level itself. A person's runs and
// the agent's, newest first, read from the journal, the records and the kept
// versions (generations/listing.ts): it changes nothing, and either credential
// reads. Answers: generations.schema.json.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import type { Generations, GenerationsErrorCode, GenerationsQuery } from "@studio/contracts/bindings/ts/generations.ts";
import { GENERATIONS_PAGE_LIMIT, validateGenerations } from "@studio/contracts/src/generations.mjs";
import { isAsset } from "@studio/contracts/src/generation-assets.mjs";
import { isName, unitFolder, unitKeyOf } from "../agent/session-record.js";
import { refuse as refuseInOneShape } from "../errors/index.js";
import { NoSuchPlace, listGenerations, type ListingOptions } from "../generations/listing.js";
import { JournalUnreadable } from "../journal/reader.js";
import { problems, queryOf } from "./journal.js";

type UnitParams = { channel: string; series: string; episode: string };

const refuse = (reply: FastifyReply, status: number, error: GenerationsErrorCode, message: string, details?: Record<string, unknown>) =>
  refuseInOneShape(reply, status, error, message, details);

export function registerGenerationRoutes(app: FastifyInstance, options: ListingOptions): void {
  app.get<{ Params: UnitParams; Querystring: Record<string, unknown> }>("/api/channels/:channel/series/:series/episodes/:episode/generations", {
    schema: {
      description:
        "How the unit's assets were made, each time, newest first, a person's runs and the agent's alike: the prompt and its version, the parameters, what was put aside " +
        "and settled, and each result with where its bytes are now. `asset` (`assets/images/s1`) or `kind` keep only theirs; `limit` (1 to 100, 20 by default); `before` what `earlier` named. " +
        "Generations in generations.schema.json.",
      tags: ["tools"],
    } as never,
  }, async (request, reply) => {
    const { channel, series, episode } = request.params;
    const ref = { channel, series, episode };
    if (![channel, series, episode].every(isName)) return refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    if (!unitFolder(options.root, ref)) return refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
    const query = queryOf(request.query ?? {});
    const found = validateGenerations("GenerationsQuery", query);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "The query is not one this route takes.", problems(found));
    if (query.asset !== undefined && !isAsset(query.asset)) return refuse(reply, 400, "BAD_REQUEST", "An asset is named by its path in the unit, with no extension: assets/images/s1.");
    const { asset, kind, limit = GENERATIONS_PAGE_LIMIT.default, before } = query as GenerationsQuery;
    try {
      return await listGenerations(options, ref, { asset, kind, limit, before }) satisfies Generations;
    } catch (error) {
      if (error instanceof NoSuchPlace) return refuse(reply, 400, "BAD_REQUEST", `The journal of ${unitKeyOf(ref)} does not hold ${before}.`);
      if (error instanceof JournalUnreadable) return refuse(reply, 500, "JOURNAL_UNREADABLE", `The journal of ${unitKeyOf(ref)} cannot be read: ${error.reason}.`);
      throw error;
    }
  });
}
