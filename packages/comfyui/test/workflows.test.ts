// Declared workflows against a faked fetch standing in for a ComfyUI server:
// what a declaration must say, what the probe reads from /object_info, and a
// run from values to downloaded files. Nothing leaves the machine.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BUILT_IN, BUILT_IN_WORKFLOWS_DIR, checkWorkflow, ComfyUiError, createComfyUiClient, describeProbe, executionSecondsOf, listWorkflows, probeWorkflow,
  readWorkflowFile, requiredNodes, resolveValues, runWorkflow, withDefaults, type ComfyUiClient, type ComfyUiPrompt, type DeclaredWorkflow,
} from "../src/index.js";

const BASE = "http://comfy.test:8188";

interface Fake {
  fetch: typeof fetch;
  calls: { method: string; path: string; body?: unknown; form?: FormData }[];
  queued: ComfyUiPrompt[];
  missing: Set<string>;
  /** Model files each loader class lists, by its input. */
  models: Record<string, Record<string, string[]>>;
  /** Other inputs each class requires, as a newer ComfyUI may. */
  required: Record<string, string[]>;
  /** Newer ComfyUI describes a COMBO as ["COMBO", { options }]. */
  comboStyle: "old" | "new";
  neverFinishes: boolean;
  timestamps: boolean;
}

function fake(): Fake {
  const f: Fake = {
    calls: [], queued: [], missing: new Set(), comboStyle: "new", neverFinishes: false, timestamps: true, fetch: undefined as unknown as typeof fetch,
    required: {},
    models: {
      UNETLoader: { unet_name: ["z_image_turbo_bf16.safetensors", "wan2.2_ti2v_5B_fp16.safetensors"] },
      CLIPLoader: { clip_name: ["qwen_3_4b.safetensors", "umt5_xxl_fp16.safetensors"] },
      VAELoader: { vae_name: ["z_image_ae.safetensors", "wan2.2_vae.safetensors"] },
    },
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  f.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname;
    const call: Fake["calls"][number] = { method, path: path + url.search };
    if (typeof init?.body === "string") call.body = JSON.parse(init.body);
    if (init?.body instanceof FormData) call.form = init.body;
    f.calls.push(call);
    if (path === "/system_stats") return json({ system: { comfyui_version: "9.9.9" }, devices: [{ name: "cuda:0 Test GPU" }] });
    if (path.startsWith("/object_info/")) {
      const cls = decodeURIComponent(path.slice("/object_info/".length));
      if (f.missing.has(cls)) return json({});
      const required = {
        ...Object.fromEntries(Object.entries(f.models[cls] ?? {}).map(([input, files]) => [input, f.comboStyle === "old" ? [files, {}] : ["COMBO", { options: files }]])),
        ...Object.fromEntries((f.required[cls] ?? []).map((input) => [input, ["INT", { default: 1 }]])),
      };
      return json({ [cls]: { input: { required } } });
    }
    if (path === "/prompt") {
      f.queued.push((call.body as { prompt: ComfyUiPrompt }).prompt);
      return json({ prompt_id: `p${f.queued.length}`, number: 1, node_errors: {} });
    }
    if (path.startsWith("/history/")) {
      const id = path.slice("/history/".length);
      if (f.neverFinishes) return json({});
      const prompt = f.queued[Number(id.slice(1)) - 1]!;
      const outputs: Record<string, unknown> = {};
      for (const [nodeId, node] of Object.entries(prompt)) {
        const prefix = String(node.inputs.filename_prefix ?? "");
        const cut = prefix.lastIndexOf("/");
        const file = (ext: string) => ({ filename: `${prefix.slice(cut + 1)}_00001_.${ext}`, subfolder: prefix.slice(0, cut), type: "output" });
        if (node.class_type === "SaveImage") outputs[nodeId] = { images: [file("png"), { ...file("png"), filename: `${prefix.slice(cut + 1)}_00002_.png` }] };
        if (node.class_type === "SaveVideo") outputs[nodeId] = { images: [file("mp4")], animated: [true] };
        if (node.class_type === "SaveAudio") outputs[nodeId] = { audio: [file("flac")] };
      }
      const messages = f.timestamps
        ? [["execution_start", { prompt_id: id, timestamp: 1_700_000_000_000 }], ["execution_cached", { nodes: [] }], ["execution_success", { prompt_id: id, timestamp: 1_700_000_012_345 }]]
        : [["execution_start", { prompt_id: id }]];
      return json({ [id]: { status: { status_str: "success", completed: true, messages }, outputs } });
    }
    if (path === "/upload/image") {
      const form = init!.body as FormData;
      const file = form.get("image") as File;
      return json({ name: file.name, subfolder: String(form.get("subfolder") ?? ""), type: "input" });
    }
    if (path === "/view") return new Response(Buffer.from(`bytes of ${url.searchParams.get("filename")}`), { status: 200 });
    if (path === "/queue") return json({});
    return json({ error: "no such route" }, 404);
  }) as typeof fetch;
  return f;
}

let f: Fake;
let client: ComfyUiClient;
beforeEach(() => {
  f = fake();
  client = createComfyUiClient({ baseUrl: BASE, fetch: f.fetch, sleep: async () => undefined });
});
const failure = (promise: Promise<unknown>) => promise.then(() => { throw new Error("expected a failure"); }, (e: unknown) => e as ComfyUiError);
const builtIn = (name: string) => listWorkflows([]).find((e) => e.name === name)!.workflow!;

/** A small declared workflow: a prompt, an optional start image, one saved image. */
const tiny = (): DeclaredWorkflow => ({
  description: "a test graph",
  kind: "image",
  inputs: {
    prompt: { type: "text" },
    steps: { type: "integer", default: 4, min: 1, max: 10 },
    seed: { type: "seed" },
    start: { type: "image", optional: true },
    unet: { type: "model", default: "z_image_turbo_bf16.safetensors" },
  },
  outputs: { "9": "image" },
  optionalNodes: { start: "2" },
  requires: { models: [{ node: "1", input: "unet_name", folder: "diffusion_models" }] },
  prompt: {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "{{unet}}", weight_dtype: "default" } },
    "2": { class_type: "LoadImage", inputs: { image: "{{start}}" } },
    "3": { class_type: "KSampler", inputs: { model: ["1", 0], seed: "{{seed}}", steps: "{{steps}}", text: "{{prompt}}", image: ["2", 0] } },
    "9": { class_type: "SaveImage", inputs: { images: ["3", 0], filename_prefix: "{{outputPrefix}}" } },
  },
});

describe("a declaration", () => {
  it("is checked: placeholders and inputs match, outputs and models name nodes the graph has", () => {
    expect(checkWorkflow(tiny())).toEqual([]);
    const w = tiny();
    w.inputs.extra = { type: "string" };
    delete (w.inputs as Record<string, unknown>).steps;
    w.outputs["99"] = "video";
    w.requires!.models!.push({ node: "1", input: "ckpt_name" });
    const messages = checkWorkflow(w).map((p) => p.message);
    expect(messages).toEqual(expect.arrayContaining([
      "the graph's {{steps}} is not declared under inputs",
      "inputs.extra is declared, and no {{extra}} in the graph reads it",
      "outputs.99: the graph has no node 99",
      "requires.models[1]: node 1 (UNETLoader) has no input ckpt_name",
    ]));
  });

  it("refuses the UI format, a file with a default and an optional input nothing leaves out", () => {
    expect(checkWorkflow({ description: "x", kind: "image", nodes: [], links: [] })[0]!.message).toMatch(/API format/);
    const w = tiny();
    w.inputs.start = { type: "image", default: "a.png" };
    w.inputs.steps = { type: "integer", optional: true };
    const messages = checkWorkflow(w).map((p) => p.message);
    expect(messages).toContain("inputs.start: an image has no default");
    expect(messages).toContain("inputs.steps: optional, but no optionalNodes or bypassNodes entry is named after it");
  });

  it("holds an input's min and max to be numbers, in order, on an input that has a range", () => {
    const said = (steps: unknown) => checkWorkflow({ ...tiny(), inputs: { ...tiny().inputs, steps } }).map((p) => `${p.level} ${p.message}`);
    const integer = { type: "integer", default: 4 };
    for (const bad of ["256", null, Number.NaN, Number.POSITIVE_INFINITY, [1], true]) {
      expect(said({ ...integer, min: bad }), String(bad)).toEqual(["error inputs.steps.min: a number"]);
      expect(said({ ...integer, max: bad }), String(bad)).toEqual(["error inputs.steps.max: a number"]);
    }
    expect(said({ ...integer, min: "1", max: null })).toEqual(["error inputs.steps.min: a number", "error inputs.steps.max: a number"]);
    expect(said({ ...integer, min: 10, max: 1 })).toEqual(["error inputs.steps.min: 10 is more than its max, 1"]);
    expect(said({ type: "text", min: 1 })).toEqual(["error inputs.steps.min: a text has no min; only integer, number, seed have"]);
    expect(said({ type: "boolean", max: 1 })).toEqual(["error inputs.steps.max: a boolean has no max; only integer, number, seed have"]);
    expect(said({ ...integer, min: 1.5 })).toEqual(["error inputs.steps.min: a whole number, as an integer is"]);
    expect(said({ type: "seed", max: 9.5 })).toEqual(["error inputs.steps.max: a whole number, as a seed is"]);
    expect(said({ type: "number", min: 0.5, max: 1.5 })).toEqual([]);
    expect(said({ type: "image", max: 1 })).toContain("error inputs.steps.max: an image has no max; only integer, number, seed have");
    for (const type of ["integer", "number", "seed"]) {
      expect(said({ type, min: 0, max: 10 }), type).toEqual([]);
      expect(said({ type, min: 3, max: 3 }), type).toEqual([]);
      expect(said({ type, min: 1 }), type).toEqual([]);
    }
    // A default is still held to limits that are numbers.
    expect(said({ ...integer, min: 5 })).toEqual(["error inputs.steps.default: at least 5"]);
  });

  it("warns when an output node does not save under the runner's prefix", () => {
    const w = tiny();
    w.prompt["9"]!.inputs.filename_prefix = "ComfyUI";
    expect(checkWorkflow(w)).toEqual([{ level: "warning", message: "outputs.9: its filename_prefix is not {{outputPrefix}}, so runs share file names on the server" }]);
  });
});

describe("the built-in workflows", () => {
  it("are all valid, and declare their models", () => {
    const entries = listWorkflows([]);
    expect(entries.map((e) => `${e.name}.json`)).toEqual(readdirSync(BUILT_IN_WORKFLOWS_DIR).sort());
    for (const e of entries) {
      expect(e.problems.map((one) => one.message), e.name).toEqual([]);
      expect(e.origin).toBe(BUILT_IN);
      expect(e.workflow!.requires?.models?.length, `${e.name}: requires.models says where its files come from`).toBeGreaterThan(0);
      // every model file is a model input with a default, so a server that names it otherwise needs no copy
      for (const m of e.workflow!.requires!.models!) expect(e.workflow!.prompt[m.node]!.inputs[m.input], `${e.name}: ${m.input} of node ${m.node} is a model input with a default`).toMatch(/^\{\{\w+\}\}$/);
    }
    expect(Object.fromEntries(entries.map((e) => [e.name, e.workflow!.kind]))).toMatchObject({
      "ace-step-v1-music": "music", "flux2-klein-edit": "image-edit", "wan22-ti2v-5b": "video", "z-image-turbo": "image",
    });
    // only those that ran on a real server say where
    const ran = "ComfyUI 0.45.0, RX 7900 XTX (ROCm), 2026-11-20";
    expect(Object.fromEntries(entries.map((e) => [e.name, e.workflow!.verifiedOn ?? null]))).toMatchObject({
      "ace-step-v1-music": null, "flux2-klein-edit": ran, "wan22-ti2v-5b": ran, "z-image-turbo": ran,
    });
  });

  it("are hidden by an operator's workflow of the same name, which says what it hides", () => {
    const dir = mkdtempSync(join(tmpdir(), "comfyui-workflows-"));
    try {
      writeFileSync(join(dir, "z-image-turbo.json"), JSON.stringify(tiny()));
      writeFileSync(join(dir, "Bad Name.json"), JSON.stringify(tiny()));
      writeFileSync(join(dir, "broken.json"), "{");
      const entries = listWorkflows([{ dir, origin: "library" }]);
      const mine = entries.find((e) => e.name === "z-image-turbo")!;
      expect(mine.origin).toBe("library");
      expect(mine.shadows?.origin).toBe(BUILT_IN);
      expect(mine.sha256).toBe(createHash("sha256").update(JSON.stringify(tiny())).digest("hex"));
      expect(entries.find((e) => e.name === "broken")!.problems[0]!.message).toMatch(/not JSON/);
      expect(entries.find((e) => e.name === "Bad Name")!.workflow).toBeUndefined();
      expect(listWorkflows([{ dir: join(dir, "none"), origin: "x" }], { builtIn: false })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the probe", () => {
  it("reads the node classes and whether each loader lists the model, old and new COMBO alike", async () => {
    const probe = await probeWorkflow(client, builtIn("z-image-turbo"));
    expect(probe).toMatchObject({ runnable: true, missingNodes: [] });
    expect(probe.models.map((m) => [m.file, m.status, m.inputName])).toEqual([
      ["z_image_turbo_bf16.safetensors", "present", "unetModel"], ["qwen_3_4b.safetensors", "present", "textEncoder"], ["z_image_ae.safetensors", "present", "vae"],
    ]);
    f.comboStyle = "old";
    f.models.VAELoader!.vae_name = ["ae.safetensors", "sdxl_vae_fp16_fix.safetensors"];
    const missing = await probeWorkflow(client, builtIn("z-image-turbo"));
    expect(missing.runnable).toBe(false);
    // the files the loader has, so the right one can be named
    expect(describeProbe(missing)).toBe("missing models z_image_ae.safetensors (models/vae; input vae; the loader has ae.safetensors, sdxl_vae_fp16_fix.safetensors)");
    expect(f.queued).toHaveLength(0);
  });

  it("names missing nodes, as on a server started with --disable-all-custom-nodes, and asks once per class", async () => {
    f.missing.add("Wan22ImageToVideoLatent");
    const cache = new Map();
    const probe = await probeWorkflow(client, builtIn("wan22-ti2v-5b"), { cache });
    await probeWorkflow(client, builtIn("z-image-turbo"), { cache });
    expect(probe.runnable).toBe(false);
    expect(probe.missingNodes).toEqual(["Wan22ImageToVideoLatent"]);
    expect(f.calls.filter((c) => c.path === "/object_info/UNETLoader")).toHaveLength(1);
    expect(requiredNodes(builtIn("wan22-ti2v-5b"))).toContain("SaveVideo");
  });
});

describe("a node's required inputs", () => {
  it("are read from /object_info, so a server whose version requires one more refuses before a run, not at queue time", async () => {
    f.required.ImageScaleToTotalPixels = ["resolution_steps", "crop"];
    const probe = await probeWorkflow(client, builtIn("flux2-klein-edit"));
    expect(probe.missingInputs).toEqual([{ node: "5", classType: "ImageScaleToTotalPixels", input: "crop" }]);
    expect(probe.runnable).toBe(false);
    expect(describeProbe(probe)).toContain("node 5 ImageScaleToTotalPixels lacks crop (this server's version requires it)");
    const e = await failure(runWorkflow({ client, workflow: builtIn("flux2-klein-edit"), values: { prompt: "x", image: { bytes: Buffer.from("x"), filename: "a.png" }, unetModel: "z_image_turbo_bf16.safetensors", vae: "z_image_ae.safetensors" } }));
    expect(e.code).toBe("bad-request");
    expect(f.calls.some((c) => c.path === "/upload/image" || c.path === "/prompt")).toBe(false);
  });
});

describe("model inputs", () => {
  it("name another file of the server without copying the workflow, and are checked like any model", async () => {
    f.models.VAELoader!.vae_name = ["ae.safetensors"];
    await runWorkflow({ client, workflow: builtIn("z-image-turbo"), values: { prompt: "x", vae: "ae.safetensors" } });
    expect(f.queued[0]!["17"]!.inputs.vae_name).toBe("ae.safetensors");
    const e = await failure(runWorkflow({ client, workflow: builtIn("z-image-turbo"), values: { prompt: "x", vae: "none.safetensors" } }));
    expect(e.code).toBe("missing-model");
    expect(e.message).toContain("none.safetensors (models/vae; input vae; the loader has ae.safetensors)");
    expect(() => resolveValues(builtIn("z-image-turbo"), { prompt: "x", vae: "" })).toThrow(/vae: a model's file name/);
  });

  it("take other defaults, checked against their declaration", () => {
    const w = withDefaults(builtIn("z-image-turbo"), { vae: "ae.safetensors", steps: 6 });
    expect(w.inputs.vae!.default).toBe("ae.safetensors");
    expect(w.inputs.steps!.default).toBe(6);
    expect(builtIn("z-image-turbo").inputs.vae!.default).toBe("z_image_ae.safetensors");
    expect(() => withDefaults(builtIn("z-image-turbo"), { vea: "x" })).toThrow(/no input vea/);
    expect(() => withDefaults(builtIn("z-image-turbo"), { steps: 500 })).toThrow(/steps: at most 50/);
    expect(() => withDefaults(builtIn("z-image-turbo"), { seed: 1 })).toThrow(/a seed has no default/);
  });

  it("must be read by a model requirement, and a file named in the graph is worth a warning", () => {
    const w = tiny();
    w.inputs.lora = { type: "model", default: "x.safetensors" };
    w.prompt["3"]!.inputs.lora = "{{lora}}";
    expect(checkWorkflow(w).map((p) => p.message)).toContain("inputs.lora is a model, and no requires.models entry reads it: name the loader's node and input there");
    expect(checkWorkflow(tiny())).toEqual([]);
    const literal = tiny();
    literal.requires!.models = [{ node: "1", input: "weight_dtype" }];
    expect(checkWorkflow(literal).find((p) => p.level === "warning")).toMatchObject({ message: expect.stringContaining("names its file in the graph") });
  });
});

describe("values", () => {
  it("take defaults, pick a seed, and refuse a wrong type, a range, an unknown name or a missing file", () => {
    const { values, seeds, files } = resolveValues(tiny(), { prompt: "a lighthouse" });
    expect(values).toMatchObject({ prompt: "a lighthouse", steps: 4 });
    expect(Number.isInteger(seeds.seed)).toBe(true);
    expect(files).toEqual({});
    expect(() => resolveValues(tiny(), { prompt: 3 })).toThrow(/prompt: a string/);
    expect(() => resolveValues(tiny(), { prompt: "x", steps: 11 })).toThrow(/steps: at most 10/);
    expect(() => resolveValues(tiny(), { prompt: "x", steeps: 2 })).toThrow(/takes no steeps/);
    expect(() => resolveValues(tiny(), { prompt: "x", start: { bytes: Buffer.from("x"), filename: "a.txt" } })).toThrow(/not a image file/);
    expect(() => resolveValues(builtIn("flux2-klein-edit"), { prompt: "x" })).toThrow(/image: a image file is needed/);
  });
});

describe("runWorkflow", () => {
  it("probes, uploads by content hash, queues the filled graph and downloads every file each output saved", async () => {
    const bytes = Buffer.from("a first frame");
    const run = await runWorkflow({
      client, workflow: builtIn("wan22-ti2v-5b"), requestId: "r1",
      values: { prompt: "waves at dusk", seed: 7, length: 49, image: { bytes, filename: "Private Name.PNG" } },
    });
    const hashed = `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.png`;
    const paths = f.calls.map((c) => c.path.split("?")[0]);
    // everything is read before anything is sent
    expect(paths.indexOf("/upload/image")).toBeGreaterThan(paths.lastIndexOf("/object_info/SaveVideo"));
    expect(paths.indexOf("/prompt")).toBeGreaterThan(paths.indexOf("/upload/image"));
    expect((f.calls.find((c) => c.path === "/upload/image")!.form!.get("image") as File).name).toBe(hashed);
    const g = f.queued[0]!;
    expect(g["56"]!.inputs).toEqual({ image: `studio-workflows/${hashed}` });
    expect(g["55"]!.inputs).toMatchObject({ length: 49, width: 1280, start_image: ["56", 0] });
    expect(g["3"]!.inputs).toMatchObject({ seed: 7, cfg: 5, steps: 20 });
    expect(g["58"]!.inputs.filename_prefix).toBe("studio-workflows/r1");
    expect(JSON.stringify(g)).not.toContain("Private");
    expect(run.outputs).toEqual([{ node: "58", role: "video", file: { filename: "r1_00001_.mp4", subfolder: "studio-workflows", type: "output" }, bytes: Buffer.from("bytes of r1_00001_.mp4") }]);
    expect(run).toMatchObject({ promptId: "p1", seeds: { seed: 7 }, server: { version: "9.9.9", devices: ["cuda:0 Test GPU"] }, executionSeconds: 12.345 });
    expect(run.uploads.image).toEqual({ inputName: `studio-workflows/${hashed}`, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
    expect(run.values).toMatchObject({ image: `studio-workflows/${hashed}`, fps: 24 });
  });

  it("leaves an optional input's node out, and the input that read it", async () => {
    f.timestamps = false;
    const run = await runWorkflow({ client, workflow: builtIn("wan22-ti2v-5b"), values: { prompt: "a field of wheat" } });
    const g = f.queued[0]!;
    expect(g["56"]).toBeUndefined();
    expect(g["55"]!.inputs).not.toHaveProperty("start_image");
    expect(f.calls.some((c) => c.path === "/upload/image")).toBe(false);
    expect(run.executionSeconds).toBeNull();
    expect(Object.keys(run.seeds)).toEqual(["seed"]);
  });

  it("keeps every image a save node wrote, in order", async () => {
    const run = await runWorkflow({ client, workflow: builtIn("z-image-turbo"), values: { prompt: "a lighthouse", seed: 1 }, requestId: "r" });
    expect(run.outputs.map((o) => o.file.filename)).toEqual(["r_00001_.png", "r_00002_.png"]);
  });

  it("refuses before uploading or queueing when the server lacks a node or a model", async () => {
    f.missing.add("ReferenceLatent");
    f.missing.add("EmptyFlux2LatentImage");
    const e = await failure(runWorkflow({ client, workflow: builtIn("flux2-klein-edit"), values: { prompt: "make it night", image: { bytes: Buffer.from("x"), filename: "a.png" } } }));
    expect(e.code).toBe("missing-node");
    expect(e.message).toMatch(/missing nodes EmptyFlux2LatentImage, ReferenceLatent; missing models flux-2-klein-4b.safetensors \(models\/diffusion_models; input unetModel; the loader has z_image_turbo_bf16/);
    f.missing.clear();
    f.models.CheckpointLoaderSimple = { ckpt_name: ["ace_step_1.5_turbo_aio.safetensors"] };
    const music = await failure(runWorkflow({ client, workflow: builtIn("ace-step-v1-music"), values: { tags: "strings" } }));
    expect(music.code).toBe("missing-model");
    expect(f.calls.some((c) => c.path === "/upload/image" || c.path === "/prompt")).toBe(false);
  });

  it("takes the graph out of the queue when the wait is given up", async () => {
    f.neverFinishes = true;
    const e = await failure(runWorkflow({ client, workflow: builtIn("z-image-turbo"), values: { prompt: "x" }, timeoutMs: 0 }));
    expect(e.code).toBe("timeout");
    expect(f.calls.at(-1)).toMatchObject({ method: "POST", path: "/queue", body: { delete: ["p1"] } });
  });

  it("fails when an output node saved nothing", async () => {
    const quiet = createComfyUiClient({ baseUrl: BASE, sleep: async () => undefined, fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname.startsWith("/history/")) return new Response(JSON.stringify({ p1: { status: { status_str: "success", completed: true }, outputs: {} } }));
      return f.fetch(input, init);
    }) as typeof fetch });
    f.models.CheckpointLoaderSimple = { ckpt_name: ["ace_step_v1_3.5b.safetensors"] };
    const e = await failure(runWorkflow({ client: quiet, workflow: builtIn("ace-step-v1-music"), values: { tags: "x" } }));
    expect(e.code).toBe("no-output");
    expect(e.message).toMatch(/audio node 59 \(SaveAudio\)/);
  });
});

describe("executionSecondsOf", () => {
  it("is the server's start-to-success time, or null", () => {
    expect(executionSecondsOf([["execution_start", { timestamp: 1000 }], ["execution_success", { timestamp: 3500 }]])).toBe(2.5);
    expect(executionSecondsOf([["execution_start", {}]])).toBeNull();
    expect(executionSecondsOf(undefined)).toBeNull();
  });
});

describe("readWorkflowFile", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "comfyui-file-")); mkdirSync(dir, { recursive: true }); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("names a workflow by its file and hashes its bytes", () => {
    const path = join(dir, "my-graph.json");
    writeFileSync(path, JSON.stringify(tiny()));
    const entry = readWorkflowFile(path, "channel");
    expect(entry).toMatchObject({ name: "my-graph", origin: "channel", problems: [] });
    expect(entry.workflow!.kind).toBe("image");
  });
});

describe("a file that is no workflow", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "comfyui-files-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const problemOf = (name: string, within?: string) => listWorkflows([{ dir, origin: "library", ...(within ? { within } : {}) }]).find((e) => e.name === name)!.problems.map((p) => p.message).join("; ");

  it("is an entry with why, and takes no other with it, nor says where it is or what it holds", () => {
    writeFileSync(join(dir, "words.json"), "SECRET words");
    writeFileSync(join(dir, "kinds.json"), JSON.stringify({ description: "x", kind: "image", outputs: { "1": "image" }, prompt: { "1": { class_type: "SaveImage", inputs: {} } }, bypassNodes: { a: 5 } }));
    mkdirSync(join(dir, "folder.json"));
    symlinkSync(join(dir, "gone"), join(dir, "dangling.json"));
    const entries = listWorkflows([{ dir, origin: "library" }]);
    expect(entries.filter((e) => e.workflow).map((e) => e.name)).toEqual(listWorkflows([]).map((e) => e.name));
    expect(problemOf("words")).toMatch(/^not JSON/);
    expect(problemOf("kinds")).toMatch(/names a node, or a list of nodes/);
    expect(problemOf("folder")).toBe("it is not a file");
    expect(problemOf("dangling")).toBe("it is a link to a file that is not there");
    expect(JSON.stringify(entries.map((e) => e.problems))).not.toMatch(new RegExp(`SECRET|${dir}`));
  });

  it("is not read when a link leads out of the folder it must be in", () => {
    const outside = mkdtempSync(join(tmpdir(), "comfyui-outside-"));
    try {
      writeFileSync(join(outside, "notes"), "SECRET");
      symlinkSync(join(outside, "notes"), join(dir, "out.json"));
      expect(problemOf("out", dir)).toMatch(/link that leads outside/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
