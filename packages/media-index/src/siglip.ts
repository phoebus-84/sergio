// ---------------------------------------------------------------------------
// SigLIP 2 on this machine's CPU, through ONNX Runtime
// ---------------------------------------------------------------------------
// The embedder the index is used with. It reads a folder `install.ts` filled
// (the weights, the tokenizer, model.json saying what they are) and nothing
// else: no provider, no key, no network. The picture and the text halves are
// loaded apart, each at its first use, and let go when they have been idle.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { InferenceSession, Tensor as OrtTensor } from "onnxruntime-node";
import type { Embedder, EmbedOptions } from "./embedder.js";
import { MediaIndexError, throwIfAborted } from "./errors.js";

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
  licence: string | null;
  dimension: number;
  /** The side of the square a picture is brought to, px. */
  side: number;
  /** How many tokens a text is padded or cut to. */
  tokens: number;
  files: Record<"vision" | "text" | "tokenizer", { name: string; bytes: number; sha256: string }>;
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
  ffmpegPath?: string;
  /** Pictures given to the model together. Default 4. */
  batch?: number;
  /** Let the weights go after this long without use. Default five minutes. */
  idleMs?: number;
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

async function runtime(): Promise<typeof import("onnxruntime-node")> {
  try {
    const loaded = await import("onnxruntime-node");
    return (loaded as unknown as { default?: typeof loaded }).default ?? loaded;
  } catch (error) {
    throw new MediaIndexError(
      `ONNX Runtime does not load on this machine (${process.platform} ${process.arch}): ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`,
      "runtime-missing");
  }
}

/** Something loaded at its first use, shared by those who ask meanwhile, and let go after a while of nobody using it. */
class Kept<T> {
  private loading: Promise<T> | null = null;
  private users = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly load: () => Promise<T>, private readonly free: (value: T) => Promise<void>, private readonly idleMs: number) {}

  async use<R>(work: (value: T) => Promise<R>): Promise<R> {
    clearTimeout(this.timer);
    this.users++;
    try {
      this.loading ??= this.load();
      const loading = this.loading;
      const value = await loading.catch((error: unknown) => {
        // A load that failed is tried again by the next.
        if (this.loading === loading) this.loading = null;
        throw error;
      });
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
    this.loading = null;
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
  const batch = Math.max(1, options.batch ?? 4);
  const idleMs = options.idleMs ?? 5 * 60_000;
  const ffmpegPath = options.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";

  const session = async (half: "vision" | "text"): Promise<{ ort: typeof import("onnxruntime-node"); session: InferenceSession }> => {
    const ort = await runtime();
    return { ort, session: await ort.InferenceSession.create(join(dir, model.files[half].name), { executionProviders: ["cpu"], logSeverityLevel: 3 }) };
  };
  const free = async ({ session: open }: { session: InferenceSession }): Promise<void> => open.release();
  const vision = new Kept(() => session("vision"), free, idleMs);
  const text = new Kept(async () => {
    const { Tokenizer } = await import("@huggingface/tokenizers");
    const json = JSON.parse(await readFile(join(dir, model.files.tokenizer.name), "utf-8")) as object;
    return { ...(await session("text")), tokenizer: new Tokenizer(json, {}) };
  }, free, idleMs);

  /** The one vector per row of a run, split. */
  const rows = (results: Record<string, OrtTensor>, count: number): Float32Array[] => {
    const pooled = results.pooler_output ?? results.image_embeds ?? results.text_embeds;
    if (!pooled || pooled.data.length !== count * model.dimension) {
      throw new MediaIndexError(`the model's file does not answer one vector of ${model.dimension} numbers each (it answers ${Object.keys(results).join(", ")})`, "bad-input");
    }
    const data = pooled.data as Float32Array;
    return Array.from({ length: count }, (_, k) => data.slice(k * model.dimension, (k + 1) * model.dimension));
  };

  return {
    model: model.id,
    dimension: model.dimension,

    async pictures(files: readonly string[], { signal }: EmbedOptions = {}) {
      if (files.length === 0) return [];
      return vision.use(async ({ ort, session: open }) => {
        const out: Float32Array[] = [];
        const plane = model.side * model.side;
        for (let from = 0; from < files.length; from += batch) {
          throwIfAborted(signal);
          const some = files.slice(from, from + batch);
          const read = await Promise.all(some.map((file) => pixels(file, model.side, ffmpegPath, signal)));
          const input = new Float32Array(some.length * plane * 3);
          // From red, green, blue in turn to a plane of each, 0..255 to -1..1.
          read.forEach((rgb, k) => {
            for (let channel = 0; channel < 3; channel++) {
              const start = (k * 3 + channel) * plane;
              for (let i = 0; i < plane; i++) input[start + i] = rgb[i * 3 + channel]! / 127.5 - 1;
            }
          });
          throwIfAborted(signal);
          out.push(...rows(await open.run({ pixel_values: new ort.Tensor("float32", input, [some.length, 3, model.side, model.side]) }), some.length));
        }
        return out;
      });
    },

    async text(texts: readonly string[], { signal }: EmbedOptions = {}) {
      if (texts.length === 0) return [];
      return text.use(async ({ ort, session: open, tokenizer }) => {
        throwIfAborted(signal);
        const pad = tokenizer.token_to_id("<pad>") ?? 0;
        const end = tokenizer.token_to_id("<eos>") ?? 1;
        const input = new BigInt64Array(texts.length * model.tokens).fill(BigInt(pad));
        texts.forEach((words, k) => {
          // In lower case, closed by the end mark and padded to one length: as the model was trained.
          const { ids } = tokenizer.encode(words.toLowerCase().replace(/\s+/g, " ").trim(), { add_special_tokens: false });
          [...ids.slice(0, model.tokens - 1), end].forEach((id, i) => { input[k * model.tokens + i] = BigInt(id); });
        });
        const shape = [texts.length, model.tokens];
        const feeds: Record<string, OrtTensor> = { input_ids: new ort.Tensor("int64", input, shape) };
        // The model reads its padding too: it was trained with no mask.
        if (open.inputNames.includes("attention_mask")) feeds.attention_mask = new ort.Tensor("int64", new BigInt64Array(input.length).fill(1n), shape);
        return rows(await open.run(feeds), texts.length);
      });
    },

    async release() {
      await Promise.all([vision.release(), text.release()]);
    },
  };
}
