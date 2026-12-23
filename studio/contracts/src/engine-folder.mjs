// ---------------------------------------------------------------------------
// A folder of a level the engine makes for itself (ADR-0088)
// ---------------------------------------------------------------------------
// `.making/`, `.revisions/`, `.cut/`, `.cache/recovered/`, `.cache/previews/`,
// and a channel's or a film's `.cache/media-index/` (ADR-0087):
// the engine makes them, writes in them and removes what is in them, and no
// person has a reason to point one elsewhere. A link at any of their names
// leads a tool's working files, a kept version, or the removal of a dead
// tool's, into a folder that is not the level's. So unlike a file a person
// names (path-guard.mjs, #280), which may go through a link that stays
// inside, each name from the level down is looked at itself, every time the
// folder is used, and a link is refused wherever it leads.
// ---------------------------------------------------------------------------

import { lstatSync, mkdirSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** One of the engine's own folders is a link, or a file: nothing was written or removed through it. */
export class EngineFolderRefused extends Error {
  constructor(at) {
    super(`${at} is not a folder of its own: it is a link, or a file, where the engine keeps its work. Nothing was written or removed through it; take it away and ask again`);
    this.name = "EngineFolderRefused";
    this.code = "ENGINE_FOLDER";
  }
}

/** Whether a real folder is at `at`: false when nothing is. Throws EngineFolderRefused for anything else. */
async function isFolder(at) {
  const stat = await fs.lstat(at).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stat && !stat.isDirectory()) throw new EngineFolderRefused(at);
  return stat !== null;
}

/** The folder `names` below `level`, each name of it a real folder; null when one is not there. */
export async function engineFolder(level, ...names) {
  let at = path.resolve(level);
  for (const name of names) {
    at = path.join(at, name);
    if (!(await isFolder(at))) return null;
  }
  return at;
}

/** The same, made where it is not there. `level` is there already. */
export async function makeEngineFolder(level, ...names) {
  let at = path.resolve(level);
  for (const name of names) {
    at = path.join(at, name);
    while (!(await isFolder(at))) {
      await fs.mkdir(at).catch((error) => {
        if (error.code !== "EEXIST") throw error; // another made it meanwhile: looked at again
      });
    }
  }
  return at;
}

// The same two for a caller that cannot wait: a film's lease is there as soon as its render is asked for.

function isFolderSync(at) {
  const stat = lstatSync(at, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new EngineFolderRefused(at);
  return stat !== undefined;
}

/** `engineFolder`, at once. */
export function engineFolderSync(level, ...names) {
  let at = path.resolve(level);
  for (const name of names) {
    at = path.join(at, name);
    if (!isFolderSync(at)) return null;
  }
  return at;
}

/** `makeEngineFolder`, at once. */
export function makeEngineFolderSync(level, ...names) {
  let at = path.resolve(level);
  for (const name of names) {
    at = path.join(at, name);
    while (!isFolderSync(at)) {
      try {
        mkdirSync(at);
      } catch (error) {
        if (error.code !== "EEXIST") throw error; // another made it meanwhile: looked at again
      }
    }
  }
  return at;
}
