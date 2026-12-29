// ---------------------------------------------------------------------------
// What a route that makes a unit says beside its request's key (ADR-0125)
// ---------------------------------------------------------------------------
// A unit is made whole or not at all, so its key can be told which: the unit
// about to be made, before it is (`unitStarts`); then that nothing is left of
// it, when its making failed (`notMade`), and the key is let go (ADR-0124). What
// fails after (`onceMade`) is said by what the disk has then: a unit that is
// there, what stays of one at its place, or that it is not known. All keep the key: a person looks at
// the library before asking again.
// ---------------------------------------------------------------------------

import { join } from "node:path";
import type { FastifyRequest } from "fastify";
import { MadeUnfinished, MakingNotKnown, UnitCreationError, asFound, inLog, refuseAnothers, type BeforeWrite, type Placed } from "../workspace/create-units.js";
import { TakenBack } from "../workspace/made-style.js";
import { workLeftNothing, workLeftSome, workStarts } from "./keys.js";

/** Note the unit beside its request's key: what a making is handed to call before it writes. */
export const unitStarts = (request: FastifyRequest): BeforeWrite => (unit) => workStarts(request, { what: "unit", id: unit });

/** A unit just made: its folder, and its files by their places in the library. */
export interface JustMade extends Placed { root: string; createdFiles: readonly string[] }

/** Do what comes after a unit is made. What was taken back, or refused in words of its own, goes as it is; for anything else the disk is looked at. */
export async function onceMade<T>({ root, createdFiles, ...placed }: JustMade, rest: () => Promise<T>): Promise<T> {
  try {
    const done = await rest();
    // Said to be made only while what has its place is what was made.
    refuseAnothers(root, placed, undefined);
    return done;
  } catch (error) {
    if (error instanceof TakenBack || error instanceof UnitCreationError || error instanceof MakingNotKnown) throw error;
    throw asFound(root, { ...placed, files: createdFiles.map((file) => join(root, file)) }, error)
      ?? new UnitCreationError(`${placed.unit} could not be made: nothing of it was kept`, "write-failed", { unit: placed.unit });
  }
}

/** Say what a making that is about to be refused left. A cause is logged by its code: its words can name a place of the machine. */
export function notMade(request: FastifyRequest, error: unknown): void {
  if (error instanceof MadeUnfinished || error instanceof MakingNotKnown) {
    request.log.error({ unit: error.details.unit, ...inLog(error.cause) }, error instanceof MadeUnfinished ? "what comes after the making of a unit failed" : "the making of a unit failed, and what it left could not be looked at");
    workLeftSome(request);
  } else if (error instanceof UnitCreationError ? error.stays : error instanceof TakenBack && error.stays !== "") workLeftSome(request);
  else workLeftNothing(request);
}
