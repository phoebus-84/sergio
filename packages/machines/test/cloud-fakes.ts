// Fake providers, in this process: RunPod's REST API as an HttpClient and the
// aws CLI as a CommandRunner. No real cloud is ever called. Every request is
// recorded, so a test can check what was asked and that the key never
// travelled anywhere but the Authorization header.

import type { CommandRunner, HttpClient } from "../src/index.js";

export const RUNPOD_KEY = "rp_TEST_KEY_never_logged";

/** The only address the fake RunPod answers at; anywhere else, every path is 404, as a wrong `api` would be. */
export const RUNPOD_BASE = "https://api.runpod.io/v2";

export interface FakeRunPod {
  fetch: HttpClient;
  requests: { method: string; path: string; body?: unknown; auth?: string; base: string; signal: boolean; signalObject?: AbortSignal }[];
  pods: Map<string, { name: string; type: string; cost: number; dc: string; polls: number; deleted: boolean; account: string; env?: Record<string, string> }>;
  /** The keys RunPod knows, each with its account: a key sees only its account's pods. */
  accounts: Map<string, string>;
  /** Creates that make the pod and then never answer (until the request's signal aborts it). */
  hangCreates: number;
  /** GPU types that have stock, with their price and data centre. */
  stock: Map<string, { cost: number; dc: string }>;
  /** Polls before a pod gets its direct SSH address. */
  addressAfter: number;
  /** Pods that keep answering after DELETE. */
  undying: Set<string>;
  /** Pods whose DELETE fails (500). */
  undeletable: Set<string>;
  /** Called on each POST /pods before it is answered (to abort mid-request). */
  onCreate?: () => void;
  /** Pods per page of GET /pods (v2 paginates with a cursor). */
  pageSize: number;
  /** Pods that, once deleted, still answer 200 with status TERMINATED (and are listed so) for a while. */
  terminatedVisible: Set<string>;
  /** Pods whose DELETE answers 404 although they exist (a glitch, or another account). */
  notFoundOnDelete: Set<string>;
  /**
   * GET /catalog/gpus: every type in stock at its cost per GPU, both clouds;
   * a list price here replaces it (a pod may be billed otherwise than listed).
   */
  listPrice: Map<string, { secure: number; community: number } | number>;
  /** GET /catalog/gpus answers 500. */
  catalogDown: boolean;
}

export function fakeRunPod(): FakeRunPod {
  let next = 1;
  const fake: FakeRunPod = {
    requests: [],
    pods: new Map(),
    stock: new Map(),
    addressAfter: 2,
    undying: new Set(),
    undeletable: new Set(),
    pageSize: Infinity,
    terminatedVisible: new Set(),
    notFoundOnDelete: new Set(),
    listPrice: new Map(),
    catalogDown: false,
    accounts: new Map([[RUNPOD_KEY, "user_one"]]),
    hangCreates: 0,
    fetch: async (url, init) => {
      const parsed = new URL(url);
      const path = parsed.pathname.replace(/^\/v2/, "");
      const base = url.slice(0, url.length - path.length - parsed.search.length);
      const body = init.body ? JSON.parse(init.body) : undefined;
      fake.requests.push({
        method: init.method, path, base, signal: !!init.signal, ...(init.signal ? { signalObject: init.signal } : {}),
        ...(body ? { body } : {}), ...(init.headers.Authorization ? { auth: init.headers.Authorization } : {}),
      });
      const reply = (status: number, json?: unknown) => ({ status, text: async () => (json === undefined ? "" : JSON.stringify(json)) });
      if (base !== RUNPOD_BASE) return reply(404, { error: "no such route" });
      const account = fake.accounts.get((init.headers.Authorization ?? "").replace(/^Bearer /, ""));
      if (!account) return reply(401, { error: "unauthorized" });
      const id = decodeURIComponent(path.split("/")[2] ?? "");
      if (init.method === "GET" && path === "/catalog/gpus") {
        if (fake.catalogDown) return reply(500, { error: "internal error" });
        const types = new Set([...fake.stock.keys(), ...fake.listPrice.keys()]);
        return reply(200, {
          gpus: [...types].map((type) => {
            const listed = fake.listPrice.get(type) ?? fake.stock.get(type)!.cost;
            const price = typeof listed === "number" ? { secure: listed, community: listed } : listed;
            return { id: type, name: type, memory: 24, secure: true, community: true, price, maxCount: { secure: 8, community: 8 } };
          }),
        });
      }
      if (init.method === "POST" && path === "/pods") {
        fake.onCreate?.();
        const type = body.gpu.id as string;
        const s = fake.stock.get(type);
        if (!s) return reply(500, { detail: `There are no instances currently available for ${type}` });
        const pod = { name: body.name, type, cost: s.cost, dc: s.dc, polls: 0, deleted: false, account, env: body.env as Record<string, string> };
        const podId = `pod${next++}`;
        fake.pods.set(podId, pod);
        if (fake.hangCreates > 0) {
          fake.hangCreates--;
          // made, but the answer never comes
          return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
        }
        return reply(201, { id: podId, name: pod.name, cost: pod.cost, dataCenterId: pod.dc, gpu: { id: type, vcpuCount: 16 } });
      }
      // v2: the pod's state is `status`; the list is paginated
      const statusOf = (podId: string, p: { deleted: boolean }) => (p.deleted && fake.terminatedVisible.has(podId) ? "TERMINATED" : "RUNNING");
      if (init.method === "GET" && path === "/pods") {
        const all = [...fake.pods].filter(([podId, p]) => p.account === account && (!p.deleted || fake.terminatedVisible.has(podId)))
          .map(([podId, p]) => ({ id: podId, name: p.name, cost: p.cost, dataCenterId: p.dc, status: statusOf(podId, p), gpu: { id: p.type }, env: p.env ?? {} }));
        const from = Number(parsed.searchParams.get("cursor") ?? 0);
        const page = all.slice(from, from + fake.pageSize);
        const next = from + page.length < all.length ? String(from + page.length) : null;
        return reply(200, { pods: page, pagination: { nextCursor: next, hasNextPage: next !== null } });
      }
      const found = fake.pods.get(id);
      // another account's pod is not there
      const pod = found?.account === account ? found : undefined;
      if (init.method === "GET") {
        if (!pod || (pod.deleted && !fake.undying.has(id) && !fake.terminatedVisible.has(id))) return reply(404, { error: "not found" });
        pod.polls++;
        return reply(200, { id, status: statusOf(id, pod), ...(pod.polls >= fake.addressAfter ? { ssh: { direct: { host: "203.0.113.9", port: 40022 } } } : {}) });
      }
      if (init.method === "DELETE") {
        if (!pod || fake.notFoundOnDelete.has(id)) return reply(404);
        if (fake.undeletable.has(id)) return reply(500, { error: "internal error" });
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
  /** The verbs that were given an abort signal. */
  signalled: string[];
  /** Whether the security groups let SSH in. */
  sshOpen: boolean;
  /** Ids EC2 answers NotFound for, so many more times (eventual consistency right after launch). */
  unseen: Map<string, number>;
  /** Called on each run-instances before it is answered (to abort mid-launch). */
  onLaunch?: () => void;
  /** Spot prices per type and zone. */
  spot: Map<string, Record<string, number>>;
  /** Type@zone pairs with no capacity. */
  full: Set<string>;
  instances: Map<string, { state: string; zone: string; type: string; machine: string; account?: string; token?: string }>;
  /** Fail every call as the CLI does without credentials. */
  noCredentials: boolean;
  /** Images (AMIs) the account owns, with their snapshots and tags. */
  images: Map<string, { state: string; region: string; name: string; snapshots: string[]; sizeGb: number; tags: Record<string, string>; owner?: string }>;
  /** Called on each create-image before it is answered (to abort mid-request). */
  onCreateImage?: () => void;
  /** Fail sts get-caller-identity (the account cannot be read). */
  stsFails: boolean;
  /** Snapshots that exist. */
  snapshots: Set<string>;
  /** Images made from now on end in this state after their waiter ("failed": AWS could not make it). */
  imageEnds: "available" | "failed";
  /** The account sts names. */
  account: string;
  /** Profiles of the aws CLI, each with its account; no --profile is `account`. */
  profiles: Map<string, string>;
  /** create-image calls that make the image and then time out (the answer is lost). */
  createImageTimeouts: number;
  /** Images deregistered: AWS no longer knows them. */
  deregistered: Set<string>;
  /** Snapshots whose delete fails (throttled) for now. */
  snapshotFails: Set<string>;
  /** Snapshots still in use for so many more deletes (right after their image is deregistered). */
  snapshotInUse: Map<string, number>;
  /** Launches that start the instance and then time out (the CLI's answer is lost); a retry with the same client token gets the same instance. */
  launchTimeouts: number;
  /** The timeouts the provider asked for, by verb. */
  timeouts: Map<string, number>;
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
    profiles: new Map(),
    deregistered: new Set(),
    createImageTimeouts: 0,
    snapshotFails: new Set(),
    snapshotInUse: new Map(),
    launchTimeouts: 0,
    timeouts: new Map(),
    stsFails: false,
    signalled: [],
    sshOpen: true,
    unseen: new Map(),
    run: async (program, args, options) => {
      fake.calls.push([program, ...args]);
      if (options?.signal) fake.signalled.push(args[1]!);
      if (options?.timeoutMs !== undefined) fake.timeouts.set(args[1]!, options.timeoutMs);
      const ok = (json: unknown) => ({ code: 0, stdout: `${JSON.stringify(json)}\r\n`, stderr: "" });
      const fail = (stderr: string) => ({ code: 254, stdout: "", stderr });
      if (fake.noCredentials) return fail("Unable to locate credentials. You can configure credentials by running \"aws configure\".");
      const arg = (name: string) => args[args.indexOf(name) + 1];
      const region = arg("--region")!;
      const profile = args.includes("--profile") ? arg("--profile")! : undefined;
      const caller = profile === undefined ? fake.account : fake.profiles.get(profile);
      if (!caller) return fail(`The config profile (${profile}) could not be found`);
      // an instance of another account is not there
      const seen = (id: string | undefined) => {
        const i = id === undefined ? undefined : fake.instances.get(id);
        return i && (i.account ?? fake.account) === caller ? i : undefined;
      };
      const [, verb, waiter] = args;
      if (verb === "describe-spot-price-history") {
        const prices = fake.spot.get(arg("--instance-types")!) ?? {};
        return ok({ SpotPriceHistory: Object.entries(prices).map(([AvailabilityZone, p]) => ({ AvailabilityZone, SpotPrice: String(p), Timestamp: "2026-11-29T10:00:00Z" })) });
      }
      if (verb === "describe-images" && arg("--owners") === "self") {
        const name = /^Name=name,Values=(.*)$/.exec(arg("--filters") ?? "")?.[1];
        return ok({ Images: [...fake.images].filter(([, i]) => i.name === name && i.region === region).map(([ImageId, i]) => ({ ImageId, Name: i.name, State: i.state })) });
      }
      if (verb === "describe-images" && args.includes("--owners")) {
        const arch = /noble-24\.04-(\w+)-server/.exec(arg("--filters")!)?.[1];
        return ok({ Images: [{ ImageId: `ami-0${arch}old000000`, CreationDate: "2026-01-01T00:00:00Z" }, { ImageId: `ami-0${arch}new000000`, CreationDate: "2026-11-01T00:00:00Z" }] });
      }
      if (args[0] === "sts" && verb === "get-caller-identity") return fake.stsFails ? fail("An error occurred (ExpiredToken) when calling the GetCallerIdentity operation") : ok({ Account: caller });
      if (verb === "describe-images") {
        const id = arg("--image-ids")!;
        const image = fake.images.get(id);
        if (image) {
          return ok({ Images: [{ ImageId: id, State: image.state, OwnerId: image.owner ?? fake.account, Name: image.name, Tags: Object.entries(image.tags).map(([Key, Value]) => ({ Key, Value })), RootDeviceName: "/dev/sda1", BlockDeviceMappings: image.snapshots.map((SnapshotId) => ({ DeviceName: "/dev/sda1", Ebs: { SnapshotId, VolumeSize: image.sizeGb } })) }] });
        }
        if (/^ami-0(img|gone)/.test(id) || fake.deregistered.has(id)) return fail(`An error occurred (InvalidAMIID.NotFound) when calling the DescribeImages operation: The image id '[${id}]' does not exist`);
        return ok({ Images: [{ RootDeviceName: "/dev/sda1" }] });
      }
      if (verb === "create-image") {
        fake.onCreateImage?.();
        if (!fake.instances.has(arg("--instance-id")!)) return fail("An error occurred (InvalidInstanceID.NotFound) when calling the CreateImage operation");
        const id = `ami-0img${String(next++).padStart(6, "0")}`;
        const snapshot = `snap-0${id.slice(4)}`;
        const specs = JSON.parse(arg("--tag-specifications")!) as { ResourceType: string; Tags: { Key: string; Value: string }[] }[];
        const tags = Object.fromEntries((specs.find((t) => t.ResourceType === "image")?.Tags ?? []).map((t) => [t.Key, t.Value]));
        fake.images.set(id, { state: "pending", region, name: arg("--name")!, snapshots: [snapshot], sizeGb: 30, tags });
        fake.snapshots.add(snapshot);
        if (fake.createImageTimeouts > 0) {
          fake.createImageTimeouts--;
          return { code: 124, stdout: "", stderr: "", timedOut: true };
        }
        return ok({ ImageId: id });
      }
      if (verb === "deregister-image") {
        const id = arg("--image-id")!;
        if (!fake.images.delete(id)) return fail(`An error occurred (InvalidAMIID.NotFound) when calling the DeregisterImage operation: ${id}`);
        fake.deregistered.add(id);
        return ok({ Return: true });
      }
      if (verb === "delete-snapshot") {
        const id = arg("--snapshot-id")!;
        if (fake.snapshotFails.has(id)) return fail("An error occurred (RequestLimitExceeded) when calling the DeleteSnapshot operation: Request limit exceeded.");
        if ((fake.snapshotInUse.get(id) ?? 0) > 0) {
          fake.snapshotInUse.set(id, fake.snapshotInUse.get(id)! - 1);
          return fail(`An error occurred (InvalidSnapshot.InUse) when calling the DeleteSnapshot operation: The snapshot ${id} is currently in use by ami-0old0000001`);
        }
        if (!fake.snapshots.delete(id)) return fail(`An error occurred (InvalidSnapshot.NotFound) when calling the DeleteSnapshot operation: ${id}`);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (verb === "describe-security-groups") {
        const rule = fake.sshOpen
          ? { IpProtocol: "tcp", FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: "203.0.113.0/24" }] }
          : { IpProtocol: "tcp", FromPort: 443, ToPort: 443, IpRanges: [{ CidrIp: "0.0.0.0/0" }] };
        return ok({ SecurityGroups: [{ GroupId: arg("--group-ids"), IpPermissions: [rule] }] });
      }
      const target = arg("--instance-ids");
      if (target && (fake.unseen.get(target) ?? 0) > 0 && (verb === "terminate-instances" || verb === "describe-instances")) {
        fake.unseen.set(target, fake.unseen.get(target)! - 1);
        return fail(`An error occurred (InvalidInstanceID.NotFound) when calling the ${verb === "terminate-instances" ? "TerminateInstances" : "DescribeInstances"} operation: The instance ID '${target}' does not exist`);
      }
      if (verb === "run-instances") {
        fake.onLaunch?.();
        const type = arg("--instance-type")!;
        const zone = args.includes("--placement") ? arg("--placement")!.split("=")[1]! : `${region}a`;
        if (fake.full.has(`${type}@${zone}`)) return fail(`An error occurred (InsufficientInstanceCapacity) when calling the RunInstances operation: We currently do not have sufficient ${type} capacity in the Availability Zone you requested (${zone}).`);
        const tags = JSON.parse(arg("--tag-specifications")!) as { Tags: { Key: string; Value: string }[] }[];
        // idempotent: the same client token gets the instance it already made
        const token = args.includes("--client-token") ? arg("--client-token")! : undefined;
        const made = token ? [...fake.instances].find(([, i]) => i.token === token)?.[0] : undefined;
        const id = made ?? `i-0${next++}`;
        if (!made) fake.instances.set(id, { state: "pending", zone, type, machine: tags[0]!.Tags.find((t) => t.Key === "av-machine")!.Value, account: caller, ...(token ? { token } : {}) });
        if (fake.launchTimeouts > 0) {
          fake.launchTimeouts--;
          return { code: 124, stdout: "", stderr: "", timedOut: true };
        }
        return ok({ Instances: [{ InstanceId: id, Placement: { AvailabilityZone: fake.instances.get(id)!.zone } }] });
      }
      if (verb === "wait") {
        const i = seen(arg("--instance-ids"));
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
          return ok({ Reservations: [{ Instances: [...fake.instances].filter(([, i]) => i.state !== "terminated" && (i.account ?? fake.account) === caller).map(([InstanceId, i]) => ({ InstanceId, InstanceType: i.type, State: { Name: i.state }, Tags: [{ Key: "av-machine", Value: i.machine }] })) }] });
        }
        const id = arg("--instance-ids")!;
        const i = seen(id);
        if (!i) return fail(`An error occurred (InvalidInstanceID.NotFound) when calling the DescribeInstances operation: The instance ID '${id}' does not exist`);
        return ok({ Reservations: [{ Instances: [{ InstanceId: id, State: { Name: i.state }, PublicIpAddress: "198.51.100.7", Placement: { AvailabilityZone: i.zone } }] }] });
      }
      if (verb === "terminate-instances") {
        const i = seen(arg("--instance-ids"));
        if (!i) return fail(`An error occurred (InvalidInstanceID.NotFound) when calling the TerminateInstances operation: The instance ID '${arg("--instance-ids")}' does not exist`);
        i.state = "terminated";
        return ok({});
      }
      return fail(`unknown command ${args.join(" ")}`);
    },
  };
  return fake;
}

export const noSleep = async () => undefined;
