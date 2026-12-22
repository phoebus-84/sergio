// ── Workspace file API ──────────────────────────────────────────────────────
//
// One implementation, registered once per level (channel, series, episode).
//
// The editor previously carried three near-duplicate route families and no way
// to enumerate anything, so the studio guessed five filenames — README.md,
// pipeline.yaml, format.yaml, style-guide.md, art-direction.md — and probed
// each with a request. A channel's characters/ or references/ folder could
// never appear, because nothing could list a directory.
//
// Paths are resolved through @studio/contracts/src/layout.mjs so this file has
// no opinion about where a level lives.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import * as fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
  channelPath,
  seriesPath,
  episodePath,
} from "@studio/contracts/src/layout.mjs";
import { resolvePresentation } from "@studio/contracts/src/presentation.mjs";
import { UiIgnore } from "../workspace/uiignore.js";
import { isSessionRecord } from "../agent/session-record.js";
import { entryLockIn, placeIn, realPathOf, recordTouched, type FilePlace, type RecordHit } from "@studio/contracts/src/file-place.mjs";
import { withFileLocks } from "@studio/contracts/src/file-locks.mjs";
import { EventBus, createEvent } from "../events/bus.js";
import { GatewayError, ErrorCode, refuse } from "../errors/index.js";
import { missingIn } from "../workspace/filesystem-service.js";
import { temporaryFor } from "@studio/contracts/src/write-temporary.mjs";
import { FILE_BODY_LIMIT, TEXT_LIMIT } from "../lib/text-limit.js";
import { journalEdit, originOf, unitOfLevel, type FileChangedData } from "../journal/edits.js";
import { noteCutWrites } from "../journal/cut-writes.js";
import { changesOfTree, refuseToAgent, refusedToAgent } from "../journal/operator-files.js";
import {
  recordRevision,
  listRevisions,
  revisionFile,
  restoreRevision,
  type RevisionMeta,
} from "@studio/contracts/src/file-revisions.mjs";
import type {
  FileCreated, FileDeleted, FileEntry, FileMoved, FilesUploaded, FileWritten, LevelListing, RevisionList, RevisionRestored,
} from "@studio/contracts/bindings/ts/level-files.ts";

export type Level = "channel" | "series" | "episode";

/** Entry in a directory listing: FileEntry of level-files.schema.json (#191). */
export type { FileEntry };

const TEXT_EXT = new Set([
  ".md", ".txt", ".yaml", ".yml", ".json", ".jsonl", ".srt", ".vtt",
  ".ts", ".js", ".mjs", ".py", ".sh", ".css", ".html", ".xml", ".csv",
  // A piece of music written as code (ADR-0053).
  ".strudel",
]);

const CONTENT_TYPES: Record<string, string> = {
  ".md": "text/markdown", ".txt": "text/plain", ".yaml": "text/yaml",
  ".yml": "text/yaml", ".json": "application/json", ".jsonl": "application/jsonl",
  ".srt": "text/plain", ".vtt": "text/vtt", ".csv": "text/csv", ".strudel": "text/x-strudel",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
  ".pdf": "application/pdf", ".zip": "application/zip",
};

/** Configuration files with no extension, read and edited as plain text. */
const TEXT_NAMES = new Set([".uiignore", ".gitignore", ".gitattributes"]);

export function contentTypeFor(filePath: string): string | null {
  if (TEXT_NAMES.has(path.basename(filePath))) return "text/plain";
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? null;
}

export function isTextFile(filePath: string): boolean {
  return TEXT_NAMES.has(path.basename(filePath)) || TEXT_EXT.has(path.extname(filePath).toLowerCase());
}

/** Content hash used for optimistic concurrency on writes. */
export function computeRevision(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** The largest body a route that writes a text takes (#242), derived from the one limit of a text. */
export { FILE_BODY_LIMIT, TEXT_LIMIT };

// ── Path safety ─────────────────────────────────────────────────────────────

/**
 * Absolute path to a level's root directory.
 *
 * Every level goes through the layout module, so nothing here needs to know
 * that episodes live under `series/<s>/episodes/`.
 */
export function levelRoot(
  root: string,
  level: Level,
  params: { channel: string; series?: string; episode?: string },
): string {
  if (level === "channel") return channelPath(root, params.channel);
  if (level === "series") return seriesPath(root, params.channel, params.series!);
  return episodePath(root, params.channel, params.series!, params.episode!);
}

/**
 * Resolve a caller-supplied relative path inside a level, or null if it
 * escapes. Rejecting by prefix alone is not enough — `..` segments and
 * absolute paths are normalised first, and the boundary check requires a
 * separator so `/library/ch2` cannot pass as being inside `/library/ch`.
 */
export function resolveInside(levelDir: string, relative: string): string | null {
  const cleaned = relative.replace(/^\/+/, "");
  const resolved = path.resolve(levelDir, cleaned);
  const base = path.resolve(levelDir);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

/**
 * A resolved path as the revision store keys it: relative to the level,
 * forward-slashed. One spelling for one file, however the caller wrote it:
 * the store used to take the path as sent, so `x/../../<level>/a.md` kept its
 * history in a folder among the level's own files (#241).
 */
export function storeKey(levelDir: string, target: string): string {
  return path.relative(path.resolve(levelDir), target).split(path.sep).join("/");
}

/**
 * Run `work` while no other change of the same file runs: under the lock of
 * its one key (FilePlace.lock, #251). A write compares the file's revision
 * with the one the caller read, records the earlier content and writes, each
 * after an `await`: two writes at one revision both passed the check before
 * either wrote, both were answered 200, and one content was lost (#239).
 */
export function withFileLock<T>(lock: string, work: () => Promise<T>): Promise<T> {
  return withFileLocks([lock], work);
}

/** Why a write at `expected` is refused: the file moved on to `currentRevision`, or is gone (null). */
export interface Stale {
  message: string;
  currentRevision: string | null;
}

/** A refusal when the file is not at `expected`; null when it is, or nothing is expected. */
async function staleAgainst(target: string, expected: string | readonly string[] | undefined): Promise<Stale | null> {
  if (!expected || (Array.isArray(expected) && expected.length === 0)) return null;
  // `*`: whatever is there, but something is (If-Match: *).
  if (expected === "*") {
    const there = await fs.stat(target).then(() => true, () => false);
    return there ? null : { message: "No file to write over: * asks for one that is there", currentRevision: null };
  }
  let actual: string;
  try {
    actual = computeRevision(await fs.readFile(target));
  } catch (error) {
    // The caller read the file at `expected`; it has gone since. Writing would
    // bring a deleted file back without a word (#239).
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { message: `File is gone since it was read at ${expected}`, currentRevision: null };
    }
    return null; // not a file's path: the write answers that
  }
  const any = typeof expected === "string" ? [expected] : expected;
  return any.includes(actual)
    ? null
    : { message: `File changed since it was read (expected ${expected}, found ${actual})`, currentRevision: actual };
}

/**
 * A restore asked over no file (`expectedRevision: null`, the undo of a
 * delete) refused when something is at the path now: it would replace work
 * made since the delete.
 */
async function presentAt(target: string): Promise<Stale | null> {
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const currentRevision = stat.isFile() ? computeRevision(await fs.readFile(target)) : null;
  return { message: "A file is at this path now: the restore asked that none be", currentRevision };
}

const fail = (reply: FastifyReply, status: number, error: string, message: string) => refuse(reply, status, error, message);

/**
 * A write or a restore refused over a newer file, in the gateway's envelope
 * with both revisions as fields (#211): `details.currentRevision` is null when
 * the file is gone. Every route that writes a file's text refuses so; the
 * episode's `file/*` used to answer `{ error: "Conflict: …", expectedRevision,
 * currentRevision, path }`, and `{level}/files` had the revisions only inside
 * its message.
 */
export function refuseStale(reply: FastifyReply, relative: string, expected: string | readonly string[] | null, stale: Stale): FastifyReply {
  const error = new GatewayError({
    code: ErrorCode.CONFLICT,
    message: stale.message,
    details: { path: relative, expectedRevision: expected, currentRevision: stale.currentRevision },
  });
  return reply.status(error.statusCode).send(error.toJSON());
}

const isDirectory = async (target: string): Promise<boolean> =>
  fs.stat(target).then((stat) => stat.isDirectory(), () => false);

/**
 * Write a file through a temporary one beside it, making its folders; false
 * when the path cannot be a file's: it names a folder, or one of its folders
 * is a file (#242). A reader never sees half a text, and a write that fails
 * leaves the file as it was (#211). The file keeps the mode of the one it
 * replaces (a script stays executable); a new one takes the default. A rename
 * makes a new file: another hard link to the old one keeps the old text.
 */
async function writeFileAt(target: string, content: Buffer): Promise<boolean> {
  const temporary = temporaryFor(target);
  try {
    const mode = await fs.stat(target).then((stat) => (stat.isFile() ? stat.mode & 0o7777 : null), () => null);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(temporary, content);
    if (mode !== null) await fs.chmod(temporary, mode);
    await fs.rename(temporary, target);
    return true;
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EISDIR" || code === "ENOTDIR" || code === "EEXIST") return false;
    throw error;
  }
}

/** A path where it really is: the real file, and its path in the level. */
export interface RealTarget {
  real: string;
  key: string;
}

/**
 * Where a path of the level really is, every symbolic link in it resolved;
 * null when that is out of the level: what a held cut is judged by
 * (ADR-0073). A change of the file goes by its place (`placeIn`), which adds
 * its one key and its store (#251).
 */
export async function realTargetIn(levelDir: string, target: string): Promise<RealTarget | null> {
  const realLevel = await realPathOf(path.resolve(levelDir));
  const real = await realPathOf(target);
  if (real !== realLevel && !real.startsWith(realLevel + path.sep)) return null;
  return { real, key: storeKey(realLevel, real) };
}

/**
 * Whether a file can be written at `real`: nothing is there but a file, and
 * the nearest of its folders that is there is a folder (not a file the path
 * goes through). What writeFileAt refuses, asked before anything is written.
 */
async function writableAt(real: string): Promise<boolean> {
  const there = await fs.lstat(real).catch(() => null);
  if (there) return !there.isDirectory();
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    const stat = await fs.stat(dir).catch(() => null);
    if (stat) return stat.isDirectory();
    if (path.dirname(dir) === dir) return false;
  }
}

/** What a write of a file's text did. */
export type TextWrite =
  | { outcome: "written"; revision: string; previous: RevisionMeta | null; size: number; mtime: Date; key: string }
  | { outcome: "stale"; stale: Stale }
  | { outcome: "exists" }
  | { outcome: "not-a-file" }
  | { outcome: "outside" }
  | { outcome: "record"; hit: RecordHit }
  | { outcome: "too-large"; size: number; limit: number };

export interface TextWriteOptions {
  /** The library's root: where the levels are, and so which holds the file and keeps its earlier contents (#251). */
  root: string;
  /** The revision read (or "*", or several, any of which will do); none writes or creates. */
  expected?: string | readonly string[];
  /** The largest text written; TEXT_LIMIT by default. */
  limit?: number;
  /** Make the file, refused (`exists`) when something is at its path. */
  create?: boolean;
  /** The path as the request named it, for a refusal (#264). */
  named?: string;
}

/**
 * Write a file's text, the one way every route that writes or makes one does
 * (#211): one at a time per real file, refused when the file moved on from
 * `expected`, keeping what it replaces as a revision, through a temporary
 * file renamed over it, its mode kept.
 *
 * A path that is a symbolic link, or goes through one, is written where it
 * leads: the link stays a link, and the lock and the earlier contents are the
 * real file's (its one key, and the store of the level that holds it, #251).
 * Where it leads out of the level, the write is refused (`outside`).
 */
export async function writeText(levelDir: string, target: string, content: Buffer, options: TextWriteOptions): Promise<TextWrite> {
  const limit = options.limit ?? TEXT_LIMIT;
  const hit = await recordTouched(levelDir, target, options.named ?? path.basename(target));
  if (hit) return { outcome: "record", hit };
  if (content.length > limit) return { outcome: "too-large", size: content.length, limit };
  const where = await placeIn(options.root, levelDir, target);
  if (!where) return { outcome: "outside" };
  const { real, key } = where;
  return withFileLock(where.lock, async () => {
    if (options.create && (await fs.lstat(real).then(() => true, () => false))) return { outcome: "exists" };
    const stale = await staleAgainst(real, options.expected);
    if (stale) return { outcome: "stale", stale };
    if (await isDirectory(real)) return { outcome: "not-a-file" };
    const previous = await recordRevision(where.store, real, "edit");
    if (!(await writeFileAt(real, content))) return { outcome: "not-a-file" };
    const stat = await fs.stat(real);
    return { outcome: "written", revision: computeRevision(content), previous, size: stat.size, mtime: stat.mtime, key };
  });
}

/** A text over the limit, refused: nothing is written. */
export function refuseTooLarge(reply: FastifyReply, relative: string, size: number, limit: number): FastifyReply {
  const error = new GatewayError({
    code: ErrorCode.PAYLOAD_TOO_LARGE,
    message: `${relative} would be ${size} bytes: a text is at most ${limit} bytes. It is not written.`,
    details: { size, limit },
  });
  return reply.status(error.statusCode).send(error.toJSON());
}

/** A write refused because its path leads out of the level through a link. */
export function refuseOutside(reply: FastifyReply, relative: string): FastifyReply {
  const error = new GatewayError({
    code: ErrorCode.FORBIDDEN,
    message: `${relative} leads out of the level through a symbolic link: it is not written`,
  });
  return reply.status(error.statusCode).send(error.toJSON());
}

/**
 * A change of a record only the engine writes, refused (#264): the unit's
 * journal, its session with the agent, a signed review or reference, the
 * store of earlier contents (contracts engine-records.mjs). Nothing changed.
 */
export function refuseRecord(reply: FastifyReply, hit: RecordHit): FastifyReply {
  const error = new GatewayError({
    code: ErrorCode.ENGINE_RECORD,
    message: `${hit.path} is ${RECORD_NAMES[hit.record]}, which only the engine writes: it can be read here, not changed.${RECORD_WAY_OUT[hit.record] ?? ""} Nothing was changed`,
    details: { path: hit.path, record: hit.record },
  });
  return reply.status(error.statusCode).send(error.toJSON());
}

const RECORD_NAMES: Record<RecordHit["record"], string> = {
  journal: "a unit's journal",
  "agent-session": "a unit's record of its session with the agent",
  "sheet-review": "the signed review of a layout sheet",
  reference: "a reference's signed approval or withdrawal",
  "reference-snapshot": "in a reference's frozen snapshot, which its signed approval binds",
  "reference-source": "a render, or its report, that a reference of the series names and binds",
  revisions: "in the store of a file's earlier contents",
};

/** What a person can do instead, where there is something: said after the refusal. */
const RECORD_WAY_OUT: Partial<Record<RecordHit["record"], string>> = {
  "reference-source": " While the reference stands, its episode is not renamed, moved or deleted either; the operator withdraws the reference first (`vpr reference withdraw`), and the render is the episode's again.",
};

/**
 * Say a unit's file written, once: `artifact-written` on the `workspace`
 * channel. A file of a channel or a series is in no unit; the library's
 * watcher says it, as it says every change.
 */
export function announceWrite(
  bus: EventBus | undefined,
  level: Level,
  params: { channel: string; series?: string; episode?: string },
  relative: string,
  revision: string,
  size: number,
): void {
  if (!bus || level !== "episode") return;
  const unit = `${params.channel}/${params.series}/${params.episode}`;
  bus.publish(createEvent("workspace", "artifact-written", { path: relative, episodeSlug: unit, revision, size }, unit));
}

/** The id of an earlier content that was kept, to restore it by; null when none was, or it was too large to keep. */
export function keptId(meta: RevisionMeta | null | undefined): string | null {
  return meta && meta.contentAvailable ? meta.id : null;
}

const notAFile = (reply: FastifyReply, relative: string) =>
  fail(reply, 400, "BAD_REQUEST", `Not a file's path: ${relative} names a folder, or goes through a file`);

// ── Listing ─────────────────────────────────────────────────────────────────

/** How a file asks to be shown, as its entry in a listing says it. */
function presentationOf(contentType: string | null): FileEntry["presentation"] {
  const { viewer, actions } = resolvePresentation(contentType);
  return { viewer, actions: [...actions] };
}

/** Names that are never content and are hidden from listings. */
const HIDDEN = new Set([".DS_Store", ".workspace", ".revisions"]);


export interface Listing {
  entries: FileEntry[];
  /** How many entries the .uiignore rules matched (a folder counts once, not its contents). */
  ignored: number;
}

/**
 * The entries under `dir`. Those the .uiignore rules match are left out, or,
 * with `showIgnored`, kept and marked; a folder left out is not opened.
 */
export async function listDirectory(
  dir: string,
  levelDir: string,
  recursive: boolean,
  rules: UiIgnore,
  showIgnored = false,
): Promise<Listing> {
  const out: FileEntry[] = [];
  let ignoredCount = 0;

  async function walk(current: string, rules: UiIgnore): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (HIDDEN.has(entry.name) || isSessionRecord(current, entry.name)) continue;
      const abs = path.join(current, entry.name);
      const rel = path.relative(levelDir, abs).split(path.sep).join("/");
      let stat;
      try {
        stat = await fs.stat(abs);
      } catch {
        continue;
      }
      const isDir = entry.isDirectory();
      const ignored = rules.isIgnored(abs, isDir);
      if (ignored && !rules.inherited) ignoredCount += 1;
      if (ignored && !showIgnored) continue;
      out.push({
        name: entry.name,
        path: rel,
        kind: isDir ? "directory" : "file",
        size: isDir ? null : stat.size,
        updatedAt: stat.mtime.toISOString(),
        contentType: isDir ? null : contentTypeFor(entry.name),
        presentation: isDir ? null : presentationOf(contentTypeFor(entry.name)),
        ...(ignored ? { ignored: true as const } : {}),
      });
      if (isDir && recursive) await walk(abs, await rules.enter(abs, ignored));
    }
  }

  await walk(dir, rules);
  out.sort((a, b) =>
    a.kind === b.kind ? a.path.localeCompare(b.path) : a.kind === "directory" ? -1 : 1,
  );
  return { entries: out, ignored: ignoredCount };
}

// ── Registration ────────────────────────────────────────────────────────────

export interface FileRoutesOptions {
  root: string;
  level: Level;
  /** Route prefix, e.g. "/api/channels/:channel/series/:series". */
  prefix: string;
  /** Where a unit's file written is said (#211). */
  bus?: EventBus;
  /** The largest text written; TEXT_LIMIT by default. Given small by tests. */
  textLimit?: number;
}

export function registerWorkspaceFileRoutes(
  app: FastifyInstance,
  options: FileRoutesOptions,
): void {
  const { root, level, prefix, bus } = options;
  const textLimit = options.textLimit ?? TEXT_LIMIT;

  const dirFor = (req: FastifyRequest): string =>
    levelRoot(root, level, req.params as { channel: string; series?: string; episode?: string });

  /**
   * The unit whose journal a change of the level's files is said in (#229,
   * ADR-0070), read before the change: the level's own folder when it is a
   * unit in the library, else none (a channel's, a series' own files).
   */
  /**
   * A write is made in a level that is there: these routes made the folders
   * of any channel, series or episode they were asked, and the unit then
   * showed in the library (#200). Refused 404 with the first missing level's
   * code, before any lock is taken or anything written.
   */
  const unitThere = async (req: FastifyRequest, reply: FastifyReply) => {
    const missing = await missingIn([root], req.params as { channel: string; series?: string; episode?: string });
    if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);
  };

  const unitFor = (req: FastifyRequest) =>
    unitOfLevel(root, level, req.params as { channel: string; series?: string; episode?: string });
  /** Say a change in the unit's journal, once it is made; nothing for a level that is no unit. */
  const journalFile = async (req: FastifyRequest, unit: ReturnType<typeof unitFor>, data: Omit<FileChangedData, "origin">) => {
    if (unit) await journalEdit(root, unit, { type: "file-changed", data: { ...data, origin: originOf(req) } }, req.log);
  };

  // ── List ──────────────────────────────────────────────────────────────
  app.get(`${prefix}/files`, {
    schema: {
      description: `List files and directories at the ${level} level.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const query = request.query as { path?: string; recursive?: string; showIgnored?: string };
    const levelDir = dirFor(request);
    const target = resolveInside(levelDir, query.path ?? "");
    if (!target) return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");

    try {
      await fs.access(target);
    } catch {
      return fail(reply, 404, "NOT_FOUND", `No such directory: ${query.path ?? "/"}`);
    }

    // The channel's folder is where .uiignore layers start, whatever the level.
    const channelDir = channelPath(root, (request.params as { channel: string }).channel);
    const rules = await UiIgnore.forDirectory(channelDir, target);
    const showIgnored = query.showIgnored === "true";
    const listing = await listDirectory(target, levelDir, query.recursive === "true", rules, showIgnored);
    const answer: LevelListing = { level, path: query.path ?? "", entries: listing.entries, ignored: listing.ignored, showIgnored };
    return reply.send(answer);
  });

  // ── Create (file or directory) ────────────────────────────────────────
  app.post(`${prefix}/files`, {
    preHandler: unitThere,
    bodyLimit: FILE_BODY_LIMIT,
    schema: {
      description: `Create an empty file or a directory at the ${level} level.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { path?: string; kind?: "file" | "directory"; content?: unknown };
    if (!body?.path) return fail(reply, 400, "BAD_REQUEST", "path is required");
    if (body.content !== undefined && typeof body.content !== "string") {
      return fail(reply, 400, "BAD_REQUEST", "content is a string: the file's text");
    }

    const levelDir = dirFor(request);
    const target = resolveInside(levelDir, body.path);
    if (!target) return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");
    const exists = () => fail(reply, 409, "CONFLICT", `Already exists: ${body.path}`);
    const unit = unitFor(request);
    const hit = await recordTouched(levelDir, target, body.path);
    if (hit) return refuseRecord(reply, hit);

    // A folder, and a file, are made where the path really leads, and not
    // through a link out of the level: a create wrote through one (#211).
    if (body.kind === "directory") {
      const where = await placeIn(root, levelDir, target);
      if (!where) return refuseOutside(reply, body.path);
      const madeNow = await withFileLock(where.lock, async () => {
        if (await fs.lstat(where.real).then(() => true, () => false)) return false;
        await fs.mkdir(where.real, { recursive: true });
        return true;
      });
      if (!madeNow) return exists();
      await journalFile(request, unit, { change: "created", path: where.key, kind: "directory", previous: null });
      const made: FileCreated = { path: body.path, kind: "directory" };
      return reply.status(201).send(made);
    }

    const content = Buffer.from(body.content ?? "", "utf-8");
    // What a held cut stands on is a person's (ADR-0073), wherever the path really leads.
    const made = await realTargetIn(levelDir, target);
    const refusal = refusedToAgent(root, request, [{ absolute: target, after: content, named: body.path }, ...(made ? [{ absolute: made.real, after: content, named: body.path }] : [])]);
    if (refusal) return refuseToAgent(reply, refusal);
    const result = await writeText(levelDir, target, content, { root, limit: textLimit, create: true, named: body.path });
    if (result.outcome === "record") return refuseRecord(reply, result.hit);
    if (result.outcome === "too-large") return refuseTooLarge(reply, body.path, result.size, result.limit);
    if (result.outcome === "outside") return refuseOutside(reply, body.path);
    if (result.outcome === "exists") return exists();
    if (result.outcome !== "written") return notAFile(reply, body.path);
    await journalFile(request, unit, { change: "created", path: result.key, kind: "file", revision: result.revision, previous: null });
    noteCutWrites(root, request, [target], request.log);
    announceWrite(bus, level, request.params as { channel: string }, result.key, result.revision, result.size);
    const answer: FileCreated = { path: body.path, kind: "file", revision: result.revision };
    return reply.status(201).send(answer);
  });

  // ── Upload (any type) ─────────────────────────────────────────────────
  app.post(`${prefix}/upload`, {
    preHandler: unitThere,
    schema: {
      description: `Upload one or more files of any type to the ${level} level.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.isMultipart?.()) {
      return fail(reply, 400, "BAD_REQUEST", "Expected a multipart/form-data body");
    }

    const levelDir = dirFor(request);
    const unit = unitFor(request);
    const written: Array<{ path: string; size: number }> = [];

    // A `dir` field may precede the files to place them in a subdirectory.
    // Every file is read before any is written, so that one refused (a
    // person's file, ADR-0073) leaves none of the others written.
    let targetDir = "";
    const files: Array<{ rel: string; abs: string; buffer: Buffer }> = [];
    for await (const part of (request as any).parts()) {
      if (part.type === "field" && part.fieldname === "dir") {
        targetDir = String(part.value);
        continue;
      }
      if (part.type !== "file") continue;

      const rel = path.posix.join(targetDir, path.basename(part.filename));
      const abs = resolveInside(levelDir, rel);
      if (!abs) {
        return fail(reply, 403, "FORBIDDEN", `Path escapes the workspace: ${rel}`);
      }
      files.push({ rel, abs, buffer: await part.toBuffer() });
    }
    for (const { rel, abs } of files) {
      const hit = await recordTouched(levelDir, abs, rel);
      if (hit) return refuseRecord(reply, hit);
    }
    const refusal = refusedToAgent(root, request, files.map(({ rel, abs, buffer }) => ({ absolute: abs, after: buffer, named: rel })));
    if (refusal) return refuseToAgent(reply, refusal);
    // Each file where it really is, under its lock, as a write is (#251):
    // taken once the body is read, all at once, and none through a link
    // out of the level (#211).
    const places: FilePlace[] = [];
    for (const { rel, abs } of files) {
      const place = await placeIn(root, levelDir, abs);
      if (!place) return refuseOutside(reply, rel);
      places.push(place);
    }
    // Every file decided before any is written: one that cannot be leaves
    // none of the others written, nor journaled.
    const notWritten = await withFileLocks(places.map((place) => place.lock), async () => {
      for (const [i, { rel }] of files.entries()) {
        if (!(await writableAt(places[i]!.real))) return rel;
      }
      for (const [i, { rel, abs, buffer }] of files.entries()) {
        if (!(await writeFileAt(places[i]!.real, buffer))) return rel;
        written.push({ path: rel, size: buffer.length });
        // What an upload replaces is not kept: nothing to restore.
        await journalFile(request, unit, { change: "uploaded", path: storeKey(levelDir, abs), kind: "file", previous: null });
      }
      return null;
    });
    if (notWritten !== null) return notAFile(reply, notWritten);

    if (!written.length) return fail(reply, 400, "BAD_REQUEST", "No files in the request");
    noteCutWrites(root, request, written.map((file) => resolveInside(levelDir, file.path)).filter((abs): abs is string => abs !== null), request.log);
    const answer: FilesUploaded = { level, uploaded: written };
    return reply.status(201).send(answer);
  });

  // ── Move / rename ─────────────────────────────────────────────────────
  app.post(`${prefix}/move`, {
    preHandler: unitThere,
    schema: {
      description: `Move or rename a file or directory within the ${level} level.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { from: string; to: string } | undefined;
    if (!body?.from || !body?.to) {
      return fail(reply, 400, "BAD_REQUEST", "from and to are required");
    }

    const levelDir = dirFor(request);
    const from = resolveInside(levelDir, body.from);
    const to = resolveInside(levelDir, body.to);
    if (!from || !to) return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");
    const unit = unitFor(request);

    // Both paths under their locks, taken at once (#251): a move of a file a
    // write waits on, or onto a path being made, waits its turn. A move takes
    // the entry, so a link moved is locked as the link.
    const locks = [await entryLockIn(levelDir, from), await entryLockIn(levelDir, to)];
    const moved = await withFileLocks(locks, async (): Promise<{ directory: boolean } | null> => {
      let moving;
      try {
        moving = await fs.lstat(from);
      } catch {
        fail(reply, 404, "NOT_FOUND", `No such path: ${body.from}`);
        return null;
      }
      try {
        await fs.access(to);
        fail(reply, 409, "CONFLICT", `Already exists: ${body.to}`);
        return null;
      } catch { /* expected */ }
      // A record only the engine writes, or a folder that holds one, moved
      // away; a file moved onto one's place (#264).
      const hit = await recordTouched(levelDir, from, body.from, { tree: true, to: { target: to, named: body.to } });
      if (hit) {
        refuseRecord(reply, hit);
        return null;
      }
      // What a held cut stands on is a person's (ADR-0073): moved from, or to.
      const refusal = refusedToAgent(root, request, (await changesOfTree(from, to))
        .map((change) => ({ ...change, named: path.relative(levelDir, change.absolute).split(path.sep).join("/") })));
      if (refusal) {
        refuseToAgent(reply, refusal);
        return null;
      }

      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(from, to);
      return { directory: moving.isDirectory() };
    });
    // Refused under the lock: the answer is sent.
    if (moved === null) return reply;
    const moving = { isDirectory: () => moved.directory };
    await journalFile(request, unit, {
      change: "moved", path: storeKey(levelDir, from), to: storeKey(levelDir, to), kind: moving.isDirectory() ? "directory" : "file", previous: null,
    });
    // A cut moved in, or a folder holding one (a unit's artifacts/, a unit).
    noteCutWrites(root, request, moving.isDirectory() ? [path.join(to, "cut.json"), path.join(to, "artifacts", "cut.json")] : [to], request.log);
    const answer: FileMoved = { from: body.from, to: body.to };
    return reply.send(answer);
  });

  // ── Write, snapshotting the previous content ──────────────────────────
  app.put(`${prefix}/files`, {
    preHandler: unitThere,
    bodyLimit: FILE_BODY_LIMIT,
    schema: {
      description: `Write a file at the ${level} level, keeping the previous version: { path, content, expectedRevision? }, refused with 409 when the file moved on from expectedRevision.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { path?: string; content?: unknown; expectedRevision?: string };
    if (!body?.path) return fail(reply, 400, "BAD_REQUEST", "path is required");
    if (body.content !== undefined && typeof body.content !== "string") {
      return fail(reply, 400, "BAD_REQUEST", "content is a string: the file's text");
    }

    const levelDir = dirFor(request);
    const target = resolveInside(levelDir, body.path);
    if (!target) return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");

    const relative = body.path;
    const content = Buffer.from(body.content ?? "", "utf-8");
    const unit = unitFor(request);
    // What a held cut stands on is a person's (ADR-0073), wherever the path really leads.
    const real = await realTargetIn(levelDir, target);
    const refusal = refusedToAgent(root, request, [{ absolute: target, after: content, named: relative }, ...(real ? [{ absolute: real.real, after: content, named: relative }] : [])]);
    if (refusal) return refuseToAgent(reply, refusal);
    const result = await writeText(levelDir, target, content, { root, expected: body.expectedRevision, limit: textLimit, named: relative });
    if (result.outcome === "record") return refuseRecord(reply, result.hit);
    if (result.outcome === "too-large") return refuseTooLarge(reply, relative, result.size, result.limit);
    if (result.outcome === "stale") return refuseStale(reply, relative, body.expectedRevision!, result.stale);
    if (result.outcome === "outside") return refuseOutside(reply, relative);
    if (result.outcome !== "written") return notAFile(reply, relative);
    await journalFile(request, unit, { change: "written", path: result.key, kind: "file", revision: result.revision, previous: keptId(result.previous) });
    noteCutWrites(root, request, [target], request.log);
    announceWrite(bus, level, request.params as { channel: string }, result.key, result.revision, result.size);
    const answer: FileWritten = { path: relative, revision: result.revision, previousRevision: result.previous?.id ?? null };
    return reply.header("X-Content-Revision", result.revision).send(answer);
  });

  // ── Revisions ─────────────────────────────────────────────────────────
  app.get(`${prefix}/revisions`, {
    schema: {
      description: `List stored versions of a file at the ${level} level.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const query = request.query as { path?: string; id?: string };
    if (!query?.path) return fail(reply, 400, "BAD_REQUEST", "path is required");

    const levelDir = dirFor(request);
    const target = resolveInside(levelDir, query.path);
    if (!target) {
      return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");
    }
    // The file's one store, at the level that holds it, and what the levels
    // around it kept before (#251); a path out of the level through a link,
    // the level's own store by the path, as before.
    const place = await placeIn(root, levelDir, target);
    const key = place?.key ?? storeKey(levelDir, target);
    if (!key) return notAFile(reply, query.path);
    const store = place?.store ?? [{ levelDir, key }];

    // With `id`, return that version's bytes rather than the list.
    // Streamed, not read whole into memory (#234).
    if (query.id) {
      const stored = await revisionFile(store, query.id);
      if (stored === null) {
        return fail(reply, 404, "NOT_FOUND", `No such revision: ${query.id}`);
      }
      const type = contentTypeFor(query.path)
        ?? (isTextFile(query.path) ? "text/plain; charset=utf-8" : "application/octet-stream");
      return reply
        .header("content-type", type)
        .header("content-length", String(stored.size))
        .send(createReadStream(stored.file));
    }

    const answer: RevisionList = { path: query.path, revisions: await listRevisions(store) };
    return reply.send(answer);
  });

  app.post(`${prefix}/revisions/restore`, {
    preHandler: unitThere,
    schema: {
      description: `Restore a stored version over the live file at the ${level} level: { path, id, expectedRevision? }, refused with 409 when the file moved on from expectedRevision, or, with expectedRevision null, when a file is there.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { path?: string; id?: string; expectedRevision?: string | null };
    if (!body?.path || !body?.id) {
      return fail(reply, 400, "BAD_REQUEST", "path and id are required");
    }
    if (body.expectedRevision !== undefined && body.expectedRevision !== null && typeof body.expectedRevision !== "string") {
      return fail(reply, 400, "BAD_REQUEST", "expectedRevision is a revision, or null for no file");
    }

    const levelDir = dirFor(request);
    const target = resolveInside(levelDir, body.path);
    if (!target) return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");

    if (target === path.resolve(levelDir)) return notAFile(reply, body.path);
    const { path: relative, id, expectedRevision } = body;
    const hit = await recordTouched(levelDir, target, relative);
    if (hit) return refuseRecord(reply, hit);
    // The real file, as a write names it: one lock and one store of earlier
    // contents however the path is spelled (#251), and no restore through a
    // link out of the level (#211).
    const where = await placeIn(root, levelDir, target);
    if (!where) return refuseOutside(reply, relative);
    if (!where.key) return notAFile(reply, relative);
    const unit = unitFor(request);
    return withFileLock(where.lock, async () => {
      // With `expectedRevision`, the restore is refused as a write is when
      // the file moved on from the state the caller saw (#239).
      const stale = expectedRevision === null ? await presentAt(where.real) : await staleAgainst(where.real, expectedRevision);
      if (stale) return refuseStale(reply, relative, expectedRevision!, stale);

      // What a held cut stands on is a person's (ADR-0073): the text it would hold is the kept one.
      const kept = await revisionFile(where.store, id);
      if (kept) {
        const after = await fs.readFile(kept.file);
        const refusal = refusedToAgent(root, request, [{ absolute: target, after, named: relative }, { absolute: where.real, after, named: relative }]);
        if (refusal) return refuseToAgent(reply, refusal);
      }
      const result = await restoreRevision(where.store, where.real, id);
      if (!result) return fail(reply, 404, "NOT_FOUND", `No such revision: ${id}`);
      const revision = result.restored?.revision;
      await journalFile(request, unit, {
        change: "restored", path: where.key, kind: "file",
        ...(revision && /^[0-9a-f]{16}$/.test(revision) ? { revision } : {}),
        previous: keptId(result.previous), restored: id,
      });
      noteCutWrites(root, request, [target], request.log);

      // The pre-restore content is itself kept, so this is undoable.
      const answer: RevisionRestored = { path: relative, restored: id, previous: result.previous?.id ?? null };
      return reply.send(answer);
    });
  });

  // ── Delete ────────────────────────────────────────────────────────────
  app.delete(`${prefix}/files`, {
    preHandler: unitThere,
    schema: {
      description: `Delete a file or directory at the ${level} level.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const query = request.query as { path?: string; recursive?: string };
    if (!query?.path) return fail(reply, 400, "BAD_REQUEST", "path is required");

    const levelDir = dirFor(request);
    const target = resolveInside(levelDir, query.path);
    if (!target) return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");
    if (path.resolve(target) === path.resolve(levelDir)) {
      return fail(reply, 403, "FORBIDDEN", "Refusing to delete the workspace root");
    }

    // The stat under the lock too: a file removed between the two was a 500.
    // The lock is the real file's, as a write's is, and the entry's (a link
    // removed is the link); a folder's holds every file under it, so a
    // folder deleted whole waits for a change of one of its files (#251). A
    // path that leads out of the level through a link is refused (#211).
    const relative = query.path;
    // A record only the engine writes, or a folder that holds one (#264).
    const hit = await recordTouched(levelDir, target, relative, { tree: true });
    if (hit) return refuseRecord(reply, hit);
    const where = await placeIn(root, levelDir, target);
    if (!where) return refuseOutside(reply, relative);
    if (!where.key) return fail(reply, 403, "FORBIDDEN", "Refusing to delete the workspace root");
    const locks = [where.lock, await entryLockIn(levelDir, target)];
    const unit = unitFor(request);
    // What a held cut stands on is a person's (ADR-0073): the file, or any under the folder.
    const refusal = refusedToAgent(root, request, [
      ...(await changesOfTree(target, null)), ...(where.real !== target ? await changesOfTree(where.real, null) : []),
    ].map((change) => ({ ...change, named: path.relative(levelDir, change.absolute).split(path.sep).join("/") || relative })));
    if (refusal) return refuseToAgent(reply, refusal);
    return withFileLocks(locks, async () => {
      // A path that is itself a link: the link is removed, never what it names.
      if ((await fs.lstat(target).catch(() => null))?.isSymbolicLink()) {
        await fs.rm(target);
        await journalFile(request, unit, { change: "deleted", path: storeKey(levelDir, target), kind: "file", previous: null });
        return reply.send({ path: relative, deleted: true } satisfies FileDeleted);
      }
      const real = where.real;
      let stat;
      try {
        stat = await fs.stat(real);
      } catch {
        return fail(reply, 404, "NOT_FOUND", `No such path: ${relative}`);
      }

      // A non-empty directory needs explicit intent: deleting an episode's
      // artifacts by accident is not recoverable from here.
      if (stat.isDirectory()) {
        const contents = await fs.readdir(real);
        if (contents.length > 0 && query.recursive !== "true") {
          return fail(
            reply,
            409,
            "CONFLICT",
            `Directory is not empty (${contents.length} entries). Pass recursive=true to delete it and everything inside.`,
          );
        }
        await fs.rm(real, { recursive: true, force: true });
        await journalFile(request, unit, { change: "deleted", path: where.key, kind: "directory", previous: null });
      } else {
        // Keep a copy so a delete is recoverable from the revision history.
        const kept = await recordRevision(where.store, real, "delete");
        await fs.rm(real);
        await journalFile(request, unit, { change: "deleted", path: where.key, kind: "file", previous: keptId(kept) });
      }

      return reply.send({ path: relative, deleted: true } satisfies FileDeleted);
    });
  });
}
