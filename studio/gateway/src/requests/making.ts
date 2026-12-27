// ---------------------------------------------------------------------------
// What a route that makes a unit says beside its request's key (ADR-0125)
// ---------------------------------------------------------------------------
// A unit is made whole or not at all, so its key can be told which: the unit
// about to be made, before it is (`unitStarts`); then that nothing is left of
// it, when its making failed (`notMade`), and the key is let go (ADR-0124). What
// fails once the unit is there (`onceMade`) is said as such, with its name, and
// is given again: no request with that key makes it twice.
// ---------------------------------------------------------------------------

import type { FastifyRequest } from "fastify";
import { MadeUnfinished, UnitCreationError, type BeforeWrite, type MadeKind } from "../workspace/create-units.js";
import { TakenBack } from "../workspace/made-style.js";
import { workLeftNothing, workStarts } from "./keys.js";

/** Note the unit beside its request's key: what a making is handed to call before it writes. */
export const unitStarts = (request: FastifyRequest): BeforeWrite => (unit) => workStarts(request, { what: "unit", id: unit });

/** Do what comes after a unit is made. What was taken back, or refused in words of its own, goes as it is; anything else names the unit as there. */
export async function onceMade<T>(kind: MadeKind, unit: string, rest: () => Promise<T>): Promise<T> {
  try {
    return await rest();
  } catch (error) {
    if (error instanceof TakenBack || error instanceof UnitCreationError) throw error;
    throw new MadeUnfinished(kind, unit, error);
  }
}

/** Say what a making that is about to be refused left: nothing, unless its unit is there. */
export function notMade(request: FastifyRequest, error: unknown): void {
  if (error instanceof MadeUnfinished) request.log.error({ err: error.cause }, "what comes after the making of a unit failed");
  else workLeftNothing(request);
}
