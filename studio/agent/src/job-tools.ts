// ---------------------------------------------------------------------------
// pva_run_job: a declared job, a batch of units, any executor (ADR-0057,
// phase 2b-3)
// ---------------------------------------------------------------------------
// A channel kit (or the studio) declares a job once, in a `<name>.job.yaml`
// (@av/machines' parseJob says what it holds): install recipe, inputs,
// command per unit, outputs, lanes, planner unit, final step. This tool runs
// a batch of its units where the call (or a default) says:
//
//   "local"            this machine, through a local POSIX shell;
//   a fixed workstation  over ssh, its heavy-gpu GPU lock held for a GPU job;
//   a rented machine   through runRented, the one budgeted door: the estimate
//                      reserved (and refused when it does not fit), the
//                      machine started, installed while the inputs stream,
//                      the units run side by side to fill it, results
//                      brought back as they finish, always deleted, the real
//                      cost settled in the unit's ledger (or the library's).
//
// With no executor in the call and none in the settings (executors.ts, keyed
// by the job's name, then its role), it shows the planner's options with
// time and cost instead of running. Results land in each unit's output
// folder and never overwrite a file; the job's final step runs here.
//
// Where a declaration is found, by name:
//   <library>/<channel>/jobs/<name>.job.yaml          (a channel's own)
//   <library>/<channel>/kits/<kit>/jobs/<name>.job.yaml (a kit's, next to its tools)
//   studio/agent/jobs/<name>.job.yaml                 (the studio's)
// or by its path inside the library.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";
import {
  fill, findMachine, holdLock, installFingerprint, LOCAL, localShellExec, parseJob, planBatch, prepareBatch, profilesFor, readEstimates, readMeasurements,
  recordMeasurement, runJobOn, shellQuote, uniquePath,
  type BatchPlan, type BatchUnit, type Exec, type ExecutorProfile, type JobDeclaration, type JobRunResult, type JobTarget, type Machine, type PreparedBatch,
  type UnitResult,
} from "@av/machines";
import { formatMoney, readBudget, resolveBudgetEnvelope, resolveLibraryBudget, toMicros } from "@studio/contracts/src/budget.mjs";
import { channelPath, episodePath } from "@studio/contracts/src/layout.mjs";
import { chooseExecutor, type ExecutorSource } from "./executors.js";
import { machineDeps, studioMachines } from "./machines.js";
import { estimateLine, estimateRented, runRented, type RentedEstimate, type RentedOutcome, type RentedUnit } from "./rented.js";

export const RUN_JOB_TOOL = "pva_run_job";
export const JOB_RUNS_RELATIVE = join(".render", "job-runs");
export const MEASUREMENTS_RELATIVE = join(".render", "executor-measurements.json");
export const STUDIO_JOBS_DIR = fileURLToPath(new URL("../jobs/", import.meta.url));
const SUFFIXES = [".job.yaml", ".job.yml", ".job.json"];

/** A rented machine's first guess when neither this installation, the shipped estimates nor the job says: on the slow side. */
export const ASSUMED_RENTED_JOB = { startSeconds: 300, secondsPerUnit: 60 };

/** What the tool reaches machines and the clock with; tests put fakes here. */
export interface JobDeps {
  /** The shell for "local" and for final steps; default a local POSIX shell. */
  localExec?: Exec;
  /** Seconds between the pull's looks on the machine. */
  pollSeconds?: number;
  /** Where studio declarations are. */
  studioJobsDir?: string;
  newRunId?: () => string;
}

let jobDeps: JobDeps = {};

/** Replaces the job tool's local shell and ids, for tests; no argument restores them. */
export function setJobDeps(next?: JobDeps): void {
  jobDeps = next ?? {};
}

const localExec = () => jobDeps.localExec ?? localShellExec();

// ── Declarations ─────────────────────────────────────────────────────────────

export interface FoundJob {
  job: JobDeclaration;
  file: string;
  dir: string;
  from: "path" | "channel" | "studio";
}

function inside(root: string, file: string): boolean {
  const rel = relative(resolve(root), resolve(file));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function readJobFile(file: string): JobDeclaration {
  let value: unknown;
  try {
    const text = readFileSync(file, "utf-8");
    value = file.endsWith(".json") ? JSON.parse(text) : loadYaml(text);
  } catch (e) {
    throw new Error(`${file} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parseJob(value, file);
}

function declarationsIn(dir: string, name: string): string[] {
  return SUFFIXES.map((s) => join(dir, `${name}${s}`)).filter((f) => existsSync(f));
}

function channelsOf(libraryRoot: string): string[] {
  try {
    return readdirSync(libraryRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    return [];
  }
}

/**
 * The declaration a call names: a path inside the library, or a name looked
 * for in the channel's jobs and kits (every channel's, when the call names
 * none), then the studio's. Two declarations of one name at the same level
 * are an error that lists both.
 */
export function findJob(libraryRoot: string, name: string, channel?: string): FoundJob {
  const wanted = name.trim();
  if (!wanted) throw new Error("job: the name of a declared job, or the path of its .job.yaml inside the library");
  if (wanted.includes("/") || wanted.includes("\\") || SUFFIXES.some((s) => wanted.endsWith(s))) {
    const file = resolve(libraryRoot, wanted);
    if (!inside(libraryRoot, file)) throw new Error(`${wanted} is outside the library`);
    if (!existsSync(file)) throw new Error(`there is no job declaration at ${wanted}`);
    return { job: readJobFile(file), file, dir: dirname(file), from: "path" };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(wanted)) throw new Error(`"${wanted}" is not a job name`);
  const channels = channel ? [channel] : channelsOf(libraryRoot);
  const found: string[] = [];
  for (const c of channels) {
    const root = channelPath(libraryRoot, c);
    found.push(...declarationsIn(join(root, "jobs"), wanted));
    const kits = join(root, "kits");
    if (existsSync(kits)) for (const kit of readdirSync(kits, { withFileTypes: true }).filter((d) => d.isDirectory())) found.push(...declarationsIn(join(kits, kit.name, "jobs"), wanted));
  }
  if (found.length > 1) throw new Error(`${found.length} jobs are called ${wanted}: ${found.map((f) => relative(libraryRoot, f)).join(", ")}; name one by its path`);
  if (found.length === 1) return { job: readJobFile(found[0]!), file: found[0]!, dir: dirname(found[0]!), from: "channel" };
  const studio = declarationsIn(jobDeps.studioJobsDir ?? STUDIO_JOBS_DIR, wanted);
  if (studio.length > 0) return { job: readJobFile(studio[0]!), file: studio[0]!, dir: dirname(studio[0]!), from: "studio" };
  throw new Error(`no job called ${wanted}${channel ? ` in ${channel}'s jobs or kits` : " in the library's channels"} nor among the studio's (${jobDeps.studioJobsDir ?? STUDIO_JOBS_DIR})`);
}

// ── Units ────────────────────────────────────────────────────────────────────

export interface UnitParam {
  id: string;
  dir?: string;
  outputDir?: string;
  params?: Record<string, string | number>;
}

export interface UnitRef {
  channel?: string;
  series?: string;
  episode?: string;
}

/** The call's units with their folders here: `dir` inside the library (default: the episode's), `outputDir` default `<dir>/output`. */
export function batchUnits(libraryRoot: string, units: readonly UnitParam[], ref: UnitRef = {}): BatchUnit[] {
  const episode = ref.channel && ref.series && ref.episode ? episodePath(libraryRoot, ref.channel, ref.series, ref.episode) : undefined;
  return units.map((u) => {
    const dir = u.dir ? resolve(libraryRoot, u.dir) : episode;
    if (!dir) throw new Error(`unit ${u.id}: give its dir (inside the library), or channel, series and episode`);
    if (!inside(libraryRoot, dir)) throw new Error(`unit ${u.id}: ${u.dir} is outside the library`);
    const outputDir = u.outputDir ? resolve(libraryRoot, u.outputDir) : join(dir, "output");
    if (!inside(libraryRoot, outputDir)) throw new Error(`unit ${u.id}: ${u.outputDir} is outside the library`);
    return { id: u.id, dir, outputDir, ...(u.params ? { params: u.params } : {}) };
  });
}

// ── Where it runs ────────────────────────────────────────────────────────────

export type JobExecutor =
  | { kind: "here"; name: typeof LOCAL }
  | { kind: "fixed"; name: string; machine: Machine }
  | { kind: "rented"; name: string; machine: Machine };

/** The executor of a call: what it asked, else the settings' default for the job's name, then for its role; none leaves the choice to the operator. */
export function resolveJobExecutor(libraryRoot: string, job: JobDeclaration, asked: string | undefined, ref: UnitRef = {}): { executor?: JobExecutor; from: "call" | ExecutorSource | null } {
  const unit = ref.channel ? { channel: ref.channel, ...(ref.series ? { series: ref.series } : {}) } : undefined;
  let choice = chooseExecutor(libraryRoot, job.name, asked, unit);
  if (!choice.executor) choice = chooseExecutor(libraryRoot, job.role, undefined, unit);
  if (!choice.executor) return { from: null };
  if (choice.executor === LOCAL) return { executor: { kind: "here", name: LOCAL }, from: choice.from };
  const where = choice.from === "call" ? "" : ` (the ${choice.from}'s executors setting)`;
  const machine = findMachine(studioMachines(libraryRoot), choice.executor);
  if (!machine) throw new Error(`there is no machine "${choice.executor}"${where} in the library's machines file`);
  if (!machine.roles[job.role]) throw new Error(`${machine.name}${where} has no ${job.role} role in the machines file: ${job.name} is a ${job.role} job`);
  return { executor: { kind: machine.provision ? "rented" : "fixed", name: machine.name, machine }, from: choice.from };
}

// ── The plan ─────────────────────────────────────────────────────────────────

export interface JobPlan {
  job: string;
  plannerUnit: string;
  units: number;
  plan: BatchPlan;
  /** Executors that can run it but have no numbers yet (a fixed workstation not measured): free, time unknown. */
  unmeasured: { executor: string; kind: string; note: string }[];
  /** Paid services the estimates know for this kind of work: reached through their own tools, not this one. */
  services: { executor: string; seconds: number; cost: number; note?: string }[];
}

/**
 * Every executor of the installation that can take the job (this machine,
 * each machine with its role), with time and cost from this installation's
 * measurements, else the shipped estimates (a rented machine at its cap),
 * else the job's own first guess; one machine per batch.
 */
export function jobPlan(libraryRoot: string, job: JobDeclaration, amount: number): JobPlan {
  const unit = job.planner.unit;
  let measured: ReturnType<typeof readMeasurements> = { version: 1, runs: [] };
  try {
    measured = readMeasurements(join(libraryRoot, MEASUREMENTS_RELATIVE));
  } catch {
    // an unreadable file is the same as none: the estimates stand
  }
  let estimates: ExecutorProfile[] = [];
  try {
    estimates = readEstimates().profiles.filter((p) => p.job === unit);
  } catch {
    estimates = [];
  }
  const machines = studioMachines(libraryRoot).machines.filter((m) => m.roles[job.role]);
  const candidates: { name: string; kind: "here" | "fixed" | "rented"; machine?: Machine }[] = [
    { name: LOCAL, kind: "here" },
    ...machines.map((m) => ({ name: m.name, kind: (m.provision ? "rented" : "fixed") as "rented" | "fixed", machine: m })),
  ];
  const profiles: ExecutorProfile[] = [];
  const unmeasured: JobPlan["unmeasured"] = [];
  for (const c of candidates) {
    const seed = estimates.find((p) => p.executor === c.name)
      ?? (c.kind === "rented" ? estimates.find((p) => p.kind === "rented") : undefined)
      ?? (c.kind === "rented" && job.estimate ? { executor: c.name, job: unit, kind: "rented" as const, unitSeconds: job.estimate.unitSeconds, startSeconds: job.estimate.startSeconds, available: true } : undefined);
    const [profile] = profilesFor(unit, measured, {
      estimates: seed ? [{ ...seed, executor: c.name, kind: c.kind, maxMachines: 1 }] : [],
    }).filter((p) => p.executor === c.name);
    if (!profile) {
      unmeasured.push({ executor: c.name, kind: c.kind, note: c.kind === "rented" ? "no estimate for this kind of work yet" : "free; time not measured yet (its first run measures it)" });
      continue;
    }
    const cap = c.machine?.provision?.maxPerHour;
    profiles.push({
      ...profile, kind: c.kind, available: true, maxMachines: 1,
      ...(c.kind === "rented" ? { pricePerHour: profile.source === "measured" && profile.pricePerHour !== undefined ? profile.pricePerHour : cap ?? profile.pricePerHour ?? 0 } : {}),
      ...(c.kind !== "rented" ? { pricePerHour: 0 } : {}),
    });
  }
  const plan = planBatch(unit, amount, profiles);
  const services = estimates.filter((p) => p.kind === "service").map((p) => {
    const o = planBatch(unit, amount, [{ ...p, available: true }]).options[0]!;
    return { executor: p.executor, seconds: o.seconds, cost: o.cost, ...(p.note ? { note: p.note } : {}) };
  });
  return { job: job.name, plannerUnit: unit, units: amount, plan, unmeasured, services };
}

// ── The run ──────────────────────────────────────────────────────────────────

export interface FinalResult {
  ok: boolean;
  /** The file it made, when it made one. */
  file?: string;
  error?: string;
}

export interface JobUnitOutcome extends UnitResult {
  final?: FinalResult;
}

export interface JobOutcome {
  runId: string;
  job: string;
  executor: string;
  kind: JobExecutor["kind"];
  units: JobUnitOutcome[];
  ok: number;
  failed: number;
  lanes: JobRunResult["lanes"];
  startSeconds: number;
  workSeconds: number;
  /** When it ran on a rented machine: what it was, how long it lived, what it cost, where that was recorded. */
  rented?: Omit<RentedOutcome<unknown>, "result">;
}

/** A rented machine's estimate for a batch: this installation's runs of the job, else the shipped estimate for its planner unit, else the job's guess. */
export function rentedJobEstimate(libraryRoot: string, machine: Machine, job: JobDeclaration, amount: number): RentedEstimate {
  let seed: ExecutorProfile | undefined;
  try {
    const profiles = readEstimates().profiles.filter((p) => p.job === job.planner.unit && p.kind === "rented");
    seed = profiles.find((p) => p.executor === machine.name) ?? profiles[0];
  } catch {
    seed = undefined;
  }
  const assumed = seed
    ? { startSeconds: seed.startSeconds, secondsPerUnit: seed.unitSeconds }
    : job.estimate ? { startSeconds: job.estimate.startSeconds, secondsPerUnit: job.estimate.unitSeconds } : ASSUMED_RENTED_JOB;
  return estimateRented(libraryRoot, machine, job.name, amount, assumed);
}

/** Refuses before anything starts when the estimate does not fit the unit's (or the library's) budget. runRented checks again under the ledger's lock. */
export async function checkBudget(libraryRoot: string, unit: RentedUnit | undefined, usd: number): Promise<void> {
  const { envelope, ledgerDir } = unit
    ? await resolveBudgetEnvelope(libraryRoot, unit, (t) => loadYaml(t))
    : await resolveLibraryBudget(libraryRoot, (t) => loadYaml(t));
  if (!envelope) return;
  const budget = await readBudget(ledgerDir, { envelope });
  const micros = toMicros(usd);
  if (budget.committedMicros + micros > envelope.limitMicros) {
    throw new Error(`This run (about ${formatMoney(micros, envelope.currency)}) would take ${unit ? `${unit.channel}/${unit.series}/${unit.episode}` : "the library"} past its ` +
      `${formatMoney(envelope.limitMicros, envelope.currency)} budget (${formatMoney(budget.committedMicros, envelope.currency)} spent or reserved); nothing was started`);
  }
}

const posix = (p: string) => p.split(sep).join("/");

/** Runs the job's final step here for one unit: in its staging folder, its results' folder and the final file named. */
async function finalStep(job: JobDeclaration, unit: PreparedBatch["units"][number], staging: string, signal?: AbortSignal): Promise<FinalResult> {
  const final = job.final!;
  mkdirSync(unit.outputDir, { recursive: true });
  const wanted = final.output ? fill(final.output, { id: unit.id }) : `${unit.id}-${job.name}`;
  const file = uniquePath(join(unit.outputDir, ...wanted.split("/")));
  mkdirSync(dirname(file), { recursive: true });
  const values: Record<string, string> = { staging: shellQuote(posix(staging)), output: shellQuote(posix(unit.outputDir)), final: shellQuote(posix(file)), id: shellQuote(unit.id) };
  for (const [k, v] of Object.entries(unit.params)) values[k] = shellQuote(v);
  mkdirSync(staging, { recursive: true });
  const r = await localExec()("local", `cd ${shellQuote(posix(staging))} && set -e && ${fill(final.command, values)}`, signal ? { signal } : {});
  if (r.code !== 0) return { ok: false, error: `the final step failed (exit ${r.code}): ${r.stderr.split("\n").filter((l) => l.trim()).slice(-5).join(" | ")}` };
  return existsSync(file) ? { ok: true, file } : { ok: true };
}

/**
 * Runs a prepared batch on its executor, then the final step of each unit
 * that succeeded, here; records what it measured for the planner. A unit's
 * failure is in its result; an error is the run itself failing.
 */
export async function runJobBatch(options: {
  libraryRoot: string;
  found: FoundJob;
  batch: PreparedBatch;
  executor: JobExecutor;
  unit?: RentedUnit;
  runId: string;
  estimate?: RentedEstimate;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
}): Promise<JobOutcome> {
  const { libraryRoot, found, batch, executor, runId } = options;
  const job = found.job;
  const log = options.onLog ?? (() => undefined);
  const staging = join(libraryRoot, JOB_RUNS_RELATIVE, runId, "staging");
  const common = {
    runId, staging, onLog: log, ...(options.signal ? { signal: options.signal } : {}),
    ...(jobDeps.pollSeconds !== undefined ? { pollSeconds: jobDeps.pollSeconds } : {}),
  };
  let result: JobRunResult;
  let rented: JobOutcome["rented"];
  if (executor.kind === "rented") {
    const estimate = options.estimate ?? rentedJobEstimate(libraryRoot, executor.machine, job, batch.amount);
    const outcome = await runRented({
      libraryRoot, machine: executor.name, job: job.name, units: batch.amount, unitName: job.planner.unit,
      ...(options.unit ? { unit: options.unit } : {}), estimate, recipe: `job:${job.name}`, fingerprint: installFingerprint(job), owner: runId,
      ...(options.signal ? { signal: options.signal } : {}), onLog: log,
      work: (session) => runJobOn(
        { name: executor.name, kind: "rented", exec: session.exec, destination: session.destination, system: true },
        batch, { ...common, signal: session.signal, onReady: () => session.ready() },
      ),
    });
    const { result: r, ...rest } = outcome;
    result = r;
    rented = rest;
  } else if (executor.kind === "fixed") {
    const exec = machineDeps().exec;
    const lock = job.role === "heavy-gpu" ? executor.machine.roles["heavy-gpu"]?.gpuLock : undefined;
    const held = lock ? await holdLock(exec, executor.machine.ssh, lock, { waitSeconds: 3600, ...(options.signal ? { signal: options.signal } : {}), onWaiting: () => log(`${executor.name}: waiting for its GPU lock ${lock}`) }) : null;
    try {
      result = await runJobOn({ name: executor.name, kind: "fixed", exec, destination: executor.machine.ssh, system: false }, batch, common);
    } finally {
      await held?.release();
    }
  } else {
    result = await runJobOn({ name: LOCAL, kind: "here", exec: localExec(), destination: LOCAL, system: false }, batch, common);
  }

  // the final step, here, for each unit that succeeded
  const units: JobUnitOutcome[] = [];
  for (const r of result.units) {
    const unit = batch.units.find((u) => u.id === r.id)!;
    if (!job.final || !r.ok) {
      units.push(r);
      continue;
    }
    log(`final step of ${r.id} here`);
    const final: FinalResult = await finalStep(job, unit, join(staging, r.id), options.signal).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    units.push({ ...r, final, ...(final.file ? { outputs: [...r.outputs, final.file] } : {}) });
  }
  const ok = units.filter((u) => u.ok && (u.final?.ok ?? true)).length;
  // intermediates go once every final step is done; a failure keeps them to look at
  if (ok === units.length) rmSync(join(libraryRoot, JOB_RUNS_RELATIVE, runId, "staging"), { recursive: true, force: true });

  const amount = batch.units.filter((u) => units.find((r) => r.id === u.id)?.ok).reduce((n, u) => n + u.amount, 0);
  if (amount > 0) {
    try {
      recordMeasurement(join(libraryRoot, MEASUREMENTS_RELATIVE), {
        executor: executor.name, job: job.planner.unit, kind: executor.kind, units: amount,
        workSeconds: result.workSeconds, startSeconds: result.startSeconds, ...(rented ? { pricePerHour: rented.pricePerHour } : {}),
      });
    } catch (e) {
      log(`measurements: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return {
    runId, job: job.name, executor: executor.name, kind: executor.kind, units, ok, failed: units.length - ok, lanes: result.lanes,
    startSeconds: Math.round(result.startSeconds), workSeconds: Math.round(result.workSeconds), ...(rented ? { rented } : {}),
  };
}

// ── Runs in the background ───────────────────────────────────────────────────

export interface JobRunRecord {
  runId: string;
  job: string;
  executor: string;
  state: "running" | "done" | "failed";
  started: string;
  finished?: string;
  /** The last lines of its progress. */
  log: string[];
  estimate?: string;
  outcome?: JobOutcome;
  error?: string;
}

const active = new Map<string, { record: JobRunRecord; done: Promise<JobRunRecord> }>();

function recordFile(libraryRoot: string, runId: string): string {
  return join(libraryRoot, JOB_RUNS_RELATIVE, runId, "run.json");
}

function save(libraryRoot: string, record: JobRunRecord): void {
  const file = recordFile(libraryRoot, record.runId);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  } catch {
    // the record is a convenience: the run itself goes on
  }
}

/** A run's record: in flight in this process, else as its file last said. */
export function jobRunStatus(libraryRoot: string, runId: string): JobRunRecord {
  const live = active.get(runId);
  if (live) return live.record;
  const file = recordFile(libraryRoot, runId);
  if (!existsSync(file)) throw new Error(`no job run ${runId} in ${join(libraryRoot, JOB_RUNS_RELATIVE)}`);
  const record = JSON.parse(readFileSync(file, "utf-8")) as JobRunRecord;
  // a record that says running but is in no process here was cut short (the studio stopped)
  return record.state === "running" ? { ...record, state: "failed", error: record.error ?? "the studio stopped while it ran: check pva_rented_machines for a machine left running" } : record;
}

/** Waits for a run started in the background, for tests and for a caller that has nothing else to do. */
export async function waitForJobRun(runId: string): Promise<JobRunRecord | undefined> {
  return active.get(runId)?.done;
}

function newRunId(job: string): string {
  return jobDeps.newRunId?.() ?? `${job}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")}-${randomBytes(3).toString("hex")}`;
}

// ── The tool ─────────────────────────────────────────────────────────────────

const text = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value, null, 2) }];

function planSummary(p: JobPlan) {
  const fmt = (o: BatchPlan["options"][number]) => ({ executor: o.executor, kind: o.kind, seconds: Math.round(o.seconds), cost: Number(o.cost.toFixed(4)), basis: o.source ?? "estimate" });
  return {
    job: p.job, plannerUnit: p.plannerUnit, units: p.units,
    options: p.plan.options.map(fmt),
    ...(p.plan.cheapest ? { cheapest: fmt(p.plan.cheapest) } : {}),
    ...(p.plan.fastest ? { fastest: fmt(p.plan.fastest) } : {}),
    ...(p.unmeasured.length > 0 ? { unmeasured: p.unmeasured } : {}),
    ...(p.services.length > 0 ? { services: p.services.map((s) => ({ ...s, seconds: Math.round(s.seconds), cost: Number(s.cost.toFixed(4)) })) } : {}),
  };
}

export function registerJobTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: RUN_JOB_TOOL, label: "Run a declared job",
    description: "Run a declared job (a channel kit's or the studio's <name>.job.yaml: install recipe, inputs, command per unit, outputs, lanes, final step) " +
      "on a BATCH of units, where `executor` says: \"local\", a fixed workstation of the machines file (ssh), or a rented machine of that file " +
      "(started for this batch, its estimate reserved in the budget first and refused when it does not fit, installed while the inputs stream, " +
      "units side by side to fill it, results back as they finish, always deleted, its real cost recorded). Without executor the series', channel's " +
      "or library's executors setting for the job (or its role) decides; with none, `plan` comes back instead: every executor with time and cost, " +
      "cheapest and fastest. Results land in each unit's output folder and never overwrite a file. Gather the whole batch first: one machine, one start. " +
      "A rented or long run goes on in the background: it returns a runId at once; `action: \"status\"` with that runId says how it is going and what it made. " +
      "Name a rented machine only when the operator asked for one.",
    parameters: Type.Object({
      action: Type.Optional(StringEnum(["run", "plan", "status"] as const, { description: "run (default), plan (only the options, nothing runs) or status (of a runId)" })),
      job: Type.Optional(Type.String({ description: "The job's name (found in the channel's jobs/ or kits/*/jobs/, then the studio's), or the path of its .job.yaml inside the library" })),
      units: Type.Optional(Type.Array(Type.Object({
        id: Type.String({ description: "The unit's name in the batch: letters, digits, '.', '_', '-'" }),
        dir: Type.Optional(Type.String({ description: "The folder its inputs are read from, inside the library (default: the episode's folder)" })),
        outputDir: Type.Optional(Type.String({ description: "Where its results land, inside the library (default: <dir>/output)" })),
        params: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number()]), { description: "The job's params for this unit" })),
      }), { minItems: 1, maxItems: 500, description: "The batch: every unit to run in this one call" })),
      executor: Type.Optional(Type.String({ description: "\"local\", a fixed workstation or a rented machine of the machines file; omitted: the executors setting, else the plan is shown" })),
      channel: Type.Optional(Type.String()),
      series: Type.Optional(Type.String()),
      episode: Type.Optional(Type.String({ description: "With channel and series: the unit whose budget pays for a rented machine (else the library's ledger), and the default folder of the units" })),
      wait: Type.Optional(Type.Boolean({ description: "Return only when the batch is done (default: a rented machine runs in the background and the call returns a runId)" })),
      runId: Type.Optional(Type.String({ description: "For status: the run's id" })),
    }),
    async execute(_id, params, signal, onUpdate) {
      const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      if (params.action === "status") {
        if (!params.runId) throw new Error("status needs the runId a run returned");
        const record = jobRunStatus(libraryRoot, params.runId);
        return { content: text(record), details: record as unknown as Record<string, unknown> };
      }
      if (!params.job) throw new Error("job: the name of a declared job");
      const ref: UnitRef = { ...(params.channel ? { channel: params.channel } : {}), ...(params.series ? { series: params.series } : {}), ...(params.episode ? { episode: params.episode } : {}) };
      const found = findJob(libraryRoot, params.job, params.channel);
      const units = params.units ?? [];
      if (units.length === 0) throw new Error(`units: the batch of ${found.job.name} to run (at least one)`);
      const batch = prepareBatch(found.job, found.dir, batchUnits(libraryRoot, units, ref));
      const chosen = params.action === "plan" ? { from: null } : resolveJobExecutor(libraryRoot, found.job, params.executor, ref);
      if (!chosen.executor) {
        const plan = planSummary(jobPlan(libraryRoot, found.job, batch.amount));
        const answer = {
          ran: false, job: found.job.name, declaration: relative(libraryRoot, found.file).startsWith("..") ? found.file : relative(libraryRoot, found.file),
          units: batch.units.length, sendBytes: batch.bytes, plan,
          next: "Say these options to the operator (time, cost), recommend one, and call again with `executor`. A rented machine only when the operator asked for one.",
        };
        return { content: text(answer), details: answer as Record<string, unknown> };
      }
      const executor = chosen.executor;
      const unit: RentedUnit | undefined = ref.channel && ref.series && ref.episode ? { channel: ref.channel, series: ref.series, episode: ref.episode } : undefined;
      let estimate: RentedEstimate | undefined;
      if (executor.kind === "rented") {
        estimate = rentedJobEstimate(libraryRoot, executor.machine, found.job, batch.amount);
        await checkBudget(libraryRoot, unit, estimate.usd);
      }
      const runId = newRunId(found.job.name);
      const record: JobRunRecord = {
        runId, job: found.job.name, executor: executor.name, state: "running", started: new Date().toISOString(), log: [],
        ...(estimate ? { estimate: estimateLine(estimate, found.job.planner.unit) } : {}),
      };
      const say = (line: string) => {
        record.log.push(line);
        if (record.log.length > 60) record.log.shift();
        onUpdate?.({ content: text({ status: "running", runId, log: line }), details: {} });
      };
      // runRented says the estimate itself; the record keeps it
      save(libraryRoot, record);
      const background = params.wait !== true && executor.kind === "rented";
      // a background run is not stopped by the call that started it ending; only a foreground one listens to the call's signal
      const done = runJobBatch({
        libraryRoot, found, batch, executor, runId, ...(unit ? { unit } : {}), ...(estimate ? { estimate } : {}),
        ...(!background && signal ? { signal } : {}), onLog: say,
      }).then((outcome) => {
        Object.assign(record, { state: outcome.failed === 0 ? "done" : outcome.ok === 0 ? "failed" : "done", finished: new Date().toISOString(), outcome });
        return record;
      }, (e: unknown) => {
        Object.assign(record, { state: "failed", finished: new Date().toISOString(), error: e instanceof Error ? e.message : String(e) });
        return record;
      }).finally(() => {
        save(libraryRoot, record);
        active.delete(runId);
      });
      active.set(runId, { record, done });
      if (background) {
        const answer = {
          started: true, runId, job: found.job.name, executor: executor.name, kind: executor.kind, units: batch.units.length,
          ...(estimate ? { estimate: record.estimate } : {}),
          next: `It runs in the background; carry on, and ask pva_run_job with action "status" and runId "${runId}" for its progress and results.`,
        };
        return { content: text(answer), details: answer as Record<string, unknown> };
      }
      const final = await done;
      if (final.state === "failed" && !final.outcome) throw new Error(final.error ?? `${found.job.name} failed`);
      return { content: text(final), details: final as unknown as Record<string, unknown> };
    },
  });
}
