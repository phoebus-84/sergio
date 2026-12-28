// The real embedder on a model of a few hundred bytes, made for these tests:
// the picture half answers a picture's mean colour, the text half the sum of
// the colours its words name. The runtime is a stand-in that answers as that
// model does; with SERGIO_ONNXRUNTIME naming an installed one (what `sergio
// meaning install` leaves in the models' folder), the same tests run on it too.
import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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
    // An empty name names no FFmpeg (issue 410): the one on the PATH is started.
    for (const name of ["FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG"]) vi.stubEnv(name, "");
    onTestFinished(() => { vi.unstubAllEnvs(); });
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

/** The text half again, its run taking some seconds of native work when a text says "blu": a loop of products of matrices. */
const SLOW_RUN = "CAk6zwYKGQoBdwoJaW5wdXRfaWRzEgFlIgZHYXRoZXIKJgoBZQoCYXgSAXMiCVJlZHVjZVN1bSoPCghrZWVwZGltcxgAoAECCjUKCWlucHV0X2lkcxICYW0iBkFyZ01heCoLCgRheGlzGAGgAQIqDwoIa2VlcGRpbXMYAKABAgorCglpbnB1dF9pZHMSAm14IglSZWR1Y2VNYXgqDwoIa2VlcGRpbXMYAKABAgoUCgJteAoDc2l4EgJlcSIFRXF1YWwKGgoCZXESA2VxaSIEQ2FzdCoJCgJ0bxgHoAECChUKA2VxaQoGcm91bmRzEgFuIgNNdWwKNwoFc2hhcGUSAm0wIg9Db25zdGFudE9mU2hhcGUqGQoFdmFsdWUqDQgBEAEiBG8SgzpCAXagAQQKrAEKAW4KAAoCbTASAm1tIgRMb29wKpYBCgRib2R5MooBChEKAWMSAmMyIghJZGVudGl0eQoSCgFtCgJtMBIBcCIGTWF0TXVsChMKAXAKBXNtYWxsEgJtMiIDTXVsEgFiWgsKAWkSBgoECAcSAFoLCgFjEgYKBAgJEgBaDwoBbRIKCggIARIECgAKAGIMCgJjMhIGCgQICRIAYhAKAm0yEgoKCAgBEgQKAAoAoAEFCiMKAm1tEgF6IglSZWR1Y2VTdW0qDwoIa2VlcGRpbXMYAKABAgoSCgF6CgR6ZXJvEgJ6MCIDTXVsChsKAXMKAnowEg1wb29sZXJfb3V0cHV0IgNBZGQSAWcqXwgHCAMQAUIBd0pUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAvwAAgL8AAIC/AAAAQAAAAMAAAADAAAAAQAAAAMAAAADAAAAAwAAAAEAAAADAAAAAwAAAAMAAAABAKhIIARAHQgJheEoIAQAAAAAAAAAqERAHQgNzaXhKCAYAAAAAAAAAKhQQB0IGcm91bmRzSgiQAQAAAAAAACodCAIQB0IFc2hhcGVKELAEAAAAAAAAsAQAAAAAAAAqDxABQgVzbWFsbEoEzcxMPyoOEAFCBHplcm9KBAAAAABaHAoJaW5wdXRfaWRzEg8KDQgHEgkKAxIBYgoCCARiIAoNcG9vbGVyX291dHB1dBIPCg0IARIJCgMSAWIKAggDQgQKABAU";
/** And its opening some seconds, whatever is asked: products of matrices that the runtime works out as it loads. */
const SLOW_OPEN = "CAk65wcKGQoBdwoJaW5wdXRfaWRzEgFlIgZHYXRoZXIKJgoBZQoCYXgSAXMiCVJlZHVjZVN1bSoPCghrZWVwZGltcxgAoAECCjcKBXNoYXBlEgJrMCIPQ29uc3RhbnRPZlNoYXBlKhkKBXZhbHVlKg0IARABIgQPUO45QgF2oAEEChQKAmswCgJrMBICazEiBk1hdE11bAoUCgJrMQoCazASAmsyIgZNYXRNdWwKFAoCazIKAmswEgJrMyIGTWF0TXVsChQKAmszCgJrMBICazQiBk1hdE11bAoUCgJrNAoCazASAms1IgZNYXRNdWwKFAoCazUKAmswEgJrNiIGTWF0TXVsChQKAms2CgJrMBICazciBk1hdE11bAoUCgJrNwoCazASAms4IgZNYXRNdWwKFAoCazgKAmswEgJrOSIGTWF0TXVsChUKAms5CgJrMBIDazEwIgZNYXRNdWwKFgoDazEwCgJrMBIDazExIgZNYXRNdWwKFgoDazExCgJrMBIDazEyIgZNYXRNdWwKFgoDazEyCgJrMBIDazEzIgZNYXRNdWwKFgoDazEzCgJrMBIDazE0IgZNYXRNdWwKFgoDazE0CgJrMBIDazE1IgZNYXRNdWwKFgoDazE1CgJrMBIDazE2IgZNYXRNdWwKFgoDazE2CgJrMBIDazE3IgZNYXRNdWwKFgoDazE3CgJrMBIDazE4IgZNYXRNdWwKFgoDazE4CgJrMBIDazE5IgZNYXRNdWwKFgoDazE5CgJrMBIDazIwIgZNYXRNdWwKFgoDazIwCgJrMBIDazIxIgZNYXRNdWwKFgoDazIxCgJrMBIDazIyIgZNYXRNdWwKFgoDazIyCgJrMBIDazIzIgZNYXRNdWwKFgoDazIzCgJrMBIDazI0IgZNYXRNdWwKJAoDazI0EgF6IglSZWR1Y2VTdW0qDwoIa2VlcGRpbXMYAKABAgoSCgF6CgR6ZXJvEgJ6MCIDTXVsChsKAXMKAnowEg1wb29sZXJfb3V0cHV0IgNBZGQSAWcqXwgHCAMQAUIBd0pUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAvwAAgL8AAIC/AAAAQAAAAMAAAADAAAAAQAAAAMAAAADAAAAAwAAAAEAAAADAAAAAwAAAAMAAAABAKhIIARAHQgJheEoIAQAAAAAAAAAqHQgCEAdCBXNoYXBlShCYCAAAAAAAAJgIAAAAAAAAKg4QAUIEemVyb0oEAAAAAFocCglpbnB1dF9pZHMSDwoNCAcSCQoDEgFiCgIIBGIgCg1wb29sZXJfb3V0cHV0Eg8KDQgBEgkKAxIBYgoCCANCBAoAEBQ=";

/**
 * A runtime on disk, in JavaScript, that does as ONNX Runtime does: it opens
 * and runs without giving its thread back, for as long with the two above.
 */
const STAND_IN = `
  const hold = (ms) => { const until = Date.now() + ms; while (Date.now() < until); };
  const words = [[0, 0, 0], [0, 0, 0], [-1, -1, -1], [2, -2, -2], [2, -2, -2], [-2, 2, -2], [-2, -2, 2]];
  exports.Tensor = class { constructor(type, data, dims) { Object.assign(this, { data, dims }); } };
  exports.InferenceSession = { create: async (file) => {
    const size = require("fs").statSync(file).size;
    hold(size === ${Buffer.from(SLOW_OPEN, "base64").length} ? 3000 : 50);
    return { inputNames: ["input_ids"], release: async () => {}, run: async (feeds) => {
      const { data, dims } = Object.values(feeds)[0], ids = Array.from(data, Number), out = new Float32Array(dims[0] * 3);
      hold(size === ${Buffer.from(SLOW_RUN, "base64").length} && ids.includes(6) ? 2500 : 50);
      if (ids[0] === 2) { console.error("it fell over"); process.exit(3); }
      if (ids[0] === 5) throw new Error("it broke");
      ids.forEach((id, k) => words[id].forEach((n, i) => { out[Math.floor(k / dims[1]) * 3 + i] += n; }));
      return { pooler_output: { data: out } };
    } };
  } };`;

const later = (ms: number): Promise<void> => new Promise((on) => { setTimeout(on, ms); });
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    // One that ended and that nobody has asked about yet.
    return process.platform !== "linux" || !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf-8"));
  } catch {
    return false;
  }
}
async function ends(pid: number, withinMs: number): Promise<boolean> {
  for (const until = Date.now() + withinMs; Date.now() < until; await later(25)) if (!alive(pid)) return true;
  return false;
}

/** The built package, as it is installed and run, and beside its model a runtime on disk. */
async function installedAs(kind: "a stand-in" | "ONNX Runtime", { text, ...options }: { text?: string; runMs?: number; idleMs?: number } = {}) {
  const dir = await tinyModel();
  const { runtimeDir, siglipEmbedder: built } = await import("../dist/index.js");
  const beside = runtimeDir(join(dir, ".."));
  if (text) {
    const file = join(dir, "model.json");
    const model = JSON.parse(readFileSync(file, "utf-8"));
    writeFileSync(join(dir, model.files.text.name), Buffer.from(text, "base64"));
    writeFileSync(file, JSON.stringify({ ...model, files: { ...model.files, text: { ...model.files.text, bytes: Buffer.from(text, "base64").length } } }));
  }
  const file = join(beside, "node_modules", "onnxruntime-node", "index.js");
  /** The runtime with this code, whole: as it was installed. */
  const put = (code: string): void => {
    writeFileSync(file, code);
    writeFileSync(join(beside, "runtime.json"), JSON.stringify({ files: { "node_modules/onnxruntime-node/index.js": sha256(Buffer.from(code)) } }));
  };
  if (kind === "ONNX Runtime") symlinkSync(installed!, beside, "junction");
  else {
    mkdirSync(join(beside, "node_modules", "onnxruntime-node"), { recursive: true });
    put(STAND_IN);
  }
  /** A process of its own that asks, as a gateway does: it says its child's number, and then what the code says. */
  const parent = (code: string): ChildProcess & { said: () => Promise<string> } => {
    const one = spawn(process.execPath, ["--input-type=module", "-e", `
      import { siglipEmbedder } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
      const e = siglipEmbedder(${JSON.stringify({ dir, ...options })});
      const later = (ms) => new Promise((on) => setTimeout(on, ms));
      ${code}`], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    one.stdout!.setEncoding("utf-8").on("data", (some: string) => { out += some; });
    return Object.assign(one, { said: async () => { while (!out.includes("\n")) await later(10); return out.trim(); } });
  };
  return { file, put, parent, embedder: built({ dir, ...options }) };
}

describe("in a process of its own", () => {
  it("leaves the caller's thread free while it loads and works", async () => {
    const { embedder } = await installedAs("a stand-in", { text: SLOW_OPEN });
    let last = performance.now(), longest = 0;
    const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 5);
    const [texts, more] = await Promise.all([embedder.text(["rosso", "blu"]), embedder.text(["red"])]);
    clearInterval(beat);
    expect(texts.map((vector) => [...vector])).toEqual([[2, -2, -2], [-2, -2, 2]]);
    expect(more).toHaveLength(1);
    // Some 3 s of work, of which this thread was held for none.
    expect(longest).toBeLessThan(500);
    await embedder.release();
    expect(embedder.pid).toBeNull();
  });

  it("is one for pictures and texts", async () => {
    const { embedder } = await installedAs("a stand-in");
    const folder = pictures();
    await embedder.text(["rosso"]);
    const { pid } = embedder;
    // The stand-in reads whatever it is given as texts: only that it is asked the same child counts here.
    await embedder.pictures([join(folder, "red.jpg")]).catch(() => undefined);
    expect(embedder.pid).toBe(pid);
    await embedder.release();
    expect(await ends(pid!, 1000)).toBe(true);
  });

  it("passes a failure on, and says why it ended when it dies", async () => {
    const { embedder } = await installedAs("a stand-in");
    await expect(embedder.text(["verde"])).rejects.toThrow("it broke");
    await expect(embedder.text(["xyz"])).rejects.toMatchObject({ code: "runtime-failed", message: expect.stringMatching(/stopped: its process ended \(3\): it fell over/) });
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    await embedder.release();
  });

  it("tells a runtime that is damaged from one that is whole and does not load", async () => {
    const { file, put, embedder } = await installedAs("a stand-in");
    writeFileSync(file, "throw new Error('cut short')");
    await expect(embedder.text(["rosso"])).rejects.toMatchObject({ code: "runtime-missing", message: expect.stringContaining("cut short") });
    put("throw new Error('no such library')");
    await expect(embedder.text(["rosso"])).rejects.toMatchObject({ code: "runtime-failed", message: expect.stringContaining("no such library") });
    put(STAND_IN);
    expect(await embedder.text(["rosso"])).toHaveLength(1);
    await embedder.release();
  });

  it("is ended when it says what is no answer, and never throws in this process", async () => {
    // Written by hand where the answers go: a frame is its length and a value as V8 writes one.
    const frame = (value: string) => `const { serialize } = require("node:v8"); const body = serialize(${value}); const size = Buffer.alloc(4); size.writeUInt32LE(body.length); say(Buffer.concat([size, body]));`;
    const thrown: unknown[] = [];
    const seen = (error: unknown): void => { thrown.push(error); };
    process.on("uncaughtExceptionMonitor", seen);
    process.on("unhandledRejection", seen);
    try {
      for (const said of [
        frame("null"), frame("7"), frame("'hello'"), frame("{}"), frame("[]"), frame("{ id: 1 }"), frame("{ id: 99, vectors: [] }"), frame("{ id: '1', vectors: [] }"),
        frame("{ id: 1, vectors: null }"), frame("{ id: 1, vectors: [] }"), frame("{ id: 1, vectors: [[1, 2, 3]] }"), frame("{ id: 1, vectors: [new Float32Array(2)] }"),
        frame("{ id: 1, vectors: [Float32Array.of(1, NaN, 0)] }"), frame("{ id: 1, error: null }"), frame("{ id: 1, error: { message: 5 } }"),
        "say(Buffer.from([4, 0, 0, 0, 9, 9, 9, 9]));", "say(Buffer.from([255, 255, 255, 255, 1]));", "say(Buffer.from([0, 0, 0, 0]));",
      ]) {
        const { put, embedder } = await installedAs("a stand-in");
        put(`const say = (bytes) => require("node:fs").writeSync(3, bytes); ${said} const until = Date.now() + 3000; while (Date.now() < until);`);
        const start = performance.now();
        const asked = embedder.text(["rosso"]);
        const { pid } = embedder;
        await expect(asked, said).rejects.toMatchObject({ code: "runtime-failed", message: expect.stringContaining("no answer of its") });
        expect(performance.now() - start, said).toBeLessThan(2500);
        expect(await ends(pid!, 1000), said).toBe(true);
        put(STAND_IN);
        expect(await embedder.text(["rosso"]), said).toHaveLength(1);
        await embedder.close();
      }
    } finally {
      process.off("uncaughtExceptionMonitor", seen);
      process.off("unhandledRejection", seen);
    }
    expect(thrown).toEqual([]);
  }, 60_000);

  it("is closed at once, whoever waits", async () => {
    const { embedder } = await installedAs("a stand-in", { text: SLOW_RUN });
    await embedder.text(["rosso"]);
    const { pid } = embedder;
    const waiting = embedder.text(["blu"]);
    const refused = expect(waiting).rejects.toMatchObject({ code: "runtime-failed", message: expect.stringContaining("closed") });
    await later(200);
    await embedder.release();
    expect(alive(pid!)).toBe(true);
    await embedder.close();
    await refused;
    expect(alive(pid!)).toBe(false);
  });

  it("is handed none of the caller's keys", async () => {
    const { put, embedder } = await installedAs("a stand-in");
    process.env.A_KEY_FOR_TESTS = "secret";
    try {
      put("throw new Error(`key ${process.env.A_KEY_FOR_TESTS}, path ${typeof process.env.PATH}`)");
      await expect(embedder.text(["rosso"])).rejects.toThrow("key undefined, path string");
    } finally {
      delete process.env.A_KEY_FOR_TESTS;
      await embedder.release();
    }
  });
});

/**
 * What a kill does, on each: the stand-in holds the mechanism wherever the
 * tests run; that native code can be killed in the middle of its work only
 * the real one shows.
 */
describe.each([["a stand-in", true], ["ONNX Runtime", !!installed]] as const)(`its process, on %s${installed ? "" : " (on ONNX Runtime only where SERGIO_ONNXRUNTIME names an installed one)"}`, (kind, there) => {
  const on = it.skipIf(!there);
  const SLOW = [["a run", SLOW_RUN, "blu"], ["its opening", SLOW_OPEN, "rosso"]] as const;

  for (const [when, text, word] of SLOW) {
    on(`killed during ${when}: who waits is told, and the next is served`, async () => {
      const { embedder } = await installedAs(kind, { text });
      if (when === "a run") await embedder.text(["rosso"]);
      const waiting = Promise.allSettled([embedder.text([word]), embedder.text(["red"])]);
      await later(700);
      process.kill(embedder.pid!, "SIGKILL");
      for (const one of await waiting) expect(one).toMatchObject({ status: "rejected", reason: { code: "runtime-failed", message: expect.stringContaining("SIGKILL") } });
      expect((await embedder.text(["rosso"])).map((vector) => [...vector])).toEqual([[2, -2, -2]]);
      await embedder.release();
    }, 40_000);

    on(`past its time during ${when}: it is killed at once, and this process lives`, async () => {
      const { embedder } = await installedAs(kind, { text, runMs: 1500 });
      if (when === "a run") await embedder.text(["rosso"]);
      const start = performance.now();
      const waiting = Promise.allSettled([embedder.text([word]), embedder.text(["red"])]);
      const { pid } = embedder;
      for (const one of await waiting) expect(one).toMatchObject({ status: "rejected", reason: { code: "runtime-failed", message: expect.stringContaining("did not answer within 1.5 s") } });
      expect(performance.now() - start).toBeLessThan(2400);
      expect(await ends(pid!, 1000)).toBe(true);
      if (when === "a run") expect(await embedder.text(["rosso"])).toHaveLength(1);
      await embedder.release();
    }, 40_000);

    on(`goes with a parent that is killed during ${when}`, async () => {
      const { parent } = await installedAs(kind, { text });
      const asks = parent(`${when === "a run" ? 'await e.text(["rosso"]);' : ""} e.text(["${word}"]); console.log(e.pid); await later(60000);`);
      const pid = Number(await asks.said());
      await later(700);
      expect(alive(pid)).toBe(true);
      asks.kill("SIGKILL");
      expect(await ends(pid, 1500)).toBe(true);
    }, 40_000);
  }

  on("goes with a parent that exits in the middle of a run, whose exit it does not change", async () => {
    const { parent } = await installedAs(kind, { text: SLOW_RUN });
    const asks = parent(`await e.text(["rosso"]); e.text(["blu"]).catch(() => {}); console.log(e.pid); await later(500); process.exit(7);`);
    const code = new Promise((on) => { asks.once("exit", on); });
    const pid = Number(await asks.said());
    expect(await code).toBe(7);
    expect(await ends(pid, 1500)).toBe(true);
  }, 40_000);

  on("does not keep a parent that has nothing more to do, and goes with it", async () => {
    const { parent } = await installedAs(kind);
    const asks = parent(`await e.text(["rosso"]); console.log(e.pid);`);
    const code = new Promise((on) => { asks.once("exit", on); });
    const pid = Number(await asks.said());
    expect(await Promise.race([code, later(5000).then(() => "still there")])).toBe(0);
    expect(await ends(pid, 1500)).toBe(true);
  }, 40_000);

  on("ends when it is idle, and another serves the next, forty times over with this process no larger", async () => {
    const { parent } = await installedAs(kind, { idleMs: 20 });
    const asks = parent(`
      const seen = new Set(), sizes = [];
      for (let k = 0; k < 40; k++) {
        const [vector] = await e.text(["rosso"]);
        if ([...vector].join() !== "2,-2,-2") throw new Error("answered " + vector);
        seen.add(e.pid);
        while (e.pid !== null) await later(5);
        sizes.push(process.memoryUsage().rss / 1e6);
      }
      console.log(JSON.stringify({ children: seen.size, first: sizes[9], last: sizes[39] }));`);
    const { children, first, last } = JSON.parse(await asks.said());
    expect(children).toBe(40);
    // From the tenth on, when what the parent keeps for itself is there: a runtime left behind would add tens of MB each time.
    expect(last - first).toBeLessThan(25);
  }, 60_000);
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
