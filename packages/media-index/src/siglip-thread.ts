// A half of the model in a thread of its own: this side of it, which asks,
// and the other, which this same file is when a Worker runs it.

import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { MediaIndexError, type MediaIndexErrorCode } from "./errors.js";
import { holdRuntime, loadRuntime } from "./runtime.js";
import { openHalf, type Half, type OpenHalf } from "./siglip-half.js";
import type { InstalledModel } from "./siglip.js";

interface Given { mediaIndexHalf: Half; dir: string; model: InstalledModel; runtime: string }
type Answer = { id: number; vectors: Float32Array[] } | { id: number; error: { message: string; code?: MediaIndexErrorCode } };

/** The first answer, of the opening itself. */
const OPENED = 0;

export async function openInThread(half: Half, dir: string, model: InstalledModel, runtime: string, runMs: number): Promise<OpenHalf> {
  // Here first: the thread's own copy goes with it, and the next thread could not load it (holdRuntime).
  holdRuntime(runtime);
  // None of this process's own flags (a loader, an --input-type): it runs one built file.
  const worker = new Worker(new URL("./siglip-thread.js", import.meta.url), { execArgv: [], workerData: { mediaIndexHalf: half, dir, model, runtime } satisfies Given });
  const waiting = new Map<number, { done: (vectors: Float32Array[]) => void; fail: (error: Error) => void }>();
  let last = OPENED;
  let gone = false;
  const ended = (why: string): void => {
    gone = true;
    for (const { fail } of waiting.values()) fail(new MediaIndexError(`the picture and text model stopped: ${why}`, "runtime-failed"));
    waiting.clear();
    clearTimeout(clock);
  };
  /** Since the last answer, while one is awaited. A thread in the middle of a run cannot say that it is alive. */
  let clock: NodeJS.Timeout | undefined;
  const watch = (): void => {
    clearTimeout(clock);
    if (gone || waiting.size === 0) return;
    clock = setTimeout(() => {
      ended(`it did not answer within ${runMs / 1000} s, and was ended`);
      // Not waited for: a thread that hangs in native code ends when that gives it back, or with the process.
      void worker.terminate();
    }, runMs);
  };
  /** The process stays for an answer that is awaited, and never for an idle thread. */
  const answer = (id: number): Promise<Float32Array[]> => new Promise<Float32Array[]>((done, fail) => {
    worker.ref();
    waiting.set(id, { done, fail });
    if (waiting.size === 1) watch();
  }).finally(() => { if (waiting.size === 0) worker.unref(); });
  worker.on("message", (said: Answer) => {
    const asked = waiting.get(said.id);
    waiting.delete(said.id);
    watch();
    if ("error" in said) asked?.fail(said.error.code ? new MediaIndexError(said.error.message, said.error.code) : new Error(said.error.message));
    else asked?.done(said.vectors);
  });
  worker.on("error", (error) => ended(error instanceof Error ? error.message : String(error)));
  worker.on("exit", (code) => { if (!gone) ended(`its thread ended (${code})`); });
  try {
    await answer(OPENED);
  } catch (error) {
    void worker.terminate();
    throw error;
  }
  return {
    get gone() { return gone; },
    run(given) {
      if (gone) return Promise.reject(new MediaIndexError("the picture and text model stopped: ask again", "runtime-failed"));
      const id = ++last;
      const vectors = answer(id);
      worker.postMessage({ id, given });
      return vectors;
    },
    async release() {
      if (gone) return;
      let late: NodeJS.Timeout | undefined;
      const exited = new Promise<void>((on) => {
        worker.once("exit", () => on());
        late = setTimeout(() => { void worker.terminate(); on(); }, runMs);
      });
      worker.ref();
      worker.postMessage({ id: null });
      await exited;
      clearTimeout(late);
      gone = true;
    },
  };
}

async function serve({ mediaIndexHalf, dir, model, runtime }: Given): Promise<void> {
  const port = parentPort!;
  const failed = (id: number, error: unknown): void => port.postMessage({
    id, error: { message: error instanceof Error ? error.message : String(error), ...(error instanceof MediaIndexError ? { code: error.code } : {}) },
  } satisfies Answer);
  let open: OpenHalf;
  try {
    open = await openHalf(mediaIndexHalf, dir, model, loadRuntime(runtime));
  } catch (error) {
    failed(OPENED, error);
    return;
  }
  port.on("message", async ({ id, given }: { id: number | null; given: Uint8Array[] | string[] }) => {
    if (id === null) {
      await open.release();
      port.close();
      return;
    }
    try {
      port.postMessage({ id, vectors: await open.run(given) } satisfies Answer);
    } catch (error) {
      failed(id, error);
    }
  });
  port.postMessage({ id: OPENED, vectors: [] } satisfies Answer);
}

// Only in the thread started above, not in a Worker of someone else's that imports the package.
if (!isMainThread && (workerData as Partial<Given> | null)?.mediaIndexHalf) void serve(workerData as Given);
