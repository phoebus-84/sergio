// ---------------------------------------------------------------------------
// A studio process that ends while it rents a machine (ADR-0060)
// ---------------------------------------------------------------------------
// Against @av/machines' fake RunPod and a fake signal source: Ctrl-C settles
// what the machine lived before the process exits; the MCP server closing
// and Pi quitting stop every machine this process rented, settle each one's
// cost, and say which lease is left when one cannot be shown deleted; once
// the process is closing, no new run starts.
// ---------------------------------------------------------------------------

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool, type SignalSource } from "@av/machines";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { createToolHost } from "../mcp/host.js";
import { setMachineDeps } from "../src/machines.js";
import { closeRentedOnShutdown, estimateRented, runRented } from "../src/rented.js";

const EXTENSION = new URL("../extensions/index.ts", import.meta.url).href;
// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import(EXTENSION); }, 60_000);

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

describe("a start cut short", () => {
  it("after the provider made the machine: settles what it lived from its lease, not the whole reservation", async () => {
    // the pod is made, then Ctrl-C comes while it waits for its address
    rp.addressAfter = Number.POSITIVE_INFINITY;
    rp.onCreate = () => void signals.emit("SIGINT", "SIGINT");
    const { run } = longRun();
    await expect(run).rejects.toThrow(/SIGINT|interrupted/);
    expect(rp.pods.size).toBe(1);
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    const spent = (await readBudget(unitDir())).rentedMachines[0]!;
    expect(spent).toMatchObject({ status: "settled", basis: "provider", detail: { ok: false } });
    // seconds at $1/h: well under a cent, not the $1 reserved
    expect(spent.cost!.micros).toBeLessThan(10_000);
    expect(exits.map((e) => e.code)).toEqual([130]);
  });

  it("before anything was made: releases the reservation, nothing charged", async () => {
    // Ctrl-C while the provider is asked for its GPU types, before any create
    const fetch = rp.fetch;
    setMachineDeps({
      exec: async () => ({ code: 0, stdout: "", stderr: "" }), pool: new TunnelPool(),
      rent: {
        deps: {
          fetch: async (url, init) => {
            if (init.method === "GET" && url.includes("/catalog/")) signals.emit("SIGINT", "SIGINT");
            return fetch(url, init);
          },
          env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep,
        },
        publicKey: "ssh-ed25519 AAAA test", ssh: () => async () => ({ code: 0, stdout: "", stderr: "" }), sshIntervalMs: 0, signals,
        exit: (code) => void exits.push({ code, journal: journal() }),
      },
    });
    const { run } = longRun();
    await expect(run).rejects.toThrow(/SIGINT|interrupted|abort/i);
    expect(rp.pods.size).toBe(0);
    const budget = await readBudget(unitDir());
    expect(budget.rentedMachines).toEqual([expect.objectContaining({ status: "released" })]);
    expect(budget.counts).toMatchObject({ open: 0, settled: 0, released: 1 });
    expect(budget.spentMicros).toBe(0);
  });
});

describe("the process ends: the MCP server closes, Pi quits", () => {
  it("Pi switching session leaves a run alone; the MCP server closing (no reason) stops it, settles it, and says nothing is left", async () => {
    const { run, working } = longRun();
    await working;
    // a session switch is not the process ending: the run goes on
    expect(await closeRentedOnShutdown("new")).toBeNull();
    expect([...rp.pods.values()].some((p) => !p.deleted)).toBe(true);

    // the extension's session_shutdown, as the MCP server emits it when it closes (no reason), before it exits
    const said: string[] = [];
    const host = createToolHost({
      mode: "test", cwd: root, modelRegistry: { getApiKeyForProvider: async () => undefined },
      notify: (line) => void said.push(line), setStatus: () => undefined, message: () => undefined,
    });
    ((await import(EXTENSION)).default as (api: unknown) => void)(host.api);
    await host.emit("session_shutdown");

    // when the handler returns, the machine is gone and its real cost settled: the process may exit now
    expect([...rp.pods.values()].every((p) => p.deleted)).toBe(true);
    expect(leaseFiles()).toEqual([]);
    expect(journal()).toContain("spend-settled");
    await expect(run).rejects.toThrow(/interrupted|closing|quit/i);
    expect((await readBudget(unitDir())).rentedMachines[0]).toMatchObject({ status: "settled" });
    expect(said.join("\n")).toMatch(/stopped 1 rented machine/);
    expect(exits).toEqual([]);

    // closing: a run asked for now starts nothing and reserves nothing
    const before = journal();
    const late = longRun();
    await expect(late.run).rejects.toThrow(/closing/);
    expect(journal()).toBe(before);
    expect(rp.pods.size).toBe(1);
  });
});
