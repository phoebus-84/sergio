/**
 * TypeScript bindings generated from library-answers.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/library-answers.schema.json
 * Auto-generated — do not edit directly.
 */

import type { GatewayError } from "./gateway-error.js";
import type { FilmFormat, PictureApproach, VoiceSource, SoundSource } from "./film.js";
import type { AppliedStyle, StyleNotApplied } from "./film-units.js";
import type { Decider } from "./people.js";

export type Name = string;

export type ProjectKind = "channel" | "film";

export interface ChannelSummary {
  slug: Name;
  /** A channel's title from its channel.json, a film's from its film.yaml; null when it has none, and a client shows the slug (unitTitle and unitName, src/unit-title.mjs, #207). */
  title: string | null;
  /** A channel's series; a film's scenes in its running order. */
  seriesCount: number;
  kind: ProjectKind;
}

export type ChannelList = ChannelSummary[];

export interface SeriesSummary {
  slug: Name;
  /** A series' title from its series.json, a scene's from its scene.yaml; null when it has none, and a client shows the slug (#207). */
  title: string | null;
  /** A series' episodes; a scene's shots. */
  episodeCount: number;
  /** A film's scene only: the sequence its film places it in, null when none does. Absent for a channel's series. */
  sequence?: string | null;
  /** A film's scene only: the act of that sequence, null when it names none. Absent for a channel's series. */
  act?: string | null;
}

export type SeriesList = SeriesSummary[];

export type EpisodeStatus = "idle" | "running" | "awaiting_review" | "blocked" | "completed" | "cancelled" | "failed";

export interface EpisodeSummary {
  slug: Name;
  /** An episode's title from its episode.json, a shot's from its shot.yaml; null when it has none, and a client shows the slug (#207). */
  title: string | null;
  status: EpisodeStatus;
  /** The pipeline it runs: the one its library declares, else the default of what it is (an episode, a film's shot). Where the file that declares it cannot be read the unit is `blocked`, and this names the default all the same: nothing is run by it. */
  pipeline: string;
  /** When the gateway answered, not when the episode last changed. */
  updatedAt: string;
  /** A film's shot only: its final render is current. */
  currentDeliverable?: boolean;
  /** A film's shot only: its cut is invalid or cannot be rendered, or a file it is judged by cannot be read. */
  blocked?: boolean;
  /** A film's shot only: 1 when its final render is stale, else 0. */
  staleCount?: number;
}

export type EpisodeList = EpisodeSummary[];

export type StageState = "pending" | "runnable" | "running" | "blocked" | "failed" | "completed" | "awaiting_review" | "stale";

export interface PipelineStage {
  id: string;
  /** The stage's name in its pipeline, or its id when it has none. */
  name: string;
  status: StageState;
  /** The stages it is built on, as the pipeline declares them. */
  dependsOn: string[];
  /** The artifact labels the pipeline says it writes. */
  produces: string[];
}

export interface ManifestNarration {
  segmentId: string;
  /** The WAV's file name. */
  file: string;
  /** Where /library/ serves it; empty when its path leaves the episode. */
  url: string;
  /** As the manifest measured it. */
  durationSeconds: number;
  pauseAfterMs: number;
  /** Absent when the manifest names none. */
  acceptedAttemptId?: string;
  source: "narration-manifest";
  /** Whether the WAV is on disk. */
  status: "completed" | "missing";
  /** The WAV's modification time; null when it is missing. */
  generatedAt: string | null;
  /** The WAV's bytes; null when it is missing. */
  size: number | null;
}

export interface SidecarNarration {
  file: string;
  url: string;
  /** The sidecar's duration_sec, else the scene's duration, else 0. */
  durationSeconds: number;
  /** The sidecar's voice, or "default". */
  voice: string;
  /** The sidecar's job_id; absent when it has none. */
  jobId?: string;
  source: "legacy-sidecar";
  deprecated: true;
  status: "completed" | "missing";
  generatedAt: string | null;
  size: number | null;
}

export interface SceneAsset {
  file: string;
  url: string;
  size: number;
  generatedAt: string;
  kind: "image" | "video";
}

export interface SceneCaptions {
  segments: {
    /** The cue's start as the SRT writes it: 00:01:29,833. */
    time: string;
    text: string;
  }[];
  count: number;
}

export interface EpisodeScene {
  /** The scene's id; s1, s2… when it has none. */
  id: string;
  index: number;
  /** The curated kind, else "image". */
  kind: string;
  durationSeconds: number;
  startSeconds: number;
  narration: ManifestNarration | SidecarNarration | null;
  asset: SceneAsset | null;
  captions: SceneCaptions | null;
  /** The curated transition as artifacts/episode.json holds it, any JSON value; null when it names none. */
  transition: unknown;
}

export interface EpisodeRender {
  url: string;
  file: string;
  size: number;
  generatedAt: string;
  /** A film's unit only. */
  renderId?: string;
  /** A film's unit only. */
  quality?: RenderQuality;
  /** A film's unit only: the render is still what its cut would render. */
  fresh?: boolean;
}

export interface EpisodeDetail {
  slug: Name;
  /** The unit's title from its manifest (episode.json; film.yaml, scene.yaml, shot.yaml); null when it has none, and a client shows the slug (#207). */
  title: string | null;
  status: EpisodeStatus;
  pipeline: string;
  /** When the gateway answered. */
  updatedAt: string;
  /** The pipeline's stages and where each stands, from the execution service. Absent when the gateway has no library or the pipeline cannot be resolved (the gateway logs why). */
  stages?: PipelineStage[];
  /** An episode's scenes; always empty for a film's unit. Absent when reading the episode's files failed part-way: the gateway then answers what it had. */
  scenes?: EpisodeScene[];
  /** Null when there is none. Absent with `scenes`. */
  render?: EpisodeRender | null;
  /** An episode's QA report as artifacts/qa-report.json (or the render's report beside it) holds it, unread; null when there is none, and always for a film's unit. Absent with `scenes`. */
  qaReport?: Record<string, unknown> | null;
  /** A film's unit: its cut is invalid or cannot be rendered, or a file it is judged by cannot be read. An episode: true where such a file cannot be read, else absent. */
  blocked?: boolean;
  /** When blocked, of an episode as of a film's unit: what is in the way, in a sentence or two. */
  blockedReason?: string;
  /** A film's unit only: 1 when its final render is stale, else 0. */
  staleCount?: number;
}

export type EpisodeDetailAnswer = EpisodeDetail;

export type LibraryNotFoundCode = "CHANNEL_NOT_FOUND" | "SERIES_NOT_FOUND" | "SCENE_NOT_FOUND" | "EPISODE_NOT_FOUND" | "SHOT_NOT_FOUND";

export type LibraryRefusal = GatewayError & {
  error?: LibraryNotFoundCode | "BAD_REQUEST";
  details?: {
    level?: "channel" | "film" | "series" | "scene" | "episode" | "shot";
    /** What is not there, as the route named it: `channel`, `channel/series` or `channel/series/episode`. */
    unit?: string;
  };
};

export interface FilmSummary {
  slug: Name;
  /** The film.yaml's title; null when it has none, and a client shows the slug (#207). */
  title: string | null;
  /** Null when the manifest has none that is a string. */
  logline: string | null;
  /** What the film is delivered as; null when the manifest has none that is a FilmFormat, or does not parse. */
  format: FilmFormat | null;
}

export type FilmList = FilmSummary[];

export type FilmLevel = "film" | "scene" | "shot";

export interface UnitRef {
  channel: Name;
  series: Name;
  episode: Name;
}

export interface ManifestProblem {
  code: string;
  path: string;
  message: string;
}

export interface CutProblem {
  code: string;
  path: string;
  message: string;
  severity: "error" | "warning";
}

export type RenderQuality = "final" | "preview";

export type RenderState = "no-cut" | "invalid-cut" | "blocked" | "not-rendered" | "stale" | "preview" | "current";

export interface RenderPointer {
  renderId: string;
  /** The video, relative to the unit's output/. */
  path: string;
  quality: RenderQuality;
  /** What the render depended on: its cut and the files it read. */
  fingerprint: string;
  frames: number;
  durationSeconds: number;
  /** Frames a second, as the pointer keeps it (#245); absent from a pointer written before it was kept. */
  fps?: number;
  /** The picture's width in pixels; absent as fps is. */
  width?: number;
  /** The picture's height in pixels; absent as fps is. */
  height?: number;
  /** As the pointer says; empty when it says nothing. */
  createdAt: string;
  /** The lossless mix beside the video, relative to output/, when one was kept and is there. */
  mix?: string;
  /** The cut and every file it read are as they were. */
  fresh: boolean;
}

export interface CutChild {
  unit: UnitRef;
  slug: Name;
  /** Null when it has no usable render. */
  renderId: string | null;
  quality: RenderQuality | null;
  fresh: boolean;
}

export interface CutStatus {
  state: RenderState;
  /** One sentence a person or the agent can act on. */
  reason: string;
  cut: {
    /** artifacts/cut.json is there, usable or not. */
    exists: boolean;
    /** Null when there is no usable cut. */
    revision: number | null;
    frames: number;
    seconds: number;
    clips: number;
    tracks: number;
  };
  problems: CutProblem[];
  final: RenderPointer | null;
  preview: RenderPointer | null;
  children: CutChild[];
  /** How the cut differs from what the studio last stored, when it was changed outside its tools; absent otherwise. While `held`, `state` is `blocked`. */
  outside?: CutDrift;
}

export interface CutDrift {
  /** The SHA-256 of the cut file's bytes as found; null when it is not there. */
  hash: string | null;
  /** The revision the found cut carries; null when it has none a cut can have. */
  revision: number | null;
  /** What the studio last stored of the cut. */
  recorded: {
    revision: number;
    /** Who stored it: through the store by a person, the agent or an assembly; `outside` when the studio took note of bytes it did not write; `unknown` for a cut older than the record. */
    by: "agent" | "person" | "assemble" | "outside" | "unknown";
    at: string;
  };
  /** What a person had locked that the change went against (a clip or a track changed, moved or removed; a lock set or lifted), a phrase each; empty when nothing locked was touched. */
  touched: string[];
  /** The operator's mode for the unit, from the film's settings.yaml (`agent.mode`). */
  mode: "guarded" | "free";
  /** True in guarded mode when the change touched something locked and the cut still reads as one (a cut that cannot be read is `invalid-cut`, not held): the cut is not edited by the agent, assembled or rendered until a person keeps it (`POST …/cut/accept`, or a save of the cut by a person) or what was locked is put back. */
  held: boolean;
  /** The cut's file is not there because a person took it away (deleted it, moved it, or kept it gone with `POST …/cut/accept`): nothing holds for what was locked in it. The next cut is written with `expectedRevision` 0, or the recorded one, and goes on from the recorded revision. Left out while it is gone and nobody said so: with something locked, `held`. */
  takenAway?: {
    by: "person";
    at: string;
  };
}

export interface UnitRender {
  /** The video, relative to the library. */
  path: string;
  renderId: string;
  quality: RenderQuality;
  fresh: boolean;
  durationSeconds: number;
  /** A still of it, relative to the library; null when none was made. */
  poster: string | null;
}

export type MadeName = string;

export type CreatedFiles = string[];

export interface ChannelCreated {
  kind: "channel";
  slug: MadeName;
  /** As written in its channel.json: the title asked, trimmed. */
  title: string;
  createdFiles: CreatedFiles;
  /** The style applied to the channel, when one was asked for; null otherwise. Its series read it unless they have their own. */
  style: AppliedStyle | null;
  /** There only when a style was asked for and could not be applied, and the channel is made without it: `style` is null. */
  styleNotApplied?: StyleNotApplied;
}

export interface SeriesCreated {
  kind: "series";
  channel: MadeName;
  slug: MadeName;
  /** As written in its series.json: the title asked, trimmed. */
  title: string;
  createdFiles: CreatedFiles;
  /** The style applied to the series, when one was asked for; null otherwise. Its episodes read it. */
  style: AppliedStyle | null;
  /** There only when a style was asked for and could not be applied, and the series is made without it: `style` is null. */
  styleNotApplied?: StyleNotApplied;
}

export type UnitCreationRefusal = GatewayError & {
  details?: {
    /** With `bad-slug` and `bad-input`: what of the body is refused. */
    field?: "slug" | "channel" | "title" | "description" | "pipeline" | "approach";
    /** With `name-taken`: what the library's listing shows at the name; `folder` for what it does not show (a file, a link, a reserved folder). */
    takenBy?: "channel" | "series" | "film" | "folder";
    level?: "channel";
    /** With `made-unfinished` and `making-not-known`: what `unit` is. */
    kind?: "channel" | "series";
    /** With `made-unfinished`: `unit` is in the library. */
    made?: true;
    /** The name refused, or the channel that is not there: `channel` or `channel/series`. */
    unit?: string;
    /** What is at the unit's own place, by its place in the library, and is not the unit asked for. What stayed of a unit that was taken back: files in it that somebody else wrote meanwhile, or that the disk would not give up, and the folders they are in, its own first; a file is taken away only while it is as the refused call wrote it. Or, with `name-taken`, the folder that somebody else put there meanwhile, of which nothing was changed. Never the folder the unit was to be in. It has the name asked for, and the message says what the library shows there now: what it shows as a unit may be somebody's work, so ask with another name; only what is no unit is to be moved away or removed. The request's key is `kept`. Absent when nothing is there. */
    left?: string[];
  };
};

export type UnitManifest = Record<string, unknown> | null;

export type ApproachOrigin = "film" | "scene" | "series" | "episode";

export interface ApproachInForce {
  picture: {
    value: PictureApproach;
    from: ApproachOrigin;
  } | null;
  /** The sound field by field; null only when no field is given, by the scene or the film. */
  sound: SoundInForce | null;
  direction: {
    value: string;
    from: ApproachOrigin;
  } | null;
}

export interface SoundInForce {
  voice: {
    value: VoiceSource;
    from: ApproachOrigin;
  } | null;
  music: SoundSourceInForce;
  effects: SoundSourceInForce;
  ambience: SoundSourceInForce;
}

export type SoundSourceInForce = {
    value: SoundSource;
    from: ApproachOrigin;
  } | null;

export interface ShotNode {
  level: "shot";
  ref: UnitRef;
  /** `film/scene/shot`: what the routes and the agent's tools take. */
  key: string;
  slug: Name;
  /** The manifest's title; null when it has none, and a client shows the slug (#207). */
  title: string | null;
  /** The unit's directory, relative to the library. */
  path: string;
  manifest: UnitManifest;
  manifestProblems: ManifestProblem[];
  approach: ApproachInForce;
  status: CutStatus;
  render: UnitRender | null;
  /** Where /library/ serves the unit's files. */
  url: string;
  /** Where /library/ serves its render; null when it has none. */
  renderUrl: string | null;
  /** Where /library/ serves its render's still; null when it has none. */
  posterUrl: string | null;
}

export interface SceneNode {
  level: "scene";
  ref: UnitRef;
  key: string;
  slug: Name;
  /** The manifest's title; null when it has none, and a client shows the slug (#207). */
  title: string | null;
  path: string;
  manifest: UnitManifest;
  manifestProblems: ManifestProblem[];
  approach: ApproachInForce;
  status: CutStatus;
  render: UnitRender | null;
  url: string;
  renderUrl: string | null;
  posterUrl: string | null;
  /** The sequence the film places it in; null when none does. */
  sequence: string | null;
  /** That sequence's act; null when it names none. */
  act: string | null;
  /** In cutting order. */
  shots: ShotNode[];
  /** Shots its manifest names that are not on disk. */
  missingShots: string[];
}

export interface NextStep {
  /** The unit's key. */
  unit: string;
  state: RenderState;
  todo: string;
}

export type RenderInProgress = RenderKnown | RenderUnknown;

export interface RenderKnown {
  /** The key of the unit asked for, `film/scene/shot` with `_` for a level. */
  unit: string;
  quality: RenderQuality;
  /** When it started. */
  startedAt: string;
  /** Null until the renderer reports, and for a render another process started. */
  progress: {
    /** The key of the unit being rendered now: the one asked for, or one under it rendered on the way. */
    unit: string;
    /** The renderer's phase: probe, picture, sound, mix, master, mux. */
    phase: string;
    done: number;
    total: number;
  } | null;
}

export interface RenderUnknown {
  unit: null;
  quality: null;
  startedAt: null;
  progress: null;
}

export interface FilmTree {
  level: "film";
  ref: UnitRef;
  key: string;
  slug: Name;
  /** The manifest's title; null when it has none, and a client shows the slug (#207). */
  title: string | null;
  path: string;
  manifest: UnitManifest;
  manifestProblems: ManifestProblem[];
  approach: ApproachInForce;
  status: CutStatus;
  render: UnitRender | null;
  url: string;
  renderUrl: string | null;
  posterUrl: string | null;
  /** In running order. */
  scenes: SceneNode[];
  /** Scenes its sequences name that are not on disk. */
  missingScenes: string[];
  totals: {
    scenes: number;
    shots: number;
    /** How long the film runs: its own cut's length, or the sum of its scenes' when it has none. */
    seconds: number;
    /** Scenes and shots by where their renders stand (the film itself not counted). */
    byState: {
    "no-cut": number;
    "invalid-cut": number;
    blocked: number;
    "not-rendered": number;
    stale: number;
    preview: number;
    current: number;
  };
  };
  /** The first twelve units in the way of the film's final render. */
  next: NextStep[];
  rendering: RenderInProgress | null;
}

export type ReviewOrigin = "human" | "agent" | "policy";

export interface ReviewRecord {
  /** Whose the answer is: only a person's, in a channel that several people decide in (ADR-0127). */
  who?: Decider;
  /** When it was written, as the record says (ISO-8601). */
  at: string;
  origin: ReviewOrigin;
  /** What it says to the person or the agent; null when it says nothing. */
  note: string | null;
}

export interface WaitingReview {
  /** The unit's key, `film/scene/shot` with `_` for the level itself. */
  unit: string;
  ref: UnitRef;
  level: FilmLevel;
  stageId: string;
  /** The stage's name in its pipeline. */
  name: string;
  /** What its last attempt wrote, relative to the unit: what the review is of. */
  outputArtifacts: string[];
  /** The stage's last request for a review; null when its journal holds none. */
  request: ReviewRecord | null;
  /** The rejection of the work under review, with its note: the stage's last answer when it is a rejection and no work was completed or selected for the stage after it (a request asked again with no new work leaves it standing). Null when it has no answer, when its last answer was an approval, and once other work is under review. */
  rejection: ReviewRecord | null;
}

export interface ReviewsWaiting {
  waiting: WaitingReview[];
  /** The units whose stages could not be read, and why: what waits in them is not in `waiting`. */
  unread: {
    unit: string;
    reason: string;
  }[];
}

export interface LibrarySignatures {
  /** When every address given stops opening its file, in Unix seconds: the `exp` in each address. */
  expires: number;
  signed: {
    /** The path as asked. */
    path: string;
    /** The path asked, then `?exp=` and `&sig=`: an address relative to the gateway. */
    url: string;
  }[];
}
