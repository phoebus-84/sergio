/**
 * TypeScript bindings generated from film-units.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/film-units.schema.json
 * Auto-generated — do not edit directly.
 */

import type { StyleScaffold } from "./style";
import type { FilmLevel, UnitRef, ManifestProblem, CutProblem, UnitManifest } from "./library-answers";
import type { GatewayError } from "./gateway-error";

export type LibraryFile = string;

export type UnitDirectory = string;

export interface AppliedStyle {
  id: string;
  title: string;
  scaffold: StyleScaffold;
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
}

export interface SceneCreated {
  level: "scene";
  /** The film, the scene, `_`. */
  ref: UnitRef;
  path: UnitDirectory;
  createdFiles: LibraryFile[];
  existingFiles: LibraryFile[];
}

export interface ShotCreated {
  level: "shot";
  /** The film, the scene, the shot. */
  ref: UnitRef;
  path: UnitDirectory;
  createdFiles: LibraryFile[];
  existingFiles: LibraryFile[];
}

export interface UnitManifestAnswer {
  unit: UnitRef;
  level: FilmLevel;
  /** The unit's film.yaml, scene.yaml or shot.yaml as its file holds it, when it parses to a mapping, unchecked: film.schema.json's Film, Scene or Shot when `problems` is empty. Null when the file is missing or does not parse to a mapping. */
  manifest: UnitManifest;
  /** What is wrong with the manifest, as src/film.mjs reports it; `missing` (the file is not there) and `yaml` (it does not parse) at `$` beside the schema's own rules. Empty when the manifest holds. */
  problems: ManifestProblem[];
}

export type FilmRefusal = GatewayError & {
  /** What there is to say beside the message: a document's problems, the unit being rendered; what the gateway says of its own refusals (a body's `limit`, a unit's `reason`). */
  details?: {
    /** What is wrong with the document the refusal is about: a manifest's problems, or a cut's with their severity. Absent, or empty, when it is about no document. */
    problems?: (ManifestProblem | CutProblem)[];
    /** With `render-in-progress`: the unit being rendered, as `film/scene/shot` with `_` for a level, so a client can show it or wait for it; null while another process has taken the film's render lease and not yet written what it renders (#201). */
    rendering?: string | null;
  };
};
