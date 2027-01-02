// ---------------------------------------------------------------------------
// pva_run_job: a declared job, a batch of units, any executor (ADR-0060,
// phase 2b-3)
// ---------------------------------------------------------------------------
// A channel kit (or the studio) declares a job once, in a `<name>.job.yaml`
// (@av/jobs' parseJob says what it holds): install recipe, inputs,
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
// A run in the background has a runId: `status` says how it goes, `cancel`
// stops it (a rented machine is deleted and what it lived is settled). Its
// run.json names the studio process running it, its lease and its
// reservation, and that process writes a heartbeat in it while it runs, so a
// status asked after that process stopped (or stopped writing: a pid or a
// host name says nothing after a reboot or a network change) says "unknown"
// and where to look for its machine, never "failed" while it may still run.
//
// Where a declaration is found, by name:
//   studio/agent/jobs/<name>.job.yaml                 (the studio's: its name is its own)
//   <library>/<channel>/jobs/<name>.job.yaml          (a channel's own)
//   <library>/<channel>/kits/<kit>/jobs/<name>.job.yaml (a kit's, next to its tools)
// or by its path inside the library. A library declaration named like a
// studio one never replaces it: a bare name runs the studio's, the answer
// names the other, and the other runs by its path. A declaration's kitRoot
// stays inside the kit or channel holding its jobs/ folder (the studio's:
// its jobs folder); a unit's folders stay inside the library.
//
// What runs on THIS machine: everything with executor "local" (install
// lines, check, services, the command), and a job's final step whatever the
// executor. For a library declaration (a kit's or a channel's, not the
// studio's reviewed ones) that is bash with the operator's rights and no
// sandbox, so it runs only when the call says the operator approved it
// (`approvedLocalShell`); a settings default may choose local, never
// approve it. A rented machine starts only with the cap the operator
// approved (`approvedUsd`, at least the estimate); without it the answer is
// the estimate and the cap to ask for, and nothing is reserved or started.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FFMPEG_VARIABLES, FFPROBE_VARIABLES, ffmpegOf, ffprobeOf } from "@av/media-input/programs";
import { needsFfmpeg } from "./media-programs.js";
import { writePlaceSync } from "./trust-guards.js";
import { load as loadYaml } from "js-yaml";
import {
  checkRented, defaultKitBoundary, fill, finalCommand, installFingerprint, localShellExec, parseJob, prepareBatch, runJobOn, uniquePath,
  type BatchUnit, type JobDeclaration, type JobRunResult, type JobTarget, type PreparedBatch, type UnitResult,
} from "@av/jobs";
import {
  shellQuote, findMachine, holdLock, LOCAL, planBatch, profilesFor, readEstimates, readMeasurements, recordMeasurement,
  type BatchPlan, type Exec, type ExecutorProfile, type Lease, type Machine,
} from "@av/machines";
import { inOneGo, isRefusal } from "@studio/contracts/src/doors.mjs";
import { placeAsked, putMade } from "@studio/contracts/src/guarded-write.mjs";
import { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { temporaryFor } from "@studio/contracts/src/write-temporary.mjs";
import { formatMoney, readBudget, resolveBudgetEnvelope, resolveLibraryBudget, toMicros } from "@studio/contracts/src/budget.mjs";
import { channelPath, episodePath } from "@studio/contracts/src/layout.mjs";
import { heard } from "./coded-refusal.js";
import { chooseExecutor, type ExecutorSource } from "./executors.js";
import { jobReferences } from "./job-references.js";
import { machineDeps, studioMachines } from "./machines.js";
import { estimateLine, estimateRented, readLibraryLeases, rentedApproval, runRented, stopCommand, type RentedEstimate, type RentedOutcome, type RentedUnit } from "./rented.js";
import { askHeldSync, askHeldTextSync, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";
import { copyRegularFile, whyNotRead } from "@studio/contracts/src/regular-file.mjs";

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
  /** Seconds between a run's heartbeats in its run.json (default HEARTBEAT_SECONDS). */
  heartbeatSeconds?: number;
}

/** A running run writes its heartbeat this often; one silent for HEARTBEAT_STALE beats is taken as stopped. */
export const HEARTBEAT_SECONDS = 30;
export const HEARTBEAT_STALE = 4;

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
  /** The folder its kitRoot may reach: the kit or channel holding its jobs/ folder, the studio's jobs folder. */
  boundary: string;
  /** Library declarations of the same name that the studio's one wins over (relative to the library): each runs only by its path. */
  shadowed?: string[];
}

const posix = (p: string) => p.split(sep).join("/");

function inside(root: string, file: string): boolean {
  const rel = relative(resolve(root), resolve(file));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function readJobFile(file: string): JobDeclaration {
  let value: unknown;
  try {
    const text = readHeldTextSync("record", file);
    value = file.endsWith(".json") ? JSON.parse(text) : loadYaml(text);
  } catch (e) {
    throw new Error(`${file} cannot be read: ${["NOT_A_REGULAR_FILE", "FILE_TOO_LARGE", "ENOENT"].includes((e as { code?: string }).code ?? "") ? whyNotRead(e) : e instanceof Error ? e.message : String(e)}`);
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
 * The declaration a call names: a path inside the library, or a name: the
 * studio's declaration of that name first (a library one of the same name
 * is listed in `shadowed`, never run in its place), else the one in the
 * channel's jobs and kits (every channel's, when the call names none). Two
 * library declarations of one name are an error that lists both.
 */
export function findJob(libraryRoot: string, name: string, channel?: string): FoundJob {
  const wanted = name.trim();
  if (!wanted) throw new Error("job: the name of a declared job, or the path of its .job.yaml inside the library");
  if (wanted.includes("/") || wanted.includes("\\") || SUFFIXES.some((s) => wanted.endsWith(s))) {
    const file = resolve(libraryRoot, wanted);
    if (!inside(libraryRoot, file)) throw new Error(`${wanted} is outside the library`);
    if (askHeldSync("record", file, wanted) === null) throw new Error(`there is no job declaration at ${wanted}`);
    const boundary = defaultKitBoundary(dirname(file));
    return { job: readJobFile(file), file, dir: dirname(file), from: "path", boundary: inside(libraryRoot, boundary) ? boundary : resolve(libraryRoot) };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(wanted)) throw new Error(`"${wanted}" is not a job name`);
  const studioDir = jobDeps.studioJobsDir ?? STUDIO_JOBS_DIR;
  const studio = declarationsIn(studioDir, wanted);
  const channels = channel ? [channel] : channelsOf(libraryRoot);
  const found: string[] = [];
  for (const c of channels) {
    const root = channelPath(libraryRoot, c);
    found.push(...declarationsIn(join(root, "jobs"), wanted));
    const kits = join(root, "kits");
    if (existsSync(kits)) for (const kit of readdirSync(kits, { withFileTypes: true }).filter((d) => d.isDirectory())) found.push(...declarationsIn(join(kits, kit.name, "jobs"), wanted));
  }
  if (studio.length > 0) {
    const shadowed = found.map((f) => posix(relative(libraryRoot, f)));
    return { job: readJobFile(studio[0]!), file: studio[0]!, dir: dirname(studio[0]!), from: "studio", boundary: resolve(studioDir), ...(shadowed.length > 0 ? { shadowed } : {}) };
  }
  if (found.length > 1) throw new Error(`${found.length} jobs are called ${wanted}: ${found.map((f) => relative(libraryRoot, f)).join(", ")}; name one by its path`);
  if (found.length === 1) return { job: readJobFile(found[0]!), file: found[0]!, dir: dirname(found[0]!), from: "channel", boundary: defaultKitBoundary(dirname(found[0]!)) };
  throw new Error(`no job called ${wanted}${channel ? ` in ${channel}'s jobs or kits` : " in the library's channels"} nor among the studio's (${jobDeps.studioJobsDir ?? STUDIO_JOBS_DIR})`);
}

/** How an answer names a declaration: the studio's by its file name, a library one by its path in the library. */
export function declarationOf(libraryRoot: string, found: FoundJob): { declaration: string; declaredBy: "studio" | "library"; shadowed?: string[] } {
  if (found.from === "studio") {
    return { declaration: `studio:${posix(relative(jobDeps.studioJobsDir ?? STUDIO_JOBS_DIR, found.file))}`, declaredBy: "studio", ...(found.shadowed ? { shadowed: found.shadowed } : {}) };
  }
  return { declaration: posix(relative(libraryRoot, found.file)), declaredBy: "library" };
}

/** What of a job runs on this machine with this executor: everything when it is "local", and the final step whatever the executor. */
export function runsHere(job: JobDeclaration, executor: JobExecutor): string[] {
  const here: string[] = [];
  if (executor.kind === "here") here.push("its install (run lines, check, services) and its command, for every unit");
  if (job.final) here.push("its final step, for every unit that succeeds");
  return here;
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

/** A folder the call names: relative to the library, never absolute. */
function libraryFolder(libraryRoot: string, id: string, what: string, given: string): string {
  if (isAbsolute(given) || /^([A-Za-z]:|[\\/~])/.test(given)) throw new Error(`unit ${id}: ${what} "${given}" is an absolute path; give it relative to the library`);
  const folder = resolve(libraryRoot, given);
  if (!inside(libraryRoot, folder)) throw new Error(`unit ${id}: ${given} is outside the library`);
  return folder;
}

/** The call's units with their folders here: `dir` inside the library (default: the episode's), `outputDir` default `<dir>/output`; never absolute, never leaving it. */
export function batchUnits(libraryRoot: string, units: readonly UnitParam[], ref: UnitRef = {}): BatchUnit[] {
  const episode = ref.channel && ref.series && ref.episode ? episodePath(libraryRoot, ref.channel, ref.series, ref.episode) : undefined;
  return units.map((u) => {
    const dir = u.dir ? libraryFolder(libraryRoot, u.id, "dir", u.dir) : episode;
    if (!dir) throw new Error(`unit ${u.id}: give its dir (inside the library), or channel, series and episode`);
    if (!inside(libraryRoot, dir)) throw new Error(`unit ${u.id}: ${u.dir} is outside the library`);
    const named = u.outputDir ? libraryFolder(libraryRoot, u.id, "outputDir", u.outputDir) : join(dir, "output");
    if (!inside(libraryRoot, named)) throw new Error(`unit ${u.id}: ${u.outputDir} is outside the library`);
    // Results land here and the final step writes here: a link out of the library is refused before anything runs.
    const outputDir = writePlaceSync(libraryRoot, libraryRoot, named);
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
  /** Cancelled after the executor's work was done, during or before a final step. */
  cancelled?: true;
}

/** A result that could not be put in its place, and where in the library it is kept. */
export interface KeptResult {
  unit: string;
  /** Where it was to be, in the library. */
  file: string;
  at: string;
  why: string;
}

/** How many units a note names; the outcome has them all. */
const NAMED = 10;

/** Of a run that ended: what was done of it though it is not where it was to be, and where that is; undefined when there is nothing to say. */
function doneAllTheSame(libraryRoot: string, kept: readonly KeptResult[], outcome?: JobOutcome): string | undefined {
  const units = (outcome?.units ?? []).filter((unit) => unit.ok && (unit.final?.ok === false || kept.some((each) => each.unit === unit.id)));
  const inLibrary = (file: string) => posix(isAbsolute(file) ? relative(libraryRoot, file) : file);
  const at = [...new Set([...kept.map((each) => each.at), ...units.flatMap((unit) => unit.outputs.map(inLibrary))])];
  if (at.length === 0) return undefined;
  const some = (all: string[]) => `${all.slice(0, NAMED).join(", ")}${all.length > NAMED ? `, and ${all.length - NAMED} more` : ""}`;
  const unfinished = units.filter((unit) => unit.final?.ok === false).map((unit) => `the final step of ${unit.id} was not done: ${unit.final!.error}`);
  return [`the work was done: the results are at ${some(at)}`, ...(unfinished.length > 0 ? [some(unfinished)] : [])].join("; ");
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
export const checkBudget = (libraryRoot: string, unit: RentedUnit | undefined, usd: number): Promise<void> => heard(() => budgetFits(libraryRoot, unit, usd));

async function budgetFits(libraryRoot: string, unit: RentedUnit | undefined, usd: number): Promise<void> {
  const { envelope, ledgerDir } = unit
    ? await resolveBudgetEnvelope(libraryRoot, unit, (t) => loadYaml(t))
    : await resolveLibraryBudget(libraryRoot, (t) => loadYaml(t));
  if (!envelope) return;
  const budget = await readBudget(ledgerDir, { envelope, root: libraryRoot });
  const micros = toMicros(usd);
  if (budget.committedMicros + micros > envelope.limitMicros) {
    throw new Error(`This run (about ${formatMoney(micros, envelope.currency)}) would take ${unit ? `${unit.channel}/${unit.series}/${unit.episode}` : "the library"} past its ` +
      `${formatMoney(envelope.limitMicros, envelope.currency)} budget (${formatMoney(budget.committedMicros, envelope.currency)} spent or reserved); nothing was started`);
  }
}

const MEDIA_PROGRAMS = [{ name: "ffmpeg", variable: FFMPEG_VARIABLES[0]!, of: ffmpegOf }, { name: "ffprobe", variable: FFPROBE_VARIABLES[0]!, of: ffprobeOf }];
/** Those of the two that a final step calls, by its own words. */
const mediaProgramsIn = (command: string) => MEDIA_PROGRAMS.filter(({ name, variable }) => new RegExp(`\\b(?:${name}|${variable})\\b`).test(command));

/**
 * The FFmpeg and the FFprobe the engine starts, for a final step that calls
 * them. `ffmpeg` and `ffprobe` are put in a folder of the run's own, first on
 * the step's PATH, so that whatever starts one by its name (the step's shell,
 * `timeout`, `xargs`, a script of the kit's) starts the named one; and
 * FFMPEG_PATH and FFPROBE_PATH say which it is. Each is a line of shell: on
 * Windows that is Git's, whose programs start it, and a program that is not
 * Git's (a kit's Python) finds it in the variable alone.
 */
function namedPrograms(command: string, beside: string): { setup: string; remove: () => void } {
  const programs = mediaProgramsIn(command).map(({ name, variable, of }) => ({ name, variable, program: posix(of()) }));
  const variables = programs.map(({ variable, program }) => `export ${variable}=${shellQuote(program)}\n`).join("");
  // One that is on the PATH by that very name is found there already, and would start itself.
  const others = programs.filter(({ name, program }) => program !== name);
  if (others.length === 0) return { setup: variables, remove: () => undefined };
  // A PATH is divided at its colons: a library whose folder has one keeps them in the system's temporary folder.
  const folder = mkdtempSync(join(sep === "/" && beside.includes(":") ? tmpdir() : beside, ".programs-"));
  for (const { name, program } of others) writeFileSync(join(folder, name), `#!/bin/sh\nexec ${shellQuote(program)} "$@"\n`, { mode: 0o755 });
  return { setup: `${variables}PATH="$(cd ${shellQuote(posix(folder))} && pwd):$PATH"\nexport PATH\n`, remove: () => rmSync(folder, { recursive: true, force: true }) };
}

/**
 * Runs the job's final step here for one unit: in its staging folder, its
 * results' folder and the final file named. Its script is made as a unit's
 * command is (finalCommand): parseJob checked it the same way, the unit's
 * values were checked against their types before anything started, and the
 * paths and values are variables of their own, never pasted as shell.
 */
async function finalStep(libraryRoot: string, job: JobDeclaration, unit: PreparedBatch["units"][number], staging: string, signal?: AbortSignal): Promise<FinalResult> {
  const final = job.final!;
  const wanted = final.output ? fill(final.output, { id: unit.id }) : `${unit.id}-${job.name}`;
  // The output folder was placed in the library by batchUnits; the final file, and any folder it names, must stay in it.
  const file = writePlaceSync(unit.outputDir, unit.outputDir, uniquePath(join(unit.outputDir, ...wanted.split("/"))));
  // The program writes it itself: it is asked for before (contracts doors.mjs).
  await inOneGo(libraryRoot, () => placeAsked(file));
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(staging, { recursive: true });
  const script = finalCommand(job, unit.params, { staging: posix(staging), output: posix(unit.outputDir), final: posix(file), id: unit.id });
  const programs = namedPrograms(final.command, dirname(staging));
  const r = await localExec()("local", `${programs.setup}${script}`, signal ? { signal } : {}).finally(programs.remove);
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
  /** A rented run: the cap in USD the operator approved for it (runRented holds the run to it). */
  approvedUsd?: number;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /** A rented run: told its reservation, then its machine's lease. */
  onReserved?: (reserveId: string, ledger: string) => void;
  onLease?: (lease: Lease) => void;
  /** Told of a result that could not be put in its place, and where it is. */
  onKept?: (kept: KeptResult) => void;
}): Promise<JobOutcome> {
  const { libraryRoot, found, batch, executor, runId } = options;
  const job = found.job;
  const log = options.onLog ?? (() => undefined);
  const staging = join(libraryRoot, JOB_RUNS_RELATIVE, runId, "staging");
  // The folders the results are for, as they are now: a run may take hours.
  const folders = new Map(batch.units.map((unit) => [unit.id, folderNow(existsSync(unit.outputDir) ? unit.outputDir : unit.dir, libraryRoot)]));
  /** A result given its name, where nothing is. One that may not be there is what the run was paid for: it is kept in the run's own folder, and said. */
  const place = async (made: string, file: string, id: string): Promise<string> => {
    let beside = made;
    try {
      const here = folders.get(id)!;
      // On another disk than the library's own, it is copied beside its place first: named, it is whole.
      if (statSync(made).dev !== statSync(join(batch.units.find((unit) => unit.id === id)!.dir), { throwIfNoEntry: false })?.dev) {
        await here(() => placeAsked(file));
        mkdirSync(dirname(file), { recursive: true });
        beside = temporaryFor(file);
        await copyRegularFile(made, beside);
      }
      await here(() => putMade(beside, file, { fresh: true }));
      return file;
    } catch (error) {
      if (!isRefusal(error)) throw error;
      const kept = uniquePath(join(libraryRoot, JOB_RUNS_RELATIVE, runId, "kept", id, basename(file)));
      mkdirSync(dirname(kept), { recursive: true });
      renameSync(made, kept);
      options.onKept?.({ unit: id, file: posix(relative(libraryRoot, file)), at: posix(relative(libraryRoot, kept)), why: (error as Error).message });
      log(`${id}: ${posix(relative(libraryRoot, file))} was not written, and is kept at ${posix(relative(libraryRoot, kept))}: ${(error as Error).message}`);
      return kept;
    } finally {
      if (beside !== made) rmSync(beside, { force: true });
    }
  };
  const common = {
    runId, staging, place, onLog: log, ...(options.signal ? { signal: options.signal } : {}),
    ...(jobDeps.pollSeconds !== undefined ? { pollSeconds: jobDeps.pollSeconds } : {}),
  };
  // The final step runs here, once the executor's work is done and paid for.
  const uses = mediaProgramsIn(job.final?.command ?? "").map(({ name }) => name);
  if (uses.length > 0) await needsFfmpeg(`the final step of ${job.name} is made`, { mpeg: uses.includes(MEDIA_PROGRAMS[0]!.name), probe: uses.includes(MEDIA_PROGRAMS[1]!.name) });
  let result: JobRunResult;
  let rented: JobOutcome["rented"];
  if (executor.kind === "rented") {
    checkRented(job, found.file);
    const estimate = options.estimate ?? rentedJobEstimate(libraryRoot, executor.machine, job, batch.amount);
    const outcome = await runRented({
      libraryRoot, machine: executor.name, job: job.name, units: batch.amount, unitName: job.planner.unit,
      ...(options.unit ? { unit: options.unit } : {}), estimate, ...(options.approvedUsd !== undefined ? { approvedUsd: options.approvedUsd } : {}),
      recipe: `job:${job.name}`, fingerprint: installFingerprint(job), owner: runId,
      ...(options.signal ? { signal: options.signal } : {}), onLog: log,
      ...(options.onReserved ? { onReserved: options.onReserved } : {}), ...(options.onLease ? { onLease: options.onLease } : {}),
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
    if (options.signal?.aborted) {
      units.push({ ...r, final: { ok: false, error: "cancelled before its final step" } });
      continue;
    }
    log(`final step of ${r.id} here`);
    const final: FinalResult = await finalStep(libraryRoot, job, unit, join(staging, r.id), options.signal).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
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
    ...(options.signal?.aborted ? { cancelled: true as const } : {}),
  };
}

// ── Runs in the background ───────────────────────────────────────────────────

export interface JobRunRecord {
  runId: string;
  job: string;
  /** Which declaration ran: the studio's (studio:<file>) or the library's (its path there). */
  declaration?: string;
  declaredBy?: "studio" | "library";
  /** Library declarations of its name the studio's won over. */
  shadowed?: string[];
  /** What of it ran on this machine (with the operator's rights): see runsHere. */
  ranHere?: string[];
  executor: string;
  kind?: JobExecutor["kind"];
  /**
   * running; done or failed once it ended; cancelled when `cancel` stopped it;
   * unknown when the studio process running it stopped first (its machine may
   * still run: see `note`).
   */
  state: "running" | "done" | "failed" | "cancelled" | "unknown";
  started: string;
  finished?: string;
  /** The studio process running it (Pi and the MCP server are two). */
  process?: { pid: number; host: string };
  /** When that process last said it still runs it (every HEARTBEAT_SECONDS). */
  heartbeat?: string;
  /** A rented run: its estimate's reservation in the ledger, open until the run settles it. */
  reservation?: { id: string; ledger: string };
  /** A rented run: its machine's lease, once the machine answered. */
  lease?: { id: string; machine: string; provider: string };
  /** The last lines of its progress. */
  log: string[];
  estimate?: string;
  /** A rented run: the cap in USD the operator approved. */
  approvedUsd?: number;
  outcome?: JobOutcome;
  error?: string;
  /** Its results that could not be put in their place, and where each is. */
  kept?: KeptResult[];
  /** What to do about a run in another process, or one whose process stopped; of one that ended, what was done though it is not in its place. */
  note?: string;
  /** For an unknown rented run: the leases on disk that are its (machines started and not seen gone). */
  leases?: { id: string; machine: string; provider: string; started: string }[];
}

const active = new Map<string, { record: JobRunRecord; done: Promise<JobRunRecord>; cancel: () => void }>();

/** A run's id as newRunId makes it: a job name, its time and a few hex digits; one folder name, never a path. */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function recordFile(libraryRoot: string, runId: string): string {
  if (!RUN_ID.test(runId)) throw new Error(`runId "${runId}" is not a run's id (letters, digits, '.', '_' and '-', as a run returned it)`);
  return join(libraryRoot, JOB_RUNS_RELATIVE, runId, "run.json");
}

/**
 * Write the run's record: the engine's own, in the library's `.render` under
 * the run's id, as the leases are. It is written whatever can be told of the
 * library: a run that ended is never left as one that runs.
 */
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

/** Whether a process of this machine is alive (signal 0 only asks). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A run's record: in flight in this process; else as its file last said,
 * checked against the process that wrote it. A run another studio process
 * still holds (its heartbeat fresh, and its pid alive when it is on this
 * host) stays "running"; one whose process stopped, or stopped writing its
 * heartbeat, is "unknown" (never "failed": its rented machine may still run,
 * its reservation is still open), with its leases on disk and how to find
 * and stop its machine.
 */
export function jobRunStatus(libraryRoot: string, runId: string): JobRunRecord {
  const file = recordFile(libraryRoot, runId);
  const live = active.get(runId);
  if (live) return live.record;
  const text = askHeldTextSync("record", file, posix(relative(libraryRoot, file)));
  if (text === null) throw new Error(`no job run ${runId} in ${join(libraryRoot, JOB_RUNS_RELATIVE)}`);
  const record = JSON.parse(text) as JobRunRecord;
  if (record.state !== "running") return record;
  const p = record.process;
  const silent = Math.max(0, Math.round((Date.now() - Date.parse(record.heartbeat ?? record.started)) / 1000));
  const stale = !(silent <= (jobDeps.heartbeatSeconds ?? HEARTBEAT_SECONDS) * HEARTBEAT_STALE);
  let stopped = "the studio process that ran it stopped";
  if (p && p.pid !== process.pid) {
    const gone = p.host === hostname() && !alive(p.pid);
    if (!gone && !stale) {
      return { ...record, note: `it runs in another studio process (pid ${p.pid} on ${p.host}, its last heartbeat ${silent} s ago): this is what that process last wrote; cancel it there` };
    }
    if (!gone) stopped = `the studio process that ran it (pid ${p.pid} on ${p.host}) has not written for ${silent} s, so it is taken as stopped`;
  }
  const rented = record.kind === "rented" || !!record.reservation || !!record.lease;
  const kept = rented ? readLibraryLeases(libraryRoot) : { found: [], problems: [] };
  const leases = rented
    ? kept.found.filter((l) => l.owner === runId || l.id === record.lease?.id)
      .map((l) => ({ id: l.id, machine: l.machine, provider: l.provider, started: l.started }))
    : [];
  const reservation = record.reservation ? `its reservation ${record.reservation.id} in the ${record.reservation.ledger} ledger` : "its reservation";
  // The lease names the reservation (meta.spend, as runRented writes it): stopping the machine settles its real cost there.
  const note = !rented
    ? `unknown: ${stopped} while it ran on ${record.executor}; the results it brought back are in the units' output folders, or, where one could not be put there, in ${posix(join(JOB_RUNS_RELATIVE, runId, "kept"))}/, and the run's folder may be left on that machine.`
    : leases.length > 0
      ? `unknown — machine may be running: ${stopped}. Its lease ${leases.map((l) => `${l.id} (${l.machine}, ${l.provider})`).join(", ")} is still on disk: ` +
        `ask the operator to run \`sergio machines\`, which says whether the provider still runs it, and ${stopCommand(leases[0]!.id)}, which deletes it and settles what it really cost against ` +
        `${reservation}, open (counted at the estimate) until then.`
      : `unknown — machine may be running: ${stopped}, and no lease of it is on disk (its machine was deleted or never created); ` +
        `ask the operator to run \`sergio machines\`, which lists any machine a provider still runs for this library.` +
        `${record.reservation ? ` ${reservation[0]!.toUpperCase()}${reservation.slice(1)} stays open, counted at the estimate: no lease is left to settle it against.` : ""}`;
  const unread = kept.problems.length > 0 ? ` A lease may be there that cannot be read: ${kept.problems.join("; ")}.` : "";
  return { ...record, state: "unknown", note: `${note}${unread}`, ...(rented ? { leases } : {}) };
}

/**
 * Cancels a run this process holds: its signal is aborted, which stops the
 * work and, on a rented machine, deletes it and settles what it lived. A run
 * of another process, or one whose process stopped, is not this call's to
 * stop: the error says where its machine is and how to stop it.
 */
export async function cancelJobRun(libraryRoot: string, runId: string): Promise<JobRunRecord> {
  recordFile(libraryRoot, runId);
  const live = active.get(runId);
  if (live) {
    live.cancel();
    return live.done;
  }
  const record = jobRunStatus(libraryRoot, runId);
  if (record.state === "running" || record.state === "unknown") {
    throw new Error(`${runId} is not running in this studio process, so it cannot be cancelled from here: ${record.note ?? ""}`.trim());
  }
  throw new Error(`${runId} already ended (${record.state}${record.finished ? ` at ${record.finished}` : ""}): nothing to cancel`);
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
    description: "Run a declared job (the studio's or a channel kit's <name>.job.yaml: install recipe, inputs, command per unit, outputs, lanes, final step) " +
      "on a BATCH of units, where `executor` says: \"local\", a fixed workstation of the machines file (ssh), or a rented machine of that file " +
      "(started for this batch, its estimate reserved in the budget first and refused when it does not fit, installed while the inputs stream, " +
      "units side by side to fill it, results back as they finish, always deleted, its real cost recorded). Without executor the series', channel's " +
      "or library's executors setting for the job (or its role) decides; with none, `plan` comes back instead: every executor with time and cost, " +
      "cheapest and fastest. Results land in each unit's output folder and never overwrite a file. Gather the whole batch first: one machine, one start. " +
      "A rented or long run goes on in the background: it returns a runId at once; `action: \"status\"` with that runId says how it is going and what it made, " +
      "`action: \"cancel\"` stops it (a rented machine is deleted and what it lived is recorded). A status of \"unknown\" means the studio process running it stopped: " +
      "its machine may still run, and the status says what to ask the operator to run (`sergio machines`) to find and stop it. " +
      "A job's final step always runs HERE, on this machine, after the units; with executor \"local\" all of it does. For a library job (a kit's or a channel's, " +
      "not the studio's) that is its own bash with the operator's rights and no sandbox: the first call answers what would run here instead of running, " +
      "show the operator the declaration and call again with approvedLocalShell once they agree. A bare name runs the studio's job of that name; " +
      "a library job named like one runs only by its path. Name a rented machine only when the operator asked for one. A rented machine (named by the call " +
      "or chosen by a setting) starts only with approvedUsd: without it, or under the estimate and the machine's stop, the answer is the estimate and the cap to ask the operator for, " +
      "and nothing is reserved or started.",
    parameters: Type.Object({
      action: Type.Optional(StringEnum(["run", "plan", "status", "cancel"] as const, { description: "run (default), plan (only the options, nothing runs), status or cancel (of a runId)" })),
      job: Type.Optional(Type.String({ description: "The job's name (the studio's first, else found in the channel's jobs/ or kits/*/jobs/), or the path of its .job.yaml inside the library" })),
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
      runId: Type.Optional(Type.String({ description: "For status and cancel: the run's id" })),
      approvedUsd: Type.Optional(Type.Number({
        description: "For a rented machine: the cap in USD the operator approved for this run, after you told them the estimate and the cap",
      })),
      approvedLocalShell: Type.Optional(Type.Boolean({
        description: "true once the operator approved that this library job's shell runs on this machine (its final step; all of it with executor \"local\"), after you showed them its declaration",
      })),
    }),
    async execute(_id, params, signal, onUpdate) {
      const libraryRoot = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
      if (params.action === "status") {
        if (!params.runId) throw new Error("status needs the runId a run returned");
        const record = jobRunStatus(libraryRoot, params.runId);
        return { content: text(record), details: record as unknown as Record<string, unknown> };
      }
      if (params.action === "cancel") {
        if (!params.runId) throw new Error("cancel needs the runId a run returned");
        const record = await cancelJobRun(libraryRoot, params.runId);
        return { content: text(record), details: record as unknown as Record<string, unknown> };
      }
      if (!params.job) throw new Error("job: the name of a declared job");
      if (params.approvedUsd !== undefined && !(Number.isFinite(params.approvedUsd) && params.approvedUsd > 0)) {
        throw new Error(`approvedUsd: the cap in USD the operator approved, a positive number, not ${params.approvedUsd}`);
      }
      const ref: UnitRef = { ...(params.channel ? { channel: params.channel } : {}), ...(params.series ? { series: params.series } : {}), ...(params.episode ? { episode: params.episode } : {}) };
      const found = findJob(libraryRoot, params.job, params.channel);
      const units = params.units ?? [];
      if (units.length === 0) throw new Error(`units: the batch of ${found.job.name} to run (at least one)`);
      const batch = prepareBatch(found.job, found.dir, batchUnits(libraryRoot, units, ref), { kitBoundary: found.boundary, unitsRoot: libraryRoot });
      // A picture kept as a reference only is no job's material: its files are tried now that they are known, before a plan, a reservation or a run.
      const references = jobReferences(libraryRoot, batch, params.channel);
      references.refuseFiles();
      const chosen = params.action === "plan" ? { from: null } : resolveJobExecutor(libraryRoot, found.job, params.executor, ref);
      if (!chosen.executor) {
        const plan = planSummary(jobPlan(libraryRoot, found.job, batch.amount));
        const answer = {
          ran: false, job: found.job.name, ...declarationOf(libraryRoot, found),
          units: batch.units.length, sendBytes: batch.bytes, plan,
          next: "Say these options to the operator (time, cost), recommend one, and call again with `executor`. A rented machine only when the operator asked for one.",
        };
        return { content: text(answer), details: answer as Record<string, unknown> };
      }
      const executor = chosen.executor;
      references.refuseUnresolved(executor.kind === "here" ? "all" : found.job.final ? "final" : "none");
      const declared = declarationOf(libraryRoot, found);
      const unit: RentedUnit | undefined = ref.channel && ref.series && ref.episode ? { channel: ref.channel, series: ref.series, episode: ref.episode } : undefined;
      let estimate: RentedEstimate | undefined;
      if (executor.kind === "rented") {
        checkRented(found.job, found.file);
        estimate = rentedJobEstimate(libraryRoot, executor.machine, found.job, batch.amount);
        await checkBudget(libraryRoot, unit, estimate.usd);
      }
      // What would run here; a library job's shell only once the operator approved it (a default may choose local, never approve it).
      const here = runsHere(found.job, executor);
      const localShell = declared.declaredBy === "library" && here.length > 0 && params.approvedLocalShell !== true
        ? { declaration: declared.declaration, runsHere: here }
        : undefined;
      // A rented machine starts only with the cap the operator approved; a setting may choose it, never approve it.
      const rented = estimate ? rentedApproval(libraryRoot, [estimate], params.approvedUsd, `${found.job.name} ×${batch.units.length}`) ?? undefined : undefined;
      if (localShell || rented) {
        const asks: string[] = [];
        if (localShell) {
          asks.push(`${declared.declaration} is the library's, not the studio's: ${here.join("; ")} would run as bash on this machine, with the operator's rights and no sandbox. ` +
            `Show the operator ${declared.declaration} and what of it runs here, and call again with approvedLocalShell: true once they agree.`);
        }
        if (rented) {
          asks.push(`${rented.approvedUsd !== undefined ? `approvedUsd $${rented.approvedUsd} is under this run's estimate. ` : ""}` +
            `Tell the operator the estimate (about $${estimate!.usd.toFixed(3)}, ${rented.estimate.seconds} s on ${rented.machine} at up to $${rented.pricePerHour}/h) ` +
            `and the cap ($${rented.cap.usd.toFixed(2)}, the most this run may cost): ask them to approve it, then call again with approvedUsd set to the cap they approved.`);
        }
        const answer = {
          ran: false, job: found.job.name, ...declared, executor: executor.name, kind: executor.kind, units: batch.units.length,
          approval: { ...(localShell ? { localShell } : {}), ...(rented ? { rented } : {}) },
          next: `${asks.join(" ")} Nothing was ${rented ? "reserved or " : ""}started.`,
        };
        return { content: text(answer), details: answer as Record<string, unknown> };
      }
      const runId = newRunId(found.job.name);
      const record: JobRunRecord = {
        runId, job: found.job.name, declaration: declared.declaration, declaredBy: declared.declaredBy, ...(declared.shadowed ? { shadowed: declared.shadowed } : {}),
        ...(here.length > 0 ? { ranHere: here } : {}),
        executor: executor.name, kind: executor.kind, state: "running", started: new Date().toISOString(),
        process: { pid: process.pid, host: hostname() }, heartbeat: new Date().toISOString(), log: [],
        ...(estimate ? { estimate: estimateLine(estimate, found.job.planner.unit) } : {}),
        ...(estimate && params.approvedUsd !== undefined ? { approvedUsd: params.approvedUsd } : {}),
      };
      const say = (line: string) => {
        record.log.push(line);
        if (record.log.length > 60) record.log.shift();
        onUpdate?.({ content: text({ status: "running", runId, log: line }), details: {} });
      };
      // runRented says the estimate itself; the record keeps it
      save(libraryRoot, record);
      // the heartbeat: a status asked from another process tells a run still held from one whose process is gone
      const beat = setInterval(() => {
        record.heartbeat = new Date().toISOString();
        save(libraryRoot, record);
      }, (jobDeps.heartbeatSeconds ?? HEARTBEAT_SECONDS) * 1000);
      beat.unref();
      const background = params.wait !== true && executor.kind === "rented";
      // `cancel` aborts this; a background run is not stopped by the call that started it ending, a foreground one is
      const cancel = new AbortController();
      const runSignal = !background && signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal;
      const done = runJobBatch({
        libraryRoot, found, batch, executor, runId, ...(unit ? { unit } : {}), ...(estimate ? { estimate } : {}),
        ...(estimate && params.approvedUsd !== undefined ? { approvedUsd: params.approvedUsd } : {}),
        signal: runSignal, onLog: say,
        onReserved: (id, ledger) => {
          record.reservation = { id, ledger };
          save(libraryRoot, record);
        },
        onLease: (lease) => {
          record.lease = { id: lease.id, machine: lease.machine, provider: lease.provider };
          save(libraryRoot, record);
        },
        onKept: (kept) => {
          (record.kept ??= []).push(kept);
          save(libraryRoot, record);
        },
      }).then((outcome) => {
        // a cancel after the executor's work (in a final step) still ends the run cancelled
        const state = outcome.cancelled || runSignal.aborted ? "cancelled" : outcome.failed === 0 ? "done" : outcome.ok === 0 ? "failed" : "done";
        const note = doneAllTheSame(libraryRoot, record.kept ?? [], outcome);
        Object.assign(record, { state, finished: new Date().toISOString(), outcome, ...(note ? { note } : {}) });
        return record;
      }, (e: unknown) => {
        const said = e instanceof Error ? e.message : String(e);
        const note = doneAllTheSame(libraryRoot, record.kept ?? []);
        Object.assign(record, { state: runSignal.aborted ? "cancelled" : "failed", finished: new Date().toISOString(), error: said, ...(note ? { note } : {}) });
        return record;
      }).finally(() => {
        clearInterval(beat);
        save(libraryRoot, record);
        active.delete(runId);
      });
      active.set(runId, { record, done, cancel: () => cancel.abort(new Error(`${runId} cancelled`)) });
      if (background) {
        const answer = {
          started: true, runId, job: found.job.name, ...declared, executor: executor.name, kind: executor.kind, units: batch.units.length,
          ...(here.length > 0 ? { runsHere: here } : {}),
          ...(estimate ? { estimate: record.estimate, approvedUsd: params.approvedUsd } : {}),
          next: `It runs in the background; carry on, and ask pva_run_job with action "status" and runId "${runId}" for its progress and results (action "cancel" stops it).`,
        };
        return { content: text(answer), details: answer as Record<string, unknown> };
      }
      const final = await done;
      if ((final.state === "failed" || final.state === "cancelled") && !final.outcome) throw new Error([final.error ?? `${found.job.name} ${final.state}`, ...(final.note ? [final.note] : [])].join("; "));
      return { content: text(final), details: final as unknown as Record<string, unknown> };
    },
  });
}
