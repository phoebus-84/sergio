// A rented machine's lease: a file written the moment the provider says the
// machine exists and removed only once the provider says it is gone, so a
// machine left running (a crash, a lost network) is always found again by
// `leftovers`, which also asks each provider for the instances it tagged as
// ours. `withRentedMachine` starts one, runs the work, and always deletes it,
// also on an error or Ctrl-C, reporting what it cost (seconds × price).
//
// The caller names the state directory (the library's .render/leases); this
// package reads no environment for it.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { MachineError } from "./errors.js";
import { findMachine, type Machine, type Machines } from "./file.js";
import { findImage, readImages, readRetiredImages, type ChosenImage, type RetiredImage } from "./images.js";
import { closeIt, DEFAULT_MAX_SECONDS, instanceName, MAX_LEASE_SECONDS, NOT_FOUND_GRACE_MS, realSleep, type Created, type Providers, type ProvisionerDeps, type RentedAddress, type RentedInstance, type Started, type StopTarget } from "./provision.js";
import { provisionerFor } from "./providers.js";
import { sshExec, type Exec } from "./ssh.js";

export interface Lease {
  machine: string;
  provider: string;
  id: string;
  type: string;
  region?: string;
  /** The API base it was created through (RunPod): it is stopped through the same one. */
  endpoint?: string;
  /** The account it was created in (an AWS account id; a fingerprint of the RunPod key, never the key): a stop under another is refused. */
  account?: string;
  /** The credential's name it was created with (an AWS profile; the variable that held the RunPod key): it is stopped with the same one. */
  credential?: string;
  pricePerHour: number;
  /** When the provider said it exists (ISO time): billing runs from about then. */
  started: string;
  /** Who started it: a run, a job id. */
  owner?: string;
  /** Its time limit in seconds: a margin past it, the machine's own backstop ends it. */
  maxSeconds?: number;
  /**
   * What the caller keeps with the machine, as it gave it (`RentOptions.meta`):
   * the studio keeps the budget reservation that pays for it, so whoever stops
   * a machine left running settles its real cost there.
   */
  meta?: Record<string, unknown>;
  /** Set once the provider gave it. */
  address?: RentedAddress;
  /** The image it started from; `stale` when a recorded image's fingerprint is not the one asked for. */
  image?: ChosenImage & { stale?: boolean };
  /** The lease file. */
  file: string;
  /** Why the file does not say which machine it is: one may be running all the same. Its other fields are then its name's, and no price or time of it is known. */
  unreadable?: string;
}

export interface LeaseOptions {
  /** Where leases are kept (the library's .render/leases). */
  stateDir: string;
  deps?: ProvisionerDeps;
  providers?: Providers;
  now?: () => number;
  /** How the caller lets a person close the lease of a machine they saw gone (a command), said where no stop can be made; default: its file deleted. */
  closeIt?: (lease: Lease) => string;
}

export interface RentOptions extends LeaseOptions {
  owner?: string;
  /** Written into the lease as it is (JSON), from the moment the provider says the machine exists. No secrets. */
  meta?: Record<string, unknown>;
  /** The SSH public key the machine lets in; default ~/.ssh/id_ed25519.pub, else id_rsa.pub. */
  publicKey?: string;
  /** Told each time the lease is written: first the moment the provider says the machine exists, before it answers. */
  onLease?: (lease: Lease) => void;
  signal?: AbortSignal;
  /**
   * This installation's prepared images (the library's .render/images.json),
   * used when the block's image is "auto" or absent: the record for the
   * provider, the place and `recipe` (default the machine's name). With
   * `fingerprint`, a recorded image built from something else is reported
   * stale (it is still used: rebuilding or updating it is the caller's call).
   */
  images?: { file: string; recipe?: string; fingerprint?: string };
  /**
   * The most seconds the machine may live: default DEFAULT_MAX_SECONDS (6 h),
   * at most MAX_LEASE_SECONDS (a day). `startRented` gives it to the provider
   * as the machine's own backstop (a margin past it, an AWS instance powers
   * itself off and is deleted, a RunPod pod's main process ends), and records
   * it in the lease; `withRentedMachine` enforces it: past it the work's
   * signal is aborted with `time-limit`, the machine deleted, and the call
   * rejects with `time-limit`.
   */
  maxSeconds?: number;
}

export interface Rented {
  machine: Machine;
  lease: Lease;
  address: RentedAddress;
  started: Started;
}

export interface StopReport {
  seconds: number;
  /** Dollars: seconds × the price per hour the provider charged. */
  cost: number;
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

/** The public key this machine's ssh offers, as RunPod wants it. */
export function defaultPublicKey(home = homedir()): string | undefined {
  for (const name of ["id_ed25519.pub", "id_rsa.pub"]) {
    const file = path.join(home, ".ssh", name);
    if (existsSync(file)) return readFileSync(file, "utf-8").trim();
  }
  return undefined;
}

/** A lease's time limit: the one asked for, or the default; refused when it is not a number of seconds above 0 and at most a day. */
function timeLimit(maxSeconds: number | undefined): number {
  const limit = maxSeconds ?? DEFAULT_MAX_SECONDS;
  if (!(Number.isFinite(limit) && limit > 0 && limit <= MAX_LEASE_SECONDS)) {
    throw new MachineError("time-limit", `maxSeconds must be a number of seconds above 0 and at most ${MAX_LEASE_SECONDS} (a day), not ${String(maxSeconds)}`);
  }
  return limit;
}

/** The rented machine `name`, or why it cannot be rented. */
export function rentedMachine(machines: Machines, name: string): Machine {
  const machine = findMachine(machines, name);
  if (!machine) throw new MachineError("no-machine", `there is no machine "${name}"${machines.file ? ` in ${machines.file}` : ""}`);
  if (!machine.provision) throw new MachineError("not-rented", `${machine.name} is not rented (it has no provision block)`);
  return machine;
}

function writeLease(dir: string, lease: Omit<Lease, "file">): Lease {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${safe(lease.machine)}-${safe(lease.id)}.json`);
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(lease, null, 2)}\n`);
  renameSync(temp, file);
  return { ...lease, file };
}

/**
 * The leases in `stateDir`: machines started and not yet seen gone; none when
 * there is no such folder. A folder that is there and cannot be read throws,
 * and a lease that cannot be is said (`unreadable`): never "none".
 */
export function readLeases(stateDir: string): Lease[] {
  let names: string[];
  try {
    names = readdirSync(stateDir).filter((n) => n.endsWith(".json")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new MachineError("bad-leases", `${stateDir} cannot be read: ${message(e)}`);
  }
  const leases: Lease[] = [];
  for (const name of names) {
    const file = path.join(stateDir, name);
    try {
      const body = JSON.parse(readFileSync(file, "utf-8")) as Omit<Lease, "file"> | null;
      if (typeof body?.id !== "string" || typeof body.provider !== "string") throw new Error("it names no machine");
      const { unreadable: _said, ...lease } = body;
      leases.push({ ...lease, file });
    } catch (e) {
      // its machine was stopped as the folder was read
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      // a lease that cannot be read is still a machine that may be running: report it by its name
      leases.push({ machine: name.replace(/-[^-]*\.json$/, ""), provider: "unknown", id: name.replace(/\.json$/, ""), type: "unknown", pricePerHour: 0, started: "", file, unreadable: message(e) });
    }
  }
  return leases;
}

/**
 * Starts the rented machine `name`: the lease is written as soon as the
 * provider says it exists, and the address added once it has one. A start
 * that fails after that deletes the machine before the error is thrown.
 */
export async function startRented(machines: Machines, name: string, options: RentOptions): Promise<Rented> {
  const machine = rentedMachine(machines, name);
  const maxSeconds = timeLimit(options.maxSeconds);
  const spec = machine.provision!;
  const provisioner = provisionerFor(spec, depsOf(machines, options), options.providers);
  const now = options.now ?? Date.now;
  const publicKey = options.publicKey ?? defaultPublicKey();
  const records = options.images ? readImages(options.images.file) : [];
  const recipe = options.images?.recipe ?? machine.name;
  const imageFor = (place: string) => {
    const found = findImage(records, { provider: spec.provider, place, recipe });
    return found ? { id: found.image, fingerprint: found.fingerprint } : undefined;
  };
  let lease: Lease | null = null;
  const record = (created: Created) => {
    lease = writeLease(options.stateDir, {
      machine: machine.name,
      provider: spec.provider,
      id: created.id,
      type: created.type,
      ...(created.region ? { region: created.region } : {}),
      ...(created.endpoint ? { endpoint: created.endpoint } : {}),
      ...(created.account ? { account: created.account } : {}),
      ...(created.credential ? { credential: created.credential } : {}),
      pricePerHour: created.pricePerHour,
      started: new Date(now()).toISOString(),
      ...(options.owner ? { owner: options.owner } : {}),
      maxSeconds,
      ...(options.meta ? { meta: options.meta } : {}),
    });
    options.onLease?.(lease);
  };
  let started: Started;
  try {
    started = await provisioner.start(spec, {
      machine: machine.name,
      ...(publicKey ? { publicKey } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      maxSeconds,
      onCreated: record,
      imageFor,
    });
  } catch (e) {
    const left = lease as Lease | null;
    if (left) {
      try {
        await provisioner.stop(stopTarget(left, options.closeIt), spec);
        rmSync(left.file, { force: true });
      } catch (stopError) {
        throw new MachineError("lease-left", `${machine.name} did not start (${message(e)}) and could not be deleted (${message(stopError)}); its lease stays in ${left.file}`, { cause: e });
      }
      if (e instanceof MachineError && e.code === "lease-left") {
        // the provider could not delete it, this second try did: nothing is left, and the start's own error is what to say
        const deleted = `; ${machine.name} (${left.id}) was deleted on a second try`;
        const original = e.cause;
        if (original instanceof MachineError) throw new MachineError(original.code, `${original.message}${deleted}`, { cause: original });
        if (original !== undefined) throw new MachineError("provider-failed", `${message(original)}${deleted}`, { cause: original });
        throw new MachineError("provider-failed", `${e.message}; it was deleted on a second try`);
      }
    }
    throw e;
  }
  if (!lease) record(started);
  const { file: _file, ...body } = lease as unknown as Lease;
  const stale = started.image.source === "recorded" && options.images?.fingerprint !== undefined && started.image.fingerprint !== options.images.fingerprint;
  const full = writeLease(options.stateDir, {
    ...body,
    pricePerHour: started.pricePerHour,
    address: started.address,
    image: { ...started.image, ...(stale ? { stale } : {}) },
  });
  options.onLease?.(full);
  return { machine, lease: full, address: started.address, started };
}

/** Deletes a leased machine, waits until the provider says it is gone, removes its lease, and says what it cost. */
export async function stopRented(machines: Machines, lease: Lease, options: LeaseOptions): Promise<StopReport> {
  const machine = rentedMachine(machines, lease.machine);
  const provisioner = provisionerFor(machine.provision!, depsOf(machines, options), options.providers);
  try {
    await provisioner.stop(stopTarget(lease, options.closeIt), machine.provision!);
  } catch (e) {
    if (e instanceof MachineError && e.code === "wrong-account") {
      throw new MachineError(e.code, `${e.message}; its lease stays in ${lease.file} (should the machine be gone already, ${closeIt(stopTarget(lease, options.closeIt))})`, { cause: e });
    }
    throw e;
  }
  forgetLease(lease);
  const seconds = Math.max(0, ((options.now ?? Date.now)() - Date.parse(lease.started)) / 1000);
  return { seconds, cost: (seconds * lease.pricePerHour) / 3600 };
}

/** Whether a leased machine still exists, as its provider says it now: nothing is deleted, and the lease stays. Throws where that cannot be told. */
export async function rentedExists(machines: Machines, lease: Lease, options: LeaseOptions): Promise<boolean> {
  const machine = rentedMachine(machines, lease.machine);
  const provisioner = provisionerFor(machine.provision!, depsOf(machines, options), options.providers);
  if (!provisioner.exists) throw new MachineError("stop-unverified", `${provisioner.provider} cannot say whether ${lease.id} still exists`);
  return provisioner.exists(stopTarget(lease, options.closeIt), machine.provision!);
}

/** What a provider is made with: the caller's, and the file the machines are from. */
const depsOf = (machines: Machines, options: LeaseOptions): ProvisionerDeps => ({ ...options.deps, ...(machines.file ? { machinesFile: machines.file } : {}) });

/** What a provider needs to stop a leased machine. */
function stopTarget(lease: Lease, close?: (lease: Lease) => string): StopTarget {
  return {
    id: lease.id,
    file: lease.file,
    ...(close ? { close: close(lease) } : {}),
    ...(lease.region ? { region: lease.region } : {}),
    ...(lease.endpoint ? { endpoint: lease.endpoint } : {}),
    ...(lease.started ? { started: lease.started } : {}),
    ...(lease.account ? { account: lease.account } : {}),
    ...(lease.credential ? { credential: lease.credential } : {}),
  };
}

/** Takes a lease away, with the known-hosts file of its machine: once the machine is seen gone. */
export function forgetLease(lease: Lease): void {
  rmSync(lease.file, { force: true });
  rmSync(knownHostsFile(lease), { force: true });
}

/** The known-hosts file a lease's ssh uses: a new machine, a new file. */
export function knownHostsFile(lease: Lease): string {
  return lease.file.replace(/\.json$/, ".known_hosts");
}

/**
 * What its provider's list says of a lease's machine: it is in it; it is
 * absent, from a whole list of the very account and place it was made in, and
 * it is old enough to be listed; or anything else, and then that it may still
 * run is all that is known.
 */
export type Seen = "listed" | "absent" | "not-known";

export interface Leftovers {
  /** Leases still on disk: machines started and not seen gone. */
  leases: (Lease & { seen: Seen; /** Why it is not known. */ unseen?: string })[];
  /** What the providers list as ours and still alive; `leased` when a lease names it. */
  instances: (RentedInstance & { provider: string; leased: boolean })[];
  /** Prepared images retired and not yet shown deleted (they still bill): with `images`, the record's retired list. */
  images: RetiredImage[];
  /** Providers that could not be asked, and why. */
  problems: string[];
  /** The rented machines of the file whose provider gave no list that can be read: what runs there is not known, and never "none". */
  unasked: string[];
}

/** Every rented machine that may still be running: by lease, and by what each provider lists as ours; with `images`, the prepared images retired and not yet deleted. */
export async function leftovers(machines: Machines, options: LeaseOptions & { images?: string }): Promise<Leftovers> {
  const problems: string[] = [];
  let leases: Lease[] = [];
  try {
    leases = readLeases(options.stateDir);
  } catch (e) {
    problems.push(message(e));
  }
  let images: RetiredImage[] = [];
  try {
    images = options.images ? readRetiredImages(options.images) : [];
  } catch (e) {
    problems.push(`${options.images}: ${message(e)}`);
  }
  const instances: Leftovers["instances"] = [];
  const unasked: string[] = [];
  /** Each listing by its key: the address it was asked at and the account it is of, where its provider has them; or null, where no list was read. */
  const asked = new Map<string, Listing | null>();
  // one listing per provider, place and address: two machines of one account in one region list the same instances
  const listingOf = (provision: NonNullable<Machine["provision"]>) =>
    JSON.stringify([provision.provider, provision.region ?? null, provision.regions ?? null, provision.profile ?? null, provision.api ?? null]);
  for (const machine of machines.machines) {
    if (!machine.provision) continue;
    const key = listingOf(machine.provision);
    if (asked.has(key)) {
      if (!asked.get(key)) unasked.push(machine.name);
      continue;
    }
    try {
      const provisioner = provisionerFor(machine.provision, depsOf(machines, options), options.providers);
      for (const i of await provisioner.list(machine.provision, leases.filter((l) => l.provider === machine.provision!.provider).map((l) => l.id))) {
        if (instances.some((x) => x.provider === machine.provision!.provider && x.id === i.id)) continue;
        instances.push({ ...i, provider: machine.provision.provider, leased: leases.some((l) => l.provider === machine.provision!.provider && l.id === i.id) });
      }
      const endpoint = provisioner.endpoint?.(machine.provision);
      const account = provisioner.account ? { account: await provisioner.account(machine.provision).catch(() => undefined) } : {};
      asked.set(key, { ...account, ...(endpoint === undefined ? {} : { endpoint }) });
    } catch (e) {
      asked.set(key, null);
      unasked.push(machine.name);
      problems.push(`${machine.name} (${machine.provision.provider}): ${message(e)}`);
    }
  }
  // a lease of another account than the environment's now: its machine is in no list above, and cannot be stopped from here
  const accounts = new Map<string, Promise<string | undefined>>();
  /** The leases no list has, and why that does not say that they are gone, where it does not. */
  const unlisted = new Map<Lease, string | null>();
  const now = (options.now ?? options.deps?.now ?? Date.now)();
  for (const lease of leases) {
    if (instances.some((i) => i.provider === lease.provider && i.id === lease.id)) continue;
    const machine = findMachine(machines, lease.machine);
    if (!machine?.provision || machine.provision.provider !== lease.provider) {
      unlisted.set(lease, "the machines file no longer has its machine");
      continue;
    }
    unlisted.set(lease, whyNotKnown(asked.get(listingOf(machine.provision)) ?? null, machine.provision, lease, now));
    if (!lease.account) continue;
    const key = JSON.stringify([machine.provision.provider, machine.provision.profile ?? null, lease.credential ?? null]);
    if (!accounts.has(key)) {
      const provisioner = provisionerFor(machine.provision, depsOf(machines, options), options.providers);
      accounts.set(key, provisioner.account ? provisioner.account(machine.provision, lease.credential).catch(() => undefined) : Promise.resolve(undefined));
    }
    const here = await accounts.get(key)!;
    if (here !== undefined && here !== lease.account) {
      problems.push(`${lease.machine} (${lease.provider} ${lease.id}): made in another account (${lease.account}) than the one the environment points at now (${here}): ` +
        `it is in no list above; point the environment at its account to see or stop it`);
    }
  }
  return {
    leases: leases.map((lease) => {
      const why = unlisted.get(lease);
      return { ...lease, ...(why === undefined ? { seen: "listed" as const } : why === null ? { seen: "absent" as const } : { seen: "not-known" as const, unseen: why }) };
    }),
    instances, images, problems, unasked,
  };
}

/** A whole list a provider gave: the address it was asked at, and the account it is of (`account` there and undefined: it cannot be read; not there: the provider has none). */
interface Listing {
  endpoint?: string;
  account?: string | undefined;
}

/** Why a lease's machine not being in a list does not say that it is gone; null where it does. */
function whyNotKnown(list: Listing | null, block: NonNullable<Machine["provision"]>, lease: Lease, now: number): string | null {
  if (!list) return "its provider gave no list that can be read";
  if ("account" in list) {
    if (!lease.account) return "its lease does not say the account it was made in";
    if (list.account === undefined) return "whose account listed it is not known";
    if (list.account !== lease.account) return "listed with another account than its lease's";
  }
  if (list.endpoint !== undefined && list.endpoint !== lease.endpoint) return "the list is of another address than its lease's";
  const regions = (block.regions ?? (block.region ? [block.region] : undefined)) as string[] | undefined;
  if (regions && !(lease.region && regions.includes(lease.region))) return lease.region ? `${lease.region}, where it was made, is not listed` : "its lease does not say the region it was made in";
  const age = now - Date.parse(lease.started);
  if (!(age >= 0)) return "its lease does not say when it was started";
  return age < NOT_FOUND_GRACE_MS ? "it is too young to be listed" : null;
}

/** What the work gets: the machine, its address, an Exec that reaches it, and a signal aborted on Ctrl-C. */
export interface RentedSession extends Rented {
  /** `user@host`, for `exec`. */
  destination: string;
  exec: Exec;
  signal: AbortSignal;
  /**
   * Runs a step that must not be cut short: a create whose answer is the
   * only place an id is said, and the record of that id. A signal, the time
   * limit or `stopOpenLeases` waits for it (`holdWaitSeconds` at most) before
   * deleting the machine; the step still sees the work's signal aborted.
   */
  hold<R>(step: () => Promise<R>): Promise<R>;
}

export interface SignalSource {
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  off(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  listenerCount(signal: NodeJS.Signals): number;
}

export interface WithRentedOptions extends RentOptions {
  /** The Exec for the machine's address; default ssh with the lease's port and its own known-hosts file. */
  ssh?: (address: RentedAddress, lease: Lease) => Exec;
  /**
   * Wait until `true` runs over SSH before the work: up to `sshTries` tries,
   * `sshIntervalMs` apart, and no longer than `sshWaitSeconds` in all.
   * Default 100 tries, 3 s, 600 s; 0 tries skips it.
   */
  sshTries?: number;
  sshIntervalMs?: number;
  sshWaitSeconds?: number;
  /** Where Ctrl-C and termination come from; default the process. */
  signals?: SignalSource;
  /** Called after the machine is deleted on a signal nobody else listens to; default process.exit. */
  exit?: (code: number) => void;
  /**
   * Told, before the process exits on a signal, what may still be running
   * and how to stop it (a delete that failed, a second signal that leaves
   * before the delete is done): it would otherwise die with the process.
   * Default: a line on stderr.
   */
  report?: (line: string) => void;
  /** Told the cost once the machine is gone. */
  onStopped?: (report: StopReport & { lease: Lease }) => void;
  /** The most a stop waits for a create in flight (the start's, or a step the work holds) before deleting the machine; default 120. */
  holdWaitSeconds?: number;
}

const SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
const exitCode = (signal: NodeJS.Signals) => (signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143);
/** An error that only says the work was stopped as asked: nothing to report. */
const quiet = (e: unknown) => (e instanceof MachineError && e.code === "interrupted") || (e instanceof Error && e.name === "AbortError");

/** A machine this process rented with `withRentedMachine` and has not shown deleted yet, and how to stop it. */
interface OpenLease {
  machine: string;
  lease(): Lease | null;
  stop(reason: MachineError): Promise<void>;
}
const OPEN = new Set<OpenLease>();

/** What `stopOpenLeases` did with one machine. */
export interface ClosedLease {
  /** The machine of the file. */
  machine: string;
  /** Its lease, when it had one. */
  provider?: string;
  id?: string;
  file?: string;
  /** Shown deleted (or never made). */
  stopped: boolean;
  /** Why not: what may still run, and its lease. */
  problem?: string;
}

/**
 * Stops every machine this process rented with `withRentedMachine` and has
 * not yet deleted, all at once: aborts each one's work with `reason`, waits
 * for a create in flight, deletes the machine and removes its lease. For a
 * process about to end (an MCP server closing, a session shutting down):
 * await it before exiting. It never exits the process itself; each
 * `withRentedMachine` it stops rejects with `interrupted`.
 */
export async function stopOpenLeases(reason: string): Promise<ClosedLease[]> {
  return Promise.all([...OPEN].map(async (open): Promise<ClosedLease> => {
    const named = () => {
      const lease = open.lease();
      return { machine: open.machine, ...(lease ? { provider: lease.provider, id: lease.id, file: lease.file } : {}) };
    };
    try {
      await open.stop(new MachineError("interrupted", `${reason}: deleting ${open.machine}`));
      return { ...named(), stopped: true };
    } catch (e) {
      return { ...named(), stopped: false, problem: message(e) };
    }
  }));
}

/**
 * Starts the rented machine `name`, runs `work` on it, and deletes it
 * whatever happens: on success, on a throw, on Ctrl-C or termination (the
 * work's signal is aborted and the machine deleted at once; then, if nothing
 * else listens to that signal, the process exits as it would have; a second
 * signal leaves at once, saying what may still run), past `maxSeconds` (the
 * work's signal is aborted, the machine deleted at once, and the call rejects
 * with `time-limit` without waiting for work that ignores its signal), and on
 * `stopOpenLeases` (likewise, rejecting with `interrupted`). A create in
 * flight (the start's, a step the work holds) is let finish first. A machine
 * that cannot be shown gone is an error naming its lease, never silence: also
 * when the process is about to exit on a signal.
 */
export async function withRentedMachine<T>(
  machines: Machines,
  name: string,
  work: (session: RentedSession) => Promise<T>,
  options: WithRentedOptions,
): Promise<{ result: T } & StopReport & { lease: Lease }> {
  const maxSeconds = timeLimit(options.maxSeconds);
  const signals = options.signals ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const report = options.report ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const now = options.now ?? Date.now;
  const holdWaitMs = (options.holdWaitSeconds ?? 120) * 1000;
  const controller = new AbortController();
  const outer = options.signal;
  const onOuter = () => controller.abort(outer?.reason);
  outer?.addEventListener("abort", onOuter, { once: true });
  if (outer?.aborted) controller.abort(outer.reason);

  let rented: Rented | null = null;
  /** The lease as soon as it is written, before the machine answers. */
  let written: Lease | null = null;
  const leaseNow = (): Lease | null => (rented as Rented | null)?.lease ?? written;
  let stopping: Promise<StopReport> | null = null;
  const stopOnce = () => (stopping ??= stopRented(machines, rented!.lease, options).then((stopped) => {
    options.onStopped?.({ ...stopped, lease: rented!.lease });
    return stopped;
  }));
  const leaseLeft = (cause: unknown, stopError: unknown) => new MachineError(
    "lease-left",
    `${cause === null ? "" : `${message(cause)}; and `}${name} (${(rented as Rented).lease.id}) could not be shown deleted: ${message(stopError)}; its lease stays in ${(rented as Rented).lease.file}`,
  );

  // a create in flight (the start, a step the work holds) is let finish before the machine goes, so what it made is recorded
  let starting: Promise<Rented> | null = null;
  const holds = new Set<Promise<void>>();
  const hold = async <R>(step: () => Promise<R>): Promise<R> => {
    let release: () => void = () => undefined;
    const marker = new Promise<void>((r) => (release = r));
    holds.add(marker);
    try {
      return await step();
    } finally {
      holds.delete(marker);
      release();
    }
  };
  const settle = async () => {
    const pending = [...holds, ...(starting ? [starting] : [])].map((p) => p.then(() => undefined, () => undefined));
    if (pending.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(pending), new Promise<void>((r) => (timer = setTimeout(r, holdWaitMs)))]);
    clearTimeout(timer);
  };
  let stoppingNow: Promise<void> | null = null;
  /**
   * Aborts the work, lets a create in flight finish, and deletes the machine:
   * on a signal, the time limit, stopOpenLeases or a failure. Rejects with
   * the start's own failure (when it never gave a machine), or the stop's.
   */
  const stopNow = (reason: unknown) => (stoppingNow ??= (async () => {
    if (!controller.signal.aborted) controller.abort(reason);
    await settle();
    if (!rented && starting) {
      // the start was cut short: it deleted what it made, or says why it could not
      const failed = await starting.then(() => null, (e: unknown) => e);
      if (failed !== null && !quiet(failed)) throw failed;
    }
    if (rented) await stopOnce();
  })());

  // the call itself rejects at once on the time limit or stopOpenLeases, without waiting for work that ignores its signal
  let onCut: (e: MachineError) => void = () => undefined;
  const cut = new Promise<never>((_, reject) => (onCut = reject));
  cut.catch(() => undefined);
  const inTime = <R>(step: Promise<R>): Promise<R> => Promise.race([step, cut]);

  let caught: NodeJS.Signals | null = null;
  let exited = false;
  const unhook = () => {
    for (const s of SIGNALS) signals.off(s, onSignal);
  };
  /** On a signal: unhook, say what may still run, and exit as the process would have (unless someone else listens). */
  const leave = (failure: unknown) => {
    if (!caught || exited) return;
    exited = true;
    unhook();
    if (signals.listenerCount(caught) === 0) {
      if (failure !== null && failure !== undefined && !quiet(failure)) report(`${caught}: ${message(failure)}`);
      exit(exitCode(caught));
    }
  };
  /** What a second signal leaves behind, and how to stop it. */
  const leftBehind = () => {
    const lease = leaseNow();
    if (lease) {
      return `leaving while ${name} (${lease.provider} ${lease.id}) is being deleted: it may still be running; its lease is ${lease.file}: ` +
        `stop that lease later, or delete ${lease.id} in ${lease.provider}'s console`;
    }
    return starting
      ? `leaving while ${name} is being created: if it was made, no lease names it yet; look for an instance named ${instanceName(name)} in its provider (leftovers lists it)`
      : `leaving; ${name} was not started`;
  };
  function onSignal(signal: NodeJS.Signals) {
    if (caught) {
      // a second signal: no more waiting on the provider; leave now, saying what may still run
      if (exited) return;
      exited = true;
      unhook();
      if (signals.listenerCount(signal) === 0) {
        report(`${signal} again: ${leftBehind()}`);
        exit(exitCode(signal));
      }
      return;
    }
    caught = signal;
    // the work may not listen to its signal: the machine goes now, not when the work returns
    stopNow(new MachineError("interrupted", `${signal}: deleting ${name}`)).then(
      () => leave(null),
      (e: unknown) => leave(rented ? leaseLeft(null, e) : e),
    );
  }
  for (const s of SIGNALS) signals.on(s, onSignal);

  const open: OpenLease = {
    machine: name,
    lease: leaseNow,
    stop: async (reason) => {
      onCut(reason);
      try {
        await stopNow(reason);
        OPEN.delete(open);
      } catch (e) {
        throw rented ? leaseLeft(null, e) : e;
      }
    },
  };
  OPEN.add(open);

  // the time limit: aborts the work and deletes the machine at once, like a signal, but the call rejects
  let timedOut: MachineError | null = null;
  const timer = setTimeout(() => {
    timedOut = new MachineError("time-limit", `${name} ran past maxSeconds (${maxSeconds} s): its work was stopped and the machine deleted`);
    onCut(timedOut);
    stopNow(timedOut).catch(() => undefined);
  }, maxSeconds * 1000);
  // not unref'd: while a machine is rented the limit must fire, even when nothing else keeps the process alive
  // (work waiting on a remote answer has no handle of its own); the finally below clears it

  let failure: unknown = null;
  try {
    // not raced: a start the limit (or a signal) aborts deletes what it made before it throws
    starting = startRented(machines, name, {
      ...options,
      maxSeconds,
      signal: controller.signal,
      onLease: (lease) => {
        written = lease;
        options.onLease?.(lease);
      },
    }).then((r) => (rented = r));
    rented = await starting;
    const destination = `${rented.address.user}@${rented.address.host}`;
    const exec = options.ssh
      ? options.ssh(rented.address, rented.lease)
      : sshExec({ port: rented.address.port, knownHostsFile: knownHostsFile(rented.lease), connectTimeoutSeconds: 20 });
    const tries = options.sshTries ?? 100;
    const until = now() + (options.sshWaitSeconds ?? 600) * 1000;
    for (let i = 0; i < tries; i++) {
      controller.signal.throwIfAborted();
      const answer = await exec(destination, "true", { signal: controller.signal }).catch(() => ({ code: 255 }));
      if (answer.code === 0) break;
      if (i === tries - 1 || now() >= until) {
        throw new MachineError("provider-failed", `${name} (${rented.lease.id}) did not answer over SSH at ${destination}:${rented.address.port}${now() >= until ? ` in ${options.sshWaitSeconds ?? 600} s` : ""}`);
      }
      await (options.deps?.sleep ?? realSleep)(options.sshIntervalMs ?? 3000);
    }
    const result = await inTime(work({ ...rented, destination, exec, signal: controller.signal, hold }));
    if (timedOut) throw timedOut;
    const stopped = await stopOnce();
    return { result, ...stopped, lease: rented.lease };
  } catch (e) {
    // past the limit, whatever the work threw on its aborted signal, the reason is the limit (a machine left running says more)
    const cause = timedOut && !(e instanceof MachineError && e.code === "lease-left") ? timedOut : e;
    // The limit that passes while a start fails does not hide that it may have made a machine.
    if (cause !== e && e instanceof MachineError && e.madeNothing === false) (cause as MachineError).madeNothing = false;
    failure = cause;
    if (rented) {
      try {
        await stopNow(cause);
      } catch (stopError) {
        failure = leaseLeft(cause, stopError);
        throw failure;
      }
    }
    throw cause;
  } finally {
    clearTimeout(timer);
    OPEN.delete(open);
    outer?.removeEventListener("abort", onOuter);
    if (caught) leave(failure);
    else unhook();
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
