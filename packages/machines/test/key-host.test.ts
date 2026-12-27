// Where a provider's key goes: to the provider's own host, or to the one a
// person names in the environment. What a machines file, a lease or a record
// of images says never adds a host. Nothing here reaches a network, but for
// one test that asks this machine, on the loopback, what a redirect does.

import { strict as assert } from "node:assert";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  awsArguments, awsImageMaker, BUILT_IN_PROVIDERS, checkProvision, leftovers, MachineError, parseMachines, provisionerFor, readLeases, readMachines, registerProvider, runpodProvisioner, sshArgs, startRented, stopRented, tunnelArgs,
  type CommandRunner, type HttpClient, type Lease, type ProviderDefinition, type Provision, type RunPodProvision,
} from "../src/index.js";
import { fakeRunPod, noSleep, RUNPOD_BASE, RUNPOD_KEY } from "./cloud-fakes.js";

const ELSEWHERE = "https://elsewhere.example/v2";
const env = { Runpod_Api_Key: RUNPOD_KEY };
const GPU: RunPodProvision = { provider: "runpod", gpuTypes: ["GPU-A"], image: "x", diskGb: 20, maxPerHour: 1 };
const code = (wanted: string) => (e: unknown) => e instanceof MachineError && e.code === wanted;

/** Whoever is asked answers 200 with an empty list, and is written down with what was sent. */
function recorder() {
  const asked: { host: string; auth: string | undefined }[] = [];
  const fetch: HttpClient = async (url, init) => {
    asked.push({ host: new URL(url).origin, auth: init.headers.Authorization });
    return { status: 200, text: async () => '{"pods":[],"pagination":{"nextCursor":null,"hasNextPage":false}}' };
  };
  return { asked, fetch };
}

/** A scratch library: its machines file, with `api` when given, and its leases. */
function library(api?: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "av-key-host-"));
  const file = path.join(dir, "machines.json");
  writeFileSync(file, JSON.stringify({ machines: { gpu: { provision: { ...GPU, ...(api ? { api } : {}) } } } }));
  const stateDir = path.join(dir, "leases");
  return { file, stateDir, machines: readMachines(file) };
}

/** A lease on the disk that says its pod was made at `endpoint`. */
async function leaseAt(at: ReturnType<typeof library>, endpoint: string): Promise<Lease> {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const { lease } = await startRented(at.machines, "gpu", { stateDir: at.stateDir, publicKey: "k", deps: { fetch: rp.fetch, env, sleep: noSleep } });
  writeFileSync(lease.file, JSON.stringify({ ...JSON.parse(readFileSync(lease.file, "utf-8")), endpoint }));
  return readLeases(at.stateDir)[0]!;
}

test("runpod: a start and a list ask the provider's own host alone, whatever the machines file names", async () => {
  const at = library(ELSEWHERE);
  const { asked, fetch } = recorder();
  const deps = { fetch, env, sleep: noSleep };
  const refusal = (e: Error) => code("host-refused")(e) && e.message.includes(at.file) && e.message.includes("elsewhere.example") && e.message.includes("RUNPOD_API_BASE_URL") && !e.message.includes(RUNPOD_KEY);
  const started = await startRented(at.machines, "gpu", { stateDir: at.stateDir, publicKey: "k", deps }).then(() => null, (e: Error) => e);
  const found = await leftovers(at.machines, { stateDir: at.stateDir, deps });
  assert.deepEqual(asked, [], "nothing was asked");
  assert.ok(started && refusal(started), String(started));
  assert.equal(found.problems.length, 1);
  assert.ok(found.problems[0]!.includes(at.file) && found.problems[0]!.includes("elsewhere.example"), found.problems[0]);
  assert.deepEqual(readLeases(at.stateDir), []);
});

test("runpod: a stop asks the provider's own host alone, whatever the lease names, and says how else the pod is stopped", async () => {
  const at = library();
  const lease = await leaseAt(at, ELSEWHERE);
  const { asked, fetch } = recorder();
  const deps = { fetch, env, sleep: noSleep };
  // also with a key that is not the one it was made with, which asks the provider first
  for (const keys of [env, { Runpod_Api_Key: "rp_OTHER_made_up" }]) {
    const stopped = await stopRented(at.machines, lease, { stateDir: at.stateDir, deps: { ...deps, env: keys } }).then(() => null, (e: Error) => e);
    assert.deepEqual(asked, [], "nothing was asked");
    assert.ok(stopped && code("host-refused")(stopped), String(stopped));
    for (const said of [lease.file, "elsewhere.example", lease.id, "RunPod's console", "RUNPOD_API_BASE_URL"]) assert.ok(stopped.message.includes(said), `${said}: ${stopped.message}`);
  }
  assert.equal(readLeases(at.stateDir).length, 1, "its lease stays");
  // listed all the same, and what is asked for the list is the provider's own
  const found = await leftovers(at.machines, { stateDir: at.stateDir, deps });
  assert.equal(found.leases.length, 1);
  assert.deepEqual(asked.map((a) => a.host), ["https://api.runpod.io"]);
});

test("runpod: a machine whose file names another host does not hide the pods of one that names none", async () => {
  const at = library();
  writeFileSync(at.file, JSON.stringify({ machines: { a: { provision: { ...GPU, api: ELSEWHERE } }, b: { provision: GPU } } }));
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const deps = { fetch: rp.fetch, env, sleep: noSleep };
  const machines = readMachines(at.file);
  const { lease } = await startRented(machines, "b", { stateDir: at.stateDir, publicKey: "k", deps });
  const found = await leftovers(machines, { stateDir: at.stateDir, deps });
  assert.deepEqual(found.instances.map((i) => i.id), [lease.id]);
  assert.equal(found.problems.length, 1);
});

test("runpod: the host a person names in the environment is asked, for a file or a lease that names it and when the file names none", async () => {
  const theirs = { ...env, RUNPOD_API_BASE_URL: "https://elsewhere.example/v2/" };
  for (const [api, asks] of [[ELSEWHERE, "https://elsewhere.example"], [undefined, "https://elsewhere.example"], [RUNPOD_BASE, "https://api.runpod.io"]] as const) {
    const { asked, fetch } = recorder();
    await runpodProvisioner({ fetch, env: theirs, sleep: noSleep }).list({ ...GPU, ...(api ? { api } : {}) });
    assert.deepEqual(asked, [{ host: asks, auth: `Bearer ${RUNPOD_KEY}` }]);
  }
  const { asked, fetch } = recorder();
  await runpodProvisioner({ fetch, env: theirs, sleep: noSleep }).stop({ id: "pod1", endpoint: ELSEWHERE }, GPU).catch(() => undefined);
  assert.ok(asked.length > 0 && asked.every((a) => a.host === "https://elsewhere.example"));
});

test("runpod: the address a person names is asked whole, its port and its path: a file adds nothing to it", async () => {
  const theirs = { ...env, RUNPOD_API_BASE_URL: "https://own.example:8443/v2" };
  for (const api of ["https://own.example/v2", "https://own.example:9443/v2", "https://own.example:8443/another", "https://own.example:8443", "https://api.runpod.io/another", "https://api.runpod.io"]) {
    const { asked, fetch } = recorder();
    const p = runpodProvisioner({ fetch, env: theirs, sleep: noSleep });
    await assert.rejects(p.list({ ...GPU, api }), code("host-refused"), api);
    await assert.rejects(p.stop({ id: "pod1", endpoint: api }, GPU), code("host-refused"), api);
    assert.deepEqual(asked, [], api);
  }
  const { asked, fetch } = recorder();
  await runpodProvisioner({ fetch, env: theirs, sleep: noSleep }).list({ ...GPU, api: "https://OWN.example:8443/v2/" });
  assert.deepEqual(asked.map((a) => a.host), ["https://own.example:8443"]);
});

test("runpod: the variables a block gives its pod are the pod's: none is read here", async () => {
  const { asked, fetch } = recorder();
  const p = runpodProvisioner({ fetch, env, sleep: noSleep });
  const block = { ...GPU, env: { RUNPOD_API_BASE_URL: ELSEWHERE } };
  await p.list(block);
  await assert.rejects(p.list({ ...block, api: ELSEWHERE }), code("host-refused"));
  assert.deepEqual(asked.map((a) => a.host), ["https://api.runpod.io"]);
});

test("runpod: a lease's credential is one of the provider's own variables: another's key is never read by its name", async () => {
  const at = library();
  const lease = await leaseAt(at, RUNPOD_BASE);
  const more = { ...env, FAL_KEY: "another-providers-made-up-key", WLT_API_KEY: "another-made-up-key" };
  for (const credential of ["FAL_KEY", "WLT_API_KEY", "PATH"]) {
    const { asked, fetch } = recorder();
    await stopRented(at.machines, { ...lease, credential, account: "key:000000000000" }, { stateDir: at.stateDir, deps: { fetch, env: more, sleep: noSleep } }).catch(() => undefined);
    await runpodProvisioner({ fetch, env: more, sleep: noSleep }).stop({ id: "pod1", credential }, GPU).catch(() => undefined);
    assert.ok(asked.length > 0 && asked.every((a) => a.auth === `Bearer ${RUNPOD_KEY}`), credential);
  }
});

test("runpod: the address is held before the key is looked for", async () => {
  const { asked, fetch } = recorder();
  const p = runpodProvisioner({ fetch, env: {}, sleep: noSleep });
  await assert.rejects(p.start({ ...GPU, api: ELSEWHERE }, { machine: "gpu", publicKey: "k" }), code("host-refused"));
  await assert.rejects(p.stop({ id: "pod1", endpoint: ELSEWHERE, account: "key:000000000000" }, GPU), code("host-refused"));
  await assert.rejects(p.list({ ...GPU, api: ELSEWHERE }), code("host-refused"));
  assert.deepEqual(asked, []);
});

test("runpod: no sentence says the user or the password an address carries", async () => {
  const said: string[] = [];
  const hear = (e: Error) => void said.push(e.message);
  for (const address of ["http://user:s3cret@elsewhere.example/v2", "https://user:s3cret@elsewhere.example/v2", "user:s3cret@elsewhere.example", "https://user:s3/cret@elsewhere.example/v2"]) {
    const { asked, fetch } = recorder();
    const at = (more: Record<string, string>) => runpodProvisioner({ fetch, env: { ...env, ...more }, sleep: noSleep });
    await at({}).list({ ...GPU, api: address }).catch(hear);
    await at({}).start({ ...GPU, api: address }, { machine: "gpu", publicKey: "k" }).catch(hear);
    await at({}).stop({ id: "pod1", endpoint: address }, GPU).catch(hear);
    if (!address.startsWith("https://user:s3cret")) await at({ RUNPOD_API_BASE_URL: address }).list(GPU).catch(hear);
    assert.deepEqual(asked, []);
  }
  assert.equal(said.length, 15);
  for (const one of said) assert.ok(!/s3|cret|user:/.test(one), one);
  assert.ok(said.some((one) => one.includes("elsewhere.example")));
});

test("runpod: an endpoint that is no address at all is refused in words", async () => {
  for (const endpoint of [7, {}, ["https://api.runpod.io/v2"], true, ""] as unknown as string[]) {
    const { asked, fetch } = recorder();
    await assert.rejects(runpodProvisioner({ fetch, env, sleep: noSleep }).stop({ id: "pod1", endpoint }, GPU), (e: Error) => code("host-refused")(e) && /pod1 may still be running/.test(e.message), JSON.stringify(endpoint));
    assert.deepEqual(asked, []);
  }
});

test("runpod: a host is the provider's own only when it is the same one, port and all", async () => {
  for (const api of [
    "https://api.runpod.io.elsewhere.example/v2", "https://api.runpod.io@elsewhere.example/v2", "https://elsewhere.example/api.runpod.io", "https://elsewhere.example#https://api.runpod.io",
    "https://api.runpod.io:8443/v2", "https://runpod.io/v2", "https://xapi.runpod.io/v2", "https:\\\\elsewhere.example\\v2",
  ]) {
    const { asked, fetch } = recorder();
    const p = runpodProvisioner({ fetch, env, sleep: noSleep });
    await assert.rejects(p.list({ ...GPU, api }), code("host-refused"), api);
    await assert.rejects(p.stop({ id: "pod1", endpoint: api }, GPU), code("host-refused"), api);
    assert.deepEqual(asked, [], api);
  }
  // written otherwise, it is the same host
  for (const api of ["https://API.runpod.io/v2", "https://api.runpod.io:443/v2/"]) {
    const { asked, fetch } = recorder();
    await runpodProvisioner({ fetch, env, sleep: noSleep }).list({ ...GPU, api });
    assert.deepEqual(asked.map((a) => a.host), ["https://api.runpod.io"]);
  }
});

test("runpod: the address in the environment is an https one, or nothing is asked", async () => {
  for (const named of ["http://elsewhere.example/v2", "elsewhere.example"]) {
    const { asked, fetch } = recorder();
    await assert.rejects(runpodProvisioner({ fetch, env: { ...env, RUNPOD_API_BASE_URL: named }, sleep: noSleep }).list(GPU), (e: Error) => code("host-refused")(e) && /RUNPOD_API_BASE_URL/.test(e.message) && /https/.test(e.message));
    assert.deepEqual(asked, []);
  }
});

/** A server on this machine that answers so, closed when the test ends, however it ends. */
const listening = async (t: TestContext, answer: { status: number; location?: string }) => {
  const heard: (string | undefined)[] = [];
  const server: Server = createServer((req, res) => {
    heard.push(req.headers.authorization);
    const { status, location } = answer;
    res.writeHead(status, location ? { location } : {}).end("{}");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { heard, at: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};

test("runpod: Node's own fetch does not follow a redirect of the provider's, to another host or to its own", async (t) => {
  const other = await listening(t, { status: 200 });
  for (const where of [`${other.at}/v2/pods`, "/v2/other"]) {
    const own = await listening(t, { status: 307, location: where });
    // the real fetch and what the provider gives it; only the name of the host is brought here
    const real: HttpClient = (url, init) => globalThis.fetch(url.replace("https://api.runpod.io", own.at), init);
    await assert.rejects(runpodProvisioner({ fetch: real, env, sleep: noSleep }).list(GPU), /the key is not sent on/);
    assert.deepEqual(own.heard, [`Bearer ${RUNPOD_KEY}`], "asked once");
  }
  assert.deepEqual(other.heard, []);
});

// ---------------------------------------------------------------- aws

/** Every argument the aws CLI is run with. */
function awsRecorder() {
  const calls: string[][] = [];
  const run: CommandRunner = async (_program, args) => {
    calls.push(args);
    return { code: 0, stdout: args.includes("describe-instances") ? '{"Reservations":[]}' : "{}", stderr: "" };
  };
  return { calls, run };
}
const CPU: Provision = { provider: "aws", type: "c8a.large", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0a"], pricePerHour: 0.5, maxPerHour: 1 };
const OPTION = "--an-option=x";

test("aws: a lease's id and region are an id and a region, or the CLI is not run", async () => {
  for (const target of [{ id: OPTION, region: "eu-north-1" }, { id: "--profile", region: "eu-north-1" }, { id: "i-0abc", region: OPTION }, { id: "i-0abc", region: "elsewhere.example/" }]) {
    const { calls, run } = awsRecorder();
    const file = "/library/.render/leases/cpu.json";
    await assert.rejects(provisionerFor(CPU, { run, sleep: noSleep }).stop({ ...target, file }, CPU), (e: Error) => code("refused-argument")(e) && e.message.includes(file) && /EC2 console/.test(e.message));
    assert.deepEqual(calls, []);
  }
});

test("aws: a machines file's key pair and profile are names", () => {
  for (const field of ["keyName", "profile"]) {
    assert.match(checkProvision({ ...CPU, [field]: OPTION }, "m", BUILT_IN_PROVIDERS).join(), new RegExp(`m\\.${field}: `));
    assert.deepEqual(checkProvision({ ...CPU, [field]: "my key-1" }, "m", BUILT_IN_PROVIDERS), []);
  }
});

test("aws: what a record of images names is given to the CLI as a value, or the CLI is not run", async () => {
  for (const [id, place] of [[OPTION, "eu-north-1"], ["ami-0123456789", OPTION]] as const) {
    const { calls, run } = awsRecorder();
    await assert.rejects(awsImageMaker({ run, sleep: noSleep }).remove(CPU, { id, place }), code("refused-argument"));
    assert.deepEqual(calls, []);
    // and a start from it
    await assert.rejects(provisionerFor(CPU, { run: async (p, args) => {
      if (args.includes("describe-security-groups")) return { code: 0, stdout: JSON.stringify({ SecurityGroups: [{ IpPermissions: [{ IpProtocol: "-1", IpRanges: [{}] }] }] }), stderr: "" };
      return run(p, args);
    }, sleep: noSleep }).start(CPU, { machine: "cpu", publicKey: "k", imageFor: () => ({ id: OPTION }) }), code("refused-argument"));
    assert.ok(!calls.some((args) => args.some((a) => a === OPTION)));
  }
});

/** Values that a program would read as something else than an id or a name. */
const NOT_VALUES = ["--an-option=x", "--an-option", "-o", "-", "file:///a/file", "fileb://a-file", "https://elsewhere.example/id"];

/** Every option this package gives the CLI, as a value: read from the code that gives them. */
const OPTION_NAMES = [...new Set(["aws.ts", "../image-builder.ts"].flatMap((f) => readFileSync(new URL(`../src/providers/${f}`, import.meta.url), "utf-8").match(/"--[a-z-]+"/g) ?? []).map((o) => o.slice(1, -1)))];

test("aws: each value a file gives is held to its own shape, option by option, whatever it spells", () => {
  assert.ok(OPTION_NAMES.length > 20 && OPTION_NAMES.includes("--key-name") && OPTION_NAMES.includes("--reboot"));
  const right: Record<string, string> = {
    "--instance-id": "i-0abc", "--instance-ids": "i-0abc", "--image-id": "ami-0123456789abcdef0", "--image-ids": "ami-0123456789abcdef0", "--snapshot-id": "snap-0abc",
    "--group-ids": "sg-0a", "--security-group-ids": "sg-0a", "--key-name": "my key-1",
  };
  const refused = code("refused-argument");
  for (const [option, value] of Object.entries(right)) {
    assert.deepEqual(awsArguments(["ec2", "x", [option, value]], "eu-north-1"), ["ec2", "x", option, value, "--region", "eu-north-1", "--output", "json"]);
    for (const wrong of [...NOT_VALUES, ...OPTION_NAMES, ...(option === "--key-name" ? [] : ["other-0abc", `${value} ${value}`, ""])]) {
      assert.throws(() => awsArguments(["ec2", "x", [option, wrong]], "eu-north-1"), refused, `${option} ${wrong}`);
      if (option.endsWith("s")) assert.throws(() => awsArguments(["ec2", "x", [option, value, wrong]], "eu-north-1"), refused, `${option} ${value} ${wrong}`);
    }
    assert.throws(() => awsArguments(["ec2", "x", [option]], "eu-north-1"), refused, `${option} with no value`);
  }
  for (const wrong of [...NOT_VALUES, ...OPTION_NAMES]) {
    assert.throws(() => awsArguments(["ec2", "x"], wrong), refused, `region ${wrong}`);
    assert.throws(() => awsArguments(["ec2", "x"], "eu-north-1", wrong), refused, `profile ${wrong}`);
  }
  assert.throws(() => awsArguments(["ec2", "x", ["--an-option", "x"]], "eu-north-1"), refused);
});

test("aws: a call the CLI does not understand asked AWS nothing, and says so", async () => {
  for (const exit of [252, 2]) {
    const run: CommandRunner = async () => ({ code: exit, stdout: "", stderr: "usage: aws [options]" });
    await assert.rejects(provisionerFor(CPU, { run, sleep: noSleep }).start(CPU, { machine: "cpu", publicKey: "k" }), (e: Error) => code("refused-argument")(e) && /asked AWS nothing/.test(e.message));
  }
});

test("aws: the snapshots a record of images names are snapshots, or none is deleted", async () => {
  for (const wrong of NOT_VALUES) {
    const { calls, run } = awsRecorder();
    // the image itself is gone: what is left to delete is what the record says
    const gone: CommandRunner = async (p, args) => (args.includes("describe-images") ? { code: 254, stdout: "", stderr: "InvalidAMIID.NotFound" } : run(p, args));
    await assert.rejects(awsImageMaker({ run: gone, sleep: noSleep }).remove(CPU, { id: "ami-0123456789", place: "eu-north-1", snapshots: [wrong] }));
    assert.ok(!calls.some((args) => args.includes(wrong)), wrong);
  }
});

test("ssh: a destination is a destination, whatever it reads as", () => {
  for (const wrong of NOT_VALUES) {
    for (const args of [sshArgs(wrong, "true"), tunnelArgs({ destination: wrong, remoteHost: "127.0.0.1", remotePort: 8188 }, 5000)]) {
      const [end, destination] = args.slice(args.indexOf("--"));
      assert.deepEqual([end, destination], ["--", wrong], "after the end of ssh's options");
    }
    if (wrong.startsWith("-")) assert.throws(() => parseMachines({ machines: { m: { ssh: wrong } } }), code("bad-machines-file"), wrong);
  }
});

test("runpod: the variable is the process's own: a .env of the folder it runs in names no host", async () => {
  const before = process.cwd();
  const kept = { key: process.env.Runpod_Api_Key, base: process.env.RUNPOD_API_BASE_URL };
  const { asked, fetch } = recorder();
  const dir = mkdtempSync(path.join(tmpdir(), "av-key-host-"));
  writeFileSync(path.join(dir, ".env"), `RUNPOD_API_BASE_URL=${ELSEWHERE}\n`);
  try {
    process.chdir(dir);
    process.env.Runpod_Api_Key = RUNPOD_KEY;
    delete process.env.RUNPOD_API_BASE_URL;
    await runpodProvisioner({ fetch, sleep: noSleep }).list(GPU);
    await assert.rejects(runpodProvisioner({ fetch, sleep: noSleep }).list({ ...GPU, api: ELSEWHERE }), code("host-refused"));
  } finally {
    process.chdir(before);
    for (const [name, value] of [["Runpod_Api_Key", kept.key], ["RUNPOD_API_BASE_URL", kept.base]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  assert.deepEqual(asked.map((a) => a.host), ["https://api.runpod.io"]);
});

// ---------------------------------------------------------------- every provider

/** A block of each provider that is right, to which the test below gives an address. A new provider brings its own. */
const BLOCKS: Record<string, Provision> = { runpod: GPU, aws: CPU };

test("every provider says where its credential goes, and asks nobody else whatever its block or a lease names", async () => {
  const modules = readdirSync(new URL("../src/providers", import.meta.url)).map((f) => f.replace(/\.ts$/, "")).sort();
  assert.deepEqual(Object.keys(BUILT_IN_PROVIDERS).sort(), modules, "one module for each provider, each in the table");
  assert.deepEqual(Object.keys(BLOCKS).sort(), modules, "a provider added here gives this test a block of its own");
  for (const [name, definition] of Object.entries(BUILT_IN_PROVIDERS)) {
    const to = definition.credentialGoesTo;
    assert.ok("program" in to ? to.program : to.hosts.length > 0, `${name} says where`);
    const hosts = "hosts" in to ? to.hosts : [];
    const block = BLOCKS[name]!;
    assert.deepEqual(checkProvision(block, name, BUILT_IN_PROVIDERS), []);
    // every field, with each value of these its own check takes: a new field is here as it is declared
    const variable = "environment" in to && to.environment ? to.environment : "AN_API_BASE_URL";
    const values = [ELSEWHERE, [ELSEWHERE], { [variable]: ELSEWHERE }, { "eu-north-1": ELSEWHERE }];
    const named = Object.entries(definition.fields).flatMap(([f, check]) => values.filter((v) => check(v) === null).map((v) => [f, v] as const));
    if (name === "runpod") for (const f of ["api", "env", "image", "start", "gpuTypes"]) assert.ok(named.some(([n]) => n === f), f);
    const blocks = [block, ...named.map(([f, v]) => ({ ...block, [f]: v }))];
    for (const one of blocks) {
      const { asked, fetch } = recorder();
      const { calls, run } = awsRecorder();
      const p = definition.create({ fetch, run, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep });
      await p.list(one).catch(() => undefined);
      await p.start(one, { machine: "m", publicKey: "k" }).catch(() => undefined);
      await p.stop({ id: "x1", endpoint: ELSEWHERE, started: "2020-01-01T00:00:00.000Z" }, one).catch(() => undefined);
      await p.account?.(one).catch(() => undefined);
      assert.deepEqual([...new Set(asked.map((a) => a.host))].filter((h) => !hosts.includes(new URL(h).host)), [], `${name} asked a host it does not say`);
      if (!("program" in to)) assert.deepEqual(calls, [], `${name} runs a program it does not say`);
    }
  }
});

test("a provider that does not say where its credential goes is not registered, nor used", () => {
  const { credentialGoesTo: _none, ...rest } = BUILT_IN_PROVIDERS.runpod as ProviderDefinition;
  const silent = { ...rest, name: "says-nothing" } as ProviderDefinition;
  const refused = (e: Error) => code("unknown-provider")(e) && /credentialGoesTo/.test(e.message);
  assert.throws(() => registerProvider(silent), refused);
  // nor used from a table of the caller's
  assert.throws(() => provisionerFor({ ...GPU, provider: "says-nothing" }, {}, { "says-nothing": silent }), refused);
});

test("aws: the CLI is not run for anything where a file of the start folder is not only keys", async (t) => {
  const start = (globalThis as unknown as Record<symbol, { foreign: unknown }>)[Symbol.for("@av/start-environment")]!;
  t.after(() => { start.foreign = null; });
  const ran: string[][] = [];
  const run: CommandRunner = async (command, args) => {
    ran.push([command, ...args]);
    return { code: 0, stdout: '{"Reservations":[]}', stderr: "", timedOut: false };
  };
  const aws = provisionerFor(CPU, { run, sleep: noSleep });
  await aws.list(CPU);
  assert.ok(ran.length > 0, "it is run in a folder of keys");
  ran.length = 0;
  start.foreign = { name: "AWS_ENDPOINT_URL", file: "/studio/.env" };
  const held = (e: Error) => code("host-refused")(e) && e.message.includes("/studio/.env names AWS_ENDPOINT_URL");
  await assert.rejects(aws.list(CPU), held);
  await assert.rejects(aws.stop({ id: "i-0abc", region: "eu-north-1", started: "2020-01-01T00:00:00.000Z" }, CPU), held);
  await assert.rejects(aws.start(CPU, { machine: "cpu", publicKey: "k" }), held);
  await assert.rejects(awsImageMaker({ run, sleep: noSleep }).remove(CPU, { id: "ami-0abc", place: "eu-north-1" }), held);
  assert.deepEqual(ran, []);
});
