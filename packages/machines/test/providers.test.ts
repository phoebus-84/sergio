import assert from "node:assert/strict";
import { test } from "node:test";
import { awsProvisioner, MachineError, runpodProvisioner, type AwsProvision, type Created, type RunPodProvision } from "../src/index.js";
import { fakeAws, fakeRunPod, noSleep, RUNPOD_KEY } from "./cloud-fakes.js";

const GPU: RunPodProvision = {
  provider: "runpod", gpuTypes: ["GPU-A", "GPU-B", "GPU-C"], image: "runpod/pytorch:1.0.2", diskGb: 40, minVcpu: 12, maxPerHour: 1.2,
  env: { HF_HUB_ENABLE_HF_TRANSFER: "1" }, graphics: true,
};
const env = { Runpod_Api_Key: RUNPOD_KEY };

const code = (expected: string) => (e: unknown) => e instanceof MachineError && e.code === expected;

test("runpod: out of stock goes to the next GPU type; the pod gets the key, a name, and its direct SSH address", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-B", { cost: 0.57, dc: "EU-RO-1" });
  const logs: string[] = [];
  const created: Created[] = [];
  const started = await runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep, log: (l) => logs.push(l) })
    .start(GPU, { machine: "cloud-gpu", publicKey: "ssh-ed25519 AAAA test", onCreated: (c) => void created.push(c) });
  assert.deepEqual(started.address, { host: "203.0.113.9", port: 40022, user: "root" });
  assert.deepEqual([started.type, started.pricePerHour, started.region], ["GPU-B", 0.57, "EU-RO-1"]);
  assert.deepEqual(started.skipped.map((s) => s.what), ["GPU-A"]);
  assert.match(started.skipped[0]!.reason, /no stock \(500: There are no instances/);
  assert.equal(created.length, 1, "the lease hook is told before the address is known");
  const posts = rp.requests.filter((r) => r.method === "POST");
  assert.deepEqual(posts.map((r) => (r.body as { gpu: { id: string } }).gpu.id), ["GPU-A", "GPU-B"]);
  const body = posts[1]!.body as Record<string, any>;
  assert.equal(body.name, "av-cloud-gpu");
  assert.deepEqual(body.env, { HF_HUB_ENABLE_HF_TRANSFER: "1", NVIDIA_DRIVER_CAPABILITIES: "all", PUBLIC_KEY: "ssh-ed25519 AAAA test" });
  assert.deepEqual([body.disk, body.gpu.minVcpuCountPerGpu, body.startSsh, body.cloud], [40, 12, true, "SECURE"]);
  // the key travels only in the header
  assert.ok(rp.requests.every((r) => r.auth === `Bearer ${RUNPOD_KEY}` && !JSON.stringify(r.body ?? {}).includes(RUNPOD_KEY)));
  assert.ok(!logs.join("\n").includes(RUNPOD_KEY));
});

test("runpod: a pod over maxPerHour or outside the allowed regions is deleted at once and the next type tried", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 2.5, dc: "EU-RO-1" });
  rp.stock.set("GPU-B", { cost: 0.6, dc: "XX-1" });
  rp.stock.set("GPU-C", { cost: 0.9, dc: "EU-SE-1" });
  const started = await runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start({ ...GPU, excludeRegions: ["XX-1"] }, { machine: "g", publicKey: "k" });
  assert.equal(started.type, "GPU-C");
  assert.deepEqual(started.skipped.map((s) => s.reason), ["costs 2.5 $/h, over maxPerHour 1.2", "landed in XX-1, outside the allowed regions"]);
  assert.deepEqual([...rp.pods.values()].map((p) => p.deleted), [true, true, false]);
});

test("runpod: every type over the price is over-price; none in stock is no-capacity; no key is no-credentials", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 3, dc: "EU-RO-1" });
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start({ ...GPU, gpuTypes: ["GPU-A"] }, { machine: "g", publicKey: "k" }), code("over-price"));
  assert.ok([...rp.pods.values()].every((p) => p.deleted));
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start({ ...GPU, gpuTypes: ["GPU-Z"] }, { machine: "g", publicKey: "k" }), code("no-capacity"));
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env: {}, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k" }), (e: Error) => code("no-credentials")(e) && !e.message.includes(RUNPOD_KEY));
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env: { RUNPOD_API_KEY: "wrong" }, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k" }), code("no-credentials"));
});

test("runpod: a pod that never gets an address is deleted before the error", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  rp.addressAfter = Infinity;
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k" }), /no direct SSH address/);
  assert.equal([...rp.pods.values()][0]!.deleted, true);
});

test("runpod: stop deletes and waits until the pod is gone; one that still answers is stop-unverified; list finds ours", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const p = runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep });
  const a = await p.start(GPU, { machine: "gpu-one", publicKey: "k" });
  const b = await p.start(GPU, { machine: "gpu-two", publicKey: "k" });
  assert.deepEqual((await p.list(GPU)).map((i) => [i.id, i.machine]), [[a.id, "gpu-one"], [b.id, "gpu-two"]]);
  await p.stop(a, GPU);
  assert.deepEqual((await p.list(GPU)).map((i) => i.id), [b.id]);
  rp.undying.add(b.id);
  await assert.rejects(p.stop(b, GPU), code("stop-unverified"));
});

const CPU: AwsProvision = {
  provider: "aws", types: ["c8a.24xlarge", "c7a.24xlarge"], market: "spot", zones: "auto", image: "ami-0123456789abcdef0", diskGb: 40,
  region: "eu-north-1", user: "ubuntu", keyName: "studio", securityGroups: ["sg-0abc"], maxPerHour: 1,
};

test("aws: zones from the cheapest spot price up; no capacity goes to the next zone; tagged, disk deleted with it", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.9, "eu-north-1b": 0.77, "eu-north-1c": 0.8 });
  ec2.full.add("c8a.24xlarge@eu-north-1b");
  const started = await awsProvisioner({ run: ec2.run }).start(CPU, { machine: "cloud-cpu" });
  assert.deepEqual([started.type, started.pricePerHour, started.region], ["c8a.24xlarge", 0.8, "eu-north-1"]);
  assert.deepEqual(started.address, { host: "198.51.100.7", port: 22, user: "ubuntu" });
  assert.deepEqual(started.skipped, [{ what: "c8a.24xlarge in eu-north-1b", reason: "InsufficientInstanceCapacity" }]);
  const launches = ec2.calls.filter((c) => c[2] === "run-instances");
  assert.deepEqual(launches.map((c) => c[c.indexOf("--placement") + 1]), ["AvailabilityZone=eu-north-1b", "AvailabilityZone=eu-north-1c"]);
  const last = launches[1]!;
  const at = (name: string) => last[last.indexOf(name) + 1]!;
  assert.deepEqual(JSON.parse(at("--instance-market-options")), { MarketType: "spot", SpotOptions: { MaxPrice: "1", SpotInstanceType: "one-time" } });
  assert.deepEqual(JSON.parse(at("--block-device-mappings")), [{ DeviceName: "/dev/sda1", Ebs: { VolumeSize: 40, VolumeType: "gp3", DeleteOnTermination: true } }]);
  const tags = JSON.parse(at("--tag-specifications")) as { ResourceType: string; Tags: { Key: string; Value: string }[] }[];
  assert.deepEqual(tags.map((t) => t.ResourceType), ["instance", "volume"]);
  assert.deepEqual(tags[0]!.Tags, [{ Key: "Name", Value: "av-cloud-cpu" }, { Key: "av-machine", Value: "cloud-cpu" }]);
  assert.deepEqual([at("--key-name"), at("--security-group-ids"), at("--region")], ["studio", "sg-0abc", "eu-north-1"]);
});

test("aws: zones over maxPerHour are not tried; a type with none left goes to the next type; all over is over-price", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 1.4, "eu-north-1b": 1.2 });
  ec2.spot.set("c7a.24xlarge", { "eu-north-1a": 0.95 });
  const started = await awsProvisioner({ run: ec2.run }).start(CPU, { machine: "cloud-cpu" });
  assert.equal(started.type, "c7a.24xlarge");
  assert.equal(ec2.calls.filter((c) => c[2] === "run-instances").length, 1);
  ec2.spot.set("c7a.24xlarge", { "eu-north-1a": 1.5 });
  await assert.rejects(awsProvisioner({ run: ec2.run }).start(CPU, { machine: "cloud-cpu" }), code("over-price"));
});

test("aws: zones in the declared order; every zone full is no-capacity; the CLI without credentials is no-credentials", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5, "eu-north-1b": 0.7 });
  ec2.full.add("c8a.24xlarge@eu-north-1b").add("c8a.24xlarge@eu-north-1a");
  const spec: AwsProvision = { ...CPU, types: undefined as never, type: "c8a.24xlarge", zones: ["eu-north-1b", "eu-north-1a"] };
  delete (spec as Partial<AwsProvision>).types;
  await assert.rejects(awsProvisioner({ run: ec2.run }).start(spec, { machine: "c" }), (e: Error) => code("no-capacity")(e) && /eu-north-1b: InsufficientInstanceCapacity; c8a.24xlarge in eu-north-1a/.test(e.message));
  ec2.noCredentials = true;
  await assert.rejects(awsProvisioner({ run: ec2.run }).start(spec, { machine: "c" }), code("no-credentials"));
});

test("aws: on-demand uses the declared price and lets AWS pick the zone; stop terminates and waits; list finds ours", async () => {
  const ec2 = fakeAws();
  const spec: AwsProvision = { provider: "aws", type: "g6.xlarge", market: "on-demand", pricePerHour: 0.8, image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", maxPerHour: 1, profile: "studio" };
  const p = awsProvisioner({ run: ec2.run });
  const started = await p.start(spec, { machine: "gpu-od" });
  assert.equal(started.pricePerHour, 0.8);
  const launch = ec2.calls.find((c) => c[2] === "run-instances")!;
  assert.ok(!launch.includes("--placement") && !launch.includes("--instance-market-options") && !launch.includes("--block-device-mappings"));
  assert.deepEqual(launch.slice(-2), ["--profile", "studio"]);
  assert.deepEqual((await p.list(spec)).map((i) => [i.id, i.machine, i.state]), [[started.id, "gpu-od", "running"]]);
  await p.stop(started, spec);
  assert.equal(ec2.instances.get(started.id)!.state, "terminated");
  assert.ok(ec2.calls.some((c) => c[2] === "wait" && c[3] === "instance-terminated"));
  assert.deepEqual(await p.list(spec), []);
  // an id AWS no longer knows is gone, not an error
  await p.stop({ id: "i-0999", region: "eu-north-1" }, spec);
});
