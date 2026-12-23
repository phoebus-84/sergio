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
// ---------------------------------------------------------------------------

import { FilesBusyError, withFileLocks } from "@studio/contracts/src/file-locks.mjs";
import { runContext } from "./run-context.js";

export interface TurnOptions {
  /** The run's: a stop leaves the line. The run in progress's by default. */
  signal?: AbortSignal | undefined;
  /** How long to wait; as long as a change of a file waits, by default. */
  waitMs?: number;
}

/** Run `work` once nothing asked before it for the turn `of` (a path) is at work; refused after a while. */
export async function inTurn<T>(of: string, work: () => Promise<T>, { signal = runContext()?.signal, waitMs }: TurnOptions = {}): Promise<T> {
  let begun = false;
  try {
    return await withFileLocks([`turn:${of}`], () => {
      begun = true;
      return work();
    }, { ...(signal ? { signal } : {}), ...(waitMs === undefined ? {} : { waitMs }) });
  } catch (error) {
    if (begun || !(error instanceof FilesBusyError)) throw error;
    throw signal?.aborted
      ? new Error("cancelled while it waited for another tool at work on the same render: nothing was done", { cause: error })
      : new Error("another tool is at work on the same render and has not finished: nothing was done, ask again once it has", { cause: error });
  }
}
