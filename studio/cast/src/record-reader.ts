// ---------------------------------------------------------------------------
// The records of characters and casts, read apart from who asks
// ---------------------------------------------------------------------------
// A short YAML text can cost its parser seconds: some shapes of it are read in
// time that grows with their square. A process that answers others meanwhile
// has them read by a thread: at most AT_ONCE at a time, first come first
// served, each with a time after which it is given up, and its thread with it.
// A thread that ends, for want of memory or of anything else, is one record
// not read; the next has a new one.
// ---------------------------------------------------------------------------

import { Worker } from "node:worker_threads";
import type { CastManifest, CharacterManifest } from "@studio/contracts/src/character.mjs";
import type { Problem } from "./characters.js";

export interface RecordAsked { kind: "character" | "cast"; /** A character's folder: its id. */ id: string; text: string }
export type RecordRead = RecordSaid & { /** Milliseconds it took to read, its wait for a turn not counted. */ took: number };
export type RecordSaid =
  /** `written`: how long the record is with every alias written out. Without `metadata`; null when it has problems. */
  | { kind: "character"; manifest: CharacterManifest | null; problems: Problem[]; written: number }
  | { kind: "cast"; cast: CastManifest | null; problems: Problem[] };

/** How many of a record's problems are given back. */
export const PROBLEMS_SAID = 5;
/** A text longer than this leaves its thread holding what it took to read: the thread ends with it. */
const HEAVY = 64 * 1024;
/** How many records are read at once in the process. */
export const AT_ONCE = 2;
/**
 * What a thread is held to. Its stack is the main thread's, so that a text
 * nested too deep for the tools' reading is too deep here: Node keeps 192 KB of
 * what is given aside, and gives its main thread 984 KB.
 */
const LIMITS = { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: (984 + 192) / 1024 };

/** A record that was not read: it took longer than it was given, or its thread ended. */
export class RecordNotRead extends Error {
  constructor(readonly why: "time" | "ended", /** Milliseconds it was given before that. */ readonly took = 0) {
    super(why === "time" ? "the record took longer to read than it was given" : "the thread that read the record ended");
    this.name = "RecordNotRead";
  }
}

const idle: Worker[] = [];
let busy = 0;
const waiting: (() => void)[] = [];

function begin(): Worker {
  const worker = new Worker(new URL("./record-thread.js", import.meta.url), { execArgv: [], resourceLimits: LIMITS, stderr: true, stdout: true });
  worker.on("exit", () => {
    const at = idle.indexOf(worker);
    if (at >= 0) idle.splice(at, 1);
  });
  // One that ends while it waits is told by its exit.
  worker.on("error", () => undefined);
  return worker;
}

/**
 * Read a record, given up after `ms` or when `signal` ends. The time is that of
 * the reading: a wait for its turn, or for a thread to begin, is not counted.
 * Throws RecordNotRead, or the signal's reason.
 */
export async function readRecord(asked: RecordAsked, { ms, signal }: { ms: number; signal?: AbortSignal | undefined }): Promise<RecordRead> {
  signal?.throwIfAborted();
  if (busy >= AT_ONCE) {
    await new Promise<void>((resolve, reject) => {
      const turn = () => {
        signal?.removeEventListener("abort", gone);
        resolve();
      };
      const gone = () => {
        waiting.splice(waiting.indexOf(turn), 1);
        reject(signal!.reason);
      };
      waiting.push(turn);
      signal?.addEventListener("abort", gone, { once: true });
    });
  } else busy += 1; // one that waited takes the place it is handed

  let worker: Worker | null = null;
  let kept = false;
  try {
    signal?.throwIfAborted();
    worker = idle.pop() ?? begin();
    worker.ref();
    const answer = await ask(worker, asked, ms, signal);
    kept = asked.text.length <= HEAVY;
    return answer;
  } finally {
    if (worker && kept) {
      worker.unref();
      idle.push(worker);
    } else void worker?.terminate();
    const next = waiting.shift();
    if (next) next();
    else busy -= 1;
  }
}

function ask(worker: Worker, asked: RecordAsked, ms: number, signal: AbortSignal | undefined): Promise<RecordRead> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    let began = performance.now();
    const took = () => performance.now() - began;
    const done = (then: () => void) => {
      clearTimeout(timer);
      worker.off("message", heard).off("error", ended).off("exit", ended).off("online", online);
      signal?.removeEventListener("abort", gone);
      then();
    };
    const heard = (answer: RecordSaid) => done(() => resolve({ ...answer, took: took() }));
    const ended = () => done(() => reject(new RecordNotRead("ended", took())));
    const gone = () => done(() => reject(signal!.reason));
    const online = () => {
      began = performance.now();
      timer = setTimeout(() => done(() => reject(new RecordNotRead("time", took()))), ms);
    };
    worker.on("message", heard).on("error", ended).on("exit", ended);
    signal?.addEventListener("abort", gone, { once: true });
    // One that has read before is running already.
    if (begun.has(worker)) online();
    else {
      begun.add(worker);
      worker.once("online", online);
    }
    worker.postMessage(asked);
  });
}
const begun = new WeakSet<Worker>();
