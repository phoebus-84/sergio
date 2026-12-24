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
// It lists folders and asks what an entry is; it opens no file but the links.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { CONTAINERS, FILM_MANIFEST } from "./layout.mjs";
import { PAIRINGS_DIR, RECORD_FILES, RECORD_FOLDERS, REFERENCES_DIR, REFERENCE_SUFFIX, guardedName } from "./engine-records.mjs";
import { foldsCaseAt, namedByReference, realPathOf } from "./file-place.mjs";

/** Where a film's unit keeps the record its cut is held to (film cut-record.ts). */
const CUT_RECORD = ["artifacts", "cut-record.json"];
const SETTINGS = "settings.yaml";
const MOST_LINKS = 40;

const kindOf = (entry) => (entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "folder" : "file");
const mayBeLevel = (name) => !/^[._]/.test(name);

/**
 * The disk as it is, or as it would be once the entry at `taken` is gone and,
 * for a move, is at `put`. A path given to it goes through no link.
 */
class Disk {
  constructor(folds, op, seen) {
    /** The disk as it is, already looked at: a folder the change does not touch is listed there. */
    this.seen = seen;
    this.folds = folds;
    this.op = op;
    this.key = folds ? (file) => file.split(path.sep).map(guardedName).join(path.sep) : (file) => file;
    /** What each folder listed holds: a kind by each name. */
    this.listed = new Map();
    /** What was asked one by one. */
    this.kinds = new Map();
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

  /** What the folder `file` is, by a listing already made. */
  said(folder, name) {
    return this.listed.get(folder)?.get(name) ?? null;
  }

  /** Whether what a move puts is under the folder. */
  isAbovePut(folder) {
    return Boolean(this.op?.put) && this.op.put.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);
  }

  /** List folders, each once. All are asked at once and waited for together: one after another costs a library of thousands several times as much. */
  async list(folders) {
    const { taken, put } = this.op ?? {};
    const left = [];
    for (const folder of new Set(folders)) {
      if (this.listed.has(folder)) continue;
      const known = this.seen?.listed.get(folder);
      if (known && this.origin(folder) === folder && folder !== path.dirname(taken) && !this.isAbovePut(folder)) this.listed.set(folder, known);
      else left.push(folder);
    }
    if (left.length === 0) return;
    const putIn = put && left.find((folder) => folder === path.dirname(put));
    await new Promise((resolve) => {
      let waited = left.length;
      const done = (folder, entries) => {
        // No folder, or one that cannot be read: nothing of it is read.
        const names = new Map();
        for (const entry of entries ?? []) names.set(entry.name, kindOf(entry));
        if (taken && path.dirname(taken) === folder) names.delete(path.basename(taken));
        // A move makes the folders on the way to its place.
        if (put && this.isAbovePut(folder) && path.dirname(put) !== folder) {
          const next = put.slice(folder.length).split(path.sep).filter(Boolean)[0];
          if (!names.has(next)) names.set(next, "folder");
        }
        this.listed.set(folder, names);
        waited -= 1;
        if (waited === 0) resolve();
      };
      for (const folder of left) {
        const origin = this.origin(folder);
        if (origin === null) {
          done(folder, null);
          continue;
        }
        this.asked += 1;
        fs.list(origin, (error, entries) => done(folder, error ? null : entries));
      }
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
      this.asked += 1;
      const to = await fs.readlink(this.origin(next)).catch(() => null);
      fs.goOn();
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
  const begun = performance.now();
  const base = await realPathOf(path.resolve(root));
  const folds = await foldsCaseAt(base, true);
  const disk = new Disk(folds, op, before?.disk);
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
    const linked = await withLinks(found);
    const inner = [];
    for (const level of found) {
      const { kind, place, real } = level;
      if (linked.has(level)) await linkedLevel(level);
      if (CONTAINERS.film.includes(INNER[kind]?.container) || kind === "shot") {
        const artifacts = has(real, CUT_RECORD[0]);
        const folder = artifacts && path.join(real, artifacts);
        level.record = folder !== undefined && disk.listed.has(folder) && has(folder, CUT_RECORD[1]) !== undefined;
      }
      const settings = ["film", "channel", "series"].includes(kind) ? has(real, SETTINGS) : undefined;
      if (settings !== undefined) say(level, "settings", path.join(place, SETTINGS), await disk.resolve(real, [settings]));
      const container = INNER[kind] && has(real, INNER[kind].container);
      if (container === undefined) continue;
      const at = await disk.resolve(real, [container]);
      if (at.kind === "folder") inner.push({ level, at, place: path.join(place, INNER[kind].container), kind: INNER[kind].kind });
    }
    await disk.list(inner.map(({ at }) => at.real));
    const next = [];
    for (const { level, at, place, kind } of inner) {
      const golden = level.kind === "series" ? has(level.real, "templates") !== undefined : level.golden;
      for (const [name, is] of disk.listed.get(at.real)) {
        if (!mayBeLevel(name) || is === "file") continue;
        const own = is === "link" ? await disk.resolve(at.real, [name]) : { real: path.join(at.real, name), kind: is, linked: false, hops: [] };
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
      if (there.has(parts[0])) say(level, record, path.join(place, ...parts), await disk.resolve(real, parts), more);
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
      for (const id of templates.kind === "folder" ? await disk.names(templates.real) : []) {
        await lookIn("reference", ["templates", id, "references"], (each) => guardedName(each).endsWith(".json"));
      }
    }

    // A render that a reference of the series names is the series' (file-place.mjs), wherever the episode keeps its output.
    if (kind === "episode" && golden && there.has("output")) {
      const output = await disk.resolve(real, ["output"]);
      for (const each of output.kind === "folder" ? await disk.names(output.real) : []) {
        const found = await disk.resolve(output.real, [each]);
        if (!(linked || output.linked || found.linked)) continue;
        if (await namedByReference(path.join(place, "output", each), folds)) {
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
    const film = (await disk.resolve(at.real, [FILM_MANIFEST])).kind !== null;
    projects.push(levelOf(film ? "film" : "channel", path.join(base, project), at, false, false));
  }
  await walk(projects);
  const library = { root: base, disk, op, levels, names, asked: () => disk.asked };
  // A move or a delete may take a link: what was seen before it is not kept.
  if (op) lately.delete(root);
  else if (performance.now() - begun > WORTH_KEEPING_MS) lately.set(root, { library, until: performance.now() + KEPT_MS });
  return library;
}

/** A look of a large library is kept a while, for a person's writes: a link is made by hand, and theirs are held from a mistake, not from themselves. */
const lately = new Map();
const WORTH_KEEPING_MS = 20;
const KEPT_MS = 10_000;

/** The library as it was seen in the last seconds, when it is large enough to be worth it; else as it is. Never for the agent. */
export async function guardedNamesLately(root) {
  const kept = lately.get(root);
  return kept && kept.until > performance.now() ? kept.library : guardedNames(root);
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
  // The file itself, the folder it is in when some of its files are guarded, and any folder on the way that is guarded whole.
  for (let at = real, depth = 0; ; at = path.dirname(at), depth += 1) {
    for (const name of library.byReal.get(disk.key(at)) ?? []) {
      if (name.holds ? depth === 1 && name.holds(path.basename(real)) : depth === 0 || name.folder) found.push(name);
    }
    if (path.dirname(at) === at) return found;
  }
}

/** The cut's record of a level, with no link on its way. */
const recordOf = (level) => {
  const real = path.join(level.real, ...CUT_RECORD);
  return { place: path.join(level.place, ...CUT_RECORD), record: "cut-record", level: level.place, real, linked: false, origin: real };
};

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
 */
export async function changedNames(before, after) {
  const { disk } = before;
  const { taken, put } = after.op;
  const same = (a, b) => (a === null || b === null ? a === b : disk.key(a) === disk.key(b));
  /** The level each folder was, before. */
  const was = new Map([...before.levels.values()].map((level) => [disk.key(level.real), level.place]));
  /** What a level that was not there is, when it is one that travelled: its place before. */
  const cameFrom = (level) => (before.levels.has(level.place) ? null : was.get(disk.key(level.origin ?? "")) ?? null);
  const changes = [];

  const stays = new Set([...after.levels.values()].map((level) => `${level.kind} ${disk.key(level.origin ?? "")}`));
  const heldBy = new Map();
  for (const name of before.names.values()) if (name.linked && name.origin !== null && !heldBy.has(name.level)) heldBy.set(name.level, name);
  for (const level of before.levels.values()) {
    const name = heldBy.get(level.place) ?? (level.record ? before.names.get(path.join(level.place, ...CUT_RECORD)) ?? recordOf(level) : undefined);
    if (name === undefined || stays.has(`${level.kind} ${disk.key(level.real)}`) || (put === null && disk.holds(taken, level.real))) continue;
    changes.push({ before: name, after: undefined, left: level.place });
  }
  for (const [place, name] of before.names) {
    // A level that goes whole, or travels, takes its own with it.
    if (!after.levels.has(name.level)) continue;
    if (!same(name.origin, await readBy(after, name.level, place))) changes.push({ before: name, after: after.names.get(place) });
    // Something put in a folder that is the engine's, or taken from it.
    else if (name.folder && name.origin !== null && [taken, put].some((at) => at && disk.holds(name.real, at) && disk.key(name.real) !== disk.key(at))) {
      changes.push({ before: name, after: after.names.get(place) });
    }
  }
  for (const [place, name] of after.names) {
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
