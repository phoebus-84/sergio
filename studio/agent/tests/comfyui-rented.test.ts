// ---------------------------------------------------------------------------
// pva_comfyui_run on a rented GPU (ADR-0060 phase 2b)
// ---------------------------------------------------------------------------
// Against @av/machines' fake RunPod (no real cloud), a fake SSH that plays the
// machine (the install script is captured, not run), a fake ssh tunnel, and a
// stubbed fetch standing in for the ComfyUI the script would have started.
// One machine per batch, only the batch's declared models downloaded, the
// machine deleted on success and on failure, the cost in the unit's ledger,
// and where the default executor sends a run. Machine names are made up.
// ---------------------------------------------------------------------------

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { setMachineDeps } from "../src/machines.js";

// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import("../src/comfyui-workflows.js"); }, 60_000);

const REF = { channel: "chan", series: "ser", episode: "ep1" };
const URL_BASE = "http://comfy.test:8188";
type Tool = { name: string; execute: (...a: unknown[]) => Promise<any> };

let root: string;
let dir: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
let commands: { destination: string; command: string }[];
let scripts: string[];
let installFails: string | null;
let spawned: string[][];
let queued: Record<string, { class_type: string; inputs: Record<string, unknown> }>[];
let missing: Set<string>;
const origins = new Set<string>();
const saved: Record<string, string | undefined> = {};

const MACHINES = {
  machines: {
    "cloud-gpu": {
      provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 80, maxPerHour: 1, graphics: true },
      roles: { comfyui: { port: 8188, comfyRef: "0b8a3c1d2e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b" }, "heavy-gpu": {} },
    },
    "gpu-box": { ssh: "gpu-box", roles: { comfyui: { url: URL_BASE } } },
  },
};

const leaseFiles = () => {
  const d = join(root, ".render", "leases");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")) : [];
};
const ledger = () => readBudget(episodePath(root, REF.channel, REF.series, REF.episode));
const posts = () => rp.requests.filter((r) => r.method === "POST" && r.path === "/pods");
const deletes = () => rp.requests.filter((r) => r.method === "DELETE");
const json = (path: string) => JSON.parse(readFileSync(path, "utf-8"));

async function run(params: Record<string, unknown>): Promise<{ text: string; details?: any; error?: boolean }> {
  const { registerComfyUiWorkflowTools } = await import("../src/comfyui-workflows.js");
  const map = new Map<string, Tool>();
  registerComfyUiWorkflowTools({ registerTool: (t: Tool) => map.set(t.name, t) } as never);
  try {
    const r = await map.get("pva_comfyui_run")!.execute("call-1", { ...REF, ...params }, undefined, undefined, undefined);
    return { text: r.content[0].text, details: r.details, error: Boolean(r.isError) };
  } catch (e) {
    return { text: e instanceof Error ? e.message : String(e), error: true };
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-comfy-rented-"));
  dir = episodePath(root, REF.channel, REF.series, REF.episode);
  mkdirSync(join(dir, "journal"), { recursive: true });
  mkdirSync(join(dir, "assets", "images"), { recursive: true });
  writeFileSync(join(dir, "assets", "images", "still.png"), Buffer.from("a still"));
  for (const name of ["AVG_LIBRARY_ROOT", "AVG_COMFYUI_URL", "AVG_COMFYUI_CONFIG", "AVG_MACHINES"]) saved[name] = process.env[name];
  process.env.AVG_LIBRARY_ROOT = root;
  delete process.env.AVG_COMFYUI_URL;
  delete process.env.AVG_COMFYUI_CONFIG;
  delete process.env.AVG_MACHINES;
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(MACHINES));
  clock = Date.parse("2026-11-29T10:00:00Z");
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  commands = [];
  scripts = [];
  installFails = null;
  spawned = [];
  queued = [];
  missing = new Set();

  // The machine, over SSH: the install script is read whole from stdin and "runs" in two minutes.
  const exec: Exec = async (destination, command, input = {}) => {
    commands.push({ destination, command });
    if (command === "bash -s") {
      let script = "";
      for await (const chunk of (typeof input.stdin === "string" ? [Buffer.from(input.stdin)] : (input.stdin ?? [])) as AsyncIterable<Buffer>) script += chunk.toString("utf-8");
      scripts.push(script);
      clock += 120_000;
      if (installFails) {
        input.onStderrLine?.(installFails);
        return { code: 1, stdout: "", stderr: installFails };
      }
      input.onStderrLine?.("[comfyui +118s] ComfyUI ready: abc1234 --listen 127.0.0.1 --port 8188 --fast");
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  setMachineDeps({
    exec,
    pool: new TunnelPool(),
    spawn: (_program, args) => {
      spawned.push(args);
      const origin = `http://127.0.0.1:${Number(args[args.indexOf("-L") + 1]!.split(":")[1])}`;
      const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, stderr: null, kill: () => true });
      child.kill = () => (setImmediate(() => { origins.delete(origin); child.exitCode = 143; child.emit("exit", 143, null); }), true);
      origins.add(origin);
      return child as never;
    },
    rent: {
      deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0, now: () => clock,
      signals: new EventEmitter() as EventEmitter & SignalSource,
    },
  });

  // The ComfyUI the script started, as reached through the tunnel (or a fixed workstation's url).
  const models: Record<string, Record<string, string[]>> = {
    UNETLoader: { unet_name: ["z_image_turbo_bf16.safetensors", "flux-2-klein-4b.safetensors"] },
    CLIPLoader: { clip_name: ["qwen_3_4b.safetensors"] },
    VAELoader: { vae_name: ["z_image_ae.safetensors", "flux2-vae.safetensors"] },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== URL_BASE && !origins.has(url.origin)) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const path = url.pathname;
    if (path === "/system_stats") return Response.json({ system: { comfyui_version: "9.9.9" }, devices: [{ name: "cuda:0 Rented GPU" }] });
    if (path.startsWith("/object_info/")) {
      const cls = decodeURIComponent(path.slice("/object_info/".length));
      if (missing.has(cls)) return Response.json({});
      return Response.json({ [cls]: { input: { required: Object.fromEntries(Object.entries(models[cls] ?? {}).map(([k, f]) => [k, ["COMBO", { options: f }]])) } } });
    }
    if (path === "/upload/image") {
      const file = (init!.body as FormData).get("image") as File;
      return Response.json({ name: file.name, subfolder: String((init!.body as FormData).get("subfolder") ?? ""), type: "input" });
    }
    if (path === "/prompt") {
      queued.push((JSON.parse(String(init!.body)) as { prompt: typeof queued[number] }).prompt);
      clock += 20_000;
      return Response.json({ prompt_id: `p${queued.length}` });
    }
    if (path.startsWith("/history/")) {
      const id = path.slice("/history/".length);
      const outputs: Record<string, unknown> = {};
      for (const [nodeId, node] of Object.entries(queued[Number(id.slice(1)) - 1]!)) {
        const prefix = String(node.inputs.filename_prefix ?? "");
        const cut = prefix.lastIndexOf("/");
        if (node.class_type === "SaveImage") outputs[nodeId] = { images: [{ filename: `${prefix.slice(cut + 1)}_00001_.png`, subfolder: prefix.slice(0, cut), type: "output" }] };
      }
      const messages = [["execution_start", { prompt_id: id, timestamp: 1_700_000_000_000 }], ["execution_success", { prompt_id: id, timestamp: 1_700_000_012_000 }]];
      return Response.json({ [id]: { status: { status_str: "success", completed: true, messages }, outputs } });
    }
    if (path === "/view") return new Response(Buffer.from(`pixels of ${url.searchParams.get("filename")}`));
    if (path === "/queue") return Response.json({});
    return Response.json({}, { status: 404 });
  }));
});

afterEach(async () => {
  const { machineDeps } = await import("../src/machines.js");
  machineDeps().pool.closeAll();
  setMachineDeps();
  vi.unstubAllGlobals();
  origins.clear();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const BATCH = {
  machine: "cloud-gpu", workflow: "z-image-turbo", approvedUsd: 5,
  batch: [
    { name: "s1", inputs: { prompt: "a lighthouse at dusk", seed: 1 } },
    { name: "s2", inputs: { prompt: "the same lighthouse at dawn", seed: 2 } },
    { name: "s3", workflow: "flux2-klein-edit", inputs: { image: "assets/images/still.png", prompt: "make it winter", seed: 3 } },
  ],
};

describe("a batch of workflows on one rented machine", () => {
  it("starts one machine, downloads only the batch's declared models, writes each result with its receipt, deletes the machine and records its cost", async () => {
    const r = await run(BATCH);
    expect(r.error, r.text).toBe(false);
    expect(r.text).toMatch(/^✅ 3 of 3 run\(s\) on the rented cloud-gpu \(runpod GPU-A, EU-RO-1, \$0\.72\/h\)/);
    // One machine for the whole batch, deleted after.
    expect(posts()).toHaveLength(1);
    expect(deletes()).toHaveLength(1);
    expect(leaseFiles()).toEqual([]);
    // Installed once, with the role's ComfyUI and only the models these two workflows declare (the shared text encoder once).
    expect(scripts).toHaveLength(1);
    const downloads = scripts[0]!.split("\n").filter((l) => l.startsWith("dl ")).map((l) => l.split(" ").slice(1, 3).join("/").replace(/'/g, ""));
    expect(downloads.sort()).toEqual([
      "diffusion_models/flux-2-klein-4b.safetensors", "diffusion_models/z_image_turbo_bf16.safetensors",
      "text_encoders/qwen_3_4b.safetensors", "vae/flux2-vae.safetensors", "vae/z_image_ae.safetensors",
    ]);
    expect(scripts[0]).toContain("checkout -q '0b8a3c1d2e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b'");
    expect(scripts[0]).not.toMatch(/wan2\.2|ace_step/);
    // Reached through the lease's address and port, with the lease's own known-hosts file.
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.join(" ")).toMatch(/-p 40022 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=\S+\.known_hosts -L 127\.0\.0\.1:\d+:127\.0\.0\.1:8188 -- root@203\.0\.113\.9$/);
    expect(queued).toHaveLength(3);
    // Results in the unit's assets, each with its receipt naming the lease; the cost is the ledger's.
    for (const name of ["s1", "s2", "s3"]) {
      const receipt = json(join(dir, "assets", "images", `${name}.png.comfyui.json`));
      expect(receipt.rented).toMatchObject({ machine: "cloud-gpu", provider: "runpod", type: "GPU-A", lease: "pod1", pricePerHour: 0.72, ledger: "chan/ser/ep1" });
      expect(receipt.cost).toMatchObject({ amount: null, currency: "USD" });
    }
    const budget = await ledger();
    expect(budget.rentedMachines).toHaveLength(1);
    expect(budget.rentedMachines[0]).toMatchObject({
      status: "settled",
      detail: { kind: "rented-machine", machine: "cloud-gpu", job: "comfyui-mixed", units: 3, unitName: "runs", unit: "chan/ser/ep1", ok: true },
    });
    expect(budget.spentMicros).toBeGreaterThan(0);
    // The estimate came first, from the workflows' own guesses.
    expect(r.details.estimate).toMatchObject({ job: "comfyui-mixed", units: 3, basis: "assumed", startSeconds: 300 });
  });

  it("refuses before anything is rented when a model has no url, or a run is wrong", async () => {
    mkdirSync(join(root, ".render", "comfyui", "workflows"), { recursive: true });
    const z = JSON.parse(readFileSync(new URL("../../../packages/comfyui/workflows/z-image-turbo.json", import.meta.url), "utf-8"));
    for (const m of z.requires.models) delete m.url;
    writeFileSync(join(root, ".render", "comfyui", "workflows", "z-own.json"), JSON.stringify(z));
    const noUrl = await run({ machine: "cloud-gpu", workflow: "z-own", batch: [{ name: "s1", inputs: { prompt: "x" } }] });
    expect(noUrl.error).toBe(true);
    expect(noUrl.text).toMatch(/cannot run on cloud-gpu, nothing was started: z-own: z_image_turbo_bf16\.safetensors .* declares no url/);
    const wrong = await run({ ...BATCH, batch: [...BATCH.batch, { name: "s1", inputs: { prompt: "a second s1" } }, { name: "s9", workflow: "flux2-klein-edit", inputs: { image: "assets/images/none.png", prompt: "x" } }] });
    expect(wrong.error).toBe(true);
    expect(wrong.text).toMatch(/the batch was not started: .*assets\/images\/s1 is also the output of z-image-turbo s1.*s9 \(flux2-klein-edit\): image: there is no assets\/images\/none\.png/);
    expect(posts()).toHaveLength(0);
  });

  it("refuses before anything is rented when the estimate does not fit the budget", async () => {
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 10000\n");
    const r = await run(BATCH);
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/past its \$0\.01 budget/);
    expect(posts()).toHaveLength(0);
  });

  it("deletes the machine when the install fails, records what it cost, and says so", async () => {
    installFails = "[comfyui +40s] MODEL FAILED: vae/z_image_ae.safetensors";
    const r = await run(BATCH);
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/ComfyUI did not install on cloud-gpu \(exit 1\): \[comfyui \+40s\] MODEL FAILED: vae\/z_image_ae\.safetensors \(cloud-gpu was deleted after 120 s; it cost \$0\.02/);
    expect(deletes()).toHaveLength(1);
    expect(leaseFiles()).toEqual([]);
    expect(queued).toHaveLength(0);
    const budget = await ledger();
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", detail: { ok: false } });
    expect(budget.spentMicros).toBe(24_000); // 120 s at $0.72/h
  });

  it("a run the machine cannot do fails alone; the others are made", async () => {
    missing.add("ReferenceLatent");
    const r = await run(BATCH);
    expect(r.error, r.text).toBe(false);
    expect(r.text).toMatch(/^⚠️ 2 of 3 run\(s\)/);
    expect(r.text).toMatch(/❌ s3 \(flux2-klein-edit\): cloud-gpu cannot run flux2-klein-edit after the install: .*ReferenceLatent.*declare the pack/);
    expect(existsSync(join(dir, "assets", "images", "s1.png"))).toBe(true);
    expect(existsSync(join(dir, "assets", "images", "s3.png"))).toBe(false);
    expect(deletes()).toHaveLength(1);
  });
});

describe("where a run goes", () => {
  it("the library's executors.comfyui sends a call that names no machine to the rented one; the call's machine wins", async () => {
    writeFileSync(join(root, ".render", "executors.json"), JSON.stringify({ executors: { comfyui: "cloud-gpu" } }));
    // the setting chooses the rented machine, it does not approve it: the estimate and the cap to ask for, nothing started
    const asked = await run({ workflow: "z-image-turbo", name: "s1", inputs: { prompt: "x" } });
    expect(asked.error, asked.text).toBe(false);
    expect(asked.details).toMatchObject({ started: false, approval: "needed", machine: "cloud-gpu" });
    expect(posts()).toHaveLength(0);
    expect((await ledger()).rentedMachines).toHaveLength(0);
    expect((await run({ workflow: "z-image-turbo", name: "s1", inputs: { prompt: "x" }, approvedUsd: asked.details.cap.usd })).error).toBe(false);
    expect(posts()).toHaveLength(1);
    // A fixed workstation named by the call: its server, $0, no machine rented.
    const fixed = await run({ machine: "gpu-box", workflow: "z-image-turbo", batch: [{ name: "s2", inputs: { prompt: "y" } }, { name: "s3", inputs: { prompt: "z" } }] });
    expect(fixed.error, fixed.text).toBe(false);
    expect(fixed.text).toMatch(/^✅ 2 of 2 run\(s\) on gpu-box, \$0/);
    expect(posts()).toHaveLength(1);
    expect(json(join(dir, "assets", "images", "s2.png.comfyui.json")).machine).toMatchObject({ machine: "gpu-box", via: "url" });
  });

  it("a machine without the comfyui role is refused before anything starts", async () => {
    writeFileSync(join(root, ".render", "machines.json"), JSON.stringify({
      machines: { "cloud-cpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 40, maxPerHour: 1 }, roles: { "heavy-gpu": {} } } },
    }));
    const r = await run({ ...BATCH, machine: "cloud-cpu" });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/cloud-cpu has no comfyui role/);
    expect(posts()).toHaveLength(0);
  });
});
