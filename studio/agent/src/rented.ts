// ---------------------------------------------------------------------------
// Every run on a rented machine, through one door (ADR-0060)
// ---------------------------------------------------------------------------
// A rented machine costs money every second it lives. Whatever the job (a
// Blender batch, speech, a render, a workflow on a rented GPU, LivePortrait,
// ACE), a tool runs it with `runRented`, which:
//
//   1. states the estimate (start + work, from this installation's measured
//      runs, else the tool's conservative assumption) at the machine's cap;
//   2. reserves it in the unit's spend ledger, the one pva_budget_status
//      reads (a run tied to no unit: the library's own ledger), and refuses
//      before anything starts when it does not fit the budget;
//   3. starts the machine with withRentedMachine (lease, SSH, always deleted,
//      also on an error or Ctrl-C), runs the work, and stops it when the
//      reserved money runs out (maxSeconds: the reservation at the cap, plus
//      RENTED_TIME_MARGIN);
//   4. settles what it really cost (seconds × the provider's price) with its
//      detail: provider, machine, type, region, seconds, price per hour, job,
//      units, unit, lease;
//   5. records the run's start and per-unit times, for the next estimate.
//
// A machine that could not be shown deleted may still be billing: its
// reservation is not settled at the estimate but left open (counted against
// the budget), and the lease keeps where it is (`meta.spend`), so stopping the
// machine later (pva_rented_machines) settles its real cost there
// (settleLeftover).
//
// Nothing about providers, types or prices is written here: they are the
// machines file's, and the measurements are the installation's.
// ---------------------------------------------------------------------------

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { load as loadYaml } from "js-yaml";
import {
  MachineError, readLeases, rentedMachine, withRentedMachine,
  type Lease, type Machine, type RentedSession, type StopReport, type WithRentedOptions,
} from "@av/machines";
import {
  formatMoney, LIBRARY_LEDGER_REF, RENTED_MACHINE_CAPABILITY, resolveBudgetEnvelope, resolveLibraryBudget, settleSpend, toMicros, withSpend,
  type EpisodeRef,
} from "@studio/contracts/src/budget.mjs";
import { machineDeps, studioMachines } from "./machines.js";

export const LEASES_RELATIVE = join(".render", "leases");
export const IMAGES_RELATIVE = join(".render", "images.json");
export const RENTED_SPEEDS_RELATIVE = join(".render", "rented-speeds.json");

/** A unit whose budget pays: an episode, or a film's shot, scene or film. */
export interface RentedUnit {
  channel: string;
  series: string;
  episode: string;
}

export interface RentedEstimate {
  machine: string;
  job: string;
  units: number;
  /** Seconds from the request to the machine being ready for work. */
  startSeconds: number;
  /** Seconds of work for all the units. */
  workSeconds: number;
  seconds: number;
  /** The machine's cap: the most an hour can cost. */
  pricePerHour: number;
  /** Dollars, at the cap. */
  usd: number;
  /** "measured": from this installation's earlier runs; "assumed": the tool's first guess. */
  basis: "measured" | "assumed";
}

interface Speed {
  startSeconds: number;
  secondsPerUnit: number;
  runs: number;
}

type Speeds = Record<string, Record<string, Speed>>;

function readSpeeds(file: string): Speeds {
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf-8")) as { machines?: Speeds };
    return value.machines ?? {};
  } catch {
    return {};
  }
}

/** What a run of `units` of `job` on `machine` should take and cost, at its cap. */
export function estimateRented(libraryRoot: string, machine: Machine, job: string, units: number, assumed: { startSeconds: number; secondsPerUnit: number }): RentedEstimate {
  if (!machine.provision) throw new MachineError("not-rented", `${machine.name} is not rented`);
  const speeds = readSpeeds(join(libraryRoot, RENTED_SPEEDS_RELATIVE));
  // This machine's own runs first; else the slowest measured run of a type it may get (another
  // machine entry, same provider and type: a renamed or new entry starts from what was measured).
  const byType = candidateTypes(machine).map((t) => speeds[typeKey(machine.provision!.provider, t)]?.[job]).filter((x): x is Speed => !!x);
  const measured = speeds[machine.name]?.[job]
    ?? (byType.length ? byType.reduce((a, b) => (a.startSeconds + a.secondsPerUnit * units >= b.startSeconds + b.secondsPerUnit * units ? a : b)) : undefined);
  const speed = measured ?? { ...assumed, runs: 0 };
  const workSeconds = units * speed.secondsPerUnit;
  const seconds = speed.startSeconds + workSeconds;
  const pricePerHour = machine.provision.maxPerHour;
  return {
    machine: machine.name, job, units, startSeconds: speed.startSeconds, workSeconds, seconds, pricePerHour,
    usd: (seconds * pricePerHour) / 3600, basis: measured ? "measured" : "assumed",
  };
}

/** How far past its reservation a run may go before it is stopped: a tenth (the real price is often under the cap). */
export const RENTED_TIME_MARGIN = 0.1;

/**
 * The most seconds a run may last: what the reservation buys at the machine's
 * cap (reservation ÷ price per second), plus RENTED_TIME_MARGIN. Past it the
 * work is stopped and the machine deleted (withRentedMachine's maxSeconds).
 */
export function rentedTimeLimit(e: RentedEstimate): number {
  const perSecond = e.pricePerHour / 3600;
  const reserved = perSecond > 0 ? e.usd / perSecond : e.seconds;
  // rounded to the millisecond first: 180 × 1.1 is 198.00000000000003 in floating point
  return Math.max(1, Math.ceil(Math.round(reserved * (1 + RENTED_TIME_MARGIN) * 1000) / 1000));
}

/** One line for a tool's progress and answer. */
export function estimateLine(e: RentedEstimate, unitName = "units"): string {
  return `${e.machine}: about ${Math.round(e.seconds)} s (start ${Math.round(e.startSeconds)} s + ${e.units} ${unitName} ${Math.round(e.workSeconds)} s, ${e.basis}), ` +
    `at most $${e.usd.toFixed(3)} at its cap of $${e.pricePerHour}/h; stopped after ${rentedTimeLimit(e)} s if not done, and the machine is deleted when the batch is done`;
}

/** The record's key for a provider's machine type (a GPU type, an instance type). */
export function typeKey(provider: string, type: string): string {
  return `${provider}:${type}`;
}

/** The types a rented machine's provision lets the provider start, as the providers name them. */
function candidateTypes(machine: Machine): string[] {
  const p = machine.provision as Record<string, unknown> | undefined;
  const list = [p?.gpuTypes, p?.types].flat().filter((t): t is string => typeof t === "string");
  return [...new Set(list)];
}

/**
 * Folds a run's measured times into the installation's record, half old, half
 * new: under the machine's name and, when `type` is given (provider and the
 * type it got), under that type too, so another entry of the same type starts
 * from it.
 */
export function recordSpeed(libraryRoot: string, machine: string, job: string, measured: { startSeconds: number; secondsPerUnit: number }, type?: { provider: string; type: string }): void {
  const file = join(libraryRoot, RENTED_SPEEDS_RELATIVE);
  const speeds = readSpeeds(file);
  const fold = (key: string) => {
    const old = speeds[key]?.[job];
    const next: Speed = old
      ? { startSeconds: (old.startSeconds + measured.startSeconds) / 2, secondsPerUnit: (old.secondsPerUnit + measured.secondsPerUnit) / 2, runs: old.runs + 1 }
      : { ...measured, runs: 1 };
    speeds[key] = { ...(speeds[key] ?? {}), [job]: next };
  };
  fold(machine);
  if (type) fold(typeKey(type.provider, type.type));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, machines: speeds }, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** What the work gets: the rented session, and `ready()` to call once the machine is prepared (for the measurements). */
export interface RentedWork extends RentedSession {
  ready(): void;
}

export interface RentedRun<T> {
  libraryRoot: string;
  /** The rented machine of the machines file. */
  machine: string;
  /** The job type: "blender", "speech", "render", "comfyui", "liveportrait", "ace", … */
  job: string;
  /** How many units of work (frames, seconds of video, songs, close-ups): what the estimate counts. */
  units: number;
  /** What a unit is, for messages. */
  unitName?: string;
  /** Who pays; absent: the library's own ledger. */
  unit?: RentedUnit;
  estimate: RentedEstimate;
  /** The role or recipe the machine's prepared image would have (images.json). */
  recipe?: string;
  fingerprint?: string;
  owner?: string;
  /** Aborting it stops the work and deletes the machine; what it lived is still settled. */
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /** Told the reservation's id and the ledger it is in, once the estimate is reserved. */
  onReserved?: (reserveId: string, ledger: string) => void;
  /** Told the machine's lease once it answers, before the work starts. */
  onLease?: (lease: Lease) => void;
  work: (session: RentedWork) => Promise<T>;
}

export interface RentedOutcome<T> {
  result: T;
  machine: string;
  provider: string;
  type: string;
  region?: string;
  lease: string;
  seconds: number;
  pricePerHour: number;
  /** Dollars, as the provider charged. */
  cost: number;
  estimate: RentedEstimate;
  /** Seconds until the work called ready(). */
  startSeconds?: number;
  /** Where the cost was recorded. */
  ledger: string;
}

/** Where a lease's run is paid: the ledger (relative to the library), the unit and the open reservation. */
export interface LeaseSpend {
  ledger: string;
  episode: EpisodeRef;
  reserveId: string;
  /** The unit, for messages: channel/series/episode, or "library". */
  unit: string;
}

const RENTED_STOP_HINT = "pva_rented_machines stop";

function ledgerRelative(libraryRoot: string, ledgerDir: string): string {
  return relative(libraryRoot, ledgerDir).split(sep).join("/");
}

/** The reservation a lease's run is paid from, when the lease says (meta.spend). */
export function leaseSpend(lease: Lease): LeaseSpend | null {
  const spend = (lease.meta as { spend?: Partial<LeaseSpend> } | undefined)?.spend;
  if (!spend || typeof spend.ledger !== "string" || typeof spend.reserveId !== "string" || !spend.episode || typeof spend.episode !== "object") return null;
  const { channel, series, episode } = spend.episode as Partial<EpisodeRef>;
  if (typeof channel !== "string" || typeof series !== "string" || typeof episode !== "string") return null;
  return { ledger: spend.ledger, episode: { channel, series, episode }, reserveId: spend.reserveId, unit: typeof spend.unit === "string" ? spend.unit : `${channel}/${series}/${episode}` };
}

export interface LeftoverSettlement {
  /** True when the open reservation now holds the machine's real cost. */
  settled: boolean;
  /** The ledger it is in: channel/series/episode, or "library". */
  ledger?: string;
  reserveId?: string;
  /** Why nothing was settled. */
  reason?: string;
}

/**
 * Settles the real cost of a leased machine stopped after its run (a machine
 * the run could not show deleted, or a run whose process died) against the
 * reservation its lease names. A lease without one, or a reservation already
 * closed, settles nothing and says why.
 */
export async function settleLeftover(libraryRoot: string, lease: Lease, report: StopReport): Promise<LeftoverSettlement> {
  const spend = leaseSpend(lease);
  if (!spend) return { settled: false, reason: "the lease names no reservation (started by an older studio, or not by a tool)" };
  const ledgerDir = resolve(libraryRoot, spend.ledger);
  const inside = relative(resolve(libraryRoot), ledgerDir);
  if (inside.startsWith("..") || isAbsolute(inside)) return { settled: false, ledger: spend.unit, reserveId: spend.reserveId, reason: `the lease's ledger ${spend.ledger} is outside the library` };
  const result = await settleSpend(ledgerDir, {
    episode: spend.episode, actor: "pi", reserveId: spend.reserveId,
    cost: { currency: "USD", micros: toMicros(report.cost) }, basis: "provider", providerRequestId: lease.id,
    detail: {
      type: lease.type, ...(lease.region ? { region: lease.region } : {}), seconds: Math.round(report.seconds * 10) / 10,
      pricePerHour: lease.pricePerHour, cost: report.cost, lease: lease.id, ok: false, stoppedAfterRun: true,
    },
  });
  return result.ok
    ? { settled: true, ledger: spend.unit, reserveId: spend.reserveId }
    : { settled: false, ledger: spend.unit, reserveId: spend.reserveId, reason: result.reason };
}

/** Errors that mean no machine was ever created: nothing was billed. */
const NEVER_STARTED = new Set(["no-capacity", "over-price", "no-credentials", "unknown-provider", "not-rented", "no-machine", "bad-machines-file"]);

/** The rent options the tools use; tests replace the provider and SSH through setMachineDeps({ rent }). */
function rentOptions(libraryRoot: string): Omit<WithRentedOptions, "onStopped"> {
  return { stateDir: join(libraryRoot, LEASES_RELATIVE), ...(machineDeps().rent ?? {}) };
}

/**
 * Runs `work` on the rented machine, its cost reserved before and settled
 * after in the unit's ledger (or the library's). Throws `SpendRefused` before
 * anything starts when the estimate does not fit the budget.
 */
export async function runRented<T>(run: RentedRun<T>): Promise<RentedOutcome<T>> {
  const machines = studioMachines(run.libraryRoot);
  const machine = rentedMachine(machines, run.machine);
  const provider = machine.provision!.provider;
  const { envelope, ledgerDir, ref, unitName } = run.unit
    ? { ...(await resolveBudgetEnvelope(run.libraryRoot, run.unit, (t) => loadYaml(t))), ref: run.unit, unitName: `${run.unit.channel}/${run.unit.series}/${run.unit.episode}` }
    : { ...(await resolveLibraryBudget(run.libraryRoot, (t) => loadYaml(t))), ref: LIBRARY_LEDGER_REF, unitName: "library" };
  const estimate = { currency: "USD", micros: toMicros(run.estimate.usd) };
  run.onLog?.(`estimate: ${estimateLine(run.estimate, run.unitName)}`);

  // cancelled before anything was reserved: nothing to start, nothing to settle
  run.signal?.throwIfAborted();
  const options = rentOptions(run.libraryRoot);
  const clock = options.now ?? Date.now;
  let stopped: (StopReport & { lease: Lease }) | null = null;
  let readyAt: number | null = null;
  const settleDetail = (lease: Lease, report: StopReport, extra: Record<string, unknown> = {}) => ({
    type: lease.type, ...(lease.region ? { region: lease.region } : {}), seconds: Math.round(report.seconds * 10) / 10,
    pricePerHour: lease.pricePerHour, cost: report.cost, lease: lease.id,
    ...(lease.image ? { image: lease.image.source } : {}),
    ...(readyAt !== null ? { startSeconds: Math.round((readyAt - Date.parse(lease.started)) / 100) / 10 } : {}),
    ...extra,
  });

  type Done = { result: T } & StopReport & { lease: Lease };
  type Outcome = { ok: true; done: Done } | { ok: false; error: unknown; report: StopReport & { lease: Lease } };
  const outcome = await withSpend<Outcome>(ledgerDir, {
    episode: ref, actor: "pi", capability: RENTED_MACHINE_CAPABILITY, provider, profile: run.machine,
    purpose: `${run.job} ×${run.units} ${run.unitName ?? "units"} on ${run.machine}`,
    estimate, priced: true, envelope,
    detail: {
      kind: "rented-machine", provider, machine: run.machine, job: run.job, units: run.units, ...(run.unitName ? { unitName: run.unitName } : {}),
      unit: unitName, estimateSeconds: Math.round(run.estimate.seconds), maxPerHour: run.estimate.pricePerHour, estimateBasis: run.estimate.basis,
    },
  }, async (spend) => {
    run.onReserved?.(spend.reserveId, unitName);
    spend.sending();
    // Kept in the lease: whoever stops a machine left running settles its real cost there.
    const paidBy: LeaseSpend = { ledger: ledgerRelative(run.libraryRoot, ledgerDir), episode: { ...ref }, reserveId: spend.reserveId, unit: unitName };
    try {
      const done = await withRentedMachine(machines, run.machine, (session) => {
        run.onLease?.(session.lease);
        return run.work({ ...session, ready: () => void (readyAt ??= clock()) });
      }, {
        ...options,
        // The provider's own progress (types tried, the pod waiting for its address) goes to the tool's log.
        ...(run.onLog ? { deps: { ...(options.deps ?? {}), log: options.deps?.log ?? run.onLog } } : {}),
        ...(run.owner ? { owner: run.owner } : {}),
        ...(run.signal ? { signal: run.signal } : {}),
        maxSeconds: rentedTimeLimit(run.estimate),
        meta: { spend: paidBy },
        images: { file: join(run.libraryRoot, IMAGES_RELATIVE), recipe: run.recipe ?? run.job, ...(run.fingerprint ? { fingerprint: run.fingerprint } : {}) },
        onStopped: (report) => void (stopped = report),
      });
      return {
        value: { ok: true as const, done },
        cost: { currency: "USD", micros: toMicros(done.cost) }, providerRequestId: done.lease.id, detail: settleDetail(done.lease, done, { ok: true }),
      };
    } catch (e) {
      const left = stopped as (StopReport & { lease: Lease }) | null;
      if (!left) {
        // Never created, nothing billed: released.
        if (e instanceof MachineError && NEVER_STARTED.has(e.code)) spend.refused();
        // Created and not shown gone: it may still be billing. The reservation stays open, the lease names it.
        else if (e instanceof MachineError && e.code === "lease-left") {
          spend.keepOpen();
          const lease = readLeases(options.stateDir).find((l) => leaseSpend(l)?.reserveId === spend.reserveId);
          e.message = `${e.message}. The machine may still be running: its reservation of ${formatMoney(estimate.micros, "USD")} stays open in the ${unitName} ledger ` +
            `until it is stopped (${RENTED_STOP_HINT}${lease ? ` ${lease.id}` : ""}), which settles what it really cost`;
        }
        // Else created and deleted, its cost unknown: settled at the estimate.
        throw e;
      }
      return {
        value: { ok: false as const, error: e, report: left },
        cost: { currency: "USD", micros: toMicros(left.cost) }, providerRequestId: left.lease.id,
        detail: settleDetail(left.lease, left, { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : String(e) }),
      };
    }
  }, { onLedgerError: (e) => console.warn(`spend ledger: ${e.message}`) });

  if (!outcome.ok) {
    const e = outcome.error;
    const limit = e instanceof MachineError && e.code === "time-limit" ? `it ran past what its reservation buys (${rentedTimeLimit(run.estimate)} s): ` : "";
    const said = `${limit}${run.machine} was deleted after ${Math.round(outcome.report.seconds)} s; it cost ${formatMoney(toMicros(outcome.report.cost), "USD")}, recorded in the ${unitName} ledger`;
    if (e instanceof Error) {
      e.message = `${e.message} (${said})`;
      throw e;
    }
    throw new Error(`${String(e)} (${said})`);
  }
  const { done } = outcome;
  const ready = readyAt as number | null;
  if (ready !== null && run.units > 0) {
    const startSeconds = (ready - Date.parse(done.lease.started)) / 1000;
    const workSeconds = Math.max(0, done.seconds - startSeconds);
    try {
      recordSpeed(run.libraryRoot, run.machine, run.job, { startSeconds, secondsPerUnit: workSeconds / run.units }, { provider, type: done.lease.type });
    } catch (e) {
      console.warn(`rented speeds: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return {
    result: done.result, machine: run.machine, provider, type: done.lease.type, ...(done.lease.region ? { region: done.lease.region } : {}),
    lease: done.lease.id, seconds: done.seconds, pricePerHour: done.lease.pricePerHour, cost: done.cost, estimate: run.estimate,
    ...(ready !== null ? { startSeconds: (ready - Date.parse(done.lease.started)) / 1000 } : {}),
    ledger: unitName,
  };
}
