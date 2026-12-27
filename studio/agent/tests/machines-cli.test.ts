// ---------------------------------------------------------------------------
// sergio machines: the operator's rented machines (ADR-0060)
// ---------------------------------------------------------------------------
// The command in this process (cli/machines.ts) against @av/machines' fake
// RunPod and fake AWS CLI (no real cloud) and a temporary library: the
// arguments, the text and --json answers, the exit codes, the approval a
// build waits for (nothing started), a stop that settles, the retired images
// deleted, and Ctrl-C during a stop and a build. bin/sergio itself is
// cli.test.ts's. Machine names are made up.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startRented, TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeAws, fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { remotionRecipe } from "@av/render-worker";
import { readBudget, releaseSpend, settleSpend } from "@studio/contracts/src/budget.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { machinesCommand, parseArgs } from "../cli/machines.js";
import { machineDeps, machinesCapabilities, machinesReport, setMachineDeps, studioMachines } from "../src/machines.js";
import { buildPreparedImage, closeGone } from "../src/rented-admin.js";
import { estimateRented, runRented } from "../src/rented.js";
import { setRentedRenderDeps } from "../src/rented-render.js";

const MACHINES = {
  machines: {
    "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1 }, roles: { "heavy-gpu": {} } },
    "cloud-render": {
      provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", zones: "auto", image: "auto", region: "us-east-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 2 },
      roles: { remotion: {} },
    },
  },
};
const UNIT = { channel: "chan", series: "ser", episode: "ep1" };
const INSTALLATION = "inst-test-computer";
/** A retired image this computer built, replaced and still billing its 30 GB snapshot. */
const RETIRED = {
  provider: "aws", place: "us-east-1", recipe: "remotion", image: "ami-0old0000001", fingerprint: "sha256:old", built: "2026-11-01T00:00:00.000Z",
  account: "111122223333", sizeGb: 30, snapshots: ["snap-0old1"], retired: "2026-11-28T10:00:00.000Z", why: "replaced",
};

let root: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
let aws: ReturnType<typeof fakeAws>;
let signals: EventEmitter & SignalSource;
const saved: Record<string, string | undefined> = {};

const runs = () => aws.calls.filter((c) => c[2] === "run-instances");
const leaseFiles = () => {
  const dir = join(root, ".render", "leases");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};
const library = () => readBudget(join(root, ".render", "spend"));
const ledger = () => readBudget(episodePath(root, UNIT.channel, UNIT.series, UNIT.episode));

function deps(run = aws.run, fetch = rp.fetch) {
  const exec: Exec = async (_destination, command) => {
    if (command.includes("nproc")) return { code: 0, stdout: "96\n", stderr: "" };
    if (/engine\.sh version$/.test(command)) {
      return { code: 0, stdout: `${JSON.stringify({ commit: null, synced: null, node: "v24.20.0", ffmpeg: null, bun: "1.2.0", remotion: null, browser: true, mismatches: [] })}\n`, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  setMachineDeps({
    exec, pool: new TunnelPool(),
    rent: {
      deps: { fetch, run, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0, now: () => clock, signals,
    },
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sergio-machines-"));
  for (const name of ["AVG_MACHINES", "AVG_LIBRARY_ROOT", "XDG_STATE_HOME"]) saved[name] = process.env[name];
  delete process.env.AVG_MACHINES;
  delete process.env.AVG_LIBRARY_ROOT;
  // this computer's installation id is the test's, never the user's
  process.env.XDG_STATE_HOME = join(root, "state");
  mkdirSync(join(root, "state", "sergio"), { recursive: true });
  writeFileSync(join(root, "state", "sergio", "installation"), `${INSTALLATION}\n`);
  // the operator's key is the test's, made up
  writeFileSync(join(root, "state", "operator-key"), "a made-up key\n", { mode: 0o600 });
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(MACHINES));
  clock = Date.parse("2026-11-29T10:00:00Z");
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  aws = fakeAws();
  aws.spot.set("c8a.24xlarge", { "us-east-1a": 1.22 });
  signals = new EventEmitter() as EventEmitter & SignalSource;
  deps();
  setRentedRenderDeps({ imageRecipe: (o) => remotionRecipe({ ...o, bootstrap: async () => ({ sha: "e".repeat(40), seconds: 1 }) }) });
});

afterEach(() => {
  setMachineDeps();
  setRentedRenderDeps();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

/** `sergio machines …` on the temporary library, as the operator would run it. */
async function sergioMachines(args: string[], env: NodeJS.ProcessEnv = { AVG_LIBRARY_ROOT: root, AVG_OPERATOR_KEY_FILE: join(root, "state", "operator-key") }, cwd = root) {
  const out: string[] = [];
  const err: string[] = [];
  const exits: number[] = [];
  const code = await machinesCommand(args, { out: (t) => void out.push(t), err: (t) => void err.push(t), env, cwd, signals, exit: (c) => void exits.push(c) });
  return { code, stdout: out.join(""), stderr: err.join(""), exits };
}

/** Answers to RunPod's list of pods that are not a whole list. */
const BROKEN: [string, { status: number; body: string }][] = [
  ["what is no list", { status: 200, body: '{"message":"hello"}' }],
  ["an error body", { status: 200, body: '{"error":"internal error"}' }],
  ["a page of a proxy's", { status: 200, body: "<html>sign in</html>" }],
  ["an empty body", { status: 200, body: "" }],
  ["a page cut short", { status: 200, body: '{"pods":[],"pagination":{"nextCursor":null,"hasNextPage":true}}' }],
  ["a pod without an id", { status: 200, body: '{"pods":[{}],"pagination":{"nextCursor":null,"hasNextPage":false}}' }],
  ["a rate limit", { status: 429, body: '{"error":"too many requests"}' }],
  ["a server's error", { status: 503, body: "" }],
];
const brokenList = (answer: { status: number; body: string }): typeof rp.fetch => async (url, init) =>
  (new URL(url).pathname.endsWith("/pods") ? { status: answer.status, text: async () => answer.body } : rp.fetch(url, init));

/** A machine a run left: its pod still running, its lease naming a process that has ended and the reservation it is paid from. */
async function leftLease(): Promise<string> {
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
  const rent = machineDeps().rent!;
  const started = await startRented(studioMachines(root), "cloud-gpu", {
    stateDir: join(root, ".render", "leases"), deps: rent.deps!, publicKey: "ssh-ed25519 AAAA test", now: () => clock, owner: "run-7",
    meta: { spend: { ledger: "chan/series/ser/episodes/ep1", episode: UNIT, reserveId: "res-1", unit: "chan/ser/ep1" }, process: { pid: dead, host: hostname() } },
  });
  return started.lease.id;
}

/** A machine a real run could not show deleted: its lease left, and the reservation it is paid from open. */
async function leftRun(): Promise<string> {
  const estimate = estimateRented(root, studioMachines(root).machines[0]!, "speech", 1, { startSeconds: 600, secondsPerUnit: 600 });
  let pod = "";
  await expect(runRented({
    libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.39,
    work: async (s) => {
      pod = s.lease.id;
      rp.undying.add(pod);
      throw new Error("the model did not load");
    },
  })).rejects.toThrow(/ask the operator/);
  return pod;
}

function retiredImage(extra: Record<string, unknown> = {}) {
  writeFileSync(join(root, ".render", "images.json"), JSON.stringify({ version: 1, images: [], retired: [{ ...RETIRED, ...extra }] }));
  aws.images.set(RETIRED.image, {
    state: "available", region: "us-east-1", name: "av-remotion-old", snapshots: ["snap-0old1"], sizeGb: 30,
    tags: { "av-recipe": "remotion", "av-fingerprint": "sha256:old", "av-installation": INSTALLATION },
  });
  aws.snapshots.add("snap-0old1");
}

describe("the arguments", () => {
  it("list by default; a lease or a machine where one is needed; each option only where it belongs; usage is exit 2", async () => {
    expect(parseArgs([])).toMatchObject({ command: "list", json: false });
    expect(parseArgs(["--json"])).toMatchObject({ command: "list", json: true });
    expect(parseArgs(["build-image", "cloud-render", "--approved-usd=0.73"])).toMatchObject({ command: "build-image", target: "cloud-render", approvedUsd: 0.73 });
    expect(parseArgs(["build-image", "cloud-render", "--approved-usd", "$1"])).toMatchObject({ approvedUsd: 1 });
    expect(parseArgs(["delete-retired", "cloud-render", "--include-kept", "--json"])).toMatchObject({ includeKept: true, json: true });
    for (const [args, said] of [
      [["stop"], /stop needs the lease's id/],
      [["paint"], /no subcommand paint/],
      [["stop", "pod1", "--approved-usd=1"], /stop takes no --approved-usd/],
      [["build-image", "cloud-render", "--approved-usd=zero"], /--approved-usd is a cap in dollars above 0, not zero/],
      [["build-image", "cloud-render", "--approved-usd=-1"], /above 0/],
      [["build-image", "cloud-render", "--include-kept"], /build-image takes no --include-kept/],
      [["list", "extra"], /list takes no extra/],
      [["list", "--force"], /no option --force/],
    ] as const) {
      const out = await sergioMachines([...args]);
      expect(out.code, args.join(" ")).toBe(2);
      expect(out.stderr).toMatch(said);
      expect(out.stderr).toContain("Usage:");
    }
    const help = await sergioMachines(["help"]);
    expect(help).toMatchObject({ code: 0, stderr: "" });
    expect(help.stdout).toContain("sergio machines build-image <machine> --approved-usd=<n>");
    expect(aws.calls).toEqual([]);
    expect(rp.requests).toEqual([]);
  });

  it("the library is AVG_LIBRARY_ROOT, else the studio folder's library", async () => {
    const studio = mkdtempSync(join(tmpdir(), "sergio-studio-"));
    try {
      mkdirSync(join(studio, "library", ".render"), { recursive: true });
      writeFileSync(join(studio, "library", ".render", "images.json"), JSON.stringify({ version: 1, images: [], retired: [{ ...RETIRED, image: "ami-0studio00001" }] }));
      const out = await sergioMachines(["--json"], {}, studio);
      expect(out.code).toBe(0);
      expect(JSON.parse(out.stdout).retired.map((r: { image: string }) => r.image)).toEqual(["ami-0studio00001"]);
    } finally {
      rmSync(studio, { recursive: true, force: true });
    }
  });
});

describe("list", () => {
  it("a lease a dead run left, an instance with no lease, the prepared image and a retired one that bills: one line each, money and ages in words", async () => {
    const pod = await leftLease();
    aws.instances.set("i-0stray1", { state: "running", zone: "us-east-1a", type: "c8a.24xlarge", machine: "cloud-render" });
    retiredImage();
    clock += (3 * 3600 + 20 * 60) * 1000;
    const out = await sergioMachines([]);
    expect(out).toMatchObject({ code: 0, stderr: "" });
    const lines = out.stdout.split("\n");
    expect(lines[0]).toBe("Leases (machines the studio started and has not seen gone; $2.40 so far):");
    expect(lines[1]).toMatch(new RegExp(`^  ${pod}  cloud-gpu, runpod GPU-A in EU-RO-1: up 3 h 20 min, \\$2\\.40 so far at \\$0\\.72/h; RUNNING; ` +
      `left: the process that rented it \\(pid \\d+\\) has ended; pays: chan/ser/ep1 → sergio machines stop ${pod}$`));
    expect(out.stdout).toContain("  i-0stray1  cloud-render, aws c8a.24xlarge in us-east-1: running, age unknown\n");
    expect(out.stdout).toMatch(/Prepared images:\n  cloud-render: no prepared Remotion image in us-east-1 yet; a build takes about 15 min and \$0\.50 once, then \$0\.40 a month; .* → sergio machines image cloud-render\n/);
    expect(out.stdout).toContain("Retired images that still bill:\n  ami-0old0000001  aws us-east-1 (remotion, replaced 2026-11-28): 30 GB, $1.50 a month → sergio machines delete-retired cloud-render\n");
    // what the operator saw: kept for the report
    if (process.env.SERGIO_PRINT_SAMPLE) process.stderr.write(`\n--- sergio machines ---\n${out.stdout}---\n`);

    const json = await sergioMachines(["list", "--json"]);
    expect(json.code).toBe(0);
    const list = JSON.parse(json.stdout);
    expect(list.leases).toEqual([expect.objectContaining({
      id: pod, machine: "cloud-gpu", provider: "runpod", owner: "run-7", ageSeconds: 12_000, costSoFar: 2.4, listed: true, state: "RUNNING",
      holder: { state: "left", why: expect.stringMatching(/has ended/) }, reservations: [{ ledger: "chan/ser/ep1", reserveId: "res-1" }],
    })]);
    expect(list.instances).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: pod, leased: true, ageSeconds: 12_000 }),
      expect.objectContaining({ id: "i-0stray1", leased: false, provider: "aws" }),
    ]));
    expect(list.images).toEqual([expect.objectContaining({ machine: "cloud-render", action: "build", build: expect.objectContaining({ cap: 0.73 }) })]);
    expect(list.retired).toEqual([expect.objectContaining({ image: "ami-0old0000001", monthly: 1.5, machine: "cloud-render" })]);
    // listing stops nothing
    expect([...rp.pods.values()].some((p) => !p.deleted)).toBe(true);
  });

  it("with nothing rented: says so; with a provider that cannot be asked, that what runs there is not known, never none, and exits 1", async () => {
    expect(await sergioMachines([])).toMatchObject({ code: 0, stderr: "", stdout: expect.stringMatching(/^No lease, no instance of ours, nothing to settle\.\n/) });
    aws.noCredentials = true;
    const out = await sergioMachines([]);
    expect(out.code).toBe(1);
    expect(out.stdout).toMatch(/^No lease, nothing to settle; whether an instance of ours runs is not known\.\n/);
    expect(out.stdout).toMatch(/Could not ask:\n  cloud-render \(aws\): .*credentials/);
    expect(out.stdout).toContain("Not known: what runs for cloud-render. A machine there may still bill: run sergio machines again, or look in the provider's console.");
  });

  it.each(BROKEN)("a lease whose provider answers %s is said not known, never gone, by the list and by the agent's tool; listed whole, it is said gone", async (_name, answer) => {
    const pod = await leftLease();
    rp.pods.get(pod)!.deleted = true;
    deps(aws.run, brokenList(answer));
    const out = await sergioMachines([]);
    expect(out.code).toBe(1);
    expect(out.stdout).toContain("whether runpod still has it is not known (its provider gave no list that can be read): it may still run and bill");
    expect(out.stdout).toContain(`Not known: what runs for cloud-gpu, and whether ${pod} still runs.`);
    expect(out.stdout).not.toMatch(/not listed|no instance of ours|\(gone\)/);
    const json = await sergioMachines(["--json"]);
    expect(json).toMatchObject({ code: 1, stderr: expect.stringContaining(`whether ${pod} still runs`) });
    expect(JSON.parse(json.stdout)).toMatchObject({ unasked: ["cloud-gpu"], leases: [{ id: pod, listed: false, seen: "not-known" }] });
    const told = async () => machinesCapabilities(await machinesReport(root, {}))["rented-leftovers"]!.detail;
    expect(await told()).toMatch(/and whether it still runs is not known.*could not ask: cloud-gpu \(runpod\)/);
    rmSync(join(root, ".render", "leases"), { recursive: true });
    expect(await told()).toMatch(/^whether a rented machine is running is not known; could not ask/);
    deps();
    expect(await told()).toBe("no rented machine is running");
    const whole = await leftLease();
    rp.pods.get(whole)!.deleted = true;
    const young = await sergioMachines([]);
    expect(young).toMatchObject({ code: 1, stdout: expect.stringContaining("(it is too young to be listed): it may still run and bill") });
    expect(await told()).toContain("whether it still runs is not known (it is too young to be listed)");
    clock += 120_000;
    expect(await sergioMachines([])).toMatchObject({ code: 0, stdout: expect.stringContaining("not listed by runpod (gone)") });
    expect(await told()).toContain("not listed by its provider");
  });
});

describe("a machine that runs and is in no list", () => {
  it("made with another key of the environment's: the list and the agent's tool say that it is not known, and why", async () => {
    const pod = await leftLease();
    clock += 86_400_000;
    rp.accounts.set("rp_ANOTHER", "user_two");
    const file = join(root, ".render", "leases", leaseFiles()[0]!);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), credential: "RUNPOD_API_KEY" }));
    setMachineDeps({ pool: new TunnelPool(), rent: { deps: { fetch: rp.fetch, run: aws.run, env: { Runpod_Api_Key: "rp_ANOTHER", RUNPOD_API_KEY: RUNPOD_KEY }, sleep: noSleep }, now: () => clock, signals } });
    const out = await sergioMachines([]);
    expect(out.code).toBe(1);
    expect(out.stdout).toContain("whether runpod still has it is not known (listed with another account than its lease's): it may still run and bill");
    expect(out.stdout).toContain(`Not known: whether ${pod} still runs.`);
    expect(out.stdout).not.toContain("(gone)");
    expect(machinesCapabilities(await machinesReport(root, {}))["rented-leftovers"]!.detail).toContain("whether it still runs is not known (listed with another account than its lease's)");
  });

  it("renamed in its provider's console: it is listed by its id", async () => {
    const pod = await leftLease();
    clock += 86_400_000;
    rp.pods.get(pod)!.name = "renamed";
    expect(await sergioMachines([])).toMatchObject({ code: 0, stdout: expect.stringMatching(new RegExp(`${pod}  cloud-gpu, .*; RUNNING;`)) });
  });

  it("named by a lease, or a stop, whose file cannot be read: it is said, never \"nothing to settle\", and exits 1", async () => {
    for (const folder of ["leases", "unsettled"]) {
      mkdirSync(join(root, ".render", folder), { recursive: true });
      writeFileSync(join(root, ".render", folder, "cloud-gpu-pod1.json"), "{");
      const out = await sergioMachines([]);
      expect(out.code).toBe(1);
      expect(out.stdout).toMatch(/^A record of a rented machine cannot be read: what it names may still run, or be owed\.\n/);
      expect(out.stdout).toContain(`.render/${folder}/cloud-gpu-pod1.json cannot be read`);
      expect(out.stdout).toContain("Not known: what the records that cannot be read name.");
      expect(out.stdout).not.toContain("nothing to settle");
      expect((await sergioMachines(["--json"])).code).toBe(1);
      rmSync(join(root, ".render", folder), { recursive: true });
    }
    // the folder itself
    writeFileSync(join(root, ".render", "leases"), "");
    expect(await sergioMachines([])).toMatchObject({ code: 1, stdout: expect.not.stringContaining("nothing to settle") });
    expect(machinesCapabilities(await machinesReport(root, {}))["rented-leftovers"]!.detail).toMatch(/^whether a rented machine is running is not known/);
  });
});

describe("stop", () => {
  it.each(BROKEN)("with a provider that answers %s: the lease and its reservation stay, nothing is settled, it says what to do and exits 1; answered whole, it is stopped", async (_name, answer) => {
    const pod = await leftRun();
    const file = join(root, ".render", "leases", leaseFiles()[0]!);
    const lease = readFileSync(file, "utf-8");
    const before = await ledger();
    rp.undying.delete(pod);
    rp.pods.get(pod)!.deleted = true;
    deps(aws.run, brokenList(answer));
    const out = await sergioMachines(["stop", pod]);
    expect(out).toMatchObject({ code: 1, stdout: "" });
    expect(out.stderr).toContain(`${pod} is not known to be gone and may still bill: its lease stays, and nothing was settled. Run sergio machines stop ${pod} again, or look for it in runpod's console`);
    expect(readFileSync(file, "utf-8")).toBe(lease);
    expect(await ledger()).toEqual(before);
    expect(existsSync(join(root, ".render", "unsettled", `${pod}.json`))).toBe(false);
    deps();
    expect((await sergioMachines(["stop", pod])).code).toBe(0);
    expect(leaseFiles()).toEqual([]);
    expect((await ledger()).counts.open).toBe(0);
  });

  it("deletes the lease's machine and settles its real cost against its reservation; text, --json, and an unknown lease is exit 1", async () => {
    const estimate = estimateRented(root, studioMachines(root).machines[0]!, "speech", 1, { startSeconds: 600, secondsPerUnit: 600 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        clock += 50_000;
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/ask the operator to run `sergio machines stop pod/);
    expect((await ledger()).counts.open).toBe(1);
    // the run is over in this process: its lease is left
    expect((await sergioMachines(["--json"])).stdout).toMatch(/"why": "its run in this process is over"/);
    rp.undying.delete(pod);
    clock += 50_000;
    const out = await sergioMachines(["stop", pod]);
    expect(out).toMatchObject({ code: 0, stdout: `Stopped ${pod} (cloud-gpu, runpod) after 1 min 40 s: $0.02, settled in chan/ser/ep1.\n` });
    expect(leaseFiles()).toEqual([]);
    expect(await ledger()).toMatchObject({ spentMicros: 20_000, counts: { open: 0 } });

    const again = await sergioMachines(["stop", pod, "--json"]);
    expect(again.code).toBe(1);
    expect(again.stdout).toBe("");
    expect(again.stderr).toMatch(new RegExp(`^sergio machines: no lease ${pod} in .*: only a machine the studio started`));
  });

  it("Ctrl-C while the provider deletes it: the stop goes on and settles; a second Ctrl-C leaves at once, naming the lease left", async () => {
    const pod = await leftLease();
    let interrupts = 1;
    deps(aws.run, async (url, init) => {
      if (init.method === "DELETE") for (; interrupts > 0; interrupts--) signals.emit("SIGINT", "SIGINT");
      return rp.fetch(url, init);
    });
    const out = await sergioMachines(["stop", pod]);
    expect(out.stderr).toMatch(new RegExp(`SIGINT: still stopping ${pod}: waiting until its provider says it is gone`));
    expect(out).toMatchObject({ code: 0, exits: [] });
    expect(leaseFiles()).toEqual([]);
    expect(signals.listenerCount("SIGINT")).toBe(0);

    const second = await leftLease();
    interrupts = 2;
    const leaving = await sergioMachines(["stop", second]);
    expect(leaving.exits).toEqual([130]);
    expect(leaving.stderr).toMatch(new RegExp(`SIGINT again: leaving now\\. Leases left: ${second} \\(cloud-gpu\\)`));
  });
});

describe("a lease that names another host than the provider's", () => {
  it("is not asked after: stop says the file and how else the machine is stopped, keeps the lease and its reservation, and it is still listed", async () => {
    const pod = await leftLease();
    const file = join(root, ".render", "leases", leaseFiles()[0]!);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), endpoint: "https://elsewhere.example/v2" }));
    const before = rp.requests.length;
    const out = await sergioMachines(["stop", pod]);
    expect(out.code).toBe(1);
    for (const said of [file, "elsewhere.example", "RunPod's console", "RUNPOD_API_BASE_URL", `ask the operator to run \`sergio machines gone ${pod}\``]) expect(out.stderr).toContain(said);
    expect(rp.requests).toHaveLength(before);
    expect(leaseFiles()).toHaveLength(1);
    expect((await sergioMachines([])).stdout).toContain(pod);
    expect(rp.requests.slice(before).every((r) => r.base === "https://api.runpod.io/v2")).toBe(true);
  });

  it("is closed by gone, once the operator saw its machine gone: nobody is asked, the lease goes, and its reservation is settled at its price until now, or at what was billed", async () => {
    for (const [args, cost] of [[[], 0.02], [["--cost-usd=0.05"], 0.05], [["--cost-usd=0"], 0]] as const) {
      const pod = await leftRun();
      expect((await ledger()).counts.open).toBe(1);
      const file = join(root, ".render", "leases", leaseFiles()[0]!);
      const lease = JSON.parse(readFileSync(file, "utf-8")) as { started: string };
      writeFileSync(file, JSON.stringify({ ...lease, endpoint: "https://elsewhere.example/v2" }));
      clock = Date.parse(lease.started) + 100_000;
      const spent = (await ledger()).spentMicros;
      const before = rp.requests.length;
      const out = await sergioMachines(["gone", pod, ...args, "--json"]);
      expect(out.code, out.stderr).toBe(0);
      expect(JSON.parse(out.stdout)).toMatchObject({ stopped: pod, cost, leaseRemoved: true, budget: { settled: true, ledger: "chan/ser/ep1" } });
      expect(rp.requests).toHaveLength(before);
      expect(leaseFiles()).toEqual([]);
      const budget = await ledger();
      expect(budget.counts.open).toBe(0);
      expect(budget.spentMicros - spent).toBe(Math.round(cost * 1e6));
    }
    expect(await sergioMachines(["gone", "nobody"])).toMatchObject({ code: 1, stderr: expect.stringContaining("no lease nobody") });
    for (const said of ["-1", "-0", "", "none", "NaN", "Infinity", "1e-3", "0x10", "0.1234567", "0.0000001", "0.05000000", "99999999999999"]) {
      const out = await sergioMachines(["gone", "x", `--cost-usd=${said}`]);
      expect(out.code, said).toBe(2);
      expect(out.stderr, said).toContain("--cost-usd is what the provider billed in dollars, 0 or more and with 6 decimals at most");
    }
    for (const said of [-1, NaN, Infinity, 0.1234567]) await expect(closeGone(root, "x", said), String(said)).rejects.toThrow(/0 or more and with 6 decimals at most/);
    expect((await sergioMachines(["stop", "x", "--cost-usd=1"])).code).toBe(2);
  });

  /** Its provider lets a pod go: it is asked after, and is not there. */
  const isGone = (pod: string) => {
    rp.undying.delete(pod);
    rp.pods.get(pod)!.deleted = true;
  };

  /** A lease left, its machine gone since, changed as the library's files may be, `seconds` after its start. */
  async function changed(seconds: number, change: Record<string, unknown>) {
    const pod = await leftRun();
    const file = join(root, ".render", "leases", leaseFiles()[0]!);
    const lease = JSON.parse(readFileSync(file, "utf-8")) as { started: string };
    writeFileSync(file, JSON.stringify({ ...lease, ...change }));
    clock = Date.parse(lease.started) + seconds * 1000;
    isGone(pod);
    return { pod, before: await ledger() };
  }

  it("is not settled by gone above what was reserved, unless the operator says what was billed: it says what to pass", async () => {
    // $1 an hour is the most its reservation allows, and $0.39 is reserved
    const { pod, before } = await changed(3_000, { pricePerHour: 1e9 });
    const out = await sergioMachines(["gone", pod]);
    expect(out.code).toBe(1);
    for (const said of ["$0.8333", "chan/ser/ep1", "$0.39 is reserved for it", `sergio machines gone ${pod} --cost-usd=`]) expect(out.stderr).toContain(said);
    expect(leaseFiles()).toHaveLength(1);
    expect(existsSync(join(root, ".render", "unsettled", `${pod}.json`))).toBe(false);
    expect(await ledger()).toEqual(before);
    // more than reserved is settled when the operator says it, and as they say it
    expect(await sergioMachines(["gone", pod, "--cost-usd=3"])).toMatchObject({ code: 0, stderr: "" });
    expect((await ledger()).spentMicros - before.spentMicros).toBe(3e6);
  });

  /** The detail of the line that settled a machine's run, the last there is. */
  const lastLine = async () => (await ledger()).rentedMachines.at(-1)!;

  it("is settled by gone at what the operator says was billed, lower too: the answer and the line say it, and what its price until now comes to", async () => {
    // 100 s at $0.72 an hour are $0.02
    for (const [usd, micros] of [[0.005, 5_000], [0, 0], [0.050001, 50_001]] as const) {
      const { pod, before } = await changed(100, {});
      const out = await sergioMachines(["gone", pod, `--cost-usd=${usd}`]);
      expect(out, out.stderr).toMatchObject({ code: 0, stderr: "" });
      const said = `counted at $${usd}, the operator's word of what was billed; its price until now comes to $0.02`;
      expect(out.stdout).toContain(said);
      expect((await ledger()).spentMicros - before.spentMicros).toBe(micros);
      expect(await lastLine()).toMatchObject({ basis: "estimate", detail: { cost: usd, billed: "as the operator says", worked: 0.02, heldTo: said } });
      const journal = readFileSync(join(episodePath(root, "chan", "ser", "ep1"), JOURNAL_RELATIVE_PATH), "utf-8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; actor: string });
      expect(journal.filter((e) => e.type === "spend-settled").at(-1)!.actor).toBe("human");
    }
  });

  it("is settled by gone as the operator says, beside what the reservation allows of the lease's price, or that there is no figure to set beside it", async () => {
    const priced = await changed(3_000, { pricePerHour: 1e9 });
    const out = await sergioMachines(["gone", priced.pod, "--cost-usd=0.5", "--json"]);
    expect(out.code, out.stderr).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({ cost: 0.5, budget: { settled: true, note: expect.stringMatching(/which its reservation does not allow.*counted at \$0\.5, .*comes to \$0\.833333/) } });
    expect((await ledger()).spentMicros - priced.before.spentMicros).toBe(500_000);

    const { pod, before } = await changed(100, { started: "unknown" });
    // a clock set back since the reservation says nothing of how long ago it was
    clock = Date.parse(before.open[0]!.at) - 1_000;
    const none = await sergioMachines(["gone", pod, "--cost-usd=0.05"]);
    expect(none.code, none.stderr).toBe(0);
    expect(none.stdout).toContain("counted at $0.05, the operator's word of what was billed; neither its lease nor its reservation says what it comes to");
    expect((await ledger()).spentMicros - before.spentMicros).toBe(50_000);
    expect((await lastLine()).detail).not.toHaveProperty("worked");
  });

  it("is settled by gone at a price and a time its reservation allows, whatever its file says", async () => {
    const priced = await changed(100, { pricePerHour: 1e9 });
    const out = await sergioMachines(["gone", priced.pod, "--json"]);
    expect(out.code, out.stderr).toBe(0);
    expect(JSON.parse(out.stdout)).toMatchObject({ cost: 0.027778, budget: { settled: true, note: expect.stringContaining("which its reservation does not allow") } });
    expect((await ledger()).spentMicros - priced.before.spentMicros).toBe(27_778);
  });

  it("stays where its ledger cannot be read as it is closed: nothing is settled, and it is closed once that is mended", async () => {
    const { pod } = await changed(100, {});
    const journal = join(episodePath(root, "chan", "ser", "ep1"), JOURNAL_RELATIVE_PATH);
    const whole = readFileSync(journal, "utf-8");
    writeFileSync(journal, `${whole}{ cut short\n`);
    for (const args of [[], ["--cost-usd=0.05"]]) {
      const out = await sergioMachines(["gone", pod, ...args]);
      expect(out).toMatchObject({ code: 1, stderr: expect.stringContaining("its lease stays") });
      expect(leaseFiles()).toHaveLength(1);
    }
    writeFileSync(journal, whole);
    const before = await ledger();
    expect((await sergioMachines(["gone", pod, "--cost-usd=0.05"])).code).toBe(0);
    expect((await ledger()).spentMicros - before.spentMicros).toBe(50_000);
    expect(leaseFiles()).toEqual([]);
  });

  it("is closed by gone for the operator only, as vpr budget release is: with an agent's environment, or no key that can be read, nothing is read or written, with or without an amount", async () => {
    const { pod, before } = await changed(100, {});
    const key = join(root, "state", "operator-key");
    const open = join(root, "state", "open-key");
    writeFileSync(open, "for everyone\n", { mode: 0o644 });
    // a journal that cannot be read is not what it speaks of
    const journal = join(episodePath(root, "chan", "ser", "ep1"), JOURNAL_RELATIVE_PATH);
    const whole = readFileSync(journal, "utf-8");
    writeFileSync(journal, `${whole}{ cut short\n`);
    const kinds: [Record<string, string>, RegExp][] = [
      [{ AVG_OPERATOR_KEY_FILE: key, AVG_HEADLESS: "1" }, /^sergio machines: Only the operator can close a lease: it frees budget\. Nothing was recorded\. .*AVG_HEADLESS is set here.*Ask the operator to run sergio machines gone/],
      [{ AVG_OPERATOR_KEY_FILE: join(root, "no-key") }, /^sergio machines: Only the operator can close a lease: it frees budget\. Nothing was recorded\. There is no operator key at \S+no-key: the gateway makes one the first time it starts.*AVG_OPERATOR_KEY_FILE/],
      // 0 is a person's environment: the key is what is missing
      [{ AVG_OPERATOR_KEY_FILE: join(root, "no-key"), AVG_HEADLESS: "0" }, /^sergio machines: Only the operator can close a lease: it frees budget\. Nothing was recorded\. There is no operator key at \S+no-key/],
      ...(process.platform === "win32" ? [] : [[{ AVG_OPERATOR_KEY_FILE: open }, /readable by other users.*Nothing was recorded\./] as [Record<string, string>, RegExp]]),
    ];
    for (const [env, why] of kinds) {
      for (const args of [[pod], [pod, "--cost-usd=0"], [pod, "--cost-usd=3", "--json"], ["nobody"]]) {
        const out = await sergioMachines(["gone", ...args], { AVG_LIBRARY_ROOT: root, ...env });
        expect(out).toMatchObject({ code: 1, stdout: "" });
        expect(out.stderr).toMatch(why);
        expect(leaseFiles()).toHaveLength(1);
      }
    }
    writeFileSync(journal, whole);
    expect(await ledger()).toEqual(before);
    // empty and 0 are a person's environment, as vpr reads it
    expect((await sergioMachines(["gone", pod], { AVG_LIBRARY_ROOT: root, AVG_OPERATOR_KEY_FILE: key, AVG_HEADLESS: "0" })).code).toBe(0);
    expect((await ledger()).counts.open).toBe(0);
  });

  /** Ends a lease's reservation as `how` says, by the ledger's own functions. */
  async function closedBy(reserveId: string, how: "released" | "settled", detail?: Record<string, unknown>) {
    const dir = episodePath(root, UNIT.channel, UNIT.series, UNIT.episode);
    const done = how === "released"
      ? await releaseSpend(dir, { episode: UNIT, reserveId, reason: "nothing was started" })
      : await settleSpend(dir, { episode: UNIT, reserveId, cost: { currency: "USD", micros: 10_000 }, basis: "provider", ...(detail ? { detail } : {}) });
    expect(done.ok).toBe(true);
  }

  it("stays where no reservation holds what its machine cost, whatever is typed, and gone says why and what to do", async () => {
    const NOWHERE = `rsv_${"0".repeat(26)}`;
    const kinds: [string, (made: { pod: string; reserveId: string; file: string }) => Promise<void> | void, RegExp][] = [
      ["a reservation of another machine", ({ file }) => {
        const lease = JSON.parse(readFileSync(file, "utf-8"));
        writeFileSync(file, JSON.stringify({ ...lease, machine: "another-gpu" }));
      }, /was not made for another-gpu/],
      ["one released", ({ reserveId }) => closedBy(reserveId, "released"), /was released: nothing is counted for it/],
      ["one settled for another machine", ({ reserveId }) => closedBy(reserveId, "settled", { lease: "pod-other" }), /was settled for pod-other, not for this machine/],
      ["one there is not", ({ file }) => {
        const lease = JSON.parse(readFileSync(file, "utf-8"));
        lease.meta.spend.reserveId = NOWHERE;
        writeFileSync(file, JSON.stringify(lease));
      }, new RegExp(`no reservation ${NOWHERE}`)],
      ["none named", ({ file }) => {
        const { spend: _spend, ...meta } = JSON.parse(readFileSync(file, "utf-8")).meta;
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), meta }));
      }, /names no reservation/],
      ["a ledger outside the library", ({ file }) => {
        const lease = JSON.parse(readFileSync(file, "utf-8"));
        lease.meta.spend.ledger = "../elsewhere";
        writeFileSync(file, JSON.stringify(lease));
      }, /outside the library/],
    ];
    for (const [name, change, why] of kinds) {
      const { pod, before } = await changed(100, {});
      const file = join(root, ".render", "leases", leaseFiles()[0]!);
      await change({ pod, reserveId: before.open.at(-1)!.reserveId, file });
      const now = await ledger();
      for (const args of [[], ["--cost-usd=0.05"]]) {
        const out = await sergioMachines(["gone", pod, ...args]);
        expect(out, name).toMatchObject({ code: 1, stdout: "" });
        expect(out.stderr, name).toMatch(why);
        for (const said of ["its lease stays", "runpod's console", file]) expect(out.stderr, name).toContain(said);
        expect(leaseFiles(), name).toHaveLength(1);
        expect(await ledger(), name).toEqual(now);
      }
      rmSync(file);
    }
  });

  it("is closed by gone where its reservation was settled for this very machine: it says so, at what, and that an amount typed is not added", async () => {
    // a run whose own cost could not be told is settled at what was reserved, and names no lease
    for (const [args, isNamed] of [[[], true], [["--cost-usd=0.05"], true], [[], false]] as const) {
      const { pod, before } = await changed(100, {});
      await closedBy(before.open.at(-1)!.reserveId, "settled", isNamed ? { lease: pod } : undefined);
      const now = await ledger();
      const out = await sergioMachines(["gone", pod, ...args]);
      expect(out, out.stderr).toMatchObject({ code: 0, stderr: "" });
      expect(out.stdout).toMatch(/was settled earlier for this machine, at \$0\.01/);
      if (args.length > 0) expect(out.stdout).toContain("$0.05 was typed and is not added");
      else expect(out.stdout).not.toContain("typed");
      expect(leaseFiles()).toEqual([]);
      expect(await ledger()).toEqual(now);
    }
  });

  it("is closed by gone with the record of a stop that ended half way: nothing is left to settle by hand", async () => {
    const { pod } = await changed(100, {});
    const { file: _file, ...lease } = JSON.parse(readFileSync(join(root, ".render", "leases", leaseFiles()[0]!), "utf-8"));
    const record = join(root, ".render", "unsettled", `${pod}.json`);
    mkdirSync(join(root, ".render", "unsettled"), { recursive: true });
    writeFileSync(record, JSON.stringify({ lease, at: new Date(clock).toISOString() }));
    // kept while the lease is
    const journal = join(episodePath(root, "chan", "ser", "ep1"), JOURNAL_RELATIVE_PATH);
    const whole = readFileSync(journal, "utf-8");
    writeFileSync(journal, `${whole}{ cut short\n`);
    expect((await sergioMachines(["gone", pod])).code).toBe(1);
    expect([existsSync(record), leaseFiles().length]).toEqual([true, 1]);
    writeFileSync(journal, whole);
    expect((await sergioMachines(["gone", pod])).code).toBe(0);
    expect([existsSync(record), leaseFiles().length]).toEqual([false, 0]);
    expect((await sergioMachines([])).stdout).not.toContain("cost not settled yet");
  });

  it("stays where nothing says what its machine cost and no amount is typed", async () => {
    const { pod, before } = await changed(100, { started: "unknown" });
    clock = Date.parse(before.open[0]!.at) - 1_000;
    const out = await sergioMachines(["gone", pod]);
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("its lease stays");
    expect(out.stderr).toContain("--cost-usd=");
    expect(leaseFiles()).toHaveLength(1);
    expect(await ledger()).toEqual(before);
  });

  it("is closed by gone with the word that nobody was asked: a machine that still runs still bills, and is stopped in its provider's console", async () => {
    for (const args of [[], ["--cost-usd=0.05"]]) {
      const { pod } = await changed(100, { endpoint: "https://elsewhere.example/v2" });
      const before = rp.requests.length;
      const out = await sergioMachines(["gone", pod, ...args]);
      expect(out.code, out.stderr).toBe(0);
      expect(out.stdout).toContain(`runpod was not asked whether ${pod} is gone: its lease is closed on your word. If it still runs, it still bills, and sergio machines stop can no longer stop it. Look in runpod's own console, and stop it there.`);
      expect(rp.requests).toHaveLength(before);
    }
    const { pod } = await changed(100, { endpoint: "https://elsewhere.example/v2" });
    expect(JSON.parse((await sergioMachines(["gone", pod, "--json"])).stdout).notAsked).toContain("it still bills");
    // one stopped was asked: nothing of it
    rp.undying.clear();
    const stopped = await leftRun();
    rp.undying.clear();
    expect((await sergioMachines(["stop", stopped])).stdout).not.toContain("was not asked");
  });

  it("is not closed by gone while its provider, where it may be asked, still has the machine: it says to stop it, and deletes nothing", async () => {
    const { pod, before } = await changed(100, {});
    rp.pods.get(pod)!.deleted = false;
    const requests = rp.requests.length;
    for (const args of [[], ["--cost-usd=0"]]) {
      const out = await sergioMachines(["gone", pod, ...args]);
      expect(out).toMatchObject({ code: 1, stdout: "" });
      expect(out.stderr).toContain(`runpod still has ${pod}: nothing was settled. Stop it with sergio machines stop ${pod}`);
      expect(leaseFiles()).toHaveLength(1);
      expect(await ledger()).toEqual(before);
    }
    expect(rp.requests.slice(requests).map((r) => r.method)).not.toContain("DELETE");
    // gone, and its provider says so: nothing is left to look for
    isGone(pod);
    const out = await sergioMachines(["gone", pod]);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain(`runpod says ${pod} is gone.`);
    expect(out.stdout).not.toContain("still bills");
  });

  it("is closed by gone on the operator's word where its provider does not answer, or not with a whole list: the answer and the ledger's line say whose word it is", async () => {
    const lines = () => readFileSync(join(episodePath(root, UNIT.channel, UNIT.series, UNIT.episode), JOURNAL_RELATIVE_PATH), "utf-8").trim().split("\n");
    for (const fetch of [...BROKEN.map(([, answer]) => brokenList(answer)), async () => ({ status: 500, text: async () => "" }), async () => { throw new Error("no way there"); }]) {
      const { pod } = await changed(100, {});
      deps(aws.run, fetch);
      const out = await sergioMachines(["gone", pod]);
      deps();
      expect(out.code, out.stderr).toBe(0);
      expect(out.stdout).toContain(`runpod did not say whether ${pod} is gone: its lease is closed on your word. If it still runs, it still bills`);
      expect(lines().at(-1)).toContain('"gone":"as the operator says: its provider did not"');
      expect(lines().at(-1)).toContain('"basis":"estimate"');
    }
    // the provider's own word is not the operator's
    const { pod } = await changed(100, {});
    expect((await sergioMachines(["gone", pod])).stdout).toContain(`runpod says ${pod} is gone.`);
    expect(lines().at(-1)).not.toContain("as the operator says");
    expect(lines().at(-1)).toContain('"basis":"provider"');
  });

  it("is closed by gone on the operator's word where its provider answers about that very machine in a way that cannot be read, and not while its whole list has it", async () => {
    for (const body of ["<html>sign in</html>", "", '{"status":"TERMINATED"}', '{"pod":{"id":"pod1","status":"RUNNING"}}', '{"id":"another","status":"TERMINATED"}']) {
      const { pod, before } = await changed(100, {});
      const unreadable: typeof rp.fetch = async (url, init) => (url.endsWith(`/pods/${pod}`) ? { status: 200, text: async () => body } : rp.fetch(url, init));
      rp.pods.get(pod)!.deleted = false;
      deps(aws.run, unreadable);
      const refused = await sergioMachines(["gone", pod, "--cost-usd=0"]);
      expect(refused).toMatchObject({ code: 1, stdout: "" });
      expect(refused.stderr).toContain(`runpod still has ${pod}: nothing was settled.`);
      expect(leaseFiles()).toHaveLength(1);
      expect(await ledger()).toEqual(before);
      isGone(pod);
      const out = await sergioMachines(["gone", pod]);
      deps();
      expect(out.code, out.stderr).toBe(0);
      expect(out.stdout).toContain(`runpod did not say whether ${pod} is gone: its lease is closed on your word.`);
      expect(leaseFiles()).toEqual([]);
    }
  });

  it("is not closed by gone where its provider refuses the pod's own page and its whole list has it", async () => {
    const { pod, before } = await changed(100, {});
    rp.pods.get(pod)!.deleted = false;
    deps(aws.run, async (url, init) => (url.endsWith(`/pods/${pod}`) ? { status: 401, text: async () => "" } : rp.fetch(url, init)));
    const out = await sergioMachines(["gone", pod, "--cost-usd=0"]);
    deps();
    expect(out).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(`runpod still has ${pod}: nothing was settled.`) });
    expect(leaseFiles()).toHaveLength(1);
    expect(await ledger()).toEqual(before);
  });

  it("is closed by gone on the operator's word where its lease names no account, and is not said gone by its provider", async () => {
    const { pod } = await changed(100, { account: undefined });
    const out = await sergioMachines(["gone", pod]);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain(`runpod did not say whether ${pod} is gone: its lease is closed on your word.`);
    expect(out.stdout).not.toContain("says pod");
  });

  it("is not closed by gone while a run holds it", async () => {
    const estimate = estimateRented(root, studioMachines(root).machines[0]!, "speech", 1, { startSeconds: 600, secondsPerUnit: 600 });
    await runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.39,
      work: async (s) => {
        const out = await sergioMachines(["gone", s.lease.id]);
        expect(out).toMatchObject({ code: 1, stderr: expect.stringContaining("is held") });
        expect(leaseFiles()).toHaveLength(1);
      },
    });
  });

  it("is not closed by gone from another process while the studio process that rented it still runs, with an amount or without: its run settles what it cost", async () => {
    // the command as the operator has it, in a process of its own: no key of a provider's, so nobody could be asked
    const bin = resolve(import.meta.dirname, "../../../bin/sergio");
    const elsewhere = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
      execFile(process.execPath, [bin, "machines", ...args], {
        cwd: root, env: { PATH: process.env.PATH, HOME: join(root, "state"), TMPDIR: tmpdir(), AVG_LIBRARY_ROOT: root, AVG_OPERATOR_KEY_FILE: join(root, "state", "operator-key") },
      }, (error, stdout, stderr) => done({ code: error ? Number(error.code) : 0, stdout, stderr }));
    });
    clock = Date.now();
    const estimate = estimateRented(root, studioMachines(root).machines[0]!, "speech", 1, { startSeconds: 600, secondsPerUnit: 600 });
    await runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.39,
      work: async (s) => {
        for (const args of [[], ["--cost-usd=0.05"]]) {
          const out = await elsewhere(["gone", s.lease.id, ...args]);
          expect(out, out.stderr).toMatchObject({ code: 1, stdout: "" });
          expect(out.stderr).toContain(`pid ${process.pid}) still runs, and may be using it`);
          expect(out.stderr).toContain("nothing was settled");
          expect(leaseFiles()).toHaveLength(1);
          expect((await ledger()).counts.open).toBe(1);
        }
        clock += 900_000;
      },
    });
    // 900 s at $0.72 an hour
    expect((await ledger()).spentMicros).toBe(180_000);
  }, 60_000);

  it("is closed by gone where nothing says whether a run still uses it, and the answer says that it cannot be told", async () => {
    for (const [process, why] of [[{ pid: 1, host: "another-computer" }, "rented on another-computer"], [undefined, "its lease names no process"]] as const) {
      const { pod } = await changed(100, {});
      const file = join(root, ".render", "leases", leaseFiles()[0]!);
      const lease = JSON.parse(readFileSync(file, "utf-8"));
      writeFileSync(file, JSON.stringify({ ...lease, meta: { spend: lease.meta.spend, ...(process ? { process } : {}) } }));
      const out = await sergioMachines(["gone", pod]);
      expect(out.code, out.stderr).toBe(0);
      expect(out.stdout).toContain(`Whether a run still uses it cannot be told from here (${why})`);
    }
    const { pod } = await changed(100, {});
    expect((await sergioMachines(["gone", pod])).stdout).not.toContain("cannot be told from here");
  });

  it("is what another account's machine is closed by, too: the stop refused says so", async () => {
    const pod = await leftLease();
    rp.accounts.set("rp_ANOTHER", "user_two");
    setMachineDeps({ pool: new TunnelPool(), rent: { deps: { fetch: rp.fetch, env: { Runpod_Api_Key: "rp_ANOTHER" }, sleep: noSleep }, now: () => clock, signals } });
    const out = await sergioMachines(["stop", pod]);
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("was created with another key");
    expect(out.stderr).toContain(`ask the operator to run \`sergio machines gone ${pod}\``);
  });
});

describe("the prepared image", () => {
  it("image says what a build takes and costs, the cap and the command; build-image without the cap, or under it, starts nothing and exits 2", async () => {
    const image = await sergioMachines(["image", "cloud-render"]);
    expect(image.code).toBe(0);
    expect(image.stdout).toBe(
      "cloud-render: no prepared Remotion image in us-east-1 yet.\n" +
      "A build: about 15 min and $0.50 once, then $0.40 a month while it is kept; the cap to give: $0.73.\n" +
      "  sergio machines build-image cloud-render --approved-usd=0.73\n" +
      `Without it: each start installs the engine, about ${JSON.parse((await sergioMachines(["image", "cloud-render", "--json"])).stdout).withoutIt.minutes} min more, nothing to pay for an image.\n`,
    );

    const asked = await sergioMachines(["build-image", "cloud-render"]);
    expect(asked.code).toBe(2);
    expect(asked.stdout).toBe(
      "Nothing was started: building cloud-render's Remotion image takes about 15 min and $0.50 (assumed) at up to $2/h, then $0.40 a month while it is kept.\n" +
      "The cap to give: $0.73 (the builder is stopped once it is spent, after 18 min at most):\n" +
      "  sergio machines build-image cloud-render --approved-usd=0.73\n",
    );
    const under = await sergioMachines(["build-image", "cloud-render", "--approved-usd=0.3", "--json"]);
    expect(under.code).toBe(2);
    expect(JSON.parse(under.stdout)).toMatchObject({ action: "approve", started: false, approval: "under-the-estimate", approvedUsd: 0.3, cap: { usd: 0.73 }, next: "sergio machines build-image cloud-render --approved-usd=0.73" });
    expect(runs()).toEqual([]);
    expect(existsSync(join(root, ".render", "spend"))).toBe(false);
    // a machine with no remotion role, or none at all, is an error
    expect(await sergioMachines(["image", "cloud-gpu"])).toMatchObject({ code: 1, stderr: "sergio machines: cloud-gpu has no remotion role in the library's machines file\n" });
    expect((await sergioMachines(["build-image", "nowhere", "--approved-usd=1"])).code).toBe(1);
  });

  it("build-image with the cap builds, records and pays in the library's ledger; then the image matches and nothing is built", async () => {
    const built = await sergioMachines(["build-image", "cloud-render", "--approved-usd=0.73"]);
    expect(built.code).toBe(0);
    expect(built.stdout).toMatch(/^Built ami-\w+ in us-east-1 on cloud-render in .*: \$[\d.]+, in the library's ledger \(cap \$0\.73\); it bills \$[\d.]+ a month while it is kept\.\n$/);
    // the builder's progress, on stderr
    expect(built.stderr).toMatch(/building the Remotion image on cloud-render/);
    expect(runs()).toHaveLength(1);
    expect([...aws.instances.values()].every((i) => i.state === "terminated")).toBe(true);
    expect((await library()).rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider", detail: { job: "image:remotion", approvedUsd: 0.73 } });
    const again = await sergioMachines(["build-image", "cloud-render", "--approved-usd=0.73", "--json"]);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout)).toMatchObject({ action: "use", source: "recorded", place: "us-east-1" });
    expect(runs()).toHaveLength(1);
  });

  it("a build interrupted before its builder starts reserves nothing and starts nothing", async () => {
    const stop = new AbortController();
    stop.abort(new Error("interrupted"));
    await expect(buildPreparedImage(root, "cloud-render", 0.73, { signal: stop.signal })).rejects.toThrow(/interrupted/);
    expect(runs()).toEqual([]);
    expect(existsSync(join(root, ".render", "spend"))).toBe(false);
  });

  it("delete-retired deletes the retired images this computer built, and keeps one kept on purpose unless told", async () => {
    retiredImage({ kept: true });
    const kept = await sergioMachines(["delete-retired", "cloud-render"]);
    expect(kept).toMatchObject({ code: 0, stdout: "Kept ami-0old0000001 in us-east-1: kept on purpose (--include-kept deletes it).\n" });
    expect(aws.images.has(RETIRED.image)).toBe(true);
    const done = await sergioMachines(["delete-retired", "cloud-render", "--include-kept", "--json"]);
    expect(done.code).toBe(0);
    expect(JSON.parse(done.stdout)).toEqual({ machine: "cloud-render", provider: "aws", deleted: [{ image: "ami-0old0000001", place: "us-east-1", snapshots: ["snap-0old1"] }], kept: [] });
    expect(aws.images.has(RETIRED.image)).toBe(false);
    expect(aws.snapshots.has("snap-0old1")).toBe(false);
    expect(JSON.parse(readFileSync(join(root, ".render", "images.json"), "utf-8")).retired).toBeUndefined();
    expect((await sergioMachines(["delete-retired", "cloud-render"])).stdout).toBe("No retired image of aws to delete.\n");
  });
});

// Last in the file: Ctrl-C during a build closes this process's rented runs for good (stopRentedOnExit), as it would the command's.
describe("Ctrl-C during build-image", () => {
  it("deletes the builder, settles what it lived in the library's ledger, says so, and exits 130", async () => {
    setRentedRenderDeps({
      imageRecipe: (o) => remotionRecipe({
        ...o,
        bootstrap: async (b) => {
          clock += 60_000;
          signals.emit("SIGINT", "SIGINT");
          if (!b.signal?.aborted) await new Promise((_, reject) => b.signal?.addEventListener("abort", () => reject(b.signal!.reason), { once: true }));
          throw b.signal!.reason;
        },
      }),
    });
    const out = await sergioMachines(["build-image", "cloud-render", "--approved-usd=0.73"]);
    expect(out.code).toBe(130);
    expect(out.exits).toEqual([]);
    expect(out.stderr).toMatch(/SIGINT: deleting cloud-render's builder, then settling what it cost/);
    expect(out.stderr).toMatch(/cloud-render's builder was deleted after 60 s; it cost \$0\.02, recorded in the library ledger/);
    expect([...aws.instances.values()].every((i) => i.state === "terminated")).toBe(true);
    expect(leaseFiles()).toEqual([]);
    const spent = await library();
    expect(spent.counts).toMatchObject({ open: 0, settled: 1 });
    expect(spent.rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider", detail: { job: "image:remotion", ok: false, seconds: 60 } });
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });
});
