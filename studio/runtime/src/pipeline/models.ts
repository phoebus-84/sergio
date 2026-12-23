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
import { PipelineDeclarationError, pipelineOf } from "./declared.js";
import { libraryPipelineFolders } from "./fs-loader.js";

/** The unit a model is asked for: what is not given is the level above it. */
export interface ModelUnit { channel: string; series?: string; episode?: string }

type Declared = ReturnType<typeof modelsIn>;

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
    // What is wrong and where, without the text round it, which the reader's own message quotes.
    const { reason, mark } = e as { reason?: string; mark?: { line?: number } };
    return { problem: `${file} does not parse: ${reason ?? "it is not YAML"}${typeof mark?.line === "number" ? ` (line ${mark.line + 1})` : ""}` };
  }
  if (doc === null || doc === undefined) return {};
  return typeof doc !== "object" || Array.isArray(doc) ? { problem: `${file} is not a mapping`, list: true } : { doc: doc as Record<string, unknown> };
}

const modelsOf = ({ doc, problem }: ReturnType<typeof parsed>): Declared => (problem === undefined ? modelsIn(doc) : { models: {}, problems: [{ role: null, message: problem }] });

/** The models a pipeline.yaml's text says, with every problem in them; a text that does not parse is one. */
export const modelsDeclaredIn = (raw: string, file: string): Declared => modelsOf(parsed(raw, file));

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
function saidIn({ models, problems }: Declared, role: string, rule: SaidModel["rule"], from: string): SaidModel[] {
  if (models[role] !== undefined) return [{ rule, from, model: models[role] }];
  // A name that is no kind of work may be this one misspelt, when it is like it.
  const problem = problems.find((p) => p.role === role) ?? problems.find((p) => p.role === null || p.mayBe?.includes(role));
  return problem ? [{ rule, from, problem: problem.message }] : [];
}

/** The names a declaration gives that are like no kind of work: they stop none, and are said beside what is taken past them. */
const strangers = ({ problems }: Declared, from: string): string[] => problems.filter((p) => p.mayBe?.length === 0).map((p) => `${from}: ${p.message}`);

interface Manifest { models: Declared; parent?: string }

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
      found.set(pipeline.id, { models: modelsIn(pipeline), ...(typeof parent === "string" ? { parent } : {}) });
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
  { builtin, older, pipeline }: { builtin?: string; pipeline?: string; older?: (doc: Record<string, unknown>, file: string) => SaidModel | null } = {},
): { said: SaidModel[]; note?: string } {
  const said: SaidModel[] = [];
  const notes: string[] = [];
  const unknown = (what: string) => `${what}: the models it may say are not known`;
  const answer = () => ({ said, ...(notes.length > 0 ? { note: notes.join("; ") } : {}) });
  const own = unit.series !== undefined && unit.episode !== undefined && unit.episode !== SELF ? episodePath(libraryRoot, unit.channel, unit.series, unit.episode) : null;
  for (const dir of unitFolders(libraryRoot, unit)) {
    const absolute = path.join(dir, PIPELINE_FILE);
    const file = path.relative(libraryRoot, absolute).split(path.sep).join("/");
    const raw = textAt(absolute, file);
    if (raw === null) continue;
    const read = typeof raw === "string" ? parsed(raw, file) : raw;
    const declared = modelsOf(read);
    const here = saidIn(declared, role, "unit", file);
    const before = here.length === 0 && dir !== own && "doc" in read && read.doc ? older?.(read.doc, file) : null;
    said.push(...here, ...(before ? [before] : []));
    if (said.length === 0) notes.push(...strangers(declared, file));
  }
  // The unit's own goes before its pipeline's: the manifests are read only when it says none.
  if (said.length > 0) return answer();
  let name = pipeline;
  try {
    name ??= unit.series !== undefined && unit.episode !== undefined ? pipelineOf(libraryRoot, { channel: unit.channel, series: unit.series, episode: unit.episode }) : undefined;
  } catch (e) {
    // Its own sentence, which names the file by its place in the library.
    notes.push(unknown(e instanceof PipelineDeclarationError ? e.message : "the unit's pipeline cannot be told"));
  }
  if (name !== undefined) {
    const named = (file: string) => { const inside = path.relative(path.resolve(libraryRoot), file); return inside.startsWith("..") ? path.basename(file) : inside.split(path.sep).join("/"); };
    const { found: all, nobody } = manifests([...(builtin ? [path.resolve(builtin)] : []), ...libraryPipelineFolders(libraryRoot, { channel: unit.channel, series: unit.series ?? SELF })], named);
    // One that does not say whose it is may be this unit's, and nearer than any that does.
    if (nobody.length > 0) return { said: [{ rule: "pipeline", from: name, problem: nobody.join("; ") }] };
    const seen = new Set<string>();
    let under: string | undefined;
    for (let at: string | undefined = name; at !== undefined && !seen.has(at); under = at, at = all.get(at)?.parent) {
      seen.add(at);
      const manifest = all.get(at);
      if (manifest) said.push(...saidIn(manifest.models, role, "pipeline", at));
      if (said.length > 0) continue;
      notes.push(...(manifest ? strangers(manifest.models, at) : [unknown(`there is no pipeline "${at}"${under ? `, which ${under} extends` : ""}`)]));
    }
  }
  return answer();
}
