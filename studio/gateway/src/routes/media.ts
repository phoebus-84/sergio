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
//
// It says too where the file's proxy stands, the light copy a page scrubs
// and plays a cut's draft from (ADR-0111), and where it is: a path under
// /library/, since a media element sends no header. `?part=proxy` asks for
// it and waits for none: it is made in the background (media-proxies.ts). A
// file never measured is measured first, as for any other ask.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { channelPath } from "@studio/contracts/src/layout.mjs";
import type { MediaMeasure, MediaProxy } from "@studio/contracts/bindings/ts/level-files.ts";
import { isRefusal } from "@studio/contracts/src/doors.mjs";
import { EngineFolderRefused, engineFolder } from "@studio/contracts/src/engine-folder.mjs";
import { ErrorCode, refuse } from "../errors/index.js";
import { StoreGone } from "../workspace/media-store.js";
import type { FileLevel } from "../journal/edits.js";
import { placeIn, realPathOf } from "@studio/contracts/src/file-place.mjs";
import { MEASURES_DIR, MeasureRefusal, keptFile, type KeptMeasure, type MediaMeasures } from "../workspace/media-measures.js";
import { PROXY_FILE, type MediaProxies, type ProxyStatus } from "../workspace/media-proxies.js";
import { refuseOutsideLevel, refuseRead } from "./editor.js";
import { isTextFile, levelRoot, resolveInside } from "./workspace-files.js";

const LEVELS = [
  ["channel", "/api/channels/:channel"],
  ["series", "/api/channels/:channel/series/:series"],
  ["episode", "/api/channels/:channel/series/:series/episodes/:episode"],
] as const;

const PARTS = ["poster", "sheet", "peaks", "proxy"] as const;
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

/**
 * Where the proxy of a hash is served: a path under /library/, which a client
 * signs as any other (ADR-0071). The measures' folder by its names, as the
 * mount serves it: through no link.
 */
export function proxyUrl(project: string, hex: string): string {
  return `/library/${[project, ...MEASURES_DIR.split(path.sep), hex, PROXY_FILE].map(encodeURIComponent).join("/")}`;
}

/** Where a proxy stands, as a client reads it: its address whenever one can be, made or not. */
function proxyOf(project: string, hex: string, status: ProxyStatus): MediaProxy {
  return {
    state: status.state,
    url: status.state === "none" ? null : proxyUrl(project, hex),
    ...(typeof status.progress === "number" ? { progress: status.progress } : {}),
    ...(status.reason ? { reason: status.reason } : {}),
  };
}

/** The answer, from what is kept: the addresses of what the kind has. */
function answerOf(params: LevelParams, filePath: string, kept: KeptMeasure, proxy: MediaProxy): MediaMeasure {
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
    proxy,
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

export function registerMediaRoutes(app: FastifyInstance, options: { root: string; measures: MediaMeasures; proxies: MediaProxies }): void {
  const { root, measures, proxies } = options;

  for (const [level, prefix] of LEVELS) {
    app.get(`${prefix}/media/*`, {
      schema: {
        description: `What a client needs to draw a file of the ${level} small: its kind, length, size, rate, sound and bytes, and the addresses of its poster, sheet and peaks (MediaMeasure); ?part=poster|sheet|peaks is one of those. Measured at the first ask and kept by the file's hash. It says where the file's proxy stands, the light copy a page scrubs (MediaProxy, ADR-0111); ?part=proxy asks for it and is answered without waiting for it, once the file is measured (202 while it waits or is made); it is made in the background.`,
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
      // The engine's own folder: one that is a link, wherever it leads, is written by nobody (ADR-0088).
      if (await engineFolder(project, ...MEASURES_DIR.split(path.sep)).then(() => false, (error: unknown) => error instanceof EngineFolderRefused)) {
        return refuse(reply, 409, ErrorCode.ENGINE_FOLDER, `the project's ${MEASURES_DIR.split(path.sep).join("/")} is a link, or a file, where the engine keeps its work: no measure is kept there. Take it away in the project's own folder on the disk, outside the application, whose routes do not write there; then ask again: the engine makes the folder itself`, { path: filePath });
      }
      try {
        // Kept under the cache folder's real place: what lies under it is then never followed through a link.
        const realStore = await realPathOf(store);
        // Made by the first measure kept there (media-store.ts), never here: a project that went meanwhile is not made again.
        const media = !isTextFile(place.real);
        const hex = await measures.hashOf(place.real, signal);
        // Tagged by the file's hash, and the part: a client keeps it, and asks whether it still holds.
        const tag = `W/"${hex}${part ? `-${part}` : ""}"`;
        const unchanged = () => reply.code(304).header("ETag", tag).header("Cache-Control", "private, no-cache").send();
        const asked = tagged(request.headers["if-none-match"], tag);
        // Read from what is kept, which measures nothing while it stands: a tag is answered only of a measure that is there.
        const { measure, dir } = await measures.measure(place.real, realStore, { media, signal, hash: hex });
        const wanted = { root, file: place.real, store: realStore, hex, measure, name: filePath, project: params.channel };
        if (part === "proxy") {
          // Asked for, and answered where it stands: no request waits for FFmpeg.
          const status = await proxies.ask(wanted);
          const answer = proxyOf(params.channel, hex, status);
          reply.header("Cache-Control", "no-store");
          // Accepted, while it waits or is made; where it stands, otherwise.
          return status.state === "queued" || status.state === "making" ? reply.code(202).send(answer) : reply.code(200).send(answer);
        }
        if (!part) {
          // Said, never asked for, by a measure. Where the proxy stands is in the tag: a client that kept the answer learns when it moved.
          const proxy = proxyOf(params.channel, hex, await proxies.status(wanted));
          const moved = proxy.state === "none" || proxy.state === "absent" ? "" : `-${proxy.state}${proxy.progress === undefined ? "" : Math.round(proxy.progress * 100)}`;
          const whole = `W/"${hex}${moved}"`;
          if (tagged(request.headers["if-none-match"], whole)) return reply.code(304).header("ETag", whole).header("Cache-Control", "private, no-cache").send();
          return reply.header("ETag", whole).header("Cache-Control", "private, no-cache").send(answerOf(params, filePath, measure, proxy));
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
        // The store may not be written now: said as every refusal of the doors is (errors/middleware.ts).
        if (isRefusal(error)) throw error;
        if (error instanceof StoreGone) return refuse(reply, 409, ErrorCode.FILE_BUSY, `${filePath} was not measured: the project was moved, or its cache taken away, meanwhile. Try again`, { path: filePath });
        return refuseRead(request, reply, error, filePath);
      }
    });
  }
}
