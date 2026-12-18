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

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { CONTAINERS, EPISODES_CONTAINER, projectKind } from "@studio/contracts/src/layout.mjs";
import { temporaryFor } from "../lib/write-temporary.js";
import { engineRecordAt, engineRecordIn, foldName, type EngineRecord } from "./engine-records.js";

/**
 * A path with every symbolic link in it resolved, whether or not it is there
 * yet: the real path of its nearest folder that is, and the rest as written.
 * A link to nothing is followed to where it points.
 */
export async function realPathOf(target: string, depth = 0): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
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
export async function entryPathOf(target: string): Promise<string> {
  const parent = path.dirname(target);
  return parent === target ? target : path.join(await realPathOf(parent), path.basename(target));
}

// ── Case ────────────────────────────────────────────────────────────────────

/** What the probe of a folder looks at: the file system, or a test's stand-in for one. */
export interface CaseProbeFs {
  readdir(dir: string): Promise<string[]>;
  lstat(file: string): Promise<{ ino: number; dev: number }>;
  writeFile(file: string, data: string, options: { flag: "wx" }): Promise<void>;
  rm(file: string, options: { force: true }): Promise<void>;
}

/**
 * A name with its ASCII letters in the other case, the rest as it is: a
 * letter whose other case is not one letter (`ß`, `SS`) would make a name
 * the disk cannot be asked about.
 */
const swapCase = (name: string): string =>
  name.replace(/[A-Za-z]/g, (c) => (c >= "a" ? c.toUpperCase() : c.toLowerCase()));
const hasLetter = (name: string): boolean => /[A-Za-z]/.test(name);

/**
 * Whether the file system that holds `dir` folds case there: whether a name
 * and the same name in the other case are one entry. Asked of the disk, not
 * guessed from the platform (a Mac can have a volume that keeps case, Linux a
 * folder that folds it): an entry of the folder that has an ASCII letter is
 * looked up with its ASCII letters in the other case; failing one, the folder's own name; failing that, a
 * file made for it beside the others, named as a save's temporary file is so
 * the watcher does not say it, and removed. Null when nothing could tell.
 */
export async function probeCaseFolding(dir: string, look: CaseProbeFs = fs as unknown as CaseProbeFs): Promise<boolean | null> {
  const same = async (a: string, b: string): Promise<boolean> => {
    const [x, y] = await Promise.all([look.lstat(a), look.lstat(b).catch(() => null)]);
    return y !== null && x.ino === y.ino && x.dev === y.dev;
  };
  try {
    const name = (await look.readdir(dir)).find(hasLetter);
    if (name !== undefined) return await same(path.join(dir, name), path.join(dir, swapCase(name)));
    const own = path.basename(dir);
    if (hasLetter(own) && path.dirname(dir) !== dir) return await same(dir, path.join(path.dirname(dir), swapCase(own)));
  } catch {
    return null;
  }
  const made = temporaryFor(path.join(dir, "case-probe"));
  try {
    await look.writeFile(made, "", { flag: "wx" });
    return await same(made, path.join(dir, swapCase(path.basename(made))));
  } catch {
    return null;
  } finally {
    await look.rm(made, { force: true }).catch(() => undefined);
  }
}

const folding = new Map<string, boolean>();

/** Whether the file system folds case in a level's folder, probed once per folder (a folder that cannot tell: no). */
export async function foldsCaseAt(dir: string): Promise<boolean> {
  const known = folding.get(dir);
  if (known !== undefined) return known;
  const answer = await probeCaseFolding(dir);
  if (answer !== null) folding.set(dir, answer);
  return answer ?? false;
}

/** A whole path as a file system compares it: case folded where it folds case. */
export const foldPath = (file: string, folds: boolean): string => foldName(file, folds);

// ── The engine's records ────────────────────────────────────────────────────

/** A level's folder as the routes decide about it: where it really is, and whether its file system folds case. */
export interface RealLevel {
  dir: string;
  folds: boolean;
}

/** A level's folder, where it really is, and whether its file system folds case. */
export async function realLevelOf(levelDir: string): Promise<RealLevel> {
  const dir = await realPathOf(path.resolve(levelDir));
  return { dir, folds: await foldsCaseAt(dir) };
}

/** The names of `file` below the level, compared as the file system does; null when it is not in the level. */
export function namesIn(level: RealLevel, file: string): string[] | null {
  const base = foldPath(level.dir, level.folds);
  const at = foldPath(file, level.folds);
  if (at === base) return [];
  if (!at.startsWith(base + path.sep)) return null;
  return at.slice(base.length + 1).split(path.sep);
}

/** A record a change would touch: which, and its path in the level as the request names it (or as it is, for one inside a folder). */
export interface RecordHit {
  record: EngineRecord;
  path: string;
}

async function recordAtPath(level: RealLevel, target: string, entryOnly = false): Promise<EngineRecord | null> {
  const places = entryOnly ? [await entryPathOf(target)] : [await entryPathOf(target), await realPathOf(target)];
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
export async function namedByReference(file: string, folds: boolean): Promise<boolean> {
  const parts = file.split(path.sep);
  const n = parts.length;
  const fold = (name: string) => foldName(name, folds);
  if (n < 6 || fold(parts[n - 2]!) !== "output" || fold(parts[n - 4]!) !== fold(EPISODES_CONTAINER)) return false;
  const name = fold(parts[n - 1]!);
  if (!name.endsWith(".mp4") && !name.endsWith(".report.json")) return false;
  const episode = fold(parts[n - 3]!);
  const relative = fold(`output/${parts[n - 1]}`);
  const templates = path.join(parts.slice(0, n - 4).join(path.sep), "templates");
  for (const template of await fs.readdir(templates).catch(() => [] as string[])) {
    const dir = path.join(templates, template, "references");
    const entries = await fs.readdir(dir).catch(() => [] as string[]);
    for (const entry of entries) {
      if (!entry.endsWith(".json") || entry.endsWith(".withdrawal.json")) continue;
      if (entries.includes(entry.replace(/\.json$/, ".withdrawal.json"))) continue;
      let reference: { episodeRef?: { episode?: unknown }; render?: { path?: unknown }; report?: { path?: unknown } };
      try {
        reference = JSON.parse(await fs.readFile(path.join(dir, entry), "utf-8"));
      } catch {
        continue;
      }
      if (typeof reference?.episodeRef?.episode !== "string" || fold(reference.episodeRef.episode) !== episode) continue;
      if ([reference.render?.path, reference.report?.path].some((named) => typeof named === "string" && fold(named) === relative)) return true;
    }
  }
  return false;
}

/** The files and folders under `dir`, by their names below it; links are not followed. */
async function treeUnder(dir: string): Promise<string[][]> {
  const found: string[][] = [];
  const walk = async (at: string, names: string[]): Promise<void> => {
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
 */
export async function recordTouched(
  levelDir: string,
  target: string,
  named: string,
  options: { tree?: boolean; to?: { target: string; named: string } } = {},
): Promise<RecordHit | null> {
  const level = await realLevelOf(levelDir);
  // A link deleted or moved is the link, never what it leads to: judged by
  // its own place, and nothing under it is taken.
  const isLink = options.tree ? await fs.lstat(target).then((stat) => stat.isSymbolicLink(), () => false) : false;
  const own = await recordAtPath(level, target, isLink);
  if (own) return { record: own, path: named };
  const to = options.to;
  if (to) {
    const record = await recordAtPath(level, to.target);
    if (record) return { record, path: to.named };
  }
  if (!options.tree || isLink) return null;
  const real = await realPathOf(target);
  const isFolder = await fs.lstat(real).then((stat) => stat.isDirectory(), () => false);
  if (!isFolder) return null;
  const from = namesIn(level, real);
  const into = to ? namesIn(level, await realPathOf(to.target)) : null;
  for (const below of await treeUnder(real)) {
    for (const base of [from, into]) {
      if (!base) continue;
      const found = engineRecordIn([...base, ...below], level.folds);
      // Its owner inside the folder: the record goes, or travels, with it whole.
      if (found && found.owner < base.length) return { record: found.record, path: [...base, ...below].join("/") };
    }
    // A render a reference names goes with nothing short of its series.
    const all = from && [...from, ...below];
    if (all && all.length - 4 < from.length && (await namedByReference(path.join(real, ...below), level.folds))) {
      return { record: "reference-source", path: all.join("/") };
    }
  }
  return null;
}

// ── One key per file (#251) ─────────────────────────────────────────────────

/** Where earlier contents of a file are kept: a level's folder, and the file's path in it. */
export interface StorePlace {
  levelDir: string;
  key: string;
}

/** A file as every route that changes it names it. */
export interface FilePlace {
  /** Where the path really leads: every link in it resolved. */
  real: string;
  /** Its path in the level, forward-slashed, as it is on disk: what the journal and the answers say. */
  key: string;
  /** The one key of the file, for its lock: the real path, case folded where the file system folds it. */
  lock: string;
  /**
   * Where its earlier contents are, newest place first: the store of the
   * level that holds the file, where new ones are kept, then the stores of
   * the levels around it, where a write through their routes kept them
   * before (read, never written again).
   */
  store: StorePlace[];
}

const posixOf = (parts: readonly string[]): string => parts.join("/");

/**
 * The folders of the levels that hold `real`, outermost first, as names
 * below the library's root: the channel's (or film's), its series' (or
 * scene's), its episode's (or shot's). By the layout (layout.mjs): a level is
 * a folder of the library, not a route.
 */
function levelsHolding(root: string, names: readonly string[], folds: boolean): number[] {
  const [project, container, series, episodes] = names;
  if (!project) return [];
  let kind: "film" | "channel" = "channel";
  try {
    kind = projectKind(root, project) as "film" | "channel";
  } catch { /* a project that cannot be read is a channel, as the layout says */ }
  const [outer, inner] = CONTAINERS[kind] as readonly [string, string];
  const depths = [1];
  if (names.length > 3 && series && container === foldName(outer, folds)) {
    depths.push(3);
    if (names.length > 5 && episodes === foldName(inner, folds)) depths.push(5);
  }
  return depths;
}

/**
 * Where a path of a level really is, and its one key (#251); null when it
 * leads out of the level. Two spellings of one file, or a link to it, have
 * one lock and one store of earlier contents: the store of the level that
 * holds the file, whichever level's route names it.
 */
export async function placeIn(root: string, levelDir: string, target: string, options: { folds?: boolean } = {}): Promise<FilePlace | null> {
  const found = await realLevelOf(levelDir);
  const level = options.folds === undefined ? found : { ...found, folds: options.folds };
  const real = await realPathOf(target);
  const inLevel = namesIn(level, real);
  if (inLevel === null) return null;
  const asOnDisk = real.startsWith(level.dir + path.sep) ? real.slice(level.dir.length + 1).split(path.sep) : inLevel;
  const key = posixOf(asOnDisk);
  const lock = foldPath(real, level.folds);

  const own: StorePlace = { levelDir: level.dir, key };
  const library = { dir: await realPathOf(path.resolve(root)), folds: level.folds };
  const inLibrary = namesIn(library, real);
  if (inLibrary === null || inLibrary.length === 0) return { real, key, lock, store: [own] };
  const parts = real.startsWith(library.dir + path.sep) ? real.slice(library.dir.length + 1).split(path.sep) : inLibrary;
  const depths = levelsHolding(library.dir, inLibrary, level.folds).filter((depth) => depth < parts.length).reverse();
  const store = depths.map((depth) => ({ levelDir: path.join(library.dir, ...parts.slice(0, depth)), key: posixOf(parts.slice(depth)) }));
  // A level the layout does not place where the file is (a level's folder
  // reached through a link from elsewhere): its own store first, as before.
  const levelDepth = namesIn(library, level.dir)?.length;
  if (levelDepth === undefined || depths[0] === undefined || depths[0] < levelDepth) {
    return { real, key, lock, store: [own, ...store.filter((place) => place.levelDir !== level.dir)] };
  }
  return { real, key, lock, store };
}

/**
 * The one key of a path's entry itself, for a change that takes the entry
 * and not what it leads to (a move, a delete of a link): its folders' links
 * resolved, its own name as it is, case folded where the file system folds
 * it. The key of a file that is no link is its FilePlace.lock.
 */
export async function entryLockIn(levelDir: string, target: string): Promise<string> {
  const level = await realLevelOf(levelDir);
  return foldPath(await entryPathOf(target), level.folds);
}
