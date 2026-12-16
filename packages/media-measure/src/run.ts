// Running FFmpeg and FFprobe: the ones every other step uses (FFMPEG_PATH,
// FFPROBE_PATH, else on the PATH), their output whole or as it arrives.

import { spawn } from "node:child_process";

export type MeasureErrorCode =
  | "unreadable"      // FFmpeg or FFprobe could not read the file
  | "no-video"        // the measure needs a picture and the file has none
  | "no-audio"        // the measure needs sound and the file has none
  | "differs"         // two files that must share a size or a frame rate do not
  | "bad-options"     // what was asked makes no sense
  | "uncalibrated";   // a consistency index with nothing to calibrate it against

/** Why a measure could not be taken. A file with defects is never an error: it is a result. */
export class MeasureError extends Error {
  constructor(readonly code: MeasureErrorCode, message: string) {
    super(message);
    this.name = "MeasureError";
  }
}

/** The FFmpeg and FFprobe to run. */
export interface Tools {
  ffmpeg?: string;
  ffprobe?: string;
}

export const ffmpegOf = (tools: Tools = {}): string => tools.ffmpeg ?? (process.env.FFMPEG_PATH || "ffmpeg");
export const ffprobeOf = (tools: Tools = {}): string => tools.ffprobe ?? (process.env.FFPROBE_PATH || "ffprobe");

export interface Ran {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Run a command to its end and keep what it wrote. */
export function run(command: string, args: string[]): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr }));
  });
}

/** Run a command and hand its standard output on as it arrives: for sound and pictures too long to hold. */
export function stream(command: string, args: string[], onChunk: (chunk: Buffer) => void): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stdout.on("data", onChunk);
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** A stretch of a file, in seconds. */
export interface Interval {
  start: number;
  end: number;
}

/** A stretch of a file with its length, as a defect is reported. */
export interface Span extends Interval {
  duration: number;
}

export const round = (value: number, digits = 3): number => {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
};

export const span = (start: number, end: number): Span => ({ start: round(start), end: round(end), duration: round(end - start) });

/** Intervals in order, with those that touch or overlap made one. */
export function merged(intervals: Interval[], gap = 0): Interval[] {
  const sorted = [...intervals].filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end + gap) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

/** What of `a` is also inside one of `b`. */
export function intersected(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const x of merged(a)) {
    for (const y of merged(b)) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (end > start) out.push({ start, end });
    }
  }
  return merged(out);
}

/** What of `a` is in none of `b`. */
export function subtracted(a: Interval[], b: Interval[]): Interval[] {
  const cuts = merged(b);
  const out: Interval[] = [];
  for (const x of merged(a)) {
    let from = x.start;
    for (const y of cuts) {
      if (y.end <= from || y.start >= x.end) continue;
      if (y.start > from) out.push({ start: from, end: y.start });
      from = Math.max(from, y.end);
    }
    if (from < x.end) out.push({ start: from, end: x.end });
  }
  return out;
}
