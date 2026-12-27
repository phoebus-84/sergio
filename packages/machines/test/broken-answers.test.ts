// What a provider answers that is not what it documents: whether a rented
// machine is there is then not known, and nothing takes it for gone. And the
// other way: a whole answer that says a machine is gone is believed. The
// answers are made up, over the fakes of cloud-fakes.ts: no provider is asked.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { awsProvisioner, leftovers, parseMachines, rentedExists, runpodProvisioner, startRented, stopRented, type CommandResult, type HttpClient } from "../src/index.js";
import { fakeAws, fakeRunPod, noSleep, RUNPOD_KEY } from "./cloud-fakes.js";

const MACHINES = parseMachines({
  machines: {
    "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 20, maxPerHour: 1 }, roles: {} },
    "cloud-cpu": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", zones: "auto", image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1 }, roles: {} },
  },
});
const [GPU, CPU] = MACHINES.machines.map((m) => m.provision!) as [NonNullable<(typeof MACHINES.machines)[0]["provision"]>, NonNullable<(typeof MACHINES.machines)[0]["provision"]>];

type HttpAnswer = { status: number; body: string } | "timeout" | "cut";
/** What RunPod may answer to a list that is no list, or not a whole one. */
const NO_LIST: Record<string, HttpAnswer> = {
  "an object that is no list": { status: 200, body: '{"message":"hello"}' },
  "an error body": { status: 200, body: '{"error":"internal error"}' },
  "an error beside an empty list": { status: 200, body: '{"error":"internal error","pods":[],"pagination":{"nextCursor":null,"hasNextPage":false}}' },
  "a page of a proxy's": { status: 200, body: "<html>sign in</html>" },
  "an empty body": { status: 200, body: "" },
  "null": { status: 200, body: "null" },
  "a list that is null": { status: 200, body: '{"pods":null,"pagination":{"nextCursor":null,"hasNextPage":false}}' },
  "a list under another name": { status: 200, body: '{"items":[],"pagination":{"nextCursor":null,"hasNextPage":false}}' },
  "a body cut short": { status: 200, body: '{"pods":[' },
  "a list that does not say whether it is whole": { status: 200, body: '{"pods":[]}' },
  "a page that says more follow and not where": { status: 200, body: '{"pods":[],"pagination":{"nextCursor":null,"hasNextPage":true}}' },
  "a pagination that says nothing": { status: 200, body: '{"pods":[],"pagination":{}}' },
  "a pod without an id": { status: 200, body: '{"pods":[{"name":"av-cloud-gpu"}],"pagination":{"nextCursor":null,"hasNextPage":false}}' },
  "a list of what are no pods": { status: 200, body: '{"pods":["pod1"],"pagination":{"nextCursor":null,"hasNextPage":false}}' },
  "a list alone, without its pages": { status: 200, body: "[]" },
  "a cursor that is none": { status: 200, body: '{"pods":[],"pagination":{"nextCursor":2,"hasNextPage":false}}' },
  "another success": { status: 202, body: '{"pods":[],"pagination":{"nextCursor":null,"hasNextPage":false}}' },
  "a rate limit": { status: 429, body: '{"error":"too many requests"}' },
  "a server's error": { status: 500, body: "" },
  "not found": { status: 404, body: "" },
  "no answer in time": "timeout",
  "a connection cut": "cut",
};
/** What it may answer about one pod that is not about it. */
const NO_POD: Record<string, HttpAnswer> = {
  "an object that is no pod": { status: 200, body: '{"message":"hello"}' },
  "another pod, ended": { status: 200, body: '{"id":"pod-other","status":"TERMINATED"}' },
  "an ended state of no pod": { status: 200, body: '{"status":"TERMINATED"}' },
  "a page of a proxy's": { status: 200, body: "<html>sign in</html>" },
  "an empty body": { status: 200, body: "" },
  "the pod in a state nobody documents": { status: 200, body: '{"id":"pod1","status":"DELETED"}' },
  "another success": { status: 204, body: "" },
  "a rate limit": { status: 429, body: '{"error":"too many requests"}' },
  "a server's error": { status: 500, body: '{"status":"TERMINATED"}' },
  "no answer in time": "timeout",
  "a connection cut": "cut",
};

const isList = (url: string) => new URL(url).pathname.endsWith("/pods");
/** The fake, answering `answer` where `where` says. */
const answering = (fetch: HttpClient, where: (url: string, method: string) => boolean, answer: HttpAnswer): HttpClient => async (url, init) => {
  if (!where(url, init.method)) return fetch(url, init);
  if (answer === "cut") throw new TypeError("terminated");
  if (answer === "timeout") return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  return { status: answer.status, text: async () => answer.body };
};

const NO_INSTANCES: Record<string, CommandResult> = Object.fromEntries(Object.entries({
  "an empty output": "",
  "an object that is no list": "{}",
  "an error body": '{"Error":{"Code":"InternalError"}}',
  "null": "null",
  "a list that is null": '{"Reservations":null}',
  "a page of a proxy's": "<html>sign in</html>",
  "an output cut short": '{"Reservations":[',
  "a page that more follow": '{"Reservations":[],"NextToken":"more"}',
  "a reservation without instances": '{"Reservations":[{}]}',
  "an instance without an id": '{"Reservations":[{"Instances":[{"State":{"Name":"terminated"}}]}]}',
}).map(([name, stdout]) => [name, { code: 0, stdout, stderr: "" }]));
Object.assign(NO_INSTANCES, {
  "a rate limit": { code: 254, stdout: "", stderr: "An error occurred (RequestLimitExceeded) when calling the DescribeInstances operation: Request limit exceeded." },
  "a connection lost": { code: 255, stdout: "", stderr: "Could not connect to the endpoint URL" },
  "no answer in time": { code: 124, stdout: "", stderr: "InvalidInstanceID.NotFound", timedOut: true },
});
const NO_INSTANCE: Record<string, CommandResult> = {
  ...NO_INSTANCES,
  "an empty list": { code: 0, stdout: '{"Reservations":[]}', stderr: "" },
  "another instance, ended": { code: 0, stdout: '{"Reservations":[{"Instances":[{"InstanceId":"i-0other","State":{"Name":"terminated"}}]}]}', stderr: "" },
  "the instance without its state": { code: 0, stdout: '{"Reservations":[{"Instances":[{"InstanceId":"i-01"}]}]}', stderr: "" },
};

function setup() {
  const stateDir = path.join(mkdtempSync(path.join(tmpdir(), "answers-")), "leases");
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.72, dc: "EU-RO-1" });
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.77 });
  // a day after they were started: EC2's "not found" is then believed at once
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const now = () => clock;
  const base = { fetch: rp.fetch, run: ec2.run, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep, now, requestTimeoutMs: 10 };
  const options = (deps: Partial<typeof base> = {}) => ({ stateDir, publicKey: "ssh-ed25519 AAAA test", now, deps: { ...base, ...deps } });
  const describing = (answer: CommandResult) => ({
    run: (async (program, args, o) => (args[1] === "describe-instances" ? answer : ec2.run(program, args, o))) as typeof ec2.run,
  });
  return { rp, ec2, options, describing, later: () => void (clock += 86_400_000) };
}
const unknown = (e: Error & { code?: string }) => ["stop-unverified", "provider-failed"].includes(e.code ?? "") || e.message === "terminated";

for (const [name, answer] of Object.entries(NO_LIST)) {
  test(`runpod: ${name} is not "no machines": nothing says a pod is gone, and its lease stays`, async () => {
    const t = setup();
    const { lease } = await startRented(MACHINES, "cloud-gpu", t.options());
    // the pod itself answers 404, to the delete and to each look, which only the whole list confirms
    t.rp.notFoundOnDelete.add(lease.id);
    const at404 = answering(t.rp.fetch, (url, method) => method === "GET" && url.endsWith(`/${lease.id}`), { status: 404, body: "" });
    const broken = t.options({ fetch: answering(at404, isList, answer) });
    await assert.rejects(stopRented(MACHINES, lease, broken), unknown);
    // and once the delete is taken
    t.rp.notFoundOnDelete.clear();
    await assert.rejects(stopRented(MACHINES, lease, broken), unknown);
    await assert.rejects(rentedExists(MACHINES, lease, broken), unknown);
    assert.ok(existsSync(lease.file));
    await assert.rejects(runpodProvisioner(broken.deps).list(GPU), unknown);
    const left = await leftovers(MACHINES, broken);
    assert.deepEqual([left.leases.map((l) => l.seen), left.unasked], [["not-known"], ["cloud-gpu"]]);
    assert.match(left.problems.join(), /^cloud-gpu \(runpod\): /);
    // answered whole, it is gone, and said so
    assert.equal(await rentedExists(MACHINES, lease, t.options()), false);
    await stopRented(MACHINES, lease, t.options());
    assert.ok(!existsSync(lease.file));
  });
}

test("runpod: a later page that is none leaves the whole list unread", async () => {
  const t = setup();
  const { lease } = await startRented(MACHINES, "cloud-gpu", t.options());
  await startRented(MACHINES, "cloud-gpu", t.options());
  t.rp.pageSize = 1;
  t.rp.pods.get(lease.id)!.deleted = true;
  await startRented(MACHINES, "cloud-gpu", t.options());
  for (const answer of Object.values(NO_LIST)) {
    const broken = t.options({ fetch: answering(t.rp.fetch, (url) => isList(url) && url.includes("cursor="), answer) });
    await assert.rejects(rentedExists(MACHINES, lease, broken), unknown);
    await assert.rejects(stopRented(MACHINES, lease, broken), unknown);
    assert.deepEqual((await leftovers(MACHINES, broken)).unasked, ["cloud-gpu"]);
  }
  assert.ok(existsSync(lease.file));
  assert.equal(await rentedExists(MACHINES, lease, t.options()), false);
});

for (const [name, answer] of Object.entries(NO_POD)) {
  test(`runpod: ${name}, asked about one pod, says neither that it is there nor that it is gone`, async () => {
    const t = setup();
    const { lease } = await startRented(MACHINES, "cloud-gpu", t.options());
    const broken = t.options({ fetch: answering(t.rp.fetch, (url, method) => method === "GET" && url.endsWith(`/${lease.id}`), answer) });
    // what is said of it in a way that cannot be read is the pod still there, never gone
    const exists = await rentedExists(MACHINES, lease, broken).catch((e: Error & { code?: string }) => e);
    const isTold = typeof answer === "object" && answer.status === 200;
    if (name.startsWith("the pod in a state")) assert.equal(exists, true);
    else assert.ok(exists instanceof Error && (isTold ? (exists as { code?: string }).code === "answer-unreadable" : unknown(exists)), String(exists));
    await assert.rejects(stopRented(MACHINES, lease, broken), unknown);
    assert.ok(existsSync(lease.file));
    if (exists === true) return;
    // with another key of the environment's, it does not show the account to be the lease's: nothing is deleted
    t.rp.pods.get(lease.id)!.deleted = false;
    t.rp.accounts.set("rp_OTHER", "user_two");
    const before = t.rp.requests.length;
    await assert.rejects(stopRented(MACHINES, lease, t.options({ ...broken.deps, env: { Runpod_Api_Key: "rp_OTHER" } })));
    assert.ok(!t.rp.requests.slice(before).some((r) => r.method === "DELETE"));
    assert.ok(existsSync(lease.file));
  });
}

test("runpod: what is not known after a delete is said so, and not that the pod is still there", async () => {
  const t = setup();
  const { lease } = await startRented(MACHINES, "cloud-gpu", t.options());
  const at = (answer: HttpAnswer) => t.options({ fetch: answering(t.rp.fetch, (url, method) => method === "GET" && url.endsWith(`/${lease.id}`), answer) });
  await assert.rejects(stopRented(MACHINES, lease, at({ status: 429, body: '{"error":"too many requests"}' })), /did not say whether pod pod1 exists after it was asked to delete it \(429: too many requests\): check it in RunPod/);
  await assert.rejects(stopRented(MACHINES, lease, at({ status: 200, body: `{"id":"${lease.id}","status":"RUNNING"}` })), /still answers \(200\)/);
  t.rp.undying.add(lease.id);
  t.rp.pods.get(lease.id)!.deleted = false;
  await assert.rejects(stopRented(MACHINES, lease, t.options()), /pod1 still answers \(200\) after it was deleted/);
});

test("runpod: a page with a cursor is not the last, whatever else it says; a list that never ends is not whole", async () => {
  const t = setup();
  const { lease } = await startRented(MACHINES, "cloud-gpu", t.options());
  const first = '{"pods":[],"pagination":{"nextCursor":"0","hasNextPage":false}}';
  const at404 = answering(t.rp.fetch, (url) => url.endsWith(`/${lease.id}`), { status: 404, body: "" });
  const fetch = answering(at404, (url) => isList(url) && !url.includes("cursor="), { status: 200, body: first });
  assert.equal(await rentedExists(MACHINES, lease, t.options({ fetch })), true, "the next page has it");
  await assert.rejects(rentedExists(MACHINES, lease, t.options({ fetch: answering(at404, isList, { status: 200, body: first }) })), /more than 50 pages/);
});

test("runpod: a list with a pod that has no name does not say which are ours", async () => {
  const t = setup();
  const fetch = answering(t.rp.fetch, isList, { status: 200, body: '{"pods":[{"id":"pod1","status":"RUNNING"}],"pagination":{"nextCursor":null,"hasNextPage":false}}' });
  const left = await leftovers(MACHINES, t.options({ fetch }));
  assert.deepEqual(left.unasked, ["cloud-gpu"]);
  assert.match(left.problems.join(), /RunPod's list has a pod without a name: which are ours is not known/);
});

test("runpod: a create whose answer was lost orders one machine: with a list that cannot be read nothing else is created, and it is not said that no pod is listed", async () => {
  const t = setup();
  t.rp.stock.set("GPU-B", { cost: 0.5, dc: "EU-RO-1" });
  const asked: string[] = [];
  const lost = (list: HttpAnswer) => runpodProvisioner(t.options({
    fetch: answering(answering(t.rp.fetch, isList, list), (_url, method) => method === "POST" && asked.push(method) > 0, { status: 200, body: "" }),
  }).deps).start({ ...GPU, gpuTypes: ["GPU-A", "GPU-B"] }, { machine: "cloud-gpu", publicKey: "k" });
  for (const answer of Object.values(NO_LIST)) {
    await assert.rejects(lost(answer), (e: Error & { madeNothing?: boolean }) => /its list of pods could not be read/.test(e.message) && e.madeNothing === false);
    assert.equal(asked.splice(0).length, 1);
  }
  await assert.rejects(lost({ status: 200, body: '{"pods":[],"pagination":{"nextCursor":null,"hasNextPage":false}}' }), /no pod it made is listed/);
  assert.equal(asked.length, 1);
});

for (const [name, answer] of Object.entries(NO_INSTANCE)) {
  test(`aws: ${name} says neither that an instance is there nor that it is gone, and its lease stays`, async () => {
    const t = setup();
    const { lease } = await startRented(MACHINES, "cloud-cpu", t.options());
    assert.equal(lease.id, "i-01");
    t.later();
    const broken = t.options(t.describing(answer));
    await assert.rejects(rentedExists(MACHINES, lease, broken), unknown);
    await assert.rejects(stopRented(MACHINES, lease, broken), unknown);
    // a terminate that finds none is no answer to whether it is there
    t.ec2.instances.delete(lease.id);
    await assert.rejects(stopRented(MACHINES, lease, broken), unknown);
    assert.ok(existsSync(lease.file));
    // answered whole, it is gone, and said so
    assert.equal(await rentedExists(MACHINES, lease, t.options()), false);
    await stopRented(MACHINES, lease, t.options());
    assert.ok(!existsSync(lease.file));
  });
}

for (const [name, answer] of Object.entries(NO_INSTANCES)) {
  test(`aws: ${name} is not "no machines"`, async () => {
    const t = setup();
    await startRented(MACHINES, "cloud-cpu", t.options());
    const broken = t.options(t.describing(answer));
    await assert.rejects(awsProvisioner(broken.deps).list(CPU), unknown);
    const left = await leftovers(MACHINES, broken);
    assert.deepEqual([left.leases.map((l) => l.seen), left.unasked], [["not-known"], ["cloud-cpu"]]);
  });
}

test("aws: an instance that a terminate does not find and that is still described is not gone", async () => {
  const t = setup();
  const { lease } = await startRented(MACHINES, "cloud-cpu", t.options());
  t.later();
  const run: typeof t.ec2.run = async (program, args, o) =>
    args[1] === "terminate-instances" ? { code: 254, stdout: "", stderr: "An error occurred (InvalidInstanceID.NotFound)" } : t.ec2.run(program, args, o);
  await assert.rejects(stopRented(MACHINES, lease, t.options({ run })), /has no instance i-01 in eu-north-1 to terminate, and lists it as running/);
  assert.ok(existsSync(lease.file));
});

test("aws: a \"not found\" is not believed of an account that cannot be read", async () => {
  const t = setup();
  const { lease } = await startRented(MACHINES, "cloud-cpu", t.options());
  t.later();
  t.ec2.instances.delete(lease.id);
  assert.equal(await rentedExists(MACHINES, lease, t.options()), false);
  for (const stdout of ["", "<html>", "null", "{}", '{"Account":{}}']) {
    const run: typeof t.ec2.run = async (program, args, o) => (args[0] === "sts" ? { code: 0, stdout, stderr: "" } : t.ec2.run(program, args, o));
    await assert.rejects(rentedExists(MACHINES, lease, t.options({ run })), { code: "stop-unverified" });
    assert.deepEqual((await leftovers(MACHINES, t.options({ run }))).leases.map((l) => l.seen), ["not-known"]);
  }
});

test("leftovers says of each lease whether it is listed, absent from a whole list, or not known", async () => {
  const t = setup();
  const gpu = (await startRented(MACHINES, "cloud-gpu", t.options())).lease;
  await startRented(MACHINES, "cloud-cpu", t.options());
  const seen = async (machines = MACHINES, options = t.options()) => Object.fromEntries((await leftovers(machines, options)).leases.map((l) => [l.machine, l.seen]));
  assert.deepEqual(await seen(), { "cloud-gpu": "listed", "cloud-cpu": "listed" });
  t.rp.pods.get(gpu.id)!.deleted = true;
  t.ec2.instances.clear();
  assert.deepEqual(await seen(), { "cloud-gpu": "absent", "cloud-cpu": "absent" });
  assert.deepEqual((await leftovers(MACHINES, t.options())).unasked, []);
  // the file asks another place, another address, or no longer has the machine
  const other = (fields: object, name = "cloud-cpu") => ({ ...MACHINES, machines: MACHINES.machines.map((m) => (m.name === name ? { ...m, provision: { ...m.provision!, ...fields } } : m)) });
  assert.equal((await seen(other({ region: "us-east-1" })))["cloud-cpu"], "not-known");
  assert.equal((await seen(other({ region: undefined, regions: ["us-east-1", "eu-north-1"] })))["cloud-cpu"], "absent");
  const env = { Runpod_Api_Key: RUNPOD_KEY, RUNPOD_API_BASE_URL: "https://elsewhere.example/v2" };
  const fetch = answering(t.rp.fetch, isList, { status: 200, body: '{"pods":[],"pagination":{"nextCursor":null,"hasNextPage":false}}' });
  assert.equal((await seen(other({ api: "https://elsewhere.example/v2" }, "cloud-gpu"), t.options({ env, fetch } as never)))["cloud-gpu"], "not-known");
  // the address asked is the environment's, which the lease's is not
  assert.equal((await seen(MACHINES, t.options({ env, fetch } as never)))["cloud-gpu"], "not-known");
  assert.equal((await seen({ ...MACHINES, machines: [] }))["cloud-gpu"], "not-known");
  // an account's list that is empty is one that has none
  assert.deepEqual((await leftovers(MACHINES, t.options(t.describing({ code: 0, stdout: '{"Reservations":[]}', stderr: "" })))).unasked, []);
  // another account's list says nothing of it
  t.rp.accounts.set("rp_OTHER", "user_two");
  assert.equal((await seen(MACHINES, t.options({ env: { Runpod_Api_Key: "rp_OTHER" } })))["cloud-gpu"], "not-known");
  // two machines of one listing: both are of a provider that gave none
  const twins = { ...MACHINES, machines: [MACHINES.machines[1]!, { ...MACHINES.machines[1]!, name: "cloud-two" }] };
  assert.deepEqual((await leftovers(twins, t.options(t.describing({ code: 0, stdout: "", stderr: "" })))).unasked, ["cloud-cpu", "cloud-two"]);
});
