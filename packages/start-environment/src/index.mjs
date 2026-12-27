// Whether a variable of this process's environment is the person's.
//
// Some runtimes (bun) load the .env files of the folder they start in into
// the environment, where nothing tells them from what the person set. What
// decides where a credential goes, or how, must be the person's: so what those
// files name is found once, when this module is first loaded, and kept as long
// as the process lives. They may name keys and a few settings, in plain text;
// with anything else there, nothing is sent and no program is run,
// whatever it is by then, and whatever the runtime.
//
// No dependencies, and plain JavaScript: it is loaded before anything else.

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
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
 * to it. Any other name there, whatever it is, is not taken. What is listed is
 * what the studio reads there by its own reading, on every runtime (config.ts's
 * studioEnvironment); the harness's keys (HARNESS_NAMES) may be there, since a
 * person keeps their keys in one file, and are given to nothing of the engine's.
 * How long a claim holds is not here: it is a person's to say to the gateway.
 * @type {readonly (readonly [name: string, what: string])[]}
 */
export const FILE_NAMES = Object.freeze([
  ["FAL_KEY", "fal.ai's key"],
  ["FAL_API_KEY", "fal.ai's key under its other name"],
  ["ELEVENLABS_API_KEY", "ElevenLabs' key"],
  ["OPENAI_API_KEY", "OpenAI's key, for the harness: no program of the engine's reads it from there"],
  ["ANTHROPIC_API_KEY", "Anthropic's key, for the harness: no program of the engine's reads it from there"],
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
  ["AVG_RENDER_CONCURRENCY", "a render's tabs at once"],
  ["AVG_RENDER_BROWSERS", "a render's browsers"],
  ["AVG_RENDER_SEGMENT_SECONDS", "a render's segment, in seconds"],
  ["AVG_RENDER_SEGMENT_FRAMES", "a render's segment, in frames"],
  ["AVG_CLAUDE_CHANNEL", "whether review activity is pushed as channel events"],
]);

/** Of FILE_NAMES, the harness's: a .env may hold them, and the engine's own reading leaves them there. */
export const HARNESS_NAMES = Object.freeze(["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]);

/** Addresses nothing secret is sent to: the engine reads them by itself. */
export const OPEN_ADDRESSES = Object.freeze(["AVG_TTS_WORKER_URL", "AVG_COMFYUI_URL", "QTW_URL"]);

const fold = (/** @type {string} */ name) => name.toUpperCase();
const TAKEN = new Set(FILE_NAMES.map(([name]) => fold(name)));
/** Each as it is written; in capitals each is one of them too. */
const WRITTEN = new Set(FILE_NAMES.map(([name]) => name));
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
 * The names of a .env text that are one of FILE_NAMES but for the case of their
 * letters, each with how it is written: they may be there, and nothing reads them.
 * @param {string} text
 */
export const otherCaseIn = (text) => [...namesIn(text)].filter((name) => mayBeInAFile(name) && !WRITTEN.has(name)).map((name) => ({ name, written: fold(name) }));

/** What is said of such a name, after its file's: never its value. */
export const otherCaseWords = (/** @type {{ name: string, written: string }} */ { name, written }) =>
  `names ${name}, which is read only as ${written}: in other letters nothing takes it. Write it ${written}`;

/**
 * The signs that one reader or another makes something else of than what is
 * written. (Each was tried on the runtimes and on the engine's own reader.)
 */
const SIGNS = { "$": "a `$`", "`": "a backtick", "\\": "a `\\`" };

/**
 * What a .env text holds that it may not: a name that is not listed, else one of
 * the SIGNS, with its line; undefined when there is none. A sign counts wherever
 * it is, in a comment and before the first name too: where a comment and a value
 * begin and end is what readers do not agree on, so nothing here goes by it.
 */
export function foreignIn(text) {
  const other = [...naming(text)].find(({ name }) => !mayBeInAFile(name));
  if (other) return { name: other.name };
  const at = text.search(/[$`\\]/);
  return at < 0 ? undefined : { sign: SIGNS[text[at]], line: text.slice(0, at).split(/\r\n|\r|\n/).length };
}

/** The most a .env may hold: many times what every key and setting take. */
const MOST = 64 * 1024;
const TOO_LARGE = "is larger than 64 KB";
const codeOf = (/** @type {unknown} */ error) => /** @type {NodeJS.ErrnoException} */ (error).code ?? "no code";

/** What is at `path`, not followed: undefined when there is nothing, or a folder, and only then. An error of the look throws. */
function entryAt(path) {
  try {
    const entry = lstatSync(path);
    return entry.isDirectory() ? undefined : entry;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The text of the .env at `path`, or what `is` wrong with it; undefined when
 * there is none. A runtime reads what it finds there in its own way and at its
 * own moment, so that what cannot be read here, whole and as the plain file it
 * is, is never taken for nothing. A link is not followed (where it leads is not
 * the same for every process), what is not a file is not opened to be read (a
 * pipe would hold the start), and what is judged is what was read, from the one
 * handle that was looked at.
 */
function textAt(path) {
  let handle;
  try {
    const entry = entryAt(path);
    if (!entry) return undefined;
    if (entry.isSymbolicLink()) return { is: "is a link" };
    if (!entry.isFile()) return { is: "is not a plain file" };
    if (entry.size > MOST) return { is: TOO_LARGE };
    handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(handle);
    if (!opened.isFile()) return { is: "is not a plain file" };
    if (opened.size > MOST) return { is: TOO_LARGE };
    const bytes = Buffer.alloc(MOST + 1);
    let length = 0;
    for (let read = 1; read > 0 && length < bytes.length; length += read) read = readSync(handle, bytes, length, bytes.length - length, null);
    if (length > MOST) return { is: TOO_LARGE };
    try {
      return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length)) };
    } catch {
      return { is: "is not plain text (UTF-8)" };
    }
  } catch (error) {
    return { is: codeOf(error) === "ELOOP" ? "is a link" : `could not be read (${codeOf(error)})` };
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/** What the first .env file of `folder` that holds what it may not, or cannot be judged, is refused for, with the file; null when there is none. */
function foreignOf(folder) {
  for (const file of ENV_FILES) {
    const found = textAt(join(folder, file));
    const foreign = found && (found.is ? { is: found.is } : foreignIn(found.text));
    if (foreign) return { ...foreign, file };
  }
  return null;
}

/** Why such a file is not taken, after its name. Never a word of what is written there but the variable's name, nor where a link leads. */
const whyNot = ({ name, sign, line, is }) => (is
  ? `${is}, and a .env is read there only as a plain file of at most 64 KB`
  : name
    ? `names ${name}, and what is not a key or one of a few settings is taken only from the environment`
    : `has ${sign} on line ${line}, and one program reads such a sign as it is written and another does not (one in a comment counts too)`);
/** What a person does then, before whatever they were doing. */
const remedy = ({ name, line, is }) => (is
  ? "Make it a plain, small file of NAME=value lines"
  : name
    ? `Open that file and read the line, since an agent can write it; take ${name} out of it`
    : `Open that file and read line ${line}, since an agent can write it; take the sign out of it`);
/** Where it is set else, when it is the person's. */
const elsewhere = ({ name, is }, from) => `${is ? "Or set the keys" : name ? `If it is yours, set ${name}` : "If it is part of a key, set that key"} in the environment you start ${from}from (docs/running.md, "Moving a setting out of .env")`;

/** A file of the start folder holds what it may not (`foreignIn`), or cannot be judged (`is`): nothing was asked. */
export class StartFolderError extends Error {
  /** @param {{ name?: string, sign?: string, line?: number, is?: string }} foreign @param {string} file */
  constructor(foreign, file) {
    super(`${file} ${whyNot(foreign)}: nothing was asked. ${remedy(foreign)}, and start again. ${elsewhere(foreign, "")}`);
    this.name = "StartFolderError";
    this.code = "host-refused";
    this.variable = foreign.name;
    this.line = foreign.line;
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
 * Refuses when a .env of the start folder names what it may not, or is not
 * plain text in a plain file (`foreignIn`, `textAt`), whatever it is by now, on any runtime: one that loads
 * the file has put it in the environment, and a rule that differed by runtime
 * could not be told to a person. Before anything is sent with a credential or
 * with the gateway's token, and before a program is run that may send one: what
 * such a file can change has no end (an address, a proxy, a certificate, which
 * program is run, where it reads its settings, whose key is under a name).
 */
export function holdStart() {
  if (start.foreign) throw new StartFolderError(start.foreign, start.foreign.file);
}

/** Whether `holdStart` refuses. */
export const isHeld = () => start.foreign !== null;

/** The address `name` holds in `env`, for a credential or a token to be sent to: undefined when it is not set, or empty. Holds `holdStart`. */
export function ownAddress(name, env = process.env) {
  holdStart();
  return env[name]?.trim() || undefined;
}

/** Whether there is anything at `path` that is not a folder: a link, wherever it leads, and what cannot be looked at count. */
const isThere = (/** @type {string} */ path) => {
  try {
    return entryAt(path) !== undefined;
  } catch {
    return true;
  }
};

/**
 * What in `folder` decides what a program started there runs, or where it sends
 * its login: the runtime's own settings, or a .env that names what it may not.
 * The file's name, why, and what to do where a line of it is enough; or null. Whatever the program runs on, which cannot
 * be told.
 */
export function folderProblem(folder) {
  if (isThere(join(folder, RUNTIME_SETTINGS))) return { file: RUNTIME_SETTINGS, why: "it can decide what a program started in that folder runs" };
  const foreign = foreignOf(folder);
  return foreign && {
    file: foreign.file, why: `it ${whyNot(foreign)}`, remedy: remedy(foreign),
    elsewhere: (/** @type {string} */ what) => elsewhere(foreign, `${what} `),
  };
}

/** What to tell a person of the studio folder they start agents in, or null: the file, the name in it, and what to do; else the names of its .env that nothing reads as they are written. It warns, and holds nothing. */
export function folderWarning(folder) {
  const problem = folderProblem(folder);
  if (!problem) {
    // The one file the studio reads by itself, on every runtime.
    const path = join(folder, ".env");
    return otherCaseIn(textAt(path)?.text ?? "").map((one) => `${path} ${otherCaseWords(one)}`).join(". ") || null;
  }
  const path = join(folder, problem.file);
  return problem.remedy
    ? `${path} ${problem.why.replace(/^it /, "")}. The tools that ask anyone or run a program refuse while it is there, and the gateway starts no agent in that folder. ` +
      `${problem.remedy}. ${problem.elsewhere("them")}`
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

/** An address as it may be shown: without the user and the password it may carry, nor its query and its fragment, which may carry a token. */
export const shownAddress = (/** @type {unknown} */ address) => String(address).replace(/^([a-z][a-z0-9+.-]*:(?=[\\/]))?([\\/]*).*@/is, "$1$2").replace(/[?#].*$/s, "");

/** A text, with each address in it as it may be shown: a fetch says in its error the whole address it would not ask. */
export const shownIn = (/** @type {string} */ text) => text.replace(/([a-z][a-z0-9+.-]*:[\\/]{2,})[^\s"'`<>]*@/gi, "$1");
