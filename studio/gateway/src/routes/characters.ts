// ---------------------------------------------------------------------------
// Characters, casts and places, read; and characters and roles, changed by a
// person (ADR-0052, ADR-0057, ADR-0120, ADR-0129, ADR-0134)
// ---------------------------------------------------------------------------
//   GET {level}/characters         the characters the level sees, their forms and releases
//   POST {level}/characters        a character of the level, made
//   PATCH {level}/characters/:id   one changed, on the state it was read at
//   POST {level}/characters/:id/copy  a series' own copy of its channel's, or a scene's of its film's
//   GET {level}/cast               who plays what, and whether what is pinned still stands
//   PUT {level}/cast/:role         the role given to a character, or in another release
//   DELETE {level}/cast/:role      the role taken out
//   GET /api/films/:film/places    the film's places and their sets
//
// `{level}` is a channel or a film, or a channel's series (a film's scene). A
// client would else walk folders and judge what it found in its own way.
// Either credential reads them. A person alone changes them here: the agent has
// its tools, which go by the same functions of @studio/cast.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { UnitNameError, projectKind } from "@studio/contracts/src/layout.mjs";
import { CastError, CharacterMoved } from "@studio/cast";
import { CAST_MANIFEST } from "@studio/contracts/src/character.mjs";
import { validateCharacterAnswer } from "@studio/contracts/src/character-answers.mjs";
import type { CastRead, CastRoleChange, CastRoleChanged, CastRoleRemoval, CharacterChange, CharacterChanged, CharacterCopy, CharacterCreation, CharacterList, PlaceList } from "../contracts/types.js";
import { ErrorCode, refuse, refuseCarried } from "../errors/index.js";
import { CastMoved, CastNotRead, castAbove, castRead, changeRole, charactersSeen, type RoleAsked, type CastingLevel, type ReadOptions } from "../workspace/characters.js";
import { CharacterNotRead, changeAsked, copyAsked, makeAsked, recordPath } from "../workspace/character-changes.js";
import { missingIn } from "../workspace/filesystem-service.js";
import type { Ceilings } from "../workspace/held-reading.js";
import { placesOf } from "../workspace/places.js";
import { problems } from "./journal.js";
import { goneSignal } from "./media.js";
import { refuseStale } from "./workspace-files.js";

/** Where what the history could not say of a change is told. */
const keptOf = (request: FastifyRequest) => ({ warn: (message: string) => request.log.warn(message) });

const LEVELS = ["/api/channels/:channel", "/api/channels/:channel/series/:series"] as const;

/** How a casting that is refused is answered; 422 for what the cast or a character has not. */
const STATUS_OF: Record<string, number> = { "bad-slug": 400, "other-owner": 400, ENGINE_RECORD: 403, "bad-input": 403, "no-role": 404, FILE_BUSY: 409 };
/** The same of a character made or changed. */
const CHARACTER_STATUS_OF: Record<string, number> = { "bad-slug": 400, "bad-input": 400, "no-character": 404, "character-exists": 409, FILE_BUSY: 409 };

export interface CharacterRoutesOptions {
  root: string;
  /** A file's SHA-256, in hexadecimal; `signal` ends the reading when the client has gone. */
  hashOf: (file: string, signal: AbortSignal) => Promise<string>;
  /** Given small by tests. */
  ceilings?: Ceilings;
}

export function registerCharacterRoutes(app: FastifyInstance, { root, hashOf, ceilings }: CharacterRoutesOptions): void {
  type Answers<T> = (request: FastifyRequest, reply: FastifyReply, options: ReadOptions & { signal: AbortSignal }) => Promise<T | FastifyReply>;
  const route = <T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, description: string, tag: string, answer: Answers<T>) =>
    app.route({ method, url, schema: { description, tags: [tag] } as never, handler: async (request, reply) => {
      if (method !== "GET" && request.principal !== "operator") {
        return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator changes a character or a cast here: send the operator key, not the gateway's token. The agent has its tools: pva_create_character, pva_update_character and pva_cast.");
      }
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
    } });
  const read = <T>(url: string, description: string, tag: string, answer: Answers<T>) => route("GET", url, description, tag, answer);
  const castsNobody = (reply: FastifyReply) => refuse(reply, 404, "no-cast", "A channel casts nobody: a cast belongs to one of its series, to a film or to a film's scene.");

  /** Change a role as `asked` says, for whoever the request is made by and as its step (contracts doors.mjs `whoAsks`), and answer it as a cast does, or why not. */
  const change = async (request: FastifyRequest, reply: FastifyReply, asked: Omit<RoleAsked, "role">, options: ReadOptions & { signal: AbortSignal }): Promise<CastRoleChanged | FastifyReply> => {
    const { role, ...level } = request.params as CastingLevel & { role: string };
    try {
      return await changeRole(root, level, { ...asked, role }, { warn: (message) => request.log.warn(message) }, { ...options, hashOf: (file) => hashOf(file, options.signal) }) ?? castsNobody(reply);
    } catch (error) {
      if (error instanceof CastMoved) return refuseStale(reply, CAST_MANIFEST, asked.expectedRevision, { message: error.message, currentRevision: error.current });
      if (error instanceof CastNotRead) return refuse(reply, 422, "not-read", error.message, { problem: error.problem });
      if (error instanceof CastError) return refuseCarried(reply, STATUS_OF[error.code] ?? 422, root, (error.code === "no-role" && await castAbove(root, level, role, options)) || error);
      throw error;
    }
  };

  /** Make or change the character `id`, by `work`, and answer it as the level sees it, or why not. */
  const changeOne = async (reply: FastifyReply, id: string, expected: string | null, work: () => Promise<CharacterChanged | FastifyReply>): Promise<CharacterChanged | FastifyReply> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CharacterMoved) return refuseStale(reply, recordPath(id), expected, { message: error.message, currentRevision: error.current });
      if (error instanceof CharacterNotRead) return refuse(reply, 422, "not-read", error.message, { problem: error.problem });
      if (error instanceof CastError) return refuseCarried(reply, CHARACTER_STATUS_OF[error.code] ?? 422, root, error);
      throw error;
    }
  };

  for (const prefix of LEVELS) {
    read<CharacterList>(`${prefix}/characters`, "The characters the level sees, its own and those of the level above that none of its own hides, with their forms, their releases and what each holds: CharacterList in character-answers.schema.json.", "characters",
      (request, _reply, options) => charactersSeen(root, request.params as CastingLevel, options));
    route<CharacterChanged>("POST", `${prefix}/characters`, "Make a character of the level, a draft with no form, with its record and its three texts: CharacterCreation in character-answers.schema.json, { id, name, summary?, nature?, voice?, likeness?, tags?, identity?, backstory?, performance? }, and 201 CharacterChanged. A person's alone. Never overwrites: 409 character-exists where one is. Refused as CharacterRefusal says.", "characters",
      async (request, reply, options) => {
        const body = request.body ?? null;
        const found = validateCharacterAnswer("CharacterCreation", body);
        if (found.length > 0) return refuse(reply, 400, ErrorCode.BAD_REQUEST, "The body is not one this route takes: a character's id and its name, and what else is said of it.", problems(found));
        const made = body as CharacterCreation;
        const answer = await changeOne(reply, made.id, null, () => makeAsked(root, request.params as CastingLevel, made, keptOf(request), options));
        return "character" in answer ? reply.status(201).send(answer) : answer;
      });
    route<CharacterChanged>("PATCH", `${prefix}/characters/:id`, "Change a character of the level itself: CharacterChange in character-answers.schema.json, { name?, summary?, nature?, status?, voice?, likeness?, tags?, defaultForm?, form?, expectedRevision }, null taking away, and CharacterChanged. A person's alone. What it replaces is kept: `{level}/revisions` lists it and `{level}/revisions/restore` puts it back. Refused as CharacterRefusal says, 409 with the revision there is when the character moved on.", "characters",
      async (request, reply, options) => {
        const body = request.body ?? null;
        const found = validateCharacterAnswer("CharacterChange", body);
        if (found.length > 0) return refuse(reply, 400, ErrorCode.BAD_REQUEST, "The body is not one this route takes: what is changed of the character, and its revision as it was read.", problems(found));
        const { id, ...level } = request.params as CastingLevel & { id: string };
        const change = body as CharacterChange;
        return changeOne(reply, id, change.expectedRevision, () => changeAsked(root, level, id, change, keptOf(request), options));
      });
    if (prefix.includes(":series")) route<CharacterChanged>("POST", `${prefix}/characters/:id/copy`, "Give a series its own copy of its channel's character, or a film's scene of its film's: the record, its texts and its releases, whole: CharacterCopy in character-answers.schema.json, { expectedRevision }, and 201 CharacterChanged. A person's alone. From then on the copy is the one the level sees, and later changes of the other do not arrive; the roles that hold it by its id keep the release they pinned. Never overwrites: 409 character-exists. The files are copied, and take their space again where the disk cannot share them. Refused as CharacterRefusal says.", "characters",
      async (request, reply, options) => {
        const body = request.body ?? null;
        const found = validateCharacterAnswer("CharacterCopy", body);
        if (found.length > 0) return refuse(reply, 400, ErrorCode.BAD_REQUEST, "The body is not one this route takes: expectedRevision, the revision of the character above as it was read.", problems(found));
        const { id, ...level } = request.params as CastingLevel & { id: string };
        const { expectedRevision } = body as CharacterCopy;
        const answer = await changeOne(reply, id, expectedRevision, async () => await copyAsked(root, level, id, expectedRevision, keptOf(request), options)
          ?? refuse(reply, 400, ErrorCode.BAD_REQUEST, "A film has no level above it to copy a character from: name one of its scenes."));
        return "character" in answer ? reply.status(201).send(answer) : answer;
      });
    read<CastRead>(`${prefix}/cast`, "Who plays what in a series, a film or a film's scene, whose roles are its own and those of the film that it does not cast itself, and whether what each role pins is still what was released: CastRead in character-answers.schema.json. 404 no-cast for a channel, which casts nobody.", "characters",
      async (request, reply, options) => await castRead(root, request.params as CastingLevel, { ...options, hashOf: (file) => hashOf(file, options.signal) })
        ?? castsNobody(reply));
    route<CastRoleChanged>("PUT", `${prefix}/cast/:role`, "Give a role of a series or a film to a character, or cast it again in another form or release, a later one or an earlier: CastRoleChange in character-answers.schema.json, { character, form?, release?, name?, standing?, voice?, note?, expectedRevision }, and CastRoleChanged. A person's alone. What it replaces is kept: `{level}/revisions` lists it and `{level}/revisions/restore` puts it back. Refused as CastRefusal says, 409 with the revision there is when the cast moved on.", "characters",
      async (request, reply, options) => {
        const body = request.body ?? null;
        const found = validateCharacterAnswer("CastRoleChange", body);
        if (found.length > 0) return refuse(reply, 400, ErrorCode.BAD_REQUEST, "The body is not one this route takes: a character by its id, and the revision of the cast as it was read.", problems(found));
        const { expectedRevision, ...give } = body as CastRoleChange;
        return change(request, reply, { expectedRevision, give }, options);
      });
    route<CastRoleChanged>("DELETE", `${prefix}/cast/:role`, "Take a role out of the cast of a series or a film, with `expectedRevision` in the query: CastRoleRemoval, CastRoleChanged and CastRefusal in character-answers.schema.json. A person's alone; the cast it replaces is kept.", "characters",
      async (request, reply, options) => {
        const found = validateCharacterAnswer("CastRoleRemoval", { ...request.query as object });
        const { role, ...level } = request.params as CastingLevel & { role: string };
        const above = found.some(({ code }) => code === "required") ? await castAbove(root, level, role, options) : null;
        if (above) return refuseCarried(reply, 404, root, above);
        if (found.length > 0) return refuse(reply, 400, ErrorCode.BAD_REQUEST, "The query is not one this route takes: expectedRevision, the revision of the cast as it was read.", problems(found));
        return change(request, reply, request.query as CastRoleRemoval, options);
      });
  }
  read<PlaceList>("/api/films/:film/places", "The places of a film, each with its text and its sets: PlaceList in character-answers.schema.json.", "films", async (request, reply, options) => {
    const { film } = request.params as { film: string };
    if (projectKind(root, film) !== "film") return refuse(reply, 404, "not-a-film", `${film} is not a film: only a film has places.`);
    return placesOf(root, film, options);
  });
}
