// ---------------------------------------------------------------------------
// A proxy of a file: a light copy a page can scrub and play (ADR-0111)
// ---------------------------------------------------------------------------
// A cut names camera originals, renders of other units and generated clips. A
// page that plays the cut's draft seeks in each of them at every move of the
// playhead, and an original with long groups of pictures answers a seek in a
// tenth of a second or does not decode at all. The proxy is the same film at
// 540 pixels high at most, H.264 with a key frame every 12 frames and no
// B-frame, at the source's rate held constant, AAC stereo when it has sound:
// a browser shows the frame asked within a frame's time.
//
// It is kept where the file's measures are (media-measures.ts): by the file's
// content hash, in its project's .cache/media/<hash>/proxy.mp4, never beside
// the file. A changed file is another hash, so another proxy.
//
// Making one takes as long as the film is long, more or less, so no request
// waits for it: an ask puts it in a queue and answers where it stands. One
// FFmpeg at a time makes proxies, for the whole gateway. What it writes is a
// file of its own in the store, renamed into place whole; one a gateway that
// died left there is removed the next time the store is used. Where FFmpeg
// writes, and the name the proxy is given, are asked for as every writer of
// a library's files asks (contracts guarded-write.mjs).
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileIdentity, makeProxy } from "@av/video-composer";
import { atTheDoors } from "@studio/contracts/src/doors.mjs";
import { placeAsked, putMade } from "@studio/contracts/src/guarded-write.mjs";
import type { KeptMeasure } from "./media-measures.js";

/** The proxy's name in its hash's folder. */
export const PROXY_FILE = "proxy.mp4";
/** The most a proxy is high, pixels: a smaller film keeps its size. */
export const PROXY_HEIGHT = 540;
/** A key frame every this many frames, exactly. */
export const PROXY_KEY_FRAME_EVERY = 12;
/** How long one proxy may take: this, and PROXY_TIMEOUT_PER_SECOND_MS for each second of the film. */
export const PROXY_TIMEOUT_MS = 10 * 60_000;
export const PROXY_TIMEOUT_PER_SECOND_MS = 4_000;

/**
 * The sounds a page plays as they are, by the file's extension: of these no
 * proxy is made. Any other sound (an AIFF, a WMA, an AC-3, an AMR…) is made
 * one, sound alone.
 */
const SOUNDS_A_PAGE_PLAYS = new Set([".mp3", ".wav", ".m4a", ".aac", ".mp4", ".ogg", ".oga", ".opus", ".flac", ".weba", ".webm"]);

/**
 * Where a file's proxy stands: `none` when none is made of such a file (it is
 * played or shown as it is), `absent` when none was asked for yet, `queued`
 * and `making` while one is, `ready` when it is there, `failed` when it could
 * not be made.
 */
export type ProxyState = "none" | "absent" | "queued" | "making" | "ready" | "failed";

export interface ProxyStatus {
  state: ProxyState;
  /** How far the making is, 0 to 1; null while FFmpeg has not said, or when the film's length is not known. */
  progress?: number | null;
  /** Why there is none, or why it failed. */
  reason?: string;
}

/** A proxy made, or not: what the event stream is told. */
export interface ProxySettled {
  /** What the ask named the store's project by. */
  project: string;
  /** The file's content hash, hex. */
  hash: string;
  state: "ready" | "failed";
  reason?: string;
}

export interface MediaProxiesOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  /** How long one proxy may take, ms, whatever the film's length: PROXY_TIMEOUT_MS and PROXY_TIMEOUT_PER_SECOND_MS by default. */
  timeoutMs?: number;
  /** Told when a proxy is ready or failed, after its state says so. */
  onSettled?: (settled: ProxySettled) => void;
}

/** What an ask names: the library, the file (its real path), its store (a project's MEASURES_DIR, its real path), its hash and measure, and the name it was asked by. */
export interface ProxyAsk {
  root: string;
  file: string;
  store: string;
  hex: string;
  measure: KeptMeasure;
  name: string;
  project: string;
}

interface Job {
  key: string;
  ask: ProxyAsk;
  /** The file as it was when asked: one that changed while its proxy was made is not kept under the old hash. */
  identity: string;
  state: "queued" | "making";
  progress: number | null;
  controller: AbortController;
}

interface Failure {
  reason: string;
  /** Whether another ask tries again: not for a film FFmpeg could not read, whose bytes are the same at the next ask. */
  again: boolean;
}

class Ended extends Error {
  constructor(readonly code: "timed-out" | "stopping", message: string) {
    super(message);
  }
}

const PARTIAL = /^\.[0-9a-f]{64}\.([0-9]+)\.[0-9]+\.proxy\.partial\.mp4$/;

let made = 0;

/** A process that runs, as far as a signal that is not sent can tell. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A file of its own (no link), that holds something. */
async function madeFile(file: string): Promise<boolean> {
  return fs.lstat(file).then((stat) => stat.isFile() && stat.size > 0, () => false);
}

export class MediaProxies {
  private readonly tools: { ffmpegPath?: string; ffprobePath?: string };
  private readonly timeoutMs: number | undefined;
  private readonly onSettled: ((settled: ProxySettled) => void) | undefined;
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private readonly failures = new Map<string, Failure>();
  /** The stores whose abandoned partials were looked for. */
  private readonly swept = new Set<string>();
  private working: Promise<void> | null = null;
  private stopped = false;
  /** Proxies started: what a test counts to see that a kept one is not made again. */
  started = 0;
  /** The most FFmpegs that made proxies at once: what a test reads to see the queue hold. */
  mostAtOnce = 0;
  private atOnce = 0;

  constructor(options: MediaProxiesOptions = {}) {
    this.tools = {
      ...(options.ffmpegPath ? { ffmpegPath: options.ffmpegPath } : {}),
      ...(options.ffprobePath ? { ffprobePath: options.ffprobePath } : {}),
    };
    this.timeoutMs = options.timeoutMs;
    this.onSettled = options.onSettled;
  }

  /** Why no proxy is made of a file, or null when one is. */
  none(measure: KeptMeasure, name: string): string | null {
    if (measure.kind === "film") return null;
    if (measure.kind === "picture") return "a picture is shown as it is";
    if (measure.kind === "other") return "it is not media";
    return SOUNDS_A_PAGE_PLAYS.has(path.extname(name).toLowerCase()) ? "a page plays this sound as it is" : null;
  }

  /** Where the proxy of a measured file stands. Starts nothing. */
  async status(ask: Pick<ProxyAsk, "store" | "hex" | "measure" | "name">): Promise<ProxyStatus> {
    const none = this.none(ask.measure, ask.name);
    if (none !== null) return { state: "none", reason: none };
    const key = keyOf(ask);
    const job = this.jobs.get(key);
    if (job) return { state: job.state, progress: job.state === "making" ? job.progress : null };
    if (await madeFile(proxyFile(ask.store, ask.hex))) return { state: "ready" };
    const failure = this.failures.get(key);
    if (failure) return { state: "failed", reason: failure.reason };
    return { state: "absent" };
  }

  /**
   * Ask for the proxy: put in the queue unless it is there, is being made, or
   * failed for what the file is. Answers at once where it stands.
   */
  async ask(ask: ProxyAsk): Promise<ProxyStatus> {
    const status = await this.status(ask);
    const key = keyOf(ask);
    if (status.state !== "absent" && !(status.state === "failed" && this.failures.get(key)?.again)) return status;
    if (this.stopped) return { state: "failed", reason: "the gateway is stopping" };
    this.failures.delete(key);
    const job: Job = { key, ask, identity: await fileIdentity(ask.file), state: "queued", progress: null, controller: new AbortController() };
    // Asked twice at once: the first is the one.
    const first = this.jobs.get(key);
    if (first) return { state: first.state, progress: first.state === "making" ? first.progress : null };
    this.jobs.set(key, job);
    this.queue.push(job);
    this.pump();
    return { state: job.state, progress: job.state === "making" ? job.progress : null };
  }

  /** How many proxies are being made (0 or 1), and how many wait. */
  get load(): { making: number; waiting: number } {
    return { making: this.working ? 1 : 0, waiting: this.queue.length };
  }

  /** Resolves when nothing is being made and nothing waits. */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  /** End the proxy being made and those that wait, and wait for its FFmpeg to be gone: the gateway is stopping. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const job of this.jobs.values()) job.controller.abort(new Ended("stopping", "the gateway is stopping"));
    for (const job of this.queue.splice(0)) this.jobs.delete(job.key);
    await this.idle();
  }

  // ── One at a time ─────────────────────────────────────────────────────────

  private pump(): void {
    if (this.working || this.stopped) return;
    const job = this.queue.shift();
    if (!job) return;
    job.state = "making";
    this.working = this.make(job)
      .then(() => null, (error: unknown) => this.failureOf(job, error))
      .then((failure) => {
        this.jobs.delete(job.key);
        this.working = null;
        if (failure === undefined) return;
        if (failure) {
          if (this.failures.size >= 1024) this.failures.delete(this.failures.keys().next().value!);
          this.failures.set(job.key, failure);
        }
        try {
          this.onSettled?.({ project: job.ask.project, hash: job.ask.hex, state: failure ? "failed" : "ready", ...(failure ? { reason: failure.reason } : {}) });
        } catch {
          // Whoever listens failed: the proxy stands as it does.
        }
      })
      .finally(() => this.pump());
  }

  /** Why a proxy failed, in words that name no place on the machine; undefined when the gateway's stop ended it, which is said to no one. */
  private failureOf(job: Job, error: unknown): Failure | undefined {
    const ended: unknown = job.controller.signal.aborted ? job.controller.signal.reason : error;
    if (ended instanceof Ended) return ended.code === "stopping" ? undefined : { reason: ended.message, again: true };
    const e = error as NodeJS.ErrnoException | undefined;
    if (e?.code === "ENOENT" && typeof e.syscall === "string" && e.syscall.startsWith("spawn")) {
      return { reason: "FFmpeg or FFprobe is not on the gateway's PATH", again: true };
    }
    if (error instanceof Again) return { reason: error.message, again: true };
    const { file, store } = job.ask;
    const said = error instanceof Error ? error.message : String(error);
    // Said by the file's name: where it is on the machine is no client's business.
    const words = said.split(file).join(path.basename(job.ask.name)).split(store).join("the cache").replace(/\s+/g, " ").trim();
    return { reason: `FFmpeg could not make it: ${words.slice(-600)}`, again: false };
  }

  private async make(job: Job): Promise<void> {
    const { root, file, store, hex, measure, name } = job.ask;
    const signal = job.controller.signal;
    this.started += 1;
    this.atOnce += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.atOnce);
    const limit = this.timeoutMs ?? PROXY_TIMEOUT_MS + (measure.durationSeconds ?? 0) * PROXY_TIMEOUT_PER_SECOND_MS;
    const timer = setTimeout(() => job.controller.abort(new Ended("timed-out", `it took more than ${Math.round(limit / 100) / 10} s`)), limit);
    const partial = path.join(store, `.${hex}.${process.pid}.${(made += 1)}.proxy.partial.mp4`);
    try {
      await this.sweep(store);
      // FFmpeg writes through a link: one planted at the partial's name is removed first, never its target.
      await fs.rm(partial, { force: true });
      await atTheDoors(root, () => placeAsked(partial));
      if (signal.aborted) throw signal.reason;
      const length = measure.durationSeconds;
      await makeProxy(file, partial, {
        ...this.tools, signal, height: PROXY_HEIGHT, keyFrameEvery: PROXY_KEY_FRAME_EVERY,
        onProgress: (seconds) => {
          if (length) job.progress = Math.max(0, Math.min(1, Math.round((seconds / length) * 100) / 100));
        },
      });
      if (signal.aborted) throw signal.reason;
      if (!(await madeFile(partial))) throw new Error("FFmpeg wrote nothing");
      if ((await fileIdentity(file).catch(() => "")) !== job.identity) throw new Again(`${path.basename(name)} changed while its proxy was made: ask again`);
      const dir = path.join(store, hex);
      // The measure's folder, made by the measure: one cleaned away meanwhile, or a link planted there, takes no proxy.
      if (!(await fs.lstat(dir).then((stat) => stat.isDirectory(), () => false))) throw new Again("its measure was cleaned away while its proxy was made: ask again");
      // Given its name by the helper: a link planted there is replaced, never followed.
      await atTheDoors(root, () => putMade(partial, path.join(dir, PROXY_FILE)));
    } finally {
      clearTimeout(timer);
      this.atOnce -= 1;
      await fs.rm(partial, { force: true }).catch(() => undefined);
    }
  }

  /** Remove what a gateway that is gone left half-made in `store`, once for each store. */
  private async sweep(store: string): Promise<void> {
    if (this.swept.has(store)) return;
    this.swept.add(store);
    const names = await fs.readdir(store).catch(() => [] as string[]);
    for (const name of names) {
      const pid = Number(PARTIAL.exec(name)?.[1] ?? Number.NaN);
      // Another gateway on the same library may be making its own: left alone while its process runs.
      if (!Number.isInteger(pid) || (pid !== process.pid && alive(pid))) continue;
      await fs.rm(path.join(store, name), { force: true }).catch(() => undefined);
    }
  }
}

/** A failure that another ask may mend. */
class Again extends Error {}

const keyOf = (ask: Pick<ProxyAsk, "store" | "hex">): string => `${ask.store}\0${ask.hex}`;

/** Where the proxy of a hash is kept in a store. */
export const proxyFile = (store: string, hex: string): string => path.join(store, hex, PROXY_FILE);
