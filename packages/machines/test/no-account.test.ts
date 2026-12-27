import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { leftovers, parseMachines, rentedExists, startRented, stopRented, type Lease, type Machines, type ProviderDefinition } from "../src/index.js";
import { fakeAws, fakeRunPod, noSleep, RUNPOD_KEY } from "./cloud-fakes.js";

const MACHINES = parseMachines({ machines: {
  "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "x", diskGb: 20, maxPerHour: 1 }, roles: {} },
  "cloud-cpu": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", zones: "auto", image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1 }, roles: {} },
} });

for (const name of ["cloud-gpu", "cloud-cpu"]) {
  test(`${name}: a lease that does not say its account is not gone because the account asked now does not have its machine`, async () => {
    const rp = fakeRunPod();
    rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
    rp.accounts.set("rp_OTHER", "user_two");
    const ec2 = fakeAws();
    ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
    let clock = Date.parse("2026-11-29T10:00:00Z");
    const options = (key: string) => ({ stateDir, publicKey: "k", now: () => clock, deps: { fetch: rp.fetch, run: ec2.run, env: { Runpod_Api_Key: key }, sleep: noSleep, now: () => clock } });
    const stateDir = path.join(mkdtempSync(path.join(tmpdir(), "account-")), "leases");
    const { account: _account, credential: _credential, ...lease } = (await startRented(MACHINES, name, options(RUNPOD_KEY))).lease;
    clock += 86_400_000;
    ec2.account = "999999999999";
    await assert.rejects(rentedExists(MACHINES, lease as Lease, options("rp_OTHER")));
    writeFileSync(lease.file, JSON.stringify(lease));
    assert.deepEqual((await leftovers(MACHINES, options("rp_OTHER"))).leases.map((l) => l.seen), ["not-known"]);
    await assert.rejects(stopRented(MACHINES, lease as Lease, options("rp_OTHER")));
    assert.ok(existsSync(lease.file));
    // with its own account, it is seen, stopped, and then believed gone
    ec2.account = "111122223333";
    assert.equal(await rentedExists(MACHINES, lease as Lease, options(RUNPOD_KEY)), true);
    await stopRented(MACHINES, lease as Lease, options(RUNPOD_KEY));
    assert.ok(!existsSync(lease.file));
  });
}

test("cloud-cpu: a lease that does not say its region is not gone because the file's first region does not have its instance", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const options = { stateDir: path.join(mkdtempSync(path.join(tmpdir(), "account-")), "leases"), publicKey: "k", now: () => clock, deps: { run: ec2.run, env: {}, sleep: noSleep, now: () => clock } };
  const { region: _region, ...lease } = (await startRented(MACHINES, "cloud-cpu", options)).lease;
  clock += 86_400_000;
  const elsewhere: typeof ec2.run = async (program, args, o) => (args[0] === "sts" ? ec2.run(program, args, o) : { code: 254, stdout: "", stderr: "An error occurred (InvalidInstanceID.NotFound)" });
  const there = { ...options, deps: { ...options.deps, run: elsewhere } };
  await assert.rejects(rentedExists(MACHINES, lease as Lease, there), /does not say the region it was made in/);
  await assert.rejects(stopRented(MACHINES, lease as Lease, there), /does not say the region it was made in/);
  assert.ok(existsSync(lease.file));
  // it is in that region: stopped there, and gone
  await stopRented(MACHINES, lease as Lease, options);
  assert.ok(!existsSync(lease.file));
});

test("cloud-gpu: a pod that answers 404 and is still listed is there, whatever its lease says of its account", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const options = { stateDir: path.join(mkdtempSync(path.join(tmpdir(), "account-")), "leases"), publicKey: "k", deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep } };
  const { account: _account, ...lease } = (await startRented(MACHINES, "cloud-gpu", options)).lease;
  const fetch: typeof rp.fetch = async (url, init) => (url.endsWith(`/${lease.id}`) ? { status: 404, text: async () => "" } : rp.fetch(url, init));
  assert.equal(await rentedExists(MACHINES, lease as Lease, { ...options, deps: { ...options.deps, fetch } }), true);
});

test("cloud-cpu: an instance this account terminated, and that EC2 then no longer knows, is gone though its lease names no account", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  ec2.stsFails = true;
  const said: string[] = [];
  const run: typeof ec2.run = async (program, args, o) => {
    const answer = await ec2.run(program, args, o);
    if (args[1] === "terminate-instances") ec2.instances.clear();
    return answer;
  };
  const options = { stateDir: path.join(mkdtempSync(path.join(tmpdir(), "account-")), "leases"), publicKey: "k", deps: { run, env: {}, sleep: noSleep, log: (line: string) => void said.push(line) } };
  const { lease } = await startRented(MACHINES, "cloud-cpu", options);
  assert.equal(lease.account, undefined, "its account could not be read at its start");
  const line = /account could not be read .*the lease of i-0\d names none: stop it with these same credentials/;
  assert.equal(said.filter((l) => line.test(l)).length, 1, "and its start says so, and goes on");
  await stopRented(MACHINES, lease, options);
  assert.ok(!existsSync(lease.file));
  // an account that is read is nothing to say
  said.length = 0;
  ec2.stsFails = false;
  assert.equal((await startRented(MACHINES, "cloud-cpu", options)).lease.account, ec2.account);
  assert.ok(!said.some((l) => line.test(l)));
});

test("a provider that has no accounts to tell apart says by its whole list that a machine is absent", async () => {
  const stateDir = mkdtempSync(path.join(tmpdir(), "account-"));
  writeFileSync(path.join(stateDir, "box-1.json"), JSON.stringify({ machine: "box", provider: "other", id: "1", type: "t", pricePerHour: 1, started: "2026-11-29T10:00:00Z" }));
  const other: ProviderDefinition = {
    name: "other", credentialGoesTo: { program: "other" }, fields: {}, required: [],
    create: () => ({ provider: "other", start: () => Promise.reject(new Error("not started here")), stop: async () => undefined, list: async () => [] }),
  };
  const machines: Machines = { ...MACHINES, machines: [{ ...MACHINES.machines[0]!, name: "box", provision: { provider: "other", maxPerHour: 1 } }] };
  assert.deepEqual((await leftovers(machines, { stateDir, providers: { other } })).leases.map((l) => l.seen), ["absent"]);
});
