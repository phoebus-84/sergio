// ---------------------------------------------------------------------------
// A path held inside a folder, links followed (#280)
// ---------------------------------------------------------------------------
// The one guard of a path a tool is given: by its text, and by where it
// really leads. The agent's tools hold a unit's paths by it (trust-guards.ts,
// which adds what a tool needs around it), and @studio/film a film's. It is
// here because both depend on this package and neither on the other.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import { readlink, realpath } from "./disk.mjs";
import { isUnread } from "./engine-records.mjs";

/** The code of a path whose text stays inside but whose real place does not. */
export const PATH_LINK_ESCAPE = "PATH_LINK_ESCAPE";

/** The code of a path into a folder that only the engine reads (engine-records.mjs, ADR-0103). */
export const PATH_ENGINE_ONLY = "PATH_ENGINE_ONLY";

/** Whether `real` is in such a folder, by its names below `realRoot`. */
export const isEngineOnly = (realRoot, real) => isUnread(path.relative(realRoot, real).split(path.sep));

// ── The real place of a path (#280) ─────────────────────────────────────────

/**
 * A path with every symbolic link in it resolved, whether or not it is there
 * yet: the real path of its nearest ancestor that is, and the rest as written.
 * A link to nothing is followed to where it points, read from the real
 * folder the link is in (a `..` in it climbs from there, not from the path's
 * text). The same reading as the gateway's file routes
 * (file-place.mjs), which the agent does not
 * import.
 */
export async function realPathOf(target, depth = 0) {
  try {
    return await realpath(target);
  } catch (error) {
    const code = error.code;
    // A loop, or a path through a file: nothing real to place it under; the read or write answers it.
    if (code !== "ENOENT" || depth > 32) return target;
    const link = await readlink(target).catch(() => null);
    const parent = path.dirname(target);
    if (link !== null) return realPathOf(path.resolve(await realPathOf(parent, depth + 1), link), depth + 1);
    if (parent === target) return target;
    return path.join(await realPathOf(parent, depth + 1), path.basename(target));
  }
}

/** Whether one of a path's segments is `..`, by either separator; a name with two dots in it (`take..2.mp4`) is a name. */
export const climbs = (target) => target.split(/[\\/]/).includes("..");

/** Whether `inner` is `outer` or below it; both absolute, compared by their parts, on any platform. */
export function isWithin(outer, inner) {
  const rel = path.relative(outer, inner);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The one check behind the three guards: where `target` really is, and whether
 * that is inside the real place of `root`. The root is compared by its real
 * path too, so a library reached through a link keeps working; a link that
 * stays inside the root is allowed.
 */
export async function realPlaceWithin(root, target) {
  const realRoot = await realPathOf(path.resolve(root));
  const real = await realPathOf(path.resolve(root, target));
  return { inside: isWithin(realRoot, real), real, realRoot };
}

/**
 * Validate a path is within the library root.
 * Prevents path traversal attacks, by the path's text and by its real place:
 * a symbolic link that leads out of the root is refused (PATH_LINK_ESCAPE).
 * `within` names the root in that refusal (the library, or the unit a
 * caller guards with it).
 */
export async function guardPath(libraryRoot, targetPath, within = "library root") {
  if (!targetPath || typeof targetPath !== "string") {
    return { allowed: false, reason: "Invalid path", code: "INVALID_PATH" };
  }

  // Resolve to absolute and check containment
  const resolved = path.resolve(libraryRoot, targetPath);
  const normalizedRoot = path.resolve(libraryRoot);

  // Check if path escapes root
  if (!resolved.startsWith(normalizedRoot + path.sep) && resolved !== normalizedRoot) {
    return {
      allowed: false,
      reason: `Path "${targetPath}" escapes library root`,
      code: "PATH_TRAVERSAL",
    };
  }

  // Check for suspicious patterns
  if (targetPath.includes("\0") || climbs(targetPath)) {
    return {
      allowed: false,
      reason: `Path "${targetPath}" contains suspicious patterns`,
      code: "SUSPICIOUS_PATH",
    };
  }

  // The text stays inside; its real place must too. A symbolic link in the
  // folder (or a folder on the way that is one) can lead anywhere the engine's
  // user can read, and a tool would then read, write or upload it there.
  const place = await realPlaceWithin(normalizedRoot, resolved);
  if (!place.inside) {
    return {
      allowed: false,
      reason: `Path "${targetPath}" escapes ${within} through a symbolic link`,
      code: PATH_LINK_ESCAPE,
    };
  }

  // By the text too: a link of that name leads elsewhere, and is still the engine's.
  if (isEngineOnly(place.realRoot, place.real) || isEngineOnly(normalizedRoot, resolved)) {
    return { allowed: false, reason: `Path "${targetPath}" is in a folder only the engine reads`, code: PATH_ENGINE_ONLY };
  }

  return { allowed: true, resolved: path.join(normalizedRoot, path.relative(place.realRoot, place.real)) };
}
