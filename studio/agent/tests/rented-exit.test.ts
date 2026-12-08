// ---------------------------------------------------------------------------
// A studio process that ends while it rents a machine (ADR-0060)
// ---------------------------------------------------------------------------
// Against @av/machines' fake RunPod and a fake signal source: Ctrl-C settles
// what the machine lived before the process exits.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool, type SignalSource } from "@av/machines";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { setMachineDeps } from "../src/machines.js";
import { estimateRented, runRented } from "../src/rented.js";

let root: string;
let rp: ReturnType<typeof fakeRunPod>;
let signals: EventEmitter & SignalSource;
let exits: { code: number; journal: string }[];
const saved: Record<string, string | undefined> = {};
const UNIT = { channel: "chan", series: "ser", episode: "ep1" };
const MACHINES = {
  machines: {
    "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1 }, roles: { "heavy-gpu": {} } },
  },
};

const unitDir = () => episodePath(root, UNIT.channel, UNIT.series, UNIT.episode);
const journal = () => (existsSync(join(unitDir(), JOURNAL_RELATIVE_PATH)) ? readFileSync(join(unitDir(), JOURNAL_RELATIVE_PATH), "utf-8") : "");
const leaseFiles = () => {
  const dir = join(root, ".render", "leases");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};
const machine = () => ({ name: "cloud-gpu", ssh: "", provision: MACHINES.machines["cloud-gpu"].provision, roles: {} }) as never;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-rented-exit-"));
  for (const name of ["AVG_MACHINES", "AVG_LIBRARY_ROOT"]) saved[name] = process.env[name];
  delete process.env.AVG_MACHINES;
  process.env.AVG_LIBRARY_ROOT = root;
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(MACHINES));
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  signals = new EventEmitter() as EventEmitter & SignalSource;
  exits = [];
  setMachineDeps({
    exec: async () => ({ code: 0, stdout: "", stderr: "" }), pool: new TunnelPool(),
    rent: {
      deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      publicKey: "ssh-ed25519 AAAA test", ssh: () => async () => ({ code: 0, stdout: "", stderr: "" }), sshIntervalMs: 0,
      signals,
      // what the ledger held when the process would have exited
      exit: (code) => void exits.push({ code, journal: journal() }),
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

/** A run whose work waits until its signal is aborted; `working` resolves once the machine is up and the work started. */
function longRun() {
  let started: () => void = () => undefined;
  const working = new Promise<void>((r) => (started = r));
  const estimate = estimateRented(root, machine(), "speech", 10, { startSeconds: 120, secondsPerUnit: 6 });
  const run = runRented({
    libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 10, unit: UNIT, estimate, approvedUsd: 1,
    work: (session) => new Promise<never>((_, reject) => {
      session.signal.addEventListener("abort", () => reject(session.signal.reason), { once: true });
      started();
    }),
  });
  run.catch(() => undefined);
  return { run, working };
}

describe("Ctrl-C while a rented run works", () => {
  it("deletes the machine and settles what it lived before the process exits, not after", async () => {
    const { run, working } = longRun();
    await working;
    signals.emit("SIGINT", "SIGINT");
    await expect(run).rejects.toThrow(/SIGINT/);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(exits).toHaveLength(1);
    expect(exits[0]!.code).toBe(130);
    // the exit came once the real cost was in the ledger: nothing left open for a process that is gone
    expect(exits[0]!.journal).toContain("spend-settled");
    expect((await readBudget(unitDir())).rentedMachines[0]).toMatchObject({ status: "settled" });
  });
});
