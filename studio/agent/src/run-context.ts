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
import { load as loadYaml } from "js-yaml";
import type { RunAsset } from "@studio/contracts/bindings/ts/journal-event.ts";
import type { JournalActor } from "@studio/contracts/src/journal.mjs";
import { readsSettingsBy } from "@studio/contracts/src/budget-said.mjs";
// Loaded, it says the judge of who may change who decides in a film (ADR-0136), which the doors ask.
import "@studio/runtime/who-decides";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { newStepId, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import { hearingRefusals, refusalSaid, refusedAs, withCode } from "./coded-refusal.js";
import { alsoSaying, answeringFor, paidSinks, wordsOf, type Answer } from "./paid-work.js";

// What a tool writes is judged by what it says of a budget (ADR-0115), read as the ledger reads it (./spend.ts): in
// every process that has a tool, as each is registered through here.
readsSettingsBy((text) => loadYaml(text));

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
  recovered?: ((path: string) => void) | undefined;
  /** Told of each thing the run made, or a provider made for it, that is nowhere: with what the provider gave to fetch it again, where it gave something. */
  lost?: ((file: LostFile) => void) | undefined;
  /** Told of each asset the run is asked to make, once the text it is made from is kept (ADR-0105). */
  asset?: ((asset: RunAsset) => void) | undefined;
}

/** Something made that could be kept nowhere, or was never fetched. */
export interface LostFile {
  /** What it is: the path it was to have in its unit, or its name. */
  file: string;
  /** The provider's id of the request that made it. */
  requestId?: string;
  /** Where the provider has it. */
  address?: string;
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
export function runBy(): Required<Pick<ChangeBy, "origin" | "writer" | "correlationId">> & Pick<ChangeBy, "signal" | "placed" | "recovered" | "lost" | "run"> {
  const run = storage.getStore();
  const step = run?.correlationId ?? newStepId();
  return {
    // A run's id is made by the host that runs it, never sent by a client: it can name a folder.
    origin: run?.origin ?? "agent", writer: run?.actor ?? "pi", correlationId: step, run: step,
    ...(run?.signal ? { signal: run.signal } : {}), ...(run?.placed ? { placed: run.placed } : {}),
    // What a run puts, keeps and loses is what it answers for (paid-work.ts).
    ...paidSinks(),
  };
}

/** The most files a failed run names: the history has them all, under its step. */
const NAMED = 12;

/**
 * What a run that failed had already put in the unit, in words: null when
 * nothing, or when the failure says it. Each stays, in the history, so a
 * failure that does not say so leaves half a step nobody knows of (ADR-0088).
 */
export function leftInUnit(changed: ReadonlyMap<string, string>, said: string): string | null {
  const unsaid = [...changed.values()].filter((path) => !said.includes(path));
  if (unsaid.length === 0) return null;
  const more = unsaid.length > NAMED ? ` and ${unsaid.length - NAMED} more` : "";
  return `What it had already changed in the unit stays, and is in its history: ${unsaid.slice(0, NAMED).join(", ")}${more}`;
}

/** Run one call of a tool as a run: its files counted, what is made for it answered for (paid-work.ts), and a failure made to say what it leaves, and the code of what refused it. */
async function asRun(context: RunContext, call: () => unknown): Promise<unknown> {
  const changed = new Map<string, string>();
  const placed: NonNullable<ChangeBy["placed"]> = (path, unit, revision) => {
    changed.set(`${unit ? `${unit.channel}/${unit.series}/${unit.episode}` : ""}/${path}`, path);
    context.placed?.(path, unit, revision);
  };
  return withRunContext({ ...context, placed }, () => hearingRefusals(() => answeringFor(async () => {
    try {
      const answer = await call() as (Answer & { details?: unknown }) | undefined;
      if (!answer?.isError) return answer;
      const refusal = refusalSaid(wordsOf(answer));
      const [first, ...rest] = answer.content ?? [];
      const coded = refusal && first ? { ...answer, content: [{ ...first, text: withCode(first.text ?? "", refusal) }, ...rest], details: { ...(answer.details as object | undefined), ...refusal } } : answer;
      const left = leftInUnit(changed, wordsOf(answer));
      return left ? alsoSaying(coded, left) : coded;
    } catch (error) {
      const refusal = error instanceof Error ? refusalSaid(error.message, error) : null;
      if (refusal) refusedAs(error as Error, refusal);
      const left = error instanceof Error ? leftInUnit(changed, error.message) : null;
      if (left) (error as Error).message += `. ${left}`;
      throw error;
    }
  })));
}

/**
 * Tools that take a look of their own as they write (`inOneGo`), all they
 * write: one before it would be asked for in vain, of every project there is.
 * What a tool wrote without one would be refused, and so found (contracts doors.mjs).
 */
const LOOKING_THEMSELVES = new Set(["pva_create_channel", "pva_create_series", "pva_create_episode", "pva_create_film", "pva_create_scene", "pva_create_shot", "pva_apply_style", "pva_save_style"]);

type Registers = { registerTool(tool: { execute: (...args: never[]) => unknown }): unknown };

/** The extension's API, with every tool it registers run as a run: the one in progress, or the agent's, one a call; and its failure says what it leaves. */
export function stepPerCall<T extends object>(api: T, library?: () => string): T {
  const registerTool = (tool: { name?: string; execute: (...args: never[]) => unknown }) => (api as unknown as Registers).registerTool({
    ...tool,
    execute(...args: never[]) {
      const signal = (args as unknown[])[2];
      const run = storage.getStore() ?? { origin: "agent", actor: "pi", correlationId: newStepId() } as const;
      return asRun({ ...run, ...(signal instanceof AbortSignal ? { signal } : {}) }, () => askedThrough({ by: run.origin, entry: tool.name ?? "a tool", step: run.correlationId, writer: run.actor }, () => {
        const root = library?.();
        // What the tool writes at once is asked for by the look taken here (contracts doors.mjs).
        return root === undefined || LOOKING_THEMSELVES.has(tool.name ?? "") ? tool.execute(...args) : atTheDoors(root, () => tool.execute(...args));
      }));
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
