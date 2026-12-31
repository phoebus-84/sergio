// ---------------------------------------------------------------------------
// pva_run_job: a declared job's batch on any executor (ADR-0060, phase 2b-3)
// ---------------------------------------------------------------------------
// No real machine and no real cloud: every "machine" is a local POSIX shell
// with a home of its own (so its ~/.sergio-jobs is a temporary folder), the
// fixed workstation is reached through a fake ssh, and the rented one is
// started and deleted by @av/machines' fake RunPod. The scripts, tar
// streams, lanes and pull are the real ones. Machine names are made up.
// GNU or BSD (macOS) tar and stat both do; skipped only where no bash 4 or
// later (globstar) with a tar is found.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { hostname } from "node:os";
import { EventEmitter } from "node:events";
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Writable } from "node:stream";
import { load as loadYaml } from "js-yaml";
import { defaultJobShell, localShellExec, parseJob, rentedProblems } from "@av/jobs";
import { TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { moveFile } from "@studio/contracts/src/file-history.mjs";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { setMachineDeps } from "../src/machines.js";
import { stopLease } from "../src/rented-admin.js";
import { batchUnits, findJob, jobPlan, jobRunStatus, registerJobTools, resolveJobExecutor, setJobDeps, waitForJobRun, STUDIO_JOBS_DIR, type JobDeps } from "../src/job-tools.js";

const shell = defaultJobShell();
const usable = spawnSync(shell, ["-c", "tar --version && seq 1 2 && shopt -s globstar"], { encoding: "utf-8" }).status === 0;
const UNIT = { channel: "chan", series: "ser", episode: "ep1" };
/** The operator approved that the test kit's job (a library one) runs its shell here: its final step, or all of it with executor "local". */
const HERE = { approvedLocalShell: true };
/** The operator approved the rented test runs: a cap above their estimates. */
const PAID = { approvedUsd: 1 };
// Real shells and tar streams: a few seconds each here, more when the whole suite runs at once.
vi.setConfig({ testTimeout: 60_000 });

let root: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
let homes: Map<string, string>;
/** By a machine's home, the reading end of the pipe that whatever runs on it holds open. */
let held: Map<string, number>;
let calls: { destination: string; command: string }[];
let locks: { taken: number; released: number };
let currentDeps: JobDeps;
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
  lines: { type: integer, default: 1, min: 1 }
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

/** What a unit of a job does until the test ends: then, and not after some time, it goes on (`machineOff`). */
const UNTIL_THE_END = 'until [ -e "$HOME/end" ]; do sleep 0.05; done';

/** A machine's home, with a pipe that each command there holds open, and all that it starts: it says when nothing runs there any more. */
function newHome(destination: string): string {
  const home = mkdtempSync(join(tmpdir(), `pva-job-${destination.replace(/[^a-z0-9]/gi, "")}-`));
  if (spawnSync("mkfifo", [join(home, "alive")]).status !== 0) throw new Error("this machine makes no named pipe (mkfifo)");
  held.set(home, openSync(join(home, "alive"), constants.O_RDONLY | constants.O_NONBLOCK));
  return home;
}

/**
 * Take a machine away once all that a test started on it has ended. A run that
 * is cancelled stops its shell and no script under it, which on a rented
 * machine go with the machine: here they go on, and would make their folders
 * again while they are removed.
 */
async function machineOff(home: string): Promise<void> {
  writeFileSync(join(home, "end"), "");
  const pipe = held.get(home)!;
  const isAlive = () => {
    try {
      return readSync(pipe, Buffer.alloc(1)) > 0; // nothing: nobody holds the other end
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EAGAIN") return true;
      throw error;
    }
  };
  while (isAlive()) await new Promise((done) => setTimeout(done, 10));
  closeSync(pipe);
  rmSync(home, { recursive: true, force: true });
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
    if (!home) homes.set(destination, (home = newHome(destination)));
    return localShellExec(shell, { ...process.env, HOME: home })(destination, `exec 87>"$HOME/alive"\n${command}`, input);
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
  held = new Map();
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
  currentDeps = { localExec: (d, c, i) => exec("local", c, i), pollSeconds: 0.2, studioJobsDir: join(root, "studio-jobs"), newRunId: (() => { let n = 0; return () => `run-${++n}`; })() };
  setJobDeps(currentDeps);
});

afterEach(async () => {
  setMachineDeps();
  setJobDeps();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await Promise.all([...homes.values()].map(machineOff));
  rmSync(root, { recursive: true, force: true });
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

  it("a studio job's name is the studio's: a library job of the same name runs only by its path, and the answer names both", async () => {
    write("studio-jobs/shout.job.yaml", "name: shout\nrole: heavy-cpu\ninputs: []\ncommand: echo studio > {{out}}/studio.txt\noutputs: ['*.txt']\n");
    expect(findJob(root, "shout")).toMatchObject({ from: "studio", file: join(root, "studio-jobs", "shout.job.yaml"), shadowed: ["chan/kits/talk/jobs/shout.job.yaml"] });
    expect(findJob(root, "shout", "chan")).toMatchObject({ from: "studio", shadowed: ["chan/kits/talk/jobs/shout.job.yaml"] });
    expect(findJob(root, "chan/kits/talk/jobs/shout.job.yaml")).toMatchObject({ from: "path", job: { planner: { unit: "shout-line" } } });
    // the studio's runs here without asking; the answer says which declaration ran and which a bare name does not reach
    const answer = await tools().execute("1", { job: "shout", units: [{ id: "u1", dir: "chan/ser/episodes/ep1" }], executor: "local", wait: true });
    expect(answer.details).toMatchObject({ state: "done", declaration: "studio:shout.job.yaml", declaredBy: "studio", shadowed: ["chan/kits/talk/jobs/shout.job.yaml"] });
    expect(readFileSync(join(root, "chan", "ser", "episodes", "ep1", "output", "studio.txt"), "utf-8").trim()).toBe("studio");
  });

  it("status and cancel take only a runId as runs are named: never a path", async () => {
    write(".render/elsewhere/run.json", JSON.stringify({ runId: "x", job: "shout", executor: "local", state: "done", started: "2026-11-29T10:00:00.000Z", log: [] }));
    for (const runId of ["../elsewhere", "../../x", "/etc/passwd", "a/b", ".hidden", ""]) {
      await expect(tools().execute("1", { action: "status", runId })).rejects.toThrow(/runId|status needs/);
      await expect(tools().execute("2", { action: "cancel", runId })).rejects.toThrow(/runId|cancel needs/);
    }
    expect(() => jobRunStatus(root, "../elsewhere")).toThrow(/runId "\.\.\/elsewhere" is not a run's id/);
  });

  it("the reference declarations shipped with the studio are valid jobs", () => {
    const read = (f: string) => parseJob(loadYaml(readFileSync(join(STUDIO_JOBS_DIR, f), "utf-8")), f);
    const lp = read("liveportrait-video.job.yaml");
    expect(lp).toMatchObject({ role: "heavy-gpu", planner: { unit: "liveportrait-video-second", amount: "seconds" }, inputs: ["{{source}}", "{{driving}}"] });
    // typed params: what counts the planner's units is a number, a choice an enum
    expect(lp.params).toMatchObject({ seconds: { type: "number" }, crop: { type: "enum", values: ["yes", "no"] }, source: { type: "string", required: true } });
    // a kit tool on the CPU, not a studio engine again (those run through their own tools, with `machine`)
    const stills = read("examples/stills.job.yaml");
    expect(stills).toMatchObject({ role: "heavy-cpu", planner: { unit: "stills-video" }, kitRoot: "..", parallelism: { cpusPerProcess: 2 } });
    expect(stills.install).toMatchObject({ apt: ["python3-opencv"], kit: ["tools/stills.py"], services: [], git: [] });
    const long = read("examples/cpu-long.job.yaml");
    expect(long).toMatchObject({ role: "heavy-cpu", planner: { unit: "cpu-long-video-minute", amount: "minutes" }, parallelism: { processes: 1 } });
    expect(long.outputs[0]).toMatchObject({ stream: "listed", list: "parts/done.txt", keep: false, remove: true });
    expect(long.final?.output).toBe("{{id}}-long.mp4");
    // each installs the same bytes every run: commits, a revision, sha256s; so each may run on a rented machine
    for (const job of [lp, stills, long]) expect(rentedProblems(job)).toEqual([]);
    expect(lp.install.run[0]).toMatch(/revision='[0-9a-f]{40}'/);
    expect(long.install.downloads[0]!.url).not.toMatch(/latest/);
  });

  it("a kitRoot that leaves the kit, or a unit folder given absolute or outside the library, is refused", async () => {
    write("chan/kits/talk/jobs/reach.job.yaml", JOB.replace("name: shout", "name: reach").replace('kitRoot: ".."', 'kitRoot: "../../.."'));
    await expect(tools().execute("1", { job: "reach", units: units(1), executor: "local", wait: true })).rejects.toThrow(/kitRoot "\.\.\/\.\.\/\.\." .* leaves .*talk/);
    expect(() => batchUnits(root, [{ id: "u", dir: join(root, "chan") }])).toThrow(/dir ".*" is an absolute path/);
    expect(() => batchUnits(root, [{ id: "u", dir: "/etc" }])).toThrow(/absolute path/);
    expect(() => batchUnits(root, [{ id: "u", dir: "chan", outputDir: "../../out" }])).toThrow(/outside the library/);
    expect(calls).toEqual([]);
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
    await tools().execute("2", { job: "shout", units: units(2), executor: "local", wait: true, ...HERE });
    const after = jobPlan(root, findJob(root, "shout").job, 40);
    expect(after.plan.cheapest).toMatchObject({ executor: "local", kind: "here", cost: 0, source: "measured" });
  });

  it("a library job's shell runs here only once the operator approved it (run here, or a final step); a default that picks local does not approve it", async () => {
    const runsHere = [expect.stringMatching(/install.*command/), expect.stringMatching(/final step/)];
    const asked = await tools().execute("1", { job: "shout", units: units(1), executor: "local", wait: true });
    expect(asked.details).toMatchObject({ ran: false, declaration: "chan/kits/talk/jobs/shout.job.yaml", declaredBy: "library", approval: { localShell: { runsHere } } });
    expect(asked.details.next).toMatch(/bash on this machine.*Show the operator chan\/kits\/talk\/jobs\/shout\.job\.yaml.*approvedLocalShell: true/s);
    expect(calls).toEqual([]);
    expect(existsSync(join(root, ".render", "job-runs"))).toBe(false);
    // the executors setting may choose local, never approve it
    write(".render/executors.json", JSON.stringify({ executors: { shout: "local" } }));
    expect((await tools().execute("2", { job: "shout", units: units(1), wait: true })).details).toMatchObject({ ran: false, approval: { localShell: { runsHere } } });
    // on a fixed workstation only the final step runs here
    const desk = await tools().execute("3", { job: "shout", units: units(1), executor: "desk", wait: true });
    expect(desk.details.approval.localShell.runsHere).toEqual([expect.stringMatching(/final step/)]);
    expect(calls).toEqual([]);
    // nothing of it here: nothing to approve
    write("chan/kits/talk/jobs/plain.job.yaml", JOB.replace("name: shout", "name: plain").replace(/final:[\s\S]*$/, ""));
    expect((await tools().execute("4", { job: "plain", units: units(1), executor: "desk", wait: true })).details).toMatchObject({ state: "done" });
    // approved: it runs, and the answer says what ran here
    const ran = await tools().execute("5", { job: "shout", units: units(1), executor: "local", wait: true, approvedLocalShell: true });
    expect(ran.details).toMatchObject({ state: "done", declaration: "chan/kits/talk/jobs/shout.job.yaml", declaredBy: "library", ranHere: runsHere });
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
    const answer = await tools().execute("1", { job: "shout", units: units(3), executor: "local", wait: true, ...HERE });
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

  it("a name taken by a link, dangling or not, is taken; results that lead out of the library through a link are refused before anything runs (#280)", async () => {
    const outside = mkdtempSync(join(tmpdir(), "pva-job-out-"));
    try {
      const out = join(root, "chan", "ser", "episodes", "ep1", "output");
      mkdirSync(out, { recursive: true });
      symlinkSync(join(outside, "stolen.txt"), join(out, "u1-final.txt"));
      const answer = await tools().execute("1", { job: "shout", units: units(1), executor: "local", wait: true, ...HERE });
      expect(answer.details.outcome.units[0].final).toEqual({ ok: true, file: join(out, "u1-final-2.txt") });
      expect(readdirSync(outside)).toEqual([]);

      symlinkSync(outside, join(root, "chan", "ser", "episodes", "ep1", "linked"));
      await expect(tools().execute("2", { job: "shout", executor: "local", wait: true, ...HERE,
        units: [{ id: "u1", dir: "chan/ser/episodes/ep1", outputDir: "chan/ser/episodes/ep1/linked", params: { text: "in1.txt" } }] })).rejects.toThrow(/outside|link/i);
      expect(readdirSync(outside)).toEqual([]);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it("the final step runs here as a unit's command would: a hostile title and a folder named like shell stay text", async () => {
    const marks = join(root, "marks");
    mkdirSync(marks);
    write("chan/kits/talk/jobs/titled.job.yaml", JOB.replace("name: shout", "name: titled").replace("  lines: { type: integer, default: 1, min: 1 }", "  lines: { type: integer, default: 1, min: 1 }\n  title: { required: true }")
      .replace('command: "cat part.bin {{output}}/{{id}}.txt > {{final}}"', "command: |\n    echo {{title}} > {{final}}\n    echo {{output}} >> {{final}}"));
    const title = `$(touch ${marks}/a) \`touch ${marks}/b\`; touch ${marks}/c\ntouch ${marks}/d 'q' "q"`;
    const outputDir = `chan/ser/episodes/ep1/out $(touch ${marks}/e) 'q'`;
    const answer = await tools().execute("1", {
      job: "titled", executor: "local", wait: true, approvedLocalShell: true,
      units: [{ id: "u1", dir: "chan/ser/episodes/ep1", outputDir, params: { text: "in1.txt", title } }],
    });
    expect(answer.details.state).toBe("done");
    const file = answer.details.outcome.units[0].final.file;
    expect(file).toBe(join(root, outputDir, "u1-final.txt"));
    expect(readFileSync(file, "utf-8")).toBe(`${title}\n${join(root, outputDir).split("\\").join("/")}\n`);
    expect(readdirSync(marks)).toEqual([]);
  });

  it("a final step that calls FFmpeg is given the one the engine starts, and nothing is rented where it does not run", async () => {
    write("chan/kits/talk/jobs/film.job.yaml", JOB.replace("name: shout", "name: film")
      .replace('command: "cat part.bin {{output}}/{{id}}.txt > {{final}}"', "command: |\n    ffmpeg -i part.bin made\n    ffprobe made > {{final}}\n    sh -c 'echo \"$FFMPEG_PATH\"' >> {{final}}"));
    const programs = join(root, "its programs");
    mkdirSync(programs);
    for (const name of ["my-ffmpeg", "my-ffprobe"]) writeFileSync(join(programs, name), `#!/bin/sh\n[ "$1" = -version ] && exit 0\nfor last; do :; done\n[ ${name} = my-ffmpeg ] && echo joined > "$last" || echo "${name} $last"\n`, { mode: 0o755 });
    try {
      vi.stubEnv("FFMPEG_PATH", join(programs, "my-ffmpeg"));
      vi.stubEnv("FFPROBE_PATH", join(programs, "my-ffprobe"));
      const answer = await tools().execute("1", { job: "film", units: units(1), executor: "local", wait: true, ...HERE });
      expect(readFileSync(answer.details.outcome.units[0].final.file, "utf-8")).toBe(`my-ffprobe made\n${join(programs, "my-ffmpeg")}\n`);
      for (const [name, program] of [["FFMPEG_PATH", join(root, "gone")], ["FFPROBE_PATH", join(root, "gone")], ["FFMPEG_PATH", "./my-ffmpeg"]] as const) {
        vi.stubEnv("FFMPEG_PATH", join(programs, "my-ffmpeg"));
        vi.stubEnv("FFPROBE_PATH", join(programs, "my-ffprobe"));
        vi.stubEnv(name, program);
        await expect(tools().execute("2", { job: "film", units: units(1), executor: "cloud-box", ...UNIT, wait: true, ...HERE, ...PAID })).rejects.toThrow(new RegExp(`${name}.*Nothing was reserved or spent`));
        expect(leaseFiles()).toEqual([]);
        expect((await readBudget(episodePath(root, "chan", "ser", "ep1"))).rentedMachines).toEqual([]);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["by itself", "ffmpeg -i a b"], ["through timeout", "timeout 20 ffmpeg -i a b"], ["as a command", "command ffmpeg -i a b"], ["through env", "env ffmpeg -i a b"],
    ["through xargs", "echo b | xargs ffmpeg -i a"], ["in a shell of its own", "sh -c 'ffmpeg -i a b'"], ["from a script of the kit's", "sh ./step.sh"],
  ])("a final step's FFmpeg is the named one however it is started, with none on the PATH: %s", async (_how, line) => {
    write("chan/kits/talk/jobs/film.job.yaml", JOB.replace("name: shout", "name: film")
      .replace('command: "cat part.bin {{output}}/{{id}}.txt > {{final}}"', `command: |\n    echo 'ffmpeg -i a b' > step.sh\n    ${line}\n    cat b > {{final}}\n    ls -a .. >> {{final}}`));
    // The PATH of this machine without its FFmpeg: everything else, by links.
    const bare = join(root, "bare");
    mkdirSync(bare);
    for (const folder of (process.env.PATH ?? "").split(delimiter).reverse().filter((each) => existsSync(each))) {
      for (const name of readdirSync(folder)) {
        if (/^ff(mpeg|probe)/.test(name)) continue;
        rmSync(join(bare, name), { force: true });
        symlinkSync(join(folder, name), join(bare, name));
      }
    }
    const named = join(root, "it's named");
    writeFileSync(named, "#!/bin/sh\nfor last; do :; done\n[ \"$last\" = -version ] || echo 'by the named one' > \"$last\"\n", { mode: 0o755 });
    vi.stubEnv("FFMPEG_PATH", named);
    vi.stubEnv("PATH", bare);
    try {
      expect(spawnSync("sh", ["-c", "command -v ffmpeg"]).status).not.toBe(0);
      const answer = await tools().execute("1", { job: "film", units: units(1), executor: "local", wait: true, ...HERE });
      const { final } = answer.details.outcome.units[0];
      expect(final).toMatchObject({ ok: true });
      expect(readFileSync(final.file, "utf-8")).toMatch(/^by the named one\n[^]*\.programs-/);
      expect(readdirSync(join(root, ".render"), { recursive: true, encoding: "utf-8" }).filter((name) => /\.programs-/.test(name))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a cancel during the final step is reported as cancelled, not done", async () => {
    write("chan/kits/talk/jobs/finale.job.yaml", JOB.replace("name: shout", "name: finale")
      .replace('command: "cat part.bin {{output}}/{{id}}.txt > {{final}}"', `command: |
    touch ../final-started
    ${UNTIL_THE_END}
    cat part.bin > {{final}}`));
    const call = new AbortController();
    const started = join(root, ".render", "job-runs", "run-1", "staging", "final-started");
    const watch = setInterval(() => existsSync(started) && call.abort(), 25);
    try {
      const answer = await tools().execute("1", { job: "finale", units: units(1), executor: "local", wait: true, approvedLocalShell: true }, call.signal);
      expect(answer.details.state).toBe("cancelled");
      expect(answer.details.outcome.units[0].final).toMatchObject({ ok: false });
    } finally {
      clearInterval(watch);
    }
    expect(existsSync(started)).toBe(true);
    expect(JSON.parse(readFileSync(join(root, ".render", "job-runs", "run-1", "run.json"), "utf-8")).state).toBe("cancelled");
  });

  it("a fixed workstation over ssh: its GPU lock held for a GPU job, the run's folder removed there, nothing installed on its system", async () => {
    write("chan/kits/talk/jobs/glow.job.yaml", JOB.replace("name: shout", "name: glow").replace("role: heavy-cpu", "role: heavy-gpu"));
    const answer = await tools().execute("1", { job: "glow", units: units(2), executor: "desk", wait: true, ...HERE });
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
    const answer = await tools().execute("1", { job: "shout", units: units(4), executor: "cloud-box", ...UNIT, wait: true, ...HERE, ...PAID });
    const outcome = answer.details.outcome;
    expect(outcome).toMatchObject({ executor: "cloud-box", kind: "rented", ok: 4, rented: { machine: "cloud-box", provider: "runpod", type: "GPU-A", ledger: "chan/ser/ep1" } });
    expect(answer.details.estimate).toMatch(/^cloud-box: about 144 s \(start 120 s \+ 4 shout-line 24 s, assumed\), about \$0\.040 at its cap of \$1\/h; the cap to approve: \$0\.17/);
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

  it("a rented machine starts only with the cap the operator approved: without it, or under the estimate, the answer is the estimate and the cap, and nothing is reserved", async () => {
    const asked = await tools().execute("1", { job: "shout", units: units(4), executor: "cloud-box", ...UNIT, ...HERE });
    expect(asked.details).toMatchObject({
      ran: false, executor: "cloud-box", kind: "rented",
      approval: { rented: { started: false, approval: "needed", machine: "cloud-box", pricePerHour: 1, estimate: { usd: 0.04, seconds: 144 }, cap: { usd: 0.17 } } },
    });
    expect(asked.details.approval.rented.next).toMatch(/shout ×4 would start the rented cloud-box at up to \$1\/h: about 144 s/);
    expect(asked.details.next).toMatch(/estimate .*\$0\.040.*cap .*\$0\.17.*call again with approvedUsd.*Nothing was reserved or started/s);
    const under = await tools().execute("2", { job: "shout", units: units(4), executor: "cloud-box", ...UNIT, ...HERE, approvedUsd: 0.01 });
    expect(under.details).toMatchObject({ ran: false, approval: { rented: { approval: "under-the-estimate", approvedUsd: 0.01, cap: { usd: 0.17 } } } });
    expect(under.details.next).toMatch(/approvedUsd \$0\.01 is under this run's estimate/);
    // a setting may choose the rented machine, never approve it; both approvals asked in one answer
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "executors:\n  shout: cloud-box\n");
    const both = await tools().execute("3", { job: "shout", units: units(4), ...UNIT });
    expect(both.details).toMatchObject({ ran: false, approval: { localShell: { runsHere: [expect.stringMatching(/final step/)] }, rented: { cap: { usd: 0.17 } } } });
    expect(both.details.next).toMatch(/approvedLocalShell: true.*approvedUsd/s);
    await expect(tools().execute("4", { job: "shout", units: units(4), ...UNIT, ...HERE, approvedUsd: -1 })).rejects.toThrow(/approvedUsd: .*a positive number/);
    expect(rp.pods.size).toBe(0);
    expect(calls).toEqual([]);
    expect(existsSync(join(root, ".render", "job-runs"))).toBe(false);
    expect((await readBudget(episodePath(root, "chan", "ser", "ep1"))).counts.open).toBe(0);
    // approved: it runs
    const ran = await tools().execute("5", { job: "shout", units: units(4), ...UNIT, ...HERE, approvedUsd: 0.1, wait: true });
    expect(ran.details).toMatchObject({ state: "done", executor: "cloud-box", approvedUsd: 0.1, outcome: { ok: 4 } });
  });

  it("in the background by default: a runId at once, its status when it is done", async () => {
    const tool = tools();
    const started = await tool.execute("1", { job: "shout", units: units(2), executor: "cloud-box", ...UNIT, ...HERE, ...PAID });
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
    await expect(tools().execute("1", { job: "broken", units: units(1), executor: "cloud-box", ...UNIT, wait: true, ...HERE, ...PAID }))
      .rejects.toThrow(/the install failed.*check failed.*\(cloud-box was deleted after \d+ s; it cost/s);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(leaseFiles()).toEqual([]);
    const budget = await readBudget(episodePath(root, "chan", "ser", "ep1"));
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", detail: { ok: false, job: "broken" } });
  });

  it("a declaration that fetches unpinned bytes is refused on a rented machine before anything starts", async () => {
    write("chan/kits/talk/jobs/loose.job.yaml", JOB.replace("name: shout", "name: loose").replace("install:\n", [
      "install:",
      "  downloads: [{ url: \"https://example.org/tool.tar.xz\", to: tool.tar.xz }]",
      "  git: [{ repo: \"https://example.org/r.git\", ref: main, dir: r }]",
      "",
    ].join("\n")));
    await expect(tools().execute("1", { job: "loose", units: units(1), executor: "cloud-box", ...UNIT })).rejects.toThrow(/cannot run on a rented machine: install\.downloads\[0\].*sha256 is required.*install\.git\[0\].*full commit/);
    expect(rp.pods.size).toBe(0);
    expect(calls).toEqual([]);
    expect(existsSync(join(root, ".render", "job-runs"))).toBe(false);
  });

  it("cancel stops a background run: the machine is deleted, what it lived is settled, the run says cancelled", async () => {
    write("chan/kits/talk/jobs/slow.job.yaml", JOB.replace("name: shout", "name: slow").replace("bash {{kit}}/tools/up.sh {{text}} > {{out}}/{{id}}.txt", `${UNTIL_THE_END}\n  bash {{kit}}/tools/up.sh {{text}} > {{out}}/{{id}}.txt`));
    const tool = tools();
    const started = await tool.execute("1", { job: "slow", units: units(2), executor: "cloud-box", ...UNIT, ...HERE, ...PAID });
    expect(started.details).toMatchObject({ started: true, runId: "run-1" });
    expect(started.details.next).toMatch(/action "cancel" stops it/);
    // the run names its reservation, then its machine's lease, in run.json as it goes
    for (let i = 0; i < 400 && !jobRunStatus(root, "run-1").lease; i++) await new Promise((r) => setTimeout(r, 25));
    const file = JSON.parse(readFileSync(join(root, ".render", "job-runs", "run-1", "run.json"), "utf-8"));
    expect(file).toMatchObject({ state: "running", kind: "rented", process: { pid: process.pid, host: hostname() }, reservation: { ledger: "chan/ser/ep1" }, lease: { machine: "cloud-box", provider: "runpod" } });
    expect(file.reservation.id).toEqual(expect.any(String));

    const cancelled = await tool.execute("2", { action: "cancel", runId: "run-1" });
    expect(cancelled.details).toMatchObject({ runId: "run-1", state: "cancelled" });
    expect(cancelled.details.error).toMatch(/cloud-box was deleted after \d+ s; it cost .*recorded in the chan\/ser\/ep1 ledger/);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(leaseFiles()).toEqual([]);
    const budget = await readBudget(episodePath(root, "chan", "ser", "ep1"));
    expect(budget.rentedMachines).toHaveLength(1);
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider", detail: { ok: false, job: "slow" } });
    expect(existsSync(join(root, "chan", "ser", "episodes", "ep1", "output", "u1.txt"))).toBe(false);
    expect(JSON.parse(readFileSync(join(root, ".render", "job-runs", "run-1", "run.json"), "utf-8")).state).toBe("cancelled");
    // a run that ended is not cancelled again
    await expect(tool.execute("3", { action: "cancel", runId: "run-1" })).rejects.toThrow(/already ended \(cancelled/);
  });

  it("cancel on a machine that cannot be shown deleted keeps the run's reservation open, named in its lease; stopping the machine settles it there", async () => {
    write("chan/kits/talk/jobs/slow.job.yaml", JOB.replace("name: shout", "name: slow").replace("bash {{kit}}/tools/up.sh {{text}} > {{out}}/{{id}}.txt", `${UNTIL_THE_END}\n  bash {{kit}}/tools/up.sh {{text}} > {{out}}/{{id}}.txt`));
    const tool = tools();
    await tool.execute("1", { job: "slow", units: units(2), executor: "cloud-box", ...UNIT, ...HERE, ...PAID });
    for (let i = 0; i < 400 && !jobRunStatus(root, "run-1").lease; i++) await new Promise((r) => setTimeout(r, 25));
    const pod = jobRunStatus(root, "run-1").lease!.id;
    rp.undying.add(pod);
    const cancelled = await tool.execute("2", { action: "cancel", runId: "run-1" });
    expect(cancelled.details).toMatchObject({ runId: "run-1", state: "cancelled" });
    expect(cancelled.details.error).toMatch(/could not be shown deleted.*may still be running: its reservation of \$[\d.]+ stays open in the chan\/ser\/ep1 ledger until it is stopped: ask the operator to run `sergio machines stop/s);
    let budget = await readBudget(episodePath(root, "chan", "ser", "ep1"));
    expect(budget.counts.open).toBe(1);
    // the lease names the reservation the run's record names: one design, whoever stops the machine
    const [file] = leaseFiles();
    const lease = JSON.parse(readFileSync(join(root, ".render", "leases", file!), "utf-8"));
    expect(lease.meta.spend).toMatchObject({ reserveId: cancelled.details.reservation.id, unit: "chan/ser/ep1" });

    // the operator's `sergio machines stop`
    rp.undying.delete(pod);
    const stop = await stopLease(root, pod);
    expect(stop).toMatchObject({ stopped: pod, budget: { settled: true, ledger: "chan/ser/ep1", reserveId: cancelled.details.reservation.id } });
    budget = await readBudget(episodePath(root, "chan", "ser", "ep1"));
    expect(budget.counts.open).toBe(0);
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider", detail: { lease: pod, stoppedAfterRun: true } });
  });

  it("after the studio stopped, a run is unknown (never failed): its lease and how to stop its machine, its reservation still open", async () => {
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
    const record = (runId: string, pid: number, heartbeat = "2026-11-29T10:00:00.000Z") => write(`.render/job-runs/${runId}/run.json`, JSON.stringify({
      runId, job: "shout", executor: "cloud-box", kind: "rented", state: "running", started: "2026-11-29T10:00:00.000Z", heartbeat,
      process: { pid, host: hostname() }, reservation: { id: "res-9", ledger: "chan/ser/ep1" }, lease: { id: "pod-9", machine: "cloud-box", provider: "runpod" }, log: [],
    }));
    record("run-9", dead);
    write(".render/leases/cloud-box-pod-9.json", JSON.stringify({ machine: "cloud-box", provider: "runpod", id: "pod-9", type: "GPU-A", pricePerHour: 0.72, started: "2026-11-29T10:00:00.000Z", owner: "run-9" }));
    const tool = tools();
    const status = (await tool.execute("1", { action: "status", runId: "run-9" })).details;
    expect(status.state).toBe("unknown");
    expect(status.note).toMatch(/^unknown — machine may be running/);
    expect(status.note).toMatch(/ask the operator to run `sergio machines`, which says whether the provider still runs it, and `sergio machines stop pod-9`/);
    expect(status.note).toMatch(/`sergio machines stop pod-9`, which deletes it and settles what it really cost against its reservation res-9 in the chan\/ser\/ep1 ledger, open/);
    expect(status.leases).toEqual([{ id: "pod-9", machine: "cloud-box", provider: "runpod", started: "2026-11-29T10:00:00.000Z" }]);
    expect(status.error).toBeUndefined();
    // the file is not rewritten, the ledger not touched
    expect(JSON.parse(readFileSync(join(root, ".render", "job-runs", "run-9", "run.json"), "utf-8")).state).toBe("running");
    await expect(tool.execute("2", { action: "cancel", runId: "run-9" })).rejects.toThrow(/not running in this studio process.*machine may be running/);
    // its lease gone: still unknown, and it says where to look
    rmSync(join(root, ".render", "leases", "cloud-box-pod-9.json"));
    expect(jobRunStatus(root, "run-9")).toMatchObject({ state: "unknown", leases: [], note: expect.stringMatching(/no lease of it is on disk/) });
    // a run another live studio process holds (Pi and the MCP server side by side) is running, not dead
    record("run-10", process.ppid, new Date().toISOString());
    expect(jobRunStatus(root, "run-10")).toMatchObject({ state: "running", note: expect.stringMatching(/another studio process \(pid \d+/) });
  });

  it("a run whose studio process stopped writing its heartbeat is unknown, whatever its host and pid say; a live run writes one", async () => {
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    const record = (runId: string, host: string, heartbeat: string) => write(`.render/job-runs/${runId}/run.json`, JSON.stringify({
      runId, job: "shout", executor: "cloud-box", kind: "rented", state: "running", started: ago(3600), heartbeat,
      process: { pid: process.ppid, host }, reservation: { id: "res-9", ledger: "chan/ser/ep1" }, log: [],
    }));
    // the Mac's name changed, or the pid was reused after a reboot: a stale heartbeat still says the process is gone
    record("run-20", "a-name-this-mac-had-before", ago(600));
    expect(jobRunStatus(root, "run-20")).toMatchObject({ state: "unknown", note: expect.stringMatching(/^unknown — machine may be running: .*has not written for 600 s/) });
    record("run-21", hostname(), ago(600));
    expect(jobRunStatus(root, "run-21").state).toBe("unknown");
    // a fresh heartbeat: another studio process still holds it
    record("run-22", "another-studio", ago(5));
    expect(jobRunStatus(root, "run-22")).toMatchObject({ state: "running", note: expect.stringMatching(/another studio process \(pid \d+ on another-studio.*5 s ago/) });

    // a run in this process writes its heartbeat while it runs
    setJobDeps({ ...currentDeps, heartbeatSeconds: 0.1 });
    write("chan/kits/talk/jobs/slow.job.yaml", JOB.replace("name: shout", "name: slow").replace("bash {{kit}}/tools/up.sh {{text}} > {{out}}/{{id}}.txt", "sleep 2\n  bash {{kit}}/tools/up.sh {{text}} > {{out}}/{{id}}.txt"));
    const tool = tools();
    await tool.execute("1", { job: "slow", units: units(1), executor: "cloud-box", ...UNIT, ...HERE, ...PAID });
    const file = join(root, ".render", "job-runs", "run-1", "run.json");
    const first = JSON.parse(readFileSync(file, "utf-8")).heartbeat;
    expect(first).toEqual(expect.any(String));
    for (let i = 0; i < 100 && JSON.parse(readFileSync(file, "utf-8")).heartbeat === first; i++) await new Promise((r) => setTimeout(r, 50));
    expect(JSON.parse(readFileSync(file, "utf-8")).heartbeat > first).toBe(true);
    await waitForJobRun("run-1");
  });


  it("an estimate past the budget is refused before any machine starts", async () => {
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 10000\n");
    await expect(tools().execute("1", { job: "shout", units: units(4), executor: "cloud-box", ...UNIT })).rejects.toThrow(/past its \$0\.01 budget.*nothing was started/);
    expect(rp.pods.size).toBe(0);
    expect(calls).toEqual([]);
  });

  describe("a result is given its name when it is there, by the doors (contracts doors.mjs)", () => {
    const OUT = "chan/ser/episodes/ep1/output";
    const at = (...parts: string[]) => join(root, ...parts);
    const kept = (name: string) => at(".render", "job-runs", "run-1", "kept", "u1", name);
    /** `meanwhile` is done once the results are made, and before the first is here. */
    const run = (meanwhile: () => unknown = () => undefined, by: "agent" | "human" = "agent") => {
      let done = false;
      setJobDeps({ ...currentDeps, localExec: async (d, c, i) => {
        if (/pull\.sh$/.test(c) && !done) {
          done = true;
          await meanwhile();
        }
        return currentDeps.localExec!(d, c, i);
      } });
      return askedThrough({ by, entry: "a test" }, () => atTheDoors(root, () => tools().execute("1", { job: "shout", units: units(1), executor: "local", wait: true, ...HERE })));
    };
    const move = (from: string, to: string) => async () => {
      expect(await moveFile({ root, levelDir: at("chan"), unit: null, origin: "human", writer: "gateway" }, { from, to })).toMatchObject({ outcome: "moved" });
    };

    it("one that would be a person's file is kept in the run's folder, and said", async () => {
      symlinkSync(at(OUT, "u1.txt"), at("chan", "settings.yaml"));
      const { details } = await run();
      expect(existsSync(at(OUT, "u1.txt"))).toBe(false);
      expect(readFileSync(kept("u1.txt"), "utf-8").trim()).toBe("LINE 1");
      expect(details.outcome.units[0].outputs).toEqual([kept("u1.txt")]);
      expect(details.log.join("\n")).toMatch(/u1: chan\/ser\/episodes\/ep1\/output\/u1\.txt was not written, and is kept at \.render\/job-runs\/run-1\/kept\/u1\/u1\.txt: .*a person's/);
    });

    it("what is moved elsewhere meanwhile stops nothing", async () => {
      write("chan/notes/a.md", "x");
      const { details } = await run(move("notes", "aside"));
      expect(details).toMatchObject({ state: "done", outcome: { ok: 1 } });
      expect(readFileSync(at(OUT, "u1.txt"), "utf-8").trim()).toBe("LINE 1");
    });

    it("its own place moved meanwhile: it is kept, and no folder is made again where it was", async () => {
      const { details } = await run(move("ser/episodes/ep1", "ser/episodes/ep2"));
      expect(readFileSync(kept("u1.txt"), "utf-8").trim()).toBe("LINE 1");
      expect(details.log.join("\n")).toMatch(/was renamed, moved or taken away while this was made for it: .*try again/);
      expect(existsSync(at("chan/ser/episodes/ep1/output/u1.txt"))).toBe(false);
    });

    it("the final step's file is asked for before its program is run", async () => {
      symlinkSync(at(OUT, "u1-final.txt"), at("chan", "settings.yaml"));
      calls.length = 0;
      const { details } = await run();
      expect(details.outcome.units[0].final).toMatchObject({ ok: false, error: expect.stringMatching(/a person's/) });
      expect(calls.filter(({ command }) => command.includes("part.bin") && command.includes("u1-final.txt"))).toEqual([]);
      expect(existsSync(at(OUT, "u1-final.txt"))).toBe(false);
    });
  });
});

describe.skipIf(!usable)("a settings.yaml among a job's results", () => {
  const BUDGET = "budget: { currency: USD, limitMicros: 5000000000 }";
  /** A job of one result, `settings.yaml`, that says `text`; with `final`, that its final step makes. */
  const job = (text: string, final = false) => write("chan/kits/talk/jobs/says.job.yaml", [
    "name: says", "role: heavy-cpu", "planner: { unit: says-one }", "inputs: []",
    `command: |\n  echo '${final ? "x" : text}' > {{out}}/${final ? "part.txt" : "settings.yaml"}`,
    `outputs: ["${final ? "part.txt" : "settings.yaml"}"]`,
    ...(final ? ["final:", "  output: settings.yaml", `  command: |\n    echo '${text}' > {{final}}`] : []), "",
  ].join("\n"));
  const run = (outputDir: string) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => tools().execute("1", { ...UNIT, job: "says", executor: "desk", units: [{ id: "u1", dir: "chan/ser/episodes/ep1", outputDir }], wait: true, ...HERE }, undefined, undefined, {}))) as Promise<unknown>;
  // No level, one set aside, one that holds such, and levels.
  const FOLDERS = ["chan/notes/foo", "chan/_a/series/q", "chan/series/_kept", "chan/series/brandnew", "chan/ser/episodes/_e2", "chan/sources/one", "chan/drafts"];

  it("that sets a budget is put in no folder of a project: it is kept with its run, and said", async () => {
    job(BUDGET);
    for (const folder of FOLDERS) {
      const result = await run(folder);
      expect(existsSync(join(root, folder, "settings.yaml")), folder).toBe(false);
      expect(JSON.stringify(result), folder).toMatch(/budget|settings are read/);
      expect(JSON.stringify(result), folder).toMatch(/kept/);
    }
  });

  it("that a final step would write is refused before it runs, whatever it would say", async () => {
    job("notes: mine", true);
    const result = await run("chan/notes/foo");
    expect(existsSync(join(root, "chan/notes/foo/settings.yaml"))).toBe(false);
    expect(JSON.stringify(result)).toMatch(/budget/);
  });

  it("that sets none is put there, where no level's settings are read", async () => {
    job("notes: mine");
    await run("chan/notes/foo");
    expect(readFileSync(join(root, "chan/notes/foo/settings.yaml"), "utf-8")).toBe("notes: mine\n");
  });
});
