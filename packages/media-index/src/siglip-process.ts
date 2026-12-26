// ---------------------------------------------------------------------------
// The model in a process of its own
// ---------------------------------------------------------------------------
// ONNX Runtime is native code: while it works nothing else runs in its
// thread, it cannot be interrupted there, a thread ended while it works takes
// its whole process down, and what it takes of memory it may keep. So nothing
// of it is loaded in the process that asks. One child holds both halves,
// started at the first need and killed when it has been idle, when it does
// not answer in time and when its parent goes; the next need starts another.
// A kill is always safe: the child holds nothing that is not read again.
//
// This file is both sides: what asks, and, started by it, what answers.
// Pictures, texts and vectors cross as the bytes they are. What the child
// says is not trusted to be an answer: anything else ends it.
// ---------------------------------------------------------------------------

import { spawn, type ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";
import type { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize, serialize } from "node:v8";
import { Worker } from "node:worker_threads";
import { ownRuntime } from "@av/start-environment/runtime";
import { MediaIndexError, type MediaIndexErrorCode } from "./errors.js";
import { loadRuntime } from "./runtime.js";
import { openHalf, type Half, type OpenHalf } from "./siglip-half.js";
import type { InstalledModel } from "./siglip.js";

interface Setup { dir: string; model: InstalledModel; runtime: string }
type Given = Uint8Array[] | string[];
interface Question { id: number; half: Half; given: Given; setup: Setup }
type Answer = { id: number; vectors: Float32Array[] } | { id: number; error: { message: string; code?: MediaIndexErrorCode } };

/** The argument by which a process knows that it is the child. */
const CHILD = "media-index-model";

// ── The side that asks ──────────────────────────────────────────────────────

export interface ModelProcess {
  run(half: Half, given: Given): Promise<Float32Array[]>;
  /** Kill it now, unless somebody waits for an answer. The next run starts another. */
  release(): Promise<void>;
  /** Kill it now, and tell who waits. */
  close(): Promise<void>;
  /** The child's number, while there is one. */
  readonly pid: number | null;
}

const living = new Set<ChildProcess>();
let watching = false;
/** With the parent, however it ends in order. When it is killed, the child sees it (`outliveNobody`). */
function endWithThisProcess(child: ChildProcess): void {
  living.add(child);
  child.once("exit", () => living.delete(child));
  if (watching) return;
  watching = true;
  process.once("exit", () => { for (const each of living) each.kill("SIGKILL"); });
}

/** What a runtime needs of the environment. Not the rest: the parent's may hold keys. */
const PASSED_ON = ["PATH", "HOME", "USERPROFILE", "SystemRoot", "windir", "TEMP", "TMP", "TMPDIR", "LANG", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "OMP_NUM_THREADS"];

export function modelProcess(asked: Setup, { idleMs, runMs }: { idleMs: number; runMs: number }): ModelProcess {
  const setup: Setup = { ...asked, dir: resolve(asked.dir), runtime: resolve(asked.runtime) };
  let child: Child | null = null;
  let last = 0;
  /** How long the child may stay idle, or go without an answer. */
  let clock: NodeJS.Timeout | undefined;
  const waiting = new Map<number, { count: number; done: (vectors: Float32Array[]) => void; fail: (error: Error) => void }>();

  /** It is no longer the child, and who waits is told; whether it still lives is the kill's. */
  const lost = (one: Child, why: string): void => {
    if (child !== one) return;
    child = null;
    clearTimeout(clock);
    const failed = [...waiting.values()];
    waiting.clear();
    for (const { fail } of failed) fail(new MediaIndexError(`the picture and text model stopped: ${why}`, "runtime-failed"));
  };
  const kill = (one: Child): Promise<void> => new Promise((gone) => {
    if (one.exitCode !== null || one.signalCode !== null || one.pid === undefined) return gone();
    one.ref();
    one.once("exit", () => gone());
    one.kill("SIGKILL");
  });
  /** This process stays for an answer that is awaited, and never for an idle child. */
  const hold = (one: Child, held: boolean): void => {
    for (const each of [one, one.stdin as Socket, one.stderr as Socket, answersOf(one) as Socket]) each[held ? "ref" : "unref"]();
  };
  const wind = (one: Child): void => {
    clearTimeout(clock);
    if (waiting.size > 0) {
      hold(one, true);
      clock = setTimeout(() => {
        lost(one, `it did not answer within ${runMs / 1000} s, and was ended`);
        void kill(one);
      }, runMs);
    } else {
      hold(one, false);
      clock = setTimeout(() => void release(), idleMs).unref();
    }
  };
  /** Settle who asked. False when it is not what the child may say, and nobody is settled by it. */
  const settle = (one: Child, said: unknown): boolean => {
    const { id, vectors, error } = (typeof said === "object" && said !== null ? said : {}) as Record<string, unknown>;
    const asked = typeof id === "number" ? waiting.get(id) : undefined;
    if (!asked) return false;
    const { message, code } = (typeof error === "object" && error !== null ? error : {}) as Record<string, unknown>;
    const whole = Array.isArray(vectors) && vectors.length === asked.count &&
      vectors.every((vector) => vector instanceof Float32Array && vector.length === setup.model.dimension && vector.every(Number.isFinite));
    if (!whole && typeof message !== "string") return false;
    waiting.delete(id as number);
    wind(one);
    if (whole) asked.done(vectors as Float32Array[]);
    else asked.fail(CODES.includes(code as MediaIndexErrorCode) ? new MediaIndexError(message as string, code as MediaIndexErrorCode) : new Error(message as string));
    return true;
  };
  const start = (): Child => {
    // Not this process's flags (a loader, an --input-type), nor its output, which may be a protocol.
    const program = fileURLToPath(new URL("./siglip-process.js", import.meta.url));
    const { command, args } = ownRuntime([program, CHILD, String(process.pid)]);
    const one = spawn(command, args, {
      // In the engine's own folder: it has no business in the one this process is in, and what it is asked names its folders whole.
      cwd: dirname(program),
      stdio: ["pipe", "ignore", "pipe", "pipe"], windowsHide: true,
      env: Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
    }) as Child;
    endWithThisProcess(one);
    let said = "";
    one.stderr.setEncoding("utf-8").on("data", (text: string) => { said = `${said}${text}`.slice(-2000); });
    answersOf(one).on("data", frames((answer) => { if (child === one && !settle(one, answer)) throw new Error("not an answer"); }, () => {
      lost(one, "it said what is no answer of its, and was ended");
      void kill(one);
    }));
    // A pipe that breaks says what the end of the process will: that is what is told.
    for (const pipe of [one.stdin, one.stderr, answersOf(one)]) pipe.on("error", () => undefined);
    one.on("error", (error) => lost(one, error.message));
    // Its last words are read before it is said to be gone.
    one.on("close", (code, signal) => {
      const words = said.trim().split("\n").at(-1);
      lost(one, `its process ended (${signal ?? code})${words ? `: ${words}` : ""}`);
    });
    return one;
  };
  const release = async (): Promise<void> => {
    if (waiting.size === 0) await close();
  };
  const close = async (): Promise<void> => {
    const one = child;
    if (!one) return;
    lost(one, "it was closed");
    await kill(one);
  };

  return {
    get pid() { return child?.pid ?? null; },
    release,
    close,
    run(half, given) {
      const one = (child ??= start());
      return new Promise((done, fail) => {
        const id = ++last;
        waiting.set(id, { count: given.length, done, fail });
        if (waiting.size === 1) wind(one);
        one.stdin.write(framed({ id, half, given, setup } satisfies Question));
      });
    },
  };
}

// ── What crosses ────────────────────────────────────────────────────────────
//
// A frame is the length of a value, four bytes, and the value as V8 writes
// one. Not Node's own channel between processes: it reads a value before
// anyone can catch, and one broken frame ends the process that reads it.

type Child = ChildProcess & { stdin: Writable; stderr: Readable };
/** Where the child writes its answers: not its output, on which a library may print. */
const ANSWERS = 3;
const answersOf = (one: Child): Readable => one.stdio[ANSWERS] as Readable;
/** Longer than any batch either side sends. */
const LONGEST = 256 * 1024 * 1024;
const CODES: readonly MediaIndexErrorCode[] = ["model-missing", "runtime-missing", "runtime-failed", "bad-input"];

function framed(value: unknown): Buffer {
  const body = serialize(value);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([size, body]);
}

/** A reader of frames: `take` for each value, `broken` once for what is no frame or what `take` throws at, and nothing after. */
function frames(take: (value: unknown) => void, broken: () => void): (bytes: Buffer) => void {
  let held: Buffer[] = [];
  let length = 0;
  let over = false;
  return (bytes) => {
    if (over) return;
    held.push(bytes);
    length += bytes.length;
    try {
      while (length >= 4) {
        if (held[0]!.length < 4) held = [Buffer.concat(held)];
        const size = held[0]!.readUInt32LE(0);
        if (size === 0 || size > LONGEST) throw new Error("not a frame");
        if (length < 4 + size) return;
        const all = held.length === 1 ? held[0]! : Buffer.concat(held);
        length -= 4 + size;
        held = length > 0 ? [all.subarray(4 + size)] : [];
        take(deserialize(all.subarray(4, 4 + size)));
      }
    } catch {
      over = true;
      held = [];
      broken();
    }
  };
}

// ── The side that answers ───────────────────────────────────────────────────

/**
 * End with the parent, in the middle of a native run too: this process's own
 * thread sees nothing then, so another looks. A process whose parent died is
 * given another on Linux and macOS; on Windows the number is looked for.
 */
function outliveNobody(parent: number): void {
  new Worker(`
    const { workerData: parent } = require("node:worker_threads");
    const there = () => { try { process.kill(parent, 0); return true; } catch (error) { return error.code === "EPERM"; } };
    setInterval(() => { if (process.platform === "win32" ? !there() : process.ppid !== parent) process.kill(process.pid, "SIGKILL"); }, 500);
  `, { eval: true, workerData: parent }).unref();
  process.stdin.on("end", () => process.kill(process.pid, "SIGKILL")).on("error", () => process.kill(process.pid, "SIGKILL"));
  // A Ctrl-C reaches both: it is the parent's to answer.
  process.on("SIGINT", () => undefined);
}

function answer(): void {
  const open = new Map<Half, Promise<OpenHalf>>();
  const say = (said: Answer): void => {
    const bytes = framed(said);
    // In one go, as nothing else is done here: a pipe that is full for a moment is asked again.
    for (let done = 0; done < bytes.length;) {
      try {
        done += writeSync(ANSWERS, bytes, done);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
      }
    }
  };
  let before: Promise<void> = Promise.resolve();
  process.stdin.on("data", frames((asked) => {
    const { id, half, given, setup } = asked as Question;
    // One at a time: the time each may take is counted from the answer before it.
    before = before.then(async () => {
      try {
        let opened = open.get(half);
        if (!opened) {
          opened = openHalf(half, setup.dir, setup.model, () => loadRuntime(setup.runtime));
          open.set(half, opened);
          // One that failed is tried again.
          opened.catch(() => open.delete(half));
        }
        say({ id, vectors: await (await opened).run(given) });
      } catch (error) {
        say({ id, error: { message: error instanceof Error ? error.message : String(error), ...(error instanceof MediaIndexError ? { code: error.code } : {}) } });
      }
    });
  }, () => process.exit(1)));
}

if (process.argv[2] === CHILD) {
  outliveNobody(Number(process.argv[3]));
  answer();
}
