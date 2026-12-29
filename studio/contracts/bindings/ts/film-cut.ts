/**
 * TypeScript bindings generated from film-cut.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/film-cut.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Transition } from "./cut-timeline.js";
import type { UnitRef, CutProblem, RenderQuality, CutStatus, CutDrift, RenderInProgress } from "./library-answers.js";

export type CutLevel = "film" | "scene" | "shot" | "episode";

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
  /** A shot or an episode: replace a cut that already has clips, a shot's on its picture track, an episode's on that and on the tracks of its timeline's sounds. Left out or false, such a cut is refused with 409 `cut-exists`. What a person locked there is not replaced: 409 `locked`. */
  replace?: boolean;
  /** Left out, the cut is guarded only from what changes while the assemble runs: a cut made or mended since the caller read it is replaced. 0 guards a unit that had no cut, or one with no revision: refused once a cut with a revision is there. */
  expectedRevision?: CutRevisionExpected;
}

export interface CutStepBack {
  expectedRevision: CutRevisionExpected;
}

export interface CutChange {
  /** Clips, by their ids, on every track. `moved`: at another frame or on another track, and nothing else of it changed; `changed`: anything else of the clip, moved or not. */
  clips: {
    added: number;
    removed: number;
    moved: number;
    changed: number;
  };
  /** Tracks, by their ids. `moved`: at another place among the tracks both cuts have; `changed`: anything of the track but its clips. */
  tracks: {
    added: number;
    removed: number;
    moved: number;
    changed: number;
  };
  markers: {
    added: number;
    removed: number;
    changed: number;
  };
  /** Whether anything else of the cut changed: its master, its format. */
  other: boolean;
}

export interface CutHistoryEntry {
  /** The revision the step gave the cut when it was made. A step taken back or done again gives the cut a new revision, not this one. */
  revision: number;
  /** Who made the step: a `person` (the operator's key, or a person's save through a file route), the `agent` (the gateway's token, or its own tool), an `assemble`, or `outside` for one not known to be anyone's alone: a cut found changed outside the studio's tools and accepted (ADR-0073), or its file written whole by the agent through a file route. */
  by: "person" | "agent" | "assemble" | "outside" | "unknown";
  /** Of an `assemble`: who asked for it. Left out of any other step, whose `by` says it. */
  askedBy?: "person" | "agent";
  /** Of a step in `redo`: who took it back. One of the agent's that a person took back is a person's to do again. */
  takenBackBy?: "person" | "agent";
  at: string;
  change: CutChange;
}

export interface CutHistory {
  undo: CutHistoryEntry[];
  redo: CutHistoryEntry[];
  /** What was kept and cannot be used any more, and which steps that costs: a sentence a person reads. The two lists hold only what can be taken. Left out when nothing is damaged. */
  damaged?: string;
}

export type StoredCut = {
    tracks: unknown[];
  } | null;

export type CutHash = string | null;

export interface CutAnswer {
  unit: UnitRef;
  level: CutLevel;
  cut: StoredCut;
  /** artifacts/cut.json is there, usable or not. */
  exists: boolean;
  hash: CutHash;
  /** How the cut file differs from what the studio last stored, when it was changed outside the studio's tools (ADR-0073); null when it is the cut the studio stored, or none was recorded. A cut the studio stored whose file is not there says so here, with `hash` null and, when a person took it away, `takenAway` (ADR-0116). A cut held for it reads `status.state: blocked` until a person keeps it with POST …/cut/accept (refused to the agent's credential, 403 `operator`). */
  outside: CutDrift | null;
  history: CutHistory;
  /** Only of an answer to a write: the cut was written, and its step back was not kept, or its history was found damaged. Why, in a sentence a person reads. Left out when it was kept. */
  historyNotKept?: string;
  status: CutStatus;
}

export interface NotLaid {
  code: "own-sound" | "fade-curve" | "duck-curve" | "loudness-range" | "level-limited" | "in-picture" | "loop";
  /** A sentence a person reads. */
  message: string;
  /** The items, or the tracks, of the timeline it is of, by their ids. Absent when it is of the whole. */
  items?: string[];
}

export interface CutAssembled {
  unit: UnitRef;
  level: CutLevel;
  cut: StoredCut;
  /** artifacts/cut.json is there, usable or not. */
  exists: boolean;
  hash: CutHash;
  /** How the cut file differs from what the studio last stored, when it was changed outside the studio's tools (ADR-0073); null when it is the cut the studio stored, or none was recorded. A cut the studio stored whose file is not there says so here, with `hash` null and, when a person took it away, `takenAway` (ADR-0116). A cut held for it reads `status.state: blocked` until a person keeps it with POST …/cut/accept (refused to the agent's credential, 403 `operator`). */
  outside: CutDrift | null;
  history: CutHistory;
  /** Only of an answer to a write: the cut was written, and its step back was not kept, or its history was found damaged. Why, in a sentence a person reads. Left out when it was kept. */
  historyNotKept?: string;
  status: CutStatus;
  /** Sentences about what the assemble did: where a shot was cut from, a media shorter than asked, what an episode's cut had and keeps. Empty when there is nothing to say. */
  notes: string[];
  /** Of an episode, always: what its compiled timeline says and the cut does not, or not the same, to be shown to whoever asked. Empty when there is nothing. Absent of a film's unit. */
  notLaid?: NotLaid[];
}

export interface CutCheck {
  problems: CutProblem[];
}

export interface CutRenderStarted {
  /** The key of the unit being rendered, `film/scene/shot` with `_` for a level itself. */
  rendering: string;
  quality: RenderQuality;
  startedAt: string;
}

export interface RenderStopping {
  /** The key of the unit whose render is being stopped. */
  stopping: string;
}

export interface CutRendering {
  rendering: RenderInProgress | null;
}
