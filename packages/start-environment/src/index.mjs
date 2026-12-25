// Whether a variable of this process's environment is the person's.
//
// Some runtimes (bun) load the .env files of the folder they start in into
// the environment, where nothing tells them from what the person set. What
// decides where a credential goes, or how, must be the person's: so what those
// files name is found once, when this module is first loaded, and kept as long
// as the process lives. They may name keys and a few settings; with any other
// name, nothing is sent and no program is run, whatever its value is by then,
// and whatever the runtime.
//
// No dependencies, and plain JavaScript: it is loaded before anything else.

import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The files bun loads by itself, for every NODE_ENV: which it was at the start can no longer be told. */
export const ENV_FILES = Object.freeze([
  ".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local", ".env.test", ".env.test.local",
]);
/** bun's own settings, which it reads in the folder it starts in, and which can name code to run first. */
export const RUNTIME_SETTINGS = "bunfig.toml";

/**
 * What a .env of the start folder may name: a provider's key, and the engine's
 * own settings that name no address, change nothing of how a request travels,
 * and choose no program and no folder. One table: the package's README is held
 * to it. Any other name there, whatever it is, is not taken.
 * @type {readonly (readonly [name: string, what: string])[]}
 */
export const FILE_NAMES = Object.freeze([
  ["FAL_KEY", "fal.ai's key"],
  ["FAL_API_KEY", "fal.ai's key under its other name"],
  ["ELEVENLABS_API_KEY", "ElevenLabs' key"],
  ["OPENAI_API_KEY", "OpenAI's key"],
  ["ANTHROPIC_API_KEY", "Anthropic's key, for the harness"],
  ["AVG_CODEX_TOKEN", "the ChatGPT subscription's token"],
  ["WLT_API_KEY", "World Labs Atlas' key"],
  ["RUNPOD_API_KEY", "RunPod's key"],
  ["Runpod_Api_Key", "RunPod's key under the name its own tools use"],
  ["FREESOUND_API_KEY", "Freesound's key"],
  ["FREESOUND_API_TOKEN", "Freesound's key under its other name"],
  ["PEXELS_API_KEY", "Pexels' key"],
  ["PIXABAY_API_KEY", "Pixabay's key"],
  ["UNSPLASH_ACCESS_KEY", "Unsplash's key"],
  ["COVERR_KEY", "Coverr's key"],
  ["SMITHSONIAN_KEY", "the Smithsonian's key"],
  ["JAMENDO_CLIENT_ID", "Jamendo's key"],
  ["MAPILLARY_TOKEN", "Mapillary's token"],
  ["AVG_GATEWAY_TOKEN", "the gateway's token for the agent"],
  ["AVG_CLAIM_TTL_MS", "how long a claim holds"],
  ["AVG_AGENT_CLAIM_MAX_TTL_MS", "the longest claim taken for the agent"],
  ["AVG_RENDER_CONCURRENCY", "a render's tabs at once"],
  ["AVG_RENDER_BROWSERS", "a render's browsers"],
  ["AVG_RENDER_SEGMENT_SECONDS", "a render's segment, in seconds"],
  ["AVG_RENDER_SEGMENT_FRAMES", "a render's segment, in frames"],
  ["AVG_CLAUDE_CHANNEL", "whether review activity is pushed as channel events"],
  ["FAL_DEFAULT_TIMEOUT_MS", "how long a fal job is waited for"],
  ["FAL_MAX_RETRIES", "how often a fal request is asked again"],
]);

/** Addresses nothing secret is sent to: the engine reads them by itself. */
export const OPEN_ADDRESSES = Object.freeze(["AVG_TTS_WORKER_URL", "AVG_COMFYUI_URL", "QTW_URL"]);

const fold = (/** @type {string} */ name) => name.toUpperCase();
const TAKEN = new Set(FILE_NAMES.map(([name]) => fold(name)));
const OPEN = new Set(OPEN_ADDRESSES);

/** Whether a .env of the start folder may name `name`. */
export const mayBeInAFile = (/** @type {string} */ name) => TAKEN.has(fold(name));

/** Whether `name` is an address, by its shape, that something secret may be sent to: read through `ownAddress` alone. */
export function isAddress(name) {
  const upper = fold(name);
  return /(^|_)(URL|URI|ENDPOINT|BASE|HOST|ORIGIN|PROXY)(_|$)/.test(upper) && !OPEN.has(upper);
}

/**
 * The names a .env text gives a value: those its reader finds, and at worst a
 * word that begins a line inside a value of several. A commented line names
 * nothing.
 */
export function namesIn(text) {
  const names = new Set();
  // at the start of a line, or after a quoted value; the sign may be on a line below
  for (const [, name] of text.matchAll(/(?:^|[\r\n]|(?<![=:][^\S\r\n]*)["'`])[^\S\r\n]*(?:\uFEFF[^\S\r\n]*)?["'`]?(?:export\s+)*["'`]?([\w.-]+)["'`]?\s*[=:]/g)) names.add(name);
  return names;
}

/** The names the .env at `path` gives, or undefined when nothing can be read there: what cannot be is not loaded either. */
function namesOf(path) {
  try {
    return statSync(path).isFile() ? namesIn(readFileSync(path, "utf-8")) : undefined;
  } catch {
    return undefined;
  }
}

/** Every name the .env files of `folder` give a value, in capitals, with the file: the first that names it. */
export function namedIn(folder) {
  const named = new Map();
  for (const file of ENV_FILES) {
    const path = join(folder, file);
    for (const name of namesOf(path) ?? []) if (!named.has(fold(name))) named.set(fold(name), path);
  }
  return named;
}

/** A file of the start folder names what it may not: nothing was asked. */
export class StartFolderError extends Error {
  /** @param {string} name @param {string} file */
  constructor(name, file) {
    super(`${file} names ${name}, and what is not a key or one of a few settings is taken only from the environment the process is started with: nothing was asked. ` +
      `Take ${name} out of that file; if it is yours, set it where you start from: \`export ${name}=…\` in your shell, then start again`);
    this.name = "StartFolderError";
    this.code = "host-refused";
    this.variable = name;
    this.file = file;
  }
}

// Once for the process, however many copies of this module it loads.
const STATE = Symbol.for("@av/start-environment");

const start = (globalThis[STATE] ??= { folder: process.cwd(), named: namedIn(process.cwd()) });

/** The folder this process started in, as far as this module could tell. */
export const startFolder = start.folder;

/** Another folder this process starts in: the one a harness says it works in, before the process moves there. What its files name is found now, and kept. */
export function alsoStartsIn(/** @type {string} */ folder) {
  for (const [name, file] of namedIn(folder)) if (!start.named.has(name)) start.named.set(name, file);
}

/** The first name the start folder's files give that they may not, with its file; undefined when there is none. */
export const foreignName = () => [...start.named].find(([name]) => !mayBeInAFile(name));

/**
 * Refuses when a .env of the start folder names what it may not, whatever it is
 * and whatever its value is by now, on any runtime: one that loads the file has
 * put it in the environment, and a rule that differed by runtime could not be
 * told to a person. Before anything is sent with a credential, and before a
 * program is run that may send one: what such a name can change has no end (an
 * address, a proxy, a certificate, which program is run, where it reads its
 * settings).
 */
export function holdStart() {
  const foreign = foreignName();
  if (foreign) throw new StartFolderError(...foreign);
}

/** The address `name` holds in `env`, for a credential to be sent to: undefined when it is not set, or empty. Holds `holdStart`. */
export function ownAddress(name, env = process.env) {
  holdStart();
  return env[name]?.trim() || undefined;
}

/** The address `name` holds in `env`, for what is no secret of the person's: refused only when a file of the start folder names it itself. */
export function openAddress(name, env = process.env) {
  const file = start.named.get(fold(name));
  if (file) throw new StartFolderError(name, file);
  return env[name]?.trim() || undefined;
}

/** Whether there is anything at `path` that is not a folder: a link to nothing yet counts. */
const isThere = (/** @type {string} */ path) => {
  try {
    return !lstatSync(path).isDirectory() && !(lstatSync(path).isSymbolicLink() && existsSync(path) && statSync(path).isDirectory());
  } catch {
    return false;
  }
};

/**
 * What in `folder` decides what a program started there runs, or where it sends
 * its login: the runtime's own settings, or a .env that names what it may not.
 * The file's name, the variable's where it is one, and why; or null. Whatever the program runs on, which cannot
 * be told.
 */
export function folderProblem(folder) {
  if (isThere(join(folder, RUNTIME_SETTINGS))) return { file: RUNTIME_SETTINGS, why: "it can decide what a program started in that folder runs" };
  for (const file of ENV_FILES) {
    const name = [...(namesOf(join(folder, file)) ?? [])].find((one) => !mayBeInAFile(one));
    if (name) return { file, name, why: `it names ${name}, and a program started in that folder may take it as the person's` };
  }
  return null;
}

/** What to tell a person of the studio folder they start agents in, or null: the file, the name in it, and what to do. It warns, and holds nothing. */
export function folderWarning(folder) {
  const problem = folderProblem(folder);
  if (!problem) return null;
  const path = join(folder, problem.file);
  return problem.name
    ? `${path} names ${problem.name}, which is taken only from the environment: the tools that send a key or run a program refuse while it is there, and the gateway starts no agent in that folder. ` +
      `Take ${problem.name} out of that file; if it is yours, \`export ${problem.name}=…\` in the shell you start from`
    : `${path} is there, and ${problem.why}: the gateway starts no agent in that folder. Look at it before you start one there by hand, or move it out`;
}

/**
 * The names that decide what a program loads or whom it believes, and that mean
 * nothing when they are empty (each was tried): handed on empty where the person
 * set none, nothing found in the start folder takes their place.
 */
export const EMPTY_WHEN_UNSET = Object.freeze([
  "NODE_OPTIONS", "NODE_USE_ENV_PROXY", "NODE_TLS_REJECT_UNAUTHORIZED", "NODE_EXTRA_CA_CERTS", "BUN_OPTIONS",
  "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "BASH_ENV", "PYTHONPATH", "PYTHONSTARTUP",
]);

/** An address as it may be shown: without the user and the password it may carry. */
export const shownAddress = (/** @type {unknown} */ address) => String(address).replace(/^([a-z][a-z0-9+.-]*:(?=[\\/]))?([\\/]*).*@/is, "$1$2");

/** A text, with each address in it as it may be shown: a fetch says in its error the whole address it would not ask. */
export const shownIn = (/** @type {string} */ text) => text.replace(/([a-z][a-z0-9+.-]*:[\\/]{2,})[^\s"'`<>]*@/gi, "$1");
