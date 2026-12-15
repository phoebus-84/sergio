// ---------------------------------------------------------------------------
// A unit's journal and a film's, read a page at a time (#228, #189)
// ---------------------------------------------------------------------------
//   GET …/episodes/:episode/journal   ?limit=&before=&type=
//   GET /api/films/:film/journal      ?limit=&before=
//
// The unit's route used to take `type` and `limit` only, keep the last
// `limit` lines of the whole file read and parsed at every request
// (`limit=0` was all of it), and answer `200 {events: []}` for a journal it
// could not read and for a line it could not parse. A film's history was a
// request per unit, each read whole.
//
// Both now page by event id, as a unit's session with the agent does
// (agent-session.ts): a page holds at most `limit` events (1 to 200, 50 when
// the query says none) and `earlier` names its oldest when there are older
// ones, to ask `before` with. A unit's page is in the order of its journal's
// lines, oldest first; a film's is every event of the film, its scenes and
// its shots, newest first by id, each with its unit and, where the engine
// keeps what was there, what a client asks to put it back (`undo`). A
// journal is read through JournalReader, which indexes each once and reads a
// page's lines alone. A unit not in the library is 404; a journal that cannot
// be read is an error for the unit's route and is named with why in the
// film's (`unread`); the lines that are no event this version reads are
// counted (`malformed`). Answers: journal-answers.schema.json.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { JOURNAL_PAGE_LIMIT, validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { unitLevel } from "@studio/contracts/src/layout.mjs";
import type {
  FilmJournal, FilmJournalEntry, FilmJournalQuery, JournalErrorCode, JournalQuery, Undo, UnitJournal,
} from "@studio/contracts/bindings/ts/journal-answers.ts";
import type { UnitLevel } from "@studio/contracts/bindings/ts/agent-session.ts";
import { FilmError, existingUnitDir, filmUnit, listScenes, listShots, sceneUnit, shotUnit, unitOf } from "@studio/film";
import { isName, unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { JournalReader, JournalUnreadable, type JournalEvent, type JournalIndex } from "../journal/reader.js";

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

const segment = encodeURIComponent;

/** The unit's own routes, as `/api/channels/…/episodes/…`. */
const unitRoute = (ref: UnitRef) =>
  `/api/channels/${segment(ref.channel)}/series/${segment(ref.series)}/episodes/${segment(ref.episode)}`;

/**
 * What a client asks to put back what an event changed, where the engine
 * keeps what was there (#189): a file's earlier content kept by the gateway
 * (`file-changed` with `previous`), restored over the file as the event
 * left it; the take a stage stood on before (`take-selected` with
 * `previous`), selected while the event's take is still the one. Nothing
 * for a cut, whose earlier state is overwritten, nor for anything else.
 */
export function undoOf(ref: UnitRef, event: JournalEvent): Undo | null {
  const data = event.data as Record<string, unknown>;
  if (event.type === "file-changed") {
    if (typeof data.previous !== "string" || typeof data.path !== "string") return null;
    if (!["written", "restored", "deleted"].includes(String(data.change))) return null;
    return {
      kind: "restore",
      method: "POST",
      path: `${unitRoute(ref)}/revisions/restore`,
      body: {
        path: data.path,
        id: data.previous,
        ...(typeof data.revision === "string" ? { expectedRevision: data.revision } : {}),
      },
    };
  }
  if (event.type === "take-selected") {
    // As the runtime writes it (buildTakeSelection, takes.mjs): the attempt
    // selected is the binding's, signed with it; `previous` the one before.
    const { stageId, previous } = data;
    const binding = data.binding as Record<string, unknown> | undefined;
    const attemptNumber = binding && typeof binding === "object" ? binding.attemptNumber : undefined;
    if (typeof stageId !== "string" || stageId.length === 0) return null;
    if (!Number.isSafeInteger(previous) || (previous as number) < 1) return null;
    if (!Number.isSafeInteger(attemptNumber) || (attemptNumber as number) < 1 || attemptNumber === previous) return null;
    return {
      kind: "select",
      method: "POST",
      path: `${unitRoute(ref)}/stages/${segment(stageId)}/select`,
      body: { attempt: previous as number, expected: attemptNumber as number },
    };
  }
  return null;
}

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

  // ── A film's journal ────────────────────────────────────────────────────
  app.get<{ Params: { film: string }; Querystring: Record<string, unknown> }>("/api/films/:film/journal", {
    schema: {
      description:
        "The journals of a film, its scenes and its shots as one list, newest first by event id, each event with its unit and what " +
        "puts it back where the engine can: `limit` (1 to 200, 50 by default), `before` an event id, `earlier` the page before; " +
        "the units whose journal cannot be read in `unread`. FilmJournal in journal-answers.schema.json.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    const { film } = request.params;
    let units: UnitRef[];
    try {
      unitOf(film);
      existingUnitDir(root, filmUnit(film));
      units = [filmUnit(film)];
      for (const { scene } of listScenes(root, film).scenes) {
        units.push(sceneUnit(film, scene));
        for (const shot of listShots(root, film, scene).order) units.push(shotUnit(film, scene, shot));
      }
    } catch (error) {
      if (!(error instanceof FilmError)) throw error;
      return error.code === "bad-slug"
        ? refuse(reply, 400, "BAD_REQUEST", error.message)
        : refuse(reply, 404, "UNIT_NOT_FOUND", `There is no film ${film} in the library.`);
    }
    const query = queryOf(request.query ?? {});
    const found = validateJournalAnswer("FilmJournalQuery", query);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "The query is not one this route takes.", problems(found));
    const { limit = JOURNAL_PAGE_LIMIT.default, before } = query as FilmJournalQuery;

    const answer: FilmJournal = { film, entries: [], earlier: null, unread: [], malformed: [] };
    // Each unit's events below `before`, at most `limit` of them, its highest ids first.
    const read: { ref: UnitRef; index: JournalIndex; below: number }[] = [];
    for (const ref of units) {
      // A shot listed in its scene's manifest whose folder is not there has no journal to read.
      if (!unitFolder(root, ref)) continue;
      try {
        const index = await reader.current(journalOf(ref));
        if (!index) continue;
        if (index.malformed > 0) answer.malformed.push({ unit: unitKeyOf(ref), lines: index.malformed });
        read.push({ ref, index, below: before ? index.below(before) : index.count });
      } catch (error) {
        if (!(error instanceof JournalUnreadable)) throw error;
        answer.unread.push({ unit: unitKeyOf(ref), reason: error.reason });
      }
    }
    // The page: the highest ids below `before` across the units, merged one
    // event at a time from each unit's own order, so a page costs its length
    // and the number of units, not every unit's `limit` events sorted.
    const heads: { unit: number; rank: number; id: string }[] = [];
    const higher = (a: { id: string }, b: { id: string }) => a.id > b.id;
    const push = (head: { unit: number; rank: number; id: string }) => {
      heads.push(head);
      for (let at = heads.length - 1; at > 0;) {
        const up = (at - 1) >> 1;
        if (!higher(heads[at]!, heads[up]!)) break;
        [heads[at], heads[up]] = [heads[up]!, heads[at]!];
        at = up;
      }
    };
    const pop = () => {
      const top = heads[0]!;
      const last = heads.pop()!;
      if (heads.length > 0) {
        heads[0] = last;
        for (let at = 0; ;) {
          const left = 2 * at + 1;
          const right = left + 1;
          let best = at;
          if (left < heads.length && higher(heads[left]!, heads[best]!)) best = left;
          if (right < heads.length && higher(heads[right]!, heads[best]!)) best = right;
          if (best === at) break;
          [heads[at], heads[best]] = [heads[best]!, heads[at]!];
          at = best;
        }
      }
      return top;
    };
    const headOf = (unit: number, rank: number) => {
      if (rank >= 0) push({ unit, rank, id: read[unit]!.index.idAt(read[unit]!.index.byRank(rank)) });
    };
    for (const [unit, { below }] of read.entries()) headOf(unit, below - 1);
    const page: { unit: number; place: number; id: string }[] = [];
    while (page.length < limit && heads.length > 0) {
      const { unit, rank, id } = pop();
      page.push({ unit, place: read[unit]!.index.byRank(rank), id });
      headOf(unit, rank - 1);
    }
    const remaining = read.reduce((sum, { below }) => sum + below, 0);

    // Read each unit's lines of the page together.
    const events = new Map<string, JournalEvent>();
    for (const [unit, { ref, index }] of read.entries()) {
      const mine = page.filter((c) => c.unit === unit);
      if (mine.length === 0) continue;
      try {
        for (const event of await reader.events(index, mine.map((c) => c.place))) events.set(event.id, event);
      } catch (error) {
        if (!(error instanceof JournalUnreadable)) throw error;
        answer.unread.push({ unit: unitKeyOf(ref), reason: error.reason });
      }
    }
    for (const { unit, id } of page) {
      const event = events.get(id);
      if (!event) continue;
      const ref = read[unit]!.ref;
      const entry: FilmJournalEntry = { unit: unitKeyOf(ref), level: unitLevel(root, ref) as UnitLevel, event, undo: undoOf(ref, event) };
      answer.entries.push(entry);
    }
    answer.earlier = remaining > page.length && answer.entries.length > 0 ? answer.entries.at(-1)!.event.id : null;
    return answer;
  });
}
