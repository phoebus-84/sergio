// The composer's segment drawer, drawn by FFmpeg and no browser: small grey
// frames whose level is what is on top there and how far that item is on its
// own clock, encoded as the composer encodes a segment. So what a kit would be
// asked to draw can be read back from the file, frame by frame.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { openSegmentDrawer } from "@av/remotion-composer";

const SIZE = { width: 64, height: 36 };

/** The level of a frame of a timeline: its topmost item's `tone`, or one told by its kit's props, and 3 for each frame it has been there, up to 20 of them. */
export const levelAt = (timeline: any, frame: number): number => shownAt(timeline, frame).level;

/** And `mark`, a corner of the frame by which two things that are as grey are told apart. */
function shownAt(timeline: any, frame: number): { level: number; mark: number } {
  const under = timeline.tracks.filter((track: any) => track.type === "visual").sort((a: any, b: any) => (a.z ?? 0) - (b.z ?? 0))
    .flatMap((track: any) => [...track.items].sort((a: any, b: any) => a.from - b.from))
    .filter((item: any) => item.from <= frame && item.from + item.duration > frame);
  const top = under.at(-1);
  if (!top) return { level: 16, mark: 16 };
  const hash = createHash("sha256").update(JSON.stringify(top.props)).digest();
  return { level: 40 + (hash[0]! % 6) * 24 + ((frame - top.from) % 20) * 3, mark: 16 + (hash[1]! % 200) };
}

/** Frames as a small H.264 file, one key frame, as a segment of the composer. */
function encode(shown: { level: number; mark: number }[], file: string, fps: number, timescale: number): void {
  const frames = Buffer.concat(shown.map(({ level, mark }) => Buffer.concat([Buffer.from(Array.from({ length: SIZE.width * SIZE.height }, (_, i) => (i % SIZE.width < 16 && i < 16 * SIZE.width ? mark : level))), Buffer.alloc((SIZE.width * SIZE.height) / 2, 128)])));
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${SIZE.width}x${SIZE.height}`, "-r", String(fps), "-i", "-",
    "-c:v", "libx264", "-preset", "medium", "-crf", "10", "-g", String(shown.length), "-sc_threshold", "0", "-video_track_timescale", String(timescale), file], { input: frames });
}

export interface Drawn { segmentFrames: number; from: number; frames: number; kits: unknown; cacheDir: string }

/** A drawer for `renderSections`' `open`, and what it was asked for; `before` is done before each draw, and may throw. */
export function fakeSegments(before: (drawn: Drawn) => unknown = () => undefined): { open: typeof openSegmentDrawer; drawn: Drawn[]; opened: () => number } {
  const drawn: Drawn[] = [];
  let opened = 0;
  const open = (async (options: any) => {
    opened += 1;
    const { timeline, segmentFrames, dir } = options;
    mkdirSync(dir, { recursive: true });
    return {
      cached: async () => [],
      close: async () => { opened -= 1; },
      draw: async ({ segments, onProgress }: any) => {
        const files = [];
        for (const index of segments) {
          // As the composer answers of one that is not there.
          if (!Number.isInteger(index) || index < 0 || index * segmentFrames >= timeline.durationInFrames) throw new Error(`there is no segment ${index}`);
          const from = index * segmentFrames;
          const shown = Array.from({ length: Math.min(segmentFrames, timeline.durationInFrames - from) }, (_, i) => shownAt(timeline, from + i));
          const one = { segmentFrames, from, frames: shown.length, kits: options.kits, cacheDir: options.cacheDir };
          await before(one);
          drawn.push(one);
          const file = join(dir, `segment-${index}.mp4`);
          // One drawn alone counts its time otherwise than one cut from a run: as the composer's do.
          encode(shown, file, timeline.fps, segments.length === 1 ? 90000 : 15360);
          files.push({ index, file, hash: "", bytes: 0 });
        }
        onProgress?.(1);
        return { segments: files, totalSegments: 0, cache: {} };
      },
    };
  }) as unknown as typeof openSegmentDrawer;
  return { open, drawn, opened: () => opened };
}

/** The level of each frame of a file, as it decodes. */
export function levelsOf(...files: string[]): number[] {
  return files.flatMap((file) => {
    const raw = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], { maxBuffer: 256 * 1024 * 1024 });
    const size = SIZE.width * SIZE.height * 1.5;
    return Array.from({ length: raw.length / size }, (_, i) => raw[i * size + 20 * SIZE.width + 40]!);
  });
}

/** When each frame of a file is shown, in frames of it. */
export function timesOf(file: string, fps: number): number[] {
  return execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file]).toString().trim().split(/\r?\n/).map((line) => Math.round(Number(line.split(",")[0]) * fps * 1000) / 1000);
}

/** Every file below a folder, with its bytes. */
export function filesBelow(dir: string): Record<string, string> {
  try {
    return Object.fromEntries((readdirSync(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
      .map((entry) => [join(entry.parentPath, entry.name).slice(dir.length + 1).split("\\").join("/"), createHash("sha256").update(readFileSync(join(entry.parentPath, entry.name))).digest("hex")]));
  } catch {
    return {};
  }
}

export const put = (file: string, content: string | Buffer) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
};
