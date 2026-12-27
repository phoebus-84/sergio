// ---------------------------------------------------------------------------
// The records of characters and casts, read apart from who asks
// ---------------------------------------------------------------------------
// A short YAML text can cost its parser seconds: some shapes of it are read in
// time that grows with their square. A process that answers others meanwhile
// has them read by threads, in three lines, each first come first served:
//
// - the quick one, one thread: a record of a few KB, of an asker who has had no
//   slow one. This is what almost every record is;
// - the middle one, two threads: the others. A record is given what one of its
//   length that is not made to be slow takes several times over;
// - the last one, one thread: what was slow in the others, begun again with the
//   time asked for.
//
// A text that was slow is remembered by its hash and goes to the last line at
// once; one that was found broken, or could not be read in all its time, is
// answered from that memory and not read again. So whatever is asked over and
// over, ordinary records find their lines free. A wait has an end of its own. A
// thread that does not begin, or ends, is one record not read: the next has a
// new one.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { CastManifest, CharacterManifest } from "@studio/contracts/src/character.mjs";
import type { Problem } from "./characters.js";

export interface RecordAsked { kind: "character" | "cast"; /** A character's folder: its id. */ id: string; text: string }
/** What reading a record took of its asker, in milliseconds: its own reading, and the wait for a turn. `slow`: whether its asker's next are not for the quick line. */
export interface RecordCost { took: number; waited: number; slow: boolean }
export type RecordRead = RecordSaid & RecordCost;
export type RecordSaid =
  /** `written`: how long the record is with every alias written out, `metadata` apart; over WRITTEN_MOST nothing else of it is said. Without `metadata`; null when it has problems. */
  | { kind: "character"; manifest: CharacterManifest | null; problems: Problem[]; written: number }
  | { kind: "cast"; cast: CastManifest | null; problems: Problem[]; written: number };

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
/** The longest text that is read, and the longest a record may be with its aliases written out. */
export const LONGEST = 256 * 1024;
export const WRITTEN_MOST = 1024 * 1024;
/** The longest time one record is given: what is not read in it is remembered as such. */
export const RECORD_MS = 5_000;

/** The quick line's records are no longer than this, and have this time; one over SLOW_MS is a slow one to its asker. */
const SMALL = 16 * 1024;
const QUICK_MS = 500;
const SLOW_MS = 250;
/** The time the middle line gives: an ordinary record takes 3 ms a KB on a machine that is not busy. */
const middleMs = (length: number): number => 500 + 4 * (length / 1024);
/** A text longer than this leaves its thread holding what it took to read: the thread ends with it. */
const HEAVY = 64 * 1024;

/** How many slow texts are remembered, the latest; each is a hash, and the few words of its problems. */
export const REMEMBERED = 500;
/** How long a text that could not be read is taken to be so: the machine may have been busy. */
const FORGOTTEN_MS = 60_000;

/**
 * What a thread is held to. Its memory is more than any text of LONGEST takes in
 * the seconds one is given: the dearest shapes known take under 400 MB, measured
 * with no limit in force. Its stack is the main thread's, so that a text
 * nested too deep for the tools' reading is too deep here: Node keeps 192 KB of
 * what is given aside, and gives its main thread 984 KB.
 */
export const LIMITS = { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 16, stackSizeMb: (984 + 192) / 1024 };

/** Why a record was not read: over its time, over a thread's memory, no turn came in time, or its thread did not begin or ended by itself. */
export type NotReadWhy = "time" | "memory" | "busy" | "failed";

export class RecordNotRead extends Error {
  /** What it took of its asker all the same. */
  cost: RecordCost = { took: 0, waited: 0, slow: false };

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
const middle = new Line(2);
const last = new Line(1);

/** What is known of a text that was slow: no more than that, or what came of it. */
type Known = { said?: RecordSaid; why?: "time" | "memory"; until?: number };
const known = new Map<string, Known>();

const keyOf = ({ kind, id, text }: RecordAsked): string => createHash("sha256").update(JSON.stringify([kind, id])).update(text).digest("base64");

function remember(key: string, what: Known): void {
  known.delete(key);
  known.set(key, what);
  if (known.size > REMEMBERED) known.delete(known.keys().next().value!);
}

function recall(key: string): Known | undefined {
  const found = known.get(key);
  if (!found) return undefined;
  const now = found.until !== undefined && found.until <= performance.now() ? {} : found;
  remember(key, now);
  return now;
}

/** How many texts are remembered. */
export const remembered = (): number => known.size;

/** Read a record. Throws RecordNotRead, or the signal's reason. */
export async function readRecord(asked: RecordAsked, { ms, waitMs, slow = false, signal }: RecordOptions): Promise<RecordRead> {
  signal?.throwIfAborted();
  const cost: RecordCost = { took: 0, waited: 0, slow };
  const key = keyOf(asked);
  const before = recall(key);
  if (before?.said) return { ...before.said, ...cost };
  if (before?.why) throw Object.assign(new RecordNotRead(before.why), { cost });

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
      if (took > SLOW_MS && asked.text.length <= SMALL) cost.slow = true;
      return said;
    } catch (error) {
      cost.took += Math.min(most, performance.now() - from);
      throw error;
    } finally {
      line.leave();
    }
  };

  try {
    if (!before) {
      const isSmall = asked.text.length <= SMALL && !slow;
      const most = isSmall ? QUICK_MS : middleMs(asked.text.length);
      try {
        return { ...await inLine(isSmall ? quick : middle, Math.min(ms, most)), ...cost };
      } catch (error) {
        if (!(error instanceof RecordNotRead) || error.why !== "time" || ms <= most) throw error;
        cost.slow = true;
        remember(key, {});
      }
    }
    const said = await inLine(last, ms);
    // What is broken stays so, whoever asks again.
    if ((said.kind === "cast" ? said.cast : said.manifest) === null) remember(key, { said });
    return { ...said, ...cost };
  } catch (error) {
    if (!(error instanceof RecordNotRead)) throw error;
    if (error.why === "memory" || (error.why === "time" && ms >= RECORD_MS)) {
      cost.slow = true;
      remember(key, { why: error.why, until: performance.now() + FORGOTTEN_MS });
    }
    throw Object.assign(error, { cost });
  }
}

/** The threads that have said they are ready. */
const begun = new WeakSet<Worker>();

function ask(worker: Worker, asked: RecordAsked, ms: number, signal: AbortSignal | undefined): Promise<{ said: RecordSaid; took: number }> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let began = performance.now();
    const done = (then: () => void) => {
      clearTimeout(timer);
      worker.off("message", heard).off("error", failed).off("exit", ended);
      signal?.removeEventListener("abort", gone);
      then();
    };
    // The time is that of the reading: a thread's beginning is not counted.
    const start = () => {
      began = performance.now();
      timer = setTimeout(() => done(() => reject(new RecordNotRead("time"))), ms);
    };
    const heard = (said: RecordSaid | "ready") => {
      if (said !== "ready") return done(() => resolve({ said, took: performance.now() - began }));
      begun.add(worker);
      start();
    };
    const failed = (error: NodeJS.ErrnoException) => done(() => reject(new RecordNotRead(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? "memory" : "failed", { cause: error })));
    const ended = () => done(() => reject(new RecordNotRead("failed")));
    const gone = () => done(() => reject(signal!.reason));
    worker.on("message", heard).on("error", failed).on("exit", ended);
    signal?.addEventListener("abort", gone, { once: true });
    if (begun.has(worker)) start();
    worker.postMessage(asked);
  });
}
