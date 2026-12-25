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
// file of its own in the store, renamed into place whole. FFmpeg ends with the
// gateway, killed or not, where the platform lets it; what a gateway that was
// killed left half-made is removed when one starts.
//
// Beside a proxy, `proxy.json` says what was made: its hash. A file at the
// proxy's name that is not that one is no proxy, and one is made in its place.
//
// The store is one of the engine's records (contracts engine-records.mjs): no
// route of files writes in it. All this module writes or takes away is under
// "What is written", in the engine's own name, whoever asked; where FFmpeg
// writes, and the names given, are asked for as every writer of a library's
// files asks (contracts guarded-write.mjs).
//
// A failure is for good only when FFmpeg read the file and gave it up. What
// passes (the file moved, FFmpeg killed, the disk full, another change at
// work) is said, and tried again at the next ask.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { MediaError, fileIdentity, makeProxy } from "@av/video-composer";
import { DoorRefused, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { placeAsked, putFile, putMade } from "@studio/contracts/src/guarded-write.mjs";
import { HALF_MEASURE, HALF_SHEET, MEASURES_DIR, PROOF_FILE, PROXY_FILE, measuresBeingMade, type KeptMeasure } from "./media-measures.js";

export { PROOF_FILE, PROXY_FILE };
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
  /** How many bytes the disk of a folder has left, or null when it cannot be told: what the disk says by default. */
  roomAt?: (folder: string) => Promise<number | null>;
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
  /** Whether another ask tries again: not for a file FFmpeg read and gave up, whose bytes are the same at the next ask. */
  again: boolean;
}

class Ended extends Error {
  constructor(readonly code: "timed-out" | "stopping", message: string) {
    super(message);
  }
}

/** What was made of a file: its proxy's hash and size, and which file on the disk it was then. */
interface Proof {
  sha256: string;
  bytes: number;
  identity: string;
}

/** Less than this left on the disk is none: what FFmpeg writes at once is about as much. */
const NO_ROOM = 1024 * 1024;
const SAYS_FULL = /No space left on device|Disk quota exceeded/i;

const PARTIAL = /^\.[0-9a-f]{64}\.([0-9]+)\.[0-9]+\.proxy\.partial\.mp4$/;

let made = 0;

/** What is half-made at a place, with the process its name says makes it; nothing when the name is no such one. */
const leftBy = (at: string, named: RegExpExecArray | null): { at: string; pid: number }[] => (named ? [{ at, pid: Number(named[1]) }] : []);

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

// ── What is written ─────────────────────────────────────────────────────────
// In the engine's own name, `media-copies`, for whoever asked. FFmpeg writes
// at the place `placeForFfmpeg` was given; nothing else here writes.

const OWN = { own: "media-copies" } as const;
/** The place FFmpeg is given. It writes through a link: one planted there is removed first, never its target. */
const placeForFfmpeg = async (root: string, partial: string): Promise<void> => {
  await dropPartial(partial);
  await atTheDoors(root, () => placeAsked(partial, OWN));
};
/** Give the proxy its name, a link there replaced and never followed; and say beside it which file it is. */
const putProxy = async (root: string, partial: string, dir: string): Promise<void> => {
  const file = path.join(dir, PROXY_FILE);
  const [sha256, { size }] = await Promise.all([hashOf(partial), fs.stat(partial)]);
  await atTheDoors(root, () => putMade(partial, file, OWN));
  const proof: Proof = { sha256, bytes: size, identity: await fileIdentity(file) };
  await atTheDoors(root, () => putFile(path.join(dir, PROOF_FILE), `${JSON.stringify(proof)}\n`, OWN));
};
const dropPartial = (partial: string): Promise<void> => fs.rm(partial, { recursive: true, force: true });

async function hashOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function readProof(dir: string): Promise<Proof | null> {
  try {
    const opened = await fs.open(path.join(dir, PROOF_FILE), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const proof = JSON.parse(await opened.readFile("utf-8")) as Partial<Proof> | null;
      return typeof proof?.sha256 === "string" && typeof proof.bytes === "number" && typeof proof.identity === "string" ? proof as Proof : null;
    } finally {
      await opened.close();
    }
  } catch {
    return null;
  }
}

const roomAt = (folder: string): Promise<number | null> => fs.statfs(folder).then(({ bavail, bsize }) => bavail * bsize, () => null);

export class MediaProxies {
  private readonly tools: { ffmpegPath?: string; ffprobePath?: string };
  private readonly timeoutMs: number | undefined;
  private readonly onSettled: ((settled: ProxySettled) => void) | undefined;
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private readonly failures = new Map<string, Failure>();
  /** The stores whose abandoned partials were looked for. */
  private readonly swept = new Set<string>();
  /** What this gateway is making now: no sweep takes it. */
  private readonly partials = new Set<string>();
  /** The proxies found to be what was made, by which file each then was. */
  private readonly proved = new Map<string, string>();
  private readonly roomAt: (folder: string) => Promise<number | null>;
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
    this.roomAt = options.roomAt ?? roomAt;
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
    if (await this.isReady(key, path.join(ask.store, ask.hex))) return { state: "ready" };
    const failure = this.failures.get(key);
    if (failure) return { state: "failed", reason: failure.reason };
    return { state: "absent" };
  }

  /**
   * Whether the proxy kept in `dir` is there and is the one that was made. Its
   * hash is read again only when the file is not the one it was: a library
   * copied to another disk keeps its proxies.
   */
  private async isReady(key: string, dir: string): Promise<boolean> {
    const file = path.join(dir, PROXY_FILE);
    if (!(await madeFile(file))) return false;
    try {
      const [identity, { size }] = await Promise.all([fileIdentity(file), fs.stat(file)]);
      if (this.proved.get(key) === identity) return true;
      const proof = await readProof(dir);
      if (!proof || proof.bytes !== size || (proof.identity !== identity && (await hashOf(file)) !== proof.sha256)) return false;
      if (this.proved.size >= 4096) this.proved.delete(this.proved.keys().next().value!);
      this.proved.set(key, identity);
      return true;
    } catch {
      return false; // taken away meanwhile
    }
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
  private async failureOf(job: Job, error: unknown): Promise<Failure | undefined> {
    const ended: unknown = job.controller.signal.aborted ? job.controller.signal.reason : error;
    if (ended instanceof Ended) return ended.code === "stopping" ? undefined : { reason: ended.message, again: true };
    if (error instanceof Again) return { reason: error.message, again: true };
    // Another change of the library at work, or a place that is not to be written: nothing about the film.
    if (error instanceof FilesBusyError || error instanceof DoorRefused) return { reason: this.placeless(job, error.message), again: true };
    const e = error as NodeJS.ErrnoException | undefined;
    if (e?.code === "ENOSPC" || e?.code === "EDQUOT") return { reason: FULL, again: true };
    // Looked at again now: what FFmpeg says of a file that went, or that changed under it, is not said of the file.
    const moved = await this.movedSince(job);
    if (moved) return { reason: moved, again: true };
    if (e?.code === "ENOENT" && typeof e.syscall === "string" && e.syscall.startsWith("spawn")) {
      return { reason: "FFmpeg or FFprobe is not on the gateway's PATH", again: true };
    }
    if (!(error instanceof MediaError)) return { reason: `it could not be made: ${e?.code ?? "an error of the engine's"}`, again: true };
    const how = error.ended;
    if (how && SAYS_FULL.test(how.stderr)) return { reason: FULL, again: true };
    // Killed, or told to stop, by what is not this gateway: a machine short of memory does it.
    const signal = how?.signal ?? (/received signal (\d+)/.exec(how?.stderr ?? "")?.[1]);
    if (signal) return { reason: `FFmpeg was ended by another before it was done (${/^\d/.test(signal) ? `signal ${signal}` : signal}), as a machine short of memory does: ask again`, again: true };
    const words = this.placeless(job, error.message);
    // It read the file and gave it up by itself: the same bytes fail the same way.
    return { reason: `FFmpeg could not make it: ${words}`, again: !how || how.exitCode === null };
  }

  /** What an error says, by the file's name: where anything is on the machine is no client's business. */
  private placeless({ ask }: Job, said: string): string {
    return said.split(ask.file).join(path.basename(ask.name)).split(ask.store).join("the cache").split(ask.root).join("the library").replace(/\s+/g, " ").trim().slice(-600);
  }

  /** Why the file is not the one that was asked about any more, or null when it is. */
  private async movedSince({ ask, identity }: Job): Promise<string | null> {
    const now = await fileIdentity(ask.file).catch(() => null);
    const name = path.basename(ask.name);
    if (now === null) return `${name} is not there any more: it was moved or taken away while its proxy waited or was made. Ask again, by the name it has now`;
    return now === identity ? null : `${name} changed while its proxy was made: ask again`;
  }

  private async make(job: Job): Promise<void> {
    const { root, file, store, hex, measure } = job.ask;
    const signal = job.controller.signal;
    this.started += 1;
    this.atOnce += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.atOnce);
    const limit = this.timeoutMs ?? PROXY_TIMEOUT_MS + (measure.durationSeconds ?? 0) * PROXY_TIMEOUT_PER_SECOND_MS;
    const timer = setTimeout(() => job.controller.abort(new Ended("timed-out", `it took more than ${Math.round(limit / 100) / 10} s`)), limit);
    const partial = path.join(store, `.${hex}.${process.pid}.${(made += 1)}.proxy.partial.mp4`);
    this.partials.add(partial);
    try {
      await this.sweep(store);
      // It may have waited long.
      const moved = await this.movedSince(job);
      if (moved) throw new Again(moved);
      await placeForFfmpeg(root, partial);
      if (signal.aborted) throw signal.reason;
      const length = measure.durationSeconds;
      await makeProxy(file, partial, {
        ...this.tools, signal, height: PROXY_HEIGHT, keyFrameEvery: PROXY_KEY_FRAME_EVERY, endsWithParent: true,
        onProgress: (seconds) => {
          if (length) job.progress = Math.max(0, Math.min(1, Math.round((seconds / length) * 100) / 100));
        },
      });
      if (signal.aborted) throw signal.reason;
      if (!(await madeFile(partial))) throw new Again("FFmpeg ended well and wrote nothing: ask again");
      const since = await this.movedSince(job);
      if (since) throw new Again(since);
      const dir = path.join(store, hex);
      // The measure's folder, made by the measure: one cleaned away meanwhile, or a link planted there, takes no proxy.
      if (!(await fs.lstat(dir).then((stat) => stat.isDirectory(), () => false))) throw new Again("its measure was cleaned away while its proxy was made: ask again");
      await putProxy(root, partial, dir);
    } catch (error) {
      // Asked before what was written is taken away, which makes room again.
      const room = signal.aborted || error instanceof Again ? null : await this.roomAt(store).catch(() => null);
      throw room !== null && room < NO_ROOM ? new Again(FULL) : error;
    } finally {
      clearTimeout(timer);
      this.atOnce -= 1;
      await dropPartial(partial).catch(() => undefined);
      this.partials.delete(partial);
    }
  }

  /**
   * Remove what gateways that are gone left half-made in the library's
   * projects: when a gateway starts. A project whose store leads out of it is
   * left, as its media are refused.
   */
  async sweepAll(root: string): Promise<void> {
    for (const project of await fs.readdir(root).catch(() => [] as string[])) {
      if (project.startsWith(".")) continue;
      const [folder, store] = await Promise.all([path.join(root, project), path.join(root, project, MEASURES_DIR)].map((at) => fs.realpath(at).catch(() => null)));
      if (folder && store?.startsWith(folder + path.sep)) await this.sweep(store);
    }
  }

  /** Remove what a gateway that is gone left half-made in `store`, once for each store. */
  private async sweep(store: string): Promise<void> {
    if (this.swept.has(store)) return;
    this.swept.add(store);
    const entries = await fs.readdir(store, { withFileTypes: true }).catch(() => []);
    const left = entries.flatMap(({ name }) => leftBy(path.join(store, name), PARTIAL.exec(name) ?? HALF_MEASURE.exec(name)));
    // A sheet is made in its file's folder. No link is gone through.
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = path.join(store, entry.name);
      left.push(...(await fs.readdir(dir).catch(() => [] as string[])).flatMap((name) => leftBy(path.join(dir, name), HALF_SHEET.exec(name))));
    }
    for (const { at, pid } of left) {
      // Another gateway on the same library may be making its own: left alone while its process runs.
      if (this.partials.has(at) || measuresBeingMade.has(at) || (pid !== process.pid && alive(pid))) continue;
      await dropPartial(at).catch(() => undefined);
    }
  }
}

/** A failure that another ask may mend. */
class Again extends Error {}
const FULL = "the disk is full: make room on it, and ask again";

const keyOf = (ask: Pick<ProxyAsk, "store" | "hex">): string => `${ask.store}\0${ask.hex}`;
