// ---------------------------------------------------------------------------
// How the routes of a film, of a cut and of a footage log refuse
// ---------------------------------------------------------------------------

import type { FastifyReply } from "fastify";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { FilmError } from "@studio/film";
import { StyleError } from "@studio/style";
import { refuseCarried } from "../errors/index.js";
import { MadeUnfinished, MakingNotKnown, UnitCreationError } from "../workspace/create-units.js";

const STATUS_OF: Record<string, number> = {
  "bad-slug": 400, "bad-input": 400, "bad-unit": 400, "bad-format": 400, "bad-edit": 400, "bad-manifest": 422, "invalid-cut": 422,
  // A picture kept as a reference only, asked for as material (ADR-0095).
  "reference-only": 409,
  "no-unit": 404, "not-a-film": 404, "no-footage": 404, "missing-file": 404, "no-cut": 409, "revision-conflict": 409, "nothing-to-undo": 409, "nothing-to-redo": 409, "cut-exists": 409,
  "name-taken": 409, locked: 409, blocked: 409, "no-media": 409, "no-units": 409, cancelled: 499,
  // Of an episode's cut (ADR-0116).
  "not-an-episode": 404, "no-format": 409, "no-sections": 409, "sections-not-current": 409, "sounds-not-current": 409, "format-differs": 409, "too-many-sources": 409,
  "cut-busy": 409, "history-damaged": 409, "render-in-progress": 409, "outside-change": 409, operator: 403,
  // Of a unit being made (ADR-0125).
  "outside-library": 403, "write-failed": 500, "made-unfinished": 500, "making-not-known": 500,
};

/**
 * A refusal of the film's or the style's package, in the gateway's one error
 * (ADR-0079): its problems in `details.problems`, where they were beside the
 * code (#186), and no path of the machine in it (#255).
 */
export function sendError(reply: FastifyReply, error: unknown, root: string): FastifyReply {
  if (error instanceof StyleError) {
    return refuseCarried(reply, error.code === "no-style" ? 404 : error.code === "ambiguous-style" ? 409 : 422, root, error);
  }
  if (error instanceof UnitCreationError || error instanceof MadeUnfinished || error instanceof MakingNotKnown) return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error, error.details);
  if (error instanceof FilmError) {
    return refuseCarried(reply, STATUS_OF[error.code] ?? 500, root, error);
  }
  // One of the engine's own folders in the unit is a link (ADR-0088).
  if (error instanceof EngineFolderRefused) return refuseCarried(reply, 409, root, error);
  const e = error as { code?: string; message?: string; problems?: unknown[] };
  if (typeof e?.code === "string" && Array.isArray(e.problems)) {
    return refuseCarried(reply, 422, root, { code: e.code, message: e.message ?? e.code, problems: e.problems });
  }
  throw error;
}
