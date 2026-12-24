// How much of a video changed between two versions, outside the stretch that
// was meant to change. `before` is the version a correction was asked on,
// `after` the one delivered. The window is the replaced stretch in `before`
// and its replacement in `after`, each widened; what follows the window in
// `after` is carried back by the difference in the stretch's length before
// it is compared, so a sentence that got longer does not make everything
// after it look changed.

import { fileInput } from "@av/media-input";
import { probeMedia } from "./probe.js";
import { MeasureError, ffmpegOf, merged, round, run, span, type Interval, type Span, type Tools } from "./run.js";

export interface LocalityWindow {
  /** The replaced stretch, in `before` (s). */
  before: Interval;
  /** Its replacement, in `after` (s). */
  after: Interval;
}

export interface LocalityThresholds {
  /** Each side of the window is widened by this (s). */
  widen: number;
  /** A frame whose SSIM against its counterpart is under this has changed. */
  ssim: number;
  /** A 100 ms window of sound whose correlation with its counterpart is under this has changed. */
  correlation: number;
  /** The length of a window of sound (s). */
  audioWindow: number;
  /** Sound under this level (dBFS) on both sides is the same silence, whatever its correlation. */
  silenceLevelDb: number;
  /** The share of changed frames, or windows, at most this passes. */
  share: number;
}

/** Provisional until the same timeline has been rendered twice on one machine and the difference measured. */
export const LOCALITY_THRESHOLDS: LocalityThresholds = {
  widen: 0.5,
  ssim: 0.98,
  correlation: 0.95,
  audioWindow: 0.1,
  silenceLevelDb: -60,
  share: 0.01,
};

export interface LocalityOptions extends Tools {
  /** Without a window the two files are compared whole, frame for frame. */
  window?: LocalityWindow;
  thresholds?: Partial<LocalityThresholds>;
  /** The sound is compared as mono at this rate (Hz). By default 16000. */
  audioRate?: number;
}

export interface LocalityPart {
  /** Frames (or windows of sound) outside the window that have a counterpart in `before`. */
  compared: number;
  /** Of those, the ones under the threshold. */
  below: number;
  /** Frames (or windows) outside the window with no counterpart: one version is longer there. They count as changed. */
  unmatched: number;
  /** (below + unmatched) / (compared + unmatched). */
  share: number;
  passes: boolean;
  /** Where the changes are, in `after`'s time. */
  changed: Span[];
  /** The lowest value met, and where (in `after`'s time). */
  lowest: { value: number; at: number } | null;
}

export interface Locality {
  window: LocalityWindow | null;
  thresholds: LocalityThresholds;
  /** null when neither version has a picture. */
  video: LocalityPart | null;
  /** null when neither version has sound. */
  audio: LocalityPart | null;
}

/** A stretch of `after` and the stretch of `before` it is compared with, in units (frames or samples) from each file's start. */
interface Pairing {
  after: number;
  before: number;
  /** Units to compare; Infinity for "to the end". */
  length: number;
}

/** The head (before the window) and the tail (after it), in units of `perSecond`. */
function pairings(window: LocalityWindow | undefined, widen: number, perSecond: number): Pairing[] {
  if (!window) return [{ after: 0, before: 0, length: Infinity }];
  const head = Math.floor((Math.min(window.before.start, window.after.start) - widen) * perSecond + 1e-6);
  const tailAfter = Math.ceil((window.after.end + widen) * perSecond - 1e-6);
  const shift = Math.round((window.after.end - window.before.end) * perSecond);
  const out: Pairing[] = [];
  if (head > 0) out.push({ after: 0, before: 0, length: head });
  // The tail starts where both sides are past the widened window.
  const skip = Math.max(0, shift - tailAfter);
  out.push({ after: tailAfter + skip, before: tailAfter + skip - shift, length: Infinity });
  return out;
}

function checkWindow(window: LocalityWindow | undefined): void {
  if (!window) return;
  for (const side of [window.before, window.after]) {
    if (!(side.start >= 0) || !(side.end >= side.start)) throw new MeasureError("bad-options", "a window's stretch needs 0 ≤ start ≤ end, in seconds");
  }
}

const part = (compared: number, below: number, unmatched: number, limit: number, changed: Span[], lowest: LocalityPart["lowest"]): LocalityPart => {
  const total = compared + unmatched;
  const share = total > 0 ? (below + unmatched) / total : 0;
  return { compared, below, unmatched, share: round(share, 5), passes: share <= limit, changed, lowest };
};

async function videoLocality(before: string, after: string, frames: { before: number; after: number }, fps: number, options: LocalityOptions, t: LocalityThresholds): Promise<LocalityPart> {
  const low: Interval[] = [];
  let compared = 0, below = 0, unmatched = 0;
  let lowest: LocalityPart["lowest"] = null;
  for (const p of pairings(options.window, t.widen, fps)) {
    const afterLeft = Math.max(0, frames.after - p.after);
    const beforeLeft = Math.max(0, frames.before - p.before);
    const wanted = Math.min(p.length, Math.max(afterLeft, beforeLeft));
    const length = Math.min(p.length, afterLeft, beforeLeft);
    if (length > 0) {
      const graph = [
        `[0:v:0]trim=start_frame=${p.before}:end_frame=${p.before + length},setpts=PTS-STARTPTS[b]`,
        `[1:v:0]trim=start_frame=${p.after}:end_frame=${p.after + length},setpts=PTS-STARTPTS[a]`,
        "[a][b]ssim=stats_file=-:shortest=1",
      ].join(";");
      const done = await run(ffmpegOf(options), ["-v", "error", ...fileInput(before), ...fileInput(after), "-filter_complex", graph, "-f", "null", "-"], options.signal);
      if (done.code !== 0) throw new MeasureError("unreadable", `ffmpeg could not compare the pictures: ${done.stderr.trim().slice(-300)}`);
      let seen = 0;
      for (const line of done.stdout.toString().split("\n")) {
        const m = /^n:(\d+) .*All:([0-9.]+)/.exec(line);
        if (!m) continue;
        seen++;
        const at = (p.after + Number(m[1]) - 1) / fps;
        const value = Number(m[2]);
        if (!lowest || value < lowest.value) lowest = { value, at: round(at) };
        if (value < t.ssim) {
          below++;
          low.push({ start: at, end: at + 1 / fps });
        }
      }
      compared += seen;
      unmatched += Math.max(0, length - seen);
    }
    // One frame more on one side is the rounding of a cut, not a change.
    const extra = Number.isFinite(wanted) ? wanted - length : 0;
    if (extra > 1) {
      unmatched += extra;
      const from = (p.after + length) / fps;
      if (afterLeft > length) low.push({ start: from, end: from + extra / fps });
    }
  }
  return part(compared, below, unmatched, t.share, merged(low, 0.5 / fps).map((i) => span(i.start, i.end)), lowest);
}

/** A file's sound as mono samples at `rate`. Held whole: four bytes a sample. */
async function samples(file: string, rate: number, tools: Tools): Promise<Float32Array> {
  const done = await run(ffmpegOf(tools), ["-v", "error", ...fileInput(file), "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", "-acodec", "pcm_f32le", "-"], tools.signal);
  if (done.code !== 0) throw new MeasureError("unreadable", `ffmpeg could not decode the sound of ${file}: ${done.stderr.trim().slice(-300)}`);
  const bytes = done.stdout;
  const out = new Float32Array(Math.floor(bytes.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = bytes.readFloatLE(i * 4);
  return out;
}

function audioLocality(before: Float32Array, after: Float32Array, rate: number, options: LocalityOptions, t: LocalityThresholds): LocalityPart {
  const size = Math.max(1, Math.round(t.audioWindow * rate));
  const floor = 10 ** (t.silenceLevelDb / 20);
  const low: Interval[] = [];
  let compared = 0, below = 0, unmatched = 0;
  let lowest: LocalityPart["lowest"] = null;
  for (const p of pairings(options.window, t.widen, rate)) {
    const afterLeft = Math.max(0, after.length - p.after);
    const beforeLeft = Math.max(0, before.length - p.before);
    const length = Math.min(p.length, afterLeft, beforeLeft);
    const wanted = Math.min(p.length, Math.max(afterLeft, beforeLeft));
    // A last window under half its length says too little to count.
    const windows = Math.floor(length / size) + (length % size >= size / 2 ? 1 : 0);
    for (let w = 0; w < windows; w++) {
      const n = Math.min(size, length - w * size);
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let i = 0; i < n; i++) {
        const a = after[p.after + w * size + i]!;
        const b = before[p.before + w * size + i]!;
        sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
      }
      const quietA = Math.sqrt(saa / n) < floor;
      const quietB = Math.sqrt(sbb / n) < floor;
      const va = saa - (sa * sa) / n;
      const vb = sbb - (sb * sb) / n;
      const value = quietA && quietB ? 1 : quietA || quietB || va <= 0 || vb <= 0 ? 0 : (sab - (sa * sb) / n) / Math.sqrt(va * vb);
      const at = (p.after + w * size) / rate;
      compared++;
      if (!lowest || value < lowest.value) lowest = { value: round(value, 4), at: round(at) };
      if (value < t.correlation) {
        below++;
        low.push({ start: at, end: at + n / rate });
      }
    }
    const extra = Number.isFinite(wanted) ? Math.floor((wanted - length) / size) : 0;
    // A window more on one side is a codec's padding, not a change.
    if (extra > 1) {
      unmatched += extra;
      const from = (p.after + length) / rate;
      if (afterLeft > length) low.push({ start: from, end: from + (extra * size) / rate });
    }
  }
  return part(compared, below, unmatched, t.share, merged(low, 0.5 * t.audioWindow).map((i) => span(i.start, i.end)), lowest);
}

/**
 * Compare two versions outside a window. Both must have the same picture
 * size and frame rate (`differs` otherwise): a version at another size
 * changed everywhere, and the measure would only say so slowly.
 */
export async function measureLocality(before: string, after: string, options: LocalityOptions = {}): Promise<Locality> {
  const t: LocalityThresholds = { ...LOCALITY_THRESHOLDS, ...options.thresholds };
  checkWindow(options.window);
  const [b, a] = await Promise.all([probeMedia(before, options), probeMedia(after, options)]);

  let video: LocalityPart | null = null;
  if (b.video && a.video) {
    if (b.video.width !== a.video.width || b.video.height !== a.video.height) {
      throw new MeasureError("differs", `the pictures differ in size: ${b.video.width}×${b.video.height} before, ${a.video.width}×${a.video.height} after`);
    }
    if (Math.abs(b.video.fps - a.video.fps) > 0.01) throw new MeasureError("differs", `the frame rates differ: ${b.video.fps} before, ${a.video.fps} after`);
    video = await videoLocality(before, after, { before: b.video.frames, after: a.video.frames }, a.video.fps, options, t);
  } else if (b.video || a.video) {
    throw new MeasureError("differs", `only ${b.video ? "the version before" : "the version after"} has a picture`);
  }

  let audio: LocalityPart | null = null;
  if (b.audio && a.audio) {
    const rate = options.audioRate ?? 16000;
    const [sb, sa] = await Promise.all([samples(before, rate, options), samples(after, rate, options)]);
    audio = audioLocality(sb, sa, rate, options, t);
  } else if (b.audio || a.audio) {
    throw new MeasureError("differs", `only ${b.audio ? "the version before" : "the version after"} has sound`);
  }

  return { window: options.window ?? null, thresholds: t, video, audio };
}
