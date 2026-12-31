// ---------------------------------------------------------------------------
// The places of a channel and of a series, read, made and changed (ADR-0133)
// ---------------------------------------------------------------------------
//   GET {level}/places             the places the level sees, and which hides which
//   POST {level}/places            one made, never over one that is there
//   PATCH {level}/places/:place    one of the level's own changed, on the state it was read at
//
// `{level}` is a channel or one of its series. A film's places have no record
// and an address of their own (GET /api/films/:film/places). Either credential
// reads them. A person alone makes and changes them here: the agent has its
// tools, which go by the same functions of @studio/cast. What a change replaces
// is kept, and put back by the level's own revisions.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { PlaceError } from "@studio/cast";
import { LOCATIONS_DIR, PLACE_MANIFEST, UnitNameError } from "@studio/contracts/src/layout.mjs";
import { validatePlaceAnswer } from "@studio/contracts/src/place-answers.mjs";
import type { LevelPlaces, PlaceChange, PlaceChanged, PlaceCreation } from "../contracts/types.js";
import { ErrorCode, refuse, refuseCarried } from "../errors/index.js";
import type { CastingLevel, ReadOptions } from "../workspace/characters.js";
import { missingIn } from "../workspace/filesystem-service.js";
import type { Ceilings } from "../workspace/held-reading.js";
import { PlaceMoved, PlaceNotRead, changePlace, levelPlaces, makePlace } from "../workspace/level-places.js";
import { problems } from "./journal.js";
import { goneSignal } from "./media.js";
import { refuseStale } from "./workspace-files.js";

const LEVELS = ["/api/channels/:channel", "/api/channels/:channel/series/:series"] as const;

/** How a place that is refused is answered. */
const STATUS_OF: Record<string, number> = { "a-film": 404, "no-place": 404, ENGINE_RECORD: 403, "place-exists": 409, FILE_BUSY: 409 };

export interface PlaceRoutesOptions {
  root: string;
  /** Given small by tests. */
  ceilings?: Ceilings;
}

export function registerPlaceRoutes(app: FastifyInstance, { root, ceilings }: PlaceRoutesOptions): void {
  type Asked = ReadOptions & { signal: AbortSignal };
  const route = <T>(method: "GET" | "POST" | "PATCH", url: string, description: string, answer: (request: FastifyRequest, reply: FastifyReply, level: CastingLevel, options: Asked) => Promise<T | FastifyReply>) =>
    app.route({ method, url, schema: { description, tags: ["places"] } as never, handler: async (request, reply) => {
      if (method !== "GET" && request.principal !== "operator") {
        return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator makes and changes a place here: send the operator key, not the gateway's token. The agent has its tools, pva_create_place and pva_update_place.");
      }
      const signal = goneSignal(request, reply);
      const { channel, series, place } = request.params as { channel: string; series?: string; place?: string };
      try {
        const level = { channel, ...(series === undefined ? {} : { series }) };
        const missing = await missingIn([root], level);
        if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);
        return await answer(request, reply, level, { ceilings, signal, person: request.principal === "operator" });
      } catch (error) {
        if (signal.aborted) {
          // Whoever asked has gone: nobody is there to be answered.
          reply.hijack();
          reply.raw.destroy();
          return reply;
        }
        if (error instanceof UnitNameError) return refuse(reply, 400, ErrorCode.BAD_REQUEST, error.message);
        if (error instanceof PlaceMoved) return refuseStale(reply, `${LOCATIONS_DIR}/${place}/${PLACE_MANIFEST}`, (request.body as PlaceChange).expectedRevision, { message: error.message, currentRevision: error.current });
        if (error instanceof PlaceNotRead) return refuse(reply, 422, "not-read", error.message, { problem: error.problem });
        if (error instanceof PlaceError) {
          if (error.code === "bad-input" || error.code === "bad-slug") return refuse(reply, 400, ErrorCode.BAD_REQUEST, error.message, error.problems.length > 0 ? { problems: error.problems } : undefined);
          return refuseCarried(reply, STATUS_OF[error.code] ?? 422, root, error);
        }
        throw error;
      }
    } });
  const by = (request: FastifyRequest) => ({ warn: (message: string) => request.log.warn(message) });

  for (const prefix of LEVELS) {
    route<LevelPlaces>("GET", `${prefix}/places`, "The places a channel or a series sees: its own, then those of its channel that none of its own takes the place of, each with its text, its pictures, what it hides and the episodes that name it: LevelPlaces in place-answers.schema.json. 404 a-film for a film, whose places are GET /api/films/{film}/places.",
      (_request, _reply, level, options) => levelPlaces(root, level, options));
    route<PlaceChanged>("POST", `${prefix}/places`, "Make a place of a channel or a series: PlaceCreation in place-answers.schema.json, { id, name, text?, pictures?, tags? }, and 201 PlaceChanged. A person's alone. Never over one that is there: 409 place-exists. A picture is a file of the place's own folder, `locations/{id}/`, put there with the level's file routes, before or after. Refused as PlaceRefusal says.",
      async (request, reply, level, options) => {
        const body = request.body ?? null;
        const found = validatePlaceAnswer("PlaceCreation", body);
        if (found.length > 0) return refuse(reply, 400, ErrorCode.BAD_REQUEST, "The body is not one this route takes: an id and a name, and what else the place is.", problems(found));
        const place = await makePlace(root, level, body as PlaceCreation, by(request), options);
        return reply.status(201).send({ place } satisfies PlaceChanged);
      });
    route<PlaceChanged>("PATCH", `${prefix}/places/:place`, "Change a place of the level's own: PlaceChange in place-answers.schema.json, { name?, text?, pictures?, tags?, expectedRevision }, and PlaceChanged. What is not named stays. A person's alone. What it replaces is kept: `{level}/revisions?path=locations/{id}/location.yaml` lists it and `{level}/revisions/restore` puts it back. Refused as PlaceRefusal says, 409 with the revision there is when the place moved on.",
      async (request, reply, level, options) => {
        const body = request.body ?? null;
        const found = validatePlaceAnswer("PlaceChange", body);
        if (found.length > 0) return refuse(reply, 400, ErrorCode.BAD_REQUEST, "The body is not one this route takes: what to change, and the revision of the place as it was read.", problems(found));
        const { expectedRevision, ...patch } = body as PlaceChange;
        return { place: await changePlace(root, level, (request.params as { place: string }).place, patch, expectedRevision, by(request), options) };
      });
  }
}
