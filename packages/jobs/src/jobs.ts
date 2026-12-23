// A job, declared once, that runs on any executor (ADR-0060, phase 2b-3).
//
// A channel kit (or the studio) declares a job in a small file: what to
// install, which files of a unit to send, the command to run per unit, which
// results to bring back and when, how many processes a machine holds, the
// planner's unit, and an optional last step here. The same declaration runs
// here, on a fixed workstation over SSH, or on a rented machine: nothing in
// it, and nothing in this module, names a machine, a provider or a price.
//
// This module is pure: it checks a parsed declaration (YAML or JSON, read by
// the caller), matches globs, fills placeholders and writes the shell scripts
// a machine runs. job-run.ts runs them.
//
//   name: cpu-long
//   role: heavy-cpu                      # heavy-cpu | heavy-gpu
//   planner: { unit: cpu-long-video-minute, amount: minutes }
//   params:                              # string (default) | integer | number | enum
//     minutes: { type: number, default: 90, min: 1 }
//     cycles: { type: integer, required: true, min: 1 }
//     preset: { type: enum, values: [fast, slow], default: fast }
//   install:
//     apt: [python3-opencv]              # only on a rented machine; elsewhere checked, never installed
//     pip: [numpy]                       # into the job's own venv, anywhere
//     downloads: [{ url, to, sha256?, extract? }]   # sha256 required on a rented machine
//     git: [{ repo, ref?, dir }]             # ref a full commit on a rented machine
//     run: ["shell line", …]
//     kit: ["tools/*.py"]                # files of the kit, from kitRoot
//     env: { KEY: value }
//     threadsPerProcess: auto            # auto | n | off: OMP/BLAS/OpenCV threads per process
//     check: "python3 -c 'import cv2'"
//     services: [{ name, command, ready, timeoutSeconds? }]
//   inputs: ["artifacts/**", "!assets/images/unused/**", "{{config}}"]
//   command: "python3 {{kit}}/tools/render.py . {{out}}/x.mp4 --jobs {{threads}}"
//   outputs: ["*.mp4", { glob: "parts/*.mp4", keep: false, stream: listed, list: parts/done.txt, remove: true }]
//   parallelism: { processes: auto, cpusPerProcess: 4, gpuMemoryGbPerProcess: 6, maxProcesses: 8 }
//   final: { command: "ffmpeg … {{final}}", output: "{{id}}.mp4" }
//
// Placeholders are {{name}}: shell braces and awk programs stay as written.
// A param's value is never pasted into a command: the script assigns it to a
// variable of its own once, single-quoted, and each {{param}} expands that
// variable, so a value with $(…) or quotes is only ever text. A placeholder
// inside quotes is refused (in double quotes it would come out unquoted, in
// single quotes not at all).
//
// Bash still runs code from a variable's text in one case: an array element,
// name[…], read where bash evaluates a number or a variable's name ($(( )),
// (( )), [[ -gt ]], let, declare -i, ${s:offset}, printf -v, read, test -v,
// ${!x}): what is in the brackets is expanded, $(…) included. So every
// param has a type, and every unit's values are checked against it before
// anything starts: an integer or a number is digits, an enum one of its
// plain words, and a string never holds name[ (nor NUL). A string param's
// placeholder is also refused where bash evaluates a number or a name, so a
// declaration that wants arithmetic declares the param a number.
//
// kitRoot stays inside the folder a declaration may reach (its own, or the
// kit or channel holding its jobs/ folder): job-run.ts checks it.

import { createHash } from "node:crypto";
import { MachineError, parseCpuFacts, REAL_CPUS_COMMAND, realCores, shellQuote } from "@av/machines";

export const JOB_ROLES = ["heavy-cpu", "heavy-gpu"] as const;
export type JobRole = (typeof JOB_ROLES)[number];

/** When a result comes back: when its unit ends, once its size has settled, or once the tool lists it as finished. */
export const STREAM_MODES = ["end", "stable", "listed"] as const;
export type StreamMode = (typeof STREAM_MODES)[number];

export interface JobOutput {
  /** Relative to the unit's {{out}}. */
  glob: string;
  /** true (default): a result, brought into the unit's output folder, never overwriting; false: an intermediate for the final step only. */
  keep: boolean;
  stream: StreamMode;
  /** For `listed`: a file under {{out}} the tool appends finished results to, one per line, relative to the list's folder. */
  list?: string;
  /** For `stable`: seconds a file's size and time must stay the same. Default 10. */
  settleSeconds?: number;
  /** Delete it on the machine once it is here (results kept in RAM). */
  remove: boolean;
}

export interface JobDownload {
  url: string;
  /** Relative to the job's environment folder ({{env}}). */
  to: string;
  sha256?: string;
  /** Unpack a .tar.*, .tgz or .zip next to it. */
  extract: boolean;
}

export interface JobService {
  name: string;
  command: string;
  /** A command that succeeds once the service answers. */
  ready: string;
  timeoutSeconds: number;
}

export interface JobInstall {
  apt: string[];
  pip: string[];
  /** The Python the venv is made from; candidates in order, the first that exists. Default ["python3"]. */
  python: string[];
  /** Make a venv in the job's environment (default: when pip lists something). */
  venv: boolean;
  /** The venv sees the system's packages (default true: apt's OpenCV, a base image's torch). */
  systemSitePackages: boolean;
  downloads: JobDownload[];
  git: { repo: string; ref?: string; dir: string }[];
  run: string[];
  kit: string[];
  env: Record<string, string>;
  threadsPerProcess: "auto" | "off" | number;
  check?: string;
  services: JobService[];
}

export interface JobParallelism {
  /** A number, or "auto": from the machine's real cores and GPU memory. */
  processes: number | "auto";
  cpusPerProcess?: number;
  gpuMemoryGbPerProcess?: number;
  maxProcesses?: number;
}

/** What a param's value may be: checked for every unit before anything starts. */
export const PARAM_TYPES = ["string", "integer", "number", "enum"] as const;
export type ParamType = (typeof PARAM_TYPES)[number];

export interface JobParam {
  description?: string;
  /** string (default): any text but name[…] and NUL; integer and number: digits, within min and max; enum: one of `values`. */
  type: ParamType;
  default?: string;
  required: boolean;
  /** integer and number: the smallest and largest value. */
  min?: number;
  max?: number;
  /** enum: the values it may take, plain words. */
  values?: string[];
  /** string: the most characters. */
  maxLength?: number;
}

export interface JobDeclaration {
  name: string;
  description?: string;
  role: JobRole;
  /** The planner's job type (executor-estimates.json) and the param that counts its units per batch unit (default 1). */
  planner: { unit: string; amount?: string };
  /** A first guess for a rented machine, per planner unit, until this installation has measured one. */
  estimate?: { startSeconds: number; unitSeconds: number };
  params: Record<string, JobParam>;
  install: JobInstall;
  /** Where kit globs are read from, relative to the declaration's folder ("." or ".." steps and names; never absolute). Default ".". */
  kitRoot: string;
  inputs: string[];
  command: string;
  outputs: JobOutput[];
  parallelism: JobParallelism;
  final?: { command: string; output?: string };
}

/** Placeholders every command may use; params are the job's own. */
export const COMMAND_PLACEHOLDERS = ["env", "kit", "in", "out", "run", "threads", "python", "id", "lane"] as const;
export const INSTALL_PLACEHOLDERS = ["env", "python"] as const;
export const FINAL_PLACEHOLDERS = ["staging", "output", "final", "id"] as const;
const RESERVED = new Set<string>([...COMMAND_PLACEHOLDERS, ...FINAL_PLACEHOLDERS, "unit"]);

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/g;
/** Glob characters a remote shell may see unquoted: no space, no $, no quote, nothing that runs. */
const GLOB_SAFE = /^!?[A-Za-z0-9_./*?{},+[\]@%=-]+$/;
const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9._+:<>=!~,[\]-]*$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const INTEGER = /^-?[0-9]+$/;
const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/;
const ENUM_VALUE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
/** name[ : where bash evaluates a number or a variable's name, what follows in the brackets is expanded, and $(…) there runs. */
const ARRAY_ELEMENT = /[A-Za-z_][A-Za-z0-9_]*\[/;
/** Types whose values are only digits or plain words: they may stand where bash evaluates a number or a name. */
const ARITHMETIC_SAFE: ReadonlySet<ParamType> = new Set(["integer", "number", "enum"]);
const PARAM_FIELDS = new Set(["description", "type", "default", "required", "min", "max", "values", "maxLength"]);

const TOP = new Set(["name", "description", "role", "planner", "estimate", "params", "install", "kitRoot", "inputs", "command", "outputs", "parallelism", "final", "version"]);
const INSTALL = new Set(["apt", "pip", "python", "venv", "systemSitePackages", "downloads", "git", "run", "kit", "env", "threadsPerProcess", "check", "services"]);
const OUTPUT = new Set(["glob", "keep", "stream", "list", "settleSeconds", "remove"]);
const PARALLEL = new Set(["processes", "cpusPerProcess", "gpuMemoryGbPerProcess", "maxProcesses"]);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const own = (o: Record<string, unknown>) => Object.keys(o).filter((k) => !k.startsWith("$"));

/** The placeholders a text names. */
export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!);
}

const shown = (value: string) => JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);

/** What is wrong with a param's value for its type, or undefined when it may be used. */
export function paramValueProblem(spec: Pick<JobParam, "type" | "min" | "max" | "values" | "maxLength">, value: string): string | undefined {
  if (spec.type === "integer" && !INTEGER.test(value)) return `a whole number, not ${shown(value)}`;
  if (spec.type === "number" && !DECIMAL.test(value)) return `a number (digits, a leading - and a decimal point at most), not ${shown(value)}`;
  if (spec.type === "integer" || spec.type === "number") {
    const n = Number(value);
    if (spec.min !== undefined && n < spec.min) return `at least ${spec.min}, not ${value}`;
    if (spec.max !== undefined && n > spec.max) return `at most ${spec.max}, not ${value}`;
    return undefined;
  }
  if (spec.type === "enum") return spec.values?.includes(value) ? undefined : `one of ${(spec.values ?? []).join(", ")}, not ${shown(value)}`;
  if (value.includes("\0")) return "text without a NUL character";
  if (ARRAY_ELEMENT.test(value)) {
    return `${shown(value)} reads as an array element (name[…]): bash runs what is in the brackets wherever it evaluates a number or a name, so a param never holds one`;
  }
  if (spec.maxLength !== undefined && value.length > spec.maxLength) return `at most ${spec.maxLength} characters, not ${value.length}`;
  return undefined;
}

/** Whether a relative glob or path stays inside its folder and is safe to put unquoted on a remote command line. */
export function safeGlob(glob: string): boolean {
  const body = glob.startsWith("!") ? glob.slice(1) : glob;
  if (!GLOB_SAFE.test(glob) || body.startsWith("/") || body === "") return false;
  return body.split("/").every((p) => p !== "" && p !== "..");
}

/** Whether a kitRoot is a relative folder: names, "." and ".." steps, never absolute ("/x", "C:/x", "\\\\host", "~"). */
export function relativeFolder(p: string): boolean {
  if (/^([A-Za-z]:|[\\/~])/.test(p) || p.includes("\\")) return false;
  return p.split("/").every((s) => s !== "" && /^[A-Za-z0-9._-]+$/.test(s));
}

/** The shell variable a param's value is kept in: SJ_P_<name>, "-" as "_". */
export function paramVariable(name: string): string {
  return `SJ_P_${name.replace(/-/g, "_")}`;
}

/** Where a placeholder stands when bash would do more with its value than pass it as one word. */
export type PlaceholderContext = '"' | "'" | "$(( ))" | "(( ))" | "$[ ]" | "[[ ]]" | "${ }" | "let" | "eval";

const COMMAND_WORDS = new Set(["let", "eval"]);
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "time", "!"]);

/**
 * Where a shell text puts its placeholders: inside double or single quotes
 * (a filled value would expand unquoted, or not at all), and inside the
 * places bash evaluates a value as a number or a name (arithmetic, [[ ]],
 * ${ }, the arguments of let and eval). `$(…)` and backticks open a fresh
 * command, also inside those; backslashes and comments are followed. A
 * placeholder in plain words is not listed.
 */
export function placeholderContexts(text: string): { name: string; context: PlaceholderContext }[] {
  type Frame =
    | { kind: "cmd"; close?: ")" | "`"; depth: number; word?: "let" | "eval" }
    | { kind: "dq" }
    | { kind: "arith"; context: "$(( ))" | "(( ))"; depth: number }
    | { kind: "bracket"; depth: number }
    | { kind: "test" }
    | { kind: "brace"; depth: number };
  const stack: Frame[] = [{ kind: "cmd", depth: 0 }];
  const found: { name: string; context: PlaceholderContext }[] = [];
  const ph = new RegExp(PLACEHOLDER.source, "y");
  const special = (f: Frame): PlaceholderContext | undefined =>
    f.kind === "arith" ? f.context : f.kind === "bracket" ? "$[ ]" : f.kind === "test" ? "[[ ]]" : f.kind === "brace" ? "${ }" : undefined;
  /** The contexts of a placeholder here: its quote, and the evaluating place it is in (up to the command holding it). */
  const contextsHere = (quote?: '"' | "'"): PlaceholderContext[] => {
    const out: PlaceholderContext[] = [];
    const top = stack[stack.length - 1]!;
    if (quote) out.push(quote);
    else if (top.kind === "dq") out.push('"');
    for (let k = stack.length - 1; k >= 0; k--) {
      const f = stack[k]!;
      if (f.kind === "cmd") {
        if (out.length === (quote || top.kind === "dq" ? 1 : 0) && f.word) out.push(f.word);
        break;
      }
      const c = special(f);
      if (c) {
        out.push(c);
        break;
      }
    }
    return out;
  };
  const singleQuoted = (i: number): number => {
    const end = text.indexOf("'", i + 1);
    const span = text.slice(i + 1, end === -1 ? text.length : end);
    for (const p of placeholdersIn(span)) for (const context of contextsHere("'")) found.push({ name: p, context });
    return end === -1 ? text.length : end;
  };
  /** Whether a word starting at i is where a command's name stands. */
  const commandPosition = (i: number): boolean => {
    let j = i - 1;
    while (j >= 0 && (text[j] === " " || text[j] === "\t")) j--;
    if (j < 0 || "\n;&|({".includes(text[j]!)) return true;
    const before = /([A-Za-z!]+)$/.exec(text.slice(0, j + 1));
    return !!before && KEYWORDS.has(before[1]!) && commandPosition(j + 1 - before[1]!.length);
  };
  for (let i = 0; i < text.length; i++) {
    const top = stack[stack.length - 1]!;
    const c = text[i]!;
    ph.lastIndex = i;
    const m = ph.exec(text);
    if (m) {
      for (const context of contextsHere()) found.push({ name: m[1]!, context });
      i += m[0].length - 1;
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "$" && text.startsWith("((", i + 1)) {
      stack.push({ kind: "arith", context: "$(( ))", depth: 0 });
      i += 2;
      continue;
    }
    if (c === "$" && text[i + 1] === "(") {
      stack.push({ kind: "cmd", close: ")", depth: 0 });
      i++;
      continue;
    }
    if (c === "$" && text[i + 1] === "[") {
      stack.push({ kind: "bracket", depth: 0 });
      i++;
      continue;
    }
    if (c === "$" && text[i + 1] === "{") {
      stack.push({ kind: "brace", depth: 0 });
      i++;
      continue;
    }
    if (c === "`") {
      if (top.kind === "cmd" && top.close === "`") stack.pop();
      else stack.push({ kind: "cmd", close: "`", depth: 0 });
      continue;
    }
    if (top.kind === "dq") {
      if (c === '"') stack.pop();
      continue;
    }
    if (c === "'") {
      i = singleQuoted(i);
      continue;
    }
    if (c === '"') {
      stack.push({ kind: "dq" });
      continue;
    }
    if (top.kind === "arith") {
      if (c === "(") top.depth++;
      else if (c === ")") {
        if (top.depth > 0) top.depth--;
        else if (text[i + 1] === ")") {
          stack.pop();
          i++;
        }
      }
      continue;
    }
    if (top.kind === "bracket") {
      if (c === "[") top.depth++;
      else if (c === "]") {
        if (top.depth > 0) top.depth--;
        else stack.pop();
      }
      continue;
    }
    if (top.kind === "test") {
      if (c === "]" && text[i + 1] === "]") {
        stack.pop();
        i++;
      }
      continue;
    }
    if (top.kind === "brace") {
      if (c === "{") top.depth++;
      else if (c === "}") {
        if (top.depth > 0) top.depth--;
        else stack.pop();
      }
      continue;
    }
    // a command
    if (c === "#" && (i === 0 || /\s/.test(text[i - 1]!))) {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end - 1;
    } else if (c === "(" && text[i + 1] === "(") {
      stack.push({ kind: "arith", context: "(( ))", depth: 0 });
      i++;
    } else if (c === "[" && text[i + 1] === "[" && commandPosition(i)) {
      stack.push({ kind: "test" });
      i++;
    } else if (c === "(") top.depth++;
    else if (c === ")") {
      if (top.depth > 0) top.depth--;
      else if (top.close === ")" && stack.length > 1) stack.pop();
    } else if ("\n;&|".includes(c)) delete top.word;
    else if (/[a-z]/.test(c) && (i === 0 || !/[A-Za-z0-9_]/.test(text[i - 1]!)) && commandPosition(i)) {
      const word = /^[a-z]+/.exec(text.slice(i))![0];
      if (COMMAND_WORDS.has(word) && /^\s/.test(text.slice(i + word.length))) top.word = word as "let" | "eval";
      i += word.length - 1;
    }
  }
  return found;
}

/** The placeholders a shell text puts inside quotes: inside double quotes a filled value would expand unquoted, inside single quotes not at all. */
export function placeholdersInQuotes(text: string): { name: string; quote: '"' | "'" }[] {
  return placeholderContexts(text).flatMap(({ name, context }) => (context === '"' || context === "'" ? [{ name, quote: context }] : []));
}

/**
 * Checks a parsed declaration and fills its defaults. Every problem is
 * reported at once, with its path; a field it does not know is an error.
 */
export function parseJob(value: unknown, where = "job"): JobDeclaration {
  const problems: string[] = [];
  const at = (path: string, message: string) => problems.push(`${path}: ${message}`);
  if (!isObject(value)) throw new MachineError("bad-job", `${where} is not a job declaration (an object)`);
  for (const k of own(value)) if (!TOP.has(k)) at(k, "unknown field");

  const str = (v: unknown, path: string, required = true): string | undefined => {
    if (v === undefined && !required) return undefined;
    if (typeof v !== "string" || !v.trim()) {
      at(path, "a non-empty string");
      return undefined;
    }
    return v;
  };
  const list = (v: unknown, path: string, check?: (s: string, p: string) => void): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      at(path, "a list of strings");
      return [];
    }
    return v.flatMap((item, i) => {
      if (typeof item !== "string" || !item.trim()) {
        at(`${path}[${i}]`, "a non-empty string");
        return [];
      }
      check?.(item, `${path}[${i}]`);
      return [item];
    });
  };
  const num = (v: unknown, path: string, min = 0): number | undefined => {
    if (v === undefined) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min) {
      at(path, `a number ≥ ${min}`);
      return undefined;
    }
    return v;
  };
  const count = (v: unknown, path: string): number | undefined => {
    if (v === undefined) return undefined;
    if (!Number.isInteger(v) || (v as number) < 1) {
      at(path, "a whole number ≥ 1");
      return undefined;
    }
    return v as number;
  };

  const name = str(value.name, "name") ?? "";
  if (name && !NAME.test(name)) at("name", "letters, digits, '.', '_' or '-'");
  const role = value.role as JobRole;
  if (!JOB_ROLES.includes(role)) at("role", `one of ${JOB_ROLES.join(", ")}`);

  // params
  const params: Record<string, JobParam> = {};
  if (value.params !== undefined && !isObject(value.params)) at("params", "a map of param name to { type?, description?, default?, required?, … }");
  else if (isObject(value.params)) {
    for (const [p, raw] of Object.entries(value.params)) {
      if (p.startsWith("$")) continue;
      const path = `params.${p}`;
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(p)) at(path, "a param name is letters, digits, '_' or '-'");
      if (RESERVED.has(p)) at(path, `"${p}" is a placeholder of every job; name the param otherwise`);
      const spec = raw === null ? {} : raw;
      if (!isObject(spec)) {
        at(path, "{ type?, description?, default?, required?, min?, max?, values?, maxLength? }");
        continue;
      }
      for (const k of own(spec)) if (!PARAM_FIELDS.has(k)) at(`${path}.${k}`, "unknown field");
      const type = (spec.type ?? "string") as ParamType;
      if (!PARAM_TYPES.includes(type)) {
        at(`${path}.type`, `one of ${PARAM_TYPES.join(", ")}`);
        continue;
      }
      const param: JobParam = { type, required: spec.required === true };
      if (typeof spec.description === "string") param.description = spec.description;
      if (spec.required !== undefined && typeof spec.required !== "boolean") at(`${path}.required`, "true or false");
      for (const bound of ["min", "max"] as const) {
        if (spec[bound] === undefined) continue;
        if (type !== "integer" && type !== "number") at(`${path}.${bound}`, "only an integer or a number has bounds");
        else if (typeof spec[bound] !== "number" || !Number.isFinite(spec[bound])) at(`${path}.${bound}`, "a number");
        else param[bound] = spec[bound] as number;
      }
      if (param.min !== undefined && param.max !== undefined && param.min > param.max) at(path, `min is above max (${param.min} > ${param.max})`);
      if (type === "enum") {
        if (!Array.isArray(spec.values) || spec.values.length === 0) at(`${path}.values`, "an enum lists its values: [a, b, …]");
        else {
          param.values = [];
          spec.values.forEach((v, i) => {
            if ((typeof v !== "string" && typeof v !== "number") || !ENUM_VALUE.test(String(v))) at(`${path}.values[${i}]`, "a plain word (letters, digits, '.', '_', '+' or '-')");
            else param.values!.push(String(v));
          });
        }
      } else if (spec.values !== undefined) at(`${path}.values`, "only an enum has values");
      if (spec.maxLength !== undefined) {
        if (type !== "string") at(`${path}.maxLength`, "only a string has a maxLength");
        else if (!Number.isInteger(spec.maxLength) || (spec.maxLength as number) < 1) at(`${path}.maxLength`, "a whole number ≥ 1");
        else param.maxLength = spec.maxLength as number;
      }
      const def = spec.default;
      if (def !== undefined && typeof def !== "string" && typeof def !== "number") at(`${path}.default`, "a string or a number");
      else if (def !== undefined) {
        const problem = paramValueProblem(param, String(def));
        if (problem) at(`${path}.default`, problem);
        else param.default = String(def);
      }
      params[p] = param;
    }
  }
  const variables = new Map<string, string>();
  for (const p of Object.keys(params)) {
    const v = paramVariable(p);
    if (variables.has(v)) at(`params.${p}`, `"${p}" and "${variables.get(v)}" are the same shell variable (${v}); rename one`);
    else variables.set(v, p);
  }
  // a placeholder in quotes, or a text param where bash evaluates a number or a name
  const unquoted = (text: string, path: string) => {
    const seen = new Set<string>();
    for (const { name: p, context } of placeholderContexts(text)) {
      if (seen.has(p + context)) continue;
      seen.add(p + context);
      if (context === '"' || context === "'") at(path, `{{${p}}} is inside ${context === '"' ? "double" : "single"} quotes: put it outside them (a placeholder is already one quoted word)`);
      else if (Object.hasOwn(params, p) && !ARITHMETIC_SAFE.has(params[p]!.type)) {
        at(path, `{{${p}}} is inside ${context}, where bash reads a value as a number or a name and can run what is in it: declare ${p} an integer, a number or an enum, or keep it out of ${context}`);
      }
    }
  };
  const known = (allowed: readonly string[], text: string, path: string, withParams = true) => {
    for (const p of placeholdersIn(text)) {
      if (!allowed.includes(p) && !(withParams && Object.hasOwn(params, p))) at(path, `{{${p}}} is not a placeholder here (${[...allowed, ...(withParams ? Object.keys(params) : [])].join(", ")})`);
    }
  };

  // planner
  let planner: JobDeclaration["planner"] = { unit: name };
  if (value.planner !== undefined) {
    if (!isObject(value.planner)) at("planner", "{ unit, amount? }");
    else {
      for (const k of own(value.planner)) if (!["unit", "amount"].includes(k)) at(`planner.${k}`, "unknown field");
      const unit = str(value.planner.unit, "planner.unit");
      const amount = str(value.planner.amount, "planner.amount", false);
      if (amount && !Object.hasOwn(params, amount)) at("planner.amount", `"${amount}" is not one of the job's params`);
      else if (amount && params[amount]!.type !== "integer" && params[amount]!.type !== "number") {
        at("planner.amount", `"${amount}" counts the planner's units: declare it an integer or a number`);
      }
      planner = { unit: unit ?? name, ...(amount ? { amount } : {}) };
    }
  }
  let estimate: JobDeclaration["estimate"];
  if (value.estimate !== undefined) {
    if (!isObject(value.estimate)) at("estimate", "{ startSeconds, unitSeconds }");
    else {
      for (const k of own(value.estimate)) if (!["startSeconds", "unitSeconds"].includes(k)) at(`estimate.${k}`, "unknown field");
      const s = num(value.estimate.startSeconds, "estimate.startSeconds");
      const u = num(value.estimate.unitSeconds, "estimate.unitSeconds");
      if (s === undefined && value.estimate.startSeconds === undefined) at("estimate.startSeconds", "required");
      if (u === undefined && value.estimate.unitSeconds === undefined) at("estimate.unitSeconds", "required");
      if (s !== undefined && u !== undefined) estimate = { startSeconds: s, unitSeconds: u };
    }
  }

  // install
  const rawInstall = value.install ?? {};
  const install: JobInstall = {
    apt: [], pip: [], python: ["python3"], venv: false, systemSitePackages: true, downloads: [], git: [], run: [], kit: [], env: {}, threadsPerProcess: "auto", services: [],
  };
  if (!isObject(rawInstall)) at("install", "an object");
  else {
    for (const k of own(rawInstall)) if (!INSTALL.has(k)) at(`install.${k}`, "unknown field");
    install.apt = list(rawInstall.apt, "install.apt", (s, p) => void (PACKAGE.test(s) || at(p, "not a package name")));
    install.pip = list(rawInstall.pip, "install.pip", (s, p) => void (PACKAGE.test(s) || at(p, "not a package spec")));
    if (rawInstall.python !== undefined) {
      install.python = typeof rawInstall.python === "string" ? [rawInstall.python] : list(rawInstall.python, "install.python");
      for (const [i, p] of install.python.entries()) if (!/^[A-Za-z0-9_./~+-]+$/.test(p)) at(`install.python[${i}]`, "a program name or path");
    }
    install.venv = rawInstall.venv === undefined ? install.pip.length > 0 : rawInstall.venv === true;
    if (rawInstall.venv !== undefined && typeof rawInstall.venv !== "boolean") at("install.venv", "true or false");
    if (install.pip.length > 0 && !install.venv) at("install.venv", "pip installs into the job's venv: venv cannot be false with pip packages");
    if (rawInstall.systemSitePackages !== undefined) {
      if (typeof rawInstall.systemSitePackages !== "boolean") at("install.systemSitePackages", "true or false");
      else install.systemSitePackages = rawInstall.systemSitePackages;
    }
    if (rawInstall.downloads !== undefined) {
      if (!Array.isArray(rawInstall.downloads)) at("install.downloads", "a list of { url, to, sha256?, extract? }");
      else rawInstall.downloads.forEach((d, i) => {
        const path = `install.downloads[${i}]`;
        if (!isObject(d)) return void at(path, "{ url, to, sha256?, extract? }");
        for (const k of own(d)) if (!["url", "to", "sha256", "extract"].includes(k)) at(`${path}.${k}`, "unknown field");
        const url = str(d.url, `${path}.url`);
        if (url && !/^https:\/\/[^\s'"`$\\]+$/.test(url)) at(`${path}.url`, "an https URL without quotes or spaces");
        const to = str(d.to, `${path}.to`);
        if (to && !safeGlob(to)) at(`${path}.to`, "a relative path inside the job's environment");
        if (to && /[*?{}[\]]/.test(to)) at(`${path}.to`, "a path, not a glob");
        if (d.sha256 !== undefined && (typeof d.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(d.sha256))) at(`${path}.sha256`, "64 hex digits");
        if (d.extract !== undefined && typeof d.extract !== "boolean") at(`${path}.extract`, "true or false");
        if (url && to) install.downloads.push({ url, to, ...(typeof d.sha256 === "string" ? { sha256: d.sha256 } : {}), extract: d.extract === true });
      });
    }
    if (rawInstall.git !== undefined) {
      if (!Array.isArray(rawInstall.git)) at("install.git", "a list of { repo, ref?, dir }");
      else rawInstall.git.forEach((g, i) => {
        const path = `install.git[${i}]`;
        if (!isObject(g)) return void at(path, "{ repo, ref?, dir }");
        for (const k of own(g)) if (!["repo", "ref", "dir"].includes(k)) at(`${path}.${k}`, "unknown field");
        const repo = str(g.repo, `${path}.repo`);
        if (repo && !/^https:\/\/[^\s'"`$\\]+$/.test(repo)) at(`${path}.repo`, "an https URL");
        const ref = str(g.ref, `${path}.ref`, false);
        if (ref && !/^[A-Za-z0-9._/-]+$/.test(ref)) at(`${path}.ref`, "a branch, tag or commit");
        const dir = str(g.dir, `${path}.dir`);
        if (dir && (!safeGlob(dir) || /[*?{}[\]]/.test(dir))) at(`${path}.dir`, "a relative folder inside the job's environment");
        if (repo && dir) install.git.push({ repo, dir, ...(ref ? { ref } : {}) });
      });
    }
    install.run = list(rawInstall.run, "install.run", (s, p) => known(INSTALL_PLACEHOLDERS, s, p, false));
    install.kit = list(rawInstall.kit, "install.kit", (s, p) => void (safeGlob(s) || at(p, "a relative glob inside the kit")));
    if (rawInstall.env !== undefined) {
      if (!isObject(rawInstall.env)) at("install.env", "a map of NAME to value");
      else for (const [k, v] of Object.entries(rawInstall.env)) {
        if (k.startsWith("$")) continue;
        if (!ENV_KEY.test(k)) at(`install.env.${k}`, "not a variable name");
        if (typeof v !== "string" && typeof v !== "number") at(`install.env.${k}`, "a string or a number");
        else {
          install.env[k] = String(v);
          known([...COMMAND_PLACEHOLDERS], String(v), `install.env.${k}`, false);
        }
      }
    }
    const tpp = rawInstall.threadsPerProcess;
    if (tpp !== undefined) {
      if (tpp === "auto" || tpp === "off") install.threadsPerProcess = tpp;
      else if (Number.isInteger(tpp) && (tpp as number) >= 1) install.threadsPerProcess = tpp as number;
      else at("install.threadsPerProcess", '"auto", "off" or a whole number ≥ 1');
    }
    const check = str(rawInstall.check, "install.check", false);
    if (check) install.check = check;
    if (install.check) known(INSTALL_PLACEHOLDERS, install.check, "install.check", false);
    if (rawInstall.services !== undefined) {
      if (!Array.isArray(rawInstall.services)) at("install.services", "a list of { name, command, ready, timeoutSeconds? }");
      else rawInstall.services.forEach((s, i) => {
        const path = `install.services[${i}]`;
        if (!isObject(s)) return void at(path, "{ name, command, ready, timeoutSeconds? }");
        for (const k of own(s)) if (!["name", "command", "ready", "timeoutSeconds"].includes(k)) at(`${path}.${k}`, "unknown field");
        const n = str(s.name, `${path}.name`);
        if (n && !NAME.test(n)) at(`${path}.name`, "letters, digits, '.', '_' or '-'");
        const command = str(s.command, `${path}.command`);
        const ready = str(s.ready, `${path}.ready`);
        if (command) known(INSTALL_PLACEHOLDERS, command, `${path}.command`, false);
        if (ready) known(INSTALL_PLACEHOLDERS, ready, `${path}.ready`, false);
        const timeout = num(s.timeoutSeconds, `${path}.timeoutSeconds`, 1);
        if (n && command && ready) install.services.push({ name: n, command, ready, timeoutSeconds: timeout ?? 300 });
      });
    }
  }

  const kitRoot = value.kitRoot === undefined ? "." : str(value.kitRoot, "kitRoot") ?? ".";
  if (!relativeFolder(kitRoot)) at("kitRoot", "a relative folder (names, '.' or '..' steps joined by '/'), never an absolute path");

  // inputs, command, outputs
  const inputs = list(value.inputs, "inputs", (s, p) => {
    const plain = s.replace(PLACEHOLDER, "x");
    if (!safeGlob(plain)) at(p, "a relative glob inside the unit's folder (no spaces, quotes or '..')");
    for (const ph of placeholdersIn(s)) if (!Object.hasOwn(params, ph)) at(p, `{{${ph}}} is not one of the job's params`);
  });
  if (value.inputs === undefined) at("inputs", "required (a list of globs; [] for none)");
  const command = str(value.command, "command") ?? "";
  if (command) {
    known(COMMAND_PLACEHOLDERS, command, "command");
    unquoted(command, "command");
  }

  const outputs: JobOutput[] = [];
  if (!Array.isArray(value.outputs) || value.outputs.length === 0) at("outputs", "a non-empty list of globs or { glob, keep?, stream?, list?, settleSeconds?, remove? }");
  else value.outputs.forEach((o, i) => {
    const path = `outputs[${i}]`;
    const spec = typeof o === "string" ? { glob: o } : o;
    if (!isObject(spec)) return void at(path, "a glob or { glob, … }");
    for (const k of own(spec)) if (!OUTPUT.has(k)) at(`${path}.${k}`, "unknown field");
    const glob = str(spec.glob, `${path}.glob`);
    if (glob && (!safeGlob(glob) || glob.startsWith("!"))) at(`${path}.glob`, "a relative glob inside the unit's {{out}}");
    const stream = (spec.stream ?? "end") as StreamMode;
    if (!STREAM_MODES.includes(stream)) at(`${path}.stream`, `one of ${STREAM_MODES.join(", ")}`);
    const listFile = str(spec.list, `${path}.list`, false);
    if (stream === "listed" && !listFile) at(`${path}.list`, "required with stream: listed");
    if (listFile && (!safeGlob(listFile) || /[*?{}[\]]/.test(listFile))) at(`${path}.list`, "a relative file under {{out}}");
    const settle = num(spec.settleSeconds, `${path}.settleSeconds`, 1);
    for (const flag of ["keep", "remove"] as const) if (spec[flag] !== undefined && typeof spec[flag] !== "boolean") at(`${path}.${flag}`, "true or false");
    if (glob) outputs.push({
      glob, keep: spec.keep !== false, stream, remove: spec.remove === true,
      ...(listFile ? { list: listFile } : {}), ...(settle !== undefined ? { settleSeconds: settle } : {}),
    });
  });

  // parallelism
  const parallelism: JobParallelism = { processes: "auto" };
  if (value.parallelism !== undefined) {
    if (!isObject(value.parallelism)) at("parallelism", "{ processes?, cpusPerProcess?, gpuMemoryGbPerProcess?, maxProcesses? }");
    else {
      const p = value.parallelism;
      for (const k of own(p)) if (!PARALLEL.has(k)) at(`parallelism.${k}`, "unknown field");
      if (p.processes !== undefined && p.processes !== "auto") {
        const n = count(p.processes, "parallelism.processes");
        if (n !== undefined) parallelism.processes = n;
      }
      const cpus = num(p.cpusPerProcess, "parallelism.cpusPerProcess", 0.1);
      const gpu = num(p.gpuMemoryGbPerProcess, "parallelism.gpuMemoryGbPerProcess", 0.1);
      const most = count(p.maxProcesses, "parallelism.maxProcesses");
      if (cpus !== undefined) parallelism.cpusPerProcess = cpus;
      if (gpu !== undefined) parallelism.gpuMemoryGbPerProcess = gpu;
      if (most !== undefined) parallelism.maxProcesses = most;
      if (gpu !== undefined && role === "heavy-cpu") at("parallelism.gpuMemoryGbPerProcess", "a heavy-cpu job has no GPU to share");
    }
  }

  let final: JobDeclaration["final"];
  if (value.final !== undefined) {
    if (!isObject(value.final)) at("final", "{ command, output? }");
    else {
      for (const k of own(value.final)) if (!["command", "output"].includes(k)) at(`final.${k}`, "unknown field");
      const c = str(value.final.command, "final.command");
      const o = str(value.final.output, "final.output", false);
      if (c) {
        known(FINAL_PLACEHOLDERS, c, "final.command");
        unquoted(c, "final.command");
      }
      if (o) {
        known(["id"], o, "final.output");
        if (!safeGlob(o.replace(PLACEHOLDER, "x")) || /[*?{}[\]]/.test(o.replace(PLACEHOLDER, "x"))) at("final.output", "a relative file name in the unit's output folder");
      }
      if (c) final = { command: c, ...(o ? { output: o } : {}) };
    }
  }

  if (problems.length > 0) throw new MachineError("bad-job", `${where} is not a valid job: ${problems.join("; ")}`);
  return {
    name, role, planner, params, install, kitRoot, inputs, command, outputs, parallelism,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(estimate ? { estimate } : {}),
    ...(final ? { final } : {}),
  };
}

/**
 * What a declaration lacks to run on a rented machine, where nobody looks at
 * what it fetches: a sha256 for every download and a full commit for every
 * clone, so each run installs the same bytes. Empty when it may run there.
 */
export function rentedProblems(job: JobDeclaration): string[] {
  const problems: string[] = [];
  job.install.downloads.forEach((d, i) => {
    if (!d.sha256) problems.push(`install.downloads[${i}] (${d.url}): a sha256 is required on a rented machine`);
  });
  job.install.git.forEach((g, i) => {
    if (!g.ref || !/^[0-9a-f]{40}$/.test(g.ref)) problems.push(`install.git[${i}] (${g.repo}): ref must be a full commit (40 hex digits) on a rented machine, not ${g.ref ? `"${g.ref}"` : "the default branch"}`);
  });
  return problems;
}

/** Refuses a declaration that may not run on a rented machine (rentedProblems), before any machine starts. */
export function checkRented(job: JobDeclaration, where = job.name): void {
  const problems = rentedProblems(job);
  if (problems.length > 0) throw new MachineError("bad-job", `${where} cannot run on a rented machine: ${problems.join("; ")}`);
}

// ── Units ────────────────────────────────────────────────────────────────────

/** One unit of a batch, as the caller gives it. */
export interface UnitRequest {
  id: string;
  params?: Record<string, string | number>;
}

/** A unit's params with the declaration's defaults, each checked against its type, or every problem at once. */
export function unitParams(job: JobDeclaration, unit: UnitRequest): Record<string, string> {
  const problems: string[] = [];
  if (!NAME.test(unit.id)) problems.push(`id "${unit.id}": letters, digits, '.', '_' or '-', not starting with '.'`);
  const given = unit.params ?? {};
  const out: Record<string, string> = {};
  for (const k of Object.keys(given)) if (!Object.hasOwn(job.params, k)) problems.push(`param ${k}: not one of ${job.name}'s params (${Object.keys(job.params).join(", ") || "none"})`);
  for (const [k, spec] of Object.entries(job.params)) {
    const v = given[k] ?? spec.default;
    if (v === undefined) {
      if (spec.required) problems.push(`param ${k}: required`);
      continue;
    }
    if (typeof v !== "string" && typeof v !== "number") {
      problems.push(`param ${k}: a string or a number`);
      continue;
    }
    const problem = paramValueProblem(spec, String(v));
    if (problem) problems.push(`param ${k}: ${problem}`);
    else out[k] = String(v);
  }
  // A param that names an input is a path inside the unit's folder.
  for (const input of job.inputs) for (const p of placeholdersIn(input)) {
    const v = out[p];
    if (v !== undefined && !safeGlob(v)) problems.push(`param ${p}: "${v}" names an input, so it must be a relative path inside the unit's folder`);
  }
  if (problems.length > 0) throw new MachineError("bad-unit", `unit ${unit.id} of ${job.name}: ${problems.join("; ")}`);
  return out;
}

/** How many planner units one batch unit counts: its amount param, else 1. */
export function unitAmount(job: JobDeclaration, params: Record<string, string>): number {
  if (!job.planner.amount) return 1;
  const n = Number(params[job.planner.amount]);
  if (!Number.isFinite(n) || n <= 0) throw new MachineError("bad-unit", `${job.planner.amount} must be a positive number to count ${job.planner.unit} units, not "${params[job.planner.amount]}"`);
  return n;
}

/** Fills {{name}} from `values`; a placeholder without a value is left for the caller's check. */
export function fill(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (all, key: string) => (Object.hasOwn(values, key) ? values[key]! : all));
}

/** The shell variables the scripts give every unit process. */
export const SHELL_VARIABLES: Record<(typeof COMMAND_PLACEHOLDERS)[number], string> = {
  env: '"$SJ_ENV"', kit: '"$SJ_KIT"', in: '"$SJ_IN"', out: '"$SJ_OUT"', run: '"$SJ_RUN"', threads: '"$SJ_THREADS"', python: '"$SJ_PYTHON"', id: '"$SJ_UNIT"', lane: '"$SJ_LANE"',
};

const VARIABLE_NAMES: Record<(typeof COMMAND_PLACEHOLDERS)[number], string> = {
  env: "SJ_ENV", kit: "SJ_KIT", in: "SJ_IN", out: "SJ_OUT", run: "SJ_RUN", threads: "SJ_THREADS", python: "SJ_PYTHON", id: "SJ_UNIT", lane: "SJ_LANE",
};

const escapeDouble = (text: string) => text.replace(/[\\"$`]/g, "\\$&");

/** A value as one double-quoted shell word: its text kept, its placeholders the machine's variables. */
export function doubleQuoted(value: string): string {
  let out = "";
  let last = 0;
  for (const m of value.matchAll(PLACEHOLDER)) {
    out += escapeDouble(value.slice(last, m.index));
    const name = VARIABLE_NAMES[m[1] as keyof typeof VARIABLE_NAMES];
    out += name ? `\${${name}}` : escapeDouble(m[0]);
    last = m.index! + m[0].length;
  }
  return `"${out}${escapeDouble(value.slice(last))}"`;
}

/**
 * A command's params as shell: one single-quoted assignment per param (the
 * only place its value is written), and each {{param}} as its variable,
 * double-quoted. Expanding a variable never runs what is in it.
 */
export function paramShell(params: Record<string, string>): { assignments: string; values: Record<string, string> } {
  const lines: string[] = [];
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    const name = paramVariable(k);
    lines.push(`${name}=${shellQuote(v)}`);
    values[k] = `"\${${name}}"`;
  }
  return { assignments: lines.map((l) => `${l}\n`).join(""), values };
}

/** A unit's command as a shell script (stopping at the first failing line): the paths as the machine's variables, the params as their own. */
export function unitCommand(job: JobDeclaration, params: Record<string, string>): string {
  const { assignments, values } = paramShell(params);
  return `set -e\n${assignments}${fill(job.command, { ...values, ...SHELL_VARIABLES })}\n`;
}

/** Where a unit's final step runs here: its staging folder, its output folder, the final file, its id. */
export interface FinalPaths {
  staging: string;
  output: string;
  final: string;
  id: string;
}

/**
 * A unit's final step as a shell script, made as its command is: the paths
 * and the unit's id assigned once to variables of their own, the params to
 * theirs, each placeholder the variable's double-quoted expansion; it runs
 * in the staging folder and stops at the first failing line.
 */
export function finalCommand(job: JobDeclaration, params: Record<string, string>, paths: FinalPaths): string {
  if (!job.final) throw new MachineError("bad-job", `${job.name} has no final step`);
  const { assignments, values } = paramShell(params);
  const fixed = `SJ_STAGING=${shellQuote(paths.staging)}\nSJ_OUTPUT=${shellQuote(paths.output)}\nSJ_FINAL=${shellQuote(paths.final)}\nSJ_UNIT=${shellQuote(paths.id)}\n`;
  const filled = fill(job.final.command, { ...values, staging: '"$SJ_STAGING"', output: '"$SJ_OUTPUT"', final: '"$SJ_FINAL"', id: '"$SJ_UNIT"' });
  return `set -e\n${fixed}${assignments}cd "$SJ_STAGING"\n${filled}\n`;
}

/** A unit's input globs, its params filled. */
export function unitInputs(job: JobDeclaration, params: Record<string, string>): string[] {
  return job.inputs.map((g) => fill(g, params));
}

// ── Globs ────────────────────────────────────────────────────────────────────

/** A glob as a regular expression on a posix relative path: `**` any folders, `*` and `?` within one, `{a,b}`, `[…]`. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slashAfter = glob[i + 2] === "/";
        out += slashAfter ? "(?:[^/]+/)*" : ".*";
        i += slashAfter ? 2 : 1;
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "{") {
      depth++;
      out += "(?:";
    } else if (c === "}" && depth > 0) {
      depth--;
      out += ")";
    } else if (c === "," && depth > 0) out += "|";
    else if (c === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close === -1) out += "\\[";
      else {
        out += `[${glob.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = close;
      }
    } else out += c.replace(/[.+^$()|\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

/**
 * The same glob as a POSIX extended regular expression, for the machine's
 * shell (`[[ $p =~ $re ]]` in the pull script): it matches what
 * globToRegExp matches, so a result is shipped and removed there by the
 * rules that decide here whether it is kept. ERE has no `(?:`; a plain
 * group matches the same.
 */
export function globToEre(glob: string): string {
  return globToRegExp(glob).source.replace(/\(\?:/g, "(");
}

/** Whether `path` is selected by `globs`: matched by one, and not excluded by a later "!glob". */
export function selectedBy(globs: readonly string[], path: string): boolean {
  let selected = false;
  for (const g of globs) {
    if (g.startsWith("!")) {
      if (selected && globToRegExp(g.slice(1)).test(path)) selected = false;
    } else if (!selected && globToRegExp(g).test(path)) selected = true;
  }
  return selected;
}

/** The fixed folder a glob starts from ("artifacts" for "artifacts/**"), so a walk need not visit the whole unit. */
export function globBase(glob: string): string {
  const parts = glob.replace(/^!/, "").split("/");
  const fixed: string[] = [];
  for (const p of parts.slice(0, -1)) {
    if (/[*?{}[\]]/.test(p)) break;
    fixed.push(p);
  }
  return fixed.join("/");
}

// ── Parallelism ──────────────────────────────────────────────────────────────

/** What a machine has, as its probe says. */
export interface MachineFacts {
  /** nproc. */
  cores: number;
  /** The container's CPU quota (cgroup cpu.max), when it has one: RunPod gives a share of the host and nproc may show the host. */
  cpuQuota?: number;
  /** One entry per GPU: its memory in GiB. */
  gpuMemoryGb: number[];
}


export interface Lanes {
  processes: number;
  /** Threads each process may use (OMP/BLAS/OpenCV), so processes do not fight for the cores. */
  threads: number;
  cores: number;
  gpus: number;
  /** Why this many. */
  reason: string;
}

/**
 * How many unit processes a machine runs at once, and how many threads
 * each: a fixed number, or from its real cores (cpusPerProcess) and its
 * GPUs' memory (gpuMemoryGbPerProcess, per GPU), never more than the units
 * or maxProcesses. With neither, one process with every core.
 */
export function lanesFor(job: JobDeclaration, facts: MachineFacts, units: number): Lanes {
  const cores = realCores(facts);
  const gpus = facts.gpuMemoryGb.length;
  const p = job.parallelism;
  const limits: string[] = [];
  let processes: number;
  if (p.processes !== "auto") {
    processes = p.processes;
    limits.push(`${p.processes} set by the job`);
  } else {
    const caps: number[] = [];
    if (p.cpusPerProcess) {
      caps.push(Math.max(1, Math.floor(cores / p.cpusPerProcess)));
      limits.push(`${cores} cores / ${p.cpusPerProcess} per process`);
    }
    if (p.gpuMemoryGbPerProcess) {
      const perGpu = facts.gpuMemoryGb.map((gb) => Math.floor(gb / p.gpuMemoryGbPerProcess!));
      caps.push(Math.max(gpus > 0 ? 1 : 0, perGpu.reduce((a, b) => a + b, 0)));
      limits.push(`${gpus} GPU(s) of ${facts.gpuMemoryGb.map((g) => `${g} GB`).join(", ") || "none"} / ${p.gpuMemoryGbPerProcess} GB per process`);
    }
    processes = caps.length > 0 ? Math.min(...caps) : 1;
    if (caps.length === 0) limits.push("one process with every core");
  }
  if (p.maxProcesses && processes > p.maxProcesses) {
    processes = p.maxProcesses;
    limits.push(`at most ${p.maxProcesses}`);
  }
  if (processes > units) {
    processes = units;
    limits.push(`${units} unit(s)`);
  }
  processes = Math.max(1, processes);
  const auto = Math.max(1, Math.floor(cores / processes));
  const threads = typeof job.install.threadsPerProcess === "number" ? job.install.threadsPerProcess : auto;
  return { processes, threads, cores, gpus, reason: limits.join("; ") };
}

// ── The machine's scripts ────────────────────────────────────────────────────

/** Where a run lives on its machine. */
export interface RunPaths {
  /** The job's environment, kept between runs on a fixed workstation: venv, downloads, clones. */
  env: string;
  /** The run's own folder, removed after the run. */
  run: string;
}

/** A shell word for a remote path that may start with "~/" (left for the shell to expand). */
export function remotePath(p: string): string {
  return p.startsWith("~/") ? `"$HOME"/${shellQuote(p.slice(2))}` : shellQuote(p);
}

/** What the environment holds: the install recipe, hashed. A fixed workstation keeps an environment per fingerprint. */
export function installFingerprint(job: JobDeclaration): string {
  const { kit: _kit, env: _env, threadsPerProcess: _t, check: _c, services: _s, ...recipe } = job.install;
  return createHash("sha256").update(JSON.stringify(recipe)).digest("hex").slice(0, 12);
}

/** The folder name of a job's environment under the jobs root. */
export function envName(job: JobDeclaration): string {
  return `${job.name}-${installFingerprint(job)}`;
}

/** A download that stalls (under 1 MB/s for a minute, as the ComfyUI install's models) fails and is retried, instead of billing until the run's limit. */
const STALL_CURL = "--connect-timeout 30 --speed-limit 1000000 --speed-time 60";
/**
 * Where a download may go and how much may come: https at every hop, five of
 * them, and 100 GiB (a model's weights come in files of tens of GB). curl
 * before 8.4 holds the size only when the server says it; `ulimit` (in 1 KiB
 * blocks, where the shell has it) holds what is written whatever is said.
 */
const MAX_DOWNLOAD_GIB = 100;
const HOLD_CURL = `--proto '=https' --proto-redir '=https' --max-redirs 5 --max-filesize ${MAX_DOWNLOAD_GIB * 1024 ** 3}`;
const HOLD_FILE = `ulimit -f ${MAX_DOWNLOAD_GIB * 1024 ** 2} 2>/dev/null`;
/** A clone that stalls (under 1 kB/s for a minute) fails. */
const STALL_GIT = "-c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60";

/**
 * The lock around making an environment (`sj_lock`, `sj_unlock`): flock where
 * there is one, released when the script ends however it ends; elsewhere
 * (macOS, Git Bash) a folder made atomically, naming its holder, taken over
 * when that process is gone or, never named, after a minute. Both live in
 * the jobs root's `locks/`, never beside the environments in `env/`, which
 * holds environments only.
 */
const INSTALL_LOCK = [
  'SJ_LOCKED=""',
  'SJ_LOCK="${SJ_ENV%/*/*}/locks/${SJ_ENV##*/}"',
  "sj_lock() {",
  '  mkdir -p "${SJ_LOCK%/*}"',
  '  if command -v flock >/dev/null 2>&1 && exec 9>"$SJ_LOCK.lock"; then',
  '    flock -n 9 || { echo "SJ install: waiting for another run making this environment" >&2; flock 9; }',
  "    SJ_LOCKED=flock; return 0",
  "  fi",
  '  if ! mkdir "$SJ_LOCK.lockdir" 2>/dev/null; then',
  '    echo "SJ install: waiting for another run making this environment" >&2',
  '    until mkdir "$SJ_LOCK.lockdir" 2>/dev/null; do',
  '      o=$(cat "$SJ_LOCK.lockdir/pid" 2>/dev/null)',
  '      if [ -n "$o" ]; then kill -0 "$o" 2>/dev/null || rm -rf "$SJ_LOCK.lockdir"',
  '      elif [ -n "$(find "$SJ_LOCK.lockdir" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then rm -rf "$SJ_LOCK.lockdir"; fi',
  "      sleep 2",
  "    done",
  "  fi",
  '  echo $$ > "$SJ_LOCK.lockdir/pid"; SJ_LOCKED=dir',
  "  trap 'sj_unlock' EXIT",
  "}",
  'sj_unlock() { case "$SJ_LOCKED" in flock) exec 9>&-;; dir) rm -rf "$SJ_LOCK.lockdir";; esac; SJ_LOCKED=""; }',
];

const EXTRACT = (file: string) =>
  `case ${file} in *.tar.gz|*.tgz|*.tar.xz|*.tar.bz2|*.tar.zst|*.tar) tar -xf ${file} -C "$(dirname ${file})";; *.zip) (cd "$(dirname ${file})" && unzip -q -o ${file});; esac`;

/**
 * The install script: system packages (on a rented machine; elsewhere only
 * checked), downloads, clones and the venv side by side, the job's own
 * lines, the check, then its services started and waited for. An
 * environment already made from the same recipe is reused. It ends by
 * writing the install's seconds; any failure stops it with the log's tail.
 */
export function installScript(job: JobDeclaration, paths: RunPaths, options: { system: boolean }): string {
  const i = job.install;
  const python = i.venv ? '"$SJ_ENV/venv/bin/python"' : '"$SJ_PY"';
  const fillInstall = (text: string) => fill(text, { env: '"$SJ_ENV"', python });
  const lines: string[] = [
    "set -u",
    `SJ_ENV=${remotePath(paths.env)}; SJ_RUN=${remotePath(paths.run)}`,
    'mkdir -p "$SJ_ENV" "$SJ_RUN"',
    "t0=$(date +%s)",
    'fail() { echo "SJ install failed: $*" >&2; exit 1; }',
    'SUDO=""; if [ "$(id -u 2>/dev/null || echo 0)" != 0 ] && command -v sudo >/dev/null 2>&1; then SUDO=sudo; fi',
    `SJ_PY=""; for p in ${i.python.map((p) => remotePath(p)).join(" ")}; do if command -v "$p" >/dev/null 2>&1; then SJ_PY=$(command -v "$p"); break; fi; done`,
    ...INSTALL_LOCK,
    // Two runs of the same job on one machine share the environment: one installs, the other waits for it and reuses it.
    'if [ ! -e "$SJ_ENV/.ready" ]; then sj_lock; fi',
    'if [ ! -e "$SJ_ENV/.ready" ]; then',
    "  pids=\"\"",
  ];
  if (i.apt.length > 0) {
    const pkgs = i.apt.map(shellQuote).join(" ");
    lines.push(options.system
      ? `  ( $SUDO apt-get -o DPkg::Lock::Timeout=300 update -qq && DEBIAN_FRONTEND=noninteractive $SUDO apt-get -o DPkg::Lock::Timeout=300 install -y -qq ${pkgs} >/dev/null ) & pids="$pids $!"`
      // A fixed workstation or this machine: its system is the operator's; say what is missing, install nothing.
      : `  if command -v dpkg >/dev/null 2>&1; then missing=""; for p in ${pkgs}; do dpkg -s "$p" >/dev/null 2>&1 || missing="$missing $p"; done; [ -z "$missing" ] || fail "system packages missing here:$missing (install them on this machine; the studio installs system packages only on a rented one)"; fi`);
  }
  for (const d of i.downloads) {
    const file = `"$SJ_ENV"/${shellQuote(d.to)}`;
    const check = d.sha256 ? ` && echo ${shellQuote(`${d.sha256}  ${d.to}`)} | (cd "$SJ_ENV" && sha256sum -c --quiet -)` : "";
    lines.push(`  ( mkdir -p "$(dirname ${file})" && ( ${HOLD_FILE}; curl -fsSL --retry 3 ${STALL_CURL} -o ${file} ${HOLD_CURL} ${shellQuote(d.url)} )${check}${d.extract ? ` && ${EXTRACT(file)}` : ""} || { echo "download failed: ${d.url}" >&2; exit 1; } ) & pids="$pids $!"`);
  }
  for (const g of i.git) {
    const dir = `"$SJ_ENV"/${shellQuote(g.dir)}`;
    lines.push(`  ( rm -rf ${dir} && git ${STALL_GIT} clone -q ${g.ref && !/^[0-9a-f]{7,40}$/.test(g.ref) ? `--depth 1 --branch ${shellQuote(g.ref)} ` : ""}${shellQuote(g.repo)} ${dir}${g.ref && /^[0-9a-f]{7,40}$/.test(g.ref) ? ` && git -C ${dir} checkout -q ${shellQuote(g.ref)}` : ""} || { echo "clone failed: ${g.repo}" >&2; exit 1; } ) & pids="$pids $!"`);
  }
  if (i.venv) {
    const site = i.systemSitePackages ? " --system-site-packages" : "";
    const pip = i.pip.length > 0 ? ` && "$SJ_ENV/venv/bin/python" -m pip install -q ${i.pip.map(shellQuote).join(" ")}` : "";
    lines.push(`  ( [ -n "$SJ_PY" ] || { echo "no Python (${i.python.join(", ")})" >&2; exit 1; }; "$SJ_PY" -m venv${site} "$SJ_ENV/venv"${pip} || { echo "venv or pip failed" >&2; exit 1; } ) & pids="$pids $!"`);
  }
  lines.push(
    '  for p in $pids; do wait "$p" || fail "a step failed (above)"; done',
    ...i.run.map((line) => `  ( cd "$SJ_ENV" && ${fillInstall(line)} ) || fail ${shellQuote(`install line failed: ${line.slice(0, 120)}`)}`),
    '  touch "$SJ_ENV/.ready"',
    "else",
    '  echo "SJ install: environment already made ($SJ_ENV)" >&2',
    "fi",
    "sj_unlock",
  );
  if (i.check) lines.push(`( ${fillInstall(i.check)} ) || fail ${shellQuote(`check failed: ${i.check.slice(0, 160)}`)}`);
  for (const s of i.services) {
    lines.push(
      `( cd "$SJ_ENV" && nohup bash -c ${shellQuote(fillInstall(s.command))} > "$SJ_RUN/service-${s.name}.log" 2>&1 < /dev/null & echo $! >> "$SJ_RUN/services.pid" )`,
      `ok=""; for n in $(seq 1 ${Math.ceil(s.timeoutSeconds / 2)}); do if ( ${fillInstall(s.ready)} ) >/dev/null 2>&1; then ok=1; break; fi; sleep 2; done`,
      `[ -n "$ok" ] || { tail -20 "$SJ_RUN/service-${s.name}.log" >&2; fail ${shellQuote(`service ${s.name} did not answer in ${s.timeoutSeconds} s`)}; }`,
    );
  }
  lines.push('echo "SJ install done in $(( $(date +%s) - t0 )) s" >&2');
  return `${lines.join("\n")}\n`;
}

/** The probe a run starts with: cores, the container's CPU quota, GPUs and their memory. */
export const PROBE_COMMAND = [
  REAL_CPUS_COMMAND,
  `if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | sed 's/^/gpu=/'; fi`,
].join("; ");

/** What the probe said. */
export function parseFacts(stdout: string): MachineFacts {
  const gpuMemoryGb: number[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [, value] = /^gpu=\s*([0-9.]+)/.exec(line.trim()) ?? [];
    const n = Number(value);
    if (n > 0) gpuMemoryGb.push(Math.round((n / 1024) * 10) / 10);
  }
  return { ...parseCpuFacts(stdout), gpuMemoryGb };
}

const THREAD_VARIABLES = ["OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS", "OPENCV_FOR_THREADS_NUM", "VECLIB_MAXIMUM_THREADS"];

/**
 * The run script: `processes` lanes, each taking the next unit nobody has
 * claimed (mkdir is the lock), running its command in its own folder with
 * the job's variables, and writing its exit code and seconds. One line on
 * stderr per unit started and finished, for progress. `all.done` at the end,
 * whatever happens.
 */
export function runScript(job: JobDeclaration, paths: RunPaths, lanes: Lanes): string {
  const i = job.install;
  const python = i.venv ? '"$SJ_ENV/venv/bin/python"' : '"$SJ_PY"';
  const threads = i.threadsPerProcess === "off" ? [] : THREAD_VARIABLES.map((v) => `export ${v}="$SJ_THREADS"`);
  const env = Object.entries(i.env).map(([k, v]) => `export ${k}=${doubleQuoted(v)}`);
  return `${[
    "set -u",
    `SJ_ENV=${remotePath(paths.env)}; SJ_RUN=${remotePath(paths.run)}`,
    `SJ_PY=""; for p in ${i.python.map((p) => remotePath(p)).join(" ")}; do if command -v "$p" >/dev/null 2>&1; then SJ_PY=$(command -v "$p"); break; fi; done`,
    // set before anything can fail: the pull waits for all.done
    'trap \'touch "$SJ_RUN/all.done" 2>/dev/null\' EXIT',
    'cd "$SJ_RUN" || exit 1',
    'mkdir -p claim .sergio out',
    'echo $$ > run.pid',
    `export SJ_ENV SJ_RUN SJ_KIT="$SJ_RUN/kit" SJ_PYTHON=${python} SJ_THREADS=${lanes.threads}`,
    "lane() {",
    "  k=$1",
    "  while read -r u; do",
    '    [ -n "$u" ] || continue',
    '    mkdir "$SJ_RUN/claim/$u" 2>/dev/null || continue',
    '    echo "SJ start $u lane $k" >&2',
    '    mkdir -p "$SJ_RUN/out/$u" "$SJ_RUN/u/$u"',
    "    t=$(date +%s)",
    "    (",
    '      cd "$SJ_RUN/u/$u" || exit 1',
    '      export SJ_IN="$SJ_RUN/u/$u" SJ_OUT="$SJ_RUN/out/$u" SJ_UNIT="$u" SJ_LANE="$k"',
    ...threads.map((l) => `      ${l}`),
    ...(lanes.gpus > 0 && job.role === "heavy-gpu" ? [`      export CUDA_VISIBLE_DEVICES=$(( k % ${lanes.gpus} ))`] : []),
    ...env.map((l) => `      ${l}`),
    '      exec bash "$SJ_RUN/cmd/$u.sh"',
    '    ) > "$SJ_RUN/.sergio/$u.log" 2>&1 < /dev/null',
    "    c=$?",
    '    echo "$c $(( $(date +%s) - t ))" > "$SJ_RUN/.sergio/$u.code.tmp" && mv "$SJ_RUN/.sergio/$u.code.tmp" "$SJ_RUN/.sergio/$u.code"',
    '    echo "SJ done $u code $c in $(( $(date +%s) - t )) s" >&2',
    '  done < "$SJ_RUN/units.txt"',
    "}",
    // each lane in a process group of its own (job control), named in lanes.pid: a cancelled run's clean-up stops the lane and what its unit started
    "set -m",
    `for k in $(seq 0 ${lanes.processes - 1}); do lane "$k" & echo $! >> "$SJ_RUN/lanes.pid"; done`,
    "wait",
    // every lane ended: all.done alone does not say so, as the EXIT trap writes it when the script is killed too
    'touch "$SJ_RUN/lanes.done"',
  ].join("\n")}\n`;
}

/**
 * The pull script: a stream of small tar archives on stdout. Each result of
 * a unit goes as soon as it is ready (listed by the tool, settled, or at the
 * unit's end), once; then the unit's log and exit code. It ends when every
 * unit has been sent after the run ended (a unit the run never finished is
 * sent as lost, code 255).
 */
export function pullScript(job: JobDeclaration, paths: RunPaths, options: { pollSeconds?: number } = {}): string {
  const poll = options.pollSeconds ?? 2;
  const atEnd = job.outputs.map((o) => o.glob).join(" ");
  const removeAll = job.outputs.filter((o) => o.remove).map((o) => shellQuote(globToEre(o.glob)));
  const streaming: string[] = [];
  for (const o of job.outputs) {
    if (o.stream === "listed") {
      const dir = o.list!.includes("/") ? o.list!.slice(0, o.list!.lastIndexOf("/")) : ".";
      streaming.push(
        `      if [ -f "out/$u/${o.list}" ]; then`,
        `        while read -r f; do f=\${f%$'\\r'}; [ -n "$f" ] || continue; p=$(cd "out/$u" && rel ${shellQuote(dir)}/"$f"); [ -f "out/$u/$p" ] || continue; matches "$p" ${shellQuote(globToEre(o.glob))} && ship "$u" "$p" ${o.remove ? "rm" : "keep"}; done < "out/$u/${o.list}"`,
        "      fi",
      );
    } else if (o.stream === "stable") {
      streaming.push(
        `      (cd "out/$u" 2>/dev/null && for f in ${o.glob}; do [ -f "$f" ] && echo "$f"; done) | while read -r f; do`,
        `        s=$(sizetime "out/$u/$f") || continue; key=".stable/$u/$f"; mkdir -p "$(dirname "$key")"`,
        `        if [ "$(cat "$key" 2>/dev/null)" = "$s" ] && [ $(( $(date +%s) - \${s#* } )) -ge ${o.settleSeconds ?? 10} ]; then ship "$u" "$f" ${o.remove ? "rm" : "keep"}; else echo "$s" > "$key"; fi`,
        "      done",
      );
    }
  }
  return `${[
    "set -u",
    `SJ_RUN=${remotePath(paths.run)}`,
    'cd "$SJ_RUN" || exit 1',
    "shopt -s globstar nullglob extglob",
    // bsdtar (macOS) would add an AppleDouble ._file next to each result that has extended attributes
    "export COPYFILE_DISABLE=1",
    'touch .sent; mkdir -p .sergio .stable',
    // a file's size and time: GNU stat, else BSD's (macOS)
    `sizetime() { stat -c '%s %Y' "$1" 2>/dev/null || stat -f '%z %m' "$1" 2>/dev/null; }`,
    // a path made plain: "a/./b" → "a/b"
    'rel() { local p=$1; p=${p#./}; while [[ $p == *"/./"* ]]; do p=${p//\\/.\\//\\/}; done; echo "${p#./}"; }',
    // a path against an output glob, as the studio matches it (globToEre): * and ? stop at /, braces are alternatives
    'matches() { local p=$1 re=$2; [[ $p =~ $re ]]; }',
    'ship() { local key="$1/$2"; grep -qxF -- "$key" .sent && return 0; [ -f "out/$key" ] || return 0; tar -cf - -C out -- "$key" || return 1; printf "%s\\n" "$key" >> .sent; [ "$3" = rm ] && rm -f -- "out/$key"; return 0; }',
    `remove() { local re; for re in ${removeAll.join(" ")}; do matches "$2" "$re" && { echo rm; return 0; }; done; echo keep; }`,
    "echo $$ > pull.pid",
    "lostpass=0",
    "while :; do",
    // the run's folder removed (a cancelled run's clean-up): nothing left to send
    "  [ -f units.txt ] || exit 1",
    "  fin=0; [ -e all.done ] && fin=1",
    "  left=0",
    "  while read -r u; do",
    '    [ -n "$u" ] || continue',
    '    grep -qxF -- ".sergio/$u" .sent && continue',
    '    if [ -e ".sergio/$u.code" ]; then',
    `      (cd "out/$u" 2>/dev/null && for f in ${atEnd}; do [ -f "$f" ] && echo "$f"; done) | while read -r f; do ship "$u" "$f" "$(remove "$u" "$f")"; done`,
    '      touch ".sergio/$u.log"',
    '      tar -cf - -- ".sergio/$u.log" ".sergio/$u.code"',
    '      printf "%s\\n" ".sergio/$u" >> .sent',
    "    else",
    "      left=1",
    ...streaming,
    '      if [ "$fin" = 1 ] && [ "$lostpass" = 1 ]; then echo "255 0" > ".sergio/$u.code"; echo "SJ the run ended before this unit did" >> ".sergio/$u.log"; fi',
    "    fi",
    '  done < units.txt',
    '  if [ "$fin" = 1 ]; then [ "$left" = 0 ] && break; lostpass=1; continue; fi',
    `  sleep ${poll}`,
    "done",
  ].join("\n")}\n`;
}
