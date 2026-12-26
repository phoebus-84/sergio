// ---------------------------------------------------------------------------
// A tool that holds its process, run in one of its own (ADR-0093)
// ---------------------------------------------------------------------------
// The gateway answers its routes, says its events and hears a stop in one
// process. A tool that computes for seconds, or waits for a program, would
// have it do none of that. One that says so (../src/apart.ts) is run here: a
// process is started for the run (./apart-child.mjs), loads the same
// extension, and calls the same `execute`; what the tool says, changes and
// answers comes back as it does from a tool run in the gateway.
//
// It is started in the library, by a command that reads no settings and no
// environment of that folder; and not while such a file is there, looked for
// each time, so that the person is told of it (ADR-0114).
//
// The process is given an environment made for it and not the gateway's: what
// any program needs to work, the library, and what the tool declared. It leads
// a group, so that it is ended with all it started: when the run is over, when
// a stop is not heard in time, and when the gateway stops. If the gateway is
// gone with no time to stop, the run ends itself (./apart-watch.mjs).
//
// So many run at once, and the next waits its turn: each may take every
// processor the machine has, and some 250 MB before the tool begins.
// ---------------------------------------------------------------------------

import { spawn, type ChildProcess } from "node:child_process";
import { devNull } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { folderProblem } from "@av/start-environment";
import { ownRuntime } from "@av/start-environment/runtime";
import type { Apart } from "../src/apart.js";
import { readEnv, studioEnvironment } from "../src/config.js";
import { leftInUnit } from "../src/run-context.js";
import type { FromRun, ToRun } from "./apart-run.js";
import type { NoticeLevel } from "./host.js";
import type { OperatorResult, OperatorRunOptions } from "./operator-tools.js";
import { endGroup, endTree } from "./process-tree.mjs";

/** How many runs have a process at once. */
export const AT_ONCE = 2;
/** How long a run asked to stop has to end by itself before it is ended. */
export const STOP_MS = 3_000;
/** The same for one that is putting what it made in its unit, which is not cut in two: the bound of any stop. */
export const STOP_PLACING_MS = 8_000;
/** How often it is asked whether it is, from the stop on. */
export const ASK_MS = 250;
/** How old its answer may be: a loaded machine answers late, and one that holds its process does not answer. */
export const ANSWER_MS = 1_000;
/** What is kept of what the process printed, to tell whether it ran out of memory: it is said nowhere. */
const MOST_SAID = 4 * 1024;

const CHILD = fileURLToPath(new URL("./apart-child.mjs", import.meta.url));

/** What a program needs of its environment, whatever it does: where programs and their libraries are, whose home, where to put what is temporary, in which language. */
const EVERY_PROGRAM = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP", "TZ", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "LC_NUMERIC",
  "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_DIRS", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
  // Windows starts nothing without some of these.
  "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)",
  // The program that runs this one, where it is a desktop application's.
  "ELECTRON_RUN_AS_NODE",
  "AVG_LIBRARY_ROOT",
];

/** The gateway's own, which no tool run apart is given, whatever it declares: its token, the operator's key, and the file that holds every key. */
const NEVER = new Set(["AVG_GATEWAY_TOKEN", "AVG_OPERATOR_KEY_FILE", "SERGIO_ENV_FILE"]);

/** The environment of a run: `from`'s, for the names every program needs and those the tool declared; its keys as the studio reads them. */
export async function environmentFor(apart: Apart, from?: NodeJS.ProcessEnv): Promise<Record<string, string>> {
  const env = from ?? (await studioEnvironment());
  const keys = apart.keys ?? [];
  const asked = [...(apart.env ?? []), ...keys].find((name) => NEVER.has(name));
  if (asked) throw new Error(`a tool run apart is never given ${asked}`);
  const values: Record<string, string> = {};
  const give = (name: string, value: string | undefined) => { if (value !== undefined) values[name] = value; };
  for (const name of [...EVERY_PROGRAM, ...(apart.env ?? [])]) give(name, env[name]);
  if (keys.length > 0) {
    const read = (await readEnv()) as Record<string, string | undefined>;
    for (const name of keys) give(name, env[name] ?? read[name]);
  }
  // The studio's file of keys is looked for in the working folder when nothing names it: this names an empty one.
  return { ...values, SERGIO_ENV_FILE: devNull };
}

export interface ApartRunnerOptions {
  /** Module whose default export is the extension's factory; the studio's when omitted. */
  extension?: string;
  /** The library served. */
  cwd: string;
  log(message: string, level: NoticeLevel): void;
}

export interface ApartRunner {
  /** Run a tool in a process of its own. Never rejects: whatever became of the process is an answer. */
  run(apart: Apart, name: string, params: Record<string, unknown>, options: OperatorRunOptions): Promise<OperatorResult>;
  /** End every process at once, and start none. Resolves when they are gone. */
  close(): Promise<void>;
}

/**
 * Why `name` is not started in `folder`, or null: a file there decides what a
 * program started in it runs (ADR-0114). The gateway says it so of an agent
 * (studio/gateway/src/rpc/start-folder.ts).
 */
function heldBy(name: string, folder: string): string | null {
  const problem = folderProblem(folder);
  return problem && `${name} was not started: ${basename(folder)}/${problem.file} is in the folder it starts in, and ${problem.why}. ` +
    (problem.remedy ? `${problem.remedy}, then run it again. ${problem.elsewhere!("the gateway")}, and start it again` : "Move that file out of the library, then run it again");
}

/** How a process ended before it answered, in words. */
function deathOf(name: string, { code, signal, said, memoryMb }: { code: number | null; signal: NodeJS.Signals | null; said: string; memoryMb: number | undefined }): string {
  if (/JavaScript heap out of memory/.test(said)) return `${name} ran out of memory${memoryMb ? `, of the ${memoryMb} MiB it may take` : ""}, and was ended`;
  if (signal) return `${name} was ended by ${signal} before it answered${signal === "SIGKILL" ? ": the system does so when the machine is short of memory, or somebody did" : ""}`;
  // Not what it printed: a run's error is kept, in the journal too, and a tool may print what is not to be.
  return `${name} ended (code ${code}) before it answered: what it printed is in the log`;
}

export function createApartRunner({ extension, cwd, log }: ApartRunnerOptions): ApartRunner {
  /** The processes there are, each with its end. */
  const live = new Map<ChildProcess, Promise<void>>();
  /** Those that wait for a turn, in order: told whether they have it. */
  const queue: ((given: boolean) => void)[] = [];
  let working = 0;
  let closed = false;

  /** Give up a turn: to the next that waits, if one does. */
  const release = () => {
    const next = queue.shift();
    if (next) next(true);
    else working -= 1;
  };
  /** Wait for a turn; false when the run was stopped, or the runner closed, before it came. */
  const turn = async (signal: AbortSignal, waits: () => void): Promise<boolean> => {
    if (signal.aborted || closed) return false;
    if (working < AT_ONCE) {
      working += 1;
      return true;
    }
    waits();
    return new Promise<boolean>((resolve) => {
      const next = (given: boolean) => { signal.removeEventListener("abort", leave); resolve(given); };
      const leave = () => { queue.splice(queue.indexOf(next), 1); resolve(false); };
      queue.push(next);
      signal.addEventListener("abort", leave, { once: true });
    });
  };

  const answer = (text: string, stopped: boolean): OperatorResult =>
    ({ content: [{ type: "text", text }], details: stopped ? { code: "cancelled" } : {}, isError: true, stopped });

  const perform = async (apart: Apart, name: string, params: Record<string, unknown>, { signal, context, onUpdate }: OperatorRunOptions): Promise<OperatorResult> => {
    const env = await environmentFor(apart);
    if (closed || signal.aborted) return answer(`${name} was stopped before it began: nothing was made`, true);
    // Last before the process is started, with nothing awaited between.
    const held = heldBy(name, cwd);
    if (held) return answer(held, false);
    const { command, args } = ownRuntime([...(apart.memoryMb ? [`--max-old-space-size=${apart.memoryMb}`] : []), CHILD, String(process.pid)]);
    const child = spawn(command, args, {
      cwd, env, stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true,
      // The leader of a group, which is ended whole. (On Windows it would open a console, and a tree is ended by its root.)
      detached: process.platform !== "win32",
    });
    const send = (message: ToRun) => { if (child.connected) child.send(message, () => undefined); };
    let said = "";
    for (const stream of [child.stdout!, child.stderr!]) {
      stream.setEncoding("utf8").on("data", (text: string) => {
        process.stderr.write(text);
        said = (said + text).slice(-MOST_SAID);
      });
    }

    const changed = new Map<string, string>();
    let result: OperatorResult | null = null;
    let failed: string | null = null;
    let broke: string | null = null;
    let begun = false;
    let ended = false;
    let unheard = false;
    let ending: Promise<void> | null = null;
    /** End it with all under it: from here it says nothing more. */
    const end = () => (ending ??= child.pid === undefined ? Promise.resolve() : endTree(child.pid));

    /** When it last said that it is putting files in place. A "no" after it takes nothing back: between two files it holds none, and the next may be begun. */
    let placing = 0;
    child.on("message", (message: FromRun) => {
      if ("ready" in message) {
        if (signal.aborted) return;
        begun = true;
        send({ go: true });
      } else if ("update" in message) onUpdate(message.update);
      else if ("placed" in message) {
        const [path, unit, revision] = message.placed;
        changed.set(`${unit ? `${unit.channel}/${unit.series}/${unit.episode}` : ""}/${path}`, path);
        context.placed?.(path, unit, revision);
      } else if ("recovered" in message) context.recovered?.(message.recovered);
      else if ("lost" in message) context.lost?.(message.lost);
      else if ("asset" in message) context.asset?.(message.asset);
      else if ("log" in message) log(...message.log);
      else if ("placing" in message) { if (message.placing) placing = Date.now(); }
      else {
        if ("answer" in message) result = message.answer;
        else if ("broke" in message) broke ??= message.broke;
        else failed = message.failed;
        void end();
      }
    });

    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      // Nothing of the tool has run: there is nothing to wait for.
      if (!begun) return void end();
      send({ stop: true });
      const from = Date.now();
      const look = () => {
        if (ended || result || failed !== null || broke !== null) return;
        const now = Date.now();
        if (now - from < (now - placing < ANSWER_MS ? STOP_PLACING_MS : STOP_MS) - ASK_MS) {
          send({ placing: true });
          timer = setTimeout(() => {
            // The time this process was kept from its turn, neither asking nor reading, is not the run's silence.
            const kept = Date.now() - now - ASK_MS;
            placing = Math.min(Date.now(), placing + Math.max(0, kept));
            // A timer comes before what waits on the pipe: that is read first, and then judged.
            setImmediate(look);
          }, ASK_MS);
          return;
        }
        unheard = true;
        void end();
      };
      look();
    };

    const over = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once("error", (error) => {
        failed ??= error.message;
        if (child.pid === undefined) resolve({ code: null, signal: null });
      });
      child.once("exit", (code, killedBy) => {
        // What it had started and left is ended with it.
        endGroup(child.pid!);
        // What it had said before it ended is read to its end.
        if (!child.connected) resolve({ code, signal: killedBy });
        else {
          const last = setTimeout(() => resolve({ code, signal: killedBy }), 1_000);
          child.once("disconnect", () => { clearTimeout(last); resolve({ code, signal: killedBy }); });
        }
      });
    });
    live.set(child, over.then(() => undefined));
    signal.addEventListener("abort", stop, { once: true });
    send({ run: { ...(extension ? { extension } : {}), cwd, name, params, context: { origin: context.origin, actor: context.actor, correlationId: context.correlationId } } });

    const how = await over;
    ended = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    await ending;
    live.delete(child);

    if (result) return result;
    if (!begun && signal.aborted) return answer(`${name} was stopped before it began: nothing was made`, true);
    const why = failed !== null ? `${name} could not be run in a process of its own: ${failed}`
      : broke !== null ? `${name} broke before it answered: ${broke}`
      : unheard ? `${name} was stopped: it did not end by itself in time, and was ended with all it had started`
      : closed ? `${name} was stopped with the gateway`
      : deathOf(name, { ...how, said, memoryMb: apart.memoryMb });
    const left = leftInUnit(changed, why);
    return answer(left ? `${why}. ${left}` : why, unheard || (closed && failed === null && broke === null));
  };

  return {
    async run(apart, name, params, options) {
      if (!(await turn(options.signal, () => options.onUpdate({ text: `${name} waits: ${AT_ONCE} tools that take the machine are at work` })))) {
        return answer(`${name} was stopped before it began: nothing was made`, true);
      }
      try {
        return await perform(apart, name, params, options);
      } catch (error) {
        return answer(`${name} could not be run in a process of its own: ${error instanceof Error ? error.message : String(error)}`, false);
      } finally {
        release();
      }
    },
    async close() {
      closed = true;
      for (const next of queue.splice(0)) next(false);
      await Promise.all([...live].map(async ([child, over]) => {
        if (child.pid !== undefined) await endTree(child.pid);
        await over;
      }));
    },
  };
}
