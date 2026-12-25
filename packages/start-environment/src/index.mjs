// Whether a variable of this process's environment is the person's.
//
// Some runtimes (bun) load the .env files of the folder they start in into
// the environment, where nothing tells them from what the person set. What
// decides where a credential goes, or how, must be the person's: so what those
// files name is found once, when this module is first loaded, and kept as long
// as the process lives. They may name keys and a few settings, with plain
// values; with any other name or value, nothing is sent and no program is run,
// whatever it is by then, and whatever the runtime.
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
 * The names a .env text gives a value, each with where it begins: those its
 * reader finds, and at worst a word that begins a line inside a value of
 * several. A commented line names nothing.
 */
function* naming(text) {
  // at the start of a line, or after a quoted value; the sign may be on a line below
  for (const { 1: name, index } of text.matchAll(/(?:^|[\r\n]|(?<![=:][^\S\r\n]*)["'`])[^\S\r\n]*(?:\uFEFF[^\S\r\n]*)?["'`]?(?:export\s+)*["'`]?([\w.-]+)["'`]?\s*[=:]/g)) yield { name, index };
}

/** The names of a .env text. */
export const namesIn = (/** @type {string} */ text) => new Set([...naming(text)].map(({ name }) => name));

/**
 * Where, from `first` on, a .env text holds a sign that makes a value something else than what is
 * written, by one reader or another: a `$`, a backtick or a `\`. (Each was tried
 * on the runtimes and on the engine's own reader.) Not in a commented line, but
 * where a quote is left open above it, so that the line may be inside a value.
 */
function unplain(text, first) {
  let open = false;
  let at = 0;
  for (const line of text.split(/(?<=[\r\n])/)) {
    const comment = /^\s*#/.test(line);
    if (!comment || open) {
      for (const { index } of line.matchAll(/[$`\\]/g)) if (at + index >= first) return at + index;
      if (line.split('"').length % 2 === 0 || line.split("'").length % 2 === 0) open = true;
    }
    at += line.length;
  }
  return -1;
}

/**
 * What a .env text names that it may not, or gives a value that is not plain:
 * the first name; undefined when there is none.
 */
export function foreignIn(text) {
  const names = [...naming(text)];
  const other = names.find(({ name }) => !mayBeInAFile(name));
  if (other) return { name: other.name, plain: true };
  if (names.length === 0) return undefined;
  // what stands before the first name is no value
  const sign = unplain(text, names[0].index);
  const holder = sign < 0 ? undefined : names.findLast(({ index }) => index < sign);
  return holder && { name: holder.name, plain: false };
}

/** What `foreignIn` says of the first .env file of `folder` that has any, with the file; null when none has. What cannot be read is not loaded either. */
function foreignOf(folder) {
  for (const file of ENV_FILES) {
    try {
      if (!statSync(join(folder, file)).isFile()) continue;
      const foreign = foreignIn(readFileSync(join(folder, file), "utf-8"));
      if (foreign) return { ...foreign, file };
    } catch {
      // not there, or not to be read
    }
  }
  return null;
}

/** Why such a file is not taken, after its name. Never the value. */
const whyNot = ({ name, plain }) => (plain
  ? `names ${name}, and what is not a key or one of a few settings is taken only from the environment`
  : `gives ${name} a value with a \`$\`, a backtick or a \`\\\` in it, which one program reads as it is written and another does not`);

/** A file of the start folder names what it may not, or gives a value that is not plain: nothing was asked. */
export class StartFolderError extends Error {
  /** @param {string} name @param {string} file @param {boolean} [plain] */
  constructor(name, file, plain = true) {
    super(`${file} ${whyNot({ name, plain })}: nothing was asked. ` +
      `Open that file and read the line, since an agent can write it; then take ${name} out of it and start again. If it is yours, set ${name} in the environment you start from (docs/running.md, "Moving a setting out of .env")`);
    this.name = "StartFolderError";
    this.code = "host-refused";
    this.variable = name;
    this.file = file;
  }
}

// Once for the process, however many copies of this module it loads.
const STATE = Symbol.for("@av/start-environment");

/** @param {string} folder */
const look = (folder) => {
  const foreign = foreignOf(folder);
  return foreign && { ...foreign, file: join(folder, foreign.file) };
};
const start = (globalThis[STATE] ??= { folder: process.cwd(), foreign: look(process.cwd()) });

/** The folder this process started in, as far as this module could tell. */
export const startFolder = start.folder;

/** Another folder this process starts in: the one a harness says it works in, before the process moves there. What its files hold is found now, and kept. */
export function alsoStartsIn(/** @type {string} */ folder) {
  start.foreign ??= look(folder);
}

/**
 * Refuses when a .env of the start folder names what it may not, or gives a
 * value that is not plain, whatever it is by now, on any runtime: one that loads
 * the file has put it in the environment, and a rule that differed by runtime
 * could not be told to a person. Before anything is sent with a credential or
 * with the gateway's token, and before a program is run that may send one: what
 * such a file can change has no end (an address, a proxy, a certificate, which
 * program is run, where it reads its settings, whose key is under a name).
 */
export function holdStart() {
  if (start.foreign) throw new StartFolderError(start.foreign.name, start.foreign.file, start.foreign.plain);
}

/** The address `name` holds in `env`, for a credential or a token to be sent to: undefined when it is not set, or empty. Holds `holdStart`. */
export function ownAddress(name, env = process.env) {
  holdStart();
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
  const foreign = foreignOf(folder);
  return foreign && { file: foreign.file, name: foreign.name, why: `it ${whyNot(foreign)}` };
}

/** What to tell a person of the studio folder they start agents in, or null: the file, the name in it, and what to do. It warns, and holds nothing. */
export function folderWarning(folder) {
  const problem = folderProblem(folder);
  if (!problem) return null;
  const path = join(folder, problem.file);
  return problem.name
    ? `${path} ${problem.why.replace(/^it /, "")}. The tools that ask anyone or run a program refuse while it is there, and the gateway starts no agent in that folder. ` +
      `Read the line, then take ${problem.name} out of that file; if it is yours, set it in the environment you start from (docs/running.md, "Moving a setting out of .env")`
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
