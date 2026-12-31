/**
 * TypeScript bindings generated from character-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/character-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Level } from "./research.js";
import type { Likeness, Can, Maker, Licence, Tree } from "./character.js";
import type { GatewayError } from "./gateway-error.js";

export interface ReadProblem {
  /** `link`: a symbolic link, which is named and not followed. `not-regular`: neither a file nor a folder, or a folder where a file should be, or the other way about. `missing`: named by a record and not there. `too-large`: over the size that is parsed. `unreadable`: neither YAML nor JSON, or the system, or the engine, could not read it. `invalid`: read, and not what it should be. `name`: a name or a path that is not held. `too-costly`: a record that takes more time or memory to read than one is given. `not-read`: past a ceiling of the reading, or its turn did not come in time. */
  code: "link" | "not-regular" | "missing" | "too-large" | "unreadable" | "invalid" | "name" | "too-costly" | "not-read";
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** Relative to `at`. */
  path: string;
  /** For a person. */
  message: string;
}

export interface ReadLimit {
  /** What there was too much of. In the whole answer: `characters`, `places`, `roles`; names `listed` of its folders; `files` looked at; `bytes` of records read; `time` in milliseconds to read those in YAML, and `waiting` for their turn to be read; `hashed-bytes` of released files compared with what is pinned; `problems`; and the bytes of the `answer` itself. In one entry or one folder: the rest by their name, `entries` being the names of one folder and `names` those of one kind that a form can do. */
  what: "entries" | "listed" | "characters" | "forms" | "releases" | "roles" | "places" | "sets" | "views" | "clips" | "left-out" | "makers" | "tags" | "names" | "pictures" | "posed" | "splats" | "meshes" | "stills" | "pending" | "files" | "bytes" | "time" | "waiting" | "hashed-bytes" | "entry-problems" | "problems" | "answer";
  /** The ceiling. */
  most: number;
  /** How many were left out, in all the places where it was reached; null when it is not known. Of `characters`, the names not looked into. */
  left: number | null;
  at: Level | null;
  /** The first place where it was reached; null when it is of no one place. */
  path: string | null;
}

export interface HeldFile {
  /** Relative to the `at` around it. */
  path: string;
  /** Whether it is there and is a regular file. */
  there: boolean;
  bytes: number | null;
  /** The type the file routes serve it with; null when they know none. */
  contentType: string | null;
}

export type FormMedium = "rig-3d" | "model-3d" | "puppet-2d" | "sprites" | "vector" | "images" | "photo" | "graphic" | "sound" | "voice" | "other";

export interface ReleaseClip {
  name: string;
  file: HeldFile;
  seconds: number | null;
  /** How far the body goes, in its own heights; 0 is on the spot. */
  travel: number | null;
  /** What made it. */
  made: string | null;
  sheet: HeldFile | null;
}

export interface ReleaseFace {
  /** Its folder. */
  path: string;
  layer: HeldFile;
  sheet: HeldFile | null;
  picture: HeldFile | null;
  /** How it was found on the head. */
  found: string | null;
}

export interface ReleaseRecord {
  path: string;
  medium: string | null;
  /** The way it faces in its file. */
  faces: string | null;
  size: number[] | null;
  skeleton: {
    joints: number | null;
    kind: string | null;
  } | null;
  leftOut: {
    name: string;
    why: string;
  }[];
  from: {
    channel: string;
    series: string;
    episode: string;
    path: string;
  } | null;
  madeAt: string | null;
}

export interface CharacterRelease {
  id: string;
  /** Its folder. */
  path: string;
  /** Whether it is what a new casting takes. */
  current: boolean;
  /** `there`: the folder is there and was looked into. `not-read`: it is a link, or no folder, or past a ceiling. */
  state: "there" | "missing" | "not-read";
  /** The folder as it was recorded. Whether the files are still that is said where it is pinned (`GET {level}/cast`). */
  tree: Tree;
  createdAt: string | null;
  note: string | null;
  licence: Licence | null;
  madeWith: Maker[];
  entry: HeldFile | null;
  preview: HeldFile | null;
  clips: ReleaseClip[];
  /** Its sheets of known poses. */
  sheets: HeldFile[];
  face: ReleaseFace | null;
  record: ReleaseRecord | null;
  problems: ReadProblem[];
}

export interface CharacterForm {
  id: string;
  medium: FormMedium;
  mediumNote: string | null;
  title: string | null;
  description: string | null;
  can: Can | null;
  /** Whether a role that names no form wears it. */
  isDefault: boolean;
  /** The release a new casting takes: the one the form names, or its only one. */
  current: string | null;
  releases: CharacterRelease[];
}

export interface HiddenCharacter {
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** Its folder. */
  path: string;
}

export interface SeenCharacter {
  id: string;
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** Its folder. */
  path: string;
  /** `usable`: it can be cast. `broken`: its record is not one, and a casting passes it over for the one of the level above. `not-read`: it is a link, or past a ceiling: which of the two a casting takes is not known here. */
  state: "usable" | "broken" | "not-read";
  /** The state its character.yaml was read at: what a change of it names in `expectedRevision`. Null when it was not opened, which `problems` says. */
  revision: CharacterRevision | null;
  name: string | null;
  summary: string | null;
  nature: string | null;
  status: "draft" | "ready" | "retired" | null;
  /** The voice it speaks with. */
  voice: string | null;
  /** The real person it is drawn from, and what permits it; null when none is said. */
  likeness: Likeness | null;
  tags: string[];
  documents: ({
    /** What it says. */
    as: "identity" | "backstory" | "performance";
    file: HeldFile;
  })[];
  forms: CharacterForm[];
  hides: HiddenCharacter | null;
  problems: ReadProblem[];
}

export interface CharacterList {
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  characters: SeenCharacter[];
  /** What could not be read beside them. */
  problems: ReadProblem[];
  /** The ceilings the reading reached: what is beyond them is not here. Empty when all was read. */
  limits: ReadLimit[];
}

export type CharacterRevision = string;

export interface CharacterCreation {
  /** What casts and scripts name it by. It is not changed after. */
  id: string;
  /** Its name. */
  name: string;
  /** Who this is, in a sentence. */
  summary?: string;
  /** What kind of thing it is, in free words. */
  nature?: string;
  /** A voice of the level's registry, by its key. */
  voice?: string;
  /** The real person it is drawn from, with what permits it. */
  likeness?: Likeness;
  /** Words to find it by. */
  tags?: string[];
  /** character.md: who it is and what never changes about it. */
  identity?: string;
  /** backstory.md: where it comes from, what it wants. */
  backstory?: string;
  /** performance.md: how it moves, speaks and plays a scene. */
  performance?: string;
}

export interface CharacterChange {
  /** Its name. */
  name?: string;
  /** Who this is, in a sentence. */
  summary?: string | null;
  /** What kind of thing it is, in free words. */
  nature?: string | null;
  /** `retired` leaves every role that it holds as it is. */
  status?: "draft" | "ready" | "retired";
  /** A voice of the level's registry, by its key. What else its record says of its voice stays. */
  voice?: string | null;
  /** The whole of it, as it is read: a permission goes with the person it is of. */
  likeness?: Likeness | null;
  /** All of them, in the place of those it has. */
  tags?: string[];
  /** The form a role that names none wears: one it has. */
  defaultForm?: string | null;
  /** A form it has, changed. */
  form?: {
    /** Which. */
    id: string;
    /** Its title. */
    title?: string | null;
    /** What it is and when it is worn. */
    description?: string | null;
    /** The release a new casting takes, a later one or an earlier: one it has. The roles that are cast keep theirs. */
    current?: string;
  };
  /** The `revision` of the character as it was read. In another state the change is refused 409 `CONFLICT`, with the revision there is in `details.currentRevision`, and nothing is written. */
  expectedRevision: CharacterRevision;
}

export interface CharacterCopy {
  /** The `revision` of the character above as it was read. In another state it is refused 409 `CONFLICT`, and nothing is copied. */
  expectedRevision: CharacterRevision;
}

export interface CharacterChanged {
  /** As GET {level}/characters says it, with the `revision` for the next change. */
  character: SeenCharacter;
  /** What could not be read beside them. */
  problems: ReadProblem[];
  /** The ceilings the reading reached: what is beyond them is not here. Empty when all was read. */
  limits: ReadLimit[];
}

export type CharacterRefusal = GatewayError & {
  error?: "BAD_REQUEST" | "PAYLOAD_TOO_LARGE" | "bad-slug" | "UNAUTHORIZED" | "OPERATOR_REQUIRED" | "ENGINE_RECORD" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND" | "SCENE_NOT_FOUND" | "no-character" | "character-exists" | "CONFLICT" | "ENGINE_FOLDER" | "FILE_BUSY" | "no-form" | "invalid-character" | "release-changed" | "other-disk" | "too-large" | "link" | "not-read";
  details?: {
    /** With `CONFLICT`: the state it is in; null when it is not there, or cannot be read. */
    currentRevision?: CharacterRevision | null;
    /** With `CONFLICT`: the one asked. */
    expectedRevision?: CharacterRevision | null;
    /** With `not-read`: what was not read, and why. */
    problem?: ReadProblem;
    /** With `BAD_REQUEST` and `invalid-character`: where what was given, or the character, does not hold. */
    problems?: {
    code?: string;
    path: string;
    message: string;
  }[];
  };
};

export type RoleState = "ready" | "behind" | "on-paper" | "unpinned" | "broken" | "not-checked";

export interface RolePin {
  form: string | null;
  release: string | null;
  treeSha256: string | null;
}

export interface FoundCharacter {
  id: string;
  name: string;
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** Its folder. */
  path: string;
}

export interface CastMember {
  role: string;
  /** The level whose cast.yaml gives the role: the one asked, or for a film's scene that does not cast it, the film. */
  castAt: Level;
  /** The part's name on screen, when it is not the character's. */
  name: string | null;
  standing: "lead" | "regular" | "guest" | "cameo" | "extra" | null;
  /** The voice the part speaks with: the role's, or the character's. */
  voice: string | null;
  note: string | null;
  /** The character as cast.yaml names it. */
  character: string;
  pinned: RolePin;
  state: RoleState;
  /** One sentence for a person. */
  reason: string;
  found: FoundCharacter | null;
  medium: FormMedium | null;
  /** The pinned release's folder, relative to `found.at`. */
  releasePath: string | null;
  /** The release a new casting would take. */
  current: string | null;
}

export interface CastRead {
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** cast.yaml's. */
  path: string;
  /** Whether the level has one of its own. Without it nobody is cast in a series or a film, and a scene has the roles of its film. */
  exists: boolean;
  /** The state cast.yaml was read at: what a change of it names in `expectedRevision`. Null when there is none, and when it could not be read, which `problems` says. */
  revision: CastRevision | null;
  roles: CastMember[];
  /** What could not be read of it. */
  problems: ReadProblem[];
  /** The ceilings the reading reached: what is beyond them is not here. Empty when all was read. */
  limits: ReadLimit[];
}

export type CastRevision = string;

export interface CastRoleChange {
  /** The character by its id, as the level sees it: its own, or that of the level above, whose owner may be named too, as owner/id. Another owner's is taken for the role that holds it already, as `GET {level}/cast` says it, and is else refused 400 `other-owner`. */
  character: string;
  /** The form it wears. The character's default when left out. */
  form?: string;
  /** The release to pin, a later one or an earlier. The form's current one when left out. */
  release?: string;
  /** The part's name on screen; empty for none. */
  name?: string;
  /** How much of a part it is. */
  standing?: "lead" | "regular" | "guest" | "cameo" | "extra";
  /** A voice profile for this part; empty for the character's own. */
  voice?: string;
  /** Empty for none. */
  note?: string;
  /** The `revision` that GET {level}/cast answered; null where there is no cast.yaml. In another state the change is refused 409 `CONFLICT`, with the revision there is in `details.currentRevision`, and nothing is written. */
  expectedRevision: CastRevision | null;
}

export interface CastRoleRemoval {
  /** The `revision` that GET {level}/cast answered, held as a change's is. */
  expectedRevision: CastRevision;
}

export interface CastRoleChanged {
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  /** cast.yaml's. */
  path: string;
  /** The state cast.yaml is in now, for the next change. */
  revision: CastRevision;
  /** The role as GET {level}/cast says it; null once it is taken out. */
  role: CastMember | null;
}

export type CastRefusal = GatewayError & {
  error?: "BAD_REQUEST" | "bad-slug" | "other-owner" | "UNAUTHORIZED" | "OPERATOR_REQUIRED" | "ENGINE_RECORD" | "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND" | "SCENE_NOT_FOUND" | "no-cast" | "no-role" | "CONFLICT" | "FILE_BUSY" | "no-character" | "no-form" | "form-needed" | "no-release" | "invalid-cast" | "too-large" | "not-read";
  details?: {
    /** With `CONFLICT`: the state cast.yaml is in; null when there is none. */
    currentRevision?: CastRevision | null;
    /** With `CONFLICT`: the one asked. */
    expectedRevision?: CastRevision | null;
    /** With `not-read`: what was not read, and why. */
    problem?: ReadProblem;
    /** With `BAD_REQUEST` and `invalid-cast`: where what was given, or the cast, does not hold. */
    problems?: {
    code?: string;
    path: string;
    message: string;
  }[];
  };
};

export interface PlaceSplat {
  quality: string;
  file: HeldFile;
  /** When it was made. */
  at: string | null;
  frames: number | null;
  splats: number | null;
  approvedBy: string | null;
}

export interface PlaceMesh {
  id: string;
  file: HeldFile;
  /** The quality of the splat it was made from. */
  from: string | null;
  /** When it was made. */
  at: string | null;
  texture: string | null;
  targetFaces: number | null;
}

export interface PlaceViews {
  id: string;
  /** Their folder. */
  path: string;
  /** When they were made. */
  at: string | null;
  /** The path of the cameras, in words. */
  along: string | null;
  width: number | null;
  height: number | null;
  /** Whether they have depth. */
  depth: boolean;
  stills: HeldFile[];
  plate: HeldFile | null;
}

export interface PlacePosed {
  /** When. */
  at: string | null;
  frames: number | null;
  /** Their maps of depth and confidence. */
  files: HeldFile[];
}

export interface PlaceSet {
  name: string;
  /** Its folder. */
  path: string;
  /** `not-read`: it is a link, or no folder, or past a ceiling. */
  state: "there" | "not-read";
  provider: string | null;
  createdAt: string | null;
  /** The grid it is on, width x height. */
  size: string | null;
  prompt: string | null;
  /** The pictures it was made from. */
  pictures: HeldFile[];
  posed: PlacePosed | null;
  splats: PlaceSplat[];
  meshes: PlaceMesh[];
  views: PlaceViews[];
  licence: {
    plan: string | null;
    commercialUse: boolean | null;
  } | null;
  /** The steps asked for and not collected yet. */
  pending: string[];
  problems: ReadProblem[];
}

export interface FilmPlace {
  name: string;
  /** Its folder, whether or not there is one. */
  path: string;
  description: HeldFile | null;
  sets: PlaceSet[];
  problems: ReadProblem[];
}

export interface PlaceList {
  /** The level whose folder the paths here are relative to: `GET {that level}/file/<path>` serves each. */
  at: Level;
  places: FilmPlace[];
  /** What could not be read beside them. */
  problems: ReadProblem[];
  /** The ceilings the reading reached: what is beyond them is not here. Empty when all was read. */
  limits: ReadLimit[];
}
