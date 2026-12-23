// ---------------------------------------------------------------------------
// A unit's footage: what was shot, recorded or bought, brought in and logged
// ---------------------------------------------------------------------------
// footage/ is where material that was not made in the studio enters a film:
// camera originals, location sound, stock clips, a composer's stems. Bringing
// a file in copies it (or links it, for originals too large to keep twice),
// names it by its content, measures it, and logs it in footage/catalog.json —
// with a contact sheet to read it at a glance, the instants its picture cuts,
// and a light proxy a browser can play. A cut names a clip of it as
// `{ "project": "footage/media/<file>" }`.
//
// A series' episode has one too (ADR-0099): the log is a file of the unit's,
// and its `scene` and `shot` are words said of a clip, not a film's units.
// Nothing of an episode's pipeline reads it: there it is a record alone. A
// film's scenes and shots have none of their own: theirs is the film's.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { contactSheet, detectSegments, makeProxy, measureLoudness, probeFile, type MediaInfo } from "@av/video-composer";
import { SELF, episodePath, filmPath, projectKind } from "@studio/contracts/src/layout.mjs";
import { PATH_LINK_ESCAPE, guardPath, realPathOf } from "@studio/contracts/src/path-guard.mjs";
import { referenceLook, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import { reportMaking, reportWrite } from "@studio/contracts/src/write-ledger.mjs";
import { writeAtomically } from "./authoring.js";
import { serialize } from "./cut-store.js";
import { FilmError, existingUnitDir, libraryRelative, type UnitRef } from "./units.js";

export const FOOTAGE_DIR = "footage";
export const FOOTAGE_CATALOG = "footage/catalog.json";

export const FOOTAGE_ORIGINS = ["camera", "recording", "stock", "generated", "other"] as const;
export type FootageOrigin = (typeof FOOTAGE_ORIGINS)[number];

export interface FootageClip {
  /** Its name in the catalog: the file's own name and the first of its hash. */
  id: string;
  /** Relative to the unit. */
  path: string;
  /** The name it had where it came from. */
  originalName: string;
  hash: string;
  bytes: number;
  kind: MediaInfo["kind"];
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audio: { codec: string | null; channels: number | null; sampleRate: number | null } | null;
  origin: FootageOrigin;
  /** Kept as a link to where it was: the film is not whole without that disk. */
  linked: boolean;
  tags: string[];
  notes: string;
  /** Who made it and under what terms, for material that is not the film's own. */
  licence?: string;
  /** The scene and shot it was shot for, when known. */
  scene?: string;
  shot?: string;
  ingestedAt: string;
  /** Relative to the film: a copy a browser plays. */
  proxy?: string;
  /** Relative to the film: a stamped grid of stills. */
  sheet?: string;
  /** Where its picture cuts, seconds. */
  segments?: { start: number; end: number }[];
  loudness?: { integrated: number | null; truePeak: number | null; range: number | null };
}

interface Catalog {
  apiVersion: "studio.video/v1alpha1";
  kind: "FootageCatalog";
  clips: FootageClip[];
}

const emptyCatalog = (): Catalog => ({ apiVersion: "studio.video/v1alpha1", kind: "FootageCatalog", clips: [] });

/** Whose log it is: a film, by its name, or a unit: a film's own (`<film>/_/_`), or a series' episode. */
export type FootageOwner = string | UnitRef;

function filmDir(root: string, film: string): string {
  if (projectKind(root, film) !== "film") throw new FilmError(`there is no film ${film}`, "no-unit");
  return filmPath(root, film);
}

/** The channel or the film a log is in: whose records say which pictures are kept as references only (ADR-0095). */
export const projectOfLog = (owner: FootageOwner): string => (typeof owner === "string" ? owner : owner.channel);

const isName = (part: unknown): part is string => typeof part === "string" && part.length > 0 && part !== "." && part !== ".." && !/[/\\\0]/.test(part);

/** The folder a log is in, how a sentence names whose it is, and of what kind that is. */
function logOf(root: string, owner: FootageOwner): { dir: string; name: string; kind: "film" | "episode" } {
  if (typeof owner === "string") return { dir: filmDir(root, owner), name: owner, kind: "film" };
  const { channel, series, episode } = owner;
  const name = `${channel}/${series}/${episode}`;
  if (![channel, series, episode].every(isName)) throw new FilmError(`"${name}" names no unit of the library`, "no-unit");
  if (projectKind(root, channel) === "film") {
    if (series === SELF && episode === SELF) return { dir: filmPath(root, channel), name: channel, kind: "film" };
    throw new FilmError(`a scene's and a shot's footage is their film's: ask ${channel} for it`, "bad-unit");
  }
  const dir = episodePath(root, channel, series, episode);
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new FilmError(`there is no episode ${name}`, "no-unit");
  return { dir, name, kind: "episode" };
}

/** A unit's footage log. A catalog that is missing is empty; one that cannot be read is an error, never an empty log. */
export function readFootage(root: string, owner: FootageOwner): FootageClip[] {
  const { dir, name } = logOf(root, owner);
  const path = join(dir, FOOTAGE_CATALOG);
  if (!existsSync(path)) return [];
  let catalog: Catalog;
  try {
    catalog = JSON.parse(readFileSync(path, "utf-8")) as Catalog;
  } catch (error) {
    throw new FilmError(`${name}/${FOOTAGE_CATALOG} cannot be read: ${error instanceof Error ? error.message : String(error)}`, "bad-catalog");
  }
  if (!Array.isArray(catalog?.clips)) throw new FilmError(`${name}/${FOOTAGE_CATALOG} has no clips list`, "bad-catalog");
  return catalog.clips;
}

function writeFootage(root: string, owner: FootageOwner, clips: FootageClip[]): void {
  writeAtomically(join(logOf(root, owner).dir, FOOTAGE_CATALOG), serialize({ ...emptyCatalog(), clips }));
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const slugOf = (name: string): string =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "clip";

export interface IngestOptions {
  origin?: FootageOrigin;
  /** Link to the file where it is instead of copying it: for originals too large to keep twice. */
  link?: boolean;
  tags?: string[];
  notes?: string;
  licence?: string;
  scene?: string;
  shot?: string;
  /** Make a contact sheet, find the cuts, make a proxy, measure the sound. Default: all, for picture; the level, for sound. */
  sheet?: boolean;
  segments?: boolean;
  proxy?: boolean;
  /** A stop before the file is copied brings nothing in (`cancelled`); one after it keeps the clip, and says in `missing` what was not made. */
  signal?: AbortSignal;
  /** What says a file is kept as a reference only (ADR-0095). Whoever brings in several hands the same to each, so that its project's records are read once; made for this file by default. */
  references?: ReferenceLook;
}

export interface IngestResult {
  clip: FootageClip;
  /** False when the same bytes were already in the catalog: nothing was copied. */
  added: boolean;
  warnings: string[];
  /** What was not made because `signal` said to stop ("its proxy"); absent when nothing was left out for that. */
  missing?: string[];
}

/**
 * Bring one file into a unit's footage. The file is identified by its bytes:
 * bringing the same one in twice finds the first.
 */
export async function ingestFootage(root: string, owner: FootageOwner, file: string, options: IngestOptions = {}): Promise<IngestResult> {
  const { dir, kind } = logOf(root, owner);
  const source = resolve(file);
  if (!isAbsolute(file)) throw new FilmError(`name the file by its full path: "${file}" is relative`, "bad-input");
  let info;
  try {
    info = statSync(source);
  } catch {
    throw new FilmError(`${source} is not there`, "missing-file");
  }
  if (!info.isFile()) throw new FilmError(`${source} is not a file`, "missing-file");
  // Never footage, whatever else is true of it: said before anything is read or copied.
  const kept = (options.references ?? referenceLook(root, projectOfLog(owner))).refusal(source);
  if (kept) throw new FilmError(kept, "reference-only");
  const refuseIfStopped = (): void => {
    if (options.signal?.aborted) throw new FilmError(`stopped before ${basename(source)} was brought in`, "cancelled");
  };
  const media = await probeFile(source, options.signal ? { signal: options.signal } : {}).catch((error: unknown) => {
    refuseIfStopped();
    throw error;
  });
  const hash = await hashFile(source);
  const clips = readFootage(root, owner);
  const known = clips.find((clip) => clip.hash === `sha256:${hash}`);
  if (known) return { clip: known, added: false, warnings: [`the same file is already in the ${kind}'s footage as ${known.id}`] };
  refuseIfStopped();

  const extension = extname(source).toLowerCase();
  const id = `${slugOf(basename(source, extname(source)))}-${hash.slice(0, 8)}`;
  const relative = `${FOOTAGE_DIR}/media/${id}${extension}`;
  const target = join(dir, relative);
  mkdirSync(join(dir, FOOTAGE_DIR, "media"), { recursive: true });
  reportWrite(target, () => (options.link ? symlinkSync(source, target) : copyFileSync(source, target)));

  const warnings: string[] = [];
  const tools = options.signal ? { signal: options.signal } : {};
  const clip: FootageClip = {
    id,
    path: relative,
    originalName: basename(source),
    hash: `sha256:${hash}`,
    bytes: info.size,
    kind: media.kind,
    durationSeconds: media.duration,
    width: media.width,
    height: media.height,
    fps: media.fps === null ? null : Math.round(media.fps * 1000) / 1000,
    videoCodec: media.videoCodec,
    audio: media.hasAudio ? { codec: media.audioCodec, channels: media.audioChannels, sampleRate: media.sampleRate } : null,
    origin: options.origin ?? "camera",
    linked: options.link === true,
    tags: [...new Set(options.tags ?? [])],
    notes: options.notes?.trim() ?? "",
    ...(options.licence ? { licence: options.licence.trim() } : {}),
    ...(options.scene ? { scene: options.scene } : {}),
    ...(options.shot ? { shot: options.shot } : {}),
    ingestedAt: new Date().toISOString(),
  };
  // What follows helps reading the clip; a failure of it is said, and the clip is still in.
  // One a stop ended, or kept from starting, did not fail: it is missing, and half a file of it is not kept.
  const missing: string[] = [];
  const attempt = async (what: string, work: () => Promise<void>, output?: string): Promise<void> => {
    if (options.signal?.aborted) {
      missing.push(what);
      return;
    }
    try {
      await (output ? reportMaking(join(dir, output), work) : work());
    } catch (error) {
      if (options.signal?.aborted) {
        missing.push(what);
        if (output) rmSync(join(dir, output), { force: true });
        return;
      }
      warnings.push(`${what} could not be made: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (media.kind === "video") {
    if (options.sheet !== false) {
      const sheet = `${FOOTAGE_DIR}/sheets/${id}.jpg`;
      await attempt("its contact sheet", async () => {
        await contactSheet(target, join(dir, sheet), { ...tools, ...(media.duration ? { duration: media.duration } : {}) });
        clip.sheet = sheet;
      }, sheet);
    }
    if (options.segments !== false) {
      await attempt("its segments", async () => {
        clip.segments = await detectSegments(target, tools);
      });
    }
    if (options.proxy !== false) {
      const proxy = `${FOOTAGE_DIR}/proxies/${id}.mp4`;
      await attempt("its proxy", async () => {
        await makeProxy(target, join(dir, proxy), tools);
        clip.proxy = proxy;
      }, proxy);
    }
  }
  if (media.hasAudio) {
    await attempt("its loudness", async () => {
      const level = await measureLoudness(target, tools);
      clip.loudness = { integrated: level.integrated, truePeak: level.truePeak, range: level.range };
    });
  }
  // Read again: the measurements take a while, and another ingest may have written meanwhile.
  writeFootage(root, owner, [...readFootage(root, owner).filter((other) => other.id !== id), clip]);
  return { clip, added: true, warnings, ...(missing.length > 0 ? { missing } : {}) };
}

const isText = (value: unknown): boolean => typeof value === "string";

/** What is said of a clip by who looks at it, and what each may be. All else of its entry is what the ingest found. */
const SAID_OF_A_CLIP: Readonly<Record<string, { be: string; is: (value: unknown) => boolean }>> = {
  tags: { be: "a list of words", is: (value) => Array.isArray(value) && value.every(isText) },
  notes: { be: "a text", is: isText },
  licence: { be: "a text", is: isText },
  origin: { be: `one of ${FOOTAGE_ORIGINS.join(", ")}`, is: (value) => (FOOTAGE_ORIGINS as readonly unknown[]).includes(value) },
  scene: { be: "a text", is: isText },
  shot: { be: "a text", is: isText },
};

/**
 * Change what the log says about a clip: its tags, notes, licence, origin, the
 * scene and shot it is for. What the ingest found (its file, hash, sizes…) is
 * not said, and a change that names it is refused whole.
 */
export function annotateFootage(
  root: string, owner: FootageOwner, id: string,
  change: Partial<Pick<FootageClip, "tags" | "notes" | "licence" | "origin" | "scene" | "shot">>,
): FootageClip {
  const clips = readFootage(root, owner);
  const clip = clips.find((candidate) => candidate.id === id);
  if (!clip) throw new FilmError(`there is no footage "${id}" in ${logOf(root, owner).name}`, "no-footage");
  for (const [field, value] of Object.entries(change)) {
    if (value === undefined) continue;
    const said = Object.hasOwn(SAID_OF_A_CLIP, field) ? SAID_OF_A_CLIP[field] : undefined;
    if (!said) throw new FilmError(`${field} is not said of a clip: only ${Object.keys(SAID_OF_A_CLIP).join(", ")} are`, "bad-input");
    if (!said.is(value)) throw new FilmError(`${field} must be ${said.be}`, "bad-input");
  }
  Object.assign(clip, Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)));
  writeFootage(root, owner, clips);
  return clip;
}

/** The clips of a unit's footage that match: every word of the query is in its name, tags, notes, scene or shot. */
export function searchFootage(root: string, owner: FootageOwner, query = "", filter: { kind?: MediaInfo["kind"]; origin?: FootageOrigin; scene?: string } = {}): FootageClip[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return readFootage(root, owner).filter((clip) => {
    if (filter.kind && clip.kind !== filter.kind) return false;
    if (filter.origin && clip.origin !== filter.origin) return false;
    if (filter.scene && clip.scene !== filter.scene) return false;
    const text = [clip.id, clip.originalName, clip.notes, clip.scene ?? "", clip.shot ?? "", clip.origin, ...clip.tags].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export interface Inspection {
  /** Relative to the library. */
  file: string;
  media: MediaInfo;
  sheet: string | null;
  sheetInstants: number[];
  segments: { start: number; end: number }[] | null;
  loudness: { integrated: number | null; truePeak: number | null; range: number | null } | null;
}

/**
 * Where a path of `folder` is, links followed, by the studio's one guard; a
 * refusal when it leads out. `linked` may answer for a link the film made
 * itself: the place it leads to, or null.
 */
async function placeIn(folder: string, relative: string, asked: string, what: string, linked?: (relative: string) => Promise<string | null>): Promise<string> {
  const guard = await guardPath(folder, relative, what);
  if (guard.allowed && guard.resolved) return guard.resolved;
  const known = guard.code === PATH_LINK_ESCAPE ? await linked?.(relative) : null;
  if (known) return known;
  throw new FilmError(`${asked} is outside ${what}`, "bad-input");
}

/**
 * The original a link of the footage leads to, when the log says the file at
 * that place was linked rather than copied (`link`, for originals too large
 * to keep twice) and the file there is still the one it logged, by its hash:
 * a person had it brought in. Null for any other link.
 */
async function loggedLink(root: string, film: string, relative: string): Promise<string | null> {
  const clip = readFootage(root, film).find((logged) => logged.linked && logged.path === relative && logged.path.startsWith(`${FOOTAGE_DIR}/media/`));
  if (!clip) return null;
  const original = await realPathOf(join(filmDir(root, film), relative));
  if (!existsSync(original) || !statSync(original).isFile() || statSync(original).size !== clip.bytes) return null;
  return `sha256:${await hashFile(original)}` === clip.hash ? join(filmDir(root, film), relative) : null;
}

/**
 * Look at a media file of a unit before using it: what it is, a contact sheet
 * of it under artifacts/inspect/, where it cuts, how loud it is.
 */
export async function inspectMedia(
  root: string, ref: UnitRef, path: string, options: { sheet?: boolean; segments?: boolean; columns?: number; rows?: number } = {},
): Promise<Inspection> {
  const dir = existingUnitDir(root, ref);
  const file = path.startsWith("project:")
    ? await placeIn(filmDir(root, ref.channel), path.slice("project:".length), path, "the film", (relative) => loggedLink(root, ref.channel, relative))
    : await placeIn(dir, path, path, "the unit");
  const media = await probeFile(file);
  const inspection: Inspection = { file: libraryRelative(root, file), media: { ...media, file: libraryRelative(root, file) }, sheet: null, sheetInstants: [], segments: null, loudness: null };
  if (media.kind === "video") {
    if (options.sheet !== false) {
      const name = `${slugOf(basename(file, extname(file)))}.sheet.jpg`;
      const place = await placeIn(dir, join("artifacts", "inspect", name), `artifacts/inspect/${name}`, "the unit");
      const sheet = await reportMaking(place, () => contactSheet(file, place, {
        ...(media.duration ? { duration: media.duration } : {}),
        ...(options.columns ? { columns: options.columns } : {}),
        ...(options.rows ? { rows: options.rows } : {}),
      }));
      inspection.sheet = libraryRelative(root, sheet.output);
      inspection.sheetInstants = sheet.instants;
    }
    if (options.segments) inspection.segments = await detectSegments(file);
  }
  if (media.hasAudio) {
    const level = await measureLoudness(file);
    inspection.loudness = { integrated: level.integrated, truePeak: level.truePeak, range: level.range };
  }
  return inspection;
}
