// ---------------------------------------------------------------------------
// The two of engine-folder.mjs, for a caller that cannot wait (ADR-0088)
// ---------------------------------------------------------------------------
// A film's lease is there as soon as its render is asked for. They hold the
// thread for as long as the disk takes, so freeing space never uses them.
// ---------------------------------------------------------------------------

import { lstatSync, mkdirSync } from "node:fs";
import * as path from "node:path";
import { EngineFolderRefused } from "./engine-folder.mjs";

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
