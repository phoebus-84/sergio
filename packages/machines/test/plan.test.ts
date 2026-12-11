import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  ESTIMATES_FILE, KEPT_RUNS, MachineError, median, parseEstimates, planBatch, profileProblems, profilesFor, readEstimates, readMeasurements, readRetiredImages, recordMeasurement, shareUnits, withFileLock,
  type ExecutorProfile, type Measurement,
} from "../src/index.js";

const tmp = () => mkdtempSync(path.join(tmpdir(), "machines-plan-"));

const GPU: ExecutorProfile = {
  executor: "rented-gpu", job: "song", kind: "rented", unitSeconds: 30, startSeconds: 150, pricePerHour: 0.72, maxMachines: 3, available: true,
};
const DESK: ExecutorProfile = { executor: "desk", job: "song", kind: "fixed", unitSeconds: 60, startSeconds: 10, available: true };
const FAL: ExecutorProfile = { executor: "service-fal", job: "song", kind: "service", unitSeconds: 40, startSeconds: 5, pricePerUnit: 0.1, maxMachines: 4, available: true };

test("one rented machine: seconds = start + units × unitSeconds, cost = lifetime × price", () => {
  const plan = planBatch("song", 10, [{ ...GPU, maxMachines: 1 }]);
  assert.equal(plan.options.length, 1);
  const o = plan.options[0]!;
  assert.equal(o.machines, 1);
  assert.equal(o.seconds, 150 + 300);
  assert.equal(o.cost, Number(((450 * 0.72) / 3600).toFixed(6)));
});

test("a rented split gives one option per machine count, each machine paying its own start", () => {
  const plan = planBatch("song", 10, [GPU]);
  const byMachines = Object.fromEntries(plan.options.map((o) => [o.machines, o]));
  assert.deepEqual(Object.keys(byMachines).sort(), ["1", "2", "3"]);
  assert.deepEqual(byMachines[2]!.shares, [5, 5]);
  assert.equal(byMachines[2]!.seconds, 150 + 5 * 30);
  assert.equal(byMachines[2]!.cost, Number(((2 * 300 * 0.72) / 3600).toFixed(6)));
  // 10 over 3: 4, 3, 3; the busiest decides the time, each lifetime is paid.
  assert.deepEqual(byMachines[3]!.shares, [4, 3, 3]);
  assert.equal(byMachines[3]!.seconds, 150 + 4 * 30);
  assert.equal(byMachines[3]!.cost, Number(((((150 + 120) + 2 * (150 + 90)) * 0.72) / 3600).toFixed(6)));
  // More machines: faster, dearer (each pays the start).
  assert.equal(plan.cheapest!.machines, 1);
  assert.equal(plan.fastest!.machines, 3);
});

test("never split beyond the units", () => {
  const plan = planBatch("song", 2, [{ ...GPU, maxMachines: 8 }]);
  assert.deepEqual(plan.options.map((o) => o.machines), [1, 2]);
  const fraction = planBatch("song", 0.5, [{ ...GPU, maxMachines: 8 }]);
  assert.deepEqual(fraction.options.map((o) => o.machines), [1]);
  assert.deepEqual(shareUnits(7, 3), [3, 2, 2]);
  assert.deepEqual(shareUnits(26.4, 2), [13.2, 13.2]);
});

test("fixed workstations are free, services charge per unit and run their requests at once", () => {
  const plan = planBatch("song", 8, [GPU, DESK, FAL]);
  const desk = plan.options.find((o) => o.executor === "desk")!;
  assert.equal(desk.cost, 0);
  assert.equal(desk.seconds, 10 + 8 * 60);
  const fal = plan.options.filter((o) => o.executor === "service-fal");
  assert.equal(fal.length, 1);
  assert.equal(fal[0]!.machines, 4);
  assert.equal(fal[0]!.seconds, 5 + 2 * 40);
  assert.equal(fal[0]!.cost, 0.8);
  assert.equal(plan.cheapest!.executor, "desk");
  assert.equal(plan.fastest!.executor, "service-fal");
  for (let i = 1; i < plan.options.length; i++) assert.ok(plan.options[i - 1]!.cost <= plan.options[i]!.cost, "sorted cheapest first");
});

test("unavailable, other jobs and bad profiles are left out", () => {
  const plan = planBatch("song", 4, [
    { ...DESK, available: false },
    { ...GPU, job: "frame" },
    { ...FAL, unitSeconds: -1 },
    GPU,
  ]);
  assert.deepEqual([...new Set(plan.options.map((o) => o.executor))], ["rented-gpu"]);
  assert.deepEqual(plan.skipped.map((s) => s.executor), ["desk", "service-fal"]);
  assert.match(plan.skipped[0]!.reason, /not available/);
  assert.match(plan.skipped[1]!.reason, /unitSeconds/);
  const none = planBatch("song", 4, [{ ...DESK, available: false }]);
  assert.equal(none.options.length, 0);
  assert.equal(none.cheapest, undefined);
  assert.equal(none.fastest, undefined);
  assert.throws(() => planBatch("song", 0, [GPU]), RangeError);
});

const run = (over: Partial<Measurement>): Omit<Measurement, "at"> & { at?: string } => ({
  executor: "rented-gpu", job: "song", kind: "rented", units: 4, workSeconds: 120, startSeconds: 150, pricePerHour: 0.72, ...over,
});

test("measurements: medians, so one odd run moves nothing; the latest price wins", () => {
  const file = path.join(tmp(), ".render", "executor-measurements.json");
  recordMeasurement(file, run({ workSeconds: 120, startSeconds: 150, at: "2026-11-01T00:00:00Z" }));
  recordMeasurement(file, run({ workSeconds: 124, startSeconds: 140, at: "2026-11-02T00:00:00Z" }));
  recordMeasurement(file, run({ workSeconds: 116, startSeconds: 160, at: "2026-11-03T00:00:00Z" }));
  const before = profilesFor("song", readMeasurements(file))[0]!;
  assert.equal(before.unitSeconds, 30);
  assert.equal(before.startSeconds, 150);
  recordMeasurement(file, run({ workSeconds: 4000, startSeconds: 900, pricePerHour: 0.8, at: "2026-11-04T00:00:00Z" }));
  recordMeasurement(file, run({ workSeconds: 121, startSeconds: 151, pricePerHour: undefined as never, at: "2026-11-05T00:00:00Z" }));
  const after = profilesFor("song", readMeasurements(file))[0]!;
  assert.equal(after.unitSeconds, 30.25); // median of 30, 31, 29, 1000, 30.25
  assert.equal(after.startSeconds, 151);
  assert.equal(after.pricePerHour, 0.8, "the latest run with a price");
  assert.equal(after.source, "measured");
  assert.equal(after.runs, 5);
  assert.equal(median([1, 2, 3, 4]), 2.5);
});

test("measurements keep the last runs per executor and job, and write atomically", () => {
  const dir = tmp();
  const file = path.join(dir, "m.json");
  for (let i = 0; i < KEPT_RUNS + 3; i++) recordMeasurement(file, run({ workSeconds: 100 + i, at: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() }));
  recordMeasurement(file, run({ executor: "other", at: "2026-11-01T00:00:00Z" }));
  const data = readMeasurements(file);
  const mine = data.runs.filter((r) => r.executor === "rented-gpu");
  assert.equal(mine.length, KEPT_RUNS);
  assert.deepEqual(mine.map((r) => r.workSeconds), [103, 104, 105, 106, 107, 108, 109]);
  assert.equal(data.runs.filter((r) => r.executor === "other").length, 1);
  assert.deepEqual(readdirSync(dir), ["m.json"], "no temporary file left");
  assert.equal(JSON.parse(readFileSync(file, "utf-8")).version, 1);
  assert.throws(() => recordMeasurement(file, run({ units: 0 })), (e) => e instanceof MachineError && e.code === "bad-measurement");
  assert.equal(readMeasurements(file).runs.length, KEPT_RUNS + 1, "a refused run changes nothing");
});

test("measurements file: missing is empty, broken is an error", () => {
  const dir = tmp();
  assert.deepEqual(readMeasurements(path.join(dir, "none.json")), { version: 1, runs: [] });
  const bad = path.join(dir, "bad.json");
  writeFileSync(bad, "{");
  assert.throws(() => readMeasurements(bad), (e) => e instanceof MachineError && e.code === "bad-measurements-file");
  writeFileSync(bad, JSON.stringify({ runs: [{ executor: "x" }] }));
  assert.throws(() => readMeasurements(bad), /runs\[0\]\.job: required/);
});

test("estimates fill in until measured; the caller's set applies last", () => {
  const estimates = [GPU, DESK, { ...DESK, unitSeconds: 45 }];
  const file = path.join(tmp(), "m.json");
  recordMeasurement(file, run({ workSeconds: 80, units: 4, startSeconds: 20 }));
  const profiles = profilesFor("song", readMeasurements(file), { estimates, set: { desk: { available: false } } });
  const gpu = profiles.find((p) => p.executor === "rented-gpu")!;
  assert.equal(gpu.source, "measured");
  assert.equal(gpu.unitSeconds, 20);
  assert.equal(gpu.maxMachines, 3, "kept from the estimate");
  const desk = profiles.find((p) => p.executor === "desk")!;
  assert.equal(desk.source, "estimate");
  assert.equal(desk.unitSeconds, 45, "a later estimate replaces an earlier one");
  assert.equal(desk.available, false);
  assert.equal(profilesFor("frame", readMeasurements(file), { estimates }).length, 0);
});

test("the shipped estimates parse, use generic names and plan every job", () => {
  assert.ok(existsSync(ESTIMATES_FILE));
  const seed = readEstimates();
  assert.equal(seed.measuredOn, "2026-11-29");
  for (const job of ["ace-song", "liveportrait-closeup", "liveportrait-video-second", "wan-turbo-clip-5s", "wan-clip-5s", "animate-clip-10s",
    "qwen-tts-audio-second", "blender-eevee-frame", "blender-cycles-frame", "remotion-video-second", "cpu-long-video-minute"]) {
    assert.ok(seed.jobs[job], job);
    const plan = planBatch(job, 10, profilesFor(job, { version: 1, runs: [] }, { estimates: seed.profiles }));
    assert.ok(plan.options.length > 0, job);
  }
  for (const p of seed.profiles) {
    assert.match(p.executor, /^(rented|service)-[a-z0-9-]+$/);
    assert.equal(p.source, "estimate");
  }
  // 4 songs on one rented GPU: about what the measured run cost (0.034 $), never less.
  const ace = planBatch("ace-song", 4, seed.profiles.filter((p) => p.job === "ace-song"));
  const one = ace.options.find((o) => o.executor === "rented-runpod-pro-4000" && o.machines === 1)!;
  assert.ok(one.cost >= 0.034 && one.cost < 0.06, String(one.cost));
});

test("estimates: every problem at once, unknown fields refused, available defaults to true", () => {
  const ok = parseEstimates({ jobs: { song: { unit: "a song" } }, profiles: [{ executor: "e", job: "song", kind: "fixed", unitSeconds: 1, startSeconds: 0 }] });
  assert.equal(ok.profiles[0]!.available, true);
  try {
    parseEstimates({ jobs: { song: {} }, profiles: [{ executor: "e", job: "frame", kind: "home", unitSeconds: 1, startSeconds: 0, secret: "x" }] });
    assert.fail("should refuse");
  } catch (e) {
    assert.ok(e instanceof MachineError && e.code === "bad-estimates-file");
    for (const part of ["jobs.song.unit: required", "profiles[0].secret: unknown field", "profiles[0].kind", 'profiles[0].job: "frame" is not in jobs']) {
      assert.ok(e.message.includes(part), part);
    }
  }
});

test("a rented machine or a service without a price is skipped, never planned for free", () => {
  const { pricePerHour: _h, ...noHour } = GPU;
  const { pricePerUnit: _u, ...noUnit } = FAL;
  const plan = planBatch("song", 4, [{ ...noHour, executor: "gpu-unpriced" }, { ...noUnit, executor: "fal-unpriced" }, DESK]);
  assert.deepEqual(plan.options.map((o) => o.executor), ["desk"]);
  assert.equal(plan.cheapest?.executor, "desk");
  assert.deepEqual(plan.skipped.map((s) => s.executor), ["gpu-unpriced", "fal-unpriced"]);
  assert.match(plan.skipped[0]!.reason, /pricePerHour/);
  assert.match(plan.skipped[1]!.reason, /pricePerUnit/);
  assert.equal(planBatch("song", 4, [{ ...noHour }]).cheapest, undefined);
});

test("records written by several processes at once are all kept: the file is locked while it is read and rewritten", async () => {
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const writer = fileURLToPath(new URL("./concurrent-writer.ts", import.meta.url));
  const dir = tmp();
  const write = (kind: string, file: string, prefix: string, count: number) => new Promise<number>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", writer, kind, file, prefix, String(count)], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (b: Buffer) => (err += b.toString()));
    child.on("close", (code) => {
      if (code !== 0) console.error(err);
      resolve(code ?? 1);
    });
  });
  const measurements = path.join(dir, "m.json");
  const images = path.join(dir, "images.json");
  const codes = await Promise.all([
    ...["a", "b", "c", "d"].map((p) => write("measurements", measurements, p, 25)),
    ...["1", "2", "3", "4"].map((p) => write("images", images, p, 15)),
  ]);
  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0, 0, 0], "no writer failed");
  assert.equal(readMeasurements(measurements).runs.length, 100);
  assert.equal(readRetiredImages(images).length, 60);
  assert.deepEqual(readdirSync(dir).sort(), ["images.json", "m.json"], "no lock or temporary file left");
});

test("a file lock held by a live process is waited for, then refused; one left by a process that is gone is taken over", () => {
  const dir = tmp();
  const file = path.join(dir, "m.json");
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now() }));
  assert.throws(() => withFileLock(file, () => "never", { waitMs: 100 }), (e) => e instanceof MachineError && e.code === "lock-failed" && /m\.json/.test(e.message));
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: 2 ** 22 + 12345, host: hostname(), at: Date.now() }));
  assert.equal(withFileLock(file, () => "done", { waitMs: 100 }), "done");
  assert.ok(!existsSync(`${file}.lock`));
});

test("a lock its holder never named (it died making it) is taken over after two seconds, not waited for forever", () => {
  const dir = tmp();
  const file = path.join(dir, "m.json");
  writeFileSync(`${file}.lock`, "");
  assert.throws(() => withFileLock(file, () => "never", { waitMs: 100 }), (e) => e instanceof MachineError && e.code === "lock-failed");
  const past = new Date(Date.now() - 5_000);
  utimesSync(`${file}.lock`, past, past);
  assert.equal(withFileLock(file, () => "done", { waitMs: 100 }), "done");
  assert.deepEqual(readdirSync(dir), [], "no lock or break lock left");
});

test("a stale lock is taken over by one waiter at a time: a break lock in the way is waited for, and one left by a crash is removed", () => {
  const dir = tmp();
  const file = path.join(dir, "m.json");
  const stale = () => writeFileSync(`${file}.lock`, JSON.stringify({ pid: 2 ** 22 + 12345, host: hostname(), at: Date.now() }));
  stale();
  writeFileSync(`${file}.lock.break`, "");
  // another waiter is taking it over: this one does not remove the lock behind its back
  assert.throws(() => withFileLock(file, () => "never", { waitMs: 100 }), (e) => e instanceof MachineError && e.code === "lock-failed");
  assert.ok(existsSync(`${file}.lock`));
  const past = new Date(Date.now() - 20_000);
  utimesSync(`${file}.lock.break`, past, past);
  assert.equal(withFileLock(file, () => "done", { waitMs: 100 }), "done");
  assert.deepEqual(readdirSync(dir), []);
});

test("an executor measured once but named by no estimate now is not planned as available: nothing says it is still there", () => {
  const file = path.join(tmp(), "m.json");
  recordMeasurement(file, run({ executor: "gone-gpu", at: "2026-11-01T00:00:00Z" }));
  const [gone] = profilesFor("song", readMeasurements(file));
  assert.equal(gone!.available, false);
  assert.match(gone!.note ?? "", /measured, but no estimate names it/);
  assert.deepEqual(planBatch("song", 4, [gone!]).skipped, [{ executor: "gone-gpu", reason: "not available" }]);
  // the caller that knows it is there says so
  const [known] = profilesFor("song", readMeasurements(file), { set: { "gone-gpu": { available: true } } });
  assert.equal(known!.available, true);
  // with an estimate, its word holds
  const [estimated] = profilesFor("song", readMeasurements(file), { estimates: [{ ...GPU, executor: "gone-gpu" }] });
  assert.equal(estimated!.available, true);
});

test("a rented machine or a service at a price of 0 is a bad profile, never the free cheapest; the estimate's kind holds over a run's", () => {
  assert.match(profileProblems({ ...GPU, pricePerHour: 0 }).join(), /pricePerHour: above 0 for a rented machine/);
  assert.match(profileProblems({ ...FAL, pricePerUnit: 0 }).join(), /pricePerUnit: above 0 for a service/);
  assert.deepEqual(profileProblems({ ...GPU, kind: "fixed", pricePerHour: 0 }), [], "a machine of ours may be free");
  const plan = planBatch("song", 4, [{ ...GPU, pricePerHour: 0 }]);
  assert.equal(plan.options.length, 0);
  assert.match(plan.skipped[0]!.reason, /bad profile: pricePerHour/);
  // a run recorded with the wrong kind does not make a rented machine free
  const file = path.join(tmp(), "m.json");
  recordMeasurement(file, run({ kind: "fixed", pricePerHour: undefined as never, at: "2026-11-01T00:00:00Z" }));
  const [p] = profilesFor("song", readMeasurements(file), { estimates: [GPU] });
  assert.deepEqual([p!.kind, p!.pricePerHour], ["rented", 0.72]);
});
