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

import { RecordNotKept } from "@studio/contracts/src/guarded-write.mjs";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { channelPath, seriesPath, episodePath, SELF, workspacePath } from "@studio/contracts/src/layout.mjs";
import { resolvePresentation } from "@studio/contracts/src/presentation.mjs";
import { UiIgnore } from "../workspace/uiignore.js";
import { isSessionRecord } from "../agent/session-record.js";
import { engineRecordAt } from "@studio/contracts/src/engine-records.mjs";
import type { Looks } from "@studio/contracts/src/guarded-names.mjs";
import { recordTouched, placeIn, realPathOf, type RecordHit } from "@studio/contracts/src/file-place.mjs";
import { EventBus, createEvent } from "../events/bus.js";
import { GatewayError, ErrorCode, correlationFor, refuse, withoutLibraryPlace } from "../errors/index.js";
import { refuseRead } from "./editor.js";
import { isEngineOnly } from "@studio/contracts/src/path-guard.mjs";
import { missingIn } from "../workspace/filesystem-service.js";
import { filesSent } from "../lib/multipart-files.js";
import { FILE_BODY_LIMIT, TEXT_LIMIT } from "../lib/text-limit.js";
import { parseRange } from "../lib/range.js";
import { historyOf, originOf, unitOfLevel } from "../journal/edits.js";
import { linkedSettingsOf, refuseToAgent, refusedMove, refusedToAgent } from "../journal/operator-files.js";
import { REQUESTS_DIR, STAGING_DIR } from "@studio/contracts/src/engine-records.mjs";
import { isWriteTemporary, temporaryOf } from "@studio/contracts/src/write-temporary.mjs";
import { listRevisions, noLongerKept, revisionFile } from "@studio/contracts/src/file-revisions.mjs";
import {
  deleteFile, makeFolder, moveFile, putBackLeft, restoreFile, revisionOf, writeFiles, type FileHistory, type FileRefusal, type FilesWritten, type Stale, type StepStopped, type WrittenFile,
} from "@studio/contracts/src/file-history.mjs";
import type { SetJobNoted } from "@studio/contracts/src/set-jobs.mjs";
import type {
  FileCreated, FileDeleted, FileEntry, FileMoved, FilesUploaded, FileWritten, LevelListing, RevisionList, RevisionRestored,
} from "@studio/contracts/bindings/ts/level-files.ts";
import { settingsNow } from "@studio/contracts/src/budget-said.mjs";

export type Level = "channel" | "series" | "episode";

/** Entry in a directory listing: FileEntry of level-files.schema.json (#191). */
export type { FileEntry };

const TEXT_EXT = new Set([
  ".md", ".txt", ".yaml", ".yml", ".json", ".jsonl", ".srt", ".vtt",
  ".ts", ".js", ".mjs", ".py", ".sh", ".css", ".html", ".xml", ".csv",
  // A piece of music written as code (ADR-0053).
  ".strudel",
]);

/** The type of a file by its name's end. One added here is sent as it is only if lib/answer-headers.ts knows it: a test holds the two together. */
export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".md": "text/markdown", ".txt": "text/plain", ".yaml": "text/yaml",
  ".yml": "text/yaml", ".json": "application/json", ".jsonl": "application/jsonl",
  ".srt": "text/plain", ".vtt": "text/vtt", ".csv": "text/csv", ".strudel": "text/x-strudel",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
  // A mesh, its materials, a rig, points and a Gaussian splat: what a page's own 3D code reads.
  ".obj": "model/obj", ".mtl": "model/mtl", ".fbx": "model/x-fbx", ".ply": "model/x-ply", ".spz": "model/x-spz",
  // Blender's own file, which no page opens: a type of its own, and not a model's.
  ".blend": "application/x-blender",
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
  return revisionOf(content);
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

/** What a write of a file's text did. */
export type TextWrite<R = never> = ({ outcome: "written" } & WrittenFile) | Exclude<FilesWritten<R>, { outcome: "written" }>;

export interface TextWriteOptions<R = never> {
  /** Asked under the file's lock, with the look at the library and where the file is written: what it answers stops the write, unless null. */
  allow?: (at: { looks: Looks; real: string }) => R | null | Promise<R | null>;
  /** Where the write is said and by whom; the library's root is in it. */
  history: FileHistory;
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
 * (#211): at most the limit of a text, and as every change of a file is made
 * (contracts file-history.mjs, ADR-0084): one at a time per real file,
 * refused when the file moved on from `expected`, keeping what it replaces,
 * and said in the unit's journal.
 */
export async function writeText<R = never>(target: string, content: Buffer, options: TextWriteOptions<R>): Promise<TextWrite<R>> {
  const { allow } = options;
  const result = await writeFiles(options.history, [{
    path: target,
    named: options.named ?? path.basename(target),
    content,
    // Without a revision there is no guard: null, "nothing there", is a restore's to ask.
    expected: options.expected ?? undefined,
    limit: options.limit ?? TEXT_LIMIT,
    create: options.create,
  }], { allow: allow && (({ looks, files }) => allow({ looks, real: files[0]!.real })) });
  return result.outcome === "written" ? { outcome: "written", ...result.files[0]! } : result;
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
    message: hit.reader === undefined
      ? `${hit.path} is ${RECORD_NAMES[hit.record]}, which only the engine writes: it can be read here, not changed.${RECORD_WAY_OUT[hit.record] ?? ""} Nothing was changed`
      : `${hit.path} is, or is on the way to, what ${hit.reader || "the library"} reads through a link as ${RECORD_NAMES[hit.record]}, which only the engine writes: change that link first, by hand, and then this. Nothing was changed`,
    details: { path: hit.path, record: hit.record },
  });
  return reply.status(error.statusCode).send(error.toJSON());
}

/** The routes that read or change a file by the path a request gives: a level's, whatever the level. */
const BY_PATH = /\/(?:files|file\/\*|upload|move|revisions\/restore)$/;

/** Why nothing can be at a path of a level, by the name it was asked by; null where something may be. Asked of the disk, which says how long a name of its own can be; `isRead`, of what is there and not of a link at it. */
async function whyNoPath(level: string, name: string, isRead = false): Promise<string | null> {
  if (name.includes("\0")) return "a name has a character in it that none can have";
  const at = path.resolve(level, name.replace(/^\/+/, ""));
  const said = async (place: string): Promise<string | undefined> => (isRead ? fs.stat(place) : fs.lstat(place)).then(() => undefined, (error: NodeJS.ErrnoException) => error.code);
  const whole = await said(at);
  if (whole === "ELOOP") return "it goes through a symbolic link that leads to itself";
  // In a folder that is not there, a name too long is told only by itself.
  const names = whole === "ENOENT" ? path.relative(level, at).split(path.sep) : [];
  for (const code of [whole, ...await Promise.all(names.map((each) => said(path.join(level, each))))]) if (code === "ENAMETOOLONG") return "it is longer than a name, or a path, can be";
  return null;
}

/** A name as it is said in a refusal: one that is too long is not said whole. */
const inShort = (name: string): string => (name.length > 200 ? `${name.slice(0, 200)}…` : name).replaceAll("\0", "\uFFFD");

/** Refuse a path where there can be nothing: to make something there is a wrong request, and what is looked for there is not there. */
const refuseNoPath = (reply: FastifyReply, name: string, why: string, isLookedFor = false): FastifyReply => fail(reply, isLookedFor ? 404 : 400, isLookedFor ? "NOT_FOUND" : "BAD_REQUEST", noPathSaid(name, why));
const noPathSaid = (name: string, why: string): string => `There can be no file at ${inShort(name)}: ${why}. Nothing was read or changed`;

/**
 * Hold every path of a level that a request names, in its address, its query
 * or its body, out of the folders only the engine reads (ADR-0103): by where
 * the path is, and by where it leads. One hook for every route, so that one
 * added is held without asking. After the hooks that say who asks and hold the
 * unit's names.
 */
export function registerUnreadGuard(app: FastifyInstance, root: string): void {
  app.addHook("preHandler", async (request, reply) => {
    const params = (request.params ?? {}) as Record<string, string | undefined>;
    const { channel, series, episode, film, scene, shot } = params;
    if (!channel && !film) return; // the library's mount serves no dot folder at all
    const said = [request.query, request.body].filter((from): from is Record<string, unknown> => from !== null && typeof from === "object");
    const inLevel = [params["*"], ...said.flatMap(({ path: at, from, to, within }) => [at, from, to, within])];
    // Footage is named by its place on the machine.
    const onMachine = said.flatMap(({ files }) => (Array.isArray(files) ? files : []));
    let level: string;
    try {
      level = workspacePath(root, film ? { channel: film, series: scene ?? SELF, episode: shot ?? SELF } : { channel, series, episode });
    } catch {
      return; // a unit the layout cannot place is its route's to refuse
    }
    const isPath = (name: unknown): name is string => typeof name === "string" && name !== "" && !name.includes("\0");
    const places = [...inLevel.filter(isPath).map((name) => ({ name, at: path.resolve(level, name.replace(/^\/+/, "")) })), ...onMachine.filter(isPath).map((name) => ({ name, at: path.resolve(name) }))];
    const library = await realPathOf(path.resolve(root));
    for (const { name, at } of places) {
      if (!isEngineOnly(path.resolve(root), at) && !isEngineOnly(library, await realPathOf(at))) continue;
      return refuse(reply, 403, ErrorCode.ENGINE_RECORD, `${withoutLibraryPlace(name, root)} is ${RECORD_NAMES.requests}, which only the engine reads and writes. Nothing was read or changed`, { path: withoutLibraryPlace(name, root), record: "requests" });
    }
    const url = request.routeOptions.url ?? "", isRead = request.method === "GET";
    if (!BY_PATH.test(url) || (isRead && params["*"] === undefined)) return;
    const { from } = (request.body ?? {}) as { from?: unknown };
    for (const name of inLevel) {
      // A path out of the level is refused as that, by its route.
      const at = typeof name === "string" ? resolveInside(level, name) : null;
      if (at === null || typeof name !== "string") continue;
      const why = await whyNoPath(level, name, isRead);
      if (why === null) continue;
      // What is not to be changed there is said first, as of any other path.
      const hit = isRead ? null : await recordTouched(level, at, inShort(name)).catch(() => null);
      if (hit) return refuseRecord(reply, hit);
      const held = isRead ? null : await refusedToAgent(root, request, [{ absolute: at, after: "", named: inShort(name) }]).catch(() => null);
      if (held) return refuseToAgent(reply, held);
      return refuseNoPath(reply, name, why, isRead || request.method === "DELETE" || url.endsWith("/restore") || (url.endsWith("/move") && name === from));
    }
  });
}

const RECORD_NAMES: Record<RecordHit["record"], string> = {
  journal: "a unit's journal",
  "agent-session": "a unit's record of its session with the agent",
  "sheet-review": "the signed review of a layout sheet",
  reference: "a reference's signed approval or withdrawal",
  "reference-snapshot": "in a reference's frozen snapshot, which its signed approval binds",
  "reference-source": "a render, or its report, that a reference of the series names and binds",
  revisions: "in the store of a file's earlier contents",
  locks: "in the folder of the locks its writers hold",
  steps: "the note of a step of several files that is being made, or was stopped (ADR-0106)",
  turns: "in the note of the unit's files that the agent's turn in progress is told from",
  staging: "in the folder where the unit's tools at work make things",
  pairings: "among the library's proven pairings, which a person's approval alone makes",
  rentals: "among what is kept of the library's rented machines: what runs, what was approved and what each cost",
  requests: "in the folder of the keys of the requests that started work here",
  "place-set": "the record of a 3D set, which the tools that make its steps write",
  "place-jobs": "in the folder of the jobs that the 3D sets of places here have at a provider",
  "media-copies": "in the folder of what is measured of the files and of their light copies",
  "cut-history": "in the folder of the cuts that a unit's cut replaced, which an undo puts back",
  "cut-work": "what is kept of a unit's cut while it is written or rendered",
  sections: "in the folder where what each file of an episode's sections was made from is recorded",
  "render-cache": "in the folder of the pieces and pictures kept of a unit's renders, which the next ones are made from",
};

/** What a person can do instead, where there is something: said after the refusal. */
const RECORD_WAY_OUT: Partial<Record<RecordHit["record"], string>> = {
  "render-cache": " To have its room back, take the folder away on the disk, outside the application: what it holds is made again when it is missing, for no money.",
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

/**
 * What a change of a file was refused for, answered: the refusals every
 * change has in common (contracts file-history.mjs). `expected` is the state
 * the request asked, said in a conflict.
 */
export function refuseChange(reply: FastifyReply, refusal: FileRefusal, expected: string | readonly string[] | null = null): FastifyReply {
  switch (refusal.outcome) {
    case "record": return refuseRecord(reply, refusal.hit);
    case "outside": return refuseOutside(reply, refusal.path);
    case "stale": return refuseStale(reply, refusal.path, expected, refusal.stale);
    case "not-a-file": return notAFile(reply, refusal.path, refusal.written);
    case "busy": {
      const written = refusal.written?.map((file) => file.path) ?? [];
      const made = written.length > 0 ? `${written.join(", ")} was written before it, and nothing else was changed` : "nothing was changed";
      return refuse(reply, 409, ErrorCode.FILE_BUSY, refusal.why && written.length === 0 ? refusal.why : `${refusal.path} is being changed by another request or process and did not come free: ${made}, try again`, { path: refusal.path, ...(written.length > 0 ? { written } : {}) });
    }
    case "overlap": return refuse(reply, 400, "BAD_REQUEST", refusal.path === refusal.other
      ? `${refusal.path} is named twice: nothing was written`
      : `${refusal.path} and ${refusal.other} cannot both be written: they are one file, or one is a folder the other is in. Nothing was written`, { path: refusal.path, other: refusal.other });
    case "no-unit": return refuse(reply, 404, ErrorCode.UNIT_NOT_FOUND, "The unit is not in the library");
  }
}

/** Whether the episode a note names, `<channel>/<series>/<episode>`, is in the library. */
function isUnitThere(root: string, unit: string): boolean {
  const [channel, series, episode] = unit.split("/") as [string, string, string];
  try {
    return existsSync(episodePath(root, channel, series, episode));
  } catch {
    return false; // no unit's name
  }
}

/** A folder with the 3D set of a job that is noted by the folder's name (ADR-0138): said with what frees it, which a person does by the same tool as Sergio. */
function refuseSetJob(root: string, reply: FastifyReply, relative: string, { set, step, by }: SetJobNoted) {
  const [, location, , name] = set.split("/");
  const close = (how: string) => `pva_location_sets { "cancel": { "location": "${location}", "set": "${name}", ${how} } }`;
  const isGone = by !== null && !isUnitThere(root, by);
  const where = by && !isGone ? `at the episode ${by}` : isGone ? "at any episode that sees the place" : "at the film, or at an episode that sees the place";
  const run = `a person runs it ${where}, with POST {unit}/tool-runs, or asks Sergio`;
  return refuse(reply, 409, ErrorCode.SET_JOB_UNDER_WAY, step === null
    ? `Whether the 3D set ${set} has a job under way is not known, since the note of it cannot be read: ${relative} is not moved or deleted. A person looks at the provider's own list of jobs, and then lets the set go: ${close('"free": true')}, which a person alone runs ${where}, with POST {unit}/tool-runs. Nothing was changed`
    : `The 3D set ${set} has a job under way (${step}${by ? `, asked for by ${by}${isGone ? ", which is gone" : ""}` : ""}), noted by its name: ${relative} is not moved or deleted, or that step would be paid again. Collect it by asking for the step again, or stop it: ${close(`"step": "${step}"`)}, and with "giveUp": true when it cannot be stopped; ${run}. Then ask for this again. Nothing was changed`,
  { path: relative, set, step, askedBy: by });
}

/** An earlier content that was kept and is not any more (ADR-0094): said with when, for a history to show it. */
const refuseNotKept = (reply: FastifyReply, relative: string, id: string, droppedAt: string | null) =>
  refuse(reply, 410, ErrorCode.REVISION_NOT_KEPT, `This version of ${relative} is no longer kept${droppedAt ? `: a person freed its space on ${droppedAt.slice(0, 10)}` : ""}. Nothing was changed`, { path: relative, id, droppedAt });

/** What of a step was made before it stopped, as an answer says it: a client told nothing would take the whole as undone. */
const madeBefore = (written: readonly { path: string }[] = []) => (written.length > 0 ? `: ${written.map((file) => file.path).join(", ")} was written before it, and nothing else was changed` : "");

const notAFile = (reply: FastifyReply, relative: string, written: readonly { path: string }[] = []) =>
  refuse(reply, 400, "BAD_REQUEST", `Not a file's path: ${relative} names a folder, or goes through a file${madeBefore(written)}`,
    written.length > 0 ? { path: relative, written: written.map((file) => file.path) } : undefined);

// ── Listing ─────────────────────────────────────────────────────────────────

/** How a file asks to be shown, as its entry in a listing says it. */
function presentationOf(contentType: string | null): FileEntry["presentation"] {
  const { viewer, actions } = resolvePresentation(contentType);
  return { viewer, actions: [...actions] };
}

/** Names that are never content and are hidden from listings. */
const HIDDEN = new Set([".DS_Store", ".workspace", ".revisions", STAGING_DIR, REQUESTS_DIR]);


export interface Listing {
  entries: FileEntry[];
  /** How many entries the .uiignore rules matched (a folder counts once, not its contents). */
  ignored: number;
  /** What deletes killed midway, or under way, moved to a hidden name: absolute paths. */
  removing: string[];
}

/**
 * The entries under `dir`, but for the names the engine writes and deletes
 * through (contracts write-temporary.mjs). Those the .uiignore rules match are left out, or,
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
  const removing: string[] = [];
  let ignoredCount = 0;

  async function walk(current: string, rules: UiIgnore): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (HIDDEN.has(entry.name) || isSessionRecord(current, entry.name) || (path.basename(current) === ".cache" && engineRecordAt([".cache", entry.name]) === "turns")) continue;
      const abs = path.join(current, entry.name);
      if (isWriteTemporary(entry.name)) {
        if (temporaryOf(entry.name)?.what === "removing") removing.push(abs);
        continue;
      }
      const rel = path.relative(levelDir, abs).split(path.sep).join("/");
      let stat;
      try {
        stat = await fs.stat(abs);
      } catch {
        continue;
      }
      const isDir = entry.isDirectory();
      const ignored = await rules.isIgnored(abs, isDir);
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
  return { entries: out, ignored: ignoredCount, removing };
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
    const list = () => listDirectory(target, levelDir, query.recursive === "true", rules, showIgnored);
    let listing = await list();
    // What a delete killed midway left hidden is put back, and shown (ADR-0084).
    let back = false;
    for (const hidden of listing.removing) {
      back = (await putBackLeft(historyOf(root, levelDir, unitFor(request), request), hidden).catch((error: Error) => {
        request.log.warn(`what a delete left at ${hidden} could not be put back: ${error.message}`);
        return false;
      })) || back;
    }
    if (back) listing = await list();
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

    // A folder, and a file, are made where the path really leads, and not
    // through a link out of the level: a create wrote through one (#211).
    if (body.kind === "directory") {
      const result = await makeFolder(historyOf(root, levelDir, unit, request), {
        path: target, named: body.path,
        allow: ({ looks }) => refusedToAgent(root, request, [{ absolute: target, after: null, folder: true, named: body.path }], looks),
      });
      if (result.outcome === "refused") return refuseToAgent(reply, result.refusal);
      if (result.outcome === "exists") return exists();
      if (result.outcome !== "made") return refuseChange(reply, result);
      const made: FileCreated = { path: body.path, kind: "directory" };
      return reply.status(201).send(made);
    }

    const content = Buffer.from(body.content ?? "", "utf-8");
    // What a held cut stands on is a person's (ADR-0073), wherever the path really leads.
    const result = await writeText(target, content, {
      history: historyOf(root, levelDir, unit, request), limit: textLimit, create: true, named: body.path,
      allow: ({ looks, real }) => refusedToAgent(root, request, [{ absolute: target, after: content, named: body.path }, { absolute: real, after: content, named: body.path }], looks),
    });
    if (result.outcome === "refused") return refuseToAgent(reply, result.refusal);
    if (result.outcome === "too-large") return refuseTooLarge(reply, body.path, result.size, result.limit);
    if (result.outcome === "exists") return exists();
    if (result.outcome !== "written") return refuseChange(reply, result);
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

    // A `dir` field may precede the files to place them in a subdirectory.
    // Every file is read before any is written, so that one refused (a
    // person's file, ADR-0073) leaves none of the others written.
    const sent = await filesSent(request, async (dir, name) => {
      const rel = path.posix.join(dir, path.basename(name));
      const abs = resolveInside(levelDir, rel);
      if (!abs) throw new GatewayError({ code: ErrorCode.FORBIDDEN, message: `Path escapes the workspace: ${rel}`, correlationId: correlationFor(request) });
      const why = await whyNoPath(levelDir, rel);
      if (why !== null) throw new GatewayError({ code: ErrorCode.BAD_REQUEST, message: noPathSaid(rel, why), correlationId: correlationFor(request) });
      return { rel, abs };
    });
    const files = sent.map(({ place, bytes }) => ({ ...place, buffer: bytes }));
    if (!files.length) return fail(reply, 400, "BAD_REQUEST", "No files in the request");
    // One step: every file decided before any is written, under all their
    // locks (#251), each keeping what it replaces (ADR-0084).
    let result;
    try {
      result = await writeFiles(historyOf(root, levelDir, unit, request), files.map(({ rel, abs, buffer }) => ({
        path: abs, named: rel, content: buffer, change: "uploaded" as const,
      })), {
        allow: ({ looks, files: at }) => refusedToAgent(root, request, files.flatMap(({ rel, abs, buffer }, i) => [abs, at[i]!.real].map((absolute) => ({ absolute, after: buffer, named: rel }))), looks),
      });
    } catch (error) {
      const step = (error as StepStopped).step;
      if (!step || step.written.length === 0) throw error;
      request.log.error(error);
      return refuse(reply, 500, ErrorCode.INTERNAL, `${error instanceof RecordNotKept ? error.message : `${step.path} could not be written`}${madeBefore(step.written)}`, { path: step.path, written: step.written.map((file) => file.path) });
    }
    if (result.outcome === "refused") return refuseToAgent(reply, result.refusal);
    if (result.outcome === "exists" || result.outcome === "too-large") return notAFile(reply, result.path);
    if (result.outcome !== "written") return refuseChange(reply, result);
    const answer: FilesUploaded = { level, uploaded: result.files.map(({ path: file, size }) => ({ path: file, size })) };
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

    const result = await moveFile(historyOf(root, levelDir, unit, request), {
      from, to, namedFrom: body.from, namedTo: body.to,
      // What a held cut stands on is a person's (ADR-0073): moved from, or to.
      allow: ({ looks }) => refusedMove(root, request, from, to, (absolute) => path.relative(levelDir, absolute).split(path.sep).join("/"), looks),
    });
    if (result.outcome === "missing") return fail(reply, 404, "NOT_FOUND", `No such path: ${body.from}`);
    if (result.outcome === "exists") return fail(reply, 409, "CONFLICT", `Already exists: ${body.to}`);
    if (result.outcome === "inside-itself") return refuse(reply, 400, "BAD_REQUEST", `${result.path} cannot be moved into itself: ${result.other} is inside it. Nothing was changed`, { path: result.path, other: result.other });
    if (result.outcome === "leads-nowhere") return refuse(reply, 400, "BAD_REQUEST", `${result.path} goes through a link that leads to nothing: nothing can be put there. Nothing was changed`, { path: result.path });
    if (result.outcome === "refused") return refuseToAgent(reply, result.refusal);
    if (result.outcome === "set-job") return refuseSetJob(root, reply, result.path, result.job);
    if (result.outcome !== "moved") return refuseChange(reply, result);
    const linked = originOf(request) === "human" && result.directory ? linkedSettingsOf(root, levelDir, from, to) : [];
    const answer: FileMoved = { from: body.from, to: body.to, ...(linked.length > 0 ? { linkedSettings: linked } : {}) };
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
    const result = await writeText(target, content, {
      history: historyOf(root, levelDir, unit, request), expected: body.expectedRevision, limit: textLimit, named: relative,
      allow: ({ looks, real }) => refusedToAgent(root, request, [{ absolute: target, after: content, named: relative }, { absolute: real, after: content, named: relative }], looks),
    });
    if (result.outcome === "refused") return refuseToAgent(reply, result.refusal);
    if (result.outcome === "too-large") return refuseTooLarge(reply, relative, result.size, result.limit);
    if (result.outcome === "exists") return notAFile(reply, relative);
    if (result.outcome !== "written") return refuseChange(reply, result, body.expectedRevision);
    announceWrite(bus, level, request.params as { channel: string }, result.key, result.revision, result.size);
    const answer: FileWritten = { path: relative, revision: result.revision, previousRevision: result.previous?.id ?? null };
    return reply.header("X-Content-Revision", result.revision).send(answer);
  });

  // ── Revisions ─────────────────────────────────────────────────────────
  app.get(`${prefix}/revisions`, {
    schema: {
      description: `List stored versions of a file at the ${level} level; contentAvailable says whether each is still kept. With id, its bytes, or the range of them asked, or 410 REVISION_NOT_KEPT when it is no longer.`,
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
      // Opened at once: a version dropped after is read to its end all the same.
      const stored = await revisionFile(store, query.id);
      let bytes: fs.FileHandle | null = null;
      try {
        bytes = stored && await fs.open(stored.file, "r");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return refuseRead(request, reply, error, query.path);
      }
      if (!stored || !bytes) {
        const dropped = await noLongerKept(store, query.id);
        if (dropped) return refuseNotKept(reply, query.path, query.id, dropped.droppedAt);
        return fail(reply, 404, "NOT_FOUND", `No such revision: ${query.id}`);
      }
      const type = contentTypeFor(query.path)
        ?? (isTextFile(query.path) ? "text/plain; charset=utf-8" : "application/octet-stream");
      // A clip among the kept is played from the middle as one in place is.
      const range = parseRange(request.headers.range, stored.size);
      if (range === "unsatisfiable") {
        await bytes.close();
        reply.header("content-range", `bytes */${stored.size}`);
        return refuse(reply, 416, ErrorCode.RANGE_NOT_SATISFIABLE, `This version of ${query.path} is ${stored.size} bytes: the range asked starts past its end.`, { size: stored.size });
      }
      reply.header("content-type", type).header("accept-ranges", "bytes");
      if (!range) return reply.header("content-length", String(stored.size)).send(bytes.createReadStream());
      return reply.status(206)
        .header("content-range", `bytes ${range.start}-${range.end}/${stored.size}`)
        .header("content-length", String(range.end - range.start + 1))
        .send(bytes.createReadStream({ start: range.start, end: range.end }));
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

    const { path: relative, id, expectedRevision } = body;
    const result = await restoreFile(historyOf(root, levelDir, unitFor(request), request), {
      path: target, named: relative, id, expected: expectedRevision,
      // What a held cut stands on is a person's (ADR-0073): the text it would hold is the kept one.
      allow: ({ kept, real, looks }) => {
        const after = () => settingsNow(kept) ?? "";
        return refusedToAgent(root, request, [{ absolute: target, after, named: relative }, { absolute: real, after, named: relative }], looks);
      },
    });
    if (result.outcome === "refused") return refuseToAgent(reply, result.refusal);
    if (result.outcome === "unknown") return fail(reply, 404, "NOT_FOUND", `No such revision: ${id}`);
    if (result.outcome === "not-kept") return refuseNotKept(reply, relative, id, result.droppedAt);
    if (result.outcome === "damaged") {
      return refuse(reply, 409, ErrorCode.REVISION_DAMAGED, `The kept version is damaged: its bytes are not those that were kept as ${id}. Nothing was changed`, { path: relative, id });
    }
    if (result.outcome !== "restored") return refuseChange(reply, result, expectedRevision);

    // The pre-restore content is itself kept, so this is undoable.
    const answer: RevisionRestored = { path: relative, restored: id, previous: result.previous?.id ?? null };
    return reply.send(answer);
  });

  // ── Delete ────────────────────────────────────────────────────────────
  app.delete(`${prefix}/files`, {
    preHandler: unitThere,
    schema: {
      description: `Delete a file or directory at the ${level} level. With expectedRevision, only the file at that revision: refused with 409 when it moved on.`,
      tags: ["workspace"],
    },
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const query = request.query as { path?: string; recursive?: string; expectedRevision?: unknown };
    if (!query?.path) return fail(reply, 400, "BAD_REQUEST", "path is required");
    // A guard that guards nothing is refused, never a delete with none.
    const expected = query.expectedRevision;
    if (expected !== undefined && (typeof expected !== "string" || !/^[0-9a-f]{16}$/.test(expected))) {
      return fail(reply, 400, "BAD_REQUEST", "expectedRevision is a file's revision: 16 hexadecimal digits");
    }

    const levelDir = dirFor(request);
    const target = resolveInside(levelDir, query.path);
    if (!target) return fail(reply, 403, "FORBIDDEN", "Path escapes the workspace");
    const relative = query.path;
    const result = await deleteFile(historyOf(root, levelDir, unitFor(request), request), {
      path: target, named: relative, expected, recursive: query.recursive === "true",
      // What a held cut stands on is a person's (ADR-0073): the file, or any under the folder.
      allow: ({ looks }) => refusedMove(root, request, target, null, (absolute) => path.relative(levelDir, absolute).split(path.sep).join("/") || relative, looks),
    });
    switch (result.outcome) {
      case "deleted": return reply.send({ path: relative, deleted: true } satisfies FileDeleted);
      case "refused": return refuseToAgent(reply, result.refusal);
      case "set-job": return refuseSetJob(root, reply, result.path, result.job);
      case "root": return fail(reply, 403, "FORBIDDEN", "Refusing to delete the workspace root");
      case "missing": return fail(reply, 404, "NOT_FOUND", `No such path: ${relative}`);
      case "not-empty":
        return fail(reply, 409, "CONFLICT", `Directory is not empty (${result.entries} entries). Pass recursive=true to delete it and everything inside.`);
      default: return refuseChange(reply, result, expected);
    }
  });
}
