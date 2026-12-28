// Type declarations for the film, scene and shot manifests (ADR-0050).

export interface ManifestProblem {
  code: string;
  path: string;
  message: string;
}

export interface Loudness {
  integrated: number;
  truePeak: number;
  range?: number;
}

export interface FilmFormat {
  id: string;
  title?: string;
  width: number;
  height: number;
  fps: number;
  aspect?: string;
  loudness?: Loudness;
}

export interface FilmSequence {
  id: string;
  title?: string;
  act?: string;
  summary?: string;
  scenes: string[];
}

export type PictureSource = "footage" | "stock" | "generated" | "animation" | "graphics" | "screen";
export type VoiceSource = "none" | "synthetic" | "cloned" | "recorded";
/** Where music, effects or ambience come from: the same words for each. */
export type SoundSource = "none" | "code" | "generated" | "stock" | "own";
export type MusicSource = SoundSource;
export type EffectsSource = SoundSource;
export type AmbienceSource = SoundSource;

/** Where the pictures are meant to come from: `mostly` is one of `sources` when both are given. */
export interface PictureApproach {
  sources?: PictureSource[];
  mostly?: PictureSource;
}

export interface SoundApproach {
  voice?: VoiceSource;
  music?: MusicSource;
  effects?: EffectsSource;
  ambience?: AmbienceSource;
}

/** How a film, or one scene of it, a series, or one episode of it, is meant to be made, for the most part (#300, ADR-0082). */
export interface Approach {
  picture?: PictureApproach;
  sound?: SoundApproach;
  direction?: string;
}

export type ApproachPart = keyof Approach;

/** A part of an approach in force for a unit, and the level it comes from. */
export interface ApproachPartInForce<T, From extends string = "film" | "scene"> {
  value: T;
  from: From;
}

export type SoundField = keyof SoundApproach;

/** The sound in force, field by field: each the scene's, else the film's, with where it comes from; null for a field neither gives. */
export type SoundInForce<From extends string = "film" | "scene"> = { [F in SoundField]-?: ApproachPartInForce<NonNullable<SoundApproach[F]>, From> | null };

/**
 * How a unit is meant to be made, part by part; null for a part neither its
 * scene nor its film gives. The sound is read field by field, and is null
 * only when no field is given anywhere.
 */
export interface ApproachInForce<From extends string = "film" | "scene"> {
  picture: ApproachPartInForce<PictureApproach, From> | null;
  sound: SoundInForce<From> | null;
  direction: ApproachPartInForce<string, From> | null;
}

/** The same for an episode, or for a series: each part the episode's own, else its series'. */
export type EpisodeApproachInForce = ApproachInForce<"series" | "episode">;

export interface FilmManifest {
  apiVersion: "studio.video/v1alpha1";
  kind: "Film";
  slug: string;
  title: string;
  logline?: string;
  synopsis?: string;
  genre?: string;
  language?: string;
  runtimeTargetSeconds?: number;
  format: FilmFormat;
  sequences?: FilmSequence[];
  approach?: Approach;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

export type SceneSetting = "int" | "ext" | "int-ext";

export interface SceneManifest {
  apiVersion: "studio.video/v1alpha1";
  kind: "Scene";
  slug: string;
  number?: string;
  title: string;
  heading?: string;
  setting?: SceneSetting;
  location?: string;
  timeOfDay?: string;
  summary?: string;
  characters?: string[];
  durationTargetSeconds?: number;
  shots?: string[];
  approach?: Approach;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

export type ShotSource = "footage" | "stock" | "generated" | "animation" | "graphics" | "screen" | "mixed";
export type ShotSize = "extreme-wide" | "wide" | "full" | "medium-wide" | "medium" | "medium-close" | "close" | "extreme-close" | "insert";
export type ShotAngle = "eye-level" | "high" | "low" | "overhead" | "ground" | "dutch" | "over-the-shoulder" | "point-of-view";
export type ShotMovement = "static" | "pan" | "tilt" | "push-in" | "pull-out" | "track" | "crane" | "handheld" | "steadicam" | "zoom" | "orbit" | "aerial";
export type ShotSound = "sync" | "silent" | "generated";

export interface DialogueLine {
  character: string;
  line: string;
  delivery?: string;
  offscreen?: boolean;
}

export interface ShotManifest {
  apiVersion: "studio.video/v1alpha1";
  kind: "Shot";
  slug: string;
  number?: string;
  title: string;
  description?: string;
  source: ShotSource;
  size?: ShotSize;
  angle?: ShotAngle;
  movement?: ShotMovement;
  lens?: string;
  durationSeconds?: number;
  sound?: ShotSound;
  characters?: string[];
  dialogue?: DialogueLine[];
  notes?: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

export type FilmLevel = "film" | "scene" | "shot";

export declare const FILM_API_VERSION: "studio.video/v1alpha1";
export declare const FILM_FORMATS: readonly Readonly<FilmFormat>[];
export declare const DEFAULT_FILM_FORMAT: string;
export declare function filmFormat(id: string): Readonly<FilmFormat> | undefined;

export declare const SHOT_SOURCES: readonly ShotSource[];
export declare const SHOT_SIZES: readonly ShotSize[];
export declare const SHOT_ANGLES: readonly ShotAngle[];
export declare const SHOT_MOVEMENTS: readonly ShotMovement[];
export declare const SHOT_SOUNDS: readonly ShotSound[];
export declare const SCENE_SETTINGS: readonly SceneSetting[];
export declare const SHOT_SOURCE_DESCRIPTIONS: Readonly<Record<ShotSource, string>>;

export declare const PICTURE_SOURCES: readonly PictureSource[];
export declare const VOICE_SOURCES: readonly VoiceSource[];
export declare const MUSIC_SOURCES: readonly MusicSource[];
export declare const EFFECTS_SOURCES: readonly EffectsSource[];
export declare const AMBIENCE_SOURCES: readonly AmbienceSource[];
export declare const APPROACH_PARTS: readonly ApproachPart[];
export declare const SOUND_FIELDS: readonly SoundField[];
/** A scene's own part, else the film's, part by part, and the sound field by field; a shot reads its scene's. What does not hold, or says nothing, is read as not given. */
export declare function approachInForce(film: unknown, scene: unknown): ApproachInForce;
/** The same of an episode over its series, from their parsed series.json and episode.json; of a series, with no episode. */
export declare function episodeApproachInForce(series: unknown, episode: unknown): EpisodeApproachInForce;
/** Problems of an approach alone, where it is said (`$.approach` by default), the first few, and how many more there are (`left`); none when it is an Approach. */
export declare function validateApproach(approach: unknown, path?: string): { problems: ManifestProblem[]; left: number };
/** An approach as it is written: a direction trimmed, what says nothing left out, undefined when nothing is left. */
export declare function writtenApproach(approach: unknown): unknown;
/** An approach changed part by part, its picture and its sound field by field: null removes, what is not named stays. */
export declare function changedApproach(current: unknown, change: unknown): unknown;

export declare function validateFilm(doc: unknown): ManifestProblem[];
/** Problems of a film's format, alone; none when it is a FilmFormat as film.schema.json says. */
export declare function validateFilmFormat(doc: unknown): ManifestProblem[];
export declare function validateScene(doc: unknown): ManifestProblem[];
export declare function validateShot(doc: unknown): ManifestProblem[];
export declare function validateManifest(level: FilmLevel, doc: unknown): ManifestProblem[];

export declare function compareSlugs(a: string, b: string): number;
export declare function runningOrder(
  declared: readonly string[],
  present: readonly string[],
): { order: string[]; missing: string[]; unlisted: string[] };
export declare function sceneOrder(
  film: Partial<FilmManifest> | null | undefined,
  present: readonly string[],
): { scenes: { scene: string; sequence: string | null; act: string | null }[]; missing: string[]; unlisted: string[] };
export declare function shotOrder(
  scene: Partial<SceneManifest> | null | undefined,
  present: readonly string[],
): { order: string[]; missing: string[]; unlisted: string[] };

export declare function timecode(frames: number, fps: number): string;
export declare function formatRuntime(seconds: number): string;
