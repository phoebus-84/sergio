import { DIRECTIONS, type ExpressionName } from "./expressions.js";
import { mulberry32 } from "./random.js";
import { FACES, MOUTHS, type ExpressionShape, type MouthShape } from "./shapes.js";
import type { FaceTrack } from "./track.js";
import type { Viseme } from "./visemes.js";

/**
 * A face at one moment, as the numbers a drawing needs. The same for every form:
 * a layer on a 3D head, a vector puppet, a sprite choosing its mouth by `v`.
 */
export interface FaceFrame {
  /** The mouth being made. */
  v: Viseme;
  mouth: Omit<MouthShape, "moves">;
  brows: { raise: number; inner: number };
  corners: number;
  /** Upper lids, 0 open to 1 shut (below 0: wider); lower lids lifted, 0..1. */
  lids: { upper: number; lower: number };
  /** Degrees right and up of where the face looks. */
  gaze: { x: number; y: number };
  /** Who or what the face looks at: camera, or someone the drawing knows where to find. */
  look: string;
}

const BLEND = 0.05; // from one mouth to the next
const GAZE_EASE = 0.08;
const BLINK = { close: 0.06, shut: 0.04, open: 0.09 };
const MOUTH_KEYS = ["width", "open", "round", "teeth", "tongue", "press"] as const;
const FACE_KEYS = ["raise", "inner", "corners", "lower", "upper"] as const;

function openAt(track: FaceTrack, t: number): number {
  const { rate, values } = track.open;
  const i = t * rate, a = Math.floor(i);
  if (a < 0 || !values.length) return 0;
  if (a + 1 >= values.length) return values.at(-1)!;
  return values[a]! * (1 - (i - a)) + values[a + 1]! * (i - a);
}

function mouthAt(track: FaceTrack, t: number): { v: Viseme; mouth: FaceFrame["mouth"] } {
  const vs = track.visemes;
  // A closing eases in before its time, so that the lips are shut when the sound is made.
  const starts = vs.map((e) => e.t - (e.v === "A" ? BLEND : 0));
  let k = 0;
  for (let i = 0; i < vs.length; i++) if (starts[i]! <= t) k = i;
  const cur = MOUTHS[vs[k]!.v], prev = k > 0 ? MOUTHS[vs[k - 1]!.v] : cur;
  const s = Math.min(Math.max((t - starts[k]!) / BLEND, 0), 1);
  const mouth = Object.fromEntries(MOUTH_KEYS.map((key) => [key, prev[key] * (1 - s) + cur[key] * s])) as FaceFrame["mouth"];
  if (cur.moves) mouth.open *= 0.15 + 0.85 * Math.sqrt(Math.max(openAt(track, t), 0));
  return { v: vs[k]!.v, mouth };
}

function feelingAt(track: FaceTrack, t: number): ExpressionShape {
  const out = { ...FACES.neutral };
  for (const e of track.expressions) {
    if (t < e.from - e.ease / 2 || t > e.to + e.ease / 2) continue;
    const fadeIn = e.from > 0 ? Math.min(Math.max((t - (e.from - e.ease / 2)) / e.ease, 0), 1) : 1;
    const fadeOut = e.to < track.duration ? Math.min(Math.max((e.to + e.ease / 2 - t) / e.ease, 0), 1) : 1;
    const k = e.intensity * Math.min(fadeIn, fadeOut);
    for (const key of FACE_KEYS) out[key] += (FACES[e.name][key] - FACES.neutral[key]) * k;
  }
  return out;
}

function shutAt(track: FaceTrack, t: number): number {
  let shut = 0;
  for (const b of track.blinks) {
    const d = t - b.t;
    if (d >= 0 && d < BLINK.close) shut = Math.max(shut, d / BLINK.close);
    else if (d >= BLINK.close && d < BLINK.close + BLINK.shut) shut = 1;
    else if (d >= BLINK.close + BLINK.shut && d < BLINK.close + BLINK.shut + BLINK.open) shut = Math.max(shut, 1 - (d - BLINK.close - BLINK.shut) / BLINK.open);
  }
  return shut;
}

/** The small quick moves of the eyes, from the track's seed: the same every time. */
function saccades(track: FaceTrack): { t: number; x: number; y: number }[] {
  const { seed, amplitudeDeg, every } = track.saccades;
  const rnd = mulberry32(seed), out = [];
  for (let t = 0; t < track.duration; t += every[0] + rnd() * (every[1] - every[0])) {
    out.push({ t, x: (rnd() * 2 - 1) * amplitudeDeg + 0, y: (rnd() * 2 - 1) * amplitudeDeg * 0.6 + 0 });
  }
  return out;
}

function gazeAt(track: FaceTrack, t: number, moves: { t: number; x: number; y: number }[]): { gaze: FaceFrame["gaze"]; look: string } {
  const gz = track.gaze;
  let k = 0;
  for (let i = 0; i < gz.length; i++) if (gz[i]!.from <= t) k = i;
  const direction = (at: string) => DIRECTIONS[at] ?? [0, 0];
  const cur = direction(gz[k]?.at ?? "camera"), prev = k > 0 ? direction(gz[k - 1]!.at) : cur;
  let s = k > 0 ? Math.min(Math.max((t - gz[k]!.from) / GAZE_EASE, 0), 1) : 1;
  s = s * s * (3 - 2 * s);
  let look = "camera";
  for (let i = 0; i <= k && i < gz.length; i++) if (!(gz[i]!.at in DIRECTIONS) || gz[i]!.at === "camera") look = gz[i]!.at;
  let jx = 0, jy = 0;
  for (const m of moves) if (m.t <= t) { jx = m.x; jy = m.y; }
  return { gaze: { x: prev[0] * (1 - s) + cur[0] * s + jx + 0, y: prev[1] * (1 - s) + cur[1] * s + jy + 0 }, look };
}

export function frameAt(track: FaceTrack, t: number, moves = saccades(track)): FaceFrame {
  const { v, mouth } = mouthAt(track, t);
  const feeling = feelingAt(track, t);
  const { gaze, look } = gazeAt(track, t, moves);
  return {
    v, mouth,
    brows: { raise: feeling.raise, inner: feeling.inner },
    corners: feeling.corners,
    lids: { upper: Math.max(shutAt(track, t), feeling.upper), lower: feeling.lower },
    gaze, look,
  };
}

/** One frame per video frame, frame i at i / fps, over the whole track. */
export function sampleFace(track: FaceTrack, fps: number): FaceFrame[] {
  const moves = saccades(track);
  return Array.from({ length: Math.ceil(track.duration * fps - 1e-9) }, (_, i) => frameAt(track, i / fps, moves));
}

/** A face at rest, showing a feeling if it is given one. */
export function restFrame(feeling?: { name: ExpressionName; intensity: number }): FaceFrame {
  const out = { ...FACES.neutral };
  if (feeling) for (const key of FACE_KEYS) out[key] += (FACES[feeling.name][key] - FACES.neutral[key]) * feeling.intensity;
  const mouth = Object.fromEntries(MOUTH_KEYS.map((key) => [key, MOUTHS.X[key]])) as FaceFrame["mouth"];
  return {
    v: "X", mouth,
    brows: { raise: out.raise, inner: out.inner }, corners: out.corners,
    lids: { upper: out.upper, lower: out.lower },
    gaze: { x: 0, y: 0 }, look: "camera",
  };
}

/** A face as a kit's prop: its frames at the video's rate, starting `from` seconds into the kit's item. */
export function kitFace(track: FaceTrack, fps: number, from = 0): { fps: number; from: number; frames: FaceFrame[] } {
  return { fps, from, frames: sampleFace(track, fps) };
}
