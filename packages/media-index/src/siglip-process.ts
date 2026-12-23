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
// This file is both sides: what asks, and, forked, what answers. Pictures,
// texts and vectors cross as the bytes they are (structured clone).
// ---------------------------------------------------------------------------

import { fork, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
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

export function modelProcess(setup: Setup, { idleMs, runMs }: { idleMs: number; runMs: number }): ModelProcess {
  let child: ChildProcess | null = null;
  let last = 0;
  /** How long the child may stay idle, or go without an answer. */
  let clock: NodeJS.Timeout | undefined;
  const waiting = new Map<number, { done: (vectors: Float32Array[]) => void; fail: (error: Error) => void }>();

  /** It is no longer the child, and who waits is told; whether it still lives is the kill's. */
  const lost = (one: ChildProcess, why: string): void => {
    if (child !== one) return;
    child = null;
    clearTimeout(clock);
    const failed = [...waiting.values()];
    waiting.clear();
    for (const { fail } of failed) fail(new MediaIndexError(`the picture and text model stopped: ${why}`, "runtime-failed"));
  };
  const kill = (one: ChildProcess): Promise<void> => new Promise((gone) => {
    if (one.exitCode !== null || one.signalCode !== null || one.pid === undefined) return gone();
    one.ref();
    one.once("exit", () => gone());
    one.kill("SIGKILL");
  });
  /** This process stays for an answer that is awaited, and never for an idle child. */
  const hold = (one: ChildProcess, held: boolean): void => {
    for (const each of [one, one.channel, one.stderr as Socket | null]) each?.[held ? "ref" : "unref"]();
  };
  const wind = (one: ChildProcess): void => {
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
  const start = (): ChildProcess => {
    const one = fork(fileURLToPath(new URL("./siglip-process.js", import.meta.url)), [CHILD, String(process.pid)], {
      // Not this process's flags (a loader, an --input-type), nor its output, which may be a protocol.
      execArgv: [], serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
      env: Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
    } as Parameters<typeof fork>[2]);
    endWithThisProcess(one);
    let said = "";
    one.stderr?.setEncoding("utf-8").on("data", (text: string) => { said = `${said}${text}`.slice(-2000); });
    one.on("message", (answer: Answer) => {
      if (child !== one) return;
      const asked = waiting.get(answer.id);
      waiting.delete(answer.id);
      wind(one);
      if ("error" in answer) asked?.fail(answer.error.code ? new MediaIndexError(answer.error.message, answer.error.code) : new Error(answer.error.message));
      else asked?.done(answer.vectors);
    });
    one.on("error", (error) => lost(one, error.message));
    // Its last words are read before it is said to be gone.
    one.on("close", (code, signal) => {
      const words = said.trim().split("\n").at(-1);
      lost(one, `its process ended (${signal ?? code})${words ? `: ${words}` : ""}`);
    });
    return one;
  };
  const release = async (): Promise<void> => {
    if (!child || waiting.size > 0) return;
    const one = child;
    lost(one, "it was let go");
    await kill(one);
  };

  return {
    get pid() { return child?.pid ?? null; },
    release,
    run(half, given) {
      const one = (child ??= start());
      return new Promise((done, fail) => {
        const id = ++last;
        waiting.set(id, { done, fail });
        if (waiting.size === 1) wind(one);
        one.send({ id, half, given, setup } satisfies Question, (error) => { if (error) lost(one, error.message); });
      });
    },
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
  process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
  // A Ctrl-C reaches both: it is the parent's to answer.
  process.on("SIGINT", () => undefined);
}

function answer(): void {
  const open = new Map<Half, Promise<OpenHalf>>();
  const say = (said: Answer): void => { process.send!(said); };
  let before: Promise<void> = Promise.resolve();
  process.on("message", ({ id, half, given, setup }: Question) => {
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
  });
}

if (process.argv[2] === CHILD && process.send) {
  outliveNobody(Number(process.argv[3]));
  answer();
}
