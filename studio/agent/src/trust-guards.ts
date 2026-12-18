// ---------------------------------------------------------------------------
// Trust, path, output, and destructive-operation guards
// ---------------------------------------------------------------------------
// Security layer for pi-video-agent. Validates all file paths,
// restricts destructive operations, and ensures output stays within
// the approved library boundary.
// ---------------------------------------------------------------------------

import { constants as fsConstants, readlinkSync, realpathSync } from "node:fs";
import { open, readlink, realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { resolveConfig } from "../src/config.js";

// ── Types ───────────────────────────────────────────────────────────────────

export interface TrustCheck {
  /** Whether the check passed. */
  allowed: boolean;
  /** Human-readable reason if rejected. */
  reason?: string;
  /** Machine-readable error code. */
  code?: string;
  /**
   * When allowed: the place checked, every symbolic link below the guarded
   * folder resolved, spelled under that folder as the caller gave it (so a
   * library reached through a link keeps its spelling, and a path relative
   * to the unit stays one). Read and write this one, not the path as asked.
   */
  resolved?: string;
}

/** The code of a path whose text stays inside but whose real place does not. */
export const PATH_LINK_ESCAPE = "PATH_LINK_ESCAPE";

/** A refusal thrown by readCheckedFile; `code` is the guards'. */
export class PathRefused extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "PathRefused";
  }
}

// ── The real place of a path (#280) ─────────────────────────────────────────

/**
 * A path with every symbolic link in it resolved, whether or not it is there
 * yet: the real path of its nearest ancestor that is, and the rest as written.
 * A link to nothing is followed to where it points, read from the real
 * folder the link is in (a `..` in it climbs from there, not from the path's
 * text). The same reading as the gateway's file routes
 * (studio/gateway/src/workspace/file-place.ts), which the agent does not
 * import.
 */
export async function realPathOf(target: string, depth = 0): Promise<string> {
  try {
    return await realpath(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A loop, or a path through a file: nothing real to place it under; the read or write answers it.
    if (code !== "ENOENT" || depth > 32) return target;
    const link = await readlink(target).catch(() => null);
    const parent = path.dirname(target);
    if (link !== null) return realPathOf(path.resolve(await realPathOf(parent, depth + 1), link), depth + 1);
    if (parent === target) return target;
    return path.join(await realPathOf(parent, depth + 1), path.basename(target));
  }
}

/** Whether `inner` is `outer` or below it; both absolute, compared by their parts, on any platform. */
function isWithin(outer: string, inner: string): boolean {
  const rel = path.relative(outer, inner);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The one check behind the three guards: where `target` really is, and whether
 * that is inside the real place of `root`. The root is compared by its real
 * path too, so a library reached through a link keeps working; a link that
 * stays inside the root is allowed.
 */
async function realPlaceWithin(root: string, target: string): Promise<{ inside: boolean; real: string; realRoot: string }> {
  const realRoot = await realPathOf(path.resolve(root));
  const real = await realPathOf(path.resolve(root, target));
  return { inside: isWithin(realRoot, real), real, realRoot };
}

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
 * Validate a path is within the library root.
 * Prevents path traversal attacks, by the path's text and by its real place:
 * a symbolic link that leads out of the root is refused (PATH_LINK_ESCAPE).
 * `within` names the root in that refusal (the library, or the unit a
 * caller guards with it).
 */
export async function guardPath(libraryRoot: string, targetPath: string, within = "library root"): Promise<TrustCheck> {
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
  if (targetPath.includes("\0") || targetPath.includes("..")) {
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

  return { allowed: true, resolved: path.join(normalizedRoot, path.relative(place.realRoot, place.real)) };
}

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
 * Where to write `target`, a file or folder of the unit at `unitDir` (itself
 * in the library at `libraryRoot`): the guard's place for it, asked right
 * before the write. Throws the guard's refusal (a PathRefused with its code)
 * when the target's real place is outside the unit, or the unit's outside the
 * library. For a tool that builds its own output paths: every file it writes
 * goes through here, not only the folder (#280).
 */
export async function writePlace(libraryRoot: string, unitDir: string, target: string): Promise<string> {
  const unitRelative = path.relative(path.resolve(libraryRoot), path.resolve(unitDir));
  // A unit that is the root itself (a caller that knows only the unit) is checked against itself alone.
  const unit = unitRelative === "" ? { allowed: true } as TrustCheck : await guardPath(libraryRoot, unitRelative);
  if (!unit.allowed) throw new PathRefused(unit.reason ?? `the unit ${unitDir} is outside the library`, unit.code ?? PATH_LINK_ESCAPE);
  const check = await guardPath(unitDir, path.relative(path.resolve(unitDir), path.resolve(target)), "its unit");
  if (!check.allowed) throw new PathRefused(check.reason ?? `${target} is outside its unit`, check.code ?? PATH_LINK_ESCAPE);
  return check.resolved!;
}

/** realPathOf, for code that cannot wait: the same reading with the sync forms (realpath, readlink). */
export function realPathOfSync(target: string, depth = 0): string {
  try {
    return realpathSync.native(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" || depth > 32) return target;
    let link: string | null = null;
    try { link = readlinkSync(target); } catch { /* not a link */ }
    const parent = path.dirname(target);
    if (link !== null) return realPathOfSync(path.resolve(realPathOfSync(parent, depth + 1), link), depth + 1);
    if (parent === target) return target;
    return path.join(realPathOfSync(parent, depth + 1), path.basename(target));
  }
}

/** guardPath's checks, sync, for a path relative to `root`: its place, or a PathRefused in the guard's words and codes. */
function placeWithinSync(root: string, targetPath: string, within: string): string {
  if (!targetPath) throw new PathRefused("Invalid path", "INVALID_PATH");
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(normalizedRoot, targetPath);
  if (!isWithin(normalizedRoot, resolved)) throw new PathRefused(`Path "${targetPath}" escapes ${within}`, "PATH_TRAVERSAL");
  if (targetPath.includes("\0") || targetPath.includes("..")) throw new PathRefused(`Path "${targetPath}" contains suspicious patterns`, "SUSPICIOUS_PATH");
  const realRoot = realPathOfSync(normalizedRoot);
  const real = realPathOfSync(resolved);
  if (!isWithin(realRoot, real)) throw new PathRefused(`Path "${targetPath}" escapes ${within} through a symbolic link`, PATH_LINK_ESCAPE);
  return path.join(normalizedRoot, path.relative(realRoot, real));
}

/** writePlace, for code that cannot wait (a sync writer, a callback): the same checks, with the sync forms. */
export function writePlaceSync(libraryRoot: string, unitDir: string, target: string): string {
  const unitRelative = path.relative(path.resolve(libraryRoot), path.resolve(unitDir));
  if (unitRelative !== "") placeWithinSync(libraryRoot, unitRelative, "library root");
  return placeWithinSync(unitDir, path.relative(path.resolve(unitDir), path.resolve(target)), "its unit");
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
