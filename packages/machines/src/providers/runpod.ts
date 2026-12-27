// RunPod pods, through RunPod's REST API, as library/.cloud's prototype
// measured them: try the GPU types in the block's order until one has stock,
// let the SSH key in through the pod's PUBLIC_KEY, wait for its direct SSH
// address, and delete it (container disk included), checking it is gone.
//
// The key is read from the environment (Runpod_Api_Key, else RUNPOD_API_KEY)
// and only ever sent in the Authorization header, to RunPod's own host or to the
// one a person names in the environment (RUNPOD_API_BASE_URL): a machines file or
// a lease may name either of the two, and no other.

import { createHash, randomUUID } from "node:crypto";
import { ownAddress, shownAddress } from "@av/start-environment";
import { asMachineError, leftRunning, MachineError } from "../errors.js";
import { environment, flag, isObject, matching, oneOf, positiveInteger, secureUrl, text, texts } from "../fields.js";
import { asksForRecordedImage, type ChosenImage } from "../images.js";
import {
  BACKSTOP_MARGIN_SECONDS, DEFAULT_MAX_SECONDS, closeIt, instanceName, NAME_PREFIX, realSleep, REQUEST_TIMEOUT_MS, said, saysMore,
  type Created, type CredentialDestination, type HttpClient, type ProviderDefinition, type Provision, type Provisioner, type ProvisionerDeps, type RentedInstance, type Started, type StopTarget,
} from "../provision.js";

export const RUNPOD_API = "https://api.runpod.io/v2";
/** The variable a person names another API's base URL in; it is also the one asked when the machines file names none. */
export const RUNPOD_API_ENV = "RUNPOD_API_BASE_URL";
const KEY_GOES_TO = { hosts: [new URL(RUNPOD_API).host], environment: RUNPOD_API_ENV } satisfies CredentialDestination;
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
  /**
   * The image's own start command, which the pod runs beside its time limit:
   * a margin past the limit the pod's main process ends, so the pod stops even
   * if nothing is left to delete it. Default /start.sh, the start script of
   * RunPod's images (it starts sshd from PUBLIC_KEY).
   */
  start?: string;
  /** The API's base URL, at RunPod's own host or at the one RUNPOD_API_BASE_URL names in the environment. Recorded in each lease, which is stopped through it. */
  api?: string;
}

/** A GPU type in RunPod's catalog: its list price per GPU and hour, per cloud. */
interface GpuType {
  id?: string;
  price?: { secure?: number; community?: number };
}

interface Pod {
  id?: string;
  name?: string;
  env?: Record<string, string>;
  cost?: number;
  costPerHr?: number;
  dataCenterId?: string;
  desiredStatus?: string;
  status?: string;
  gpu?: { id?: string; vcpuCount?: number };
  ssh?: { direct?: { host?: string; port?: number | string } };
}

/** Where the key is read, in this order. */
const KEY_NAMES = ["Runpod_Api_Key", "RUNPOD_API_KEY"];

/** The key and the variable it came from: `preferred` first (the one a lease recorded), then the usual order. */
function credential(env: Record<string, string | undefined>, preferred?: string): { key: string; name: string } {
  for (const name of preferred && KEY_NAMES.includes(preferred) ? [preferred, ...KEY_NAMES] : KEY_NAMES) {
    const key = env[name];
    if (key) return { key, name };
  }
  throw new MachineError("no-credentials", "no RunPod key in the environment (Runpod_Api_Key or RUNPOD_API_KEY)");
}

/** What a lease records of a RunPod key: a short fingerprint, never the key. */
export function runpodKeyFingerprint(key: string): string {
  return `key:${createHash("sha256").update(key, "utf-8").digest("hex").slice(0, 12)}`;
}

/** An API base the key may be sent to: only `heldBase` makes one, and a request takes nothing else. */
type HeldBase = string & { readonly held: unique symbol };

/** `url` as an https address, or undefined. */
const httpsUrl = (url: string): URL | undefined => {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  return parsed?.protocol === "https:" ? parsed : undefined;
};

/** An address without a slash at its end, nor a user, a query or a fragment. */
const plain = (url: URL) => `${url.origin}${url.pathname}`.replace(/\/+$/, "");
/** An address as a sentence says it. */
const said80 = (address: unknown) => said(shownAddress(address), 80);

/** The API base the person's environment names, or undefined when it names none. */
function environmentBase(env: Record<string, string | undefined>): string | undefined {
  const named = ownAddress(RUNPOD_API_ENV, env);
  if (!named) return undefined;
  const url = httpsUrl(named);
  if (!url) throw new MachineError("host-refused", `${RUNPOD_API_ENV} in the environment must be an https URL (the RunPod key is sent to it), not ${said80(named)}: nothing was asked`);
  return plain(url);
}

/**
 * `named` as a base the key may be sent to: RunPod's own, or the one the
 * environment names, whole (its host, its port and its path). Any other is
 * refused before the key is read, with `where` it is named (a file) and what
 * can be done.
 */
function heldBase(env: Record<string, string | undefined>, named: unknown, where: string, otherwise = ""): HeldBase {
  let theirs: string | undefined;
  try {
    theirs = environmentBase(env);
  } catch (e) {
    throw asMachineError(e, otherwise);
  }
  if (named === undefined) return (theirs ?? RUNPOD_API) as HeldBase;
  const url = typeof named === "string" ? httpsUrl(named) : undefined;
  if (!url) throw new MachineError("host-refused", `${where} names ${typeof named === "string" ? said80(named) : "what is no address"}, and RunPod's API must be an https URL (the key is sent to it): nothing was asked${otherwise}`);
  const base = plain(url);
  if (base !== RUNPOD_API && base !== theirs) {
    throw new MachineError("host-refused", `${where} names ${said80(base)}, and the RunPod key is sent only to ${RUNPOD_API} or to the address ${RUNPOD_API_ENV} names in the environment: nothing was asked${otherwise}`);
  }
  return base as HeldBase;
}

/** A request RunPod did not answer in time: a create's pod may exist all the same. */
class RequestTimedOut extends MachineError {}

/**
 * What RunPod says where it has none of a type to give, word for word, as it
 * comes with a server's error (500): the first by its REST API, as the fake
 * has it and as a user's report of a create quotes it; the second as its
 * GraphQL API's clients quote it.
 */
const NO_STOCK = /\bThere are no instances currently available\b|\bThere are no longer any instances available\b/;
/** The statuses that refuse a create before anything is made: a request that is wrong, and too many of them. A refused key (401, 403) is thrown by `client`. */
const REFUSED = new Set([400, 429]);

/** The variable a pod's create carries, so a create whose answer was lost can be found again. */
const CREATE_MARK = "AV_CREATE";

function client(deps: ProvisionerDeps) {
  const fetch: HttpClient = deps.fetch ?? (globalThis.fetch as unknown as HttpClient);
  const env = deps.env ?? process.env;
  const timeoutMs = deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  /** One request; `using` names the variable whose key to send first (the one the pod was created with). */
  return async (base: HeldBase, method: string, path: string, request: { body?: unknown; signal?: AbortSignal; using?: string | undefined } = {}) => {
    const { body, signal } = request;
    const headers: Record<string, string> = { Authorization: `Bearer ${credential(env, request.using).key}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    // every request has a time of its own (a timer that keeps the process alive while it waits); the caller's signal, when given, cuts it short too
    const timer = new AbortController();
    const timeout = timer.signal;
    const clock = setTimeout(() => timer.abort(new Error(`no answer in ${timeoutMs / 1000} s`)), timeoutMs);
    let status: number;
    let raw: string;
    try {
      const response = await fetch(`${base}${path}`, {
        method,
        headers,
        // the key is for this host alone: a redirect is refused below, never followed
        redirect: "manual",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      status = response.status;
      if (status >= 300 && status < 400) {
        const location = response.headers?.get("location");
        const to = location && URL.canParse(location, base) ? new URL(location, base).host : "an address it did not say";
        throw new MachineError("provider-failed", `RunPod's API at ${new URL(base).host} sent ${method} ${path.split("?")[0]} on to ${to} (${status}): the key is not sent on, and nothing was asked there`);
      }
      raw = await response.text();
    } catch (e) {
      if (timeout.aborted && !signal?.aborted) {
        throw new RequestTimedOut("provider-failed", `RunPod did not answer ${method} ${path.split("?")[0]} in ${timeoutMs / 1000} s`, { cause: e });
      }
      throw e;
    } finally {
      clearTimeout(clock);
    }
    const response = { status };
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
/** A pod's state: v2's `status` (PROVISIONING, STARTING, RUNNING, EXITED, ERROR, TERMINATED); v1's `desiredStatus` only when there is none. */
const stateOf = (pod: Pod | null | undefined) => pod?.status ?? pod?.desiredStatus;
/** Gone: deleted for good, in the one word RunPod documents for it. An EXITED pod still exists (and bills its disk) until it is deleted. */
const ended = (pod: Pod) => pod.status === "TERMINATED";
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
/** The pod an answer about `id` is of, with its state; undefined when it is not one, which says nothing of whether that pod is there. */
const podIn = (json: unknown, id: string): Pod | undefined => (isObject(json) && json.id === id && isText(json.status) && !saysMore(json) ? (json as Pod) : undefined);
type ListedPod = Pod & { id: string };
/**
 * One page of the account's pods, or why the answer is not one: `pods` and
 * `pagination` (`hasNextPage`, and the `nextCursor` to follow), both of which
 * RunPod documents as always there. Anything else does not say which pods
 * there are, and is never "none".
 */
function pageOf(json: unknown): { pods: ListedPod[]; next?: string } | string {
  if (!isObject(json) || !Array.isArray(json.pods)) return "its answer is not a list of pods";
  const pods: unknown[] = json.pods;
  if (!pods.every((pod): pod is ListedPod => isObject(pod) && isText(pod.id))) return "its list has a pod without an id";
  if (saysMore(json)) return "its answer has an error or a message beside its list";
  const { pagination } = json;
  if (!isObject(pagination) || typeof pagination.hasNextPage !== "boolean") return "its list does not say whether it is whole";
  if (isText(pagination.nextCursor)) return { pods, next: pagination.nextCursor };
  return pagination.hasNextPage || pagination.nextCursor ? "its list goes on, and does not say where" : { pods };
}
/** Pages read at most: 1000 pods each. */
const MAX_PAGES = 50;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The place a RunPod image is recorded for: images are pulled from a registry, the same in every data centre. */
export const RUNPOD_IMAGE_PLACE = "runpod";

/** The start script of RunPod's images: it lets PUBLIC_KEY in, starts sshd, and waits. */
export const RUNPOD_START = "/start.sh";

/**
 * The pod's main process: the image's start command in the background and a
 * timer in the foreground. When the timer ends (the limit and the margin), so
 * does the main process, and the pod stops: no GPU is billed, only its disk
 * until it is deleted. A stop (TERM) ends it at once.
 */
export function backstopCommand(start: string, maxSeconds: number): string {
  return [
    "trap 'exit 0' TERM INT",
    `${start} &`,
    `sleep ${Math.ceil(maxSeconds + BACKSTOP_MARGIN_SECONDS)} & wait $!`,
    `echo "av: the time limit (${maxSeconds} s) has passed: this pod stops" >&2`,
  ].join("\n");
}

function podRequest(spec: RunPodProvision, image: string, type: string, machine: string, publicKey: string, maxSeconds: number, mark: string) {
  return {
    name: instanceName(machine),
    image,
    entrypoint: ["/bin/sh", "-c"],
    cmd: [backstopCommand(spec.start ?? RUNPOD_START, maxSeconds)],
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
    env: { ...(spec.env ?? {}), ...(spec.graphics ? { NVIDIA_DRIVER_CAPABILITIES: "all" } : {}), PUBLIC_KEY: publicKey, [CREATE_MARK]: mark },
  };
}

export function runpodProvisioner(deps: ProvisionerDeps = {}): Provisioner {
  const api = client(deps);
  const env = deps.env ?? process.env;
  const sleep = deps.sleep ?? realSleep;
  const log = deps.log ?? (() => undefined);
  /** The API base a block names, else the environment's, else RunPod's. */
  const baseOf = (spec: RunPodProvision) => heldBase(env, spec.api, `${deps.machinesFile ?? "the machines file"} (provision.api)`);

  /** Every pod the account lists at `base`, to the list's last page; or the answer that is no such page: which pods there are is then not known. */
  const allPods = async (base: HeldBase, using?: string): Promise<{ pods: ListedPod[] } | { status: number; detail: string }> => {
    const pods: ListedPod[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const listed = await api(base, "GET", `/pods${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { using });
      if (listed.status !== 200) return { status: listed.status, detail: listed.detail };
      const read = pageOf(listed.json);
      if (typeof read === "string") return { status: listed.status, detail: read };
      pods.push(...read.pods);
      cursor = read.next;
      if (cursor === undefined) return { pods };
    }
    return { status: 0, detail: `more than ${MAX_PAGES} pages of pods` };
  };

  /**
   * Whether the account's list of pods at `base` still shows `id`. A 404 on
   * one pod means gone only when the list, read at the same address, agrees:
   * a wrong address answers 404 to everything.
   */
  const stillListed = async (base: HeldBase, id: string, using?: string): Promise<boolean> => {
    const listed = await allPods(base, using);
    if (!("pods" in listed)) {
      throw new MachineError("stop-unverified", `RunPod answered 404 for pod ${id} at ${base}, and the list of pods could not be read there (${listed.status}${listed.detail ? `: ${listed.detail}` : ""}): check it in RunPod`);
    }
    return listed.pods.some((p) => p.id === id && !ended(p));
  };

  /** The pod a create whose answer was lost made after all: named for the machine, carrying the create's mark. Looked for a few times; else whether the last list could be read. */
  const madeAnyway = async (base: HeldBase, machine: string, mark: string): Promise<Pod | { unlisted: "none" | "not known" }> => {
    let unlisted: "none" | "not known" = "not known";
    for (let i = 0; i < 3; i++) {
      if (i > 0) await sleep(POLL_MS);
      const listed = await allPods(base).catch(() => null);
      const isRead = listed !== null && "pods" in listed;
      const found = isRead ? listed.pods.find((p) => p.name === instanceName(machine) && p.env?.[CREATE_MARK] === mark && !ended(p)) : undefined;
      if (found) return found;
      unlisted = isRead ? "none" : "not known";
    }
    return { unlisted };
  };

  /**
   * The catalog's list price of each GPU type, per pod of the block (per GPU
   * in its cloud × its GPU count), read before anything is created. Empty
   * when the catalog cannot be read: the pod's own price is checked anyway.
   */
  const listPrices = async (base: HeldBase, spec: RunPodProvision): Promise<Map<string, number>> => {
    const prices = new Map<string, number>();
    try {
      const catalog = await api(base, "GET", "/catalog/gpus");
      if (catalog.status !== 200) {
        log(`runpod: the GPU catalog could not be read (${catalog.status}); prices are checked once a pod exists`);
        return prices;
      }
      const cloud = (spec.cloud ?? "SECURE") === "COMMUNITY" ? "community" : "secure";
      for (const gpu of ((catalog.json as { gpus?: GpuType[] } | null)?.gpus ?? [])) {
        const each = Number(gpu.price?.[cloud]);
        if (gpu.id && each > 0) prices.set(gpu.id, Math.round(each * (spec.gpuCount ?? 1) * 10000) / 10000);
      }
    } catch (e) {
      if (e instanceof MachineError && e.code === "no-credentials") throw e;
      log(`runpod: the GPU catalog could not be read (${message(e)}); prices are checked once a pod exists`);
    }
    return prices;
  };

  /** Where a leased pod is asked after, and with which key: refused where that key, or that address, says nothing about it. */
  const reach = async (instance: StopTarget, block: Provision): Promise<{ base: HeldBase; path: string; using?: string }> => {
    const spec = block as RunPodProvision;
    // the address it was created through, as its lease recorded it; the file's only for a lease from before
    const base = instance.endpoint === undefined ? baseOf(spec) : heldBase(
      env, instance.endpoint, `${instance.file ?? `the lease of ${instance.id}`} (endpoint)`,
      `. Pod ${instance.id} may still be running: look for it in RunPod's console and delete it there, then ${closeIt(instance)}; ` +
        `or, if it was made at another address and that address is yours, name it in ${RUNPOD_API_ENV} in the environment and stop it again`,
    );
    const path = `/pods/${encodeURIComponent(instance.id)}`;
    // the key it was created with: its variable first, and refused when the key now is another account's
    const using = instance.credential;
    if (instance.account !== undefined) {
      const now = credential(env, using);
      if (runpodKeyFingerprint(now.key) !== instance.account) {
        // another key: a pod it sees is this account's to delete; one it does not see says nothing (a 404 from another account)
        const seen = await api(base, "GET", path, { using });
        const pod = seen.status === 200 ? podIn(seen.json, instance.id) : undefined;
        if (!pod || ended(pod)) {
          throw new MachineError(
            "wrong-account",
            `RunPod pod ${instance.id} was created with another key (${instance.account}${instance.credential ? `, from ${instance.credential}` : ""}); ` +
              `the key in the environment now (${runpodKeyFingerprint(now.key)}, from ${now.name}) does not see it, which says nothing about whether it still runs: ` +
              `set ${instance.credential ?? "the key variable"} to the key it was created with, and stop it again`,
          );
        }
        log(`runpod: pod ${instance.id} was created with another key of this account; asking with ${now.name}`);
      }
    }
    return { base, path, ...(using !== undefined ? { using } : {}) };
  };

  /** The error of an answer about one pod that does not say whether it is there. */
  const notSaid = (id: string, answer: { status: number; detail: string }, when = "") => new MachineError(
    "stop-unverified", `RunPod did not say whether pod ${id} exists${when} (${answer.status}: ${answer.status === 200 ? "its answer is not about that pod" : answer.detail || "no reason given"}): check it in RunPod`,
  );

  /** Throws for an instance whose lease does not say its account: that the account asked now does not have it is no word on it. */
  const sayAccount = (instance: StopTarget) => {
    if (instance.account !== undefined) return;
    throw new MachineError("stop-unverified", `the lease of RunPod pod ${instance.id} does not say the account it was made in, and the one asked now does not have it, which says nothing about whether it still runs: ` +
      `look for it in RunPod's console, then ${closeIt(instance)}`);
  };

  const exists = async (instance: StopTarget, block: Provision): Promise<boolean> => {
    const { base, path, using } = await reach(instance, block);
    // refused, or an answer that never came, is as one that says nothing of the pod: the list may
    let refusal: MachineError | null = null;
    const pod = await api(base, "GET", path, { using }).catch((e: unknown) => {
      if (e instanceof MachineError && !(e instanceof RequestTimedOut)) refusal = e;
      return { status: 0, json: null as unknown, detail: message(e) };
    });
    if (pod.status === 404) {
      if (await stillListed(base, instance.id, using)) return true;
      sayAccount(instance);
      return false;
    }
    const found = pod.status === 200 ? podIn(pod.json, instance.id) : undefined;
    if (found) return !ended(found);
    // no answer about it: the list may have it all the same, and its absence there is not enough
    if (await stillListed(base, instance.id, using).catch(() => false)) return true;
    throw refusal ?? notSaid(instance.id, pod);
  };

  const stop = async (instance: StopTarget, block: Provision): Promise<void> => {
    const { base, path, using } = await reach(instance, block);
    const deleted = await api(base, "DELETE", path, { using });
    if (deleted.status === 404) {
      if (!(await stillListed(base, instance.id, using))) return sayAccount(instance);
      throw new MachineError("stop-unverified", `RunPod answered 404 to deleting pod ${instance.id} at ${base} but still lists it: check it in RunPod`);
    }
    if (![200, 202, 204].includes(deleted.status)) {
      throw new MachineError("provider-failed", `RunPod did not delete pod ${instance.id} (${deleted.status}${deleted.detail ? `: ${deleted.detail}` : ""})`);
    }
    let last: MachineError | null = null;
    for (let i = 0; i < GONE_TRIES; i++) {
      const pod = await api(base, "GET", path, { using });
      if (pod.status === 404 && !(await stillListed(base, instance.id, using))) return;
      const found = pod.status === 200 ? podIn(pod.json, instance.id) : undefined;
      if (found && ended(found)) return;
      last = found || pod.status === 404
        ? new MachineError("stop-unverified", `RunPod pod ${instance.id} still answers (${pod.status}) after it was deleted: check it in RunPod`)
        : notSaid(instance.id, pod, " after it was asked to delete it");
      await sleep(POLL_MS);
    }
    throw last!;
  };

  return {
    provider: "runpod",
    async start(block, options): Promise<Started> {
      const spec = block as RunPodProvision;
      if (!options.publicKey) throw new MachineError("provider-failed", "a RunPod pod needs the SSH public key to let in (none was given)");
      const base = baseOf(spec);
      const key = credential(env);
      const listed = await listPrices(base, spec);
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
        // the catalog's list price first: a type over the cap is never created (the pod's own price is still checked)
        const list = listed.get(type);
        if (list !== undefined && list > spec.maxPerHour) {
          skipped.push({ what: type, reason: `lists at ${list} $/h, over maxPerHour ${spec.maxPerHour}` });
          log(`runpod: ${type}: lists at ${list} $/h, over maxPerHour ${spec.maxPerHour}; not created`);
          continue;
        }
        // never aborted: a create RunPod accepted names its pod only in the answer; an abort is honoured once it is recorded.
        // Its answer lost, the pod it may have made is looked for by the mark it carries
        const mark = randomUUID();
        let isLate = false;
        let made = await api(base, "POST", "/pods", { body: podRequest(spec, image.id, type, options.machine, options.publicKey, options.maxSeconds ?? DEFAULT_MAX_SECONDS, mark) })
          .catch((e: unknown) => {
            // refused, or never asked; anything else is an answer that was lost
            if (e instanceof MachineError && !(e instanceof RequestTimedOut)) throw e;
            isLate = e instanceof RequestTimedOut;
            return { status: 0, json: null as unknown, detail: message(e) };
          });
        // released only by what is known to refuse, never by an answer that says it was done; no answer, one that names no pod, and any other says nothing of what was made
        const isRefused = REFUSED.has(made.status) || (made.status >= 400 && made.json !== null && NO_STOCK.test(made.detail));
        if (!isRefused && !([200, 201].includes(made.status) && (made.json as Pod | null)?.id)) {
          log(`runpod: ${type}: the answer to its create was lost (${made.status || made.detail}); looking for the pod it may have made`);
          const found = await madeAnyway(base, options.machine, mark);
          if ("unlisted" in found) {
            const wait = isLate ? ` in ${(deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS) / 1000} s` : " in a way that can be read";
            // nothing else is tried: there could be two pods, and one of them on no record
            throw Object.assign(new MachineError("provider-failed", `RunPod did not answer the create of a ${type} pod${wait}, and ${found.unlisted === "none" ? "no pod it made is listed" : "its list of pods could not be read"} (${made.detail || made.status}): ` +
              `check RunPod for a pod named ${instanceName(options.machine)} (leftovers lists one)`), { madeNothing: false });
          }
          made = { status: 201, json: found, detail: "" };
        }
        if (made.status !== 200 && made.status !== 201) {
          priceOnly = false;
          skipped.push({ what: type, reason: `no stock (${made.status}${made.detail ? `: ${made.detail}` : ""})` });
          log(`runpod: ${type}: no stock (${made.status})`);
          continue;
        }
        const pod = made.json as Pod & { id: string };
        const created: Created = {
          id: pod.id, type, pricePerHour: priceOf(pod), ...(pod.dataCenterId ? { region: pod.dataCenterId } : {}), endpoint: base,
          account: runpodKeyFingerprint(key.key), credential: key.name,
        };
        // the price billed is the pod's own (the catalog's is a list price): a refused one lives a few seconds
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
          try {
            // a second try before giving up: a refused pod that is gone lets the next type be tried
            await stop(created, spec).catch(async (first: unknown) => {
              log(`runpod: pod ${pod.id} was not deleted (${message(first)}); trying again`);
              await sleep(POLL_MS);
              await stop(created, spec);
            });
          } catch (stopError) {
            // never lose it: a lease names it (the start's caller tries the delete again, leftovers() finds it)
            let kept = "";
            if (options.onCreated) {
              try {
                await options.onCreated(created);
                kept = "; a lease was written for it";
              } catch (writeError) {
                kept = `; and no lease could be written for it (${message(writeError)})`;
              }
            }
            throw new MachineError("lease-left", `RunPod pod ${pod.id} (${type}) was refused (${refuse}) and could not be deleted (${message(stopError)})${kept}: check it in RunPod`);
          }
          skipped.push({ what: type, reason: refuse });
          continue;
        }
        let leased = false;
        try {
          // inside the try: a lease that cannot be written still deletes the pod
          await options.onCreated?.(created);
          leased = options.onCreated !== undefined;
          log(`runpod: pod ${pod.id}: ${type}, ${pod.gpu?.vcpuCount ?? "?"} vCPU, ${pod.dataCenterId ?? "?"}, ${created.pricePerHour} $/h; waiting for its SSH address`);
          for (let i = 0; i < ADDRESS_TRIES; i++) {
            options.signal?.throwIfAborted();
            const now = await api(base, "GET", `/pods/${encodeURIComponent(pod.id)}`, options.signal ? { signal: options.signal } : {});
            const direct = (now.json as Pod | null)?.ssh?.direct;
            if (direct?.host && direct.port) {
              return { ...created, address: { host: direct.host, port: Number(direct.port), user: spec.user ?? "root" }, image, skipped };
            }
            await sleep(POLL_MS);
          }
          throw new MachineError("provider-failed", `RunPod pod ${pod.id} had no direct SSH address after ${(ADDRESS_TRIES * POLL_MS) / 1000} s; it was deleted`);
        } catch (e) {
          try {
            await stop(created, spec);
          } catch (stopError) {
            throw leftRunning(e, `RunPod pod ${pod.id}`, stopError, `${leased ? "its lease names it" : "no lease names it"}; check it in RunPod`);
          }
          throw e;
        }
      }
      const tried = skipped.map((s) => `${s.what}: ${s.reason}`).join("; ");
      if (priceOnly && skipped.length > 0) throw new MachineError("over-price", `every GPU type costs more than maxPerHour ${spec.maxPerHour}: ${tried}`);
      throw new MachineError("no-capacity", `no GPU type of the list has stock now: ${tried}`);
    },
    stop,
    exists,
    endpoint: (block) => baseOf(block as RunPodProvision),
    async account(_block, using) {
      return runpodKeyFingerprint(credential(env, using).key);
    },
    async list(block, ids = []): Promise<RentedInstance[]> {
      const spec = block as RunPodProvision;
      const listed = await allPods(baseOf(spec));
      if (!("pods" in listed)) throw new MachineError("provider-failed", `RunPod did not list the pods (${listed.status}${listed.detail ? `: ${listed.detail}` : ""})`);
      if (!listed.pods.every((p) => isText(p.name))) throw new MachineError("provider-failed", "RunPod's list has a pod without a name: which are ours is not known");
      return listed.pods
        .filter((p) => (p.name!.startsWith(NAME_PREFIX) || ids.includes(p.id)) && !ended(p))
        .map((p) => ({
          id: p.id,
          ...(p.name!.startsWith(NAME_PREFIX) ? { machine: p.name!.slice(NAME_PREFIX.length) } : {}),
          state: stateOf(p) ?? "unknown",
          ...(p.gpu?.id ? { type: p.gpu.id } : {}),
          ...(p.dataCenterId ? { region: p.dataCenterId } : {}),
          ...(priceOf(p) > 0 ? { pricePerHour: priceOf(p) } : {}),
        }));
    },
  };
}

export const runpod: ProviderDefinition = {
  name: "runpod",
  credentialGoesTo: KEY_GOES_TO,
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
    start: text,
    api: secureUrl,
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
