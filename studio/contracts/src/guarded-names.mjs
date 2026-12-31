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
import { CONTAINERS, FILM_MANIFEST, LOCATIONS_DIR, PLACE_MANIFEST, isLevelName } from "./layout.mjs";
import { CAST_MANIFEST, CHARACTERS_DIR, CHARACTER_MANIFEST } from "./character.mjs";
import { PAIRINGS_DIR, PEOPLE_DIR, PRICE_FILES, RECORD_FILES, RECORD_FOLDERS, REFERENCES_DIR, REFERENCE_SUFFIX, RENDER_CACHES, RENDER_DIR, RENTAL_FILES, RENTAL_FOLDERS, REVIEWS_DIR, guardedName, isCastName, isPeoplePlace, isPlaceName, isThreadName, isThreadPlace } from "./engine-records.mjs";
import { FilesBusyError } from "./file-locks.mjs";
import { foldsCaseAt, realPathOf, rendersNamedIn } from "./file-place.mjs";
import { Lost, Silent, askOf, isSilent, threads } from "./look-threads.mjs";

/** Where a unit keeps the record its cut is held to: a film's, and a series' episode (film cut-record.ts, ADR-0116). */
const CUT_RECORD = ["artifacts", "cut-record.json"];
const SETTINGS = "settings.yaml";
const MOST_LINKS = 40;

/** What an entry is, by the letter the thread that looks says it by (look-thread.mjs). */
const KINDS = { l: "link", d: "folder", f: "file" };
const letterOf = (entry) => (entry.isSymbolicLink() ? "l" : entry.isDirectory() ? "d" : "f");
/** What a folder holds, a kind by each name, from what the thread says of it. */
const namesOf = (said) => new Map(said ? said.split("/").map((one) => [one.slice(1), KINDS[one[0]]]) : []);
/** Whether a level is a unit that is in another: an episode, a scene, a shot. */
const isUnit = ({ kind }) => kind === "episode" || kind === "scene" || kind === "shot";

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

/** The questions of a part of a look, to the thread that asks the disk (look-threads.mjs); with `memory`, kept there for the next look. */
const askThread = (lane, memory) => ({
  lists: (folders) => askOf(lane, { what: "lists", memory, of: folders }),
  kind: (file) => askOf(lane, { what: "kind", memory, of: file }),
  link: (file) => askOf(lane, { what: "link", memory, of: file }),
  renders: async (series, folds) => JSON.parse(await askOf(lane, { what: "renders", memory, of: series, folds })),
});

/**
 * The same through the gate of a plan of freeing space (disk.mjs), which waits
 * for a disk in its own way: nothing is kept. All folders are waited for
 * together: one after another costs a library of thousands several times as much.
 */
const askGate = {
  lists: async (folders) => {
    const said = await new Promise((resolve) => {
      const all = new Array(folders.length).fill(null);
      let waited = folders.length;
      folders.forEach((folder, i) => fs.list(folder, (error, entries) => {
        if (!error) all[i] = entries.map((entry) => letterOf(entry) + entry.name).join("/");
        if ((waited -= 1) === 0) resolve(all);
      }));
    });
    fs.goOn();
    return said;
  },
  kind: async (file) => {
    const kind = await fs.lstat(file).then(letterOf, () => null);
    fs.goOn();
    return kind;
  },
  link: async (file) => {
    const to = await fs.readlink(file).catch(() => null);
    fs.goOn();
    return to;
  },
  renders: async (series, folds) => [...await rendersNamedIn(series, folds)],
};

/**
 * The disk as it is, or as it would be once the entry at `taken` is gone and,
 * for a move, is at `put`. A path given to it goes through no link.
 */
class Disk {
  constructor(folds, op, { ask, seen, known }) {
    this.ask = ask;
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
    /** The renders that the references of a series name, of each of its episodes. */
    this.named = new Map();
    /** What the last look read, and what of it is not so any more: `{ disk, lists, kinds, links, renders }`. */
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
    const known = this.known?.kinds.has(file) ? this.known.kinds.get(file) : this.known?.disk.kinds.get(file);
    if (known !== undefined) return known;
    const origin = this.origin(file);
    // What the change does not touch is as the look before it has just seen it.
    const seen = origin === file && !this.isAbovePut(file) ? this.seen?.kinds.get(file) : undefined;
    if (seen !== undefined) return seen;
    let kind = null;
    if (origin !== null) {
      this.asked += 1;
      // One that cannot be asked about is none: nothing under it can be read either.
      kind = KINDS[await this.ask.kind(origin)] ?? null;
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
      let to = this.known?.links.has(file) ? this.known.links.get(file) : this.known?.disk.links.get(file);
      if (to === undefined) to = this.seen?.links.get(this.origin(file));
      if (to === undefined) {
        this.asked += 1;
        to = await this.ask.link(this.origin(file));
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
      if (this.known && (this.known.lists.has(folder) || this.known.disk.listed.has(folder))) {
        this.listed.set(folder, this.known.lists.get(folder) ?? this.known.disk.listed.get(folder));
        continue;
      }
      const known = this.seen?.listed.get(folder);
      if (known && this.origin(folder) === folder && (!taken || folder !== path.dirname(taken)) && !this.isAbovePut(folder)) this.listed.set(folder, known);
      else left.push(folder);
    }
    if (left.length === 0) return;
    const putIn = put && left.find((folder) => folder === path.dirname(put));
    const there = left.map((folder) => this.origin(folder));
    const asked = there.filter((folder) => folder !== null);
    this.asked += asked.length;
    const said = asked.length > 0 ? await this.ask.lists(asked) : [];
    let n = 0;
    for (const [i, folder] of left.entries()) {
      if (letGo.due()) await letGo();
      // No folder, or one that cannot be read: nothing of it is read.
      const names = namesOf(there[i] === null ? null : said[n++]);
      if (taken && path.dirname(taken) === folder) names.delete(path.basename(taken));
      // A move makes the folders on the way to its place.
      if (put && this.isAbovePut(folder) && path.dirname(put) !== folder) {
        const next = put.slice(folder.length).split(path.sep).filter(Boolean)[0];
        if (!names.has(next)) names.set(next, "folder");
      }
      this.listed.set(folder, names);
    }
    if (putIn) this.listed.get(putIn).set(path.basename(put), await this.lstat(put));
  }

  /** The renders that the references of the series at `place` name, by each episode. */
  async rendersOf(place) {
    if (!this.named.has(place)) {
      const known = this.known?.renders.has(place) ? this.known.renders.get(place) : this.known?.disk.named.get(place);
      this.named.set(place, known ?? new Map(await this.ask.renders(place, this.folds)));
    }
    return this.named.get(place);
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
      const is = await this.kind(next);
      // Nothing is below what is not there: no more is asked.
      if (is === null && !left.includes("..")) return { real: path.join(next, ...left), kind: null, linked: hops.length > 0, hops };
      if (is !== "link") {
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
 *
 * It is taken in parts, a project each, and one whose disk does not answer is
 * `unknown`: what was last seen of it stands in, if anything was. With
 * `touches`, the places a person's change is of, so does one that these are not in
 * and that takes long: a slow disk holds nobody who changes nothing there. The
 * agent's change is judged by the whole, and waits for it.
 */
export async function guardedNames(root, op = null, before = null, { touches: places } = {}) {
  const base = await realPathOf(path.resolve(root));
  const own = path.resolve(root);
  // As the library's real folder has them; and where they really are, as they are given.
  const touches = places?.flatMap((place) => (place === own || place.startsWith(own + path.sep) ? [place, path.join(base, path.relative(own, place))] : [place]));
  // What goes through the gate (disk.mjs) is asked there, and nothing of it is kept.
  if (!op && !before && !fs.gated()) return lookedAgain(root, touches);
  return lookAfter(base, await foldsCaseAt(base, true), op, before, touches);
}

/** What of a library one part of a look says: the library's own folder (`project` is null), or a project in it. */
async function walked(base, project, disk) {
  const { folds } = disk;
  /** Levels by their place: what each is, and the folder it was before the change. */
  const levels = new Map();
  /** Guarded names by their place. */
  const names = new Map();
  const projects = [];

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

  /** The folders in one that is listed, no link among them. */
  const foldersIn = (folder) => (folder === null ? [] : [...disk.listed.get(folder)].filter(([, kind]) => kind === "folder").map(([name]) => path.join(folder, name)));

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
    const linked = new Set(some.filter((level) => level.linked || [...disk.listed.get(level.real)].some(([name, kind]) => kind === "link" && (HEADS.has(named(name)) || (isUnit(level) && named(name) === SETTINGS)))));
    const rest = some.filter((level) => !linked.has(level));
    const reals = rest.map(({ real }) => real);
    const note = (folders) => folders.forEach((folder, i) => folder !== null && anyLink(folder) && linked.add(rest[i]));
    for (const name of LISTED) {
      if (letGo.late()) await letGo();
      const of = rest.map((level, i) => ((name === "output" && !level.golden) || (name === "templates" && level.kind !== "series") ? null : reals[i]));
      const folders = await listIn(of, name);
      note(folders);
      for (const below of DEEPER[name] ?? []) note(await listIn(folders, below));
      if (name !== "templates") continue;
      const each = folders.flatMap((folder, i) => (folder === null ? [] : [...disk.listed.get(folder)].filter(([, kind]) => kind === "folder").map(([id]) => ({ i, at: path.join(folder, id) }))));
      await disk.list(each.map(({ at }) => at));
      const references = await listIn(each.map(({ at }) => at), REFERENCES_DIR);
      each.forEach(({ i, at }, j) => (anyLink(at) || (references[j] !== null && anyLink(references[j]))) && linked.add(rest[i]));
    }
    // A place and a character are each a folder of one of their level's: a link may be at that one, at their own, or at their record.
    const each = [];
    for (const [name, kinds] of [[LOCATIONS_DIR, PLACING], [CHARACTERS_DIR, OWNING]]) {
      const holding = await listIn(rest.map((level, i) => (kinds.has(level.kind) ? reals[i] : null)), name);
      note(holding);
      each.push(...holding.flatMap((folder, i) => foldersIn(folder).map((at) => ({ i, at }))));
    }
    await disk.list(each.map(({ at }) => at));
    for (const { i, at } of each) if (anyLink(at)) linked.add(rest[i]);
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
      if (hasCut(kind)) {
        const artifacts = has(real, CUT_RECORD[0]);
        const folder = artifacts && path.join(real, artifacts);
        level.record = folder !== undefined && disk.listed.has(folder) && has(folder, CUT_RECORD[1]) !== undefined;
      }
      const settings = ["film", "channel", "series"].includes(kind) ? has(real, SETTINGS) ?? (level.linked ? SETTINGS : undefined) : undefined;
      if (settings !== undefined) say(level, "settings", path.join(place, SETTINGS), await disk.resolve(real, [settings]));
      const container = INNER[kind] && (has(real, INNER[kind].container) ?? (level.linked ? INNER[kind].container : undefined));
      if (container === undefined) continue;
      const at = await disk.resolve(real, [container]);
      if (level.linked || at.linked) {
        // The renders that a reference names of an episode, also of one that is not there.
        const renders = kind === "series" && (has(real, "templates") !== undefined || level.linked) ? await disk.rendersOf(place) : new Map();
        patterns.push({
          place: path.join(place, INNER[kind].container), real: at.real, level: place,
          at: (parts) => {
            const [inner, ...below] = parts.map(named);
            if (below.length === 2 && below[0] === "output" && renders.get(inner)?.includes(below[1])) return "reference-source";
            return ofNewLevel(INNER[kind].kind, [inner, ...below]);
          },
        });
      }
      if (at.kind === null) lost.push(at.real);
      if (at.kind === "folder") inner.push({ level, at, place: path.join(place, INNER[kind].container), kind: INNER[kind].kind });
    }
    await disk.list(inner.map(({ at }) => at.real));
    const next = [];
    for (const { level, at, place, kind } of inner) {
      if (letGo.late()) await letGo();
      const golden = level.kind === "series" ? has(level.real, "templates") !== undefined : level.golden;
      for (const [name, is] of disk.listed.get(at.real)) {
        if (!isLevelName(name) || is === "file") continue;
        const own = is === "link" ? await disk.resolve(at.real, [name]) : { real: path.join(at.real, name), kind: is, linked: false, hops: [] };
        if (own.kind === null) lost.push(own.real);
        if (own.kind === "folder") next.push(levelOf(kind, path.join(place, name), { ...own, above: [...level.hops, ...at.hops] }, level.linked || at.linked, golden));
      }
    }
    await walk(next);
  };
  const levelOf = (kind, place, at, through, golden) => ({ disk, record: false, hops: [...(at.hops ?? []), ...(at.above ?? [])], kind, place, real: at.real, origin: disk.origin(at.real), linked: through || at.linked, golden });

  /** Every guarded name of a level that a link is on the way to something of. */
  const linkedLevel = async (level) => {
    const { kind, place, real, linked, golden } = level;
    const there = new Set([...disk.listed.get(real).keys()].map(named));
    const look = async (record, parts, more) => {
      // In a level kept elsewhere, also one that is not there: where it would be made is no place of a level by its own path.
      if (there.has(parts[0]) || linked) say(level, record, path.join(place, ...parts), await disk.resolve(real, parts), more);
    };
    /** The files of a folder that `is` says are guarded: those there, and, by the folder, one that would be made there. */
    const lookIn = async (record, parts, is, { made = false } = {}) => {
      // With `made`, in a level kept elsewhere also a folder that is not there: where it would be made is no place of a level by its own path.
      if (!there.has(parts[0]) && !(made && linked)) return;
      const folder = await disk.resolve(real, parts);
      say(level, record, path.join(place, ...parts), folder, { holds: is });
      if (folder.kind !== "folder") return;
      for (const each of await disk.names(folder.real)) {
        if (!is(each)) continue;
        const found = await disk.resolve(folder.real, [each]);
        say(level, record, path.join(place, ...parts, each), { ...found, linked: folder.linked || found.linked, hops: [...folder.hops, ...found.hops] });
      }
    };
    if (hasCut(kind)) await look("cut-record", CUT_RECORD);
    if (CASTING.has(kind)) await look("cast", [CAST_MANIFEST]);
    if (PLACING.has(kind) && (there.has(LOCATIONS_DIR) || linked)) {
      const places = await disk.resolve(real, [LOCATIONS_DIR]);
      if (linked || places.linked) {
        patterns.push({
          place: path.join(place, LOCATIONS_DIR), real: places.real, level: place,
          at: (parts) => (parts.length === 2 && named(parts[1]) === PLACE_MANIFEST ? "location" : null),
        });
      }
      for (const id of places.kind === "folder" ? await disk.names(places.real) : []) if (disk.said(places.real, id) !== "file") await look("location", [LOCATIONS_DIR, id, PLACE_MANIFEST]);
    }
    if (OWNING.has(kind) && (there.has(CHARACTERS_DIR) || linked)) {
      const characters = await disk.resolve(real, [CHARACTERS_DIR]);
      if (linked || characters.linked) {
        patterns.push({ place: path.join(place, CHARACTERS_DIR), real: characters.real, level: place, at: (parts) => (parts.length === 2 && named(parts[1]) === CHARACTER_MANIFEST ? "character" : null) });
      }
      for (const id of characters.kind === "folder" ? await disk.names(characters.real) : []) if (disk.said(characters.real, id) !== "file") await look("character", [CHARACTERS_DIR, id, CHARACTER_MANIFEST]);
    }
    // A unit's own say one thing that is a person's, its budget (ADR-0115); those of what it is in are looked at above.
    if (isUnit(level)) await look("settings", [SETTINGS]);
    for (const [record, parts] of RECORDS) await look(record, parts);
    // A folder that several of these are in is listed first, when there is one: what it has of each is then told by that, and only a link is asked more of.
    for (const parts of [["journal"], [".cache"], [".cut"], ...CACHES]) {
      const folder = there.has(parts[0]) ? await disk.resolve(real, parts) : null;
      if (folder?.kind === "folder") await disk.list([folder.real]);
    }
    for (const [record, parts] of FOLDERS) await look(record, parts, { folder: true });
    await lookIn("reference-picture", [REFERENCES_DIR], (each) => guardedName(each).endsWith(REFERENCE_SUFFIX));
    if (kind === "channel" || kind === "film") await look("people", [PEOPLE_DIR], { folder: true });
    if (hasCut(kind)) await lookIn("review-thread", [REVIEWS_DIR], isThreadName, { made: true });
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
    if (kind === "episode" && golden && (there.has("output") || linked)) {
      const output = await disk.resolve(real, ["output"]);
      const renders = (await disk.rendersOf(path.dirname(path.dirname(place)))).get(named(path.basename(place))) ?? [];
      // Also one that is not there: what is made by its name is read as the reference's.
      for (const each of renders) {
        const found = await disk.resolve(output.real, [each]);
        if (linked || output.linked || found.linked) {
          say({ linked, hops: level.hops, place: path.dirname(path.dirname(place)) }, "reference-source", path.join(place, "output", each), { ...found, linked: output.linked || found.linked, hops: [...output.hops, ...found.hops] });
        }
      }
    }
  };

  if (project === null) {
    // The library itself keeps the pairings its approvals have proven (model-pairings.mjs).
    const itself = levelOf("library", base, { real: base, linked: false }, false, false);
    levels.set(base, itself);
    const there = await disk.names(base);
    if (there.some((name) => named(name) === PAIRINGS_DIR)) {
      say(itself, "pairings", path.join(base, PAIRINGS_DIR), await disk.resolve(base, [PAIRINGS_DIR]), { folder: true });
    }
    // And in its `.render` what a person says is paid, and what the engine records of rented machines (ADR-0115): by a link, as elsewhere.
    const render = there.find((name) => named(name) === RENDER_DIR);
    if (render !== undefined) {
      const at = await disk.resolve(base, [render]);
      const kept = at.kind === "folder" ? await disk.names(at.real) : [];
      const links = new Set(kept.filter((name) => disk.said(at.real, name) === "link").map(named));
      for (const [record, names, more] of [["prices", PRICE_FILES], ["settings", [SETTINGS]], ["rentals", RENTAL_FILES], ["rentals", RENTAL_FOLDERS, { folder: true }]]) {
        for (const name of names) {
          if (!at.linked && !links.has(name)) continue;
          const found = await disk.resolve(at.real, [name]);
          say(itself, record, path.join(base, RENDER_DIR, name), { ...found, linked: true, hops: [...at.hops, ...found.hops] }, more);
        }
      }
    }
    projects.push(...there.filter((name) => isLevelName(name) && disk.said(base, name) !== "file").map((name) => ({ name, linked: disk.said(base, name) === "link" })));
    return { disk, levels, names, patterns, lost, marks, projects };
  }
  const at = await disk.resolve(base, [project]);
  if (at.kind === "folder") {
    const mark = await disk.resolve(at.real, [FILM_MANIFEST]);
    const film = mark.kind !== null;
    if (!film) marks.push({ level: path.join(base, project), at: [path.join(at.real, FILM_MANIFEST), mark.real] });
    await walk([levelOf(film ? "film" : "channel", path.join(base, project), at, false, false)]);
  }
  return { disk, levels, names, patterns, lost, marks };
}

/** What was last seen of a project that does not answer, after the change of `disk`: a file it keeps elsewhere is not there once that, or a link on the way to it, is taken; and is what is put there. */
function standingIn(part, disk) {
  const { taken, put } = disk.op;
  const names = new Map([...part.names].map(([place, name]) => {
    const gone = [name.real, ...name.hops].some((at) => disk.holds(taken, at));
    return [place, gone ? { ...name, origin: null } : put && disk.holds(put, name.real) ? { ...name, origin: disk.origin(name.real) } : name];
  }));
  return { ...part, names };
}

/** A look, of its parts: the library's own, and each project's by its name; `unknown`, the names of those that did not answer. */
function together(root, folds, op, own, parts, unknown) {
  const all = [own, ...parts.values()];
  const merged = (of) => new Map(all.flatMap((part) => [...part[of]]));
  return {
    root, folds, op, own, parts, unknown, disk: own.disk,
    levels: merged("levels"), names: merged("names"),
    patterns: all.flatMap((part) => part.patterns), lost: all.flatMap((part) => part.lost), marks: all.flatMap((part) => part.marks),
    asked: () => all.reduce((sum, part) => sum + part.disk.asked, 0),
  };
}

/**
 * A look at the library at `base`. Each part is asked by `partOf(project, linked)`,
 * which answers `{ part, silent }`: what is there, or, of one that does not
 * answer, what was last seen (or undefined). `touches`, for a person's change:
 * what places it is of. The projects these are in are waited for; the others for a short time, and what was
 * last seen of one that takes longer stands in: it is `unknown` too. One whose
 * last look took longer (`slow`) is not waited for at all: it would be in vain.
 */
async function lookOf(base, folds, op, { partOf, standIn, touches }) {
  const { part: own, silent } = await partOf(null, false);
  if (silent) throw new NotAnsweringYet(["The library"], []);
  const parts = new Map();
  const unknown = [];
  let clock;
  const soon = new Promise((resolve) => { if (touches) clock = setTimeout(resolve, threads.othersMs); });
  const ofProject = async ({ name, linked }) => {
    const known = standIn(name, own);
    const asked = known.now ? { part: known.part, silent: true } : partOf(name, linked);
    const isWaitedFor = !touches || known.now || touches.some((place) => own.disk.holds(path.join(base, name), place) || (known.real !== undefined && own.disk.holds(known.real, place)));
    // One not waited for goes on being asked, for the next look; whatever it ends in is that one's to tell.
    if (!isWaitedFor) asked.catch(() => undefined);
    const said = await (isWaitedFor ? asked : known.slow && known.part ? undefined : Promise.race([asked, soon]));
    const { part, silent: isUnknown } = said ?? { part: standIn(name, own).part, silent: true };
    if (isUnknown) unknown.push(name);
    if (part) parts.set(name, part);
  };
  try {
    // After a change little is asked, and most is told by what is known: one part after another, so that together they hold the process no longer than one does. Else side by side: several may be on a disk that does not answer.
    if (op) for (const one of own.projects) await ofProject(one);
    else await Promise.all(own.projects.map(ofProject));
  } finally {
    clearTimeout(clock);
  }
  unknown.sort();
  return { own, parts, unknown };
}

/** The look after a change, or without one kept (a plan of freeing space): every part asked for it alone, spared what `before` has seen. */
async function lookAfter(base, folds, op, before, touches) {
  const askedBy = async (project, linked) => {
    const at = project === null ? base : path.join(base, project);
    const seen = (project === null ? before?.own : before?.parts.get(project))?.disk;
    if (fs.gated()) return { part: await walked(base, project, new Disk(folds, op, { ask: askGate, seen })) };
    const lane = { key: at, leads: await leadsOf(at, linked) };
    if (await isSilent(lane.key, () => lane.leads)) return { silent: true };
    try {
      return { part: await walked(base, project, new Disk(folds, op, { ask: askThread(lane), seen })) };
    } catch (error) {
      if (!(error instanceof Silent)) throw error;
      const part = before?.parts.get(project);
      return { silent: true, part: part && standingIn(part, new Disk(folds, op, { ask: askThread(lane) })) };
    }
  };
  const standIn = (project, own) => {
    const part = before?.parts.get(project);
    // One that was not known before a change is not asked after it: the change is not judged by it.
    return { now: before?.unknown.includes(project) ?? false, part: part && op ? standingIn(part, own.disk) : part, real: part?.levels.get(path.join(base, project))?.real };
  };
  const { own, parts, unknown } = await lookOf(base, folds, op, { partOf: askedBy, standIn, touches });
  return together(base, folds, op, own, parts, unknown);
}

/** Where the link of a project leads, as it is written; nothing for one that is none. */
const leadsOf = async (at, linked) => (linked ? await fs.readlink(at).catch(() => "") : "");

/** A project of the library, or the library itself, is on a disk that does not answer: nothing is changed until it is known what it keeps, and where. */
export class NotAnsweringYet extends FilesBusyError {
  constructor(names, projects) {
    const several = names.length > 1;
    super(`${names.join(", ")} ${several ? "do" : "does"} not answer: the disk ${several ? "they are" : "it is"} on is asleep, busy or no longer connected. What ${several ? "they keep" : "it keeps"} elsewhere in the library is not known until ${several ? "they do" : "it does"}, so the agent changes nothing meanwhile. Nothing was changed. Wake or connect that disk, or take the ${several ? "projects' links" : "project's link"} out of the library, and try again`);
    this.name = "NotAnsweringYet";
    this.why = this.message;
    this.projects = projects;
  }
}

/** Refuse the agent a change while a project of the library does not answer: throws NotAnsweringYet. A person's goes on, by what was last seen of it. */
export function refuseWhileUnknown(look) {
  if (look.unknown.length > 0) throw new NotAnsweringYet(look.unknown, look.unknown);
}

// ── A look, and the next ────────────────────────────────────────────────────
// A look reads thousands of folders, and between two of them few change. The
// last one is kept, and each look has the disk asked again for all that one was
// made of (look-thread.mjs): every folder it listed, by its times, and again by its
// list when these may hide a change; every entry it asked for by itself, every link and every
// reference, by what is there now. A part that is all as it was stays as it is; another
// is walked again, over what was just asked. So nothing is taken for as
// it was because it was so lately, whoever changed it: this process, another, a hand.

/** Libraries of which what was last seen is kept. */
const MOST_KEPT = 4;

/** What was last seen of each library, by the path it is asked by: `{ base, folds, parts, turns, slow, look }`, its parts by their projects (null, the library's own); `slow`, those whose last look took longer than a person waits for one. */
const libraries = new Map();
let memories = 0;

function keptOf(root, base, folds) {
  let kept = libraries.get(root);
  if (!kept || kept.base !== base || kept.folds !== folds) kept = { base, folds, parts: new Map(), turns: new Map(), slow: new Set(), look: null };
  libraries.delete(root);
  libraries.set(root, kept);
  if (libraries.size > MOST_KEPT) libraries.delete(libraries.keys().next().value);
  return kept;
}

/** Ask one part of a library again, begun after it is asked for: once at a time, and those who ask while it is asked share the next. */
function partNow(kept, project, linked) {
  const turn = kept.turns.get(project) ?? { now: null, next: null };
  kept.turns.set(project, turn);
  const begin = () => {
    const asked = askedPart(kept, project, linked).finally(() => {
      if (turn.now === asked && !turn.next) kept.turns.delete(project);
    });
    turn.now = asked;
    return asked;
  };
  if (!turn.now) return begin();
  return (turn.next ??= turn.now.catch(() => undefined).then(() => {
    turn.next = null;
    return begin();
  }));
}

async function askedPart(kept, project, linked) {
  const { base, folds, parts, slow } = kept;
  const at = project === null ? base : path.join(base, project);
  const lane = { key: at, leads: await leadsOf(at, linked) };
  if (await isSilent(lane.key, () => lane.leads)) return { silent: true, part: parts.get(project) };
  let isLong = false;
  const clock = setTimeout(() => { isLong = true; slow.add(project); }, threads.othersMs);
  try {
    const part = await partAgain(base, project, folds, lane, parts.get(project));
    parts.set(project, part);
    if (!isLong) slow.delete(project);
    return { part };
  } catch (error) {
    if (!(error instanceof Silent)) throw error;
    return { silent: true, part: parts.get(project) };
  } finally {
    clearTimeout(clock);
  }
}

/** Those of the projects `kept` that are no more among `projects`; each is read once, for a library has many. */
export function goneFrom(projects, kept) {
  const there = new Set(projects.map(({ name }) => name));
  return [...kept].filter((project) => project !== null && !there.has(project));
}

async function lookedAgain(root, touches) {
  const base = await realPathOf(path.resolve(root));
  const folds = await foldsCaseAt(base, true);
  const kept = keptOf(root, base, folds);
  const { own, parts, unknown } = await lookOf(base, folds, null, {
    touches,
    partOf: (project, linked) => partNow(kept, project, linked),
    standIn: (project) => ({ slow: kept.slow.has(project), part: kept.parts.get(project), real: kept.parts.get(project)?.levels.get(path.join(base, project))?.real }),
  });
  for (const project of goneFrom(own.projects, kept.parts.keys())) for (const of of [kept.parts, kept.slow]) of.delete(project);
  const { look } = kept;
  const same = look && own === look.own && parts.size === look.parts.size && [...parts].every(([name, part]) => look.parts.get(name) === part) && unknown.join("/") === look.unknown.join("/");
  return same ? look : (kept.look = together(base, folds, null, own, parts, unknown));
}

/** How often a part is asked anew when the thread that kept it is lost: to other disks, one after another, or since none can be begun. */
const MOST_TRIES = 20;

/** How much more than a part needs may be kept of what it once read, before it is read anew. */
const MOST_LEFT_OVER = 2_000;

/** A part of a look, from what the thread kept of the same part of the last one, `was`: that one when nothing of it changed. */
async function partAgain(base, project, folds, asker, was) {
  for (let tries = 0; ; tries += 1) {
    try {
      const lane = was?.disk.lane ? Object.assign(was.disk.lane, { leads: asker.leads }) : asker;
      let memory = was?.disk.memory;
      let known;
      if (memory !== undefined && was.disk.leftOver < MOST_LEFT_OVER + was.disk.listed.size) {
        const { changed, lost } = await askOf(lane, { what: "again", memory });
        if (lost) throw new Lost("nothing is kept of it");
        if (changed === null) return was;
        known = {
          disk: was.disk, kinds: new Map(changed.kinds.map(([file, is]) => [file, KINDS[is] ?? null])), links: new Map(changed.links),
          lists: new Map(changed.lists.map(([folder, said]) => [folder, namesOf(said)])), renders: new Map(changed.renders.map(([series, said]) => [series, new Map(JSON.parse(said))])),
        };
        // Whoever holds that look goes on by what it was told; what it asks from now on is not kept.
        was.disk.memory = undefined;
        was.disk.ask = askThread(lane);
      } else {
        if (memory !== undefined) void askOf(lane, { what: "forget", memory }).catch(() => undefined);
        memory = memories += 1;
      }
      const disk = new Disk(folds, null, { ask: askThread(lane, memory), known });
      const part = await walked(base, project, disk);
      // Dropped, so that no look holds the one before it.
      disk.known = undefined;
      return Object.assign(part, { disk: Object.assign(disk, { lane, memory, leftOver: known ? Math.max(0, was.disk.leftOver + was.disk.listed.size - disk.listed.size) : 0 }) });
    } catch (error) {
      if (was) was.disk.memory = undefined;
      if (!(error instanceof Lost) || tries >= MOST_TRIES) throw error;
      for (const lane of [asker, was?.disk.lane]) if (lane) lane.host = undefined;
    }
  }
}

const RECORDS = Object.entries(RECORD_FILES).map(([record, place]) => [record, place.split(/[\\/]/)]);
const FOLDERS = RECORD_FOLDERS.map(([record, place]) => [record, place.split(/[\\/]/)]);
/** The entries of a level that are guarded, or hold what is; and those of them to look into for a link. */
const LISTED = ["journal", "artifacts", ".cache", ".cut", "reviews", REFERENCES_DIR, "templates", "output"];
/** Where what is drawn for an episode is kept (the composer's render cache), by its names. */
const CACHES = Object.values(RENDER_CACHES).map((place) => place.split("/"));
/** Whether the name at `place`, `name`, is of what an episode's renders keep, and no piece of a cut: the render of a cut looks for a link itself, each time (ADR-0116). */
const isOfRenders = (place, name) => {
  const parts = path.relative(name.level, place).split(path.sep);
  return name.record === "render-cache" && CACHES.some((cache) => cache.every((each, i) => parts[i] === each));
};
/** The folders in those that hold what is guarded too: a link there is looked for as well. */
const DEEPER = { artifacts: ["layout-sheet"], ".cache": CACHES.map(([, name]) => name) };
const HEADS = new Set([PEOPLE_DIR, CAST_MANIFEST, LOCATIONS_DIR, CHARACTERS_DIR, ...LISTED, ...FOLDERS.map(([, parts]) => parts[0])]);
/** The levels whose places have a record (ADR-0133): a channel, and its series. */
const PLACING = new Set(["channel", "series"]);
/** The levels that cast: a series, a film, and its scenes. */
const CASTING = new Set(["series", "film", "scene"]);
/** The levels that have characters. */
const OWNING = new Set(["channel", ...CASTING]);
const INNER = {
  channel: { kind: "series", container: CONTAINERS.channel[0] },
  series: { kind: "episode", container: CONTAINERS.channel[1] },
  film: { kind: "scene", container: CONTAINERS.film[0] },
  scene: { kind: "shot", container: CONTAINERS.film[1] },
};

/** Whether a level of a kind is a unit, which may have a cut and review threads: each of a film's, and an episode. */
const hasCut = (kind) => kind === "film" || kind === "scene" || kind === "shot" || kind === "episode";

/**
 * What a file would be, by its names below the folder that levels of `kind` are
 * in, of a level that need not be there: it is made with its first file. The
 * engine's records are known by their own names wherever they are.
 */
function ofNewLevel(kind, [level, ...parts]) {
  if (level === undefined || !isLevelName(level)) return null;
  if (parts.length === 1 && parts[0] === SETTINGS) return "settings";
  if (parts.length === 1 && parts[0] === CAST_MANIFEST && CASTING.has(kind)) return "cast";
  if (parts.length === 3 && parts[0] === LOCATIONS_DIR && parts[2] === PLACE_MANIFEST && PLACING.has(kind)) return "location";
  if (parts.length === 3 && parts[0] === CHARACTERS_DIR && parts[2] === CHARACTER_MANIFEST && OWNING.has(kind)) return "character";
  if (INNER[kind] && parts.length > 2 && parts[0] === INNER[kind].container) return ofNewLevel(INNER[kind].kind, parts.slice(1));
  if (kind !== "series" && parts.length === 2 && parts[0] === REVIEWS_DIR && isThreadName(parts[1])) return "review-thread";
  return hasCut(kind) && parts.length === 2 && parts[0] === CUT_RECORD[0] && parts[1] === CUT_RECORD[1] ? "cut-record" : null;
}

/** What of the guarded names is not the engine's: held to the agent alone, and a person's to change, or for `cast`, `location` and `character` the tool's that says it writes it. */
const A_PERSONS = new Set(["settings", "cut-record", "reference-picture", "prices", "review-thread", "people", "cast", "location", "character"]);
export const isPersons = (record) => A_PERSONS.has(record);

/** Whether a level's settings are read from the file at `real`, by whatever name: a move is judged by what they say. */
export const isSettings = (library, real) => [...library.names.values()].some((name) => name.record === "settings" && library.disk.key(name.real) === library.disk.key(real));

/** The guarded names, kept through a link, that a file written at the real place `real` would be read by. A path through a person's record makes a folder of it: that is one too. */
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
      const through = isPersons(name.record);
      if (name.holds ? (through ? depth > 0 : depth === 1) && name.holds(path.relative(at, real).split(path.sep)[0]) : depth === 0 || name.folder || through) found.push(name);
    }
    for (const { place, level, at: is } of depth === 0 ? [] : library.patternsAt.get(disk.key(at)) ?? []) {
      const parts = path.relative(at, real).split(path.sep);
      let record = is(parts);
      for (let much = parts.length - 1; !record && much > 0; much -= 1) {
        const above = is(parts.slice(0, much));
        if (above && isPersons(above)) record = above;
      }
      if (record) found.push({ record, place: path.join(place, ...parts), level, real, linked: true, origin: null, hops: [] });
    }
    if (path.dirname(at) === at) return found;
  }
}

const REFERENCE_NAMES = new Set([SETTINGS, CUT_RECORD.at(-1), FILM_MANIFEST, CAST_MANIFEST, PLACE_MANIFEST, CHARACTER_MANIFEST]);

/** A path with each of its names as the widest of the disks takes it. */
const wide = (file) => file.split(path.sep).map(guardedName).join(path.sep);

/** The marks of a library so taken, once for a look: a unit is asked for by each file it is made with. */
const wideMarks = new WeakMap();
function marksOf(library) {
  if (!wideMarks.has(library)) wideMarks.set(library, library.marks.map(({ level, at }) => ({ level, at: at.map(wide) })));
  return wideMarks.get(library);
}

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
  const made = wide(real);
  for (const { level, at } of marksOf(library)) if (at.some((mark) => made === mark || made.startsWith(mark + path.sep))) return { mark: level };
  const isThread = isThreadName(path.basename(real)) && guardedName(path.basename(path.dirname(real))) === REVIEWS_DIR;
  if ((isThread || REFERENCE_NAMES.has(guardedName(path.basename(real)))) && library.lost.some((folder) => disk.holds(folder, real))) return { lost: true };
  return null;
}

/** The names of the engine's records that a channel's levels read through a link: what no one may take from where they are read. */
export const keptThroughLinks = (library, project) =>
  [...library.names.values()].filter((name) => name.linked && name.origin !== null && !isPersons(name.record) && name.level.startsWith(project + path.sep));

/** Names of a file that counts wherever it is written; a film's manifest does by the project it is made in (`madeAt`). */
const COUNTED_NAMES = new Set([SETTINGS, CUT_RECORD.at(-1), CAST_MANIFEST, PLACE_MANIFEST, CHARACTER_MANIFEST]);

/** Whether a file at `real` would be where what is kept of a unit's renders has its folders, `.cache` or one in it: they are not rendered while it is there. */
export function isInCacheWay(library, real) {
  const names = real.split(path.sep).map(guardedName);
  const at = (parts) => parts.every((part, i) => names[names.length - parts.length + i] === part);
  if (CACHES.some((parts) => at(parts) || at(parts.slice(0, 1)))) return true;
  const { disk } = library;
  return [...library.names].some(([place, name]) => isOfRenders(place, name) && name.linked && disk.key(path.dirname(name.real)) === disk.key(real));
}

/**
 * The places below a folder at `real` where a file would be in that way
 * (`isInCacheWay`): of a folder that is `.cache`, those of the caches; and
 * those a cache's link leads to that are in it. What a folder brings there is
 * told by asking it for these names alone, however much it holds.
 */
export function cacheWaysIn(library, real) {
  const { disk } = library;
  const [top] = CACHES[0];
  const ways = guardedName(path.basename(real)) === top ? CACHES.map(([, name]) => [name]) : [];
  for (const [place, name] of library.names) {
    const way = path.dirname(name.real);
    if (isOfRenders(place, name) && name.linked && disk.key(way) !== disk.key(real) && disk.holds(real, way)) ways.push(path.relative(real, way).split(path.sep));
  }
  return ways;
}

/** Whether what is made at `place` is nothing to anything guarded in the library as `library` has it: no guarded name, no settings, and nothing that makes a level or a person's file of what is not one. `{ quiet: place }` is a settings file made with its unit, which sets nothing: it counts only where a link has it read. */
export const isUntouchedBy = (library, place) => {
  const at = place.quiet ?? place;
  return guardedAt(library, at).length === 0 && madeAt(library, at) === null && (at !== place || !COUNTED_NAMES.has(guardedName(path.basename(at)))) && !isReferencePicture(at) && !isThreadPlace(path.relative(library.root, at).split(path.sep), true) && !isPeoplePlace(path.relative(library.root, at).split(path.sep));
};

const isReferencePicture = (place) => guardedName(path.basename(place)).endsWith(REFERENCE_SUFFIX);

/** The cut's record of a level, with no link on its way. */
const recordOf = (level) => {
  const real = path.join(level.real, ...CUT_RECORD);
  return { place: path.join(level.place, ...CUT_RECORD), record: "cut-record", level: level.place, real, linked: false, origin: real };
};

/** The first guarded thing a level has, by a link or not: what it is; null for none. */
async function heldIn(library, level) {
  const disk = besideLooks(level);
  for (const name of library.names.values()) if (name.level === level.place && name.origin !== null && name.record !== "settings") return name.record;
  if (level.record) return "cut-record";
  for (const [record, parts] of [...RECORDS, ...FOLDERS]) if ((await disk.resolve(level.real, parts)).kind !== null) return record;
  const list = async (parts) => {
    const at = await disk.resolve(level.real, parts);
    return at.kind === "folder" ? disk.names(at.real) : [];
  };
  if ((await list([REFERENCES_DIR])).some((name) => guardedName(name).endsWith(REFERENCE_SUFFIX))) return "reference-picture";
  if ((isUnit(level) || level.kind === "film") && (await list([REVIEWS_DIR])).some(isThreadName)) return "review-thread";
  if (CASTING.has(level.kind) && (await list([])).some(isCastName)) return "cast";
  if (PLACING.has(level.kind)) {
    for (const id of await list([LOCATIONS_DIR])) if ((await list([LOCATIONS_DIR, id])).some(isPlaceName)) return "location";
  }
  if (OWNING.has(level.kind)) {
    for (const id of await list([CHARACTERS_DIR])) if ((await list([CHARACTERS_DIR, id])).some((name) => guardedName(name) === CHARACTER_MANIFEST)) return "character";
  }
  if ((level.kind === "channel" || level.kind === "film") && (await disk.resolve(level.real, [PEOPLE_DIR])).kind !== null) return "people";
  if (level.kind === "series") {
    for (const id of await list(["templates"])) {
      if ((await list(["templates", id, "references"])).some((name) => guardedName(name).endsWith(".json"))) return "reference";
    }
  }
  return null;
}

/**
 * The disk of a level, to ask it more than its look did: by questions of its
 * own, which wait behind no look that began since, and are kept by none.
 */
const besideLooks = ({ disk }) => (disk.memory === undefined ? disk : new Disk(disk.folds, null, { ask: askThread({ key: disk.lane.key, leads: disk.lane.leads }), seen: disk }));

/** What is read by the name at `place`, of the level at `level`, in a library: the file on the disk as it is, or null. */
async function readBy(library, level, place) {
  const name = library.names.get(place);
  if (name) return name.origin;
  const at = library.levels.get(level);
  if (!at) return null;
  const found = await besideLooks(at).resolve(at.real, path.relative(level, place).split(path.sep));
  return found.kind === null ? null : at.disk.origin(found.real);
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
export async function changedNames(before, after, { strict = false, linkless = false } = {}) {
  const { disk } = before;
  const { taken, put } = after.op;
  const same = (a, b) => (a === null || b === null ? a === b : disk.key(a) === disk.key(b));
  /** Whether a link of a unit's own, on the way to what is kept of its renders, was there before, in that unit and where it was. */
  const wasThere = (name, level) => {
    const [then, old] = [before.names.get(name.place), before.levels.get(name.level)];
    const own = (one, of) => one.hops.slice(of.hops.length).map(disk.key).join("\n");
    return Boolean(then && old) && disk.key(old.real) === disk.key(level.real) && own(then, old) === own(name, level);
  };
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
  // What a level is known by: the engine's first, which is no one's to change, and else a person's, which a person may.
  const heldBy = new Map();
  for (const name of before.names.values()) {
    if (!name.linked || name.origin === null) continue;
    const first = heldBy.get(name.level);
    if (first === undefined || (isPersons(first.record) && !isPersons(name.record))) heldBy.set(name.level, name);
  }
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
    // A link put on the way to what is kept of a render, whatever it leads to: the composer would write there, past the doors. Those of a unit that is put there, or is a link itself, are its own.
    // With `linkless`, nor does a unit come to have one, wherever it comes from and by however many moves.
    const its = isOfRenders(place, name) && put !== null ? after.levels.get(name.level) : undefined;
    if (its && ((name.hops.some((hop) => disk.holds(put, hop)) && ![name.level, its.real].some((unit) => disk.holds(put, unit)))
      || (linkless && name.hops.length > its.hops.length && !wasThere(name, its)))) {
      changes.push({ before: undefined, after: name });
      continue;
    }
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
