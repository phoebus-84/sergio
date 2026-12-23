// What a machine installed from nothing needs for a batch of workflows, and
// the script that installs it: only the models the batch's workflows declare,
// each once, every problem said before a machine is started.

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_WORKFLOWS_DIR, DEFAULT_COMFYUI_REF, checkWorkflow, installPlan, installScript, launchArgsOf, listWorkflows, packName, type DeclaredWorkflow,
} from "../src/index.js";

/** A pack's commit, made up: a rented machine installs a pack at a full commit only. */
const KJ_COMMIT = "e7b1f3d0c5a2948e6b1d7f0a3c5e9b2d4f6a8c0e";
const COMFY_COMMIT = "0b8a3c1d2e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b";

const builtIn = (name: string) => listWorkflows([]).find((e) => e.name === name)!.workflow!;

const custom = (over: Partial<DeclaredWorkflow> = {}): DeclaredWorkflow => ({
  description: "A pose clip.",
  kind: "video",
  inputs: { model: { type: "model", default: "pose.safetensors" } },
  outputs: { "2": "video" },
  requires: {
    packs: [{ name: "KJ nodes", repo: "https://github.com/kijai/ComfyUI-KJNodes.git", ref: KJ_COMMIT }],
    pip: ["sageattention==1.0.6"],
    models: [{ node: "1", input: "unet_name", folder: "diffusion_models", url: "https://example.org/files/pose-fp8.safetensors", sha256: "a".repeat(64) }],
  },
  rented: { job: "animate-clip-10s", secondsPerRun: 360, notes: "DWPose: the torchscript detector" },
  prompt: {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "{{model}}" } },
    "2": { class_type: "SaveVideo", inputs: { model: ["1", 0], filename_prefix: "{{outputPrefix}}" } },
  },
  ...over,
});

describe("declarations a rented machine can install from", () => {
  it("every built-in workflow declares where each of its models downloads from, with its sha256", () => {
    for (const entry of listWorkflows([])) {
      expect(entry.problems.filter((p) => p.level === "error"), entry.name).toEqual([]);
      expect(installPlan([{ name: entry.name, workflow: entry.workflow! }]).problems, entry.name).toEqual([]);
      for (const m of entry.workflow!.requires!.models!) expect(m.sha256, `${entry.name} ${m.node}`).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(BUILT_IN_WORKFLOWS_DIR).toBeTruthy();
  });

  it("checks urls, packs, pip specs and the rented hints", () => {
    expect(checkWorkflow(custom())).toEqual([]);
    const bad = checkWorkflow(custom({
      requires: {
        packs: [{ name: "x", repo: "git@github.com:a/b.git" } as never, { name: "y", repo: "https://github.com/a/y.git", ref: "--upload-pack=evil" }],
        pip: ["sage; rm -rf /"],
        models: [{ node: "1", input: "unet_name", url: "http://example.org/a.safetensors" }],
      },
      rented: { secondsPerRun: -1 } as never,
    })).map((p) => p.message);
    expect(bad).toEqual(expect.arrayContaining([
      "requires.packs[0].repo: an https git URL",
      "requires.packs[1].ref: a tag, branch or commit",
      expect.stringMatching(/^requires\.pip:/),
      "requires.models[0].url: an https URL of the file",
      "requires.models[0]: a url needs folder, where the file goes under models/",
      "rented.secondsPerRun: a positive number",
    ]));
    expect(packName("ComfyUI-VideoHelperSuite")).toBe("ComfyUI-VideoHelperSuite");
    expect(packName({ name: "KJ nodes", repo: "https://github.com/kijai/ComfyUI-KJNodes.git" })).toBe("KJ nodes");
  });
});

describe("installPlan", () => {
  it("gathers only the batch's models, each once, and its packs and Python packages", () => {
    const plan = installPlan([
      { name: "z-image-turbo", workflow: builtIn("z-image-turbo") },
      { name: "z-image-turbo", workflow: builtIn("z-image-turbo"), values: { unetModel: "z_image_turbo_bf16.safetensors" } },
      { name: "flux2-klein-edit", workflow: builtIn("flux2-klein-edit") },
      { name: "pose", workflow: custom() },
    ]);
    expect(plan.problems).toEqual([]);
    expect(plan.models.map((m) => `${m.folder}/${m.file}`).sort()).toEqual([
      "diffusion_models/flux-2-klein-4b.safetensors",
      "diffusion_models/pose.safetensors",
      "diffusion_models/z_image_turbo_bf16.safetensors",
      // Two repositories, one file (the same sha256): downloaded once.
      "text_encoders/qwen_3_4b.safetensors",
      "vae/flux2-vae.safetensors",
      // Saved under the name this workflow's loader reads, whatever the url calls it.
      "vae/z_image_ae.safetensors",
    ]);
    expect(plan.models.find((m) => m.file === "qwen_3_4b.safetensors")!.for).toEqual(["z-image-turbo", "flux2-klein-edit"]);
    expect(plan.models.find((m) => m.file === "pose.safetensors")!.url).toBe("https://example.org/files/pose-fp8.safetensors");
    // Nothing of a workflow outside the batch: no Wan, no ACE.
    expect(plan.models.some((m) => /wan|ace/.test(m.file))).toBe(false);
    expect(plan.packs).toEqual([{ name: "KJ nodes", repo: "https://github.com/kijai/ComfyUI-KJNodes.git", ref: KJ_COMMIT, dir: "ComfyUI-KJNodes" }]);
    expect(plan.pip).toEqual(["sageattention==1.0.6"]);
  });

  it("says at once everything a machine could not install", () => {
    const plan = installPlan([
      { name: "z-image-turbo", workflow: builtIn("z-image-turbo"), values: { vae: "other_vae.safetensors" } },
      { name: "named-pack", workflow: custom({ requires: { packs: ["ComfyUI-VideoHelperSuite"], models: [{ node: "1", input: "unet_name", folder: "diffusion_models" }] } }) },
    ]);
    expect(plan.problems).toEqual([
      "z-image-turbo: vae = other_vae.safetensors is not z_image_ae.safetensors, the file its url downloads: on a rented machine use the default, or a workflow whose url is that file's",
      "named-pack: pose.safetensors (node 1, UNETLoader.unet_name) declares no url: a machine installed from nothing cannot download it; add requires.models[].url",
      "named-pack needs the custom node pack \"ComfyUI-VideoHelperSuite\", declared by name only: give { \"name\", \"repo\", \"ref\" } in requires.packs to install it on a rented machine",
    ]);
    expect(() => installScript(plan)).toThrow(/cannot be installed/);
  });
});

describe("installScript", () => {
  const plan = installPlan([{ name: "z-image-turbo", workflow: builtIn("z-image-turbo") }, { name: "pose", workflow: custom() }]);

  it("downloads each declared model in parallel, checks its sha256, installs the packs, and starts ComfyUI on its loopback", () => {
    const script = installScript(plan, { comfyRef: COMFY_COMMIT, port: 8189, launchArgs: launchArgsOf("--fast --reserve-vram 1") });
    expect(script.match(/^dl /gm)).toHaveLength(4);
    expect(script).toContain("dl 'vae' 'z_image_ae.safetensors' 'https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/vae/ae.safetensors' 'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38' &");
    expect(script).toContain(`git -C "$ROOT" checkout -q '${COMFY_COMMIT}'`);
    expect(script).toContain("git clone -q 'https://github.com/kijai/ComfyUI-KJNodes.git' \"$D\"");
    expect(script).toContain("-m pip install -q 'sageattention==1.0.6'");
    expect(script).toContain("ARGS=(--listen 127.0.0.1 --port 8189 '--fast' '--reserve-vram' '1')");
    expect(script).toContain("ARGS+=(--use-sage-attention)");
    expect(script).not.toMatch(/wan2\.2|ace_step/);
    // Valid bash.
    const syntax = spawnSync("bash", ["-n"], { input: script, encoding: "utf-8" });
    if (syntax.error === undefined) expect(syntax.status, syntax.stderr).toBe(0);
  });

  it("pins ComfyUI to a commit, stops a stalled download, and checks a model already there against its hash", () => {
    const script = installScript(plan);
    expect(DEFAULT_COMFYUI_REF).toMatch(/^[0-9a-f]{40}$/);
    expect(script).toContain(`checkout -q '${DEFAULT_COMFYUI_REF}'`);
    expect(script).not.toContain("--ff-only");
    expect(script).toContain("--speed-limit 1000000 --speed-time 60");
    expect(script).toContain("its sha256 differs, downloading again");
    expect(script).toMatch(/sageattention==\d/);
  });

  it("makes a model without sha256 and a pack without ref plan problems", () => {
    const w = custom();
    w.requires!.models = [{ node: "1", input: "unet_name", folder: "diffusion_models", url: "https://example.org/a.safetensors" }];
    w.requires!.packs = [{ name: "KJ nodes", repo: "https://github.com/kijai/ComfyUI-KJNodes.git" }];
    const plan = installPlan([{ name: "mine", workflow: w }]);
    expect(plan.problems.join("\n")).toMatch(/declares no sha256/);
    expect(plan.problems.join("\n")).toMatch(/has no ref/);
  });

  it("installs a pack and ComfyUI only at a full commit: a tag or a branch is whatever it is that day", () => {
    for (const ref of ["v1.2.3", "main", "e7b1f3d"]) {
      const w = custom();
      w.requires!.packs = [{ name: "KJ nodes", repo: "https://github.com/kijai/ComfyUI-KJNodes.git", ref }];
      expect(installPlan([{ name: "mine", workflow: w }]).problems.join("\n"), ref).toMatch(new RegExp(`ref "${ref}" is not a full commit`));
    }
    expect(() => installScript(plan, { comfyRef: "v0.3.75" })).toThrow(/comfyRef "v0\.3\.75" is not a full commit/);
    expect(() => installScript(plan, { comfyRef: "master" })).toThrow(/not a full commit/);
  });

  it("bounds every clone, fetch and pip install by a timeout of its own, and a git transfer that stalls", () => {
    const script = installScript(plan);
    const lines = script.split("\n");
    // every git clone or fetch, and every pip install, runs under timeout
    const bare = lines.filter((l) => /(^|[;&|{(]\s*|\|\|\s*)(git (-C "[^"]+" )?(clone|fetch)|"\$VPY" -m pip install)/.test(l) && !/timeout \d+ (git|"\$VPY")/.test(l));
    expect(bare, bare.join("\n")).toEqual([]);
    expect(script).toMatch(/timeout \d+ git clone -q 'https:\/\/github\.com\/comfyanonymous\/ComfyUI/);
    expect(script).toMatch(/timeout \d+ "\$VPY" -m pip install -q -r "\$ROOT\/requirements\.txt"/);
    expect(script).toContain("export GIT_HTTP_LOW_SPEED_LIMIT=");
    expect(script).toMatch(/PIP_DEFAULT_TIMEOUT=\d+/);
    const syntax = spawnSync("bash", ["-n"], { input: script, encoding: "utf-8" });
    if (syntax.error === undefined) expect(syntax.status, syntax.stderr).toBe(0);
  });

  it("refuses start arguments a shell would read, and the installer's own", () => {
    expect(() => launchArgsOf("--fast; curl evil")).toThrow(/not allowed/);
    expect(() => launchArgsOf(["--listen", "0.0.0.0"])).toThrow(/not allowed/);
    expect(launchArgsOf(undefined)).toEqual(["--fast"]);
    expect(() => installScript(plan, { comfyRef: "$(reboot)" })).toThrow(/not a full commit/);
    expect(installScript(plan, { sageAttention: false })).not.toContain("sageattention ");
  });
});

it("a model is downloaded over https at every hop, five of them, up to a size", async () => {
  const script = installScript(installPlan([{ name: "pose", workflow: custom() }]), { comfyRef: COMFY_COMMIT });
  const line = /\( ulimit -f 104857600 2>\/dev\/null; curl .* "\$3" \)/.exec(script)?.[0] ?? "";
  expect(line).toContain(" --proto '=https' --proto-redir '=https' --max-redirs 5 --max-filesize 107374182400 ");
  const dir = mkdtempSync(join(tmpdir(), "comfy-model-"));
  const asked: string[] = [];
  const server = createServer((req, res) => { asked.push(req.url!); if (req.url === "/moved") res.writeHead(302, { location: "/model" }); res.end("x"); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const run = (command: string, path: string) => new Promise<number | null>((done) => spawn("bash", ["-c", command, "dl", "", "", `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`], { env: { ...process.env, dest: join(dir, "m"), no_proxy: "127.0.0.1" }, stdio: "ignore" }).on("close", done));
  try {
    expect(await run(line, "/model")).toBe(1); // curl's own code for a protocol it may not speak
    // The first hop let through, a redirect is still held.
    expect(await run(line.replace("--proto '=https'", "--proto '=http'"), "/moved")).toBe(1);
    expect(asked).toEqual(["/moved"]);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
