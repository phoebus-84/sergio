// ---------------------------------------------------------------------------
// Rented machines in the agent's tools (ADR-0057)
// ---------------------------------------------------------------------------
// Against @av/machines' fake providers (no real cloud) and a fake engine: the
// generic door every rented run goes through (budget reserved, refused when
// it does not fit, settled at the real cost with its detail, the machine
// always deleted), the executor defaults, Blender on a rented machine (one
// machine for a whole batch), the capability report and pva_rented_machines.
// Machine names are made up.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { machinesCapabilities, machinesReport, setMachineDeps } from "../src/machines.js";
import { chooseExecutor, executorDefault } from "../src/executors.js";
import { estimateRented, recordSpeed, runRented } from "../src/rented.js";
import { placeBlender, runBlenderBatch, type BlenderJobSpec } from "../src/blender-place.js";

let root: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
let sshCalls: string[];
let remoteCalls: { kind: string; destination: string; port?: number; bin: string; serialized: boolean; at: number }[];
let running: number;
let most: number;
const saved: Record<string, string | undefined> = {};
const UNIT = { channel: "chan", series: "ser", episode: "ep1" };

const MACHINES = {
  machines: {
    "cloud-gpu": {
      note: "a GPU by the hour",
      provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1, graphics: true },
      roles: { blender: { eeveeProcesses: 3 }, "heavy-gpu": {} },
    },
    "gpu-box": { ssh: "gpu-box", roles: { blender: { bin: "~/opt/blender/blender" } } },
  },
};

const leaseFiles = () => {
  const dir = join(root, ".render", "leases");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};
const ledger = (ref = UNIT) => readBudget(episodePath(root, ref.channel, ref.series, ref.episode));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-rented-"));
  for (const name of ["AVG_MACHINES", "AVG_LIBRARY_ROOT"]) saved[name] = process.env[name];
  delete process.env.AVG_MACHINES;
  process.env.AVG_LIBRARY_ROOT = root;
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(MACHINES));
  clock = Date.parse("2026-11-29T10:00:00Z");
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  sshCalls = [];
  remoteCalls = [];
  running = 0;
  most = 0;
  const exec: Exec = async (destination, command) => {
    sshCalls.push(`${destination} ${command}`);
    return { code: 0, stdout: "", stderr: "" };
  };
  setMachineDeps({
    exec, pool: new TunnelPool(),
    rent: {
      deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0, now: () => clock,
      signals: new EventEmitter() as EventEmitter & SignalSource,
    },
    blender: {
      bootstrap: async (o) => {
        clock += 120_000;
        return { sha: "c".repeat(40), seconds: 120, bin: `${o.target.repo}/.engine/blender/blender` };
      },
      run: (async (kind: string, request: { outputDir: string; fail?: boolean; frames?: number }, o: { target: { destination: string; port?: number }; bin: string; serialize?: unknown }) => {
        running++;
        most = Math.max(most, running);
        remoteCalls.push({ kind, destination: o.target.destination, ...(o.target.port ? { port: o.target.port } : {}), bin: o.bin, serialized: typeof o.serialize === "function", at: clock });
        await new Promise((r) => setTimeout(r, 10));
        clock += 10_000;
        running--;
        if (request.fail) throw new Error("Blender failed on this scene");
        return { outputDir: request.outputDir, mediaPath: join(request.outputDir, "animation.mp4"), frameCount: 48, machine: { name: "cloud-gpu", blender: "Blender 5.2.5 LTS" } };
      }) as never,
    },
  });
});

afterEach(() => {
  setMachineDeps();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const machine = () => ({ name: "cloud-gpu", ssh: "", provision: MACHINES.machines["cloud-gpu"].provision, roles: {} }) as never;

describe("every rented run goes through one door: budget before, real cost after, machine always deleted", () => {
  it("settles a run's real cost (seconds × the provider's price) with its detail in the unit's ledger", async () => {
    const estimate = estimateRented(root, machine(), "speech", 10, { startSeconds: 120, secondsPerUnit: 6 });
    expect(estimate).toMatchObject({ seconds: 180, pricePerHour: 1, basis: "assumed" });
    const done = await runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 10, unitName: "sentences", unit: UNIT, estimate,
      work: async (s) => {
        clock += 60_000;
        s.ready();
        clock += 30_000;
        return s.destination;
      },
    });
    expect(done.result).toBe("root@203.0.113.9");
    expect(done).toMatchObject({ machine: "cloud-gpu", provider: "runpod", type: "GPU-A", region: "EU-RO-1", seconds: 90, pricePerHour: 0.72, ledger: "chan/ser/ep1" });
    expect(done.cost).toBeCloseTo(0.018, 9);
    expect(leaseFiles()).toEqual([]);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    const budget = await ledger();
    expect(budget.spentMicros).toBe(18_000);
    expect(budget.rentedMachines).toHaveLength(1);
    expect(budget.rentedMachines[0]).toMatchObject({
      provider: "runpod", status: "settled", basis: "provider", estimate: { currency: "USD", micros: 50_000 },
      detail: { kind: "rented-machine", machine: "cloud-gpu", job: "speech", units: 10, unit: "chan/ser/ep1", type: "GPU-A", region: "EU-RO-1", seconds: 90, pricePerHour: 0.72, startSeconds: 60, ok: true },
    });
    // the next estimate starts from what was measured
    expect(estimateRented(root, machine(), "speech", 10, { startSeconds: 999, secondsPerUnit: 99 })).toMatchObject({ startSeconds: 60, workSeconds: 30, basis: "measured" });
  });

  it("a run tied to no unit goes to the library's own ledger", async () => {
    const estimate = estimateRented(root, machine(), "render", 1, { startSeconds: 60, secondsPerUnit: 60 });
    await runRented({ libraryRoot: root, machine: "cloud-gpu", job: "render", units: 1, estimate, work: async () => void (clock += 100_000) });
    const library = await readBudget(join(root, ".render", "spend"));
    expect(library.rentedMachines[0]!.detail).toMatchObject({ unit: "library", job: "render" });
    expect(library.spentMicros).toBe(20_000);
  });

  it("estimates from this machine's runs, else from another entry's runs of a type it may get, else the first guess", () => {
    const assumed = { startSeconds: 180, secondsPerUnit: 1.5 };
    expect(estimateRented(root, machine(), "blender-eevee", 48, assumed)).toMatchObject({ basis: "assumed", startSeconds: 180 });
    recordSpeed(root, "old-entry", "blender-eevee", { startSeconds: 100, secondsPerUnit: 1.5 }, { provider: "runpod", type: "GPU-A" });
    recordSpeed(root, "other", "blender-eevee", { startSeconds: 50, secondsPerUnit: 1 }, { provider: "runpod", type: "GPU-B" });
    expect(estimateRented(root, machine(), "blender-eevee", 48, assumed)).toMatchObject({ basis: "measured", startSeconds: 100, workSeconds: 72 });
    recordSpeed(root, "cloud-gpu", "blender-eevee", { startSeconds: 90, secondsPerUnit: 1.2 });
    expect(estimateRented(root, machine(), "blender-eevee", 48, assumed)).toMatchObject({ basis: "measured", startSeconds: 90 });
  });

  it("refuses before anything starts when the estimate does not fit the budget", async () => {
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 10000\n");
    const estimate = estimateRented(root, machine(), "blender-eevee", 480, { startSeconds: 360, secondsPerUnit: 1 });
    await expect(runRented({ libraryRoot: root, machine: "cloud-gpu", job: "blender-eevee", units: 480, unit: UNIT, estimate, work: async () => 1 }))
      .rejects.toThrow(/past its \$0\.01 budget/);
    expect(rp.pods.size).toBe(0);
  });

  it("deletes the machine when the work fails, records what it really cost, and says so in the error", async () => {
    const estimate = estimateRented(root, machine(), "speech", 1, { startSeconds: 600, secondsPerUnit: 600 });
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate,
      work: async () => {
        clock += 50_000;
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/the model did not load \(cloud-gpu was deleted after 50 s; it cost \$0\.01/);
    expect(leaseFiles()).toEqual([]);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    const budget = await ledger();
    expect(budget.spentMicros).toBe(10_000); // 50 s at $0.72/h, not the $0.33 estimate
    expect(budget.rentedMachines[0]!.detail).toMatchObject({ ok: false, error: "the model did not load" });
  });

  it("a machine that never started (no stock) costs nothing: the reservation is released", async () => {
    rp.stock.clear();
    const estimate = estimateRented(root, machine(), "speech", 1, { startSeconds: 60, secondsPerUnit: 1 });
    await expect(runRented({ libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, work: async () => 1 })).rejects.toThrow();
    const budget = await ledger();
    expect(budget.spentMicros).toBe(0);
    expect(budget.counts.released).toBe(1);
  });
});

describe("executor defaults", () => {
  it("the series' settings.yaml, then the channel's, then the library's executors.json; the call wins", () => {
    expect(executorDefault(root, "blender", UNIT)).toBeNull();
    writeFileSync(join(root, ".render", "executors.json"), JSON.stringify({ executors: { blender: "gpu-box", speech: "local" } }));
    expect(executorDefault(root, "blender", UNIT)).toMatchObject({ executor: "gpu-box", from: "library" });
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(root, "chan", "settings.yaml"), "executors:\n  blender: local\n");
    expect(executorDefault(root, "blender", UNIT)).toMatchObject({ executor: "local", from: "channel" });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "executors:\n  blender: cloud-gpu\n");
    expect(executorDefault(root, "blender", UNIT)).toMatchObject({ executor: "cloud-gpu", from: "series" });
    expect(executorDefault(root, "speech", UNIT)).toMatchObject({ executor: "local", from: "library" });
    expect(chooseExecutor(root, "blender", "gpu-box", UNIT)).toEqual({ executor: "gpu-box", from: "call" });
    expect(chooseExecutor(root, "render", undefined, UNIT)).toEqual({ from: null });
    writeFileSync(join(root, ".render", "executors.json"), JSON.stringify({ executors: { blender: "not a name" } }));
    expect(() => executorDefault(root, "blender")).toThrow(/executors.blender is not a machine name/);
  });

  it("placeBlender goes to a rented machine named by the call or the series' default, without probing it", async () => {
    expect((await placeBlender(root, "cloud-gpu")).kind).toBe("rented");
    expect((await placeBlender(root, undefined, undefined, UNIT)).kind).toBe("local");
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "executors:\n  blender: cloud-gpu\n");
    const where = await placeBlender(root, undefined, undefined, UNIT);
    expect(where).toMatchObject({ kind: "rented", from: "series" });
    expect((await placeBlender(root, "local", undefined, UNIT)).kind).toBe("local");
    expect(sshCalls).toEqual([]);
  });
});

describe("Blender on a rented machine", () => {
  const job = (i: number, engine: "eevee" | "cycles", fail = false): BlenderJobSpec<{ outputDir: string; mediaPath: string; frameCount: number }> => ({
    kind: "render", request: { outputDir: join(root, `out-${i}`), ...(fail ? { fail: true } : {}) } as never,
    local: async () => { throw new Error("not here"); }, key: "chan/ser/ep1", allowedRoots: [join(root, "chan")], frames: 48, engine,
  });

  it("serves a whole batch from one machine: Eevee side by side, then Cycles, each result back, one cost in the budget", async () => {
    const where = await placeBlender(root, "cloud-gpu");
    const lines: string[] = [];
    const batch = await runBlenderBatch(where, [job(1, "eevee"), job(2, "eevee"), job(3, "cycles"), job(4, "eevee", true), job(5, "eevee")], { libraryRoot: root, unit: UNIT, onLog: (l) => lines.push(l) });
    expect(rp.pods.size).toBe(1);
    expect([...rp.pods.values()][0]!.deleted).toBe(true);
    expect(leaseFiles()).toEqual([]);
    expect(remoteCalls).toHaveLength(5);
    expect(remoteCalls.every((c) => c.destination === "root@203.0.113.9" && c.port === 40022 && c.bin === "~/sergio/.engine/blender/blender" && c.serialized)).toBe(true);
    expect(most).toBe(3);
    expect(remoteCalls.at(-1)!.kind).toBe("render");
    expect(batch.results.map((r) => r.ok)).toEqual([true, true, true, false, true]);
    expect(batch.rented).toMatchObject({ machine: "cloud-gpu", type: "GPU-A", startSeconds: 120, ledger: "chan/ser/ep1" });
    expect(lines[0]).toMatch(/^Blender on the rented cloud-gpu: about 852 s \(start 180 s \+ 240 frames 672 s, assumed\), at most \$0\.237/);
    const budget = await ledger();
    expect(budget.rentedMachines).toHaveLength(1);
    expect(budget.rentedMachines[0]!.detail).toMatchObject({ job: "blender-mixed", units: 240, unitName: "frames" });
    expect(budget.spentMicros).toBe(Math.round((batch.rented!.seconds * 0.72 / 3600) * 1e6));
  });

  it("deletes the machine when the engine cannot be installed, and records the cost", async () => {
    setMachineDeps({
      exec: async () => ({ code: 0, stdout: "", stderr: "" }), pool: new TunnelPool(),
      rent: { deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep }, publicKey: "k", ssh: () => async () => ({ code: 0, stdout: "", stderr: "" }), sshIntervalMs: 0, now: () => clock, signals: new EventEmitter() as EventEmitter & SignalSource },
      blender: { bootstrap: async () => { clock += 30_000; throw new Error("Blender 5.2.5 did not install"); } },
    });
    const where = await placeBlender(root, "cloud-gpu");
    await expect(runBlenderBatch(where, [job(1, "eevee")], { libraryRoot: root, unit: UNIT })).rejects.toThrow(/did not install \(cloud-gpu was deleted after 30 s/);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(leaseFiles()).toEqual([]);
    expect((await ledger()).rentedMachines[0]!.status).toBe("settled");
  });
});

describe("the capability report and pva_rented_machines", () => {
  it("lists a rented machine as started on request, never unreachable, and its leftovers with age and cost so far", async () => {
    // a run that died: its lease is still there and the pod still lives
    const { startRented } = await import("@av/machines");
    const { studioMachines, machineDeps } = await import("../src/machines.js");
    const rented = await startRented(studioMachines(root), "cloud-gpu", { stateDir: join(root, ".render", "leases"), ...machineDeps().rent, owner: "run-7" } as never);
    clock += 600_000;
    const caps = machinesCapabilities(await machinesReport(root, {}));
    expect(caps["machine-cloud-gpu"]).toEqual({ available: true, detail: expect.stringContaining("rented (runpod), started on request: GPU-A, at most $1/h") });
    expect(caps["machine-cloud-gpu"]!.detail).not.toMatch(/does not answer/);
    expect(caps["rented-leftovers"]!.detail).toContain(`cloud-gpu (runpod ${rented.lease.id}, GPU-A, EU-RO-1): leased by run-7, up 600 s, $0.120 so far, RUNNING`);

    const { registerRentedMachineTools } = await import("../src/rented-tools.js");
    const tools = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
    registerRentedMachineTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
    const tool = tools.get("pva_rented_machines")!;
    const list = await tool.execute("1", { action: "list" });
    expect(list.details).toMatchObject({ running: 1, machines: [{ machine: "cloud-gpu", leased: true, ageSeconds: 600 }] });
    expect(list.details.costSoFar).toBeCloseTo(0.12, 9);
    await expect(tool.execute("2", { action: "stop", lease: "pod-nobody" })).rejects.toThrow(/only a machine the studio started/);
    const stop = await tool.execute("3", { action: "stop", lease: rented.lease.id });
    expect(stop.details).toMatchObject({ stopped: rented.lease.id, seconds: 600, leaseRemoved: true });
    expect(leaseFiles()).toEqual([]);
    expect(readFileSync(join(root, ".render", "machines.json"), "utf-8")).not.toContain(RUNPOD_KEY);
    expect(machinesCapabilities(await machinesReport(root, {}))["rented-leftovers"]).toEqual({ available: true, detail: "no rented machine is running" });
  });
});
