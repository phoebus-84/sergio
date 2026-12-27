// ---------------------------------------------------------------------------
// The records of characters and casts, read apart from who asks
// ---------------------------------------------------------------------------
// A short YAML text can cost its parser seconds: some shapes of it are read in
// time that grows with their square. A process that answers others meanwhile
// has them read by threads, in two lines, each first come first served:
//
// - a short record of an asker who has had no slow one goes to the quick line,
//   whose one thread gives it QUICK_MS; one that takes longer is begun again
//   in the other line, and its asker's next ones go there at once;
// - the slow line has SLOW_AT_ONCE threads, and gives a record the time asked.
//
// So a list of ordinary records does not wait behind another's slow ones. A
// wait has an end of its own. A thread that does not begin, or ends, is one
// record not read: the next has a new one.
// ---------------------------------------------------------------------------

import { Worker } from "node:worker_threads";
import type { CastManifest, CharacterManifest } from "@studio/contracts/src/character.mjs";
import type { Problem } from "./characters.js";

export interface RecordAsked { kind: "character" | "cast"; /** A character's folder: its id. */ id: string; text: string }
/** What reading a record took of its asker, in milliseconds: its own reading, and the wait for a turn. `slow`: whether its asker's next go to the slow line. */
export interface RecordCost { took: number; waited: number; slow: boolean }
export type RecordRead = RecordSaid & RecordCost;
export type RecordSaid =
  /** `written`: how long the record is with every alias written out. Without `metadata`; null when it has problems. */
  | { kind: "character"; manifest: CharacterManifest | null; problems: Problem[]; written: number }
  | { kind: "cast"; cast: CastManifest | null; problems: Problem[] };

export interface RecordOptions {
  /** The longest it may take to read. */
  ms: number;
  /** The longest it may wait for its turn. */
  waitMs: number;
  /** Whether a record of the same asker was slow. */
  slow?: boolean;
  signal?: AbortSignal | undefined;
}

/** How many of a record's problems are given back. */
export const PROBLEMS_SAID = 5;
/** The longest text that is read. The dearest shapes of one take under 400 MB. */
export const LONGEST = 256 * 1024;
/** A text longer than this leaves its thread holding what it took to read: the thread ends with it. It is never for the quick line. */
const HEAVY = 64 * 1024;
/** How long the quick line gives a record: a hundred times what an ordinary one takes. */
const QUICK_MS = 500;
/** How many records are read at once in the slow line of the process; one more in the quick one. */
export const SLOW_AT_ONCE = 2;
/**
 * What a thread is held to. Its memory is more than any text of LONGEST takes
 * in the seconds one is given: a thread at its limit is ended by V8 in the
 * middle of its work, and that is not to be counted on. Its stack is the main thread's, so that a text
 * nested too deep for the tools' reading is too deep here: Node keeps 192 KB of
 * what is given aside, and gives its main thread 984 KB.
 */
const LIMITS = { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 16, stackSizeMb: (984 + 192) / 1024 };

/** Why a record was not read: over its time, over a thread's memory, no turn came in time, or its thread did not begin or ended by itself. */
export type NotReadWhy = "time" | "memory" | "busy" | "failed";

export class RecordNotRead extends Error {
  readonly cost: RecordCost = { took: 0, waited: 0, slow: true };

  constructor(readonly why: NotReadWhy, options?: ErrorOptions) {
    super({ time: "the record took longer to read than it was given", memory: "the record took more memory to read than a thread has", busy: "no thread was free in time to read the record", failed: "the thread that reads records did not begin, or ended" }[why], options);
    this.name = "RecordNotRead";
  }
}

/** A line of records, and the threads that read them. */
class Line {
  private readonly idle: Worker[] = [];
  private readonly waiting: (() => void)[] = [];
  private busy = 0;

  constructor(private readonly atOnce: number) {}

  /** Wait for a turn; it is given back by `leave`. */
  async enter(waitMs: number, signal: AbortSignal | undefined): Promise<void> {
    signal?.throwIfAborted();
    if (this.busy < this.atOnce) {
      this.busy += 1;
      return;
    }
    // Whoever is given a turn takes the place of the one that left.
    await new Promise<void>((resolve, reject) => {
      const end = (then: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", gone);
        then();
      };
      const turn = () => end(resolve);
      const out = (reason: unknown) => {
        this.waiting.splice(this.waiting.indexOf(turn), 1);
        end(() => reject(reason));
      };
      const gone = () => out(signal!.reason);
      const timer = setTimeout(() => out(new RecordNotRead("busy")), waitMs);
      this.waiting.push(turn);
      signal?.addEventListener("abort", gone, { once: true });
    });
  }

  leave(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.busy -= 1;
  }

  /** Read a record in a turn that was given. */
  async read(asked: RecordAsked, ms: number, signal: AbortSignal | undefined): Promise<{ said: RecordSaid; took: number }> {
    let worker: Worker | null = null;
    let kept = false;
    try {
      signal?.throwIfAborted();
      worker = this.idle.pop() ?? this.begin();
      worker.ref();
      const answer = await ask(worker, asked, ms, signal);
      kept = asked.text.length <= HEAVY;
      return answer;
    } catch (error) {
      if (signal?.aborted || error instanceof RecordNotRead) throw error;
      throw new RecordNotRead("failed", { cause: error });
    } finally {
      if (worker && kept) {
        worker.unref();
        this.idle.push(worker);
      } else void worker?.terminate();
    }
  }

  private begin(): Worker {
    const worker = new Worker(new URL("./record-thread.js", import.meta.url), { execArgv: [], resourceLimits: LIMITS, stderr: true, stdout: true });
    worker.on("exit", () => {
      const at = this.idle.indexOf(worker);
      if (at >= 0) this.idle.splice(at, 1);
    });
    // One that ends while it waits is told by its exit.
    worker.on("error", () => undefined);
    return worker;
  }
}

const quick = new Line(1);
const slowly = new Line(SLOW_AT_ONCE);

/** Read a record. Throws RecordNotRead, or the signal's reason. */
export async function readRecord(asked: RecordAsked, { ms, waitMs, slow = false, signal }: RecordOptions): Promise<RecordRead> {
  const cost: RecordCost = { took: 0, waited: 0, slow: slow || asked.text.length > HEAVY };
  const inLine = async (line: Line, most: number): Promise<RecordSaid> => {
    const began = performance.now();
    try {
      await line.enter(Math.max(0, waitMs - cost.waited), signal);
    } finally {
      cost.waited += performance.now() - began;
    }
    const from = performance.now();
    try {
      const { said, took } = await line.read(asked, most, signal);
      cost.took += took;
      return said;
    } catch (error) {
      cost.took += Math.min(most, performance.now() - from);
      throw error;
    } finally {
      line.leave();
    }
  };
  try {
    if (!cost.slow) {
      try {
        return { ...await inLine(quick, Math.min(ms, QUICK_MS)), ...cost };
      } catch (error) {
        if (!(error instanceof RecordNotRead) || error.why !== "time" || ms <= QUICK_MS) throw error;
        cost.slow = true;
      }
    }
    // A long text says nothing of its asker's other ones; one that took long does.
    const said = await inLine(slowly, ms);
    return { ...said, ...cost, slow: slow || cost.took > QUICK_MS };
  } catch (error) {
    if (error instanceof RecordNotRead) Object.assign(error.cost, cost, { slow: slow || error.why === "time" || error.why === "memory" });
    throw error;
  }
}

/** The threads that have begun: one that has read before is running already. */
const begun = new WeakSet<Worker>();

function ask(worker: Worker, asked: RecordAsked, ms: number, signal: AbortSignal | undefined): Promise<{ said: RecordSaid; took: number }> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let began = performance.now();
    const done = (then: () => void) => {
      clearTimeout(timer);
      worker.off("message", heard).off("error", failed).off("exit", ended).off("online", online);
      signal?.removeEventListener("abort", gone);
      then();
    };
    const heard = (said: RecordSaid) => done(() => resolve({ said, took: performance.now() - began }));
    const failed = (error: NodeJS.ErrnoException) => done(() => reject(new RecordNotRead(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? "memory" : "failed", { cause: error })));
    const ended = () => done(() => reject(new RecordNotRead("failed")));
    const gone = () => done(() => reject(signal!.reason));
    // The time is that of the reading: a thread's beginning is not counted.
    const online = () => {
      began = performance.now();
      timer = setTimeout(() => done(() => reject(new RecordNotRead("time"))), ms);
    };
    worker.on("message", heard).on("error", failed).on("exit", ended);
    signal?.addEventListener("abort", gone, { once: true });
    if (begun.has(worker)) online();
    else {
      begun.add(worker);
      worker.once("online", online);
    }
    worker.postMessage(asked);
  });
}
