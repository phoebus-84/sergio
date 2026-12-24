// ---------------------------------------------------------------------------
// Trust, path, output, and destructive-operation guards
// ---------------------------------------------------------------------------
// Security layer for pi-video-agent. Validates all file paths,
// restricts destructive operations, and ensures output stays within
// the approved library boundary.
// ---------------------------------------------------------------------------

import { constants as fsConstants } from "node:fs";
import { open, readlink, stat } from "node:fs/promises";
import * as path from "node:path";
import { PATH_LINK_ESCAPE, guardPath, isWithin, realPlaceWithin, type TrustCheck } from "@studio/contracts/src/path-guard.mjs";
import { PathRefused } from "@studio/contracts/src/write-place.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { resolveConfig } from "../src/config.js";

// The guard of a path inside a folder, links followed (#280), is the contracts':
// @studio/film holds a film's paths by it too. Said here for those who import it from here.
export { PATH_LINK_ESCAPE, guardPath, realPathOf, type TrustCheck } from "@studio/contracts/src/path-guard.mjs";
// So is where to write (ADR-0104): @studio/film and @studio/episode ask it too.
export { PathRefused, realPathOfSync, writePlace, writePlaceSync } from "@studio/contracts/src/write-place.mjs";

// ── Types ───────────────────────────────────────────────────────────────────

export interface GuardContext {
  /** Episode slug being operated on. */
  episodeSlug?: string;
  /** Operation being performed. */
  operation?: string;
  /** Caller identity (Pi tool name or "operator"). */
  caller?: string;
}

// ── Guard functions ─────────────────────────────────────────────────────────

/** What readCheckedFile can be told; for its tests. */
export interface ReadCheckedOptions {
  /** Run between the check and the open: where a test swaps a link in. */
  beforeOpen?: () => void | Promise<void>;
  /** false: do as on a platform that cannot say where an open file is. */
  kernelPlace?: boolean;
}

/**
 * Where the kernel says an open file is, by its descriptor: on Linux,
 * /proc/self/fd/<fd>. null where the platform has no such answer (macOS and
 * Windows, with Node's own fs).
 */
async function placeOfOpen(fd: number): Promise<string | null> {
  if (process.platform !== "linux") return null;
  const place = await readlink(`/proc/self/fd/${fd}`).catch(() => null);
  return place === null ? null : place.replace(/ \(deleted\)$/, "");
}

/**
 * The bytes of a file a guard allowed, read so that what is read is the file
 * that was checked: the one way to read a unit's file to send it out (#280).
 *
 * `resolved` is the guard's `resolved`, `root` the folder it was checked
 * against. The file is opened without following a link in its last part
 * (O_NOFOLLOW, where the platform has it: not on Windows) and without
 * blocking, and what is not a regular file is refused (a FIFO or a device
 * would hang the tool). Then the open file is held to the root:
 *
 * - On Linux, by the kernel's own path of the open descriptor
 *   (/proc/self/fd): it must be inside the root's real place. A folder on the
 *   way swapped for a link out and back while this runs cannot get through.
 * - Elsewhere (macOS, Windows), by the path: the file now at the checked
 *   place must be the one opened (device and inode). That catches a link
 *   swapped in and left, but not one swapped in before the open and back
 *   before the look. The race is open there: a swap loop got 65 outside
 *   reads through this check in review.
 *
 * Everywhere: a hard link inside the root to a file outside it is a file of
 * the root.
 */
export async function readCheckedFile(root: string, resolved: string, options: ReadCheckedOptions = {}): Promise<Buffer> {
  const refuse = (why: string) => new PathRefused(`Path "${resolved}" ${why}`, PATH_LINK_ESCAPE);
  const before = await realPlaceWithin(root, resolved);
  if (!before.inside) throw refuse("escapes its unit through a symbolic link");
  await options.beforeOpen?.();
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  let handle;
  try {
    handle = await open(before.real, flags);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw refuse("became a symbolic link after it was checked");
    throw error;
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw new Error(`Path "${resolved}" is not a regular file: a folder, a FIFO or a device is not read`);
    const kernel = options.kernelPlace === false ? null : await placeOfOpen(handle.fd);
    if (kernel !== null) {
      if (!isWithin(before.realRoot, kernel)) throw refuse("was, when opened, a file outside its unit: a symbolic link on its way changed");
    } else {
      const after = await realPlaceWithin(root, before.real);
      const there = after.inside && after.real === before.real ? await stat(after.real, { bigint: true }).catch(() => null) : null;
      if (!there || there.dev !== opened.dev || there.ino !== opened.ino) {
        throw refuse("was not, when opened, the file checked inside its unit: a symbolic link on its way changed");
      }
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * Validate that a candidate path is within the episode directory.
 *
 * Containment is checked against the episode, not the library. Checking the
 * library only made the depth of the layout the thing that decided whether a
 * traversal was caught: `../../../x` under layout 1 climbed out of the library
 * and was rejected, and the same string under layout 2 -- two directories
 * deeper, because of `series/` and `episodes/` -- lands back inside it and was
 * allowed, writing into a different channel. A guard whose answer depends on
 * how deep the directory happens to sit is not guarding the episode.
 */
export async function guardEpisodePath(
  libraryRoot: string,
  channel: string,
  series: string,
  episode: string,
  artifactPath: string,
): Promise<TrustCheck> {
  // Validate individual components don't contain separators
  for (const comp of [channel, series, episode]) {
    if (comp.includes("/") || comp.includes("\\") || comp.includes("..")) {
      return {
        allowed: false,
        reason: `Invalid component: ${comp}`,
        code: "INVALID_COMPONENT",
      };
    }
  }

  const episodeDir = episodePath(libraryRoot, channel, series, episode);

  // The library boundary still applies: an episode outside it is not made
  // acceptable by a relative path that stays inside the episode.
  const withinLibrary = await guardPath(
    libraryRoot,
    path.relative(libraryRoot, episodeDir),
  );
  if (!withinLibrary.allowed) return withinLibrary;

  return guardPath(episodeDir, artifactPath ?? "", "episode");
}

/**
 * Guard destructive operations.
 * Operations like "delete", "truncate", or "overwrite-final-render"
 * may require operator confirmation.
 */
export function guardDestructive(
  operation: string,
  ctx?: GuardContext,
): TrustCheck {
  const destructiveOps = new Set([
    "delete",
    "truncate",
    "overwrite",
    "reinitialize",
    "reset-budget",
    "force-rerun",
    "destroy-workspace",
  ]);

  const alwaysAllowed = new Set([
    "read",
    "list",
    "status",
    "probe",
    "validate",
  ]);

  if (alwaysAllowed.has(operation)) {
    return { allowed: true };
  }

  if (destructiveOps.has(operation)) {
    return {
      allowed: false,
      reason: `Operation "${operation}" requires operator confirmation`,
      code: "OPERATOR_CONFIRMATION_REQUIRED",
    };
  }

  // Unknown operations are allowed but logged
  return { allowed: true };
}

/**
 * Guard output boundaries.
 * Generated output must stay within the approved library or temp directories.
 */
export function guardOutput(
  outputPath: string,
  libraryRoot: string,
): TrustCheck {
  const allowedPrefixes = [
    path.resolve(libraryRoot),
    path.resolve(process.cwd(), "tmp"),
    path.resolve(process.cwd(), ".pi-output"),
  ];

  const resolved = path.resolve(outputPath);

  for (const prefix of allowedPrefixes) {
    if (resolved.startsWith(prefix + path.sep) || resolved === prefix) {
      return { allowed: true };
    }
  }

  return {
    allowed: false,
    reason: `Output path "${outputPath}" is outside approved directories`,
    code: "OUTPUT_BOUNDARY_VIOLATION",
  };
}

/**
 * Sanitize a user-provided episode slug.
 * Ensures it matches channel/series/episode pattern.
 */
export function sanitizeSlug(slug: string): TrustCheck & { sanitized?: string } {
  if (!slug || typeof slug !== "string") {
    return { allowed: false, reason: "Missing slug", code: "INVALID_SLUG" };
  }

  // Slug must match: word-word/word-word/word-word. In a film, `_` in the
  // second and third place names the level itself (ADR-0050): film/_/_ is the
  // film's own unit, film/scene/_ the scene's.
  const pattern = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\/(_|[a-z0-9]([a-z0-9-]*[a-z0-9])?)\/(_|[a-z0-9]([a-z0-9-]*[a-z0-9])?)$/;

  if (!pattern.test(slug)) {
    return {
      allowed: false,
      reason: `Slug "${slug}" does not match pattern <channel>/<series>/<episode>`,
      code: "INVALID_SLUG",
    };
  }

  const parts = slug.split("/");
  if (parts.length !== 3) {
    return { allowed: false, reason: "Slug must have exactly 3 segments", code: "INVALID_SLUG" };
  }

  // Check segment lengths
  for (const part of parts) {
    if (part!.length > 64) {
      return {
        allowed: false,
        reason: `Segment "${part}" exceeds 64 characters`,
        code: "SLUG_TOO_LONG",
      };
    }
  }

  return { allowed: true, sanitized: slug };
}

/**
 * Composite guard: check all trust boundaries for an operation.
 */
export async function trustGuard(
  operation: string,
  params: {
    channel?: string;
    series?: string;
    episode?: string;
    path?: string;
    outputPath?: string;
    caller?: string;
  },
): Promise<TrustCheck> {
  const config = await resolveConfig();

  // 1. Destructive operation check
  const destructive = guardDestructive(operation, { caller: params.caller });
  if (!destructive.allowed) return destructive;

  // 2. Slug validation
  if (params.channel && params.series && params.episode) {
    const slug = sanitizeSlug(`${params.channel}/${params.series}/${params.episode}`);
    if (!slug.allowed) return slug;
  }

  // 3. Path containment
  if (params.path) {
    const pathCheck = await guardEpisodePath(
      config.libraryRoot,
      params.channel ?? "unknown",
      params.series ?? "unknown",
      params.episode ?? "unknown",
      params.path,
    );
    if (!pathCheck.allowed) return pathCheck;
  }

  // 4. Output boundary
  if (params.outputPath) {
    const outputCheck = guardOutput(params.outputPath, config.libraryRoot);
    if (!outputCheck.allowed) return outputCheck;
  }

  return { allowed: true };
}
