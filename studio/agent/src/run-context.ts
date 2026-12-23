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
// has: the agent, whose actor in the journal is `pi`, and no run to name.
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import type { JournalActor } from "@studio/contracts/src/journal.mjs";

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
