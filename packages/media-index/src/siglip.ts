// ---------------------------------------------------------------------------
// SigLIP 2 on this machine's CPU, through ONNX Runtime
// ---------------------------------------------------------------------------
// The embedder the index is used with. It reads a folder `install.ts` filled
// (the weights, the tokenizer, model.json saying what they are) and nothing
// else but the runtime beside it: no provider, no key, no network. The picture and the text halves are
// loaded apart, each at its first use, in a process of the model's own that is
// ended when it has been idle (siglip-process.ts).
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ffmpegOf } from "@av/media-input/programs";
import type { Embedder, EmbedOptions } from "./embedder.js";
import { MediaIndexError, throwIfAborted } from "./errors.js";
import { openHalf, type Half, type OpenHalf } from "./siglip-half.js";
import { runtimeDir, runtimeInstalled, type Ort } from "./runtime.js";
import { modelProcess, type ModelProcess } from "./siglip-process.js";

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
  /** The runtime, for a caller that has one: it is used in this process. Default: the one installed beside the model, in a process of its own. */
  runtime?: () => Ort;
  ffmpegPath?: string;
  /** The arguments that open a picture somebody named, for a caller that limits what FFmpeg may open. Default `-i` and the file. */
  input?: (file: string) => string[];
  /** Pictures given to the model together. Default 4. */
  batch?: number;
  /** End the model's process after this long without use. Default five minutes. */
  idleMs?: number;
  /** Kill the model's process when it has not answered for this long. Default two minutes. */
  runMs?: number;
}

export interface SiglipEmbedder extends Embedder {
  /** Let the weights go now, unless they are in use. The next use loads them again. */
  release(): Promise<void>;
  /** End the model's process now, telling who waits: for a program that stops. */
  close(): Promise<void>;
  /** The number of the model's process, while there is one. */
  readonly pid: number | null;
}

/** One picture as the model takes it: a square of RGB, its proportions given up as in its training. */
function pixels(file: string, side: number, ffmpegPath: string, input: string[], signal?: AbortSignal): Promise<Buffer> {
  return new Promise((done, fail) => {
    execFile(ffmpegPath, [
      "-hide_banner", "-loglevel", "error", "-nostdin", ...input, "-frames:v", "1",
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
  const ffmpegPath = ffmpegOf({ ffmpeg: options.ffmpegPath });

  const work = options.runtime ? inThisProcess(dir, model, options.runtime)
    : modelProcess({ dir, model, runtime: beside }, { idleMs: options.idleMs ?? 5 * 60_000, runMs: options.runMs ?? 2 * 60_000 });

  return {
    model: model.id,
    dimension: model.dimension,

    async pictures(files: readonly string[], { signal }: EmbedOptions = {}) {
      if (files.length === 0) return [];
      const out: Float32Array[] = [];
      for (let from = 0; from < files.length; from += batch) {
        throwIfAborted(signal);
        const some = await Promise.all(files.slice(from, from + batch).map((file) => pixels(file, model.side, ffmpegPath, options.input?.(file) ?? ["-i", file], signal)));
        throwIfAborted(signal);
        out.push(...await work.run("vision", some));
      }
      return out;
    },

    async text(texts: readonly string[], { signal }: EmbedOptions = {}) {
      if (texts.length === 0) return [];
      throwIfAborted(signal);
      return work.run("text", [...texts]);
    },

    get pid() { return work.pid; },
    release: () => work.release(),
    close: () => work.close(),
  };
}

/** With a runtime that was handed over: each half opened at its first use, until it is let go. */
function inThisProcess(dir: string, model: InstalledModel, runtime: () => Ort): ModelProcess {
  const open = new Map<Half, Promise<OpenHalf>>();
  const release = async (): Promise<void> => {
    const halves = [...open.values()];
    open.clear();
    for (const half of halves) await half.then((opened) => opened.release(), () => undefined);
  };
  return {
    pid: null,
    async run(half, given) {
      if (!open.has(half)) open.set(half, openHalf(half, dir, model, runtime));
      return (await open.get(half)!).run(given);
    },
    release,
    close: release,
  };
}
