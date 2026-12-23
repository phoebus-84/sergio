// ---------------------------------------------------------------------------
// One render of a thing at a time (ADR-0088)
// ---------------------------------------------------------------------------
// The renders of an episode, and what they start from (its timeline, its
// current.json), go one after the other in this process. They used to take
// turns on Pi's queue for the changes of `output/current.json`, which Pi's own
// edits of that file wait on too, for as long as a render drew, and whoever
// waited did not hear a stop. A turn is no lock on a file: only the tools that
// ask for the same turn see it, a stopped run leaves the line, and one that
// has waited as long as a change of a file would is refused.
//
// A turn is taken before anything that costs: a machine rented, a provider
// asked, money reserved. So a refusal costs nothing and leaves nothing, and
// it names what is really at work.
// ---------------------------------------------------------------------------

import { FilesBusyError, withFileLocks } from "@studio/contracts/src/file-locks.mjs";
import { runContext } from "./run-context.js";

export interface TurnOptions {
  /** The run's: a stop leaves the line. The run in progress's by default. */
  signal?: AbortSignal | undefined;
  /** How long to wait; as long as a change of a file waits, by default. */
  waitMs?: number;
}

/** What is at work in each turn, in the words it asked for it with. */
const atWork = new Map<string, string>();

/**
 * Run `work` once nothing asked before it for any of the turns `of` (paths)
 * is at work; refused after a while. `what` says what it is, for whoever
 * waits for it: "the render of tide/010-shore/_".
 */
export async function inTurn<T>(of: string | readonly string[], what: string, work: () => Promise<T>, { signal: given, waitMs }: TurnOptions = {}): Promise<T> {
  const signal = given ?? runContext()?.signal;
  const turns = [of].flat().map((path) => `turn:${path}`);
  let begun = false;
  try {
    return await withFileLocks(turns, async () => {
      begun = true;
      for (const turn of turns) atWork.set(turn, what);
      try {
        return await work();
      } finally {
        for (const turn of turns) atWork.delete(turn);
      }
    }, { ...(signal ? { signal } : {}), ...(waitMs === undefined ? {} : { waitMs }) });
  } catch (error) {
    if (begun || !(error instanceof FilesBusyError)) throw error;
    const other = turns.map((turn) => atWork.get(turn)).find(Boolean) ?? "another tool's work on the same files";
    throw signal?.aborted
      ? new Error(`${what} was cancelled while it waited for ${other}: nothing was started or spent`, { cause: error })
      : new Error(`${other} is still at work: ${what} was not started, and nothing was started or spent. Ask again once it has ended`, { cause: error });
  }
}
