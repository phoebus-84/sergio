// ---------------------------------------------------------------------------
// The rented door as an integration is handed it (ADR-0074, ADR-0060)
// ---------------------------------------------------------------------------
// `call.services.rented` is runRented, bound to the call's unit and signal:
// against @av/machines' fake RunPod and a fake SSH (no real cloud, no
// network, a scratch library), what keeps the money honest holds through it.
// Nothing starts without the approved cap, and the answer is the studio's;
// the cap is reserved within the budget and the machine stopped at what it
// buys, an estimate handed in buys nothing; the real cost is settled; the
// machine is deleted when the work fails and when the call is cancelled.
// Machine names are made up.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { defineIntegration, RENTED_APPROVAL_NEEDED, type RentedRequest, type RentedService, type UnitToolCall } from "@av/integration";
import { libraryLedgerDir, readBudget } from "@studio/contracts/src/budget.mjs";
import { episodePath, seriesPath, sourcePath } from "@studio/contracts/src/layout.mjs";
import { callFor, registerIntegrations } from "../src/integration-host.js";
import { setMachineDeps } from "../src/machines.js";
import { closeRentedOnShutdown, RentedApprovalNeeded } from "../src/rented.js";

const UNIT = { channel: "chan", series: "ser", episode: "ep1" };
const MACHINES = {
  machines: {
    "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1 }, roles: { "heavy-gpu": {} } },
    "gpu-box": { ssh: "gpu-box", roles: { comfyui: { url: "http://comfy.test:8188" } } },
  },
};
// 120 s start + 10 units of 6 s: 180 s at $1/h is $0.05; the least cap adds the stop (180 s): $0.10; the cap to ask for, $0.17.
const WORK: RentedRequest = { machine: "cloud-gpu", job: "speech", units: 10, unitName: "lines", assumed: { startSeconds: 120, secondsPerUnit: 6 } };

let root: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
let commands: string[];
const saved: Record<string, string | undefined> = {};

const leaseFiles = () => {
  const dir = join(root, ".render", "leases");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};
const ledger = () => readBudget(episodePath(root, UNIT.channel, UNIT.series, UNIT.episode));
const allDeleted = () => [...rp.pods.values()].every((p) => p.deleted);

/** The services a call of a budgeted unit tool gets, as registerIntegrations builds them. */
function rentedOf(params: Record<string, unknown> = UNIT, signal?: AbortSignal, unit: true | "budgeted" = "budgeted"): RentedService {
  const tool = { name: "pva_rent_test", label: "Rent", description: "Rents.", unit, parameters: { type: "object" as const, properties: {} }, execute: async () => ({ content: [], details: {} }) };
  const made = callFor({ id: "rent-test" }, tool, params, { toolCallId: "call-1", signal, onUpdate: undefined }, root);
  return (made.call as UnitToolCall).services.rented;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-rented-service-"));
  for (const name of ["AVG_MACHINES", "AVG_LIBRARY_ROOT"]) saved[name] = process.env[name];
  delete process.env.AVG_MACHINES;
  process.env.AVG_LIBRARY_ROOT = root;
  mkdirSync(join(root, ".render"), { recursive: true });
  mkdirSync(episodePath(root, UNIT.channel, UNIT.series, UNIT.episode), { recursive: true });
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(MACHINES));
  clock = Date.parse("2026-12-19T10:00:00Z");
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  commands = [];
  const exec: Exec = async (destination, command) => {
    commands.push(`${destination} ${command}`);
    return { code: 0, stdout: `ran ${command}`, stderr: "" };
  };
  setMachineDeps({
    exec, pool: new TunnelPool(),
    rent: {
      deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0, now: () => clock,
      signals: new EventEmitter() as EventEmitter & SignalSource,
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

describe("the rented door an integration is handed", () => {
  it("knows the machines file's rented machines, and refuses one that is not rented", async () => {
    const rented = rentedOf();
    expect(await rented.machine("cloud-gpu")).toEqual({ name: "cloud-gpu", provider: "runpod", roles: ["heavy-gpu"], maxPerHour: 1 });
    await expect(rented.machine("gpu-box")).rejects.toThrow("gpu-box is not rented");
    await expect(rented.machine("nowhere")).rejects.toThrow(/there is no machine "nowhere"/);
    const estimate = await rented.estimate(WORK);
    expect(estimate).toMatchObject({ machine: "cloud-gpu", seconds: 180, pricePerHour: 1, basis: "assumed" });
    expect(rented.describe(estimate, "lines")).toMatch(/^cloud-gpu: about 180 s .* the cap to approve: \$0\.17 /);
  });

  it("starts nothing without the approved cap, or under the estimate and the stop: nothing reserved, and the tool's answer is the studio's", async () => {
    let ran = false;
    for (const approvedUsd of [undefined, 0.05]) {
      const error = await rentedOf().run({ ...WORK, ...(approvedUsd !== undefined ? { approvedUsd } : {}) }, async () => { ran = true; }).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(RentedApprovalNeeded);
      expect((error as RentedApprovalNeeded).code).toBe(RENTED_APPROVAL_NEEDED);
      expect((error as RentedApprovalNeeded).answer).toMatchObject({ started: false, approval: approvedUsd === undefined ? "needed" : "under-the-estimate", machine: "cloud-gpu" });
    }
    expect(ran).toBe(false);
    expect(rp.pods.size).toBe(0);
    expect((await ledger()).rentedMachines).toEqual([]);

    // registered, a tool that lets the error through answers with the estimate and the cap, not a failure
    const tools = new Map<string, { execute: (...a: unknown[]) => Promise<{ content: { text: string }[]; details: unknown; isError?: boolean }> }>();
    registerIntegrations({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never, [defineIntegration({
      id: "rent-test", version: "0.1.0",
      tools: [{
        name: "pva_rent_test", label: "Rent", description: "Rents.", unit: "budgeted", parameters: { type: "object", properties: {} },
        async execute(_params, call: UnitToolCall) {
          await call.services.rented.run(WORK, async () => 1);
          return { content: [{ type: "text", text: "rented" }], details: {} };
        },
      }],
    })], { libraryRoot: () => root });
    const answer = await tools.get("pva_rent_test")!.execute("call-1", UNIT, undefined, undefined);
    expect(answer.isError).toBeUndefined();
    expect(answer.details).toMatchObject({ started: false, approval: "needed", cap: { usd: 0.17 } });
    expect(rp.pods.size).toBe(0);
  });

  it("reserves the approved cap within the budget, holds the machine to what it buys, and an estimate handed in buys nothing", async () => {
    mkdirSync(seriesPath(root, UNIT.channel, UNIT.series), { recursive: true });
    writeFileSync(join(seriesPath(root, UNIT.channel, UNIT.series), "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 150000\n");
    // a forged estimate at a hundredth of the price would buy a hundred times the time: it is not read
    const forged = { ...WORK, approvedUsd: 0.5, estimate: { pricePerHour: 0.01, usd: 0.0005 } } as RentedRequest;
    const done = await rentedOf().run(forged, async (s) => {
      clock += 60_000;
      s.ready();
      clock += 30_000;
      return (await s.exec("nvidia-smi")).stdout;
    });
    // $0.50 approved, $0.15 left: $0.15 reserved, which buys 540 s at $1/h; the machine is stopped after 360, the rest is its stop's
    expect(done.ceiling).toEqual({ usd: 0.15, seconds: 360 });
    expect(done.estimate).toMatchObject({ pricePerHour: 1, seconds: 180 });
    expect(done.result).toBe("ran nvidia-smi");
    expect(commands.filter((c) => c.includes("nvidia-smi"))).toEqual(["root@203.0.113.9 nvidia-smi"]);
  });

  it("settles the real cost (seconds × the provider's price) in the unit's ledger, and a source's in the library's", async () => {
    const done = await rentedOf().run({ ...WORK, approvedUsd: 0.2 }, async (s) => {
      expect(s.ledger).toBe("chan/ser/ep1");
      expect(s.lease).toMatchObject({ type: "GPU-A", region: "EU-RO-1", pricePerHour: 0.72 });
      clock += 90_000;
      return 1;
    });
    expect(done).toMatchObject({ machine: "cloud-gpu", provider: "runpod", seconds: 90, pricePerHour: 0.72, ledger: "chan/ser/ep1" });
    expect(done.cost).toBeCloseTo(0.018, 9);
    expect((await ledger()).spentMicros).toBe(18_000);
    expect(allDeleted()).toBe(true);
    expect(leaseFiles()).toEqual([]);

    mkdirSync(sourcePath(root, "chan", "archive"), { recursive: true });
    const library = await rentedOf({ channel: "chan", source: "archive" }, undefined, true).run({ ...WORK, approvedUsd: 0.2 }, async (s) => {
      expect(s.ledger).toBe("library");
      clock += 10_000;
      return 1;
    });
    expect(library.ledger).toBe("library");
    expect((await readBudget(libraryLedgerDir(root))).spentMicros).toBe(2_000);
  });

  it("deletes the machine when the work fails, and when the call is cancelled, and settles what it lived", async () => {
    await expect(rentedOf().run({ ...WORK, approvedUsd: 0.2 }, async () => {
      clock += 50_000;
      throw new Error("the model did not load");
    })).rejects.toThrow(/the model did not load \(cloud-gpu was deleted after 50 s; it cost \$0\.01/);
    expect(allDeleted()).toBe(true);
    expect(leaseFiles()).toEqual([]);
    expect((await ledger()).spentMicros).toBe(10_000);

    const controller = new AbortController();
    await expect(rentedOf(UNIT, controller.signal).run({ ...WORK, approvedUsd: 0.2 }, (s) => new Promise((_, reject) => {
      s.signal.addEventListener("abort", () => reject(s.signal.reason), { once: true });
      clock += 25_000;
      controller.abort(new Error("cancelled by the operator"));
    }))).rejects.toThrow(/cloud-gpu was deleted after 25 s/);
    expect(rp.pods.size).toBe(2);
    expect(allDeleted()).toBe(true);
    expect(leaseFiles()).toEqual([]);
    const budget = await ledger();
    expect(budget.spentMicros).toBe(15_000);
    expect(budget.counts.open).toBe(0);
  });
});

// Last in this file: once the process is closing, no rented run of this module starts again.
describe("the process ends while a run started through the service works", () => {
  it("stops and deletes its machine, settles what it lived, and starts nothing after", async () => {
    let started: () => void = () => undefined;
    const working = new Promise<void>((r) => (started = r));
    const run = rentedOf().run({ ...WORK, approvedUsd: 0.2 }, (s) => new Promise<never>((_, reject) => {
      s.signal.addEventListener("abort", () => reject(s.signal.reason), { once: true });
      clock += 40_000;
      started();
    }));
    run.catch(() => undefined);
    await working;
    expect([...rp.pods.values()].some((p) => !p.deleted)).toBe(true);

    // what the MCP server's close and Pi's quit call (session_shutdown with no reason)
    const said: string[] = [];
    const closed = await closeRentedOnShutdown(undefined, (line) => void said.push(line));
    expect(closed?.left).toEqual([]);
    expect(said.join("\n")).toMatch(/stopped 1 rented machine/);
    expect(allDeleted()).toBe(true);
    expect(leaseFiles()).toEqual([]);
    await expect(run).rejects.toThrow(/interrupted|closing|quit/i);
    const budget = await ledger();
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider" });
    expect(budget.counts.open).toBe(0);
    expect(budget.spentMicros).toBe(8_000);

    // closing: a run asked for through the service now starts and reserves nothing
    await expect(rentedOf().run({ ...WORK, approvedUsd: 0.2 }, async () => 1)).rejects.toThrow(/closing/);
    expect(rp.pods.size).toBe(1);
    expect((await ledger()).rentedMachines).toHaveLength(1);
  });
});
