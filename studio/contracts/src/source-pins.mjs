// ---------------------------------------------------------------------------
// Channel sources and source pins (ADR-0035)
// ---------------------------------------------------------------------------
// Shared material — a poem's text, illustrations, recital take, word timing —
// is made once and used by several series. It lives in a channel source,
// library/<channel>/sources/<name>/, or in another episode of the channel.
// It is never copied: an episode PINS it, recording an inventory of its files.
//
// The inventory keeps hash, size and mtime per file. The hash is the truth;
// size and mtime only spare re-hashing on a poll: verifyPin stats every file
// and hashes only those whose size or mtime moved. A file touched but not
// edited is unchanged.
//
// An episode's runtime state is never part of a source: journal/, attempts/,
// reviews/, output/, and any name starting with "." or "_".
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import { lstat, readFile, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/source-pin.schema.json" with { type: "json" };
import { jsonPath } from "./edit-timeline.mjs";
import { channelPath, episodePath, seriesPath, sourcePath } from "./layout.mjs";

/** Where an episode keeps its pins, relative to the episode directory. */
export const PINS_DIR = "source/pins";

/** Runtime state of an episode, never inventoried when the source is an episode. */
const EPISODE_STATE = new Set(["journal", "attempts", "reviews", "output"]);

let compiled = null;

function schemaValidator() {
  if (!compiled) {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    ajv.addSchema(schema);
    compiled = ajv.getSchema(`${schema.$id}#/$defs/SourcePin`);
  }
  return compiled;
}

/**
 * Validate a SourcePin's shape.
 * @returns {{code: string, message: string, path: string}[]}
 */
export function validateSourcePin(doc) {
  const validate = schemaValidator();
  if (validate(doc)) return [];
  return validate.errors.map((e) => ({ code: "schema", message: `${e.instancePath || "/"} ${e.message}`, path: jsonPath(e.instancePath) }));
}

/** The directory a pin's source lives in. */
export function sourceDir(root, channel, source) {
  if (source.kind === "channel-source") return sourcePath(root, channel, source.name);
  // A style a unit reads (ADR-0054): the project's style/, or a series' or a scene's.
  if (source.kind === "style") return join(source.series ? seriesPath(root, channel, source.series) : channelPath(root, channel), "style");
  return episodePath(root, channel, source.series, source.episode);
}

/**
 * The link a source is, by its path in its channel; null when it is a folder
 * of the channel's own (ADR-0099). A source that is a link, or is in a
 * `sources/` that is one, is not listed as one that can be used, nor pinned,
 * renewed or read: what it holds is elsewhere, and its state here would not
 * move with it. A style is the style's own to read.
 */
export function sourceLink(root, channel, source) {
  if (source.kind === "style") return null;
  const dir = sourceDir(root, channel, source);
  const own = channelPath(root, channel);
  for (const at of source.kind === "channel-source" ? [join(own, "sources"), dir] : [dir]) {
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) return toPosix(relative(own, at));
  }
  return null;
}

/** Why a source that is a link is not used: said wherever one is met. */
export const linkedSource = (link) => `${link} is a link, and a source is a folder of its channel's own: put the folder itself there`;

// ── Work in slices ──────────────────────────────────────────────────────────
// A source may hold a hundred thousand files, and the gateway looks at it
// while it serves everyone else: what is computed of so many is computed a
// little at a time.

/** How long a slice may hold the process, in milliseconds. */
const SLICE_MS = 10;

/** A pause that lets the process do something else, when a slice's time is up; else nothing to wait for. */
function slices() {
  let since = performance.now();
  return () => {
    if (performance.now() - since < SLICE_MS) return undefined;
    return new Promise((resolve) => setImmediate(resolve)).then(() => { since = performance.now(); });
  };
}

/** How many files are looked at, or hashed, at once. */
const TOGETHER = 16;

/** `work` on each item, a few at once; the first error stops it. */
async function eachOf(items, work) {
  let next = 0;
  const pause = slices();
  await Promise.all(Array.from({ length: Math.min(TOGETHER, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await work(item);
      await pause();
    }
  }));
}

/** A file this small is read at once; a larger one as a stream. */
const SMALL = 1 << 20;

/** sha256 of a file, as a ContentHash. */
export async function hashFile(file) {
  const hash = createHash("sha256");
  if ((await stat(file)).size <= SMALL) hash.update(await readFile(file));
  // As a stream: a source holds camera originals, and no single read takes a file over 2 GiB (ADR-0099).
  else for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return `sha256:${hash.digest("hex")}`;
}

const toPosix = (p) => p.split(sep).join("/");
const hidden = (name) => name.startsWith(".") || name.startsWith("_");

/** The link a path inside `dir` goes through before its last name, relative to it; null when it goes through none. */
async function linkAbove(dir, path) {
  const parts = path.split("/").filter((part) => part && part !== ".");
  for (let i = 1; i < parts.length; i += 1) {
    if ((await lstat(join(dir, ...parts.slice(0, i))).catch(() => null))?.isSymbolicLink()) return parts.slice(0, i).join("/");
  }
  return null;
}

/**
 * Every file a source's scope covers now, and every link in it (never
 * followed), by its source-relative path, sorted, with what `lstat` says of
 * it. Hashes nothing. A path that is not there covers nothing; with `every`,
 * for whoever is to record them all, one that went while they were looked at is
 * an error. One that is there and cannot be looked at always is: what it is
 * now is not known, and is not guessed.
 */
async function currentPaths(dir, paths, { every = false } = {}) {
  const gone = (error) => {
    if (!every && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  };
  const found = [];
  const folders = [];
  const look = async (rel) => {
    const info = await lstat(rel === "" ? dir : `${dir}${sep}${rel}`).catch(gone);
    if (info?.isDirectory()) folders.push({ rel, top: rel === "" });
    else if (info && (info.isFile() || info.isSymbolicLink())) found.push([rel, info]);
  };
  if (paths && paths.length > 0) {
    for (const p of paths) {
      const above = await linkAbove(dir, p);
      if (above !== null) found.push([above, await lstat(join(dir, above))]);
      else await look(toPosix(relative(dir, join(dir, p))));
    }
  } else await look("");
  while (folders.length > 0) {
    const { rel, top } = folders.pop();
    const names = (await readdir(join(dir, rel)).catch(gone) ?? [])
      .filter((name) => !hidden(name) && !(top && EPISODE_STATE.has(name)));
    await eachOf(names, (name) => look(rel === "" ? name : `${rel}/${name}`));
  }
  const pause = slices();
  const byPath = new Map(found);
  const sorted = new Map();
  for (const path of [...byPath.keys()].sort()) {
    sorted.set(path, byPath.get(path));
    await pause();
  }
  return sorted;
}

/**
 * The files of a source, source-relative POSIX path → { hash, size, mtimeMs },
 * sorted by path. `paths` restricts it to those files or directories.
 * A symlink is an error: a pin never points outside its source.
 */
export async function inventory(dir, paths, { hash = hashFile } = {}) {
  const now = await currentPaths(dir, paths, { every: true });
  for (const [path, info] of now) {
    if (info.isSymbolicLink()) throw new Error(`${path} is a symlink: a source cannot point outside itself`);
  }
  const pause = slices();
  const files = {};
  // Their places first, in order; then what each holds.
  for (const [path, info] of now) {
    files[path] = { hash: "", size: info.size, mtimeMs: info.mtimeMs };
    await pause();
  }
  await eachOf([...now.keys()], async (path) => { files[path].hash = await hash(join(dir, path)); });
  return files;
}

/** The state of files already looked at: see `sourceState`. */
async function stateOf(found) {
  const pause = slices();
  const hash = createHash("sha256");
  let bytes = 0;
  for (const [path, info] of found) {
    hash.update(`${JSON.stringify([path, info.isSymbolicLink() ? "link" : "file", info.size, info.mtimeMs])}\n`);
    bytes += info.size;
    await pause();
  }
  return { hash: hash.digest("hex"), files: found.size, bytes };
}

/**
 * The state a source is in now, told without reading a file of it: how many
 * files, how many bytes, and one hash of every file's path, size and time of
 * change (ADR-0099). It moves exactly when `verifyPin` would look again, so a
 * change of the source made after a person saw it is told from it; what the
 * files hold is said by a pin's inventory alone.
 */
export async function sourceState(dir) {
  return stateOf(await currentPaths(dir));
}

/** What changed of a pin's files among those found now; files whose size and mtime match are not read. */
async function changesOf(pin, dir, now, hash) {
  const pause = slices();
  const changed = [];
  for (const path in pin.files) {
    const entry = pin.files[path];
    const info = now.get(path);
    if (!info) {
      changed.push({ path, change: "removed" });
    } else if (info.isSymbolicLink()) {
      changed.push({ path, change: "modified" });
    } else if (info.size !== entry.size || info.mtimeMs !== entry.mtimeMs) {
      if ((await hash(join(dir, path))) !== entry.hash) changed.push({ path, change: "modified" });
    }
    await pause();
  }
  for (const path of now.keys()) {
    if (!Object.hasOwn(pin.files, path)) changed.push({ path, change: "added" });
    await pause();
  }
  changed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return changed;
}

/**
 * Compare a pin's inventory with its source as it is now.
 * Files whose size and mtime match are not read.
 * @returns {Promise<{changed: {path: string, change: "modified" | "added" | "removed"}[]}>}
 */
export async function verifyPin(pin, dir, { hash = hashFile } = {}) {
  return { changed: await changesOf(pin, dir, await currentPaths(dir, pin.paths), hash) };
}

/** The state a pin's source is in, and what changed in it since: `sourceState` and `verifyPin`, in one look where the pin is on all of it. */
export async function lookAtPin(pin, dir, { hash = hashFile } = {}) {
  const all = await currentPaths(dir);
  const state = await stateOf(all);
  return { state, changed: await changesOf(pin, dir, pin.paths ? await currentPaths(dir, pin.paths) : all, hash) };
}

/** `validateSourcePin`, of a pin of any size, a part of its inventory at a time. The same problems, the pin's own first. */
export async function checkSourcePin(doc) {
  // Whoever asks has just read and parsed it, in one go: a turn for the others first.
  await new Promise((resolve) => setImmediate(resolve));
  const files = doc?.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) return validateSourcePin(doc);
  const problems = validateSourcePin({ ...doc, files: {} });
  const pause = slices();
  let part = {};
  let held = 0;
  const whole = { apiVersion: "studio.video/v1alpha1", kind: "SourcePin", id: "a", source: { kind: "style" }, usedBy: ["a"], pinnedAt: "2026-01-01T00:00:00Z" };
  const check = async () => {
    problems.push(...validateSourcePin({ ...whole, files: part }));
    part = {};
    held = 0;
    await pause();
  };
  for (const path in files) {
    if (!Object.hasOwn(files, path)) continue;
    part[path] = files[path];
    held += 1;
    if (held === 1000) await check();
  }
  if (held > 0) await check();
  return problems;
}

/** "a (modified), b (added)", at most `limit` of them. */
export function describeChanges(changed, limit = 5) {
  const shown = changed.slice(0, limit).map((c) => `${c.path} (${c.change})`).join(", ");
  return changed.length > limit ? `${shown} and ${changed.length - limit} more` : shown;
}
