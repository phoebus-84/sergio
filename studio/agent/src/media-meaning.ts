// ---------------------------------------------------------------------------
// A unit's media found by what they show (ADR-0087)
// ---------------------------------------------------------------------------
// Asked from a film (or a scene, a shot) or from an episode of a series: the
// pictures and videos its project, the film or the channel, holds with a
// record, the unit's own among them; and a film's footage, a log only films
// have. One index a project, whichever of its units asks, made
//  by @av/media-index in the project's `.cache/media-index/`: derived
// data, the machine's own, made again from the files at any time. A clip has
// a vector per moment, a still one.
//
// The index is what a file showed when it was read. What is said of a file
// (its tags, scene, origin, licence) is read from the catalog and the records
// at each question, so an annotation counts at once. A file that left, or whose
// size or time is not what it was when it was read, is not answered: a refresh
// hashes it then, and reads it again if its bytes are others.
// ---------------------------------------------------------------------------

import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { licenceAllowed, licenceFromName, licenceFromUrl, unknownLicence, type LicencePolicy } from "@av/archive-media";
import { MediaIndex, MediaIndexError, giveWay, withPauses, type Embedder, type Filter, type IndexedItem, type NewItem } from "@av/media-index";
import { extractStill, probeFile } from "@av/video-composer";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { engineFolderSync, makeEngineFolderSync } from "@studio/contracts/src/engine-folder-now.mjs";
import type { MediaProvenance } from "@studio/contracts/src/media-provenance.mjs";
import type { MediaFound, MediaIndexRefreshed, MediaPicked, MediaPlace } from "@studio/contracts/bindings/ts/media-meaning.js";
import { SCENES_CONTAINER, SELF, SHOTS_CONTAINER, channelPath, episodePath, projectKind } from "@studio/contracts/src/layout.mjs";
import { findLocalMediaAsItReads } from "@studio/episode";
import { readFootage, type FootageClip, type FootageOrigin } from "@studio/film";
import { writePlaceSync } from "./trust-guards.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";
import { hashRegularFile } from "@studio/contracts/src/regular-file.mjs";

/** Relative to the project, beside the gateway's measures (ADR-0081). */
const MEANING_PLACE = [".cache", "media-index"] as const;
export const MEANING_DIR = join(...MEANING_PLACE);
const STILLS = "stills";

/** Tiles of a contact sheet: a clip's first instants are its sheet's own. */
const SHEET_TILES = 12;
/** No two instants of the even spread farther apart than this, until a clip has MOST of them. */
const SPACING_SECONDS = 5;
const CLOSEST_SECONDS = 0.5;
const MOST_INSTANTS = 240;
/** Part of an item's stamp: raise it when frames are chosen or drawn another way, and every clip is read again. */
const SAMPLING = "1";
/** Wide enough for the model's 224 px square. */
const FRAME_WIDTH = 448;
/** Pictures embedded and written together: what a stop can lose. */
const STILLS_TOGETHER = 8;
const FRAMES_AT_ONCE = 4;
const COPIES_TOGETHER = 128;

/** Who asks: a film's or a channel's slug alone, or one of its units by its three names. */
export interface MediaUnit {
  channel: string;
  series?: string;
  episode?: string;
}

export type MediaScope = "footage" | "held" | "both";

export interface MediaFilters {
  scope?: MediaScope;
  kind?: "video" | "image";
  origin?: FootageOrigin;
  scene?: string;
  onlyAllowed?: boolean;
  without?: readonly string[];
}

const round = (value: number): number => Math.round(value * 10_000) / 10_000;
const seconds = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * The instants a clip is indexed by. Up to a minute, those of the contact
 * sheet's tiles, so an answer's instant is a still the reader can look at;
 * a longer clip gets a multiple of them, one every five seconds at least, up
 * to 240; a very short one no more than two a second. And the middle of each
 * stretch between two cuts that none of these falls in: a shot of an
 * assembled reel is not missed for being short.
 */
export function clipInstants(duration: number, segments: readonly { start: number; end: number }[] = []): number[] {
  const count = duration < SHEET_TILES * CLOSEST_SECONDS
    ? Math.max(1, Math.ceil(duration / CLOSEST_SECONDS))
    : Math.min(MOST_INSTANTS, SHEET_TILES * Math.ceil(duration / (SHEET_TILES * SPACING_SECONDS)));
  const even = Array.from({ length: count }, (_, k) => seconds((duration / count) * (k + 0.5)));
  const missed = segments.filter(({ start, end }) => !even.some((at) => at >= start && at < end)).map(({ start, end }) => seconds((start + end) / 2));
  return [...even, ...missed.slice(0, MOST_INSTANTS)].sort((a, b) => a - b);
}

// ── What a project has ──────────────────────────────────────────────────────

/** A file as it was when it was read: what tells, without reading it, that it changed since. */
interface Seen {
  size: number;
  mtimeMs: number;
}

/** What the index keeps of a file, beside its vectors. */
interface Meta extends Seen {
  hash: string;
}

interface Source {
  id: string;
  /** Absolute; the one read, a proxy when there is one of these bytes. */
  file: string;
  /** Of the file's bytes, which a clip written over after it was logged no longer has as its log says. */
  hash: string;
  seen: Seen;
  kind: "video" | "image";
  words: string;
  duration: number | null;
  segments: { start: number; end: number }[];
  /** Whether a still of it is kept to look at: a video with no contact sheet. */
  still: boolean;
  /** What is said of it now, as an answer says it. */
  place: Omit<MediaPlace, "preview" | "alsoAt" | "inUnit">;
}

const footageId = (clip: FootageClip): string => `footage:${clip.id}`;
const heldId = (recordPath: string): string => `held:${recordPath}`;

/**
 * Whether the film's policy admits a clip of footage. Its log says a licence
 * in words: one that names a licence the policy knows is held to it; the
 * film's own material (camera, recording, generated) with none said is the
 * film's; anything else cannot be told, and what cannot be told is not admitted.
 */
export function footageAllowed(clip: Pick<FootageClip, "licence" | "origin">, policy: LicencePolicy): { ok: true } | { ok: false; reason: string } {
  if (clip.licence) return licenceAllowed(licenceFromUrl(clip.licence) ?? licenceFromName(clip.licence) ?? unknownLicence(clip.licence), policy);
  if (clip.origin === "stock" || clip.origin === "other") return licenceAllowed(unknownLicence(""), policy);
  return { ok: true };
}

const refusalOf = (allowed: { ok: true } | { ok: false; reason: string }): { allowed: boolean; refusal: string | null } =>
  allowed.ok ? { allowed: true, refusal: null } : { allowed: false, refusal: allowed.reason };

/** The place of a project's file, by where it resolves: the guard every writer of the studio asks (#280). */
const inside = (root: string, dir: string, path: string): string => writePlaceSync(root, dir, join(dir, path));

function insideOrNull(root: string, dir: string, path: string | undefined): string | null {
  if (!path) return null;
  try {
    const place = inside(root, dir, path);
    return existsSync(place) ? place : null;
  } catch {
    return null;
  }
}

/**
 * Where a clip's file is. Inside the film, by where it resolves; a clip the
 * log says is linked is a link in the film's own folder, and leads to where
 * the log let it (`link: true` when it was brought in).
 */
function clipFile(root: string, dir: string, clip: FootageClip): string {
  try {
    if (clip.linked === true) return join(inside(root, dir, dirname(clip.path)), basename(clip.path));
    return inside(root, dir, clip.path);
  } catch {
    throw new Error("its place in the log is outside the film: it is not read");
  }
}

function seenNow(file: string): Seen {
  const now = statSync(file, { throwIfNoEntry: false });
  if (!now?.isFile()) throw new Error("the file is not there");
  return { size: now.size, mtimeMs: now.mtimeMs };
}

const sameAs = (a: Seen, b: Seen | undefined): boolean => a.size === b?.size && a.mtimeMs === b.mtimeMs;

async function hashOf(file: string, signal?: AbortSignal): Promise<string> {
  return `sha256:${await hashRegularFile(file, signal ? { signal } : {})}`;
}

/**
 * A clip of the log as a source, its file being `hash` now. One written over
 * since it was logged is not what its proxy, sheet, length and cuts are of:
 * none of them is used or shown.
 */
function footageSource(root: string, dir: string, clip: FootageClip, original: string, hash: string, seen: Seen, policy: LicencePolicy): Source {
  const kind = clip.kind as "video" | "image";
  const asLogged = hash === clip.hash;
  const sheet = asLogged && insideOrNull(root, dir, clip.sheet) ? clip.sheet! : null;
  const duration = asLogged ? clip.durationSeconds : null;
  return {
    id: footageId(clip), file: (asLogged ? insideOrNull(root, dir, clip.proxy) : null) ?? original, hash, seen, kind,
    words: [clip.originalName, clip.notes, ...clip.tags, clip.scene ?? "", clip.shot ?? ""].filter(Boolean).join(" "),
    duration, segments: asLogged ? clip.segments ?? [] : [], still: kind === "video" && !sheet,
    place: {
      id: footageId(clip), source: "footage", kind, title: clip.originalName, workspace: "", path: clip.path, recordPath: null,
      durationSeconds: duration, sheet, origin: clip.origin, provider: null, scene: clip.scene ?? null, shot: clip.shot ?? null,
      licence: clip.licence ?? null, ...refusalOf(footageAllowed(clip, policy)),
    },
  };
}

/** The scene and shot of a film a workspace is in. */
function sceneOf(workspace: string): { scene: string | null; shot: string | null } {
  const [scenes, scene, shots, shot] = workspace.split("/");
  if (scenes !== SCENES_CONTAINER || !scene) return { scene: null, shot: null };
  return { scene, shot: shots === SHOTS_CONTAINER && shot ? shot : null };
}

function heldSource(root: string, dir: string, recordPath: string, record: MediaProvenance, film: boolean, policy: LicencePolicy): Source | null {
  const kind = record.file.mime.startsWith("video/") ? "video" : record.file.mime.startsWith("image/") ? "image" : null;
  if (!kind) return null;
  // <workspace>/assets/<kind>/<name>.source.json
  const workspace = recordPath.split("/").slice(0, -3).join("/");
  const duration = record.file.durationSeconds ?? null;
  const file = inside(root, dir, join(workspace, record.file.path));
  return {
    id: heldId(recordPath), file, hash: record.file.hash, seen: seenNow(file), kind,
    words: `${record.item.title} ${record.item.creator ?? ""} ${record.attribution}`, duration, segments: [], still: kind === "video",
    place: {
      id: heldId(recordPath), source: "held", kind, title: record.item.title, workspace, path: record.file.path, recordPath,
      durationSeconds: duration, sheet: null, origin: "stock", provider: record.provider.id, ...(film ? sceneOf(workspace) : { scene: null, shot: null }),
      licence: record.licence.id, ...refusalOf(licenceAllowed(record.licence, policy)),
    },
  };
}

interface Problem { id: string; title: string; message: string }

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const hasPicture = (clip: FootageClip): boolean => clip.kind === "video" || clip.kind === "image";

/**
 * Everything of the project that can be indexed, and what of the log cannot.
 * A clip is hashed only when its size or time is not what it was when it was
 * last read, or, the first time, what it was when it was brought in. Held
 * media are verified as pva_search_local_media verifies them, giving the
 * thread back as they are read.
 */
async function sourcesOf(root: string, project: string, policy: LicencePolicy, index: MediaIndex<Meta>, signal?: AbortSignal): Promise<{ sources: Source[]; refused: Problem[] }> {
  const dir = projectDir(root, project);
  const film = projectKind(root, project) === "film";
  const sources: Source[] = [];
  const refused: Problem[] = [];
  for (const clip of film ? readFootage(root, project).filter(hasPicture) : []) {
    await giveWay(signal);
    if (signal?.aborted) throw new MediaIndexError("cancelled", "cancelled");
    try {
      const original = clipFile(root, dir, clip);
      const seen = seenNow(original);
      const known = index.get(footageId(clip))?.meta;
      const hash = known && sameAs(seen, known) ? known.hash
        : !known && seen.size === clip.bytes && seen.mtimeMs <= Date.parse(clip.ingestedAt) ? clip.hash
          : await hashOf(original, signal);
      sources.push(footageSource(root, dir, clip, original, hash, seen, policy));
    } catch (error) {
      if (signal?.aborted) throw new MediaIndexError("cancelled", "cancelled");
      refused.push({ id: footageId(clip), title: clip.originalName, message: messageOf(error) });
    }
  }
  const held = await findLocalMediaAsItReads(dir, "", Number.POSITIVE_INFINITY, signal).catch((error: unknown) => {
    throw signal?.aborted ? new MediaIndexError("cancelled", "cancelled") : error;
  });
  for (const { recordPath, record } of held) {
    await giveWay(signal);
    const source = heldSource(root, dir, recordPath, record, film, policy);
    if (source) sources.push(source);
  }
  return { sources, refused };
}

function projectDir(root: string, project: string): string {
  const dir = channelPath(root, project);
  if (!existsSync(dir)) throw new Error(`there is no film or channel ${project}`);
  return dir;
}

/** Where the unit is in its project, and its key: a film named alone is its own unit, a channel is none. */
function placeOfUnit(root: string, { channel, series, episode }: MediaUnit): { key: string | null; within: string } {
  const project = projectDir(root, channel);
  if (series === undefined || episode === undefined) return { key: projectKind(root, channel) === "film" ? `${channel}/${SELF}/${SELF}` : null, within: "" };
  const dir = episodePath(root, channel, series, episode);
  if (!existsSync(dir)) throw new Error(`there is no unit ${channel}/${series}/${episode}`);
  return { key: `${channel}/${series}/${episode}`, within: relative(project, dir).replaceAll("\\", "/") };
}

/**
 * The index's folder, there or not. It and that of its stills are the
 * engine's own (ADR-0088): looked at each time they are used, and refused
 * when a name of them is a link, wherever it leads.
 */
function indexDir(root: string, project: string): string {
  const dir = projectDir(root, project);
  engineFolderSync(dir, ...MEANING_PLACE, STILLS);
  return join(dir, MEANING_DIR);
}

// ── Building it ─────────────────────────────────────────────────────────────

const stampOf = (source: Source, instants: readonly number[] | null): string =>
  instants ? `${source.hash}|${SAMPLING}|${createHash("sha256").update(instants.join(",")).digest("hex").slice(0, 12)}` : source.hash;

const metaOf = ({ hash, seen }: Source): Meta => ({ hash, ...seen });

const stillOf = (dir: string, hash: string): string => join(dir, STILLS, `${hash.replace(/^sha256:/, "")}.jpg`);

export interface RefreshOptions {
  policy: LicencePolicy;
  signal?: AbortSignal;
  onProgress?: (progress: { done: number; total: number; title: string }) => void;
}

/**
 * Bring a project's index up to its files. A file whose bytes are indexed
 * already is not embedded again, wherever it is now; what is done is written
 * as it goes, so a stop loses the file in hand and the next refresh goes on.
 */
export async function refreshMeaning(root: string, unit: MediaUnit, embedder: Embedder, options: RefreshOptions): Promise<MediaIndexRefreshed> {
  const started = performance.now();
  const { signal } = options;
  const stop = (): void => {
    if (signal?.aborted) throw new MediaIndexError("cancelled", "cancelled");
  };
  const project = unit.channel;
  const { key, within } = placeOfUnit(root, unit);
  const dir = indexDir(root, project);
  stop();
  let rebuilt: string | null = null;
  let index: MediaIndex<Meta>;
  try {
    index = await MediaIndex.load<Meta>(dir, embedder, signal);
  } catch (error) {
    if (!(error instanceof MediaIndexError) || (error.code !== "other-model" && error.code !== "damaged")) throw error;
    rebuilt = error.message;
    await MediaIndex.remove(dir);
    index = MediaIndex.open<Meta>(dir, embedder);
  }

  const write = async (change: Parameters<typeof index.write>[0]): Promise<void> => {
    indexDir(root, project);
    await index.write(change);
  };

  const { sources, refused: problems } = await sourcesOf(root, project, options.policy, index, signal);
  const problem = (source: Source, error: unknown): void => {
    stop();
    // A machine that cannot embed at all, or an index with nowhere to be kept, is no fault of the file.
    if (error instanceof EngineFolderRefused) throw error;
    if (error instanceof MediaIndexError && error.code !== "unreadable-picture") throw error;
    problems.push({ id: source.id, title: source.place.title, message: messageOf(error).replaceAll(`${projectDir(root, project)}/`, "") });
  };
  const byStamp = new Map([...index.items()].map((item) => [item.stamp, item.id]));
  const update: { id: string; words: string; meta: Meta }[] = [];
  const wanted: { source: Source; instants: number[] | null; stamp: string }[] = [];
  let kept = 0;
  for (const source of sources) {
    await giveWay(signal);
    let instants: number[] | null = null;
    if (source.kind === "video") {
      try {
        const duration = source.duration ?? (await probeFile(source.file, signal ? { signal } : {})).duration;
        if (!duration || duration <= 0) throw new Error("it has no length");
        instants = clipInstants(duration, source.segments);
      } catch (error) {
        problem(source, error);
        continue;
      }
    }
    const stamp = stampOf(source, instants);
    const known = index.get(source.id);
    if (known?.stamp === stamp) {
      kept++;
      if (known.words !== source.words || !sameAs(source.seen, known.meta)) update.push({ id: source.id, words: source.words, meta: metaOf(source) });
    } else wanted.push({ source, instants, stamp });
  }

  // What a copy has is taken from the copy before what left is let go, some at
  // a time: a whole series moved is thousands. First those whose copy is itself
  // about to become another file (two that changed places).
  const copies: { entry: (typeof wanted)[number]; from: string; moments?: NewItem["moments"] }[] = [];
  const fresh: typeof wanted = [];
  const changing = new Set(wanted.map(({ source }) => source.id));
  for (const entry of wanted) {
    const from = byStamp.get(entry.stamp);
    if (from === undefined) fresh.push(entry);
    else copies.push({ entry, from, ...(changing.has(from) ? { moments: await index.momentsOf(from) } : {}) });
  }
  for (let at = 0; at < copies.length; at += COPIES_TOGETHER) {
    stop();
    const put: NewItem<Meta>[] = [];
    for (const { entry: { source, stamp }, from, moments } of copies.slice(at, at + COPIES_TOGETHER)) {
      put.push({ id: source.id, stamp, words: source.words, meta: metaOf(source), moments: moments ?? await index.momentsOf(from) });
      await giveWay(signal);
    }
    await write({ put });
  }
  const here = new Set([...sources, ...problems].map(({ id }) => id));
  const gone = [...index.items()].map(({ id }) => id).filter((id) => !here.has(id));
  await write({ update, remove: gone });

  let done = 0;
  let embedded = 0;
  let pictures = 0;
  const say = (title: string): void => options.onProgress?.({ done, total: fresh.length, title });
  const embed = async (files: string[]): Promise<Float32Array[]> => {
    stop();
    const vectors = await embedder.pictures(files, signal ? { signal } : {});
    pictures += files.length;
    return vectors;
  };
  const itemOf = ({ source, stamp }: (typeof fresh)[number], moments: NewItem["moments"]): NewItem<Meta> =>
    ({ id: source.id, stamp, words: source.words, meta: metaOf(source), moments });
  // One embedding for the copies of one file met in this refresh.
  const first = new Map<string, string>();
  const repeats: typeof fresh = [];
  const once = fresh.filter((entry) => {
    if (first.has(entry.stamp)) {
      repeats.push(entry);
      return false;
    }
    first.set(entry.stamp, entry.source.id);
    return true;
  });

  const stills = once.filter(({ instants }) => !instants);
  for (let from = 0; from < stills.length; from += STILLS_TOGETHER) {
    const some = stills.slice(from, from + STILLS_TOGETHER);
    say(some[0]!.source.place.title);
    const put: NewItem<Meta>[] = [];
    try {
      const vectors = await embed(some.map(({ source }) => source.file));
      some.forEach((entry, k) => put.push(itemOf(entry, [{ at: null, vector: vectors[k]! }])));
    } catch (error) {
      if (!(error instanceof MediaIndexError) || error.code !== "unreadable-picture") throw error;
      // One of them cannot be read: one at a time, to name it and keep the others.
      for (const entry of some) {
        try {
          put.push(itemOf(entry, [{ at: null, vector: (await embed([entry.source.file]))[0]! }]));
        } catch (own) {
          problem(entry.source, own);
        }
      }
    }
    await write({ put });
    embedded += put.length;
    done += some.length;
  }
  for (const entry of once.filter(({ instants }) => instants)) {
    const { source } = entry;
    say(source.place.title);
    const frames = mkdtempSync(join(tmpdir(), "sergio-meaning-"));
    try {
      const moments: { at: number; vector: Float32Array }[] = [];
      const instants = entry.instants!;
      const middle = instants[Math.floor(instants.length / 2)];
      for (let from = 0; from < instants.length; from += FRAMES_AT_ONCE) {
        stop();
        const made = (await Promise.all(instants.slice(from, from + FRAMES_AT_ONCE).map(async (at) => {
          try {
            return { at, file: await extractStill(source.file, at, join(frames, `${at}.jpg`), { width: FRAME_WIDTH, ...(signal ? { signal } : {}) }) };
          } catch {
            // A container that says it is longer than its picture: the instants past its end have no frame.
            return null;
          }
        }))).filter((frame) => frame !== null);
        const vectors = await embed(made.map(({ file }) => file));
        made.forEach(({ at }, k) => moments.push({ at, vector: vectors[k]! }));
      }
      if (moments.length === 0) throw new Error("no frame of it could be read");
      if (source.still) {
        const shown = moments.find(({ at }) => at === middle) ?? moments[0]!;
        const stillsDir = makeEngineFolderSync(projectDir(root, project), ...MEANING_PLACE, STILLS);
        const target = join(stillsDir, basename(stillOf(dir, source.hash)));
        // A name nobody can have laid a link at.
        const partial = join(stillsDir, `${randomUUID()}.part.jpg`);
        await extractStill(source.file, shown.at, partial, { width: FRAME_WIDTH });
        renameSync(partial, target);
      }
      await write({ put: [itemOf(entry, moments)] });
      embedded++;
    } catch (error) {
      problem(source, error);
    } finally {
      rmSync(frames, { recursive: true, force: true });
    }
    done++;
  }
  const repeated: NewItem<Meta>[] = [];
  for (const entry of repeats) {
    const id = first.get(entry.stamp)!;
    if (index.get(id)) repeated.push(itemOf(entry, await index.momentsOf(id)));
  }
  if (repeated.length > 0) await write({ put: repeated });

  // A file changed into one that cannot be read is not answered by what it showed before.
  const unreadable = problems.map(({ id }) => id).filter((id) => index.get(id));
  if (unreadable.length > 0) await write({ remove: unreadable });

  const own = sources.filter(({ id, place }) => isWithin(place.workspace, within) && index.get(id)).length;
  return {
    project, unit: key, model: embedder.model, items: index.size, inUnit: own, moments: index.moments, embedded, pictures, kept,
    copied: copies.length + repeated.length, removed: gone.length + unreadable.length, problems, rebuilt, seconds: seconds((performance.now() - started) / 1000),
  };
}

// ── Asking it ───────────────────────────────────────────────────────────────

export class NotIndexed extends Error {
  readonly code = "not-indexed";
}

interface Asked {
  index: MediaIndex<Meta>;
  dir: string;
  /** What is there now of what is indexed. */
  now: Map<string, Source>;
  /** The asking unit's key, and its folder relative to the project. */
  key: string | null;
  within: string;
  /** Files there now that the index does not have as they are. */
  behind: number;
}

/**
 * What a question is asked of: the index, and what is there now of what it
 * holds, or of `only` these. A person asks through the gateway, whose thread
 * this is: it is given back every few milliseconds.
 */
async function ask(root: string, unit: MediaUnit, embedder: Embedder, { policy, signal }: { policy: LicencePolicy; signal?: AbortSignal }, only?: readonly string[]): Promise<Asked> {
  const project = unit.channel;
  const place = placeOfUnit(root, unit);
  const dir = indexDir(root, project);
  const index = await MediaIndex.load<Meta>(dir, embedder, signal);
  if (index.size === 0) throw new NotIndexed(`${project} has no index of what its media show: make it with pva_index_media_meaning`);
  const base = projectDir(root, project);
  const film = projectKind(root, project) === "film";
  const now = new Map<string, Source>();
  let behind = 0;
  const wanted = only ? new Set(only) : null;
  await withPauses((function* () {
    for (const clip of film ? readFootage(root, project).filter(hasPicture) : []) {
      yield;
      if (wanted && !wanted.has(footageId(clip))) continue;
      try {
        const original = clipFile(root, base, clip);
        const seen = seenNow(original);
        const known = index.get(footageId(clip))?.meta;
        if (known && sameAs(seen, known)) now.set(footageId(clip), footageSource(root, base, clip, original, known.hash, seen, policy));
        else behind++;
      } catch { /* not there, or not the film's: it is not answered, and a refresh says it */ }
    }
    for (const item of index.items()) {
      if (!item.id.startsWith("held:") || (wanted && !wanted.has(item.id))) continue;
      yield;
      const recordPath = item.id.slice("held:".length);
      try {
        const record = JSON.parse(readHeldTextSync("record", inside(root, base, recordPath))) as MediaProvenance;
        const source = heldSource(root, base, recordPath, record, film, policy);
        if (source?.hash === item.meta.hash && sameAs(source.seen, item.meta)) now.set(item.id, source);
        else behind++;
      } catch { /* it or its record is gone or broken: it is not answered */ }
    }
  })(), signal);
  return { index, dir, now, ...place, behind };
}

const isWithin = (workspace: string, unit: string): boolean => unit === "" || workspace === unit || workspace.startsWith(`${unit}/`);

/** The items a question may answer, each file once: its copies are said beside it. */
function admitted({ index, now, within }: Asked, filters: MediaFilters, but?: string): { filter: Filter<Meta>; ids: Set<string>; alsoAt: Map<string, string[]> } {
  const without = new Set(filters.without);
  const seed = but === undefined ? null : now.get(but)?.hash ?? null;
  const byHash = new Map<string, Source[]>();
  for (const item of index.items()) {
    const source = now.get(item.id);
    if (!source || source.hash === seed) continue;
    const { place } = source;
    if (filters.scope && filters.scope !== "both" && place.source !== filters.scope) continue;
    if (filters.kind && place.kind !== filters.kind) continue;
    if (filters.origin && place.origin !== filters.origin) continue;
    if (filters.scene && place.scene !== filters.scene) continue;
    if (filters.onlyAllowed && !place.allowed) continue;
    byHash.set(source.hash, [...(byHash.get(source.hash) ?? []), source]);
  }
  const ids = new Set<string>();
  const alsoAt = new Map<string, string[]>();
  for (const same of byHash.values()) {
    // Of several copies, the asking unit's own is the one answered.
    same.sort((a, b) => Number(isWithin(b.place.workspace, within)) - Number(isWithin(a.place.workspace, within)));
    // Leaving out one copy leaves out the file: it is what was seen already.
    if (same.some(({ id }) => without.has(id))) continue;
    ids.add(same[0]!.id);
    alsoAt.set(same[0]!.id, same.slice(1).map(({ id }) => id));
  }
  return { filter: { ids }, ids, alsoAt };
}

function placeOf({ dir, now, within }: Asked, item: IndexedItem<Meta>, alsoAt: readonly string[] = []): MediaPlace {
  const { place, hash } = now.get(item.id)!;
  const inUnit = [place.workspace, place.path].filter(Boolean).join("/");
  const still = lstatSync(stillOf(dir, hash), { throwIfNoEntry: false })?.isFile() ? `${MEANING_DIR.replaceAll("\\", "/")}/${STILLS}/${hash.replace(/^sha256:/, "")}.jpg` : null;
  return { ...place, inUnit: isWithin(place.workspace, within), preview: place.kind === "image" ? inUnit : place.sheet ? null : still, alsoAt: [...alsoAt] };
}

export interface QuestionOptions extends MediaFilters {
  policy: LicencePolicy;
  limit?: number;
  signal?: AbortSignal;
}

type Found = Awaited<ReturnType<MediaIndex<Meta>["byDescription"]>>;
const foundOf = (project: string, asked: Asked, { ids, alsoAt }: ReturnType<typeof admitted>, hits: Found): MediaFound => ({
  project, unit: asked.key, model: asked.index.model, searched: ids.size, notIndexed: asked.behind,
  hits: hits.map(({ item, at, score, picture, words }) => ({
    media: placeOf(asked, item, alsoAt.get(item.id)), at, score: round(score), picture: round(picture), words: words === null ? null : round(words),
  })),
});

/** The media nearest to a description, each once, with the instant that matched best. */
export async function findByMeaning(root: string, unit: MediaUnit, embedder: Embedder, description: string, options: QuestionOptions & { wordsWeight?: number }): Promise<MediaFound> {
  const asked = await ask(root, unit, embedder, options);
  const may = admitted(asked, options);
  const hits = await asked.index.byDescription(description, {
    ...may.filter, limit: options.limit ?? 10, wordsWeight: options.wordsWeight ?? 0, wordsOf: ({ id }) => asked.now.get(id)!.words,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return foundOf(unit.channel, asked, may, hits);
}

/** Media near one of them that do not repeat each other. */
export async function findSimilar(root: string, unit: MediaUnit, embedder: Embedder, id: string, options: QuestionOptions & { at?: number; diversity?: number }): Promise<MediaFound> {
  const asked = await ask(root, unit, embedder, options);
  if (!asked.now.has(id)) throw new NotIndexed(`"${id}" is not in the index of ${unit.channel}: ids are those pva_find_by_meaning answers`);
  const may = admitted(asked, options, id);
  const hits = await asked.index.like(id, {
    ...may.filter, limit: options.limit ?? 10, diversity: options.diversity ?? 0.5, ...(options.at === undefined ? {} : { at: options.at }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return foundOf(unit.channel, asked, may, hits);
}

/** Of a list, the ones most unlike each other. */
export async function pickDifferent(
  root: string, unit: MediaUnit, embedder: Embedder, ids: readonly string[], limit: number, options: { policy: LicencePolicy; signal?: AbortSignal },
): Promise<MediaPicked> {
  const asked = await ask(root, unit, embedder, options, ids);
  const missing = [...new Set(ids)].filter((id) => !asked.now.has(id));
  const picks = await asked.index.mostDifferent(ids.filter((id) => asked.now.has(id)), limit, options.signal ? { signal: options.signal } : {});
  return {
    project: unit.channel, unit: asked.key, model: asked.index.model, notIndexed: missing,
    picks: picks.map(({ item, apart }) => ({ media: placeOf(asked, item), apart: apart === null ? null : round(apart) })),
  };
}

