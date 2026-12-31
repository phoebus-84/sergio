// ---------------------------------------------------------------------------
// A series and its episodes, from the application (ADR-0098)
// ---------------------------------------------------------------------------
//   POST …/series/:series/episodes                       an episode, made once
//   GET  …/series/:series/episodes/:episode/manifest     its own record
//   PUT  …/series/:series/episodes/:episode/manifest     changed part by part
//   GET  …/series/:series/manifest                       the series' own record
//   PUT  …/series/:series/manifest                       how it is meant to be made
//   GET  …/series/:series/waiting                        what waits for a person
//   GET  …/series/:series/journal                        what happened, in the
//                                                        series itself too
//   GET  /api/channels/:channel/journal                  the same of a channel
//
// Only a channel's series and its episodes: a film's scenes and shots, which
// the unit routes spell the same way, have the film's own routes and are
// refused here. A channel has no such record of how it is made: its own
// …/manifest says so (`bad-unit`). Bodies, queries, answers and refusals are
// series-answers.schema.json's.
// ---------------------------------------------------------------------------

import { relative } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  EpisodeManifestError, SeriesManifestError, changeEpisodeManifest, changeSeriesManifest, readEpisodeManifest, readSeriesManifest,
} from "@studio/episode";
import { syncStylePin } from "@studio/style";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { DoorRefused } from "@studio/contracts/src/doors.mjs";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { SELF, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { JOURNAL_PAGE_LIMIT } from "@studio/contracts/src/journal-answers.mjs";
import { FewProblems, inWords } from "@studio/contracts/src/problems-said.mjs";
import { validateSeriesAnswer, type SeriesDefinition } from "@studio/contracts/src/series-answers.mjs";
import type {
  ChannelJournal, ChannelJournalQuery, EpisodeCreated, EpisodeManifestAnswer, EpisodeManifestChange, SeriesJournal, SeriesJournalQuery, SeriesManifestAnswer, SeriesManifestChange, SeriesWaiting, SeriesWaitingQuery,
} from "@studio/contracts/bindings/ts/series-answers.ts";
import type { StyleNotApplied } from "../contracts/types.js";
import { ErrorCode, refuse, refuseCarried, withoutLibraryPlace } from "../errors/index.js";
import { EventBus, createEvent } from "../events/bus.js";
import { unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { historyOf, journalEdit, originOf, stepOf } from "../journal/edits.js";
import { JournalReader } from "../journal/reader.js";
import { makeExecutionService } from "../runtime/service.js";
import { seriesWaiting } from "../runtime/series-waiting.js";
import { createEpisode, type EpisodeInput } from "../workspace/create-episode.js";
import { notMade, onceMade, unitStarts } from "../requests/making.js";
import { MadeUnfinished, MakingNotKnown, UnitCreationError, inLog, refuseAnothers, wayOut } from "../workspace/create-units.js";
import { TakenBack, isWhole, madeUnpinned } from "../workspace/made-style.js";
import { FileSystemWorkspaceService, missingIn } from "../workspace/filesystem-service.js";
import { listedEpisodes } from "../workspace/listed.js";
import { mergedJournal, problems, queryOf } from "./journal.js";
import { refuseChange } from "./workspace-files.js";

export interface SeriesRouteOptions {
  /** The library the gateway serves. */
  root: string;
  /** What a person's decision is verified with: see makeExecutionService. */
  operatorKey: string | null;
  bus?: EventBus;
  /** The journals' reader; one of its own by default. */
  reader?: JournalReader;
}

const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
type SeriesParams = { channel: string; series: string };
type EpisodeParams = SeriesParams & { episode: string };

const STATUS_OF: Record<string, number> = { "bad-slug": 400, "bad-input": 400, "name-taken": 409, "outside-library": 403, "write-failed": 500 };
const NOT_THERE: Record<string, string> = { "no-channel": ErrorCode.CHANNEL_NOT_FOUND, "no-series": ErrorCode.SERIES_NOT_FOUND };

/** What is wrong with a body, the first few and how many more. */
function fewOf(found: Array<{ path: string; message: string }>): FewProblems<{ path: string; message: string }> {
  const few = new FewProblems<{ path: string; message: string }>();
  for (const { path, message } of found) few.push({ path, message });
  return few;
}

function sendError(reply: FastifyReply, error: unknown, root: string): FastifyReply {
  if (error instanceof UnitCreationError) {
    const missing = NOT_THERE[error.code];
    if (missing) return refuse(reply, 404, missing, error.message, error.details);
    return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error, error.details);
  }
  if (error instanceof TakenBack && error.refusal instanceof DoorRefused) {
    const { refusal, left, stays } = error;
    return refuse(reply, 403, refusal.code, `${withoutLibraryPlace(refusal.message, root)}${stays}`, { ...refusal.details, ...(left.length > 0 ? { left } : {}) });
  }
  if (error instanceof MadeUnfinished || error instanceof MakingNotKnown) return refuseCarried(reply, 500, root, error, error.details);
  if (error instanceof SeriesManifestError && error.refusal) return refuseChange(reply, error.refusal);
  if (error instanceof EpisodeManifestError || error instanceof SeriesManifestError) return refuseCarried(reply, error.code === "revision-conflict" ? 409 : 422, root, error, error.details);
  throw error;
}

export function registerSeriesRoutes(app: FastifyInstance, options: SeriesRouteOptions): void {
  const { root, operatorKey, bus } = options;
  const reader = options.reader ?? new JournalReader();
  const listing = new FileSystemWorkspaceService([root]);

  // ── An episode, made ────────────────────────────────────────────────────

  app.post<{ Params: SeriesParams }>(`${SERIES}/episodes`, {
    schema: {
      description: "Make an episode of a series with a `title`; `slug` (made from the title when left out), `description`, `request` (the words it is asked for with), `pipeline` (the text of its own pipeline.yaml) and `approach` (its own parts of how it is made; the rest is its series', ADR-0082) optional. Never overwrites: a name taken is 409 name-taken; a series that is not there, or a film, 404. EpisodeCreation and 201 EpisodeCreated in series-answers.schema.json.",
      tags: ["library"],
    } as never,
  }, async (request, reply) => {
    const { channel, series } = request.params;
    const body = request.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) return refuse(reply, 400, "bad-input", "an episode is made with a body that has a title", { field: "title" });
    try {
      const made = await createEpisode(root, channel, series, body as EpisodeInput, unitStarts(request));
      const ref: UnitRef = { channel, series, episode: made.slug };
      const placed = { kind: "episode" as const, unit: unitKeyOf(ref), dir: made.dir, folder: made.folder };
      const answered = await onceMade({ root, ...placed, createdFiles: made.createdFiles }, async () => {
        // An episode made under a style reads it from the start, as the agent's does (ADR-0054).
        let unnoted: { styleNotApplied?: StyleNotApplied } = {};
        try {
          await syncStylePin(root, ref, undefined, { first: () => refuseAnothers(root, placed, undefined) });
        } catch (error) {
          // A library that is busy leaves it made. A style that does not hold, or a place that is not the asker's, does not.
          const left = error instanceof FilesBusyError ? [] : await made.undo();
          refuseAnothers(root, placed, error);
          const whole = isWhole(root, made.createdFiles);
          if (whole === null) throw new MakingNotKnown("episode", unitKeyOf(ref), error);
          if (!whole) {
            const kept = left.length > 0 ? { left } : {};
            const stays = left.includes(relative(root, made.dir)) ? wayOut(root, "episode", made.dir) : "";
            if (error instanceof DoorRefused) throw new TakenBack(error, left, stays);
            request.log.error({ unit: unitKeyOf(ref), ...inLog(error) }, "the style pin of a new episode could not be written");
            throw new UnitCreationError(
              `the style of its series could not be pinned for ${unitKeyOf(ref)}: ${left.length > 0 ? `what this call wrote was taken back, but ${left.join(", ")} stayed${stays}` : "nothing of it was kept"}`,
              "write-failed", { unit: unitKeyOf(ref), ...kept }, stays !== "",
            );
          }
          unnoted = { styleNotApplied: madeUnpinned(error, root, unitKeyOf(ref), request.log) };
        }
        refuseAnothers(root, placed, undefined);
        await journalEdit(root, ref, { type: "unit-created", data: { kind: "episode", title: made.title, origin: originOf(request) } }, request.log, stepOf(request));
        const answer: EpisodeCreated = {
          kind: "episode", channel, series, episode: await listing.episodeSummary(root, channel, series, made.slug), createdFiles: made.createdFiles, ...unnoted,
        };
        bus?.publish(createEvent("workspace", "unit-created", { kind: "episode", channel, series, episode: made.slug, unit: unitKeyOf(ref) }));
        return answer;
      });
      return reply.status(201).send(answered);
    } catch (error) {
      notMade(request, error);
      return sendError(reply, error, root);
    }
  });

  // ── An episode's own record ─────────────────────────────────────────────

  /**
   * Whether what the route names is there, and a channel's: refused as the
   * listing refuses what is not, and so is a film. A series or an episode its
   * owner keeps elsewhere, through a link, is one (ADR-0097).
   */
  const isThere = async (ref: { channel: string; series?: string; episode?: string }, reply: FastifyReply): Promise<boolean> => {
    if (projectKind(root, ref.channel) === "film") {
      refuse(reply, 404, ErrorCode.CHANNEL_NOT_FOUND, `${ref.channel} is a film, not a channel: it has scenes and shots, by the film's routes`, { level: "channel", unit: ref.channel });
      return false;
    }
    const missing = await missingIn([root], ref);
    if (missing) refuse(reply, missing.statusCode, missing.code, missing.message, missing.details);
    return missing === null;
  };

  app.get<{ Params: EpisodeParams }>(`${SERIES}/episodes/:episode/manifest`, {
    schema: {
      description: "An episode's own record, whole: what it is called and what it is about, from episode.json, with its episode.yaml, how it is meant to be made (`approach`: its own part, else its series', each with where it comes from), what is wrong with either (a missing one is said, not refused) and the state they are in (`hash`). EpisodeManifestAnswer in series-answers.schema.json. A film's unit has its manifest at /api/films/….",
      tags: ["library"],
    } as never,
  }, async (request, reply) => {
    try {
      const ref: UnitRef = { ...request.params };
      if (!(await isThere(ref, reply))) return reply;
      return (await readEpisodeManifest(root, ref)) satisfies EpisodeManifestAnswer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.put<{ Params: EpisodeParams }>(`${SERIES}/episodes/:episode/manifest`, {
    schema: {
      description: "Change what an episode is called or what it is about, part by part and in every file that says so, or how it is meant to be made: EpisodeManifestChange in series-answers.schema.json, { set: { title?, description?, approach?, places? }, expectedHash? }. `approach` is merged part by part, and inside its picture and sound field by field, as a film's scene's is: null takes a part back, and it is its series' again. `places` are those the episode uses, all of them, by the ids its series sees them by; null for none. With expectedHash, only when the record is still in the state read, else 409 revision-conflict and nothing written. Journaled as manifest-changed; as a film's manifest, its earlier content is not kept.",
      tags: ["library"],
    } as never,
  }, async (request, reply) => {
    try {
      const ref: UnitRef = { ...request.params };
      if (!(await isThere(ref, reply))) return reply;
      const body = request.body ?? {};
      const found = validateSeriesAnswer("EpisodeManifestChange", body);
      if (found.length > 0) {
        const few = fewOf(found);
        return refuse(reply, 400, "bad-input", `the change's body is not one it takes: ${inWords(few.problems, few.left)}`, { problems: few.problems, ...(few.left > 0 ? { problemsLeft: few.left } : {}) });
      }
      const { set = {}, expectedHash } = body as EpisodeManifestChange;
      const trimmed = Object.fromEntries(Object.entries(set).map(([key, value]) => [key, key === "approach" || key === "places" ? value : (value as string).trim()])) as typeof set;
      if (trimmed.title === "") return refuse(reply, 400, "bad-input", "The episode's title must not be empty", { field: "title" });
      const { answer, keys, written } = await changeEpisodeManifest(root, ref, trimmed, { expectedHash });
      if (keys.length > 0) {
        await journalEdit(root, ref, { type: "manifest-changed", data: { document: "manifest", keys, origin: originOf(request) } }, request.log, stepOf(request));
      }
      // Said too when a file was only brought in step: the state a client holds has moved.
      if (written) {
        bus?.publish(createEvent("pipeline", "unit.manifest-changed", { unit: unitKeyOf(ref) }, unitKeyOf(ref)));
      }
      return answer satisfies EpisodeManifestAnswer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  // ── A series' own record ────────────────────────────────────────────────

  app.get<{ Params: SeriesParams }>(`${SERIES}/manifest`, {
    schema: {
      description: "A series' own record, series.json whole, with how its episodes are meant to be made (`approach`, ADR-0082), what is wrong with it (a missing file is said, not refused) and the state it is in (`hash`). SeriesManifestAnswer in series-answers.schema.json.",
      tags: ["library"],
    } as never,
  }, async (request, reply) => {
    if (!(await isThere(request.params, reply))) return reply;
    return (await readSeriesManifest(root, request.params)) satisfies SeriesManifestAnswer;
  });

  app.put<{ Params: SeriesParams }>(`${SERIES}/manifest`, {
    schema: {
      description: "Change how a series' episodes are meant to be made: SeriesManifestChange in series-answers.schema.json, { set: { approach }, expectedHash? }. `approach` is merged part by part, and inside its picture and sound field by field: what is given replaces what it names, null removes it, what is not named stays. With expectedHash, only when series.json is still in the state read, else 409 revision-conflict and nothing written. What it replaces is kept, and the change is a line of the series' own journal, file-changed of series.json, with its undo, as of any file of a series.",
      tags: ["library"],
    } as never,
  }, async (request, reply) => {
    try {
      if (!(await isThere(request.params, reply))) return reply;
      const body = request.body ?? {};
      const found = validateSeriesAnswer("SeriesManifestChange", body);
      if (found.length > 0) {
        const few = fewOf(found);
        return refuse(reply, 400, "bad-input", `the change's body is not one it takes: ${inWords(few.problems, few.left)}. Of a series, how it is meant to be made is changed here (\`approach\`), and nothing else`, { problems: few.problems, ...(few.left > 0 ? { problemsLeft: few.left } : {}) });
      }
      const { set = {}, expectedHash } = body as SeriesManifestChange;
      const { channel, series } = request.params;
      // Not asked before, as a file route's write is: the history asks whether it may be the agent's.
      const history = { ...historyOf(root, seriesPath(root, channel, series), null, request), asked: false };
      return (await changeSeriesManifest(history, { channel, series }, set, { expectedHash })).answer satisfies SeriesManifestAnswer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  /** A channel says what it publishes, not how its series are made: refused as a level is asked for what it has not. */
  const channelHasNone = async (request: FastifyRequest<{ Params: { channel: string } }>, reply: FastifyReply) => {
    const { channel } = request.params;
    if (!(await isThere({ channel }, reply))) return reply;
    return refuse(reply, 400, "bad-unit", `${channel} is a channel: it has no approach, each of its series says its own`, { level: "channel", unit: channel });
  };
  for (const method of ["GET", "PUT"] as const) {
    app.route<{ Params: { channel: string } }>({
      method, url: `${CHANNEL}/manifest`,
      schema: {
        description: "Refused, always: a channel has no approach (ADR-0082), each of its series says its own at …/series/:series/manifest. 400 `bad-unit`; 404 for a channel that is not there, or a film. SeriesManifestRefusal in series-answers.schema.json.",
        tags: ["library"],
      } as never,
      handler: channelHasNone,
    });
  }

  // ── What a series says of its episodes, in one call each ────────────────

  /** The query a read of the series takes; null once the series or the query was refused. */
  const asked = async <T>(request: FastifyRequest<{ Params: { channel: string; series?: string } }>, reply: FastifyReply, definition: SeriesDefinition): Promise<T | null> => {
    if (!(await isThere(request.params, reply))) return null;
    const query = queryOf((request.query ?? {}) as Record<string, unknown>);
    if (query.own === "true" || query.own === "false") query.own = query.own === "true";
    const found = validateSeriesAnswer(definition, query);
    if (found.length === 0) return query as T;
    refuse(reply, 400, ErrorCode.BAD_REQUEST, "The query is not one this route takes.", problems(found));
    return null;
  };

  app.get<{ Params: SeriesParams }>(`${SERIES}/waiting`, {
    schema: {
      description: "The stages of a series' episodes that wait for a person: a review (a layout sheet to sign among them), a stage only a person may take, a claim a person holds, a stage at its retry limit, one its budget refuses. By episode, each stage as the status route gives it to the caller, with its `kind` and `since`. `limit` (1 to 200, 50 by default); `after`, what `next` named: a call reads at most 200 episodes. SeriesWaiting in series-answers.schema.json.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    try {
      const query = await asked<SeriesWaitingQuery>(request, reply, "SeriesWaitingQuery");
      if (!query) return reply;
      const service = makeExecutionService((message) => request.log.info(message), root, operatorKey);
      const answer: SeriesWaiting = await seriesWaiting({ root, ...request.params, service, people: peopleOf(root, request.params.channel, { key: operatorKey }), principal: request.principal ?? "agent", ...query });
      return answer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.get<{ Params: SeriesParams }>(`${SERIES}/journal`, {
    schema: {
      description: "The journal of a series' own files and its episodes' as one list, newest first by event id, each event with whose it is (`unit`, `<channel>/<series>/_` for the series itself) and what puts it back where the engine can; `own=true` for the series' own alone: `limit` (1 to 200, 50 by default), `before` a cursor, `earlier` the page before, `type` and `correlationId` as an episode's journal takes them; those whose journal cannot be read in `unread`. SeriesJournal in series-answers.schema.json.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    try {
      const query = await asked<SeriesJournalQuery>(request, reply, "SeriesJournalQuery");
      if (!query) return reply;
      const { channel, series } = request.params;
      const answer: SeriesJournal = { channel, series, ...(await journalOf(request, [{ channel, series, episode: SELF }, ...(query.own ? [] : episodesOf(channel, series))], query)) };
      return answer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  const episodesOf = (channel: string, series: string): UnitRef[] => listedEpisodes(root, channel, series).map((episode) => ({ channel, series, episode }));

  /** The page of these journals that a request asks for. */
  const journalOf = (request: FastifyRequest, units: readonly UnitRef[], { limit = JOURNAL_PAGE_LIMIT.default, before, type, correlationId: step }: ChannelJournalQuery) =>
    mergedJournal(reader, root, units, { limit, asker: originOf(request), before, step, type });

  app.get<{ Params: { channel: string } }>(`${CHANNEL}/journal`, {
    schema: {
      description: "The journal of a channel's own files, those of its series' and their episodes' as one list, newest first by event id, each event with whose it is (`unit`, `<channel>/_/_` for the channel itself) and what puts it back where the engine can; `own=true` for the channel's own alone; the rest of the query as a series' journal takes it. A film has its own at /api/films/…. ChannelJournal in series-answers.schema.json.",
      tags: ["production"],
    } as never,
  }, async (request, reply) => {
    try {
      const query = await asked<ChannelJournalQuery>(request, reply, "ChannelJournalQuery");
      if (!query) return reply;
      const { channel } = request.params;
      const below = query.own ? [] : (await listing.listSeries(channel)).flatMap(({ slug: series }) => [{ channel, series, episode: SELF }, ...episodesOf(channel, series)]);
      const answer: ChannelJournal = { channel, ...(await journalOf(request, [{ channel, series: SELF, episode: SELF }, ...below], query)) };
      return answer;
    } catch (error) {
      return sendError(reply, error, root);
    }
  });
}
