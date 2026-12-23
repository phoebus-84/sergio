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
export function runBy(): Required<Pick<ChangeBy, "origin" | "writer" | "correlationId">> {
  const run = storage.getStore();
  return { origin: run?.origin ?? "agent", writer: run?.actor ?? "pi", correlationId: run?.correlationId ?? newStepId() };
}

type Registers = { registerTool(tool: { execute: (...args: never[]) => unknown }): unknown };

/** The extension's API, with every tool it registers run as a run: the one in progress, or the agent's, one a call. */
export function stepPerCall<T extends object>(api: T): T {
  const registerTool = (tool: { execute: (...args: never[]) => unknown }) => (api as unknown as Registers).registerTool({
    ...tool,
    execute(...args: never[]) {
      const call = () => tool.execute(...args);
      return storage.getStore() ? call() : withRunContext({ origin: "agent", actor: "pi", correlationId: newStepId() }, call);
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
