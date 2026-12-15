/**
 * TypeScript bindings generated from film-units.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/film-units.schema.json
 * Auto-generated — do not edit directly.
 */

import type { StyleScaffold } from "./style";
import type { UnitRef } from "./library-answers";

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
