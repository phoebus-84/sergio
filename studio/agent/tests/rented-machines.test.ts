// ---------------------------------------------------------------------------
// Rented machines in the agent's tools (ADR-0060)
// ---------------------------------------------------------------------------
// Against @av/machines' fake providers (no real cloud) and a fake engine: the
// generic door every rented run goes through (budget reserved, refused when
// it does not fit, settled at the real cost with its detail, the machine
// always deleted), the executor defaults, Blender on a rented machine (one
// machine for a whole batch), the capability report and the operator's list
// and stop (rented-admin.ts, what `sergio machines` runs).
// Machine names are made up.
// ---------------------------------------------------------------------------

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MachineError, readLeases, TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { readBudget, releaseSpend, settleSpend, toMicros } from "@studio/contracts/src/budget.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { machinesCapabilities, machinesReport, setMachineDeps, studioMachines } from "../src/machines.js";
import { chooseExecutor, executorDefault } from "../src/executors.js";
import { estimateRented, leastCap, leaseSpend, leaseSpends, recordSpeed, RENTED_FLOOR_SECONDS, RENTED_MAX_SECONDS, RENTED_STOP_SECONDS, RentedApprovalNeeded, suggestedCap, suggestedCapSeconds, rentedTimeLimit, runRented } from "../src/rented.js";
import { nothingMade } from "../src/rented-ledger.js";
import { answeringFor } from "../src/paid-work.js";
import { putInUnit } from "../src/unit-writes.js";
import { placeBlender, rentedBlenderEstimate, runBlenderBatch, type BlenderJobSpec } from "../src/blender-place.js";
// imported here, not in a test: its first load takes seconds
import { closeGone, listRented, stopLease } from "../src/rented-admin.js";
import { registerRigShotTools } from "../src/rig-shot-tools.js";
import { registerStageShotTools } from "../src/stage-shot-tools.js";
import { BIPED, rigGlb } from "./fixtures/rig-glb.js";

// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import("../src/face-tools.js"); }, 60_000);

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
        // what a shot tool reads back: the film and its report
        mkdirSync(request.outputDir, { recursive: true });
        writeFileSync(join(request.outputDir, "animation.mp4"), "mp4");
        return {
          outputDir: request.outputDir, mediaPath: join(request.outputDir, "animation.mp4"), frameCount: 48, machine: { name: "cloud-gpu", blender: "Blender 5.2.5 LTS" },
          report: { seconds: 1, width: 64, height: 64, fps: 24, frames: 24, players: [], camera: { kind: "set" }, marks: [], notes: [], tooClose: [] },
        };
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
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 10, unitName: "sentences", unit: UNIT, estimate, approvedUsd: 0.1,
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
      provider: "runpod", status: "settled", basis: "provider", estimate: { currency: "USD", micros: 100_000 },
      detail: {
        kind: "rented-machine", machine: "cloud-gpu", job: "speech", units: 10, unit: "chan/ser/ep1", type: "GPU-A", region: "EU-RO-1", seconds: 90, pricePerHour: 0.72, startSeconds: 60, ok: true,
        approvedUsd: 0.1, ceilingUsd: 0.1, limitSeconds: 180,
      },
    });
    // the next estimate starts from what was measured
    expect(estimateRented(root, machine(), "speech", 10, { startSeconds: 999, secondsPerUnit: 99 })).toMatchObject({ startSeconds: 60, workSeconds: 30, basis: "measured" });
  });

  it("a run tied to no unit goes to the library's own ledger", async () => {
    const estimate = estimateRented(root, machine(), "render", 1, { startSeconds: 60, secondsPerUnit: 60 });
    await runRented({ libraryRoot: root, machine: "cloud-gpu", job: "render", units: 1, estimate, approvedUsd: 0.1, work: async () => void (clock += 100_000) });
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
    await expect(runRented({ libraryRoot: root, machine: "cloud-gpu", job: "blender-eevee", units: 480, unit: UNIT, estimate, approvedUsd: 0.3, work: async () => 1 }))
      .rejects.toThrow(/past its \$0\.01 budget/);
    expect(rp.pods.size).toBe(0);
  });

  it("deletes the machine when the work fails, records what it really cost, and says so in the error", async () => {
    const estimate = estimateRented(root, machine(), "speech", 1, { startSeconds: 600, secondsPerUnit: 600 });
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.39,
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

  it("the time limit is what the approved cap buys at the machine's cap per hour, never a margin past it", () => {
    const estimate = estimateRented(root, machine(), "speech", 10, { startSeconds: 120, secondsPerUnit: 6 });
    // $0.10 at $1/h buys 360 s: the work gets 180, the stop after it (the hold, the delete) the rest, so the bill stays within $0.10
    expect(rentedTimeLimit(estimate, 0.1)).toBe(360 - RENTED_STOP_SECONDS);
    expect(rentedTimeLimit(estimate, 0.15)).toBe(540 - RENTED_STOP_SECONDS);
    // a ceiling that buys no more than the stop still gives the work a second, never none
    expect(rentedTimeLimit(estimate, 0.05)).toBe(1);
    // the cap to ask for: the estimate and a quarter more, never under the start plus five minutes; and the stop
    expect(suggestedCapSeconds(estimate)).toBe(120 + RENTED_FLOOR_SECONDS + RENTED_STOP_SECONDS);
    expect(suggestedCap(estimate)).toBe(0.17); // 600 s at $1/h, up to the cent
    expect(suggestedCapSeconds(estimateRented(root, machine(), "speech", 1000, { startSeconds: 120, secondsPerUnit: 6 }))).toBe(Math.ceil(6120 * 1.25) + RENTED_STOP_SECONDS);
    // the least cap that approves the run: the estimate and the stop
    expect(leastCap(estimate)).toBeCloseTo(0.1, 9);
    // never past a day, the longest a lease may live
    expect(rentedTimeLimit(estimate, 100)).toBe(RENTED_MAX_SECONDS);
  });

  it("a short job's estimate has its fixed overhead, and its cap a floor: a one-frame preview is not killed while Blender starts", () => {
    const withRole = (blender: Record<string, unknown>) => ({ ...(machine() as object), roles: { blender } }) as never;
    const preview = rentedBlenderEstimate(root, withRole({}), [{ frames: 1, engine: "eevee" }]);
    expect(preview).toMatchObject({ startSeconds: 180, overheadSeconds: 30, workSeconds: 1.5, seconds: 211.5 });
    expect(suggestedCapSeconds(preview)).toBe(180 + 30 + RENTED_FLOOR_SECONDS + RENTED_STOP_SECONDS);
    // one Blender start per round of processes side by side: 4 Eevee jobs three at a time, then a Cycles one
    const jobs: { frames: number; engine: "eevee" | "cycles" }[] = [1, 2, 3, 4].map(() => ({ frames: 1, engine: "eevee" }));
    const batch = rentedBlenderEstimate(root, withRole({ eeveeProcesses: 3 }), [...jobs, { frames: 1, engine: "cycles" }]);
    expect(batch.overheadSeconds).toBe(90);
  });

  it("stops a run that goes past what its approved cap buys, deletes the machine, and settles its real cost", async () => {
    // a $0.0503 cap at $1/h buys 181 s: the stop takes 180, the limit is 1 s
    const estimate = { ...estimateRented(root, machine(), "speech", 1, { startSeconds: 0.5, secondsPerUnit: 0.22 }) };
    expect(rentedTimeLimit(estimate, 0.0503)).toBe(1);
    let aborted = false;
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.0503,
      work: (s) => new Promise((_, reject) => {
        clock += 500;
        s.ready();
        clock += 1_500;
        s.signal.addEventListener("abort", () => { aborted = true; reject(s.signal.reason); });
      }),
    })).rejects.toThrow(/ran past maxSeconds .*it ran past what its ceiling of \$0\.0503 buys \(1 s\): cloud-gpu was deleted after 2 s/);
    expect(aborted).toBe(true);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(leaseFiles()).toEqual([]);
    const budget = await ledger();
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider" });
    expect(budget.counts.open).toBe(0);
    // a killed run teaches the next estimate: its unit took more than the 1.5 s it was given after the start
    const next = estimateRented(root, machine(), "speech", 1, { startSeconds: 0.5, secondsPerUnit: 0.22 });
    expect(next).toMatchObject({ basis: "measured", startSeconds: 0.5 });
    expect(next.workSeconds).toBeGreaterThanOrEqual(1.5);
  });

  it("one fast start does not shorten the next estimate: a high percentile of the runs, starts kept by the image they started from", () => {
    const assumed = { startSeconds: 999, secondsPerUnit: 99 };
    recordSpeed(root, "cloud-gpu", "speech", { startSeconds: 240, secondsPerUnit: 6, image: "base" });
    recordSpeed(root, "cloud-gpu", "speech", { startSeconds: 40, secondsPerUnit: 5, image: "recorded" });
    // the next start's image is not known: the slow start holds, not the mean of the two
    expect(estimateRented(root, machine(), "speech", 10, assumed)).toMatchObject({ basis: "measured", startSeconds: 240, workSeconds: 60 });
    // told it starts from this installation's image: that image's starts
    expect(estimateRented(root, machine(), "speech", 10, assumed, { image: "recorded" })).toMatchObject({ startSeconds: 40, workSeconds: 60 });
    // the record stays readable as before: its figures are the percentile's
    const record = JSON.parse(readFileSync(join(root, ".render", "rented-speeds.json"), "utf-8")).machines["cloud-gpu"].speech;
    expect(record).toMatchObject({ startSeconds: 240, secondsPerUnit: 6, runs: 2 });
  });

  it("a machine that could not be shown deleted keeps its reservation open, named in its lease, until it is stopped", async () => {
    const estimate = estimateRented(root, machine(), "speech", 1, { startSeconds: 600, secondsPerUnit: 600 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        clock += 50_000;
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/could not be shown deleted.*may still be running: its reservation of \$0\.39 stays open in the chan\/ser\/ep1 ledger until it is stopped: ask the operator to run `sergio machines stop pod/s);
    let budget = await ledger();
    expect(budget.counts.open).toBe(1);
    expect(budget.reservedMicros).toBe(toMicros(0.39));
    expect(budget.rentedMachines[0]).toMatchObject({ status: "open" });
    const [lease] = readLeases(join(root, ".render", "leases"));
    expect(leaseSpend(lease!)).toEqual({ ledger: "chan/series/ser/episodes/ep1", episode: UNIT, reserveId: budget.open[0]!.reserveId, unit: "chan/ser/ep1" });

    expect((await listRented(root)).leases[0]).toMatchObject({ id: pod, reservations: [{ ledger: "chan/ser/ep1", reserveId: budget.open[0]!.reserveId }] });
    // later the provider lets it go: the stop settles the real cost (100 s at $0.72/h) against the open reservation
    rp.undying.delete(pod);
    clock += 50_000;
    const stop = await stopLease(root, pod);
    expect(stop).toMatchObject({ stopped: pod, seconds: 100, budget: { settled: true, ledger: "chan/ser/ep1" } });
    budget = await ledger();
    expect(budget.counts.open).toBe(0);
    expect(budget.spentMicros).toBe(20_000);
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider", detail: { lease: pod, seconds: 100, stoppedAfterRun: true } });
  });

  it("a batch's machine left running keeps every payer's reservation open, each settled at its share when it is stopped", async () => {
    const OTHER = { channel: "chan", series: "ser", episode: "ep2" };
    const estimate = estimateRented(root, machine(), "speech", 4, { startSeconds: 600, secondsPerUnit: 150 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 4, split: [{ unit: UNIT, weight: 3 }, { unit: OTHER, weight: 1 }], estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        clock += 50_000;
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/may still be running: its reservation of \$0\.39 stays open in the chan\/ser\/ep1, chan\/ser\/ep2 ledgers by share until it is stopped: ask the operator to run `sergio machines stop pod/s);
    expect((await ledger()).counts.open).toBe(1);
    expect((await ledger(OTHER)).counts.open).toBe(1);
    const [lease] = readLeases(join(root, ".render", "leases"));
    expect(leaseSpend(lease!)).toBeNull();
    expect(leaseSpends(lease!).map((x) => [x.unit, x.share])).toEqual([["chan/ser/ep1", 0.75], ["chan/ser/ep2", 0.25]]);

    expect((await listRented(root)).leases[0]!.reservations).toEqual([
      { ledger: "chan/ser/ep1", reserveId: (await ledger()).open[0]!.reserveId, share: 0.75 },
      { ledger: "chan/ser/ep2", reserveId: (await ledger(OTHER)).open[0]!.reserveId, share: 0.25 },
    ]);
    // stopped later, after 100 s at $0.72/h ($0.02): three quarters to ep1, a quarter to ep2
    rp.undying.delete(pod);
    clock += 50_000;
    const stop = await stopLease(root, pod);
    expect(stop.budget).toMatchObject({ settled: true, ledger: "chan/ser/ep1, chan/ser/ep2" });
    expect((await ledger()).spentMicros).toBe(15_000);
    expect((await ledger(OTHER)).spentMicros).toBe(5_000);
    expect((await ledger(OTHER)).rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider", detail: { share: 0.25, batchCost: 0.02, stoppedAfterRun: true } });
  });

  it("a batch's machine seen gone is settled when each payer's own share is under what is reserved for it, and not when one is over", async () => {
    const OTHER = { channel: "chan", series: "ser", episode: "ep2" };
    const estimate = estimateRented(root, machine(), "speech", 4, { startSeconds: 600, secondsPerUnit: 150 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 4, split: [{ unit: UNIT, weight: 3 }, { unit: OTHER, weight: 1 }], estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/may still be running/);
    const started = Date.parse(readLeases(join(root, ".render", "leases"))[0]!.started);
    // $0.39 is reserved by share: $0.2925 and $0.0975. At $0.42 three quarters are $0.315
    clock = started + 2_100_000;
    rp.undying.delete(pod);
    rp.pods.get(pod)!.deleted = true;
    await expect(closeGone(root, pod)).rejects.toThrow(/would be settled at \$0\.315 for chan\/ser\/ep1, .*\$0\.29\d* is reserved for it: nothing was settled.*--cost-usd=/);
    expect([(await ledger()).counts.open, (await ledger(OTHER)).counts.open]).toEqual([1, 1]);
    // $0.20 is more than one payer's reservation, and no payer's share of it is
    clock = started + 1_000_000;
    expect((await closeGone(root, pod)).budget).toMatchObject({ settled: true, ledger: "chan/ser/ep1, chan/ser/ep2" });
    expect([(await ledger()).spentMicros, (await ledger(OTHER)).spentMicros]).toEqual([150_000, 50_000]);
  });

  it("a batch's machine seen gone is settled at each payer's share of what the operator says was billed", async () => {
    const OTHER = { channel: "chan", series: "ser", episode: "ep2" };
    const estimate = estimateRented(root, machine(), "speech", 4, { startSeconds: 600, secondsPerUnit: 150 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 4, split: [{ unit: UNIT, weight: 3 }, { unit: OTHER, weight: 1 }], estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/may still be running/);
    clock = Date.parse(readLeases(join(root, ".render", "leases"))[0]!.started) + 1_000_000;
    rp.undying.delete(pod);
    rp.pods.get(pod)!.deleted = true;
    expect((await closeGone(root, pod, 0.04)).budget).toMatchObject({ settled: true, cost: 0.04 });
    expect([(await ledger()).spentMicros, (await ledger(OTHER)).spentMicros]).toEqual([30_000, 10_000]);
  });

  it("a batch's machine seen gone keeps its lease until each payer is settled, and none is settled twice", async () => {
    const OTHER = { channel: "chan", series: "ser", episode: "ep2" };
    const estimate = estimateRented(root, machine(), "speech", 4, { startSeconds: 600, secondsPerUnit: 150 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 4, split: [{ unit: UNIT, weight: 3 }, { unit: OTHER, weight: 1 }], estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/may still be running/);
    // a file where the locks' folder of ep2's ledger goes
    const locks = join(episodePath(root, OTHER.channel, OTHER.series, OTHER.episode), ".locks");
    rmSync(locks, { recursive: true, force: true });
    writeFileSync(locks, "");
    clock = Date.parse(readLeases(join(root, ".render", "leases"))[0]!.started) + 100_000;
    rp.undying.delete(pod);
    rp.pods.get(pod)!.deleted = true;
    await expect(closeGone(root, pod)).rejects.toThrow(/its lease stays: chan\/ser\/ep2: .*Close it again once that is mended/);
    expect(leaseFiles()).toHaveLength(1);
    expect([(await ledger()).spentMicros, (await ledger(OTHER)).counts.open]).toEqual([15_000, 1]);
    rmSync(locks);
    clock += 100_000;
    // ep1 was settled at three quarters of $0.02, ep2 is now at a quarter of $0.04
    expect((await closeGone(root, pod)).budget).toMatchObject({ before: true, reason: expect.stringContaining("was settled earlier for this machine, at $0.015") });
    expect(leaseFiles()).toEqual([]);
    expect([(await ledger()).spentMicros, (await ledger(OTHER)).spentMicros]).toEqual([15_000, 10_000]);
  });

  it.each(["released", "unreadable"] as const)("a batch's machine seen gone keeps its lease where one payer was settled earlier and the other's reservation is %s", async (other) => {
    const OTHER = { channel: "chan", series: "ser", episode: "ep2" };
    const dirOf = (unit: typeof UNIT) => episodePath(root, unit.channel, unit.series, unit.episode);
    const estimate = estimateRented(root, machine(), "speech", 4, { startSeconds: 600, secondsPerUnit: 150 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 4, split: [{ unit: UNIT, weight: 3 }, { unit: OTHER, weight: 1 }], estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/may still be running/);
    clock += 100_000;
    rp.undying.delete(pod);
    rp.pods.get(pod)!.deleted = true;
    const settled = await settleSpend(dirOf(UNIT), {
      episode: UNIT, reserveId: (await ledger()).open[0]!.reserveId, cost: { currency: "USD", micros: 15_000 }, basis: "provider", detail: { lease: pod },
    });
    expect(settled.ok).toBe(true);
    if (other === "released") {
      const released = await releaseSpend(dirOf(OTHER), { episode: OTHER, reserveId: (await ledger(OTHER)).open[0]!.reserveId, reason: "nothing was started" });
      expect(released.ok).toBe(true);
    } else {
      const journal = join(dirOf(OTHER), JOURNAL_RELATIVE_PATH);
      writeFileSync(journal, `${readFileSync(journal, "utf-8")}{ cut short\n`);
    }
    for (const usd of [undefined, 0.04]) {
      await expect(closeGone(root, pod, usd)).rejects.toThrow(other === "released" ? /its lease stays: .*was released/ : /its lease stays: .*its ledger cannot be read/);
      expect(leaseFiles()).toHaveLength(1);
      expect((await ledger()).spentMicros).toBe(15_000);
    }
  });

  it("a stopped machine's payer whose settlement fails is kept to settle: listed, and settled by stopping it again, the others never twice", async () => {
    const OTHER = { channel: "chan", series: "ser", episode: "ep2" };
    const estimate = estimateRented(root, machine(), "speech", 4, { startSeconds: 600, secondsPerUnit: 150 });
    let pod = "";
    await expect(runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 4, split: [{ unit: UNIT, weight: 3 }, { unit: OTHER, weight: 1 }], estimate, approvedUsd: 0.39,
      work: async (s) => {
        pod = s.lease.id;
        rp.undying.add(pod);
        clock += 50_000;
        throw new Error("the model did not load");
      },
    })).rejects.toThrow(/may still be running/);
    // ep2's ledger cannot be written when the machine is stopped
    // (a file where its locks' folder goes: a mode of the journal's holds nobody who runs as root)
    const locks = join(episodePath(root, OTHER.channel, OTHER.series, OTHER.episode), ".locks");
    rmSync(locks, { recursive: true, force: true });
    writeFileSync(locks, "");
    rp.undying.delete(pod);
    clock += 50_000;
    const stop = await stopLease(root, pod);
    expect(stop).toMatchObject({ stopped: pod, seconds: 100, budget: { settled: false, retry: true } });
    expect(leaseFiles()).toEqual([]);
    expect((await ledger()).spentMicros).toBe(15_000);
    expect((await ledger(OTHER)).counts.open).toBe(1);
    // nor lost while its ledger cannot be read, which only a person mends (#427)
    rmSync(locks);
    const journal = join(episodePath(root, OTHER.channel, OTHER.series, OTHER.episode), "journal/events.jsonl");
    const whole = readFileSync(journal, "utf-8");
    writeFileSync(journal, `${whole}{\n`);
    expect(await stopLease(root, pod)).toMatchObject({ alreadyStopped: true, budget: { settled: false, retry: true } });
    writeFileSync(journal, whole);
    // its journal reads, and the settling does not go: a lock nobody can read
    mkdirSync(locks);
    writeFileSync(join(locks, `${Buffer.from("budget").toString("base64url")}.lock`), "half");
    // its wait passes at once: each look at the clock is a second later
    let now = Date.now();
    const passing = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    const unlocked = await stopLease(root, pod).finally(() => passing.mockRestore());
    expect(unlocked).toMatchObject({ alreadyStopped: true, budget: { settled: false, retry: true, reason: expect.stringContaining("is a lock that cannot be read") } });
    expect((await listRented(root)).unsettled).toHaveLength(1);
    rmSync(locks, { recursive: true });
    writeFileSync(locks, "");
    // the machine is gone and so is its lease; what is left to settle is not
    const listed = await listRented(root);
    expect(listed.leases).toEqual([]);
    expect(listed.unsettled).toEqual([expect.objectContaining({ lease: pod, machine: "cloud-gpu", seconds: 100, cost: 0.02, reservations: [expect.objectContaining({ ledger: "chan/ser/ep2", share: 0.25 })] })]);

    rmSync(locks);
    const again = await stopLease(root, pod);
    expect(again).toMatchObject({ stopped: pod, alreadyStopped: true, budget: { settled: true, ledger: "chan/ser/ep2" } });
    expect((await ledger(OTHER)).spentMicros).toBe(5_000);
    expect((await ledger()).spentMicros).toBe(15_000);
    expect((await listRented(root)).unsettled).toEqual([]);
  });

  it("starts nothing without the operator's approved cap, or under the estimate: nothing reserved, the estimate and the cap said", async () => {
    const estimate = estimateRented(root, machine(), "speech", 10, { startSeconds: 120, secondsPerUnit: 6 });
    const run = (approvedUsd?: number) => runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 10, unit: UNIT, estimate, ...(approvedUsd !== undefined ? { approvedUsd } : {}),
      work: async () => { throw new Error("must not start"); },
    });
    const without = await run().catch((e: unknown) => e);
    expect(without).toBeInstanceOf(RentedApprovalNeeded);
    expect((without as RentedApprovalNeeded).answer).toMatchObject({
      started: false, approval: "needed", machine: "cloud-gpu", pricePerHour: 1, estimate: { usd: 0.05, seconds: 180, basis: "assumed" }, cap: { usd: 0.17, seconds: 432 },
    });
    // the cap is 420 s (the floor) and the 180 s stop, up to the cent: $0.17, which buys 612 s at $1/h, 432 of them for the work
    expect((without as Error).message).toMatch(/at least \$0\.10: the estimate and the machine's stop/);
    expect((without as Error).message).toMatch(/Nothing was reserved or started.*call again with the same arguments and approvedUsd/);
    const under = await run(0.04).catch((e: unknown) => e);
    expect((under as RentedApprovalNeeded).answer).toMatchObject({ approval: "under-the-estimate", approvedUsd: 0.04 });
    // the estimate alone is not enough: the machine would be stopped before the work it estimates is done
    const estimateOnly = await run(0.05).catch((e: unknown) => e);
    expect((estimateOnly as RentedApprovalNeeded).answer).toMatchObject({ approval: "under-the-estimate", approvedUsd: 0.05 });
    // said as what it is: the estimate itself, short of the stop, not "under the estimate"
    expect((estimateOnly as Error).message).toMatch(/approvedUsd \$0\.05 is under \$0\.10, the estimate and the machine's stop/);
    expect(rp.pods.size).toBe(0);
    const budget = await ledger();
    expect(budget.rentedMachines).toHaveLength(0);
    expect(budget.counts).toMatchObject({ open: 0, released: 0, settled: 0 });
  });

  it("the approved cap is reserved and is the ceiling; a budget with less left lowers the ceiling, never past it", async () => {
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 150000\n");
    const estimate = estimateRented(root, machine(), "speech", 10, { startSeconds: 120, secondsPerUnit: 6 });
    const lines: string[] = [];
    let open = 0;
    let limit = 0;
    await runRented({
      libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 10, unit: UNIT, estimate, approvedUsd: 0.5, onLog: (l) => lines.push(l),
      work: async () => {
        const b = await ledger();
        open = b.reservedMicros;
        limit = b.rentedMachines[0]!.detail.limitSeconds as number;
        clock += 100_000;
      },
    });
    // $0.50 approved, $0.15 left in the budget: $0.15 reserved, which buys 540 s at $1/h; the machine stopped after 360, the rest is its stop's
    expect(open).toBe(150_000);
    expect(limit).toBe(360);
    expect(lines.join("\n")).toMatch(/approved: \$0\.5, of which the budget has \$0\.15 left; \$0\.15 reserved, and cloud-gpu is stopped after 360 s/);
    expect((await ledger()).counts.open).toBe(0);
  });

  it("a machine that never started (no stock) costs nothing: the reservation is released", async () => {
    rp.stock.clear();
    const estimate = estimateRented(root, machine(), "speech", 1, { startSeconds: 60, secondsPerUnit: 1 });
    await expect(runRented({ libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.1, work: async () => 1 })).rejects.toThrow();
    const budget = await ledger();
    expect(budget.spentMicros).toBe(0);
    expect(budget.counts.released).toBe(1);
  });

  it("a refusal says nothing was made only while no lease was written", () => {
    for (const code of ["host-refused", "refused-argument"]) {
      expect(nothingMade(new MachineError(code, "refused"), false), code).toBe(true);
      expect(nothingMade(new MachineError(code, "refused"), true), code).toBe(false);
    }
  });

  it("a machine whose provider the machines file names at another host is not started, and its reservation is released", async () => {
    const file = join(root, ".render", "machines.json");
    const gpu = MACHINES.machines["cloud-gpu"];
    writeFileSync(file, JSON.stringify({ machines: { "cloud-gpu": { ...gpu, provision: { ...gpu.provision, api: "https://elsewhere.example/v2" } } } }));
    const estimate = estimateRented(root, studioMachines(root).machines[0]!, "speech", 1, { startSeconds: 60, secondsPerUnit: 1 });
    const run = runRented({ libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate, approvedUsd: 0.1, work: async () => 1 });
    await expect(run).rejects.toThrow(file);
    await expect(run).rejects.toThrow("RUNPOD_API_BASE_URL");
    expect(rp.requests).toEqual([]);
    const budget = await ledger();
    expect(budget.spentMicros).toBe(0);
    expect(budget.counts).toMatchObject({ released: 1, open: 0, settled: 0 });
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
    const batch = await runBlenderBatch(where, [job(1, "eevee"), job(2, "eevee"), job(3, "cycles"), job(4, "eevee", true), job(5, "eevee")], { libraryRoot: root, unit: UNIT, approvedUsd: 1, onLog: (l) => lines.push(l) });
    expect(rp.pods.size).toBe(1);
    expect([...rp.pods.values()][0]!.deleted).toBe(true);
    expect(leaseFiles()).toEqual([]);
    expect(remoteCalls).toHaveLength(5);
    expect(remoteCalls.every((c) => c.destination === "root@203.0.113.9" && c.port === 40022 && c.bin === "~/sergio/.engine/blender/blender" && c.serialized)).toBe(true);
    expect(most).toBe(3);
    expect(remoteCalls.at(-1)!.kind).toBe("render");
    expect(batch.results.map((r) => r.ok)).toEqual([true, true, true, false, true]);
    expect(batch.rented).toMatchObject({ machine: "cloud-gpu", type: "GPU-A", startSeconds: 120, ledger: "chan/ser/ep1" });
    // three rounds of Blender starts (four Eevee jobs three at a time, one Cycles) at 30 s each
    expect(lines[0]).toMatch(/^Blender on the rented cloud-gpu: about 942 s \(start 180 s \+ overhead 90 s \+ 240 frames 672 s, assumed\), about \$0\.262 at its cap of \$1\/h; the cap to approve: \$0\.38/);
    const budget = await ledger();
    expect(budget.rentedMachines).toHaveLength(1);
    expect(budget.rentedMachines[0]!.detail).toMatchObject({ job: "blender-mixed", units: 240, unitName: "frames" });
    expect(budget.spentMicros).toBe(Math.round((batch.rented!.seconds * 0.72 / 3600) * 1e6));
  });

  it("what it drew is kept and said when what comes after fails, each job's; one that was put in the unit is not", async () => {
    const where = await placeBlender(root, "cloud-gpu");
    const unit = episodePath(root, "chan", "ser", "ep1");
    const failed = await answeringFor(async () => {
      await runBlenderBatch(where, [job(1, "eevee"), job(2, "eevee"), job(3, "eevee", true)], { libraryRoot: root, unit: UNIT, approvedUsd: 1 });
      writeFileSync(join(root, "out-2", "animation.mp4"), "the second");
      await putInUnit(root, unit, [{ path: join(unit, "assets/shot.mp4"), temporary: join(root, "out-2", "animation.mp4") }]);
      throw new Error("its sheet could not be read");
    }).then(() => "", (error: Error) => error.message);
    const kept = [...failed.matchAll(/animation\.mp4, made for render on cloud-gpu, is kept at ([^\s;]+)/g)].map(([, at]) => readFileSync(at!, "utf-8"));
    expect(kept, failed).toEqual(["mp4"]);
    expect(readFileSync(join(unit, "assets/shot.mp4"), "utf-8")).toBe("the second");
  });

  it("a shot is estimated from its own length (seconds × fps, or its clips), not a fixed 48 frames", async () => {
    const models = join(episodePath(root, "chan", "ser", "ep1"), "assets", "models");
    mkdirSync(models, { recursive: true });
    writeFileSync(join(models, "guide.glb"), rigGlb(BIPED));
    writeFileSync(join(models, "guide.clip.wave.glb"), rigGlb({ ...BIPED, clips: [{ name: "wave", seconds: 3, moves: [3] }] }));
    const tools = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
    const pi = { registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never;
    registerRigShotTools(pi);
    registerStageShotTools(pi);
    const units = async () => (await ledger()).rentedMachines.map((r) => r.detail.units);

    await tools.get("pva_rig_shot")!.execute("1", { ...UNIT, shotId: "ten-seconds", rigPath: "assets/models/guide.glb", seconds: 10, fps: 24, machine: "cloud-gpu", approvedUsd: 1 }, undefined, undefined);
    await tools.get("pva_rig_shot")!.execute("2", { ...UNIT, shotId: "waves", rigPath: "assets/models/guide.glb", clip: "wave", loops: 2, fps: 30, machine: "cloud-gpu", approvedUsd: 1 }, undefined, undefined);
    await tools.get("pva_stage_shot")!.execute("3", {
      ...UNIT, shotId: "stage", fps: 24, machine: "cloud-gpu", approvedUsd: 1,
      players: [{ name: "guide", rigPath: "assets/models/guide.glb", does: [{ clip: "wave" }, { seconds: 2 }] }],
    }, undefined, undefined);
    expect(await units()).toEqual([240, 180, 120]);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
  });

  it("a settings default may choose a rented machine, never approve it: the tool answers with the estimate and the cap, nothing made", async () => {
    const models = join(episodePath(root, "chan", "ser", "ep1"), "assets", "models");
    mkdirSync(models, { recursive: true });
    writeFileSync(join(models, "guide.glb"), rigGlb(BIPED));
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "executors:\n  blender: cloud-gpu\n");
    const tools = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
    registerRigShotTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
    const asked = await tools.get("pva_rig_shot")!.execute("1", { ...UNIT, shotId: "by-default", rigPath: "assets/models/guide.glb", seconds: 10, fps: 24 }, undefined, undefined);
    expect(asked.isError).toBeFalsy();
    expect(asked.details).toMatchObject({ started: false, approval: "needed", machine: "cloud-gpu", estimate: { usd: expect.any(Number) }, cap: { usd: expect.any(Number) } });
    expect(rp.pods.size).toBe(0);
    expect(existsSync(join(episodePath(root, "chan", "ser", "ep1"), "assets", "video"))).toBe(false);
    // with the cap the operator approved, it runs
    await tools.get("pva_rig_shot")!.execute("2", { ...UNIT, shotId: "by-default", rigPath: "assets/models/guide.glb", seconds: 10, fps: 24, approvedUsd: asked.details.cap.usd }, undefined, undefined);
    expect(rp.pods.size).toBe(1);
    expect((await ledger()).rentedMachines[0]).toMatchObject({ status: "settled", detail: { approvedUsd: asked.details.cap.usd } });
  });

  it("pva_make_face runs on a rented machine too: its sheet's renders counted, its cost in the episode's ledger", async () => {
    const models = join(episodePath(root, "chan", "ser", "ep1"), "assets", "models");
    mkdirSync(models, { recursive: true });
    writeFileSync(join(models, "guide.glb"), rigGlb(BIPED));
    const { registerFaceTools } = await import("../src/face-tools.js");
    const { faceSheetCells } = await import("@av/blender/face-make");
    const tools = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
    registerFaceTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
    const asked = await tools.get("pva_make_face")!.execute("1", { ...UNIT, rigPath: "assets/models/guide.glb", machine: "cloud-gpu" }, undefined, undefined);
    expect(asked.details).toMatchObject({ started: false, approval: "needed", machine: "cloud-gpu" });
    expect(rp.pods.size).toBe(0);
    // the fake engine makes no face files: the tool fails after the run, which is still started, deleted and paid
    await tools.get("pva_make_face")!.execute("2", { ...UNIT, rigPath: "assets/models/guide.glb", machine: "cloud-gpu", approvedUsd: 1 }, undefined, undefined).catch(() => undefined);
    expect(remoteCalls.map((c) => c.kind)).toEqual(["face-make"]);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect((await ledger()).rentedMachines[0]).toMatchObject({ status: "settled", detail: { units: faceSheetCells().length + 1, unitName: "frames" } });
  });

  it("deletes the machine when the engine cannot be installed, and records the cost", async () => {
    setMachineDeps({
      exec: async () => ({ code: 0, stdout: "", stderr: "" }), pool: new TunnelPool(),
      rent: { deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep }, publicKey: "k", ssh: () => async () => ({ code: 0, stdout: "", stderr: "" }), sshIntervalMs: 0, now: () => clock, signals: new EventEmitter() as EventEmitter & SignalSource },
      blender: { bootstrap: async () => { clock += 30_000; throw new Error("Blender 5.2.5 did not install"); } },
    });
    const where = await placeBlender(root, "cloud-gpu");
    await expect(runBlenderBatch(where, [job(1, "eevee")], { libraryRoot: root, unit: UNIT, approvedUsd: 1 })).rejects.toThrow(/did not install \(cloud-gpu was deleted after 30 s/);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(leaseFiles()).toEqual([]);
    expect((await ledger()).rentedMachines[0]!.status).toBe("settled");
  });
});

describe("the capability report and the operator's list and stop", () => {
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

    const list = await listRented(root);
    expect(list).toMatchObject({ leases: [{ machine: "cloud-gpu", id: rented.lease.id, owner: "run-7", listed: true, state: "RUNNING", ageSeconds: 600 }], instances: [{ id: rented.lease.id, leased: true, ageSeconds: 600 }] });
    expect(list.costSoFar).toBeCloseTo(0.12, 9);
    await expect(stopLease(root, "pod-nobody")).rejects.toThrow(/only a machine the studio started/);
    const stop = await stopLease(root, rented.lease.id);
    expect(stop).toMatchObject({ stopped: rented.lease.id, seconds: 600, leaseRemoved: true });
    expect(leaseFiles()).toEqual([]);
    expect(readFileSync(join(root, ".render", "machines.json"), "utf-8")).not.toContain(RUNPOD_KEY);
    expect(machinesCapabilities(await machinesReport(root, {}))["rented-leftovers"]).toEqual({ available: true, detail: "no rented machine is running" });
  });
});
