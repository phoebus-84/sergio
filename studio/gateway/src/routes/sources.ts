// ---------------------------------------------------------------------------
// A channel's sources, and the pins a unit reads them by (ADR-0035, ADR-0099)
// ---------------------------------------------------------------------------
// A source is made once in its channel, and an episode pins what it reads of
// it. Pins were made and renewed by `vpr pin` alone. These routes list the
// sources as the agent's `pva_sources` does (@studio/episode), and make, renew
// and remove a pin by the runtime's own functions, with who asked, so that
// the unit's history says each and can put it back.
//
// What a client was shown is said with what it asks: the source's state
// (`expectedSource`) for what is pinned or accepted, the pin's own
// (`expectedHash`) for what is replaced or taken away.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { statSync } from "node:fs";
import type {
  ChannelSources, PinMade, PinMake, PinRemoved, PinRemoveQuery, PinRenew, PinRenewed, SourceListed, UnitPin, UnitPins,
} from "@studio/contracts/bindings/ts/source-answers.ts";
import { channelPath, sourcePath } from "@studio/contracts/src/layout.mjs";
import { validateSourceAnswer, type SourceDefinition } from "@studio/contracts/src/source-answers.mjs";
import { sourceLink, sourceState } from "@studio/contracts/src/source-pins.mjs";
import { STYLE_PIN_ID } from "@studio/contracts/src/style.mjs";
import { guardUnitNames } from "@studio/contracts/src/unit-address.mjs";
import { listSources } from "@studio/episode";
import { defaultPipeline, pipelineOf, type ExecutionError, type PinRefusal, type PinReport } from "@studio/runtime";
import { isName, unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { ErrorCode, refuse, refuseCarried } from "../errors/index.js";
import { EventBus, createEvent } from "../events/bus.js";
import { byOf, originOf } from "../journal/edits.js";
import { makeExecutionService } from "../runtime/service.js";

interface SourceRouteOptions {
  root: string;
  operatorKey: string | null;
  bus?: EventBus;
}

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";

const STATUS_OF: Record<PinRefusal["code"], number> = {
  "invalid-pin": 400, "unknown-stage": 400, "self-pin": 400,
  "unknown-source": 404, "unknown-pin": 404,
  "pin-exists": 409, "linked-source": 409, "source-changed": 409, "pin-changed": 409, "pin-busy": 409, "pin-unwritable": 409, "style-pin": 409,
  "journal-unwritable": 500,
};

const isFolder = (dir: string): boolean => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** A pin as a client reads it: its inventory summed, its file named by its id. */
function pinView({ id, hash, pin, sourceHash, changed, problem }: PinReport): UnitPin {
  const files = Object.values(pin?.files ?? {});
  return {
    id, hash,
    source: pin?.source ?? null,
    ...(pin?.paths ? { paths: pin.paths } : {}),
    usedBy: pin?.usedBy ?? [],
    pinnedAt: pin?.pinnedAt ?? null,
    files: files.length,
    bytes: files.reduce((sum, { size }) => sum + size, 0),
    sourceHash,
    moved: changed.length > 0,
    changed,
    ...(problem !== undefined ? { problem } : {}),
  };
}

export function registerSourceRoutes(app: FastifyInstance, options: SourceRouteOptions): void {
  const { root, operatorKey, bus } = options;
  /* eslint-disable @typescript-eslint/no-explicit-any */

  const serviceFor = (request: FastifyRequest) => makeExecutionService((message) => request.log.info(message), root, operatorKey);

  /** The unit a route names, or the refusal of one that is not in the library. */
  const unitFrom = (request: FastifyRequest, reply: FastifyReply): UnitRef | null => {
    const { channel, series, episode } = request.params as Record<string, string>;
    const ref = { channel: channel!, series: series!, episode: episode! };
    if (unitFolder(root, ref)) return ref;
    void refuse(reply, 404, ErrorCode.UNIT_NOT_FOUND, `There is no unit ${unitKeyOf(ref)} in the library.`);
    return null;
  };
  /** The pipeline whose stages a pin's readers are: the unit's own, else its level's. */
  const pipelineFor = (ref: UnitRef): string => {
    try {
      return pipelineOf(root, ref);
    } catch {
      return defaultPipeline(root, ref);
    }
  };
  /** Whether what was sent is what the route takes; refused, with what is wrong with it, when it is not. */
  const held = (reply: FastifyReply, definition: SourceDefinition, sent: unknown): boolean => {
    const problems = validateSourceAnswer(definition, sent);
    if (problems.length === 0) return true;
    void refuse(reply, 400, "bad-input", `what was sent is not what this route takes: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, { problems });
    return false;
  };
  const refusePin = (reply: FastifyReply, refusal: PinRefusal) =>
    refuseCarried(reply, STATUS_OF[refusal.code], root, refusal, {}, refusal.code === "pin-busy" ? { retryable: true } : {});
  /** The runtime could not be asked: the unit's pipeline does not resolve, or its journal cannot be read. */
  const refuseRuntime = (reply: FastifyReply, error: ExecutionError) => refuseCarried(reply, 422, root, error);
  const styleKeeps = (reply: FastifyReply) =>
    refusePin(reply, { code: "style-pin", message: `the pin "${STYLE_PIN_ID}" is the one on the style the unit reads: it is made with the style` });
  const viewOf = async (request: FastifyRequest, ref: UnitRef, id: string): Promise<UnitPin> =>
    pinView((await serviceFor(request).describePins(ref)).find((pin) => pin.id === id) ?? { id, hash: null, sourceHash: null, changed: [], problem: "it was removed meanwhile" });
  const say = (request: FastifyRequest, ref: UnitRef, pin: string, change: "made" | "renewed" | "removed", affected: string[]) =>
    bus?.publish(createEvent("pipeline", "pin.changed", { unit: unitKeyOf(ref), pin, change, affected, by: originOf(request), episode: ref.episode }, ref.episode));

  // ── The channel's sources ──────────────────────────────────────────────

  app.get("/api/channels/:channel/sources", {
    schema: { description: "The channel's sources, by name: what each is, as its README says it, its size and the state it is in (`hash`, from its files' paths, sizes and times: none is read). ChannelSources in source-answers.schema.json; 404 CHANNEL_NOT_FOUND for a channel that is not there.", tags: ["sources"] } as any,
  }, async (request, reply) => {
    const { channel } = request.params as { channel: string };
    if (!isName(channel) || !isFolder(channelPath(root, channel))) {
      return refuse(reply, 404, ErrorCode.CHANNEL_NOT_FOUND, `There is no channel ${channel} in the library.`);
    }
    const sources: SourceListed[] = [];
    for (const source of await listSources(root, channel)) {
      if (sourceLink(root, channel, { kind: "channel-source", name: source.name })) {
        sources.push({ ...source, hash: null, files: 0, bytes: 0 });
        continue;
      }
      try {
        sources.push({ ...source, ...(await sourceState(sourcePath(root, channel, source.name))) });
      } catch (error) {
        request.log.warn(`the source ${channel}/sources/${source.name} could not be looked at: ${(error as { code?: string }).code ?? String(error)}`);
        sources.push({ ...source, problem: "its files cannot be read", hash: null, files: 0, bytes: 0 });
      }
    }
    return { channel, sources } satisfies ChannelSources;
  });

  // ── A unit's pins ──────────────────────────────────────────────────────

  app.get(`${UNIT}/pins`, {
    schema: { description: "The unit's pins on its channel's sources, on other episodes and on the style it reads, each with whether its source moved since. UnitPins in source-answers.schema.json. Writes nothing.", tags: ["sources"] } as any,
  }, async (request, reply) => {
    const ref = unitFrom(request, reply);
    if (!ref) return reply;
    return { unit: unitKeyOf(ref), pins: (await serviceFor(request).describePins(ref)).map(pinView) } satisfies UnitPins;
  });

  app.put(`${UNIT}/pins/:pin`, {
    schema: { description: "Pin a source of the unit's channel, or another episode of it: PinMake in source-answers.schema.json, { source, usedBy, paths?, expectedSource? }. Every file pinned is read and hashed, none is copied. Never replaces a pin: 409 pin-exists; 409 source-changed when the source is no longer at `expectedSource`. Answers 201 PinMade.", tags: ["sources"] } as any,
  }, async (request, reply) => {
    const ref = unitFrom(request, reply);
    if (!ref) return reply;
    const body = request.body ?? {};
    // A source's name is joined into a path (`sources/<name>`), so it is held as a unit's is (ADR-0097); an episode's
    // names are held wherever a body has them. The pin's own is a file's name: the address's guard holds it to one name.
    const named = (body as { source?: { kind?: unknown; name?: unknown } | null }).source;
    if (named?.kind === "channel-source") guardUnitNames({ source: named.name }, { sourceIsUnit: true });
    if (!held(reply, "PinMake", body)) return reply;
    const { pin: id } = request.params as { pin: string };
    if (id === STYLE_PIN_ID) return styleKeeps(reply);
    const out = await serviceFor(request).addPin(ref, pipelineFor(ref), { ...(body as PinMake), id, by: byOf(request) });
    if (!out.ok) return refuseRuntime(reply, out.error);
    if (!out.value.ok) return refusePin(reply, out.value.refusal);
    say(request, ref, id, "made", []);
    return reply.status(201).send({ pin: await viewOf(request, ref, id) } satisfies PinMade);
  });

  app.post(`${UNIT}/pins/:pin/renew`, {
    schema: { description: "Accept the source of a pin as it is now: PinRenew in source-answers.schema.json, { expectedHash?, expectedSource? }. The stages that read it, and those after them, are to be done again (`affected`). 409 pin-changed or source-changed when either is no longer as it was shown. Answers PinRenewed; with nothing changed, nothing is written.", tags: ["sources"] } as any,
  }, async (request, reply) => {
    const ref = unitFrom(request, reply);
    if (!ref) return reply;
    const body = request.body ?? {};
    if (!held(reply, "PinRenew", body)) return reply;
    const { pin: id } = request.params as { pin: string };
    const out = await serviceFor(request).renewPin(ref, pipelineFor(ref), id, originOf(request) === "human" ? "human" : "pi", { ...(body as PinRenew), by: byOf(request) });
    if (!out.ok) return refuseRuntime(reply, out.error);
    if (!out.value.ok) return refusePin(reply, out.value.refusal);
    const { changed, affected } = out.value;
    if (changed.length > 0) say(request, ref, id, "renewed", affected);
    return { pin: await viewOf(request, ref, id), changed, affected } satisfies PinRenewed;
  });

  app.delete(`${UNIT}/pins/:pin`, {
    schema: { description: "Take a pin away: PinRemoveQuery in source-answers.schema.json, expectedHash?. The stages that read its source are to be done again (`affected`). 409 pin-changed when the pin is no longer as it was shown, 409 style-pin for the one the unit's style keeps. Answers PinRemoved; the history can put it back.", tags: ["sources"] } as any,
  }, async (request, reply) => {
    const ref = unitFrom(request, reply);
    if (!ref) return reply;
    const query = { ...(request.query as object) };
    if (!held(reply, "PinRemoveQuery", query)) return reply;
    const { pin: id } = request.params as { pin: string };
    const out = await serviceFor(request).removePin(ref, pipelineFor(ref), id, originOf(request) === "human" ? "human" : "pi", { ...(query as PinRemoveQuery), by: byOf(request) });
    if (!out.ok) return refuseRuntime(reply, out.error);
    if (!out.value.ok) return refusePin(reply, out.value.refusal);
    say(request, ref, id, "removed", out.value.affected);
    return { id, affected: out.value.affected } satisfies PinRemoved;
  });
}
