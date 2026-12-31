/**
 * TypeScript bindings generated from place-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/place-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Level } from "./research.js";
import type { ReadProblem, ReadLimit, HeldFile, PlaceSet } from "./character-answers.js";
import type { Slug, PlaceName, PlaceText, PlacePictures, PlaceTags } from "./place.js";
import type { GatewayError } from "./gateway-error.js";

export type PlaceRevision = string;

export interface PlaceElsewhere {
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** Its folder. */
  path: string;
}

export interface PlacePictureSeen {
  file: HeldFile;
  note: string | null;
}

export interface PlaceUse {
  series: string;
  episode: string;
}

export interface SetAsker {
  series: string;
  episode: string;
}

export interface SetJob {
  /** As in `pending` of the set. */
  step: string;
  askedBy: SetAsker;
  startedAt: string;
  /** Whether the provider said it has it. False: the step, asked for again by the same episode, goes on with it. */
  heard: boolean;
}

export interface SharedSet {
  /** What it holds, as a film's set is said; its paths are from the folder of the place's level. */
  set: PlaceSet;
  /** The episode that began it. Null when its record does not say. */
  askedBy: SetAsker | null;
  job: SetJob | null;
}

export interface SeenPlace {
  id: string;
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** Its folder. */
  path: string;
  /** `usable`: it can be used. `broken`: its record is not one, and it is passed over for the one of the level above. `not-read`: it is a link, or past a ceiling: which of the two is used is not known here. */
  state: "usable" | "broken" | "not-read";
  /** The state location.yaml was read at: what a change of it names in `expectedRevision`. Null when it was not read. */
  revision: PlaceRevision | null;
  name: string | null;
  text: string | null;
  pictures: PlacePictureSeen[];
  tags: string[];
  createdAt: string | null;
  /** The whole place of the same id that this one is seen in place of. They are never merged. */
  hides: PlaceElsewhere | null;
  /** Of one that is `broken`: the place of the same id that is used while it is. Null when there is none, or when that one was not read. */
  instead: PlaceElsewhere | null;
  /** Its 3D sets. None of one that is `not-read`. */
  sets: SharedSet[];
  /** The episodes of the level asked that name it, as each one's series sees it: those that name a series' own place of this id are not here. */
  usedIn: PlaceUse[];
  problems: ReadProblem[];
}

export interface LevelPlaces {
  /** The level asked. */
  at: Level;
  places: SeenPlace[];
  /** What the episodes of the level name and no place answers to: no error of theirs, and one made under the id is used from then on. */
  missing: MissingPlace[];
  /** What could not be read beside them. */
  problems: ReadProblem[];
  /** The ceilings the reading reached: what is beyond them is not here. Empty when all was read. */
  limits: ReadLimit[];
}

export interface PlaceCreation {
  /** The place's id, which does not change: episodes name it by it. */
  id: Slug;
  name: PlaceName;
  text?: PlaceText;
  pictures?: PlacePictures;
  tags?: PlaceTags;
}

export interface PlaceChange {
  name?: PlaceName;
  /** Null for none. */
  text?: PlaceText | null;
  /** All of them, in their order; null for none. A picture taken out is a file of the place still. */
  pictures?: PlacePictures | null;
  /** All of them; null for none. */
  tags?: PlaceTags | null;
  /** The `revision` that GET {level}/places answered. In another state the change is refused 409 `CONFLICT`, with the revision there is in `details.currentRevision`, and nothing is written. */
  expectedRevision: PlaceRevision;
}

export interface PlaceChanged {
  /** As GET {level}/places says it, with the `revision` for the next change. */
  place: SeenPlace;
  /** The ceilings that reading it back reached, as in LevelPlaces: with one, its `usedIn` or its pictures may not be all. The change was made whole. */
  limits: ReadLimit[];
}

export type PlaceRefusal = GatewayError & {
  error?: "BAD_REQUEST" | "UNAUTHORIZED" | "OPERATOR_REQUIRED" | "ENGINE_RECORD" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND" | "SCENE_NOT_FOUND" | "a-film" | "no-place" | "place-exists" | "CONFLICT" | "FILE_BUSY" | "invalid-place" | "not-read";
  details?: {
    /** With `CONFLICT`: the state location.yaml is in; null when there is none. */
    currentRevision?: PlaceRevision | null;
    /** With `not-read`: what was not read, and why. */
    problem?: ReadProblem;
    /** With `BAD_REQUEST` and `invalid-place`: where what was given, or the record, does not hold. */
    problems?: {
    code?: string;
    path: string;
    message: string;
  }[];
  };
};

export interface MissingPlace {
  id: string;
  namedIn: PlaceUse[];
}
