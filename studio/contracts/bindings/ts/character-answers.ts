/**
 * TypeScript bindings generated from character-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/character-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Level } from "./research.js";
import type { Can, Maker, Licence, Tree } from "./character.js";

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
  name: string | null;
  summary: string | null;
  nature: string | null;
  status: "draft" | "ready" | "retired" | null;
  /** The voice it speaks with. */
  voice: string | null;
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
  roles: CastMember[];
  /** What could not be read of it. */
  problems: ReadProblem[];
  /** The ceilings the reading reached: what is beyond them is not here. Empty when all was read. */
  limits: ReadLimit[];
}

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
