// ---------------------------------------------------------------------------
// pva_run_job: a declared job's batch on any executor (ADR-0057, phase 2b-3)
// ---------------------------------------------------------------------------
// No real machine and no real cloud: every "machine" is a local POSIX shell
// with a home of its own (so its ~/.sergio-jobs is a temporary folder), the
// fixed workstation is reached through a fake ssh, and the rented one is
// started and deleted by @av/machines' fake RunPod. The scripts, tar
// streams, lanes and pull are the real ones. Machine names are made up.
// Skipped where no bash with GNU tar is found.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { load as loadYaml } from "js-yaml";
import { defaultJobShell, localShellExec, parseJob, TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { setMachineDeps } from "../src/machines.js";
import { findJob, jobPlan, registerJobTools, resolveJobExecutor, setJobDeps, waitForJobRun, STUDIO_JOBS_DIR } from "../src/job-tools.js";

const shell = defaultJobShell();
const usable = spawnSync(shell, ["-c", "tar --version && seq 1 2 && stat -c %s /dev/null"], { encoding: "utf-8" }).status === 0;
const UNIT = { channel: "chan", series: "ser", episode: "ep1" };
// Real shells and tar streams: a few seconds each here, more when the whole suite runs at once.
vi.setConfig({ testTimeout: 60_000 });

let root: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
let homes: Map<string, string>;
let calls: { destination: string; command: string }[];
let locks: { taken: number; released: number };
const saved: Record<string, string | undefined> = {};

const MACHINES = {
  machines: {
    "cloud-box": {
      provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1 },
      roles: { "heavy-cpu": {}, "heavy-gpu": {} },
    },
    desk: { ssh: "desk", roles: { "heavy-cpu": {}, "heavy-gpu": { gpuLock: "/tmp/sergio-gpu.lock" } } },
    "render-only": { ssh: "render-only", roles: { remotion: {} } },
  },
};

const JOB = `
name: shout
role: heavy-cpu
planner: { unit: shout-line, amount: lines }
estimate: { startSeconds: 120, unitSeconds: 6 }
params:
  text: { required: true }
  lines: { default: 1 }
kitRoot: ".."
install:
  kit: [tools/up.sh]
  run: ["echo made > made.txt"]
  check: "test -f {{env}}/made.txt"
inputs: ["{{text}}"]
command: |
  bash {{kit}}/tools/up.sh {{text}} > {{out}}/{{id}}.txt
  echo part > {{out}}/part.bin
outputs: ["*.txt", { glob: "part.bin", keep: false }]
parallelism: { processes: 2 }
final:
  output: "{{id}}-final.txt"
  command: "cat part.bin {{output}}/{{id}}.txt > {{final}}"
`;

function write(rel: string, body: string): string {
  const file = join(root, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, body);
  return file;
}

/** One local shell per destination, each with its own home: separate "machines". The GPU lock answers as flock would. */
function machinesExec(): Exec {
  return async (destination, command, input = {}) => {
    calls.push({ destination, command });
    clock += 1000;
    if (command.includes("flock -x")) {
      locks.taken++;
      (input.stdout as Writable).write("locked\n");
      await new Promise<void>((done) => {
        const stdin = input.stdin as NodeJS.ReadableStream;
        stdin.on("end", () => done());
        stdin.resume();
      });
      locks.released++;
      (input.stdout as Writable).end();
      return { code: 0, stdout: "", stderr: "" };
    }
    let home = homes.get(destination);
    if (!home) homes.set(destination, (home = mkdtempSync(join(tmpdir(), `pva-job-${destination.replace(/[^a-z0-9]/gi, "")}-`))));
    return localShellExec(shell, { ...process.env, HOME: home })(destination, command, input);
  };
}

const tools = () => {
  const map = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
  registerJobTools({ registerTool: (t: { name: string }) => map.set(t.name, t as never) } as never);
  return map.get("pva_run_job")!;
};
const units = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `u${i + 1}`, dir: "chan/ser/episodes/ep1", outputDir: "chan/ser/episodes/ep1/output", params: { text: `in${i + 1}.txt` } }));
const runsLeft = (destination: string) => {
  const home = homes.get(destination);
  const dir = home ? join(home, ".sergio-jobs", "runs") : "";
  return home && existsSync(dir) ? readdirSync(dir) : [];
};
const leaseFiles = () => {
  const dir = join(root, ".render", "leases");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-jobs-"));
  for (const name of ["AVG_MACHINES", "AVG_LIBRARY_ROOT"]) saved[name] = process.env[name];
  delete process.env.AVG_MACHINES;
  process.env.AVG_LIBRARY_ROOT = root;
  write(".render/machines.json", JSON.stringify(MACHINES));
  write("chan/kits/talk/jobs/shout.job.yaml", JOB);
  write("chan/kits/talk/tools/up.sh", "tr a-z A-Z < \"$1\"\n");
  for (let i = 1; i <= 4; i++) write(`chan/ser/episodes/ep1/in${i}.txt`, `line ${i}`);
  clock = Date.parse("2026-11-29T10:00:00Z");
  homes = new Map();
  calls = [];
  locks = { taken: 0, released: 0 };
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  const exec = machinesExec();
  setMachineDeps({
    exec, pool: new TunnelPool(),
    rent: {
      deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0, now: () => clock,
      signals: new EventEmitter() as EventEmitter & SignalSource,
    },
  });
  setJobDeps({ localExec: (d, c, i) => exec("local", c, i), pollSeconds: 0.2, studioJobsDir: join(root, "studio-jobs"), newRunId: (() => { let n = 0; return () => `run-${++n}`; })() });
});

afterEach(() => {
  setMachineDeps();
  setJobDeps();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
  for (const home of homes.values()) rmSync(home, { recursive: true, force: true });
});

describe("declarations: found by name, checked", () => {
  it("finds a kit's job by name, then the studio's; two of one name or a path outside the library are errors", () => {
    expect(findJob(root, "shout")).toMatchObject({ from: "channel", job: { name: "shout", role: "heavy-cpu" } });
    expect(findJob(root, "shout", "chan").file).toBe(join(root, "chan", "kits", "talk", "jobs", "shout.job.yaml"));
    expect(findJob(root, "chan/kits/talk/jobs/shout.job.yaml").from).toBe("path");
    expect(() => findJob(root, "../elsewhere/x.job.yaml")).toThrow(/outside the library/);
    write("studio-jobs/hello.job.yaml", "name: hello\nrole: heavy-cpu\ninputs: []\ncommand: echo hi > {{out}}/hi.txt\noutputs: ['*.txt']\n");
    expect(findJob(root, "hello").from).toBe("studio");
    write("chan/jobs/shout.job.yaml", JOB);
    expect(() => findJob(root, "shout")).toThrow(/2 jobs are called shout/);
    expect(() => findJob(root, "nothing")).toThrow(/no job called nothing/);
  });

  it("the reference declarations shipped with the studio are valid jobs", () => {
    const read = (f: string) => parseJob(loadYaml(readFileSync(join(STUDIO_JOBS_DIR, f), "utf-8")), f);
    const lp = read("liveportrait-video.job.yaml");
    expect(lp).toMatchObject({ role: "heavy-gpu", planner: { unit: "liveportrait-video-second", amount: "seconds" }, inputs: ["{{source}}", "{{driving}}"] });
    const ace = read("examples/ace-songs.job.yaml");
    expect(ace).toMatchObject({ role: "heavy-gpu", planner: { unit: "ace-song" }, parallelism: { processes: 2 } });
    expect(ace.install.services[0]).toMatchObject({ name: "comfyui", timeoutSeconds: 300 });
    const long = read("examples/vape-long.job.yaml");
    expect(long).toMatchObject({ role: "heavy-cpu", planner: { unit: "cpu-long-video-minute", amount: "minutes" }, parallelism: { processes: 1 } });
    expect(long.outputs[0]).toMatchObject({ stream: "listed", list: "parts/muto_done.txt", keep: false, remove: true });
    expect(long.final?.output).toBe("{{id}}-lungo.mp4");
  });
});

describe.skipIf(!usable)("where a batch runs", () => {
  it("with no executor and no default, nothing runs: the plan comes back, every executor with time and cost", async () => {
    const answer = await tools().execute("1", { job: "shout", units: units(4).map((u) => ({ ...u, params: { ...u.params, lines: 10 } })) });
    expect(answer.details).toMatchObject({ ran: false, job: "shout", units: 4 });
    const plan = answer.details.plan;
    expect(plan.units).toBe(40);
    // the rented machine at its cap from the job's own guess: 120 s + 40 × 6 s at $1/h
    expect(plan.options).toEqual([{ executor: "cloud-box", kind: "rented", seconds: 360, cost: 0.1, basis: "estimate" }]);
    expect(plan.unmeasured.map((u: { executor: string }) => u.executor)).toEqual(["local", "desk"]);
    expect(calls).toEqual([]);
    expect(rp.pods.size).toBe(0);

    // after one run here, this machine is measured, free, and cheapest
    await tools().execute("2", { job: "shout", units: units(2), executor: "local", wait: true });
    const after = jobPlan(root, findJob(root, "shout").job, 40);
    expect(after.plan.cheapest).toMatchObject({ executor: "local", kind: "here", cost: 0, source: "measured" });
  });

  it("the default executor: the job's name in the series' settings, then its role; a machine without the role is refused", () => {
    const job = findJob(root, "shout").job;
    expect(resolveJobExecutor(root, job, undefined, UNIT)).toEqual({ from: null });
    write(".render/executors.json", JSON.stringify({ executors: { "heavy-cpu": "desk" } }));
    expect(resolveJobExecutor(root, job, undefined, UNIT)).toMatchObject({ executor: { kind: "fixed", name: "desk" }, from: "library" });
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "executors:\n  shout: cloud-box\n");
    expect(resolveJobExecutor(root, job, undefined, UNIT)).toMatchObject({ executor: { kind: "rented", name: "cloud-box" }, from: "series" });
    expect(resolveJobExecutor(root, job, "local", UNIT)).toMatchObject({ executor: { kind: "here" }, from: "call" });
    expect(() => resolveJobExecutor(root, job, "render-only")).toThrow(/has no heavy-cpu role/);
    expect(() => resolveJobExecutor(root, job, "nowhere")).toThrow(/there is no machine "nowhere"/);
  });

  it("here: the batch runs side by side, results land without overwriting, the final step runs here, intermediates go", async () => {
    write("chan/ser/episodes/ep1/output/u1.txt", "already here");
    const answer = await tools().execute("1", { job: "shout", units: units(3), executor: "local", wait: true });
    const outcome = answer.details.outcome;
    expect(answer.details.state).toBe("done");
    expect(outcome).toMatchObject({ executor: "local", kind: "here", ok: 3, failed: 0, lanes: { processes: 2 } });
    const out = join(root, "chan", "ser", "episodes", "ep1", "output");
    expect(readFileSync(join(out, "u1.txt"), "utf-8")).toBe("already here");
    expect(readFileSync(join(out, "u1-2.txt"), "utf-8").trim()).toBe("LINE 1");
    expect(readFileSync(join(out, "u2-final.txt"), "utf-8").replace(/\r/g, "")).toBe("part\nLINE 2");
    expect(outcome.units[2].final).toEqual({ ok: true, file: join(out, "u3-final.txt") });
    expect(existsSync(join(root, ".render", "job-runs", "run-1", "staging"))).toBe(false);
    expect(JSON.parse(readFileSync(join(root, ".render", "executor-measurements.json"), "utf-8")).runs[0]).toMatchObject({ executor: "local", job: "shout-line", kind: "here", units: 3 });
    expect(runsLeft("local")).toEqual([]);
  });

  it("a fixed workstation over ssh: its GPU lock held for a GPU job, the run's folder removed there, nothing installed on its system", async () => {
    write("chan/kits/talk/jobs/glow.job.yaml", JOB.replace("name: shout", "name: glow").replace("role: heavy-cpu", "role: heavy-gpu"));
    const answer = await tools().execute("1", { job: "glow", units: units(2), executor: "desk", wait: true });
    expect(answer.details.outcome).toMatchObject({ executor: "desk", kind: "fixed", ok: 2 });
    expect(locks).toEqual({ taken: 1, released: 1 });
    expect(calls.filter((c) => !c.command.includes("flock")).every((c) => c.destination === "desk" || c.destination === "local")).toBe(true);
    expect(calls.some((c) => c.destination === "desk" && c.command.includes("install.sh"))).toBe(true);
    expect(calls.some((c) => c.command.includes("apt-get"))).toBe(false);
    expect(runsLeft("desk")).toEqual([]);
    expect(rp.pods.size).toBe(0);
  });
});

describe.skipIf(!usable)("on a rented machine: one budgeted door, always deleted", () => {
  it("runs the batch, deletes the machine, and settles its real cost in the episode's ledger", async () => {
    const answer = await tools().execute("1", { job: "shout", units: units(4), executor: "cloud-box", ...UNIT, wait: true });
    const outcome = answer.details.outcome;
    expect(outcome).toMatchObject({ executor: "cloud-box", kind: "rented", ok: 4, rented: { machine: "cloud-box", provider: "runpod", type: "GPU-A", ledger: "chan/ser/ep1" } });
    expect(answer.details.estimate).toMatch(/^cloud-box: about 144 s \(start 120 s \+ 4 shout-line 24 s, assumed\), at most \$0\.040/);
    expect(rp.pods.size).toBe(1);
    expect([...rp.pods.values()][0]!.deleted).toBe(true);
    expect(leaseFiles()).toEqual([]);
    const budget = await readBudget(episodePath(root, "chan", "ser", "ep1"));
    expect(budget.rentedMachines).toHaveLength(1);
    expect(budget.rentedMachines[0]).toMatchObject({
      status: "settled", basis: "provider",
      detail: { kind: "rented-machine", machine: "cloud-box", job: "shout", units: 4, unitName: "shout-line", unit: "chan/ser/ep1", ok: true },
    });
    expect(budget.spentMicros).toBe(Math.round(outcome.rented.cost * 1e6));
    // results were brought back; the measurement for the planner and the next estimate are this installation's
    expect(readFileSync(join(root, "chan", "ser", "episodes", "ep1", "output", "u4.txt"), "utf-8").trim()).toBe("LINE 4");
    expect(JSON.parse(readFileSync(join(root, ".render", "rented-speeds.json"), "utf-8")).machines["cloud-box"].shout.runs).toBe(1);
  });

  it("in the background by default: a runId at once, its status when it is done", async () => {
    const tool = tools();
    const started = await tool.execute("1", { job: "shout", units: units(2), executor: "cloud-box", ...UNIT });
    expect(started.details).toMatchObject({ started: true, runId: "run-1", executor: "cloud-box", kind: "rented" });
    await waitForJobRun("run-1");
    const status = await tool.execute("2", { action: "status", runId: "run-1" });
    expect(status.details).toMatchObject({ runId: "run-1", state: "done", outcome: { ok: 2 } });
    expect(status.details.log.some((l: string) => l.startsWith("estimate: cloud-box"))).toBe(true);
    expect(JSON.parse(readFileSync(join(root, ".render", "job-runs", "run-1", "run.json"), "utf-8")).state).toBe("done");
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
  });

  it("an install that fails: the machine is deleted, what it cost is recorded, and the run says so", async () => {
    write("chan/kits/talk/jobs/broken.job.yaml", JOB.replace("name: shout", "name: broken").replace('check: "test -f {{env}}/made.txt"', 'check: "false"'));
    await expect(tools().execute("1", { job: "broken", units: units(1), executor: "cloud-box", ...UNIT, wait: true }))
      .rejects.toThrow(/the install failed.*check failed.*\(cloud-box was deleted after \d+ s; it cost/s);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(leaseFiles()).toEqual([]);
    const budget = await readBudget(episodePath(root, "chan", "ser", "ep1"));
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", detail: { ok: false, job: "broken" } });
  });

  it("an estimate past the budget is refused before any machine starts", async () => {
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 10000\n");
    await expect(tools().execute("1", { job: "shout", units: units(4), executor: "cloud-box", ...UNIT })).rejects.toThrow(/past its \$0\.01 budget.*nothing was started/);
    expect(rp.pods.size).toBe(0);
    expect(calls).toEqual([]);
  });
});
