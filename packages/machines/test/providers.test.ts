import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { aws, awsProvisioner, BUILT_IN_PROVIDERS, checkProvision, MachineError, runCommand, runpodProvisioner, type AwsProvision, type Created, type RunPodProvision } from "../src/index.js";
import { fakeAws, fakeRunPod, noSleep, RUNPOD_BASE, RUNPOD_KEY } from "./cloud-fakes.js";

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
  assert.match(body.env.AV_CREATE, /^[0-9a-f-]{36}$/, "a mark of this create, to find its pod should the answer be lost");
  assert.deepEqual(body.env, { HF_HUB_ENABLE_HF_TRANSFER: "1", NVIDIA_DRIVER_CAPABILITIES: "all", PUBLIC_KEY: "ssh-ed25519 AAAA test", AV_CREATE: body.env.AV_CREATE });
  assert.deepEqual([body.disk, body.gpu.minVcpuCountPerGpu, body.startSsh, body.cloud], [40, 12, true, "SECURE"]);
  // the key travels only in the header
  assert.ok(rp.requests.every((r) => r.auth === `Bearer ${RUNPOD_KEY}` && !JSON.stringify(r.body ?? {}).includes(RUNPOD_KEY)));
  assert.ok(!logs.join("\n").includes(RUNPOD_KEY));
});

test("runpod: a pod billed over maxPerHour or outside the allowed regions is deleted at once and the next type tried", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 2.5, dc: "EU-RO-1" });
  // listed under the cap, billed over it: only the pod's own cost tells
  rp.listPrice.set("GPU-A", 1);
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

test("aws: an image \"auto\" or absent is this installation's for the region, else baseImage, else the latest Ubuntu for the type's architecture", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  ec2.spot.set("c7g.16xlarge", { "eu-north-1a": 0.5 });
  const base: AwsProvision = { ...CPU, image: "auto" };
  const amiOf = () => {
    const c = ec2.calls.filter((x) => x[2] === "run-instances").pop()!;
    return c[c.indexOf("--image-id") + 1];
  };
  const p = awsProvisioner({ run: ec2.run });
  const recorded = await p.start(base, { machine: "c", imageFor: (place) => (place === "eu-north-1" ? { id: "ami-0prepared00", fingerprint: "sha256:x" } : undefined) });
  assert.deepEqual(recorded.image, { id: "ami-0prepared00", source: "recorded", fingerprint: "sha256:x" });
  assert.equal(amiOf(), "ami-0prepared00");
  const declaredBase = await p.start({ ...base, baseImage: "ami-0base000000" }, { machine: "c", imageFor: () => undefined });
  assert.deepEqual(declaredBase.image, { id: "ami-0base000000", source: "base" });
  const { image: _image, ...noImage } = base;
  const ubuntu = await p.start(noImage as AwsProvision, { machine: "c" });
  assert.deepEqual(ubuntu.image, { id: "ami-0amd64new000000", source: "base" });
  const graviton = await p.start({ ...(noImage as AwsProvision), types: ["c7g.16xlarge"] }, { machine: "c" });
  assert.equal(graviton.image.id, "ami-0arm64new000000");
  const declared = await p.start(CPU, { machine: "c", imageFor: () => ({ id: "ami-0ignored000" }) });
  assert.deepEqual(declared.image, { id: "ami-0123456789abcdef0", source: "declared" });
});

test("runpod: an image \"auto\" or absent is this installation's, else baseImage", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const p = runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep });
  const { image: _image, ...noImage } = GPU;
  const spec = { ...noImage, baseImage: "runpod/pytorch:base" } as RunPodProvision;
  const mine = await p.start({ ...spec, image: "auto" }, { machine: "g", publicKey: "k", imageFor: (place) => (place === "runpod" ? { id: "registry.example/studio-gpu:3" } : undefined) });
  assert.deepEqual(mine.image, { id: "registry.example/studio-gpu:3", source: "recorded" });
  const base = await p.start(spec, { machine: "g", publicKey: "k" });
  assert.deepEqual(base.image, { id: "runpod/pytorch:base", source: "base" });
  const images = rp.requests.filter((r) => r.method === "POST").map((r) => (r.body as { image: string }).image);
  assert.deepEqual(images, ["registry.example/studio-gpu:3", "runpod/pytorch:base"]);
});

test("aws: on-demand uses the declared price and lets AWS pick the zone; stop terminates and waits; list finds ours", async () => {
  const ec2 = fakeAws();
  const spec: AwsProvision = { provider: "aws", type: "g6.xlarge", market: "on-demand", pricePerHour: 0.8, image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", keyName: "studio", securityGroups: ["sg-0abc"], maxPerHour: 1, profile: "studio" };
  ec2.profiles.set("studio", ec2.account);
  const p = awsProvisioner({ run: ec2.run, sleep: noSleep });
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
  // an id AWS no longer knows, started long ago, is gone at the first answer to each, not an error: EC2's "not found" to a terminate is not enough
  const before = ec2.calls.length;
  await p.stop({ id: "i-0999", region: "eu-north-1", started: "2026-01-01T00:00:00Z", account: ec2.account, credential: "studio" }, spec);
  assert.deepEqual(ec2.calls.slice(before).map((c) => c[2]), ["terminate-instances", "get-caller-identity", "describe-instances"]);
});

test("runpod: a lease that cannot be written still deletes the pod", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const start = runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start(GPU, {
    machine: "g", publicKey: "k", onCreated: () => {
      throw new Error("EACCES: the leases folder is not writable");
    },
  });
  await assert.rejects(start, /EACCES/);
  assert.deepEqual([...rp.pods.values()].map((p) => p.deleted), [true]);
});

test("runpod: a refused pod that cannot be deleted is never lost: a lease is written and the error is lease-left", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 5, dc: "EU-RO-1" });
  rp.listPrice.set("GPU-A", 0.5);
  rp.undeletable.add("pod1");
  const created: Created[] = [];
  await assert.rejects(
    runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k", onCreated: (c) => void created.push(c) }),
    (e: Error) => code("lease-left")(e) && /pod1 \(GPU-A\) was refused \(costs 5/.test(e.message) && /a lease was written/.test(e.message),
  );
  assert.deepEqual(created.map((c) => [c.id, c.endpoint]), [["pod1", RUNPOD_BASE]]);
  // without a lease hook, the error still names the pod
  rp.undeletable.add("pod2");
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k" }), (e: Error) => code("lease-left")(e) && /pod2/.test(e.message));
});

test("runpod: the create request is never aborted; an abort during it records the pod, then deletes it", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const controller = new AbortController();
  rp.onCreate = () => controller.abort(new Error("Ctrl-C"));
  const created: Created[] = [];
  await assert.rejects(
    runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k", signal: controller.signal, onCreated: (c) => void created.push(c) }),
    /Ctrl-C/,
  );
  assert.equal(rp.requests.find((r) => r.method === "POST")!.signalObject?.aborted, false, "the caller's abort never reached the POST");
  assert.deepEqual(created.map((c) => c.id), ["pod1"]);
  assert.equal(rp.pods.get("pod1")!.deleted, true);
});

test("runpod: a pod is stopped through the API it was created at; a 404 counts as gone only when the list agrees", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const p = runpodProvisioner({ fetch: rp.fetch, env: { ...env, RUNPOD_API_BASE_URL: "https://elsewhere.example/v2" }, sleep: noSleep });
  const a = await p.start({ ...GPU, api: RUNPOD_BASE }, { machine: "g", publicKey: "k" });
  assert.equal(a.endpoint, RUNPOD_BASE);
  const moved: RunPodProvision = { ...GPU, api: "https://elsewhere.example/v2" };
  // the file's api was edited since: a stop without the recorded endpoint does not take a 404 from elsewhere for gone
  await assert.rejects(p.stop({ id: a.id }, moved), (e: Error) => code("stop-unverified")(e) && /list of pods could not be read/.test(e.message));
  assert.equal(rp.pods.get(a.id)!.deleted, false);
  await p.stop({ id: a.id, endpoint: a.endpoint! }, moved);
  assert.equal(rp.pods.get(a.id)!.deleted, true);
  // a pod already gone: 404, and the list does not show it
  await p.stop(a, GPU);
  await p.stop({ id: "pod-never", endpoint: RUNPOD_BASE, account: a.account! }, GPU);
});

test("runpod: the key is only sent over https; an http api is refused by the file and at the call", async () => {
  const block = { provider: "runpod", gpuTypes: ["X"], image: "x", diskGb: 20, maxPerHour: 1 };
  assert.match(checkProvision({ ...block, api: "http://api.runpod.io/v2" }, "m", BUILT_IN_PROVIDERS).join(), /api: is not an https URL/);
  assert.deepEqual(checkProvision({ ...block, api: "https://api.runpod.io/v2" }, "m", BUILT_IN_PROVIDERS), []);
  const rp = fakeRunPod();
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).stop({ id: "pod1", endpoint: "http://api.runpod.io/v2" }, GPU), /must be an https URL/);
  assert.equal(rp.requests.length, 0, "nothing was sent");
});

test("runpod: the key goes to the API the operator named in the environment, and a redirect of it is refused with its host", async () => {
  const api = "https://elsewhere.example/v2";
  assert.deepEqual(checkProvision({ provider: "runpod", gpuTypes: ["X"], image: "x", diskGb: 20, maxPerHour: 1, api }, "m", BUILT_IN_PROVIDERS), []);
  const asked: { url: string; redirect: string | undefined }[] = [];
  const at = (status: number, location?: string) => runpodProvisioner({
    fetch: async (url, init) => { asked.push({ url, redirect: init.redirect }); return { status, headers: new Headers(location ? { location } : {}), text: async () => (status === 200 ? '{"pods":[],"pagination":{"nextCursor":null,"hasNextPage":false}}' : "") }; },
    env: { ...env, RUNPOD_API_BASE_URL: api }, sleep: noSleep,
  });
  // Stopped at the host its lease recorded, whatever the file says now.
  await at(204).stop({ id: "pod1", endpoint: api }, GPU).catch(() => undefined);
  assert.ok(asked.length > 0 && asked.every(({ url, redirect }) => url.startsWith(`${api}/`) && redirect === "manual"));
  for (const [location, to] of [["https://third.example/v2/pods/pod1?x=1", "third.example"], ["/v3/pods/pod1", "elsewhere.example"], [undefined, "an address it did not say"]] as const) {
    asked.length = 0;
    await assert.rejects(at(307, location).stop({ id: "pod1", endpoint: api }, GPU), (e: Error) => code("provider-failed")(e) && e.message.includes(`elsewhere.example sent DELETE /pods/pod1 on to ${to} (307)`) && /key/.test(e.message));
    await assert.rejects(at(302, location).start({ ...GPU, api }, { machine: "g", publicKey: "k" }), /elsewhere\.example sent POST \/pods on to/);
    assert.ok(asked.every(({ url }) => url.startsWith(`${api}/`)));
  }
});

test("aws: NotFound right after a launch is EC2 catching up, not gone: asked again until the grace is over", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  let slept = 0;
  const p = awsProvisioner({ run: ec2.run, sleep: async () => void slept++ });
  const started = await p.start(CPU, { machine: "c" });
  ec2.unseen.set(started.id, 3);
  await p.stop({ id: started.id, region: "eu-north-1" }, CPU);
  assert.equal(ec2.instances.get(started.id)!.state, "terminated", "terminated once EC2 knew it");
  assert.equal(slept, 3);
  // started a moment ago (the lease says so): the same
  const second = await p.start(CPU, { machine: "c" });
  ec2.unseen.set(second.id, 2);
  await p.stop({ id: second.id, region: "eu-north-1", started: new Date().toISOString() }, CPU);
  assert.equal(ec2.instances.get(second.id)!.state, "terminated");
  // never seen for the whole grace: gone
  slept = 0;
  await p.stop({ id: "i-0lost", region: "eu-north-1", account: ec2.account }, CPU);
  assert.equal(ec2.calls.filter((c) => c[2] === "terminate-instances" && c[4] === "i-0lost").length, 12, "asked for two minutes, every 10 s");
  assert.equal(slept, 11);
});

test("aws: run-instances is never aborted; an abort during it records the instance, then terminates it", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  const controller = new AbortController();
  ec2.onLaunch = () => controller.abort(new Error("Ctrl-C"));
  const created: Created[] = [];
  await assert.rejects(awsProvisioner({ run: ec2.run, sleep: noSleep }).start(CPU, { machine: "c", signal: controller.signal, onCreated: (c) => void created.push(c) }), /Ctrl-C/);
  assert.ok(!ec2.signalled.includes("run-instances"));
  assert.deepEqual(created.map((c) => c.id), ["i-01"]);
  assert.equal(ec2.instances.get("i-01")!.state, "terminated");
});

test("aws: SSH must be able to get in: a key and a security group letting tcp 22 in, checked before anything is launched", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  const { keyName: _key, ...keyless } = CPU;
  await assert.rejects(awsProvisioner({ run: ec2.run }).start(keyless as AwsProvision, { machine: "c" }), /needs keyName or the SSH public key/);
  ec2.sshOpen = false;
  await assert.rejects(awsProvisioner({ run: ec2.run }).start(CPU, { machine: "c" }), /none of the security groups sg-0abc lets SSH \(tcp 22\) in/);
  assert.equal(ec2.calls.filter((c) => c[2] === "run-instances").length, 0, "nothing was launched");
  const { securityGroups: _sg, ...open } = CPU;
  assert.match(checkProvision(open, "m", BUILT_IN_PROVIDERS).join(), /m.securityGroups: required/);
});

test("aws: the caller's key and a shutdown timer go in through cloud-init; a shutdown from inside terminates", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  const { keyName: _key, ...keyless } = CPU;
  await awsProvisioner({ run: ec2.run }).start(keyless as AwsProvision, { machine: "c", publicKey: "ssh-ed25519 AAAA op@desk", maxSeconds: 3600 });
  const launch = ec2.calls.find((c) => c[2] === "run-instances")!;
  const at = (name: string) => launch[launch.indexOf(name) + 1]!;
  assert.equal(at("--instance-initiated-shutdown-behavior"), "terminate");
  assert.ok(!launch.includes("--key-name"));
  assert.equal(at("--user-data"), [
    "#cloud-config",
    "ssh_authorized_keys:", '  - "ssh-ed25519 AAAA op@desk"',
    "users:", "  - default", '  - name: "ubuntu"', '    ssh_authorized_keys: ["ssh-ed25519 AAAA op@desk"]', '    sudo: "ALL=(ALL) NOPASSWD:ALL"', "    shell: /bin/bash",
    "runcmd:", '  - [shutdown, -h, "+75"]', "",
  ].join("\n"));
  // with a key pair and no limit given, the timer is the default limit's (6 h and the margin): every machine has one
  await awsProvisioner({ run: ec2.run }).start(CPU, { machine: "c" });
  const plain = ec2.calls.filter((c) => c[2] === "run-instances").pop()!;
  assert.equal(plain[plain.indexOf("--user-data") + 1], '#cloud-config\nruncmd:\n  - [shutdown, -h, "+375"]\n');
  assert.ok(plain.includes("--instance-initiated-shutdown-behavior"));
});

test("aws: on-demand prices are per type: each type is held to maxPerHour at its own price, and recorded at it", async () => {
  const ec2 = fakeAws();
  const spec: AwsProvision = {
    provider: "aws", types: ["c8a.12xlarge", "c8a.24xlarge", "c7a.24xlarge"], market: "on-demand", pricePerHour: { "c8a.12xlarge": 0.9, "c8a.24xlarge": 1.8, "c7a.24xlarge": 1.1 },
    image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", keyName: "studio", securityGroups: ["sg-0abc"], maxPerHour: 1.2,
  };
  ec2.full.add("c8a.12xlarge@eu-north-1a");
  const p = awsProvisioner({ run: ec2.run, sleep: noSleep });
  const started = await p.start(spec, { machine: "c" });
  assert.deepEqual([started.type, started.pricePerHour], ["c7a.24xlarge", 1.1]);
  assert.deepEqual(started.skipped.map((s) => s.reason), ["InsufficientInstanceCapacity", "costs 1.8 $/h, over maxPerHour 1.2"]);
  assert.deepEqual(ec2.calls.filter((c) => c[2] === "run-instances").map((c) => c[c.indexOf("--instance-type") + 1]), ["c8a.12xlarge", "c7a.24xlarge"]);
  assert.deepEqual((await p.prices!(spec)).map((q) => [q.type, q.pricePerHour]), [["c8a.12xlarge", 0.9], ["c7a.24xlarge", 1.1], ["c8a.24xlarge", 1.8]]);
  const check = (block: Record<string, unknown>) => checkProvision({ ...spec, ...block }, "m", { aws }).join("; ");
  assert.equal(check({ maxPerHour: 2 }), "");
  assert.match(check({ pricePerHour: 0.9 }), /m.pricePerHour: one price per type/);
  assert.match(check({ pricePerHour: { "c8a.12xlarge": 0.9, "c8a.24xlarge": 1.1 } }), /m.pricePerHour: no price for c7a.24xlarge/);
  assert.match(check({ maxPerHour: 2, pricePerHour: { "c8a.12xlarge": 0.9, "c8a.24xlarge": 1.1, "c7a.24xlarge": 1, "m7i.large": 0.1 } }), /m.pricePerHour: m7i.large is not one of the types/);
  assert.match(check({ pricePerHour: { "c8a.12xlarge": "cheap" } }), /m.pricePerHour: has c8a.12xlarge: cheap, which is not a positive number/);
  const { types: _types, ...single } = spec;
  assert.deepEqual(checkProvision({ ...single, type: "c8a.12xlarge", pricePerHour: 0.9 }, "m", { aws }), [], "one type may keep one number");
});

test("runpod: v2 says a pod's state in status: a TERMINATED pod is gone for stop and never listed", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const p = runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep });
  const a = await p.start(GPU, { machine: "gpu-one", publicKey: "k" });
  rp.terminatedVisible.add(a.id);
  await p.stop(a, GPU);
  assert.equal(rp.requests.filter((r) => r.method === "GET" && r.path === `/pods/${a.id}`).length, 3, "the first poll after the delete saw it TERMINATED");
  assert.deepEqual(await p.list(GPU), []);
});

test("runpod: the list of pods is read to its last page, for stop and for list", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  rp.pageSize = 1;
  const p = runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep });
  const a = await p.start(GPU, { machine: "gpu-one", publicKey: "k" });
  const b = await p.start(GPU, { machine: "gpu-two", publicKey: "k" });
  assert.deepEqual((await p.list(GPU)).map((i) => i.id), [a.id, b.id]);
  // a 404 to the delete is believed only when no page of the list shows the pod
  rp.notFoundOnDelete.add(b.id);
  await assert.rejects(p.stop(b, GPU), (e: Error) => code("stop-unverified")(e) && /still lists it/.test(e.message));
  assert.equal(rp.pods.get(b.id)!.deleted, false);
});

test("runpod: a type whose catalog price is over maxPerHour is skipped before anything is created", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 2.5, dc: "EU-RO-1" });
  rp.stock.set("GPU-B", { cost: 0.6, dc: "EU-RO-1" });
  const p = runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep });
  const started = await p.start(GPU, { machine: "g", publicKey: "k" });
  assert.equal(started.type, "GPU-B");
  assert.deepEqual(started.skipped, [{ what: "GPU-A", reason: "lists at 2.5 $/h, over maxPerHour 1.2" }]);
  assert.deepEqual(rp.requests.filter((r) => r.method === "POST").map((r) => (r.body as { gpu: { id: string } }).gpu.id), ["GPU-B"], "GPU-A was never created");
  // the price is per GPU, times the count, in the block's cloud
  rp.listPrice.set("GPU-B", { secure: 0.7, community: 0.4 });
  const two = await p.start({ ...GPU, gpuTypes: ["GPU-B"], gpuCount: 2, cloud: "COMMUNITY", maxPerHour: 1 }, { machine: "g", publicKey: "k" });
  assert.equal(two.type, "GPU-B");
  await assert.rejects(p.start({ ...GPU, gpuTypes: ["GPU-B"], gpuCount: 2, maxPerHour: 1 }, { machine: "g", publicKey: "k" }),
    (e: Error) => code("over-price")(e) && /GPU-B: lists at 1.4 \$\/h/.test(e.message));
  assert.equal(rp.requests.filter((r) => r.method === "POST").length, 2, "nothing created for a type over the cap");
  // no catalog: the pod's own price is still checked once it exists
  rp.catalogDown = true;
  rp.listPrice.clear();
  await assert.rejects(p.start({ ...GPU, gpuTypes: ["GPU-A"] }, { machine: "g", publicKey: "k" }), code("over-price"));
  assert.ok([...rp.pods.values()].every((pod) => pod.type !== "GPU-A" || pod.deleted));
});

test("runpod: a refused pod deleted on a second try lets the next type be tried", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 5, dc: "EU-RO-1" });
  rp.listPrice.set("GPU-A", 0.5);
  rp.stock.set("GPU-B", { cost: 0.6, dc: "EU-RO-1" });
  let deletes = 0;
  const flaky: typeof rp.fetch = async (url, init) => (init.method === "DELETE" && deletes++ === 0 ? { status: 500, text: async () => "" } : rp.fetch(url, init));
  const created: Created[] = [];
  const started = await runpodProvisioner({ fetch: flaky, env, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k", onCreated: (c) => void created.push(c) });
  assert.equal(started.type, "GPU-B");
  assert.deepEqual(started.skipped.map((s) => s.what), ["GPU-A"]);
  assert.equal(rp.pods.get("pod1")!.deleted, true);
  assert.deepEqual(created.map((c) => c.id), ["pod2"], "no lease for the refused pod: it is gone");
});

test("a failed clean-up keeps the start's own error, with what became of the machine", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  rp.addressAfter = Infinity;
  rp.undeletable.add("pod1");
  await assert.rejects(runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep }).start(GPU, { machine: "g", publicKey: "k", onCreated: () => undefined }),
    (e: Error) => code("lease-left")(e) && /had no direct SSH address/.test(e.message) && /pod1 could not be deleted \(RunPod did not delete pod pod1 \(500/.test(e.message)
      && /its lease names it/.test(e.message) && (e.cause as Error)?.message.includes("no direct SSH address"));
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  const run: typeof ec2.run = (program, args, options) =>
    args[1] === "describe-instances" && !args.includes("--filters") ? Promise.resolve({ code: 254, stdout: "", stderr: "An error occurred (RequestLimitExceeded)" })
      : args[1] === "terminate-instances" ? Promise.resolve({ code: 254, stdout: "", stderr: "An error occurred (RequestLimitExceeded) when calling TerminateInstances" })
        : ec2.run(program, args, options);
  await assert.rejects(awsProvisioner({ run, sleep: noSleep }).start(CPU, { machine: "c" }),
    (e: Error) => code("lease-left")(e) && /describe-instances failed/.test(e.message) && /AWS instance i-01 in eu-north-1 could not be deleted/.test(e.message) && /no lease names it/.test(e.message));
});

test("runpod: the pod's own command ends it a margin after its time limit, so a pod nobody deletes stops billing its GPU", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  const p = runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep });
  await p.start(GPU, { machine: "g", publicKey: "k", maxSeconds: 3600 });
  await p.start({ ...GPU, start: "/opt/app/run.sh --serve" }, { machine: "g", publicKey: "k" });
  const [first, second] = rp.requests.filter((r) => r.method === "POST").map((r) => r.body as { entrypoint: string[]; cmd: string[] });
  assert.deepEqual(first!.entrypoint, ["/bin/sh", "-c"]);
  assert.equal(first!.cmd.length, 1);
  // the image's start script runs beside a timer; when the timer ends, so does the pod's main process
  assert.match(first!.cmd[0]!, /^trap 'exit 0' TERM INT\n\/start\.sh &\nsleep 4500 & wait \$!\n/);
  assert.match(second!.cmd[0]!, /\n\/opt\/app\/run\.sh --serve &\nsleep 22500 & wait/, "the block's start command, and the default limit");
  assert.deepEqual(checkProvision({ provider: "runpod", gpuTypes: ["X"], image: "x", diskGb: 20, maxPerHour: 1, start: "/start.sh" }, "m", BUILT_IN_PROVIDERS), []);
});

test("aws: the key is let in for the block's user too, not only the image's default one", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  const { keyName: _key, ...keyless } = CPU;
  await awsProvisioner({ run: ec2.run }).start({ ...(keyless as AwsProvision), user: "admin" }, { machine: "c", publicKey: "ssh-ed25519 AAAA op@desk" });
  const launch = ec2.calls.find((c) => c[2] === "run-instances")!;
  const data = launch[launch.indexOf("--user-data") + 1]!;
  assert.match(data, /\nusers:\n  - default\n  - name: "admin"\n    ssh_authorized_keys: \["ssh-ed25519 AAAA op@desk"\]\n/);
});

test("runpod: a create that does not answer in time is found by the mark it carries, recorded, and goes on", async () => {
  const rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  rp.hangCreates = 1;
  const created: Created[] = [];
  const started = Date.now();
  const pod = await runpodProvisioner({ fetch: rp.fetch, env, sleep: noSleep, requestTimeoutMs: 50 }).start(GPU, { machine: "g", publicKey: "k", onCreated: (c) => void created.push(c) });
  assert.ok(Date.now() - started < 2000);
  assert.equal(pod.id, "pod1");
  assert.deepEqual(created.map((c) => c.id), ["pod1"]);
  assert.equal(rp.requests.filter((r) => r.method === "POST").length, 1, "never created twice");
  // nothing found: the error says where to look, and nothing else is created
  const lost = fakeRunPod();
  lost.stock.set("GPU-A", { cost: 0.5, dc: "EU-RO-1" });
  lost.hangCreates = 1;
  const forget: typeof lost.fetch = (url, init) => {
    const answer = lost.fetch(url, init);
    if (init.method === "POST") lost.pods.clear(); // the create never took
    return answer;
  };
  await assert.rejects(runpodProvisioner({ fetch: forget, env, sleep: noSleep, requestTimeoutMs: 50 }).start(GPU, { machine: "g", publicKey: "k" }),
    (e: Error) => code("provider-failed")(e) && /did not answer the create .* in 0.05 s/.test(e.message) && /av-g/.test(e.message));
  assert.equal(lost.requests.filter((r) => r.method === "POST").length, 1);
});

test("runpod: an answer that says a pod was made refuses nothing, whatever else it says: with no pod named, one is looked for, and nothing else is created", async () => {
  for (const status of [200, 201, 202]) {
    const rp = fakeRunPod();
    rp.stock.set("GPU-B", { cost: 0.5, dc: "EU-RO-1" });
    const odd: typeof rp.fetch = async (url, init) => {
      if (init.method !== "POST") return rp.fetch(url, init);
      await rp.fetch(url, init);
      return { status, text: async () => JSON.stringify({ id: null, detail: "There are no instances currently available" }) };
    };
    await assert.rejects(runpodProvisioner({ fetch: odd, env, sleep: noSleep }).start({ ...GPU, gpuTypes: ["GPU-A", "GPU-B"] }, { machine: "g", publicKey: "k" }),
      (e: Error) => code("provider-failed")(e) && (e as { madeNothing?: boolean }).madeNothing === false, String(status));
    assert.equal(rp.requests.filter((r) => r.method === "POST").length, 1, String(status));
  }
});

test("runpod: every request has a timeout of its own", async () => {
  const rp = fakeRunPod();
  const hang: typeof rp.fetch = (_url, init) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  await assert.rejects(runpodProvisioner({ fetch: hang, env, sleep: noSleep, requestTimeoutMs: 30 }).stop({ id: "pod1", endpoint: RUNPOD_BASE }, GPU),
    (e: Error) => code("provider-failed")(e) && /RunPod did not answer DELETE \/pods\/pod1 in 0.03 s/.test(e.message));
});

test("aws: run-instances carries a client token and a timeout; one that times out is asked again with the same token, never launching twice", async () => {
  const ec2 = fakeAws();
  ec2.spot.set("c8a.24xlarge", { "eu-north-1a": 0.5 });
  ec2.launchTimeouts = 1;
  const created: Created[] = [];
  const started = await awsProvisioner({ run: ec2.run, sleep: noSleep }).start(CPU, { machine: "c", onCreated: (c) => void created.push(c) });
  const launches = ec2.calls.filter((c) => c[2] === "run-instances");
  assert.equal(launches.length, 2);
  const tokens = launches.map((c) => c[c.indexOf("--client-token") + 1]);
  assert.ok(tokens[0] && tokens[0] === tokens[1], "the same client token");
  assert.equal(ec2.instances.size, 1, "one instance");
  assert.deepEqual(created.map((c) => c.id), [started.id]);
  assert.ok((ec2.timeouts.get("run-instances") ?? 0) > 0);
  // every answer lost: the error names the token, so the instance can be found
  ec2.launchTimeouts = 3;
  await assert.rejects(awsProvisioner({ run: ec2.run, sleep: noSleep }).start(CPU, { machine: "c" }), (e: Error) => code("provider-failed")(e) && /client token/.test(e.message));
  assert.equal(ec2.instances.size, 2, "still one instance for that start");
});

test("the aws CLI runs in a process group of its own (a terminal's Ctrl-C does not cut a create short), and is stopped at its timeout", { skip: process.platform === "win32" }, async () => {
  const mine = execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf-8" }).trim();
  const child = await runCommand("sh", ["-c", "ps -o pgid= -p $$"]);
  assert.equal(child.code, 0);
  assert.notEqual(child.stdout.trim(), mine);
  const started = Date.now();
  const slow = await runCommand("sleep", ["5"], { timeoutMs: 100 });
  assert.equal(slow.timedOut, true);
  assert.notEqual(slow.code, 0);
  assert.ok(Date.now() - started < 3000);
});
