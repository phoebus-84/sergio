// ---------------------------------------------------------------------------
// What a rented machine is settled at, and at what price it was approved (ADR-0115)
// ---------------------------------------------------------------------------
// The files a rented run leaves in the library's .render say what to stop and
// for how long it lived; what may be settled is held to the reservation in
// the journal. A price approved is the price the machines file had when it
// was asked. A record that is there and cannot be read is never "none".
// Against @av/machines' fake provider: no real cloud.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { readBudget, reserveSpend, toMicros } from "@studio/contracts/src/budget.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { setMachineDeps, studioMachines } from "../src/machines.js";
import { estimateRented, RentedApprovalNeeded, runRented } from "../src/rented.js";
import { listRented, rentedNotice, stopLease } from "../src/rented-admin.js";

const UNIT = { channel: "chan", series: "ser", episode: "ep1" };
const provision = { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1 };
let root: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
const saved: Record<string, string | undefined> = {};

const at = (...names: string[]) => join(root, ".render", ...names);
const machinesFile = (change: object = {}, more: object = {}) =>
  writeFileSync(at("machines.json"), JSON.stringify({ machines: { "cloud-gpu": { provision: { ...provision, ...change }, roles: { "heavy-gpu": {} } }, ...more } }));
const unitDir = () => episodePath(root, UNIT.channel, UNIT.series, UNIT.episode);
const ledger = () => readBudget(unitDir());
const estimate = (units = 1) => estimateRented(root, studioMachines(root).machines[0]!, "speech", units, { startSeconds: 120, secondsPerUnit: 60 });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-prices-"));
  for (const name of ["AVG_MACHINES", "AVG_LIBRARY_ROOT"]) saved[name] = process.env[name];
  delete process.env.AVG_MACHINES;
  process.env.AVG_LIBRARY_ROOT = root;
  mkdirSync(at(), { recursive: true });
  machinesFile();
  clock = Date.now();
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  const exec: Exec = async () => ({ code: 0, stdout: "", stderr: "" });
  setMachineDeps({
    exec, pool: new TunnelPool(),
    rent: {
      deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep }, publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0,
      now: () => clock, signals: new EventEmitter() as EventEmitter & SignalSource,
    },
  });
});

afterEach(() => {
  setMachineDeps();
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  rmSync(root, { recursive: true, force: true });
});

/** A run whose machine could not be shown deleted: its lease is left, its reservation of $0.39 open. Answers the lease's file and id. */
async function leftRunning(): Promise<{ id: string; file: string }> {
  let id = "";
  await expect(runRented({
    libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate: estimate(), approvedUsd: 0.39,
    work: async (s) => {
      id = s.lease.id;
      rp.undying.add(id);
      clock += 50_000;
      throw new Error("the model did not load");
    },
  })).rejects.toThrow(/may still be running/);
  rp.undying.delete(id);
  clock += 50_000;
  return { id, file: at("leases", readdirSync(at("leases")).find((name) => name.endsWith(".json"))!) };
}
const edit = (file: string, change: (body: any) => void) => {
  const body = JSON.parse(readFileSync(file, "utf-8"));
  change(body);
  writeFileSync(file, JSON.stringify(body));
};

describe("what a machine left running is settled at", () => {
  it("is its time at the price its lease has, where that is one the reservation allows", async () => {
    const { id } = await leftRunning();
    expect((await stopLease(root, id)).budget).toMatchObject({ settled: true });
    expect((await ledger()).spentMicros).toBe(20_000);
  });

  it("is its time at the reservation's cap per hour, where the lease's price is none that the reservation allows", async () => {
    for (const price of [0, -5, 1e9, null, "0.1"]) {
      rmSync(unitDir(), { recursive: true, force: true });
      const { id, file } = await leftRunning();
      edit(file, (lease) => { lease.pricePerHour = price; });
      const { budget } = await stopLease(root, id);
      expect(budget, String(price)).toMatchObject({ settled: true, note: expect.stringMatching(/\$1\/h/) });
      const { spentMicros, rentedMachines, counts } = await ledger();
      expect(spentMicros, String(price)).toBe(toMicros(100 / 3600));
      expect(rentedMachines[0], String(price)).toMatchObject({ basis: "estimate", detail: { pricePerHour: 1 } });
      expect(counts.open).toBe(0);
    }
  });

  it("is no longer than since the reservation was made, and starts no earlier than it", async () => {
    const { id, file } = await leftRunning();
    edit(file, (lease) => { lease.started = new Date(clock - 40 * 86_400_000).toISOString(); });
    await stopLease(root, id);
    const { spentMicros } = await ledger();
    expect(spentMicros).toBeGreaterThanOrEqual(20_000);
    expect(spentMicros).toBeLessThan(40_000);
  });

  it("is the share its reservation has of it, whatever the lease says of shares", async () => {
    const { id, file } = await leftRunning();
    edit(file, (lease) => { lease.meta.spend.share = 0.01; });
    await stopLease(root, id);
    expect((await ledger()).spentMicros).toBe(20_000);
  });

  it("closes only a reservation made for that machine", async () => {
    const other = await reserveSpend(unitDir(), { episode: UNIT, capability: "video.generate", provider: "fal", estimate: { currency: "USD", micros: 5_000_000 } });
    if (!other.ok) throw new Error(other.reason);
    const { id, file } = await leftRunning();
    edit(file, (lease) => { lease.meta.spend.reserveId = other.reserveId; });
    const { budget } = await stopLease(root, id);
    expect(budget).toMatchObject({ settled: false, reason: expect.stringMatching(/was not made for/) });
    expect((await ledger()).counts).toMatchObject({ open: 2, settled: 0 });
  });

  it("is worked out again from an unsettled record, never read from it", async () => {
    const { id, file } = await leftRunning();
    const { file: _none, ...lease } = JSON.parse(readFileSync(file, "utf-8"));
    rmSync(file);
    mkdirSync(at("unsettled"));
    for (const report of [{ seconds: 100, cost: 0 }, { seconds: 100, cost: 900 }]) {
      writeFileSync(at("unsettled", `${id}.json`), JSON.stringify({ lease, report, at: new Date(clock).toISOString() }));
      if ((await ledger()).counts.open === 1) await stopLease(root, id);
      expect((await ledger()).spentMicros).toBe(20_000);
    }
  });
});

describe("a start that its provider's command refused", () => {
  const aws = { provider: "aws", types: ["c8a.large"], region: "eu-west-1", user: "ubuntu", securityGroups: ["sg-1"], keyName: "k", image: "ami-0123456789", pricePerHour: 0.5, maxPerHour: 1 };
  type Answer = { code: number; stderr: string; stdout?: string; timedOut?: boolean };
  /** What the command answers, one after the other, the last from then on. */
  const start = async (given: Answer | Answer[], on = "run-instances", blockOf: object = aws, past: () => void = () => undefined, meanwhile: () => void = () => undefined, says: string | RegExp = "") => {
    const answers = [given].flat();
    const last = answers.at(-1)!;
    machinesFile();
    writeFileSync(at("machines.json"), JSON.stringify({ machines: { "cloud-gpu": { provision: blockOf, roles: {} } } }));
    const groups = JSON.stringify({ SecurityGroups: [{ GroupId: "sg-1", IpPermissions: [{ IpProtocol: "tcp", FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: "0.0.0.0/0" }] }] }] });
    const run = async (_program: string, args: string[]) => {
      if (args.includes(on)) {
        if (answers.length === 0) past();
        meanwhile();
        return { stdout: "", ...(answers.shift() ?? last) };
      }
      return { code: 0, stderr: "", stdout: args.includes("describe-security-groups") ? groups : "{}" };
    };
    setMachineDeps({ rent: { deps: { run, sleep: noSleep, env: {} }, publicKey: "k", sshIntervalMs: 0, now: () => clock, signals: new EventEmitter() as EventEmitter & SignalSource } });
    await expect(runRented({ libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate: estimate(), approvedUsd: 1, work: async () => 1 })).rejects.toThrow(says || last.stderr);
    expect(answers).toEqual([]);
    return (await ledger()).counts;
  };

  it("made nothing: the reservation is released, not settled", async () => {
    expect(await start({ code: 252, stderr: "Unknown options: --no-such" })).toMatchObject({ released: 1, settled: 0, open: 0 });
  });

  it("nor did one refused before a machine was asked for", async () => {
    expect(await start({ code: 254, stderr: "An error occurred (RequestLimitExceeded)" }, "describe-security-groups")).toMatchObject({ released: 1, settled: 0, open: 0 });
  });

  it("whose answer was lost may have made one: it is settled at what was reserved", async () => {
    expect(await start({ code: 255, stderr: "Connection was closed before we received a valid response" })).toMatchObject({ released: 0, settled: 1, open: 0 });
  });

  const LOST = { code: 1, stderr: "", timedOut: true };
  const TWO = { ...aws, types: ["c8a.large", "c8a.xlarge"], pricePerHour: { "c8a.large": 0.5, "c8a.xlarge": 0.6 } };
  const NO_ROOM = "InsufficientInstanceCapacity";
  it.each<[string, Answer[], object?]>([
    // Nothing else is tried then: the answers given are all that is asked for.
    ["by a refusal", [LOST, { code: 254, stderr: "An error occurred (RequestLimitExceeded)" }]],
    ["by a lost one and a refusal", [LOST, LOST, { code: 254, stderr: "An error occurred (RequestLimitExceeded)" }]],
    ["by there being no room", [LOST, { code: 254, stderr: NO_ROOM }]],
    ["by there being no room, with another type to try", [LOST, { code: 254, stderr: NO_ROOM }], TWO],
    ["by no room said as the connection was cut, with another type to try", [{ code: 255, stderr: NO_ROOM }], TWO],
    ["by credentials that ran out", [LOST, { code: 254, stderr: "An error occurred (ExpiredToken)" }]],
  ])("a lost answer is not made up for %s: it is settled at what was reserved", async (_what, answers, block) => {
    expect(await start(answers, "run-instances", block)).toMatchObject({ released: 0, settled: 1, open: 0 });
  });

  it("with an answer lost and no room, no other type is started, though it would be made", async () => {
    let made = 0;
    const counts = await start([LOST, { code: 254, stderr: NO_ROOM }], "run-instances", TWO, () => { made += 1; });
    expect(counts).toMatchObject({ released: 0, settled: 1, open: 0 });
    expect(made).toBe(0);
  });

  it.each<[string, Answer[], object]>([
    ["settled where an answer was lost", [LOST, { code: 254, stderr: "An error occurred (RequestLimitExceeded)" }], { released: 0, settled: 1 }],
    ["settled where an answer could not be read", [{ code: 0, stderr: "", stdout: "{" }], { released: 0, settled: 1 }],
    ["released where every answer refused it", [{ code: 254, stderr: "An error occurred (RequestLimitExceeded)" }], { released: 1, settled: 0 }],
  ])("whose time limit passes meanwhile is %s", async (_what, answers, counts) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let asked = 0;
      expect(await start(answers, "run-instances", aws, undefined, () => { if ((asked += 1) === answers.length) vi.advanceTimersByTime(86_400_000); }, /ran past maxSeconds/)).toMatchObject({ ...counts, open: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("credentials that are refused made nothing", async () => {
    expect(await start({ code: 254, stderr: "An error occurred (ExpiredToken)" })).toMatchObject({ released: 1, settled: 0, open: 0 });
  });

  it("no room, with no answer lost, made nothing", async () => {
    expect(await start({ code: 254, stderr: NO_ROOM })).toMatchObject({ released: 1, settled: 0, open: 0 });
  });
});

describe("a RunPod start", () => {
  type Answer = (body: { gpu: { id: string } }, real: () => Promise<{ status: number; text: () => Promise<string> }>, signal?: AbortSignal) => Promise<{ status: number; text: () => Promise<string> }>;
  /** A run whose creates are answered by `answer`; `isLate`: the run's time limit passes meanwhile. What the ledger counts, and the types asked for. */
  const start = async (answer: Answer, { isLate = false, fails = /./ }: { isLate?: boolean; fails?: RegExp | null } = {}) => {
    machinesFile({ gpuTypes: ["GPU-A", "GPU-B"] });
    rp.stock.set("GPU-B", { cost: 0.8, dc: "EU-RO-1" });
    const types: string[] = [];
    const fetch = (async (url: string, init: { method: string; body?: string; signal?: AbortSignal }) => {
      if (init.method !== "POST" || !url.endsWith("/pods")) return rp.fetch(url, init as never);
      const body = JSON.parse(init.body!) as { gpu: { id: string } };
      types.push(body.gpu.id);
      if (isLate) vi.advanceTimersByTime(86_400_000);
      return answer(body, () => rp.fetch(url, init as never) as never, init.signal);
    }) as never;
    setMachineDeps({
      exec: async () => ({ code: 0, stdout: "", stderr: "" }), pool: new TunnelPool(),
      rent: { deps: { fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep }, publicKey: "k", ssh: () => async () => ({ code: 0, stdout: "", stderr: "" }), sshIntervalMs: 0, now: () => clock, signals: new EventEmitter() as EventEmitter & SignalSource },
    });
    if (isLate) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const run = runRented({ libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate: estimate(), approvedUsd: 1, work: async () => void (clock += 10_000) });
      if (fails) await expect(run).rejects.toThrow(isLate ? /ran past maxSeconds/ : fails);
      else await run;
    } finally {
      vi.useRealTimers();
    }
    const { counts, spentMicros } = await ledger();
    return { counts, spentMicros, types };
  };
  const text = (status: number, said: string) => ({ status, text: async () => said });
  const LOST: [string, Answer][] = [
    ["was cut", async () => { throw new TypeError("fetch failed"); }],
    ["was cut as it was read", async () => ({ status: 201, text: async () => { throw new TypeError("terminated"); } })],
    ["could not be read", async () => text(201, "{")],
    ["said no pod", async () => text(200, "{}")],
    ["was a proxy's, for one that never came", async () => text(504, "<html>Gateway Timeout</html>")],
    ["was a server's error that says nothing of stock", async () => text(502, JSON.stringify({ error: "bad gateway" }))],
    ["was a page that has the sentence of stock, and no answer of its API", async () => text(503, "There are no instances currently available")],
    ["spoke of an instance that was made", async () => text(500, JSON.stringify({ error: "instance created but status not available" }))],
    ["was that the request took too long", async () => text(408, JSON.stringify({ error: "request timeout" }))],
    ["was of a status not known to refuse", async () => text(409, JSON.stringify({ error: "conflict" }))],
  ];
  for (const [what, answer] of LOST) for (const isLate of [false, true]) {
    it(`whose answer ${what} may have made a machine: settled at what was reserved${isLate ? ", though its time limit passes meanwhile" : ", and no other type is tried"}`, async () => {
      const { counts, spentMicros, types } = await start(answer, { isLate });
      expect(counts).toMatchObject({ released: 0, settled: 1, open: 0 });
      expect(spentMicros).toBeGreaterThan(0);
      expect(types).toEqual(["GPU-A"]);
    });
  }

  it("that was not answered in time, as its run's time limit passes, is settled too", async () => {
    const { counts } = await start(async (_body, _real, signal) => { throw signal!.reason; }, { isLate: true });
    expect(counts).toMatchObject({ released: 0, settled: 1, open: 0 });
  });

  it("whose answer was cut goes on with the pod it made, where RunPod lists it", async () => {
    const { counts, types } = await start(async (_body, real) => { await real(); throw new TypeError("fetch failed"); }, { fails: null });
    expect(counts).toMatchObject({ released: 0, settled: 1, open: 0 });
    expect(types).toEqual(["GPU-A"]);
    expect([...rp.pods.values()].map(({ deleted }) => deleted)).toEqual([true]);
  });

  it.each([false, true])("that RunPod refused, each type, made nothing: released (its time limit passes meanwhile: %s)", async (isLate) => {
    const { counts } = await start(async (body) => text(500, JSON.stringify({ detail: `There are no instances currently available for ${body.gpu.id}` })), { isLate, fails: /no stock/ });
    expect(counts).toMatchObject({ released: 1, settled: 0, open: 0 });
  });

  it.each([
    [500, "create pod: There are no instances currently available"],
    [500, "There are no longer any instances available with the requested specifications. Please refresh and try again."],
    [400, "gpu.id: unknown"], [429, "too many requests"],
  ])("that was refused with %i, \"%s\", made nothing: released, with every type asked for", async (status, error) => {
    const { counts, types } = await start(async () => text(status, JSON.stringify({ error })), { fails: /no stock/ });
    expect(counts).toMatchObject({ released: 1, settled: 0, open: 0 });
    expect(types).toEqual(["GPU-A", "GPU-B"]);
  });

  it("whose key was refused made nothing: released", async () => {
    expect((await start(async () => text(401, "{}"), { fails: /refused the key/ })).counts).toMatchObject({ released: 1, settled: 0, open: 0 });
  });
});

describe("the price a rented run was approved at", () => {
  const run = (approvedUsd: number | undefined, est = estimate()) => runRented({
    libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate: est, ...(approvedUsd === undefined ? {} : { approvedUsd }), work: async () => void (clock += 10_000),
  });

  it("is named by what is asked, and holds the run: changed since, nothing starts and it is asked again", async () => {
    const asked = await run(undefined).catch((e: unknown) => e) as RentedApprovalNeeded;
    expect(asked).toBeInstanceOf(RentedApprovalNeeded);
    expect(asked.answer.next).toMatch(/\$1\/h/);
    machinesFile({ maxPerHour: 2 });
    const again = await run(5).catch((e: unknown) => e) as RentedApprovalNeeded;
    expect(again).toBeInstanceOf(RentedApprovalNeeded);
    expect(again.answer).toMatchObject({ approval: "price-changed", pricePerHour: 2 });
    expect(again.answer.next).toMatch(/\$1\/h.*\$2\/h/s);
    expect(rp.pods.size).toBe(0);
    expect((await ledger()).counts).toMatchObject({ open: 0, settled: 0, released: 0 });
    // Asked again at the price of now, it is approved at it.
    await run(5);
    expect((await ledger()).counts.settled).toBe(1);
  });

  it("is of the machine the run is on: another machine's change, or a note, is no change of it", async () => {
    await run(undefined).catch(() => undefined);
    machinesFile({}, { other: { ssh: "other", note: "new", roles: {} } });
    await run(5);
    expect((await ledger()).counts.settled).toBe(1);
  });

  it("is the one the run was estimated at: a file changed between the two starts nothing", async () => {
    const before = estimate();
    machinesFile({ maxPerHour: 50 });
    await expect(run(5, before)).rejects.toThrow(/changed since/);
    expect(rp.pods.size).toBe(0);
    expect((await ledger()).counts).toMatchObject({ open: 0, settled: 0, released: 0 });
  });
});

describe("a measured speed", () => {
  it("that is no time, or longer than a machine may live, is none: the estimate is not made of it", () => {
    const guess = estimate();
    const measured = (sample: object) => {
      writeFileSync(at("rented-speeds.json"), JSON.stringify({ machines: { "cloud-gpu": { speech: { startSeconds: 100, secondsPerUnit: 50, runs: 1, samples: [sample] } } } }));
      return estimate();
    };
    expect(measured({ startSeconds: 100, secondsPerUnit: 50 })).toMatchObject({ basis: "measured", seconds: 150 });
    expect(measured({ startSeconds: 86_400, secondsPerUnit: 0 })).toMatchObject({ basis: "measured", seconds: 86_400 });
    for (const sample of [{ startSeconds: -100, secondsPerUnit: 50 }, { startSeconds: 100, secondsPerUnit: -50 }, { startSeconds: 86_401, secondsPerUnit: 50 }, { startSeconds: 100, secondsPerUnit: 1e12 }, { startSeconds: "1", secondsPerUnit: 1 }, { secondsPerUnit: 1 }]) {
      expect(measured(sample), JSON.stringify(sample)).toEqual(guess);
    }
  });
});

describe("a record that is there and cannot be read", () => {
  const starts = () => runRented({ libraryRoot: root, machine: "cloud-gpu", job: "speech", units: 1, unit: UNIT, estimate: estimate(), approvedUsd: 1, work: async () => void (clock += 10_000) });
  const cases: [string, () => void, RegExp][] = [
    ["the leases' folder", () => writeFileSync(at("leases"), "not a folder"), /leases/],
    ["a lease", () => { mkdirSync(at("leases")); writeFileSync(at("leases", "cloud-gpu-pod-x.json"), "{"); }, /cloud-gpu-pod-x\.json/],
    ["a lease that names no machine", () => { mkdirSync(at("leases")); writeFileSync(at("leases", "cloud-gpu-pod-y.json"), "{}"); }, /cloud-gpu-pod-y\.json/],
    ["the unsettled stops' folder", () => writeFileSync(at("unsettled"), "not a folder"), /unsettled/],
    ["an unsettled stop", () => { mkdirSync(at("unsettled")); writeFileSync(at("unsettled", "pod-z.json"), "{"); }, /pod-z\.json/],
  ];
  for (const [what, make, named] of cases) {
    it(`${what}: is said, and no rented machine starts`, async () => {
      make();
      await expect(starts()).rejects.toThrow(named);
      expect(rp.pods.size).toBe(0);
      expect(existsSync(join(unitDir(), "journal", "events.jsonl"))).toBe(false);
      expect(rentedNotice(root)?.say).toMatch(named);
      expect((await listRented(root)).problems.join("\n")).toMatch(named);
    });
  }
});
