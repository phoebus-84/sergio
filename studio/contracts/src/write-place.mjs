// ---------------------------------------------------------------------------
// Where a file of a unit is written, links followed (#280, ADR-0104)
// ---------------------------------------------------------------------------
// The guard of a path (path-guard.mjs) as whoever writes asks it: the place of
// a file or folder of a unit, or a refusal, before anything is made there. The
// agent's tools, @studio/film and @studio/episode write by it.
//
// Apart from path-guard.mjs because some of those that write cannot wait: the
// sync forms ask the disk themselves, and what frees space may not
// (disk.mjs, ADR-0094).
// ---------------------------------------------------------------------------

import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import * as path from "node:path";
import { PATH_ENGINE_ONLY, PATH_LINK_ESCAPE, climbs, guardPath, isEngineOnly, isWithin } from "./path-guard.mjs";

/** A path that is not where it must be; `code` is the guard's. */
export class PathRefused extends Error {
  constructor(message, code) {
    super(message);
    this.name = "PathRefused";
    this.code = code;
  }
}

/**
 * Where to write `target`, a file or folder of the unit at `unitDir` (itself
 * in the library at `libraryRoot`): the guard's place for it, asked right
 * before the write. Throws the guard's refusal (a PathRefused with its code)
 * when the target's real place is outside the unit, or the unit's outside the
 * library. For a tool that builds its own output paths: every file it writes
 * goes through here, not only the folder (#280).
 */
export async function writePlace(libraryRoot, unitDir, target) {
  const unitRelative = path.relative(path.resolve(libraryRoot), path.resolve(unitDir));
  // A unit that is the root itself (a caller that knows only the unit) is checked against itself alone.
  const unit = unitRelative === "" ? { allowed: true } : await guardPath(libraryRoot, unitRelative);
  if (!unit.allowed) throw new PathRefused(unit.reason ?? `the unit ${unitDir} is outside the library`, unit.code ?? PATH_LINK_ESCAPE);
  const check = await guardPath(unitDir, path.relative(path.resolve(unitDir), path.resolve(target)), "its unit");
  if (!check.allowed) throw new PathRefused(check.reason ?? `${target} is outside its unit`, check.code ?? PATH_LINK_ESCAPE);
  return check.resolved;
}

/** realPathOf, for code that cannot wait: the same reading with the sync forms (realpath, readlink). */
export function realPathOfSync(target, depth = 0) {
  try {
    return realpathSync.native(target);
  } catch (error) {
    if (error.code !== "ENOENT" || depth > 32) return target;
    let link = null;
    try { link = readlinkSync(target); } catch { /* not a link */ }
    const parent = path.dirname(target);
    if (link !== null) return realPathOfSync(path.resolve(realPathOfSync(parent, depth + 1), link), depth + 1);
    if (parent === target) return target;
    return path.join(realPathOfSync(parent, depth + 1), path.basename(target));
  }
}

/** guardPath's checks, sync, for a path relative to `root`: its place, or a PathRefused in the guard's words and codes. */
function placeWithinSync(root, targetPath, within) {
  if (!targetPath) throw new PathRefused("Invalid path", "INVALID_PATH");
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(normalizedRoot, targetPath);
  if (!isWithin(normalizedRoot, resolved)) throw new PathRefused(`Path "${targetPath}" escapes ${within}`, "PATH_TRAVERSAL");
  if (targetPath.includes("\0") || climbs(targetPath)) throw new PathRefused(`Path "${targetPath}" contains suspicious patterns`, "SUSPICIOUS_PATH");
  const realRoot = realPathOfSync(normalizedRoot);
  const real = realPathOfSync(resolved);
  if (!isWithin(realRoot, real)) throw new PathRefused(`Path "${targetPath}" escapes ${within} through a symbolic link`, PATH_LINK_ESCAPE);
  if (isEngineOnly(realRoot, real) || isEngineOnly(normalizedRoot, resolved)) throw new PathRefused(`Path "${targetPath}" is in a folder only the engine reads`, PATH_ENGINE_ONLY);
  return path.join(normalizedRoot, path.relative(realRoot, real));
}

/** writePlace, for code that cannot wait (a sync writer, a callback): the same checks, with the sync forms. */
export function writePlaceSync(libraryRoot, unitDir, target) {
  const unitRelative = path.relative(path.resolve(libraryRoot), path.resolve(unitDir));
  if (unitRelative !== "") placeWithinSync(libraryRoot, unitRelative, "library root");
  return placeWithinSync(unitDir, path.relative(path.resolve(unitDir), path.resolve(target)), "its unit");
}

/** Whether the link at `at` leads to nothing, or only to itself. */
function leadsToNothing(at) {
  try {
    return !statSync(at, { throwIfNoEntry: false });
  } catch (error) {
    return error.code === "ELOOP" || error.code === "ENOTDIR";
  }
}

/**
 * Refuse `target`, in the library at `libraryRoot`, where a link that leads to
 * nothing is, or is on the way to it: made through one, it would be wherever
 * the link says.
 */
export function refuseLinkToNothing(libraryRoot, target) {
  const root = path.resolve(libraryRoot);
  for (let at = path.resolve(target); at !== root && isWithin(root, at); at = path.dirname(at)) {
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() && leadsToNothing(at)) {
      throw new PathRefused(`${path.relative(root, at)} is not made: a symbolic link is there, and leads to nothing`, "LINK_TO_NOTHING");
    }
    return;
  }
}
