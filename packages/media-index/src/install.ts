// ---------------------------------------------------------------------------
// Bringing the model's files to this machine, when a person asks for it
// ---------------------------------------------------------------------------
// Never called by an embedder or an index. It asks the host which revision it
// serves and the size and SHA-256 of each file, downloads them into a folder
// of its own, checks each against what was said, and puts the folder in its
// place in one rename: a model is installed whole or not at all.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MediaIndexError, throwIfAborted } from "./errors.js";
import { MODEL_FILE, MODEL_NAME, installedModel, modelDir, type InstalledModel } from "./siglip.js";

const HOST = "https://huggingface.co";
/** Google's SigLIP 2, ViT-B/16 at 224 px, exported to ONNX. */
export const MODEL_REPOSITORY = "onnx-community/siglip2-base-patch16-224-ONNX";
const DIMENSION = 768;
const SIDE = 224;
const TOKENS = 64;

const FILES = {
  // The picture half whole: every picture of an index goes through it once. The text half in 8 bits: a quarter of 1.1 GB.
  whole: { vision: "onnx/vision_model.onnx", text: "onnx/text_model_quantized.onnx", tokenizer: "tokenizer.json" },
  small: { vision: "onnx/vision_model_quantized.onnx", text: "onnx/text_model_quantized.onnx", tokenizer: "tokenizer.json" },
} as const;
type Part = keyof (typeof FILES)["whole"];

export interface InstallOptions {
  dir?: string;
  /** A branch, a tag or a commit of the repository. Default main; the commit it was is written down. */
  revision?: string;
  /** `small`: the picture half in 8 bits too, about a quarter of its size, less exact. Default whole. */
  size?: keyof typeof FILES;
  /** Put it in place of one already installed. */
  again?: boolean;
  signal?: AbortSignal;
  /** Bytes of all files together. */
  onProgress?: (done: number, total: number, file: string) => void;
  fetch?: typeof fetch;
}

const failed = (message: string): MediaIndexError => new MediaIndexError(message, "install-failed");

export async function installModel(options: InstallOptions = {}): Promise<InstalledModel> {
  const dir = options.dir ?? modelDir();
  const known = installedModel(dir);
  if (known && !options.again) return known;
  const get = async (url: string): Promise<Response> => {
    throwIfAborted(options.signal);
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, options.signal ? { signal: options.signal } : {});
    } catch (error) {
      throwIfAborted(options.signal);
      const cause = (error as { cause?: { message?: string } }).cause?.message;
      throw failed(`${new URL(url).host} could not be reached: ${cause ?? (error as Error).message}`);
    }
    if (!response.ok) throw failed(`${new URL(url).host} answered ${response.status} for ${new URL(url).pathname}`);
    return response;
  };
  const repository = `${HOST}/api/models/${MODEL_REPOSITORY}`;
  const about = await (await get(`${repository}/revision/${encodeURIComponent(options.revision ?? "main")}`)).json() as { sha?: string; tags?: string[] };
  const revision = about.sha;
  if (!revision || !/^[0-9a-f]{40}$/.test(revision)) throw failed("the host did not say which revision it serves");
  const listed = (await Promise.all(["", "/onnx"].map(async (folder) =>
    await (await get(`${repository}/tree/${revision}${folder}`)).json() as { path: string; size: number; lfs?: { oid?: string; size?: number } }[]))).flat();

  const wanted = Object.entries(FILES[options.size ?? "whole"]).map(([part, path]) => {
    const entry = listed.find((candidate) => candidate.path === path);
    if (!entry) throw failed(`${MODEL_REPOSITORY} has no ${path} at ${revision}`);
    const sha256 = entry.lfs?.oid;
    if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) throw failed(`the host gives no SHA-256 for ${path}: it could not be checked`);
    return { part: part as Part, path, name: basename(path), bytes: entry.lfs?.size ?? entry.size, sha256 };
  });

  mkdirSync(dirname(dir), { recursive: true });
  const partial = mkdtempSync(`${dir}.part-`);
  try {
    const total = wanted.reduce((sum, file) => sum + file.bytes, 0);
    let done = 0;
    for (const file of wanted) {
      const response = await get(`${HOST}/${MODEL_REPOSITORY}/resolve/${revision}/${file.path}`);
      if (!response.body) throw failed(`the host sent nothing for ${file.path}`);
      const hash = createHash("sha256");
      let bytes = 0;
      const checked = new Transform({
        transform(chunk: Buffer, _encoding, next) {
          bytes += chunk.length;
          done += chunk.length;
          hash.update(chunk);
          options.onProgress?.(done, total, file.name);
          next(bytes > file.bytes ? failed(`${file.path} is longer than the host said`) : null, chunk);
        },
      });
      try {
        await pipeline(Readable.fromWeb(response.body as never), checked, createWriteStream(join(partial, file.name)), ...(options.signal ? [{ signal: options.signal }] : []));
      } catch (error) {
        throwIfAborted(options.signal);
        throw error instanceof MediaIndexError ? error : failed(`${file.path} did not arrive whole: ${(error as Error).message}`);
      }
      if (bytes !== file.bytes || hash.digest("hex") !== file.sha256) throw failed(`${file.path} is not the file the host described: nothing was installed`);
    }
    const weights = createHash("sha256").update(wanted.map((file) => file.sha256).join("\n")).digest("hex");
    const model: InstalledModel = {
      format: 1, name: MODEL_NAME, id: `${MODEL_NAME}@${weights.slice(0, 12)}`, repository: MODEL_REPOSITORY, revision,
      licence: about.tags?.find((tag) => tag.startsWith("license:"))?.slice("license:".length) ?? null,
      dimension: DIMENSION, side: SIDE, tokens: TOKENS,
      files: Object.fromEntries(wanted.map(({ part, name, bytes, sha256 }) => [part, { name, bytes, sha256 }])) as InstalledModel["files"],
      installedAt: new Date().toISOString(),
    };
    writeFileSync(join(partial, MODEL_FILE), `${JSON.stringify(model, null, 2)}\n`);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    renameSync(partial, dir);
    return model;
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
}
