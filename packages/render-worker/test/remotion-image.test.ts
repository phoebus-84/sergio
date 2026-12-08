// The Remotion engine on a rented machine: its image recipe (built through
// @av/machines' buildImage against the fake AWS CLI, never a real cloud), the
// tuning sized on real CPUs, a machine just started readied from an image or
// from nothing, and a shared render on an engine reached its own way (a
// rented machine's port and known-hosts file). Machine names are made up.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { RenderTimelineOptions } from "@av/remotion-composer";
import { buildImage, ensureImage, parseMachines, recipeFingerprint, type SignalSource } from "@av/machines";
import { fakeAws, noSleep } from "@av/machines/testing/cloud-fakes";
import type { Git } from "../src/code-sync.js";
import { DEFAULT_REPO_ROOT } from "../src/remote.js";
import {
  checkEngineVersion, ENGINE_TMPDIR, engineTuning, prepareRentedEngine, realCpus, REMOTION_RECIPE, REMOTION_RECIPE_FILES, remotionRecipe, tuneCommand,
} from "../src/remotion-image.js";
import { sharedRenderer } from "../src/shared.js";
import type { Exec } from "../src/ssh.js";
import { fakeDraw, fakeEngine, fakeRender, sha256, tempDir, version } from "./helpers.js";

const SHA = "d".repeat(40);
const signals: SignalSource = { on: () => undefined, off: () => undefined, listenerCount: () => 0 };

function recordingGit(): Git & { calls: string[][] } {
  const calls: string[][] = [];
  const git = ((args: readonly string[]) => {
    calls.push([...args]);
    return args[0] === "rev-parse" ? { code: 0, stdout: `${SHA}\n`, stderr: "" } : { code: 0, stdout: "", stderr: "" };
  }) as Git & { calls: string[][] };
  git.calls = calls;
  return git;
}

test("tuning: half the real CPUs as tabs and as many browsers (48/48 on 96 vCPU); a role's own numbers win", () => {
  assert.deepEqual(engineTuning(96), { concurrency: 48, browsers: 48, tmpdir: ENGINE_TMPDIR });
  assert.deepEqual(engineTuning(1), { concurrency: 1, browsers: 1, tmpdir: ENGINE_TMPDIR });
  assert.deepEqual(engineTuning(96, { concurrency: 40 }), { concurrency: 40, browsers: 40, tmpdir: ENGINE_TMPDIR });
  assert.deepEqual(engineTuning(96, { browsers: 64 }), { concurrency: 48, browsers: 48, tmpdir: ENGINE_TMPDIR }, "never more browsers than tabs");
  assert.equal(ENGINE_TMPDIR.startsWith("/dev/shm/"), true);
});

test("real CPUs: the machine's count, a failure said", async () => {
  assert.equal(await realCpus(async () => ({ code: 0, stdout: "96\n", stderr: "" }), "m"), 96);
  // a container: nproc says the host's 48; its share is the quota (v1 or v2) or the cpuset, the smallest wins
  assert.equal(await realCpus(async () => ({ code: 0, stdout: "cores=48\ncpuset=0-5\n", stderr: "" }), "m"), 6);
  assert.equal(await realCpus(async () => ({ code: 0, stdout: "cores=128\nquota=25\ncpuset=0-47\n", stderr: "" }), "m"), 25);
  assert.equal(await realCpus(async () => ({ code: 0, stdout: "cores=48\nquota=8\ncpuset=0,2,4-7\n", stderr: "" }), "m"), 6);
  await assert.rejects(realCpus(async () => ({ code: 127, stdout: "", stderr: "nproc: not found" }), "m"), /could not count m's CPUs: nproc: not found/);
});

test("the tuning replaces earlier tuning in .engine/env.sh and keeps the rest", { skip: spawnSync("bash", ["-c", "true"]).status !== 0 && "no bash" }, () => {
  const repo = tempDir("rw-tune-");
  mkdirSync(path.join(repo, ".engine"));
  const env = path.join(repo, ".engine", "env.sh");
  writeFileSync(env, "export PATH=\"/x:$PATH\"\nexport AVG_RENDER_CONCURRENCY=12\nexport AVG_CHROMIUM_GL=angle\nexport AVG_RENDER_BROWSERS=6\n");
  const run = spawnSync("bash", ["-c", tuneCommand(repo.replace(/\\/g, "/"), engineTuning(96))], { encoding: "utf-8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(env, "utf-8").replace(/\r/g, ""), [
    "export PATH=\"/x:$PATH\"", "export AVG_CHROMIUM_GL=angle",
    "export AVG_RENDER_CONCURRENCY=48", "export AVG_RENDER_BROWSERS=48", `export AVG_ENGINE_TMPDIR=${ENGINE_TMPDIR}`, "",
  ].join("\n"));
});

test("an engine's version passes only with no pin mismatch and the browser installed", () => {
  checkEngineVersion(version(), "e");
  assert.throws(() => checkEngineVersion(version({ mismatches: ["node is v22, engine.env pins 24.20.0"] }), "e"), /node is v22/);
  assert.throws(() => checkEngineVersion(version({ browser: false }), "e"), /browser is not installed/);
});

/** A rented builder's shell: engine.sh version answers as the fake says, every other command succeeds. */
function builderShell(answer = version()) {
  const commands: string[] = [];
  const exec: Exec = async (_d, command) => {
    if (command !== "true") commands.push(command);
    if (command.includes("REAL_CPUS") || command.includes("nproc")) return { code: 0, stdout: "96\n", stderr: "" };
    if (/engine\.sh version$/.test(command)) return { code: 0, stdout: `${JSON.stringify(answer)}\n`, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  return { exec, commands };
}

const MACHINES = parseMachines({
  machines: {
    "cloud-render": {
      provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", zones: "auto", image: "auto", region: "us-east-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 2 },
      roles: { remotion: {} },
    },
  },
});

function awsSetup(answer = version()) {
  const dir = tempDir("rw-image-");
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "us-east-1a": 1.22, "us-east-1b": 1.53 });
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const shell = builderShell(answer);
  const exec: Exec = async (d, c, i) => {
    clock += 30_000;
    return shell.exec(d, c, i);
  };
  const git = recordingGit();
  const options = {
    machines: MACHINES, machine: "cloud-render", record: path.join(dir, "images.json"), root: DEFAULT_REPO_ROOT,
    stateDir: path.join(dir, "leases"), publicKey: "ssh-ed25519 AAAA test",
    deps: { run: ec2.run, sleep: noSleep }, now: () => clock, ssh: () => exec, sshIntervalMs: 0, signals,
    // a test's own installation id, never this computer's (kept in the user's state directory)
    installation: "inst-test",
  };
  return { ec2, shell, git, options, leases: () => (existsSync(options.stateDir) ? readdirSync(options.stateDir).filter((f) => f.endsWith(".json")) : []) };
}

test("the Remotion image: built on a clean c8a from the base image, engine installed and tuned, verified, imaged WITH reboot, recorded, builder deleted", async () => {
  const t = awsSetup();
  const recipe = remotionRecipe({ git: t.git });
  assert.equal(recipe.name, REMOTION_RECIPE);
  assert.deepEqual(recipe.warmUp, ["~/sergio/node_modules", "~/sergio/.engine"]);
  const fp = recipeFingerprint(recipe, DEFAULT_REPO_ROOT);
  assert.equal(fp, recipeFingerprint({ fingerprint: { files: [...REMOTION_RECIPE_FILES] } }, DEFAULT_REPO_ROOT), "fingerprint = setup.sh + engine.env");

  // asked first: ensureImage only says what building would take and cost
  const asked = ensureImage({ machines: MACHINES, machine: "cloud-render", recipe, record: t.options.record, root: DEFAULT_REPO_ROOT, estimate: { pricePerGbMonth: 0.05 } });
  assert.equal(asked.action, "build");
  if (asked.action !== "build") return;
  assert.deepEqual(asked.estimate, { seconds: 900, cost: { build: 0.5, monthly: 0.4 } });
  assert.equal(t.ec2.calls.filter((c) => c[2] === "run-instances").length, 0, "ensureImage starts nothing");

  const built = await buildImage({ ...t.options, recipe, commit: SHA.slice(0, 7) });
  assert.equal(built.status, "built");
  if (built.status !== "built") return;
  const create = t.ec2.calls.find((c) => c[2] === "create-image")!;
  assert.ok(create.includes("--reboot") && !create.includes("--no-reboot"), "create-image WITH reboot");
  // the engine from nothing over the builder's port and known-hosts file, then its tuning, then the check
  const push = t.git.calls.find((c) => c[0] === "push")!;
  assert.match(push[2]!, /^ssh:\/\/ubuntu@198\.51\.100\.7:22\/~\/sergio$/);
  const order = t.shell.commands;
  assert.ok(order.findIndex((c) => c.includes("SETUP_ROLE=remotion bash packages/render-worker/setup.sh")) >= 0);
  const tune = order.findIndex((c) => c.includes("export AVG_RENDER_CONCURRENCY=48") && c.includes("export AVG_RENDER_BROWSERS=48") && c.includes(`AVG_ENGINE_TMPDIR=${ENGINE_TMPDIR}`));
  assert.ok(tune > 0, "tuned on 96 CPUs: 48 tabs, 48 browsers, temporary files in RAM");
  assert.ok(order.findIndex((c) => /engine\.sh version$/.test(c)) > tune, "verified after the install and the tuning");
  assert.equal(built.record.recipe, "remotion");
  assert.equal(built.record.fingerprint, fp);
  assert.equal(built.record.place, "us-east-1");
  assert.equal([...t.ec2.instances.values()].every((i) => i.state === "terminated"), true, "the builder is deleted");
  assert.deepEqual(t.leases(), []);
  // now the record matches: the next start uses it
  assert.equal(ensureImage({ machines: MACHINES, machine: "cloud-render", recipe, record: t.options.record, root: DEFAULT_REPO_ROOT, estimate: { pricePerGbMonth: 0.05 } }).action, "use");
});

test("the Remotion image is not taken when the engine does not match engine.env: no image, builder deleted", async () => {
  const t = awsSetup(version({ mismatches: ["ffmpeg is \"missing\", engine.env pins n9.0.2"] }));
  await assert.rejects(buildImage({ ...t.options, recipe: remotionRecipe({ git: t.git }) }), /ffmpeg is "missing"/);
  assert.equal(t.ec2.calls.filter((c) => c[2] === "create-image").length, 0);
  assert.equal([...t.ec2.instances.values()].every((i) => i.state === "terminated"), true);
  assert.deepEqual(t.leases(), []);
});

function startedShell(answers: { engine: "answers" | "missing" | "mismatch" }) {
  const commands: string[] = [];
  const exec: Exec = async (_d, command) => {
    commands.push(command);
    if (command.includes("nproc")) return { code: 0, stdout: "96\n", stderr: "" };
    if (/engine\.sh version$/.test(command)) {
      if (answers.engine === "missing") return { code: 127, stdout: "", stderr: "engine.sh: No such file or directory" };
      return { code: 0, stdout: `${JSON.stringify(version(answers.engine === "mismatch" ? { mismatches: ["bun is 1.1.0, engine.env pins 1.2.0"] } : {}))}\n`, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  return { exec, commands };
}

const TARGET = { name: "cloud-render", destination: "ubuntu@198.51.100.7", repo: "~/sergio", port: 22, knownHostsFile: "C:/lib/.render/leases/x.known_hosts" };

test("a machine from a matching image: the disk warmed in the background, no install, the tuning written", async () => {
  const s = startedShell({ engine: "answers" });
  const installs: unknown[] = [];
  const ready = await prepareRentedEngine({
    exec: s.exec, target: TARGET, image: { source: "recorded" },
    bootstrap: async (o) => (installs.push(o), { sha: SHA, seconds: 1 }),
  });
  assert.equal(ready.installed, undefined);
  assert.deepEqual(installs, []);
  assert.deepEqual(ready.tuning, { concurrency: 48, browsers: 48, tmpdir: ENGINE_TMPDIR });
  assert.equal((await ready.warm).ok, true);
  assert.ok(s.commands.some((c) => c.includes("find ~/'node_modules'") || (c.includes("node_modules") && c.includes("xargs"))), "node_modules read once");
  assert.ok(s.commands.some((c) => c.includes(".engine") && c.includes("xargs")), ".engine read once");
});

test("a machine from the base image, a stale image or an engine that does not answer: installed (or updated) at start, then tuned", async () => {
  for (const [image, engine, said] of [
    [{ source: "base" as const }, "answers" as const, /no prepared image/],
    [undefined, "answers" as const, /no prepared image/],
    [{ source: "recorded" as const, stale: true }, "answers" as const, /another setup\.sh or engine\.env/],
    [{ source: "recorded" as const }, "missing" as const, /did not answer/],
    [{ source: "declared" as const }, "mismatch" as const, /differs from engine\.env/],
  ]) {
    const s = startedShell({ engine });
    const installs: { role: string; target: { port?: number; knownHostsFile?: string } }[] = [];
    const ready = await prepareRentedEngine({
      exec: s.exec, target: TARGET, ...(image ? { image } : {}),
      bootstrap: async (o) => (installs.push(o as never), { sha: SHA, seconds: 1 }),
    });
    assert.match(ready.installed ?? "", said);
    assert.equal(installs.length, 1);
    assert.equal(installs[0]!.role, "remotion");
    assert.equal(installs[0]!.target.port, 22);
    assert.equal(installs[0]!.target.knownHostsFile, TARGET.knownHostsFile);
    assert.ok(s.commands.some((c) => c.includes("export AVG_RENDER_CONCURRENCY=48")));
  }
});

test("a shared render on an engine reached its own way: its Exec, port and known-hosts file, assembled there", async () => {
  const root = tempDir("rw-own-");
  const ep = path.join(root, "ch", "series", "ep1");
  mkdirSync(path.join(ep, "media"), { recursive: true });
  const img = Buffer.from("image bytes");
  writeFileSync(path.join(ep, "media", "a.png"), img);
  const options: RenderTimelineOptions = {
    timeline: { durationInFrames: 90, fps: 30, assets: { img: { path: "media/a.png", hash: sha256(img), kind: "image" } } },
    assetRoot: ep, sharedRoots: [], kits: [], outputPath: path.join(ep, "out.mp4"), cacheDir: path.join(ep, ".cache", "remotion"),
  };
  const engine = fakeEngine({ name: "cloud-render" });
  const git = recordingGit();
  const never: Exec = async (d) => {
    throw new Error(`the default SSH reached ${d}`);
  };
  const result = await sharedRenderer({
    key: "ch/series/ep1", exec: never, git, peers: [], config: {}, env: {},
    hosts: ["cloud-render"], assembleOn: "cloud-render",
    engines: { "cloud-render": { target: TARGET, exec: engine.exec } },
    draw: fakeDraw("local"), renderLocal: fakeRender,
  })(options);
  assert.equal(result.engine.host, "cloud-render");
  assert.equal(result.engine.assembler, "cloud-render");
  assert.equal(engine.renders.length, 1, "assembled on the rented engine");
  assert.ok(existsSync(path.join(ep, "out.mp4")), "the video came back");
  assert.ok(engine.calls.every((c) => c.destination === TARGET.destination));
  assert.deepEqual(git.calls.find((c) => c[0] === "push")!.slice(0, 3), ["push", "--quiet", "ssh://ubuntu@198.51.100.7:22/~/sergio"]);
});
