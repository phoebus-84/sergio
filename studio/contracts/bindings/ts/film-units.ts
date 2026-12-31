/**
 * TypeScript bindings generated from film-units.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/film-units.schema.json
 * Auto-generated — do not edit directly.
 */

import type { StyleScaffold } from "./style.js";
import type { FilmLevel, UnitRef, ManifestProblem, CutProblem, UnitManifest, ApproachInForce } from "./library-answers.js";
import type { GatewayError } from "./gateway-error.js";

export type LibraryFile = string;

export type UnitDirectory = string;

export interface AppliedStyle {
  id: string;
  title: string;
  scaffold: StyleScaffold;
}

export interface StyleNotApplied {
  /** The code the style's routes would refuse with (`FILE_BUSY`, `operator`, `ENGINE_RECORD`, `style-exists`, …); `write-failed` for a write the system refused. */
  code: string;
  /** A sentence for a person: the unit, why, and what to do. */
  message: string;
}

export interface FilmCreated {
  level: "film";
  /** The film as every unit route names it: its slug, `_`, `_`. */
  ref: UnitRef;
  path: UnitDirectory;
  createdFiles: LibraryFile[];
  existingFiles: LibraryFile[];
  /** The style applied, when one was asked for and the film was made by this call; null otherwise. */
  style: AppliedStyle | null;
  /** There only when a style was asked for and the film does not have it: `style` is null; or has it, and its pin does not say so yet: `style` is what was applied. */
  styleNotApplied?: StyleNotApplied;
}

export interface SceneCreated {
  level: "scene";
  /** The film, the scene, `_`. */
  ref: UnitRef;
  path: UnitDirectory;
  createdFiles: LibraryFile[];
  existingFiles: LibraryFile[];
  /** There only when the unit reads a style and its pin does not say so yet; asked for again, it is noted. */
  styleNotApplied?: StyleNotApplied;
}

export interface ShotCreated {
  level: "shot";
  /** The film, the scene, the shot. */
  ref: UnitRef;
  path: UnitDirectory;
  createdFiles: LibraryFile[];
  existingFiles: LibraryFile[];
  /** There only when the unit reads a style and its pin does not say so yet; asked for again, it is noted. */
  styleNotApplied?: StyleNotApplied;
}

export type UnitManifestHash = string | null;

export interface UnitManifestChange {
  /** Fields to set, by name; null removes one. Each replaces the field whole, but `approach`, merged part by part ({ picture?, sound?, direction? }) and inside picture and sound field by field, null removing a part or a field. */
  set?: Record<string, unknown>;
  /** The film's scenes in running order, or the scene's shots in cutting order. A shot has none: 400 `bad-unit`. */
  order?: string[];
  /** The manifest's `hash` as it was read (UnitManifestAnswer), null when the read found no file. When the file is no longer in that state (its bytes changed, it went, or for null a file appeared) the change is refused, 409 `revision-conflict` with `details: { expectedHash, hash }`, and nothing is written. Null with no file still there is answered as a change of a unit with no manifest was before: nothing to set or order is 200 with the problem `missing`, a field or an order 404 `no-unit`. A change with nothing to set and no order compares the state and writes nothing. Left out, the change is applied to the manifest as it is, as before #194: two writers that change different fields both keep theirs, and a field or an order changed since the read is replaced. */
  expectedHash?: UnitManifestHash;
}

export interface UnitManifestAnswer {
  /** The state of the file `manifest` was read from, read with it: what a change sends back as `expectedHash`. Null when there is no file. */
  hash: UnitManifestHash;
  unit: UnitRef;
  level: FilmLevel;
  /** The unit's film.yaml, scene.yaml or shot.yaml as its file holds it, when it parses to a mapping, unchecked: film.schema.json's Film, Scene or Shot when `problems` is empty. Null when the file is missing or does not parse to a mapping. */
  manifest: UnitManifest;
  /** What is wrong with the manifest, as src/film.mjs reports it; `missing` (the file is not there) and `yaml` (it does not parse) at `$` beside the schema's own rules. Empty when the manifest holds. */
  problems: ManifestProblem[];
  /** How the unit is meant to be made, part by part, with where each part comes from (#300): as the film's tree gives it. */
  approach: ApproachInForce;
}

export type FilmRefusal = GatewayError & {
  /** What there is to say beside the message: a document's problems, the unit being rendered; what the gateway says of its own refusals (a body's `limit`, a unit's `reason`). */
  details?: {
    /** What is wrong with the document the refusal is about: a manifest's problems, or a cut's with their severity. Absent, or empty, when it is about no document. */
    problems?: (ManifestProblem | CutProblem)[];
    /** With `revision-conflict` on a manifest: the state the change was made on, null for no file. */
    expectedHash?: UnitManifestHash;
    /** With `revision-conflict` on a manifest: the state its file is in now, null when there is none. Read the manifest again, and repeat the change on it. */
    hash?: UnitManifestHash;
    /** With `revision-conflict` on a control: what it is now. Repeat the change on it. */
    control?: UnitControl;
    /** With `render-in-progress`: the unit being rendered, as `film/scene/shot` with `_` for a level, so a client can show it or wait for it; null while another process has taken the film's render lease and not yet written what it renders (#201). */
    rendering?: string | null;
  };
};

export interface UnitControlValue {
  /** The pipeline's id; null when it cannot be told: `state` is then `unreadable`, or `inline` with no id. */
  pipeline: string | null;
  /** The level whose `pipeline.yaml` says it, the unit's own or one above it; `default` when none does. */
  from: "film" | "scene" | "shot" | "default";
  /** That file, from the library's top; null for the default. */
  file: string | null;
  /** `named`: by its id. `inline`: the file defines a pipeline in its own text, which this route never replaces. `unreadable`: the file is there and what it says cannot be told; `problem` says why. */
  state: "named" | "inline" | "unreadable";
  /** With `unreadable`: which file, and what is wrong with it, a sentence to show. */
  problem?: string;
  /** Whether any stage was claimed or done, or a review asked for or given, in what the value is of: the unit itself for `pipeline`; for `scenes` and `shots`, those under it that no nearer file speaks for. Where it is true, the agent's credential changes the value only to one that asks a person as much; a person's changes it to any. */
  underWay: boolean;
  /** The first unit under way in what the value is of whose asking cannot be told as things are: the agent's credential is refused every change of the value until that is put right, and a person's is not. Null when there is none. A reader that finds no such field knows nothing of it. */
  unjudged?: {
    /** The unit as a person names it: the film, its scene and its shot, with a `/` between. */
    unit: string;
    /** Why, in the words the refusal says it: a sentence to show, with files from the library's top. */
    why: string;
  } | null;
}

export interface UnitControl {
  unit: UnitRef;
  level: FilmLevel;
  /** The pipeline this unit runs, wherever it is declared; its level's default where that cannot be told, which `values.pipeline` says. */
  pipeline: string;
  /** What the unit's own `pipeline.yaml` names, for itself and for the levels under it; null for what it does not. */
  declared: {
    pipeline: string | null;
    scenes?: string | null;
    shots?: string | null;
  };
  /** What each level runs when nothing declares otherwise. */
  defaults: {
    film: string;
    scene: string;
    shot: string;
  };
  /** Each value the unit's level has, as it is in force: a film `pipeline`, `scenes` and `shots`; a scene `pipeline` and `shots`; a shot `pipeline`. */
  values: {
    pipeline: UnitControlValue;
    scenes?: UnitControlValue;
    shots?: UnitControlValue;
  };
  /** The state `values` was read in, but for `underWay` and `unjudged`: what a change sends back as `expected`. */
  revision: string;
  /** What a person choosing here is told and is not stopped by, each a sentence to show: a manifest that the unit, or one under it, would read and that cannot be read, so that what it defines is not found. Empty when there is nothing. */
  warnings?: string[];
}

export interface UnitControlChange {
  pipeline?: string | null;
  scenes?: string | null;
  shots?: string | null;
  /** The `revision` last read: the change is made only when the control is still in that state. */
  expected?: string;
}
