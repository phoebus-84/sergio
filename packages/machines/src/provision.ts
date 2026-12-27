// Rented machines (ADR-0060): a machine of the file with a `provision` block
// has no address until a provider starts it, costs money every second it
// lives, and is deleted when its work is done. A provider is one module behind
// the `Provisioner` interface, registered by name in providers.ts; the file's
// `provider` names it and the rest of the block is that provider's data.
//
// Credentials come from the environment (or, for AWS, the CLI's own profile),
// never from the file, and are never written to a log or an error.

import { spawn } from "node:child_process";
import { MachineError } from "./errors.js";
import { isObject, keys, positive, type Check } from "./fields.js";
import type { ChosenImage } from "./images.js";

/** A machine's provision block: the provider's name and its data. */
export interface Provision {
  provider: string;
  /** The most it may cost, in dollars per hour. Required: a start above it is refused. */
  maxPerHour: number;
  [field: string]: unknown;
}

/** How SSH reaches a started machine. */
export interface RentedAddress {
  host: string;
  port: number;
  user: string;
}

/** What a provider created, as soon as it exists (before it answers). */
export interface Created {
  /** The provider's id for it. */
  id: string;
  /** The type it is (a GPU type, an instance type). */
  type: string;
  /** Dollars per hour, as the provider charges it. */
  pricePerHour: number;
  /** Where it runs: a data centre, or region/zone. Needed again to stop it. */
  region?: string;
  /**
   * The API base it was created through, when the provider has one (RunPod):
   * recorded in the lease and used to stop it, so an edited or mistyped
   * `api` in the file never makes a stop "succeed" on a 404 from elsewhere.
   */
  endpoint?: string;
  /**
   * The account it was created in, as the provider can tell it again: an AWS
   * account id, a fingerprint of the RunPod key. Never a secret. Recorded in
   * the lease: a stop under another account is refused (`wrong-account`),
   * since that account's "not found" says nothing about this machine.
   */
  account?: string;
  /** The name of the credential it was created with (an AWS profile; the variable that held the RunPod key): it is stopped with the same one. */
  credential?: string;
}

/** What a stop needs: the provider's id and what the lease recorded about it. */
export interface StopTarget {
  id: string;
  region?: string;
  endpoint?: string;
  /** The lease's file, to name in what is refused of it. */
  file?: string;
  /** What the person does once they have seen the machine gone, when no stop can: said in what is refused of it. */
  close?: string;
  /** When it was created (ISO time), when known: a provider may not see an instance it just created (AWS). */
  started?: string;
  /** The account and credential it was created with (`Created`), when the lease recorded them. */
  account?: string;
  credential?: string;
}

/** How a person closes the lease of a machine they saw gone: the caller's way, else its file deleted. */
export const closeIt = (instance: StopTarget): string => instance.close ?? `delete ${instance.file ?? "its lease"}`;

export interface Started extends Created {
  address: RentedAddress;
  /** The image it started from, and whether it was declared, this installation's, or the provider's base (then the role installs at start). */
  image: ChosenImage;
  /** What was tried before it, and why each was passed over. */
  skipped: { what: string; reason: string }[];
}

/** An instance a provider lists as ours (tagged or named by us), not yet gone. */
export interface RentedInstance {
  id: string;
  /** The machine of the file it was started for, when the provider recorded it. */
  machine?: string;
  type?: string;
  region?: string;
  state: string;
  pricePerHour?: number;
}

/** A price the provider quotes now, for a type in a place. */
export interface PriceQuote {
  type: string;
  region: string;
  pricePerHour: number;
}

export interface StartOptions {
  /** The machine of the file: names and tags the instance, so leftovers can be found. */
  machine: string;
  /** The SSH public key the machine lets in (RunPod passes it as PUBLIC_KEY). */
  publicKey?: string;
  /**
   * Aborts the start. A create request already sent is never cut short (its
   * answer holds the id): the instance is recorded, then deleted.
   */
  signal?: AbortSignal;
  /** Called the moment the instance exists, before waiting for its address: write the lease here. */
  onCreated?: (created: Created) => void | Promise<void>;
  /**
   * The most seconds the machine is meant to live; default
   * DEFAULT_MAX_SECONDS. Every provider gives the machine a backstop of its
   * own, BACKSTOP_MARGIN_SECONDS later, that ends it even if the process that
   * should delete it died: AWS powers the instance off (so terminates it);
   * a RunPod pod's main process ends (the pod stops: no GPU billed, only its
   * disk until it is deleted).
   */
  maxSeconds?: number;
  /**
   * This installation's prepared image for a place (an AWS region; "runpod"),
   * asked when the block's `image` is absent or "auto". Undefined: start from
   * the base image.
   */
  imageFor?: (place: string) => { id: string; fingerprint?: string } | undefined;
}

export interface Provisioner {
  readonly provider: string;
  /**
   * Starts one machine: the types (and zones) in the block's order, within
   * `maxPerHour`. Resolves once it has an SSH address; an instance created
   * but never reachable is deleted before the error is thrown.
   */
  start(spec: Provision, options: StartOptions): Promise<Started>;
  /** Deletes it, disk included, and resolves only once the provider says it is gone. */
  stop(instance: StopTarget, spec: Provision): Promise<void>;
  /**
   * Whether it still exists, asked as `stop` asks and deleting nothing: false
   * only where `stop` would believe it gone. Throws where that cannot be told
   * (another address, another account, no answer, one that is not what the
   * provider documents), and true only where a whole answer says that it is.
   */
  exists?(instance: StopTarget, spec: Provision): Promise<boolean>;
  /**
   * The instances this package started (by tag or name) that still exist:
   * every one, or it throws. An answer that is not the whole list its provider
   * documents is never "none". `ids` are listed too where they are there,
   * whatever they are named or tagged now.
   */
  list(spec: Provision, ids?: readonly string[]): Promise<RentedInstance[]>;
  /** The API base `list` asks for this block, as `Created.endpoint` says it, when the provider has one. */
  endpoint?(spec: Provision): string;
  /** Today's prices for the block's types, where the provider can say without starting anything. */
  prices?(spec: Provision): Promise<PriceQuote[]>;
  /**
   * The account the environment points at now, as `Created.account` says it,
   * through the named credential when given (a lease's); undefined when it
   * cannot be read.
   */
  account?(spec: Provision, credential?: string): Promise<string | undefined>;
}

/** A subset of fetch: what the providers call. */
export type HttpClient = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: "manual" }) => Promise<{ status: number; headers?: { get(name: string): string | null }; text(): Promise<string> }>;

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
  /** It ran past the runner's `timeoutMs` and was stopped: its answer, if any, is lost. */
  timedOut?: boolean;
}

/** Runs a program with arguments (no shell); `timeoutMs` stops it past that time (the result says `timedOut`). */
export type CommandRunner = (program: string, args: string[], options?: { signal?: AbortSignal; timeoutMs?: number }) => Promise<CommandResult>;

export interface ProvisionerDeps {
  fetch?: HttpClient;
  run?: CommandRunner;
  /** The machines file the block is from, to name in what is refused of it. */
  machinesFile?: string;
  /** Where credentials are read; default process.env. */
  env?: Record<string, string | undefined>;
  sleep?: (ms: number) => Promise<void>;
  /** The clock, in ms; default Date.now. */
  now?: () => number;
  /** Progress lines. Never given a credential. */
  log?: (line: string) => void;
  /**
   * How long one request to a provider may take before it is given up;
   * default REQUEST_TIMEOUT_MS. A create that runs out of time is looked for
   * (RunPod: by a mark it carries; AWS: asked again with its client token),
   * never sent twice blind.
   */
  requestTimeoutMs?: number;
}

/** How long one request to a provider may take: a minute (the AWS CLI's own retries make two). */
export const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Where a provider's credential is sent: to `hosts`, and to the one a person
 * names in the `environment` variable, never to one a machines file, a lease
 * or another file of the library names besides; or by a `program` of the
 * provider's, with its own credentials and to its own addresses.
 */
export type CredentialDestination = { hosts: readonly string[]; environment?: string } | { program: string };

export interface ProviderDefinition {
  name: string;
  /** Where its credential goes. The provider holds it to that before it asks anything. */
  credentialGoesTo: CredentialDestination;
  /** Every field the block may have besides `provider`, with its check. */
  fields: Record<string, Check>;
  required: string[];
  /** Rules across fields; each problem relative to the block. */
  check?: (block: Record<string, unknown>) => string[];
  create(deps: ProvisionerDeps): Provisioner;
}

export type Providers = Readonly<Record<string, ProviderDefinition>>;

/** The time limit of a machine whose caller names none: 6 hours. */
export const DEFAULT_MAX_SECONDS = 6 * 3600;
/** The longest time limit a machine may have: a day (a timer past about 24.8 days would fire at once). */
export const MAX_LEASE_SECONDS = 24 * 3600;
/**
 * How long after its time limit a machine's own backstop ends it. The
 * process deletes it at the limit; the backstop only acts when nothing is
 * left to (the process died, the network went).
 */
export const BACKSTOP_MARGIN_SECONDS = 15 * 60;

/**
 * A provider may not know yet an instance it just made (EC2 documents it): its
 * absence counts only for one older than this, or that went unseen this long.
 */
export const NOT_FOUND_GRACE_MS = 120_000;

/** Whether an answer has an error or a message beside what it says: it is then not the whole answer its provider documents, and nothing of it is believed. */
export const saysMore = (answer: Record<string, unknown>): boolean =>
  Object.entries(answer).some(([key, value]) => Boolean(value) && /^(errors?|details?|messages?)$/i.test(key));

/** The prefix of every instance name this package gives, so a provider's list can tell ours apart. */
export const NAME_PREFIX = "av-";
/** The AWS tag (and RunPod name) that records the machine an instance was started for. */
export const MACHINE_TAG = "av-machine";

export function instanceName(machine: string): string {
  return `${NAME_PREFIX}${machine}`;
}

/** The problems of a machine's provision block, each with its path. */
export function checkProvision(raw: unknown, at: string, providers: Providers): string[] {
  if (!isObject(raw)) return [`${at}: not an object`];
  const name = raw.provider;
  if (typeof name !== "string" || !providers[name]) {
    return [`${at}.provider: ${typeof name === "string" ? `${name} is not a provider` : "required"} (${Object.keys(providers).join(", ")})`];
  }
  const definition = providers[name]!;
  const fields: Record<string, Check> = { maxPerHour: positive, ...definition.fields };
  const problems: string[] = [];
  for (const k of keys(raw)) {
    if (k === "provider") continue;
    const check = fields[k];
    if (!check) {
      problems.push(`${at}.${k}: unknown field for ${name} (${Object.keys(fields).join(", ")})`);
      continue;
    }
    const wrong = check(raw[k]);
    if (wrong) problems.push(`${at}.${k}: ${wrong}`);
  }
  for (const k of new Set(["maxPerHour", ...definition.required])) if (raw[k] === undefined) problems.push(`${at}.${k}: required`);
  if (problems.length === 0 && definition.check) problems.push(...definition.check(raw).map((p) => `${at}${p.startsWith(".") ? "" : ": "}${p}`));
  return problems;
}

/**
 * A CommandRunner that spawns the program, without a shell, in a process
 * group of its own: a terminal's Ctrl-C goes to the foreground group, and a
 * create in flight (run-instances, create-image) must finish and be recorded,
 * not die with its answer. Only the signal given, or `timeoutMs`, stops it.
 */
export const runCommand: CommandRunner = (program, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: true, ...(options.signal ? { signal: options.signal } : {}) });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  const timer = options.timeoutMs === undefined ? null : setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 2000).unref();
  }, options.timeoutMs);
  child.stdout.setEncoding("utf-8").on("data", (s: string) => (stdout += s));
  child.stderr.setEncoding("utf-8").on("data", (s: string) => (stderr += s));
  child.on("error", (e) => {
    if (timer) clearTimeout(timer);
    reject(new MachineError("provider-failed", `${program} could not run: ${e.message}`));
  });
  child.on("close", (code) => {
    if (timer) clearTimeout(timer);
    resolve({ code: code ?? 1, stdout, stderr, ...(timedOut ? { timedOut } : {}) });
  });
});

export const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The first line of a provider's error that says something, never a credential (we never put one in a command). */
export function said(text: string, max = 300): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
