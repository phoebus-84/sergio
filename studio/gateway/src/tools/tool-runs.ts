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
// them, and past MAX_ENDED ended ones the oldest go; each is held up to a size
// (MAX_SIZE), and says what was cut. What stays is what the
// tool wrote, and one line in the unit's journal when a run ends, with what
// was sent. A run that ends while the gateway stops is waited for, a while.
// ---------------------------------------------------------------------------

import type { FastifyBaseLogger } from "fastify";
import { assetsAsked, noted, runName, waitsForApproval } from "@studio/agent/mcp/made-assets.mjs";
import { keepTexts } from "@studio/agent/mcp/run-texts.mjs";
import { MAX_SIZE, asJson, boundedAnswer, boundedUpdate, partsOf, shortened, sizeOf } from "@studio/agent/mcp/answer-size.mjs";
import type { OperatorTool, OperatorTools } from "@studio/agent/mcp/operator.mjs";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { ulid } from "@studio/contracts/src/journal.mjs";
import type { LostFile, RunAsset, ToolRunStartedData } from "@studio/contracts/bindings/ts/journal-event.ts";
import type { Origin, ToolRun, ToolRunResult } from "../contracts/types.js";
import { unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { withoutLibraryPlace } from "../errors/index.js";
import { createEvent, type EventBus } from "../events/bus.js";
import { journalEdit } from "../journal/edits.js";

/** Updates a run keeps: the latest. */
export const MAX_UPDATES = 500;
/** Ended runs the gateway keeps, of every unit together: the latest. */
export const MAX_ENDED = 200;
/** Ended runs of read-only tools it keeps, apart from the others: a panel asks for its choices each time it opens. */
export const MAX_ENDED_READS = 20;
/** The most files a run that did not complete names in its line (`partial`), of those kept for it (`recovered`) and of those that are nowhere (`lost`). */
const MAX_PARTIAL = 20;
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
  /** What a run put aside and what it cost, by its unit's ledger (ADR-0105). */
  moneyOf?: (ref: UnitRef, run: string) => Promise<Pick<ToolRun, "reserved" | "settled">>;
  /** What a tool answered, with what the gateway adds to it: the address of each result's preview (ADR-0109). */
  named?: (tool: string, details: unknown) => Promise<unknown>;
}

interface Held {
  ref: UnitRef;
  run: ToolRun;
  /** The assets it is asked to make, by their place, each with its prompt once it is kept (ADR-0105). */
  assets: Map<string, RunAsset>;
  /** What its lines say was sent. */
  sent: Pick<ToolRunStartedData, "params" | "left">;
  controller: AbortController;
  /** The size of each update kept, in the order of `run.updates`, and their sum. */
  sizes: number[];
  size: number;
  /** Resolved once the run ended, its journal line written and its event said. */
  ended: Promise<void>;
}

/** Say of a run that something of it was too large to keep, in the order the contract names them. */
function markCut(run: ToolRun, what: ToolRun["cut"][number]): void {
  if (!run.cut.includes(what)) run.cut = (["updates", "content", "details"] as const).filter((each) => each === what || run.cut.includes(each));
}

/** A result up to its size, the run told what was cut: here, or by a tool that ran apart, before it came (`cut`). */
function boundedResult(run: ToolRun, result: ToolRunResult, already: readonly ("content" | "details")[] | undefined): ToolRunResult {
  const { cut, ...kept } = already ? { ...result, cut: already } : boundedAnswer(result);
  for (const what of cut) markCut(run, what);
  return kept as ToolRunResult;
}

const wordsOf = (content: readonly { type: string; [key: string]: unknown }[]): string =>
  content.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n").trim();

/** The id of a run not started yet: for who must note it first (ADR-0103). */
export const newRunId = (): string => `run_${ulid()}`;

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

  /** The runs in progress on the unit, latest first, but for those of read-only tools, which may run as often as they are asked. */
  running(ref: UnitRef): ToolRun[] {
    return this.of(ref).filter((run) => run.state === "running" && !run.readOnly);
  }

  /** The assets a run in progress is asked to make, as far as its tool has said; null when no such run is. */
  assetsOf(id: string): RunAsset[] | null {
    const held = this.runs.get(id);
    return held?.run.state === "running" ? [...held.assets.values()] : null;
  }

  /**
   * Start `tool` on the unit. `sent` is what the person sent, kept and
   * journaled; `params` what the tool is called with. The caller has asked
   * `running` in the same turn of the event loop. `begun` resolves once what
   * was sent is kept and, when it generates an asset, the journal says that
   * it started.
   */
  start(tools: OperatorTools, tool: OperatorTool, ref: UnitRef, origin: Origin, sent: Record<string, unknown>, params: Record<string, unknown>, id = newRunId()): { run: ToolRun; begun: Promise<void>; ended: Promise<void> } {
    const run: ToolRun = {
      id,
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
      cut: [],
      result: null,
      error: null,
      reserved: null,
      settled: null,
    };
    const asked = assetsAsked(tool.name, sent);
    const assets = new Map<string, RunAsset>(asked.flatMap(({ asset, kind }) => (asset === null ? [] : [[asset, { asset, kind }] as const])));
    const held: Held = { ref, run, assets, sent: { params: sent }, controller: new AbortController(), sizes: [], size: 0, ended: Promise.resolve() };
    this.runs.set(run.id, held);
    this.say("tool-run.started", run, { kind: run.kind, readOnly: run.readOnly, origin, startedAt: run.startedAt });
    let begin!: () => void;
    const begun = new Promise<void>((resolve) => { begin = resolve; });
    const work = async () => {
      await this.keepSent(held);
      const said = asked.length > 0 ? await this.sayStarted(held) : false;
      begin();
      await this.perform(tools, held, params, said);
    };
    // One that generates holds its name, as the agent's do (ADR-0105): whoever would put another result in place, in any process, sees it at work.
    held.ended = (asked.length > 0 ? this.whileHeld(run.id, work) : work()).finally(begin);
    return { run, begun, ended: held.ended };
  }

  /** Do the run's work with its name held; when the name cannot be, the work is done all the same. */
  private async whileHeld(id: string, work: () => Promise<void>): Promise<void> {
    let entered = false;
    try {
      await withNameHeld(this.options.root, runName(id), () => { entered = true; return work(); }, () => new Error("held"));
    } catch (error) {
      if (entered) throw error;
      await work();
    }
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

  /** Keep what was sent and is too long for a line (ADR-0105). Not of a read-only tool, which writes no file: its line has all of it, as it was. */
  private async keepSent(held: Held): Promise<void> {
    const { ref, run } = held;
    const dir = run.readOnly ? null : unitFolder(this.options.root, ref);
    if (!dir) return;
    held.sent = await keepTexts(dir, { tool: run.tool, params: run.params, run: run.id }, {
      origin: run.origin, writer: "gateway", correlationId: run.id, warn: (message) => this.options.log.warn(message),
    });
  }

  /** The first line of a run that generates an asset: its place among the unit's generations (ADR-0105). Whether it was written. */
  private sayStarted({ ref, run, assets, sent }: Held): Promise<boolean> {
    return journalEdit(this.options.root, ref, {
      type: "tool-run-started", data: { tool: run.tool, origin: run.origin, ...sent, ...(assets.size > 0 ? { assets: [...assets.values()] } : {}) },
    }, this.options.log, run.id);
  }

  private async perform(tools: OperatorTools, held: Held, params: Record<string, unknown>, started: boolean): Promise<void> {
    const { root, log } = this.options;
    const { ref, run, controller } = held;
    const said = <T>(value: T): T => withoutLibraryPlace(value, root);
    let lastSaid = 0;
    let over = false;
    // The files it changes, in the unit and in the others it goes through, as it changes them.
    const changed = new Set<string>();
    // What it made and could not put there, where the engine keeps it.
    const recovered: string[] = [];
    // And what is nowhere.
    const lost: LostFile[] = [];
    let result: ToolRunResult;
    let failed: boolean;
    let stopped = false;
    let cut: readonly ("content" | "details")[] | undefined;
    try {
      const answer = await tools.run(run.tool, params, {
        signal: controller.signal,
        context: { origin: run.origin, actor: run.origin === "human" ? "human" : "gateway", correlationId: run.id, placed: (path, unit) => { changed.add(!unit || unitKeyOf(unit) === run.unit ? path : `${unitKeyOf(unit)}/${path}`); }, recovered: (path) => { recovered.push(path); }, lost: (file) => { lost.push(file); },
          asset: (asset) => { noted(held.assets, asset); } },
        onUpdate: (update) => {
          // A tool that goes on talking after it ended says nothing of the run any more.
          if (over) return;
          const now = Date.now();
          const text = said(update.text);
          const details = update.details !== undefined ? said(asJson(update.details)) : undefined;
          const { cut, ...words } = update.cut ? { text, ...(details !== undefined ? { details } : {}), cut: true } : boundedUpdate({ text, ...(details !== undefined ? { details } : {}) });
          if (cut) markCut(run, "updates");
          run.updates.push({ at: new Date(now).toISOString(), ...words });
          held.sizes.push(sizeOf(words));
          held.size += held.sizes.at(-1)!;
          while (run.updates.length > MAX_UPDATES || held.size > MAX_SIZE.updates) {
            if (held.size > MAX_SIZE.updates) markCut(run, "updates");
            run.updates.shift();
            held.size -= held.sizes.shift()!;
            run.updatesDropped += 1;
          }
          if (now - lastSaid >= PROGRESS_EVERY_MS) {
            lastSaid = now;
            this.say("tool-run.progress", run, words);
          }
        },
      });
      result = said({ content: partsOf(answer.content), details: asJson(answer.details) } as ToolRunResult);
      failed = answer.isError;
      stopped = answer.stopped;
      cut = answer.cut;
      if (!failed && this.options.named) {
        // Before it is held to its size: what is added is part of it.
        result.details = await this.options.named(run.tool, result.details).catch((err: unknown) => {
          log.warn(`the previews of ${run.tool} on ${run.unit} (${run.id}) could not be named: ${err instanceof Error ? err.message : String(err)}`);
          return result.details;
        });
      }
    } catch (error) {
      const words = { type: "text", text: error instanceof Error ? error.message : String(error) };
      result = said<ToolRunResult>({ content: [words], details: null });
      failed = true;
    }

    // `cancelled` is what became of the run, not what was asked: a tool that
    // gave its result all the same completed, and its files are there; one
    // that broke for another reason failed, and says a stop had been asked.
    const outcome = !failed ? "completed" as const : stopped ? "cancelled" as const : "failed" as const;
    // It answered, and what it answered is that nothing was started: a client reads it in the result, and the history that the run did not go on.
    const waits = failed ? null : waitsForApproval(result.details);
    let error: string | null = null;
    if (failed) {
      const words = wordsOf(result.content) || (outcome === "cancelled" ? "stopped" : "the tool failed and did not say why");
      error = words.length > MAX_SIZE.error ? shortened(words, MAX_SIZE.error) : words;
      if (outcome === "failed") log.warn(`${run.tool} on ${run.unit} (${run.id}) failed: ${error}`);
    }

    // Its line first: whoever reads that a run has ended finds it in the
    // journal. Until then it is running, though nothing it says is taken any more.
    over = true;
    const endedAt = new Date().toISOString();
    await journalEdit(root, ref, {
      type: "tool-run",
      data: { tool: run.tool, origin: run.origin, outcome: waits === null ? outcome : "failed", correlationId: run.id, ...held.sent, ...(waits ? { waitsFor: waits.waitsFor } : {}), ...(started ? { startedAt: run.startedAt } : {}), ...(run.cancelRequestedAt !== null ? { cancelRequestedAt: run.cancelRequestedAt } : {}), ...(error !== null ? { error } : waits !== null ? { error: waits.words } : {}),
        files: changed.size, ...(held.assets.size > 0 ? { assets: [...held.assets.values()] } : {}), ...(failed && changed.size > 0 ? { partial: [...changed].slice(0, MAX_PARTIAL) } : {}),
        ...(recovered.length > 0 ? { recovered: recovered.slice(0, MAX_PARTIAL) } : {}), ...(lost.length > 0 ? { lost: lost.slice(0, MAX_PARTIAL) } : {}) },
      // The event's own id too: the lines of the files the run made carry it there, and the run is of their step (ADR-0088).
    }, log, run.id);
    Object.assign(run, await this.moneyOf(ref, run));
    run.result = boundedResult(run, result, cut);
    run.error = error;
    if (waits) run.waitsFor = waits.waitsFor;
    run.endedAt = endedAt;
    run.state = outcome;
    this.forgetOldest();
    const end = { origin: run.origin, startedAt: run.startedAt, endedAt: run.endedAt };
    if (outcome === "completed") this.say("tool-run.completed", run, end);
    else this.say("tool-run.failed", run, { ...end, state: outcome, error: run.error, cancelRequestedAt: run.cancelRequestedAt });
  }

  /** What the run put aside and what it cost; nulls when the ledger cannot say. */
  private async moneyOf(ref: UnitRef, run: ToolRun): Promise<Pick<ToolRun, "reserved" | "settled">> {
    if (run.readOnly || !this.options.moneyOf) return { reserved: null, settled: null };
    return this.options.moneyOf(ref, run.id).catch((err: unknown) => {
      this.options.log.warn(`what ${run.tool} on ${run.unit} (${run.id}) cost could not be read: ${err instanceof Error ? err.message : String(err)}`);
      return { reserved: null, settled: null };
    });
  }

  private forgetOldest(): void {
    for (const [readOnly, most] of [[false, MAX_ENDED], [true, MAX_ENDED_READS]] as const) {
      const ended = [...this.runs.values()].filter(({ run }) => run.state !== "running" && run.readOnly === readOnly);
      for (const held of ended.slice(0, Math.max(0, ended.length - most))) this.runs.delete(held.run.id);
    }
  }

  private say(type: string, run: ToolRun, data: Record<string, unknown>): void {
    this.options.bus.publish(createEvent("pipeline", type, { unit: run.unit, run: run.id, tool: run.tool, ...data }, run.unit));
  }
}
