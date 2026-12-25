// ---------------------------------------------------------------------------
// What a client needs to draw a file of a level small (#220, ADR-0081)
// ---------------------------------------------------------------------------
// A file's kind (film, sound, picture, other), its length, size, rate and
// sound, a small still of it (a poster), a sheet of stills of a film and the
// peaks of its sound: measured at the first ask, kept by the file's content
// hash under its project's .cache/media/, and never measured again while the
// bytes are the same. The measures are the ones the studio already uses: the
// footage's probe, still and sheet (@av/video-composer) and the audio edit's
// peaks (@av/audio-edit's scan, read as a stream).
//
// What a measure costs is bounded here: one measure of a file at a time (the
// others ask wait for it), a ceiling on how many run at once, a time-out on
// each, and its FFmpeg ended when nobody waits for it any more. What it made
// is written to a folder of its own and renamed into place whole: an ended
// measure leaves nothing half-written.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { contactSheet, extractStill, fileIdentity, MediaError, probeFile, type MediaInfo } from "@av/video-composer";
import { scan } from "@av/audio-edit";
import { isRefusal } from "@studio/contracts/src/doors.mjs";
import { MAKING, ofThisMaking } from "./media-kept.js";
import { StoreGone, dropHalfMade, folderForMeasure, placeForFfmpeg, putMeasure, putPart, replaceMeasure } from "./media-store.js";

/** What a file is to a client that draws it: a film (a moving picture, with or without sound), a sound, a still picture, or anything else. */
export type MediaKind = "film" | "sound" | "picture" | "other";

/** A file's measure, as it is kept in measure.json. */
export interface KeptMeasure {
  /** `sha256:` and the file's content hash: what the measure is kept by. */
  hash: string;
  kind: MediaKind;
  bytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasSound: boolean;
  /** What was made beside the measure; a sheet is made at its first ask. */
  poster: boolean;
  peaks: boolean;
  /** Why a file is `other`. */
  reason?: string;
  measuredAt: string;
}

/** The peaks of a file's sound: per `window` seconds, the lowest and highest sample of its channels' mix, as an edited recording's `.peaks.json` has them. */
export interface KeptPeaks {
  window: number;
  peaks: [number, number][];
}

/**
 * Why a measure could not be given. A file that is not media, or broken, is
 * no refusal: it is `other`. `gone` reaches only an asker whose own signal
 * ended: a measure is ended for its going only when nobody else waits, and
 * one who asks after that starts another.
 */
export class MeasureRefusal extends Error {
  constructor(readonly code: "tools-missing" | "timed-out" | "stopping" | "gone", message: string) {
    super(message);
    this.name = "MeasureRefusal";
  }
}

export interface MediaMeasuresOptions {
  /** The library the measures are of: what is written of them is asked of it (media-store.ts). */
  root: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  /** How long one measure (or one sheet) may run, ms: MEASURE_TIMEOUT_MS by default. */
  timeoutMs?: number;
  /** How many run at once: MEASURES_AT_ONCE by default. The others wait their turn. */
  atOnce?: number;
  /** The most pairs of peaks a sound is drawn with: PEAKS_AT_MOST by default; a longer sound takes a wider window. */
  peaksAtMost?: number;
}

export const MEASURE_TIMEOUT_MS = 120_000;
export const MEASURES_AT_ONCE = 2;
/** The audio edit's window: a sound shorter than PEAKS_AT_MOST of them is drawn at it. */
export const PEAKS_WINDOW = 0.01;
export const PEAKS_AT_MOST = 10_000;
/** The rate a sound is read at for its peaks, as the audio edit reads it. */
const PEAKS_RATE = 48_000;
/** How wide a poster, and a sheet's tile, are drawn. */
export const POSTER_WIDTH = 320;
export const SHEET_TILE_WIDTH = 240;

/** The folder, under a project, where the measures of its files are kept. */
export const MEASURES_DIR = path.join(".cache", "media");

const KEPT = { measure: "measure.json", poster: "poster.jpg", peaks: "peaks.json", sheet: "sheet.jpg" } as const;

/** The proxy's name in its hash's folder, beside the measure (media-proxies.ts). */
export const PROXY_FILE = "proxy.mp4";
/** What says which file the proxy is, beside it. */
export const PROOF_FILE = "proxy.json";

/** A file changed this recently may change again within one tick of a coarse clock: its hash is not remembered. */
const SETTLED_MS = 3_000;

interface Flight<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
}

const spawnMissing = (error: unknown): boolean => {
  const e = error as NodeJS.ErrnoException | undefined;
  return e?.code === "ENOENT" && typeof e.syscall === "string" && e.syscall.startsWith("spawn");
};

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** What this process is making now of measures and sheets, by where: no sweep takes it (media-proxies.ts). */
export const measuresBeingMade = new Set<string>();
/** A measure's folder, or a sheet in one, being made: the process that makes it is in its name. */
export const HALF_MEASURE = new RegExp(String.raw`^\.[0-9a-f]{64}\.${MAKING}\.partial$`);
export const HALF_SHEET = new RegExp(String.raw`^\.sheet\.jpg\.${MAKING}\.partial\.jpg$`);

export class MediaMeasures {
  private readonly root: string;
  private readonly timeoutMs: number;
  private readonly atOnce: number;
  private readonly peaksAtMost: number;
  private readonly tools: { ffmpegPath?: string; ffprobePath?: string };
  private running = 0;
  private readonly waiting: { start: () => void }[] = [];
  private readonly flights = new Map<string, Flight<unknown>>();
  /** The hashes read of files settled, by the file's identity. */
  private readonly hashes = new Map<string, string>();
  /** Measures started, sheets included: what a test counts to see that a kept one is not made again. */
  started = 0;
  /** Hashes started: what a test counts to see that a file is read once. */
  hashed = 0;

  constructor(options: MediaMeasuresOptions) {
    this.root = options.root;
    this.timeoutMs = options.timeoutMs ?? MEASURE_TIMEOUT_MS;
    this.atOnce = Math.max(1, options.atOnce ?? MEASURES_AT_ONCE);
    this.peaksAtMost = Math.max(1, options.peaksAtMost ?? PEAKS_AT_MOST);
    this.tools = {
      ...(options.ffmpegPath ? { ffmpegPath: options.ffmpegPath } : {}),
      ...(options.ffprobePath ? { ffprobePath: options.ffprobePath } : {}),
    };
  }

  /**
   * The file's content hash, hex: remembered while the file stays the same
   * file (its identity, size and times), as git's index does, unless it
   * changed just now. A read costs as a measure does, and is bounded as one
   * is: one read of a file at a time (the others ask wait for it), counted
   * under the ceiling, ended on its time-out, when the gateway stops, and
   * when every asker has gone (`signal`).
   */
  async hashOf(file: string, signal?: AbortSignal): Promise<string> {
    const identity = await fileIdentity(file);
    const known = this.hashes.get(identity);
    if (known) return known;
    return this.join(`hash:${identity}`, async (own) => {
      this.hashed += 1;
      const stat = await fs.stat(file);
      let hex: string;
      try {
        hex = await hashFile(file, own);
      } catch (error) {
        if (own.aborted) throw refusalOf(own);
        throw error;
      }
      if (Date.now() - Math.max(stat.mtimeMs, stat.ctimeMs) >= SETTLED_MS) {
        if (this.hashes.size >= 4096) this.hashes.delete(this.hashes.keys().next().value!);
        this.hashes.set(identity, hex);
      }
      return hex;
    }, signal);
  }

  /**
   * The measure of `file` (its real path), kept under `store` (a project's
   * MEASURES_DIR, its real path) by its hash, in a folder that is no link:
   * read when kept, else made once, whoever asks. `media: false` answers
   * `other` without reading the file with FFmpeg (a text), and keeps
   * nothing: what is kept by a hash says what the bytes are, whatever a file
   * holding them is named. `signal` is the asker's: when every asker has
   * gone, the measure is ended.
   */
  async measure(file: string, store: string, options: { media?: boolean; signal?: AbortSignal; hash?: string } = {}): Promise<{ measure: KeptMeasure; dir: string }> {
    const hex = options.hash ?? (await this.hashOf(file, options.signal));
    const dir = path.join(store, hex);
    if (options.media === false) return { measure: other(`sha256:${hex}`, (await fs.stat(file)).size, "not a media file"), dir };
    const kept = await readKept(dir);
    if (kept) return { measure: kept, dir };
    const measure = await this.join(hex, async (signal) => {
      const again = await readKept(dir);
      if (again) return again;
      this.started += 1;
      return this.make(file, store, hex, signal);
    }, options.signal);
    return { measure, dir };
  }

  /** The path of a film's sheet, made at its first ask and kept beside its measure; null when FFmpeg made none. */
  async sheet(file: string, dir: string, measure: KeptMeasure, signal?: AbortSignal): Promise<string | null> {
    const sheet = path.join(dir, KEPT.sheet);
    if (await madeFile(sheet)) return sheet;
    return this.join(`${path.basename(dir)}:sheet`, async (own) => {
      if (await madeFile(sheet)) return sheet;
      this.started += 1;
      const store = path.dirname(dir);
      const partial = path.join(dir, `.${KEPT.sheet}.${ofThisMaking()}.partial.jpg`);
      measuresBeingMade.add(partial);
      try {
        await placeForFfmpeg(this.root, store, partial);
        const done = await this.tool(own, () => contactSheet(file, partial, {
          ...this.tools, signal: own, tileWidth: SHEET_TILE_WIDTH, ...(measure.durationSeconds ? { duration: measure.durationSeconds } : {}),
        })).then(() => madeFile(partial), (error: unknown) => { if (error instanceof MeasureRefusal) throw error; return false; });
        if (!done) return null;
        await putPart(this.root, store, partial, sheet);
        return sheet;
      } finally {
        await dropHalfMade(this.root, store, partial);
        measuresBeingMade.delete(partial);
      }
    }, signal);
  }

  /** End every measure that runs or waits: the gateway is stopping. */
  stop(): void {
    for (const flight of this.flights.values()) flight.controller.abort(new MeasureRefusal("stopping", "the gateway is stopping"));
  }

  /** How many measures run now, and how many wait for a turn. */
  get load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  // ── One at a time per file, a few at once in all ──────────────────────────

  /**
   * Join the work of `key`, started if none runs. Each asker waits on its own
   * signal; the work has its own, ended when the last asker goes, on its
   * time-out, or when the gateway stops.
   */
  private join<T>(key: string, work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    let flight = this.flights.get(key) as Flight<T> | undefined;
    if (!flight) {
      const controller = new AbortController();
      const started: Flight<T> = {
        controller, waiters: 0,
        promise: this.turn(controller.signal, () => {
          const timer = setTimeout(() => controller.abort(new MeasureRefusal("timed-out", `the measure took more than ${Math.round(this.timeoutMs / 1000)} s`)), this.timeoutMs);
          return work(controller.signal).finally(() => clearTimeout(timer));
        }).finally(() => { if (this.flights.get(key) === started) this.flights.delete(key); }),
      };
      started.promise.catch(() => undefined);
      this.flights.set(key, started as Flight<unknown>);
      flight = started;
    }
    const joined = flight;
    joined.waiters += 1;
    return new Promise<T>((resolve, reject) => {
      let left = false;
      const leave = () => {
        if (left) return;
        left = true;
        joined.waiters -= 1;
        if (joined.waiters === 0) {
          joined.controller.abort(new MeasureRefusal("gone", "nobody waits for the measure any more"));
          // Ended, it may still be settling: one who asks now starts another, never shares this one's end.
          if (this.flights.get(key) === joined) this.flights.delete(key);
        }
        reject(new MeasureRefusal("gone", "the request went away"));
      };
      if (signal?.aborted) return leave();
      signal?.addEventListener("abort", leave, { once: true });
      joined.promise.then(
        (value) => { if (left) return; left = true; signal?.removeEventListener("abort", leave); joined.waiters -= 1; resolve(value); },
        (error: unknown) => { if (left) return; left = true; signal?.removeEventListener("abort", leave); joined.waiters -= 1; reject(error); },
      );
    });
  }

  /** Run `work` when one of the AT_ONCE turns is free; refused, having started nothing, when `signal` ends first. */
  private turn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const go = (): Promise<T> => {
      this.running += 1;
      return work().finally(() => {
        this.running -= 1;
        this.waiting.shift()?.start();
      });
    };
    if (this.running < this.atOnce) return go();
    return new Promise<T>((resolve, reject) => {
      const entry = { start: () => { signal.removeEventListener("abort", gone); go().then(resolve, reject); } };
      const gone = () => {
        const at = this.waiting.indexOf(entry);
        if (at >= 0) this.waiting.splice(at, 1);
        reject(refusalOf(signal));
      };
      signal.addEventListener("abort", gone, { once: true });
      this.waiting.push(entry);
    });
  }

  // ── The measure itself ────────────────────────────────────────────────────

  /** A tool's run, its failure read: FFmpeg missing, or the measure ended, is a refusal; anything else is the tool's. */
  private async tool<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    try {
      const done = await run();
      if (signal.aborted) throw refusalOf(signal);
      return done;
    } catch (error) {
      if (signal.aborted) throw refusalOf(signal);
      // The gateway gives the tools no path of their own: they are looked for on its PATH.
      if (spawnMissing(error)) throw new MeasureRefusal("tools-missing", "FFmpeg or FFprobe is not on the gateway's PATH: install FFmpeg where the gateway's PATH finds ffmpeg and ffprobe, and start it again");
      throw error;
    }
  }

  private async make(file: string, store: string, hex: string, signal: AbortSignal): Promise<KeptMeasure> {
    const bytes = (await fs.stat(file)).size;
    const partial = path.join(store, `.${hex}.${ofThisMaking()}.partial`);
    measuresBeingMade.add(partial);
    try {
      // Made here, now: an entry already at its name (a link planted there) fails it, never is written through.
      await folderForMeasure(this.root, store, partial);
      const measure = await this.measured(file, partial, `sha256:${hex}`, bytes, signal);
      await fs.writeFile(path.join(partial, KEPT.measure), `${JSON.stringify(measure, null, 2)}\n`, { flag: "wx" });
      if (signal.aborted) throw refusalOf(signal);
      const dir = path.join(store, hex);
      try {
        await putMeasure(this.root, store, partial, dir);
      } catch (error) {
        // Not to be written now: nothing of what is there says otherwise.
        if (isRefusal(error) || error instanceof StoreGone) throw error;
        // Kept meanwhile by another gateway on the same library: theirs is the same measure.
        const theirs = await readKept(dir);
        if (theirs) return theirs;
        // A kept measure missing what it lists (cleaned by hand): this one takes its place.
        // The file's proxy stands without its measure, which a person may have freed: it goes along.
        await replaceMeasure(this.root, store, partial, dir, [PROXY_FILE, PROOF_FILE]);
      }
      return measure;
    } finally {
      await dropHalfMade(this.root, store, partial);
      measuresBeingMade.delete(partial);
    }
  }

  private async measured(file: string, into: string, hash: string, bytes: number, signal: AbortSignal): Promise<KeptMeasure> {
    const base = { hash, bytes, measuredAt: new Date().toISOString() };
    let info: MediaInfo;
    try {
      info = await this.tool(signal, () => probeFile(file, { ...this.tools, signal }));
    } catch (error) {
      if (error instanceof MeasureRefusal) throw error;
      // Not media FFmpeg reads, or broken: an answer, not a failure.
      // Said by the file's name: where it is on the machine is no client's business (#255).
      return other(hash, bytes, error instanceof MediaError ? error.message.split(file).join(path.basename(file)) : "FFprobe could not read it");
    }
    const kind: MediaKind = info.kind === "video" ? "film" : info.kind === "image" ? "picture" : "sound";
    const measure: KeptMeasure = {
      ...base, kind,
      durationSeconds: info.duration === null ? null : round3(info.duration),
      width: info.width, height: info.height,
      fps: info.fps === null ? null : round3(info.fps),
      hasSound: info.hasAudio, poster: false, peaks: false,
    };
    // A poster and the peaks help drawing the file: a failure of one is said by its absence.
    // A part is made when its file is there and holds something: an FFmpeg that ends well may have written nothing.
    if (kind !== "sound") {
      const poster = path.join(into, KEPT.poster);
      measure.poster = await this.tool(signal, () => extractStill(file, kind === "film" ? (info.duration ?? 0) / 2 : 0, poster, { ...this.tools, signal, width: POSTER_WIDTH }))
        .then(() => madeFile(poster), (error: unknown) => { if (error instanceof MeasureRefusal) throw error; return false; });
    }
    if (info.hasAudio) {
      // A whole number of samples a window, at the rate the scan reads: the window said is the one drawn.
      const wanted = Math.max(PEAKS_WINDOW, info.duration ? info.duration / this.peaksAtMost : PEAKS_WINDOW);
      const samples = Math.max(1, Math.round(PEAKS_RATE * wanted));
      measure.peaks = await this.tool(signal, () => scan(file, { sampleRate: PEAKS_RATE, window: samples / PEAKS_RATE, signal }))
        .then(async (scanned) => {
          const peaks: KeptPeaks = { window: Math.round((samples / PEAKS_RATE) * 1e6) / 1e6, peaks: scanned.peaks.map(([lo, hi]) => [round3(lo), round3(hi)]) };
          await fs.writeFile(path.join(into, KEPT.peaks), `${JSON.stringify(peaks)}\n`, { flag: "wx" });
          return madeFile(path.join(into, KEPT.peaks));
        }, (error: unknown) => { if (error instanceof MeasureRefusal) throw error; return false; });
    }
    return measure;
  }
}

/** The measure of a file that is not media, or not one FFmpeg reads. */
function other(hash: string, bytes: number, reason: string): KeptMeasure {
  return {
    hash, bytes, measuredAt: new Date().toISOString(),
    kind: "other", durationSeconds: null, width: null, height: null, fps: null, hasSound: false, poster: false, peaks: false, reason,
  };
}

/** Where a kept measure's poster, peaks and sheet are. */
export const keptFile = (dir: string, part: "poster" | "peaks" | "sheet"): string => path.join(dir, KEPT[part]);

function refusalOf(signal: AbortSignal): MeasureRefusal {
  const reason: unknown = signal.reason;
  return reason instanceof MeasureRefusal ? reason : new MeasureRefusal("gone", "the measure was ended");
}

/** A folder of its own, and no link. */
const isFolder = (dir: string): Promise<boolean> => fs.lstat(dir).then((stat) => stat.isDirectory(), () => false);

/** A part made: a file of its own (no link), that holds something. */
async function madeFile(file: string): Promise<boolean> {
  return fs.lstat(file).then((stat) => stat.isFile() && stat.size > 0, () => false);
}

/**
 * A kept measure, or null when there is none whole: a measure whose poster
 * or peaks it lists are gone (a .cache cleaned by hand) is not trusted, and
 * the file is measured again, which makes them again.
 */
async function readKept(dir: string): Promise<KeptMeasure | null> {
  let kept: KeptMeasure;
  // A hash folder planted as a link would serve what it leads to: it is no kept measure.
  if (!(await isFolder(dir))) return null;
  try {
    // Read without following a link, as the parts are: a measure.json planted as one is no kept measure.
    const opened = await fs.open(path.join(dir, KEPT.measure), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      kept = JSON.parse(await opened.readFile("utf-8")) as KeptMeasure;
    } finally {
      await opened.close();
    }
  } catch {
    return null;
  }
  if (typeof kept?.hash !== "string" || typeof kept.kind !== "string") return null;
  if (kept.poster && !(await madeFile(path.join(dir, KEPT.poster)))) return null;
  if (kept.peaks && !(await madeFile(path.join(dir, KEPT.peaks)))) return null;
  return kept;
}

/** sha256 of a file, hex, read as a stream that `signal` ends. */
async function hashFile(file: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
