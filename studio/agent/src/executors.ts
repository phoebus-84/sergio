// ---------------------------------------------------------------------------
// Where a job runs by default (ADR-0060)
// ---------------------------------------------------------------------------
// A tool that can run in more than one place takes one executor parameter: a
// machine of the machines file (a fixed workstation or a rented machine), "local", or a service. When a
// call gives none, the default comes from settings, never from code:
//
//   1. the series' settings.yaml (a film's scene),   executors: { blender: cloud-gpu }
//   2. the channel's settings.yaml (a film),         executors: { … }
//   3. the library's .render/executors.json,         { "executors": { "blender": "local" } }
//
// The nearest that names the job wins. With none, the tool keeps its own
// routing (the machines file's prefer.<role>, else this machine). The keys are
// job types (blender, speech, render, comfyui, …); this module does not list
// them, so a new job type needs no change here.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { join } from "node:path";
import { load as loadYaml } from "js-yaml";
import { channelPath, SELF, seriesPath } from "@studio/contracts/src/layout.mjs";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";
import { whyNotRead } from "@studio/contracts/src/regular-file.mjs";

export const EXECUTORS_RELATIVE = join(".render", "executors.json");

/** Where a default executor was read. */
export type ExecutorSource = "series" | "channel" | "library";

export interface ExecutorDefault {
  executor: string;
  from: ExecutorSource;
  /** The file it was read from. */
  file: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function executorsIn(value: unknown, file: string): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const block = (value as { executors?: unknown }).executors;
  if (block === undefined) return {};
  if (!block || typeof block !== "object" || Array.isArray(block)) throw new Error(`${file}: executors is a map of job type to a machine name or "local"`);
  const out: Record<string, string> = {};
  for (const [job, executor] of Object.entries(block as Record<string, unknown>)) {
    if (job.startsWith("$")) continue;
    if (typeof executor !== "string" || !NAME.test(executor)) throw new Error(`${file}: executors.${job} is not a machine name or "local"`);
    out[job] = executor;
  }
  return out;
}

function read(file: string, parse: (text: string) => unknown): Record<string, string> {
  if (!existsSync(file)) return {};
  let text: string;
  try {
    text = readHeldTextSync("settings", file);
  } catch (error) {
    throw new Error(`${file} cannot be read: ${whyNotRead(error)}`);
  }
  // A settings file of comments only (as a new film's is) names nothing: this js-yaml refuses an empty document.
  if (text.split(/\r?\n/).every((line) => line.trim() === "" || line.trim().startsWith("#"))) return {};
  let value: unknown;
  try {
    value = parse(text);
  } catch (e) {
    throw new Error(`${file} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  return executorsIn(value, file);
}

/** The files that may name a default, nearest first. */
export function executorFiles(libraryRoot: string, unit?: { channel: string; series?: string }): { file: string; from: ExecutorSource; parse: (text: string) => unknown }[] {
  const files: { file: string; from: ExecutorSource; parse: (text: string) => unknown }[] = [];
  if (unit?.channel) {
    if (unit.series && unit.series !== SELF) files.push({ file: join(seriesPath(libraryRoot, unit.channel, unit.series), "settings.yaml"), from: "series", parse: (t) => loadYaml(t) });
    files.push({ file: join(channelPath(libraryRoot, unit.channel), "settings.yaml"), from: "channel", parse: (t) => loadYaml(t) });
  }
  files.push({ file: join(libraryRoot, EXECUTORS_RELATIVE), from: "library", parse: (t) => JSON.parse(t) });
  return files;
}

/** The default executor of `job` for a unit, or null when no setting names one. */
export function executorDefault(libraryRoot: string, job: string, unit?: { channel: string; series?: string }): ExecutorDefault | null {
  for (const { file, from, parse } of executorFiles(libraryRoot, unit)) {
    const executor = read(file, parse)[job];
    if (executor) return { executor, from, file };
  }
  return null;
}

/** The executor a call runs on: what it asked, else the default; undefined leaves the tool's own routing. */
export function chooseExecutor(libraryRoot: string, job: string, asked: string | undefined, unit?: { channel: string; series?: string }): { executor?: string; from: "call" | ExecutorSource | null } {
  const wanted = asked?.trim();
  if (wanted) return { executor: wanted, from: "call" };
  const found = executorDefault(libraryRoot, job, unit);
  return found ? { executor: found.executor, from: found.from } : { from: null };
}
