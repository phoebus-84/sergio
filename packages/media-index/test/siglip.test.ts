// The real embedder on a model of a few hundred bytes, made for these tests:
// the picture half answers a picture's mean colour, the text half the sum of
// the colours its words name. The runtime is a stand-in that answers as that
// model does; with SERGIO_ONNXRUNTIME naming an installed one (what `sergio
// meaning install` leaves in the models' folder), the same tests run on it too.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODEL_REPOSITORY, installModel, modelPins, type ModelPins } from "../src/install.js";
import { measureFinder } from "../src/measure.js";
import { loadRuntime, type Ort } from "../src/runtime.js";
import { installedModel, modelDir, siglipEmbedder } from "../src/siglip.js";
import { scratch } from "./fake.js";

const VISION = "CAk6vAEKMwoMcGl4ZWxfdmFsdWVzCgJ3MRICdDIiClJlZHVjZU1lYW4qDwoIa2VlcGRpbXMYAKABAgodCgJ0MhINcG9vbGVyX291dHB1dCIISWRlbnRpdHkSAWcqGggCEAdCAncxShACAAAAAAAAAAMAAAAAAAAAWicKDHBpeGVsX3ZhbHVlcxIXChUIARIRCgMSAWIKAggDCgIICAoCCAhiHgoNcG9vbGVyX291dHB1dBINCgsIARIHCgMSAWIKAEIECgAQFA==";
const TEXT = "CAk6nQIKGwoCdzEKCWlucHV0X2lkcxICdDIiBkdhdGhlcgooCgJ0MgoCdzMSAnQ0IglSZWR1Y2VTdW0qDwoIa2VlcGRpbXMYAKABAgodCgJ0NBINcG9vbGVyX291dHB1dCIISWRlbnRpdHkSAWcqYAgHCAMQAUICdzFKVAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgL8AAIC/AACAvwAAAEAAAADAAAAAwAAAAEAAAADAAAAAwAAAAMAAAABAAAAAwAAAAMAAAADAAAAAQCoSCAEQB0ICdzNKCAEAAAAAAAAAWhwKCWlucHV0X2lkcxIPCg0IBxIJCgMSAWIKAggEYh4KDXBvb2xlcl9vdXRwdXQSDQoLCAESBwoDEgFiCgBCBAoAEBQ=";

/** What the two graphs above compute. */
const standIn = (): Ort => ({
  Tensor: class { constructor(readonly type: string, readonly data: Float32Array | BigInt64Array, readonly dims: readonly number[]) {} },
  InferenceSession: {
    create: async (file) => {
      const vision = file.endsWith("vision_model.onnx");
      return {
        inputNames: [vision ? "pixel_values" : "input_ids"],
        release: async () => undefined,
        run: async (feeds) => {
          const { data, dims } = Object.values(feeds)[0] as { data: Float32Array | BigInt64Array; dims: number[] };
          const words = [[0, 0, 0], [0, 0, 0], [-1, -1, -1], [2, -2, -2], [2, -2, -2], [-2, 2, -2], [-2, -2, 2]];
          const out = new Float32Array(dims[0]! * 3);
          const each = data.length / dims[0]!;
          for (let k = 0; k < data.length; k++) {
            const row = Math.floor(k / each) * 3;
            if (vision) out[row + Math.floor((k % each) / (each / 3))]! += Number(data[k]) / (each / 3);
            else words[Number(data[k])]!.forEach((n, i) => { out[row + i]! += n; });
          }
          return { pooler_output: { data: out } };
        },
      };
    },
  },
});
const installed = process.env.SERGIO_ONNXRUNTIME;
const RUNTIMES: [string, () => Ort][] = [["a stand-in", standIn], ...(installed ? [["ONNX Runtime", () => loadRuntime(installed)] as [string, () => Ort]] : [])];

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
function host(sent: Record<string, Buffer> = {}, tags = ["onnx", "license:apache-2.0"]): typeof fetch & { asked: string[] } {
  const asked: string[] = [];
  const entry = (path: string) => ({ type: "file", path, size: FILES[path]!.length, lfs: { oid: sha256(FILES[path]!), size: FILES[path]!.length } });
  const answer = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    asked.push(path);
    if ([`main`, COMMIT].some((name) => path === `/api/models/${MODEL_REPOSITORY}/revision/${name}`)) return Response.json({ sha: COMMIT, tags });
    if (path === `/api/models/${MODEL_REPOSITORY}/tree/${COMMIT}`) return Response.json([entry("tokenizer.json")]);
    if (path === `/api/models/${MODEL_REPOSITORY}/tree/${COMMIT}/onnx`) return Response.json(Object.keys(FILES).filter((name) => name.startsWith("onnx/")).map(entry));
    const file = path.split(`/resolve/${COMMIT}/`)[1];
    if (file && FILES[file]) return new Response(new Uint8Array(sent[file] ?? FILES[file]!));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return Object.assign(answer, { asked });
}

const NONE = { revision: null, files: {} };

/** The tiny model where an installed one is: its vectors are of 3 numbers, its pictures 8 px, its texts 4 tokens. */
async function tinyModel(): Promise<string> {
  const dir = join(scratch(), "model");
  await installModel({ dir, pins: NONE, fetch: host() });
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

it("the repository's pins are a whole choice, or none", () => {
  const { revision, files } = modelPins();
  if (revision === null) expect(files).toEqual({});
  else {
    expect(revision).toMatch(/^[0-9a-f]{40}$/);
    for (const { sha256: hash } of Object.values(files)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(Object.keys(FILES)));
  }
});

describe.each(RUNTIMES)("the model on this machine, on %s", (_, runtime) => {
  it("is missing until it and its runtime are installed, and says so", async () => {
    const dir = join(scratch(), "none");
    expect(installedModel(dir)).toBeNull();
    expect(() => siglipEmbedder({ dir })).toThrow(expect.objectContaining({ code: "model-missing" }));
    const alone = await tinyModel();
    expect(() => siglipEmbedder({ dir: alone })).toThrow(expect.objectContaining({ code: "model-missing", message: expect.stringContaining("ONNX Runtime") }));
    expect(modelDir({ SERGIO_MODELS_DIR: "/models" })).toBe(join("/models", "siglip2-base-patch16-224"));
  });

  it("reads pictures of any shape and words of two languages into one space", async () => {
    const embedder = siglipEmbedder({ runtime, dir: await tinyModel(), batch: 2 });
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
    const embedder = siglipEmbedder({ runtime, dir: await tinyModel() });
    const folder = scratch();
    writeFileSync(join(folder, "note.jpg"), "not a picture");
    await expect(embedder.pictures([join(folder, "note.jpg")])).rejects.toMatchObject({ code: "unreadable-picture" });
    await expect(embedder.pictures([join(folder, "note.jpg")], { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "cancelled" });
    await embedder.release();
  });

  it("is measured on a folder and a list of descriptions", async () => {
    const embedder = siglipEmbedder({ runtime, dir: await tinyModel() });
    const folder = pictures();
    writeFileSync(join(folder, "broken.png"), "no");
    const measured = await measureFinder(embedder, folder, ["rosso", "blu"], { top: 2 });
    expect(measured).toMatchObject({ pictures: 3, unreadable: ["broken.png"] });
    expect(measured.queries.map(({ text, best }) => [text, best[0]!.file, best.length])).toEqual([["rosso", "red.jpg", 2], ["blu", "blue.png", 2]]);
    expect(measured.perPictureMs).toBeGreaterThan(0);
    await embedder.release();
  });
});

describe("in threads of its own", () => {
  // As it is installed and run: the built package, and beside the model a runtime that is a module on disk.
  // It loads and runs as ONNX Runtime does, without giving its thread back.
  const RUNTIME = `
    const hold = (ms) => { const until = Date.now() + ms; while (Date.now() < until); };
    exports.Tensor = class { constructor(type, data, dims) { Object.assign(this, { data, dims }); } };
    exports.InferenceSession = { create: async (file) => { hold(150); return {
      inputNames: ["input_ids"], release: async () => {},
      run: async (feeds) => { hold(150); const { data, dims } = Object.values(feeds)[0];
        if (Number(data[0]) === 6) process.exit(3);
        if (Number(data[0]) === 5) throw new Error("it broke");
        if (Number(data[0]) === 2) hold(4000);
        return { pooler_output: { data: Float32Array.from({ length: dims[0] * 3 }, (_, k) => Number(data[Math.floor(k / 3) * dims[1]]) + 1) } }; },
    }; } };`;
  const threaded = async (options: { runMs?: number } = {}) => {
    const dir = await tinyModel();
    const { runtimeDir, siglipEmbedder: built } = await import("../dist/index.js");
    const beside = runtimeDir(join(dir, ".."));
    mkdirSync(join(beside, "node_modules", "onnxruntime-node"), { recursive: true });
    const file = join(beside, "node_modules", "onnxruntime-node", "index.js");
    /** The runtime with this code, whole: as it was installed. */
    const put = (code: string): void => {
      writeFileSync(file, code);
      writeFileSync(join(beside, "runtime.json"), JSON.stringify({ files: { "node_modules/onnxruntime-node/index.js": sha256(Buffer.from(code)) } }));
    };
    put(RUNTIME);
    return { dir, file, put, embedder: built({ dir, ...options }) };
  };

  it("leaves the caller's thread free while it loads and works", async () => {
    const { embedder } = await threaded();
    let last = performance.now(), longest = 0;
    const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 5);
    const [texts, more] = await Promise.all([embedder.text(["rosso", "red"]), embedder.text(["verd"])]);
    clearInterval(beat);
    expect(texts.map((vector) => [...vector])).toEqual([[4, 4, 4], [5, 5, 5]]);
    expect(more).toHaveLength(1);
    // Some 450 ms of work, of which this thread was held for none.
    expect(longest).toBeLessThan(140);
    await embedder.release();
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    await embedder.release();
  });

  it("passes a failure on, and is opened again after it dies", async () => {
    const { embedder } = await threaded();
    await expect(embedder.text(["verde"])).rejects.toThrow("it broke");
    await expect(embedder.text(["blu"])).rejects.toMatchObject({ code: "runtime-failed", message: expect.stringContaining("stopped") });
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    await embedder.release();
  });

  it("tells a runtime that is damaged from one that is whole and does not load", async () => {
    const { file, put, embedder } = await threaded();
    writeFileSync(file, "throw new Error('cut short')");
    await expect(embedder.text(["rosso"])).rejects.toMatchObject({ code: "runtime-missing", message: expect.stringContaining("cut short") });
    put("throw new Error('no such library')");
    await expect(embedder.text(["rosso"])).rejects.toMatchObject({ code: "runtime-failed", message: expect.stringContaining("no such library") });
    put(RUNTIME);
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    await embedder.release();
  });

  it("ends a thread that hangs, says so to all who wait, and opens another", async () => {
    const { embedder } = await threaded({ runMs: 700 });
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    const start = performance.now();
    const waiting = await Promise.allSettled([embedder.text(["xyz"]), embedder.text(["rosso"])]);
    expect(performance.now() - start).toBeLessThan(2500);
    for (const one of waiting) expect(one).toMatchObject({ status: "rejected", reason: { code: "runtime-failed", message: expect.stringContaining("did not answer within 0.7 s") } });
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    await embedder.release();
  });

  it("does not keep a process that has nothing more to do", async () => {
    const { dir } = await threaded();
    const start = performance.now();
    const out = execFileSync(process.execPath, ["--input-type=module", "-e",
      `import { siglipEmbedder } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)}; console.log((await siglipEmbedder({ dir: ${JSON.stringify(dir)} }).text(["rosso"])).length);`], { encoding: "utf-8", timeout: 20_000 });
    expect(out.trim()).toBe("1");
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});

/**
 * What a stand-in in JavaScript cannot show: a native module that is loaded,
 * let go with its thread, and loaded again. On the real runtime only, with
 * the tiny weights of this file.
 */
describe.skipIf(!installed)(`on the real runtime, in threads${installed ? "" : " (skipped: SERGIO_ONNXRUNTIME names no installed runtime)"}`, () => {
  // Each in a process of its own: a module held by another test would hide what is tested.
  const alone = async (code: string): Promise<string[]> => {
    const dir = await tinyModel();
    const { runtimeDir } = await import("../dist/index.js");
    symlinkSync(installed!, runtimeDir(join(dir, "..")));
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { siglipEmbedder } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
      const open = (options) => siglipEmbedder({ dir: ${JSON.stringify(dir)}, ...options });
      const find = (embedder, texts = ["rosso"]) => embedder.text(texts).then((v) => console.log(v.length === 1 ? [...v[0]].join() : v.length), (e) => console.log(e.code + ": " + e.message));
      const later = (ms) => new Promise((on) => setTimeout(on, ms));
      ${code}`], { encoding: "utf-8", timeout: 60_000 });
    return out.trim().split("\n");
  };

  it("finds again after its thread ended for being idle, as often as that happens", async () => {
    expect(await alone(`const e = open({ idleMs: 30 }); for (let k = 0; k < 4; k++) { await find(e); await later(300); }`)).toEqual(Array(4).fill("2,-2,-2"));
  });

  it("finds again after its thread was killed in the middle of a run", async () => {
    const [killed, ...after] = await alone(`const e = open({ runMs: 400 });
      await find(e, Array(400_000).fill("verdeverdeverde")); await find(e); await e.release(); await find(e); await e.release();`);
    expect(killed).toMatch(/^runtime-failed: .*did not answer within 0\.4 s/);
    expect(after).toEqual(["2,-2,-2", "2,-2,-2"]);
  });
});

describe("installing it", () => {
  it("writes down what it is, and asks nothing again once it is there", async () => {
    const dir = join(scratch(), "model");
    const seen: number[] = [];
    const model = await installModel({ dir, pins: NONE, fetch: host(), onProgress: (done, total) => { seen.push(done / total); } });
    expect(model).toMatchObject({ revision: COMMIT, licence: "apache-2.0", dimension: 768 });
    expect(model.id).toMatch(/^siglip2-base-patch16-224@[0-9a-f]{12}$/);
    expect(seen.at(-1)).toBe(1);
    expect(installedModel(dir)).toEqual(model);
    const silent = host();
    expect(await installModel({ dir, pins: NONE, fetch: silent })).toEqual(model);
    expect(silent.asked).toEqual([]);
  });

  it("installs nothing when a file is not the one described", async () => {
    const parent = scratch();
    for (const wrong of [Buffer.from("short"), Buffer.alloc(FILES["tokenizer.json"]!.length, 1), Buffer.alloc(FILES["tokenizer.json"]!.length + 1)]) {
      await expect(installModel({ pins: NONE, dir: join(parent, "model"), fetch: host({ "tokenizer.json": wrong }) })).rejects.toMatchObject({ code: "install-failed" });
      expect(readdirSync(parent)).toEqual([]);
    }
  });

  it("keeps the one installed when a new one fails, and is not whole with a file cut short", async () => {
    const dir = join(scratch(), "model");
    const model = await installModel({ dir, pins: NONE, fetch: host() });
    await expect(installModel({ dir, pins: NONE, again: true, fetch: host({ "tokenizer.json": Buffer.from("x") }) })).rejects.toThrow();
    expect(installedModel(dir)).toEqual(model);
    writeFileSync(join(dir, "tokenizer.json"), "x");
    expect(installedModel(dir)).toBeNull();
    expect(existsSync(dir)).toBe(true);
  });

  it("says the host could not be reached, and stops when told", async () => {
    const dir = join(scratch(), "model");
    const down = (async () => { throw new TypeError("fetch failed", { cause: new Error("connect refused") }); }) as unknown as typeof fetch;
    await expect(installModel({ dir, pins: NONE, fetch: down })).rejects.toThrow("huggingface.co could not be reached: connect refused");
    await expect(installModel({ dir, pins: NONE, fetch: host(), signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "cancelled" });
  });

  it("refuses a model whose licence is not the one it was chosen for, or is not said", async () => {
    const parent = scratch();
    for (const [tags, says] of [[["license:cc-by-nc-4.0"], "cc-by-nc-4.0"], [["onnx"], "nothing"]] as const) {
      const other = host({}, [...tags]);
      await expect(installModel({ dir: join(parent, "model"), pins: NONE, fetch: other })).rejects.toMatchObject({
        code: "install-failed", message: expect.stringMatching(new RegExp(`licence is ${says}, .*apache-2\\.0: nothing was installed`)),
      });
      expect(other.asked).toHaveLength(1);
      expect(readdirSync(parent)).toEqual([]);
    }
  });

  it("holds the host to the repository's revision and hashes once there are some", async () => {
    const parent = scratch();
    const dir = join(parent, "model");
    const files = Object.fromEntries(Object.entries(FILES).map(([path, bytes]) => [path, { sha256: sha256(bytes) }]));
    const refused = async (pins: ModelPins, says: string, more: object = {}) => {
      const asked = host();
      await expect(installModel({ dir, pins, fetch: asked, ...more })).rejects.toMatchObject({ code: "install-failed", message: expect.stringContaining(says) });
      expect(asked.asked.some((path) => path.includes("/resolve/"))).toBe(false);
      expect(readdirSync(parent)).toEqual([]);
    };
    await refused({ revision: COMMIT, files: { ...files, "tokenizer.json": { sha256: "0".repeat(64) } } }, "tokenizer.json is not the file the repository names");
    await refused({ revision: COMMIT, files: { "tokenizer.json": files["tokenizer.json"]! } }, "names no hash for onnx/vision_model.onnx");
    await refused({ revision: "b".repeat(40), files }, "names revision bbbb", { revision: "main" });
    // The revision asked is the one pinned, not whatever the host's main is.
    const asked = host();
    await expect(installModel({ dir, pins: { revision: "b".repeat(40), files }, fetch: asked })).rejects.toThrow("404");
    expect(asked.asked[0]).toContain(`/revision/${"b".repeat(40)}`);
    expect(await installModel({ dir, pins: { revision: COMMIT, files }, revision: "main", fetch: host() })).toMatchObject({ revision: COMMIT, files: { text: { path: "onnx/text_model_quantized.onnx" } } });
  });
});
