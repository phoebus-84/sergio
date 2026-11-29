// Fake providers, in this process: RunPod's REST API as an HttpClient and the
// aws CLI as a CommandRunner. No real cloud is ever called. Every request is
// recorded, so a test can check what was asked and that the key never
// travelled anywhere but the Authorization header.

import type { CommandRunner, HttpClient } from "../src/index.js";

export const RUNPOD_KEY = "rp_TEST_KEY_never_logged";

export interface FakeRunPod {
  fetch: HttpClient;
  requests: { method: string; path: string; body?: unknown; auth?: string }[];
  pods: Map<string, { name: string; type: string; cost: number; dc: string; polls: number; deleted: boolean }>;
  /** GPU types that have stock, with their price and data centre. */
  stock: Map<string, { cost: number; dc: string }>;
  /** Polls before a pod gets its direct SSH address. */
  addressAfter: number;
  /** Pods that keep answering after DELETE. */
  undying: Set<string>;
}

export function fakeRunPod(): FakeRunPod {
  let next = 1;
  const fake: FakeRunPod = {
    requests: [],
    pods: new Map(),
    stock: new Map(),
    addressAfter: 2,
    undying: new Set(),
    fetch: async (url, init) => {
      const path = new URL(url).pathname.replace(/^\/v2/, "");
      const body = init.body ? JSON.parse(init.body) : undefined;
      fake.requests.push({ method: init.method, path, ...(body ? { body } : {}), ...(init.headers.Authorization ? { auth: init.headers.Authorization } : {}) });
      const reply = (status: number, json?: unknown) => ({ status, text: async () => (json === undefined ? "" : JSON.stringify(json)) });
      if (init.headers.Authorization !== `Bearer ${RUNPOD_KEY}`) return reply(401, { error: "unauthorized" });
      const id = decodeURIComponent(path.split("/")[2] ?? "");
      if (init.method === "POST" && path === "/pods") {
        const type = body.gpu.id as string;
        const s = fake.stock.get(type);
        if (!s) return reply(500, { detail: `There are no instances currently available for ${type}` });
        const pod = { name: body.name, type, cost: s.cost, dc: s.dc, polls: 0, deleted: false };
        const podId = `pod${next++}`;
        fake.pods.set(podId, pod);
        return reply(201, { id: podId, name: pod.name, cost: pod.cost, dataCenterId: pod.dc, gpu: { id: type, vcpuCount: 16 } });
      }
      if (init.method === "GET" && path === "/pods") {
        return reply(200, [...fake.pods].filter(([, p]) => !p.deleted).map(([podId, p]) => ({ id: podId, name: p.name, cost: p.cost, dataCenterId: p.dc, desiredStatus: "RUNNING", gpu: { id: p.type } })));
      }
      const pod = fake.pods.get(id);
      if (init.method === "GET") {
        if (!pod || (pod.deleted && !fake.undying.has(id))) return reply(404, { error: "not found" });
        pod.polls++;
        return reply(200, { id, desiredStatus: "RUNNING", ...(pod.polls >= fake.addressAfter ? { ssh: { direct: { host: "203.0.113.9", port: 40022 } } } : {}) });
      }
      if (init.method === "DELETE") {
        if (!pod) return reply(404);
        pod.deleted = true;
        return reply(204);
      }
      return reply(405);
    },
  };
  return fake;
}

export interface FakeAws {
  run: CommandRunner;
  calls: string[][];
  /** Spot prices per type and zone. */
  spot: Map<string, Record<string, number>>;
  /** Type@zone pairs with no capacity. */
  full: Set<string>;
  instances: Map<string, { state: string; zone: string; type: string; machine: string }>;
  /** Fail every call as the CLI does without credentials. */
  noCredentials: boolean;
  /** Images (AMIs) the account owns, with their snapshots and tags. */
  images: Map<string, { state: string; region: string; name: string; snapshots: string[]; sizeGb: number; tags: Record<string, string> }>;
  /** Snapshots that exist. */
  snapshots: Set<string>;
  /** Images made from now on end in this state after their waiter ("failed": AWS could not make it). */
  imageEnds: "available" | "failed";
  /** The account sts names. */
  account: string;
}

export function fakeAws(): FakeAws {
  let next = 1;
  const fake: FakeAws = {
    calls: [],
    spot: new Map(),
    full: new Set(),
    instances: new Map(),
    noCredentials: false,
    images: new Map(),
    snapshots: new Set(),
    imageEnds: "available",
    account: "111122223333",
    run: async (program, args) => {
      fake.calls.push([program, ...args]);
      const ok = (json: unknown) => ({ code: 0, stdout: `${JSON.stringify(json)}\r\n`, stderr: "" });
      const fail = (stderr: string) => ({ code: 254, stdout: "", stderr });
      if (fake.noCredentials) return fail("Unable to locate credentials. You can configure credentials by running \"aws configure\".");
      const arg = (name: string) => args[args.indexOf(name) + 1];
      const region = arg("--region")!;
      const [, verb, waiter] = args;
      if (verb === "describe-spot-price-history") {
        const prices = fake.spot.get(arg("--instance-types")!) ?? {};
        return ok({ SpotPriceHistory: Object.entries(prices).map(([AvailabilityZone, p]) => ({ AvailabilityZone, SpotPrice: String(p), Timestamp: "2026-11-29T10:00:00Z" })) });
      }
      if (verb === "describe-images" && args.includes("--owners")) {
        const arch = /noble-24\.04-(\w+)-server/.exec(arg("--filters")!)?.[1];
        return ok({ Images: [{ ImageId: `ami-0${arch}old000000`, CreationDate: "2026-01-01T00:00:00Z" }, { ImageId: `ami-0${arch}new000000`, CreationDate: "2026-11-01T00:00:00Z" }] });
      }
      if (args[0] === "sts" && verb === "get-caller-identity") return ok({ Account: fake.account });
      if (verb === "describe-images") {
        const id = arg("--image-ids")!;
        const image = fake.images.get(id);
        if (image) {
          return ok({ Images: [{ ImageId: id, State: image.state, RootDeviceName: "/dev/sda1", BlockDeviceMappings: image.snapshots.map((SnapshotId) => ({ DeviceName: "/dev/sda1", Ebs: { SnapshotId, VolumeSize: image.sizeGb } })) }] });
        }
        if (/^ami-0(img|gone)/.test(id)) return fail(`An error occurred (InvalidAMIID.NotFound) when calling the DescribeImages operation: The image id '[${id}]' does not exist`);
        return ok({ Images: [{ RootDeviceName: "/dev/sda1" }] });
      }
      if (verb === "create-image") {
        if (!fake.instances.has(arg("--instance-id")!)) return fail("An error occurred (InvalidInstanceID.NotFound) when calling the CreateImage operation");
        const id = `ami-0img${String(next++).padStart(6, "0")}`;
        const snapshot = `snap-0${id.slice(4)}`;
        const specs = JSON.parse(arg("--tag-specifications")!) as { ResourceType: string; Tags: { Key: string; Value: string }[] }[];
        const tags = Object.fromEntries((specs.find((t) => t.ResourceType === "image")?.Tags ?? []).map((t) => [t.Key, t.Value]));
        fake.images.set(id, { state: "pending", region, name: arg("--name")!, snapshots: [snapshot], sizeGb: 30, tags });
        fake.snapshots.add(snapshot);
        return ok({ ImageId: id });
      }
      if (verb === "deregister-image") {
        const id = arg("--image-id")!;
        if (!fake.images.delete(id)) return fail(`An error occurred (InvalidAMIID.NotFound) when calling the DeregisterImage operation: ${id}`);
        return ok({ Return: true });
      }
      if (verb === "delete-snapshot") {
        const id = arg("--snapshot-id")!;
        if (!fake.snapshots.delete(id)) return fail(`An error occurred (InvalidSnapshot.NotFound) when calling the DeleteSnapshot operation: ${id}`);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (verb === "run-instances") {
        const type = arg("--instance-type")!;
        const zone = args.includes("--placement") ? arg("--placement")!.split("=")[1]! : `${region}a`;
        if (fake.full.has(`${type}@${zone}`)) return fail(`An error occurred (InsufficientInstanceCapacity) when calling the RunInstances operation: We currently do not have sufficient ${type} capacity in the Availability Zone you requested (${zone}).`);
        const tags = JSON.parse(arg("--tag-specifications")!) as { Tags: { Key: string; Value: string }[] }[];
        const id = `i-0${next++}`;
        fake.instances.set(id, { state: "pending", zone, type, machine: tags[0]!.Tags.find((t) => t.Key === "av-machine")!.Value });
        return ok({ Instances: [{ InstanceId: id, Placement: { AvailabilityZone: zone } }] });
      }
      if (verb === "wait") {
        const i = fake.instances.get(arg("--instance-ids")!);
        if (waiter === "image-available") {
          const image = fake.images.get(arg("--image-ids")!);
          if (image && image.state === "pending") image.state = fake.imageEnds;
          return image?.state === "available" ? { code: 0, stdout: "", stderr: "" } : { code: 255, stdout: "", stderr: "Waiter ImageAvailable failed: Waiter encountered a terminal failure state" };
        }
        if (i && waiter === "instance-running") i.state = "running";
        return { code: 0, stdout: "", stderr: "" };
      }
      if (verb === "describe-instances") {
        if (args.includes("--filters")) {
          return ok({ Reservations: [{ Instances: [...fake.instances].filter(([, i]) => i.state !== "terminated").map(([InstanceId, i]) => ({ InstanceId, InstanceType: i.type, State: { Name: i.state }, Tags: [{ Key: "av-machine", Value: i.machine }] })) }] });
        }
        const id = arg("--instance-ids")!;
        const i = fake.instances.get(id);
        if (!i) return fail(`An error occurred (InvalidInstanceID.NotFound) when calling the DescribeInstances operation: The instance ID '${id}' does not exist`);
        return ok({ Reservations: [{ Instances: [{ InstanceId: id, State: { Name: i.state }, PublicIpAddress: "198.51.100.7", Placement: { AvailabilityZone: i.zone } }] }] });
      }
      if (verb === "terminate-instances") {
        const i = fake.instances.get(arg("--instance-ids")!);
        if (i) i.state = "terminated";
        return ok({});
      }
      return fail(`unknown command ${args.join(" ")}`);
    },
  };
  return fake;
}

export const noSleep = async () => undefined;
