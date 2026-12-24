// ---------------------------------------------------------------------------
// The names a library's guarded files are read by, and where each leads
// ---------------------------------------------------------------------------
// A door judges a change by the real places it touches, never by how they are
// spelled. Some files are not everyone's to change: the records only the
// engine writes (engine-records.mjs), a person's settings, a film's cut
// record, a reference picture's record. The engine reads each by one name, in
// its unit; and a person may keep the file, its folder or the whole unit
// elsewhere, through links, one after another.
//
// `guardedNames` walks the library's levels once, through links as the engine
// does, and says of every such name where it really is. A write is judged by
// `guardedAt`: is this real place one of theirs? A move or a delete is judged
// by `changedNames`: the library is looked at twice, as it is and as it would
// be after, and a name that would then be read from another file, from none,
// or from one where there was none, is a change of it, whatever was moved: the
// file, a folder that holds it, or a link in the middle of the way to it. A
// unit that goes, or travels, whole takes its own with it.
//
// It lists folders and asks what an entry is; it opens no file but the links,
// and the references of a series whose renders are kept through one.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { CONTAINERS, FILM_MANIFEST } from "./layout.mjs";
import { PAIRINGS_DIR, RECORD_FILES, RECORD_FOLDERS, REFERENCES_DIR, REFERENCE_SUFFIX, guardedName } from "./engine-records.mjs";
import { foldsCaseAt, realPathOf, rendersNamed } from "./file-place.mjs";

/** Where a film's unit keeps the record its cut is held to (film cut-record.ts). */
const CUT_RECORD = ["artifacts", "cut-record.json"];
const SETTINGS = "settings.yaml";
const MOST_LINKS = 40;

const kindOf = (entry) => (entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "folder" : "file");
const mayBeLevel = (name) => !/^[._]/.test(name);

/** How long a look holds the process at once: a small part of what a write holds it for. */
const HOLD_MS = 4;
let begun = 0;
let passed = 0;
/** Let what waits go on, when it is due; asked often, and most often it is not. */
const letGo = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  begun = performance.now();
};
letGo.late = () => performance.now() - begun > HOLD_MS;
letGo.due = () => (passed += 1) % 32 === 0 && letGo.late();

/**
 * List folders, all waited for together: one after another costs a library of
 * thousands several times as much. `placeOf` says where each is, null for
 * nowhere; `done` is given what it holds, null when it cannot be read.
 */
function listAll(folders, placeOf, done) {
  return new Promise((resolve, reject) => {
    let waited = folders.length;
    const answered = (folder, entries) => {
      done(folder, entries);
      if ((waited -= 1) === 0) resolve();
    };
    (async () => {
      for (const folder of folders) {
        const place = placeOf(folder);
        if (place === null) answered(folder, null);
        else fs.list(place, (error, entries) => answered(folder, error ? null : entries));
        if (letGo.due()) await letGo();
      }
    })().catch(reject);
  });
}

/**
 * The disk as it is, or as it would be once the entry at `taken` is gone and,
 * for a move, is at `put`. A path given to it goes through no link.
 */
class Disk {
  constructor(folds, op, seen, known) {
    /** The disk as it is, already looked at: a folder the change does not touch is listed there. */
    this.seen = seen;
    this.folds = folds;
    this.op = op;
    this.key = folds ? (file) => file.split(path.sep).map(guardedName).join(path.sep) : (file) => file;
    /** What each folder listed holds: a kind by each name. */
    this.listed = new Map();
    /** What was asked one by one. */
    this.kinds = new Map();
    this.links = new Map();
    /** The renders asked about, whether a reference names them. */
    this.renders = new Map();
    /** Of each folder listed, what tells whether it changed since, for the next look. */
    this.read = new Map();
    /** What this look has already asked again of what the last one read (`askAgain`). */
    this.known = known;
    this.asked = 0;
  }

  /** Whether `file` is `folder` or in it. */
  holds(folder, file) {
    const [a, b] = [this.key(folder), this.key(file)];
    return a === b || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
  }

  /** Where what is at `file` is on the disk as it is; null when the change takes it away. */
  origin(file) {
    if (!this.op) return file;
    const { taken, put } = this.op;
    if (put && this.holds(put, file)) return path.join(taken, ...file.split(path.sep).slice(put.split(path.sep).length));
    return this.holds(taken, file) ? null : file;
  }

  async lstat(file) {
    const known = this.known?.kinds.get(file);
    if (known !== undefined) return known;
    const origin = this.origin(file);
    let kind = null;
    if (origin !== null) {
      this.asked += 1;
      // One that cannot be asked about is none: nothing under it can be read either.
      kind = await fs.lstat(origin).then(kindOf, () => null);
      fs.goOn();
    }
    // A move makes the folders on the way to its place.
    if (kind === null && this.op?.put && file !== this.op.put && this.holds(file, this.op.put)) kind = "folder";
    return kind;
  }

  /** "file", "folder", "link", or null for nothing there. */
  async kind(file) {
    const listed = this.listed.get(path.dirname(file));
    const said = listed?.get(path.basename(file));
    // What a listing did not name is not there, but by another spelling, where the disk takes one.
    if (said !== undefined || (listed && !this.folds)) return said ?? null;
    if (!this.kinds.has(file)) this.kinds.set(file, await this.lstat(file));
    return this.kinds.get(file);
  }

  /** Where the link at `file` leads, as it is written; null when it cannot be read. */
  async readlink(file) {
    // Said once in a look: what it is made of is what the next one asks again.
    if (!this.links.has(file)) {
      let to = this.known?.links.get(file);
      if (to === undefined) {
        this.asked += 1;
        to = await fs.readlink(this.origin(file)).catch(() => null);
        fs.goOn();
      }
      if (!this.links.has(file)) this.links.set(file, to);
    }
    return this.links.get(file);
  }

  /** What the folder `file` is, by a listing already made. */
  said(folder, name) {
    return this.listed.get(folder)?.get(name) ?? null;
  }

  /** Whether what a move puts is under the folder. */
  isAbovePut(folder) {
    return Boolean(this.op?.put) && this.op.put.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);
  }

  /** List folders, each once. */
  async list(folders) {
    const { taken, put } = this.op ?? {};
    const left = [];
    for (const folder of new Set(folders)) {
      if (this.listed.has(folder)) continue;
      if (letGo.due()) await letGo();
      const again = this.known?.again.get(folder);
      const read = again?.read ?? this.known?.disk.read.get(folder);
      if (read) {
        this.listed.set(folder, again?.names ?? this.known.disk.listed.get(folder));
        this.read.set(folder, read);
        continue;
      }
      const known = this.seen?.listed.get(folder);
      if (known && this.origin(folder) === folder && folder !== path.dirname(taken) && !this.isAbovePut(folder)) this.listed.set(folder, known);
      else left.push(folder);
    }
    if (left.length === 0) return;
    const putIn = put && left.find((folder) => folder === path.dirname(put));
    await listAll(left, (folder) => {
      const origin = this.origin(folder);
      if (origin === null) return null;
      this.asked += 1;
      if (!this.op) this.read.set(folder, readNow(fs.gated() ? undefined : fs.stampOf(folder)));
      return origin;
    }, (folder, entries) => {
      // No folder, or one that cannot be read: nothing of it is read.
      const names = namesOf(entries);
      if (taken && path.dirname(taken) === folder) names.delete(path.basename(taken));
      // A move makes the folders on the way to its place.
      if (put && this.isAbovePut(folder) && path.dirname(put) !== folder) {
        const next = put.slice(folder.length).split(path.sep).filter(Boolean)[0];
        if (!names.has(next)) names.set(next, "folder");
      }
      this.listed.set(folder, names);
    });
    fs.goOn();
    if (putIn) this.listed.get(putIn).set(path.basename(put), await this.lstat(put));
  }

  /** The names in a folder. */
  async names(folder) {
    await this.list([folder]);
    return [...this.listed.get(folder).keys()];
  }

  /** `names` below `from`, itself through no link, with every link followed: where it is, what it is, and whether a link was on the way. */
  async resolve(from, names) {
    let at = from;
    const hops = [];
    const left = [...names];
    while (left.length > 0) {
      const name = left.shift();
      if (name === "" || name === ".") continue;
      if (name === "..") {
        at = path.dirname(at);
        continue;
      }
      const next = path.join(at, name);
      if ((await this.kind(next)) !== "link") {
        at = next;
        continue;
      }
      hops.push(next);
      if (hops.length > MOST_LINKS) return { real: next, kind: null, linked: true, hops };
      const to = await this.readlink(next);
      if (to === null) return { real: next, kind: null, linked: true, hops };
      if (path.isAbsolute(to)) at = path.parse(to).root;
      left.unshift(...(path.isAbsolute(to) ? to.slice(path.parse(to).root.length) : to).split(path.sep === "\\" ? /[\\/]/ : "/"));
    }
    return { real: at, kind: await this.kind(at), linked: hops.length > 0, hops };
  }
}

/**
 * Every level of the library, its settings, and the guarded names of each level
 * where a link is on the way to one: by the place the engine reads each from,
 * with where it really is. With `op`, as the library
 * would be after it: `taken` and `put` are entries, their folders' links
 * followed (`entryPathOf`); `before`, the library as it is, spares it what the
 * change does not touch.
 */
export async function guardedNames(root, op = null, before = null) {
  // What goes through the gate (disk.mjs) is asked whole: nothing is asked at once there.
  return op || before || fs.gated() || !STAMPS_TELL ? walked(root, op, before) : lookedAgain(root);
}

async function walked(root, op, before, known) {
  const base = await realPathOf(path.resolve(root));
  const folds = await foldsCaseAt(base, true);
  const disk = new Disk(folds, op, before?.disk, known);
  /** Levels by their place: what each is, and the folder it was before the change. */
  const levels = new Map();
  /** Guarded names by their place. */
  const names = new Map();

  const say = (level, record, place, found, more = {}) => {
    names.set(place, {
      place, record, level: level.place, real: found.real, linked: level.linked || found.linked,
      origin: found.kind === null ? null : disk.origin(found.real), hops: [...level.hops, ...(found.hops ?? [])], ...more,
    });
  };

  /** Where links lead, to nothing yet, that a level, or what one is in, would be read by. */
  const lost = [];
  /** Folders kept through a link in which files so placed are guarded, whether or not any is there: `at` says what one is by its names below the folder. */
  const patterns = [];
  /** Where a project would be made a film: what it is, and the place. */
  const marks = [];

  const named = folds ? guardedName : (name) => name;
  /** What a level at `real` has by one of these names, as the disk spells it. */
  const has = (real, name) => (folds ? [...disk.listed.get(real).keys()].find((each) => guardedName(each) === name) : disk.listed.get(real).has(name) ? name : undefined);
  const anyLink = (folder) => [...(disk.listed.get(folder)?.values() ?? [])].includes("link");

  /** For each of `found`, the folder `parts` below it when no link is on the way, listed. */
  const listIn = async (found, name) => {
    const inside = found.map((real) => (real === null ? null : has(real, name))).map((own, i) =>
      (own !== undefined && own !== null && disk.said(found[i], own) === "folder" ? path.join(found[i], own) : null));
    await disk.list(inside.filter((folder) => folder !== null));
    return inside;
  };

  /**
   * Which of `levels`, listed, have a link on the way to something guarded,
   * told from the listings of the few folders that hold what is: most have
   * none, and nothing more is asked of those.
   */
  const withLinks = async (some) => {
    const linked = new Set(some.filter(({ linked: through, real }) => through || [...disk.listed.get(real)].some(([name, kind]) => kind === "link" && HEADS.has(named(name)))));
    const rest = some.filter((level) => !linked.has(level));
    const reals = rest.map(({ real }) => real);
    const note = (folders) => folders.forEach((folder, i) => folder !== null && anyLink(folder) && linked.add(rest[i]));
    for (const name of LISTED) {
      if (letGo.late()) await letGo();
      const of = rest.map((level, i) => ((name === "output" && !level.golden) || (name === "templates" && level.kind !== "series") ? null : reals[i]));
      const folders = await listIn(of, name);
      note(folders);
      if (name === "artifacts") note(await listIn(folders, "layout-sheet"));
      if (name !== "templates") continue;
      const each = folders.flatMap((folder, i) => (folder === null ? [] : [...disk.listed.get(folder)].filter(([, kind]) => kind === "folder").map(([id]) => ({ i, at: path.join(folder, id) }))));
      await disk.list(each.map(({ at }) => at));
      const references = await listIn(each.map(({ at }) => at), REFERENCES_DIR);
      each.forEach(({ i, at }, j) => (anyLink(at) || (references[j] !== null && anyLink(references[j]))) && linked.add(rest[i]));
    }
    return linked;
  };

  /** The levels of one depth, each a folder, and then those in them. */
  const walk = async (found) => {
    if (found.length === 0) return;
    for (const level of found) levels.set(level.place, level);
    await disk.list(found.map(({ real }) => real));
    if (letGo.late()) await letGo();
    const linked = await withLinks(found);
    const inner = [];
    for (const level of found) {
      if (letGo.due()) await letGo();
      const { kind, place, real } = level;
      if (linked.has(level)) await linkedLevel(level);
      if (CONTAINERS.film.includes(INNER[kind]?.container) || kind === "shot") {
        const artifacts = has(real, CUT_RECORD[0]);
        const folder = artifacts && path.join(real, artifacts);
        level.record = folder !== undefined && disk.listed.has(folder) && has(folder, CUT_RECORD[1]) !== undefined;
      }
      const settings = ["film", "channel", "series"].includes(kind) ? has(real, SETTINGS) ?? (level.linked ? SETTINGS : undefined) : undefined;
      if (settings !== undefined) say(level, "settings", path.join(place, SETTINGS), await disk.resolve(real, [settings]));
      const container = INNER[kind] && (has(real, INNER[kind].container) ?? (level.linked ? INNER[kind].container : undefined));
      if (container === undefined) continue;
      const at = await disk.resolve(real, [container]);
      if (level.linked || at.linked) patterns.push({ place: path.join(place, INNER[kind].container), real: at.real, level: place, at: (parts) => ofNewLevel(INNER[kind].kind, parts.map(named)) });
      if (at.kind === null) lost.push(at.real);
      if (at.kind === "folder") inner.push({ level, at, place: path.join(place, INNER[kind].container), kind: INNER[kind].kind });
    }
    await disk.list(inner.map(({ at }) => at.real));
    const next = [];
    for (const { level, at, place, kind } of inner) {
      if (letGo.late()) await letGo();
      const golden = level.kind === "series" ? has(level.real, "templates") !== undefined : level.golden;
      for (const [name, is] of disk.listed.get(at.real)) {
        if (!mayBeLevel(name) || is === "file") continue;
        const own = is === "link" ? await disk.resolve(at.real, [name]) : { real: path.join(at.real, name), kind: is, linked: false, hops: [] };
        if (own.kind === null) lost.push(own.real);
        if (own.kind === "folder") next.push(levelOf(kind, path.join(place, name), { ...own, above: [...level.hops, ...at.hops] }, level.linked || at.linked, golden));
      }
    }
    await walk(next);
  };
  const levelOf = (kind, place, at, through, golden) => ({ record: false, hops: [...(at.hops ?? []), ...(at.above ?? [])], kind, place, real: at.real, origin: disk.origin(at.real), linked: through || at.linked, golden });

  /** Every guarded name of a level that a link is on the way to something of. */
  const linkedLevel = async (level) => {
    const { kind, place, real, linked, golden } = level;
    const film = kind === "film" || kind === "scene" || kind === "shot";
    const there = new Set([...disk.listed.get(real).keys()].map(named));
    const look = async (record, parts, more) => {
      // In a level kept elsewhere, also one that is not there: where it would be made is no place of a level by its own path.
      if (there.has(parts[0]) || linked) say(level, record, path.join(place, ...parts), await disk.resolve(real, parts), more);
    };
    /** The files of a folder that `is` says are guarded: those there, and, by the folder, one that would be made there. */
    const lookIn = async (record, parts, is) => {
      if (!there.has(parts[0])) return;
      const folder = await disk.resolve(real, parts);
      say(level, record, path.join(place, ...parts), folder, { holds: is });
      if (folder.kind !== "folder") return;
      for (const each of await disk.names(folder.real)) {
        if (!is(each)) continue;
        const found = await disk.resolve(folder.real, [each]);
        say(level, record, path.join(place, ...parts, each), { ...found, linked: folder.linked || found.linked, hops: [...folder.hops, ...found.hops] });
      }
    };
    if (film) await look("cut-record", CUT_RECORD);
    for (const [record, parts] of RECORDS) await look(record, parts);
    for (const [record, parts] of FOLDERS) await look(record, parts, { folder: true });
    await lookIn("reference-picture", [REFERENCES_DIR], (each) => guardedName(each).endsWith(REFERENCE_SUFFIX));
    if (there.has("templates") && kind === "series") {
      const templates = await disk.resolve(real, ["templates"]);
      if (linked || templates.linked) {
        patterns.push({
          place: path.join(place, "templates"), real: templates.real, level: place,
          at: (parts) => (parts.length === 3 && named(parts[1]) === "references" && named(parts[2]).endsWith(".json") ? "reference" : null),
        });
      }
      for (const id of templates.kind === "folder" ? await disk.names(templates.real) : []) {
        await lookIn("reference", ["templates", id, "references"], (each) => guardedName(each).endsWith(".json"));
      }
    }

    // A render that a reference of the series names is the series' (file-place.mjs), wherever the episode keeps its output.
    if (kind === "episode" && golden && there.has("output")) {
      const output = await disk.resolve(real, ["output"]);
      const renders = await rendersNamed(place, folds);
      disk.renders.set(place, renders.join("\n"));
      // Also one that is not there: what is made by its name is read as the reference's.
      for (const each of renders) {
        const found = await disk.resolve(output.real, [each]);
        if (linked || output.linked || found.linked) {
          say({ linked, hops: level.hops, place: path.dirname(path.dirname(place)) }, "reference-source", path.join(place, "output", each), { ...found, linked: output.linked || found.linked, hops: [...output.hops, ...found.hops] });
        }
      }
    }
  };

  // The library itself keeps the pairings its approvals have proven (model-pairings.mjs).
  const itself = levelOf("library", base, { real: base, linked: false }, false, false);
  levels.set(base, itself);
  if ((await disk.names(base)).some((name) => named(name) === PAIRINGS_DIR)) {
    say(itself, "pairings", path.join(base, PAIRINGS_DIR), await disk.resolve(base, [PAIRINGS_DIR]), { folder: true });
  }
  const projects = [];
  for (const project of await disk.names(base)) {
    if (!mayBeLevel(project) || disk.said(base, project) === "file") continue;
    const at = await disk.resolve(base, [project]);
    if (at.kind !== "folder") continue;
    const mark = await disk.resolve(at.real, [FILM_MANIFEST]);
    const film = mark.kind !== null;
    if (!film) marks.push({ level: path.join(base, project), at: [path.join(at.real, FILM_MANIFEST), mark.real] });
    projects.push(levelOf(film ? "film" : "channel", path.join(base, project), at, false, false));
  }
  await walk(projects);
  return { root: base, disk, op, levels, names, patterns, lost, marks, asked: () => disk.asked };
}

// ── A look, and the next ────────────────────────────────────────────────────
// A look reads thousands of folders, and between two of them few change. The
// last one is kept, and each look asks the disk again for all that one was made
// of: every folder it listed, by its times, and lists again those that are not
// surely the same; every entry it asked for by itself, every link and every
// reference, by what is there now. When all is as it was, so is the look; else
// the library is walked again, over what was just asked. So nothing is taken for as
// it was because it was so lately, whoever changed it: this process, another, a hand.

/**
 * The coarsest clock a disk gives a folder its time by: a tick of 1 to 16 ms
 * on Linux, by its build (finer since 6.13), a nanosecond's on APFS, a second
 * on HFS+ and old ext, two on FAT. Two changes within one tick leave a folder
 * the same time. So a listing is relied on only when it was read longer than
 * this after its folder was first seen with the time it has: by this process's
 * own clock, whatever the disk's says.
 */
const COARSEST_TICK_MS = 2_000;
/** Whether a folder's times tell a change of what it holds: on Windows it was not tried, and every look reads all. */
const STAMPS_TELL = process.platform !== "win32";
/** Libraries whose last look is kept. */
const MOST_KEPT = 4;

/** A listing about to be read, of a folder first seen as `stamp` at `since`. */
const readNow = (stamp, since = performance.now()) => ({ stamp, since, at: performance.now() });
const namesOf = (entries) => new Map((entries ?? []).map((entry) => [entry.name, kindOf(entry)]));
const sameNames = (a, b) => a.size === b.size && [...a].every(([name, kind]) => b.get(name) === kind);

/** The last look at each library, by the path it is asked by. */
const last = new Map();
/** The look being taken of each, and the one that is to follow it. */
const turns = new Map();

/** A look begun after it is asked for: one at a time, and those who ask while one is taken share the next. */
function lookedAgain(root) {
  const turn = turns.get(root) ?? { now: null, next: null };
  turns.set(root, turn);
  const begin = () => {
    const look = take(root).finally(() => {
      if (turn.now === look && !turn.next) turns.delete(root);
    });
    turn.now = look;
    return look;
  };
  if (!turn.now) return begin();
  return (turn.next ??= turn.now.catch(() => undefined).then(() => {
    turn.next = null;
    return begin();
  }));
}

async function take(root) {
  const kept = last.get(root);
  let look = null;
  if (kept && (await realPathOf(path.resolve(root))) === kept.root) {
    const { known, same } = await askAgain(kept.disk);
    look = same ? kept : await walked(root, null, null, known);
  }
  look ??= await walked(root, null, null);
  last.delete(root);
  last.set(root, look);
  if (last.size > MOST_KEPT) last.delete(last.keys().next().value);
  return look;
}

/** Ask again for all that a look read of the disk: what it is now, and whether it is the same. */
async function askAgain(disk) {
  /** `again`: the folders listed again; every other is as `disk` has it. */
  const known = { again: new Map(), disk, kinds: new Map(), links: new Map() };
  let same = true;
  const unsure = [];
  for (const [folder, read] of disk.read) {
    const stamp = fs.stampOf(folder);
    const as = fs.sameStamp(stamp, read.stamp);
    // One that is not there held nothing, and does not now.
    if (!as || (stamp !== null && read.at - read.since <= COARSEST_TICK_MS)) unsure.push({ folder, read: readNow(stamp, as ? read.since : undefined) });
    if (letGo.due()) await letGo();
  }
  if (unsure.length > 0) {
    await listAll(unsure, ({ folder }) => folder, ({ folder, read }, entries) => {
      const names = namesOf(entries);
      const were = disk.listed.get(folder);
      const equal = sameNames(were, names);
      same &&= equal;
      known.again.set(folder, { names: equal ? were : names, read });
    });
  }
  for (const [file, was] of disk.kinds) {
    const is = fs.lstatNow(file);
    const kind = is && kindOf(is);
    known.kinds.set(file, kind);
    same &&= kind === was;
    if (letGo.due()) await letGo();
  }
  for (const [file, was] of disk.links) {
    const to = fs.readlinkNow(file);
    known.links.set(file, to);
    same &&= to === was;
    if (letGo.due()) await letGo();
  }
  for (const [episode, were] of disk.renders) same &&= (await rendersNamed(episode, disk.folds)).join("\n") === were;
  // As it was: what was learned of its folders is kept with it. What it says is not touched: others may hold it.
  if (same) for (const [folder, { read }] of known.again) disk.read.set(folder, read);
  return { known, same };
}

const RECORDS = Object.entries(RECORD_FILES).map(([record, place]) => [record, place.split(/[\\/]/)]);
const FOLDERS = RECORD_FOLDERS.map(([record, place]) => [record, place.split(/[\\/]/)]);
/** The entries of a level that are guarded, or hold what is; and those of them to look into for a link. */
const LISTED = ["journal", "artifacts", ".cache", "reviews", REFERENCES_DIR, "templates", "output"];
const HEADS = new Set([...LISTED, ...FOLDERS.map(([, parts]) => parts[0])]);
const INNER = {
  channel: { kind: "series", container: CONTAINERS.channel[0] },
  series: { kind: "episode", container: CONTAINERS.channel[1] },
  film: { kind: "scene", container: CONTAINERS.film[0] },
  scene: { kind: "shot", container: CONTAINERS.film[1] },
};

/**
 * What a file would be, by its names below the folder that levels of `kind` are
 * in, of a level that need not be there: it is made with its first file. The
 * engine's records are known by their own names wherever they are.
 */
function ofNewLevel(kind, [level, ...parts]) {
  if (level === undefined || !mayBeLevel(level)) return null;
  if (kind === "series" && parts.length === 1 && parts[0] === SETTINGS) return "settings";
  if (kind === "scene" && parts.length === 4 && parts[0] === INNER.scene.container && mayBeLevel(parts[1])) return ofNewLevel("shot", parts.slice(1));
  return (kind === "scene" || kind === "shot") && parts.length === 2 && parts[0] === CUT_RECORD[0] && parts[1] === CUT_RECORD[1] ? "cut-record" : null;
}

/** What of the guarded names is not the engine's: a person's, held to the agent alone. */
const A_PERSONS = new Set(["settings", "cut-record", "reference-picture"]);
export const isPersons = (record) => A_PERSONS.has(record);

/** The guarded names, kept through a link, that a file written at the real place `real` would be read by. */
export function guardedAt(library, real) {
  const { disk } = library;
  if (!library.byReal) {
    library.byReal = new Map();
    for (const name of library.names.values()) {
      if (!name.linked) continue;
      const key = disk.key(name.real);
      library.byReal.set(key, [...(library.byReal.get(key) ?? []), name]);
    }
  }
  const found = [];
  if (!library.patternsAt) {
    library.patternsAt = new Map();
    for (const pattern of library.patterns) {
      const key = disk.key(pattern.real);
      library.patternsAt.set(key, [...(library.patternsAt.get(key) ?? []), pattern]);
    }
  }
  // The file itself, the folder it is in when some of its files are guarded, and any folder on the way that is guarded whole.
  for (let at = real, depth = 0; ; at = path.dirname(at), depth += 1) {
    for (const name of library.byReal.get(disk.key(at)) ?? []) {
      if (name.holds ? depth === 1 && name.holds(path.basename(real)) : depth === 0 || name.folder) found.push(name);
    }
    for (const { place, level, at: is } of depth === 0 ? [] : library.patternsAt.get(disk.key(at)) ?? []) {
      const parts = path.relative(at, real).split(path.sep);
      const record = is(parts);
      if (record) found.push({ record, place: path.join(place, ...parts), level, real, linked: true, origin: null, hops: [] });
    }
    if (path.dirname(at) === at) return found;
  }
}

const REFERENCE_NAMES = new Set([SETTINGS, CUT_RECORD.at(-1), FILM_MANIFEST]);

/**
 * What a file or a folder made at `real`, where nothing is, would change of the
 * guarded things beside being one of them by a name there is (`guardedAt`). A
 * thing made brings no link and takes no folder's place, so it can only make a
 * channel a film (`mark`, the channel's place): then nothing in it is read
 * where it was; or be, in a level that is made with it because a link leads
 * there, a file a level has (`lost`). Null when it does neither. That the whole
 * library, compared before and after, says no more is held by a test.
 */
export function madeAt(library, real) {
  const { disk } = library;
  const wide = (file) => file.split(path.sep).map(guardedName).join(path.sep);
  const isIn = (folder, file) => wide(file) === wide(folder) || wide(file).startsWith(wide(folder) + path.sep);
  for (const { level, at } of library.marks) if (at.some((mark) => isIn(mark, real))) return { mark: level };
  if (REFERENCE_NAMES.has(guardedName(path.basename(real))) && library.lost.some((folder) => disk.holds(folder, real))) return { lost: true };
  return null;
}

/** The names of the engine's records that a channel's levels read through a link: what no one may take from where they are read. */
export const keptThroughLinks = (library, project) =>
  [...library.names.values()].filter((name) => name.linked && name.origin !== null && !isPersons(name.record) && name.level.startsWith(project + path.sep));

/** The cut's record of a level, with no link on its way. */
const recordOf = (level) => {
  const real = path.join(level.real, ...CUT_RECORD);
  return { place: path.join(level.place, ...CUT_RECORD), record: "cut-record", level: level.place, real, linked: false, origin: real };
};

/** The first guarded thing a level has, by a link or not: what it is; null for none. */
async function heldIn(library, level) {
  const { disk } = library;
  for (const name of library.names.values()) if (name.level === level.place && name.origin !== null && name.record !== "settings") return name.record;
  if (level.record) return "cut-record";
  for (const [record, parts] of [...RECORDS, ...FOLDERS]) if ((await disk.resolve(level.real, parts)).kind !== null) return record;
  const list = async (parts) => {
    const at = await disk.resolve(level.real, parts);
    return at.kind === "folder" ? disk.names(at.real) : [];
  };
  if ((await list([REFERENCES_DIR])).some((name) => guardedName(name).endsWith(REFERENCE_SUFFIX))) return "reference-picture";
  if (level.kind === "series") {
    for (const id of await list(["templates"])) {
      if ((await list(["templates", id, "references"])).some((name) => guardedName(name).endsWith(".json"))) return "reference";
    }
  }
  return null;
}

/** What is read by the name at `place`, of the level at `level`, in a library: the file on the disk as it is, or null. */
async function readBy(library, level, place) {
  const name = library.names.get(place);
  if (name) return name.origin;
  const at = library.levels.get(level);
  if (!at) return null;
  const found = await library.disk.resolve(at.real, path.relative(level, place).split(path.sep));
  return found.kind === null ? null : library.disk.origin(found.real);
}

/**
 * The guarded names that a move or a delete changes, by a link on the way to
 * them, before or after it, each as `guardedNames` says it there (`before`,
 * `after`; undefined when it is said only on the other side). `before` and
 * `after` are the library without and with the change. What the change takes
 * or puts by a guarded name itself, with no link, is told by that name.
 *
 * A level that holds a cut's record, or anything guarded that is kept through a
 * link, is known by the place it is read at. So it moves only to a place of the
 * same kind, and what makes it a level (its film's film.yaml, the folder its
 * kind is in, the link that leads to it) does not leave from over it: between
 * two changes nothing guarded is where no door knows it. One that would is
 * among the changes, with `left`, its level. One deleted whole is gone.
 *
 * With `strict`, as the agent is judged, the only thing that brings a guarded
 * one to a place is a level that travels whole to a place of its own kind, with
 * the things it had. A folder that becomes a level with any in it is a change,
 * with `came`, that level: whoever wrote them, they were not of that level. And
 * so is a project that would be a film, or one no more (`mark`).
 */
export async function changedNames(before, after, { strict = false } = {}) {
  const { disk } = before;
  const { taken, put } = after.op;
  const same = (a, b) => (a === null || b === null ? a === b : disk.key(a) === disk.key(b));
  /** The level each folder was, before. */
  const was = new Map([...before.levels.values()].map((level) => [disk.key(level.real), level]));
  /** What a level that was not there is, when it is one that travelled: its place before. */
  const cameFrom = (level) => {
    const old = before.levels.has(level.place) ? undefined : was.get(disk.key(level.origin ?? ""));
    return old && (!strict || old.kind === level.kind) ? old.place : null;
  };
  const changes = [];
  if (strict) {
    for (const level of after.levels.values()) {
      const old = before.levels.get(level.place);
      if (old ? old.kind !== level.kind : false) changes.push({ before: undefined, after: undefined, mark: level.place });
      else if (!old && cameFrom(level) === null) {
        const record = await heldIn(after, level);
        if (record !== null) changes.push({ before: undefined, after: undefined, came: level.place, record });
      }
    }
  }

  if (letGo.late()) await letGo();
  const stays = new Set([...after.levels.values()].map((level) => `${level.kind} ${disk.key(level.origin ?? "")}`));
  if (letGo.late()) await letGo();
  const heldBy = new Map();
  for (const name of before.names.values()) if (name.linked && name.origin !== null && !heldBy.has(name.level)) heldBy.set(name.level, name);
  for (const level of before.levels.values()) {
    if (letGo.due()) await letGo();
    const name = heldBy.get(level.place) ?? (level.record ? before.names.get(path.join(level.place, ...CUT_RECORD)) ?? recordOf(level) : undefined);
    if (name === undefined || stays.has(`${level.kind} ${disk.key(level.real)}`) || (put === null && disk.holds(taken, level.real))) continue;
    changes.push({ before: name, after: undefined, left: level.place });
  }
  for (const [place, name] of before.names) {
    if (letGo.due()) await letGo();
    // A level that goes whole, or travels, takes its own with it.
    if (!after.levels.has(name.level)) continue;
    if (!same(name.origin, await readBy(after, name.level, place))) changes.push({ before: name, after: after.names.get(place) });
    // Something put in a folder that is the engine's, or taken from it.
    else if (name.folder && name.origin !== null && [taken, put].some((at) => at && disk.holds(name.real, at) && disk.key(name.real) !== disk.key(at))) {
      changes.push({ before: name, after: after.names.get(place) });
    }
  }
  if (letGo.late()) await letGo();
  for (const [place, name] of after.names) {
    if (letGo.due()) await letGo();
    if (before.names.has(place) && before.levels.has(name.level)) continue;
    const level = after.levels.get(name.level);
    const old = cameFrom(level);
    if (before.levels.has(name.level) || old) {
      // A name of a level that was there, or of one that travelled: read as it was.
      const from = old ?? name.level;
      const then = path.join(from, path.relative(name.level, place));
      if (!same(await readBy(before, from, then), name.origin)) changes.push({ before: before.names.get(then), after: name });
    } else if (name.origin !== null && (level.origin === null || !disk.holds(level.origin, name.origin))) {
      // A folder that becomes a level brings what is in it, and nothing of another place.
      changes.push({ before: undefined, after: name });
    }
  }
  if (letGo.late()) await letGo();
  // What a level that travelled was read by, and is not any more.
  const moved = new Map([...after.levels.values()].map((level) => [cameFrom(level), level.place]).filter(([from]) => from !== null));
  for (const name of before.names.values()) {
    const to = after.levels.has(name.level) ? undefined : moved.get(name.level);
    if (to === undefined || name.origin === null) continue;
    const place = path.join(to, path.relative(name.level, name.place));
    if (!after.names.has(place) && !same(name.origin, await readBy(after, to, place))) changes.push({ before: name, after: undefined });
  }
  return changes;
}
