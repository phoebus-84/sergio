// ---------------------------------------------------------------------------
// Footage routes: a film's log, and a series' episode's (ADR-0050, ADR-0099)
// ---------------------------------------------------------------------------
// What was shot, recorded or bought, brought into a unit's footage/ and
// logged there. The log is a file of the unit's and says nothing only a film
// has, so an episode's is a film's: the same routes on the unit's prefix, by
// the same functions of @studio/film the agent's tools call.
//
// What changes a clip's entry is held to footage-answers.schema.json, and so is
// what brings files into an episode; a film's is taken as it always was.
// ---------------------------------------------------------------------------

import { basename, resolve } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MediaError } from "@av/video-composer";
import type { FootageRefused } from "@studio/contracts/bindings/ts/footage-answers.ts";
import { projectKind } from "@studio/contracts/src/layout.mjs";
import { validateFootage, type FootageDefinition } from "@studio/contracts/src/footage-answers.mjs";
import { libraryUrlPath } from "@studio/contracts/src/library-url.mjs";
import { referenceLook } from "@studio/contracts/src/research.mjs";
import { annotateFootage, ingestFootage, projectOfLog, readFootage, type FootageOwner } from "@studio/film";
import { ErrorCode, refuse } from "../errors/index.js";
import { workStarted, workStarts } from "../requests/keys.js";
import { sendError } from "./unit-refusals.js";

/** Where a log's routes are: whose it is, how its files are addressed, and what the bodies are held to. */
interface LogRoutes {
  prefix: string;
  whose: string;
  ownerOf: (params: Record<string, string>) => FootageOwner;
  addressOf: (params: Record<string, string>) => Parameters<typeof libraryUrlPath>[0];
  /** Whether the body that brings files in is held to its schema. */
  held: boolean;
}

/** A file that is no media, as the engine refuses it (#365), named without the folder it is in; null for any other error. */
function unreadable(error: unknown, file: string, index: number): FootageRefused | null {
  if (!(error instanceof MediaError) || error.code !== "unreadable-media") return null;
  const name = basename(file);
  return { index, file: name, error: "unreadable-media", message: error.message.replaceAll(resolve(file), name).replaceAll(file, name) };
}

/** FFprobe is not on this machine: nothing is known of any file, so none is refused as no media. */
const noProbe = (error: unknown): boolean => {
  const { code, syscall } = (error ?? {}) as { code?: unknown; syscall?: unknown };
  return code === "ENOENT" && typeof syscall === "string" && syscall.startsWith("spawn");
};

export function registerFootageRoutes(app: FastifyInstance, options: { root: string }): void {
  const { root } = options;
  /* eslint-disable @typescript-eslint/no-explicit-any */

  const unitOf = ({ channel, series, episode }: Record<string, string>) => ({ channel: channel!, series: series!, episode: episode! });
  const logs: LogRoutes[] = [
    {
      prefix: "/api/films/:film", whose: "the film's", held: false,
      ownerOf: ({ film }) => film!, addressOf: ({ film }) => ({ kind: "film", channel: film! }),
    },
    {
      prefix: "/api/channels/:channel/series/:series/episodes/:episode", whose: "the episode's", held: true,
      ownerOf: unitOf,
      addressOf: (params) => (projectKind(root, params.channel!) === "film" ? { kind: "film", channel: params.channel! } : unitOf(params)),
    },
  ];

  for (const { prefix, whose, ownerOf, addressOf, held } of logs) {
    const paramsOf = (request: FastifyRequest) => request.params as Record<string, string>;
    const refused = (reply: FastifyReply, definition: FootageDefinition, body: unknown): FastifyReply | null => {
      const problems = held || definition === "FootageNote" ? validateFootage(definition, body) : [];
      return problems.length === 0 ? null
        : refuse(reply, 400, "bad-input", `the body is not one this route takes: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, { problems });
    };

    app.get(`${prefix}/footage`, { schema: { description: `${whose[0]!.toUpperCase()}${whose.slice(1)} footage log: FootageLog in footage-answers.schema.json.`, tags: ["films"] } as any }, async (request, reply) => {
      try {
        const ref = addressOf(paramsOf(request));
        return readFootage(root, ownerOf(paramsOf(request))).map((clip) => ({
          ...clip,
          url: libraryUrlPath(ref, clip.path),
          proxyUrl: clip.proxy ? libraryUrlPath(ref, clip.proxy) : null,
          sheetUrl: clip.sheet ? libraryUrlPath(ref, clip.sheet) : null,
        }));
      } catch (error) {
        return sendError(reply, error, root);
      }
    });

    app.post(`${prefix}/footage`, {
      schema: { description: `Bring files on this machine into ${whose} footage: { files: [full paths], origin?, link?, tags?, notes?, licence?, scene?, shot? }. Answers 201 FootageIngested in footage-answers.schema.json: one that is no media is said in "refused", and the others come in; 422 unreadable-media when none did.`, tags: ["films"] } as any,
    }, async (request, reply) => {
      try {
        const body = request.body ?? {};
        const { files, ...rest } = body as { files?: unknown } & Record<string, unknown>;
        if (!Array.isArray(files) || files.length === 0 || !files.every((file) => typeof file === "string")) {
          return refuse(reply, 400, "bad-input", "files must be a list of full paths");
        }
        const refusal = refused(reply, "FootageIngest", body);
        if (refusal) return refusal;
        const results = [];
        const unread: FootageRefused[] = [];
        const owner = ownerOf(paramsOf(request));
        // One for all the files, after what the body says: the project's reference pictures are read once (ADR-0095).
        const options = { ...rest, references: referenceLook(root, projectOfLog(owner)) } as Parameters<typeof ingestFootage>[3];
        await workStarts(request);
        for (const [index, file] of (files as string[]).entries()) {
          const brought = await ingestFootage(root, owner, file, options).catch((error: unknown) => {
            const why = unreadable(error, file, index);
            if (!why) throw error;
            unread.push(why);
            return null;
          });
          if (!brought) continue;
          results.push(brought);
          await workStarted(request, { what: "footage", id: brought.clip.id }); // one is in: a refusal of the next does not take it out
        }
        if (results.length === 0) return refuse(reply, 422, "unreadable-media", unread.map(({ message }) => message).join("; "), { refused: unread });
        return reply.status(201).send({ results, ...(unread.length > 0 ? { refused: unread } : {}) });
      } catch (error) {
        if (noProbe(error)) return refuse(reply, 503, ErrorCode.FFMPEG_UNAVAILABLE, "FFprobe is not on the gateway's machine, so no file can be told to be media: install FFmpeg, and bring the files in again");
        return sendError(reply, error, root);
      }
    });

    app.patch(`${prefix}/footage/:clip`, { schema: { description: `Change what ${whose} log says about a clip: tags, notes, licence, origin, scene, shot. Answers FootageClip in footage-answers.schema.json.`, tags: ["films"] } as any }, async (request, reply) => {
      try {
        const body = request.body ?? {};
        const refusal = refused(reply, "FootageNote", body);
        if (refusal) return refusal;
        return annotateFootage(root, ownerOf(paramsOf(request)), paramsOf(request).clip!, body as Parameters<typeof annotateFootage>[3]);
      } catch (error) {
        return sendError(reply, error, root);
      }
    });
  }
}
