/**
 * TypeScript bindings generated from face-timeline.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/face-timeline.schema.json
 * Auto-generated — do not edit directly.
 */

export type ContentHash = string;

export type Seconds = number;

export type Unit = number;

export type Viseme = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "X";

export interface Source {
  take: string;
  /** The take's WordTiming, relative to the unit. */
  timing: string;
  audioSha256: ContentHash;
  /** Where the take's audio starts in this timeline. */
  offset: Seconds;
}

export interface VisemeEvent {
  t: Seconds;
  v: Viseme;
  phoneme?: string;
  word?: string;
}

export interface Open {
  /** Samples per second. */
  rate: number;
  values: Unit[];
}

export interface Expression {
  from: Seconds;
  to: Seconds;
  /** One of neutral, happy, sad, angry, surprised, asking. */
  name: string;
  intensity: Unit;
  ease: Seconds;
}

export interface Gaze {
  from: Seconds;
  to: Seconds;
  /** camera, a direction (left, up-left…) from where it looks, or a role or player to look at. */
  at: string;
}

export interface Blink {
  t: Seconds;
  why?: "gaze-shift";
}

export interface Saccades {
  seed: number;
  amplitudeDeg: number;
  every: [Seconds, Seconds];
}

export interface Made {
  by: string;
  rules: "it-g2p@1" | "en-cmudict@1" | "energy@1";
  /** How far the mouths move ahead of the sound. */
  lead: Seconds;
  /** The frame rate its holds were made for. */
  fps?: number;
}

export interface FaceTimeline {
  apiVersion: "studio.video/v1alpha1";
  kind: "FaceTimeline";
  role: string;
  duration: number;
  sources: Source[];
  visemeSet: "studio-9";
  visemes: VisemeEvent[];
  open: Open;
  expressions: Expression[];
  gaze: Gaze[];
  blinks: Blink[];
  saccades: Saccades;
  made: Made;
  /** What the maker noticed: m b p and u w spans, words widened, words without a rule, notes. */
  checks?: Record<string, unknown>;
}
