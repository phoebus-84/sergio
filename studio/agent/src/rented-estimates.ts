// ---------------------------------------------------------------------------
// A rented run's estimate, and the measurements it is made from (ADR-0060)
// ---------------------------------------------------------------------------
// What a run of a job on a rented machine should take and cost at the
// machine's cap: this installation's measured runs (a high percentile of the
// last ones, kept in .render/rented-speeds.json), else the tool's first guess,
// plus the job's fixed overhead. runRented (rented.ts) records each run here.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ESTIMATES_FILE, MachineError, withFileLock, writeWhole, type Machine } from "@av/machines";
import { RENTED_MAX_SECONDS, rentedTimeLimit, suggestedCap, termsOf } from "./rented-approval.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export const RENTED_SPEEDS_RELATIVE = join(".render", "rented-speeds.json");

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
  /** The machine as the machines file had it when this was worked out (rented-approval.ts termsOf): a run is held to it. */
  terms?: string;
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

/** What was measured, as far as it is a time: from 0 up, and no longer than a machine may live. */
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= RENTED_MAX_SECONDS;
const samplesOf = (speed: Speed): SpeedSample[] => (Array.isArray(speed?.samples) && speed.samples.length > 0 ? speed.samples : [{ startSeconds: speed?.startSeconds, secondsPerUnit: speed?.secondsPerUnit }])
  .filter((sample) => isTime(sample?.startSeconds) && isTime(sample.secondsPerUnit));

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
    const value = JSON.parse(readHeldTextSync("record", file)) as { machines?: Speeds };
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
  const byType = candidateTypes(machine).map((t) => speeds[typeKey(machine.provision!.provider, t)]?.[job]).filter((x): x is Speed => !!x && samplesOf(x).length > 0).map((x) => speedOf(x, expected.image));
  const kept = speeds[machine.name]?.[job];
  const own = kept && samplesOf(kept).length > 0 ? kept : undefined;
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
    usd: (seconds * pricePerHour) / 3600, terms: termsOf(machine), basis: measured ? "measured" : "assumed",
  };
}

/** One line for a tool's progress and answer. */
export function estimateLine(e: RentedEstimate, unitName = "units"): string {
  return `${e.machine}: about ${Math.round(e.seconds)} s (start ${Math.round(e.startSeconds)} s${e.overheadSeconds > 0 ? ` + overhead ${Math.round(e.overheadSeconds)} s` : ""} + ` +
    `${e.units} ${unitName} ${Math.round(e.workSeconds)} s, ${e.basis}), about $${e.usd.toFixed(3)} at its cap of $${e.pricePerHour}/h; ` +
    `the cap to approve: $${suggestedCap(e).toFixed(2)} (the machine is stopped after ${rentedTimeLimit(e)} s at that cap), and it is deleted when the batch is done`;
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
