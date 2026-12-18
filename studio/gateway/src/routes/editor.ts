// ---------------------------------------------------------------------------
// Workspace editor routes
// ---------------------------------------------------------------------------
// Read/write artifact files with revision-safe semantics.
// Every write is atomic (temp + rename). Conflicts detected via
// expected-revision headers.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import * as fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import * as path from "node:path";
import {
  levelRoot,
  resolveInside,
  computeRevision,
  contentTypeFor,
  isTextFile,
  writeText,
  realTargetIn,
  refuseStale,
  refuseOutside,
  refuseRecord,
  refuseTooLarge,
  announceWrite,
  keptId,
  type TextWrite,
} from "./workspace-files.js";
import { journalEdit, originOf, unitOfLevel, type FileLevel } from "../journal/edits.js";
import { noteCutWrites } from "../journal/cut-writes.js";
import { refuseToAgent, refusedToAgent } from "../journal/operator-files.js";
import { TEXT_LIMIT, FILE_BODY_LIMIT } from "../lib/text-limit.js";
import { isSessionRecord } from "../agent/session-record.js";
import type { EventBus } from "../events/bus.js";
import { GatewayError, ErrorCode, refuse } from "../errors/index.js";
import { missingIn } from "../workspace/filesystem-service.js";
import type { EpisodeFileWritten, FileText, FolderListing, LevelFileWritten } from "@studio/contracts/bindings/ts/level-files.ts";

// ── Types ───────────────────────────────────────────────────────────────────

/**
 * The largest text `file/*` sends whole in its JSON answer, in bytes (#234):
 * the one limit of a text (TEXT_LIMIT), which is also the most a write takes
 * and the most of a text whose earlier content the revisions keep.
 *
 * A text was read whole and sent whole whatever its size: held as bytes, as a
 * string and inside the JSON at once, a 20 MB log cost the gateway several
 * times its size for every read. A larger text is refused 413 with its size,
 * and its bytes are served in ranges, streamed, as a medium's are.
 */
export const TEXT_READ_LIMIT = TEXT_LIMIT;

export interface FileReadOptions {
  /** The largest text read whole or written; TEXT_LIMIT by default. Given small by tests. */
  textLimit?: number;
}

interface EditorRouteOptions extends FileReadOptions {
  root: string;
  bus?: EventBus;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Compute a SHA-256 revision ID for file content.
 */
// Revisions are computed in one place. There were two definitions — a full
// sha256 here and a 16-character prefix in the workspace API — so a file read
// through one route could never be written through the other: the
// If-Match check compared a 64-character hash against a 16-character one and
// always reported a conflict.

/**
 * Resolve and validate an artifact path within the library root.
 * Returns null if the path escapes the root.
 */
function levelDirOf(root: string, channel: string, series: string, episode: string): string {
  // Levels are resolved through the layout module rather than joined by hand,
  // so this stays correct wherever episodes live. Joining
  // root/channel/series/episode directly was layout 1, and started returning
  // 404 for every episode file the moment the library moved to layout 2.
  return episode
    ? levelRoot(root, "episode", { channel, series, episode })
    : series
      ? levelRoot(root, "series", { channel, series })
      : levelRoot(root, "channel", { channel });
}

async function resolveArtifactPath(
  root: string,
  channel: string,
  series: string,
  episode: string,
  artifactPath: string,
): Promise<string | null> {
  return resolveInside(levelDirOf(root, channel, series, episode), artifactPath);
}

/**
 * The revisions an `If-Match` names: each bare, quoted as an ETag (`"…"`) or
 * weak and quoted (`W/"…"`), one and the same; a list of them, any of which
 * will do; `*` as it is (whatever is there, but something); undefined for no
 * header; null for one that names nothing. A quoted revision used to be
 * compared with its quotes, and refused 409 whatever the file held.
 */
export function revisionInIfMatch(header: string | undefined): string | string[] | undefined | null {
  if (header === undefined) return undefined;
  const value = header.trim();
  if (value === "*") return "*";
  // A list: any of its revisions will do. A member that names nothing (`""`,
  // `W/""`, an empty item) makes the whole a guard that guards nothing: null,
  // refused 400, where it used to write unguarded.
  const members = value.split(",").map((member) => member.trim());
  const revisions = members.map((member) => {
    const tag = /^(?:W\/)?"([^"]*)"$/.exec(member);
    return tag ? tag[1]! : member;
  });
  if (revisions.length === 0 || revisions.some((revision) => revision === "")) return null;
  return revisions.length === 1 ? revisions[0]! : revisions;
}

/**
 * Write a file's text through `PUT …/file/*`, at any level, as `PUT
 * {level}/files` writes it (#211): the episode's route kept no revision of
 * what it replaced and refused in a shape of its own, and the channel's and
 * the series' ignored If-Match and wrote in place. `If-Match` is the revision
 * read; `*` writes over whatever is there, refused when nothing is; none
 * writes or creates.
 */
async function putText(
  request: FastifyRequest,
  reply: FastifyReply,
  levelDir: string,
  absPath: string,
  filePath: string,
  content: unknown,
  ifMatch: string | undefined,
  limit: number,
  journal: { root: string; level: FileLevel; params: { channel: string; series?: string; episode?: string } },
  written: (result: Extract<TextWrite, { outcome: "written" }>) => FastifyReply,
): Promise<FastifyReply> {
  if (typeof content !== "string") {
    return refuse(reply, 400, ErrorCode.BAD_REQUEST, "content is a string: the file's text");
  }
  const expected = revisionInIfMatch(ifMatch);
  if (expected === null) {
    return refuse(reply, 400, ErrorCode.BAD_REQUEST, `If-Match names no revision: ${JSON.stringify(ifMatch)}. Send the revision read, or none`);
  }
  // The unit whose journal says the write (#229): read before it, as the folder may be made by it.
  const unit = unitOfLevel(journal.root, journal.level, journal.params);
  // What a held cut stands on is a person's (ADR-0073), wherever the path really leads.
  const text = Buffer.from(content, "utf-8");
  const real = await realTargetIn(levelDir, absPath);
  const refusal = refusedToAgent(journal.root, request, [
    { absolute: absPath, after: text, named: filePath }, ...(real ? [{ absolute: real.real, after: text, named: filePath }] : []),
  ]);
  if (refusal) return refuseToAgent(reply, refusal);
  const result = await writeText(levelDir, absPath, text, { root: journal.root, expected, limit, named: filePath });
  if (result.outcome === "record") return refuseRecord(reply, result.hit);
  if (result.outcome === "too-large") return refuseTooLarge(reply, filePath, result.size, result.limit);
  if (result.outcome === "stale") return refuseStale(reply, filePath, expected!, result.stale);
  if (result.outcome === "outside") return refuseOutside(reply, filePath);
  if (result.outcome !== "written") {
    return refuse(reply, 400, ErrorCode.BAD_REQUEST, `Not a file's path: ${filePath} names a folder, or goes through a file`, { path: filePath });
  }
  if (unit) {
    await journalEdit(journal.root, unit, {
      type: "file-changed",
      data: { change: "written", path: result.key, kind: "file", revision: result.revision, previous: keptId(result.previous), origin: originOf(request) },
    }, request.log);
  }
  noteCutWrites(journal.root, request, [absPath], request.log);
  return written(result);
}

/**
 * Parse channel/series/episode from path params.
 */
function parseEpisode(params: Record<string, string | undefined>) {
  return {
    channel: params.channel!,
    series: params.series!,
    episode: params.episode!,
  };
}

/** A path that leads out of its level, refused: as it was asked, never as it resolved. */
export function refuseOutsideLevel(reply: FastifyReply, filePath: string, level: FileLevel): FastifyReply {
  return refuse(reply, 403, ErrorCode.FORBIDDEN, `${filePath} leads out of the ${level}`, { path: filePath });
}

/**
 * A read of `file/*` that failed, answered by what failed (#255): a file that
 * is not there 404 with the path as it was asked, relative to the level; any
 * other failure 500 in words of the gateway's, the system's own logged. The
 * channel's and the series' routes answered Node's message, which carries
 * the library's place on the machine.
 */
export function refuseRead(request: FastifyRequest, reply: FastifyReply, error: unknown, filePath: string): FastifyReply {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return refuse(reply, 404, ErrorCode.NOT_FOUND, `No such file: ${filePath}`, { path: filePath });
  }
  request.log.error({ err: error }, "file read failed");
  return refuse(reply, 500, ErrorCode.INTERNAL, `${filePath} could not be read.`, { path: filePath });
}

// ── Routes ───────────────────────────────────────────────────────────────────

export function registerEditorRoutes(
  app: FastifyInstance,
  options: EditorRouteOptions,
): void {
  const { root, bus } = options;
  const textLimit = options.textLimit ?? TEXT_LIMIT;

  // ── GET /api/channels/:c/series/:s/episodes/:e/file/* ───────────────

  app.get("/api/channels/:channel/series/:series/episodes/:episode/file/*", {
    schema: {
      description: "Read an artifact file. Returns file content with revision header.",
      tags: ["editor"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
        required: ["channel", "series", "episode"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode } = parseEpisode(request.params);
    const filePath = (request.params as any)["*"] ?? "";

    const absPath = await resolveArtifactPath(root, channel, series, episode, filePath);
    if (!absPath) return refuseOutsideLevel(reply, filePath, "episode");

    try {
      const stat = await fs.stat(absPath);

      // ── Directory listing ────────────────────────────────────────────
      if (stat.isDirectory()) {
        const entries = await fs.readdir(absPath, { withFileTypes: true });
        const listing = await Promise.all(
          entries
            .filter((e) => !e.name.startsWith(".") && !isSessionRecord(absPath, e.name))
            .map(async (e) => {
              const ep = path.join(absPath, e.name);
              let size: number | undefined;
              let mtime: string | undefined;
              try {
                const st = await fs.stat(ep);
                size = st.isFile() ? st.size : undefined;
                mtime = st.mtime.toISOString();
              } catch {}
              return {
                name: e.name,
                type: e.isDirectory() ? ("directory" as const) : ("file" as const),
                size,
                mtime,
              };
            })
        );
        listing.sort((a, b) => {
          if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        const answer: FolderListing = { path: filePath, entries: listing };
        return reply.send(answer);
      }

      // ── File read ───────────────────────────────────────────────────
      // Shared with the channel and series routes so binary files are served
      // as bytes in exactly one place rather than three.
      return await serveFile(absPath, filePath, reply, request.headers.range, textLimit);
    } catch (e) {
      return refuseRead(request, reply, e, filePath);
    }
  });

  // ── PUT /api/channels/:c/series/:s/episodes/:e/file/* ───────────────

  app.put("/api/channels/:channel/series/:series/episodes/:episode/file/*", {
    bodyLimit: FILE_BODY_LIMIT,
    schema: {
      description: "Write an artifact file atomically. Conflicts detected via If-Match revision header.",
      tags: ["editor"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
        required: ["channel", "series", "episode"],
      },
      body: {
        type: "object",
        properties: {
          content: { type: "string" },
        },
        required: ["content"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string };
    Body: { content: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode } = parseEpisode(request.params);
    const filePath = (request.params as any)["*"] ?? "";

    const levelDir = levelDirOf(root, channel, series, episode);
    const absPath = resolveInside(levelDir, filePath);
    if (!absPath) return refuseOutsideLevel(reply, filePath, "episode");
    // A file is written in an episode that is there: it made the episode (#200).
    const missing = await missingIn([root], { channel, series, episode });
    if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);

    return putText(request, reply, levelDir, absPath, filePath, request.body.content, request.headers["if-match"] as string | undefined, textLimit, { root, level: "episode", params: { channel, series, episode } }, (result) => {
      announceWrite(bus, "episode", { channel, series, episode }, result.key, result.revision, result.size);
      const answer: EpisodeFileWritten = {
        path: filePath,
        revision: result.revision,
        size: result.size,
        mtime: result.mtime.toISOString(),
        previousRevision: result.previous?.id ?? null,
      };
      return reply.header("X-Content-Revision", result.revision).send(answer);
    });
  });

  // ── GET /api/channels/:c/series/:s/episodes/:e/revisions/* ──────────

  app.get("/api/channels/:channel/series/:series/episodes/:episode/revisions/*", {
    schema: {
      description: "List revision history for an artifact file.",
      tags: ["editor"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
        required: ["channel", "series", "episode"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode } = parseEpisode(request.params);
    const filePath = (request.params as any)["*"] ?? "";

    const absPath = await resolveArtifactPath(root, channel, series, episode, filePath);
    if (!absPath) return refuseOutsideLevel(reply, filePath, "episode");

    // Read revision history from .revisions.json sidecar
    const revisionsPath = path.join(path.dirname(absPath), ".revisions.json");
    try {
      const raw = await fs.readFile(revisionsPath, "utf-8");
      const revisions = JSON.parse(raw);
      return reply.send({ path: filePath, revisions });
    } catch (e: any) {
      if (e.code === "ENOENT") {
        return reply.send({ path: filePath, revisions: [] });
      }
      request.log.error({ err: e }, "revisions read failed");
      return refuse(reply, 500, ErrorCode.INTERNAL, `The revisions of ${filePath} could not be read.`, { path: filePath });
    }
  });
}

// ── Content type inference ──────────────────────────────────────────────────

// ── Shared file-serving helper for any level ────────────────────────────

/**
 * Serve one file.
 *
 * Text is returned in a JSON envelope carrying the revision, which is what the
 * editor needs for its If-Match write check.
 *
 * Binary is returned as bytes with its real media type. It used to go through
 * the same envelope via `content.toString("utf-8")`, which silently destroyed
 * it: every byte sequence that is not valid UTF-8 became U+FFFD, so a 1.3 MB
 * WAV arrived as 5 MB of replacement characters. Nothing downstream could
 * recover from that — no image rendered, no audio decoded, no video played —
 * and because the request still returned 200 it looked like a client bug.
 *
 * The revision header is still set either way, so callers that care about
 * versioning do not have to special-case media.
 */
/**
 * Parse a single-range `Range` header against a known size.
 *
 * Only the one-range form is honoured, which is what media elements send.
 * Returns "unsatisfiable" for a range that starts past the end so the caller
 * can answer 416 rather than streaming nothing and looking like a stall.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;

  let start: number;
  let end: number;

  if (rawStart === "") {
    /* `bytes=-500` means the last 500 bytes. */
    const wanted = Number(rawEnd);
    if (wanted === 0) return "unsatisfiable";
    start = Math.max(size - wanted, 0);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
  }

  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

/**
 * Stream a binary file, honouring `Range`.
 *
 * Streamed rather than read into a Buffer: a 40 MB render was being loaded
 * whole into gateway memory for every request, and the browser then had to wait
 * for all of it before showing a first frame. With ranges the player fetches
 * what it needs and seeking works.
 */
function sendBinary(
  absPath: string,
  filePath: string,
  size: number,
  range: string | undefined,
  reply: FastifyReply,
): FastifyReply {
  const type = contentTypeFor(filePath) ?? "application/octet-stream";
  reply.header("Accept-Ranges", "bytes").header("Content-Type", type);

  const parsed = parseRange(range, size);

  if (parsed === "unsatisfiable") {
    // Said in the one shape (#186), not as an empty body of the file's type.
    reply.header("Content-Range", `bytes */${size}`).header("Content-Type", "application/json; charset=utf-8");
    return refuse(reply, 416, ErrorCode.RANGE_NOT_SATISFIABLE, `${filePath} is ${size} bytes: the range asked starts past its end.`, { size });
  }

  if (parsed) {
    const length = parsed.end - parsed.start + 1;
    return reply
      .status(206)
      .header("Content-Range", `bytes ${parsed.start}-${parsed.end}/${size}`)
      .header("Content-Length", String(length))
      .send(createReadStream(absPath, { start: parsed.start, end: parsed.end }));
  }

  return reply
    .header("Content-Length", String(size))
    .send(createReadStream(absPath));
}

/**
 * Every branch returns the reply, and every caller returns what this returns.
 *
 * That is load-bearing, not style. An async Fastify handler that resolves with
 * `undefined` is treated as not having answered, and the framework finalises
 * the response itself — headers intact, body dropped. The symptom is a 200 with
 * `Content-Length: 0`, which looks like an empty file rather than a wiring
 * mistake.
 */
async function serveFile(
  absPath: string,
  filePath: string,
  reply: FastifyReply,
  range: string | undefined,
  textLimit: number,
): Promise<FastifyReply> {
  const stat = await fs.stat(absPath);

  reply.header("X-Last-Modified", stat.mtime.toISOString());

  /* Text keeps its revision envelope, so it is still read whole — these are
     manifests and scripts, not media — up to a limit (#234). Binary is
     streamed and never buffered. */
  if (!isTextFile(filePath)) {
    /* No revision header on media. The revision is a hash of the bytes, and
       hashing a 40 MB render on every range request would undo the point of
       streaming it. Nothing consumes it for media either — the If-Match write
       path is text-only — so media carries size and mtime instead. */
    return sendBinary(absPath, filePath, stat.size, range, reply);
  }

  // Decided by the size in hand: a ranged read of a large text reads its
  // range, and a 413 reads nothing (#234). readUpTo bounds the read of a file
  // that grew since its stat.
  if (stat.size > textLimit) return refuseLargeText(stat.size, absPath, filePath, range, textLimit, reply);
  const content = await readUpTo(absPath, textLimit);
  if (content === null) return refuseLargeText((await fs.stat(absPath)).size, absPath, filePath, range, textLimit, reply);
  const revision = computeRevision(content);

  return reply
    .header("X-Content-Revision", revision)
    .header("Content-Type", "application/json")
    .send(JSON.stringify({
      path: filePath,
      revision,
      size: content.length,
      mtime: stat.mtime.toISOString(),
      content: content.toString("utf-8"),
    } satisfies FileText));
}

/**
 * A file's bytes, or null when it holds more than `limit`. Never reads more
 * than `limit` and one byte: a file that grows after its size was looked at
 * is bounded all the same.
 */
async function readUpTo(absPath: string, limit: number): Promise<Buffer | null> {
  const handle = await fs.open(absPath, "r");
  try {
    const buffer = Buffer.alloc(Math.min((await handle.stat()).size, limit) + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return filled > limit ? null : buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

/**
 * A text over the limit: its bytes when a range is asked, streamed as a
 * medium's are (206, or 416 past its end); else 413 with its size and the
 * limit, in the gateway's envelope.
 */
function refuseLargeText(
  size: number,
  absPath: string,
  filePath: string,
  range: string | undefined,
  limit: number,
  reply: FastifyReply,
): FastifyReply {
  if (range && parseRange(range, size) !== null) return sendBinary(absPath, filePath, size, range, reply);
  const error = new GatewayError({
    code: ErrorCode.PAYLOAD_TOO_LARGE,
    message: `${filePath} is ${size} bytes: a text is sent whole up to ${limit} bytes. Ask for its bytes in ranges (Range: bytes=start-end).`,
    details: { size, limit },
  });
  return reply.header("Accept-Ranges", "bytes").status(error.statusCode).send(error.toJSON());
}

/**
 * A file of a channel or a series, read through `file/*`: a folder is
 * refused 400 with the way to list it, where it was answered 500 (#255);
 * an episode's route lists one instead, as it always has.
 */
async function serveLevelFile(
  request: FastifyRequest,
  reply: FastifyReply,
  absPath: string,
  filePath: string,
  textLimit: number,
): Promise<FastifyReply> {
  try {
    if ((await fs.stat(absPath)).isDirectory()) {
      return refuse(reply, 400, ErrorCode.BAD_REQUEST, `${filePath || "/"} is a folder, not a file: list it with GET …/files?path=${filePath}`, { path: filePath });
    }
    return await serveFile(absPath, filePath, reply, request.headers.range, textLimit);
  } catch (e) {
    return refuseRead(request, reply, e, filePath);
  }
}

// ── Channel-level file routes ──────────────────────────────────────────

export function registerChannelFileRoutes(
  app: FastifyInstance,
  root: string,
  options: FileReadOptions = {},
): void {
  const textLimit = options.textLimit ?? TEXT_LIMIT;
  // GET /api/channels/:channel/file/*
  app.get("/api/channels/:channel/file/*", {
    schema: {
      description: "Read a file at the channel level.",
      tags: ["editor"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { channel } = request.params as { channel: string };
    const filePath = (request.params as any)["*"] ?? "";
    const absPath = await resolveArtifactPath(root, channel, "", "", filePath);
    if (!absPath) return refuseOutsideLevel(reply, filePath, "channel");
    return serveLevelFile(request, reply, absPath, filePath, textLimit);
  });

  // PUT /api/channels/:channel/file/*
  app.put("/api/channels/:channel/file/*", {
    bodyLimit: FILE_BODY_LIMIT,
    schema: { description: "Write a file at the channel level.", tags: ["editor"] },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { channel } = request.params as { channel: string };
    const filePath = (request.params as any)["*"] ?? "";
    const levelDir = levelDirOf(root, channel, "", "");
    const absPath = resolveInside(levelDir, filePath);
    if (!absPath) return refuseOutsideLevel(reply, filePath, "channel");
    // A file is written in a channel that is there: it made the channel (#200).
    const missing = await missingIn([root], { channel });
    if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);
    const content = (request.body as any)?.content ?? (request.body as string);
    return putText(request, reply, levelDir, absPath, filePath, content, request.headers["if-match"] as string | undefined, textLimit, { root, level: "channel", params: { channel } }, (result) =>
      reply.header("X-Content-Revision", result.revision).send({ ok: true, revision: result.revision, path: filePath } satisfies LevelFileWritten));
  });
}

// ── Series-level file routes ───────────────────────────────────────────

export function registerSeriesFileRoutes(
  app: FastifyInstance,
  root: string,
  options: FileReadOptions = {},
): void {
  const textLimit = options.textLimit ?? TEXT_LIMIT;
  // GET /api/channels/:channel/series/:series/file/*
  app.get("/api/channels/:channel/series/:series/file/*", {
    schema: {
      description: "Read a file at the series level.",
      tags: ["editor"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { channel, series } = request.params as { channel: string; series: string };
    const filePath = (request.params as any)["*"] ?? "";
    const absPath = await resolveArtifactPath(root, channel, series, "", filePath);
    if (!absPath) return refuseOutsideLevel(reply, filePath, "series");
    return serveLevelFile(request, reply, absPath, filePath, textLimit);
  });

  // PUT /api/channels/:channel/series/:series/file/*
  app.put("/api/channels/:channel/series/:series/file/*", {
    bodyLimit: FILE_BODY_LIMIT,
    schema: { description: "Write a file at the series level.", tags: ["editor"] },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { channel, series } = request.params as { channel: string; series: string };
    const filePath = (request.params as any)["*"] ?? "";
    const levelDir = levelDirOf(root, channel, series, "");
    const absPath = resolveInside(levelDir, filePath);
    if (!absPath) return refuseOutsideLevel(reply, filePath, "series");
    // A file is written in a series that is there: it made the series (#200).
    const missing = await missingIn([root], { channel, series });
    if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);
    const content = (request.body as any)?.content ?? (request.body as string);
    return putText(request, reply, levelDir, absPath, filePath, content, request.headers["if-match"] as string | undefined, textLimit, { root, level: "series", params: { channel, series } }, (result) =>
      reply.header("X-Content-Revision", result.revision).send({ ok: true, revision: result.revision, path: filePath } satisfies LevelFileWritten));
  });
}
