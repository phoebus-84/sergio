// ---------------------------------------------------------------------------
// What an agent writes by itself in a turn, in the history (ADR-0090)
// ---------------------------------------------------------------------------
// An agent writes with its harness's own tools (an edit, a patch, a shell
// command), which call nothing here: what they replaced was gone and no line
// said it. The harnesses differ and a shell escapes them all, so nothing is
// asked of them. When a turn starts, the gateway takes a baseline of the unit
// (`takeBaseline`): each file's size and times, and a copy of those that are
// small texts. When it ends, each file that is not as it was is said in the
// unit's journal and what it replaced is kept (`reconcileTurn`).
//
// A person, or a tool, changes files in the meantime through file-history.mjs.
// So every change made there asks, under the file's lock, whether a turn is
// open over the file (`besideTurns`). If so, what the agent did to it until
// then is said first, in its own line, and after the change the file's state
// is noted: from then on the agent's work is what differs from that state.
// The engine's other writers, which do not go through file-history.mjs, do the
// same around what they do for a person (`settleTurns`, `noteTurns`).
//
// On disk, in the unit's `.cache/turns/<turn>/`, for any process to read:
//   turn.json          the turn and its unit, how long each journal was, and
//                      the hash of each list below
//   owner.lock         whose it is: a lease its gateway renews while it lives,
//                      as a file's lock is held (lock-file.mjs)
//   files/<k>.jsonl    the files, by a hash of their path, one line a file: its
//                      path and its state. In several lists, so that one file
//                      is looked up without reading of all the others
//   content/<n>        the copies
//   notes/<hash>.json  a file's state since, when a change noted it
// It is made under a hidden name and renamed once whole, and renamed to a
// hidden one again before it is removed. One whose owner died is ended by the
// next gateway to look; a living one's is left alone.
//
// The folder is an engine record: no file route changes it. The agent's own
// shell can, so what is read back is checked. A list is held to its hash, and a
// copy to its own, which the list says: nothing is said from a list, or kept
// from a copy, that does not hold. A turn that cannot be told says that it
// cannot, in the journal (`turn-unrecorded`).
// ---------------------------------------------------------------------------

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CONTAINERS, episodePath, projectKind } from "./layout.mjs";
import { TURNS_DIR, engineRecordIn } from "./engine-records.mjs";
import { FilesBusyError, withLibraryLocks } from "./file-locks.mjs";
import { LOCK_TTL_MS, readLock, reclaimLock, renewLock, takeLock } from "./lock-file.mjs";
import { entryPathOf, placeAt, realPathOf } from "./file-place.mjs";
import { recordCopy, revisionOfFile } from "./file-revisions.mjs";
import { isWriteTemporary } from "./write-temporary.mjs";
import { JOURNAL_RELATIVE_PATH, buildJournalEvent } from "./journal.mjs";

/**
 * What of a baseline is bounded: the largest file copied, all the copies
 * together (the smallest files first), and how long copying may hold the
 * agent's words. A file past one is known by its size and times alone.
 */
export const BASELINE_LIMITS = Object.freeze({ fileBytes: 8 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, copyMs: 5_000 });

/** Files looked at at once; files to a list, about, and the most lists; changes said under one taking of their locks. */
const AT_ONCE = 16;
const LISTED = 256;
const MOST_LISTS = 1024;
const BATCH = 32;
/** How long the end of a turn waits for a file another process is changing, before it is tried again. */
const WAIT_MS = 5_000;

/** The kinds of file an agent rewrites as text: those whose content is copied. */
const TEXT = new Set([
  ".md", ".markdown", ".txt", ".fountain", ".json", ".jsonl", ".ndjson", ".yaml", ".yml", ".toml", ".xml", ".csv", ".tsv",
  ".srt", ".vtt", ".ass", ".lrc", ".strudel", ".tape", ".prompt", ".html", ".css", ".svg", ".js", ".mjs", ".cjs", ".jsx",
  ".ts", ".tsx", ".py", ".sh", ".glsl", ".edl", ".fcpxml", ".otio",
]);
/** Whether a file is a text, and small: the only ones whose bytes are read. */
const isSmallText = (at, size, most = BASELINE_LIMITS.fileBytes) => {
  const extension = path.extname(at).toLowerCase();
  return size <= most && (extension === "" || TEXT.has(extension)); // no extension: README, .uiignore
};

/** Folders tools make for themselves: a cache, a cut's rendered pieces, version control, installed packages. */
const TOOLS_OWN = new Set([".cache", ".cut", ".git", "node_modules"]);
/** Pi's transcript of a session, which it keeps in the folder of the unit it works on: `<time>_<session>.jsonl`. */
const PI_SESSION = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_.+\.jsonl$/;

/** Whether the names of a folder, from the unit's, are a unit's own: its own, or that of a scene or a shot of a film's. */
const isUnits = (names, film) => names.length === 0 || (film && names.length % 2 === 0 && names.every((name, i) => i % 2 === 1 || CONTAINERS.film.includes(name)));

/**
 * Whether a path of a unit, by its names, is no work of anyone's: a tool's own
 * folder, a record only the engine writes, the engine's own file being
 * written, a unit's journal folder, or its kept takes (`attempts/`, copies the
 * engine makes of a stage's outputs, which `stage-completed` says with their
 * hashes).
 */
function leftOut(names, film) {
  const name = names.at(-1);
  if (TOOLS_OWN.has(name) || isWriteTemporary(name)) return true;
  if ((name === "attempts" || name === "journal") && isUnits(names.slice(0, -1), film)) return true;
  return engineRecordIn(names) !== null;
}

/** Whether a file is a transcript of Pi's: by its place, its name and how it begins. */
async function isPiSession(file, names, film) {
  if (!PI_SESSION.test(names.at(-1)) || !isUnits(names.slice(0, -1), film)) return false;
  const handle = await fs.open(file, "r").catch(() => null);
  try {
    const { buffer, bytesRead } = (await handle?.read(Buffer.alloc(64), 0, 64, 0)) ?? { bytesRead: 0 };
    return bytesRead > 0 && buffer.subarray(0, bytesRead).toString("utf-8").startsWith('{"type":"session"');
  } finally {
    await handle?.close();
  }
}

const isFilm = (root, unit) => {
  try {
    return projectKind(root, unit.channel) === "film";
  } catch {
    return false;
  }
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const revisionIn = (sha) => sha.slice(0, 16);
const nameOf = (at) => sha256(at).slice(0, 32);
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** The baseline is not whole: removed, or changed by another than this module. */
class BaselineLost extends Error {}

// ── A file's state ──────────────────────────────────────────────────────────
// null: no file is there. `{ link, ctime }`: a link, by where it points. Else a
// file, by what the system says of it: `ctime` changes with any change of a
// file, and nothing sets it back. `copy`: the name of the copy of its content,
// and `sha`, the copy's hash.

async function stateAt(file) {
  let stat;
  try {
    stat = await fs.lstat(file, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
  if (stat.isSymbolicLink()) return { link: await fs.readlink(file), ctime: String(stat.ctimeNs) };
  if (!stat.isFile()) return null;
  return { size: Number(stat.size), ino: String(stat.ino), mtime: String(stat.mtimeNs), ctime: String(stat.ctimeNs) };
}

/** The state of a file of the unit: null too when its path goes through a link now, since what is there is another place's. */
async function stateIn(unitDir, at) {
  const file = path.join(unitDir, at);
  const state = await stateAt(file);
  if (state === null || !at.includes("/")) return state;
  const folder = path.dirname(file);
  return (await fs.realpath(folder).catch(() => null)) === folder ? state : null;
}

/** Whether two states are one: the file was not touched between them. */
function sameState(a, b) {
  if (a === null || b === null) return a === b;
  if (a.link !== undefined || b.link !== undefined) return a.link === b.link;
  return a.size === b.size && a.ino === b.ino && a.mtime === b.mtime && a.ctime === b.ctime;
}

const isFile = (state) => state !== null && state.link === undefined;
const msOf = (ns) => Number(BigInt(ns) / 1000n) / 1000;

/** Run `work` on each item, a few at once. */
async function each(items, work, atOnce = AT_ONCE) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

/**
 * The files and links under `from`, the names of a folder below `base`: `file`
 * is told of each path, forward-slashed. No link is followed. `journal` is told
 * of each folder that has one. Answers what a name that is no UTF-8 hides: by
 * its bytes, what the system says of it.
 */
async function walk(base, from, film, { file, journal = () => {} }) {
  const unnamed = [];
  const visit = async (names) => {
    const dir = path.join(base, ...names);
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) return;
      throw error;
    }
    if (entries.some((entry) => entry.name.includes("\ufffd"))) {
      const raw = await fs.readdir(dir, { encoding: "buffer" });
      const named = new Set(raw.filter((name) => isUtf8(name)).map(String));
      entries = entries.filter((entry) => named.has(entry.name));
      for (const name of raw.filter((each) => !isUtf8(each))) {
        const stat = await fs.lstat(Buffer.concat([Buffer.from(dir + path.sep), name]), { bigint: true }).catch(() => null);
        if (stat) unnamed.push([Buffer.concat([Buffer.from(names.map((each) => `${each}/`).join("")), name]).toString("hex"), `${stat.size} ${stat.mtimeNs} ${stat.ctimeNs}`]);
      }
    }
    if (entries.some((entry) => entry.name === "journal" && entry.isDirectory())) journal(names);
    const folders = [];
    for (const entry of entries) {
      const below = [...names, entry.name];
      if (leftOut(below, film)) continue;
      if (entry.isDirectory()) folders.push(below);
      else if (entry.isSymbolicLink() || (entry.isFile() && !(PI_SESSION.test(entry.name) && await isPiSession(path.join(dir, entry.name), below, film)))) file(below.join("/"));
    }
    await each(folders, visit, 4);
  };
  if (!from.some((_, i) => leftOut(from.slice(0, i + 1), film))) await visit(from);
  return unnamed.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

// ── The journals over a file ────────────────────────────────────────────────

/** The whole lines of a journal from byte `from`, parsed, and where they end. One cut shorter since is read from its start. */
async function linesFrom(file, from) {
  let handle;
  try {
    handle = await fs.open(file, "r");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return { events: [], end: 0 };
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const start = from > size ? 0 : from;
    if (size === start) return { events: [], end: start };
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - start), 0, size - start, start);
    const whole = buffer.subarray(0, bytesRead).lastIndexOf(0x0a) + 1;
    const events = [];
    for (const line of buffer.subarray(0, whole).toString("utf-8").split("\n")) {
      try {
        events.push(JSON.parse(line));
      } catch { /* blank, or no event */ }
    }
    return { events, end: start + whole };
  } finally {
    await handle.close();
  }
}

const journalSize = (dir) => fs.stat(path.join(dir, JOURNAL_RELATIVE_PATH)).then((stat) => stat.size, () => 0);

/**
 * What a journal's lines say each file of the unit holds: `{ revision, at }`,
 * a null revision for none there, an undefined one for a file whose content the
 * line does not say (one moved there, or whose bytes were not read).
 */
function saidBy(events, said) {
  for (const event of events) {
    const data = event?.type === "file-changed" ? event.data : null;
    if (!data || typeof data.path !== "string") continue;
    const at = Date.parse(event.at);
    if (data.kind === "directory") {
      if (data.change === "deleted" || data.change === "moved") for (const file of said.keys()) if (file.startsWith(`${data.path}/`)) said.set(file, { revision: null, at });
      continue;
    }
    if (data.change === "deleted" || data.change === "moved") said.set(data.path, { revision: null, at });
    else said.set(data.path, { revision: typeof data.revision === "string" ? data.revision : undefined, at });
    if (typeof data.to === "string") said.set(data.to, { revision: undefined, at });
  }
}

/**
 * Whether a file is as a line said it: gone, or of the revision the line gives.
 * Where the bytes are not read, or the line gives none: not touched since the
 * line was written, whose time is in whole milliseconds.
 */
function isAsSaid(said, now, revision) {
  if (said.revision === null || now === null) return said.revision === null && now === null;
  if (said.revision !== undefined && revision !== null) return said.revision === revision;
  return Math.floor(msOf(now.ctime)) <= said.at;
}

// ── Whose a baseline is ─────────────────────────────────────────────────────

const OWNER = "owner.lock";

/** A baseline's lease, renewed until it is let go. */
class Lease {
  constructor(lock, { ttlMs = LOCK_TTL_MS, now = Date.now } = {}) {
    this.lock = lock;
    this.timer = setInterval(() => void renewLock(this.lock, now, ttlMs).catch(() => undefined), ttlMs / 3);
    this.timer.unref();
  }

  letGo() {
    clearInterval(this.timer);
  }
}

/**
 * Whether the owner of the baseline in `dir` lives. By its lease, never by a
 * process's number: dead once the wall clock is past what the lease says, or
 * once this process has itself seen it not renewed for a whole one (`seen`),
 * as a file's lock is told (file-locks.mjs). One with no lease yet is being
 * made, for as long as a lease lasts.
 */
async function lives(dir, { seen, ttlMs = LOCK_TTL_MS, now = Date.now, monotonic = () => performance.now() }) {
  const file = path.join(dir, OWNER);
  const held = await readLock(file);
  const until = held && !Number.isNaN(held.until) ? held.until
    : path.basename(dir).startsWith(".") || held ? await fs.stat(held ? file : dir).then((stat) => stat.mtimeMs + ttlMs, () => 0) : 0;
  const says = `${held?.token ?? null} ${until}`;
  const key = path.join(path.dirname(dir), path.basename(dir));
  if (seen.get(key)?.says !== says) seen.set(key, { says, since: monotonic() });
  return until > now() && monotonic() - seen.get(key).since < ttlMs;
}

/**
 * The turns of a unit whose baseline is on disk: those a living gateway has
 * (`mine`, this one's own, among neither), and those left by one that died.
 * What is left of one never whole, or being removed, is removed.
 */
export async function turnsLeft(root, unit, { mine = null, seen = new Map(), ...clock } = {}) {
  const unitDir = await unitFolder(root, unit);
  const found = { living: [], dead: [] };
  if (!unitDir) return found;
  const turns = path.join(unitDir, TURNS_DIR);
  for (const name of (await fs.readdir(turns).catch(() => [])).sort()) {
    if (name === mine || name === `.${mine}`) continue;
    const dir = path.join(turns, name);
    const alive = !name.startsWith(CLOSED) && await lives(dir, { seen, ...clock });
    if (!name.startsWith(".")) found[alive ? "living" : "dead"].push(name);
    else if (!alive) await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
  if (found.living.length + found.dead.length === 0 && mine === null) await fs.rmdir(turns).catch(() => undefined);
  return found;
}

/** Take over a dead gateway's turn: false when another has. */
export async function takeOver(root, unit, id, { ttlMs = LOCK_TTL_MS, now = Date.now } = {}) {
  const unitDir = await unitFolder(root, unit);
  if (!unitDir) return false;
  const file = path.join(unitDir, TURNS_DIR, id, OWNER);
  const held = await readLock(file);
  if (held) await reclaimLock(file, held, ttlMs);
  try {
    return (await takeLock(file, id, now, ttlMs)) !== null;
  } catch {
    return false; // gone since
  }
}

// ── The baseline ────────────────────────────────────────────────────────────

/** The unit's folder as it really is; null when it is not in the library. */
async function unitFolder(root, { channel, series, episode }) {
  try {
    const dir = await fs.realpath(episodePath(root, channel, series, episode));
    return (await fs.stat(dir)).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/** Copy a file as it is at `state`, and answer the hash of the copy; null when it changed meanwhile, or could not be copied. */
async function copyAsIs(file, state, to) {
  try {
    const bytes = await fs.readFile(file);
    if (bytes.length === state.size && sameState(state, await stateAt(file))) {
      await fs.writeFile(to, bytes);
      return sha256(bytes);
    }
  } catch { /* gone, unreadable, or no room: known by its size and times alone */ }
  await fs.rm(to, { force: true }).catch(() => undefined);
  return null;
}

const listOf = (at, lists) => Number.parseInt(nameOf(at).slice(0, 8), 16) % lists;

/** A document written with its own hash, and read back only when it still has it. */
const sealed = (doc) => JSON.stringify({ doc, seal: sha256(JSON.stringify(doc)) });
function unsealed(text, what) {
  try {
    const { doc, seal } = JSON.parse(text);
    if (sha256(JSON.stringify(doc)) === seal) return doc;
  } catch { /* as one that does not hold */ }
  throw new BaselineLost(`${what} was changed`);
}

/**
 * Take a unit's baseline, as the turn `id` starts: null when the unit is not
 * in the library. Resolves once it is whole on disk; a change made by
 * file-history.mjs while it was being taken is noted before it does. Whoever
 * takes it holds its `lease`, and lets it go once the turn is ended: until
 * then no other gateway ends it.
 */
export async function takeBaseline(root, unit, id, { limits = {}, clock = {} } = {}) {
  const { fileBytes, totalBytes, copyMs } = { ...BASELINE_LIMITS, ...limits };
  const unitDir = await unitFolder(root, unit);
  if (!unitDir) return null;
  const film = isFilm(root, unit);
  const started = performance.now();
  const turns = path.join(unitDir, TURNS_DIR);
  if ((await realPathOf(turns)) !== turns) throw new Error(`${TURNS_DIR} is reached through a link`);
  const making = path.join(turns, `.${id}`);
  let lease;
  await fs.mkdir(making, { recursive: true });
  try {
    lease = new Lease(await takeLock(path.join(making, OWNER), id, clock.now, clock.ttlMs), clock);
    await Promise.all(["content", "notes", "files"].map((name) => fs.mkdir(path.join(making, name))));
    // The journals first: a change between them and the files is said by a line read again below.
    const above = await levelsOver(root, unitDir);
    const journals = {};
    const measure = async (dir) => { journals[path.relative(unitDir, dir)] = await journalSize(dir); };
    await Promise.all([unitDir, ...above].map(measure));
    const inside = [];
    const paths = [];
    const unnamed = await walk(unitDir, [], film, {
      file: (at) => paths.push(at),
      journal: (names) => { if (names.length > 0) inside.push(path.join(unitDir, ...names)); },
    });
    await Promise.all(inside.map(measure));
    const files = new Map();
    await each(paths, async (at) => {
      const state = await stateAt(path.join(unitDir, at));
      if (state) files.set(at, state);
    });

    let bytes = 0;
    let copied = 0;
    const texts = [...files].filter(([at, state]) => isFile(state) && isSmallText(at, state.size, fileBytes)).sort((a, b) => a[1].size - b[1].size);
    await each(texts, async ([at, state]) => {
      if (bytes + state.size > totalBytes || performance.now() - started > copyMs) return;
      bytes += state.size;
      const copy = String((copied += 1));
      let now = state;
      for (let tries = 0; tries < 3 && isFile(now); tries += 1) {
        const sha = await copyAsIs(path.join(unitDir, at), now, path.join(making, "content", copy));
        if (sha) {
          files.set(at, { ...now, copy, sha });
          return;
        }
        now = await stateAt(path.join(unitDir, at));
        if (now === null) files.delete(at);
        else files.set(at, now);
      }
    });

    const count = Math.min(MOST_LISTS, Math.ceil(files.size / LISTED) || 1);
    const lists = Array.from({ length: count }, () => []);
    let placed = 0;
    for (const [at, state] of files) {
      lists[listOf(at, count)].push(`${JSON.stringify([at, state])}\n`);
      if ((placed += 1) % 4096 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    const hashes = [];
    await each([...lists.keys()], async (k) => {
      const text = lists[k].join("");
      hashes[k] = sha256(text);
      await fs.writeFile(path.join(making, "files", `${k}.jsonl`), text);
    });
    await fs.writeFile(path.join(making, "turn.json"), sealed({ id, unit, startedAt: new Date().toISOString(), journals, lists: hashes, unnamed }));
    await fs.rename(making, path.join(turns, id));
    lease.lock.file = path.join(turns, id, OWNER);
    // Changed through file-history.mjs before the name was there for it to find.
    for (const dir of [unitDir, ...inside, ...above]) {
      const { events } = await linesFrom(path.join(dir, JOURNAL_RELATIVE_PATH), journals[path.relative(unitDir, dir)] ?? 0);
      const touched = events.filter((event) => event?.type === "file-changed").flatMap(({ data }) => [data.path, data.to]).filter((at) => typeof at === "string");
      if (touched.length > 0) await noteTurns(root, [...new Set(touched)].map((at) => path.join(dir, at)));
    }
    return { id, files: files.size, copied, copiedBytes: bytes, ms: Math.round(performance.now() - started), dir: path.join(turns, id), lease };
  } catch (error) {
    lease?.letGo();
    await fs.rm(making, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    throw error;
  }
}

/** The folders of the levels that hold a path, but for `file` itself: nearest first. */
async function levelsOver(root, file) {
  const place = await placeAt(root, root, file);
  return (place?.store ?? []).map(({ levelDir }) => levelDir).filter((dir) => dir !== file);
}

/** A turn's baseline on disk, and what was noted since. */
class OpenTurn {
  constructor(root, unitDir, doc) {
    this.unitDir = unitDir;
    this.dir = path.join(unitDir, TURNS_DIR, doc.id);
    this.id = doc.id;
    this.unit = doc.unit;
    this.film = isFilm(root, doc.unit);
    this.journals = doc.journals;
    this.lists = doc.lists;
    this.unnamed = doc.unnamed;
    /** What each journal read says since the turn began, by the journal's folder. */
    this.read = new Map();
  }

  /** The unit's open turn `id`; null when there is none, or it has closed. */
  static async at(root, unitDir, id) {
    let text;
    try {
      text = await fs.readFile(path.join(unitDir, TURNS_DIR, id, "turn.json"), "utf-8");
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    }
    const doc = unsealed(text, "what it says of the turn");
    if (doc.id !== id) throw new BaselineLost("it is another turn's");
    return new OpenTurn(root, unitDir, doc);
  }

  /** One of its lists of files, as it was written. */
  async list(k) {
    const text = await fs.readFile(path.join(this.dir, "files", `${k}.jsonl`), "utf-8").catch(() => null);
    if (text === null || sha256(text) !== this.lists[k]) throw new BaselineLost("a list of the unit's files is gone, or was changed");
    return new Map(text.split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  }

  /** What was noted of a file last; null when nothing was. */
  async noted(at) {
    try {
      return unsealed(await fs.readFile(path.join(this.dir, "notes", `${nameOf(at)}.json`), "utf-8"), "what was noted in it");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  /** The state the agent's work on a file is told from: as noted last, else as the turn began; with when it was noted. */
  async priorOf(at) {
    return (await this.noted(at)) ?? { state: (await this.list(listOf(at, this.lists.length))).get(at) ?? null, notedAt: 0 };
  }

  /** Each file noted, by its path. */
  async notes() {
    const found = new Map();
    const names = await fs.readdir(path.join(this.dir, "notes")).catch(() => { throw new BaselineLost("what was noted in it is gone"); });
    await each(names.filter((name) => name.endsWith(".json")), async (name) => {
      const note = unsealed(await fs.readFile(path.join(this.dir, "notes", name), "utf-8"), "what was noted in it");
      found.set(note.path, note);
    });
    return found;
  }

  /** Note that a file is at `state` now, whoever put it there: what the agent does after is told from it. Nothing once the turn is closed. */
  async note(at, state) {
    const name = nameOf(at);
    let kept = state;
    try {
      if (isFile(state) && isSmallText(at, state.size)) {
        const copy = `${name}-${process.pid}-${(copies += 1)}`;
        const sha = await copyAsIs(path.join(this.unitDir, at), state, path.join(this.dir, "content", copy));
        if (sha) kept = { ...state, copy, sha };
      }
      const file = path.join(this.dir, "notes", `${name}.json`);
      const temporary = `${file}.${process.pid}.${(copies += 1)}`;
      await fs.writeFile(temporary, sealed({ path: at, state: kept, notedAt: Date.now() }));
      await fs.rename(temporary, file);
    } catch (error) {
      if (error.code !== "ENOENT" || (await stateAt(path.join(this.dir, "turn.json"))) !== null) throw error;
    }
  }

  /** What the journals of the levels holding a file say it holds, by a line newer than `since`; null when none is. */
  async saidOf(at, levels, since) {
    let latest = null;
    for (const dir of levels) {
      const seen = this.read.get(dir) ?? { end: this.journals[path.relative(this.unitDir, dir)] ?? 0, said: new Map() };
      const { events, end } = await linesFrom(path.join(dir, JOURNAL_RELATIVE_PATH), seen.end);
      // Read at once by another meanwhile: what is newer stays.
      if (end >= (this.read.get(dir)?.end ?? 0)) {
        saidBy(events, seen.said);
        this.read.set(dir, { end, said: seen.said });
      }
      const what = seen.said.get(path.relative(dir, path.join(this.unitDir, at)).split(path.sep).join("/"));
      if (what && what.at > since && !(latest && latest.at > what.at)) latest = what;
    }
    return latest;
  }
}
let copies = 0;

/** The open turns whose unit holds `file`, the nearest unit's first; one that is not whole is left out: it is said when it ends. */
async function turnsOver(root, file) {
  const found = [];
  for (const dir of [...new Set([file, ...await levelsOver(root, file)])]) {
    const ids = await fs.readdir(path.join(dir, TURNS_DIR)).catch(() => []);
    for (const id of ids.filter((name) => !name.startsWith("."))) {
      const turn = await OpenTurn.at(root, dir, id).catch(() => null);
      if (turn) found.push(turn);
    }
  }
  return found;
}

/** The turn's path of a file; null when a turn has nothing to say of it. */
function pathIn(turn, file) {
  const names = path.relative(turn.unitDir, file).split(path.sep).filter(Boolean);
  return names.some((_, i) => leftOut(names.slice(0, i + 1), turn.film)) ? null : names.join("/");
}

/** The turn's paths in the folder `file`: those it knows, and those there. Grows with the unit. */
async function pathsUnder(turn, file) {
  const from = pathIn(turn, file);
  if (from === null) return [];
  const within = (at) => from === "" || at.startsWith(`${from}/`);
  const paths = new Set();
  await walk(turn.unitDir, from.split("/").filter(Boolean), turn.film, { file: (at) => paths.add(at) });
  for (let k = 0; k < turn.lists.length; k += 1) for (const at of (await turn.list(k)).keys()) if (within(at)) paths.add(at);
  for (const at of (await turn.notes()).keys()) if (within(at)) paths.add(at);
  return [...paths].sort();
}

// ── The agent's changes, said ───────────────────────────────────────────────

/** Where a file of the turn's unit is kept and locked: by its own path, no link of it followed. */
async function placeOf(root, turn, at) {
  const file = path.join(turn.unitDir, at);
  return (await placeAt(root, turn.unitDir, file)) ?? { lock: file, store: [{ levelDir: turn.unitDir, key: at }] };
}

/** Append one line to the turn's journal, at once with the last look at the lock: a holder that lost it writes nothing. False when it cannot be written. */
function append(turn, type, data, last, warn) {
  const event = buildJournalEvent({ type, actor: "gateway", episode: turn.unit, data, correlationId: turn.id });
  const file = path.join(turn.unitDir, JOURNAL_RELATIVE_PATH);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    last();
    appendFileSync(file, `${JSON.stringify(event)}\n`, "utf-8");
    return true;
  } catch (error) {
    if (error instanceof FilesBusyError) throw error;
    warn?.(`the ${type}${data.path ? ` of ${data.path}` : ""} in the turn ${turn.id} could not be appended to its journal: ${messageOf(error)}`);
    return false;
  }
}

/**
 * Make ready to say what the agent did to one file since its state was last
 * noted, under the file's lock: keep what it held. Answers how to say it, true
 * once it is; null when there is nothing to say, because nothing changed or a
 * line already says what the file holds. With `note`, its state now is noted.
 */
async function settle(root, turn, at, held, { warn, note, prior: known } = {}) {
  const { state, notedAt } = known ?? await turn.priorOf(at);
  let prior = state;
  const now = await stateIn(turn.unitDir, at);
  if (sameState(prior, now)) return null;
  const noted = async () => { if (note) await turn.note(at, now); };
  const place = await placeOf(root, turn, at);
  const file = path.join(turn.unitDir, at);
  // Media is never read: that it changed is known by its size and times.
  const read = isFile(now) && (isSmallText(at, now.size) || prior?.copy !== undefined);
  const revision = read ? await revisionOfFile(file) : null;

  // Changed since by who says it in a journal and noted nothing here: the agent's work begins after it.
  const said = await turn.saidOf(at, place.store.map(({ levelDir }) => levelDir), notedAt);
  if (said && isAsSaid(said, now, revision)) {
    await noted();
    return null;
  }
  if (said && said.revision === null) prior = null;
  else if (said && !(prior?.sha && said.revision === revisionIn(prior.sha))) prior = {};

  // The same bytes, touched or written again; or a file not read, whose size and time are as they were: its mode changed.
  const untouched = isFile(prior) && isFile(now) && (prior.sha && revision
    ? revisionIn(prior.sha) === revision
    : prior.size === now.size && prior.mtime === now.mtime && prior.ino === now.ino);
  if (untouched || (prior === null && now === null)) {
    await noted();
    return null;
  }

  let previous = null;
  if (prior?.copy !== undefined) {
    const copy = path.join(turn.dir, "content", prior.copy);
    const bytes = await fs.readFile(copy).catch(() => null);
    // Only what the file held is kept as that: a copy another has changed is not.
    if (bytes && sha256(bytes) === prior.sha) {
      previous = (await recordCopy(place.store, copy, { mtimeMs: msOf(prior.mtime), size: prior.size, revision: revisionIn(prior.sha) }, now ? "edit" : "delete")).id;
    }
  }
  const line = {
    change: prior === null ? "created" : now ? "written" : "deleted",
    path: at, kind: "file", ...(revision ? { revision } : isFile(now) ? { revisionUnknown: true } : {}), previous,
    ...(prior !== null && previous === null ? { notKept: true } : {}),
    origin: "agent",
  };
  return async () => {
    if (!append(turn, "file-changed", line, () => held.checkNow(place.lock), warn)) return false;
    await noted();
    return true;
  };
}

/** Settle, and say it. */
async function settled(root, turn, at, held, options) {
  const say = await settle(root, turn, at, held, options);
  return say === null || say();
}

/** Whether a file is the one another state was of: the same file on disk, not written since, and not copied. */
const movedTo = (was, now) => isFile(was) && isFile(now) && was.copy === undefined && was.ino === now.ino && was.size === now.size && was.mtime === now.mtime;

/** A file with no copy that the agent gave another name: its content went nowhere, and the line says the move. Null when it is not so any more. */
async function settleMove(root, turn, from, to, held, warn) {
  const [was, there] = [await turn.priorOf(from), await turn.priorOf(to)];
  const [left, now] = [await stateIn(turn.unitDir, from), await stateIn(turn.unitDir, to)];
  if (left !== null || there.state !== null || !movedTo(was.state, now)) return null;
  const { store, lock } = await placeOf(root, turn, to);
  for (const [at, places, notedAt] of [[from, (await placeOf(root, turn, from)).store, was.notedAt], [to, store, there.notedAt]]) {
    if (await turn.saidOf(at, places.map(({ levelDir }) => levelDir), notedAt)) return null;
  }
  return async () => append(turn, "file-changed", { change: "moved", path: from, to, kind: "file", previous: null, origin: "agent" }, () => held.checkNow(lock), warn);
}

const CLOSED = ".closed-";

/** Take a turn's baseline away, whole and at once, so that a change under way finds none; and the folder of the turns with the last. */
async function closed(dir) {
  const turns = path.dirname(dir);
  const aside = path.join(turns, `${CLOSED}${path.basename(dir)}-${process.pid}-${(copies += 1)}`);
  try {
    await fs.rename(dir, aside);
    await fs.rm(aside, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  } catch { /* gone, or being written in: what is left is hidden, and removed by whoever looks next */ }
  await fs.rmdir(turns).catch(() => undefined);
}

/** End a turn without a word: what it had to say has been said. */
export async function closeTurn(root, unit, id) {
  const unitDir = await unitFolder(root, unit);
  if (unitDir) await closed(path.join(unitDir, TURNS_DIR, id));
}

/** Say in the unit's journal that what the agent wrote in a turn, or a part of it, could not be recorded. False when that cannot be either. */
export async function sayUnrecorded(root, unit, id, scope, reason, warn) {
  const unitDir = await unitFolder(root, unit);
  warn?.(`the turn ${id}: ${reason}`);
  return unitDir !== null && append({ unitDir, unit, id }, "turn-unrecorded", { scope, reason, origin: "agent" }, () => {}, warn);
}

/**
 * End a turn: say each file of its unit that is not as it was, or as it was
 * last noted, keep what it held, and remove the baseline. `left` counts the
 * changes that could not be said (a file another process holds, a full disk):
 * the baseline then stays, and the turn can be ended again; with `last`, they
 * are said not to be recorded, and it is removed. `until`: when, by
 * performance.now(), to stop and leave the rest. Null when the baseline is not
 * whole: the journal says that the turn is not recorded, and what is left of it
 * is removed. With `open`, what differs is said and noted, and the turn goes on.
 */
export async function reconcileTurn(root, unit, id, { warn, waitMs = WAIT_MS, last = false, open = false, until = () => Infinity } = {}) {
  const unitDir = await unitFolder(root, unit);
  if (!unitDir) return null;
  const dir = path.join(unitDir, TURNS_DIR, id);
  try {
    const turn = await OpenTurn.at(root, unitDir, id);
    if (!turn) throw new BaselineLost("it is gone");
    const { changed, left, why, unnamed } = await reconcile(root, turn, { warn, waitMs, until, open });
    if (open || (left.length > 0 && !last)) return { changed, left: left.length };
    const reasons = [];
    if (left.length > 0) reasons.push(`${left.length} changed ${left.length === 1 ? "file was" : "files were"} not recorded (${left.slice(0, 3).join(", ")}${left.length > 3 ? ", …" : ""}): ${why}.`);
    if (unnamed > 0) reasons.push(`${unnamed} ${unnamed === 1 ? "file changed whose name is" : "files changed whose names are"} not UTF-8, which the journal cannot name.`);
    if (reasons.length > 0) await sayUnrecorded(root, unit, id, "part", reasons.join(" "), warn);
    await closed(dir);
    return { changed, left: 0 };
  } catch (error) {
    if (!(error instanceof BaselineLost)) throw error;
    if (open) return null;
    await sayUnrecorded(root, unit, id, "turn", `What the agent wrote by itself in this turn could not be recorded: the note of the unit's files taken when it began is not whole (${error.message}).`, warn);
    await closed(dir);
    return null;
  }
}

async function reconcile(root, turn, { warn, waitMs, until, open }) {
  const count = turn.lists.length;
  const there = Array.from({ length: count }, () => []);
  const unnamed = await walk(turn.unitDir, [], turn.film, { file: (at) => there[listOf(at, count)].push(at) });
  const notes = await turn.notes();
  const noted = Array.from({ length: count }, () => []);
  for (const at of notes.keys()) noted[listOf(at, count)].push(at);
  // A list at a time: what is held in memory does not grow with the unit's files, but for their paths.
  const changed = [];
  for (let k = 0; k < count; k += 1) {
    const base = await turn.list(k);
    const present = new Set(there[k]);
    there[k] = null;
    await each([...new Set([...present, ...base.keys(), ...noted[k]])], async (at) => {
      const prior = notes.get(at) ?? { state: base.get(at) ?? null, notedAt: 0 };
      const now = present.has(at) ? await stateAt(path.join(turn.unitDir, at)) : null;
      if (!sameState(prior.state, now)) changed.push({ at, prior, now });
    });
  }
  changed.sort((a, b) => (a.at < b.at ? -1 : 1));
  const came = new Map(changed.filter(({ prior, now }) => prior.state === null && isFile(now)).map((change) => [change.now.ino, change]));
  const moves = new Map();
  for (const { at, prior, now } of changed) {
    const to = now === null && isFile(prior.state) ? came.get(prior.state.ino) : undefined;
    if (to && movedTo(prior.state, to.now)) moves.set(at, to.at);
  }
  const arrived = new Set(moves.values());
  const priors = new Map(changed.map(({ at, prior }) => [at, prior]));
  const work = changed.filter(({ at }) => !arrived.has(at)).map(({ at }) => (moves.has(at) ? [at, moves.get(at)] : [at]));

  const left = [];
  let why = "";
  const leave = (paths, reason) => {
    left.push(paths[0]);
    why = reason;
  };
  // What is kept is made ready several at once, and said in the order of the paths.
  const say = (batch) => async (held) => {
    const ready = new Map();
    const options = (at) => ({ warn, note: open, ...(open ? {} : { prior: priors.get(at) }) });
    await each(batch, async (paths) => {
      try {
        const move = paths.length === 2 ? await settleMove(root, turn, paths[0], paths[1], held, warn) : null;
        ready.set(paths, move ? [move] : [await settle(root, turn, paths[0], held, options(paths[0])), ...(paths.length === 2 ? [await settle(root, turn, paths[1], held, options(paths[1]))] : [])]);
      } catch (error) {
        if (error instanceof BaselineLost) throw error;
        ready.set(paths, error);
      }
    });
    for (const paths of batch) {
      try {
        const lines = ready.get(paths);
        if (lines instanceof Error) throw lines;
        for (const line of lines) if (line && !(await line())) leave(paths, "its journal could not be written");
        if (open && paths.length === 2) for (const at of paths) await turn.note(at, await stateIn(turn.unitDir, at));
      } catch (error) {
        if (error instanceof FilesBusyError || error instanceof BaselineLost) throw error;
        leave(paths, messageOf(error));
      }
    }
  };
  const under = async (batch) => {
    const locks = await Promise.all(batch.flat().map(async (at) => (await placeOf(root, turn, at)).lock));
    await withLibraryLocks(root, locks, say(batch), { waitMs: Math.max(0, Math.min(waitMs, until() - performance.now())) });
  };
  const late = () => performance.now() >= until();
  const saidAlready = async (paths) => {
    for (const at of paths) {
      const { store } = await placeOf(root, turn, at);
      const said = await turn.saidOf(at, store.map(({ levelDir }) => levelDir), priors.get(at).notedAt);
      if (!said || !isAsSaid(said, await stateIn(turn.unitDir, at), null)) return false;
    }
    return true;
  };
  for (let i = 0; i < work.length; i += BATCH) {
    const batch = work.slice(i, i + BATCH);
    if (late()) {
      // One said when the turn was ended before, and not touched since, is not left.
      for (const paths of work.slice(i)) if (!(await saidAlready(paths))) leave(paths, "the next message to the agent could wait no longer");
      break;
    }
    try {
      await under(batch);
    } catch (error) {
      if (!(error instanceof FilesBusyError)) throw error;
      // One of them is held, or this process lost its locks: each by itself, and what was said already is not said again.
      for (const paths of batch) {
        for (const at of paths) priors.set(at, await turn.priorOf(at));
        await under([paths]).catch((busy) => {
          if (!(busy instanceof FilesBusyError)) throw busy;
          leave(paths, "another process was changing it");
        });
      }
    }
  }
  const before = new Map(turn.unnamed);
  const after = new Map(unnamed);
  const hidden = [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).length;
  return { changed: work.length, left, why, unnamed: hidden };
}

// ── Beside a change that is not the agent's ─────────────────────────────────

/** A file changed, by its whole path; `tree`: a folder, with all that is in it. */
const asPlaces = (files, tree) => files.map((file) => ({ file, tree }));

/** Say what the agent did until now to files, or in folders, under the lock held. */
async function settleAt(root, places, held, warn) {
  for (const { file, tree } of places) {
    for (const turn of await turnsOver(root, file)) {
      const at = pathIn(turn, file);
      if (at === null) continue;
      for (const each of tree ? await pathsUnder(turn, file) : [at]) await settled(root, turn, each, held, { warn, note: true });
    }
  }
}

/** Note files, or those in folders, as they are now. */
async function noteAt(root, places) {
  for (const { file, tree } of places) {
    for (const turn of await turnsOver(root, file)) {
      const at = pathIn(turn, file);
      if (at === null) continue;
      for (const each of tree ? await pathsUnder(turn, file) : [at]) {
        const now = await stateIn(turn.unitDir, each);
        if (!sameState((await turn.priorOf(each)).state, now)) await turn.note(each, now);
      }
    }
  }
}

/**
 * For file-history.mjs, whose caller holds the lock of `files` (real paths):
 * says what the agent did to them until now, and answers what to call once
 * they are changed. For a file it costs the same whatever the unit holds;
 * with `tree`, for a folder moved or deleted, it reads the unit's lists. Never
 * why a change fails, but for a lock that was lost.
 */
export async function besideTurns(history, held, files, { tree = false } = {}) {
  const lost = (error) => {
    if (error instanceof FilesBusyError) throw error;
    history.warn?.(`what the agent did to ${files.join(", ")} in its turn could not be told apart from this change: ${messageOf(error)}`);
  };
  const places = asPlaces(files, tree);
  await settleAt(history.root, places, held, history.warn).catch(lost);
  return () => noteAt(history.root, places).catch(lost);
}

/**
 * Around a change made for a person by a writer that does not go through
 * file-history.mjs: before it, `settleTurns` says what the agent did until then
 * to the files, or in the folders, it may change; after it, `noteTurns` takes
 * the files it wrote as they are, so that the change is never said to be the
 * agent's. Give `noteTurns` only what was written: whatever else it is given is
 * taken from the agent.
 */
export async function settleTurns(root, files, { warn, waitMs } = {}) {
  await underLocks(root, files, waitMs, async (held, reals) => {
    const places = await Promise.all(reals.map(async (file) => ({ file, tree: await fs.lstat(file).then((stat) => stat.isDirectory(), () => false) })));
    await settleAt(root, places, held, warn);
  });
}

export async function noteTurns(root, files, { waitMs } = {}) {
  await underLocks(root, files, waitMs, (_held, reals) => noteAt(root, asPlaces(reals, false)));
}

/** Run `work` on those of `files` a turn is open over, as they really are, under their locks; with none, nothing is locked. */
async function underLocks(root, files, waitMs, work) {
  const places = await Promise.all(files.map(async (file) => placeAt(root, root, await entryPathOf(file))));
  const open = [];
  for (const place of places) if (place?.key && (await turnsOver(root, place.real)).length > 0) open.push(place);
  if (open.length === 0) return;
  await withLibraryLocks(root, open.map(({ lock }) => lock), (held) => work(held, open.map(({ real }) => real)), waitMs === undefined ? {} : { waitMs });
}
