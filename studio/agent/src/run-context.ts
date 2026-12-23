// ---------------------------------------------------------------------------
// Who runs a tool, and in which run (ADR-0085)
// ---------------------------------------------------------------------------
// A tool's `execute` says nothing of who asked: the agent does, always, until
// the gateway runs one for the operator. The host that runs a tool puts this
// around `execute`, and whatever the tool calls reads it, however deep and
// after however many awaits, with no signature changed: the spend ledger its
// actor, and whoever writes a file its origin and its run.
//
// Absent (Pi, the MCP server, `npm run studio:tool`) means what it always
// has: the agent, whose actor in the journal is `pi`. Each call it makes is a
// run of its own all the same: `stepPerCall` gives it an id, so that the files
// one call makes are one step in the history (ADR-0088).
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import type { JournalActor } from "@studio/contracts/src/journal.mjs";
import { newStepId, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";

export interface RunContext {
  /** Whose request it is: a person's, or the agent's. */
  origin: "human" | "agent";
  /** Who a journal line written during the run names as its actor. */
  actor: JournalActor;
  /** The run's id: what ties together the files, the spends and the journal line of one run. */
  correlationId: string;
  /** Stops the run: a file another change holds is then not waited for. */
  signal?: AbortSignal | undefined;
  /** Told of each file the run changed, once it is. */
  placed?: ChangeBy["placed"];
  /** Told of each file the run made and could not put in its unit, where it is kept. */
  recovered?: ChangeBy["recovered"];
}

const storage = new AsyncLocalStorage<Readonly<RunContext>>();

/** Run `work` with `context` around it. */
export function withRunContext<T>(context: RunContext, work: () => T): T {
  return storage.run(Object.freeze({ ...context }), work);
}

/** The run in progress here, or undefined when nobody said (the agent's own call). */
export function runContext(): Readonly<RunContext> | undefined {
  return storage.getStore();
}

/** Who a journal line written now names: the run's actor, `pi` when nobody said. */
export function runActor(): JournalActor {
  return storage.getStore()?.actor ?? "pi";
}

/** The run a journal line written now is part of; undefined when nobody said. */
export function runStep(): string | undefined {
  return storage.getStore()?.correlationId;
}

/**
 * Who a file written now is written for, and the run it is part of: what a
 * tool hands to whatever writes for it. A step of its own when no run is in
 * progress: ask once in a call, and hand the same to all of it.
 */
export function runBy(): Required<Pick<ChangeBy, "origin" | "writer" | "correlationId">> & Pick<ChangeBy, "signal" | "placed" | "recovered" | "run"> {
  const run = storage.getStore();
  const step = run?.correlationId ?? newStepId();
  return {
    // A run's id is made by the host that runs it, never sent by a client: it can name a folder.
    origin: run?.origin ?? "agent", writer: run?.actor ?? "pi", correlationId: step, run: step,
    ...(run?.recovered ? { recovered: run.recovered } : {}),
    ...(run?.signal ? { signal: run.signal } : {}), ...(run?.placed ? { placed: run.placed } : {}),
  };
}

/** The most files a failed run names: the history has them all, under its step. */
const NAMED = 12;

/**
 * What a run that failed had already put in the unit, in words: null when
 * nothing, or when the failure says it. Each stays, in the history, so a
 * failure that does not say so leaves half a step nobody knows of (ADR-0088).
 */
function stillThere(changed: ReadonlyMap<string, string>, said: string): string | null {
  const unsaid = [...changed.values()].filter((path) => !said.includes(path));
  if (unsaid.length === 0) return null;
  const more = unsaid.length > NAMED ? ` and ${unsaid.length - NAMED} more` : "";
  return `What it had already changed in the unit stays, and is in its history: ${unsaid.slice(0, NAMED).join(", ")}${more}`;
}

interface Answer { isError?: boolean; content?: { type: string; text?: string }[] }

/** Run one call of a tool as a run: files counted, and a failure made to say what it leaves. */
async function asRun(context: RunContext, call: () => unknown): Promise<unknown> {
  const changed = new Map<string, string>();
  const placed: NonNullable<ChangeBy["placed"]> = (path, unit) => {
    changed.set(`${unit ? `${unit.channel}/${unit.series}/${unit.episode}` : ""}/${path}`, path);
    context.placed?.(path, unit);
  };
  return withRunContext({ ...context, placed }, async () => {
    try {
      const answer = await call() as Answer | undefined;
      if (!answer?.isError) return answer;
      const left = stillThere(changed, (answer.content ?? []).map((part) => part.text ?? "").join("\n"));
      return left ? { ...answer, content: [...(answer.content ?? []), { type: "text", text: left }] } : answer;
    } catch (error) {
      const left = error instanceof Error ? stillThere(changed, error.message) : null;
      if (left) (error as Error).message += `. ${left}`;
      throw error;
    }
  });
}

type Registers = { registerTool(tool: { execute: (...args: never[]) => unknown }): unknown };

/** The extension's API, with every tool it registers run as a run: the one in progress, or the agent's, one a call; and its failure says what it leaves. */
export function stepPerCall<T extends object>(api: T): T {
  const registerTool = (tool: { execute: (...args: never[]) => unknown }) => (api as unknown as Registers).registerTool({
    ...tool,
    execute(...args: never[]) {
      const signal = (args as unknown[])[2];
      const run = storage.getStore() ?? { origin: "agent", actor: "pi", correlationId: newStepId() } as const;
      return asRun({ ...run, ...(signal instanceof AbortSignal ? { signal } : {}) }, () => tool.execute(...args));
    },
  });
  return new Proxy(api, {
    get: (target, name) => {
      if (name === "registerTool") return registerTool;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
