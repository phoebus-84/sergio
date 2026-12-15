/**
 * TypeScript bindings generated from film-cut.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/film-cut.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Transition } from "./cut-timeline";

export type CutRevisionExpected = number;

export interface CutAssemble {
  /** A scene or the film: join the picture track's clips with this transition instead of a cut. */
  transition?: Transition;
  /** A shot only: the media to cut it from, a path in the shot or `project:<path>` for a file of the film (footage/…). Left out: the newest video under the shot's assets/, or failing that its newest image. */
  media?: string;
  /** A shot only: where the clip starts in its source, in seconds. Left out: 0. */
  in?: number;
  /** A shot only: how long the clip holds, in seconds. Left out: the shot's durationSeconds, or its media's length. */
  seconds?: number;
  /** A shot only: replace a cut that already has clips. Left out or false, such a cut is refused with 409 `cut-exists`. */
  replace?: boolean;
  /** Left out, the cut is guarded only from what changes while the assemble runs: a cut made or mended since the caller read it is replaced. 0 guards a unit that had no cut, or one with no revision: refused once a cut with a revision is there. */
  expectedRevision?: CutRevisionExpected;
}
