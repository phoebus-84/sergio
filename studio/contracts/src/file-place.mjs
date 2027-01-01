// ---------------------------------------------------------------------------
// Where a path of a level really is
// ---------------------------------------------------------------------------
// A route of a level's files names a file by a path inside the level. The
// same file can be named by several: through a symbolic link, and, on a file
// system that folds case (macOS and Windows by default), in another case. What
// a route decides about a file it decides here, from where the path really
// leads, so that no spelling gets around it: whether it is one of the records
// only the engine writes (#264).
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { CONTAINERS, EPISODES_CONTAINER, FILM_MANIFEST, SELF, isLevelName, projectKind } from "./layout.mjs";
import { temporaryFor } from "./write-temporary.mjs";
import { CUT_PIECES_DIR, engineRecordAt, engineRecordIn, foldName, guardedName } from "./engine-records.mjs";
import { askForPerson } from "./doors.mjs";
import { JOURNAL_RELATIVE_PATH, isJournalFull } from "./journal.mjs";
import { namedBy, standing } from "./named-renders.mjs";
import { cacheWaysIn, changedNames, guardedAt, guardedNames, isInCacheWay, isPersons, keptThroughLinks, madeAt, refuseWhileUnknown } from "./guarded-names.mjs";

/**
 * A path with every symbolic link in it resolved, whether or not it is there
 * yet: the real path of its nearest folder that is, and the rest as written.
 * A link to nothing is followed to where it points.
 */
export async function realPathOf(target, depth = 0) {
  try {
    return await fs.realpath(target);
  } catch (error) {
    const code = error.code;
    if (code !== "ENOENT" || depth > 32) return target; // a loop, or a path through a file: the write answers it
    const link = await fs.readlink(target).catch(() => null);
    const parent = path.dirname(target);
    // A link's target is read from the real folder the link is in: its `..` climbs from there, not from the path's text (#280).
    if (link !== null) return realPathOf(path.resolve(await realPathOf(parent, depth + 1), link), depth + 1);
    if (parent === target) return target;
    return path.join(await realPathOf(parent, depth + 1), path.basename(target));
  }
}

/** A path's entry itself: its folders' links resolved, its last name as written (a link stays the link). */
export async function entryPathOf(target) {
  const parent = path.dirname(target);
  return parent === target ? target : path.join(await realPathOf(parent), path.basename(target));
}

// ── Case ────────────────────────────────────────────────────────────────────

/**
 * A name with its ASCII letters in the other case, the rest as it is: a
 * letter whose other case is not one letter (`ß`, `SS`) would make a name
 * the disk cannot be asked about.
 */
const swapCase = (name) =>
  name.replace(/[A-Za-z]/g, (c) => (c >= "a" ? c.toUpperCase() : c.toLowerCase()));
const hasLetter = (name) => /[A-Za-z]/.test(name);

/**
 * Whether the file system that holds `dir` folds case there: whether a name
 * and the same name in the other case are one entry. Asked of the disk, not
 * guessed from the platform (a Mac can have a volume that keeps case, Linux a
 * folder that folds it): an entry of the folder that has an ASCII letter is
 * looked up with its ASCII letters in the other case; failing one, the folder's own name; failing that, a
 * file made for it beside the others, named as a save's temporary file is so
 * the watcher does not say it, and removed. Null when nothing could tell. A
 * disk that did not answer a plan of freeing space, or a plan that was stopped,
 * says neither: it throws (disk.mjs).
 */
export async function probeCaseFolding(dir, look = fs) {
  const same = async (a, b) => {
    const [x, y] = await Promise.all([look.lstat(a), look.lstat(b).catch((error) => {
      if (error.code === "ENOENT") return null; // it is not there: nothing else says so
      throw error;
    })]);
    return y !== null && x.ino === y.ino && x.dev === y.dev;
  };
  try {
    const name = (await look.readdir(dir)).find(hasLetter);
    if (name !== undefined) return await same(path.join(dir, name), path.join(dir, swapCase(name)));
    const own = path.basename(dir);
    if (hasLetter(own) && path.dirname(dir) !== dir) return await same(dir, path.join(path.dirname(dir), swapCase(own)));
  } catch {
    fs.goOn();
    return null;
  }
  const made = temporaryFor(path.join(dir, "case-probe"));
  try {
    await look.writeFile(made, "", { flag: "wx" });
    return await same(made, path.join(dir, swapCase(path.basename(made))));
  } catch {
    fs.goOn();
    return null;
  } finally {
    await look.rm(made, { force: true }).catch(() => undefined);
  }
}

/** For the life of the process, and for every route: only what the disk answered is ever put here. */
const folding = new Map();

/** Whether the file system folds case in a level's folder, probed once per folder; `untold` for a folder that cannot tell. */
export async function foldsCaseAt(dir, untold = false) {
  const known = folding.get(dir);
  if (known !== undefined) return known;
  const answer = await probeCaseFolding(dir);
  fs.goOn();
  if (answer !== null) folding.set(dir, answer);
  return answer ?? untold;
}

/** A whole path as a file system compares it: case folded where it folds case. */
export const foldPath = (file, folds) => foldName(file, folds);

// ── The engine's records ────────────────────────────────────────────────────

/** A level's folder, where it really is, and whether its file system folds case. */
export async function realLevelOf(levelDir) {
  const dir = await realPathOf(path.resolve(levelDir));
  return { dir, folds: await foldsCaseAt(dir) };
}

/** The names of `file` below the level, compared as the file system does; null when it is not in the level. */
export function namesIn(level, file) {
  const base = foldPath(level.dir, level.folds);
  const at = foldPath(file, level.folds);
  if (at === base) return [];
  if (!at.startsWith(base + path.sep)) return null;
  return at.slice(base.length + 1).split(path.sep);
}

async function recordAtPath(level, target, entryOnly = false, real = undefined) {
  const places = entryOnly ? [await entryPathOf(target)] : [await entryPathOf(target), real ?? await realPathOf(target)];
  for (const where of new Set(places)) {
    const names = namesIn(level, where);
    const record = names && engineRecordAt(names, level.folds);
    if (record) return record;
    if (names && (await namedByReference(where, level.folds))) return "reference-source";
  }
  return null;
}

/**
 * Whether `file` is an episode's render, or its report, that a reference of
 * the series names and that is not withdrawn: its signed approval binds the
 * file's hash (contracts series-references.mjs), so the file is the
 * reference's, read and never changed here (#264). The reference's owner is
 * the series, four names above the file. A descriptor that cannot be read
 * names nothing.
 */
export async function namedByReference(file, folds) {
  const parts = file.split(path.sep);
  const n = parts.length;
  const fold = (name) => (folds ? guardedName(name) : name);
  if (n < 6 || fold(parts[n - 2]) !== "output" || fold(parts[n - 4]) !== fold(EPISODES_CONTAINER)) return false;
  const name = fold(parts[n - 1]);
  if (!name.endsWith(".mp4") && !name.endsWith(".report.json")) return false;
  return (await rendersNamed(path.dirname(path.dirname(file)), folds)).includes(name);
}

/** The names, in the output folder of the episode at `place`, of the renders and reports that a reference of its series names and that is not withdrawn: compared as `namedByReference` does, and there or not. */
export async function rendersNamed(place, folds) {
  const episode = path.basename(place);
  return (await rendersNamedIn(path.dirname(path.dirname(place)), folds)).get(folds ? guardedName(episode) : episode) ?? [];
}

/** The same of every episode of the series at `series`, by its name. */
export async function rendersNamedIn(series, folds) {
  const texts = [];
  const templates = path.join(series, "templates");
  for (const template of await fs.readdir(templates).catch(() => [])) {
    const dir = path.join(templates, template, "references");
    for (const entry of standing(await fs.readdir(dir).catch(() => []))) texts.push(await fs.readFile(path.join(dir, entry), "utf-8").catch(() => ""));
  }
  return namedBy(texts, folds);
}

/** What is no folder and no link at `names` below the folder at `dir`, or on the way there, by its names: compared as the widest of the disks does. Null when nothing is. */
async function fileBelow(dir, names) {
  const at = [];
  for (const name of names) {
    const entries = await fs.readdir(path.join(dir, ...at), { withFileTypes: true }).catch((error) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    });
    const all = entries.filter((entry) => guardedName(entry.name) === guardedName(name));
    const file = all.find((entry) => !entry.isDirectory() && !entry.isSymbolicLink());
    if (file) return [...at, file.name];
    const folder = all.find((entry) => entry.isDirectory());
    if (!folder) return null;
    at.push(folder.name);
  }
  return null;
}

/** The record a change would touch by a name of the library that a link is on the way to; null when none. */
async function recordThroughLinks({ root, names = {}, tree, folder = false, to, origin, persons = false, own, real: asked }, target, named) {
  const real = asked ?? await realPathOf(target);
  // A person's change waits for the projects it is of; the agent's for them all.
  const touches = origin === "human" ? [target, real, ...(to ? [to.target] : [])] : undefined;
  const library = await (names.library ??= guardedNames(root, null, null, { touches }));
  if (origin !== "human") refuseWhileUnknown(library);
  /** The unit that reads the record there, as the library names it. */
  const reader = (name) => path.relative(library.root, name.level).split(path.sep).join("/");
  if (persons) askForPerson(library, target, real, own);
  // A file where a render keeps its folders stops them: a person may have a use for the name, the agent has none.
  const file = tree ? (to?.file ? await entryPathOf(to.target) : null) : folder ? null : real;
  if (origin !== "human" && file !== null && isInCacheWay(library, file)) return { record: "render-cache", path: to?.named ?? named };
  // And a folder brings one there with it: asked for by those names, whatever else it holds.
  if (origin !== "human" && tree && to && !to.file) {
    for (const way of cacheWaysIn(library, await entryPathOf(to.target))) {
      const there = await fileBelow(target, way);
      if (there !== null) return { record: "render-cache", path: [to.named, ...there].join("/") };
    }
  }
  if (!tree) {
    // What makes a film of a channel takes its episodes from where they are read, with what they keep elsewhere.
    const mark = madeAt(library, real)?.mark;
    const hit = guardedAt(library, real).find(({ record }) => !isPersons(record)) ?? (mark === undefined ? undefined : keptThroughLinks(library, mark)[0]);
    return hit ? { record: hit.record, path: named, reader: reader(hit) } : null;
  }
  const after = await (names.after ??= guardedNames(root, { taken: await entryPathOf(target), put: to ? await entryPathOf(to.target) : null }, library, { touches }));
  const change = (await changedNames(library, after, { linkless: origin !== "human" })).find(({ before, after: now, left }) => !isPersons((before ?? now).record)
    // The link of a unit kept elsewhere is a person's to take away: nothing brings the unit back but their own hand.
    && !(left !== undefined && !to && origin === "human"));
  return change ? { record: (change.before ?? change.after).record, path: change.before ? named : to?.named ?? named, reader: reader(change.before ?? change.after) } : null;
}

/** The files and folders under `dir`, by their names below it; links are not followed. */
async function treeUnder(dir) {
  const found = [];
  const walk = async (at, names) => {
    let entries;
    try {
      entries = await fs.readdir(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const below = [...names, entry.name];
      found.push(below);
      if (entry.isDirectory()) await walk(path.join(at, entry.name), below);
    }
  };
  await walk(dir, []);
  return found;
}

/**
 * The record a change of `target` would touch, if any: `target` itself,
 * reached through a link or not (but a link itself, with `tree`, is judged by
 * its own place: a delete or a move takes the link); with `tree`, a file or folder under it (a
 * folder deleted or moved takes what it holds), but for one whose owner is
 * in the folder too (a unit deleted or renamed whole keeps its journal as it
 * was, with it); with `to`, the same at the place a move takes it, and every
 * file under it there. Null when none would.
 *
 * With `root`, the library's, also the records a person keeps elsewhere through
 * links, at whatever level (guarded-names.mjs). `names` holds the library's
 * guarded names between the calls of one step, which is judged by one look.
 * `real`, where the caller has found the target to be, and writes: that place
 * is what is judged. `mends`: a person takes away or moves what is there, who
 * may do it to what stands in a journal's place and is no file, and may move a
 * journal that takes no more lines (journal-aside.mjs).
 */
export async function recordTouched(levelDir, target, named, options = {}) {
  const hit = await recordIn(levelDir, target, named, options);
  if (hit?.record !== "media-copies" || !options.tree) return hit;
  // The pieces of a cut's renders are in the folder of the light copies: where they are there, they are what is said.
  const pieces = path.join(hit.path, path.basename(CUT_PIECES_DIR));
  const isThere = await fs.lstat(path.resolve(levelDir, pieces)).then((stat) => stat.isDirectory(), () => false);
  return isThere ? { ...hit, record: "render-cache", path: pieces.split(path.sep).join("/") } : hit;
}

const JOURNAL_DIR = path.dirname(JOURNAL_RELATIVE_PATH);

/**
 * Whether what is at the place of a journal is there and is none: a folder, a
 * pipe or a device, or a link to one, or to nothing. A link to a file is the
 * journal, as it is read: what was spent is in it.
 */
const isNoJournal = (target) => engineRecordAt([path.basename(path.dirname(target)), path.basename(target)], true) === "journal"
  ? fs.stat(target).then((stat) => !stat.isFile(), () => fs.lstat(target).then(() => true, () => false)) : false;

/** Whether what is at the place of a journal, links followed, is one that takes no more lines. */
export const isFullJournal = (target) => engineRecordAt([path.basename(path.dirname(target)), path.basename(target)], true) === "journal"
  ? fs.stat(target).then((stat) => stat.isFile() && isJournalFull(stat.size), () => false) : false;

/** Whether a path of the library is the `journal/` of a level, or is in it: by its name, by where it really is, and, unless only the entry is asked of (a link that is taken away is the link), by where it leads. */
async function isInLevelJournal(root, target, entryOnly) {
  const library = path.resolve(root);
  const real = await realPathOf(library);
  for (const [base, at] of [[library, path.resolve(target)], [real, await entryPathOf(target)], ...(entryOnly ? [] : [[real, await realPathOf(target)]])]) {
    const names = path.relative(base, at).split(path.sep);
    if (!names[0] || names[0] === ".." || names.length < 2) continue;
    const kind = await projectKindOf(base, names[0]);
    const folded = names.map(guardedName);
    if (levelsHolding(kind, names.map((name, i) => (i === 1 || i === 3 ? folded[i] : name)), false).some((depth) => folded[depth] === JOURNAL_DIR)) return true;
  }
  return false;
}

async function recordIn(levelDir, target, named, options) {
  // Where the disk cannot tell, case is folded: a spelling too many is refused, and none gets around a record.
  const dir = await realPathOf(path.resolve(levelDir));
  const level = { dir, folds: await foldsCaseAt(dir, true) };
  // A link deleted or moved is the link, never what it leads to: judged by
  // its own place, and nothing under it is taken.
  const isLink = options.tree ? await fs.lstat(target).then((stat) => stat.isSymbolicLink(), () => false) : false;
  const own = await recordAtPath(level, target, isLink, options.real);
  const mended = own === "journal" && options.mends === true && options.tree === true
    && (await isNoJournal(target) || (options.to !== undefined && await isFullJournal(target)));
  if (own && !mended) return { record: own, path: named };
  const to = options.to;
  if (to) {
    const record = await recordAtPath(level, to.target);
    if (record) return { record, path: to.named };
  }
  if (mended) return null;
  if (options.root !== undefined && options.origin !== "human" && options.own === undefined) {
    for (const [at, called] of [[target, named], ...(to ? [[to.target, to.named]] : [])]) if (await isInLevelJournal(options.root, at, options.tree === true)) return { record: "journal", path: called };
  }
  const linked = options.root === undefined ? null : await recordThroughLinks(options, target, named);
  if (linked) return linked;
  if (!options.tree || isLink) return null;
  const real = await realPathOf(target);
  const isFolder = await fs.lstat(real).then((stat) => stat.isDirectory(), () => false);
  if (!isFolder) return null;
  const from = namesIn(level, real);
  const into = to ? namesIn(level, await realPathOf(to.target)) : null;
  const tree = await treeUnder(real);
  for (const below of tree) {
    for (const base of [from, into]) {
      if (!base) continue;
      const found = engineRecordIn([...base, ...below], level.folds);
      // Its owner inside the folder: the record goes, or travels, with it whole. The record of a set does when it was one: made as another file, it is brought to a set by nobody (ADR-0138).
      if (found && (found.owner < base.length || (found.record === "place-set" && base === into && from && engineRecordAt([...from, ...below], level.folds) !== "place-set"))) return { record: found.record, path: [...base, ...below].join("/") };
    }
    // A render a reference names goes with nothing short of its series.
    const all = from && [...from, ...below];
    if (all && all.length - 4 < from.length && (await namedByReference(path.join(real, ...below), level.folds))) {
      return { record: "reference-source", path: all.join("/") };
    }
  }
  // What the agent keeps in a `journal/` that is no level's would be in one, were its folder made a level by this move.
  if (to && options.root !== undefined && options.origin !== "human" && options.own === undefined) {
    const isIn = (base, below) => isInLevelJournal(options.root, path.join(base, ...below), true);
    for (const below of tree) {
      if (!below.slice(0, -1).some((name) => guardedName(name) === JOURNAL_DIR) || engineRecordAt(below, true) !== null) continue;
      if (await isIn(to.target, below) && !(await isIn(target, below))) return { record: "journal", path: [to.named, ...below].join("/") };
    }
  }
  return null;
}

// ── One key per file (#251) ─────────────────────────────────────────────────

const posixOf = (parts) => parts.join("/");

/**
 * The folders of the levels that hold `real`, outermost first, as names
 * below the library's root: the channel's (or film's), its series' (or
 * scene's), its episode's (or shot's). By the layout (layout.mjs): a level is
 * a folder of the library, not a route.
 */
function levelsHolding(kind, names, folds) {
  const [project, container, series, episodes] = names;
  if (!project) return [];
  const [outer, inner] = CONTAINERS[kind];
  const depths = [1];
  if (names.length > 3 && series && container === foldName(outer, folds)) {
    depths.push(3);
    if (names.length > 5 && episodes === foldName(inner, folds)) depths.push(5);
  }
  return depths;
}

/** `projectKind` of layout.mjs, for a caller that can wait for the disk. */
export async function projectKindOf(root, project) {
  return fs.access(path.join(root, project, FILM_MANIFEST)).then(() => "film", () => "channel");
}

/** Whether a path of the library is in a unit's journal folder (`<unit>/journal/…`), or is that folder. */
export function inUnitJournal(root, absolute) {
  const names = path.relative(root, absolute).split(path.sep);
  if (!names[0] || names[0] === "..") return false;
  const kind = projectKind(root, names[0]);
  const film = kind === "film";
  const depth = levelsHolding(kind, names, false).at(-1);
  // A film's every level is a unit; a channel's and a series' own folder is none.
  return (film || depth === 5) && names[depth] === "journal";
}

/**
 * The channel or the series whose own file is at `key` below `levelDir`, a
 * folder of the library at `root`: its reference, its folder, and the file's
 * path in it. A file belongs to the deepest level that holds it, whichever
 * level's route or tool names it, as its earlier contents do (`placeAt`); an
 * episode's folder is an entry of its series, and a series' of its channel; one
 * set aside (`_…`) is no level, and its files are those of the level it is in.
 * Null for a file of an episode or a film, and for one in no channel.
 */
export async function ownerOf(root, levelDir, key) {
  const at = path.resolve(levelDir, key);
  let base = path.resolve(root);
  // A folder of work of no library stands for one of its own (unit-outputs.mjs `whereUnitIs`): none of its folders is a channel.
  if (base === path.resolve(levelDir)) return null;
  let below = path.relative(base, at).split(path.sep);
  if (below[0] === "..") {
    base = await realPathOf(base);
    below = path.relative(base, await entryPathOf(at)).split(path.sep);
  }
  const [channel, outer, series, inner, episode] = below;
  if (below.length < 2 || !isLevelName(channel) || (await projectKindOf(base, channel)) === "film") return null;
  const folds = await foldsCaseAt(path.join(base, channel));
  const isContainer = (name, container) => name !== undefined && foldName(name, folds) === foldName(container, folds);
  const own = (depth, ref) => ({ ref: { channel, series: SELF, episode: SELF, ...ref }, dir: path.join(base, ...below.slice(0, depth)), key: posixOf(below.slice(depth)) });
  if (below.length <= 3 || !isContainer(outer, CONTAINERS.channel[0]) || !isLevelName(series)) return own(1, {});
  if (below.length <= 5 || !isContainer(inner, CONTAINERS.channel[1]) || !isLevelName(episode)) return own(3, { series });
  return null;
}

/**
 * Where a path of a level really is, and its one key (#251); null when it
 * leads out of the level. Two spellings of one file, or a link to it, have
 * one lock and one store of earlier contents: the store of the level that
 * holds the file, whichever level's route names it.
 */
export async function placeIn(root, levelDir, target, options = {}) {
  return placeAt(root, levelDir, await realPathOf(target), options);
}

/** The same of a path that is not followed: `real` is where it is, a link itself included. */
export async function placeAt(root, levelDir, real, options = {}) {
  const found = await realLevelOf(levelDir);
  const level = options.folds === undefined ? found : { ...found, folds: options.folds };
  const inLevel = namesIn(level, real);
  if (inLevel === null) return null;
  const asOnDisk = real.startsWith(level.dir + path.sep) ? real.slice(level.dir.length + 1).split(path.sep) : inLevel;
  const key = posixOf(asOnDisk);
  const lock = foldPath(real, level.folds);

  const own = { levelDir: level.dir, key };
  const library = { dir: await realPathOf(path.resolve(root)), folds: level.folds };
  const inLibrary = namesIn(library, real);
  if (inLibrary === null || inLibrary.length === 0) {
    // A channel kept elsewhere, through a link: a file of its own, or of a series', has the one store its level has, as its lines are in that level's journal.
    const owner = await ownerOf(root, levelDir, key);
    const dir = owner && await realPathOf(owner.dir);
    const store = dir && dir !== level.dir && real.startsWith(dir + path.sep) ? [{ levelDir: dir, key: posixOf(path.relative(dir, real).split(path.sep)) }, own] : [own];
    return { real, key, lock, folds: level.folds, store };
  }
  const parts = real.startsWith(library.dir + path.sep) ? real.slice(library.dir.length + 1).split(path.sep) : inLibrary;
  const depths = levelsHolding(await projectKindOf(library.dir, inLibrary[0]), inLibrary, level.folds).filter((depth) => depth < parts.length).reverse();
  const store = depths.map((depth) => ({ levelDir: path.join(library.dir, ...parts.slice(0, depth)), key: posixOf(parts.slice(depth)) }));
  // A level the layout does not place where the file is (a level's folder
  // reached through a link from elsewhere): its own store first, as before.
  const levelDepth = namesIn(library, level.dir)?.length;
  // A folder of a channel's or a series' own (a channel's source): its files are the level's, kept in the level's one store, and what was kept in the folder's own before is read after it.
  if (levelDepth !== undefined && depths[0] !== undefined && depths[0] < levelDepth && (await ownerOf(library.dir, level.dir, key))) {
    return { real, key, lock, folds: level.folds, store: [...store, own] };
  }
  if (levelDepth === undefined || depths[0] === undefined || depths[0] < levelDepth) {
    return { real, key, lock, folds: level.folds, store: [own, ...store.filter((place) => place.levelDir !== level.dir)] };
  }
  return { real, key, lock, folds: level.folds, store };
}

/**
 * The one key of a path's entry itself, for a change that takes the entry
 * and not what it leads to (a move, a delete of a link): its folders' links
 * resolved, its own name as it is, case folded where the file system folds
 * it. The key of a file that is no link is its FilePlace.lock.
 */
export async function entryLockIn(levelDir, target) {
  const level = await realLevelOf(levelDir);
  return foldPath(await entryPathOf(target), level.folds);
}
