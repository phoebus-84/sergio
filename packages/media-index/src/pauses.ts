// Long work in one thread that others use too. It is written once, as a
// generator that yields between its steps, and run in one go where nobody
// waits, or giving the thread back every few milliseconds where somebody may.

import { setImmediate as others } from "node:timers/promises";
import { throwIfAborted } from "./errors.js";

/** How long the thread is kept at a time. */
const AT_A_TIME_MS = 5;
/** When it was last given back, by any work: many short ones in a row hold it as one long one does. */
let since = 0;

export function atOnce<T>(work: Generator<void, T>): T {
  for (;;) {
    const { value, done } = work.next();
    if (done) return value as T;
  }
}

/** Give the thread back if it has been kept long enough: between the steps of work that waits for other things too. */
export async function giveWay(signal?: AbortSignal): Promise<void> {
  if (performance.now() - since < AT_A_TIME_MS) return;
  await others();
  throwIfAborted(signal);
  since = performance.now();
}

export async function withPauses<T>(work: Generator<void, T>, signal?: AbortSignal): Promise<T> {
  for (;;) {
    const { value, done } = work.next();
    if (done) return value as T;
    if (performance.now() - since >= AT_A_TIME_MS) await giveWay(signal);
  }
}
