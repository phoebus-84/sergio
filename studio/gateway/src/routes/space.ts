// ---------------------------------------------------------------------------
// What a unit takes on disk beside its files, and freeing it (ADR-0094)
// ---------------------------------------------------------------------------
//
//   GET  {unit}/space        what the kept versions, the previews, the media
//                            index and the turns' records take, of the unit
//                            and every unit below it
//   POST {unit}/space/free   { dryRun, olderThanDays?, keepLast?, … }: what
//                            would go, or, for the operator alone, the drop
//
// `{unit}` is /api/channels/:channel/series/:series/episodes/:episode, an
// episode or a film's unit with `_` for a level itself; or a series' address, or
// a channel's, for its own files and all that is below it. A film's, by those,
// is not there: it has its unit's. What is kept, what
// goes and why is contracts unit-space.mjs's: here is who asks. What is
// dropped cannot be brought back, so the drop takes the operator key, as the
// agent's model does (ADR-0078); measuring and the dry run take either.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply } from "fastify";
import { parse as parseYaml } from "yaml";
import { RecordUnreadable } from "@studio/contracts/src/kept-pointers.mjs";
import { FreeingUnderWay, LinkUntold, UnitElsewhere, freeSpace, unitSpace } from "@studio/contracts/src/unit-space.mjs";
import { validateUnitSpace } from "@studio/contracts/src/unit-space-answers.mjs";
import type { SpaceErrorCode, SpaceFreed, SpaceFreeRequest, UnitSpace } from "../contracts/types.js";
import { SELF, seriesPath } from "@studio/contracts/src/layout.mjs";
import { isName, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { ErrorCode, GatewayError, refuse as refuseInOneShape } from "../errors/index.js";
import { originOf, stepOf } from "../journal/edits.js";

export interface SpaceRouteOptions {
  /** The library the gateway serves. */
  root: string;
  /** The time, for a test. */
  now?: () => number;
}

const CHANNEL = "/api/channels/:channel";
const SERIES = `${CHANNEL}/series/:series`;
const UNIT = `${SERIES}/episodes/:episode`;

type UnitParams = { channel: string; series?: string; episode?: string };

const refuse = (reply: FastifyReply, status: number, error: SpaceErrorCode, message: string, details?: Record<string, unknown>) =>
  refuseInOneShape(reply, status, error, message, details);

/** Remove a media index under its own lock, on a thread of its own, since the package waits for the disk with the thread it is on: loaded when it is asked for, the first time in a gateway's life if ever. */
async function removeMediaIndex(dir: string): Promise<void> {
  const { MediaIndex } = await import("@av/media-index");
  await MediaIndex.removeApart(dir);
}

/** The routes; `stop` ends the drops under way after the file each is at, and resolves once each has said what went. */
export function registerSpaceRoutes(app: FastifyInstance, { root, now }: SpaceRouteOptions): { stop: () => Promise<void> } {
  const stopping = new AbortController();
  const underWay = new Set<Promise<unknown>>();

  /** The unit the route names, or, by an address with no episode, the series or the channel itself; null with the refusal sent. */
  const unitOf = ({ channel, series, episode }: UnitParams, reply: FastifyReply): UnitRef | null => {
    const ref = { channel, series: series ?? SELF, episode: episode ?? SELF };
    if (series !== undefined && episode === undefined) seriesPath(root, channel, series); // `_` is the name of no series, and stands for no channel
    if (![ref.channel, ref.series, ref.episode].every(isName)) {
      refuse(reply, 400, "BAD_REQUEST", "A unit is named by three folder names: channel, series, episode.");
      return null;
    }
    return ref; // whether it is there is asked with the rest: here it would hold the thread for as long as its disk takes
  };
  /** What an address names: a unit, or a level itself. */
  const asOf = ({ episode }: UnitParams) => (episode === undefined ? "level" : "unit") as "level" | "unit";
  const gone = (reply: FastifyReply, ref: UnitRef) => refuse(reply, 404, "UNIT_NOT_FOUND", `There is no unit ${unitKeyOf(ref)} in the library.`);

  for (const address of [UNIT, SERIES, CHANNEL]) app.get<{ Params: UnitParams }>(`${address}/space`, {
    schema: { description: "What a unit and every unit below it take on disk beside their files (kept versions, previews, the media index, the files' proxies and what is measured of them, the files of an episode's sections, the turns' records), and whether each can be made again: UnitSpace in unit-space.schema.json.", tags: ["workspace"] } as never,
  }, async (request, reply) => {
    const ref = unitOf(request.params, reply);
    if (!ref) return reply;
    const answer: UnitSpace | null = await unitSpace(root, ref, { as: asOf(request.params) });
    return answer ?? gone(reply, ref);
  });

  for (const address of [UNIT, SERIES, CHANNEL]) app.post<{ Params: UnitParams; Body: unknown }>(`${address}/space/free`, {
    schema: { description: "Free space of a unit and every unit below it: { dryRun, olderThanDays?, keepLast?, keptVersions?, previews?, mediaIndex?, proxies?, mediaMeasures?, sections?, citedSections? } (SpaceFreeRequest in unit-space.schema.json), answered SpaceFreed. The sections' files that an episode's cut cites stay, and are said (`kept`), unless citedSections asks for them too. With dryRun true, what the same request would drop, to either credential; the drop itself is the operator's only, and cannot be undone. 409 FILE_BUSY while space of the same channel or film is being freed.", tags: ["workspace"] } as never,
  }, async (request, reply) => {
    const found = validateUnitSpace("SpaceFreeRequest", request.body ?? null);
    if (found.length > 0) {
      return refuse(reply, 400, "BAD_REQUEST", "This is not a request to free space: { dryRun, olderThanDays?, keepLast?, keptVersions?, previews?, mediaIndex?, proxies?, mediaMeasures?, sections?, citedSections? }. Nothing was dropped.", { problems: found.map(({ path, message }) => ({ path, message })) });
    }
    const asked = request.body as SpaceFreeRequest;
    if (!asked.dryRun && request.principal !== "operator") {
      return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator frees space: what is dropped cannot be brought back. Send the operator key, not the gateway's token, or ask with dryRun true for what would go. Nothing was dropped.");
    }
    const ref = unitOf(request.params, reply);
    if (!ref) return reply;
    // A dry run is for who waits for it. A drop goes on: what went is said in the journal, to whoever comes after.
    const left = new AbortController();
    if (asked.dryRun) reply.raw.once("close", () => { if (!reply.raw.writableEnded) left.abort(); });
    const freeing = freeSpace(root, ref, asked, {
      as: asOf(request.params), origin: originOf(request), correlationId: stepOf(request), parseYaml, removeMediaIndex,
      signal: asked.dryRun ? AbortSignal.any([stopping.signal, left.signal]) : stopping.signal,
      warn: (message) => request.log.warn(message), ...(now ? { now } : {}),
    });
    const ended = freeing.catch(() => undefined).finally(() => underWay.delete(ended));
    underWay.add(ended);
    try {
      const answer: SpaceFreed | null = await freeing;
      return answer ?? gone(reply, ref);
    } catch (error) {
      if (left.signal.aborted) return reply.hijack();
      if (stopping.signal.aborted && (error as Error).name === "AbortError") throw new GatewayError({ code: ErrorCode.GATEWAY_NOT_READY, message: "The gateway is stopping: what would go was not told." });
      if (error instanceof RecordUnreadable) {
        request.log.warn({ err: error }, "no space was freed: a record cannot be read");
        return refuse(reply, 409, "RECORD_UNREADABLE", `${error.message}. Nothing more was dropped.`, { record: error.record, records: error.records });
      }
      if (error instanceof UnitElsewhere) return refuse(reply, 409, "UNIT_ELSEWHERE", `${error.message}. Nothing was dropped.`, { unit: error.unit, ...(error.link === undefined ? {} : { link: error.link }) });
      if (error instanceof LinkUntold) return refuse(reply, 409, "LINK_NOT_TOLD", `${error.message}.`, { unit: error.unit, link: error.link, ...(error.after ? { freed: error.after } : {}) });
      if (!(error instanceof FreeingUnderWay)) throw error;
      return refuse(reply, 409, "FILE_BUSY", `${error.message}.`);
    }
  });

  return {
    stop: async () => {
      stopping.abort();
      await Promise.all(underWay);
    },
  };
}
