/**
 * TypeScript bindings generated from media-meaning.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/media-meaning.schema.json
 * Auto-generated — do not edit directly.
 */

import type { UnitKey } from "./agent-session.js";

export type MediaId = string;

export type Instant = number;

export interface MediaPlace {
  id: MediaId;
  /** `footage`: a film's footage log. `held`: fetched from an archive or derived from what was, with its record beside it. */
  source: "footage" | "held";
  kind: "video" | "image";
  /** The name footage had where it came from; the title a held item's record gives. */
  title: string;
  /** The unit or source that holds the file, relative to the project; empty for the project itself. */
  workspace: string;
  /** Whether the file is in the asking unit's own folder. A held file that is not is brought in with pva_reuse_local_media, which holds it to the unit's policy again; a film's footage is used where it is. */
  inUnit: boolean;
  /** The file, relative to `workspace`. */
  path: string;
  /** A held file's record, relative to the project: what pva_reuse_local_media takes. Null for footage. */
  recordPath: string | null;
  durationSeconds: number | null;
  /** A clip's contact sheet, relative to the project. Null when it has none. */
  sheet: string | null;
  /** A still to look at, relative to the project, when there is no sheet: the picture itself, or a frame of the video. Null when there is a sheet, or nothing. */
  preview: string | null;
  /** Footage's origin as its log says it; held media are stock. */
  origin: "camera" | "recording" | "stock" | "generated" | "other";
  /** The archive a held file is from. Null for footage. */
  provider: string | null;
  /** The scene footage was shot for, or whose folder holds the file. */
  scene: string | null;
  shot: string | null;
  /** A held file's licence by its id; for footage, what the log says, in its own words. Null when nothing is said. */
  licence: string | null;
  /** Whether the licence policy of the asking unit (its series' over its channel's, or its film's) admits it. Footage of the film's own with no licence said is admitted; a licence that cannot be told is not. */
  allowed: boolean;
  /** Why the policy does not admit it; null when it does. */
  refusal: string | null;
  /** Other places of the project that hold the same bytes: a file is answered once. */
  alsoAt: MediaId[];
}

export interface MediaHit {
  media: MediaPlace;
  /** The instant of a video that matches best; null for a still. */
  at: Instant | null;
  /** What the answers are ordered by. By description, the cosine, or with words blended in a number from 0 to 1; by likeness, the nearness less what repeats those before it. It orders one answer and means nothing beside another's. */
  score: number;
  /** The cosine between the instant's picture and what was asked. Between words and a picture it is low even for a good match: compare it within one answer only. */
  picture: number;
  /** How much of the description the file's own words say; null when they were not asked for. */
  words: number | null;
}

export interface MediaFound {
  /** The film or the channel whose index this is; every path starts from its folder. */
  project: string;
  /** The unit that asked, by its key: `channel/series/episode`, or `film/_/_` for a film. Null when a channel was named alone. */
  unit: UnitKey | null;
  /** The model the index was built with. */
  model: string;
  /** How many files the filters let through: what the hits were chosen among. */
  searched: number;
  /** Files there that the index does not have as they are now, new in the footage log or changed since they were read: refresh it to find them. */
  notIndexed: number;
  hits: MediaHit[];
}

export interface MediaPick {
  media: MediaPlace;
  /** How far it is from the nearest one picked before it: 0 for the same picture. Null for the first. */
  apart: number | null;
}

export interface MediaPicked {
  /** The film or the channel whose index this is; every path starts from its folder. */
  project: string;
  /** The unit that asked, by its key: `channel/series/episode`, or `film/_/_` for a film. Null when a channel was named alone. */
  unit: UnitKey | null;
  model: string;
  /** The ids given that the index does not have, left out. */
  notIndexed: string[];
  picks: MediaPick[];
}

export interface MediaIndexProblem {
  id: MediaId;
  title: string;
  message: string;
}

export interface MediaIndexRefreshed {
  /** The film or the channel whose index this is; every path starts from its folder. */
  project: string;
  /** The unit that asked, by its key: `channel/series/episode`, or `film/_/_` for a film. Null when a channel was named alone. */
  unit: UnitKey | null;
  /** The model and its weights. */
  model: string;
  /** Files in the index now. */
  items: number;
  /** How many of them are in the asking unit's own folder: an episode finds these and the others its channel holds. */
  inUnit: number;
  /** Pictures they are found by: one of a still, several of a clip. */
  moments: number;
  /** Files read by the model this time. */
  embedded: number;
  /** Pictures the model read this time. */
  pictures: number;
  /** Files that had not changed: none was read by the model. */
  kept: number;
  /** Files whose bytes were in the index already under another place: they cost nothing. */
  copied: number;
  /** Files that are no longer there, or can no longer be read, taken out. */
  removed: number;
  problems: MediaIndexProblem[];
  /** Why the whole index was made again (another model, a file not whole); null when it was not. */
  rebuilt: string | null;
  seconds: number;
}

export interface MeaningRefusal {
  /** `model-missing`: the model is not installed on this machine, `message` says how. `runtime-missing`: what runs it was damaged or is not there, and installing it again mends it. `runtime-failed`: it is whole and did not load, stopped or hung; installing it again does not help. `not-indexed`: the project has no index, or not that file. `other-model`, `damaged`: the index has to be made again. `cancelled`: what an index refresh had done is kept. */
  code: "model-missing" | "runtime-missing" | "runtime-failed" | "not-indexed" | "other-model" | "damaged" | "busy" | "cancelled" | "bad-input" | "failed";
  /** A sentence for the person. */
  message: string;
}
