// A delivered file's defects, each with its timecodes: black, a picture that
// does not move while the sound goes on, silence inside the sound, and
// samples at full scale. Measured from the file alone: what a script asked
// for (a second of black, a held still) is the caller's to pass or to judge.

import { fileInput } from "@av/media-input";
import { probeMedia, type MediaFacts } from "./probe.js";
import { MeasureError, ffmpegOf, ownSignal, intersected, merged, run, span, stream, subtracted, type Interval, type Span, type Tools } from "./run.js";

export interface DefectThresholds {
  /** A run of black no shorter than this (s) is a defect. */
  blackSeconds: number;
  /** A pixel no brighter than this (0–1 of the range) is black; a frame with this share of black pixels is black. */
  blackPixel: number;
  blackPicture: number;
  /** A picture unchanged for this long (s) is frozen; a mean difference under `frozenNoise` (0–1) is no change. */
  frozenSeconds: number;
  frozenNoise: number;
  /** Sound under this level (dBFS) is silence; a run no shorter than `silenceSeconds` inside the sound is a defect. */
  silenceLevelDb: number;
  silenceSeconds: number;
  /** A pause shorter than this (s) does not end a stretch of sound: speech breathes. */
  pauseSeconds: number;
  /** A sample at or past this (0–1 of full scale) is at full scale. By default the last step of 16 bits. */
  fullScale: number;
}

/** The thresholds this package measures with when none are given. */
export const DEFECT_THRESHOLDS: DefectThresholds = {
  blackSeconds: 0.5,
  blackPixel: 0.1,
  blackPicture: 0.98,
  frozenSeconds: 2,
  frozenNoise: 0.001,
  silenceLevelDb: -50,
  silenceSeconds: 1.5,
  pauseSeconds: 0.25,
  fullScale: 32767 / 32768,
};

export interface ClippingRun extends Span {
  /** Sample frames at full scale in the run. */
  samples: number;
}

export interface DefectOptions extends Tools {
  thresholds?: Partial<DefectThresholds>;
  /** Black the script asks for: runs inside these stretches are not defects. */
  allowBlack?: Interval[];
  /**
   * Where speech continues. A frozen picture is a defect only under speech;
   * by default "speech" is wherever the file's sound is not silent, which
   * also counts music. Pass the narration's own spans to be exact, or
   * `"always"` to count every frozen run, sound or none.
   */
  speech?: Interval[] | "always";
  /** At most this many clipping runs are listed (the count is always whole). By default 200. */
  clippingRuns?: number;
}

export interface Defects {
  /** What was there to measure. Without a picture `black` and `frozen` are empty; without sound, `silence` and `clipping`. */
  measured: { duration: number; video: boolean; audio: boolean };
  thresholds: DefectThresholds;
  /** Runs of black, less what the script asked for. */
  black: Span[];
  /** Runs where the picture does not change while speech goes on. */
  frozen: Span[];
  /** Runs of silence between the first sound and the last. */
  silence: Span[];
  clipping: {
    /** Sample frames at full scale, in the whole file. */
    samples: number;
    /** Where they are, joined when less than 10 ms apart; the first `clippingRuns` of them. */
    runs: ClippingRun[];
    truncated: boolean;
  };
}

const NUMBER = "(-?[0-9]+(?:\\.[0-9]+)?(?:e[-+]?[0-9]+)?)";

/** Every `key<sep>number` in FFmpeg's log, in order. */
function numbersAfter(log: string, key: string): number[] {
  const pattern = new RegExp(`${key}:\\s*${NUMBER}`, "g");
  return [...log.matchAll(pattern)].map((m) => Number(m[1]));
}

/** Starts paired with the ends that follow them; a run still open at the end of the file ends there. */
function paired(starts: number[], ends: number[], fileEnd: number): Interval[] {
  const out: Interval[] = [];
  let e = 0;
  for (const start of starts) {
    while (e < ends.length && ends[e]! <= start) e++;
    out.push({ start: Math.max(0, start), end: e < ends.length ? ends[e++]! : fileEnd });
  }
  return out.filter((i) => i.end > i.start);
}

/** Black and frozen runs of the picture, and the silences of the sound, in one pass of the file. */
async function detect(file: string, facts: MediaFacts, t: DefectThresholds, tools: Tools): Promise<{ black: Interval[]; frozen: Interval[]; quiet: Interval[] }> {
  const args = ["-hide_banner", "-nostats", "-v", "info", ...fileInput(file)];
  if (facts.video) args.push("-map", "0:v:0", "-vf", `blackdetect=d=${t.blackSeconds}:pic_th=${t.blackPicture}:pix_th=${t.blackPixel},freezedetect=n=${t.frozenNoise}:d=${t.frozenSeconds}`);
  // One detector at the length of a pause: a silence that counts as a defect is one of its runs, longer.
  if (facts.audio) args.push("-map", "0:a:0", "-af", `silencedetect=n=${t.silenceLevelDb}dB:d=${t.pauseSeconds}`);
  args.push("-f", "null", "-");
  const done = await run(ffmpegOf(tools), args, tools.signal);
  if (done.code !== 0) throw new MeasureError("unreadable", `ffmpeg could not read ${file}: ${done.stderr.trim().split("\n").slice(-2).join(" | ")}`);
  const log = done.stderr;
  const end = facts.duration;
  return {
    black: paired(numbersAfter(log, "black_start"), numbersAfter(log, "black_end"), end),
    frozen: paired(numbersAfter(log, "freeze_start"), numbersAfter(log, "freeze_end"), end),
    quiet: paired(numbersAfter(log, "silence_start"), numbersAfter(log, "silence_end"), end),
  };
}

/** Sample frames at full scale, read as the sound is decoded: nothing of it is held. */
async function clipping(file: string, facts: MediaFacts, t: DefectThresholds, limit: number, tools: Tools): Promise<Defects["clipping"]> {
  const { sampleRate, channels } = facts.audio!;
  if (!(sampleRate > 0) || !(channels > 0)) return { samples: 0, runs: [], truncated: false };
  const frameBytes = 4 * channels;
  const joinWithin = Math.round(sampleRate * 0.01);
  const runs: { first: number; last: number; samples: number }[] = [];
  let total = 0;
  let index = 0;
  let rest: Buffer = Buffer.alloc(0);
  const done = await stream(ffmpegOf(tools), ["-v", "error", ...fileInput(file), "-map", "0:a:0", "-f", "f32le", "-acodec", "pcm_f32le", "-"], (chunk) => {
    const data = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
    const whole = data.length - (data.length % frameBytes);
    for (let offset = 0; offset < whole; offset += frameBytes, index++) {
      let full = false;
      for (let c = 0; c < channels; c++) {
        if (Math.abs(data.readFloatLE(offset + 4 * c)) >= t.fullScale) { full = true; break; }
      }
      if (!full) continue;
      total++;
      const last = runs[runs.length - 1];
      if (last && index - last.last <= joinWithin) { last.last = index; last.samples++; }
      else if (runs.length < limit) runs.push({ first: index, last: index, samples: 1 });
    }
    rest = data.subarray(whole);
  }, tools.signal);
  if (done.code !== 0) throw new MeasureError("unreadable", `ffmpeg could not decode the sound of ${file}: ${done.stderr.trim().slice(-300)}`);
  const listed = runs.reduce((sum, r) => sum + r.samples, 0);
  return {
    samples: total,
    runs: runs.map((r) => ({ ...span(r.first / sampleRate, (r.last + 1) / sampleRate), samples: r.samples })),
    truncated: listed < total,
  };
}

/**
 * Measure a delivered file's defects. A file with neither picture nor sound
 * is `unreadable`; a file with defects is a result, never an error.
 */
export async function measureDefects(file: string, options: DefectOptions = {}): Promise<Defects> {
  const t: DefectThresholds = { ...DEFECT_THRESHOLDS, ...options.thresholds };
  const facts = await probeMedia(file, options);
  if (!facts.video && !facts.audio) throw new MeasureError("unreadable", `${file} has neither a picture nor sound to measure`);
  // One pass failing stops the other: what it would find is not reported.
  const own = ownSignal(options.signal);
  const tools = { ...options, signal: own.signal };
  let found: Awaited<ReturnType<typeof detect>>, clipped: Defects["clipping"];
  try {
    [found, clipped] = await Promise.all([
      own.track(detect(file, facts, t, tools)),
      facts.audio ? own.track(clipping(file, facts, t, options.clippingRuns ?? 200, tools)) : Promise.resolve({ samples: 0, runs: [], truncated: false }),
    ]);
  } finally {
    await own.end();
  }
  const whole: Interval[] = [{ start: 0, end: facts.duration }];

  const black = subtracted(found.black, options.allowBlack ?? []).filter((i) => i.end - i.start >= t.blackSeconds - 1e-6);

  // Where the sound goes on: everything but its pauses. With no sound there is no speech to freeze under.
  const speech = options.speech === "always" ? whole
    : Array.isArray(options.speech) ? merged(options.speech)
    : facts.audio ? subtracted(whole, found.quiet) : [];
  const frozen = intersected(found.frozen, speech).filter((i) => i.end - i.start >= t.frozenSeconds - 1e-6);

  // Silence inside the sound: a run that reaches the start or the end of the file is a lead-in or a tail, not a hole.
  const edge = 0.05;
  const silence = found.quiet.filter((i) => i.end - i.start >= t.silenceSeconds - 1e-6 && i.start > edge && i.end < facts.duration - edge);

  return {
    measured: { duration: facts.duration, video: facts.video !== null, audio: facts.audio !== null },
    thresholds: t,
    black: black.map((i) => span(i.start, i.end)),
    frozen: frozen.map((i) => span(i.start, i.end)),
    silence: silence.map((i) => span(i.start, i.end)),
    clipping: clipped,
  };
}

/** How many defects were found, of each kind: the line a report leads with. */
export function countDefects(defects: Defects): { black: number; frozen: number; silence: number; clipping: number } {
  return { black: defects.black.length, frozen: defects.frozen.length, silence: defects.silence.length, clipping: defects.clipping.samples };
}

/** A defect as a finding: what it is, in words, and when. */
export interface DefectFinding {
  code: "black" | "frozen" | "silence" | "clipping";
  message: string;
  /** Seconds from the start of the file. For clipping: the first run's start and the last listed run's end. */
  start: number;
  end: number;
}

/** A time as m:ss.d, the way a person looks it up in a player. */
export function timecode(seconds: number): string {
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const s = (tenths % 600) / 10;
  return `${Math.floor(tenths / 600)}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}

/**
 * The defects as findings, in the order they happen: one for each run of
 * black, frozen picture and silence, and one for all the clipping. What a
 * report or a person reads; whether any of them stops a delivery is the
 * caller's decision.
 */
export function defectFindings(defects: Defects): DefectFinding[] {
  const findings: DefectFinding[] = [
    ...defects.black.map((s) => ({ code: "black" as const, message: `the picture is black for ${s.duration} s from ${timecode(s.start)}`, start: s.start, end: s.end })),
    ...defects.frozen.map((s) => ({ code: "frozen" as const, message: `the picture does not change for ${s.duration} s from ${timecode(s.start)} while the sound goes on`, start: s.start, end: s.end })),
    ...defects.silence.map((s) => ({ code: "silence" as const, message: `the sound is silent for ${s.duration} s from ${timecode(s.start)}`, start: s.start, end: s.end })),
  ];
  const { samples, runs, truncated } = defects.clipping;
  if (samples > 0 && runs.length > 0) {
    const first = runs[0]!;
    const stretches = `${truncated ? "more than " : ""}${runs.length} ${runs.length === 1 ? "stretch" : "stretches"}`;
    findings.push({
      code: "clipping",
      message: `${samples} sample ${samples === 1 ? "frame is" : "frames are"} at full scale, in ${stretches} from ${timecode(first.start)}`,
      start: first.start,
      end: runs[runs.length - 1]!.end,
    });
  }
  return findings.sort((a, b) => a.start - b.start);
}
