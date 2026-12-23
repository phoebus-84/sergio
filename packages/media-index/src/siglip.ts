// ---------------------------------------------------------------------------
// SigLIP 2 on this machine's CPU, through ONNX Runtime
// ---------------------------------------------------------------------------
// The embedder the index is used with. It reads a folder `install.ts` filled
// (the weights, the tokenizer, model.json saying what they are) and nothing
// else but the runtime beside it: no provider, no key, no network. The picture and the text halves are
// loaded apart, each at its first use, and let go when they have been idle.
//
// ONNX Runtime loads and runs without giving the thread back, a second at a
// time, so each half works in a thread of its own (siglip-thread.ts): a
// server that embeds goes on answering.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Embedder, EmbedOptions } from "./embedder.js";
import { MediaIndexError, throwIfAborted } from "./errors.js";
import { openHalf, type Half, type OpenHalf } from "./siglip-half.js";
import { runtimeDir, runtimeInstalled, type Ort } from "./runtime.js";
import { openInThread } from "./siglip-thread.js";

export const MODEL_NAME = "siglip2-base-patch16-224";
export const MODEL_FILE = "model.json";

/** model.json: what the folder of an installed model says of itself. */
export interface InstalledModel {
  format: 1;
  name: string;
  /** Names the weights too: other weights, other vectors. */
  id: string;
  repository: string;
  revision: string;
  licence: string;
  dimension: number;
  /** The side of the square a picture is brought to, px. */
  side: number;
  /** How many tokens a text is padded or cut to. */
  tokens: number;
  files: Record<"vision" | "text" | "tokenizer", { name: string; path: string; bytes: number; sha256: string }>;
  installedAt: string;
}

/** Where models are installed: SERGIO_MODELS_DIR, else beside the archive's cache in the person's home. */
export function modelsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SERGIO_MODELS_DIR || join(homedir(), ".cache", "sergio", "models");
}

export const modelDir = (env: NodeJS.ProcessEnv = process.env): string => join(modelsDir(env), MODEL_NAME);

/** The model installed in `dir`, or null when there is none whole. */
export function installedModel(dir: string = modelDir()): InstalledModel | null {
  try {
    const model = JSON.parse(readFileSync(join(dir, MODEL_FILE), "utf-8")) as InstalledModel;
    if (model.format !== 1 || !(model.dimension > 0) || !(model.side > 0) || !(model.tokens > 1)) return null;
    for (const file of Object.values(model.files)) if (statSync(join(dir, file.name)).size !== file.bytes) return null;
    return model;
  } catch {
    return null;
  }
}

export interface SiglipOptions {
  dir?: string;
  /** The runtime, for a caller that has one: it is used in this thread. Default: the one installed beside the model, in threads of its own. */
  runtime?: () => Ort;
  ffmpegPath?: string;
  /** Pictures given to the model together. Default 4. */
  batch?: number;
  /** Let the weights go after this long without use. Default five minutes. */
  idleMs?: number;
  /** End a thread of the model that has not answered for this long. Default two minutes. */
  runMs?: number;
}

export interface SiglipEmbedder extends Embedder {
  /** Let the weights go now. The next use loads them again. */
  release(): Promise<void>;
}

/** One picture as the model takes it: a square of RGB, its proportions given up as in its training. */
function pixels(file: string, side: number, ffmpegPath: string, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((done, fail) => {
    execFile(ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-i", file, "-frames:v", "1",
      "-vf", `scale=${side}:${side}:flags=bilinear,format=rgb24`, "-f", "rawvideo", "pipe:1",
    ], { encoding: "buffer", maxBuffer: side * side * 3 * 4, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
      if (signal?.aborted) fail(new MediaIndexError("cancelled", "cancelled"));
      else if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") fail(new MediaIndexError("FFmpeg was not found: it reads the pictures", "runtime-missing"));
      else if (error || stdout.length !== side * side * 3) {
        fail(new MediaIndexError(`${file} is not a picture FFmpeg can read${stderr.length ? `: ${stderr.toString("utf-8").trim().split("\n").pop()}` : ""}`, "unreadable-picture"));
      } else done(stdout);
    });
  });
}

/** Something loaded at its first use, shared by those who ask meanwhile, and let go after a while of nobody using it. */
class Kept<T extends { readonly gone?: boolean }> {
  private loading: Promise<T> | undefined;
  private value: T | undefined;
  private users = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly load: () => Promise<T>, private readonly free: (value: T) => Promise<void>, private readonly idleMs: number) {}

  async use<R>(work: (value: T) => Promise<R>): Promise<R> {
    clearTimeout(this.timer);
    this.users++;
    try {
      // A thread that ended on its own is replaced.
      if (this.value?.gone) this.loading = this.value = undefined;
      this.loading ??= this.load();
      const loading = this.loading;
      const value = await loading.catch((error: unknown) => {
        // A load that failed is tried again by the next.
        if (this.loading === loading) this.loading = undefined;
        throw error;
      });
      this.value = value;
      return await work(value);
    } finally {
      this.users--;
      if (this.users === 0) this.timer = setTimeout(() => void this.release(), this.idleMs).unref();
    }
  }

  async release(): Promise<void> {
    if (this.users > 0) return;
    clearTimeout(this.timer);
    const loaded = this.loading;
    this.loading = this.value = undefined;
    if (loaded) await loaded.then(this.free, () => undefined);
  }
}

/**
 * The embedder of the model installed in `dir`. Refused as `model-missing`
 * when it is not: nothing is ever fetched from here.
 */
export function siglipEmbedder(options: SiglipOptions = {}): SiglipEmbedder {
  const dir = options.dir ?? modelDir();
  const model = installedModel(dir);
  if (!model) throw new MediaIndexError(`the picture and text model (${MODEL_NAME}) is not installed on this machine`, "model-missing");
  const beside = runtimeDir(dirname(dir));
  if (!options.runtime && !runtimeInstalled(beside)) throw new MediaIndexError("ONNX Runtime, which runs the picture and text model, is not installed on this machine", "model-missing");
  const batch = Math.max(1, options.batch ?? 4);
  const idleMs = options.idleMs ?? 5 * 60_000;
  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";

  // Where a runtime was handed over, here; else each half in a thread of its own.
  const half = (name: Half) => new Kept<OpenHalf>(
    () => (options.runtime ? openHalf(name, dir, model, options.runtime()) : openInThread(name, dir, model, beside, options.runMs ?? 2 * 60_000)), (open) => open.release(), idleMs);
  const vision = half("vision");
  const text = half("text");

  return {
    model: model.id,
    dimension: model.dimension,

    async pictures(files: readonly string[], { signal }: EmbedOptions = {}) {
      if (files.length === 0) return [];
      return vision.use(async (open) => {
        const out: Float32Array[] = [];
        for (let from = 0; from < files.length; from += batch) {
          throwIfAborted(signal);
          const some = await Promise.all(files.slice(from, from + batch).map((file) => pixels(file, model.side, ffmpegPath, signal)));
          throwIfAborted(signal);
          out.push(...await open.run(some));
        }
        return out;
      });
    },

    async text(texts: readonly string[], { signal }: EmbedOptions = {}) {
      if (texts.length === 0) return [];
      return text.use(async (open) => {
        throwIfAborted(signal);
        return open.run([...texts]);
      });
    },

    async release() {
      await Promise.all([vision.release(), text.release()]);
    },
  };
}
