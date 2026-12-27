// ---------------------------------------------------------------------------
// Films, scenes and shots (ADR-0050)
// ---------------------------------------------------------------------------
// A film is the other kind of project a library holds: one self-contained
// work, short or feature length, where a channel is a publication that keeps
// making episodes. It is produced at three levels, each a directory with its
// own manifest, knowledge, cut and renders:
//
//   film.yaml   what the film is, its delivery format, its running order
//   scene.yaml  one scene: its heading, who is in it, its shots in order
//   shot.yaml   one shot: what it shows, how it is framed, where it comes from
//
// This module is the manifests' contract and reads no file: it is imported by
// the browser, which edits them as forms, as well as by the tools that write
// them. Paths are `layout.mjs`'s.
// ---------------------------------------------------------------------------

import schema from "../schemas/v1alpha1/film.schema.json" with { type: "json" };
import catalog from "./film-formats.json" with { type: "json" };
import { FewProblems } from "./problems-said.mjs";
import { check, checkInto, holds } from "./schema-lite.mjs";

export const FILM_API_VERSION = "studio.video/v1alpha1";

const deepFreeze = (value) => {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
};

/** Every delivery format a film can choose by id. A film may also carry its own values. */
export const FILM_FORMATS = deepFreeze(structuredClone(catalog));

/** The catalog format with this id, or undefined. */
export function filmFormat(id) {
  return FILM_FORMATS.find((format) => format.id === id);
}

/** The format a new film gets when none is asked for. */
export const DEFAULT_FILM_FORMAT = "hd-24";

const enumOf = (def, property) => Object.freeze([...schema.$defs[def].properties[property].enum]);

/** Where a shot's picture comes from. */
export const SHOT_SOURCES = enumOf("Shot", "source");
export const SHOT_SIZES = enumOf("Shot", "size");
export const SHOT_ANGLES = enumOf("Shot", "angle");
export const SHOT_MOVEMENTS = enumOf("Shot", "movement");
export const SHOT_SOUNDS = enumOf("Shot", "sound");
export const SCENE_SETTINGS = enumOf("Scene", "setting");

/** What each source means, for a person choosing one and for the agent producing it. */
export const SHOT_SOURCE_DESCRIPTIONS = Object.freeze({
  footage: "Footage shot for the film, ingested into footage/",
  stock: "Stock or archive media with a licence anyone can verify",
  generated: "Made by an image or video model",
  animation: "2D or 3D animation: Blender, rigged vectors",
  graphics: "Programmed graphics: titles, diagrams, motion graphics",
  screen: "A screen or terminal recording",
  mixed: "Several of these, composited in the shot's cut",
});

// ── How a film is meant to be made (#300, ADR-0082) ─────────────────────────

/** Where a film's or a scene's pictures may come from: a shot's sources, `mixed` aside. */
export const PICTURE_SOURCES = Object.freeze([...schema.$defs.PictureSource.enum]);
/** Where its voice comes from. */
export const VOICE_SOURCES = Object.freeze([...schema.$defs.VoiceSource.enum]);
/** Where its music, its effects and its ambience come from: the same words for each. */
const SOUND_SOURCES = Object.freeze([...schema.$defs.SoundSource.enum]);
/** Where its music comes from. */
export const MUSIC_SOURCES = SOUND_SOURCES;
/** Where its sound effects come from. */
export const EFFECTS_SOURCES = SOUND_SOURCES;
/** Where its ambience comes from: the place's continuous sound, a track of its own. */
export const AMBIENCE_SOURCES = SOUND_SOURCES;
/** The fields of a sound approach, each a choice of its own: a scene's field, else the film's; an episode's, else its series'. */
export const SOUND_FIELDS = Object.freeze(Object.keys(schema.$defs.SoundApproach.properties));
/** The parts of an approach, each read on its own: a scene's, else the film's; an episode's, else its series'. */
export const APPROACH_PARTS = Object.freeze(Object.keys(schema.$defs.Approach.properties));

/** The problems of an approach beyond its shape: the source used most is one of the sources named. */
function approachProblems(approach, path) {
  const picture = approach?.picture;
  if (!picture || !Array.isArray(picture.sources) || picture.mostly === undefined) return [];
  if (picture.sources.includes(picture.mostly)) return [];
  return [{ code: "mostly-not-a-source", path: `${path}.picture.mostly`, message: `"${picture.mostly}" is not one of the sources named: ${picture.sources.join(", ")}` }];
}

const isMapping = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

/** What a manifest's approach gives for a part, or for a field of that part; undefined when it gives nothing there. */
function given(manifest, part, field) {
  const approach = manifest?.approach;
  if (!isMapping(approach) || !hasOwn(approach, part)) return undefined;
  if (field === undefined) return approach[part];
  const value = approach[part];
  return isMapping(value) && hasOwn(value, field) ? value[field] : undefined;
}

/** A whole part of an approach (picture, direction) that holds and says something; undefined otherwise. */
function partOf(manifest, part) {
  const value = given(manifest, part);
  if (value === undefined) return undefined;
  // A direction that says nothing, blanks written by hand, is not given.
  if (part === "direction") return holds(schema, schema.$defs.Approach.properties.direction, value) && value.trim() !== "" ? value : undefined;
  if (!holds(schema, schema.$defs.PictureApproach, value)) return undefined;
  if (Object.keys(value).length === 0) return undefined;
  if (approachProblems({ [part]: value }, "$").length > 0) return undefined;
  return value;
}

/** One field of a sound approach that holds; undefined otherwise. */
function soundFieldOf(manifest, field) {
  const value = given(manifest, "sound", field);
  return value !== undefined && holds(schema, schema.$defs.SoundApproach.properties[field], value) ? value : undefined;
}

/**
 * How a unit is meant to be made, by what its own manifest says over what the
 * level above says, each part with the level it comes from: the one rule, for
 * a scene in its film and for an episode in its series.
 */
function readOver(above, own, from) {
  const inForce = (mine, inherited) => {
    if (mine !== undefined) return { value: mine, from: from.own };
    return inherited !== undefined ? { value: inherited, from: from.above } : null;
  };
  const sound = Object.fromEntries(SOUND_FIELDS.map((field) => [field, inForce(soundFieldOf(own, field), soundFieldOf(above, field))]));
  return {
    picture: inForce(partOf(own, "picture"), partOf(above, "picture")),
    sound: Object.values(sound).some((field) => field !== null) ? sound : null,
    direction: inForce(partOf(own, "direction"), partOf(above, "direction")),
  };
}

/**
 * How a film's unit is meant to be made, part by part: the scene's own part,
 * else the film's, with where each comes from; null for a part neither gives.
 * The sound is read field by field (voice, music, effects, ambience are
 * separate choices), and is null only when no field is given anywhere. A shot
 * reads its scene's. What its manifest gives that does not hold (the
 * manifest's problems say where), or says nothing, is read as not given.
 * Pure: the browser reads it from the manifests it holds.
 */
export function approachInForce(film, scene) {
  return readOver(film, scene, { above: "film", own: "scene" });
}

/**
 * The same for an episode, whose own part comes before its series', from
 * their series.json and episode.json; for a series, with no episode. Null is
 * "neither says": whether a file could not be read is the reader's to say.
 */
export function episodeApproachInForce(series, episode) {
  return readOver(series, episode, { above: "series", own: "episode" });
}

/**
 * Problems of an approach alone, as `{code, path, message}`, where it is said
 * (`path`); none when it is an Approach. The first few (problems-said.mjs);
 * `left`, how many more there are.
 */
export function validateApproach(approach, path = "$.approach") {
  const { problems, left } = checkInto(new FewProblems(), schema, schema.$defs.Approach, approach, path);
  return { problems: problems.length > 0 ? problems : approachProblems(approach, path), left };
}

/** The parts of an approach whose fields are each a choice of their own: changed field by field. */
const PARTS_BY_FIELD = new Set(["picture", "sound"]);

/** A part's fields as written: a field null (or undefined) left out, and nothing when no field is left. */
function writtenFields(value) {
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
export function writtenApproach(approach) {
  if (!isMapping(approach)) return approach;
  const parts = Object.entries(approach).flatMap(([part, value]) => {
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
export function changedApproach(current, change) {
  if (!isMapping(change)) return change;
  const merged = { ...(isMapping(current) ? current : {}) };
  for (const [part, value] of Object.entries(change)) {
    merged[part] = PARTS_BY_FIELD.has(part) && isMapping(value) && isMapping(merged[part])
      ? { ...merged[part], ...value }
      : value;
  }
  return writtenApproach(merged);
}

const KINDS = Object.freeze({ Film: "film", Scene: "scene", Shot: "shot" });

function validate(def, doc) {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return [{ code: "type", path: "$", message: `a ${KINDS[def]} manifest must be a mapping` }];
  }
  return check(schema, schema.$defs[def], doc);
}

/**
 * Problems of a parsed film.yaml, as `{code, path, message}`; none when it is a Film.
 *
 * Beyond its shape: a scene belongs to one sequence, sequence ids are unique,
 * and a format that names a catalog id carries that format's size and rate —
 * a film that says `hd-24` and 25 fps would render at one and be described as
 * the other.
 */
export function validateFilm(doc) {
  const problems = validate("Film", doc);
  if (problems.length > 0) return problems;
  const add = (code, path, message) => problems.push({ code, path, message });

  const ids = new Set();
  const placed = new Map();
  (doc.sequences ?? []).forEach((sequence, s) => {
    if (ids.has(sequence.id)) add("duplicate-sequence", `$.sequences[${s}].id`, `sequence "${sequence.id}" is declared twice`);
    ids.add(sequence.id);
    sequence.scenes.forEach((scene, i) => {
      if (placed.has(scene)) add("scene-placed-twice", `$.sequences[${s}].scenes[${i}]`, `scene "${scene}" is already in sequence "${placed.get(scene)}"`);
      else placed.set(scene, sequence.id);
    });
  });

  problems.push(...approachProblems(doc.approach, "$.approach"));

  const known = filmFormat(doc.format.id);
  if (known) {
    for (const key of ["width", "height", "fps"]) {
      if (doc.format[key] !== known[key]) {
        add("format-mismatch", `$.format.${key}`, `format "${known.id}" has ${key} ${known[key]}, not ${doc.format[key]}: change the value, or give the format the film's own id`);
      }
    }
  }
  return problems;
}

/** Problems of a film's format, alone; none when it is a FilmFormat as film.schema.json says. */
export function validateFilmFormat(doc) {
  return check(schema, schema.$defs.FilmFormat, doc);
}

/** Problems of a parsed scene.yaml; none when it is a Scene. */
export function validateScene(doc) {
  const problems = validate("Scene", doc);
  if (problems.length > 0) return problems;
  return approachProblems(doc.approach, "$.approach");
}

/** Problems of a parsed shot.yaml; none when it is a Shot. */
export function validateShot(doc) {
  return validate("Shot", doc);
}

/** The validator of a manifest, by the level it describes. */
export function validateManifest(level, doc) {
  if (level === "film") return validateFilm(doc);
  if (level === "scene") return validateScene(doc);
  if (level === "shot") return validateShot(doc);
  throw new RangeError(`"${level}" is not a film level`);
}

// ── Running order ───────────────────────────────────────────────────────────

/** Slugs sort as a script numbers them: 2 before 10, 10 before 10a. */
export function compareSlugs(a, b) {
  return a.localeCompare(b, "en", { numeric: true });
}

/**
 * The order a list of names is cut in: the ones `declared` names, in its
 * order, then the rest by slug. A declared name that is not on disk is left
 * out and reported, never invented.
 *
 * @param {readonly string[]} declared the order a manifest states
 * @param {readonly string[]} present the names that exist on disk
 * @returns {{order: string[], missing: string[], unlisted: string[]}}
 */
export function runningOrder(declared, present) {
  const have = new Set(present);
  const listed = new Set(declared);
  const order = declared.filter((name) => have.has(name));
  const unlisted = present.filter((name) => !listed.has(name)).sort(compareSlugs);
  return { order: [...order, ...unlisted], missing: declared.filter((name) => !have.has(name)), unlisted };
}

/**
 * A film's scenes in running order, each with the sequence it is in.
 *
 * @param {object|null} film a parsed film.yaml (or null, when it cannot be read)
 * @param {readonly string[]} present the scene directories on disk
 * @returns {{scenes: {scene: string, sequence: string|null, act: string|null}[], missing: string[], unlisted: string[]}}
 */
export function sceneOrder(film, present) {
  const sequences = Array.isArray(film?.sequences) ? film.sequences : [];
  const declared = sequences.flatMap((sequence) => (Array.isArray(sequence.scenes) ? sequence.scenes : []));
  const where = new Map();
  for (const sequence of sequences) {
    for (const scene of Array.isArray(sequence.scenes) ? sequence.scenes : []) {
      if (!where.has(scene)) where.set(scene, sequence);
    }
  }
  const { order, missing, unlisted } = runningOrder([...new Set(declared)], present);
  return {
    scenes: order.map((scene) => ({ scene, sequence: where.get(scene)?.id ?? null, act: where.get(scene)?.act ?? null })),
    missing,
    unlisted,
  };
}

/** A scene's shots in cutting order. */
export function shotOrder(scene, present) {
  return runningOrder(Array.isArray(scene?.shots) ? scene.shots : [], present);
}

// ── Timecode ────────────────────────────────────────────────────────────────

/** `HH:MM:SS:FF` for a frame count at an integer rate. */
export function timecode(frames, fps) {
  const total = Math.max(0, Math.round(frames));
  const ff = total % fps;
  const seconds = Math.floor(total / fps);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}:${pad(ff)}`;
}

/** A duration a person reads: 1h 32m, 4m 05s, 12.5s. */
export function formatRuntime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "–";
  if (seconds < 60) return `${Math.round(seconds * 10) / 10}s`;
  const whole = Math.round(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor(whole / 60) % 60;
  const s = whole % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m ${String(s).padStart(2, "0")}s`;
}
