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
// The engine's other writers, which do not go through file-history.mjs, report
// each file they write while a person's request is served (write-ledger.mjs):
// what the agent had done to it before is said, and its state noted, the same
// (`requestLedger`). What is not reported is never a person's. A writer that
// cannot report, another program of the engine's, says when it runs
// (`besideUnreported`): what changes meanwhile is said to be of unknown origin.
//
// On disk, in the unit's `.cache/turns/<turn>/`, for any process to read:
//   turn.json          the turn and its unit, how long each journal was, and
//                      the hash of each list below
//   files/<k>.jsonl    the files, by a hash of their path, one line a file: its
//                      path and its state. In several lists, so that one file
//                      is looked up without reading of all the others
//   content/<n>        the copies
//   notes/<hash>.json  a file's state since, when a change noted it
//   windows/<id>.json  from when to when a writer that reports nothing ran
//   rest.json          what is still to be said of a turn another has gone past
// It is made under a hidden name and renamed once whole, and renamed to a
// hidden one again before it is removed.
//
// Beside the locks of the library's files, `<library>/.locks/turns/<turn>.lock`
// marks each open turn, from before its baseline is made until all it had to
// say is said: a lease the turn's gateway renews while it lives, as a file's
// lock is held (lock-file.mjs), of the unit it names. A turn whose owner died
// is ended by the next gateway to look; a living one's is left alone. One whose
// baseline is gone, with the `.cache` a person cleaned, is known by its mark.
// The mark says how far the turn is: `taking` its baseline, which the agent's
// words wait for; `open`; or all `said`. Of a dead one's first and last there is
// nothing to say.
//
// `journal/turns/<turn>.json` stays when the turn is closed: the whole lists of
// the files a line of the journal counts, and how many texts had no copy.
//
// A turn is never closed in silence: each change is said, or a line says how
// many are not and which. When that line cannot be written either, the turn
// stays, for whoever looks next.
//
// The folder is an engine record: no file route changes it. The agent's own
// shell can, so what is read back is checked. A list is held to its hash, and a
// copy to its own, which the list says: nothing is said from a list, or kept
// from a copy, that does not hold. A turn that cannot be told says that it
// cannot, in the journal (`turn-unrecorded`).
// ---------------------------------------------------------------------------

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CONTAINERS, episodePath, projectKind } from "./layout.mjs";
import { engineFolder, engineFolderSync, makeEngineFolder } from "./engine-folder.mjs";
import { LOCKS_DIR, TURNS_DIR, engineRecordIn } from "./engine-records.mjs";
import { FilesBusyError, withLibraryLocks } from "./file-locks.mjs";
import { LOCK_TTL_MS, readLock, readLockNow, reclaimLock, renewLock, takeLock } from "./lock-file.mjs";
import { entryPathOf, placeAt } from "./file-place.mjs";
import { beingMade } from "./write-ledger.mjs";
import { recordCopy, revisionOfFile } from "./file-revisions.mjs";
import { isWriteTemporary } from "./write-temporary.mjs";
import { JOURNAL_RELATIVE_PATH, buildJournalEvent } from "./journal.mjs";

/**
 * What of a baseline is bounded: the largest file copied, all the copies
 * together (those changed last first), and how long the copying, by itself,
 * may hold the agent's words. A file past one is known by its size and times alone.
 */
export const BASELINE_LIMITS = Object.freeze({ fileBytes: 8 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, copyMs: 5_000 });

/** Files looked at at once; files to a list, about, and the most lists; changes said under one taking of their locks. */
const AT_ONCE = 16;
const LISTED = 256;
const MOST_LISTS = 1024;
const BATCH = 32;
/** How many files' states a change of many files holds, of the lists it has read: the lists of a unit of that many. */
const HELD_STATES = 16_384;
/** How long the end of a turn goes on while nothing of it can be said, files another process is changing, before it is left. */
const WAIT_MS = 5_000;
const RETRY_MS = 100;
/** The paths a line that counts files names, at most. */
const NAMED = 20;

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

let copies = 0;

/** By how much a file's time may be behind the clock's. */
const COARSE_MS = 10;

/** What this process has to tell of files its requests wrote, one for however many copies of this module are loaded: see `requestLedger`. */
const shared = (globalThis[Symbol.for("@studio/contracts/turn-files")] ??= {
  /** What is reported of a file and not yet noted, by its path, in order. */
  written: new Map(),
  /** The writers that report nothing and run now, by an id: `{ dir, from }`. */
  windows: new Map(),
});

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
 * of each folder that has one, `folder` once for each. Answers what a name that is no UTF-8 hides: by
 * its bytes, what the system says of it.
 */
async function walk(base, from, film, { file, journal = () => {}, folder = () => {} }) {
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
    folder();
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

// ── Whose a turn is ─────────────────────────────────────────────────────────

const keyOf = ({ channel, series, episode }) => `${channel}/${series}/${episode}`;
/** Where the library marks its open turns; `make` it, or its path all the same when it is not there. Throws EngineFolderRefused when a name of it is a link. */
async function marksDir(root, make = false) {
  const real = await fs.realpath(root);
  return (await (make ? makeEngineFolder : engineFolder)(real, LOCKS_DIR, "turns")) ?? path.join(real, LOCKS_DIR, "turns");
}
const markOf = async (root, id) => path.join(await marksDir(root), `${id}.lock`);

/** Remove a turn's mark; nothing through a link. Never their folder: another turn may be about to put its own there. */
async function dropMark(root, id) {
  try {
    await fs.rm(path.join(await marksDir(root), `${id}.lock`), { force: true });
  } catch (error) {
    if (error.code !== "ENGINE_FOLDER") throw error;
  }
}

/** A unit's folder of open turns; null when it is not there, or is reached through a link. */
const turnsIn = (unitDir) => engineFolder(unitDir, ...TURNS_DIR.split("/")).catch((error) => {
  if (error.code === "ENGINE_FOLDER" || error.code === "ENOTDIR") return null;
  throw error;
});

/** Mark a turn; null when it is marked. Its folder is made again when something took it away meanwhile. */
async function putMark(root, unit, id, stage, { now, ttlMs }) {
  for (let tries = 0; ; tries += 1) {
    try {
      return await takeLock(path.join(await marksDir(root, true), `${id}.lock`), markFor(unit, stage), now, ttlMs);
    } catch (error) {
      if (error.code !== "ENOENT" || tries === 9) throw error;
    }
  }
}

/** How far a turn is, as its mark says beside its unit. */
const TAKING = "taking";
const OPEN = "open";
const SAID = "said";
// JSON: a unit made by hand has any name a folder may have, and no separator is safe.
const markFor = ({ channel, series, episode }, stage) => JSON.stringify({ unit: { channel, series, episode }, stage });
function readMark(resource) {
  try {
    const { unit, stage } = JSON.parse(resource);
    if ([unit.channel, unit.series, unit.episode].every((name) => typeof name === "string")) return { unit, stage };
  } catch { /* half written, or none */ }
  return { unit: null, stage: OPEN };
}

/** Have a turn's mark say how far it is; nothing when it has none any more. */
async function markAs(root, id, stage) {
  const file = await markOf(root, id);
  try {
    const held = JSON.parse(await fs.readFile(file, "utf-8"));
    const { unit, stage: was } = readMark(held.resource);
    if (was === stage || unit === null) return;
    const temporary = `${file}.${process.pid}.${(copies += 1)}`;
    await fs.writeFile(temporary, JSON.stringify({ ...held, resource: markFor(unit, stage) }));
    await fs.rename(temporary, file);
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}
const stageOf = async (root, id) => readMark((await readLock(await markOf(root, id)))?.resource).stage;

/** The marks of the library's open turns: `{ id, unit, stage }`, the unit null when a mark cannot be read. */
async function marks(root) {
  const dir = await marksDir(root).catch(() => null);
  if (!dir) return [];
  const names = (await fs.readdir(dir).catch(() => [])).filter((name) => name.endsWith(".lock"));
  return Promise.all(names.map(async (name) => ({ id: name.slice(0, -".lock".length), ...readMark((await readLock(path.join(dir, name)))?.resource) })));
}

/** The units of the library a turn is open on, whoever's: `[]`, for one look at a folder, when none is. */
export async function unitsWithTurns(root) {
  const units = (await marks(root).catch(() => [])).map(({ unit }) => unit).filter(Boolean);
  return [...new Map(units.map((unit) => [keyOf(unit), unit])).values()];
}

/** Remove the marks of turns whose unit is not in the library any more: whatever was to say went with it. */
export async function dropGone(root) {
  for (const { id, unit } of await marks(root)) {
    if (unit === null) continue;
    if ((await unitFolder(root, unit)) === null) await dropMark(root, id);
  }
}

const saysOf = (held) => (held ? `${held.token} ${held.until}` : null);

/** A turn's mark, renewed until it is let go. */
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
 * Whether a turn's owner lives. By its mark, never by a process's number: dead
 * once the wall clock is past what the mark says, or once this process has
 * itself seen it not renewed for a whole lease (`seen`), as a file's lock is
 * told (file-locks.mjs). With no mark, nobody has it.
 */
async function lives(root, id, { seen, ttlMs = LOCK_TTL_MS, now = Date.now, monotonic = () => performance.now() }) {
  const file = await markOf(root, id);
  const held = await readLock(file);
  if (!held) return false;
  const until = Number.isNaN(held.until) ? await fs.stat(file).then((stat) => stat.mtimeMs + ttlMs, () => 0) : held.until;
  const says = `${held.token} ${until}`;
  if (seen.get(file)?.says !== says) seen.set(file, { says, since: monotonic() });
  return until > now() && monotonic() - seen.get(file).since < ttlMs;
}

const CLOSED = ".closed-";

/**
 * The turns of a unit that are open: those a living gateway has (`mine`, this
 * one's own, among neither), and those left by one that died, with a baseline
 * or without. What is left of one closed, or that ended before the agent had
 * its words, is removed.
 */
export async function turnsLeft(root, unit, { mine = null, seen = new Map(), ...clock } = {}) {
  const found = { living: [], dead: [] };
  const unitDir = await unitFolder(root, unit);
  const turns = unitDir && await turnsIn(unitDir);
  const names = turns ? await fs.readdir(turns).catch(() => []) : [];
  const marked = (await marks(root)).filter((mark) => mark.unit && keyOf(mark.unit) === keyOf(unit)).map(({ id }) => id);
  for (const id of [...new Set([...marked, ...names.filter((name) => !name.startsWith("."))])].filter((id) => id !== mine).sort()) {
    if (await lives(root, id, { seen, ...clock })) found.living.push(id);
    else if (!unitDir) await dropMark(root, id);
    // All said, and stopped before it was removed; or stopped before the agent had its words.
    else if ((await stageOf(root, id)) !== OPEN) await closed(root, unitDir, id);
    else found.dead.push(id);
  }
  for (const name of names.filter((each) => each.startsWith("."))) {
    const id = name.slice(1);
    if (id !== mine && !found.living.includes(id)) await fs.rm(path.join(turns, name), { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
  if (turns && found.living.length + found.dead.length === 0 && mine === null) await fs.rmdir(turns).catch(() => undefined);
  return found;
}

/**
 * Take over a dead gateway's turn: null when another has, else what its mark
 * said when its owner last renewed it, for `reconcileTurn` to be told (`dead`).
 */
export async function takeOver(root, unit, id, { ttlMs = LOCK_TTL_MS, now = Date.now } = {}) {
  try {
    const file = path.join(await marksDir(root, true), `${id}.lock`);
    const held = await readLock(file);
    if (held) await reclaimLock(file, held, ttlMs);
    return (await putMark(root, unit, id, OPEN, { now, ttlMs })) === null ? null : { says: saysOf(held) };
  } catch {
    return null;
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

/** The same of a file whose hash is known, by the change that has just put it there: nothing is hashed, and its bytes are read only when that change has none. */
async function copyPlaced(file, state, to, { sha, content }) {
  try {
    if (content !== undefined) await fs.writeFile(to, content);
    else await fs.copyFile(file, to, fs.constants.COPYFILE_FICLONE);
    if (content !== undefined || sameState(state, await stateAt(file))) return sha;
  } catch { /* tried again as any file is */ }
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
  const turns = await makeEngineFolder(unitDir, ...TURNS_DIR.split("/"));
  const making = path.join(turns, `.${id}`);
  const lease = new Lease(await putMark(root, unit, id, TAKING, clock), clock);
  try {
    await fs.mkdir(making, { recursive: true });
    await Promise.all(["content", "notes", "files", "windows"].map((name) => fs.mkdir(path.join(making, name))));
    // The journals first: a change between them and the files is said by a line read again below.
    const above = await levelsOver(root, unitDir);
    const journals = {};
    const measure = async (dir) => { journals[path.relative(unitDir, dir)] = await journalSize(dir); };
    await Promise.all([unitDir, ...above].map(measure));
    const inside = [];
    const paths = [];
    const unnamed = await walk(unitDir, [], film, {
      // One a request is making is noted once it is made.
      file: (at) => { if (!beingMade(path.join(unitDir, at))) paths.push(at); },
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
    let kept = 0;
    // Those changed last first: what is being worked on. The walk before takes none of the time copying has.
    const texts = [...files].filter(([at, state]) => isFile(state) && isSmallText(at, Math.min(state.size, fileBytes), fileBytes))
      .map(([at, state]) => ({ at, state, changed: BigInt(state.mtime) })).sort((a, b) => (a.changed < b.changed ? 1 : -1));
    const copying = performance.now();
    await each(texts, async ({ at, state }) => {
      if (state.size > fileBytes || bytes + state.size > totalBytes || performance.now() - copying > copyMs) return;
      bytes += state.size;
      const copy = String((copied += 1));
      let now = state;
      for (let tries = 0; tries < 3 && isFile(now); tries += 1) {
        const sha = await copyAsIs(path.join(unitDir, at), now, path.join(making, "content", copy));
        if (sha) {
          files.set(at, { ...now, copy, sha });
          kept += 1;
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
    await fs.writeFile(path.join(making, "turn.json"), sealed({ id, unit, startedAt: new Date().toISOString(), journals, lists: hashes, unnamed, uncopied: texts.length - kept }));
    await fs.rename(making, path.join(turns, id));
    // Changed through file-history.mjs before the name was there for it to find.
    for (const dir of [unitDir, ...inside, ...above]) {
      const { events } = await linesFrom(path.join(dir, JOURNAL_RELATIVE_PATH), journals[path.relative(unitDir, dir)] ?? 0);
      const touched = events.filter((event) => event?.type === "file-changed").flatMap(({ data }) => [data.path, data.to]).filter((at) => typeof at === "string");
      if (touched.length > 0) await noteTurns(root, [...new Set(touched)].map((at) => path.join(dir, at)));
    }
    for (const [window, { dir, from }] of shared.windows) if (nearby(dir, unitDir)) await writeWindow(path.join(turns, id), window, { from });
    await markAs(root, id, OPEN);
    return { id, files: files.size, copied: kept, uncopied: texts.length - kept, copiedBytes: bytes, ms: Math.round(performance.now() - started), dir: path.join(turns, id), lease };
  } catch (error) {
    // Its mark stays, until the unit's journal says that the turn is not recorded: the agent has its words all the same.
    lease.letGo();
    await markAs(root, id, OPEN).catch(() => undefined);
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
    /** The texts of the unit that had no copy when it began. */
    this.uncopied = doc.uncopied ?? 0;
    this.startedAt = Date.parse(doc.startedAt);
    /** What each journal read says since the turn began, by the journal's folder. */
    this.read = new Map();
    /** The lists read and kept, for a change of many files; null when none is. */
    this.kept = null;
  }

  /** The unit's open turn `id`; null when there is none, or it has closed. */
  static async at(root, unitDir, id) {
    if (!(await turnsIn(unitDir))) return null;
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
    const known = this.kept?.get(k);
    if (known) return known;
    const text = await fs.readFile(path.join(this.dir, "files", `${k}.jsonl`), "utf-8").catch(() => null);
    if (text === null || sha256(text) !== this.lists[k]) throw new BaselineLost("a list of the unit's files is gone, or was changed");
    const list = new Map(text.split("\n").filter(Boolean).map((line) => JSON.parse(line)));
    if (this.kept) {
      this.kept.set(k, list);
      let states = 0;
      for (const each of this.kept.values()) states += each.size;
      for (const [oldest, each] of this.kept) {
        if (states <= HELD_STATES || oldest === k) break;
        this.kept.delete(oldest);
        states -= each.size;
      }
    }
    return list;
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

  /**
   * Whose a change found in the turn is: the agent's, or `unknown` when a
   * writer that reports nothing ran as the file was last changed. Of one that is
   * gone, the folder it was in says when: a name taken away changes it.
   */
  async whose(at, now) {
    this.windows ??= Promise.all((await fs.readdir(path.join(this.dir, "windows")).catch(() => [])).map((name) => fs.readFile(path.join(this.dir, "windows", name), "utf-8").then(JSON.parse).catch(() => ({ from: 0 }))));
    const windows = await this.windows;
    if (windows.length === 0) return "agent";
    const when = now === null ? await this.goneSince(at) : msOf(now.ctime);
    // A file's time is kept coarser than the clock's, and behind it.
    return windows.some(({ from, to = Infinity }) => when >= from - COARSE_MS && when <= to + COARSE_MS) ? "unknown" : "agent";
  }

  /** When the nearest folder there is of a file that is gone was last changed. */
  async goneSince(at) {
    for (let folder = path.dirname(path.join(this.unitDir, at)); ; folder = path.dirname(folder)) {
      const stat = await fs.lstat(folder).catch(() => null);
      if (stat?.isDirectory() || folder === this.unitDir) return stat?.mtimeMs ?? 0;
    }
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

  /**
   * Note that a file is at `state` now, whoever put it there: what the agent
   * does after is told from it. `touched`: that the agent touched it before,
   * which is said when the turn ends. `bytes`: what it held, for a file that may
   * have changed since, and `asOf`, when that was. `placed`: what the change
   * that put it there knows of it, its hash and, when it has them, its bytes:
   * neither is read again. Nothing once the turn is closed.
   */
  async note(at, state, touched = false, bytes = null, asOf = Date.now(), placed = null) {
    const name = nameOf(at);
    let kept = state;
    try {
      if (isFile(state) && isSmallText(at, state.size)) {
        const copy = `${name}-${process.pid}-${(copies += 1)}`;
        const to = path.join(this.dir, "content", copy);
        const file = path.join(this.unitDir, at);
        const sha = bytes ? await fs.writeFile(to, bytes).then(() => sha256(bytes)) : (placed && await copyPlaced(file, state, to, placed)) ?? await copyAsIs(file, state, to);
        if (sha) kept = { ...state, copy, sha };
      }
      const file = path.join(this.dir, "notes", `${name}.json`);
      const temporary = `${file}.${process.pid}.${(copies += 1)}`;
      await fs.writeFile(temporary, sealed({ path: at, state: kept, asOf, notedAt: Date.now(), ...(touched ? { touched } : {}) }));
      await fs.rename(temporary, file);
    } catch (error) {
      if (error.code !== "ENOENT" || (await stateAt(path.join(this.dir, "turn.json"))) !== null) throw error;
    }
  }

  /** What is still to be said of the turn, written when another turn began on the unit while its owner was not known to be dead; null when there is no such, or its owner lived on (`says`). */
  async rest(says) {
    const text = await fs.readFile(path.join(this.dir, "rest.json"), "utf-8").catch(() => null);
    if (text === null) return null;
    const rest = unsealed(text, "what was left to say of it");
    return rest.says === says ? new Map(rest.left) : null;
  }

  /** What the journals of the levels holding a file say it holds, by a line newer than `since`; null when none is. */
  async saidOf(at, levels, since, again = true) {
    let latest = null;
    for (const dir of levels) {
      if (!again && this.read.has(dir)) {
        const known = this.read.get(dir).said.get(path.relative(dir, path.join(this.unitDir, at)).split(path.sep).join("/"));
        if (known && known.at > since && !(latest && latest.at > known.at)) latest = known;
        continue;
      }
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

/**
 * The open turns whose unit holds `file`, the nearest unit's first; one that is
 * not whole is left out: it is said when it ends. `known`: those a change of
 * many files has read, by their folders. Which are open is looked at each time.
 */
async function turnsOver(root, file, known = null) {
  const found = [];
  for (const dir of [...new Set([file, ...await levelsOver(root, file)])]) {
    const turns = await turnsIn(dir);
    const ids = turns ? await fs.readdir(turns).catch(() => []) : [];
    for (const id of ids.filter((name) => !name.startsWith("."))) {
      const at = path.join(dir, id);
      const turn = known?.get(at) ?? await OpenTurn.at(root, dir, id).catch(() => null);
      if (!turn) continue;
      if (known) {
        turn.kept ??= new Map();
        turn.windows = undefined; // one may have been opened since
        known.set(at, turn);
      }
      found.push(turn);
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
function append(turn, type, data, last, warn, actor = "gateway") {
  const event = buildJournalEvent({ type, actor, episode: turn.unit, data, ...(actor === "human" ? {} : { correlationId: turn.id }) });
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
 * `as`: what the file was when another change came over it, in place of now.
 * `asNoted` is told the state noted last when the file is at it still.
 */
async function settle(root, turn, at, held, { warn, note, prior: known, as = null, asNoted } = {}) {
  if (!as) await noteWritten(root, path.join(turn.unitDir, at), held, warn);
  const { state, notedAt, touched = false } = (known && await turn.noted(at)) ?? known ?? await turn.priorOf(at);
  let prior = state;
  const now = as ? as.state : await stateIn(turn.unitDir, at);
  if (sameState(prior, now)) {
    asNoted?.({ state, touched });
    return null;
  }
  const noted = async (also = false) => { if (note) await turn.note(at, now, touched || also, as?.bytes); };
  const place = await placeOf(root, turn, at);
  const file = path.join(turn.unitDir, at);
  // Media is never read: that it changed is known by its size and times.
  const read = isFile(now) && (isSmallText(at, now.size) || prior?.copy !== undefined);
  const revision = as ? as.bytes && revisionIn(sha256(as.bytes)) : read ? await revisionOfFile(file) : null;

  // Changed since by who says it in a journal and noted nothing here: the agent's work begins after it.
  const said = await turn.saidOf(at, place.store.map(({ levelDir }) => levelDir), notedAt);
  if (said && isAsSaid(said, now, revision)) {
    await noted();
    return null;
  }
  if (said && said.revision === null) prior = null;
  else if (said && !(prior?.sha && said.revision === revisionIn(prior.sha))) prior = {};

  // The same bytes, touched or written again; or a file not read that is the same one, of the same size: touched, and said with the others.
  const same = isFile(prior) && isFile(now) && (prior.sha && revision ? revisionIn(prior.sha) === revision : maybeTouched(prior, now));
  if (same || (prior === null && now === null)) {
    await noted(same && !prior.sha && prior.mtime !== now.mtime);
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
    origin: await turn.whose(at, now),
  };
  return async () => {
    if (!append(turn, "file-changed", line, () => held.checkNow(place.lock), warn)) return false;
    await noted();
    return true;
  };
}

/** Whether a file that is not read is the one it was, of the size it was: only its times are newer, and whether its bytes changed is not known. */
const maybeTouched = (was, now) => isFile(was) && isFile(now) && was.copy === undefined && was.size === now.size && was.ino === now.ino;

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
  const origin = await turn.whose(to, now);
  return async () => append(turn, "file-changed", { change: "moved", path: from, to, kind: "file", previous: null, origin }, () => held.checkNow(lock), warn);
}

/**
 * Close a turn all of which is said: its baseline is taken away, whole and at
 * once, so that a change under way finds none, then its mark, and the folder of
 * the turns with the last.
 */
async function closed(root, unitDir, id) {
  await markAs(root, id, SAID).catch((error) => {
    if (error.code !== "ENGINE_FOLDER") throw error;
  });
  const turns = await turnsIn(unitDir);
  if (!turns) return dropMark(root, id);
  const aside = path.join(turns, `${CLOSED}${id}-${process.pid}-${(copies += 1)}`);
  const there = await fs.rename(path.join(turns, id), aside).then(() => true, () => false);
  await dropMark(root, id);
  // Being written in, what is left is hidden, and removed by whoever looks next.
  // Its files a few at once: asked for all together, tens of thousands hold the event loop.
  for (const name of there ? ["content", "notes"] : []) {
    const copies = path.join(aside, name);
    await each(await fs.readdir(copies).catch(() => []), (copy) => fs.unlink(path.join(copies, copy)).catch(() => undefined));
  }
  if (there) await fs.rm(aside, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }).catch(() => undefined);
  await fs.rmdir(turns).catch(() => undefined);
}

const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Say in the unit's journal what of a turn could not be recorded, or only that
 * files were touched, one line for each: `scope`, `reason`, and with files how
 * many and the first of them. False when one cannot be written.
 */
async function tell(turn, lines, warn) {
  // Said already by one that stopped before it could close the turn: once for each scope.
  const said = new Set();
  if (lines.length > 0) {
    const { events } = await linesFrom(path.join(turn.unitDir, JOURNAL_RELATIVE_PATH), turn.journals?.[""] ?? 0).catch(() => ({ events: [] })); // nor can a line be added to it, then
    for (const event of events) if (event?.type === "turn-unrecorded" && event.correlationId === turn.id) said.add(event.data?.scope);
  }
  return lines.filter(({ scope }) => !said.has(scope)).every(({ scope, reason, files, list }) => {
    if (scope !== "touched") warn?.(`the turn ${turn.id}: ${reason}`);
    const all = list && files ? ` ${files.length > NAMED ? `The first ${NAMED} are named here, and all of them` : "They are named"} in ${list}.` : "";
    const data = { scope, reason: `${reason}${all}`, ...(files ? { count: files.length, paths: files.slice(0, NAMED), ...(list ? { list } : {}) } : {}), origin: "agent" };
    return append(turn, "turn-unrecorded", data, () => {}, warn);
  });
}

/** The turns' own records of a unit, which stay: by the names from its folder. */
const RECORDS = "journal/turns";

/**
 * Write what a turn's lines only count, whole: the files touched and not read,
 * those not recorded, and how many texts had no copy as it began. Answers its
 * path from the unit's folder; null when it cannot be written, or says nothing.
 */
async function keepRecord(turn, { touched, unrecorded }, warn) {
  if (touched.length + unrecorded.length + turn.uncopied === 0) return null;
  const at = `${RECORDS}/${turn.id}.json`;
  try {
    const file = path.join(await makeEngineFolder(turn.unitDir, ...RECORDS.split("/")), `${turn.id}.json`);
    const temporary = `${file}.${process.pid}.${(copies += 1)}`;
    await fs.writeFile(temporary, `${JSON.stringify({ turn: turn.id, unit: turn.unit, endedAt: new Date().toISOString(), textsWithNoCopy: turn.uncopied, touched, unrecorded }, null, 2)}\n`);
    await fs.rename(temporary, file);
    return at;
  } catch (error) {
    warn?.(`the lists of the turn ${turn.id} could not be written: ${messageOf(error)}`);
    return null;
  }
}

/**
 * Close a turn of which nothing can be told, saying so in the unit's journal.
 * False when that cannot be written: the turn stays marked, and is said by
 * whoever looks next.
 */
export async function closeUnrecorded(root, unit, id, reason, warn) {
  const unitDir = await unitFolder(root, unit);
  if (unitDir === null) {
    await dropMark(root, id);
    return true;
  }
  if (!(await tell({ unitDir, unit, id }, [{ scope: "turn", reason }], warn))) return false;
  await closed(root, unitDir, id);
  return true;
}

/** Leave a turn for later, all but `left` of it said: what its unit's files become from now on is another turn's. */
async function putOff(root, turn, left) {
  const states = [];
  for (const at of left) states.push([at, await stateIn(turn.unitDir, at)]);
  const file = path.join(turn.dir, "rest.json");
  const says = saysOf(await readLock(await markOf(root, turn.id)));
  await fs.writeFile(`${file}.${process.pid}`, sealed({ says, left: states }));
  await fs.rename(`${file}.${process.pid}`, file);
}

/**
 * End a turn: say each file of its unit that is not as it was, or as it was
 * last noted, keep what it held, and close it. Answers what became of it:
 * - `closed`: each change is said, or a line says how many are not and which;
 * - `left`: some could not be said yet (`left` counts them) and nothing says
 *   so: the turn can be ended again. With `last` they are told not to be
 *   recorded, and it is left only when that cannot be written;
 * - `open`: with `open`, what differs was said until now, and what could not be
 *   is put off: the turn is another gateway's, or could not be closed.
 *
 * `until`: when, by performance.now(), to stop; `progress` is told each time a
 * part of the work is done. `dead`: what `takeOver` answered of it.
 */
export async function reconcileTurn(root, unit, id, { warn, waitMs = WAIT_MS, last = false, open = false, dead = null, until = () => Infinity, progress = () => {} } = {}) {
  const unitDir = await unitFolder(root, unit);
  if (!unitDir) {
    await dropMark(root, id);
    return { outcome: "closed", changed: 0, left: 0 };
  }
  // Another gateway's, which has nothing to say yet or no more.
  if (open && (await stageOf(root, id)) !== OPEN) return { outcome: "open", changed: 0, left: 0 };
  try {
    const turn = await OpenTurn.at(root, unitDir, id);
    if (!turn) throw new BaselineLost("it is gone");
    turn.unit = unit;
    const rest = dead ? await turn.rest(dead.says) : null;
    const { changed, left, why, unnamed, touched, since } = await reconcile(root, turn, { warn, waitMs, until, open, rest, progress });
    if (open) {
      await putOff(root, turn, left);
      return { outcome: "open", changed, left: left.length };
    }
    if (left.length > 0 && !last) return { outcome: "left", changed, left: left.length };
    const lines = [];
    if (touched.length > 0) lines.push({ scope: "touched", files: touched, reason: `${counted(touched.length, "file was", "files were")} touched and not read: ${touched.length === 1 ? "it" : "each"} is the file it was, of the same size, with a newer time, and may or may not have changed.` });
    const reasons = [];
    if (left.length > 0) reasons.push(`${counted(left.length, "changed file was", "changed files were")} not recorded: ${why}.`);
    if (since.length > 0) reasons.push(`${counted(since.length, "changed file was", "changed files were")} not recorded before ${since.length === 1 ? "it" : "they"} changed again.`);
    if (unnamed > 0) reasons.push(`${counted(unnamed, "file changed whose name is", "files changed whose names are")} not UTF-8, which the journal cannot name.`);
    const unsaid = [...left, ...since];
    if (reasons.length > 0) lines.push({ scope: "part", reason: reasons.join(" "), ...(unsaid.length > 0 ? { files: unsaid } : {}) });
    const list = await keepRecord(turn, { touched, unrecorded: unsaid }, warn);
    for (const line of lines) line.list = list;
    if (!(await tell(turn, lines, warn))) {
      await putOff(root, turn, unsaid);
      return { outcome: "left", changed, left: Math.max(1, unsaid.length) };
    }
    await closed(root, unitDir, id);
    return { outcome: "closed", changed, left: 0 };
  } catch (error) {
    if (!(error instanceof BaselineLost)) throw error;
    // Another gateway's is its own to tell, when it ends it.
    if (open) return { outcome: "open", changed: 0, left: 0 };
    const told = await closeUnrecorded(root, unit, id, `What the agent wrote by itself in this turn could not be recorded: the note of the unit's files taken when it began is not whole (${error.message}).`, warn);
    return { outcome: told ? "closed" : "left", changed: 0, left: told ? 0 : 1 };
  }
}

/** Put a turn off as it is: what is left of it, as `reconcileTurn` left it, is its owner's no more. After its lease is let go. */
export async function letBe(root, unit, id) {
  const unitDir = await unitFolder(root, unit);
  const turn = unitDir && await OpenTurn.at(root, unitDir, id).catch(() => null);
  const text = turn && await fs.readFile(path.join(turn.dir, "rest.json"), "utf-8").catch(() => null);
  if (text) await putOff(root, turn, unsealed(text, "what was left to say of it").left.map(([at]) => at));
}

async function reconcile(root, turn, { warn, waitMs, until, open, rest, progress }) {
  let advanced = performance.now();
  const advance = () => {
    advanced = performance.now();
    progress();
  };
  await allNoted(turn.unitDir, Math.min(WAIT_MS, until() - performance.now()));
  const count = turn.lists.length;
  const there = Array.from({ length: count }, () => []);
  const unnamed = await walk(turn.unitDir, [], turn.film, { file: (at) => there[listOf(at, count)].push(at), folder: advance });
  const notes = await turn.notes();
  const noted = Array.from({ length: count }, () => []);
  for (const at of notes.keys()) noted[listOf(at, count)].push(at);
  const folders = new Map();
  /** The levels over a file, known by its folder. */
  const levelsOf = async (at) => {
    const folder = path.dirname(at);
    if (!folders.has(folder)) folders.set(folder, (await placeOf(root, turn, at)).store.map(({ levelDir }) => levelDir));
    return folders.get(folder);
  };
  // A list at a time: what is held in memory does not grow with the unit's files, but for their paths.
  const changed = [];
  const since = [];
  const touched = open ? [] : [...notes.values()].filter((note) => note.touched).map((note) => note.path);
  for (let k = 0; k < count; k += 1) {
    const base = await turn.list(k);
    const present = new Set(there[k]);
    there[k] = null;
    await each([...new Set([...present, ...base.keys(), ...noted[k]])], async (at) => {
      if (rest && !rest.has(at)) return; // said before another turn went past this one
      const prior = notes.get(at) ?? { state: base.get(at) ?? null, notedAt: 0 };
      const now = present.has(at) ? await stateAt(path.join(turn.unitDir, at)) : null;
      if (sameState(prior.state, now) || beingMade(path.join(turn.unitDir, at))) return;
      if (rest && !sameState(rest.get(at), now)) {
        since.push(at);
        return;
      }
      if (!maybeTouched(prior.state, now)) {
        changed.push({ at, prior, now });
        return;
      }
      const said = await turn.saidOf(at, await levelsOf(at), prior.notedAt, false);
      if (prior.state.mtime === now.mtime || (said && isAsSaid(said, now, null))) return;
      if (open) await turn.note(at, now, true);
      else if (!prior.touched) touched.push(at);
    });
    advance();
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
    left.push(...paths);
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
        for (const line of lines) {
          if (line && !(await line())) {
            leave(paths, "the unit's journal could not be written");
            break;
          }
        }
        if (open && paths.length === 2 && !left.includes(paths[0])) for (const at of paths) await turn.note(at, await stateIn(turn.unitDir, at));
      } catch (error) {
        if (error instanceof FilesBusyError || error instanceof BaselineLost) throw error;
        leave(paths, messageOf(error));
      }
    }
    advance();
  };
  // Never waits here for another process: what it holds is come back to, once the rest is done.
  const under = async (batch) => {
    const locks = await Promise.all(batch.flat().map(async (at) => (await placeOf(root, turn, at)).lock));
    await withLibraryLocks(root, locks, say(batch), { waitMs: 0 });
  };
  const late = () => performance.now() >= until();
  const saidAlready = async (paths) => {
    for (const at of paths) {
      const said = await turn.saidOf(at, await levelsOf(at), priors.get(at).notedAt);
      if (!said || !isAsSaid(said, await stateIn(turn.unitDir, at), null)) return false;
    }
    return true;
  };
  for (let pending = work; pending.length > 0;) {
    const busy = [];
    for (let i = 0; i < pending.length; i += BATCH) {
      const batch = pending.slice(i, i + BATCH);
      if (late()) {
        busy.push(...pending.slice(i));
        break;
      }
      try {
        await under(batch);
      } catch (error) {
        if (!(error instanceof FilesBusyError)) throw error;
        // One of them is held, or this process lost its locks: each by itself, and what was said already is not said again.
        for (const paths of batch) {
          for (const at of paths) priors.set(at, await turn.priorOf(at));
          await under([paths]).catch((each) => {
            if (!(each instanceof FilesBusyError)) throw each;
            busy.push(paths);
          });
        }
      }
    }
    if (busy.length > 0 && (late() || performance.now() - advanced > waitMs)) {
      // One said when the turn was ended before, and not touched since, is not left.
      for (const paths of busy) if (!(await saidAlready(paths))) leave(paths, late() ? "the next message to the agent could wait no longer" : "they were being changed by another, all the time they were tried");
      break;
    }
    if (busy.length > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    pending = busy;
  }
  const before = new Map(turn.unnamed);
  const after = new Map(unnamed);
  const hidden = [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).length;
  return { changed: work.length, left, why, unnamed: hidden, touched: touched.sort(), since: since.sort() };
}

// ── Beside a change that is not the agent's ─────────────────────────────────

/** A file changed, by its whole path; `tree`: a folder, with all that is in it. */
const asPlaces = (files, tree) => files.map((file) => ({ file, tree }));

/** What was noted last of a turn's file, in what a change holds between its two looks. */
const inTurn = (turn, at) => `${turn.id}/${at}`;

/** Say what the agent did until now to files, or in folders, under the lock held. `priors` is given what each was noted at, of those that are as noted. */
async function settleAt(root, places, held, warn, known, priors) {
  for (const { file, tree } of places) {
    const turns = await turnsOver(root, file, known);
    for (const written of turns.length > 0 ? [...shared.written.keys()] : []) if (written === file || (tree && written.startsWith(file + path.sep))) await noteWritten(root, written, held, warn);
    for (const turn of turns) {
      const at = pathIn(turn, file);
      if (at === null) continue;
      for (const each of tree ? await pathsUnder(turn, file) : [at]) await settled(root, turn, each, held, { warn, note: true, asNoted: (prior) => priors.set(inTurn(turn, each), prior) });
    }
  }
}

/** Whether a file is the one a change put in place, not written since: a rename changes only its `ctime`. */
const isPlaced = (now, { stat }) => isFile(now) && now.ino === String(stat.ino) && now.size === Number(stat.size) && now.mtime === String(stat.mtimeNs);

/** Note files, or those in folders, as they are now. `placed`: what the change knows of the one it put there. */
async function noteAt(root, places, { known = null, priors = new Map(), placed = null } = {}) {
  for (const { file, tree } of places) {
    for (const turn of await turnsOver(root, file, known)) {
      const at = pathIn(turn, file);
      if (at === null) continue;
      for (const each of tree ? await pathsUnder(turn, file) : [at]) {
        const now = await stateIn(turn.unitDir, each);
        const prior = priors.get(inTurn(turn, each)) ?? await turn.priorOf(each);
        if (!sameState(prior.state, now)) await turn.note(each, now, prior.touched, null, undefined, placed && isPlaced(now, placed) ? placed : null);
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
 *
 * What a change knows is not found out again. `turns`: a Map of the caller's,
 * for a change of several files, which holds what is read of the open turns.
 * What it answers takes `{ stat, sha, content }` of the file put in place: its
 * stat (bigint) before it had its name, its SHA-256 and its bytes, if any.
 */
export async function besideTurns(history, held, files, { tree = false, turns = new Map() } = {}) {
  const lost = (error) => {
    if (error instanceof FilesBusyError) throw error;
    history.warn?.(`what the agent did to ${files.join(", ")} in its turn could not be told apart from this change: ${messageOf(error)}`);
  };
  const places = asPlaces(files, tree);
  const priors = new Map();
  await settleAt(history.root, places, held, history.warn, turns, priors).catch(lost);
  return (placed = null) => noteAt(history.root, places, { known: turns, priors, placed }).catch(lost);
}

/** Note the files a line of a journal says were changed as a baseline was taken. One held all that time is known by its line alone. */
async function noteTurns(root, files) {
  await underLocks(root, files, 5_000, (held, reals) => noteAt(root, asPlaces(reals, false))).catch((error) => {
    if (!(error instanceof FilesBusyError)) throw error;
  });
}

/** Run `work` on those of `files` a turn is open over, as they really are, under their locks; with none, nothing is locked. */
async function underLocks(root, files, waitMs, work) {
  const places = await Promise.all(files.map(async (file) => placeAt(root, root, await entryPathOf(file))));
  const open = [];
  for (const place of places) if (place?.key && (await turnsOver(root, place.real)).length > 0) open.push(place);
  if (open.length === 0) return;
  await withLibraryLocks(root, open.map(({ lock }) => lock), (held) => work(held, open.map(({ real }) => real)), { waitMs });
}

// ── What a request writes, reported ─────────────────────────────────────────

/** How long what is reported of a file is held for a lock, or a baseline being taken, before it is dropped and said to be. */
const NOTE_WITHIN_MS = 60_000;

/**
 * The ledger of one request made for a person (write-ledger.mjs): each file
 * its writers report is noted, once written, in the turns open over it. What
 * the agent had done to it before is said; what the file is from then on is
 * the request's, and what the agent does to it after is told from that, also
 * when it was changed again before it was noted. `settled` resolves once all
 * that was reported is noted, or after `waitMs`.
 */
export function requestLedger(root, { warn, origin } = {}) {
  const real = realpathSync(root);
  const noting = new Set();
  return {
    origin,
    open(file) {
      let marked, names;
      try {
        marked = engineFolderSync(real, LOCKS_DIR, "turns");
        names = marked ? readdirSync(marked).filter((name) => name.endsWith(".lock")) : [];
      } catch {
        return false;
      }
      return names.some((name) => {
        const { unit } = readMark(readLockNow(path.join(marked, name))?.resource);
        try {
          const { channel, series, episode } = unit;
          return file.startsWith(realpathSync(episodePath(root, channel, series, episode)) + path.sep);
        } catch {
          return false; // no mark any more, or its unit is gone
        }
      });
    },
    text: isSmallText,
    add(entry) {
      const waiting = shared.written.get(entry.file);
      if (waiting) {
        waiting.push(entry);
        return;
      }
      shared.written.set(entry.file, [entry]);
      const noted = noteSoon(root, entry.file, warn).finally(() => noting.delete(noted));
      noting.add(noted);
    },
    async settled(waitMs) {
      await inTime(Promise.all(noting), waitMs);
    },
  };
}

/** Resolves with `done`, or after `ms`. */
async function inTime(done, ms) {
  let timer;
  await Promise.race([done, new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, ms)); })]);
  clearTimeout(timer);
}

/** Wait until what is reported of a folder's files is noted, `ms` at most. */
async function allNoted(dir, ms) {
  const until = performance.now() + ms;
  while ([...shared.written.keys()].some((file) => file.startsWith(dir + path.sep)) && performance.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
}

/** Note what is reported of a file, under its lock, once no turn over it is having its baseline taken. */
async function noteSoon(root, file, warn) {
  const until = performance.now() + NOTE_WITHIN_MS;
  let why = "";
  while (shared.written.has(file)) {
    try {
      const taking = (await marks(root)).filter(({ stage, unit }) => stage === TAKING && unit !== null);
      const dirs = await Promise.all(taking.map(({ unit }) => unitFolder(root, unit)));
      if (!dirs.some((dir) => dir !== null && file.startsWith(dir + path.sep))) {
        const place = await placeAt(root, root, file);
        if (!place?.key || (await turnsOver(root, place.real)).length === 0) shared.written.delete(file);
        else await withLibraryLocks(root, [place.lock], (held) => noteWritten(root, file, held, warn), { waitMs: 2_000 });
      } else why = "a turn was being begun";
    } catch (error) {
      why = messageOf(error);
      if (!(error instanceof FilesBusyError)) break;
    }
    if (performance.now() > until) break;
    if (shared.written.has(file)) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (shared.written.delete(file)) warn?.(`that ${file} was written for a person could not be noted: ${why}`);
}

/** Note what is reported of a file and not yet noted, under its lock: by whoever has it first. */
async function noteWritten(root, file, held, warn) {
  const entries = shared.written.get(file);
  if (!entries) return;
  // One reported meanwhile is noted with them.
  while (entries.length > 0) {
    const entry = entries[0];
    for (const turn of await turnsOver(root, file)) {
      const at = pathIn(turn, file);
      if (at !== null) await noteEntry(root, turn, at, entry, held, warn);
    }
    entries.shift();
  }
  if (shared.written.get(file) === entries) shared.written.delete(file);
}

async function noteEntry(root, turn, at, { before, after, at: when }, held, warn) {
  const { state, asOf = 0, touched } = await turn.priorOf(at);
  // Known by a change after it, or as the baseline found it.
  if (asOf > when || (after && sameState(state, after.state))) return;
  // Before the agent had its words, what was there was not its doing.
  if (before && when >= turn.startedAt) await settled(root, turn, at, held, { warn, note: true, as: before });
  if (after) await turn.note(at, after.state, touched, after.bytes, when);
}

// ── Beside a writer that cannot report ──────────────────────────────────────

/** Whether one folder is, or holds, the other. */
const nearby = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

const writeWindow = (turnDir, id, window) => fs.writeFile(path.join(turnDir, "windows", `${id}.json`), JSON.stringify(window)).catch(() => undefined);

/**
 * Run `work`, which writes files of the unit for a person and cannot report
 * them: what is found changed in a turn open meanwhile, and was last changed as
 * it ran, is said to be of `unknown` origin.
 */
export async function besideUnreported(root, unit, id, work) {
  const from = Date.now();
  const say = async (dir, window) => {
    for (const mark of await marks(root).catch(() => [])) {
      const over = mark.unit && await unitFolder(root, mark.unit);
      if (over && nearby(dir, over)) await writeWindow(path.join(over, TURNS_DIR, mark.id), id, window);
    }
  };
  // It starts at once, as it would by itself: a stop asked right after finds it running.
  const working = work();
  const begun = (async () => {
    const dir = await unitFolder(root, unit);
    if (!dir) return null;
    shared.windows.set(id, { dir, from });
    await say(dir, { from });
    return dir;
  })().catch(() => null);
  try {
    return await working;
  } finally {
    const dir = await begun;
    shared.windows.delete(id);
    if (dir) await say(dir, { from, to: Date.now() }).catch(() => undefined);
  }
}
