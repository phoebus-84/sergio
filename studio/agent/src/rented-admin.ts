// ---------------------------------------------------------------------------
// The operator's rented machines: leases, leftovers, prepared images (ADR-0060)
// ---------------------------------------------------------------------------
// What `sergio machines` does (studio/agent/cli/machines.ts), as plain
// functions of the library root: no Pi, no tool schema. Listing and stopping
// leases, settling leftovers, building and deleting prepared images is the
// operator's maintenance, not film production, so the agent has no tool for
// it. Its one line is rentedNotice, which pva_budget_status adds when a
// machine needs the operator: it reads the leases, the unsettled stops and
// the images record, never a provider, and names the command to run.
//
// A start writes a lease in the library's .render/leases and a stop removes
// it once the provider says the machine is gone, so a run that died (a
// crash, a lost network) leaves a lease. listRented shows the leases (each
// with whether the process that rented it still runs, from the process its
// lease names), every instance the providers list as ours, the stops whose
// cost is not settled, and per rented machine with the remotion role its
// prepared image, with the retired images that still bill. stopLease deletes
// the machine of a lease, waits until it is gone, and settles its real cost
// against the reservations the lease names, each payer its share; an id only
// in .render/unsettled settles what is left. An instance with no lease was
// not started by this library's tools: listed, never stopped here.
//
// imageState builds nothing: whether the record still matches, what a build
// would take and cost, and the cap to give. buildPreparedImage builds only
// within the cap the operator approved (rentedApproval, as every rented
// run), which is also the builder's time limit. deleteRetired deletes the
// retired images this computer built that the provider still bills.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  BACKSTOP_MARGIN_SECONDS, DEFAULT_MAX_SECONDS, deleteRetiredImages, forgetLease, leftovers, MachineError, readRetiredImages, rentedExists, shellQuote, stopRented,
  type EnsureResult, type Lease, type Machines, type RetiredImage, type Seen,
} from "@av/machines";
import { toMicros } from "@studio/contracts/src/budget.mjs";
import { leasesDir, rentDeps, studioMachines } from "./machines.js";
import {
  aboveReserved, forgetUnsettled, goneCommand, IMAGES_RELATIVE, imageStoragePrice, leaseSpends, leasesInFlight, noteAsked, readLibraryLeases, readUnsettled, rentedApproval, settleLeftover, settleUnsettled, stopAndSettle, stopCommand,
  suggestedCap, UNREAD_WAY_OUT,
  type LeaseProcess, type LeftoverSettlement, type RentedApproval, type UnsettledStop,
} from "./rented.js";
import type { BuiltImage } from "./rented-render.js";

/** The library the tools read: AVG_LIBRARY_ROOT, else <cwd>/library (the studio folder's). */
export function libraryRootOf(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return env.AVG_LIBRARY_ROOT || join(cwd, "library");
}

// --- Who holds a lease ----------------------------------------------------

/**
 * Whether a lease is a run in flight or one left, as far as this process can
 * tell from the process its lease names (meta.process): `held` by a run of
 * this process; `left` when its run in this process is over, the process
 * that rented it has ended, or it is past its time limit and the machine's
 * own backstop; `unknown` (it may be left) when another studio process that
 * still runs rented it, or another computer, or an older studio that named
 * no process. `live` marks an unknown lease whose process still runs.
 */
export interface LeaseHolder {
  state: "held" | "left" | "unknown";
  why: string;
  live?: true;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const processOf = (lease: Lease): LeaseProcess | null => {
  const p = (lease.meta as { process?: Partial<LeaseProcess> } | undefined)?.process;
  return p && typeof p.pid === "number" && typeof p.host === "string" ? { pid: p.pid, host: p.host } : null;
};

export function leaseHolder(
  lease: Lease, now = Date.now(),
  here: { pid: number; host: string; alive: (pid: number) => boolean; inFlight: Set<string> } = { pid: process.pid, host: hostname(), alive, inFlight: leasesInFlight() },
): LeaseHolder {
  const started = Date.parse(lease.started);
  const limit = lease.maxSeconds ?? DEFAULT_MAX_SECONDS;
  if (Number.isFinite(started) && now - started > (limit + BACKSTOP_MARGIN_SECONDS) * 1000) {
    return { state: "left", why: `past its time limit (${duration(limit)}) and its own backstop: no run uses it` };
  }
  const p = processOf(lease);
  if (!p) return { state: "unknown", why: "its lease names no process" };
  if (p.host !== here.host) return { state: "unknown", why: `rented on ${p.host}` };
  if (p.pid === here.pid) return here.inFlight.has(lease.id) ? { state: "held", why: "a run of this process uses it" } : { state: "left", why: "its run in this process is over" };
  return here.alive(p.pid)
    ? { state: "unknown", why: `the studio process that rented it (pid ${p.pid}) still runs, and may be using it`, live: true }
    : { state: "left", why: `the process that rented it (pid ${p.pid}) has ended` };
}

// --- list -----------------------------------------------------------------

export interface Payer {
  /** The unit's ledger: channel/series/episode, or "library". */
  ledger: string;
  reserveId: string;
  share?: number;
}

const payersOf = (lease: Lease): Payer[] => leaseSpends(lease).map((x) => ({ ledger: x.unit, reserveId: x.reserveId, ...(x.share !== undefined ? { share: x.share } : {}) }));

export interface LeaseLine {
  id: string;
  machine: string;
  provider: string;
  type?: string;
  region?: string;
  owner?: string;
  started: string;
  pricePerHour: number;
  ageSeconds?: number;
  /** Age × price: what it has cost so far, at most. */
  costSoFar?: number;
  /** Whether the provider lists it as alive now, and its state there. */
  listed: boolean;
  /** Whether not listed is what a whole list of the provider's says (absent: gone), or nothing says it (not-known: it may still run and bill). */
  seen: Seen;
  state?: string;
  holder: LeaseHolder;
  /** The open reservations its stop settles, each payer at its share. */
  reservations: Payer[];
}

export interface InstanceLine {
  id: string;
  machine?: string;
  provider: string;
  type?: string;
  region?: string;
  state: string;
  pricePerHour?: number;
  /** A lease names it: the studio started it (its age and cost are the lease's). */
  leased: boolean;
  ageSeconds?: number;
  costSoFar?: number;
}

export interface UnsettledLine {
  lease: string;
  machine: string;
  provider: string;
  /** What the machine lived and cost; absent when its stop was cut short (what it lived is unknown). */
  seconds?: number;
  cost?: number;
  stopping?: true;
  at: string;
  /** The payers not yet settled. */
  reservations: Payer[];
}

export interface RetiredLine {
  provider: string;
  place: string;
  recipe: string;
  image: string;
  why: RetiredImage["why"];
  retired: string;
  sizeGb?: number;
  /** What it bills each month (its snapshots), when its size is known. */
  monthly?: number;
  snapshots?: string[];
  kept?: true;
  problem?: string;
  /** A rented machine of its provider, to delete it with (`sergio machines delete-retired <machine>`). */
  machine?: string;
}

/** A rented machine's prepared Remotion image: use it, or what a build would take and cost. */
export type ImageAnswer =
  | { machine: string; action: "use"; source: "recorded"; image: string; place: string; built: string; fingerprint: string; retired?: RetiredLine[] }
  | { machine: string; action: "use"; source: "declared"; image: string | Record<string, string>; retired?: RetiredLine[] }
  | {
    machine: string; action: "build" | "install-at-start"; reason: "missing" | "stale"; place: string; fingerprint: string;
    /** The stale image a build replaces. */
    replaces?: string;
    /** What a build takes and costs (once, and monthly while the image is kept), and the cap to give it. */
    build?: { seconds: number; minutes: number; cost: number; monthly: number; cap: number };
    /** The command that builds it within that cap. */
    next?: string;
    unsupported?: string;
    /** Without it, each start installs the engine: so much longer, nothing to pay for an image. */
    withoutIt: { seconds: number; minutes: number };
    retired?: RetiredLine[];
  };

export interface RentedList {
  leases: LeaseLine[];
  /** Every instance the providers list as ours, leased or not. */
  instances: InstanceLine[];
  unsettled: UnsettledLine[];
  /** Per rented machine with the remotion role: its prepared image, or why it could not be read. */
  images: (ImageAnswer | { machine: string; problem: string })[];
  /** Prepared images retired and not yet shown deleted: they still bill. */
  retired: RetiredLine[];
  /** Providers that could not be asked, records that could not be read. */
  problems: string[];
  /** The rented machines whose provider gave no list that can be read: what runs there is not known. */
  unasked: string[];
  /** What the leases have cost so far, together. */
  costSoFar: number;
}

const round = (v: number, digits = 6) => Math.round(v * 10 ** digits) / 10 ** digits;

function retiredLine(r: RetiredImage, machines: Machines | null): RetiredLine {
  const price = imageStoragePrice(r.provider);
  const machine = machines?.machines.find((m) => m.provision?.provider === r.provider)?.name;
  return {
    provider: r.provider, place: r.place, recipe: r.recipe, image: r.image, why: r.why, retired: r.retired,
    ...(r.sizeGb !== undefined ? { sizeGb: r.sizeGb, monthly: round(r.sizeGb * price, 2) } : {}),
    ...(r.snapshots?.length ? { snapshots: r.snapshots } : {}), ...(r.kept ? { kept: true as const } : {}), ...(r.problem ? { problem: r.problem } : {}),
    ...(machine ? { machine } : {}),
  };
}

function unsettledLine(u: UnsettledStop): UnsettledLine {
  return {
    lease: u.lease.id, machine: u.lease.machine, provider: u.lease.provider,
    ...(u.report ? { seconds: Math.round(u.report.seconds), cost: round(u.report.cost) } : { stopping: true as const }),
    at: u.at, reservations: payersOf({ ...u.lease, file: "" }),
  };
}

/** The rent options the tools use (tests put fake providers in machineDeps). */
async function rentOptions(libraryRoot: string) {
  const rent = await rentDeps();
  return { stateDir: leasesDir(libraryRoot), closeIt: goneCommand, deps: rent.deps, ...(rent.now ? { now: rent.now } : {}) };
}

/**
 * Leases, every instance the providers list as ours, stops not yet settled,
 * and the prepared images: what may be running or billing for this library.
 * Asks each provider of the machines file (once per account and place).
 */
export async function listRented(libraryRoot: string): Promise<RentedList> {
  const machines = studioMachines(libraryRoot);
  const options = await rentOptions(libraryRoot);
  const now = (options.now ?? Date.now)();
  const found = await leftovers(machines, { ...options, images: join(libraryRoot, IMAGES_RELATIVE) });
  const unsettled = readUnsettled(libraryRoot);
  const unread = [...readLibraryLeases(libraryRoot).problems, ...unsettled.problems].map((problem) => `${problem}. ${UNREAD_WAY_OUT}`);
  const leases: LeaseLine[] = found.leases.filter((lease) => lease.unreadable === undefined).map((lease) => {
    const instance = found.instances.find((i) => i.provider === lease.provider && i.id === lease.id);
    const started = Date.parse(lease.started);
    const ageSeconds = Number.isFinite(started) ? Math.max(0, (now - started) / 1000) : undefined;
    return {
      id: lease.id, machine: lease.machine, provider: lease.provider, ...(lease.type ? { type: lease.type } : {}), ...(lease.region ? { region: lease.region } : {}),
      ...(lease.owner ? { owner: lease.owner } : {}), started: lease.started, pricePerHour: lease.pricePerHour,
      ...(ageSeconds !== undefined ? { ageSeconds: Math.round(ageSeconds), costSoFar: round((ageSeconds * lease.pricePerHour) / 3600) } : {}),
      listed: instance !== undefined, seen: lease.seen, ...(instance ? { state: instance.state } : {}),
      holder: leaseHolder(lease, now), reservations: payersOf(lease),
    };
  });
  const instances: InstanceLine[] = found.instances.map((i) => {
    const lease = leases.find((l) => l.provider === i.provider && l.id === i.id);
    return {
      id: i.id, ...(i.machine ? { machine: i.machine } : {}), provider: i.provider, ...(i.type ? { type: i.type } : {}), ...(i.region ? { region: i.region } : {}), state: i.state,
      ...(i.pricePerHour !== undefined ? { pricePerHour: i.pricePerHour } : lease ? { pricePerHour: lease.pricePerHour } : {}),
      leased: i.leased, ...(lease?.ageSeconds !== undefined ? { ageSeconds: lease.ageSeconds, costSoFar: lease.costSoFar! } : {}),
    };
  });
  const images: RentedList["images"] = [];
  const remotion = machines.machines.filter((m) => m.provision && m.roles.remotion);
  if (remotion.length > 0) {
    const render = await import("./rented-render.js");
    for (const m of remotion) {
      try {
        images.push(imageAnswer(render, machines, m.name, render.remotionImageState(libraryRoot, machines, m.name)));
      } catch (e) {
        images.push({ machine: m.name, problem: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  return {
    leases, instances, unsettled: unsettled.found.map(unsettledLine), images,
    retired: found.images.map((r) => retiredLine(r, machines)),
    problems: [...unread, ...found.problems.filter((problem) => !problem.startsWith(options.stateDir))],
    unasked: found.unasked,
    costSoFar: round(leases.reduce((n, l) => n + (l.costSoFar ?? 0), 0)),
  };
}

// --- stop -----------------------------------------------------------------

export interface StopDone {
  stopped: string;
  machine: string;
  provider: string;
  /** What it lived and cost; absent for one stopped earlier (alreadyStopped), whose record says it. */
  seconds?: number;
  cost?: number;
  leaseRemoved?: true;
  alreadyStopped?: true;
  /** For a lease closed: that its provider said its machine is gone. */
  seenGone?: string;
  /** Or that it was not asked, or did not say: that the machine may still run, and where it is then stopped. */
  notAsked?: string;
  /** For a lease closed that names no process, or one of another computer: that a run may still use its machine. */
  mayBeUsed?: string;
  /** How its cost was settled against the reservations its lease named. */
  budget: LeftoverSettlement;
}

/**
 * Deletes the machine of the lease `id`, waits until the provider says it is
 * gone, and settles its real cost against the reservations the lease names
 * (each payer its share): one whose ledger cannot be written is kept in
 * .render/unsettled. An id only there (stopped, not settled everywhere)
 * settles what is left. Only a machine the studio started (with a lease) is
 * stopped here.
 */
export async function stopLease(libraryRoot: string, id: string): Promise<StopDone> {
  const options = await rentOptions(libraryRoot);
  const leases = readLibraryLeases(libraryRoot);
  const lease = leases.found.find((l) => l.id === id);
  if (!lease) {
    const unsettled = readUnsettled(libraryRoot);
    const record = unsettled.found.find((u) => u.lease.id === id);
    const unread = [...leases.problems, ...unsettled.problems];
    if (!record) {
      throw new Error(`no lease ${id} in ${options.stateDir}: only a machine the studio started (with a lease) is stopped here` +
        (unread.length > 0 ? `. It may be in one that cannot be read: ${unread.join("; ")}. ${UNREAD_WAY_OUT}` : ""));
    }
    const budget = await settleUnsettled(libraryRoot, record);
    return { stopped: id, machine: record.lease.machine, provider: record.lease.provider, alreadyStopped: true, budget };
  }
  const machines = studioMachines(libraryRoot);
  const { report, budget } = await stopAndSettle(libraryRoot, lease, () => stopRented(machines, lease, options)).catch((e: unknown) => {
    // one that names its own way out has it said already
    if (e instanceof MachineError && (NOT_ASKED.has(e.code) || e.code === "wrong-account")) throw e;
    throw new Error(`${e instanceof Error ? e.message : String(e)}. ${id} is not known to be gone and may still bill: its lease stays, and nothing was settled. ` +
      `Run sergio machines stop ${shellQuote(id)} again, or look for it in ${lease.provider}'s console`, { cause: e });
  });
  return { stopped: lease.id, machine: lease.machine, provider: lease.provider, seconds: Math.round(report.seconds) || 0, cost: round(budget.cost ?? report.cost), leaseRemoved: true, budget };
}

// --- gone -----------------------------------------------------------------

/** What an amount billed has to be, for a message. */
export const BILLED_AMOUNT = "what the provider billed in dollars, 0 or more and with 6 decimals at most";

/** Whether a number is an amount the ledger holds whole: 0 or more, and no finer than it counts. */
export const isBilledAmount = (usd: number): boolean => Number.isFinite(usd) && usd >= 0 && Number.isSafeInteger(toMicros(usd)) && toMicros(usd) / 1e6 === usd;

/** Errors that mean the provider was asked nothing. */
const NOT_ASKED = new Set(["host-refused", "refused-argument", "unknown-provider", "bad-machines-file", "no-machine", "not-rented"]);

/**
 * Whether a lease's machine is still there, as its provider says it now: or
 * that it may not be asked (its lease's address is not one a credential goes
 * to, ADR-0114), or that no answer says it. One that answers about it in a way
 * that cannot be read is `unreadable`: taken for a machine still there.
 */
async function stillThere(libraryRoot: string, lease: Lease): Promise<boolean | "unreadable" | "not-asked" | "not-said"> {
  try {
    return await rentedExists(studioMachines(libraryRoot), lease, await rentOptions(libraryRoot));
  } catch (e) {
    if (e instanceof MachineError && e.code === "answer-unreadable") return "unreadable";
    return e instanceof MachineError && NOT_ASKED.has(e.code) ? "not-asked" : "not-said";
  }
}

/**
 * Closes the lease `id` of a machine the operator saw gone in its provider's
 * console, where no stop can be asked (another account, an address that is not
 * the provider's). Where the provider can be asked, it is, and a machine it
 * still has is refused; else the operator's word is taken. The
 * reservations the lease names are settled at the lease's price for the time
 * until now, held to the reservation as a stop's is (ADR-0115), and refused
 * where that is more than was reserved. `costUsd`, what the provider billed as
 * the console says it, is counted as the operator says it, whatever the other
 * comes to: both are written. Whoever calls this has checked that they are the
 * operator (cli/machines.ts). The lease goes
 * once every reservation it names holds what the machine cost: settled here, or
 * settled earlier for this very machine. Where one does not (a ledger that
 * cannot be written, a reservation of another machine, one released), the lease
 * stays: it is then all that says there was a machine.
 * Refused while a run holds it, or the process that rented it still runs: a
 * run's own settlement comes second, and a reservation is closed once.
 */
export async function closeGone(libraryRoot: string, id: string, costUsd?: number): Promise<StopDone> {
  const options = await rentOptions(libraryRoot);
  const now = options.now ?? Date.now;
  if (costUsd !== undefined && !isBilledAmount(costUsd)) throw new Error(`the amount is ${BILLED_AMOUNT}, not ${costUsd}`);
  const leases = readLibraryLeases(libraryRoot);
  const lease = leases.found.find((l) => l.id === id);
  if (!lease) {
    throw new Error(`no lease ${id} in ${options.stateDir}: sergio machines lists those there are` +
      (leases.problems.length > 0 ? `. It may be in one that cannot be read: ${leases.problems.join("; ")}. ${UNREAD_WAY_OUT}` : ""));
  }
  const holder = leaseHolder(lease, now());
  if (holder.state === "held" || holder.live) {
    throw new Error(`${id} is ${holder.live ? "not known to be left" : "held"}: ${holder.why}: nothing was settled. Its run stops its machine and settles what it cost; ` +
      `if no run uses it, close that studio process first, which stops the machines it rented, or run sergio machines stop ${shellQuote(id)}`);
  }
  const still = await stillThere(libraryRoot, lease);
  if (still === true) throw new Error(`${lease.provider} still has ${id}: nothing was settled. Stop it with sergio machines stop ${shellQuote(id)}, which settles what it cost`);
  if (still === "unreadable") {
    throw new Error(`${lease.provider} answered about ${id} in a way that cannot be read, so it is taken to be still there: nothing was settled, and its lease stays. ` +
      `Look for it in ${lease.provider}'s own console and stop it there, or run sergio machines stop ${shellQuote(id)}`);
  }
  // a time it does not say is no number, which the reservation then bounds
  const seconds = (now() - Date.parse(lease.started)) / 1000;
  const report = { seconds, cost: 0 };
  const say = `Look at what ${lease.provider} billed for it in its console, then say it: sergio machines gone ${shellQuote(id)} --cost-usd=<what it billed, in dollars>`;
  const above = costUsd === undefined ? await aboveReserved(libraryRoot, lease, report) : null;
  if (above) {
    throw new Error(`${id} would be settled at $${round(above.share)} for ${above.unit}, its price until now, and $${round(above.reserved)} is reserved for it: nothing was settled. ${say}`);
  }
  let budget = await settleLeftover(libraryRoot, lease, report, { ...(costUsd !== undefined ? { billed: costUsd } : {}), ...(still === false ? {} : { gone: true as const }) });
  if (!budget.settled && !budget.before) {
    const then = budget.retry ? "Close it again once that is mended"
      : budget.unpriced ? say
      : `Look in ${lease.provider}'s console whether it still runs and what it cost, see that the budget counts it, then remove ${lease.file}`;
    throw new Error(`${id} is not settled everywhere, so its lease stays: ${budget.reason}. What was settled is not settled again. ${then}`);
  }
  if (budget.before && costUsd !== undefined) budget = { ...budget, reason: `${budget.reason}; $${costUsd} was typed and is not added to it` };
  // a stop that ended half way left a record of its own: what it says is left to settle is settled
  forgetUnsettled(libraryRoot, lease.id);
  forgetLease(lease);
  return {
    stopped: lease.id, machine: lease.machine, provider: lease.provider, seconds: Math.round(seconds) || 0, cost: round(budget.cost ?? costUsd ?? 0), leaseRemoved: true, budget,
    ...(holder.state === "unknown" ? { mayBeUsed: `Whether a run still uses it cannot be told from here (${holder.why}): one that does settles nothing more when it ends.` } : {}),
    ...(still === false ? { seenGone: `${lease.provider} says ${id} is gone.` } : {
      notAsked: `${lease.provider} ${still === "not-asked" ? "was not asked" : "did not say"} whether ${id} is gone: its lease is closed on your word. If it still runs, it still bills, and sergio machines stop can no longer stop it. Look in ${lease.provider}'s own console, and stop it there.`,
    }),
  };
}

// --- prepared images --------------------------------------------------------

/** rented-render's, loaded only when an image is asked about: it brings the render engine with it. */
type RentedRender = typeof import("./rented-render.js");

function imageAnswer(render: RentedRender, machines: Machines, machine: string, state: EnsureResult): ImageAnswer {
  const retired = "retired" in state && state.retired?.length ? { retired: state.retired.map((r) => retiredLine(r, machines)) } : {};
  if (state.action === "use") {
    return state.source === "recorded"
      ? { machine, action: "use", source: "recorded", image: state.record.image, place: state.place, built: state.record.built, fingerprint: state.fingerprint, ...retired }
      : { machine, action: "use", source: "declared", image: state.image, ...retired };
  }
  const withoutSeconds = state.alternative?.seconds ?? state.estimate.seconds;
  const build = state.action === "build" ? (() => {
    const cap = suggestedCap(render.remotionImageEstimate(machines.machines.find((m) => m.name === machine)!, state));
    return {
      build: { seconds: Math.round(state.estimate.seconds), minutes: Math.round(state.estimate.seconds / 60), cost: state.estimate.cost.build, monthly: state.estimate.cost.monthly, cap },
      next: `sergio machines build-image ${machine} --approved-usd=${cap.toFixed(2)}`,
    };
  })() : {};
  return {
    machine, action: state.action, reason: state.reason, place: state.place, fingerprint: state.fingerprint,
    ...(state.current ? { replaces: state.current.image } : {}),
    ...build, ...(state.unsupported ? { unsupported: state.unsupported } : {}),
    withoutIt: { seconds: Math.round(withoutSeconds), minutes: Math.round(withoutSeconds / 60) },
    ...retired,
  };
}

/**
 * Whether this installation's prepared Remotion image for the rented
 * machine still matches render-worker's setup.sh and engine.env, and what
 * building it would take and cost (once, and monthly), and the cap to give.
 * Builds nothing, asks no provider.
 */
export async function imageState(libraryRoot: string, machine: string): Promise<ImageAnswer> {
  const machines = studioMachines(libraryRoot);
  const render = await import("./rented-render.js");
  const state = render.remotionImageState(libraryRoot, machines, machine);
  // The cap it gives is of the machine as it is now: the build is held to it.
  if (state.action === "build") noteAsked(libraryRoot, [render.remotionImageEstimate(machines.machines.find((m) => m.name === machine)!, state)]);
  return imageAnswer(render, machines, machine, state);
}

/** A build that waits for the operator's cap: nothing was reserved or started (rentedApproval's answer, the monthly cost, the command to run). */
export type BuildApproval = { action: "approve"; monthly: number } & RentedApproval;

export type BuildOutcome = ({ action: "built" } & BuiltImage) | Extract<ImageAnswer, { action: "use" }> | BuildApproval;

/**
 * Builds (or refreshes) the machine's prepared Remotion image within the cap
 * the operator approved: without `approvedUsd`, or under the estimate,
 * nothing is reserved or started and the answer is the estimate and the cap
 * (rentedApproval, as for every rented run). An image that still matches is
 * said, not rebuilt.
 */
export async function buildPreparedImage(
  libraryRoot: string, machine: string, approvedUsd: number | undefined,
  options: { signal?: AbortSignal; onLog?: (line: string) => void } = {},
): Promise<BuildOutcome> {
  const machines = studioMachines(libraryRoot);
  const render = await import("./rented-render.js");
  const { buildRemotionImage, remotionImageEstimate, remotionImageState } = render;
  const state = remotionImageState(libraryRoot, machines, machine);
  if (state.action === "use") return imageAnswer(render, machines, machine, state) as Extract<ImageAnswer, { action: "use" }>;
  if (state.action !== "build") throw new Error(`${machine}: ${state.unsupported ?? "its provider cannot build an image"}; the engine installs at start instead`);
  const estimate = remotionImageEstimate(machines.machines.find((m) => m.name === machine)!, state);
  const asked = rentedApproval(libraryRoot, [estimate], approvedUsd, `building ${machine}'s Remotion image (then $${state.estimate.cost.monthly.toFixed(2)} a month while it is kept)`);
  if (asked) {
    return { action: "approve", monthly: state.estimate.cost.monthly, ...asked, next: `sergio machines build-image ${machine} --approved-usd=${asked.cap.usd.toFixed(2)}` };
  }
  const built = await buildRemotionImage(libraryRoot, machines, machine, estimate, approvedUsd, options);
  return { action: "built", ...built };
}

export interface RetiredDeleted {
  machine: string;
  provider: string;
  deleted: { image: string; place: string; snapshots: string[] }[];
  /** Still there: kept on purpose, a build that may still run, or a delete that failed (its problem). */
  kept: RetiredLine[];
}

/**
 * Deletes the retired images of the machine's provider that this computer
 * built (@av/machines' deleteRetiredImages: each only when the provider
 * shows it ours, taken off the record once deleted); `includeKept` deletes
 * also those a build was told to keep.
 */
export async function deleteRetired(libraryRoot: string, machine: string, options: { includeKept?: boolean } = {}): Promise<RetiredDeleted> {
  const machines = studioMachines(libraryRoot);
  const rent = await rentDeps();
  const done = await deleteRetiredImages({
    machines, machine, record: join(libraryRoot, IMAGES_RELATIVE),
    deps: rent.deps, ...(rent.now ? { now: rent.now } : {}), ...(options.includeKept ? { includeKept: true } : {}),
  });
  const provider = machines.machines.find((m) => m.name === machine)!.provision!.provider;
  return { machine, provider, deleted: done.deleted, kept: done.kept.map((r) => retiredLine(r, machines)) };
}

// --- the agent's one line ---------------------------------------------------

/** What pva_budget_status says about rented machines when the operator has something to do. */
export interface RentedNotice {
  /** Leases left, or that may be left (no live studio process may be using them): each may still bill. */
  leases: { id: string; machine: string; provider: string; ageSeconds?: number; costSoFar?: number; holder: LeaseHolder }[];
  /** Stopped machines whose cost is not settled in every ledger yet. */
  unsettled: string[];
  /** Retired prepared images that still bill each month. */
  retired: { image: string; provider: string; monthly?: number; machine?: string }[];
  /** Records of rented machines that are there and cannot be read: no other machine starts meanwhile. */
  unread: string[];
  /** One line for the agent to pass on: what is wrong and the command the operator runs. */
  say: string;
}

/**
 * A cheap, offline check for pva_budget_status: the leases (those no run of
 * this process holds and no other live studio process may be using), the
 * unsettled stops and the images record's
 * retired list, read from the library; never a provider. Null when there is
 * nothing to say.
 */
export function rentedNotice(libraryRoot: string, now = Date.now()): RentedNotice | null {
  const kept = readLibraryLeases(libraryRoot);
  const stops = readUnsettled(libraryRoot);
  const unread = [...kept.problems, ...stops.problems];
  const leases = kept.found.map((lease) => {
    const started = Date.parse(lease.started);
    const ageSeconds = Number.isFinite(started) ? Math.max(0, (now - started) / 1000) : undefined;
    return {
      id: lease.id, machine: lease.machine, provider: lease.provider,
      ...(ageSeconds !== undefined ? { ageSeconds: Math.round(ageSeconds), costSoFar: round((ageSeconds * lease.pricePerHour) / 3600, 2) } : {}),
      holder: leaseHolder(lease, now),
    };
  // a lease a run holds, or that another live studio process may be using, is not the operator's yet
  }).filter((l) => l.holder.state !== "held" && !l.holder.live);
  const unsettled = stops.found.map((u) => u.lease.id);
  let machines: Machines | null = null;
  try {
    machines = studioMachines(libraryRoot);
  } catch {
    // a machines file that does not read: the images are still named, without a machine to delete them with
  }
  let retired: RentedNotice["retired"] = [];
  const imagesFile = join(libraryRoot, IMAGES_RELATIVE);
  try {
    retired = existsSync(imagesFile)
      ? readRetiredImages(imagesFile).map((r) => {
        const line = retiredLine(r, machines);
        return { image: r.image, provider: r.provider, ...(line.monthly !== undefined ? { monthly: line.monthly } : {}), ...(line.machine ? { machine: line.machine } : {}) };
      })
      : [];
  } catch {
    // an images record that does not read is the operator's list's to say
  }
  if (leases.length === 0 && unsettled.length === 0 && retired.length === 0 && unread.length === 0) return null;
  const parts: string[] = [];
  if (leases.length > 0) {
    const named = leases.map((l) => `${l.id} (${l.machine}${l.ageSeconds !== undefined ? `, up ${duration(l.ageSeconds)}, about ${money(l.costSoFar ?? 0)} so far` : ""})`).join(", ");
    parts.push(`${leases.length === 1 ? "a rented machine may still be running" : `${leases.length} rented machines may still be running`}: lease ${named}`);
  }
  if (unsettled.length > 0) {
    parts.push(`${unsettled.length === 1 ? "a stopped machine's cost is" : `${unsettled.length} stopped machines' costs are`} not settled yet (lease ${unsettled.join(", ")})`);
  }
  if (unread.length > 0) parts.push(`no rented machine starts, for ${unread.join("; ")} (${UNREAD_WAY_OUT[0]!.toLowerCase()}${UNREAD_WAY_OUT.slice(1)})`);
  // `sergio machines` lists them; each lease (a few named, else the form) is stopped and settled by its id
  const ids = [...leases.map((l) => l.id), ...unsettled];
  const commands = ["`sergio machines`", ...(ids.length <= 3 ? ids.map((id) => stopCommand(id)) : ids.length > 0 ? [stopCommand()] : [])];
  if (retired.length > 0) {
    const monthly = retired.reduce((n, r) => n + (r.monthly ?? 0), 0);
    parts.push(`${retired.length === 1 ? "a retired prepared image still bills" : `${retired.length} retired prepared images still bill`} (${retired.map((r) => r.image).join(", ")}` +
      `${monthly > 0 ? `, about ${money(monthly)} a month` : ""})`);
    const machine = retired.find((r) => r.machine)?.machine;
    commands.push(`\`sergio machines delete-retired ${machine ?? "<machine>"}\``);
  }
  const say = `${parts.join("; ")}. You cannot stop or delete these: tell the operator, and ask them to run ${commands[0]}, then ${commands.slice(1).join(", ") || "what it says"}.`;
  return { leases, unsettled, retired, unread, say: say[0]!.toUpperCase() + say.slice(1) };
}

// --- how the command says it ------------------------------------------------

/** Dollars as the command says them: $0.12; an amount under a cent is said so. */
export function money(usd: number): string {
  if (usd > 0 && usd < 0.005) return "under $0.01";
  return `$${usd.toFixed(2)}`;
}

/** A duration as the command says it: 45 s, 7 min 30 s, 3 h 20 min, 2 d 4 h. */
export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  const minutes = Math.round(s / 60);
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  const hours = Math.round(s / 3600);
  return `${Math.floor(hours / 24)} d${hours % 24 ? ` ${hours % 24} h` : ""}`;
}
