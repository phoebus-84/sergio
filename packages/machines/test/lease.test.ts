import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  fingerprint, leftovers, parseMachines, readImages, readLeases, recordImage, rentedExists, startRented, stopOpenLeases, stopRented, withRentedMachine, type Exec, type SignalSource,
} from "../src/index.js";
import { fakeAws, fakeRunPod, noSleep, RUNPOD_BASE, RUNPOD_KEY } from "./cloud-fakes.js";
import { exitSeen } from "./helpers.js";

const MACHINES = parseMachines({
  machines: {
    "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 20, maxPerHour: 1 }, roles: { comfyui: {} } },
    "cloud-cpu": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", zones: "auto", image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1 }, roles: { "heavy-cpu": {} } },
    "cloud-engine": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", image: "auto", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1 }, roles: { remotion: {} } },
    "workstation": { ssh: "workstation", roles: { comfyui: {} } },
  },
});

function setup() {
  const stateDir = path.join(mkdtempSync(path.join(tmpdir(), "leases-")), "leases");
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.77 });
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const sshCalls: string[] = [];
  const exec: Exec = async (destination, command) => {
    sshCalls.push(`${destination} ${command}`);
    return { code: 0, stdout: "", stderr: "" };
  };
  return {
    stateDir, rp, ec2, sshCalls,
    tick: (seconds: number) => (clock += seconds * 1000),
    options: {
      stateDir,
      publicKey: "ssh-ed25519 AAAA test",
      deps: { fetch: rp.fetch, run: ec2.run, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      now: () => clock,
      ssh: () => exec,
    },
  };
}

const leaseFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);

test("a start writes the lease (provider, id, price, owner, address); a stop removes it once gone and says the cost", async () => {
  const t = setup();
  const rented = await startRented(MACHINES, "cloud-gpu", { ...t.options, owner: "run-42" });
  assert.deepEqual(leaseFiles(t.stateDir), [`cloud-gpu-${rented.lease.id}.json`]);
  const body = JSON.parse(readFileSync(rented.lease.file, "utf-8"));
  assert.deepEqual(
    [body.machine, body.provider, body.id, body.type, body.region, body.pricePerHour, body.owner, body.started],
    ["cloud-gpu", "runpod", rented.lease.id, "GPU-A", "EU-RO-1", 0.72, "run-42", "2026-11-29T10:00:00.000Z"],
  );
  assert.deepEqual(body.address, { host: "203.0.113.9", port: 40022, user: "root" });
  assert.ok(!readFileSync(rented.lease.file, "utf-8").includes(RUNPOD_KEY));
  t.tick(600);
  const report = await stopRented(MACHINES, rented.lease, t.options);
  assert.deepEqual(leaseFiles(t.stateDir), []);
  assert.equal(report.seconds, 600);
  assert.ok(Math.abs(report.cost - 0.12) < 1e-9);
});

test("a stop that cannot be verified keeps the lease", async () => {
  const t = setup();
  const rented = await startRented(MACHINES, "cloud-gpu", t.options);
  t.rp.undying.add(rented.lease.id);
  await assert.rejects(stopRented(MACHINES, rented.lease, t.options), { code: "stop-unverified" });
  assert.equal(leaseFiles(t.stateDir).length, 1);
});

test("only a rented machine can be started", async () => {
  const t = setup();
  await assert.rejects(startRented(MACHINES, "workstation", t.options), { code: "not-rented" });
  await assert.rejects(startRented(MACHINES, "nobody", t.options), { code: "no-machine" });
});

test("withRentedMachine runs the work on the machine and deletes it after; the cost is seconds × price", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const result = await withRentedMachine(MACHINES, "cloud-cpu", async (s) => {
    assert.equal(s.destination, "ubuntu@198.51.100.7");
    assert.equal(leaseFiles(t.stateDir).length, 1);
    t.tick(1800);
    return (await s.exec(s.destination, "nproc")).code;
  }, { ...t.options, signals });
  assert.equal(result.result, 0);
  assert.equal(result.seconds, 1800);
  assert.ok(Math.abs(result.cost - 0.385) < 1e-9);
  assert.deepEqual(t.sshCalls, ["ubuntu@198.51.100.7 true", "ubuntu@198.51.100.7 nproc"]);
  assert.deepEqual(leaseFiles(t.stateDir), []);
  assert.equal([...t.ec2.instances.values()][0]!.state, "terminated");
  assert.equal(signals.listenerCount("SIGINT"), 0, "its signal handlers are removed");
});

test("withRentedMachine deletes the machine when the work throws, and rethrows", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  let stopped = 0;
  await assert.rejects(
    withRentedMachine(MACHINES, "cloud-gpu", async () => {
      throw new Error("the batch failed");
    }, { ...t.options, signals, onStopped: () => void stopped++ }),
    /the batch failed/,
  );
  assert.equal(stopped, 1);
  assert.deepEqual(leaseFiles(t.stateDir), []);
  assert.ok([...t.rp.pods.values()].every((p) => p.deleted));
});

test("withRentedMachine on Ctrl-C aborts the work, deletes the machine at once, then exits as the process would", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const { exits, exit, exited } = exitSeen();
  let release: () => void = () => undefined;
  const run = withRentedMachine(MACHINES, "cloud-gpu", async (s) => {
    // work that ignores its signal for a while
    signals.emit("SIGINT", "SIGINT");
    await new Promise<void>((r) => (release = r));
    assert.equal(s.signal.aborted, true);
    return "late";
  }, { ...t.options, signals, exit });
  try {
    await Promise.race([exited, run]);
    assert.ok([...t.rp.pods.values()].every((p) => p.deleted), "deleted before the work returned");
    assert.deepEqual(exits, [130]);
  } finally {
    release();
    await run;
  }
  assert.deepEqual(exits, [130]);
  assert.deepEqual(leaseFiles(t.stateDir), []);
});

test("a start that fails after the machine exists deletes it and leaves no lease", async () => {
  const t = setup();
  t.rp.addressAfter = Infinity;
  await assert.rejects(startRented(MACHINES, "cloud-gpu", t.options), /no direct SSH address/);
  assert.deepEqual(leaseFiles(t.stateDir), []);
  assert.ok([...t.rp.pods.values()].every((p) => p.deleted));
});

test("images are the installation's: recorded per provider, place and recipe, with the fingerprint of what they installed", async () => {
  const t = setup();
  const file = path.join(path.dirname(t.stateDir), "images.json");
  const recipe = fingerprint(["#!/bin/sh\ninstall the engine\n", "ENGINE=1\n"]);
  assert.equal(recipe, fingerprint(["#!/bin/sh\ninstall the engine\n", "ENGINE=1\n"]));
  assert.notEqual(recipe, fingerprint(["#!/bin/sh\ninstall the engine\nENGINE=1\n"]));
  const record = { provider: "aws", place: "eu-north-1", recipe: "remotion", image: "ami-0prepared01", fingerprint: recipe, built: "2026-11-29T09:00:00Z" };
  assert.equal(recordImage(file, record), undefined);
  // a rebuild replaces the record and hands back the old one, to delete
  assert.equal(recordImage(file, { ...record, image: "ami-0prepared02" })?.image, "ami-0prepared01");
  assert.deepEqual(readImages(file).map((r) => r.image), ["ami-0prepared02"]);

  const fresh = await startRented(MACHINES, "cloud-engine", { ...t.options, images: { file, recipe: "remotion", fingerprint: recipe } });
  assert.deepEqual(fresh.lease.image, { id: "ami-0prepared02", source: "recorded", fingerprint: recipe });
  const old = await startRented(MACHINES, "cloud-engine", { ...t.options, images: { file, recipe: "remotion", fingerprint: fingerprint(["changed"]) } });
  assert.equal(old.lease.image!.stale, true);
  // no record for this recipe: the base image, and the role installs at start
  const none = await startRented(MACHINES, "cloud-engine", { ...t.options, images: { file, recipe: "blender" } });
  assert.equal(none.lease.image!.source, "base");
  for (const r of [fresh, old, none]) await stopRented(MACHINES, r.lease, t.options);
  writeFileSync(file, JSON.stringify({ images: [{ provider: "aws" }] }));
  assert.throws(() => readImages(file), /images\[0\].place: required/);
});

test("leftovers lists the leases and the providers' instances tagged as ours, saying which have no lease", async () => {
  const t = setup();
  const kept = await startRented(MACHINES, "cloud-cpu", t.options);
  // a machine whose lease was lost (a crash before it was written, a deleted folder)
  await startRented(MACHINES, "cloud-gpu", t.options);
  for (const f of leaseFiles(t.stateDir).filter((f) => f.startsWith("cloud-gpu"))) writeFileSync(path.join(t.stateDir, f), "{ broken");
  const found = await leftovers(MACHINES, t.options);
  assert.deepEqual(found.problems, []);
  assert.deepEqual(found.leases.map((l) => [l.machine, l.provider]).sort(), [["cloud-cpu", "aws"], ["cloud-gpu", "unknown"]]);
  assert.deepEqual(found.instances.map((i) => [i.provider, i.machine, i.leased]).sort(), [["aws", "cloud-cpu", true], ["runpod", "cloud-gpu", false]]);
  await stopRented(MACHINES, kept.lease, t.options);
  assert.equal(readLeases(t.stateDir).length, 1);
  // a provider that cannot be asked is a problem in the report, not an exception
  t.ec2.noCredentials = true;
  assert.match((await leftovers(MACHINES, t.options)).problems.join(), /cloud-cpu \(aws\): the aws CLI has no usable credentials/);
});

test("a RunPod lease records the API it was created at, and is stopped through it even if the file's api changed", async () => {
  const t = setup();
  const rented = await startRented(MACHINES, "cloud-gpu", t.options);
  assert.equal(JSON.parse(readFileSync(rented.lease.file, "utf-8")).endpoint, RUNPOD_BASE);
  const edited = parseMachines({ machines: { "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "x", diskGb: 20, maxPerHour: 1, api: "https://elsewhere.example/v2" } } } });
  await stopRented(edited, rented.lease, t.options);
  assert.ok([...t.rp.pods.values()].every((p) => p.deleted));
  assert.deepEqual(leaseFiles(t.stateDir), []);
});

test("a refused pod the provider could not delete is deleted through its lease on a later try", async () => {
  const t = setup();
  // listed under the cap, billed over it
  t.rp.stock.set("GPU-A", { cost: 5, dc: "EU-RO-1" });
  t.rp.listPrice.set("GPU-A", 0.5);
  let deletes = 0;
  const fetch = t.rp.fetch;
  // the provider's own two deletes fail; the lease's succeeds
  const flaky = { ...t.options, deps: { ...t.options.deps, fetch: (async (url, init) => (init.method === "DELETE" && deletes++ < 2 ? { status: 500, text: async () => "" } : fetch(url, init))) as typeof fetch } };
  await assert.rejects(startRented(MACHINES, "cloud-gpu", flaky), (e: Error & { code?: string }) => e.code === "provider-failed" && /was refused .* deleted on a second try/.test(e.message));
  assert.ok([...t.rp.pods.values()].every((p) => p.deleted));
  assert.deepEqual(leaseFiles(t.stateDir), []);
});

test("a start whose clean-up failed and whose lease's delete worked says the start's own error, and that the machine is gone", async () => {
  const t = setup();
  t.rp.addressAfter = Infinity;
  let deletes = 0;
  const fetch = t.rp.fetch;
  const flaky = { ...t.options, deps: { ...t.options.deps, fetch: (async (url, init) => (init.method === "DELETE" && deletes++ === 0 ? { status: 500, text: async () => "" } : fetch(url, init))) as typeof fetch } };
  await assert.rejects(startRented(MACHINES, "cloud-gpu", flaky), (e: Error & { code?: string }) =>
    e.code === "provider-failed" && /no direct SSH address/.test(e.message) && /deleted on a second try/.test(e.message) && !/did not delete/.test(e.message));
  assert.ok([...t.rp.pods.values()].every((p) => p.deleted));
  assert.deepEqual(leaseFiles(t.stateDir), []);
});

test("withRentedMachine past maxSeconds aborts the work, deletes the machine, and rejects with time-limit", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  let aborted: unknown = null;
  const started = Date.now();
  await assert.rejects(
    withRentedMachine(MACHINES, "cloud-gpu", async (s) => {
      s.signal.addEventListener("abort", () => (aborted = s.signal.reason));
      await new Promise(() => undefined); // a step that hangs and never listens
    }, { ...t.options, signals, maxSeconds: 0.05 }),
    (e: Error & { code?: string }) => e.code === "time-limit" && /ran past maxSeconds \(0.05 s\)/.test(e.message),
  );
  assert.ok(Date.now() - started < 2000);
  assert.equal((aborted as { code?: string } | null)?.code, "time-limit");
  assert.ok([...t.rp.pods.values()].every((p) => p.deleted));
  assert.deepEqual(leaseFiles(t.stateDir), []);
  assert.equal(signals.listenerCount("SIGINT"), 0);
  // work in time is untouched; a limit that is not a positive number is refused before anything starts
  assert.equal((await withRentedMachine(MACHINES, "cloud-gpu", async () => "done", { ...t.options, signals, maxSeconds: 60 })).result, "done");
  await assert.rejects(withRentedMachine(MACHINES, "cloud-gpu", async () => "x", { ...t.options, signals, maxSeconds: 0 }), { code: "time-limit" });
  assert.equal(t.rp.pods.size, 2);
});

test("maxSeconds reaches the provider: an AWS machine gets its own shutdown timer", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  await withRentedMachine(MACHINES, "cloud-cpu", async () => "ok", { ...t.options, signals, maxSeconds: 600 });
  const launch = t.ec2.calls.find((c) => c[2] === "run-instances")!;
  assert.match(launch[launch.indexOf("--user-data") + 1]!, /shutdown, -h, "\+25"/);
});

test("withRentedMachine on Ctrl-C with a delete that fails says so before the process exits", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const said: string[] = [];
  const { exits, exit, exited } = exitSeen();
  let release: () => void = () => undefined;
  const run = withRentedMachine(MACHINES, "cloud-gpu", async (s) => {
    t.rp.undying.add(s.lease.id);
    signals.emit("SIGINT", "SIGINT");
    await new Promise<void>((r) => (release = r));
  }, { ...t.options, signals, exit, report: (l) => void said.push(`${exits.length}:${l}`) });
  try {
    await Promise.race([exited, run]);
    assert.deepEqual(exits, [130]);
    assert.equal(said.length, 1);
    assert.match(said[0]!, /^0:SIGINT: cloud-gpu \(pod1\) could not be shown deleted: RunPod pod pod1 still answers .*its lease stays in /);
  } finally {
    release();
    await run.catch(() => undefined);
  }
  await assert.rejects(run, { code: "lease-left" });
  assert.equal(leaseFiles(t.stateDir).length, 1);
});

test("a lease keeps the caller's meta, also when the machine could not be shown deleted", async () => {
  const t = setup();
  const meta = { spend: { ledger: "chan/ser/ep", reserveId: "r-1" } };
  await assert.rejects(
    withRentedMachine(MACHINES, "cloud-gpu", async (s) => {
      t.rp.undying.add(s.lease.id);
      throw new Error("the batch failed");
    }, { ...t.options, signals: new EventEmitter() as EventEmitter & SignalSource, meta }),
    { code: "lease-left" },
  );
  const [lease] = readLeases(t.stateDir);
  assert.deepEqual(lease?.meta, meta);
  assert.ok(lease?.address, "the address was added and the meta kept");
});

test("the wait for SSH is bounded in time, not only in tries", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  let tries = 0;
  const silent: Exec = async () => {
    tries++;
    t.tick(100);
    return { code: 255, stdout: "", stderr: "" };
  };
  await assert.rejects(
    withRentedMachine(MACHINES, "cloud-gpu", async () => "never", { ...t.options, signals, ssh: () => silent, sshWaitSeconds: 250 }),
    /did not answer over SSH at root@203.0.113.9:40022 in 250 s/,
  );
  assert.equal(tries, 3);
  assert.ok([...t.rp.pods.values()].every((p) => p.deleted));
});

test("every lease has a time limit: without maxSeconds the machine gets the default (6 h) as its own backstop, and the lease records it", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  await withRentedMachine(MACHINES, "cloud-cpu", async () => "ok", { ...t.options, signals });
  const launch = t.ec2.calls.find((c) => c[2] === "run-instances")!;
  assert.match(launch[launch.indexOf("--user-data") + 1]!, /shutdown, -h, "\+375"/, "6 h and the 15 min margin");
  const pod = await startRented(MACHINES, "cloud-gpu", t.options);
  assert.equal(JSON.parse(readFileSync(pod.lease.file, "utf-8")).maxSeconds, 21600);
  const body = t.rp.requests.find((r) => r.method === "POST")!.body as { entrypoint?: string[]; cmd?: string[] };
  assert.deepEqual(body.entrypoint, ["/bin/sh", "-c"]);
  assert.match(body.cmd![0]!, /sleep 22500/);
  await stopRented(MACHINES, pod.lease, t.options);
});

test("a time limit over a day is refused before anything starts (a longer timer would fire at once)", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  await assert.rejects(withRentedMachine(MACHINES, "cloud-gpu", async () => "x", { ...t.options, signals, maxSeconds: 30 * 86400 }),
    (e: Error & { code?: string }) => e.code === "time-limit" && /at most 86400/.test(e.message));
  await assert.rejects(startRented(MACHINES, "cloud-gpu", { ...t.options, maxSeconds: 2 * 86400 }), { code: "time-limit" });
  assert.equal(t.rp.pods.size, 0);
  assert.equal(t.rp.requests.length, 0);
});

test("a lease records the account it was made in (never the secret): stopping under another account is refused, the machine and its lease kept", async () => {
  const t = setup();
  const pod = await startRented(MACHINES, "cloud-gpu", t.options);
  const body = readFileSync(pod.lease.file, "utf-8");
  assert.ok(!body.includes(RUNPOD_KEY));
  assert.match(pod.lease.account!, /^key:[0-9a-f]{12}$/);
  assert.equal(pod.lease.credential, "Runpod_Api_Key");
  // the environment now holds another account's key: its 404 says nothing about this pod
  t.rp.accounts.set("rp_OTHER_ACCOUNT", "user_two");
  const other = { ...t.options, deps: { ...t.options.deps, env: { Runpod_Api_Key: "rp_OTHER_ACCOUNT" } } };
  await assert.rejects(stopRented(MACHINES, pod.lease, other), (e: Error & { code?: string }) =>
    e.code === "wrong-account" && /created with another key/.test(e.message) && e.message.includes(pod.lease.file) && !e.message.includes("rp_OTHER_ACCOUNT"));
  assert.equal(t.rp.pods.get(pod.lease.id)!.deleted, false);
  assert.equal(leaseFiles(t.stateDir).length, 1);
  // leftovers says why the pod is not in the provider's list
  const found = await leftovers(MACHINES, other);
  assert.match(found.problems.join("\n"), new RegExp(`${pod.lease.id}.*another account`));
  // a new key of the same account sees the pod: it is stopped
  t.rp.accounts.set("rp_ROTATED", "user_one");
  await stopRented(MACHINES, pod.lease, { ...t.options, deps: { ...t.options.deps, env: { RUNPOD_API_KEY: "rp_ROTATED" } } });
  assert.equal(t.rp.pods.get(pod.lease.id)!.deleted, true);
  assert.deepEqual(leaseFiles(t.stateDir), []);
});

test("an AWS lease records the account and profile: it is stopped with that profile, and refused under another account", async () => {
  const t = setup();
  t.ec2.profiles.set("studio", "111122223333").set("personal", "444455556666");
  const machines = (profile: string) => parseMachines({ machines: { "cloud-cpu": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", zones: "auto", image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1, profile } } } });
  const vm = await startRented(machines("studio"), "cloud-cpu", t.options);
  assert.deepEqual([vm.lease.account, vm.lease.credential], ["111122223333", "studio"]);
  // the file's profile changed since: the lease's own profile stops it
  await stopRented(machines("personal"), vm.lease, t.options);
  assert.equal(t.ec2.instances.get(vm.lease.id)!.state, "terminated");
  // the profile now names another account: its NotFound would say nothing
  const second = await startRented(machines("studio"), "cloud-cpu", t.options);
  t.ec2.profiles.set("studio", "444455556666");
  await assert.rejects(stopRented(machines("studio"), second.lease, t.options), (e: Error & { code?: string }) =>
    e.code === "wrong-account" && /111122223333/.test(e.message) && /444455556666/.test(e.message));
  assert.equal(t.ec2.instances.get(second.lease.id)!.state, "running");
  assert.equal(leaseFiles(t.stateDir).length, 1);
});

/** A fetch whose DELETEs wait until `release()` (a provider slow to answer); `asked` resolves at the first one. */
function slowDeletes(fetch: ReturnType<typeof fakeRunPod>["fetch"]) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let onAsked: () => void = () => undefined;
  const asked = new Promise<void>((r) => (onAsked = r));
  const slow: typeof fetch = async (url, init) => {
    if (init.method === "DELETE") {
      onAsked();
      await gate;
    }
    return fetch(url, init);
  };
  return { fetch: slow, asked, release: () => release() };
}

test("a second Ctrl-C while the machine is being deleted leaves at once, saying which lease is left and how to stop it", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const { exits, exit, exited } = exitSeen();
  const said: string[] = [];
  const slow = slowDeletes(t.rp.fetch);
  const run = withRentedMachine(MACHINES, "cloud-gpu", async (s) => {
    signals.emit("SIGINT", "SIGINT");
    await slow.asked;
    signals.emit("SIGINT", "SIGINT");
    return s.lease.id;
  }, { ...t.options, deps: { ...t.options.deps, fetch: slow.fetch }, signals, exit, report: (l) => void said.push(l) });
  try {
    await Promise.race([exited, run]);
    assert.deepEqual(exits, [130], "the second signal leaves, the delete still waiting");
    assert.equal(said.length, 1);
    assert.match(said[0]!, /^SIGINT again: leaving while cloud-gpu \(runpod pod1\) is being deleted: it may still be running; its lease is .*cloud-gpu-pod1\.json: stop that lease later, or delete pod1 in runpod's console/);
  } finally {
    // left waiting, this machine stays open: the next stopOpenLeases of this process would wait for it, and its time limit keep the process alive
    slow.release();
    await run.catch(() => undefined);
  }
});

test("a Ctrl-C during the create whose pod can be neither recorded nor deleted is said before the process exits", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const exits: number[] = [];
  const said: string[] = [];
  t.rp.undeletable.add("pod1");
  t.rp.onCreate = () => void signals.emit("SIGINT", "SIGINT");
  // the leases folder cannot be made: a file stands where it should be
  writeFileSync(path.join(path.dirname(t.stateDir), "leases"), "not a folder");
  await assert.rejects(withRentedMachine(MACHINES, "cloud-gpu", async () => "never", { ...t.options, signals, exit: (c) => void exits.push(c), report: (l) => void said.push(l) }));
  assert.deepEqual(exits, [130]);
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^SIGINT: .*RunPod pod pod1 could not be deleted .*no lease names it/);
});

test("stopOpenLeases deletes every machine this process rented, aborting their work, and says what it stopped", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const exits: number[] = [];
  let aborted: unknown = null;
  let started: () => void = () => undefined;
  const running = new Promise<void>((r) => (started = r));
  const run = withRentedMachine(MACHINES, "cloud-gpu", async (s) => {
    s.signal.addEventListener("abort", () => (aborted = s.signal.reason));
    started();
    await new Promise(() => undefined); // work that never listens
  }, { ...t.options, signals, exit: (c) => void exits.push(c) });
  await running;
  const closed = await stopOpenLeases("the MCP server is closing");
  assert.deepEqual(closed.map((c) => [c.machine, c.provider, c.id, c.stopped]), [["cloud-gpu", "runpod", "pod1", true]]);
  assert.equal(t.rp.pods.get("pod1")!.deleted, true);
  assert.deepEqual(leaseFiles(t.stateDir), []);
  assert.match(String((aborted as Error | null)?.message), /the MCP server is closing/);
  await assert.rejects(run, (e: Error & { code?: string }) => e.code === "interrupted" && /the MCP server is closing/.test(e.message));
  assert.deepEqual(exits, [], "it never exits the process");
  assert.deepEqual(await stopOpenLeases("again"), [], "nothing is open any more");
});

test("a step the work holds (a create whose answer names something to record) finishes before a signal deletes the machine", async () => {
  const t = setup();
  const signals = new EventEmitter() as EventEmitter & SignalSource;
  const order: string[] = [];
  const { exit, exited } = exitSeen();
  const fetch = t.rp.fetch;
  const watched: typeof fetch = async (url, init) => {
    if (init.method === "DELETE") order.push("delete");
    return fetch(url, init);
  };
  const run = withRentedMachine(MACHINES, "cloud-gpu", async (s) => {
    await s.hold(async () => {
      signals.emit("SIGINT", "SIGINT");
      await new Promise((r) => setTimeout(r, 20));
      order.push("held step done");
    });
    return "after";
  }, { ...t.options, deps: { ...t.options.deps, fetch: watched }, signals, exit });
  await run.catch(() => undefined);
  await exited;
  assert.deepEqual(order, ["held step done", "delete"]);
  assert.equal(t.rp.pods.get("pod1")!.deleted, true);
});

test("leases that are there and cannot be read are said, never none", async () => {
  const t = setup();
  assert.deepEqual(readLeases(t.stateDir), []);
  mkdirSync(t.stateDir, { recursive: true });
  for (const [name, text] of [["cloud-gpu-pod1.json", "{"], ["cloud-gpu-pod2.json", "{}"], ["cloud-gpu-pod3.json", "null"]] as const) writeFileSync(path.join(t.stateDir, name), text);
  mkdirSync(path.join(t.stateDir, "cloud-gpu-pod4.json"));
  const leases = readLeases(t.stateDir);
  assert.deepEqual(leases.map((l) => [l.id, typeof l.unreadable]), [1, 2, 3, 4].map((n) => [`cloud-gpu-pod${n}`, "string"]));
  const file = path.join(path.dirname(t.stateDir), "a-file");
  writeFileSync(file, "");
  assert.throws(() => readLeases(file), { code: "bad-leases" });
  assert.match((await leftovers(MACHINES, { ...t.options, stateDir: file })).problems.join(), /a-file cannot be read/);
});

test("whether a leased machine still exists is asked and nothing is deleted: a pod and an instance that run, and that are gone", async () => {
  const t = setup();
  const pod = await startRented(MACHINES, "cloud-gpu", t.options);
  const instance = await startRented(MACHINES, "cloud-cpu", t.options);
  assert.deepEqual([await rentedExists(MACHINES, pod.lease, t.options), await rentedExists(MACHINES, instance.lease, t.options)], [true, true]);
  assert.ok(!t.rp.requests.some((r) => r.method === "DELETE"));
  assert.ok(!t.ec2.calls.some((c) => c.includes("terminate-instances")));
  // one stopped still bills its disk: it is not gone
  t.ec2.instances.get(instance.lease.id)!.state = "stopped";
  assert.equal(await rentedExists(MACHINES, instance.lease, t.options), true);
  t.rp.pods.get(pod.lease.id)!.deleted = true;
  t.ec2.instances.get(instance.lease.id)!.state = "terminated";
  assert.deepEqual([await rentedExists(MACHINES, pod.lease, t.options), await rentedExists(MACHINES, instance.lease, t.options)], [false, false]);
  // one RunPod still shows as ended
  t.rp.terminatedVisible.add(pod.lease.id);
  assert.equal(await rentedExists(MACHINES, pod.lease, t.options), false);
  // one AWS no longer knows
  t.ec2.instances.delete(instance.lease.id);
  assert.equal(await rentedExists(MACHINES, instance.lease, t.options), false);
  assert.equal(leaseFiles(t.stateDir).length, 2);
});

test("whether a leased machine still exists is not said by another address, another account or a list that cannot be read", async () => {
  const t = setup();
  const pod = await startRented(MACHINES, "cloud-gpu", t.options);
  const instance = await startRented(MACHINES, "cloud-cpu", t.options);
  const before = t.rp.requests.length;
  await assert.rejects(rentedExists(MACHINES, { ...pod.lease, endpoint: "https://elsewhere.example/v2" }, t.options));
  assert.equal(t.rp.requests.length, before);
  t.rp.accounts.set("rp_OTHER_ACCOUNT", "user_two");
  const other = { ...t.options, deps: { ...t.options.deps, env: { Runpod_Api_Key: "rp_OTHER_ACCOUNT" } } };
  await assert.rejects(rentedExists(MACHINES, pod.lease, other), (e: Error & { code?: string }) => e.code === "wrong-account");
  await assert.rejects(rentedExists(MACHINES, { ...instance.lease, id: "i-0gone", account: "999999999999" }, t.options));
  const lost = { ...t.options, deps: { ...t.options.deps, fetch: async () => ({ status: 500, text: async () => "" }) } };
  await assert.rejects(rentedExists(MACHINES, pod.lease, lost));
});

test("a pod that answers 404 and that RunPod still lists exists", async () => {
  const t = setup();
  const pod = await startRented(MACHINES, "cloud-gpu", t.options);
  const fetch: typeof t.rp.fetch = async (url, init) =>
    init.method === "GET" && url.endsWith(`/pods/${pod.lease.id}`) ? { status: 404, text: async () => "" } : t.rp.fetch(url, init);
  assert.equal(await rentedExists(MACHINES, pod.lease, { ...t.options, deps: { ...t.options.deps, fetch } }), true);
});

test("a list of pods that is no list does not say that a pod is gone: whether it exists is not told", async () => {
  const t = setup();
  const pod = await startRented(MACHINES, "cloud-gpu", t.options);
  t.rp.pods.get(pod.lease.id)!.deleted = true;
  for (const body of ['{"message":"hello"}', "<html>sign in</html>", "", "null", '{"pods":null}', '"pods"']) {
    const fetch: typeof t.rp.fetch = async (url, init) =>
      new URL(url).pathname.endsWith("/pods") ? { status: 200, text: async () => body } : t.rp.fetch(url, init);
    await assert.rejects(rentedExists(MACHINES, pod.lease, { ...t.options, deps: { ...t.options.deps, fetch } }), (e: Error & { code?: string }) => e.code === "stop-unverified", body);
  }
  // and nor does a later page that is none
  let pages = 0;
  const paged: typeof t.rp.fetch = async (url, init) => !new URL(url).pathname.endsWith("/pods") ? t.rp.fetch(url, init)
    : { status: 200, text: async () => (pages++ === 0 ? '{"pods":[],"pagination":{"nextCursor":"2","hasNextPage":true}}' : "{}") };
  await assert.rejects(rentedExists(MACHINES, pod.lease, { ...t.options, deps: { ...t.options.deps, fetch: paged } }));
  assert.equal(await rentedExists(MACHINES, pod.lease, t.options), false);
});
