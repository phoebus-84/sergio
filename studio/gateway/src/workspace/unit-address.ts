// ---------------------------------------------------------------------------
// The names in a request's address, held before any route is asked (ADR-0097)
// ---------------------------------------------------------------------------
// The router decodes an address after it has split it: `..%2F..%2Fnotes` is
// one parameter, `../../notes`, and the layout joined it into a path out of
// the library, which the file routes then read, wrote and deleted by. The one
// place every route goes through is here: a hook, so that a route is held
// without asking for it, and one added later too. What a name may be is the
// contracts' to say (unit-address.mjs), as it is for the agent's tools. A query
// and a body are held as well, wherever in them a word names a unit, but for
// the places listed in FREE.
//
// A refusal is a UnitNameError, answered by the error handler as every unit
// the layout cannot place: 400 BAD_REQUEST, `details.reason`. A unit that is a
// link its owner made is a unit like another here.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { UNIT_NAME, guardUnitNames, guardUnitNamesWithin, isName, namesUnit } from "@studio/contracts/src/unit-address.mjs";

/**
 * Parameters that are no folder's nor file's name, and are compared, never
 * joined: a style is asked by its id or by its title, which may have a slash.
 */
const COMPARED = new Set(["/api/styles/:id"]);

const CUT = "a cut: a clip's `source.project` is a file's path in the film, or in the episode's channel, held by the film package";
const SHOT_FOR = "what a clip was shot for, in a person's words (`INT. KITCHEN / DAY`): kept in the footage's log, compared and shown, never joined";
const SESSION = "a whole unit, `<channel>/<series>/<episode>`: its parts are held where a session's folder is made of them";
/**
 * The places of a body, by route, where a word that names a unit elsewhere is
 * a document's own, or is held by another: each with why.
 */
export const FREE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "POST /api/films/:film/footage": { "$.scene": SHOT_FOR, "$.shot": SHOT_FOR },
  "PATCH /api/films/:film/footage/:clip": { "$.scene": SHOT_FOR, "$.shot": SHOT_FOR },
  "POST /api/channels/:channel/series/:series/episodes/:episode/footage": { "$.scene": SHOT_FOR, "$.shot": SHOT_FOR },
  "PATCH /api/channels/:channel/series/:series/episodes/:episode/footage/:clip": { "$.scene": SHOT_FOR, "$.shot": SHOT_FOR },
  "PUT /api/films/:film/units/:scene/:shot/cut": { "$.cut": CUT, "$.ops": CUT },
  "PUT /api/channels/:channel/series/:series/episodes/:episode/cut": { "$.cut": CUT, "$.ops": CUT },
  "PUT /api/films/:film/units/:scene/:shot/manifest": { "$.set": "a manifest's fields, `metadata` among them, written as its text" },
  "PUT /api/style/:project/:series/params/:param": { "$.doc": "a style's values, by names of its own" },
  "POST /api/channels/:channel/series/:series/episodes/:episode/tool-runs": { "$.params": "a tool's parameters: refused where they name another unit, and held where the tool is registered" },
  "POST /api/pi/start": { "$.episode": SESSION },
  "POST /api/pi/stop": { "$.episode": SESSION },
};

/**
 * Hold every parameter in a request's path: a unit's names to being a unit's,
 * any other (a stage, a thread, a run…) to being one name. A file's path
 * (`*`) is its route's to resolve, inside the level, but for a NUL. Then the
 * units its query and its body name. Registered after the hook that says who asks, so that nobody else learns what is there, and
 * before any that does something for the request.
 */
export function registerUnitAddressGuard(app: FastifyInstance): void {
  app.addHook("preHandler", async (request) => {
    const params = (request.params ?? {}) as Record<string, string>;
    for (const [param, value] of Object.entries(params)) {
      if (namesUnit(param)) continue;
      const whole = param === "*" || COMPARED.has(request.routeOptions.url ?? "");
      if (whole ? value.includes("\u0000") : !isName(value)) {
        throw new UnitNameError(UNIT_NAME, `The address's ${param === "*" ? "path has a NUL in it" : `${param} is not one name: it is empty, \`.\` or \`..\`, or has a slash, a backslash or a NUL in it`}`);
      }
    }
    guardUnitNames(params);
    guardUnitNamesWithin(request.query);
    guardUnitNamesWithin(request.body, { free: Object.keys(FREE[`${request.method} ${request.routeOptions.url}`] ?? {}) });
  });
}
