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
    if (link !== null) return realPathOf(path.resolve(path.dirname(target), link), depth + 1);
    const parent = path.dirname(target);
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

const swapCase = (name: string): string =>
  [...name].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join("");

/**
 * Whether the file system that holds `dir` folds case there: whether a name
 * and the same name in the other case are one entry. Asked of the disk, not
 * guessed from the platform (a Mac can have a volume that keeps case, Linux a
 * folder that folds it): an entry of the folder that has a letter is looked
 * up in the other case; failing one, the folder's own name; failing that, a
 * file made for it beside the others, named as a save's temporary file is so
 * the watcher does not say it, and removed. Null when nothing could tell.
 */
export async function probeCaseFolding(dir: string, look: CaseProbeFs = fs as unknown as CaseProbeFs): Promise<boolean | null> {
  const same = async (a: string, b: string): Promise<boolean> => {
    const [x, y] = await Promise.all([look.lstat(a), look.lstat(b).catch(() => null)]);
    return y !== null && x.ino === y.ino && x.dev === y.dev;
  };
  try {
    for (const name of await look.readdir(dir)) {
      const other = swapCase(name);
      if (other !== name) return await same(path.join(dir, name), path.join(dir, other));
    }
    const name = path.basename(dir);
    const other = swapCase(name);
    if (other !== name && path.dirname(dir) !== dir) return await same(dir, path.join(path.dirname(dir), other));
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

async function recordAtPath(level: RealLevel, target: string): Promise<EngineRecord | null> {
  for (const where of new Set([await entryPathOf(target), await realPathOf(target)])) {
    const names = namesIn(level, where);
    const record = names && engineRecordAt(names, level.folds);
    if (record) return record;
  }
  return null;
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
 * reached through a link or not; with `tree`, a file or folder under it (a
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
  const own = await recordAtPath(level, target);
  if (own) return { record: own, path: named };
  const to = options.to;
  if (to) {
    const record = await recordAtPath(level, to.target);
    if (record) return { record, path: to.named };
  }
  if (!options.tree) return null;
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
  }
  return null;
}
