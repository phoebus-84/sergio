// ---------------------------------------------------------------------------
// Music written as code (ADR-0053)
// ---------------------------------------------------------------------------
// The pieces of a workspace (music/*.strudel) and what was rendered from them,
// a check of a piece, and a render started by a person from the studio.
//
// The work itself is @studio/episode's, the same code the agent's tools call:
// the gateway carries the request there (ADR-0027) and writes nothing of its
// own. It keeps the renders it started, so that a second request for the same
// workspace does not run beside the first.
//
// A workspace is the level the route names (a channel or a film, a series or a
// scene, an episode or a shot), or with `within` a directory under it: a
// channel's source is `within=sources/<name>`.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { existsSync, statSync } from "node:fs";
import * as path from "node:path";
import { PathRefused, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
import { byOf } from "../journal/edits.js";
import { MusicError, checkMusic, listMusic, musicReadiness, renderMusic, type MusicCheckRequest, type MusicRequest } from "@studio/episode";
import { levelRoot, resolveInside, type Level } from "./workspace-files.js";
import { workStarts } from "../requests/keys.js";
import { refuse, refuseCarried } from "../errors/index.js";

export interface MusicRoutesOptions {
  root: string;
  level: Level;
  /** Route prefix, e.g. "/api/channels/:channel/series/:series". */
  prefix: string;
}

const STATUS_OF: Record<string, number> = {
  "bad-request": 400, "no-such-piece": 404, "bad-code": 422, "no-browser": 503, "render-failed": 500,
};

/** A piece's refusal, in the one shape: its problems in `details.problems`, no path of the machine (ADR-0079). */
function sendError(reply: FastifyReply, error: unknown, root: string): FastifyReply {
  if (error instanceof MusicError) return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error);
  throw error;
}

/** Workspaces with a render in progress, by directory. */
const rendering = new Set<string>();

export function registerMusicRoutes(app: FastifyInstance, options: MusicRoutesOptions): void {
  const { root, level, prefix } = options;

  /** The workspace the request names, or null with the reply sent. */
  const workspaceOf = (request: FastifyRequest, reply: FastifyReply, within: unknown): string | null => {
    const levelDir = levelRoot(root, level, request.params as { channel: string; series?: string; episode?: string });
    const dir = typeof within === "string" && within !== "" ? resolveInside(levelDir, within) : levelDir;
    if (!dir) {
      void refuse(reply, 403, "forbidden", "within leads out of the workspace", { within: String(within) });
      return null;
    }
    try {
      if (dir !== path.resolve(levelDir)) writePlaceSync(levelDir, levelDir, dir);
    } catch (error) {
      if (!(error instanceof PathRefused)) throw error;
      void refuse(reply, 403, "forbidden", "within leads out of the workspace through a symbolic link", { within: String(within) });
      return null;
    }
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      void refuse(reply, 404, "no-workspace", `there is no such ${level}${within ? ` directory ${String(within)}` : ""}`);
      return null;
    }
    return dir;
  };

  app.get(`${prefix}/music`, {
    schema: { description: `The pieces of music (music/*.strudel) at the ${level} level and what was rendered from each; whether this machine can render.`, tags: ["music"] } as any,
  }, async (request, reply) => {
    const { within } = request.query as { within?: string };
    const dir = workspaceOf(request, reply, within);
    if (!dir) return reply;
    return { within: within ?? "", readiness: musicReadiness(), ...listMusic(dir) };
  });

  app.post(`${prefix}/music/check`, {
    schema: { description: "Evaluate a piece without a sound: { path | code, from?, cycles?, events?, only?, mute?, within? }. Its parts, events, sounds and problems.", tags: ["music"] } as any,
  }, async (request, reply) => {
    const { within, ...check } = (request.body ?? {}) as MusicCheckRequest & { within?: string };
    const dir = workspaceOf(request, reply, within);
    if (!dir) return reply;
    try {
      return await checkMusic(dir, check);
    } catch (error) {
      return sendError(reply, error, root);
    }
  });

  app.post(`${prefix}/music/render`, {
    schema: {
      description: "Render a piece to a WAV in the workspace: { path, output?, from?, cycles | seconds, lead?, tail?, loop?, only?, mute?, stems?, seed?, level?, within? }. Answers when the file and its record are written.",
      tags: ["music"],
    } as any,
  }, async (request, reply) => {
    const { within, ...render } = (request.body ?? {}) as MusicRequest & { within?: string };
    const dir = workspaceOf(request, reply, within);
    if (!dir) return reply;
    if (rendering.has(dir)) {
      return refuse(reply, 409, "render-in-progress", "a piece of this workspace is being rendered: wait for it");
    }
    rendering.add(dir);
    try {
      await workStarts(request);
      // A folder of a channel's or a series' own says by itself no library it is in: its files are the level's.
      return await renderMusic(dir, render, { by: level === "episode" ? byOf(request) : { ...byOf(request), library: root } });
    } catch (error) {
      return sendError(reply, error, root);
    } finally {
      rendering.delete(dir);
    }
  });
}
