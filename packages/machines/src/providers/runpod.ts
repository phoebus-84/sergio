// RunPod pods, through RunPod's REST API, as library/.cloud's prototype
// measured them: try the GPU types in the block's order until one has stock,
// let the SSH key in through the pod's PUBLIC_KEY, wait for its direct SSH
// address, and delete it (container disk included), checking it is gone.
//
// The key is read from the environment (Runpod_Api_Key, else RUNPOD_API_KEY)
// and only ever sent in the Authorization header.

import { MachineError } from "../errors.js";
import { environment, flag, matching, oneOf, positiveInteger, text, texts, url } from "../fields.js";
import { asksForRecordedImage, type ChosenImage } from "../images.js";
import {
  instanceName, NAME_PREFIX, realSleep, said,
  type Created, type HttpClient, type ProviderDefinition, type Provision, type Provisioner, type ProvisionerDeps, type RentedInstance, type Started,
} from "../provision.js";

export const RUNPOD_API = "https://api.runpod.io/v2";
const POLL_MS = 3000;
/** 6 minutes for the pod's direct SSH address, as measured. */
const ADDRESS_TRIES = 120;
const GONE_TRIES = 20;

export interface RunPodProvision extends Provision {
  provider: "runpod";
  /** Catalog ids, in order of preference. */
  gpuTypes: string[];
  gpuCount?: number;
  /** Fewest vCPUs per GPU. */
  minVcpu?: number;
  /** A public image, or "auto"/absent: this installation's prepared image, else `baseImage`. */
  image?: string;
  /** The public image to start from when none is prepared (the role installs at start). */
  baseImage?: string;
  /** The container disk, deleted with the pod. */
  diskGb: number;
  /** Variables for the pod; no secrets. */
  env?: Record<string, string>;
  /** The data centres it may land in, in order; none outside them. */
  regions?: string[];
  /** Data centres it must never land in. */
  excludeRegions?: string[];
  cloud?: "SECURE" | "COMMUNITY";
  minCudaVersion?: string;
  /** OpenGL/EGL in the container (NVIDIA_DRIVER_CAPABILITIES=all), for Eevee or a browser on the GPU. */
  graphics?: boolean;
  /** The SSH user. Default root. */
  user?: string;
  /** The API's base URL. */
  api?: string;
}

interface Pod {
  id?: string;
  name?: string;
  cost?: number;
  costPerHr?: number;
  dataCenterId?: string;
  desiredStatus?: string;
  status?: string;
  gpu?: { id?: string; vcpuCount?: number };
  ssh?: { direct?: { host?: string; port?: number | string } };
}

function credential(env: Record<string, string | undefined>): string {
  const key = env.Runpod_Api_Key || env.RUNPOD_API_KEY;
  if (!key) throw new MachineError("no-credentials", "no RunPod key in the environment (Runpod_Api_Key or RUNPOD_API_KEY)");
  return key;
}

function client(deps: ProvisionerDeps) {
  const fetch: HttpClient = deps.fetch ?? (globalThis.fetch as unknown as HttpClient);
  const env = deps.env ?? process.env;
  return async (spec: RunPodProvision, method: string, path: string, body?: unknown, signal?: AbortSignal) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${credential(env)}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${(spec.api ?? RUNPOD_API).replace(/\/$/, "")}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    const raw = await response.text();
    let json: unknown = null;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {
      json = null;
    }
    if (response.status === 401 || response.status === 403) {
      throw new MachineError("no-credentials", `RunPod refused the key (${response.status})`);
    }
    const detail = json && typeof json === "object" ? String((json as { detail?: unknown; error?: unknown }).detail ?? (json as { error?: unknown }).error ?? "") : said(raw);
    return { status: response.status, json, detail };
  };
}

const priceOf = (pod: Pod) => Number(pod.cost ?? pod.costPerHr);

/** The place a RunPod image is recorded for: images are pulled from a registry, the same in every data centre. */
export const RUNPOD_IMAGE_PLACE = "runpod";

function podRequest(spec: RunPodProvision, image: string, type: string, machine: string, publicKey: string) {
  return {
    name: instanceName(machine),
    image,
    cloud: spec.cloud ?? "SECURE",
    disk: spec.diskGb,
    ports: ["22/tcp"],
    startSsh: true,
    gpu: {
      id: type,
      count: spec.gpuCount ?? 1,
      ...(spec.minCudaVersion ? { minCudaVersion: spec.minCudaVersion } : {}),
      ...(spec.minVcpu ? { minVcpuCountPerGpu: spec.minVcpu } : {}),
    },
    ...(spec.regions ? { dataCenterIds: spec.regions } : {}),
    env: { ...(spec.env ?? {}), ...(spec.graphics ? { NVIDIA_DRIVER_CAPABILITIES: "all" } : {}), PUBLIC_KEY: publicKey },
  };
}

export function runpodProvisioner(deps: ProvisionerDeps = {}): Provisioner {
  const api = client(deps);
  const sleep = deps.sleep ?? realSleep;
  const log = deps.log ?? (() => undefined);

  const stop = async (instance: { id: string }, block: Provision): Promise<void> => {
    const spec = block as RunPodProvision;
    const deleted = await api(spec, "DELETE", `/pods/${encodeURIComponent(instance.id)}`);
    if (![200, 202, 204, 404].includes(deleted.status)) {
      throw new MachineError("provider-failed", `RunPod did not delete pod ${instance.id} (${deleted.status}${deleted.detail ? `: ${deleted.detail}` : ""})`);
    }
    let last = 0;
    for (let i = 0; i < GONE_TRIES; i++) {
      const pod = await api(spec, "GET", `/pods/${encodeURIComponent(instance.id)}`);
      last = pod.status;
      if (pod.status === 404) return;
      if (pod.status === 200 && /^(TERMINATED|DELETED)$/i.test(String((pod.json as Pod | null)?.desiredStatus ?? ""))) return;
      await sleep(POLL_MS);
    }
    throw new MachineError("stop-unverified", `RunPod pod ${instance.id} still answers (${last}) after it was deleted: check it in RunPod`);
  };

  return {
    provider: "runpod",
    async start(block, options): Promise<Started> {
      const spec = block as RunPodProvision;
      if (!options.publicKey) throw new MachineError("provider-failed", "a RunPod pod needs the SSH public key to let in (none was given)");
      const recorded = asksForRecordedImage(spec.image) ? options.imageFor?.(RUNPOD_IMAGE_PLACE) : undefined;
      const image: ChosenImage = !asksForRecordedImage(spec.image)
        ? { id: spec.image!, source: "declared" }
        : recorded
          ? { id: recorded.id, source: "recorded", ...(recorded.fingerprint ? { fingerprint: recorded.fingerprint } : {}) }
          : { id: spec.baseImage!, source: "base" };
      const skipped: Started["skipped"] = [];
      let priceOnly = true;
      for (const type of spec.gpuTypes) {
        options.signal?.throwIfAborted();
        const made = await api(spec, "POST", "/pods", podRequest(spec, image.id, type, options.machine, options.publicKey), options.signal);
        if (made.status !== 200 && made.status !== 201) {
          priceOnly = false;
          skipped.push({ what: type, reason: `no stock (${made.status}${made.detail ? `: ${made.detail}` : ""})` });
          log(`runpod: ${type}: no stock (${made.status})`);
          continue;
        }
        const pod = (made.json ?? {}) as Pod;
        if (!pod.id) throw new MachineError("provider-failed", `RunPod created a pod but did not say its id (${made.status})`);
        const created: Created = { id: pod.id, type, pricePerHour: priceOf(pod), ...(pod.dataCenterId ? { region: pod.dataCenterId } : {}) };
        const refuse = !(created.pricePerHour > 0)
          ? "RunPod did not say its price"
          : created.pricePerHour > spec.maxPerHour
            ? `costs ${created.pricePerHour} $/h, over maxPerHour ${spec.maxPerHour}`
            : spec.excludeRegions?.includes(pod.dataCenterId ?? "") || (spec.regions && !spec.regions.includes(pod.dataCenterId ?? ""))
              ? `landed in ${pod.dataCenterId ?? "an unknown data centre"}, outside the allowed regions`
              : null;
        if (refuse) {
          if (!refuse.startsWith("costs")) priceOnly = false;
          log(`runpod: ${type}: ${refuse}; deleting pod ${pod.id}`);
          await stop(created, spec);
          skipped.push({ what: type, reason: refuse });
          continue;
        }
        await options.onCreated?.(created);
        log(`runpod: pod ${pod.id}: ${type}, ${pod.gpu?.vcpuCount ?? "?"} vCPU, ${pod.dataCenterId ?? "?"}, ${created.pricePerHour} $/h; waiting for its SSH address`);
        try {
          for (let i = 0; i < ADDRESS_TRIES; i++) {
            options.signal?.throwIfAborted();
            const now = await api(spec, "GET", `/pods/${encodeURIComponent(pod.id)}`, undefined, options.signal);
            const direct = (now.json as Pod | null)?.ssh?.direct;
            if (direct?.host && direct.port) {
              return { ...created, address: { host: direct.host, port: Number(direct.port), user: spec.user ?? "root" }, image, skipped };
            }
            await sleep(POLL_MS);
          }
          throw new MachineError("provider-failed", `RunPod pod ${pod.id} had no direct SSH address after ${(ADDRESS_TRIES * POLL_MS) / 1000} s; it was deleted`);
        } catch (e) {
          await stop(created, spec);
          throw e;
        }
      }
      const tried = skipped.map((s) => `${s.what}: ${s.reason}`).join("; ");
      if (priceOnly && skipped.length > 0) throw new MachineError("over-price", `every GPU type costs more than maxPerHour ${spec.maxPerHour}: ${tried}`);
      throw new MachineError("no-capacity", `no GPU type of the list has stock now: ${tried}`);
    },
    stop,
    async list(block): Promise<RentedInstance[]> {
      const spec = block as RunPodProvision;
      const listed = await api(spec, "GET", "/pods");
      if (listed.status !== 200) throw new MachineError("provider-failed", `RunPod did not list the pods (${listed.status}${listed.detail ? `: ${listed.detail}` : ""})`);
      const raw = listed.json as Pod[] | { pods?: Pod[]; items?: Pod[]; data?: Pod[] } | null;
      const pods = Array.isArray(raw) ? raw : (raw?.pods ?? raw?.items ?? raw?.data ?? []);
      return pods
        .filter((p) => p.id && (p.name ?? "").startsWith(NAME_PREFIX) && !/^(TERMINATED|DELETED)$/i.test(p.desiredStatus ?? ""))
        .map((p) => ({
          id: p.id!,
          machine: p.name!.slice(NAME_PREFIX.length),
          state: p.desiredStatus ?? p.status ?? "unknown",
          ...(p.gpu?.id ? { type: p.gpu.id } : {}),
          ...(p.dataCenterId ? { region: p.dataCenterId } : {}),
          ...(priceOf(p) > 0 ? { pricePerHour: priceOf(p) } : {}),
        }));
    },
  };
}

export const runpod: ProviderDefinition = {
  name: "runpod",
  fields: {
    gpuTypes: texts,
    gpuCount: positiveInteger,
    minVcpu: positiveInteger,
    image: text,
    baseImage: text,
    diskGb: positiveInteger,
    env: environment,
    regions: texts,
    excludeRegions: texts,
    cloud: oneOf("SECURE", "COMMUNITY"),
    minCudaVersion: matching(/^\d+\.\d+$/, "a CUDA version (12.8)"),
    graphics: flag,
    user: text,
    api: url,
  },
  required: ["gpuTypes", "diskGb"],
  check(block) {
    const problems: string[] = [];
    const both = ((block.regions as string[] | undefined) ?? []).filter((r) => ((block.excludeRegions as string[] | undefined) ?? []).includes(r));
    if (both.length > 0) problems.push(`${both.join(", ")} both allowed and excluded`);
    if (asksForRecordedImage(block.image) && block.baseImage === undefined) {
      problems.push(".baseImage: required when image is \"auto\" or absent (the public image to start from when none is prepared)");
    }
    return problems;
  },
  create: runpodProvisioner,
};
