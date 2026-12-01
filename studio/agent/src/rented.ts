// ---------------------------------------------------------------------------
// Every run on a rented machine, through one door (ADR-0057)
// ---------------------------------------------------------------------------
// A rented machine costs money every second it lives. Whatever the job (a
// Blender batch, speech, a render, a workflow on a rented GPU, LivePortrait,
// ACE), a tool runs it with `runRented`, which:
//
//   1. states the estimate (start + work, from this installation's measured
//      runs, else the tool's conservative assumption) at the machine's cap;
//   2. reserves it in the unit's spend ledger, the one pva_budget_status
//      reads (a run tied to no unit: the library's own ledger; a batch of
//      units sharing one machine: each unit its part, by weight), and refuses
//      before anything starts when it does not fit the budget;
//   3. starts the machine with withRentedMachine (lease, SSH, always deleted,
//      also on an error or Ctrl-C), runs the work;
//   4. settles what it really cost (seconds × the provider's price) with its
//      detail: provider, machine, type, region, seconds, price per hour, job,
//      units, unit, lease;
//   5. records the run's start and per-unit times, for the next estimate.
//
// Nothing about providers, types or prices is written here: they are the
// machines file's, and the measurements are the installation's.
// ---------------------------------------------------------------------------

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { load as loadYaml } from "js-yaml";
import {
  MachineError, rentedMachine, withRentedMachine,
  type Lease, type Machine, type RentedSession, type StopReport, type WithRentedOptions,
} from "@av/machines";
import {
  formatMoney, LIBRARY_LEDGER_REF, RENTED_MACHINE_CAPABILITY, resolveBudgetEnvelope, resolveLibraryBudget, toMicros, withSpend, type SpendCall,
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

/** One line for a tool's progress and answer. */
export function estimateLine(e: RentedEstimate, unitName = "units"): string {
  return `${e.machine}: about ${Math.round(e.seconds)} s (start ${Math.round(e.startSeconds)} s + ${e.units} ${unitName} ${Math.round(e.workSeconds)} s, ${e.basis}), ` +
    `at most $${e.usd.toFixed(3)} at its cap of $${e.pricePerHour}/h; the machine is deleted when the batch is done`;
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
  /**
   * Several units share the machine (a batch of episodes on one start): each
   * reserves and is charged its part of the estimate and of the real cost, by
   * weight (seconds of video, frames). Instead of `unit`.
   */
  split?: { unit: RentedUnit; weight: number }[];
  estimate: RentedEstimate;
  /** The role or recipe the machine's prepared image would have (images.json). */
  recipe?: string;
  fingerprint?: string;
  owner?: string;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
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
  const nameOf = (u: RentedUnit) => `${u.channel}/${u.series}/${u.episode}`;
  // Who pays, and how much of it: one unit (or the library), or a batch's units by weight.
  const split = (run.split ?? []).filter((s) => s.weight > 0);
  const totalWeight = split.reduce((n, s) => n + s.weight, 0);
  const payers = split.length > 0
    ? await Promise.all(split.map(async (s) => ({ ...(await resolveBudgetEnvelope(run.libraryRoot, s.unit, (t) => loadYaml(t))), ref: s.unit, unitName: nameOf(s.unit), share: s.weight / totalWeight })))
    : [run.unit
      ? { ...(await resolveBudgetEnvelope(run.libraryRoot, run.unit, (t) => loadYaml(t))), ref: run.unit, unitName: nameOf(run.unit), share: 1 }
      : { ...(await resolveLibraryBudget(run.libraryRoot, (t) => loadYaml(t))), ref: LIBRARY_LEDGER_REF, unitName: "library", share: 1 }];
  const shared = payers.length > 1;
  const unitName = shared ? payers.map((p) => p.unitName).join(", ") : payers[0]!.unitName;
  run.onLog?.(`estimate: ${estimateLine(run.estimate, run.unitName)}${shared ? `; shared by ${payers.length} units by ${run.unitName ?? "units"}` : ""}`);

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
  /** The whole machine's run: what it gave, what it cost in dollars, its settle detail. */
  type Whole = { value: Outcome; usd: number; providerRequestId: string; detail: Record<string, unknown> };
  const onLedgerError = (e: Error) => console.warn(`spend ledger: ${e.message}`);
  const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

  // One reservation per payer, nested: each refuses before anything starts when its part does not fit.
  const nest = async (i: number, spends: SpendCall[]): Promise<Whole> => {
    if (i === payers.length) return perform(spends);
    const p = payers[i]!;
    return withSpend<Whole>(p.ledgerDir, {
      episode: p.ref, actor: "pi", capability: RENTED_MACHINE_CAPABILITY, provider, profile: run.machine,
      purpose: `${run.job} ×${run.units} ${run.unitName ?? "units"} on ${run.machine}${shared ? ` (${Math.round(p.share * 100)}% of a batch of ${payers.length})` : ""}`,
      estimate: { currency: "USD", micros: toMicros(run.estimate.usd * p.share) }, priced: true, envelope: p.envelope,
      detail: {
        kind: "rented-machine", provider, machine: run.machine, job: run.job, units: run.units, ...(run.unitName ? { unitName: run.unitName } : {}),
        unit: p.unitName, estimateSeconds: Math.round(run.estimate.seconds), maxPerHour: run.estimate.pricePerHour, estimateBasis: run.estimate.basis,
        ...(shared ? { share: round6(p.share), batch: payers.map((q) => q.unitName) } : {}),
      },
    }, async (spend) => {
      const whole = await nest(i + 1, [...spends, spend]);
      return {
        value: whole, cost: { currency: "USD", micros: toMicros(whole.usd * p.share) }, providerRequestId: whole.providerRequestId,
        detail: shared ? { ...whole.detail, share: round6(p.share), batchCost: whole.usd, batch: payers.map((q) => q.unitName) } : whole.detail,
      };
    }, { onLedgerError });
  };

  const perform = async (spends: SpendCall[]): Promise<Whole> => {
    for (const s of spends) s.sending();
    try {
      const done = await withRentedMachine(machines, run.machine, (session) => run.work({ ...session, ready: () => void (readyAt ??= clock()) }), {
        ...options,
        // The provider's own progress (types tried, the pod waiting for its address) goes to the tool's log.
        ...(run.onLog ? { deps: { ...(options.deps ?? {}), log: options.deps?.log ?? run.onLog } } : {}),
        ...(run.owner ? { owner: run.owner } : {}),
        ...(run.signal ? { signal: run.signal } : {}),
        images: { file: join(run.libraryRoot, IMAGES_RELATIVE), recipe: run.recipe ?? run.job, ...(run.fingerprint ? { fingerprint: run.fingerprint } : {}) },
        onStopped: (report) => void (stopped = report),
      });
      return { value: { ok: true as const, done }, usd: done.cost, providerRequestId: done.lease.id, detail: settleDetail(done.lease, done, { ok: true }) };
    } catch (e) {
      const left = stopped as (StopReport & { lease: Lease }) | null;
      if (!left) {
        // Never created, nothing billed: released. Created but not shown gone: settled at the estimate (the error names its lease).
        if (e instanceof MachineError && NEVER_STARTED.has(e.code)) for (const s of spends) s.refused();
        throw e;
      }
      return {
        value: { ok: false as const, error: e, report: left }, usd: left.cost, providerRequestId: left.lease.id,
        detail: settleDetail(left.lease, left, { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : String(e) }),
      };
    }
  };

  const outcome = (await nest(0, [])).value;

  if (!outcome.ok) {
    const e = outcome.error;
    const said = `${run.machine} was deleted after ${Math.round(outcome.report.seconds)} s; it cost ${formatMoney(toMicros(outcome.report.cost), "USD")}, recorded in the ${unitName} ledger${shared ? "s by share" : ""}`;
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
