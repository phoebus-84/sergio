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
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { contactSheet, detectSegments, makeProxy, measureLoudness, probeFile, type MediaInfo } from "@av/video-composer";
import { SELF, episodePath, filmPath, projectKind } from "@studio/contracts/src/layout.mjs";
import { PATH_LINK_ESCAPE, guardPath, realPathOf } from "@studio/contracts/src/path-guard.mjs";
import { referenceLook, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import { inOneGo, movedHere } from "@studio/contracts/src/doors.mjs";
import { placeAsked, putCopy } from "@studio/contracts/src/guarded-write.mjs";
import { reportMaking, reportWrite } from "@studio/contracts/src/write-ledger.mjs";
import { PathRefused, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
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
    catalog = JSON.parse(readRegularFileSync(path).toString("utf-8")) as Catalog;
  } catch (error) {
    throw new FilmError(`${name}/${FOOTAGE_CATALOG} cannot be read: ${error instanceof Error ? error.message : String(error)}`, "bad-catalog");
  }
  if (!Array.isArray(catalog?.clips)) throw new FilmError(`${name}/${FOOTAGE_CATALOG} has no clips list`, "bad-catalog");
  return catalog.clips;
}

/** Where a file of a unit's footage is written, by the studio's one guard (ADR-0104): wherever the unit itself is kept, a refusal when a link on the way leads out of the unit. Asked before anything is made there. */
function footagePlace({ dir, name, kind }: ReturnType<typeof logOf>, relative: string): string {
  try {
    return writePlaceSync(dir, dir, join(dir, relative));
  } catch (error) {
    if (!(error instanceof PathRefused)) throw error;
    const whole = isLink(join(dir, FOOTAGE_DIR));
    const link = whole ? FOOTAGE_DIR : relative.split("/").slice(0, 2).join("/");
    // Only a film's cuts read the clips of a footage/ that is itself a link (leadsOut).
    const stay = whole && kind === "film" ? "The clips already logged may stay where they are: the film's cuts read them on. " : "";
    throw new FilmError(`${name}/${relative} is not in the ${kind}: ${link} is a symbolic link that leads out of it, and nothing is written through one. ${stay}` +
      `To write there, replace the link ${link} with a folder of that name and copy into it all that the link leads to` +
      `${whole ? " (catalog.json, media/, sheets/, proxies/)" : ""}. After that, "link" brings in an original too large to keep twice, and leaves it where it is`, "bad-input");
  }
}

function writeFootage(root: string, owner: FootageOwner, clips: FootageClip[]): void {
  writeAtomically(footagePlace(logOf(root, owner), FOOTAGE_CATALOG), serialize({ ...emptyCatalog(), clips }));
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
  /** What a clip already in the log lacked and has now ("its proxy"); absent when it lacked nothing, or nothing of it could be made. */
  made?: string[];
  /** What was not made because `signal` said to stop ("its proxy"); absent when nothing was left out for that. */
  missing?: string[];
}

/** What a clip is measured into, as an answer says it. */
interface Derived {
  /** What of the log's entry was made: put on it, whatever else is said of the clip meanwhile. */
  fields: Partial<Pick<FootageClip, "sheet" | "segments" | "proxy" | "loudness">>;
  made: string[];
  missing: string[];
  warnings: string[];
}

/**
 * Make what helps reading a clip and it does not have: its sheet, its cuts,
 * its proxy, its loudness, each unless `options` says not to. A failure of one
 * is said, and the clip is still in. One a stop ended, or kept from starting,
 * did not fail: it is missing, and half a file of it is not kept.
 */
async function derive(place: (relative: string) => string, file: string, media: MediaInfo, clip: FootageClip, options: IngestOptions): Promise<Derived> {
  const tools = options.signal ? { signal: options.signal } : {};
  const got: Derived = { fields: {}, made: [], missing: [], warnings: [] };
  const attempt = async (what: string, work: () => Promise<void>, output?: string): Promise<void> => {
    if (options.signal?.aborted) {
      got.missing.push(what);
      return;
    }
    try {
      await (output ? reportMaking(output, work) : work());
      got.made.push(what);
    } catch (error) {
      if (options.signal?.aborted) {
        got.missing.push(what);
        if (output) rmSync(output, { force: true });
        return;
      }
      got.warnings.push(`${what} could not be made: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const has = (relative: string | undefined): boolean => relative !== undefined && existsSync(place(relative));
  if (media.kind === "video") {
    if (options.sheet !== false && !has(clip.sheet)) {
      const sheet = `${FOOTAGE_DIR}/sheets/${clip.id}.jpg`;
      const output = place(sheet);
      await attempt("its contact sheet", async () => {
        await contactSheet(file, output, { ...tools, ...(media.duration ? { duration: media.duration } : {}) });
        got.fields.sheet = sheet;
      }, output);
    }
    if (options.segments !== false && !clip.segments) {
      await attempt("its segments", async () => {
        got.fields.segments = await detectSegments(file, tools);
      });
    }
    if (options.proxy !== false && !has(clip.proxy)) {
      const proxy = `${FOOTAGE_DIR}/proxies/${clip.id}.mp4`;
      const output = place(proxy);
      await attempt("its proxy", async () => {
        await makeProxy(file, output, tools);
        got.fields.proxy = proxy;
      }, output);
    }
  }
  if (media.hasAudio && !clip.loudness) {
    await attempt("its loudness", async () => {
      const level = await measureLoudness(file, tools);
      got.fields.loudness = { integrated: level.integrated, truePeak: level.truePeak, range: level.range };
    });
  }
  return got;
}

/**
 * Bring one file into a unit's footage. The file is identified by its bytes:
 * bringing the same one in twice finds the first, and makes what that one
 * lacks (a stop, or a failure, left it without).
 */
export async function ingestFootage(root: string, owner: FootageOwner, file: string, options: IngestOptions = {}): Promise<IngestResult> {
  const log = logOf(root, owner);
  const { kind } = log;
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
  // Every folder it may write in, before the file is read or anything is made; each file again as it is written.
  const place = (relative: string): string => footagePlace(log, relative);
  for (const relative of [FOOTAGE_CATALOG, ...["media", "sheets", "proxies"].map((folder) => `${FOOTAGE_DIR}/${folder}`)]) place(relative);
  const refuseIfStopped = (): void => {
    if (options.signal?.aborted) throw new FilmError(`stopped before ${basename(source)} was brought in`, "cancelled");
  };
  const media = await probeFile(source, options.signal ? { signal: options.signal } : {}).catch((error: unknown) => {
    refuseIfStopped();
    throw error;
  });
  const hash = await hashFile(source);
  const known = readFootage(root, owner).find((clip) => clip.hash === `sha256:${hash}`);
  if (known) {
    // Measured from the file brought in, which has the clip's bytes: the clip's own may be a link to where it was.
    const { fields, made, missing, warnings } = await derive(place, source, media, known, options);
    // On the log as it is now: it may have been written meanwhile, and only what was made is this call's to say.
    const clips = made.length > 0 ? readFootage(root, owner).map((clip) => (clip.id === known.id ? { ...clip, ...fields } : clip)) : [];
    if (made.length > 0) writeFootage(root, owner, clips);
    return {
      clip: clips.find((clip) => clip.id === known.id) ?? known, added: false,
      warnings: [`the same file is already in the ${kind}'s footage as ${known.id}`, ...warnings],
      ...(made.length > 0 ? { made } : {}), ...(missing.length > 0 ? { missing } : {}),
    };
  }
  refuseIfStopped();

  const extension = extname(source).toLowerCase();
  const id = `${slugOf(basename(source, extname(source)))}-${hash.slice(0, 8)}`;
  const relative = `${FOOTAGE_DIR}/media/${id}${extension}`;
  const target = place(relative);
  await inOneGo(root, () => {
    if (!options.link) return putCopy(source, target);
    const at = placeAsked(target);
    mkdirSync(dirname(at), { recursive: true });
    movedHere(at, () => reportWrite(at, () => symlinkSync(source, at)));
  });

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
  const { fields, missing, warnings } = await derive(place, target, media, clip, options);
  Object.assign(clip, fields);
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

/** Whether `path` is a link in place: its last part, whatever is on the way to it. */
const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** The folder that a log would be in, there or not. */
const holderOf = (root: string, owner: FootageOwner): string => (typeof owner === "string" ? filmPath(root, owner) : episodePath(root, owner.channel, owner.series, owner.episode));

/** Whether `relative` leads out of `folder`, by its text or through a link. */
function escapes(folder: string, relative: string): PathRefused | null {
  try {
    writePlaceSync(folder, folder, join(folder, relative));
    return null;
  } catch (error) {
    if (error instanceof PathRefused) return error;
    throw error;
  }
}

/**
 * Whether a file named in a unit or in its film (`base`), as a cut names one,
 * is really elsewhere: by its text, or through a link (ADR-0104). `owner` is
 * whose log is read: a film, or an episode, whose footage is its own. Two are
 * elsewhere because a person put them there, and are used: a clip the log says
 * is a link, and a clip of the log when the film's whole `footage/` is a link
 * to where it is kept. Each only as the log has it: at its path, and with the
 * size it had. Its bytes are not read each time a cut is resolved, as they are
 * when a tool is asked to look at it.
 */
export function leadsOut(root: string, owner: FootageOwner, base: string, relative: string): boolean {
  const refused = escapes(base, relative);
  if (!refused) return false;
  if (refused.code !== PATH_LINK_ESCAPE || resolve(base) !== resolve(holderOf(root, owner)) || !existsSync(join(base, FOOTAGE_CATALOG))) return true;
  const clip = readFootage(root, owner).find((logged) => logged.path === relative && logged.path.startsWith(`${FOOTAGE_DIR}/media/`));
  if (!clip || statSync(join(base, relative), { throwIfNoEntry: false })?.size !== clip.bytes) return true;
  const kept = join(base, FOOTAGE_DIR);
  return !(clip.linked || (isLink(kept) && escapes(kept, relative.slice(FOOTAGE_DIR.length + 1)) === null));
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
