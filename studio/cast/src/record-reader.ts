// ---------------------------------------------------------------------------
// The records of characters, casts and places, read apart from who asks
// ---------------------------------------------------------------------------
// A short YAML text can cost its parser seconds: some shapes of it are read in
// time that grows with their square. A process that answers others meanwhile
// has them read by threads, in lines, each first come first served:
//
// - the quick ones, one thread each: a record of a few KB, of an asker who has
//   had no slow one. This is what almost every record is. A person's asks have
//   one, and the agent's another;
// - the middle one, two threads: the others. A record is given what one of its
//   length that is not made to be slow takes several times over;
// - the last one, one thread: what the middle one gave up, begun again with the
//   time asked for.
//
// In the middle and the last, a person's asks and the agent's are served in turn.
//
// What a text cost is remembered by its hash. One that took more than an
// ordinary one goes to the middle line the next time, one that the middle gave
// up to the last; and what came of it is kept, when it is short, and given
// again without reading. One that could not be read in all its time is not tried
// again for a while. A wait has an end of its own. A thread that does not
// begin, or ends, is one record not read: the next has a new one.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { CastManifest, CharacterManifest } from "@studio/contracts/src/character.mjs";
import type { Place } from "@studio/contracts/src/place.mjs";
import type { Problem } from "./characters.js";

export interface RecordAsked { kind: "character" | "cast" | "place"; /** A character's folder, or a place's: its id. */ id: string; text: string; /** Of one to be written again: its `metadata` is given back too, and counted in `written`. */ whole?: boolean }
/** What reading a record took of its asker, in milliseconds: its own reading, and the wait for a turn. `slow`: whether its asker's next are not for the quick line. */
export interface RecordCost { took: number; waited: number; slow: boolean }
export type RecordRead = RecordSaid & RecordCost;
export type RecordSaid =
  /** `written`: how long the record is with every alias written out, `metadata` apart; over WRITTEN_MOST nothing else of it is said. Without `metadata`, but where the whole was asked; null when it has problems. */
  | { kind: "character"; manifest: CharacterManifest | null; problems: Problem[]; written: number }
  | { kind: "cast"; cast: CastManifest | null; problems: Problem[]; written: number }
  | { kind: "place"; place: Place | null; problems: Problem[]; written: number };

/** A record to be written out as text, by a thread too: a few thousand anchors take their writer seconds. `text` null: it is nested too deep. */
export interface RecordToWrite { kind: "write"; record: CastManifest | CharacterManifest }
export interface RecordWritten { text: string | null }

export interface RecordOptions {
  /** The longest it may take to read. */
  ms: number;
  /** The longest it may wait for its turn. */
  waitMs: number;
  /** Whether a person asks, and not the agent, or nobody knows who. */
  person?: boolean;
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

/** The quick lines' records are no longer than this. */
const SMALL = 16 * 1024;
/**
 * Milliseconds. An ordinary record of up to 16 KB takes 1 to 15, and 33 at most
 * where twice as many programs as there are processors work: one over `slow` cost
 * more than that, and `quick` is all it has in its line. An ordinary one of
 * 256 KB takes 0.1 s, and 0.24 s there.
 */
export const TIMES = {
  slow: 50, quick: 100, middle: (length: number): number => 500 + 4 * (length / 1024),
  /** How long a thread is waited for to begin. */
  ready: 10_000,
  /** How long a text that could not be read is taken to be so: the machine may have been busy. */
  again: 60_000,
};
/** A text longer than this leaves its thread holding what it took to read: the thread ends with it. */
const HEAVY = 64 * 1024;

/** How many texts that cost are remembered, the latest; and the longest record of which what came is kept, in characters written out: 8 million in all at most, and some 40 MB of memory once they are read. */
export const REMEMBERED = 500;
const KEPT_MOST = 16 * 1024;

/**
 * What a thread is held to. Its memory is more than any text of LONGEST takes in
 * the seconds one is given, as far as was measured with no limit in force: 39
 * shapes, among them aliases and merges, and 400 MB for the dearest, which was
 * still reading when its time was over. One that takes more, on a faster machine
 * or of a shape not thought of, ends its thread, and is one record not read. Its stack is the main thread's, so that a text
 * nested too deep for the tools' reading is too deep here: Node keeps 192 KB of
 * what is given aside, and gives its main thread 984 KB.
 */
export const LIMITS = { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 16, stackSizeMb: (984 + 192) / 1024 };

/** Why a record was not read: over its time, over a thread's memory, no turn came in time, or its thread did not begin or ended by itself. */
export type NotReadWhy = "time" | "memory" | "busy" | "failed";

export class RecordNotRead extends Error {
  /** For one that is not tried again at once: in how many milliseconds it will be. */
  retryMs: number | null = null;
  /** What it took of its asker all the same. */
  cost: RecordCost = { took: 0, waited: 0, slow: false };

  constructor(readonly why: NotReadWhy, options?: ErrorOptions) {
    super({ time: "the record took longer to read than it was given", memory: "the record took more memory to read than a thread has", busy: "no thread was free in time to read the record", failed: "the thread that reads records did not begin, or ended" }[why], options);
    this.name = "RecordNotRead";
  }
}

type Who = "person" | "other";

/** A line of records, and the threads that read them. */
class Line {
  private readonly idle: Worker[] = [];
  /** Who waits: a person's asks, and the others'. */
  private readonly waiting = { person: [] as (() => void)[], other: [] as (() => void)[] };
  private lastWasPersons = false;
  private busy = 0;

  constructor(private readonly atOnce: number) {}

  /** Wait for a turn; it is given back by `leave`. */
  async enter(who: Who, waitMs: number, signal: AbortSignal | undefined): Promise<void> {
    signal?.throwIfAborted();
    if (this.busy < this.atOnce) {
      this.busy += 1;
      this.lastWasPersons = who === "person";
      return;
    }
    // Whoever is given a turn takes the place of the one that left.
    await new Promise<void>((resolve, reject) => {
      const line = this.waiting[who];
      const end = (then: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", gone);
        then();
      };
      const turn = () => end(resolve);
      const out = (reason: unknown) => {
        line.splice(line.indexOf(turn), 1);
        end(() => reject(reason));
      };
      const gone = () => out(signal!.reason);
      const timer = setTimeout(() => out(new RecordNotRead("busy")), waitMs);
      line.push(turn);
      signal?.addEventListener("abort", gone, { once: true });
    });
  }

  /** The turn of the first who waits among those who did not have the last one, or else of the others. */
  leave(): void {
    const { person, other } = this.waiting;
    const persons = person.length > 0 && (!this.lastWasPersons || other.length === 0);
    const next = (persons ? person : other).shift();
    if (next) {
      this.lastWasPersons = persons;
      next();
    } else this.busy -= 1;
  }

  /** Read a record in a turn that was given. */
  read(asked: RecordAsked, ms: number, signal: AbortSignal | undefined): Promise<{ said: RecordSaid; took: number }> {
    return this.work(asked, ms, signal, () => asked.text.length);
  }

  /** The text of a record, written out in a turn that was given. */
  async write(record: RecordToWrite["record"], ms: number, signal: AbortSignal | undefined): Promise<RecordWritten> {
    return (await this.work<RecordWritten>({ kind: "write", record }, ms, signal, ({ text }) => text?.length ?? Infinity)).said;
  }

  private async work<Said>(asked: RecordAsked | RecordToWrite, ms: number, signal: AbortSignal | undefined, lengthOf: (said: Said) => number): Promise<{ said: Said; took: number }> {
    let worker: Worker | null = null;
    let kept = false;
    try {
      signal?.throwIfAborted();
      worker = this.idle.pop() ?? this.begin();
      worker.ref();
      const answer = await ask<Said>(worker, asked, ms, signal);
      kept = lengthOf(answer.said) <= HEAVY;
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

const quick = { person: new Line(1), other: new Line(1) };
const middle = new Line(2);
const last = new Line(1);

/** What is known of a text that cost: the line it is for, and what came of it, when that is kept. */
interface Known { line: "middle" | "last"; said?: RecordSaid; why?: "time" | "memory"; until?: number }
const known = new Map<string, Known>();

const keyOf = ({ kind, id, text, whole = false }: RecordAsked): string => createHash("sha256").update(JSON.stringify([kind, id, whole])).update(text).digest("base64");

function remember(key: string, what: Known): void {
  known.delete(key);
  known.set(key, what);
  if (known.size > REMEMBERED) known.delete(known.keys().next().value!);
}

function recall(key: string): Known | undefined {
  const found = known.get(key);
  if (!found) return undefined;
  const now: Known = found.until !== undefined && found.until <= performance.now() ? { line: "last" } : found;
  remember(key, now);
  return now;
}

/** Whether nothing of the record could be used: its problems are all there is to keep. */
const isNothing = (said: RecordSaid): boolean => (said.kind === "cast" ? said.cast : said.kind === "place" ? said.place : said.manifest) === null;

/** How many texts are remembered. */
export const remembered = (): number => known.size;

/** Read a record. Throws RecordNotRead, or the signal's reason. */
export async function readRecord(asked: RecordAsked, { ms, waitMs, person = false, slow = false, signal }: RecordOptions): Promise<RecordRead> {
  signal?.throwIfAborted();
  const who: Who = person ? "person" : "other";
  const cost: RecordCost = { took: 0, waited: 0, slow };
  const key = keyOf(asked);
  const before = recall(key);
  // Its own, that whoever is given it may change.
  if (before?.said) return { ...structuredClone(before.said), ...cost };
  if (before?.why) throw Object.assign(new RecordNotRead(before.why), { cost, retryMs: before.until! - performance.now() });

  const inLine = async (line: Line, named: Known["line"], most: number): Promise<RecordRead> => {
    const began = performance.now();
    try {
      await line.enter(who, Math.max(0, waitMs - cost.waited), signal);
    } finally {
      cost.waited += performance.now() - began;
    }
    const from = performance.now();
    try {
      const { said, took } = await line.read(asked, most, signal);
      cost.took += took;
      if (took > TIMES.slow) {
        if (asked.text.length <= SMALL) cost.slow = true;
        remember(key, { line: named, ...(said.written <= KEPT_MOST || isNothing(said) ? { said: structuredClone(said) } : {}) });
      }
      return { ...said, ...cost };
    } catch (error) {
      cost.took += Math.min(most, performance.now() - from);
      throw error;
    } finally {
      line.leave();
    }
  };
  /** Read it in a line that may give it up, when more time was asked for; null then. */
  const tried = async (line: Line, next: Known["line"], most: number): Promise<RecordRead | null> => {
    try {
      return await inLine(line, next === "last" ? "middle" : next, Math.min(ms, most));
    } catch (error) {
      if (!(error instanceof RecordNotRead) || error.why !== "time" || ms <= most) throw error;
      cost.slow = true;
      remember(key, { line: next });
      return null;
    }
  };

  try {
    let line = before?.line ?? (asked.text.length <= SMALL && !slow ? "quick" : "middle");
    if (line === "quick") {
      const read = await tried(quick[who], "middle", TIMES.quick);
      if (read) return read;
      line = "middle";
    }
    if (line === "middle") {
      const read = await tried(middle, "last", TIMES.middle(asked.text.length));
      if (read) return read;
    }
    return await inLine(last, "last", ms);
  } catch (error) {
    if (!(error instanceof RecordNotRead)) throw error;
    if (error.why === "memory" || (error.why === "time" && ms >= RECORD_MS)) {
      cost.slow = true;
      error.retryMs = TIMES.again;
      remember(key, { line: "last", why: error.why, until: performance.now() + TIMES.again });
    }
    throw Object.assign(error, { cost });
  }
}

/** Write a record out as text for a person, apart from the process's other work; null when it is nested too deep. `length`: about how long it is. Throws RecordNotRead, or the signal's reason. */
export async function writeOut(record: RecordToWrite["record"], { length, waitMs, signal }: { length: number; waitMs: number; signal?: AbortSignal | undefined }): Promise<string | null> {
  const line = length <= SMALL ? quick.person : middle;
  await line.enter("person", waitMs, signal);
  try {
    return (await line.write(record, RECORD_MS, signal)).text;
  } finally {
    line.leave();
  }
}

/** The threads that have said they are ready. */
const begun = new WeakSet<Worker>();

function ask<Said>(worker: Worker, asked: RecordAsked | RecordToWrite, ms: number, signal: AbortSignal | undefined): Promise<{ said: Said; took: number }> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const done = (then: () => void) => {
      clearTimeout(timer);
      worker.off("message", heard).off("error", failed).off("exit", ended);
      signal?.removeEventListener("abort", gone);
      then();
    };
    // The time is that of the reading: a thread's beginning is not counted, and has an end of its own.
    const start = () => {
      clearTimeout(timer);
      timer = setTimeout(() => done(() => reject(new RecordNotRead("time"))), ms);
    };
    const heard = (read: { said: Said; took: number } | "ready") => {
      if (read !== "ready") return done(() => resolve(read));
      begun.add(worker);
      start();
    };
    const ended = () => done(() => reject(new RecordNotRead("failed")));
    const failed = (error: NodeJS.ErrnoException) => done(() => reject(new RecordNotRead(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? "memory" : "failed", { cause: error })));
    const gone = () => done(() => reject(signal!.reason));
    worker.on("message", heard).on("error", failed).on("exit", ended);
    signal?.addEventListener("abort", gone, { once: true });
    if (begun.has(worker)) start();
    else timer = setTimeout(ended, TIMES.ready);
    worker.postMessage(asked);
  });
}
