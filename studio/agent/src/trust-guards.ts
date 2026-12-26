// ---------------------------------------------------------------------------
// Trust, path, output, and destructive-operation guards
// ---------------------------------------------------------------------------
// Security layer for pi-video-agent. Validates all file paths,
// restricts destructive operations, and ensures output stays within
// the approved library boundary.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import { guardPath, type TrustCheck } from "@studio/contracts/src/path-guard.mjs";
import { PathRefused } from "@studio/contracts/src/write-place.mjs";
import { SELF, UnitNameError, episodePath, isLevelName } from "@studio/contracts/src/layout.mjs";
import { resolveConfig } from "../src/config.js";

// The guard of a path inside a folder, links followed (#280), is the contracts':
// @studio/film holds a film's paths by it too. Said here for those who import it from here.
export { PATH_LINK_ESCAPE, guardPath, realPathOf, type TrustCheck } from "@studio/contracts/src/path-guard.mjs";
// So is where to write (ADR-0104): @studio/film and @studio/episode ask it too.
export { PathRefused, realPathOfSync, refuseLinkToNothing, writePlace, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
// And how a file a guard allowed is read: @studio/episode reads by it too.
export { readCheckedFile, type ReadCheckedOptions } from "@studio/contracts/src/read-checked.mjs";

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
  if (parts.some((part) => part !== SELF && !isLevelName(part))) return { allowed: false, reason: `Slug "${slug}" names no unit`, code: "INVALID_SLUG" };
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
    // Whether `_` is a unit is the project's to say: a film has levels of its own so named, a channel none.
    try {
      episodePath(config.libraryRoot, params.channel, params.series, params.episode);
    } catch (error) {
      if (!(error instanceof UnitNameError)) throw error;
      return { allowed: false, reason: error.message, code: "INVALID_SLUG" };
    }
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
