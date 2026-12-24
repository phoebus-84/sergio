// ---------------------------------------------------------------------------
// The models a library says for a unit, by kind of work (ADR-0096)
// ---------------------------------------------------------------------------
// A unit's pipeline.yaml may say which model does a kind of work in it:
//
//   models:
//     still-from-prompt: fal:<model>
//     speech-from-text: elevenlabs:<model>
//
// The nearest that says one for the work wins: the episode's, its series',
// its channel's; in a film the shot's, its scene's, the film's. After them
// comes the unit's pipeline, and the one it extends: `models` in a manifest.
//
// Here what is said is read, and only that: which of it is taken, and that a
// model is there and does the work, is the contracts' to say (chooseModel).
// A file that cannot be read says so in its place, as the choice it may hold:
// guessing past it would use, and pay, a model nobody chose.
//
// Synchronous, and with no import but the layout and a YAML reader: the
// agent's tools read it at each call (`@studio/runtime/models`).
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";
import { channelPath, episodePath, seriesPath, SELF } from "@studio/contracts/src/layout.mjs";
import { modelsIn, type SaidModel } from "@studio/contracts/src/model-choice.mjs";
import { planHashOf } from "@studio/contracts/src/receipt.mjs";
import type { ProvenIn } from "@studio/contracts/src/model-pairings.mjs";
import { nameable } from "@studio/contracts/src/nameable.mjs";
import { PipelineDeclarationError, pipelineOf } from "./declared.js";
import { libraryPipelineFolders, pipelineIn } from "./fs-loader.js";
import { mergeStages } from "./resolver.js";
import type { PipelineDefinition } from "./types.js";
import { lineOf, whyNotYaml } from "./yaml-text.js";

/** The unit a model is asked for: what is not given is the level above it. */
export interface ModelUnit { channel: string; series?: string; episode?: string }

/** What a text says in `models`, and the line it says each on. */
type Declared = ReturnType<typeof modelsIn> & { lines?: (role: string) => number | undefined };

const PIPELINE_FILE = "pipeline.yaml";

/** More than any such file holds: past it, it is none, and reading it would stop who asks. */
const MOST_BYTES = 4 * 1024 * 1024;
const TOO_LARGE = "it is larger than 4 MiB";

/** Why a file or a folder cannot be read, in the studio's words: the system's name its place on the machine, which no answer may. */
export function whyUnread(e: unknown): string {
  switch ((e as { code?: string } | null)?.code) {
    case "ENOENT": case "ENOTDIR": return "it is a link to nothing";
    case "ELOOP": return "it is a link that leads back to itself";
    case "EISDIR": return "it is a folder";
    case "EACCES": case "EPERM": return "the studio has no permission to read it";
    case "ERR_FS_FILE_TOO_LARGE": case "ERR_STRING_TOO_LONG": return TOO_LARGE;
    default: return "the machine could not read it";
  }
}
const isMissing = (e: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((e as { code?: string } | null)?.code ?? "");

/** A file's text; null where there is nothing of that name; or why what is there cannot be read (a folder, a link to nothing). */
function textAt(absolute: string, file: string): string | null | { problem: string } {
  const cannot = (why: string) => ({ problem: `${file} is there and cannot be read: ${why}` });
  try {
    const there = statSync(absolute);
    if (!there.isFile()) return cannot(there.isDirectory() ? "it is a folder" : "it is not a file");
    return there.size > MOST_BYTES ? cannot(TOO_LARGE) : readFileSync(absolute, "utf-8");
  } catch (e) {
    try {
      lstatSync(absolute);
    } catch (none) {
      if (isMissing(none)) return null;
    }
    return cannot(whyUnread(e));
  }
}

/** A pipeline.yaml's text as parsed, or why it is none. An empty or comment-only file says nothing (js-yaml 5 refuses an empty document). */
function parsed(raw: string, file: string): { doc?: Record<string, unknown>; problem?: string; list?: true } {
  if (!raw.split("\n").some((line) => line.trim() !== "" && !line.trim().startsWith("#"))) return {};
  let doc: unknown;
  try {
    doc = loadYaml(raw);
  } catch (e) {
    return { problem: `${file} does not parse: ${whyNotYaml(e)}` };
  }
  if (doc === null || doc === undefined) return {};
  return typeof doc !== "object" || Array.isArray(doc) ? { problem: `${file} is not a mapping`, list: true } : { doc: doc as Record<string, unknown> };
}

/** With `raw`, the text it was read from, what is wrong in it is told by its line. */
const modelsOf = ({ doc, problem }: ReturnType<typeof parsed>, raw: string): Declared =>
  (problem === undefined ? { ...modelsIn(doc, (keys) => lineOf(raw, keys)), lines: (role) => lineOf(raw, ["models", role]) } : { models: {}, problems: [{ role: null, message: problem }] });

/** The models a pipeline.yaml's text says, with every problem in them; a text that does not parse is one. */
export const modelsDeclaredIn = (raw: string, file: string): ReturnType<typeof modelsIn> => {
  const { models, problems } = modelsOf(parsed(raw, file), raw);
  return { models, problems };
};

/** The folders of a unit and of what it belongs to, nearest first, each once: a film's own unit is the film. */
export function unitFolders(libraryRoot: string, { channel, series, episode }: ModelUnit): string[] {
  const own = series !== undefined && series !== SELF;
  return [...new Set([
    ...(series !== undefined && episode !== undefined && episode !== SELF ? [episodePath(libraryRoot, channel, series, episode)] : []),
    ...(own ? [seriesPath(libraryRoot, channel, series)] : []),
    channelPath(libraryRoot, channel),
  ])];
}

/** What a declaration says for one kind of work: a model, or why it cannot be told. */
function saidIn({ models, problems, lines }: Declared, role: string, rule: SaidModel["rule"], from: string): SaidModel[] {
  if (models[role] !== undefined) return [{ rule, from, model: models[role], ...(lines ? { line: lines(role) } : {}) }];
  // A name that is no kind of work may be this one misspelt, when it is like it.
  const problem = problems.find((p) => p.role === role) ?? problems.find((p) => p.role === null || p.mayBe?.includes(role));
  return problem ? [{ rule, from, problem: problem.message }] : [];
}

/** The names a declaration gives that are no kind of work, each as a sentence; `unlike`: those alone that are like none, and so stop none. */
const strangers = ({ problems }: Declared, from: string, { unlike = false } = {}): string[] => problems.filter((p) => p.mayBe && !(unlike && p.mayBe.length > 0)).map((p) => `${from}: ${p.message}`);
/** A pipeline as a sentence names it: what a file calls it, when that can be a name. */
const called = (id: string): string => (nameable(id) ? id : "the unit's pipeline");

interface Manifest { models: Declared; parent?: string; /** What it declares, when it is a pipeline the loader takes. */ definition?: () => PipelineDefinition | null }

/** The id a manifest that does not parse gives its pipeline, where its text leaves no doubt of it. */
function idInText(raw: string): string | null {
  const inside = /^pipeline:[ \t]*(?:#.*)?\r?\n((?:(?:[ \t]+.*|[ \t]*#.*|[ \t]*)(?:\r?\n|$))+)/m.exec(raw)?.[1];
  const indent = inside && /^([ \t]+)[^\s#]/m.exec(inside)?.[1];
  if (!indent) return null;
  const ids = [...inside.matchAll(new RegExp(`^${indent}id:[ \\t]*["']?([a-z0-9]+(?:-[a-z0-9]+)*)["']?[ \\t]*(?:#.*)?\r?$`, "gm"))].map(([, id]) => id!);
  return ids.length === 1 ? ids[0]! : null;
}

/**
 * Every pipeline manifest a unit may run, by its id: the studio's, then the
 * library's, the nearest in place of the others. One that cannot be read is
 * a problem where its pipeline's models would be; `nobody`: of those that do
 * not even say whose they are, which may be any.
 */
function manifests(folders: readonly string[], named: (file: string) => string): { found: Map<string, Manifest>; nobody: string[] } {
  const found = new Map<string, Manifest>();
  const nobody: string[] = [];
  const cannot = (id: string | null, problem: string) => {
    if (id === null) nobody.push(problem);
    else found.set(id, { models: { models: {}, problems: [{ role: null, message: problem }] } });
  };
  const scan = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      if (!isMissing(e)) cannot(null, `${named(dir)} cannot be read: ${whyUnread(e)}`);
      return;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== "node_modules" && !entry.name.startsWith(".")) scan(file); continue; }
      if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) continue;
      const raw = textAt(file, named(file));
      if (raw === null) continue;
      if (typeof raw !== "string") { cannot(null, raw.problem); continue; }
      const { doc, problem, list } = parsed(raw, named(file));
      if (problem !== undefined && !list) { cannot(idInText(raw), problem); continue; }
      const pipeline = doc?.pipeline as { id?: unknown; extends?: { pipeline?: unknown } } | null | undefined;
      if (typeof pipeline?.id !== "string") continue;
      const parent = pipeline.extends?.pipeline;
      found.set(pipeline.id, { models: { ...modelsIn(pipeline, (keys) => lineOf(raw, ["pipeline", ...keys])), lines: (role) => lineOf(raw, ["pipeline", "models", role]) }, ...(typeof parent === "string" ? { parent } : {}), definition: () => pipelineIn(doc) });
    }
  };
  folders.forEach(scan);
  return { found, nobody };
}

/**
 * What is said for a unit of the model for a kind of work, nearest first: the
 * unit's own files; when they say none, its pipeline's (`pipeline`, else the
 * one the library declares for it) and those it extends. `builtin` is the
 * folder of the studio's own pipelines. `older` reads what a series' or a
 * channel's file says under a key from before `models`, when it says no model
 * for this work there. `note`: what was passed over before the first of them,
 * and stops no work: a name that is like no kind of work, a pipeline that is
 * not there or is no pipeline's name.
 */
export function modelsSaidFor(
  libraryRoot: string, unit: ModelUnit, role: string,
  { builtin, older, pipeline }: { builtin?: string; pipeline?: string; older?: OlderKey } = {},
): { said: SaidModel[]; note?: string } {
  const said: SaidModel[] = [];
  const notes: string[] = [];
  const answer = () => ({ said, ...(notes.length > 0 ? { note: notes.join("; ") } : {}) });
  const own = unit.series !== undefined && unit.episode !== undefined && unit.episode !== SELF ? episodePath(libraryRoot, unit.channel, unit.series, unit.episode) : null;
  for (const dir of unitFolders(libraryRoot, unit)) {
    const absolute = path.join(dir, PIPELINE_FILE);
    const file = path.relative(libraryRoot, absolute).split(path.sep).join("/");
    const raw = textAt(absolute, file);
    if (raw === null) continue;
    const read = typeof raw === "string" ? parsed(raw, file) : raw;
    const declared = modelsOf(read, typeof raw === "string" ? raw : "");
    const here = saidIn(declared, role, "unit", file);
    const before = here.length === 0 && dir !== own && "doc" in read && read.doc ? older?.(read.doc, file, (keys) => lineOf(raw as string, keys)) : null;
    said.push(...here, ...(before ? [before] : []));
    if (said.length === 0) notes.push(...strangers(declared, file, { unlike: true }));
  }
  // The unit's own goes before its pipeline's: the manifests are read only when it says none.
  if (said.length > 0) return answer();
  const { chain, nobody, missing } = pipelineOfUnit(libraryRoot, unit, { builtin, pipeline });
  // One that does not say whose it is may be this unit's, and nearer than any that does.
  if (nobody.length > 0) return { said: [{ rule: "pipeline", from: called(chain[0]?.id ?? ""), problem: nobody.join("; ") }] };
  for (const { id, models } of chain) {
    if (models) said.push(...saidIn(models, role, "pipeline", called(id)));
    if (said.length === 0 && models) notes.push(...strangers(models, called(id), { unlike: true }));
  }
  if (said.length === 0 && missing) notes.push(missing);
  return answer();
}

/** What a series' or a channel's file says under a key from before `models`; `lineOf`, the line a key of it is on. */
export type OlderKey = (doc: Record<string, unknown>, file: string, lineOf: (keys: string[]) => number | undefined) => SaidModel | null;

/** A unit's pipeline and those it extends, nearest first: each with its models, or without when it is not there, which `missing` says; `nobody` as manifests'. */
function pipelineOfUnit(libraryRoot: string, unit: ModelUnit, { builtin, pipeline }: { builtin?: string | undefined; pipeline?: string | undefined }): { chain: { id: string; models?: Declared }[]; nobody: string[]; missing?: string } {
  const unknown = (what: string) => `${what}: the models it may say are not known`;
  let name = pipeline;
  try {
    name ??= unit.series !== undefined && unit.episode !== undefined ? pipelineOf(libraryRoot, { channel: unit.channel, series: unit.series, episode: unit.episode }) : undefined;
  } catch (e) {
    // Its own sentence, which names the file by its place in the library.
    return { chain: [], nobody: [], missing: unknown(e instanceof PipelineDeclarationError ? e.message : "the unit's pipeline cannot be told") };
  }
  const chain: { id: string; models?: Declared }[] = [];
  if (name === undefined) return { chain, nobody: [] };
  const named = (file: string) => { const inside = path.relative(path.resolve(libraryRoot), file); return inside.startsWith("..") ? path.basename(file) : inside.split(path.sep).join("/"); };
  const { found: all, nobody } = manifests([...(builtin ? [path.resolve(builtin)] : []), ...libraryPipelineFolders(libraryRoot, { channel: unit.channel, series: unit.series ?? SELF })], named);
  const seen = new Set<string>();
  let missing: string | undefined;
  for (let at: string | undefined = name; at !== undefined && !seen.has(at); at = all.get(at)?.parent) {
    seen.add(at);
    const manifest = all.get(at);
    const under = chain.at(-1)?.id;
    if (!manifest) missing = unknown(`there is no pipeline ${nameable(at) ? `"${at}"` : "of the name given"}${under ? `, which ${called(under)} extends` : ""}`);
    chain.push({ id: at, ...(manifest ? { models: manifest.models } : {}) });
  }
  return { chain, nobody, ...(missing !== undefined ? { missing } : {}) };
}

/**
 * What a unit's files hold that no choice of a model follows, each a sentence:
 * every name in a `models` that is no kind of work, in its own files and its
 * pipeline's, whatever else they say; and a pipeline that is not there. A tool
 * says them in its answer, so that nothing is paid with a model the file meant
 * to change and did not. A file that cannot be read is modelsSaidFor's to say.
 */
export function modelsPassedOver(libraryRoot: string, unit: ModelUnit, { builtin }: { builtin?: string | undefined } = {}): string[] {
  const over = unitFolders(libraryRoot, unit).flatMap((dir) => {
    const absolute = path.join(dir, PIPELINE_FILE);
    const file = path.relative(libraryRoot, absolute).split(path.sep).join("/");
    const raw = textAt(absolute, file);
    return typeof raw === "string" ? strangers(modelsOf(parsed(raw, file), raw), file) : [];
  });
  const { chain, missing } = pipelineOfUnit(libraryRoot, unit, { builtin });
  return [...over, ...chain.flatMap(({ id, models }) => (models ? strangers(models, nameable(id) ? `the pipeline ${id}` : called(id)) : [])), ...(missing !== undefined ? [missing] : [])];
}

/** A stage of a pipeline that asks a model for work: which declares it, what it is, and the kinds of work. */
export interface AskingStage extends ProvenIn { asks: readonly string[] }

/**
 * The stages of a pipeline that ask a model for work, with what of each a
 * pairing is of (ADR-0102): the pipeline that declares it, and the hash of
 * what it is once inherited, as an approval is signed with it. The pipeline
 * is read as the unit reads it, or without one as the library does. Null when
 * it, or one it extends, is not there or cannot be read: nothing is then
 * known of its stages. `stages`, all its stages' names.
 */
export function askingStages(
  libraryRoot: string, { unit, pipeline, builtin }: { unit?: ModelUnit | undefined; pipeline?: string | undefined; builtin?: string | undefined },
): { asking: AskingStage[]; stages: string[] } | null {
  let name = pipeline;
  try {
    if (name === undefined && unit?.series !== undefined && unit.episode !== undefined) name = pipelineOf(libraryRoot, { channel: unit.channel, series: unit.series, episode: unit.episode });
  } catch {
    return null;
  }
  if (name === undefined) return null;
  const folders = libraryPipelineFolders(libraryRoot, unit ? { channel: unit.channel, series: unit.series ?? SELF } : undefined);
  const { found } = manifests([...(builtin ? [path.resolve(builtin)] : []), ...folders], (file) => path.basename(file));
  const chain: PipelineDefinition[] = [];
  for (let at: string | undefined = name; at !== undefined; at = chain[0]!.extends?.pipeline) {
    const definition = chain.some((one) => one.name === at) ? null : found.get(at)?.definition?.();
    if (!definition) return null;
    chain.unshift(definition);
  }
  let merged: ReturnType<typeof mergeStages> = { stages: [], sources: [] };
  for (const one of chain) merged = mergeStages(merged.stages, merged.sources, one.stages, [], one.name);
  return {
    stages: merged.stages.map(({ id }) => id),
    asking: merged.stages.flatMap((stage) => (stage.asks?.length ? [{
      pipeline: merged.sources.find(({ id }) => id === stage.id)!.source, stage: stage.id, stagePlan: planHashOf(stage), asks: stage.asks,
    }] : [])),
  };
}
