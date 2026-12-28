/**
 * TypeScript bindings generated from episode-sections.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/episode-sections.schema.json
 * Auto-generated — do not edit directly.
 */

import type { UnitKey } from "./agent-session.js";

export type SectionState = "current" | "stale" | "failed" | "missing";

export interface SectionReason {
  /** `not-rendered`: it has no file; `spec`: what is shown in it changed; `style`: another release of the series' template draws it otherwise; `picture`: a picture or a clip under it is another file; `narration`: the narration under it was made again, moved or cut; `kit`: the code of a kit changed; `format`: the size or the frame rate of the picture changed; `engine`: the code of Sergio that draws changed; `name`: no file can have its name, which is too long or is another's, and it is not rendered until its id is another; `file`: the file at its name is not the one that was rendered, or is no file of its own; `record`: nothing that can be read says what its file was made from; `timeline`: the episode cannot be compiled as it is; `interrupted`: its last render was cut short; `error`: its last render failed. */
  code: "not-rendered" | "spec" | "style" | "picture" | "narration" | "kit" | "format" | "engine" | "name" | "file" | "record" | "timeline" | "interrupted" | "error";
  /** The same with what it is of. A sentence a person reads. */
  message: string;
}

export interface SectionFile {
  /** In the unit's folder: what a clip of a cut cites. The same from one render to the next. */
  path: string;
  bytes: number;
  /** Of its bytes. Another once the section is rendered again. */
  hash: string;
  /** How many it has; null when no record says it. */
  frames: number | null;
  /** When it was rendered; null when no record says it. */
  madeAt: string | null;
  /** Who asked for it; null when no record says it. */
  by: "human" | "agent" | null;
}

export interface OwnSound {
  item: string;
  /** `name@version`. */
  kit: string;
}

export interface EpisodeSection {
  /** The section's id in the timeline; `before-<id>` and `after-<id>` for the frames that are in no section, `whole` for a timeline that has none. */
  id: string;
  /** Its chapter's, when it has one. */
  title: string | null;
  /** Where it starts in the episode now, in frames; null while the episode cannot be compiled. */
  from: number | null;
  /** How long it is now, in frames; null while the episode cannot be compiled. */
  duration: number | null;
  state: SectionState;
  /** One is being made now. `state` is of the file that is there meanwhile. */
  rendering: boolean;
  /** Why it is not `current`; none when it is. */
  reasons: SectionReason[];
  /** Null when there is none, or when what is at its name is no file of its own. */
  file: SectionFile | null;
  /** Whether a clip of the episode's cut (ADR-0116) cites its file, by its path in the episode, one turned off included; true too while there is no file at its name. Null when it is not known: the cut is there and cannot be read. */
  citedByCut: boolean | null;
  ownSound: OwnSound[];
}

export interface EpisodeSections {
  unit: UnitKey;
  fps: number | null;
  width: number | null;
  height: number | null;
  /** The episode's length; null, as the three before it, while it cannot be compiled. */
  durationInFrames: number | null;
  /** In the episode's order. While it cannot be compiled, those that have a file, none of them `current`. */
  sections: EpisodeSection[];
  /** Files of sections the episode no longer has. A person frees them with the unit's space. */
  leftOver: ({
    /** Whether a clip of the episode's cut cites it, as of a section. */
    citedByCut: boolean | null;
    path: string;
    bytes: number;
  })[];
  /** Why the episode cannot be compiled as it is; none when it can. */
  problems: ({
    code: string;
    message: string;
    path: string | null;
  })[];
}
