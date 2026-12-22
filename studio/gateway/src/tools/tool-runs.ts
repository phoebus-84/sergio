// ---------------------------------------------------------------------------
// The tools the operator runs, in this process (ADR-0085)
// ---------------------------------------------------------------------------
// The gateway hosts the agent's own tools (@studio/agent/mcp/operator.mjs) and
// calls the `execute` the agent calls: it carries the request there and keeps
// what the tool says, and produces nothing itself (ADR-0027, ADR-0048). The
// tools are loaded once, at the first request that needs them: a gateway whose
// operator runs none pays nothing for them.
//
// The runs live here, in memory, as a film's renders do: a restart forgets
// them, and past MAX_ENDED ended ones the oldest go. What stays is what the
// tool wrote, and one line in the unit's journal when a run ends, with what
// was sent. A run that ends while the gateway stops is waited for, a while.
// ---------------------------------------------------------------------------

import type { FastifyBaseLogger } from "fastify";
import type { OperatorTool, OperatorTools } from "@studio/agent/mcp/operator.mjs";
import { ulid } from "@studio/contracts/src/journal.mjs";
import type { Origin, ToolRun, ToolRunResult } from "../contracts/types.js";
import { unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { withoutLibraryPlace } from "../errors/index.js";
import { createEvent, type EventBus } from "../events/bus.js";
import { journalEdit } from "../journal/edits.js";

/** Updates a run keeps: the latest. */
export const MAX_UPDATES = 500;
/** Ended runs the gateway keeps, of every unit together: the latest. */
export const MAX_ENDED = 200;
/** At most four progress events a second for one run: each subscriber redraws on every one. */
const PROGRESS_EVERY_MS = 250;
/** How long a stop waits for runs asked to stop. */
const STOP_WAIT_MS = 10_000;

export interface ToolRunsOptions {
  /** The library the gateway serves. */
  root: string;
  bus: EventBus;
  log: Pick<FastifyBaseLogger, "warn" | "error" | "info">;
  /** Load the tools: called once, at the first need, and again after it failed. */
  open: () => Promise<OperatorTools>;
}

interface Held {
  ref: UnitRef;
  run: ToolRun;
  controller: AbortController;
  /** Resolved once the run ended, its journal line written and its event said. */
  ended: Promise<void>;
}

/** `value` as JSON carries it: what a tool gives may hold what JSON does not. */
function asJson(value: unknown): unknown {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

const wordsOf = (content: readonly { type: string; [key: string]: unknown }[]): string =>
  content.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n").trim();

export class ToolRuns {
  private readonly runs = new Map<string, Held>();
  private opening: Promise<OperatorTools> | null = null;
  private stopping = false;

  constructor(private readonly options: ToolRunsOptions) {}

  /** The gateway is stopping: no run starts. */
  get closed(): boolean {
    return this.stopping;
  }

  /** The tools, loaded at the first call. Rejects when they cannot be: asked again, it tries again. */
  tools(): Promise<OperatorTools> {
    if (this.stopping) return Promise.reject(new Error("the gateway is stopping"));
    if (!this.opening) {
      const opening = this.options.open();
      this.opening = opening;
      opening.catch(() => {
        if (this.opening === opening) this.opening = null;
      });
    }
    return this.opening;
  }

  /** The unit's runs held, latest first. */
  of(ref: UnitRef): ToolRun[] {
    const key = unitKeyOf(ref);
    return [...this.runs.values()].filter((held) => held.run.unit === key).map((held) => held.run).reverse();
  }

  get(ref: UnitRef, id: string): ToolRun | null {
    const run = this.runs.get(id)?.run;
    return run && run.unit === unitKeyOf(ref) ? run : null;
  }

  /** The run of this tool in progress on the unit, if there is one. */
  running(ref: UnitRef, tool: string): ToolRun | null {
    return this.of(ref).find((run) => run.tool === tool && run.state === "running") ?? null;
  }

  /**
   * Start `tool` on the unit. `sent` is what the person sent, kept and
   * journaled; `params` what the tool is called with. The caller has asked
   * `running` in the same turn of the event loop.
   */
  start(tools: OperatorTools, tool: OperatorTool, ref: UnitRef, origin: Origin, sent: Record<string, unknown>, params: Record<string, unknown>): { run: ToolRun; ended: Promise<void> } {
    const run: ToolRun = {
      id: `run_${ulid()}`,
      unit: unitKeyOf(ref),
      tool: tool.name,
      kind: tool.kind,
      readOnly: tool.readOnly,
      origin,
      params: sent,
      state: "running",
      startedAt: new Date().toISOString(),
      endedAt: null,
      cancelRequestedAt: null,
      updates: [],
      updatesDropped: 0,
      result: null,
      error: null,
    };
    const held: Held = { ref, run, controller: new AbortController(), ended: Promise.resolve() };
    this.runs.set(run.id, held);
    this.say("tool-run.started", run, { kind: run.kind, readOnly: run.readOnly, origin, startedAt: run.startedAt });
    held.ended = this.perform(tools, held, params);
    return { run, ended: held.ended };
  }

  /** Ask a run to stop: its tool is told by its signal, and ends when it does. */
  cancel(run: ToolRun): void {
    run.cancelRequestedAt ??= new Date().toISOString();
    this.runs.get(run.id)?.controller.abort();
  }

  /**
   * The gateway stops: no run starts, those in progress are asked to stop and
   * waited for a while, then what the tools keep in this process is closed (a
   * rented machine is stopped and settled, which waits for its own).
   */
  async stop(): Promise<void> {
    this.stopping = true;
    const live = [...this.runs.values()].filter((held) => held.run.state === "running");
    for (const held of live) this.cancel(held.run);
    if (live.length > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all(live.map((held) => held.ended)),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, STOP_WAIT_MS); }),
      ]);
      clearTimeout(timer);
      for (const { run } of live) {
        if (run.state === "running") this.options.log.warn(`${run.tool} on ${run.unit} (${run.id}) had not stopped when the gateway did: its journal has no line of it`);
      }
    }
    const tools = await this.opening?.catch(() => null);
    await tools?.close();
  }

  private async perform(tools: OperatorTools, { ref, run, controller }: Held, params: Record<string, unknown>): Promise<void> {
    const { root, log } = this.options;
    const said = <T>(value: T): T => withoutLibraryPlace(value, root);
    let lastSaid = 0;
    let result: ToolRunResult;
    let failed: boolean;
    try {
      const answer = await tools.run(run.tool, params, {
        signal: controller.signal,
        context: { origin: run.origin, actor: run.origin === "human" ? "human" : "gateway", correlationId: run.id },
        onUpdate: (update) => {
          // A tool that goes on talking after it ended says nothing of the run any more.
          if (run.state !== "running") return;
          const now = Date.now();
          const words = { text: said(update.text), ...(update.details !== undefined ? { details: said(asJson(update.details)) } : {}) };
          run.updates.push({ at: new Date(now).toISOString(), ...words });
          if (run.updates.length > MAX_UPDATES) {
            run.updates.shift();
            run.updatesDropped += 1;
          }
          if (now - lastSaid >= PROGRESS_EVERY_MS) {
            lastSaid = now;
            this.say("tool-run.progress", run, words);
          }
        },
      });
      const content = asJson(answer.content ?? []);
      result = said({ content: Array.isArray(content) ? content : [], details: asJson(answer.details) } as ToolRunResult);
      failed = answer.isError;
    } catch (error) {
      const words = { type: "text", text: error instanceof Error ? error.message : String(error) };
      result = said<ToolRunResult>({ content: [words], details: null });
      failed = true;
    }

    run.endedAt = new Date().toISOString();
    run.result = result;
    // `cancelled` is what became of the run, not what was asked: a tool that
    // gave its result all the same completed, and its files are there.
    const outcome = !failed ? "completed" as const : run.cancelRequestedAt !== null ? "cancelled" as const : "failed" as const;
    run.state = outcome;
    if (failed) {
      run.error = wordsOf(result.content) || (outcome === "cancelled" ? "stopped" : "the tool failed and did not say why");
      if (outcome === "failed") log.warn(`${run.tool} on ${run.unit} (${run.id}) failed: ${run.error}`);
    }
    this.forgetOldest();

    await journalEdit(root, ref, {
      type: "tool-run",
      data: { tool: run.tool, origin: run.origin, outcome, correlationId: run.id, params: run.params, ...(run.error !== null ? { error: run.error } : {}) },
    }, log);
    const end = { origin: run.origin, startedAt: run.startedAt, endedAt: run.endedAt };
    if (outcome === "completed") this.say("tool-run.completed", run, end);
    else this.say("tool-run.failed", run, { ...end, state: outcome, error: run.error });
  }

  private forgetOldest(): void {
    const ended = [...this.runs.values()].filter((held) => held.run.state !== "running");
    for (const held of ended.slice(0, Math.max(0, ended.length - MAX_ENDED))) this.runs.delete(held.run.id);
  }

  private say(type: string, run: ToolRun, data: Record<string, unknown>): void {
    this.options.bus.publish(createEvent("pipeline", type, { unit: run.unit, run: run.id, tool: run.tool, ...data }, run.unit));
  }
}
