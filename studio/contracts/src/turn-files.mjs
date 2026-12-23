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
//   turn.json        the turn and its unit, and how long each journal was
//   files.jsonl      one line a file: its path and its state
//   content/<n>      the copies
//   notes/<hash>.json  a file's state since, when a change noted it
// The folder is an engine record: no file route changes it. The agent's own
// shell can. So what is read back is checked, and nothing is said from a
// baseline that is not whole; a copy that is not of the size it was made is not
// kept as what a file held.
// It is made under a hidden name and renamed once whole; it is removed once
// every change is said. One left by a crash is reconciled at the next start.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CONTAINERS, episodePath } from "./layout.mjs";
import { TURNS_DIR, engineRecordIn } from "./engine-records.mjs";
import { FilesBusyError, withLibraryLocks } from "./file-locks.mjs";
import { placeIn, realPathOf } from "./file-place.mjs";
import { recordRevision, revisionOfFile } from "./file-revisions.mjs";
import { isWriteTemporary } from "./write-temporary.mjs";
import { JOURNAL_RELATIVE_PATH } from "./journal.mjs";
// Each uses the other's functions, and neither while it is being loaded.
import { journalChange } from "./file-history.mjs";

/**
 * What of a baseline is bounded: the largest file copied, all the copies
 * together (the smallest files first), and how long copying may hold the
 * agent's words. A file past one is known by its size and times alone.
 */
export const BASELINE_LIMITS = Object.freeze({ fileBytes: 8 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, copyMs: 5_000 });

/** How much of a journal's end is read for the revisions it says. */
const JOURNAL_TAIL_BYTES = 1024 * 1024;
/** Files looked at at once; and changes said under one taking of their locks. */
const AT_ONCE = 16;
const BATCH = 32;

/** The kinds of file an agent rewrites as text: those whose content is copied. */
const TEXT = new Set([
  ".md", ".markdown", ".txt", ".fountain", ".json", ".jsonl", ".ndjson", ".yaml", ".yml", ".toml", ".xml", ".csv", ".tsv",
  ".srt", ".vtt", ".ass", ".lrc", ".strudel", ".tape", ".prompt", ".html", ".css", ".svg", ".js", ".mjs", ".cjs", ".jsx",
  ".ts", ".tsx", ".py", ".sh", ".glsl", ".edl", ".fcpxml", ".otio",
]);
const isText = (file) => {
  const extension = path.extname(file).toLowerCase();
  return extension === "" || TEXT.has(extension); // no extension: README, .uiignore
};

/** Folders tools make for themselves: a cache, a cut's rendered pieces, version control, installed packages. */
const TOOLS_OWN = new Set([".cache", ".cut", ".git", "node_modules"]);
/** Pi's transcript of a session, which it keeps in the unit's folder: `<time>_<session>.jsonl`. */
const PI_SESSION = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_.+\.jsonl$/;
const CONTAINER_NAMES = new Set(CONTAINERS.film);

/**
 * Whether a path of a unit, by its names, is no work of anyone's: a tool's own
 * folder, a record only the engine writes, a file being written, a unit's
 * journal folder, or its kept takes (`attempts/`, copies the engine makes of a
 * stage's outputs, which `stage-completed` says with their hashes).
 */
function leftOut(names) {
  const name = names.at(-1);
  if (TOOLS_OWN.has(name) || name.endsWith(".tmp") || isWriteTemporary(name) || PI_SESSION.test(name)) return true;
  if ((name === "attempts" || name === "journal") && (names.length === 1 || CONTAINER_NAMES.has(names.at(-3)))) return true;
  return engineRecordIn(names) !== null;
}

// ── A file's state ──────────────────────────────────────────────────────────
// null: no file is there. `{ link }`: a link, by where it points. Else a file,
// by what the system says of it: `ctime` changes with any change of a file,
// and nothing sets it back. `copy`: the name of the copy of its content;
// `revision`: its content's, when known.

async function stateAt(file) {
  let stat;
  try {
    stat = await fs.lstat(file, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
  if (stat.isSymbolicLink()) return { link: await fs.readlink(file) };
  if (!stat.isFile()) return null;
  return { size: Number(stat.size), ino: String(stat.ino), mtime: String(stat.mtimeNs), ctime: String(stat.ctimeNs) };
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

/** Every file and link under `dir`, by its path in `base`, forward-slashed, with its state; `met` is told of each journal. */
async function filesUnder(base, dir = base, met = () => {}) {
  const found = new Map();
  const paths = [];
  const walk = async (names) => {
    let entries;
    try {
      entries = await fs.readdir(path.join(base, ...names), { withFileTypes: true });
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) return;
      throw error;
    }
    if (entries.some((entry) => entry.name === "journal" && entry.isDirectory())) met(names);
    const folders = [];
    for (const entry of entries) {
      const below = [...names, entry.name];
      if (leftOut(below)) continue;
      if (entry.isDirectory()) folders.push(below);
      else if (entry.isFile() || entry.isSymbolicLink()) paths.push(below.join("/"));
    }
    await each(folders, walk, 4);
  };
  const from = path.relative(base, dir).split(path.sep).filter(Boolean);
  if (from.some((_, i) => leftOut(from.slice(0, i + 1)))) return found;
  await walk(from);
  await each(paths, async (at) => {
    const state = await stateAt(path.join(base, at));
    if (state) found.set(at, state);
  });
  return found;
}

/** Copy a file as it is at `state`; false when it changed meanwhile, or could not be copied. */
async function copyAsIs(file, state, to) {
  try {
    await fs.copyFile(file, to, fs.constants.COPYFILE_FICLONE);
    if (sameState(state, await stateAt(file))) return true;
  } catch { /* gone, unreadable, or no room: known by its size and times alone */ }
  await fs.rm(to, { force: true }).catch(() => undefined);
  return false;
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
      } catch { /* blank, or the end of a line begun before `from` */ }
    }
    return { events, end: start + whole };
  } finally {
    await handle.close();
  }
}

const journalSize = (dir) => fs.stat(path.join(dir, JOURNAL_RELATIVE_PATH)).then((stat) => stat.size, () => 0);

/**
 * What a journal's lines say each file of the unit holds now: `{ revision, at }`,
 * a null revision for none there. A line that does not say what a file holds
 * (a move) forgets what an earlier one did.
 */
function saidBy(events, said = new Map()) {
  for (const event of events) {
    const data = event?.type === "file-changed" ? event.data : null;
    if (!data || typeof data.path !== "string") continue;
    const at = Date.parse(event.at);
    if (data.kind === "directory") {
      if (data.change === "deleted" || data.change === "moved") for (const file of said.keys()) if (file.startsWith(`${data.path}/`)) said.set(file, { revision: null, at });
      continue;
    }
    if (typeof data.revision === "string") said.set(data.path, { revision: data.revision, at });
    else if (data.change === "deleted" || data.change === "moved") said.set(data.path, { revision: null, at });
    else said.delete(data.path);
    if (typeof data.to === "string") said.delete(data.to);
  }
  return said;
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

/** The folder of a unit's open turns; throws when `.cache` leads elsewhere: nothing is written there. */
async function turnsFolder(unitDir) {
  const dir = path.join(unitDir, TURNS_DIR);
  if ((await realPathOf(dir)) !== dir) throw new Error(`${dir} is reached through a link`);
  return dir;
}

/**
 * Take a unit's baseline, as the turn `id` starts: null when the unit is not
 * in the library. Resolves once it is whole on disk; a change made by
 * file-history.mjs while it was being taken is noted before it does.
 */
export async function takeBaseline(root, unit, id, limits = {}) {
  const { fileBytes, totalBytes, copyMs } = { ...BASELINE_LIMITS, ...limits };
  const unitDir = await unitFolder(root, unit);
  if (!unitDir) return null;
  const started = performance.now();
  const turns = await turnsFolder(unitDir);
  const making = path.join(turns, `.${id}`);
  await fs.mkdir(path.join(making, "content"), { recursive: true });
  try {
    await fs.mkdir(path.join(making, "notes"));
    // The journals first: a change between them and the files is said by a line read again below.
    const above = await levelsOver(root, unitDir);
    const journals = {};
    const measure = async (dir) => { journals[path.relative(unitDir, dir)] = await journalSize(dir); };
    await Promise.all([unitDir, ...above].map(measure));
    const inside = [];
    const files = await filesUnder(unitDir, unitDir, (names) => { if (names.length > 0) inside.push(path.join(unitDir, ...names)); });
    await Promise.all(inside.map(measure));

    let bytes = 0;
    let copied = 0;
    const texts = [...files].filter(([at, state]) => isFile(state) && isText(at) && state.size <= fileBytes).sort((a, b) => a[1].size - b[1].size);
    await each(texts, async ([at, state]) => {
      if (bytes + state.size > totalBytes || performance.now() - started > copyMs) return;
      bytes += state.size;
      const copy = String((copied += 1));
      let now = state;
      for (let tries = 0; tries < 3 && isFile(now); tries += 1) {
        if (await copyAsIs(path.join(unitDir, at), now, path.join(making, "content", copy))) {
          files.set(at, { ...now, copy });
          return;
        }
        now = await stateAt(path.join(unitDir, at));
        if (now === null) files.delete(at);
        else files.set(at, now);
      }
    });

    // A file that is not copied has the revision its journal last gave it, when nothing touched it since.
    const large = [...files].filter(([, state]) => isFile(state) && state.copy === undefined);
    if (large.length > 0) {
      const said = new Map();
      await Promise.all([unitDir, ...inside].map(async (dir) => {
        const file = path.join(dir, JOURNAL_RELATIVE_PATH);
        const { events } = await linesFrom(file, Math.max(0, (await journalSize(dir)) - JOURNAL_TAIL_BYTES));
        const prefix = path.relative(unitDir, dir).split(path.sep).filter(Boolean).map((name) => `${name}/`).join("");
        for (const [at, what] of saidBy(events)) if (!((said.get(prefix + at)?.at ?? 0) > what.at)) said.set(prefix + at, what);
      }));
      for (const [at, state] of large) {
        const what = said.get(at);
        // A line's time is in whole milliseconds.
        if (what?.revision && Math.floor(msOf(state.ctime)) <= what.at) files.set(at, { ...state, revision: what.revision });
      }
    }

    const listed = [...files].map(([at, state]) => `${JSON.stringify([at, state])}\n`).join("");
    await fs.writeFile(path.join(making, "files.jsonl"), listed);
    await fs.writeFile(path.join(making, "turn.json"), JSON.stringify({ id, unit, startedAt: new Date().toISOString(), journals, files: sha256(listed) }));
    await fs.rename(making, path.join(turns, id));
    // Changed through file-history.mjs before the name was there for it to find.
    const turn = await OpenTurn.at(unitDir, id);
    for (const dir of [unitDir, ...inside, ...above]) {
      const { events } = await linesFrom(path.join(dir, JOURNAL_RELATIVE_PATH), journals[path.relative(unitDir, dir)] ?? 0);
      const touched = events.filter((event) => event?.type === "file-changed").flatMap(({ data }) => [data.path, data.to]).filter((at) => typeof at === "string");
      for (const at of new Set(touched)) await noteTurns(root, [path.join(dir, at)]);
    }
    return { id, files: files.size, copied, copiedBytes: bytes, ms: Math.round(performance.now() - started), dir: turn.dir };
  } catch (error) {
    await fs.rm(making, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/** The folders of the levels that hold a path, but for `file` itself: nearest first. */
async function levelsOver(root, file) {
  const place = await placeIn(root, root, file);
  return (place?.store ?? []).map(({ levelDir }) => levelDir).filter((dir) => dir !== file);
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const nameOf = (at) => sha256(at).slice(0, 32);

/** The baseline is not whole: removed, or changed by another than this module. */
class BaselineLost extends Error {}

/** A turn's baseline on disk, and what was noted since. */
class OpenTurn {
  constructor(unitDir, doc) {
    this.unitDir = unitDir;
    this.dir = path.join(unitDir, TURNS_DIR, doc.id);
    this.id = doc.id;
    this.unit = doc.unit;
    this.journals = doc.journals;
    this.listed = doc.files;
    this.base = null;
    /** What each journal read says since the turn began, by the journal's folder. */
    this.read = new Map();
  }

  /** The unit's open turn `id`; null when it has closed, or cannot be read. */
  static async at(unitDir, id) {
    try {
      const doc = JSON.parse(await fs.readFile(path.join(unitDir, TURNS_DIR, id, "turn.json"), "utf-8"));
      return doc.id === id && doc.unit && doc.journals ? new OpenTurn(unitDir, doc) : null;
    } catch {
      return null;
    }
  }

  async files() {
    if (this.base) return this.base;
    const text = await fs.readFile(path.join(this.dir, "files.jsonl"), "utf-8").catch(() => null);
    if (text === null || sha256(text) !== this.listed) throw new BaselineLost("its list of the unit's files is gone, or was changed");
    return (this.base = new Map(text.split("\n").filter(Boolean).map((line) => JSON.parse(line))));
  }

  /** The state the agent's work on a file is told from: as noted last, else as the turn began; with when it was noted. */
  async priorOf(at) {
    try {
      const { state, notedAt } = JSON.parse(await fs.readFile(path.join(this.dir, "notes", `${nameOf(at)}.json`), "utf-8"));
      return { state, notedAt };
    } catch (error) {
      if (error instanceof SyntaxError) throw new BaselineLost("what was noted in it was changed");
      if (error.code !== "ENOENT") throw error;
      return { state: (await this.files()).get(at) ?? null, notedAt: 0 };
    }
  }

  /** Every path the turn knows. */
  async known() {
    const noted = await fs.readdir(path.join(this.dir, "notes")).catch(() => []);
    const paths = new Set((await this.files()).keys());
    await each(noted.filter((name) => name.endsWith(".json")), async (name) => {
      const text = await fs.readFile(path.join(this.dir, "notes", name), "utf-8");
      try {
        paths.add(JSON.parse(text).path);
      } catch {
        throw new BaselineLost("what was noted in it was changed");
      }
    });
    return paths;
  }

  /** Note that a file is at `state` now, whoever put it there: what the agent does after is told from it. */
  async note(at, state, revision) {
    const name = nameOf(at);
    let kept = state;
    if (isFile(state)) {
      kept = { ...state, ...(revision ? { revision } : {}) };
      if (isText(at) && state.size <= BASELINE_LIMITS.fileBytes) {
        const copy = `${name}-${process.pid}-${(copies += 1)}`;
        if (await copyAsIs(path.join(this.unitDir, at), state, path.join(this.dir, "content", copy))) kept.copy = copy;
      }
    }
    const file = path.join(this.dir, "notes", `${name}.json`);
    const temporary = `${file}.${process.pid}.${(copies += 1)}`;
    await fs.writeFile(temporary, JSON.stringify({ path: at, state: kept, notedAt: Date.now() }));
    await fs.rename(temporary, file);
  }

  /** What the journals of the levels holding a file say it holds, by a line newer than `since`; null when none is. */
  async saidOf(at, levels, since) {
    let latest = null;
    for (const dir of levels) {
      const seen = this.read.get(dir) ?? { end: this.journals[path.relative(this.unitDir, dir)] ?? 0, said: new Map() };
      const { events, end } = await linesFrom(path.join(dir, JOURNAL_RELATIVE_PATH), seen.end);
      saidBy(events, seen.said);
      this.read.set(dir, { end, said: seen.said });
      const what = seen.said.get(path.relative(dir, path.join(this.unitDir, at)).split(path.sep).join("/"));
      if (what && what.at > since && !(latest && latest.at > what.at)) latest = what;
    }
    return latest;
  }
}
let copies = 0;

/** The open turns whose unit holds `file`, the nearest unit's first. */
async function turnsOver(root, file) {
  const found = [];
  for (const dir of [...new Set([file, ...await levelsOver(root, file)])]) {
    const ids = await fs.readdir(path.join(dir, TURNS_DIR)).catch(() => []);
    for (const id of ids.filter((name) => !name.startsWith("."))) {
      const turn = await OpenTurn.at(dir, id);
      if (turn) found.push(turn);
    }
  }
  return found;
}

/** The turn's paths that are `file` or in it, with their states now: known to it, or there. */
async function pathsAt(turn, file) {
  const now = new Map();
  const at = path.relative(turn.unitDir, file).split(path.sep).join("/");
  const state = await stateAt(file);
  if (state) {
    if (!at.split("/").some((_, i, names) => leftOut(names.slice(0, i + 1)))) now.set(at, state);
    return now;
  }
  for (const [below, its] of await filesUnder(turn.unitDir, file)) now.set(below, its);
  for (const known of await turn.known()) {
    if ((at === "" || known === at || known.startsWith(`${at}/`)) && !now.has(known)) now.set(known, null);
  }
  return now;
}

// ── The agent's changes, said ───────────────────────────────────────────────

/** Where a file of the turn's unit is kept and locked: its own unit's store, when it can be told. */
async function placeOf(root, turn, at) {
  const file = path.join(turn.unitDir, at);
  return (await placeIn(root, turn.unitDir, file)) ?? { real: file, lock: file, store: [{ levelDir: turn.unitDir, key: at }] };
}

/**
 * Say what the agent did to one file since its state was last noted, under
 * the file's lock: keep what it held, write the line, note its state now.
 * Nothing when nothing changed, or when a line already says what it holds.
 * False when the line could not be written.
 */
async function settle(root, turn, at, held, warn) {
  const file = path.join(turn.unitDir, at);
  const noted = await turn.priorOf(at);
  let prior = noted.state;
  const now = await stateAt(file);
  if (sameState(prior, now)) return true;
  const place = await placeOf(root, turn, at);
  const revision = isFile(now) ? await revisionOfFile(file) : null;
  const copyOf = (state) => (state?.copy === undefined ? null : path.join(turn.dir, "content", state.copy));
  if (copyOf(prior) && (await fs.lstat(copyOf(prior)).catch(() => null))?.size !== prior.size) prior = { ...prior, copy: undefined };
  if (copyOf(prior)) prior = { ...prior, revision: await revisionOfFile(copyOf(prior)) };

  // Changed since by who says it in a journal and noted nothing here: the agent's work begins after it.
  const said = await turn.saidOf(at, place.store.map(({ levelDir }) => levelDir), noted.notedAt);
  if (said && said.revision === revision && now?.link === undefined) {
    await turn.note(at, now, revision);
    return true;
  }
  if (said && said.revision === null) prior = null;
  else if (said && said.revision !== prior?.revision) prior = { size: -1, revision: said.revision };

  // The same bytes, touched or written again; a file not copied and not known by its content, whose size and time are as they were, had its mode changed.
  const untouched = isFile(prior) && isFile(now) && (prior.revision
    ? prior.revision === revision
    : prior.size === now.size && prior.mtime === now.mtime && prior.ino === now.ino);
  if (untouched || (prior === null && now === null)) {
    await turn.note(at, now, revision);
    return true;
  }

  const copy = copyOf(prior);
  let previous = null;
  if (copy) {
    // Its id says when the content dates from, as every kept content's does.
    const time = msOf(prior.mtime) / 1000;
    await fs.utimes(copy, time, time);
    previous = (await recordRevision(place.store, copy, now ? "edit" : "delete")).id;
  }
  await held.check();
  const line = {
    change: prior === null ? "created" : now ? "written" : "deleted",
    path: at, kind: "file", ...(revision ? { revision } : {}), previous,
    ...(prior !== null && previous === null ? { notKept: true } : {}),
    origin: "agent",
  };
  if (!(await journalChange(root, turn.unit, { type: "file-changed", data: line }, { warn, correlationId: turn.id }))) return false;
  await turn.note(at, now, revision);
  return true;
}

/** A file with no copy that the agent gave another name: its content went nowhere, and the line says the move. */
async function settleMove(root, turn, from, to, held, warn) {
  const [was, there] = [await turn.priorOf(from), await turn.priorOf(to)];
  const [left, now] = [await stateAt(path.join(turn.unitDir, from)), await stateAt(path.join(turn.unitDir, to))];
  if (left !== null || there.state !== null || !movedTo(was.state, now)) {
    return (await settle(root, turn, from, held, warn)) && settle(root, turn, to, held, warn);
  }
  for (const [at, notedAt] of [[from, was.notedAt], [to, there.notedAt]]) {
    const { store } = await placeOf(root, turn, at);
    if (await turn.saidOf(at, store.map(({ levelDir }) => levelDir), notedAt)) return (await settle(root, turn, from, held, warn)) && settle(root, turn, to, held, warn);
  }
  await held.check();
  if (!(await journalChange(root, turn.unit, {
    type: "file-changed", data: { change: "moved", path: from, to, kind: "file", previous: null, origin: "agent" },
  }, { warn, correlationId: turn.id }))) return false;
  await turn.note(from, null);
  await turn.note(to, now, was.state.revision);
  return true;
}

/** Whether a file is the one another state was of: the same file on disk, not written since. */
const movedTo = (was, now) => isFile(was) && isFile(now) && was.copy === undefined && was.ino === now.ino && was.size === now.size && was.mtime === now.mtime;

const message = (error) => (error instanceof Error ? error.message : String(error));

/**
 * End a turn: say each file of its unit that is not as it was, or as it was
 * last noted, keep what it held, and remove the baseline. `left` counts the
 * changes that could not be said (a file another process holds, a full
 * disk): the baseline then stays, and the turn can be ended again. Null when
 * there is no such turn, or its baseline is not whole: then nothing is said
 * of it, but to `warn`, and what is left of it is removed.
 */
export async function reconcileTurn(root, unit, id, options = {}) {
  const unitDir = await unitFolder(root, unit);
  if (!unitDir) return null;
  try {
    const turn = await OpenTurn.at(unitDir, id);
    if (!turn) throw new BaselineLost("it is gone, or cannot be read");
    // Before anything is said from it.
    await turn.known();
    return await reconcile(root, turn, options);
  } catch (error) {
    if (!(error instanceof BaselineLost)) throw error;
    options.warn?.(`what the agent wrote in the turn ${id} is not recorded: the note of the unit's files taken when it began is not whole: ${error.message}`);
    await closed(path.join(unitDir, TURNS_DIR, id));
    return null;
  }
}

/** Remove a turn's baseline, and the folder of the turns with the last: with none open, `.cache` is anyone's to remove. */
async function closed(dir) {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rmdir(path.dirname(dir)).catch(() => undefined);
}

async function reconcile(root, turn, { warn, waitMs }) {
  const { id, unitDir } = turn;
  const changed = [];
  const now = await pathsAt(turn, unitDir);
  await each([...now], async ([at, state]) => {
    const { state: prior } = await turn.priorOf(at);
    if (!sameState(prior, state)) changed.push({ at, prior, state });
  });
  changed.sort((a, b) => (a.at < b.at ? -1 : 1));
  const came = new Map(changed.filter(({ prior }) => prior === null).map((change) => [change.state?.ino, change]));
  const moves = new Map();
  for (const { at, prior, state } of changed) {
    const to = state === null && isFile(prior) ? came.get(prior.ino) : undefined;
    if (to && movedTo(prior, to.state)) moves.set(at, to.at);
  }
  const arrived = new Set(moves.values());
  const work = changed.filter(({ at }) => !arrived.has(at)).map(({ at }) => (moves.has(at) ? [at, moves.get(at)] : [at]));

  let left = 0;
  const say = (batch) => async (held) => {
    for (const [at, to] of batch) {
      try {
        if (!(to === undefined ? await settle(root, turn, at, held, warn) : await settleMove(root, turn, at, to, held, warn))) left += 1;
      } catch (error) {
        if (error instanceof FilesBusyError || error instanceof BaselineLost) throw error;
        left += 1;
        warn?.(`what the agent did to ${at} in the turn ${id} was not recorded: ${message(error)}`);
      }
    }
  };
  const under = async (batch) => {
    const locks = await Promise.all(batch.flat().map(async (at) => (await placeOf(root, turn, at)).lock));
    await withLibraryLocks(root, locks, say(batch), waitMs === undefined ? {} : { waitMs });
  };
  for (let i = 0; i < work.length; i += BATCH) {
    const batch = work.slice(i, i + BATCH);
    try {
      await under(batch);
    } catch (error) {
      if (!(error instanceof FilesBusyError)) throw error;
      // One of them is held: each by itself, and what was said already is not said again.
      for (const one of batch) {
        await under([one]).catch((why) => {
          if (!(why instanceof FilesBusyError)) throw why;
          left += 1;
          warn?.(`what the agent did to ${one[0]} in the turn ${id} is not recorded yet: ${message(why)}`);
        });
      }
    }
  }
  if (left === 0) await closed(turn.dir);
  return { changed: work.length, left };
}

/** The turns of a unit whose baseline is on disk; what one that never was whole left is removed. */
export async function openTurns(root, unit) {
  const unitDir = await unitFolder(root, unit);
  if (!unitDir) return [];
  const names = await fs.readdir(path.join(unitDir, TURNS_DIR)).catch(() => []);
  for (const name of names.filter((each) => each.startsWith("."))) {
    await fs.rm(path.join(unitDir, TURNS_DIR, name), { recursive: true, force: true }).catch(() => undefined);
  }
  return names.filter((name) => !name.startsWith(".")).sort();
}

// ── Beside a change that is not the agent's ─────────────────────────────────

/** Say what the agent did until now to the files at `files`, or in them, under the lock held. */
async function settleAt(root, files, held, warn) {
  for (const file of files) {
    for (const turn of await turnsOver(root, file)) {
      for (const [at] of await pathsAt(turn, file)) await settle(root, turn, at, held, warn);
    }
  }
}

/** Note the files at `files`, or in them, as they are now. */
async function noteAt(root, files, revision) {
  for (const file of files) {
    for (const turn of await turnsOver(root, file)) {
      for (const [at, state] of await pathsAt(turn, file)) {
        const { state: prior } = await turn.priorOf(at);
        if (!sameState(prior, state)) await turn.note(at, state, revision);
      }
    }
  }
}

/**
 * For file-history.mjs, whose caller holds the lock of `files` (real paths):
 * says what the agent did to them until now, and answers what to call once
 * they are changed. Never why a change fails, but for a lock that was lost.
 */
export async function besideTurns(history, held, files) {
  const lost = (error) => {
    if (error instanceof FilesBusyError) throw error;
    history.warn?.(`what the agent did to ${files.join(", ")} in its turn could not be told apart from this change: ${message(error)}`);
  };
  await settleAt(history.root, files, held, history.warn).catch(lost);
  return (revision) => noteAt(history.root, files, revision).catch(lost);
}

/** The files as they really are, those in the library alone, with their locks. */
async function placesOf(root, files) {
  const places = await Promise.all(files.map((file) => placeIn(root, root, file)));
  return places.filter((place) => place?.key);
}

/**
 * Around a change of files, or of folders, made for a person by a writer that
 * does not go through file-history.mjs: before it, `settleTurns` says what the
 * agent did to them until then; after it, `noteTurns` takes them as they are,
 * so that the change is never said to be the agent's.
 */
export async function settleTurns(root, files, { warn, waitMs } = {}) {
  await underLocks(root, files, waitMs, (held, reals) => settleAt(root, reals, held, warn));
}

export async function noteTurns(root, files, { waitMs } = {}) {
  await underLocks(root, files, waitMs, (_held, reals) => noteAt(root, reals));
}

/** Run `work` on those of `files` a turn is open over, as they really are, under their locks; with none, nothing is locked. */
async function underLocks(root, files, waitMs, work) {
  const places = await Promise.all((await placesOf(root, files)).map(async (place) => ((await turnsOver(root, place.real)).length > 0 ? [place] : [])));
  const open = places.flat();
  if (open.length === 0) return;
  await withLibraryLocks(root, open.map(({ lock }) => lock), (held) => work(held, open.map(({ real }) => real)), waitMs === undefined ? {} : { waitMs });
}
