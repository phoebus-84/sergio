// ---------------------------------------------------------------------------
// Making a film, a scene, a shot
// ---------------------------------------------------------------------------
// Creation is idempotent and never overwrites: a file that is there stays as
// it is, and the result says which were made and which were found. Every
// level gets what a production unit needs (journal, artifacts, output) beside
// its own knowledge folders, so the same tools work at each.
//
// What a unit is made with is decided here alone (`newFilm`, `newScene`,
// `newShot`). Two make one: createFilm and its like, which ensure it, for the
// agent's tools; and the gateway's routes, which make it once, whole, and
// refuse a name taken (ADR-0125).
//
// A manifest is changed through `updateManifest`, which checks the result
// against the contract before writing it and keeps the file's comments. A
// writer that names the state it read (the file's hash, ReadManifest's
// `hash`) is refused when the file moved on since: the comparison is made on
// the bytes the change is applied to, in the same synchronous read, change
// and rename, so no write of this process comes between them (#194).
// ---------------------------------------------------------------------------

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { parseDocument, stringify } from "yaml";
import {
  FILM_KNOWLEDGE, SCENE_KNOWLEDGE, SCENES_CONTAINER, SHOTS_CONTAINER, UNIT_DIRECTORIES, WORKSPACE_DIR,
  filmPath, projectKind, scenePath, shotPath,
} from "@studio/contracts/src/layout.mjs";
import {
  DEFAULT_FILM_FORMAT, FILM_API_VERSION, filmFormat, validateManifest,
  type Approach, type FilmFormat, type FilmManifest, type SceneManifest, type ShotManifest, type ShotSource,
} from "@studio/contracts/src/film.mjs";
import { placeAsked, putFile } from "@studio/contracts/src/guarded-write.mjs";
import { PathRefused, refuseLinkToNothing, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
import { FilmError, assertSlug, filmUnit, levelOf, manifestHash, manifestName, readManifest, sceneUnit, shotUnit, unitDir, unitLabel, type UnitRef } from "./units.js";

/** What making a unit did; `level` is the level made, so a film's result says `film`. */
export interface CreateResult<L extends "film" | "scene" | "shot" = "film" | "scene" | "shot"> {
  level: L;
  ref: UnitRef;
  path: string;
  createdFiles: string[];
  existingFiles: string[];
}

/** What a unit is made with, by its places in its own folder: its files in the order they are written, each with what it says, and its folders. */
interface Layout {
  files: [place: string, content: string][];
  folders: string[];
}

/** A unit that can be made: its request holds, and what it is to be in is there. Nothing is written yet. */
export interface NewUnit<L extends "film" | "scene" | "shot" = "film" | "scene" | "shot"> extends Layout {
  level: L;
  ref: UnitRef;
  /** Its folder. */
  path: string;
  /** What is written beside it once it is there: a scene's place in its film's sequences. */
  joins?: { file: string; join: () => void };
}

const jsonDocument = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** A unit's journal, and a settings file that says nothing, are made with it. */
const ownOf = (target: string) => (target.split(sep).slice(-2).join("/") === "journal/events.jsonl" ? { own: "journal" as const } : {});

/**
 * Make what a unit is made with. What is there is left as it is, and is not
 * asked for; the rest, and what else the call changes (`joins`), is asked for
 * whole before anything is made, a folder neither (contracts doors.mjs).
 */
function ensure<L extends CreateResult["level"]>(root: string, unit: NewUnit<L>): CreateResult<L> {
  const result: CreateResult<L> = { level: unit.level, ref: unit.ref, path: unit.path, createdFiles: [], existingFiles: [] };
  const files = unit.files.map(([place, content]) => [join(unit.path, place), content] as const);
  // Written through, a link that leads nowhere would have the unit made wherever it says.
  try {
    refuseLinkToNothing(root, result.path);
  } catch (error) {
    throw error instanceof PathRefused ? new FilmError(error.message, "bad-input") : error;
  }
  for (const [target, content] of files) if (!existsSync(target)) placeAsked(target, { ...ownOf(target), content });
  if (unit.joins) placeAsked(unit.joins.file, { here: true });
  for (const [target, content] of files) {
    if (existsSync(target)) result.existingFiles.push(relative(root, target));
    else writeNew(root, target, content, result);
  }
  for (const folder of unit.folders) mkdirSync(join(unit.path, folder), { recursive: true });
  unit.joins?.join();
  return result;
}

function writeNew(root: string, target: string, content: string, result: CreateResult): void {
  const name = relative(root, target);
  try {
    putFile(target, content, { fresh: true, ...ownOf(target) });
    result.createdFiles.push(name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    result.existingFiles.push(name);
  }
}

/** The folder a scene or a shot about to be made goes in, inside the unit above: refused, with nothing made, when a link leads out (ADR-0104). The unit's own folder may be a link its owner made (ADR-0097). */
function refuseElsewhere(root: string, within: string, dir: string): void {
  const holder = dirname(dir);
  try {
    writePlaceSync(within, within, holder);
  } catch (error) {
    if (!(error instanceof PathRefused)) throw error;
    throw new FilmError(`${relative(root, holder)} is not in ${relative(root, within)}: a symbolic link leads out of it`, "bad-input");
  }
}

/** Write through a temporary file, so no reader ever sees half a document; `own`, the record it is that this package keeps. */
export function writeAtomically(target: string, content: string, own?: "cut-record" | "cut-history"): void {
  putFile(target, content, own ? { own } : {});
}

function text(label: string, value: string | undefined, max: number, required = false): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    if (required) throw new FilmError(`${label} must not be empty`, "bad-input");
    return undefined;
  }
  if (trimmed.length > max) throw new FilmError(`${label} is longer than ${max} characters`, "bad-input");
  return trimmed;
}

/** What every production unit has: the folders the journal, the cut and the renders live in. */
function scaffoldOf(level: CreateResult["level"], title: string, description: string): Layout {
  const now = new Date().toISOString();
  return {
    folders: [...UNIT_DIRECTORIES],
    files: [
      [join(WORKSPACE_DIR, "contract.json"), jsonDocument({
        schema: "video-workspace-contracts/workspace-v1", version: "0.1.0", type: level, createdAt: now, updatedAt: now,
      })],
      [join(WORKSPACE_DIR, "metadata.json"), jsonDocument({ title, description, createdAt: now, updatedAt: now })],
      [join("journal", "events.jsonl"), ""],
      [join("reviews", "threads.jsonl"), ""],
      [join("assets", "manifest.json"), jsonDocument({ apiVersion: "v1alpha1", kind: "AssetManifest", assets: [] })],
    ],
  };
}

const clean = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))) as T;

const isMapping = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The parts of an approach whose fields are each a choice of their own: changed field by field. */
const PARTS_BY_FIELD = new Set(["picture", "sound"]);

/** A part's fields as written: a field null (or undefined) left out, and nothing when no field is left. */
function writtenFields(value: Record<string, unknown>): Record<string, unknown> | undefined {
  const fields = Object.entries(value).filter(([, field]) => field !== undefined && field !== null);
  return fields.length > 0 ? Object.fromEntries(fields) : undefined;
}

/**
 * An approach as it is written (#300): its direction trimmed, a field of
 * the picture or the sound that is null left out, a part that says nothing
 * (an empty mapping, a blank direction) left out, and no block at all when
 * no part is left. Anything that is not a mapping is given back as it is,
 * for the manifest's contract to refuse where it is.
 */
function writtenApproach(approach: unknown): unknown {
  if (!isMapping(approach)) return approach;
  const parts = Object.entries(approach).flatMap(([part, value]): [string, unknown][] => {
    if (value === undefined || value === null) return [];
    if (typeof value === "string") return value.trim() ? [[part, value.trim()]] : [];
    if (isMapping(value)) {
      const fields = PARTS_BY_FIELD.has(part) ? writtenFields(value) : Object.keys(value).length > 0 ? value : undefined;
      return fields ? [[part, fields]] : [];
    }
    return [[part, value]];
  });
  return parts.length > 0 ? Object.fromEntries(parts) : undefined;
}

/**
 * An approach changed (#300): part by part, and inside the picture and the
 * sound field by field. A part or a field given replaces it (`sources` given
 * replaces the sources), null removes it, one not named stays; a part left
 * with no field goes, and so does a block left with no part.
 */
function changedApproach(current: unknown, change: unknown): unknown {
  if (!isMapping(change)) return change;
  const merged: Record<string, unknown> = { ...(isMapping(current) ? current : {}) };
  for (const [part, value] of Object.entries(change)) {
    merged[part] = PARTS_BY_FIELD.has(part) && isMapping(value) && isMapping(merged[part])
      ? { ...(merged[part] as Record<string, unknown>), ...value }
      : value;
  }
  return writtenApproach(merged);
}

function refuseBadManifest(level: "film" | "scene" | "shot", manifest: unknown): void {
  const problems = validateManifest(level, manifest);
  if (problems.length > 0) {
    throw new FilmError(`the ${level} cannot be described that way: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, "bad-manifest", problems);
  }
}

export interface CreateFilmInput {
  slug: string;
  title: string;
  logline?: string;
  synopsis?: string;
  genre?: string;
  language?: string;
  runtimeTargetSeconds?: number;
  /** A catalog format id (default hd-24), or the film's own format. */
  format?: string | FilmFormat;
  /** How the film is meant to be made, for the most part (#300): every part optional. */
  approach?: Approach;
}

/** What a film is made with, its request held to what a film may be. */
export function newFilm(root: string, input: CreateFilmInput): NewUnit<"film"> {
  assertSlug("film", input.slug);
  const dir = filmPath(root, input.slug);
  if (existsSync(dir) && projectKind(root, input.slug) !== "film") {
    throw new FilmError(`${input.slug} is already a channel of this library: a film needs its own name`, "name-taken");
  }
  const title = text("title", input.title, 160, true)!;
  const chosen = typeof input.format === "object" ? input.format : filmFormat(input.format ?? DEFAULT_FILM_FORMAT);
  if (!chosen) throw new FilmError(`there is no film format "${String(input.format)}"`, "bad-format");
  const manifest: FilmManifest = clean({
    apiVersion: FILM_API_VERSION,
    kind: "Film" as const,
    slug: input.slug,
    title,
    logline: text("logline", input.logline, 600),
    synopsis: text("synopsis", input.synopsis, 8000),
    genre: text("genre", input.genre, 120),
    language: input.language,
    runtimeTargetSeconds: input.runtimeTargetSeconds,
    format: structuredClone(chosen) as FilmFormat,
    sequences: [],
    approach: writtenApproach(input.approach) as Approach | undefined,
    createdAt: new Date().toISOString(),
  });
  refuseBadManifest("film", manifest);

  const unit = scaffoldOf("film", title, manifest.logline ?? "");
  return {
    level: "film", ref: filmUnit(input.slug), path: dir,
    folders: [...FILM_KNOWLEDGE, SCENES_CONTAINER, ...unit.folders],
    files: [
      // The manifest first: it is what makes the directory a film, and every path below depends on that.
      [manifestName("film"), stringify(manifest)],
      ...unit.files,
      ["settings.yaml", [
        `# Settings for the film ${input.slug}. A scene or a shot may carry its own settings.yaml; the nearest wins.`,
        "#",
        "# budget:              # the film's whole purse: every shot's paid calls count against it",
        "#   currency: USD",
        "#   limitMicros: 50000000",
        "# approvalPolicy:",
        "#   mode: guided       # autopilot | guided | manual",
        "",
      ].join("\n")],
      ["README.md", `# ${title}\n\n${manifest.logline ?? ""}\n`],
      [join("footage", "catalog.json"), jsonDocument({ apiVersion: FILM_API_VERSION, kind: "FootageCatalog", clips: [] })],
    ],
  };
}

/** Make a film, or find it there: what it lacks is made, and what it has stays. */
export const createFilm = (root: string, input: CreateFilmInput): CreateResult<"film"> => ensure(root, newFilm(root, input));

export interface CreateSceneInput {
  film: string;
  slug: string;
  title: string;
  number?: string;
  heading?: string;
  setting?: SceneManifest["setting"];
  location?: string;
  timeOfDay?: string;
  summary?: string;
  characters?: string[];
  durationTargetSeconds?: number;
  /** The sequence of the film the scene joins, at its end; created when the film has none by that id. */
  sequence?: string;
  sequenceTitle?: string;
  act?: string;
  /** The scene's own parts of how the film is meant to be made (#300); a part it does not give is the film's. */
  approach?: Approach;
}

/** What a scene is made with, its request held to what a scene may be. */
export function newScene(root: string, input: CreateSceneInput): NewUnit<"scene"> {
  assertSlug("film", input.film);
  assertSlug("scene", input.slug);
  if (projectKind(root, input.film) !== "film") throw new FilmError(`there is no film ${input.film}`, "no-unit");
  const title = text("title", input.title, 160, true)!;
  const manifest: SceneManifest = clean({
    apiVersion: FILM_API_VERSION,
    kind: "Scene" as const,
    slug: input.slug,
    number: input.number,
    title,
    heading: text("heading", input.heading, 200),
    setting: input.setting,
    location: text("location", input.location, 120),
    timeOfDay: text("timeOfDay", input.timeOfDay, 60),
    summary: text("summary", input.summary, 4000),
    characters: input.characters,
    durationTargetSeconds: input.durationTargetSeconds,
    shots: [],
    approach: writtenApproach(input.approach) as Approach | undefined,
    createdAt: new Date().toISOString(),
  });
  refuseBadManifest("scene", manifest);

  const dir = scenePath(root, input.film, input.slug);
  refuseElsewhere(root, filmPath(root, input.film), dir);
  if (input.sequence) assertSlug("sequence", input.sequence);
  const sequence = input.sequence ? clean({ id: input.sequence, title: text("sequenceTitle", input.sequenceTitle, 160), act: text("act", input.act, 80) }) : null;
  const unit = scaffoldOf("scene", title, manifest.summary ?? "");
  return {
    level: "scene", ref: sceneUnit(input.film, input.slug), path: dir,
    files: [[manifestName("scene"), stringify(manifest)], ...unit.files],
    folders: [...SCENE_KNOWLEDGE, SHOTS_CONTAINER, ...unit.folders],
    ...(sequence ? { joins: { file: join(filmPath(root, input.film), manifestName("film")), join: () => joinSequence(root, input.film, input.slug, sequence) } } : {}),
  };
}

/** Put a scene at the end of a sequence of its film, made when the film has none by that id; one that is in a sequence stays there. */
function joinSequence(root: string, film: string, scene: string, described: { id: string; title?: string | undefined; act?: string | undefined }): void {
  updateManifest<FilmManifest>(root, filmUnit(film), (manifest) => {
    const sequences = (Array.isArray(manifest.sequences) ? manifest.sequences : []) as NonNullable<FilmManifest["sequences"]>;
    if (sequences.some((sequence) => sequence.scenes?.includes(scene))) return manifest;
    let sequence = sequences.find((candidate) => candidate.id === described.id);
    if (!sequence) {
      sequence = { ...described, scenes: [] } as NonNullable<FilmManifest["sequences"]>[number];
      sequences.push(sequence);
    }
    sequence.scenes.push(scene);
    return { ...manifest, sequences };
  });
}

/** Make a scene, or find it there: what it lacks is made, and what it has stays. */
export const createScene = (root: string, input: CreateSceneInput): CreateResult<"scene"> => ensure(root, newScene(root, input));

export interface CreateShotInput {
  film: string;
  scene: string;
  slug: string;
  title: string;
  source: ShotSource;
  number?: string;
  description?: string;
  size?: ShotManifest["size"];
  angle?: ShotManifest["angle"];
  movement?: ShotManifest["movement"];
  lens?: string;
  durationSeconds?: number;
  sound?: ShotManifest["sound"];
  characters?: string[];
  dialogue?: ShotManifest["dialogue"];
  notes?: string;
}

/** What a shot is made with, its request held to what a shot may be. */
export function newShot(root: string, input: CreateShotInput): NewUnit<"shot"> {
  assertSlug("film", input.film);
  assertSlug("scene", input.scene);
  assertSlug("shot", input.slug);
  const sceneDir = scenePath(root, input.film, input.scene);
  if (projectKind(root, input.film) !== "film" || !existsSync(join(sceneDir, manifestName("scene")))) {
    throw new FilmError(`there is no scene ${input.film}/${input.scene}`, "no-unit");
  }
  const title = text("title", input.title, 160, true)!;
  const manifest: ShotManifest = clean({
    apiVersion: FILM_API_VERSION,
    kind: "Shot" as const,
    slug: input.slug,
    number: input.number,
    title,
    description: text("description", input.description, 4000),
    source: input.source,
    size: input.size,
    angle: input.angle,
    movement: input.movement,
    lens: text("lens", input.lens, 60),
    durationSeconds: input.durationSeconds,
    sound: input.sound,
    characters: input.characters,
    dialogue: input.dialogue,
    notes: text("notes", input.notes, 4000),
    createdAt: new Date().toISOString(),
  });
  refuseBadManifest("shot", manifest);

  const dir = shotPath(root, input.film, input.scene, input.slug);
  refuseElsewhere(root, sceneDir, dir);
  const unit = scaffoldOf("shot", title, manifest.description ?? "");
  return {
    level: "shot", ref: shotUnit(input.film, input.scene, input.slug), path: dir,
    files: [[manifestName("shot"), stringify(manifest)], ...unit.files],
    folders: ["assets/video", "assets/images", "assets/audio", ...unit.folders],
  };
}

/** Make a shot, or find it there: what it lacks is made, and what it has stays. */
export const createShot = (root: string, input: CreateShotInput): CreateResult<"shot"> => ensure(root, newShot(root, input));

export interface ManifestWriteOptions {
  /**
   * The state the change was made on: the manifest's `hash` as it was read,
   * null for no file. The change is refused (`revision-conflict`) when the
   * file is no longer in that state (a file appeared, went, or its bytes
   * changed), and nothing is written. Left out, the change is applied to the
   * manifest as it is, as before.
   */
  expectedHash?: string | null;
}

/** A conflict of a manifest's state: the state the writer named, and the one the file is in. */
export class ManifestConflict extends FilmError {
  constructor(message: string, readonly expectedHash: string | null, readonly hash: string | null) {
    super(message, "revision-conflict");
  }
}

function refuseMovedOn(ref: UnitRef, bytes: Buffer | null, expectedHash: string | null | undefined): void {
  if (expectedHash === undefined) return;
  const hash = bytes === null ? null : manifestHash(bytes);
  if (hash === expectedHash) return;
  const name = manifestName(levelOf(ref));
  const how = expectedHash === null ? "appeared" : hash === null ? "went" : "changed";
  throw new ManifestConflict(
    `the ${name} of ${unitLabel(ref)} ${how} since it was read: read it again and repeat the change`,
    expectedHash,
    hash,
  );
}

/** A manifest file's bytes, or null when there is none. */
function manifestBytes(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/**
 * Change a unit's manifest: `change` gets the parsed document and returns the
 * new one, which must hold under the contract or nothing is written. The
 * file's comments and key order are kept where the change leaves them alone.
 */
export function updateManifest<T extends FilmManifest | SceneManifest | ShotManifest>(
  root: string, ref: UnitRef, change: (manifest: T) => T, options: ManifestWriteOptions = {},
): T {
  const level = levelOf(ref);
  const path = join(unitDir(root, ref), manifestName(level));
  const bytes = manifestBytes(path);
  // The state first: a file that appeared or went since it was read is that.
  refuseMovedOn(ref, bytes, options.expectedHash);
  if (bytes === null) throw new FilmError(`${unitLabel(ref)} has no ${manifestName(level)}`, "no-unit");
  const source = bytes.toString("utf-8");
  const document = parseDocument(source);
  if (document.errors.length > 0) throw new FilmError(`${manifestName(level)} of ${unitLabel(ref)} does not parse: ${document.errors[0]!.message.split("\n")[0]}`, "bad-manifest");
  const current = document.toJS() as T;
  const next = change(structuredClone(current));
  const problems = validateManifest(level, next);
  if (problems.length > 0) {
    throw new FilmError(`${unitLabel(ref)}: the change does not hold: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`, "bad-manifest", problems);
  }
  const keys = new Set([...Object.keys(current ?? {}), ...Object.keys(next)]);
  for (const key of keys) {
    const value = (next as unknown as Record<string, unknown>)[key];
    if (value === undefined) document.delete(key);
    else if (JSON.stringify(value) !== JSON.stringify((current as unknown as Record<string, unknown>)?.[key])) document.set(key, value);
  }
  writeAtomically(path, document.toString());
  return next;
}

/** The order a film's scenes or a scene's shots are cut in, as its manifest should state it. */
export function setOrder(root: string, ref: UnitRef, order: string[], options: ManifestWriteOptions = {}): void {
  changeManifest(root, ref, { order }, options);
}

/**
 * What a change of a manifest asks: fields to set (null removes one) and the
 * order of what is under the unit. Every field is replaced whole, but
 * `approach`, which is merged part by part, and inside its picture and its
 * sound field by field: what is given replaces what it names, null removes
 * it, what is not named stays (`approach: null` removes the block).
 */
export interface ManifestChange {
  set?: Record<string, unknown>;
  order?: string[];
}

/**
 * Set fields of a unit's manifest and the order of what is under it, in one
 * write: both hold and are written, or neither is. The order of a scene's
 * shots or of a film's scenes is kept in the unit's own manifest (scene.yaml
 * `shots`, film.yaml `sequences`), so `expectedHash` covers both.
 */
export function changeManifest<T extends FilmManifest | SceneManifest | ShotManifest>(
  root: string, ref: UnitRef, change: ManifestChange, options: ManifestWriteOptions = {},
): T {
  const { set, order } = change;
  if (set) {
    for (const key of ["slug", "kind", "apiVersion"]) {
      if (key in set) throw new FilmError(`"${key}" is what the unit is: it is not changed`, "bad-input");
    }
  }
  const level = levelOf(ref);
  if (order) {
    for (const name of order) assertSlug("unit", name);
    if (new Set(order).size !== order.length) throw new FilmError("the order names a unit twice", "bad-input");
    if (level === "shot") throw new FilmError("a shot has nothing to order", "bad-unit");
  }
  if ((!set || Object.keys(set).length === 0) && !order) {
    // Nothing to change: the state alone is compared, and nothing is written.
    // A write would give the file back as the YAML writer lays it out, and a
    // file written by hand would change its bytes, and its hash, for nothing.
    const bytes = manifestBytes(join(unitDir(root, ref), manifestName(level)));
    refuseMovedOn(ref, bytes, options.expectedHash);
    // No file and nothing to change is what it was before a state was named:
    // the caller answers the manifest as it reads it, `missing`.
    return (bytes === null ? null : parseDocument(bytes.toString("utf-8")).toJS()) as T;
  }
  return updateManifest<T>(root, ref, (manifest) => {
    let next = { ...manifest } as Record<string, unknown>;
    for (const [key, value] of Object.entries(set ?? {})) {
      // The approach is merged part by part, and its picture and sound field by field (#300); null still removes it whole.
      const written = key === "approach" && value !== null ? changedApproach(next[key], value) : value;
      if (written === null || written === undefined) delete next[key];
      else next[key] = written;
    }
    if (order) next = level === "scene" ? { ...next, shots: order } : ordered(next as unknown as FilmManifest, order) as unknown as Record<string, unknown>;
    return next as unknown as T;
  }, options);
}

/** A film's manifest with its scenes in `order`: each keeps the sequence it is in, the order moves it inside it and moves the sequences themselves. */
function ordered(film: FilmManifest, order: string[]): FilmManifest {
  const sequences = Array.isArray(film.sequences) ? film.sequences : [];
  const where = new Map<string, string>();
  for (const sequence of sequences) for (const scene of sequence.scenes) where.set(scene, sequence.id);
  const rebuilt = new Map<string, NonNullable<FilmManifest["sequences"]>[number]>();
  for (const scene of order) {
    const id = where.get(scene);
    if (!id) continue;
    if (!rebuilt.has(id)) rebuilt.set(id, { ...sequences.find((s) => s.id === id)!, scenes: [] });
    rebuilt.get(id)!.scenes.push(scene);
  }
  const loose = order.filter((scene) => !where.has(scene));
  const next = [...rebuilt.values(), ...sequences.filter((s) => !rebuilt.has(s.id)).map((s) => ({ ...s, scenes: s.scenes.filter((scene) => !order.includes(scene)) }))];
  if (loose.length > 0) {
    const rest = next.find((s) => s.id === "unsequenced");
    if (rest) rest.scenes.push(...loose.filter((scene) => !rest.scenes.includes(scene)));
    else next.push({ id: "unsequenced", title: "Unsequenced", scenes: loose });
  }
  return { ...film, sequences: next };
}

export { readManifest };
