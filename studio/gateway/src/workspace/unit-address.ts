// ---------------------------------------------------------------------------
// A request's address, held to the library before any route is asked
// ---------------------------------------------------------------------------
// The router decodes an address after it has split it: `..%2F..%2Fnotes` is
// one parameter, `../../notes`, and the layout joined it into a path out of
// the library, which the file routes then read, wrote and deleted by. The one
// place every route goes through is here: a hook, so that a route is held
// without asking for it, and one added later too. What a name may be and
// where it leads is the contracts' to say (unit-address.mjs), as it is for
// the agent's tools. A unit named elsewhere than in the path (a query, a
// body) is held by whoever reads it there, by the same guard.
//
// A refusal is a UnitNameError, answered by the error handler as every unit
// the layout cannot place: 400 BAD_REQUEST, `details.reason`.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { realPlaceWithin } from "@studio/contracts/src/path-guard.mjs";
import { UNIT_NAME, guardNamedUnits, isName, namesUnit } from "@studio/contracts/src/unit-address.mjs";

/**
 * Parameters that are no folder's nor file's name, and are compared, never
 * joined: a style is asked by its id or by its title, which may have a slash.
 */
const COMPARED = new Set(["/api/styles/:id"]);

/**
 * Hold every parameter in a request's path: a unit's names to the library,
 * any other (a stage, a thread, a run…) to being one name. A file's path
 * (`*`) is its route's to resolve, inside the level, but for a NUL. Registered after the
 * hook that says who asks, so that nobody else learns what is there, and
 * before any that does something for the request.
 */
export function registerUnitAddressGuard(app: FastifyInstance, root: string): void {
  app.addHook("preHandler", async (request) => {
    const params = (request.params ?? {}) as Record<string, string>;
    for (const [param, value] of Object.entries(params)) {
      if (namesUnit(param)) continue;
      const whole = param === "*" || COMPARED.has(request.routeOptions.url ?? "");
      if (whole ? value.includes("\u0000") : !isName(value)) {
        throw new UnitNameError(UNIT_NAME, `The address's ${param === "*" ? "path has a NUL in it" : `${param} is not one name: it is empty, \`.\` or \`..\`, or has a slash, a backslash or a NUL in it`}`);
      }
    }
    await guardNamedUnits(root, params);
  });
}

/** Whether a path that a route is about to read is, its links followed, in the library: one shared inside it by a link is. */
export async function readsInLibrary(root: string, target: string): Promise<boolean> {
  return (await realPlaceWithin(root, target)).inside;
}
