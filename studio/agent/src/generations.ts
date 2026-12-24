// ---------------------------------------------------------------------------
// What a run says of the assets it was asked for (ADR-0105)
// ---------------------------------------------------------------------------
// Two things put round every tool where it is registered, so that none can
// leave them out, and no tool changes for them.
//
// `keepingPrompts`: the text a generating tool is given is put in the unit as
// the asset's prompt (`prompts/<asset>.txt`) when the run starts, before any
// provider is asked: a run that fails, or is stopped, has its version all the
// same. It is the run's own change, in its step; a text the file holds
// already makes no version. It is put after the names of the unit are held,
// and stops no run: a prompt that cannot be kept is said in the log, and the
// run's line does not name it.
//
// `journalingRuns`: the agent's call of a making tool leaves the `tool-run`
// line a person's run leaves, with the same words, in the same journal. A
// person's is written by the gateway, which runs it; so is nothing here when
// a run is in progress already. One that generates an asset has a line when
// it starts too (`tool-run-started`), so that it is known from its first
// moment, whether or not it writes or pays. And while it works, a name is held
// for its id (`withNameHeld`), for a reader to tell a run at work from one
// that died: a process held for longer than the name's lease (30 s) reads as
// gone until it goes on.
//
// Which tools, and what each is asked for, is ../mcp/made-assets.mjs.
// ---------------------------------------------------------------------------

import { statSync } from "node:fs";
import { join } from "node:path";
import type { RunAsset, ToolRunData, WaitsFor } from "@studio/contracts/bindings/ts/journal-event.ts";
import { journalChange, revisionOf } from "@studio/contracts/src/file-history.mjs";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { revisionOfFile } from "@studio/contracts/src/file-revisions.mjs";
import { promptPathOf, type AssetKind } from "@studio/contracts/src/generation-assets.mjs";
import { JOURNAL_RELATIVE_PATH, ulid, type EpisodeRef } from "@studio/contracts/src/journal.mjs";
import { SELF, episodePath } from "@studio/contracts/src/layout.mjs";
import { newStepId, placeOutputs } from "@studio/contracts/src/unit-outputs.mjs";
import { MAX_SIZE, shortened, withoutLibraryPlace } from "../mcp/answer-size.mjs";
import { MAKING_TOOLS, assetsAsked, generates, noted, runName, waitsForApproval } from "../mcp/made-assets.mjs";
import { keepTexts } from "../mcp/run-texts.mjs";
import { wordsOf } from "./paid-work.js";
import { runBy, runContext, withRunContext, type LostFile } from "./run-context.js";
import { saysStopped } from "./stopped.js";
import { writePlace } from "./trust-guards.js";

/** The most files a line names of those a run left, kept elsewhere or lost: as the gateway's. */
const MOST_NAMED = 20;
/** How long a prompt waits for its file when another change holds it: a run is not kept from its work for it. */
const PROMPT_WAIT_MS = 5_000;

/** The names of a unit a tool takes, which its line leaves out: the journal is the unit's. */
const UNIT_WORDS = ["channel", "series", "episode", "film", "scene", "shot"];

type Tool = { name?: string; execute: (...args: never[]) => unknown };
type Registers = { registerTool(tool: Tool): unknown };

/**
 * The unit a call names, when it is there and a tool may write in it; null for
 * a source, a channel or a series, which have no journal, and for one the
 * guard a tool is held by refuses (its folder, or its journal's, is a link out
 * of the library): what a tool is refused is not written for it either.
 */
export async function unitAsked(libraryRoot: string, params: Record<string, unknown>): Promise<{ ref: EpisodeRef; dir: string } | null> {
  if (params.source !== undefined) return null;
  const word = (value: unknown): string | null => (value === undefined ? SELF : typeof value === "string" ? value : null);
  const [channel, series, episode] = params.film === undefined
    ? [params.channel, params.series, params.episode].map(word)
    : [params.film, params.scene, params.shot].map(word);
  if (!channel || !series || !episode || channel === SELF) return null;
  try {
    const dir = episodePath(libraryRoot, channel, series, episode);
    if (!statSync(dir).isDirectory()) return null;
    await writePlace(libraryRoot, dir, join(dir, JOURNAL_RELATIVE_PATH));
    return { ref: { channel, series, episode }, dir };
  } catch {
    return null; // no unit's name, nothing there, or not a tool's to write in: the tool refuses it
  }
}

/** What an asset is asked with. */
type Said = { asset: string | null; kind?: AssetKind | undefined; text?: string | undefined; code?: string | undefined };

/** Say to the run in progress the assets it makes, their texts kept first in the unit at `dir`. Never throws. */
export async function sayAssets(libraryRoot: string, dir: string, asked: readonly Said[]): Promise<void> {
  const run = runContext();
  if (!run) return;
  for (const { asset, kind, text, code } of asked) {
    if (asset === null) continue;
    let prompt: RunAsset["prompt"];
    try {
      if (code !== undefined) prompt = { path: code, revision: await revisionOfFile(await writePlace(libraryRoot, dir, join(dir, code))), written: false };
      else if (text !== undefined && !run.signal?.aborted) prompt = await keepPrompt(libraryRoot, dir, promptPathOf(asset), text);
    } catch (error) {
      console.warn(`the prompt of ${asset} is not kept beside the unit's others: ${error instanceof Error ? error.message : String(error)}`);
    }
    run.asset?.({ asset, ...(kind ? { kind } : {}), ...(prompt ? { prompt } : {}) });
  }
}

/** The most of an asset's own reason that is kept. */
const MAX_REASON = 1_000;

/** What became of something a run was to make and did not, and why, as a line says it. */
export function notMadeOf(libraryRoot: string, error: unknown, signal?: AbortSignal): { outcome: "failed" | "cancelled"; error: string } {
  const words = withoutLibraryPlace(error instanceof Error ? error.message : String(error), libraryRoot).trim() || "it was not made, and the tool did not say why";
  const stopped = signal !== undefined && saysStopped({ isError: true, thrown: error, content: [{ type: "text", text: words }] }, signal);
  return { outcome: stopped ? "cancelled" : "failed", error: words.length > MAX_REASON ? `${words.slice(0, MAX_REASON - 1)}…` : words };
}

/** Say to the run in progress what became of one of its assets that was not made, and why: a batch goes on without it. */
export function sayNotMade(libraryRoot: string, asset: string, error: unknown, signal?: AbortSignal): void {
  runContext()?.asset?.({ asset, ...notMadeOf(libraryRoot, error, signal) });
}

async function keepPrompt(libraryRoot: string, dir: string, path: string, text: string): Promise<NonNullable<RunAsset["prompt"]>> {
  // The run's change, and not one of the files it answers for: it made none of them, and a run that fails says those it left.
  const { placed: _placed, recovered: _recovered, lost: _lost, ...by } = runBy();
  const put = await placeOutputs(dir, [{ path: await writePlace(libraryRoot, dir, join(dir, path)), content: text }], { ...by, waitMs: PROMPT_WAIT_MS });
  return { path, revision: revisionOf(text), written: put.length > 0 };
}

/** The API with `wrap` put round each tool registered through it. */
function wrapping<T extends object>(api: T, wrap: (tool: Tool) => Tool): T {
  const registerTool = (tool: Tool) => (api as unknown as Registers).registerTool(wrap(tool));
  return new Proxy(api, {
    get: (target, name) => {
      if (name === "registerTool") return registerTool;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const paramsOf = (args: unknown[]): Record<string, unknown> => (args[1] && typeof args[1] === "object" ? args[1] as Record<string, unknown> : {});

/** The extension's API, with the text each generating tool is given kept as its asset's prompt before the tool is asked. */
export function keepingPrompts<T extends object>(api: T, libraryRoot: () => string): T {
  return wrapping(api, (tool) => (!generates(tool.name ?? "") ? tool : {
    ...tool,
    async execute(...args: never[]) {
      const params = paramsOf(args);
      const root = libraryRoot();
      const unit = await unitAsked(root, params);
      if (unit) await sayAssets(root, unit.dir, assetsAsked(tool.name!, params));
      return tool.execute(...args);
    },
  }));
}

/** The extension's API, with a line in the unit's journal for each call the agent makes of a making tool. */
export function journalingRuns<T extends object>(api: T, libraryRoot: () => string): T {
  return wrapping(api, (tool) => (!MAKING_TOOLS.includes(tool.name ?? "") ? tool : {
    ...tool,
    async execute(...args: never[]) {
      const params = paramsOf(args);
      const root = libraryRoot();
      const unit = runContext() ? null : await unitAsked(root, params);
      if (!unit) return tool.execute(...args);
      return asJournaled(root, unit, tool.name!, params, (args as unknown[])[2], () => tool.execute(...args));
    },
  }));
}

async function asJournaled(root: string, { ref, dir }: { ref: EpisodeRef; dir: string }, tool: string, params: Record<string, unknown>, given: unknown, call: () => unknown): Promise<unknown> {
  const asked = assetsAsked(tool, params);
  // One that generates an asset is named as a person's is: its first line, and its place among the unit's generations, are its own.
  const id = asked.length > 0 ? `run_${ulid()}` : newStepId();
  const signal = given instanceof AbortSignal ? given : undefined;
  let cancelRequestedAt: string | undefined;
  const stopAsked = () => { cancelRequestedAt ??= new Date().toISOString(); };
  if (signal?.aborted) stopAsked();
  signal?.addEventListener("abort", stopAsked, { once: true });

  const key = `${ref.channel}/${ref.series}/${ref.episode}`;
  const changed = new Set<string>();
  const recovered: string[] = [];
  const lost: LostFile[] = [];
  const assets = new Map<string, RunAsset>();
  for (const { asset, kind } of asked) if (asset !== null) assets.set(asset, { asset, kind });
  const by = { writer: "pi" as const, correlationId: id, warn: (message: string) => console.warn(message) };
  const named = Object.fromEntries(Object.entries(params).filter(([name]) => !UNIT_WORDS.includes(name)));
  let sent: Awaited<ReturnType<typeof keepTexts>> = { params: {} };

  const said = async (failure: Failure | null, startedAt: string | undefined) => {
    signal?.removeEventListener("abort", stopAsked);
    const words = failure === null ? null : withoutLibraryPlace(failure.words ?? wordsOf(failure as never), root).trim();
    const stopped = failure !== null && signal !== undefined
      && saysStopped({ ...failure, isError: true, ...(failure.content ? {} : { content: [{ type: "text", text: words }] }) }, signal);
    const data: ToolRunData = {
      tool, origin: "agent", outcome: failure === null ? "completed" : stopped ? "cancelled" : "failed", correlationId: id, ...sent,
      ...(failure?.waitsFor ? { waitsFor: failure.waitsFor } : {}),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(cancelRequestedAt === undefined ? {} : { cancelRequestedAt }),
      ...(words === null ? {} : { error: (words.length > MAX_SIZE.error ? shortened(words, MAX_SIZE.error) : words) || (stopped ? "stopped" : "the tool failed and did not say why") }),
      files: changed.size,
      ...(assets.size > 0 ? { assets: [...assets.values()] } : {}),
      ...(failure !== null && changed.size > 0 ? { partial: [...changed].slice(0, MOST_NAMED) } : {}),
      ...(recovered.length > 0 ? { recovered: recovered.slice(0, MOST_NAMED) } : {}),
      ...(lost.length > 0 ? { lost: lost.slice(0, MOST_NAMED) } : {}),
    };
    await journalChange(root, ref, { type: "tool-run", data }, by);
  };

  const context = {
    origin: "agent" as const, actor: "pi" as const, correlationId: id, ...(signal ? { signal } : {}),
    placed: (path: string, unit: EpisodeRef | null) => {
      const of = unit ? `${unit.channel}/${unit.series}/${unit.episode}` : key;
      changed.add(of === key ? path : `${of}/${path}`);
    },
    recovered: (path: string) => { recovered.push(path); },
    lost: (file: LostFile) => { lost.push(file); },
    asset: (asset: RunAsset) => { noted(assets, asset); },
  };
  // The name is held from before its first line to after its last: a reader finds it at work, or its end, and never neither.
  return whileHeld(root, id, async () => {
    sent = await keepTexts(dir, { tool, params: named, run: id }, { origin: "agent", ...by });
    let startedAt: string | undefined;
    if (asked.length > 0) {
      const at = new Date().toISOString();
      const data = { tool, origin: "agent" as const, ...sent, ...(assets.size > 0 ? { assets: [...assets.values()] } : {}) };
      if (await journalChange(root, ref, { type: "tool-run-started", data }, by)) startedAt = at;
    }
    let answer;
    try {
      answer = await withRunContext(context, call) as { isError?: boolean; content?: readonly { type: string; text?: unknown }[]; details?: unknown } | undefined;
    } catch (thrown) {
      await said({ thrown, words: thrown instanceof Error ? thrown.message : String(thrown) }, startedAt);
      throw thrown;
    }
    const waits = waitsForApproval(answer?.details);
    await said(answer?.isError ? { content: answer.content ?? [], details: answer.details } : waits === null ? null : { ...waits, content: [] }, startedAt);
    return answer;
  });
}

/** How a call ended when it did not complete: what it threw or answered, and its words when they are not the answer's own. */
interface Failure {
  thrown?: unknown;
  words?: string;
  /** What it waits for a person to do, when that is why. */
  waitsFor?: WaitsFor;
  content?: readonly { type: string; text?: unknown }[];
  details?: unknown;
}

/** Do the run's work with its name held; when the name cannot be, the work is done all the same. */
async function whileHeld(root: string, id: string, work: () => Promise<unknown>): Promise<unknown> {
  let begun = false;
  try {
    return await withNameHeld(root, runName(id), () => { begun = true; return work(); }, () => new Error("held"));
  } catch (error) {
    if (begun) throw error;
    return work();
  }
}
