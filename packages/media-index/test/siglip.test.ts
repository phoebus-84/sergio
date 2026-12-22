// The real embedder and the real runtime on a model of a few hundred bytes,
// made for these tests: the picture half answers a picture's mean colour, the
// text half the sum of the colours its words name.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODEL_REPOSITORY, installModel } from "../src/install.js";
import { measureFinder } from "../src/measure.js";
import { installedModel, modelDir, siglipEmbedder } from "../src/siglip.js";
import { scratch } from "./fake.js";

const VISION = "CAk6vAEKMwoMcGl4ZWxfdmFsdWVzCgJ3MRICdDIiClJlZHVjZU1lYW4qDwoIa2VlcGRpbXMYAKABAgodCgJ0MhINcG9vbGVyX291dHB1dCIISWRlbnRpdHkSAWcqGggCEAdCAncxShACAAAAAAAAAAMAAAAAAAAAWicKDHBpeGVsX3ZhbHVlcxIXChUIARIRCgMSAWIKAggDCgIICAoCCAhiHgoNcG9vbGVyX291dHB1dBINCgsIARIHCgMSAWIKAEIECgAQFA==";
const TEXT = "CAk6nQIKGwoCdzEKCWlucHV0X2lkcxICdDIiBkdhdGhlcgooCgJ0MgoCdzMSAnQ0IglSZWR1Y2VTdW0qDwoIa2VlcGRpbXMYAKABAgodCgJ0NBINcG9vbGVyX291dHB1dCIISWRlbnRpdHkSAWcqYAgHCAMQAUICdzFKVAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgL8AAIC/AACAvwAAAEAAAADAAAAAwAAAAEAAAADAAAAAwAAAAMAAAABAAAAAwAAAAMAAAADAAAAAQCoSCAEQB0ICdzNKCAEAAAAAAAAAWhwKCWlucHV0X2lkcxIPCg0IBxIJCgMSAWIKAggEYh4KDXBvb2xlcl9vdXRwdXQSDQoLCAESBwoDEgFiCgBCBAoAEBQ=";

/** A tokenizer of the kind the model has: pairs merged from single letters, here into the four colours' names. */
function tokenizer(): string {
  const vocab: Record<string, number> = { "<pad>": 0, "<eos>": 1, "<unk>": 2, rosso: 3, red: 4, verde: 5, blu: 6 };
  const merges: string[] = [];
  for (const word of ["rosso", "red", "verde", "blu"]) {
    for (let length = 1; length <= word.length; length++) {
      const [start, letter] = [word.slice(0, length - 1), word[length - 1]!];
      for (const piece of [letter, word.slice(0, length)]) vocab[piece] ??= 100 + Object.keys(vocab).length;
      if (start && !merges.includes(`${start} ${letter}`)) merges.push(`${start} ${letter}`);
    }
  }
  return JSON.stringify({
    version: "1.0", added_tokens: [], normalizer: null, pre_tokenizer: null, post_processor: null, decoder: null,
    model: { type: "BPE", unk_token: "<unk>", fuse_unk: true, byte_fallback: false, vocab, merges },
  });
}

const FILES: Record<string, Buffer> = {
  "onnx/vision_model.onnx": Buffer.from(VISION, "base64"),
  "onnx/text_model_quantized.onnx": Buffer.from(TEXT, "base64"),
  "tokenizer.json": Buffer.from(tokenizer()),
};
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const COMMIT = "a".repeat(40);

/** The model's host, in memory. `sent` changes what it sends for a file, not what it says of it. */
function host(sent: Record<string, Buffer> = {}): typeof fetch & { asked: string[] } {
  const asked: string[] = [];
  const entry = (path: string) => ({ type: "file", path, size: FILES[path]!.length, lfs: { oid: sha256(FILES[path]!), size: FILES[path]!.length } });
  const answer = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    asked.push(path);
    if (path === `/api/models/${MODEL_REPOSITORY}/revision/main`) return Response.json({ sha: COMMIT, tags: ["onnx", "license:apache-2.0"] });
    if (path === `/api/models/${MODEL_REPOSITORY}/tree/${COMMIT}`) return Response.json([entry("tokenizer.json")]);
    if (path === `/api/models/${MODEL_REPOSITORY}/tree/${COMMIT}/onnx`) return Response.json(Object.keys(FILES).filter((name) => name.startsWith("onnx/")).map(entry));
    const file = path.split(`/resolve/${COMMIT}/`)[1];
    if (file && FILES[file]) return new Response(new Uint8Array(sent[file] ?? FILES[file]!));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return Object.assign(answer, { asked });
}

/** The tiny model where an installed one is: its vectors are of 3 numbers, its pictures 8 px, its texts 4 tokens. */
async function tinyModel(): Promise<string> {
  const dir = join(scratch(), "model");
  await installModel({ dir, fetch: host() });
  const file = join(dir, "model.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")) as object, dimension: 3, side: 8, tokens: 4 }));
  return dir;
}

function pictures(): string {
  const dir = scratch();
  for (const [name, colour, size] of [["red.jpg", "red", "64x36"], ["green.png", "lime", "20x90"], ["blue.png", "blue", "9x9"]] as const) {
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", `color=${colour}:s=${size}`, "-frames:v", "1", join(dir, name)]);
  }
  return dir;
}

describe("the model on this machine", () => {
  it("is missing until it is installed, and says so", () => {
    const dir = join(scratch(), "none");
    expect(installedModel(dir)).toBeNull();
    expect(() => siglipEmbedder({ dir })).toThrow(expect.objectContaining({ code: "model-missing" }));
    expect(modelDir({ SERGIO_MODELS_DIR: "/models" })).toBe(join("/models", "siglip2-base-patch16-224"));
  });

  it("reads pictures of any shape and words of two languages into one space", async () => {
    const embedder = siglipEmbedder({ dir: await tinyModel(), batch: 2 });
    const folder = pictures();
    const [red, green, blue] = await embedder.pictures(["red.jpg", "green.png", "blue.png"].map((name) => join(folder, name)));
    [[1, -1, -1], [-1, 1, -1], [-1, -1, 1]].forEach((colour, k) => {
      colour.forEach((value, channel) => expect([red, green, blue][k]![channel]).toBeCloseTo(value, 1));
    });
    const [rosso, same, long, unknown] = await embedder.text(["ROSSO", " red ", "verdeverdeverdeverdeverde", "xyz"]);
    expect([...rosso!]).toEqual([2, -2, -2]);
    expect([...same!]).toEqual([2, -2, -2]);
    // Cut to what the model takes, its end mark kept: three words of five.
    expect([...long!]).toEqual([-6, 6, -6]);
    expect([...unknown!]).toEqual([-1, -1, -1]);
    await embedder.release();
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    await embedder.release();
  });

  it("names a picture it cannot read, and stops when told", async () => {
    const embedder = siglipEmbedder({ dir: await tinyModel() });
    const folder = scratch();
    writeFileSync(join(folder, "note.jpg"), "not a picture");
    await expect(embedder.pictures([join(folder, "note.jpg")])).rejects.toMatchObject({ code: "unreadable-picture" });
    await expect(embedder.pictures([join(folder, "note.jpg")], { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "cancelled" });
    await embedder.release();
  });

  it("is measured on a folder and a list of descriptions", async () => {
    const embedder = siglipEmbedder({ dir: await tinyModel() });
    const folder = pictures();
    writeFileSync(join(folder, "broken.png"), "no");
    const measured = await measureFinder(embedder, folder, ["rosso", "blu"], { top: 2 });
    expect(measured).toMatchObject({ pictures: 3, unreadable: ["broken.png"] });
    expect(measured.queries.map(({ text, best }) => [text, best[0]!.file, best.length])).toEqual([["rosso", "red.jpg", 2], ["blu", "blue.png", 2]]);
    expect(measured.perPictureMs).toBeGreaterThan(0);
    await embedder.release();
  });
});

describe("installing it", () => {
  it("writes down what it is, and asks nothing again once it is there", async () => {
    const dir = join(scratch(), "model");
    const seen: number[] = [];
    const model = await installModel({ dir, fetch: host(), onProgress: (done, total) => { seen.push(done / total); } });
    expect(model).toMatchObject({ revision: COMMIT, licence: "apache-2.0", dimension: 768 });
    expect(model.id).toMatch(/^siglip2-base-patch16-224@[0-9a-f]{12}$/);
    expect(seen.at(-1)).toBe(1);
    expect(installedModel(dir)).toEqual(model);
    const silent = host();
    expect(await installModel({ dir, fetch: silent })).toEqual(model);
    expect(silent.asked).toEqual([]);
  });

  it("installs nothing when a file is not the one described", async () => {
    const parent = scratch();
    for (const wrong of [Buffer.from("short"), Buffer.alloc(FILES["tokenizer.json"]!.length, 1), Buffer.alloc(FILES["tokenizer.json"]!.length + 1)]) {
      await expect(installModel({ dir: join(parent, "model"), fetch: host({ "tokenizer.json": wrong }) })).rejects.toMatchObject({ code: "install-failed" });
      expect(readdirSync(parent)).toEqual([]);
    }
  });

  it("keeps the one installed when a new one fails, and is not whole with a file cut short", async () => {
    const dir = join(scratch(), "model");
    const model = await installModel({ dir, fetch: host() });
    await expect(installModel({ dir, again: true, fetch: host({ "tokenizer.json": Buffer.from("x") }) })).rejects.toThrow();
    expect(installedModel(dir)).toEqual(model);
    writeFileSync(join(dir, "tokenizer.json"), "x");
    expect(installedModel(dir)).toBeNull();
    expect(existsSync(dir)).toBe(true);
  });

  it("says the host could not be reached, and stops when told", async () => {
    const dir = join(scratch(), "model");
    const down = (async () => { throw new TypeError("fetch failed", { cause: new Error("connect refused") }); }) as unknown as typeof fetch;
    await expect(installModel({ dir, fetch: down })).rejects.toThrow("huggingface.co could not be reached: connect refused");
    await expect(installModel({ dir, fetch: host(), signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "cancelled" });
  });
});
