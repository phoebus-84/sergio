// ---------------------------------------------------------------------------
// Characters, casts and places, to be read (ADR-0052, ADR-0057, ADR-0120)
// ---------------------------------------------------------------------------
//   GET {level}/characters         the characters the level sees, their forms and releases
//   GET {level}/cast               who plays what, and whether what is pinned still stands
//   GET /api/films/:film/places    the film's places and their sets
//
// `{level}` is a channel or a film, or a channel's series (a film's scene). A
// client would else walk folders and judge what it found in its own way.
// Either credential reads them, and nothing here writes.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { UnitNameError, projectKind } from "@studio/contracts/src/layout.mjs";
import type { CastRead, CharacterList, PlaceList } from "../contracts/types.js";
import { ErrorCode, refuse } from "../errors/index.js";
import { castRead, charactersSeen, type CastingLevel, type ReadOptions } from "../workspace/characters.js";
import { missingIn } from "../workspace/filesystem-service.js";
import type { Ceilings } from "../workspace/held-reading.js";
import { placesOf } from "../workspace/places.js";
import { goneSignal } from "./media.js";

const LEVELS = ["/api/channels/:channel", "/api/channels/:channel/series/:series"] as const;

export interface CharacterRoutesOptions {
  root: string;
  /** A file's SHA-256, in hexadecimal; `signal` ends the reading when the client has gone. */
  hashOf: (file: string, signal: AbortSignal) => Promise<string>;
  /** Given small by tests. */
  ceilings?: Ceilings;
}

export function registerCharacterRoutes(app: FastifyInstance, { root, hashOf, ceilings }: CharacterRoutesOptions): void {
  const read = <T>(url: string, description: string, tag: string, answer: (request: FastifyRequest, reply: FastifyReply, options: ReadOptions & { signal: AbortSignal }) => Promise<T | FastifyReply>) =>
    app.get(url, { schema: { description, tags: [tag] } as never }, async (request, reply) => {
      const signal = goneSignal(request, reply);
      try {
        const { film, channel = film!, series } = request.params as { film?: string; channel?: string; series?: string };
        const missing = await missingIn([root], { channel, ...(series === undefined ? {} : { series }) });
        if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);
        return await answer(request, reply, { ceilings, signal, person: request.principal === "operator" });
      } catch (error) {
        if (signal.aborted) {
          // Whoever asked has gone: nobody is there to be answered.
          reply.hijack();
          reply.raw.destroy();
          return reply;
        }
        if (error instanceof UnitNameError) return refuse(reply, 400, ErrorCode.BAD_REQUEST, error.message);
        throw error;
      }
    });

  for (const prefix of LEVELS) {
    read<CharacterList>(`${prefix}/characters`, "The characters the level sees, its own and those of the level above that none of its own hides, with their forms, their releases and what each holds: CharacterList in character-answers.schema.json.", "characters",
      (request, _reply, options) => charactersSeen(root, request.params as CastingLevel, options));
    read<CastRead>(`${prefix}/cast`, "Who plays what in a series, a film or a film's scene, whose roles are its own and those of the film that it does not cast itself, and whether what each role pins is still what was released: CastRead in character-answers.schema.json. 404 no-cast for a channel, which casts nobody.", "characters",
      async (request, reply, options) => await castRead(root, request.params as CastingLevel, { ...options, hashOf: (file) => hashOf(file, options.signal) })
        ?? refuse(reply, 404, "no-cast", "A channel casts nobody: a cast belongs to one of its series, to a film or to a film's scene."));
  }
  read<PlaceList>("/api/films/:film/places", "The places of a film, each with its text and its sets: PlaceList in character-answers.schema.json.", "films", async (request, reply, options) => {
    const { film } = request.params as { film: string };
    if (projectKind(root, film) !== "film") return refuse(reply, 404, "not-a-film", `${film} is not a film: only a film has places.`);
    return placesOf(root, film, options);
  });
}
