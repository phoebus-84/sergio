// Where a batch should run, and what each choice costs (ADR-0060, "Money").
//
// An executor is anywhere a job can run: this machine ("here"), one of the
// operator's fixed workstations ("fixed"), a rented machine ("rented") or a
// paid service that is not a machine ("service": fal, ElevenLabs). For each
// executor and job type a profile says how long one unit of work takes with
// the executor full, what it costs to get going, and the price. The planner
// turns a batch (a job type and a number of units) into every option with its
// time and cost, cheapest first.
//
// Profiles come from measurements: every run records its time per unit,
// start-up time and price in a small JSON file the caller names (one per
// installation, e.g. <library>/.render/executor-measurements.json). Until an
// executor has run a job, it starts from an estimate (a seed file; the
// repository ships one from the 2026-11-29 measurements). Pure: no cloud
// call, no studio import, no environment read.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MachineError } from "./errors.js";
import { withFileLock, writeWhole } from "./file-lock.js";

export const EXECUTOR_KINDS = ["here", "fixed", "rented", "service"] as const;
export type ExecutorKind = (typeof EXECUTOR_KINDS)[number];

export interface ExecutorProfile {
  /** The executor's name: a machine of machines.json, "local", or a service's name. */
  executor: string;
  /** The job type: "ace-song", "blender-eevee-frame", … */
  job: string;
  kind: ExecutorKind;
  /** Seconds of work per unit, with the executor full (its lanes, processes or requests all busy). */
  unitSeconds: number;
  /** Seconds before the first unit: starting, installing, loading models, sending inputs. */
  startSeconds: number;
  /** What the executor costs per hour while it lives (a rented machine). */
  pricePerHour?: number;
  /** What each unit costs (a service). */
  pricePerUnit?: number;
  /** Rented: how many machines may run together. Service: how many requests at once. Default 1. */
  maxMachines?: number;
  /** Whether it can take the job now (it answers, its provider is configured, it is allowed). */
  available: boolean;
  /** Where the numbers come from. */
  source?: "measured" | "estimate";
  /** How many measured runs the numbers are the median of. */
  runs?: number;
  note?: string;
}

export interface PlanOption {
  executor: string;
  kind: ExecutorKind;
  /** Machines (or requests at once) the batch is split over. */
  machines: number;
  /** The units each machine takes. */
  shares: number[];
  /** From the start until the last unit is done. */
  seconds: number;
  /** Dollars. */
  cost: number;
  source?: "measured" | "estimate";
}

export interface BatchPlan {
  job: string;
  units: number;
  /** Every option, cheapest first (then fastest). */
  options: PlanOption[];
  cheapest?: PlanOption;
  fastest?: PlanOption;
  /** Profiles of this job left out, and why. */
  skipped: { executor: string; reason: string }[];
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const round = (v: number, places: number) => Number(v.toFixed(places));

/** What is wrong with a profile's fields; none when it is right. */
export function profileProblems(p: Partial<ExecutorProfile>): string[] {
  const problems: string[] = [];
  if (typeof p.executor !== "string" || !p.executor.trim()) problems.push("executor: required");
  if (typeof p.job !== "string" || !p.job.trim()) problems.push("job: required");
  if (!EXECUTOR_KINDS.includes(p.kind as ExecutorKind)) problems.push(`kind: one of ${EXECUTOR_KINDS.join(", ")}`);
  if (!finite(p.unitSeconds) || p.unitSeconds < 0) problems.push("unitSeconds: not a number ≥ 0");
  if (!finite(p.startSeconds) || p.startSeconds < 0) problems.push("startSeconds: not a number ≥ 0");
  if (p.pricePerHour !== undefined && (!finite(p.pricePerHour) || p.pricePerHour < 0)) problems.push("pricePerHour: not a number ≥ 0");
  if (p.pricePerUnit !== undefined && (!finite(p.pricePerUnit) || p.pricePerUnit < 0)) problems.push("pricePerUnit: not a number ≥ 0");
  // A kind that bills must say its price: a missing one, or 0, would plan the run at $0 and make it the cheapest.
  if (p.kind === "rented" && p.pricePerHour === undefined) problems.push("pricePerHour: required for a rented machine");
  else if (p.kind === "rented" && p.pricePerHour === 0) problems.push("pricePerHour: above 0 for a rented machine");
  if (p.kind === "service" && p.pricePerUnit === undefined) problems.push("pricePerUnit: required for a service");
  else if (p.kind === "service" && p.pricePerUnit === 0) problems.push("pricePerUnit: above 0 for a service");
  if (p.maxMachines !== undefined && !(Number.isInteger(p.maxMachines) && p.maxMachines > 0)) problems.push("maxMachines: not a positive whole number");
  if (typeof p.available !== "boolean") problems.push("available: not true or false");
  return problems;
}

/**
 * The units of each of `machines` machines. Whole units stay whole (the
 * first machines take one more when they do not divide); a fractional count
 * (seconds of audio) splits evenly.
 */
export function shareUnits(units: number, machines: number): number[] {
  if (!Number.isInteger(units)) return Array.from({ length: machines }, () => units / machines);
  const base = Math.floor(units / machines);
  const extra = units % machines;
  return Array.from({ length: machines }, (_, i) => base + (i < extra ? 1 : 0));
}

function option(p: ExecutorProfile, units: number, machines: number): PlanOption {
  const shares = shareUnits(units, machines);
  const lifetimes = shares.map((s) => p.startSeconds + s * p.unitSeconds);
  // Every machine starts together and is deleted when its own share is done.
  const hourly = (p.pricePerHour ?? 0) * lifetimes.reduce((a, b) => a + b, 0) / 3600;
  const perUnit = (p.pricePerUnit ?? 0) * units;
  return {
    executor: p.executor,
    kind: p.kind,
    machines,
    shares,
    seconds: round(Math.max(...lifetimes), 3),
    cost: round(hourly + perUnit, 6),
    ...(p.source ? { source: p.source } : {}),
  };
}

/**
 * Every way to run `units` units of `job` on the profiles given: one option
 * per executor, and for a rented one one per number of machines started
 * together (1 to its `maxMachines`, never more than the units). Seconds =
 * start + the biggest share × unitSeconds; cost = each machine's lifetime ×
 * its price per hour + units × price per unit. Unavailable executors are left
 * out.
 */
export function planBatch(job: string, units: number, profiles: readonly ExecutorProfile[]): BatchPlan {
  if (!finite(units) || units <= 0) throw new RangeError(`units must be a positive number, not ${units}`);
  const options: PlanOption[] = [];
  const skipped: BatchPlan["skipped"] = [];
  const seen = new Set<string>();
  for (const p of profiles) {
    if (p.job !== job) continue;
    const problems = profileProblems(p);
    if (problems.length > 0) {
      skipped.push({ executor: String(p.executor), reason: `bad profile: ${problems.join("; ")}` });
      continue;
    }
    if (seen.has(p.executor)) {
      skipped.push({ executor: p.executor, reason: "a second profile for the same executor" });
      continue;
    }
    seen.add(p.executor);
    if (!p.available) {
      skipped.push({ executor: p.executor, reason: "not available" });
      continue;
    }
    const most = Math.max(1, Math.min(p.maxMachines ?? 1, Math.floor(units)));
    if (p.kind === "rented") for (let k = 1; k <= most; k++) options.push(option(p, units, k));
    // Nothing is paid for being started: running all it can at once is never worse.
    else options.push(option(p, units, most));
  }
  options.sort((a, b) => a.cost - b.cost || a.seconds - b.seconds || a.executor.localeCompare(b.executor) || a.machines - b.machines);
  const fastest = [...options].sort((a, b) => a.seconds - b.seconds || a.cost - b.cost)[0];
  return {
    job,
    units,
    options,
    ...(options[0] ? { cheapest: options[0] } : {}),
    ...(fastest ? { fastest } : {}),
    skipped,
  };
}

// ── Measurements ─────────────────────────────────────────────────────────────

/** One machine's (or one service's) part of a finished run. */
export interface Measurement {
  executor: string;
  job: string;
  kind: ExecutorKind;
  /** Units this executor did. */
  units: number;
  /** Seconds it spent on them, from the first unit to the last. */
  workSeconds: number;
  /** Seconds before the first unit. */
  startSeconds: number;
  /** The price it was charged at. */
  pricePerHour?: number;
  pricePerUnit?: number;
  /** When it ran (ISO time). */
  at: string;
}

export interface MeasurementsFile {
  version: 1;
  runs: Measurement[];
}

/** Runs kept per executor and job type: enough for a median, few enough to follow a change. */
export const KEPT_RUNS = 7;

function measurementProblems(m: Partial<Measurement>, at: string): string[] {
  const problems: string[] = [];
  if (typeof m.executor !== "string" || !m.executor.trim()) problems.push(`${at}.executor: required`);
  if (typeof m.job !== "string" || !m.job.trim()) problems.push(`${at}.job: required`);
  if (!EXECUTOR_KINDS.includes(m.kind as ExecutorKind)) problems.push(`${at}.kind: one of ${EXECUTOR_KINDS.join(", ")}`);
  if (!finite(m.units) || m.units <= 0) problems.push(`${at}.units: not a positive number`);
  if (!finite(m.workSeconds) || m.workSeconds < 0) problems.push(`${at}.workSeconds: not a number ≥ 0`);
  if (!finite(m.startSeconds) || m.startSeconds < 0) problems.push(`${at}.startSeconds: not a number ≥ 0`);
  if (m.pricePerHour !== undefined && (!finite(m.pricePerHour) || m.pricePerHour < 0)) problems.push(`${at}.pricePerHour: not a number ≥ 0`);
  if (m.pricePerUnit !== undefined && (!finite(m.pricePerUnit) || m.pricePerUnit < 0)) problems.push(`${at}.pricePerUnit: not a number ≥ 0`);
  if (typeof m.at !== "string" || Number.isNaN(Date.parse(m.at))) problems.push(`${at}.at: not an ISO time`);
  return problems;
}

/** The runs an installation measured; none when the file is missing. */
export function readMeasurements(file: string): MeasurementsFile {
  if (!existsSync(file)) return { version: 1, runs: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf-8"));
  } catch (e) {
    throw new MachineError("bad-measurements-file", `${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const runs = (value as Partial<MeasurementsFile> | null)?.runs;
  if (!Array.isArray(runs)) throw new MachineError("bad-measurements-file", `${file}: no "runs" list`);
  const problems = (runs as unknown[]).flatMap((r, i) => measurementProblems((r ?? {}) as Partial<Measurement>, `runs[${i}]`));
  if (problems.length > 0) throw new MachineError("bad-measurements-file", `${file} is not valid: ${problems.join("; ")}`);
  return { version: 1, runs: runs as Measurement[] };
}

/**
 * Adds a run to the file, keeps the last `KEPT_RUNS` of its executor and job
 * type, and writes the file whole (a temporary file renamed over it, so a
 * reader never sees half of it), holding the file's lock from the read to
 * the rename (two runs ending together each keep theirs). Returns what it
 * wrote.
 */
export function recordMeasurement(file: string, run: Omit<Measurement, "at"> & { at?: string }, now = new Date()): MeasurementsFile {
  const m: Measurement = { ...run, at: run.at ?? now.toISOString() };
  const problems = measurementProblems(m, "run");
  if (problems.length > 0) throw new MachineError("bad-measurement", problems.join("; "));
  return withFileLock(file, () => {
    const data = readMeasurements(file);
    const runs = [...data.runs, m];
    const same = (r: Measurement) => r.executor === m.executor && r.job === m.job;
    let drop = runs.filter(same).length - KEPT_RUNS;
    const kept = runs.filter((r) => !(same(r) && drop-- > 0));
    const next: MeasurementsFile = { version: 1, runs: kept };
    writeWhole(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  });
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Fields the caller fixes for an executor now: today's price, whether it answers, how many may run. */
export type ProfilePatch = Partial<Omit<ExecutorProfile, "executor" | "job">>;

export interface ProfileOverrides {
  /** Starting profiles (see `readEstimates`); a later one for the same executor and job replaces an earlier one. */
  estimates?: readonly ExecutorProfile[];
  /** Applied last, by executor name. */
  set?: Readonly<Record<string, ProfilePatch>>;
}

/**
 * The profiles of `job`: for an executor with measured runs, the median time
 * per unit and start (one odd run moves nothing) and the latest price; for
 * one without, its estimate. Then the caller's `set`. Executors with neither
 * runs nor an estimate are not listed. A measured executor's kind and
 * availability are its estimate's; one that no estimate names is not
 * available until `set` says it is.
 */
export function profilesFor(job: string, data: MeasurementsFile, overrides: ProfileOverrides = {}): ExecutorProfile[] {
  const estimates = new Map<string, ExecutorProfile>();
  for (const e of overrides.estimates ?? []) if (e.job === job) estimates.set(e.executor, e);
  const measured = new Map<string, Measurement[]>();
  for (const r of data.runs) {
    if (r.job !== job) continue;
    measured.set(r.executor, [...(measured.get(r.executor) ?? []), r]);
  }
  const names = [...new Set([...estimates.keys(), ...measured.keys()])];
  return names.map((executor) => {
    const estimate = estimates.get(executor);
    // Oldest first, so the last is the latest (the file's order breaks a tie).
    const runs = [...(measured.get(executor) ?? [])].map((r, i) => [r, i] as const)
      .sort(([a, i], [b, j]) => Date.parse(a.at) - Date.parse(b.at) || i - j).map(([r]) => r);
    let profile: ExecutorProfile;
    if (runs.length === 0) {
      profile = { ...estimate!, source: "estimate" };
    } else {
      const latest = runs[runs.length - 1]!;
      const pricePerHour = [...runs].reverse().find((r) => r.pricePerHour !== undefined)?.pricePerHour ?? estimate?.pricePerHour;
      const pricePerUnit = [...runs].reverse().find((r) => r.pricePerUnit !== undefined)?.pricePerUnit ?? estimate?.pricePerUnit;
      profile = {
        executor,
        job,
        // the estimate says what the executor is; a run recorded with another kind does not make a rented machine free
        kind: estimate?.kind ?? latest.kind,
        unitSeconds: round(median(runs.map((r) => r.workSeconds / r.units)), 4),
        startSeconds: round(median(runs.map((r) => r.startSeconds)), 3),
        ...(pricePerHour !== undefined ? { pricePerHour } : {}),
        ...(pricePerUnit !== undefined ? { pricePerUnit } : {}),
        ...(estimate?.maxMachines !== undefined ? { maxMachines: estimate.maxMachines } : {}),
        // measured once is not there now (a machine taken out of the file, a service whose key is gone):
        // only an estimate, or the caller's `set`, says it is available
        available: estimate?.available ?? false,
        source: "measured",
        runs: runs.length,
        ...(estimate?.note !== undefined
          ? { note: estimate.note }
          : !estimate ? { note: "measured, but no estimate names it now: not planned until the caller says it is there" } : {}),
      };
    }
    const patch = overrides.set?.[executor];
    return patch ? { ...profile, ...patch } : profile;
  });
}

// ── Estimates ────────────────────────────────────────────────────────────────

export interface JobType {
  /** What one unit is: "one song of about 3 minutes", "one frame at 1080p". */
  unit: string;
  note?: string;
}

export interface Estimates {
  /** The day the numbers were measured. */
  measuredOn?: string;
  jobs: Record<string, JobType>;
  /** Every profile is an estimate (`source: "estimate"`). */
  profiles: ExecutorProfile[];
}

/** The estimates shipped with the package: the job types and numbers of docs/notes/cloud-machines.md (2026-11-29). */
export const ESTIMATES_FILE = fileURLToPath(new URL("../data/executor-estimates.json", import.meta.url));

const PROFILE_FIELDS = new Set(["executor", "job", "kind", "unitSeconds", "startSeconds", "pricePerHour", "pricePerUnit", "maxMachines", "available", "note"]);

/**
 * Starting profiles for executors and job types not measured yet, from a
 * JSON the caller provides: `{ measuredOn, jobs: { <job>: { unit } },
 * profiles: [...] }`. `available` defaults to true; keys starting with `$` are
 * comments; every problem is reported at once.
 */
export function parseEstimates(value: unknown, where = "estimates"): Estimates {
  const problems: string[] = [];
  const o = (value ?? {}) as Record<string, unknown>;
  const jobs: Record<string, JobType> = {};
  const rawJobs = o.jobs;
  if (!rawJobs || typeof rawJobs !== "object" || Array.isArray(rawJobs)) problems.push("jobs: required");
  else {
    for (const [name, j] of Object.entries(rawJobs as Record<string, unknown>)) {
      if (name.startsWith("$")) continue;
      const unit = (j as Record<string, unknown> | null)?.unit;
      if (typeof unit !== "string" || !unit.trim()) problems.push(`jobs.${name}.unit: required`);
      else {
        const note = (j as Record<string, unknown>).note;
        jobs[name] = { unit, ...(typeof note === "string" ? { note } : {}) };
      }
    }
  }
  const profiles: ExecutorProfile[] = [];
  if (!Array.isArray(o.profiles)) problems.push("profiles: required");
  else {
    (o.profiles as unknown[]).forEach((raw, i) => {
      const at = `profiles[${i}]`;
      const r = (raw ?? {}) as Record<string, unknown>;
      for (const k of Object.keys(r)) if (!k.startsWith("$") && !PROFILE_FIELDS.has(k)) problems.push(`${at}.${k}: unknown field`);
      const p = { ...Object.fromEntries(Object.entries(r).filter(([k]) => PROFILE_FIELDS.has(k))), available: r.available ?? true } as ExecutorProfile;
      const own = profileProblems(p).map((m) => `${at}.${m}`);
      if (typeof p.job === "string" && p.job.trim() && !Object.hasOwn(jobs, p.job)) own.push(`${at}.job: "${p.job}" is not in jobs`);
      problems.push(...own);
      if (own.length === 0) profiles.push({ ...p, source: "estimate" });
    });
  }
  if (problems.length > 0) throw new MachineError("bad-estimates-file", `${where} is not valid: ${problems.join("; ")}`);
  return { ...(typeof o.measuredOn === "string" ? { measuredOn: o.measuredOn } : {}), jobs, profiles };
}

/** Reads an estimates file (the shipped one by default). */
export function readEstimates(file = ESTIMATES_FILE): Estimates {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf-8"));
  } catch (e) {
    throw new MachineError("bad-estimates-file", `${file} cannot be read as JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parseEstimates(value, file);
}
