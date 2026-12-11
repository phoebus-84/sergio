// ---------------------------------------------------------------------------
// Every run on a rented machine, through one door (ADR-0060)
// ---------------------------------------------------------------------------
// A rented machine costs money every second it lives. Whatever the job (a
// Blender batch, speech, a render, a workflow on a rented GPU, LivePortrait,
// ACE), a tool runs it with `runRented`, which:
//
//   1. states the estimate (start + the job's fixed overhead + work, from
//      this installation's measured runs, else the tool's conservative
//      assumption) at the machine's cap, and the cap to approve (the estimate
//      with a margin, never less than the start plus RENTED_FLOOR_SECONDS);
//   2. starts nothing without the operator's approval: the call carries
//      `approvedUsd`, the cap the operator approved after being told the
//      estimate and the cap. Without it, or under the estimate, nothing is
//      reserved or started and the tool answers RentedApprovalNeeded's
//      answer (rentedApproval, approvalAnswer). A settings default may
//      choose a rented machine, never approve it;
//   3. reserves the run's ceiling, the approved cap (never more than the
//      budget has left), in the unit's spend ledger, the one
//      pva_budget_status reads (a run tied to no unit: the library's own
//      ledger; a batch of units sharing one machine: each unit its part, by
//      weight), and refuses before anything starts when even the estimate
//      does not fit the budget;
//   4. starts the machine with withRentedMachine (lease, SSH, always deleted,
//      also on an error or Ctrl-C), runs the work, and stops it when the
//      ceiling runs out (maxSeconds: the ceiling at the machine's cap per
//      hour, so the run can never cost more than was approved and reserved);
//   5. settles what it really cost (seconds × the provider's price) with its
//      detail: provider, machine, type, region, seconds, price per hour, job,
//      units, unit, lease;
//   6. records the run's start and per-unit times, for the next estimate.
//
// Ctrl-C deletes the machine (withRentedMachine) and the process exits only
// once the run has settled what the machine lived. A process that ends
// otherwise (the MCP server closing, Pi quitting) calls stopRentedOnExit
// first: every machine it rented is stopped (@av/machines' stopOpenLeases)
// and its run settled, or the lease left is named; from then on no run
// starts.
//
// A machine that could not be shown deleted may still be billing: its
// reservation (each payer's, for a batch) is not settled at the estimate but
// left open (counted against the budget), and the lease keeps where it is
// (`meta.spend`: one, or a batch's payers with their shares), so stopping the
// machine later (the operator's `sergio machines stop`, rented-admin.ts)
// settles its real cost there (stopAndSettle), each payer its share; a payer
// whose ledger cannot be written then is kept in .render/unsettled until it
// is. The lease also names the process that rented it (`meta.process`), so
// the operator's list tells a machine a live run holds from one left.
//
// Nothing about providers, types or prices is written here: they are the
// machines file's, and the measurements are the installation's.
// ---------------------------------------------------------------------------

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { load as loadYaml } from "js-yaml";
import { Type } from "typebox";
import {
  ESTIMATES_FILE, MachineError, readLeases, rentedMachine, stopOpenLeases, withFileLock, withRentedMachine, writeWhole,
  type ClosedLease, type Lease, type Machine, type RentedSession, type StopReport, type WithRentedOptions,
} from "@av/machines";
import {
  formatMoney, LIBRARY_LEDGER_REF, readBudget, RENTED_MACHINE_CAPABILITY, resolveBudgetEnvelope, resolveLibraryBudget, settleSpend, toMicros, withSpend,
  type BudgetEnvelope, type EpisodeRef, type SpendCall,
} from "@studio/contracts/src/budget.mjs";
import { machineDeps, studioMachines } from "./machines.js";

export const LEASES_RELATIVE = join(".render", "leases");
export const IMAGES_RELATIVE = join(".render", "images.json");
export const RENTED_SPEEDS_RELATIVE = join(".render", "rented-speeds.json");
/** Machines stopped whose cost is not yet settled in every ledger their lease named (stopAndSettle). */
export const UNSETTLED_RELATIVE = join(".render", "unsettled");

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
  /** Seconds the job takes once whatever its units (a program's start, a first frame's shaders), stated by the tool. */
  overheadSeconds: number;
  /** Seconds of work for all the units, the overhead not included. */
  workSeconds: number;
  seconds: number;
  /** The machine's cap: the most an hour can cost. */
  pricePerHour: number;
  /** Dollars, at the cap. */
  usd: number;
  /** "measured": from this installation's earlier runs; "assumed": the tool's first guess. */
  basis: "measured" | "assumed";
}

/** One run's times: `image` is what it started from; `atLeast` marks a run its time limit cut, whose unit took more. */
interface SpeedSample {
  startSeconds: number;
  secondsPerUnit: number;
  image?: string;
  atLeast?: true;
}

interface Speed {
  /** SPEED_PERCENTILE of the samples' starts and per-unit times (what an older reader takes as the speed). */
  startSeconds: number;
  secondsPerUnit: number;
  runs: number;
  /** The last SPEED_SAMPLES runs, the newest last. A record written before them is its own one sample. */
  samples?: SpeedSample[];
}

/** Runs kept per machine and job; the estimate is a high percentile of them, so one fast run does not cut the next limit short. */
const SPEED_SAMPLES = 20;
const SPEED_PERCENTILE = 0.9;

/** The nearest-rank percentile: with fewer than ten runs, the slowest. */
function percentile(values: number[], p = SPEED_PERCENTILE): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

const samplesOf = (speed: Speed): SpeedSample[] => (speed.samples?.length ? speed.samples : [{ startSeconds: speed.startSeconds, secondsPerUnit: speed.secondsPerUnit }]);

/** A record's speed for the next run: starts from the same image when it is known and was measured, else from all. */
function speedOf(speed: Speed, image: string | undefined): { startSeconds: number; secondsPerUnit: number } {
  const samples = samplesOf(speed);
  const same = image ? samples.filter((x) => x.image === image) : [];
  return { startSeconds: percentile((same.length > 0 ? same : samples).map((x) => x.startSeconds)), secondsPerUnit: percentile(samples.map((x) => x.secondsPerUnit)) };
}

type Speeds = Record<string, Record<string, Speed>>;

/**
 * The measured speeds. A file that does not parse is no measurement for an
 * estimate (`{}`); for a rewrite (`strict`) it is refused, so one bad write
 * never wipes every machine's history.
 */
function readSpeeds(file: string, strict = false): Speeds {
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf-8")) as { machines?: Speeds };
    return value.machines ?? {};
  } catch (e) {
    if (strict) throw new MachineError("bad-machines-file", `${file} does not parse (${e instanceof Error ? e.message : String(e)}): fix or remove it; this run's speed is not recorded`);
    return {};
  }
}

/**
 * What a run of `units` of `job` on `machine` should take and cost, at its
 * cap: the start and the per-unit time measured here (a high percentile of
 * the last runs; the starts from `expected.image` when the tool knows what
 * the machine will start from), else `assumed`; plus the job's fixed
 * overhead, which the tool states (`assumed.overheadSeconds`).
 */
export function estimateRented(
  libraryRoot: string, machine: Machine, job: string, units: number,
  assumed: { startSeconds: number; secondsPerUnit: number; overheadSeconds?: number },
  expected: { image?: string } = {},
): RentedEstimate {
  if (!machine.provision) throw new MachineError("not-rented", `${machine.name} is not rented`);
  const speeds = readSpeeds(join(libraryRoot, RENTED_SPEEDS_RELATIVE));
  // This machine's own runs first; else the slowest measured run of a type it may get (another
  // machine entry, same provider and type: a renamed or new entry starts from what was measured).
  const byType = candidateTypes(machine).map((t) => speeds[typeKey(machine.provision!.provider, t)]?.[job]).filter((x): x is Speed => !!x).map((x) => speedOf(x, expected.image));
  const own = speeds[machine.name]?.[job];
  const measured = own
    ? speedOf(own, expected.image)
    : (byType.length ? byType.reduce((a, b) => (a.startSeconds + a.secondsPerUnit * units >= b.startSeconds + b.secondsPerUnit * units ? a : b)) : undefined);
  const speed = measured ?? assumed;
  const overheadSeconds = Math.max(0, assumed.overheadSeconds ?? 0);
  const workSeconds = units * speed.secondsPerUnit;
  const seconds = speed.startSeconds + overheadSeconds + workSeconds;
  const pricePerHour = machine.provision.maxPerHour;
  return {
    machine: machine.name, job, units, startSeconds: speed.startSeconds, overheadSeconds, workSeconds, seconds, pricePerHour,
    usd: (seconds * pricePerHour) / 3600, basis: measured ? "measured" : "assumed",
  };
}

/** The cap to approve is the estimate and this share more: a slower machine of the same type, a slower image pull. */
export const RENTED_CAP_MARGIN = 0.25;
/** …and never less than the start plus this: a short job (a one-frame preview) is not killed while its program starts. */
export const RENTED_FLOOR_SECONDS = 300;

/** The longest a rented machine may live (@av/machines' MAX_LEASE_SECONDS, a day): a longer limit is refused at the start. */
export const RENTED_MAX_SECONDS = 86_400;

/** The most a stop waits for a create in flight before deleting the machine (withRentedMachine's holdWaitSeconds). */
export const RENTED_HOLD_WAIT_SECONDS = 120;
/** What a provider may take to show a machine deleted. */
export const RENTED_DELETE_SECONDS = 60;
/**
 * A machine is billed until it is shown deleted, not until its time limit:
 * the limit leaves this much of the ceiling for the stop (the hold, the
 * delete), so a run stopped at its limit still costs no more than its ceiling.
 */
export const RENTED_STOP_SECONDS = RENTED_HOLD_WAIT_SECONDS + RENTED_DELETE_SECONDS;

/** Dollars as an approval names them: rounded up to the cent, so the amount said is never under the amount meant. */
export const centsUp = (usd: number): number => Math.ceil(Math.round(usd * 1e6) / 1e4) / 100;

/**
 * How long the machine may be billed at the cap to ask for: the estimate and a
 * quarter, never under its start, overhead and RENTED_FLOOR_SECONDS; and the
 * stop after it (RENTED_STOP_SECONDS), which the time limit leaves out.
 */
export function suggestedCapSeconds(e: RentedEstimate): number {
  return Math.min(RENTED_MAX_SECONDS, Math.ceil(Math.max(e.seconds * (1 + RENTED_CAP_MARGIN), e.startSeconds + e.overheadSeconds + RENTED_FLOOR_SECONDS)) + RENTED_STOP_SECONDS);
}

/** The cap to ask the operator for, in dollars up to the cent: what the machine costs at its cap per hour for suggestedCapSeconds. */
export function suggestedCap(e: RentedEstimate): number {
  return Math.max(0.01, centsUp((suggestedCapSeconds(e) * e.pricePerHour) / 3600));
}

/**
 * The most seconds a run may last: what its ceiling (the approved cap, never
 * more than the budget allows; default: suggestedCap) buys at the machine's
 * cap per hour, less the stop (RENTED_STOP_SECONDS: the machine is billed
 * until it is shown deleted), and never more than RENTED_MAX_SECONDS. Past
 * it the work is stopped and the machine deleted (withRentedMachine's
 * maxSeconds): at any price up to the cap, the run costs no more than its
 * ceiling.
 */
export function rentedTimeLimit(e: RentedEstimate, ceilingUsd = suggestedCap(e)): number {
  const perSecond = e.pricePerHour / 3600;
  if (!(perSecond > 0)) return Math.min(RENTED_MAX_SECONDS, Math.max(1, Math.ceil(e.seconds)));
  // rounded to the millisecond first: floating point would give 179.99999999999997 for 180
  const bought = Math.floor(Math.round((ceilingUsd / perSecond) * 1000) / 1000);
  return Math.min(RENTED_MAX_SECONDS, Math.max(1, bought - RENTED_STOP_SECONDS));
}

/**
 * The least cap that approves a run: its estimate, and the stop after it
 * (RENTED_STOP_SECONDS at the machine's cap), which the time limit leaves
 * out of the ceiling. A cap of just the estimate would stop the machine
 * before the work it estimates is done.
 */
export function leastCap(e: RentedEstimate): number {
  return e.usd + (RENTED_STOP_SECONDS * e.pricePerHour) / 3600;
}

/** One line for a tool's progress and answer. */
export function estimateLine(e: RentedEstimate, unitName = "units"): string {
  return `${e.machine}: about ${Math.round(e.seconds)} s (start ${Math.round(e.startSeconds)} s${e.overheadSeconds > 0 ? ` + overhead ${Math.round(e.overheadSeconds)} s` : ""} + ` +
    `${e.units} ${unitName} ${Math.round(e.workSeconds)} s, ${e.basis}), about $${e.usd.toFixed(3)} at its cap of $${e.pricePerHour}/h; ` +
    `the cap to approve: $${suggestedCap(e).toFixed(2)} (the machine is stopped after ${rentedTimeLimit(e)} s at that cap), and it is deleted when the batch is done`;
}

// ---------------------------------------------------------------------------
// The operator's approval (ADR-0060): checked here, for every tool
// ---------------------------------------------------------------------------

/** What every tool that can start a rented machine says of `approvedUsd` (pva_run_job too): one name, one meaning. */
export const APPROVED_USD_DESCRIPTION = "the cap in USD the operator approved for this run, after you told them the estimate and the cap";

/** The `approvedUsd` parameter of every tool that can start a rented machine. */
export const APPROVED_USD_PARAM = Type.Optional(Type.Number({
  exclusiveMinimum: 0,
  description: `${APPROVED_USD_DESCRIPTION[0]!.toUpperCase()}${APPROVED_USD_DESCRIPTION.slice(1)}. Only a rented machine needs it (a fixed workstation or local costs nothing per run); ` +
    "without it, or under the estimate and the machine's stop, nothing is started and the answer gives the estimate and the cap to ask for. A settings default may choose a rented machine, never approve it",
}));

/** Why a rented run did not start, and what to ask the operator: the tool's answer, not an error. */
export interface RentedApproval {
  started: false;
  approval: "needed" | "under-the-estimate";
  machine: string;
  /** The machine's cap per hour: the most an hour can cost. */
  pricePerHour: number;
  /** Machines started together, when more than one. */
  machines?: number;
  /** What the run should cost and take (rounded up to the cent). */
  estimate: { usd: number; seconds: number; basis: RentedEstimate["basis"] };
  /** The cap to ask for: the most it may cost (rounded up to the cent), and how long each machine may then live. */
  cap: { usd: number; seconds: number };
  /** What the call carried, when it carried something under the estimate. */
  approvedUsd?: number;
  next: string;
}

/** Thrown by runRented (and the tools' own early checks) when the call carries no approval, or one under the estimate. Nothing was reserved or started. */
export class RentedApprovalNeeded extends Error {
  readonly code = "approval-needed";
  constructor(readonly answer: RentedApproval) {
    super(answer.next);
    this.name = "RentedApprovalNeeded";
  }
}

/**
 * Whether `approvedUsd` approves a run of these estimates (one per machine
 * started together): null when it does, else what to ask the operator. A
 * number under the estimate, or none, never starts anything.
 */
export function rentedApproval(estimates: readonly RentedEstimate[], approvedUsd: number | undefined, what = "this run"): RentedApproval | null {
  if (estimates.length === 0) return null;
  const usd = estimates.reduce((n, e) => n + e.usd, 0);
  const least = estimates.reduce((n, e) => n + leastCap(e), 0);
  const given = typeof approvedUsd === "number" && Number.isFinite(approvedUsd) && approvedUsd > 0 ? approvedUsd : undefined;
  // a cent's millionth of slack: an amount said to the cent is not refused for floating point
  if (given !== undefined && given + 1e-9 >= least) return null;
  const leastSaid = centsUp(least).toFixed(2);
  const first = estimates[0]!;
  const machine = [...new Set(estimates.map((e) => e.machine))].join(", ");
  const estimate = { usd: centsUp(usd), seconds: Math.round(Math.max(...estimates.map((e) => e.seconds))), basis: estimates.every((e) => e.basis === "measured") ? "measured" as const : "assumed" as const };
  const cap = { usd: centsUp(estimates.reduce((n, e) => n + suggestedCap(e), 0)), seconds: Math.max(...estimates.map((e) => rentedTimeLimit(e))) };
  const several = estimates.length > 1 ? `${estimates.length} rented ${machine} started together` : `the rented ${machine}`;
  const said = `${what} would start ${several} at up to $${first.pricePerHour}/h: about ${estimate.seconds} s and $${estimate.usd.toFixed(2)} (${estimate.basis}); ` +
    `the cap to ask for is $${cap.usd.toFixed(2)} (the machine is stopped once that is spent, after ${cap.seconds} s at most)`;
  const next = given === undefined
    ? `Nothing was reserved or started: ${said}. Tell the operator the estimate and the cap; once they approve, call again with the same arguments and approvedUsd set to the cap they approved (at least $${leastSaid}: the estimate and the machine's stop).`
    : `Nothing was reserved or started: approvedUsd $${given} is under $${leastSaid}, the estimate and the machine's stop. ${said[0]!.toUpperCase()}${said.slice(1)}. Ask the operator for a cap of at least $${leastSaid} (the estimate and the machine's stop), then call again with approvedUsd set to it.`;
  return {
    started: false, approval: given === undefined ? "needed" : "under-the-estimate", machine, pricePerHour: first.pricePerHour,
    ...(estimates.length > 1 ? { machines: estimates.length } : {}), estimate, cap, ...(given !== undefined ? { approvedUsd: given } : {}), next,
  };
}

/** Throws RentedApprovalNeeded unless `approvedUsd` approves these estimates. */
export function requireApproval(estimates: readonly RentedEstimate[], approvedUsd: number | undefined, what?: string): void {
  const asked = rentedApproval(estimates, approvedUsd, what);
  if (asked) throw new RentedApprovalNeeded(asked);
}

/** A tool's answer for a run that waits for the operator's approval (not an error); null for any other throw. */
export function approvalAnswer(e: unknown): { content: { type: "text"; text: string }[]; details: Record<string, unknown> } | null {
  if (!(e instanceof RentedApprovalNeeded)) return null;
  return { content: [{ type: "text", text: JSON.stringify(e.answer, null, 2) }], details: e.answer as unknown as Record<string, unknown> };
}

/** Who pays for a run, as runRented resolves it: the budget, the ledger and the share of the run. */
interface Payer {
  envelope: BudgetEnvelope | null;
  ledgerDir: string;
  share: number;
}

/**
 * A run's ceiling: what it may cost at most, so what is reserved and what
 * sets its time limit. The approved cap, but never more than any payer's
 * budget has left for its share; never under the least cap (leastCap: the
 * estimate and the stop; a budget that cannot take even that refuses the
 * reservation, as before).
 */
export async function rentedCeiling(payers: readonly Payer[], leastUsd: number, approvedUsd: number): Promise<{ usd: number; budgetBound: boolean }> {
  let room = Infinity;
  for (const p of payers) {
    // a budget in another currency refuses a USD reservation itself
    if (!p.envelope || p.envelope.currency !== "USD") continue;
    const budget = await readBudget(p.ledgerDir, { envelope: p.envelope });
    const remaining = Math.max(0, p.envelope.limitMicros - budget.committedMicros) / 1e6;
    room = Math.min(room, p.share > 0 ? remaining / p.share : Infinity);
  }
  const usd = Math.max(leastUsd, Math.min(approvedUsd, room));
  return { usd, budgetBound: room < approvedUsd };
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
 * Adds a run's measured times to the installation's record (its last
 * SPEED_SAMPLES runs; the figures are their high percentile): under the
 * machine's name and, when `type` is given (provider and the type it got),
 * under that type too, so another entry of the same type starts from it.
 * `image` is what the machine started from; `atLeast` marks a run its time
 * limit cut, whose per-unit time is a floor.
 */
export function recordSpeed(
  libraryRoot: string, machine: string, job: string,
  measured: { startSeconds: number; secondsPerUnit: number; image?: string; atLeast?: boolean },
  type?: { provider: string; type: string },
): void {
  const file = join(libraryRoot, RENTED_SPEEDS_RELATIVE);
  // two batches ending together: each re-reads and rewrites under the lock, through a temporary name of its own
  withFileLock(file, () => {
    const speeds = readSpeeds(file, true);
    const sample: SpeedSample = {
      startSeconds: measured.startSeconds, secondsPerUnit: measured.secondsPerUnit,
      ...(measured.image ? { image: measured.image } : {}), ...(measured.atLeast ? { atLeast: true as const } : {}),
    };
    const fold = (key: string) => {
      const old = speeds[key]?.[job];
      const samples = [...(old ? samplesOf(old) : []), sample].slice(-SPEED_SAMPLES);
      const figures = speedOf({ startSeconds: 0, secondsPerUnit: 0, runs: 0, samples }, undefined);
      speeds[key] = { ...(speeds[key] ?? {}), [job]: { ...figures, runs: (old?.runs ?? 0) + 1, samples } };
    };
    fold(machine);
    if (type) fold(typeKey(type.provider, type.type));
    writeWhole(file, `${JSON.stringify({ version: 1, machines: speeds }, null, 2)}\n`);
  });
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
  /**
   * The cap in USD the operator approved for this run, after being told the
   * estimate and the cap. Without it, or under the estimate, nothing is
   * reserved or started: RentedApprovalNeeded is thrown. It is the run's
   * ceiling: reserved, and the machine's time limit at its cap per hour.
   */
  approvedUsd?: number;
  /** The role or recipe the machine's prepared image would have (images.json). */
  recipe?: string;
  fingerprint?: string;
  owner?: string;
  /** Aborting it stops the work and deletes the machine; what it lived is still settled. */
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /**
   * Told each reservation's id and the ledger it is in (the unit's name:
   * channel/series/episode, or "library"), once the ceiling is reserved:
   * once per payer, for a batch.
   */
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
  /** What the run was allowed to cost (the approved cap, or less when the budget had less left), and so its time limit. */
  ceiling: { usd: number; seconds: number };
}

/** Where a lease's run is paid: the ledger (relative to the library), the unit and the open reservation. */
export interface LeaseSpend {
  ledger: string;
  episode: EpisodeRef;
  reserveId: string;
  /** The unit, for messages: channel/series/episode, or "library". */
  unit: string;
  /** Its part of the machine's cost, when several units shared the machine (a batch); absent: all of it. */
  share?: number;
}

/**
 * How a machine left running is stopped (and its reservation settled): the
 * operator's command (studio/agent/cli/machines.ts). The agent cannot run
 * it: its messages ask the operator to.
 */
export const RENTED_STOP_HINT = "sergio machines stop";

/** The stop command for one lease, quoted as a message names it; without an id, `<lease>`. */
export const stopCommand = (id?: string): string => `\`${RENTED_STOP_HINT} ${id ?? "<lease>"}\``;

/** Which process rented a machine, kept in its lease (`meta.process`): a lease whose process has ended is left. */
export interface LeaseProcess {
  pid: number;
  host: string;
}

/** This process, as a lease it writes names it. */
export const thisProcess = (): LeaseProcess => ({ pid: process.pid, host: hostname() });

/** What a GB-month of a prepared image costs at its provider: data shipped with @av/machines (imageStorage), never code. */
export function imageStoragePrice(provider: string): number {
  try {
    const data = JSON.parse(readFileSync(ESTIMATES_FILE, "utf-8")) as { imageStorage?: Record<string, { pricePerGbMonth?: number }> };
    const price = data.imageStorage?.[provider]?.pricePerGbMonth;
    return typeof price === "number" && price >= 0 ? price : 0;
  } catch {
    return 0;
  }
}

/** A ledger's folder as a lease keeps it: relative to the library, with forward slashes. */
export function ledgerRelative(libraryRoot: string, ledgerDir: string): string {
  return relative(libraryRoot, ledgerDir).split(sep).join("/");
}

function readLeaseSpend(spend: Partial<LeaseSpend> | undefined): LeaseSpend | null {
  if (!spend || typeof spend.ledger !== "string" || typeof spend.reserveId !== "string" || !spend.episode || typeof spend.episode !== "object") return null;
  const { channel, series, episode } = spend.episode as Partial<EpisodeRef>;
  if (typeof channel !== "string" || typeof series !== "string" || typeof episode !== "string") return null;
  return {
    ledger: spend.ledger, episode: { channel, series, episode }, reserveId: spend.reserveId, unit: typeof spend.unit === "string" ? spend.unit : `${channel}/${series}/${episode}`,
    ...(typeof spend.share === "number" && spend.share > 0 && spend.share <= 1 ? { share: spend.share } : {}),
  };
}

/** Every reservation a lease's run is paid from (meta.spend: one, or a batch's payers each with its share). */
export function leaseSpends(lease: Lease): LeaseSpend[] {
  const spend = (lease.meta as { spend?: Partial<LeaseSpend> | Partial<LeaseSpend>[] } | undefined)?.spend;
  const list = Array.isArray(spend) ? spend.map(readLeaseSpend) : [readLeaseSpend(spend)];
  return list.every((x): x is LeaseSpend => x !== null) ? list : [];
}

/** The reservation a lease's run is paid from, when the lease names one only (meta.spend). */
export function leaseSpend(lease: Lease): LeaseSpend | null {
  const spends = leaseSpends(lease);
  return spends.length === 1 ? spends[0]! : null;
}

export interface LeftoverSettlement {
  /** True when the open reservation (every one, for a batch) now holds the machine's real cost. */
  settled: boolean;
  /** The ledger it is in: channel/series/episode, or "library"; a batch's, joined. */
  ledger?: string;
  reserveId?: string;
  /** Why nothing was settled. */
  reason?: string;
  /** Not settled for a reason that may pass (the ledger locked or not writable): worth trying again. */
  retry?: boolean;
  /** A batch's payers, each settled at its share. */
  parts?: LeftoverSettlement[];
}

/** Ledger refusals that may pass on a later try; any other (already closed, invalid) never will. */
const RETRYABLE = new Set(["BUDGET_UNAVAILABLE", "BUDGET_UNRECORDED"]);

/**
 * Settles the real cost of a leased machine stopped after its run (a machine
 * the run could not show deleted, or a run whose process died) against the
 * reservations its lease names, each payer at its share. A lease without one,
 * or a reservation already closed, settles nothing and says why.
 */
export async function settleLeftover(libraryRoot: string, lease: Lease, report: StopReport): Promise<LeftoverSettlement> {
  const spends = leaseSpends(lease);
  if (spends.length === 0) return { settled: false, reason: "the lease names no reservation (started by an older studio, or not by a tool)" };
  const one = async (spend: LeaseSpend): Promise<LeftoverSettlement> => {
    const ledgerDir = resolve(libraryRoot, spend.ledger);
    const inside = relative(resolve(libraryRoot), ledgerDir);
    if (inside.startsWith("..") || isAbsolute(inside)) return { settled: false, ledger: spend.unit, reserveId: spend.reserveId, reason: `the lease's ledger ${spend.ledger} is outside the library` };
    const share = spend.share ?? 1;
    const result = await settleSpend(ledgerDir, {
      episode: spend.episode, actor: "pi", reserveId: spend.reserveId,
      cost: { currency: "USD", micros: toMicros(report.cost * share) }, basis: "provider", providerRequestId: lease.id,
      detail: {
        type: lease.type, ...(lease.region ? { region: lease.region } : {}), seconds: Math.round(report.seconds * 10) / 10,
        pricePerHour: lease.pricePerHour, cost: report.cost, lease: lease.id, ok: false, stoppedAfterRun: true,
        ...(spend.share !== undefined ? { share: spend.share, batchCost: report.cost } : {}),
      },
    });
    return result.ok
      ? { settled: true, ledger: spend.unit, reserveId: spend.reserveId }
      : { settled: false, ledger: spend.unit, reserveId: spend.reserveId, reason: result.reason, ...(RETRYABLE.has(result.code) ? { retry: true } : {}) };
  };
  if (spends.length === 1) return one(spends[0]!);
  const parts: LeftoverSettlement[] = [];
  for (const spend of spends) parts.push(await one(spend));
  const failed = parts.filter((x) => !x.settled);
  return {
    settled: failed.length === 0, ledger: parts.map((x) => x.ledger).join(", "),
    ...(failed.length > 0 ? { reason: failed.map((x) => `${x.ledger}: ${x.reason}`).join("; ") } : {}),
    ...(failed.some((x) => x.retry) ? { retry: true } : {}),
    parts,
  };
}

/** A stopped machine whose cost is not settled everywhere yet, kept until it is: its lease's meta.spend names what is left. */
export interface UnsettledStop {
  lease: Omit<Lease, "file">;
  /** What the machine lived; absent while its stop is under way (or if the process died during it). */
  report?: StopReport;
  at: string;
}

const unsettledFile = (libraryRoot: string, id: string) => join(libraryRoot, UNSETTLED_RELATIVE, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);

function writeUnsettled(libraryRoot: string, record: UnsettledStop): void {
  const file = unsettledFile(libraryRoot, record.lease.id);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Every stopped machine whose cost is still to settle (UNSETTLED_RELATIVE), oldest first. */
export function readUnsettled(libraryRoot: string): UnsettledStop[] {
  const dir = join(libraryRoot, UNSETTLED_RELATIVE);
  if (!existsSync(dir)) return [];
  const found: UnsettledStop[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    try {
      const record = JSON.parse(readFileSync(join(dir, name), "utf-8")) as UnsettledStop;
      if (record?.lease && typeof record.lease.id === "string") found.push(record);
    } catch {
      // a record cut short is not one: list and stop skip it
    }
  }
  return found.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Settles what a stopped machine lived against the reservations its lease
 * names, and keeps on disk what could not be settled: a payer whose ledger
 * was locked or not writable stays in the machine's unsettled record (the
 * lease itself is gone with the machine), for settleUnsettled to retry. Every
 * other payer is settled once, never again.
 */
async function settleKeeping(libraryRoot: string, lease: Omit<Lease, "file">, report: StopReport): Promise<LeftoverSettlement> {
  const full = { ...lease, file: "" } as Lease;
  const budget = await settleLeftover(libraryRoot, full, report);
  const spends = leaseSpends(full);
  const parts = budget.parts ?? [budget];
  const left = spends.filter((spend) => parts.some((p) => p.reserveId === spend.reserveId && !p.settled && p.retry));
  if (left.length === 0) {
    rmSync(unsettledFile(libraryRoot, lease.id), { force: true });
    return budget;
  }
  const meta = (lease.meta ?? {}) as Record<string, unknown>;
  writeUnsettled(libraryRoot, { lease: { ...lease, meta: { ...meta, spend: Array.isArray(meta.spend) ? left : left[0] } }, report, at: new Date().toISOString() });
  return budget;
}

/**
 * Stops a leased machine (`stop`: stopRented, which removes the lease once it
 * is gone) and settles its real cost against the reservations the lease
 * names, without ever losing them: the unsettled record is written before the
 * stop and kept until every payer's settlement is written. A stop that fails
 * leaves the lease as it was, and no record.
 */
export async function stopAndSettle(libraryRoot: string, lease: Lease, stop: () => Promise<StopReport>): Promise<{ report: StopReport; budget: LeftoverSettlement }> {
  const { file: _file, ...body } = lease;
  const at = new Date().toISOString();
  writeUnsettled(libraryRoot, { lease: body, at });
  let report: StopReport;
  try {
    report = await stop();
  } catch (e) {
    rmSync(unsettledFile(libraryRoot, lease.id), { force: true });
    throw e;
  }
  writeUnsettled(libraryRoot, { lease: body, report, at });
  return { report, budget: await settleKeeping(libraryRoot, body, report) };
}

/** Tries again to settle a stopped machine's unsettled record (its machine already gone). */
export async function settleUnsettled(libraryRoot: string, record: UnsettledStop): Promise<LeftoverSettlement> {
  if (!record.report) {
    throw new Error(`${record.lease.machine} (${record.lease.id}) was being stopped when its process ended: what it lived is unknown. ` +
      `Look it up in ${record.lease.provider}'s console, settle its reservations by hand, then remove ${unsettledFile(libraryRoot, record.lease.id)}`);
  }
  return settleKeeping(libraryRoot, record.lease, record.report);
}

/** Errors that mean no machine was ever created: nothing was billed. */
const NEVER_STARTED = new Set(["no-capacity", "over-price", "no-credentials", "unknown-provider", "not-rented", "no-machine", "bad-machines-file"]);

/**
 * Whether a rented start's error means nothing was made, so nothing billed
 * and its reservation is released: a start the provider refused, or a time
 * limit or a signal before any lease was written (both wait for a create in
 * flight, so with no lease nothing was made).
 */
export function nothingMade(e: unknown, made: boolean): boolean {
  return e instanceof MachineError && (NEVER_STARTED.has(e.code) || (!made && (e.code === "time-limit" || e.code === "interrupted")));
}

// --- When the process ends ------------------------------------------------

/** A rented run of this process not yet settled: what stopRentedOnExit waits for, and names if it cannot. */
interface RunInFlight {
  machine: string;
  lease: Lease | null;
  /** Its reservations, "<ledger> <reserveId>", once made. */
  reserved: string[];
  done: Promise<void>;
}
const IN_FLIGHT = new Set<RunInFlight>();
/** Why this process is closing, once it is: no run starts after it. */
let closing: string | null = null;

/** How long an exit waits for a run whose machine is gone to settle its cost (a local write). */
export const RENTED_SETTLE_WAIT_MS = 30_000;
/** How long an exit waits when the machine is not shown gone yet (a second Ctrl-C while it is deleted): the run's reservation stays open. */
const RENTED_LEAVE_WAIT_MS = 2_000;

export interface RentedClose {
  /** Every machine this process rented that was still running: stopped, or not and why. */
  closed: ClosedLease[];
  /** What may still be running or unsettled, one line each, naming its lease or reservation: to say on the way out. */
  left: string[];
}

/**
 * For a process about to end (the MCP server closing, Pi quitting): stops
 * every machine this process rented, through @av/machines' stopOpenLeases
 * (each run's work aborted, the machine deleted and its lease removed, the
 * run rejecting with `interrupted`), then waits (settleWaitMs at most) until
 * those runs have settled what each machine lived in its ledger. From the
 * first call on, no new run starts. A machine that cannot be shown deleted
 * keeps its lease and its reservation open: `left` names it, and how to stop
 * it. It never exits the process: await it, then exit.
 */
export async function stopRentedOnExit(reason: string, options: { settleWaitMs?: number } = {}): Promise<RentedClose> {
  closing ??= reason;
  const closed = await stopOpenLeases(reason);
  const waiting = [...IN_FLIGHT];
  if (waiting.length > 0) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(waiting.map((r) => r.done)), new Promise<void>((r) => (timer = setTimeout(r, options.settleWaitMs ?? RENTED_SETTLE_WAIT_MS)))]);
    clearTimeout(timer);
  }
  const left = [
    ...closed.filter((c) => !c.stopped).map((c) => `${c.machine}${c.id ? ` (${c.provider ?? "its provider"} ${c.id})` : ""} may still be running: ${c.problem ?? "it could not be shown deleted"}; ` +
      (c.file ? `its lease stays in ${c.file} and its reservation open until the operator stops it (${stopCommand(c.id)})` : `look for it in its provider's console`)),
    ...[...IN_FLIGHT].map((r) => `the run on ${r.machine}${r.lease ? ` (lease ${r.lease.id})` : ""} had not settled its cost when the process ended` +
      (r.reserved.length > 0 ? `: its reservation stays open (${r.reserved.join("; ")})` : "")),
  ];
  return { closed, left };
}

/**
 * Pi's session_shutdown and the MCP server's close (which emits it with no
 * reason): the process ends on "quit" or no reason, and every rented machine
 * is stopped (stopRentedOnExit); `say` gets what was stopped and what is
 * left. A session switch ("new", "resume", "fork") or a reload keeps the
 * process and its runs: null.
 */
export async function closeRentedOnShutdown(
  reason: string | undefined, say: (line: string, level: "info" | "error") => void = (line) => void process.stderr.write(`${line}\n`),
): Promise<RentedClose | null> {
  if (reason !== undefined && reason !== "quit") return null;
  const out = await stopRentedOnExit(reason === "quit" ? "Pi is quitting" : "the studio is closing");
  const stopped = out.closed.filter((c) => c.stopped).length;
  if (stopped > 0) say(`stopped ${stopped} rented machine${stopped > 1 ? "s" : ""} this process had started, each run's real cost settled in its ledger`, "info");
  for (const line of out.left) say(line, "error");
  return out;
}

/** The rent options the tools use; tests replace the provider and SSH through setMachineDeps({ rent }). */
function rentOptions(libraryRoot: string): Omit<WithRentedOptions, "onStopped"> {
  return { stateDir: join(libraryRoot, LEASES_RELATIVE), ...(machineDeps().rent ?? {}) };
}

/**
 * Runs `work` on the rented machine, its ceiling reserved before and its real
 * cost settled after in the unit's ledger (or the library's). Throws
 * `RentedApprovalNeeded` before anything is reserved when the call carries no
 * approved cap (or one under the estimate), and `SpendRefused` before anything
 * starts when the estimate does not fit the budget.
 */
export async function runRented<T>(run: RentedRun<T>): Promise<RentedOutcome<T>> {
  rentedMachine(studioMachines(run.libraryRoot), run.machine);
  requireApproval([run.estimate], run.approvedUsd);
  return inFlight(run.machine, (entry) => runApproved(run, run.approvedUsd!, entry));
}

/** What a run in flight tells stopRentedOnExit: its lease once made, its reservations once made. */
export interface InFlightRun {
  lease: Lease | null;
  /** "<ledger> <reserveId>", one per payer. */
  reserved: string[];
}

/**
 * Runs `run` as one of this process's rented runs (runRented's, and a
 * prepared image's build): refused once the process is closing; while it
 * runs, stopRentedOnExit waits for it to settle, or names what it left.
 */
export async function inFlight<T>(machine: string, run: (entry: InFlightRun) => Promise<T>): Promise<T> {
  if (closing) throw new MachineError("interrupted", `${closing}: no rented machine starts now (${machine} was not started, nothing reserved)`);
  let finish: () => void = () => undefined;
  const entry: RunInFlight = { machine, lease: null, reserved: [], done: new Promise<void>((r) => (finish = r)) };
  IN_FLIGHT.add(entry);
  try {
    return await run(entry);
  } finally {
    IN_FLIGHT.delete(entry);
    finish();
  }
}

/** Why this process is closing (stopRentedOnExit was called), or null: a run that has reserved and not started yet starts nothing then. */
export function rentedClosing(): string | null {
  return closing;
}

/** The leases this process's runs in flight hold: a lease of this process not among them is left. */
export function leasesInFlight(): Set<string> {
  return new Set([...IN_FLIGHT].map((r) => r.lease?.id).filter((id): id is string => id !== undefined));
}

async function runApproved<T>(run: RentedRun<T>, approvedUsd: number, entry: InFlightRun): Promise<RentedOutcome<T>> {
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
  // The run's ceiling: the approved cap, within what the budget has left. Reserved, and its time limit at the machine's cap.
  const ceiling = await rentedCeiling(payers, leastCap(run.estimate), approvedUsd);
  const limitSeconds = rentedTimeLimit(run.estimate, ceiling.usd);
  run.onLog?.(`estimate: ${estimateLine(run.estimate, run.unitName)}${shared ? `; shared by ${payers.length} units by ${run.unitName ?? "units"}` : ""}`);
  const ceilingSaid = formatMoney(toMicros(ceiling.usd), "USD");
  run.onLog?.(`approved: $${approvedUsd}${ceiling.budgetBound ? `, of which the budget has ${ceilingSaid} left` : ""}; ` +
    `${ceilingSaid} reserved, and ${run.machine} is stopped after ${limitSeconds} s if not done`);

  // cancelled before anything was reserved: nothing to start, nothing to settle
  run.signal?.throwIfAborted();
  const options = rentOptions(run.libraryRoot);
  const clock = options.now ?? Date.now;
  let stopped: (StopReport & { lease: Lease }) | null = null;
  /** The lease as soon as the provider made the machine, before it answers: a start that fails after it was billed from then. */
  let created: Lease | null = null;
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
      estimate: { currency: "USD", micros: toMicros(ceiling.usd * p.share) }, priced: true, envelope: p.envelope,
      detail: {
        kind: "rented-machine", provider, machine: run.machine, job: run.job, units: run.units, ...(run.unitName ? { unitName: run.unitName } : {}),
        unit: p.unitName, estimateSeconds: Math.round(run.estimate.seconds), estimateUsd: round6(run.estimate.usd * p.share), maxPerHour: run.estimate.pricePerHour, estimateBasis: run.estimate.basis,
        approvedUsd, ceilingUsd: round6(ceiling.usd), limitSeconds,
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

  // On a signal nobody else listens to, withRentedMachine exits the process once the machine is deleted:
  // not before this run has settled what it lived. A second exit (a second signal) is at once.
  const exitNow = options.exit ?? ((code: number) => process.exit(code));
  let pendingExit: { code: number; timer: NodeJS.Timeout } | null = null;
  let exited = false;
  const exitOnce = (code: number) => {
    if (exited) return;
    exited = true;
    if (pendingExit) clearTimeout(pendingExit.timer);
    exitNow(code);
  };
  const exitAfterSettling = (code: number) => {
    if (pendingExit) return exitOnce(code);
    // the machine shown gone: settling is a local write; else it may still be deleting, and the reservation stays open
    pendingExit = { code, timer: setTimeout(() => exitOnce(code), stopped ? RENTED_SETTLE_WAIT_MS : RENTED_LEAVE_WAIT_MS) };
  };

  const perform = async (spends: SpendCall[]): Promise<Whole> => {
    // the process began closing while this run reserved: released, nothing started
    if (closing) throw new MachineError("interrupted", `${closing}: no rented machine starts now (${run.machine} was not started)`);
    for (const s of spends) s.sending();
    entry.reserved = spends.map((s, i) => `${payers[i]!.unitName} ${s.reserveId}`);
    spends.forEach((s, i) => run.onReserved?.(s.reserveId, payers[i]!.unitName));
    // Kept in the lease: whoever stops a machine left running settles its real cost there, each payer its share.
    const paidBy: LeaseSpend[] = spends.map((s, i) => ({
      ledger: ledgerRelative(run.libraryRoot, payers[i]!.ledgerDir), episode: { ...payers[i]!.ref }, reserveId: s.reserveId, unit: payers[i]!.unitName,
      ...(shared ? { share: round6(payers[i]!.share) } : {}),
    }));
    try {
      const done = await withRentedMachine(machines, run.machine, (session) => {
        entry.lease = session.lease;
        run.onLease?.(session.lease);
        return run.work({ ...session, ready: () => void (readyAt ??= clock()) });
      }, {
        ...options,
        // The provider's own progress (types tried, the pod waiting for its address) goes to the tool's log.
        ...(run.onLog ? { deps: { ...(options.deps ?? {}), log: options.deps?.log ?? run.onLog } } : {}),
        ...(run.owner ? { owner: run.owner } : {}),
        ...(run.signal ? { signal: run.signal } : {}),
        maxSeconds: limitSeconds,
        holdWaitSeconds: RENTED_HOLD_WAIT_SECONDS,
        meta: { spend: shared ? paidBy : paidBy[0], process: thisProcess() },
        images: { file: join(run.libraryRoot, IMAGES_RELATIVE), recipe: run.recipe ?? run.job, ...(run.fingerprint ? { fingerprint: run.fingerprint } : {}) },
        onStopped: (report) => void (stopped = report),
        onLease: (lease) => {
          created = lease;
          entry.lease = lease;
        },
        exit: exitAfterSettling,
      });
      return { value: { ok: true as const, done }, usd: done.cost, providerRequestId: done.lease.id, detail: settleDetail(done.lease, done, { ok: true }) };
    } catch (e) {
      // A start that failed after the provider made the machine: startRented deleted it itself (onStopped never ran);
      // it billed at most from its lease's start to now.
      const made = created as Lease | null;
      const lived = made && !(e instanceof MachineError && e.code === "lease-left")
        ? { lease: made, seconds: Math.max(0, (clock() - Date.parse(made.started)) / 1000), cost: (Math.max(0, (clock() - Date.parse(made.started)) / 1000) * made.pricePerHour) / 3600 }
        : null;
      const left = (stopped as (StopReport & { lease: Lease }) | null) ?? lived;
      if (!left) {
        // Never created, nothing billed: released. A time limit or a signal waits for a create in flight, so with
        // no lease written nothing was made.
        if (nothingMade(e, made !== null)) for (const s of spends) s.refused();
        // Created and not shown gone: it may still be billing. Every payer's reservation stays open, the lease names them.
        else if (e instanceof MachineError && e.code === "lease-left") {
          for (const s of spends) s.keepOpen();
          const lease = readLeases(options.stateDir).find((l) => leaseSpends(l).some((x) => x.reserveId === spends[0]?.reserveId));
          e.message = `${e.message}. The machine may still be running: its reservation of ${formatMoney(toMicros(ceiling.usd), "USD")} stays open in the ${unitName} ledger${shared ? "s by share" : ""} ` +
            `until it is stopped: ask the operator to run ${stopCommand(lease?.id)}, which settles what it really cost`;
        }
        // Else its fate is unknown (a create whose answer was lost): settled at the reservation.
        throw e;
      }
      return {
        value: { ok: false as const, error: e, report: left }, usd: left.cost, providerRequestId: left.lease.id,
        detail: settleDetail(left.lease, left, { ok: false, error: e instanceof Error ? e.message.slice(0, 300) : String(e) }),
      };
    }
  };

  let outcome: Outcome;
  try {
    outcome = (await nest(0, [])).value;
  } finally {
    // settled (or left open, said): the process may exit now, as the signal asked
    if (pendingExit) exitOnce((pendingExit as { code: number }).code);
  }

  if (!outcome.ok) {
    const e = outcome.error;
    const cut = e instanceof MachineError && e.code === "time-limit";
    if (cut && run.units > 0) {
      // A run its limit cut teaches the next estimate that its work took more than it was given: a floor, so the
      // next cap (a quarter more) gives it longer, never the same limit again.
      const lease = outcome.report.lease;
      const ready = readyAt as number | null;
      const startSeconds = ready !== null ? (ready - Date.parse(lease.started)) / 1000 : outcome.report.seconds;
      const workSeconds = ready !== null ? Math.max(0, outcome.report.seconds - startSeconds - run.estimate.overheadSeconds) : run.estimate.workSeconds;
      try {
        recordSpeed(
          run.libraryRoot, run.machine, run.job,
          { startSeconds, secondsPerUnit: Math.max(workSeconds, run.estimate.workSeconds) / run.units, ...(lease.image ? { image: lease.image.source } : {}), atLeast: true },
          { provider, type: lease.type },
        );
      } catch (err) {
        console.warn(`rented speeds: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const limit = cut ? `it ran past what its ceiling of ${ceilingSaid} buys (${limitSeconds} s): ` : "";
    const said = `${limit}${run.machine} was deleted after ${Math.round(outcome.report.seconds)} s; it cost ${formatMoney(toMicros(outcome.report.cost), "USD")}, recorded in the ${unitName} ledger${shared ? "s by share" : ""}`;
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
    // the job's stated overhead is not a unit's: a run of 1 frame and one of 48 pay it once each
    const workSeconds = Math.max(0, done.seconds - startSeconds - run.estimate.overheadSeconds);
    try {
      recordSpeed(
        run.libraryRoot, run.machine, run.job,
        { startSeconds, secondsPerUnit: workSeconds / run.units, ...(done.lease.image ? { image: done.lease.image.source } : {}) },
        { provider, type: done.lease.type },
      );
    } catch (e) {
      console.warn(`rented speeds: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return {
    result: done.result, machine: run.machine, provider, type: done.lease.type, ...(done.lease.region ? { region: done.lease.region } : {}),
    lease: done.lease.id, seconds: done.seconds, pricePerHour: done.lease.pricePerHour, cost: done.cost, estimate: run.estimate,
    ...(ready !== null ? { startSeconds: (ready - Date.parse(done.lease.started)) / 1000 } : {}),
    ledger: unitName, ceiling: { usd: ceiling.usd, seconds: limitSeconds },
  };
}
