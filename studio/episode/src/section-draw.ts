// ---------------------------------------------------------------------------
// The picture of a stretch of an episode, drawn to a file of its own (ADR-0117)
// ---------------------------------------------------------------------------
// The episode's render draws its timeline in segments of a fixed length, which
// it keeps. A stretch is cut at the same places: the whole segments in it are
// the render's own, taken from its cache when it has them, and an end shorter
// than a segment is drawn for the stretch. What is drawn here is kept in a
// cache beside the render's, which is left as it is. Every piece is drawn in the
// episode's own timeline, at its own frames, and never in one cut down to it:
// an item that is under a join keeps its clock.
//
// The composer cuts segments at multiples of their length and no elsewhere. An
// end is one segment of a timeline whose every item starts later by as many
// frames as put the end at such a multiple. A kit counts from its item's
// start, so it draws there what it draws in the episode.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { copyFile, link, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { ffmpegOf, ffprobeOf } from "@av/media-input/programs";
import { auditRender, openSegmentDrawer, type EditTimeline, type LibraryKit, type SegmentDrawer } from "@av/remotion-composer";
import { checkJoinable, joinSegments } from "@av/remotion-composer/segments";

const exec = promisify(execFile);

/** Frames `from` to `from + duration`, the last one out. */
export interface Stretch { from: number; duration: number }

/**
 * The shortest piece drawn by itself. The encoder orders its frames otherwise
 * in fewer, and says so in the stream: such a piece does not join the others.
 */
export const SHORTEST_PIECE = 4;

/** A stretch in pieces: cut at each multiple of `step` in it, an end too short to be drawn alone going with the piece beside it. */
export function piecesOf({ from, duration }: Stretch, step: number): Stretch[] {
  const end = from + duration;
  const cuts = [from];
  for (let at = (Math.floor(from / step) + 1) * step; at < end; at += step) cuts.push(at);
  if (cuts.length > 1 && cuts[1]! - from < SHORTEST_PIECE) cuts.splice(1, 1);
  if (cuts.length > 1 && end - cuts.at(-1)! < SHORTEST_PIECE) cuts.pop();
  return cuts.map((at, i) => ({ from: at, duration: (cuts[i + 1] ?? end) - at }));
}

/** Whether a piece is a segment of the episode's render: one of its own length, or its last, which may be shorter. */
const isSegment = (piece: Stretch, step: number, total: number) => piece.from % step === 0 && (piece.duration === step || (piece.duration < step && piece.from + piece.duration === total));

/** The timeline with its picture alone: its sound is on tracks of its own, and in none of these files. */
function pictureOf(timeline: EditTimeline): EditTimeline {
  const { sections: _sections, loop: _loop, ...rest } = timeline;
  const tracks = timeline.tracks.filter((track) => track.type === "visual");
  return {
    ...rest,
    assets: Object.fromEntries(Object.entries(timeline.assets).filter(([, asset]) => asset.kind !== "audio")),
    tracks: tracks.length > 0 ? tracks : [{ id: "nothing", type: "visual", z: 0, items: [] }],
  };
}

/** The same picture `by` frames later, with what is under `piece` alone. */
function later(picture: EditTimeline, piece: Stretch, by: number): EditTimeline {
  return {
    ...picture,
    durationInFrames: picture.durationInFrames + by,
    tracks: picture.tracks.map((track) => ({
      ...track,
      items: track.items.filter((item) => item.from < piece.from + piece.duration && item.from + item.duration > piece.from).map((item) => ({ ...item, from: item.from + by })),
    })),
  };
}

export interface DrawOptions {
  timeline: EditTimeline;
  assetRoot: string;
  sharedRoots: string[];
  kits: readonly LibraryKit[];
  /** The episode's render cache: read, and not written; null where it has none to be read. */
  renderCache: string | null;
  /** Where what is drawn here is kept. */
  cacheDir: string;
  /** Frames in a segment of the episode's render. */
  step: number;
  concurrency: number;
  browsers: number;
  /** Tests give their own; the composer's by default. */
  open?: typeof openSegmentDrawer;
}

/**
 * Have in `cacheDir` the segments that `renderCache` holds. An entry is
 * published whole and never written again, so it is linked, and takes no room;
 * it is copied where the disk has no links.
 */
async function takeSegments(renderCache: string, cacheDir: string): Promise<void> {
  const [from, to] = [join(renderCache, "segments"), join(cacheDir, "segments")];
  const names = (await readdir(from).catch(() => [])).filter((name) => /^[0-9a-f]{64}\.(?:mp4|json)$/.test(name));
  await mkdir(to, { recursive: true });
  const here = new Set(await readdir(to));
  // The record of an entry goes after its file: a half of one is no entry.
  for (const name of names.filter((one) => !here.has(one)).sort((a, b) => Number(a.endsWith(".json")) - Number(b.endsWith(".json")))) {
    await link(join(from, name), join(to, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST" || error.code === "ENOENT") return undefined;
      return copyFile(join(from, name), join(to, name));
    });
  }
}

/** Pieces already evened, one after the other in one file. The one place where they are joined. */
async function joined(files: string[], pieces: readonly Stretch[], file: string, work: string): Promise<void> {
  // The composer asks it of what other machines drew, and says so; all of these were drawn here.
  await checkJoinable(files, files.map((_, i) => i), (i) => pieces[i]!.duration).catch((error: Error) => {
    throw new Error(`its pieces cannot be put together: ${error.message.replaceAll(", drawn on another machine,", "").replace(/^segment/, "piece")}`, { cause: error });
  });
  await joinSegments(files, file, work);
}

/** A piece as the others are: one drawn alone and one cut from a longer run count their time otherwise, and do not join. */
async function evened(file: string, to: string): Promise<void> {
  await exec(ffmpegOf(), ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-map", "0:v:0", "-c", "copy", "-an", "-video_track_timescale", "90000", "-movflags", "+faststart", to]);
}

export interface StretchDrawer {
  /** Draw a stretch to `file`, working in `work`, a folder of its own. */
  draw(stretch: Stretch, file: string, work: string, onProgress?: (progress: number) => void, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

/** The video packets of a file, each one frame. */
export async function framesOf(file: string): Promise<number> {
  const { stdout } = await exec(ffprobeOf(), ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]);
  return Number(stdout.trim().split(",")[0]);
}

/** Opens what draws stretches of one timeline: the bundle and the browsers of its whole segments are paid for once. */
export function openStretchDrawer(options: DrawOptions): StretchDrawer {
  const { concurrency, browsers } = options;
  const open = options.open ?? openSegmentDrawer;
  const picture = pictureOf(options.timeline);
  // Segments shorter than a piece can be do not join one: the cache is then not the render's.
  const step = options.step * Math.ceil(SHORTEST_PIECE / options.step);
  const shared = { assetRoot: options.assetRoot, sharedRoots: options.sharedRoots, kits: options.kits, cacheDir: options.cacheDir };
  let whole: Promise<SegmentDrawer> | undefined;
  let taken: Promise<void> | undefined;

  /** One end: a segment of its own length, in the timeline that has one there. */
  const drawEnd = async (piece: Stretch, dir: string, tabs: number): Promise<string> => {
    const by = (piece.duration - (piece.from % piece.duration)) % piece.duration;
    const drawer = await open({ ...shared, timeline: later(picture, piece, by), segmentFrames: piece.duration, concurrency: tabs, browsers: 1, dir });
    try {
      const { segments: [drawn] } = await drawer.draw({ segments: [(piece.from + by) / piece.duration] });
      return drawn!.file;
    } finally {
      await drawer.close();
    }
  };

  return {
    async draw(stretch, file, work, onProgress, signal) {
      const pieces = piecesOf(stretch, step);
      const files = pieces.map((_, i) => join(work, `segment-${i}.mp4`));
      const evenedAs = (i: number) => (files.length === 1 ? file : files[i]!);
      const within = pieces.flatMap((piece, i) => (isSegment(piece, step, picture.durationInFrames) ? [i] : []));
      const ends = pieces.flatMap((_, i) => (within.includes(i) ? [] : [i]));
      const done = new Map<number, number>();
      const report = (key: number, frames: number) => {
        done.set(key, frames);
        onProgress?.([...done.values()].reduce((sum, n) => sum + n, 0) / stretch.duration);
      };
      await mkdir(work, { recursive: true });
      if (within.length > 0) {
        if (options.renderCache !== null) await (taken ??= takeSegments(options.renderCache, options.cacheDir));
        await mkdir(join(work, "..", "whole"), { recursive: true }); // taken away after a draw that failed
        // Opened and waited for with nothing awaited between: a drawer that fails at once is this call's failure, not a rejection nobody holds.
        whole ??= open({ ...shared, timeline: picture, segmentFrames: step, concurrency, browsers, dir: join(work, "..", "whole") });
        const segments = within.map((i) => pieces[i]!.from / step);
        const drawn = await (await whole).draw({ segments, onProgress: (p) => report(-1, p * within.length * step) });
        const at = new Map(drawn.segments.map((segment) => [segment.index, segment.file]));
        for (const [n, i] of within.entries()) await evened(at.get(segments[n]!)!, evenedAs(i));
      }
      signal?.throwIfAborted();
      // Both ends at once where the machine draws in two browsers, each with its share of the tabs.
      const atOnce = browsers > 1 ? ends.length : 1;
      const tabs = Math.max(1, Math.floor(concurrency / Math.max(1, Math.min(atOnce, ends.length))));
      const drawOne = async (i: number) => {
        signal?.throwIfAborted();
        await evened(await drawEnd(pieces[i]!, join(work, `end-${i}`), tabs), evenedAs(i));
        report(i, pieces[i]!.duration);
      };
      if (atOnce > 1) {
        const settled = await Promise.allSettled(ends.map(drawOne));
        const failed = settled.find((one): one is PromiseRejectedResult => one.status === "rejected");
        if (failed) throw failed.reason;
      } else for (const i of ends) await drawOne(i);
      signal?.throwIfAborted();
      if (files.length > 1) await joined(files, pieces, file, work);
    },
    async close() {
      await (await whole?.catch(() => undefined))?.close();
    },
  };
}

/** Why a file is not the picture of `stretch` of the timeline: read back, decoded and its frames counted. Null when it is. */
export async function wrongPicture(file: string, timeline: EditTimeline, stretch: Stretch): Promise<string | null> {
  const { width, height } = timeline.resolution;
  const audit = await auditRender(file, { width, height, fps: timeline.fps, durationInFrames: stretch.duration, audio: false, loop: false });
  if (!audit.passed) return audit.findings.map((finding) => finding.message).join("; ");
  const frames = await framesOf(file);
  return frames === stretch.duration ? null : `the file has ${frames} frames, not ${stretch.duration}`;
}
