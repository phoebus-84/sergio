import assert from "node:assert/strict";
import { test } from "node:test";
import {
  candidates, fields, findMachine, isRented, MachineError, machinesWith, parseMachines, place, placeName, probeMachine, registeredProviders, registerProvider, rentedWith, sshArgs,
  type Machines, type ProviderDefinition,
} from "../src/index.js";

// Machine names here are made up.
const RENTED = {
  machines: {
    "workstation": { ssh: "workstation", roles: { remotion: {}, comfyui: {}, "heavy-gpu": {} } },
    "cloud-cpu": {
      provision: {
        provider: "aws", types: ["c8a.24xlarge", "c7a.24xlarge"], market: "spot", zones: "auto", image: "ami-0123456789abcdef0",
        diskGb: 40, region: "eu-north-1", user: "ubuntu", keyName: "studio", securityGroups: ["sg-0abc"], maxPerHour: 2,
      },
      roles: { remotion: { repo: "~/sergio" }, "heavy-cpu": {} },
    },
    "cloud-gpu": {
      note: "a GPU by the hour",
      provision: {
        provider: "runpod", gpuTypes: ["NVIDIA RTX PRO 4000 Blackwell", "NVIDIA RTX A6000"], minVcpu: 12, image: "runpod/pytorch:1.0.2",
        diskGb: 40, env: { HF_HUB_ENABLE_HF_TRANSFER: "1" }, maxPerHour: 1.2, excludeRegions: ["XX-1"], graphics: true,
      },
      roles: { comfyui: { port: 8188, comfyRef: "v0.3.75", launchArgs: "--fast --reserve-vram 1" }, "heavy-gpu": {} },
    },
  },
  prefer: { remotion: ["workstation", "local"] },
};

const problems = (value: unknown, options = {}) => {
  try {
    parseMachines(value, "machines.json", options);
  } catch (e) {
    assert.ok(e instanceof MachineError && e.code === "bad-machines-file");
    return e.message;
  }
  return "";
};

test("a rented machine is read with its provision block and no address", () => {
  const machines = parseMachines(RENTED, "machines.json");
  const gpu = findMachine(machines, "cloud-gpu")!;
  assert.equal(isRented(gpu), true);
  assert.equal(gpu.ssh, "");
  assert.equal(gpu.provision!.provider, "runpod");
  assert.deepEqual(gpu.provision!.gpuTypes, ["NVIDIA RTX PRO 4000 Blackwell", "NVIDIA RTX A6000"]);
  assert.equal(isRented(findMachine(machines, "workstation")!), false);
  assert.deepEqual(rentedWith(machines).map((m) => m.name), ["cloud-cpu", "cloud-gpu"]);
  assert.deepEqual(rentedWith(machines, "comfyui").map((m) => m.name), ["cloud-gpu"]);
  // What a rented ComfyUI installs and starts with is the role's data.
  assert.deepEqual(gpu.roles.comfyui, { port: 8188, comfyRef: "v0.3.75", launchArgs: "--fast --reserve-vram 1" });
});

test("a provision block is checked against its provider's fields; secrets and unknown fields are refused", () => {
  const message = problems({
    machines: {
      a: { provision: { provider: "nowhere", maxPerHour: 1 } },
      b: { ssh: "b", provision: { provider: "runpod", gpuTypes: [], image: "x", diskGb: 1.5, maxPerHour: 0, apiKey: "rp_123", env: { HF_TOKEN: "hf_x" } } },
      c: { provision: { provider: "aws", type: "c8a.24xlarge", types: ["c8a.24xlarge"], image: "ubuntu", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1, zones: "cheapest" } },
      d: { provision: { provider: "aws", type: "c8a.24xlarge", image: "ami-0123456789abcdef0", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1 } },
      e: { provision: { provider: "aws", type: "c8a.24xlarge", image: "ami-0123456789abcdef0", regions: ["eu-north-1"], user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1, market: "on-demand", pricePerHour: 3, zones: ["us-east-1a"] } },
      f: { provision: { provider: "runpod", gpuTypes: ["X"], image: "x", diskGb: 20, maxPerHour: 1, regions: ["EU-1"], excludeRegions: ["EU-1"] } },
      g: { provision: "runpod" },
    },
  });
  for (const expected of [
    "machines.a.provision.provider: nowhere is not a provider (runpod, aws",
    "machines.b.ssh: a rented machine has no fixed address",
    "machines.b.provision.gpuTypes: is not a non-empty list",
    "machines.b.provision.diskGb: is not a positive whole number",
    "machines.b.provision.maxPerHour: is not a positive number",
    "machines.b.provision.apiKey: unknown field for runpod",
    "machines.b.provision.env: has HF_TOKEN, which looks like a secret",
    "machines.c.provision.image: is not an AMI id",
    `machines.c.provision.zones: is not "auto" or a list of zones`,
    "machines.d.provision.pricePerHour: required on-demand",
    "machines.e.provision.pricePerHour: over maxPerHour",
    "machines.e.provision.zones: us-east-1a is in none of the regions",
    "machines.f.provision: EU-1 both allowed and excluded",
    "machines.g.provision: not an object",
  ]) assert.ok(message.includes(expected), `${expected}\nnot in\n${message}`);
  assert.ok(!message.includes("rp_123") && !message.includes("hf_x"), "a secret's value is never repeated");
  assert.match(problems({ machines: { c: { provision: { provider: "aws", type: "c8a.24xlarge", types: ["c8a.24xlarge"], image: "ami-0123456789abcdef0", region: "eu-north-1", user: "u", securityGroups: ["sg-0abc"], maxPerHour: 1, market: "spot" } } } }), /type, or types, one of them/);
  assert.match(problems({ machines: { x: { provision: { provider: "runpod", gpuTypes: ["X"], image: "x", maxPerHour: 1 } } } }), /machines.x.provision.diskGb: required/);
});

test("an image may be absent or \"auto\": this installation's prepared image (RunPod then needs a baseImage)", () => {
  const aws = { provider: "aws", type: "c8a.24xlarge", market: "spot", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 1 };
  assert.equal(problems({ machines: { a: { provision: aws }, b: { provision: { ...aws, image: "auto", baseImage: "ami-0123456789abcdef0" } } } }), "");
  assert.match(problems({ machines: { a: { provision: { ...aws, baseImage: "auto" } } } }), /a.provision.baseImage: is not an AMI id/);
  const gpu = { provider: "runpod", gpuTypes: ["X"], diskGb: 20, maxPerHour: 1 };
  assert.equal(problems({ machines: { g: { provision: { ...gpu, image: "auto", baseImage: "runpod/pytorch:1.0.2" } } } }), "");
  assert.match(problems({ machines: { g: { provision: gpu } } }), /g.provision.baseImage: required when image is "auto" or absent/);
});

test("routing never picks a rented machine: not by prefer, not by a service search, not by auto", async () => {
  const machines = parseMachines(RENTED, "machines.json");
  // a service role is looked for on its machines: the fixed workstation only
  assert.deepEqual(candidates(machines, "comfyui").map(placeName), ["workstation"]);
  assert.deepEqual(machinesWith(machines, "remotion").map((m) => m.name), ["workstation"]);
  assert.deepEqual(machinesWith(machines, "heavy-gpu").map((m) => m.name), ["workstation"]);
  const chosen = await place(machines, "comfyui", async () => ({ ok: false, reason: "down" })).catch((e: Error) => e.message);
  assert.match(String(chosen), /workstation: down/);
  assert.doesNotMatch(String(chosen), /cloud-gpu/);
  // naming one in prefer is refused when the file is read…
  assert.match(problems({ ...RENTED, prefer: { comfyui: ["cloud-gpu", "workstation"] } }), /prefer.comfyui: cloud-gpu is rented, so it is never chosen by preference/);
  // …and a hand-built Machines that does it anyway is refused by candidates
  const forced: Machines = { ...machines, prefer: { remotion: ["cloud-cpu", "local"] } };
  assert.throws(() => candidates(forced, "remotion"), /cloud-cpu, which is rented/);
});

test("a rented machine serves any role a tool names it for, as a fixed workstation does", () => {
  // e.g. speech on Qwen3-TTS through ComfyUI: the tool names "cloud-gpu" as its executor
  const machines = parseMachines(RENTED);
  const named = findMachine(machines, "cloud-gpu")!;
  assert.deepEqual(Object.keys(named.roles), ["comfyui", "heavy-gpu"]);
  assert.equal(named.roles.comfyui!.port, 8188);
});

test("a rented machine is not probed over ssh: it does not exist until started", async () => {
  const machines = parseMachines(RENTED);
  let called = false;
  const probe = await probeMachine(async () => {
    called = true;
    return { code: 0, stdout: "", stderr: "" };
  }, findMachine(machines, "cloud-gpu")!);
  assert.equal(called, false);
  assert.equal(probe.reachable, false);
  assert.match(probe.reason ?? "", /rented \(runpod\)/);
});

test("the provider table is open: a new provider's fields are checked from its definition", () => {
  const other: ProviderDefinition = {
    name: "other-cloud",
    credentialGoesTo: { hosts: ["api.other-cloud.example"] },
    fields: { flavour: fields.text },
    required: ["flavour"],
    create: () => {
      throw new Error("not in this test");
    },
  };
  const providers = { ...registeredProviders(), [other.name]: other };
  assert.equal(problems({ machines: { o: { provision: { provider: "other-cloud", flavour: "big", maxPerHour: 1 } } } }, { providers }), "");
  assert.match(problems({ machines: { o: { provision: { provider: "other-cloud", maxPerHour: 1, size: 3 } } } }, { providers }), /o.provision.size: unknown field for other-cloud[\s\S]*o.provision.flavour: required/);
  // registered once, every later read of a file knows it
  registerProvider(other);
  assert.equal(problems({ machines: { o: { provision: { provider: "other-cloud", flavour: "big", maxPerHour: 1 } } } }), "");
  assert.throws(() => registerProvider(other), /already registered/);
  assert.throws(() => registerProvider({ ...other, name: "Bad Name" }), /lower-case/);
});

test("a rented machine's ssh takes its port and a known-hosts file of its own", () => {
  const args = sshArgs("root@203.0.113.9", "true", { port: 40022, knownHostsFile: "/state/x.known_hosts" });
  assert.deepEqual(args.slice(6, 14), ["-p", "40022", "-o", "StrictHostKeyChecking=accept-new", "-o", "UserKnownHostsFile=/state/x.known_hosts", "--", "root@203.0.113.9"]);
  assert.ok(!sshArgs("gpu-box", "true").includes("-p"));
});

test("a rented machine's blender role needs no bin (its engine installs Blender when it starts); a fixed workstation's does", () => {
  const gpu = { provider: "runpod", gpuTypes: ["X"], image: "x", diskGb: 20, maxPerHour: 1 };
  const machines = parseMachines({ machines: { g: { provision: gpu, roles: { blender: { eeveeProcesses: 3, cyclesProcesses: 1 } } } } });
  assert.deepEqual(findMachine(machines, "g")!.roles.blender, { eeveeProcesses: 3, cyclesProcesses: 1 });
  assert.match(problems({ machines: { h: { ssh: "h", roles: { blender: {} } } } }), /machines.h.roles.blender.bin: required/);
  assert.match(problems({ machines: { g: { provision: gpu, roles: { blender: { eeveeProcesses: 0, cyclesProcesses: 1.5 } } } } }),
    /g.roles.blender.eeveeProcesses: is not a whole number from 1 to 64[\s\S]*g.roles.blender.cyclesProcesses: is not a whole number/);
});

test("a known-hosts path on Windows reaches ssh with forward slashes (a backslash is an escape in an -o value)", () => {
  const args = sshArgs("root@203.0.113.9", "true", { port: 40022, knownHostsFile: String.raw`F:\lib\.render\leases\rp-gpu-pod1.known_hosts` });
  assert.ok(args.includes("UserKnownHostsFile=F:/lib/.render/leases/rp-gpu-pod1.known_hosts"));
});
