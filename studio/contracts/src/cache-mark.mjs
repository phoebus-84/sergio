// ---------------------------------------------------------------------------
// Whose the records of an episode's renders are (ADR-0117)
// ---------------------------------------------------------------------------
// What is kept of an episode's renders, and the records its sections are told
// by, are believed because only the engine writes them (engine-records.mjs).
// An engine from before they were guarded did not keep others out, and nothing
// in them says when they were written. So the first render in a unit's folder
// by one that does takes all of it away, and leaves a mark in the unit's
// `.locks/`, which every version has kept for the engine. What there is no mark
// for is read by nothing: no section is told by its record, and nothing kept is
// used. What is lost is the time one render takes.
//
// The mark says which guard it was left by: a later one that must not believe
// what an earlier one kept asks for a higher number, and the same is done once
// more. It is of the unit's folder, and goes where that goes.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { engineFolder, EngineFolderRefused, makeEngineFolder } from "./engine-folder.mjs";
import { LOCKS_DIR, RENDER_CACHE_KINDS, RENDER_CACHES, SECTION_RECORDS_DIR } from "./engine-records.mjs";
import { withLibraryLocks } from "./file-locks.mjs";
import { temporaryFor } from "./write-temporary.mjs";

/** The mark, by its place in the unit. */
export const CACHE_MARK_PATH = `${LOCKS_DIR}/render-cache.json`;
/** The guard these folders have now. */
export const CACHE_GUARD = 1;
const KIND = "RenderCacheMark";
const API_VERSION = "studio.video/v1alpha1";
/** What a mark is no larger than. */
const MOST_BYTES = 4096;

/** All that is believed for who writes it, by its place in the unit. */
export const MARKED_FOLDERS = Object.freeze([...Object.values(RENDER_CACHES).flatMap((cache) => RENDER_CACHE_KINDS.map((kind) => `${cache}/${kind}`)), SECTION_RECORDS_DIR]);

/** How much is taken away at one time: held, the unit cannot be moved, and who waits for it waits less than a lock's lease. What is over is for the next time. */
const MOST = Object.freeze({ files: 100_000, ms: 20_000 });

/** What is kept in the unit's folder could not all be taken away: it is not marked, and nothing of it is used. */
export class CacheNotEmptied extends Error {
  constructor(why) {
    super(`What was kept of the episode's renders by an earlier version has to be taken away first, and could not be, or not all of it: ${why}. Nothing was drawn; ask again`);
    this.name = "CacheNotEmptied";
    this.code = "RENDER_CACHE";
  }
}

/** A folder the mark is in, or speaks for, is a link or a file, at `place` in the unit: refused as every folder of the engine's is (engine-folder.mjs), by its place and by where it is mended. */
function notAFolder(place) {
  const error = new EngineFolderRefused(place);
  error.message = `${place} is not a folder of its own: it is a link, or a file, where the engine keeps ${place === LOCKS_DIR ? "its locks" : "what is drawn, or what it was drawn from"}. Nothing was drawn. Take it away on the disk, and ask again`;
  return error;
}

/** The folder at `place` in the unit, null when it is not there. Throws where it, or a name on the way to it, is there and is no folder. */
async function folderAt(unit, place) {
  const names = place.split("/");
  for (let i = 1; i <= names.length; i += 1) {
    const stat = await fs.lstat(path.join(unit, ...names.slice(0, i))).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat === null) return null;
    if (!stat.isDirectory()) throw notAFolder(names.slice(0, i).join("/"));
  }
  return path.join(unit, ...names);
}

/** Throw for the first of the mark's own folder and those it speaks for that is a link or a file. What is behind a link is not looked at, and put back it would be believed by a mark left meanwhile. */
async function requireFolders(unit) {
  for (const place of [LOCKS_DIR, ...MARKED_FOLDERS]) await folderAt(unit, place);
}

/** Whether what is kept in the folder of the unit at `dir` was kept under this guard. Only read; whatever is no mark that can be read, a link and a folder at its name included, is none. */
export async function isCacheMarked(dir) {
  try {
    const locks = await engineFolder(dir, LOCKS_DIR);
    if (locks === null) return false;
    const file = path.join(locks, path.basename(CACHE_MARK_PATH));
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > MOST_BYTES) return false;
    const mark = JSON.parse(await fs.readFile(file, "utf-8"));
    return mark?.apiVersion === API_VERSION && mark.kind === KIND && Number.isSafeInteger(mark.guard) && mark.guard >= CACHE_GUARD;
  } catch {
    return false;
  }
}

/** Take away what is in the folder at `at`, by its names and through no link, counting it with `one`. */
async function empty(at, one) {
  for (const entry of await fs.readdir(at, { withFileTypes: true })) {
    one();
    const child = path.join(at, entry.name);
    if (entry.isDirectory()) {
      await empty(child, one);
      await fs.rmdir(child);
    } else await fs.rm(child, { force: true });
  }
}

/** Throw EngineFolderRefused where `markCache` would for a link or a file, and take nothing away: for who says what a render would cost. */
export async function requireMarkable(dir) {
  if (!(await isCacheMarked(dir))) await requireFolders(await fs.realpath(dir));
}

/**
 * Have the unit at `dir`, of the library at `root`, marked: what is there
 * already is taken away first, once, whoever asks at the same time, in this
 * process or another. Asked before anything kept there is used or added to.
 * Throws CacheNotEmptied where it cannot be, and the mark is not left; what is
 * gone by then was to go. Where one of these folders, or a name on the way to
 * one, is a link or a file, throws EngineFolderRefused: nothing is taken away,
 * and no mark is left while it is there.
 *
 * `most` is a test's to give.
 */
export async function markCache(root, dir, most = MOST) {
  if (await isCacheMarked(dir)) return;
  const real = await fs.realpath(dir);
  await withLibraryLocks(root, [path.join(real, ...CACHE_MARK_PATH.split("/"))], async (held) => {
    if (await isCacheMarked(real)) return; // another did it meanwhile
    const from = performance.now();
    let gone = 0;
    const one = () => {
      if (gone >= most.files || performance.now() - from >= most.ms) throw new CacheNotEmptied("there is more than is taken away at one time");
      gone += 1;
    };
    try {
      await requireFolders(real);
      const locks = await makeEngineFolder(real, LOCKS_DIR);
      for (const place of MARKED_FOLDERS) {
        const at = await folderAt(real, place); // looked at again: one that became a link meanwhile is not passed over
        if (at !== null) await empty(at, one);
      }
      const mark = path.join(locks, path.basename(CACHE_MARK_PATH));
      const there = await fs.lstat(mark).catch(() => null);
      if (there?.isDirectory()) {
        await empty(mark, one);
        await fs.rmdir(mark);
      }
      const temporary = temporaryFor(mark);
      try {
        await fs.writeFile(temporary, `${JSON.stringify({ apiVersion: API_VERSION, kind: KIND, guard: CACHE_GUARD, markedAt: new Date().toISOString() }, null, 2)}\n`, { flag: "wx" });
        await requireFolders(real); // and once more, for one that became a link once it was emptied
        await held.check();
        await fs.rename(temporary, mark);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => undefined);
      }
    } catch (error) {
      if (error instanceof CacheNotEmptied || error instanceof EngineFolderRefused) throw error;
      await held.check();
      throw new CacheNotEmptied(error.message.replaceAll(`${real}${path.sep}`, ""));
    }
  });
}
