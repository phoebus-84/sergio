// ---------------------------------------------------------------------------
// A file of a level, measured to be drawn small (#220, ADR-0081)
// ---------------------------------------------------------------------------
// `GET {level}/media/*` answers what a timeline or a grid needs of any file of
// a channel, a series or an episode (a film's units are reached as episodes):
// its kind, length, size, rate, whether it has sound, its bytes, and where to
// fetch its poster, its sheet and the peaks of its sound. `?part=poster`,
// `?part=sheet` and `?part=peaks` are those. The file is found as the file
// route finds it, and refused as it refuses: a path out of the level, by its
// text or through a link, 403; a file that is not there 404.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { channelPath } from "@studio/contracts/src/layout.mjs";
import type { MediaMeasure } from "@studio/contracts/bindings/ts/level-files.ts";
import { ErrorCode, refuse } from "../errors/index.js";
import type { FileLevel } from "../journal/edits.js";
import { placeIn, realPathOf } from "@studio/contracts/src/file-place.mjs";
import { MEASURES_DIR, MeasureRefusal, keptFile, type KeptMeasure, type MediaMeasures } from "../workspace/media-measures.js";
import { refuseOutsideLevel, refuseRead } from "./editor.js";
import { isTextFile, levelRoot, resolveInside } from "./workspace-files.js";

const LEVELS = [
  ["channel", "/api/channels/:channel"],
  ["series", "/api/channels/:channel/series/:series"],
  ["episode", "/api/channels/:channel/series/:series/episodes/:episode"],
] as const;

const PARTS = ["poster", "sheet", "peaks"] as const;
type Part = (typeof PARTS)[number];

interface LevelParams {
  channel: string;
  series?: string;
  episode?: string;
  "*"?: string;
}

/** Whether a path names a dot file or goes through a dot folder (`..` is no name: it is refused as leading out). */
const throughDotName = (names: readonly string[]): boolean => names.some((name) => name.startsWith(".") && name !== "." && name !== "..");

/**
 * A dot file, or one in a dot folder (`.git`, `.cache`, …), is no file of a
 * level to a client: answered as one that is not there, so its being there
 * is not told either, as the library's mount answers it.
 */
function refuseHidden(reply: FastifyReply, filePath: string): FastifyReply {
  return refuse(reply, 404, ErrorCode.NOT_FOUND, `No such file: ${filePath}`, { path: filePath });
}

/**
 * Whether an `If-None-Match` names `tag`, compared weakly as RFC 9110 says
 * for it: the tags are weak, since a measure made again holds the same
 * values with another time.
 */
function tagged(header: string | string[] | undefined, tag: string): boolean {
  if (header === undefined) return false;
  const bare = (value: string) => value.trim().replace(/^W\//, "");
  return [header].flat().join(",").split(",").some((value) => value.trim() === "*" || bare(value) === bare(tag));
}

/** The level's route as the request named it, each name encoded: where the answer's addresses start. */
function levelUrl(params: LevelParams): string {
  const e = encodeURIComponent;
  return `/api/channels/${e(params.channel)}${params.series !== undefined ? `/series/${e(params.series)}` : ""}${params.episode !== undefined ? `/episodes/${e(params.episode)}` : ""}`;
}

/** The answer, from what is kept: the addresses of what the kind has. */
function answerOf(params: LevelParams, filePath: string, kept: KeptMeasure): MediaMeasure {
  const at = `${levelUrl(params)}/media/${filePath.split("/").map(encodeURIComponent).join("/")}`;
  return {
    path: filePath,
    hash: kept.hash,
    kind: kept.kind,
    bytes: kept.bytes,
    durationSeconds: kept.durationSeconds,
    width: kept.width,
    height: kept.height,
    fps: kept.fps,
    hasSound: kept.hasSound,
    posterUrl: kept.poster ? `${at}?part=poster` : null,
    sheetUrl: kept.kind === "film" && kept.durationSeconds ? `${at}?part=sheet` : null,
    peaksUrl: kept.peaks ? `${at}?part=peaks` : null,
    measuredAt: kept.measuredAt,
    ...(kept.reason ? { reason: kept.reason } : {}),
  };
}

/**
 * A measure that could not be given, in the one shape. A client that went
 * away is answered nothing: its connection is closed, and no other client is
 * ever handed its going.
 */
function refuseMeasure(reply: FastifyReply, error: MeasureRefusal, filePath: string): FastifyReply {
  if (error.code === "tools-missing") return refuse(reply, 503, ErrorCode.FFMPEG_UNAVAILABLE, error.message, { path: filePath });
  if (error.code === "timed-out") return refuse(reply, 503, ErrorCode.MEASURE_TIMEOUT, `${filePath} could not be measured in time: ${error.message}`, { path: filePath });
  if (error.code === "stopping") return refuse(reply, 503, ErrorCode.GATEWAY_NOT_READY, `The gateway is stopping: ${filePath} was not measured`, { path: filePath });
  reply.hijack();
  reply.raw.destroy();
  return reply;
}

/**
 * A signal that ends when the client has gone before its answer was sent:
 * the measure it waits for is then ended too, unless someone else waits.
 */
function goneSignal(request: FastifyRequest, reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.once("close", () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  if (request.raw.socket?.destroyed) controller.abort();
  return controller.signal;
}

export function registerMediaRoutes(app: FastifyInstance, options: { root: string; measures: MediaMeasures }): void {
  const { root, measures } = options;

  for (const [level, prefix] of LEVELS) {
    app.get(`${prefix}/media/*`, {
      schema: {
        description: `What a client needs to draw a file of the ${level} small: its kind, length, size, rate, sound and bytes, and the addresses of its poster, sheet and peaks (MediaMeasure); ?part=poster|sheet|peaks is one of those. Measured at the first ask and kept by the file's hash.`,
        tags: ["editor"],
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { part: { type: "string", enum: [...PARTS] } },
        },
      },
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      // Heard first: a client may go while its file is found, stated or hashed.
      const signal = goneSignal(request, reply);
      const params = request.params as LevelParams;
      const filePath = params["*"] ?? "";
      const part = (request.query as { part?: Part }).part;
      const levelDir = levelRoot(root, level, params as { channel: string });
      if (throughDotName(filePath.split("/"))) return refuseHidden(reply, filePath);
      // Found as the file route finds a file: by the path's text, then where its links lead.
      const asked = resolveInside(levelDir, filePath);
      if (!asked) return refuseOutsideLevel(reply, filePath, level as FileLevel);
      const place = await placeIn(root, levelDir, asked);
      if (!place) return refuseOutsideLevel(reply, filePath, level as FileLevel);
      if (throughDotName(place.key.split("/"))) return refuseHidden(reply, filePath);
      try {
        const stat = await fs.stat(place.real);
        if (stat.isDirectory()) {
          return refuse(reply, 400, ErrorCode.BAD_REQUEST, `${filePath || "/"} is a folder, not a file: list it with GET …/files?path=${filePath}`, { path: filePath });
        }
        // A pipe or a device would hold the read that hashes it for good.
        if (!stat.isFile()) return refuse(reply, 400, ErrorCode.BAD_REQUEST, `${filePath} is not a regular file: it cannot be measured`, { path: filePath });
      } catch (error) {
        return refuseRead(request, reply, error, filePath);
      }

      // The measures are kept in the project the level is in, never beside the file.
      const project = channelPath(root, params.channel);
      const store = path.join(project, MEASURES_DIR);
      // A .cache that is a link out of the project would carry the measures' writes with it.
      if (!(await placeIn(root, project, store))) {
        return refuse(reply, 403, ErrorCode.FORBIDDEN, `the project's ${MEASURES_DIR.split(path.sep).join("/")} leads out of it: no measure is kept there`, { path: filePath });
      }
      try {
        // Kept under the cache folder's real place: what lies under it is then never followed through a link.
        const realStore = await realPathOf(store);
        await fs.mkdir(realStore, { recursive: true });
        const media = !isTextFile(place.real);
        const hex = await measures.hashOf(place.real, signal);
        // Tagged by the file's hash, and the part: a client keeps it, and asks whether it still holds.
        const tag = `W/"${hex}${part ? `-${part}` : ""}"`;
        const unchanged = () => reply.code(304).header("ETag", tag).header("Cache-Control", "private, no-cache").send();
        const asked = tagged(request.headers["if-none-match"], tag);
        // Read from what is kept, which measures nothing while it stands: a tag is answered only of a measure that is there.
        const { measure, dir } = await measures.measure(place.real, realStore, { media, signal, hash: hex });
        if (!part) {
          if (asked) return unchanged();
          return reply.header("ETag", tag).header("Cache-Control", "private, no-cache").send(answerOf(params, filePath, measure));
        }

        let file: string | null = null;
        if (part === "poster" && measure.poster) file = keptFile(dir, "poster");
        if (part === "peaks" && measure.peaks) file = keptFile(dir, "peaks");
        if (part === "sheet" && measure.kind === "film" && measure.durationSeconds) file = await measures.sheet(place.real, dir, measure, signal);
        if (!file) return refuse(reply, 404, ErrorCode.NOT_FOUND, `${filePath} has no ${part}: ${measure.kind === "other" ? "it is not media" : measure.kind === "film" && part === "sheet" ? "FFmpeg made none" : `it is a ${measure.kind}${part === "poster" ? " FFmpeg made no still of" : ""}`}`, { path: filePath, part });
        if (asked) return unchanged();
        // Opened before the answer starts: a part cleaned away meanwhile is
        // refused in the one shape, never a stream that fails after its headers.
        let opened: fs.FileHandle | undefined;
        let size: number;
        try {
          opened = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          size = (await opened.stat()).size;
        } catch {
          await opened?.close().catch(() => undefined);
          return refuse(reply, 404, ErrorCode.NOT_FOUND, `${filePath} has no ${part} kept any more: ask it again to measure it again`, { path: filePath, part });
        }
        return reply
          .header("Content-Type", part === "peaks" ? "application/json" : "image/jpeg")
          .header("Content-Length", size)
          .header("ETag", tag)
          .header("Cache-Control", "private, no-cache")
          .send(opened.createReadStream());
      } catch (error) {
        if (error instanceof MeasureRefusal) return refuseMeasure(reply, error, filePath);
        return refuseRead(request, reply, error, filePath);
      }
    });
  }
}
