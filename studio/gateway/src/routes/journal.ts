// ---------------------------------------------------------------------------
// A unit's journal, read a page at a time (#228)
// ---------------------------------------------------------------------------
//   GET …/episodes/:episode/journal   ?limit=&before=&type=
//
// The unit's route used to take `type` and `limit` only, keep the last
// `limit` lines of the whole file read and parsed at every request
// (`limit=0` was all of it), and answer `200 {events: []}` for a journal it
// could not read and for a line it could not parse.
//
// It now pages by event id, as a unit's session with the agent does
// (agent-session.ts): a page holds at most `limit` events (1 to 200, 50 when
// the query says none), in the order of the journal's lines, oldest first,
// and `earlier` names its oldest when there are older ones, to ask `before`
// with. A journal is read through JournalReader, which indexes each once and
// reads a page's lines alone. A unit not in the library is 404; a journal
// that cannot be read is an error; the lines that are no event this version
// reads are counted (`malformed`). Answers: journal-answers.schema.json.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { JOURNAL_PAGE_LIMIT, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import type {
  JournalErrorCode, JournalQuery, UnitJournal,
} from "@studio/contracts/bindings/ts/journal-answers.ts";
import { isName, unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { JournalReader, JournalUnreadable, type JournalIndex } from "../journal/reader.js";

export interface JournalRouteOptions {
  /** The library the gateway serves. */
  root: string;
  /** The journals' reader; one of its own by default. */
  reader?: JournalReader;
}

type UnitParams = { channel: string; series: string; episode: string };

function refuse(reply: FastifyReply, status: number, error: JournalErrorCode, message: string, details?: Record<string, unknown>) {
  return reply.status(status).send({ error, message, correlationId: randomUUID(), ...(details ? { details } : {}) });
}

/** The query as the schema reads it: `limit` a number when it is written as one. */
function queryOf(raw: Record<string, unknown>): Record<string, unknown> {
  const query: Record<string, unknown> = { ...raw };
  if (typeof query.limit === "string" && /^-?[0-9]+$/.test(query.limit)) query.limit = Number(query.limit);
  return query;
}

const problems = (found: Array<{ path: string; message: string }>) =>
  ({ problems: found.map(({ path, message }) => ({ path, message })) });

export function registerJournalRoutes(app: FastifyInstance, options: JournalRouteOptions): void {
  const { root } = options;
  const reader = options.reader ?? new JournalReader();

  const journalOf = (ref: UnitRef) => join(unitFolder(root, ref) ?? "", JOURNAL_RELATIVE_PATH);

  // ── A unit's journal ────────────────────────────────────────────────────
  app.get<{ Params: UnitParams; Querystring: Record<string, unknown> }>("/api/channels/:channel/series/:series/episodes/:episode/journal", {
    schema: {
      description:
        "A page of a unit's journal, oldest first in the order of its lines: the last `limit` events (1 to 200, 50 by default), " +
        "or those just before the event `before`; `earlier` names the page before. UnitJournal in journal-answers.schema.json.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    const ref = { channel: request.params.channel, series: request.params.series, episode: request.params.episode };
    if (![ref.channel, ref.series, ref.episode].every(isName)) {
      return refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
    }
    if (!unitFolder(root, ref)) return refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);
    const query = queryOf(request.query ?? {});
    const found = validateJournalAnswer("JournalQuery", query);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "The query is not one this route takes.", problems(found));
    const { limit = JOURNAL_PAGE_LIMIT.default, before, type } = query as JournalQuery;

    let index: JournalIndex | null;
    try {
      index = await reader.current(journalOf(ref));
    } catch (error) {
      if (!(error instanceof JournalUnreadable)) throw error;
      return refuse(reply, 500, "JOURNAL_UNREADABLE", `The journal of ${unitKeyOf(ref)} cannot be read: ${error.reason}.`);
    }
    const answer: UnitJournal = { unit: unitKeyOf(ref), events: [], earlier: null, malformed: index?.malformed ?? 0 };
    if (!index) {
      if (before) return refuse(reply, 400, "BAD_REQUEST", `The journal of ${unitKeyOf(ref)} does not hold ${before}: it has no event.`);
      return answer;
    }
    let end = index.count;
    if (before) {
      end = index.placeOf(before);
      if (end < 0) return refuse(reply, 400, "BAD_REQUEST", `The journal of ${unitKeyOf(ref)} does not hold ${before}.`);
    }
    const places: number[] = [];
    let at = end - 1;
    for (; at >= 0 && places.length < limit; at -= 1) {
      if (!type || index.kindAt(at) === type) places.push(at);
    }
    places.reverse();
    let older = false;
    for (; at >= 0 && !older; at -= 1) older = !type || index.kindAt(at) === type;
    try {
      answer.events = await reader.events(index, places);
    } catch (error) {
      if (!(error instanceof JournalUnreadable)) throw error;
      return refuse(reply, 500, "JOURNAL_UNREADABLE", `The journal of ${unitKeyOf(ref)} cannot be read: ${error.reason}.`);
    }
    answer.earlier = older && answer.events.length > 0 ? answer.events[0]!.id : null;
    return answer;
  });
}
