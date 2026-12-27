// The engine's side of protocol.ts. Every command works in one episode's
// folder under the cache root, <cache>/<channel>/<series>/<episode>:
//
//   files/         the job's files, mirrored by their path on the controlling machine
//   index.json     {path: {size, mtimeMs, hash}} — what files/ holds, so `diff` need not rehash
//   cache/         the composer's render cache (renderTimeline's cacheDir)
//   render.lock    held by the running render or draw session (its pid)
//   out.mp4        the last render, for `fetch`
//   drawn/         a shared render's segments: drawn here, or received from other engines
//
// Nothing is removed. A file one episode was sent is copied for another that
// needs the same bytes (`diff`), never sent twice.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { finished } from "node:stream/promises";
import type { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { StringDecoder } from "node:string_decoder";
import type { DrawSegmentsOptions, DrawSegmentsResult, RenderResult, RenderTimelineOptions, SegmentDrawer } from "@av/remotion-composer";
// blender-engine.js is loaded by the Blender commands only: `version` and
// `sync` must run on a clone whose dependencies the new commit has not
// installed yet, so they load nothing a commit may add.
import type { BlendPathsLister, BlenderRunner } from "./blender-engine.js";
import type { BlenderJob } from "./blender-job.js";
import type { Exec } from "./ssh.js";
import { defaultRenderConcurrency, renderBrowsers } from "./concurrency.js";
import { sha256File } from "./files.js";
import {
  checkJobPath, checkKey, decodeBundle, drawnPath, encodeBundle, PROTOCOL_VERSION, RenderWorkerError,
  type DrawAnswer, type EngineVersion, type ManifestEntry, type RenderJob,
} from "./protocol.js";

export interface EngineIO {
  stdin: AsyncIterable<Buffer | string>;
  stdout: Writable;
  stderrLine: (line: string) => void;
}

export interface EngineContext {
  /** The engine's clone. */
  repo: string;
  /** The cache root; episodes live under <cache>/<key>. */
  cache: string;
  version?: () => Promise<EngineVersion>;
  sync?: (sha: string, log: (line: string) => void) => Promise<void>;
  render?: (options: RenderTimelineOptions) => Promise<RenderResult>;
  /** A shared render's share (the composer's drawSegments). */
  draw?: (options: DrawSegmentsOptions) => Promise<DrawSegmentsResult>;
  /** A draw session's drawer (the composer's openSegmentDrawer); without it, `draw` is called per chunk when given. */
  openDrawer?: (options: DrawerOptions) => Promise<SegmentDrawer>;
  concurrency?: () => { concurrency: number; browsers: number };
  /** A Blender job's function (blender-engine.ts): @av/blender's by default. */
  blender?: BlenderRunner;
  /** What a .blend names that is missing: the engine's Blender says, by default. */
  blendPaths?: BlendPathsLister;
  /** A Blender's version line. */
  blenderVersion?: (bin: string) => string;
  /** Runs the GPU lock's flock command: this machine's shell by default. */
  blenderLockExec?: Exec;
}

export type DrawerOptions = Omit<DrawSegmentsOptions, "segments" | "audio" | "onProgress">;

export function defaultCacheRoot(env: Record<string, string | undefined> = process.env): string {
  return path.join(env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "sergio", "render");
}

/** Runs one command; its exit code. A failure's last stdout line is {"error":{code,message,problems}}. */
export async function runEngine(argv: readonly string[], io: EngineIO, ctx: EngineContext): Promise<number> {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case "version":
        return answer(io, await (ctx.version ?? (() => engineVersion(ctx.repo)))());
      case "sync": {
        const sha = args[0];
        if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new RenderWorkerError("bad-request", "sync takes a full commit sha");
        await (ctx.sync ?? ((s, log) => syncEngine(ctx.repo, s, log)))(sha, io.stderrLine);
        return answer(io, { synced: sha });
      }
      case "diff":
        return answer(io, await diff(jobDir(ctx, args[0]), io.stdin, ctx.cache));
      case "receive":
        return answer(io, await receive(jobDir(ctx, args[0]), io.stdin));
      case "render":
        return answer(io, await render(jobDir(ctx, args[0]), io, ctx));
      case "draw":
        await drawSession(jobDir(ctx, args[0]), io, ctx);
        return 0;
      case "fetch": {
        const out = path.join(jobDir(ctx, args[0]), "out.mp4");
        if (!existsSync(out)) throw new RenderWorkerError("missing-file", "nothing has been rendered for this episode");
        await pipeline(createReadStream(out), io.stdout, { end: false });
        return 0;
      }
      case "send-drawn":
        await sendDrawn(jobDir(ctx, args[0]), io);
        return 0;
      case "receive-drawn":
        return answer(io, await receive(jobDir(ctx, args[0]), io.stdin, "drawn"));
      case "blender-paths": {
        const { blendPaths } = await import("./blender-engine.js");
        return answer(io, await blendPaths(jobDir(ctx, args[0]), parseJson(await readAll(io.stdin), "the request"), ctx.blendPaths));
      }
      case "blender": {
        const { runBlenderJob } = await import("./blender-engine.js");
        return answer(io, await runBlenderJob(jobDir(ctx, args[0]), parseJson<BlenderJob>(await readAll(io.stdin), "the job"), {
          commit: gitHead(ctx.repo),
          log: io.stderrLine,
          ...(ctx.blender ? { run: ctx.blender } : {}),
          ...(ctx.blenderVersion ? { blenderVersion: ctx.blenderVersion } : {}),
          ...(ctx.blenderLockExec ? { lockExec: ctx.blenderLockExec } : {}),
        }));
      }
      case "fetch-blender": {
        const { sendBlenderOutput } = await import("./blender-engine.js");
        await sendBlenderOutput(jobDir(ctx, args[0]), args[1], io.stdout);
        return 0;
      }
      default:
        throw new RenderWorkerError("bad-request", `unknown command "${command ?? ""}"; commands: version, sync, diff, receive, render, draw, fetch, send-drawn, receive-drawn, blender-paths, blender, fetch-blender`);
    }
  } catch (e) {
    const error = e as { code?: unknown; message?: unknown; problems?: unknown };
    const code = typeof error.code === "string" ? error.code : "engine-failed";
    const message = typeof error.message === "string" ? error.message : String(e);
    io.stderrLine(`error ${code}: ${message}`);
    io.stdout.write(`${JSON.stringify({ error: { code, message, ...(Array.isArray(error.problems) ? { problems: error.problems } : {}) } })}\n`);
    return 1;
  }
}

function answer(io: EngineIO, value: unknown): number {
  io.stdout.write(`${JSON.stringify(value)}\n`);
  return 0;
}

function jobDir(ctx: EngineContext, key: string | undefined): string {
  const dir = path.join(ctx.cache, ...checkKey(key ?? "").split("/"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function readAll(input: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of input) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
  return Buffer.concat(chunks).toString("utf-8");
}

function parseJson<T>(text: string, what: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new RenderWorkerError("bad-request", `${what} is not JSON`);
  }
}

// ── files ──────────────────────────────────────────────────────────────────

type Index = Record<string, { size: number; mtimeMs: number; hash: string }>;

function readIndex(dir: string): Index {
  const file = path.join(dir, "index.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf-8")) as Index;
  } catch {
    return {};
  }
}

function writeIndex(dir: string, index: Index): void {
  const file = path.join(dir, "index.json");
  writeFileSync(`${file}.tmp`, JSON.stringify(index));
  renameSync(`${file}.tmp`, file);
}

async function diff(dir: string, stdin: EngineIO["stdin"], cacheRoot?: string): Promise<{ missing: string[] }> {
  const manifest = parseJson<ManifestEntry[]>(await readAll(stdin), "the manifest");
  if (!Array.isArray(manifest)) throw new RenderWorkerError("bad-request", "the manifest is not a list");
  const index = readIndex(dir);
  const missing: string[] = [];
  let changed = false;
  const lacking: { rel: string; file: string; entry: ManifestEntry }[] = [];
  for (const entry of manifest) {
    const rel = checkJobPath(entry.path);
    const file = path.join(dir, ...rel.split("/"));
    if (!existsSync(file)) {
      lacking.push({ rel, file, entry });
      continue;
    }
    const stat = statSync(file);
    const known = index[rel];
    if (stat.size !== entry.size) {
      lacking.push({ rel, file, entry });
    } else if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs && known.hash === entry.hash) {
      continue;
    } else {
      const hash = await sha256File(file);
      index[rel] = { size: stat.size, mtimeMs: stat.mtimeMs, hash };
      changed = true;
      if (hash !== entry.hash) lacking.push({ rel, file, entry });
    }
  }
  // A file this engine already holds by its content — under another path, or
  // another episode's (a theme's pictures, a picture renamed) — is copied
  // here rather than sent again.
  const held = lacking.length > 0 ? heldByContent(dir, index, cacheRoot) : null;
  for (const { rel, file, entry } of lacking) {
    const from = held?.get(entry.hash);
    if (!from || !(await adopt(from, file, entry))) {
      missing.push(rel);
      continue;
    }
    index[rel] = { size: entry.size, mtimeMs: statSync(file).mtimeMs, hash: entry.hash };
    changed = true;
  }
  if (changed) writeIndex(dir, index);
  return { missing };
}

/** A file indexed here or in another episode, by hash, still as its index recorded it. */
interface HeldFile { file: string; size: number; mtimeMs: number }

/** Every file this engine's indexes record, by hash: this episode's first, then the others'. */
function heldByContent(dir: string, index: Index, cacheRoot?: string): Map<string, HeldFile> {
  const held = new Map<string, HeldFile>();
  const add = (jobDir: string, records: Index) => {
    for (const [rel, record] of Object.entries(records)) {
      if (held.has(record.hash)) continue;
      try {
        held.set(record.hash, { file: path.join(jobDir, ...checkJobPath(rel).split("/")), size: record.size, mtimeMs: record.mtimeMs });
      } catch { /* not a path this engine writes */ }
    }
  };
  add(dir, index);
  if (!cacheRoot) return held;
  const dirs = (parent: string): string[] => {
    try {
      return readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(parent, e.name));
    } catch {
      return [];
    }
  };
  // <cache>/<channel>/<series>/<episode>
  for (const channel of dirs(cacheRoot)) {
    for (const series of dirs(channel)) {
      for (const episode of dirs(series)) if (path.resolve(episode) !== path.resolve(dir)) add(episode, readIndex(episode));
    }
  }
  return held;
}

/**
 * Copies `from` to `file` when it is still the file its index recorded and
 * the copy hashes to what the job asks for; whether it did. Another
 * episode's index is trusted to find a candidate, never for its bytes: the
 * copy is read here, which costs a local disk read instead of a transfer.
 */
async function adopt(from: HeldFile, file: string, entry: ManifestEntry): Promise<boolean> {
  const part = `${file}.part`;
  try {
    const stat = statSync(from.file);
    if (!stat.isFile() || stat.size !== from.size || stat.mtimeMs !== from.mtimeMs || stat.size !== entry.size) return false;
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(from.file, part);
    if (statSync(part).size !== entry.size || (await sha256File(part)) !== entry.hash) {
      rmSync(part, { force: true });
      return false;
    }
    renameSync(part, file);
    return true;
  } catch {
    rmSync(part, { force: true });
    return false;
  }
}

/** Files under `root`: the job's files/ (recorded in index.json), or a shared render's drawn/. */
async function receive(dir: string, stdin: EngineIO["stdin"], root = "files"): Promise<{ received: number; bytes: number }> {
  const indexed = root === "files";
  const index = indexed ? readIndex(dir) : {};
  let bytes = 0;
  let sink: { out: Writable; hash: ReturnType<typeof createHash>; part: string; file: string } | null = null;
  try {
    const received = await decodeBundle(stdin, {
      start(entry) {
        const file = path.join(dir, ...entry.path.split("/"));
        mkdirSync(path.dirname(file), { recursive: true });
        const part = `${file}.part`;
        sink = { out: createWriteStream(part), hash: createHash("sha256"), part, file };
      },
      async data(chunk) {
        sink!.hash.update(chunk);
        bytes += chunk.length;
        if (!sink!.out.write(chunk)) await new Promise((r) => sink!.out.once("drain", r));
      },
      async end(entry) {
        const s = sink!;
        sink = null;
        s.out.end();
        await finished(s.out);
        const hash = `sha256:${s.hash.digest("hex")}`;
        if (hash !== entry.hash) {
          rmSync(s.part, { force: true });
          throw new RenderWorkerError("hash-mismatch", `${entry.path} arrived as ${hash}, not ${entry.hash}`);
        }
        renameSync(s.part, s.file);
        index[entry.path] = { size: entry.size, mtimeMs: statSync(s.file).mtimeMs, hash };
      },
    }, root);
    return { received, bytes };
  } finally {
    const open = sink as { out: Writable; part: string } | null;
    if (open) {
      open.out.destroy();
      rmSync(open.part, { force: true });
    }
    if (indexed) writeIndex(dir, index);
  }
}

/** The drawn segments stdin lists, as a bundle, for the engine that assembles. */
async function sendDrawn(dir: string, io: EngineIO): Promise<void> {
  const indices = parseJson<number[]>(await readAll(io.stdin), "the segment list");
  if (!Array.isArray(indices) || !indices.every((i) => Number.isInteger(i) && i >= 0)) throw new RenderWorkerError("bad-request", "send-drawn takes a list of segment indices");
  const files = await Promise.all(indices.map(async (index) => {
    const rel = drawnPath(index);
    const file = path.join(dir, ...rel.split("/"));
    if (!existsSync(file)) throw new RenderWorkerError("missing-file", `segment ${index} has not been drawn here`);
    return { entry: { path: rel, size: statSync(file).size, hash: await sha256File(file) }, read: () => createReadStream(file) };
  }));
  await pipeline(encodeBundle(files), io.stdout, { end: false });
}

// ── render ─────────────────────────────────────────────────────────────────

async function lock(dir: string): Promise<() => void> {
  const file = path.join(dir, "render.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      return () => rmSync(file, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const pid = Number(readFileSync(file, "utf-8").trim());
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
        throw new RenderWorkerError("engine-busy", `this episode is already rendering on the engine (pid ${pid})`);
      }
      rmSync(file, { force: true }); // left by a render that died
    }
  }
  throw new RenderWorkerError("engine-busy", "could not take the episode's render lock");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function checkJob(job: RenderJob): RenderJob {
  if (job?.version !== PROTOCOL_VERSION) throw new RenderWorkerError("bad-request", `the job is protocol ${String(job?.version)}, this engine speaks ${PROTOCOL_VERSION}`);
  if (job.segmentFrames !== undefined && (!Number.isInteger(job.segmentFrames) || job.segmentFrames < 1)) {
    throw new RenderWorkerError("bad-request", `a segment is a whole number of frames, at least 1, not ${String(job.segmentFrames)}`);
  }
  return job;
}

/** What a render and a draw share: the job's files where they are here, the cache, the machine's share of it. */
function jobOptions(dir: string, job: RenderJob, ctx: EngineContext) {
  const local = (rel: string) => path.join(dir, ...checkJobPath(rel).split("/"));
  const { concurrency, browsers } = (ctx.concurrency ?? defaultConcurrency)();
  return {
    common: {
      timeline: job.timeline,
      assetRoot: local(job.assetRoot),
      sharedRoots: job.sharedRoots.map(local),
      kits: job.kits.map((k) => ({ ...k, file: local(k.file) })),
      cacheDir: path.join(dir, "cache"),
      concurrency,
      browsers,
      // The job's, never this engine's own: every machine cuts the video alike.
      ...(job.segmentFrames !== undefined ? { segmentFrames: job.segmentFrames } : {}),
    },
    engine: { concurrency, browsers, commit: gitHead(ctx.repo) },
  };
}

/** "progress 0.42" on stderr, at most every hundredth or every two seconds. */
function progressLines(io: EngineIO): (p: number) => void {
  let last = -1;
  let lastAt = 0;
  return (p) => {
    const now = Date.now();
    if (p >= 1 || p - last >= 0.01 || now - lastAt >= 2000) {
      last = p;
      lastAt = now;
      io.stderrLine(`progress ${p.toFixed(3)}`);
    }
  };
}

function drawAnswer(drawn: DrawSegmentsResult, engine: DrawAnswer["engine"] | undefined): DrawAnswer {
  return { segments: drawn.segments.map(({ index, hash, bytes }) => ({ index, hash, bytes })), totalSegments: drawn.totalSegments, rendered: drawn.cache.segmentsRendered, ...(engine ? { engine } : {}) };
}

async function render(dir: string, io: EngineIO, ctx: EngineContext): Promise<unknown> {
  const job = checkJob(parseJson<RenderJob>(await readAll(io.stdin), "the job"));
  const release = await lock(dir);
  try {
    const { common: base, engine } = jobOptions(dir, job, ctx);
    const common = { ...base, onProgress: progressLines(io) };
    if (job.drawOnly) {
      // Segments received from other engines stay: this engine may assemble next.
      const drawn = await (ctx.draw ?? composerDraw(ctx.repo))({
        ...common, segments: job.drawOnly.segments, dir: path.join(dir, "drawn"), audio: job.drawOnly.audio ?? false,
      });
      return drawAnswer(drawn, engine);
    }
    let drawn: Record<number, string> | undefined;
    if (job.drawn) {
      drawn = {};
      for (const [index, hash] of Object.entries(job.drawn)) {
        const file = path.join(dir, ...drawnPath(Number(index)).split("/"));
        if (!/^\d+$/.test(index) || !existsSync(file)) throw new RenderWorkerError("missing-file", `segment ${index} is not in drawn/`);
        const found = await sha256File(file);
        if (found !== hash) throw new RenderWorkerError("hash-mismatch", `drawn segment ${index} is ${found}, not ${hash}`);
        drawn[Number(index)] = file;
      }
    }
    const partial = path.join(dir, "out.partial.mp4");
    const out = path.join(dir, "out.mp4");
    rmSync(partial, { force: true });
    const result = await (ctx.render ?? composerRender(ctx.repo))({
      ...common,
      outputPath: partial,
      ...(job.loudness ? { loudness: job.loudness } : {}),
      ...(drawn ? { drawn } : {}),
    });
    renameSync(partial, out);
    return { ...result, path: "out.mp4", engine };
  } finally {
    release();
  }
}

/**
 * A shared render's share, chunk after chunk, with one preparation: the job
 * on stdin's first line, then one chunk {"segments":[…],"audio"?} per line,
 * each answered by a DrawAnswer line on stdout as soon as it is drawn. The
 * bundle and browsers stay open until stdin ends.
 */
async function drawSession(dir: string, io: EngineIO, ctx: EngineContext): Promise<void> {
  const input = lines(io.stdin)[Symbol.asyncIterator]();
  const first = await input.next();
  if (first.done) throw new RenderWorkerError("bad-request", "draw takes the job on its first line");
  const job = checkJob(parseJson<RenderJob>(first.value, "the job"));
  const release = await lock(dir);
  try {
    const { common, engine } = jobOptions(dir, job, ctx);
    const drawer = await (ctx.openDrawer ?? defaultDrawer(ctx))({ ...common, dir: path.join(dir, "drawn") });
    try {
      for (let next = await input.next(); !next.done; next = await input.next()) {
        const chunk = parseJson<{ segments?: unknown; audio?: unknown }>(next.value, "a chunk");
        if (!Array.isArray(chunk?.segments) || !chunk.segments.every((i) => Number.isInteger(i) && i >= 0)) {
          throw new RenderWorkerError("bad-request", "a chunk is {\"segments\":[index…],\"audio\"?:boolean}");
        }
        const drawn = await drawer.draw({ segments: chunk.segments as number[], audio: chunk.audio === true, onProgress: progressLines(io) });
        answer(io, drawAnswer(drawn, engine));
      }
    } finally {
      await drawer.close();
    }
  } finally {
    release();
  }
}

async function* lines(input: AsyncIterable<Buffer | string>): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf-8");
  let partial = "";
  for await (const chunk of input) {
    const parts = (partial + (typeof chunk === "string" ? chunk : decoder.write(chunk))).split("\n");
    partial = parts.pop() ?? "";
    for (const line of parts) if (line.trim()) yield line;
  }
  partial += decoder.end();
  if (partial.trim()) yield partial;
}

function defaultDrawer(ctx: EngineContext): (options: DrawerOptions) => Promise<SegmentDrawer> {
  const draw = ctx.draw;
  if (draw) {
    return async (options) => ({
      draw: (chunk) => draw({ ...options, segments: chunk.segments, audio: chunk.audio ?? false, ...(chunk.onProgress ? { onProgress: chunk.onProgress } : {}) }),
      cached: async () => [],
      close: async () => undefined,
    });
  }
  return async (options) => {
    process.chdir(path.join(ctx.repo, "packages", "remotion-composer"));
    const { openSegmentDrawer } = await import("@av/remotion-composer");
    return openSegmentDrawer(options);
  };
}

function defaultConcurrency(): { concurrency: number; browsers: number } {
  const concurrency = defaultRenderConcurrency();
  return { concurrency, browsers: renderBrowsers({ concurrency, env: process.env }) };
}

/** The composer's renderTimeline, run from its package folder (Remotion finds its browser from the working directory). */
function composerRender(repo: string): (options: RenderTimelineOptions) => Promise<RenderResult> {
  return async (options) => {
    process.chdir(path.join(repo, "packages", "remotion-composer"));
    const { renderTimeline } = await import("@av/remotion-composer");
    return renderTimeline(options);
  };
}

function composerDraw(repo: string): (options: DrawSegmentsOptions) => Promise<DrawSegmentsResult> {
  return async (options) => {
    process.chdir(path.join(repo, "packages", "remotion-composer"));
    const { drawSegments } = await import("@av/remotion-composer");
    return drawSegments(options);
  };
}

// ── version and sync ───────────────────────────────────────────────────────

function gitHead(repo: string): string | null {
  const run = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf-8" });
  return run.status === 0 ? run.stdout.trim() : null;
}

/** engine.env's KEY=VALUE pins. */
export function readPins(repo: string): Record<string, string> {
  const file = path.join(repo, "packages", "render-worker", "engine.env");
  const pins: Record<string, string> = {};
  if (!existsSync(file)) return pins;
  for (const line of readFileSync(file, "utf-8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) pins[m[1]!] = m[2]!.trim().replace(/^["']|["']$/g, "");
  }
  return pins;
}

/** Which installed binaries differ from engine.env's pins. */
export function pinMismatches(pins: Record<string, string>, found: { node: string; ffmpeg: string | null; bun: string | null }): string[] {
  const out: string[] = [];
  if (pins.NODE_VERSION && found.node !== `v${pins.NODE_VERSION}`) out.push(`node is ${found.node}, engine.env pins v${pins.NODE_VERSION}`);
  const ffmpeg = pins.FFMPEG_FILE ? /^ffmpeg-(.+?)-(?:linux|win)/.exec(pins.FFMPEG_FILE)?.[1] : undefined;
  if (ffmpeg && !(found.ffmpeg ?? "").includes(ffmpeg)) out.push(`ffmpeg is "${found.ffmpeg ?? "missing"}", engine.env pins ${ffmpeg}`);
  if (pins.BUN_VERSION && found.bun !== pins.BUN_VERSION) out.push(`bun is ${found.bun ?? "missing"}, engine.env pins ${pins.BUN_VERSION}`);
  return out;
}

function bunProgram(repo: string): string {
  const pinned = readPins(repo).BUN_VERSION;
  const file = pinned ? path.join(repo, ".engine", `bun-v${pinned}`, process.platform === "win32" ? "bun.exe" : "bun") : "";
  return file && existsSync(file) ? file : "bun";
}

function firstLine(program: string, args: string[], cwd?: string): string | null {
  const run = spawnSync(program, args, { encoding: "utf-8", ...(cwd ? { cwd } : {}) });
  return run.status === 0 ? (run.stdout.split("\n")[0] ?? "").trim() || null : null;
}

/** The FFmpeg held; one named by a relative path, which the engine refuses, is none. */
function ffmpegLine(ffmpegOf: () => string): string | null {
  try {
    return firstLine(ffmpegOf(), ["-version"]);
  } catch {
    return null;
  }
}

export async function engineVersion(repo: string): Promise<EngineVersion> {
  const composer = path.join(repo, "packages", "remotion-composer");
  let remotion: string | null = null;
  try {
    const require = createRequire(path.join(composer, "package.json"));
    remotion = (JSON.parse(readFileSync(require.resolve("@remotion/renderer/package.json"), "utf-8")) as { version: string }).version;
  } catch {
    remotion = null;
  }
  const syncedFile = path.join(repo, ".engine", "synced");
  // From the repository's file, as the pins are: this answers before the commit's dependencies are installed.
  const { ffmpegOf } = (await import(pathToFileURL(path.join(repo, "packages", "media-input", "src", "programs.mjs")).href)) as typeof import("@av/media-input/programs");
  const found = {
    node: process.version,
    ffmpeg: ffmpegLine(ffmpegOf),
    bun: firstLine(bunProgram(repo), ["--version"]),
  };
  return {
    commit: gitHead(repo),
    synced: existsSync(syncedFile) ? readFileSync(syncedFile, "utf-8").trim() || null : null,
    ...found,
    remotion,
    browser: existsSync(path.join(composer, "node_modules", ".remotion")),
    mismatches: pinMismatches(readPins(repo), found),
  };
}

/**
 * After `git checkout <sha>`: install when the dependencies changed (the
 * root's postinstall builds the dist/ packages), else rebuild the composer
 * when its sources changed. Children write to stderr; stdout stays the answer.
 */
export async function syncEngine(repo: string, sha: string, log: (line: string) => void): Promise<void> {
  const head = gitHead(repo);
  if (head !== sha) throw new RenderWorkerError("code-sync-failed", `the clone is at ${head ?? "no commit"}, not ${sha}`);
  const syncedFile = path.join(repo, ".engine", "synced");
  const previous = existsSync(syncedFile) ? readFileSync(syncedFile, "utf-8").trim() : "";
  let changed: string[] | null = null;
  if (previous) {
    const run = spawnSync("git", ["diff", "--name-only", previous, sha], { cwd: repo, encoding: "utf-8" });
    if (run.status === 0) changed = run.stdout.split("\n").filter(Boolean);
  }
  const composer = path.join(repo, "packages", "remotion-composer");
  // npm is npm.cmd on Windows, which spawns only through a shell.
  const run = (program: string, args: string[], cwd: string, shell = false) => {
    log(`$ ${path.basename(program)} ${args.join(" ")}`);
    const r = spawnSync(program, args, { cwd, stdio: ["ignore", 2, 2], shell });
    if (r.status !== 0) throw new RenderWorkerError("code-sync-failed", `${path.basename(program)} ${args.join(" ")} failed (${r.error?.message ?? `exit ${r.status}`})`);
  };
  const install = changed === null
    || !existsSync(path.join(repo, "node_modules"))
    || changed.some((f) => f === "bun.lock" || f === "package.json" || f.endsWith("/package.json"));
  if (install) run(bunProgram(repo), ["install", "--frozen-lockfile"], repo);
  else if (changed!.some((f) => f.startsWith("packages/remotion-composer/")) || !existsSync(path.join(composer, "dist", "index.js"))) {
    run("npm", ["run", "--silent", "build"], composer, process.platform === "win32");
  }
  mkdirSync(path.dirname(syncedFile), { recursive: true });
  writeFileSync(syncedFile, `${sha}\n`);
}
