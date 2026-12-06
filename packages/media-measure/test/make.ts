// Files for the tests, made with FFmpeg's own sources: nothing is kept in git.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SIZE = "320x180";
export const FPS = 30;

export function workDir(name: string): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), `media-measure-${name}-`));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Run ffmpeg and fail the test on its error. */
export function ffmpeg(args: string[]): void {
  const out = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8" });
  if (out.status !== 0) throw new Error(`ffmpeg ${args.join(" ")}\n${out.stderr}`);
}

const lavfi = (source: string): string[] => ["-f", "lavfi", "-i", source];
export const H264 = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-g", String(FPS)];
export const AAC = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"];

/** Picture sources one after another, each `[source, seconds]`, as one silent file. */
export function picture(file: string, parts: [string, number][]): string {
  const inputs = parts.flatMap(([source, seconds]) => lavfi(`${source}${source.includes("=") ? ":" : "="}s=${SIZE}:r=${FPS}:d=${seconds}`));
  const graph = `${parts.map((_, i) => `[${i}:v]`).join("")}concat=n=${parts.length}:v=1:a=0[v]`;
  ffmpeg([...inputs, "-filter_complex", graph, "-map", "[v]", ...H264, file]);
  return file;
}

/** Sound sources one after another, each `[source, seconds, gain in dB?]` (`null` for silence), as one WAV. */
export function sound(file: string, parts: [string | null, number, number?][], codec: string[] = ["-c:a", "pcm_s16le"]): string {
  const inputs = parts.flatMap(([source, seconds, gain]) => lavfi(source === null ? `anullsrc=r=48000:cl=mono:d=${seconds}`
    : `${source}:sample_rate=48000:duration=${seconds}${gain !== undefined ? `,volume=${gain}dB` : ""}`));
  const graph = `${parts.map((_, i) => `[${i}:a]`).join("")}concat=n=${parts.length}:v=0:a=1[a]`;
  ffmpeg([...inputs, "-filter_complex", graph, "-map", "[a]", "-ar", "48000", ...codec, file]);
  return file;
}

/** A picture file and a sound file as one MP4. */
export function mux(file: string, video: string, audio: string): string {
  ffmpeg(["-i", video, "-i", audio, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", ...AAC, "-shortest", file]);
  return file;
}

/** One frame of a source (with filters after it) as a PNG. */
export function still(file: string, source: string, filters = "null"): string {
  ffmpeg([...lavfi(source), "-frames:v", "1", "-vf", filters, file]);
  return file;
}
