// Running FFmpeg and FFprobe: the ones every other step uses (FFMPEG_PATH,
// FFPROBE_PATH, else on the PATH), their output whole or as it arrives. A
// caller's signal ends them: on it the child is killed, and the measure is
// refused as `aborted` once the child is gone. A time-out is a signal too
// (`AbortSignal.timeout(ms)`).

import { spawn } from "node:child_process";

export type MeasureErrorCode =
  | "unreadable"      // FFmpeg or FFprobe could not read the file
  | "no-video"        // the measure needs a picture and the file has none
  | "no-audio"        // the measure needs sound and the file has none
  | "differs"         // two files that must share a size or a frame rate do not
  | "bad-options"     // what was asked makes no sense
  | "uncalibrated"    // a consistency index with nothing to calibrate it against
  | "aborted";        // the caller's signal ended the measure (cancelled or timed out)

/** Why a measure could not be taken. A file with defects is never an error: it is a result. */
export class MeasureError extends Error {
  constructor(readonly code: MeasureErrorCode, message: string) {
    super(message);
    this.name = "MeasureError";
  }
}

/** The FFmpeg and FFprobe to run, and the signal that ends them. */
export interface Tools {
  ffmpeg?: string;
  ffprobe?: string;
  /** Ends every FFmpeg and FFprobe the measure started; the measure is then refused as `aborted`. */
  signal?: AbortSignal;
}

/** The program to run: the one the caller names, else the environment's variable, else, that being unset or empty, the one on the PATH. */
export const ffmpegOf = (tools: Tools = {}): string => tools.ffmpeg ?? (process.env.FFMPEG_PATH || "ffmpeg");
export const ffprobeOf = (tools: Tools = {}): string => tools.ffprobe ?? (process.env.FFPROBE_PATH || "ffprobe");

export interface Ran {
  code: number;
  stdout: Buffer;
  stderr: string;
}

const stopped = (signal: AbortSignal, command: string): MeasureError => {
  const reason: unknown = signal.reason;
  const why = reason instanceof Error && reason.name === "TimeoutError" ? "timed out" : "was stopped";
  return new MeasureError("aborted", `${command} ${why} before it finished`);
};

/**
 * Start a command, give its standard output to `onChunk`, and settle when it
 * has exited. On the signal the child is killed, and the promise is refused
 * only once it is gone: no measure answers while its child still runs.
 */
function spawned(command: string, args: string[], onChunk: (chunk: Buffer) => void, signal: AbortSignal | undefined): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(stopped(signal, command)); return; }
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    const kill = () => { child.kill("SIGKILL"); };
    signal?.addEventListener("abort", kill, { once: true });
    child.stdout.on("data", onChunk);
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (error) => { signal?.removeEventListener("abort", kill); reject(error); });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", kill);
      if (signal?.aborted) reject(stopped(signal, command));
      else resolve({ code: code ?? -1, stderr });
    });
  });
}

/** Run a command to its end and keep what it wrote. */
export async function run(command: string, args: string[], signal?: AbortSignal): Promise<Ran> {
  const out: Buffer[] = [];
  const done = await spawned(command, args, (d) => out.push(d), signal);
  return { ...done, stdout: Buffer.concat(out) };
}

/** Run a command and hand its standard output on as it arrives: for sound and pictures too long to hold. */
export function stream(command: string, args: string[], onChunk: (chunk: Buffer) => void, signal?: AbortSignal): Promise<{ code: number; stderr: string }> {
  return spawned(command, args, onChunk, signal);
}

/**
 * A measure's own signal, ended by the caller's or by `end()`, and the passes
 * it started (`track`). `end()` stops what still runs and waits for every
 * pass to settle: a measure that answers early, or fails, leaves no child
 * behind. Call it once the measure is done, whatever its outcome.
 */
export function ownSignal(outer: AbortSignal | undefined): { signal: AbortSignal; track: <T>(pass: Promise<T>) => Promise<T>; end: () => Promise<void> } {
  const own = new AbortController();
  const passes: Promise<unknown>[] = [];
  const follow = () => own.abort(outer!.reason);
  if (outer?.aborted) own.abort(outer.reason);
  else outer?.addEventListener("abort", follow, { once: true });
  return {
    signal: own.signal,
    track: (pass) => {
      passes.push(pass);
      // Read when its turn comes; never an unhandled refusal while another pass is awaited.
      pass.catch(() => undefined);
      return pass;
    },
    end: async () => {
      outer?.removeEventListener("abort", follow);
      if (!own.signal.aborted) own.abort(new MeasureError("aborted", "the measure ended before this pass"));
      await Promise.allSettled(passes);
    },
  };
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
