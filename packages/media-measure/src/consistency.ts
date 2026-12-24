// How close pictures stay to the references they were made from, as an
// index that means the same thing whatever compares the pictures:
//
//   0  no closer to the references than unrelated pictures are;
//   1  as close to the references as the references are to one another.
//
// A raw similarity says little: two unrelated photographs can score 0.8 with
// one embedder and 0.2 with another. Calibrated against pictures known to be
// unrelated (the floor) and against the references' own likeness (the
// ceiling), the same number can be read, compared and held to a threshold.

import { fileInput } from "@av/media-input";
import { MeasureError, ffmpegOf, round, run, span, stream, type Span, type Tools } from "./run.js";

/** A picture as an embedder gets it: RGB, three bytes a pixel, rows from the top. */
export interface Picture {
  width: number;
  height: number;
  rgb: Uint8Array;
}

/**
 * What turns a picture into a vector. Named and versioned: a result records
 * both, because an index is only comparable with another made by the same one.
 */
export interface Embedder {
  name: string;
  version: string;
  /** The size pictures are handed over at (scaled by area, aspect not kept). */
  input: { width: number; height: number };
  embed(picture: Picture): Float32Array | Promise<Float32Array>;
}

// ---------------------------------------------------------------------------
// palette-structure: an embedder with no model
// ---------------------------------------------------------------------------
// What it sees: which colours a picture is made of (a histogram in CIELAB,
// where equal distances look equally different), where they sit (the mean
// colour of a 4×4 grid, less the picture's own mean) and where its edges run
// (gradient directions of lightness on the same grid). What it does not: what
// anything IS. Two different faces under the same light on the same wall are
// alike to it; the same face repainted in another palette is not. It measures
// look and composition, never identity.
// ---------------------------------------------------------------------------

const GRID = 4;
const L_BINS = 5, A_BINS = 7, B_BINS = 7;
const DIRECTIONS = 8;
const WEIGHTS = { palette: 0.5, layout: 0.2, structure: 0.3 };
/** A layout whose cells all sit this close to the picture's mean (a thousandth of the range) is no layout: rounding, not composition. */
const LEAST_LAYOUT = 1e-3;

/** sRGB (0–255) to CIELAB under D65. */
function lab(r: number, g: number, b: number): [number, number, number] {
  const linear = (v: number): number => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lr = linear(r), lg = linear(g), lb = linear(b);
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function normalise(v: Float32Array | number[], least = 1e-9): Float32Array {
  let sum = 0;
  for (const x of v) sum += x * x;
  const norm = Math.sqrt(sum);
  const out = new Float32Array(v.length);
  // A part with nothing in it (a flat picture has no layout and no edges) stays zero: it is like nothing.
  if (norm > least) for (let i = 0; i < v.length; i++) out[i] = v[i]! / norm;
  return out;
}

/** A value's two neighbouring bins and its share in each. */
function soft(value: number, low: number, high: number, bins: number): [number, number, number] {
  const position = Math.min(bins - 1, Math.max(0, ((value - low) / (high - low)) * bins - 0.5));
  const first = Math.min(bins - 1, Math.floor(position));
  const second = Math.min(bins - 1, first + 1);
  return [first, second, position - first];
}

function paletteStructure(picture: Picture): Float32Array {
  const { width, height, rgb } = picture;
  const pixels = width * height;
  const lightness = new Float32Array(pixels);
  const palette = new Float32Array(L_BINS * A_BINS * B_BINS);
  const cells = new Float32Array(GRID * GRID * 3);
  const counts = new Float32Array(GRID * GRID);
  let meanL = 0, meanA = 0, meanB = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const [l, a, b] = lab(rgb[p * 3]!, rgb[p * 3 + 1]!, rgb[p * 3 + 2]!);
      lightness[p] = l;
      meanL += l; meanA += a; meanB += b;
      const [l0, l1, lt] = soft(l, 0, 100, L_BINS);
      const [a0, a1, at] = soft(a, -90, 100, A_BINS);
      const [b0, b1, bt] = soft(b, -110, 95, B_BINS);
      for (const [li, lw] of [[l0, 1 - lt], [l1, lt]] as const) {
        for (const [ai, aw] of [[a0, 1 - at], [a1, at]] as const) {
          for (const [bi, bw] of [[b0, 1 - bt], [b1, bt]] as const) palette[(li * A_BINS + ai) * B_BINS + bi] += lw * aw * bw;
        }
      }
      const cell = Math.min(GRID - 1, Math.floor((y * GRID) / height)) * GRID + Math.min(GRID - 1, Math.floor((x * GRID) / width));
      cells[cell * 3] += l; cells[cell * 3 + 1] += a; cells[cell * 3 + 2] += b;
      counts[cell]++;
    }
  }
  meanL /= pixels; meanA /= pixels; meanB /= pixels;
  // The square root makes the cosine of two histograms their Bhattacharyya overlap.
  const paletteRoot = normalise(Array.from(palette, (v) => Math.sqrt(v)));
  const layout = new Float32Array(GRID * GRID * 3);
  for (let c = 0; c < GRID * GRID; c++) {
    const n = counts[c]! || 1;
    layout[c * 3] = (cells[c * 3]! / n - meanL) / 100;
    layout[c * 3 + 1] = (cells[c * 3 + 1]! / n - meanA) / 128;
    layout[c * 3 + 2] = (cells[c * 3 + 2]! / n - meanB) / 128;
  }
  const edges = new Float32Array(GRID * GRID * DIRECTIONS);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const gx = lightness[y * width + x + 1]! - lightness[y * width + x - 1]!;
      const gy = lightness[(y + 1) * width + x]! - lightness[(y - 1) * width + x]!;
      const strength = Math.hypot(gx, gy);
      if (strength < 1) continue;
      // A direction and its opposite are one edge.
      const angle = (Math.atan2(gy, gx) + Math.PI) % Math.PI;
      const position = (angle / Math.PI) * DIRECTIONS;
      const first = Math.floor(position) % DIRECTIONS;
      const share = position - Math.floor(position);
      const cell = Math.min(GRID - 1, Math.floor((y * GRID) / height)) * GRID + Math.min(GRID - 1, Math.floor((x * GRID) / width));
      edges[cell * DIRECTIONS + first] += strength * (1 - share);
      edges[cell * DIRECTIONS + ((first + 1) % DIRECTIONS)] += strength * share;
    }
  }
  const parts: [Float32Array, number][] = [[paletteRoot, WEIGHTS.palette], [normalise(layout, LEAST_LAYOUT), WEIGHTS.layout], [normalise(edges), WEIGHTS.structure]];
  const out = new Float32Array(parts.reduce((n, [v]) => n + v.length, 0));
  let offset = 0;
  for (const [vector, weight] of parts) {
    const scale = Math.sqrt(weight);
    for (let i = 0; i < vector.length; i++) out[offset + i] = vector[i]! * scale;
    offset += vector.length;
  }
  return out;
}

/**
 * The embedder that ships: no model, no weights, the same vector for the same
 * pixels on any machine. It measures palette and composition; it cannot tell
 * who or what is in the picture.
 */
export const paletteStructureEmbedder: Embedder = {
  name: "palette-structure",
  version: "1",
  input: { width: 64, height: 64 },
  embed: paletteStructure,
};

// ---------------------------------------------------------------------------
// Pictures from files
// ---------------------------------------------------------------------------

const scaled = (size: { width: number; height: number }): string => `scale=${size.width}:${size.height}:flags=area,format=rgb24`;

/** An image file (or a video's first frame) at an embedder's size. */
export async function loadPicture(file: string, size: { width: number; height: number }, tools: Tools = {}): Promise<Picture> {
  const done = await run(ffmpegOf(tools), ["-v", "error", ...fileInput(file), "-frames:v", "1", "-vf", scaled(size), "-f", "rawvideo", "-"], tools.signal);
  const bytes = size.width * size.height * 3;
  if (done.code !== 0 || done.stdout.length < bytes) throw new MeasureError("unreadable", `ffmpeg could not read a picture from ${file}: ${done.stderr.trim().slice(-300) || "no frame"}`);
  return { ...size, rgb: new Uint8Array(done.stdout.subarray(0, bytes)) };
}

/** A video's frames, one every `every` seconds from its first, each handed on as it is decoded. */
export async function videoPictures(file: string, every: number, size: { width: number; height: number }, onPicture: (picture: Picture, index: number) => void | Promise<void>, tools: Tools = {}): Promise<number> {
  if (!(every > 0)) throw new MeasureError("bad-options", "`every` is a number of seconds above 0");
  const bytes = size.width * size.height * 3;
  let rest: Buffer = Buffer.alloc(0);
  let index = 0;
  const pending: Promise<void>[] = [];
  // The first failure of `onPicture`, kept as it happens: it may come long before the stream ends, and nothing else waits on it until then.
  let failed: { error: unknown } | null = null;
  const done = await stream(ffmpegOf(tools), ["-v", "error", ...fileInput(file), "-map", "0:v:0",
    "-vf", `select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,${every})',${scaled(size)}`, "-fps_mode", "passthrough", "-f", "rawvideo", "-"], (chunk) => {
    rest = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
    while (rest.length >= bytes) {
      const picture: Picture = { ...size, rgb: new Uint8Array(rest.subarray(0, bytes)) };
      rest = rest.subarray(bytes);
      const at = index++;
      if (failed) continue;
      pending.push(new Promise<void>((resolve) => resolve(onPicture(picture, at))).catch((error: unknown) => { failed ??= { error }; }));
    }
  }, tools.signal);
  if (done.code !== 0) throw new MeasureError("unreadable", `ffmpeg could not read the frames of ${file}: ${done.stderr.trim().slice(-300)}`);
  await Promise.all(pending);
  if (failed) throw (failed as { error: unknown }).error;
  return index;
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

/** The cosine of two vectors: 1 the same direction, 0 nothing shared. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new MeasureError("bad-options", `two embeddings of different lengths (${a.length} and ${b.length}) cannot be compared`);
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; aa += a[i]! * a[i]!; bb += b[i]! * b[i]!; }
  return aa > 0 && bb > 0 ? dot / Math.sqrt(aa * bb) : 0;
}

const mean = (values: number[]): number => values.reduce((sum, v) => sum + v, 0) / values.length;

export interface Calibration {
  /** Mean likeness of the unrelated pictures to the references: the index's 0. */
  floor: number;
  /** Mean likeness of the references to one another: the index's 1. With one reference, 1 (a picture to itself). */
  ceiling: number;
  ceilingFrom: "references" | "identity";
  /** ceiling − floor: how far apart the embedder holds "like the references" and "unrelated". */
  separation: number;
  /**
   * How much the unrelated pictures scatter around the floor, on the index's
   * own scale (their standard deviation over the separation). An index
   * within this of 0 is not told apart from unrelated.
   */
  noise: number;
  /** False when the embedder does not tell the references from unrelated pictures: no index can be read then. */
  usable: boolean;
}

/** Vectors of the references and of pictures known to be unrelated, turned into a scale. */
export function calibrate(references: Float32Array[], unrelated: Float32Array[], options: { minSeparation?: number } = {}): Calibration {
  if (references.length === 0) throw new MeasureError("uncalibrated", "a consistency index needs at least one reference");
  if (unrelated.length === 0) throw new MeasureError("uncalibrated", "a consistency index needs pictures known to be unrelated: without them there is no 0 to measure from");
  const toReferences = unrelated.map((u) => mean(references.map((r) => cosine(u, r))));
  const floor = mean(toReferences);
  const among: number[] = [];
  for (let i = 0; i < references.length; i++) for (let k = i + 1; k < references.length; k++) among.push(cosine(references[i]!, references[k]!));
  const ceiling = among.length > 0 ? mean(among) : 1;
  const separation = ceiling - floor;
  const spread = Math.sqrt(mean(toReferences.map((v) => (v - floor) ** 2)));
  const usable = separation >= (options.minSeparation ?? 0.02);
  return {
    floor: round(floor, 5), ceiling: round(ceiling, 5), ceilingFrom: among.length > 0 ? "references" : "identity",
    separation: round(separation, 5), noise: usable ? round(spread / separation, 4) : 0, usable,
  };
}

/** One picture's index on a calibration's scale; null when the scale is not usable. */
export function indexOf(vector: Float32Array, references: Float32Array[], calibration: Calibration): number | null {
  if (!calibration.usable) return null;
  const near = mean(references.map((r) => cosine(vector, r)));
  return round((near - calibration.floor) / calibration.separation, 4);
}

export type Candidate =
  /** Pictures, each a file. */
  | { images: string[] }
  /** A video, sampled every `every` seconds (by default 2). */
  | { video: string; every?: number };

export interface ConsistencyOptions extends Tools {
  /** The pictures the candidate was made from: a character's released form, a view of a location, frames of a series' look. */
  references: string[];
  /** Pictures known to have nothing to do with the references: other characters, other places, other productions. */
  unrelated: string[];
  /** By default the model-less `paletteStructureEmbedder`. */
  embedder?: Embedder;
  /** A frame whose index is under this is a dip. By default 0.5: nearer to unrelated than to the references. */
  dipBelow?: number;
  /** The least separation a calibration needs to be usable. By default 0.02. */
  minSeparation?: number;
}

export interface ConsistencyFrame {
  /** The picture's file, or the frame's time (s) in the candidate video. */
  source: string | number;
  index: number | null;
}

export interface Consistency {
  embedder: { name: string; version: string };
  calibration: Calibration;
  counts: { references: number; unrelated: number; frames: number };
  frames: ConsistencyFrame[];
  /** null when the calibration is not usable or the candidate has no frames. */
  summary: {
    median: number;
    mean: number;
    minimum: { index: number; source: string | number };
    /** Frames under `dipBelow`. */
    dips: number;
    /** For a video: the stretches it dips in (s). */
    dipSpans: Span[];
  } | null;
  dipBelow: number;
}

/**
 * The consistency of a candidate with its references:
 *
 *   near(frame)  = mean over references of cosine(embed(frame), embed(reference))
 *   floor        = mean over unrelated pictures of near(unrelated)
 *   ceiling      = mean cosine between every two references (1 with a single reference)
 *   index(frame) = (near(frame) − floor) / (ceiling − floor)
 *
 * An index can pass 1 (a frame that is nearly one of the references) and go
 * under 0 (a frame less like them than unrelated pictures are).
 */
export async function referenceConsistency(candidate: Candidate, options: ConsistencyOptions): Promise<Consistency> {
  const embedder = options.embedder ?? paletteStructureEmbedder;
  const embedFile = async (file: string): Promise<Float32Array> => embedder.embed(await loadPicture(file, embedder.input, options));
  if (options.references.length === 0) throw new MeasureError("uncalibrated", "a consistency index needs at least one reference");
  if (options.unrelated.length === 0) throw new MeasureError("uncalibrated", "a consistency index needs pictures known to be unrelated: without them there is no 0 to measure from");
  const references = await Promise.all(options.references.map(embedFile));
  const unrelated = await Promise.all(options.unrelated.map(embedFile));
  const calibration = calibrate(references, unrelated, { minSeparation: options.minSeparation });
  const dipBelow = options.dipBelow ?? 0.5;

  const frames: ConsistencyFrame[] = [];
  let every = 0;
  if ("images" in candidate) {
    for (const file of candidate.images) frames.push({ source: file, index: indexOf(await embedFile(file), references, calibration) });
  } else {
    every = candidate.every ?? 2;
    const vectors: Float32Array[] = [];
    await videoPictures(candidate.video, every, embedder.input, async (picture, i) => { vectors[i] = await embedder.embed(picture); }, options);
    vectors.forEach((vector, i) => frames.push({ source: round(i * every), index: indexOf(vector, references, calibration) }));
  }

  const measured = frames.filter((f): f is ConsistencyFrame & { index: number } => f.index !== null);
  let summary: Consistency["summary"] = null;
  if (calibration.usable && measured.length > 0) {
    const sorted = measured.map((f) => f.index).sort((a, b) => a - b);
    const median = sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2]! : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
    const lowest = measured.reduce((low, f) => (f.index < low.index ? f : low));
    const dipSpans: Span[] = [];
    if (every > 0) {
      for (const f of measured) {
        if (f.index >= dipBelow) continue;
        const at = f.source as number;
        const last = dipSpans[dipSpans.length - 1];
        if (last && Math.abs(last.end - at) < 1e-6) dipSpans[dipSpans.length - 1] = span(last.start, at + every);
        else dipSpans.push(span(at, at + every));
      }
    }
    summary = {
      median: round(median, 4),
      mean: round(mean(sorted), 4),
      minimum: { index: lowest.index, source: lowest.source },
      dips: measured.filter((f) => f.index < dipBelow).length,
      dipSpans,
    };
  }
  return {
    embedder: { name: embedder.name, version: embedder.version },
    calibration,
    counts: { references: references.length, unrelated: unrelated.length, frames: frames.length },
    frames,
    summary,
    dipBelow,
  };
}
