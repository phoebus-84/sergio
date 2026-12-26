// ---------------------------------------------------------------------------
// Where the Blender tools run (ADR-0056, ADR-0060)
// ---------------------------------------------------------------------------
// pva_stage_shot, pva_rig_shot, pva_rig_sheet and pva_blender_render run where
// their `machine` parameter says; without it, where the series', channel's or
// library's executors.blender says (executors.ts); without that, on the first
// place of the machines file's prefer.blender that can (a machine with the
// blender role whose Blender is one the tools take, or "local"); and without
// prefer.blender, here.
//
// On a fixed workstation, the job goes through @av/render-worker: the code by git
// push to its engine clone, the files by content, the machine's own Blender
// and GPU lock, the output brought back whole and checked.
//
// On a rented machine (a provision block) the same path runs on a machine
// started for this call, only with the cap the operator approved
// (`approvedUsd`; without it the tool answers with the estimate and the cap
// to ask for, blenderApprovalAnswer): runRented reserves it in the unit's
// budget, starts the machine, bootstrapEngine installs the engine and the Blender
// engine.env pins (sha256 checked), the batch's jobs run side by side (Eevee
// processes per GPU, default 3; Cycles 1), each result comes back checked,
// the machine is deleted whatever happens, and its cost is settled in the
// ledger. The tool then does exactly what it does with a local result.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { blenderVersionSupport } from "@av/blender";
import { RIG_SHEET_LIMITS } from "@av/blender/rig-sheet";
import { findMachine, fingerprint, knownHostsFile, LOCAL, place, probeMachine, type Machine } from "@av/machines";
import {
  bootstrapEngine, DEFAULT_REPO, probeEngine, runBlenderRemote,
  type BlenderKind, type BlenderMachine, type EngineTarget,
} from "@av/render-worker";
import { chooseExecutor, type ExecutorSource } from "./executors.js";
import { machineDeps, studioMachines } from "./machines.js";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { stagedFiles } from "@studio/contracts/src/unit-outputs.mjs";
import { oweFiles } from "./paid-work.js";
import {
  approvalAnswer, estimateLine, estimateRented, rentedApproval, RentedApprovalNeeded, runRented, type RentedEstimate, type RentedOutcome, type RentedUnit,
} from "./rented.js";

/** How long a Blender job waits for a machine's GPU lock: as long as a long staged shot may hold it. */
export const BLENDER_LOCK_WAIT_SECONDS = 3600;

/** Blender processes at once on one rented GPU, unless the machine's blender role says: Eevee gains up to 3 (measured on a 4090), Cycles none. */
export const DEFAULT_EEVEE_PROCESSES = 3;
export const DEFAULT_CYCLES_PROCESSES = 1;

/**
 * A rented machine's first estimate, before this installation has measured
 * one: the start with no prepared image (apt, Node, Bun, dependencies, Blender
 * downloaded and checked) and a frame at 1080p, a little on the slow side of
 * what the operator's lab measured through these
 * tools (RunPod RTX PRO 4000: ready after 98 s, 48 Eevee frames in 73 s with
 * the first frame's shaders; the pod's image pull alone once took 255 s).
 */
export const ASSUMED_RENTED_BLENDER = {
  startSeconds: 180,
  secondsPerFrame: { eevee: 1.5, cycles: 8 } as Record<BlenderEngine, number>,
  /**
   * Each Blender process's own start, the scene loaded and its first frame's
   * shaders compiled, before frames come at the per-frame pace: stated, not
   * yet measured apart (in the 48-frame run above it is inside the 73 s).
   * Counted once per round of processes side by side.
   */
  overheadSecondsPerJob: 30,
};

export type BlenderEngine = "eevee" | "cycles";

/** A rig's sheet on a rented machine is counted as its most renders: every pose, and every clip's frames. */
export const RIG_SHEET_FRAMES = RIG_SHEET_LIMITS.poses + RIG_SHEET_LIMITS.clips * RIG_SHEET_LIMITS.clipFrames;

export const MACHINE_PARAM = Type.Optional(Type.String({
  description: "Where Blender runs: \"local\" (this machine), a machine of the library's machines file with the blender role, " +
    "or a rented machine of that file (started for this call with approvedUsd, the operator's cap reserved in the budget, deleted after). " +
    "Omitted, the series', channel's or library's executors.blender decides, then the file's prefer.blender (here when nothing says). " +
    "Name a rented machine only when the operator asks for one",
}));

export type BlenderPlace =
  | { kind: "local"; skipped: { name: string; reason: string }[]; from?: "call" | ExecutorSource | null }
  | { kind: "machine"; machine: Machine; target: EngineTarget; bin: string; gpuLock?: string; skipped: { name: string; reason: string }[]; from?: "call" | ExecutorSource | null }
  | { kind: "rented"; machine: Machine; skipped: { name: string; reason: string }[]; from?: "call" | ExecutorSource | null };

/** The engine a blender machine runs jobs with: its role's clone and cache, else its remotion role's. */
export function blenderTarget(machine: Machine): EngineTarget {
  const role = machine.roles.blender!;
  const remotion = machine.roles.remotion ?? {};
  const cache = role.cache ?? remotion.cache;
  return { name: machine.name, destination: machine.ssh, repo: role.repo ?? remotion.repo ?? DEFAULT_REPO, ...(cache ? { cache } : {}) };
}

/** Whether a blender machine can take a job now: it answers, its Blender is one the tools take, and its clone is there. */
export async function blenderMachineAnswers(machine: Machine, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { exec } = machineDeps();
  const probe = await probeMachine(exec, machine, signal ? { signal } : {});
  if (!probe.reachable) return { ok: false, reason: probe.reason ?? "does not answer over SSH" };
  if (!probe.blender) return { ok: false, reason: `${machine.roles.blender!.bin ?? "its Blender"} did not answer there` };
  const support = blenderVersionSupport(probe.blender);
  if (!support.supported) return { ok: false, reason: `${probe.blender} is not a Blender the tools take (4.2–4.x or 5.2.x LTS)` };
  const engine = await probeEngine(exec, blenderTarget(machine));
  // A clone that answers SSH but not yet as an engine is brought to this commit by the job.
  if (!engine.ok && !engine.reachable) return { ok: false, reason: engine.reason };
  return { ok: true };
}

/**
 * Where a Blender job runs: `asked` ("local" or a machine), else the unit's
 * executors.blender, else prefer.blender, else here.
 */
export async function placeBlender(libraryRoot: string, asked?: string, signal?: AbortSignal, unit?: { channel: string; series?: string }): Promise<BlenderPlace> {
  const machines = studioMachines(libraryRoot);
  const choice = chooseExecutor(libraryRoot, "blender", asked, unit);
  const chosen = (machine: Machine, skipped: { name: string; reason: string }[]): BlenderPlace => {
    const role = machine.roles.blender!;
    return { kind: "machine", machine, target: blenderTarget(machine), bin: role.bin ?? "blender", ...(role.gpuLock ? { gpuLock: role.gpuLock } : {}), skipped, from: choice.from };
  };
  const wanted = choice.executor;
  if (wanted === LOCAL) return { kind: "local", skipped: [], from: choice.from };
  if (wanted) {
    const where = choice.from === "call" ? "" : ` (the ${choice.from}'s executors.blender)`;
    const machine = findMachine(machines, wanted);
    if (!machine) throw new Error(`there is no machine "${wanted}"${where} in the library's machines file`);
    if (!machine.roles.blender) throw new Error(`${wanted}${where} has no blender role in the library's machines file`);
    // A rented machine does not exist yet: it is started by the job, not probed.
    if (machine.provision) return { kind: "rented", machine, skipped: [], from: choice.from };
    const answer = await blenderMachineAnswers(machine, signal);
    if (!answer.ok) throw new Error(`${wanted} cannot run Blender now: ${answer.reason}`);
    return chosen(machine, []);
  }
  const placed = await place(machines, "blender", (m) => (m.roles.blender ? blenderMachineAnswers(m, signal) : Promise.resolve({ ok: false as const, reason: "no blender role" })));
  return placed.place.kind === "local" ? { kind: "local", skipped: placed.skipped, from: null } : chosen(placed.place.machine, placed.skipped);
}

/** A unit's folder on the engine: three plain names, as render-worker keys go. */
export function blenderKey(channel: string, series: string, episode: string): string {
  const plain = (s: string) => (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s) && !s.includes("..") ? s : `u${s.replace(/[^A-Za-z0-9._-]/g, "-")}`);
  return [channel, series, episode].map(plain).join("/");
}

/** What a tool says about a rented run: machine, type, time, cost. */
export function rentedLine(r: RentedSummary): string {
  return `${r.machine} (${r.provider} ${r.type}${r.region ? `, ${r.region}` : ""}, $${r.pricePerHour}/h): up ${Math.round(r.seconds)} s` +
    `${r.startSeconds !== undefined ? ` (ready after ${Math.round(r.startSeconds)} s)` : ""}, cost $${r.cost.toFixed(4)}, recorded in the ${r.ledger} ledger; deleted`;
}

/** What a tool says about where its Blender ran: nothing when it ran here and no machine was passed over. */
export function placeLines(where: BlenderPlace, ran?: BlenderMachine, rented?: RentedSummary): string[] {
  const skipped = where.skipped.length > 0 ? `; passed over ${where.skipped.map((s) => `${s.name} (${s.reason})`).join(", ")}` : "";
  if (where.kind === "local") return skipped ? [`   Blender ran on this machine${skipped}`] : [];
  if (where.kind === "rented") return [`   Blender ran on the rented ${rented ? rentedLine(rented) : where.machine.name}${ran ? ` (${ran.blender})` : ""}`];
  const sent = ran && ran.sentFiles > 0 ? `, ${ran.sentFiles} file(s) sent` : "";
  return [`   Blender ran on ${where.machine.name} (${ran?.blender ?? where.bin}${where.gpuLock ? `, GPU lock ${where.gpuLock}` : ""}${sent})${skipped}`];
}

/** One Blender job of a batch. */
export interface BlenderJobSpec<T extends object> {
  kind: BlenderKind;
  request: object & { outputDir: string };
  /** The @av/blender function here, for a local place. */
  local: () => Promise<T>;
  /** The unit's folder on the engine (blenderKey). */
  key: string;
  allowedRoots: string[];
  /** Frames it renders: what a rented machine's estimate counts. */
  frames: number;
  engine: BlenderEngine;
  timeoutMs?: number | undefined;
}

export type BlenderJobResult<T> = { ok: true; value: T & { machine?: BlenderMachine } } | { ok: false; error: Error };

export type RentedSummary = Omit<RentedOutcome<unknown>, "result">;

export interface BlenderBatchResult<T> {
  results: BlenderJobResult<T>[];
  /** When it ran on a rented machine: what it was, how long it lived, what it cost. */
  rented?: RentedSummary;
}

/** The frames a render request draws, from its settings as @av/blender defaults them. */
export function renderFrames(mode: string, settings?: { frameStart?: number; frameEnd?: number }): number {
  if (mode === "preview") return 1;
  return Math.max(1, (settings?.frameEnd ?? 48) - (settings?.frameStart ?? 1) + 1);
}

/** What a recorded image of the blender recipe must have installed: setup.sh and engine.env. */
export function blenderRecipeFingerprint(repoRoot = fileURLToPath(new URL("../../../", import.meta.url))): string | undefined {
  try {
    const dir = join(repoRoot, "packages", "render-worker");
    return fingerprint([readFileSync(join(dir, "setup.sh"), "utf-8"), readFileSync(join(dir, "engine.env"), "utf-8")]);
  } catch {
    return undefined;
  }
}

/** One after the other: a batch's jobs send their files through it (the engine's receive is one per unit). */
function queue(): <R>(task: () => Promise<R>) => Promise<R> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** Runs `jobs` with at most `width` at once, in order; every job's outcome, none lost to another's failure. */
async function pool<T, R>(items: T[], width: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: "fulfilled", value: await run(items[i]!) };
      } catch (e) {
        out[i] = { status: "rejected", reason: e };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(width, items.length)) }, lane));
  return out;
}

const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

/** The estimate of a Blender batch on a rented machine, before anything starts. */
export function rentedBlenderEstimate(libraryRoot: string, machine: Machine, jobs: { frames: number; engine: BlenderEngine }[]): RentedEstimate {
  const engines = new Set(jobs.map((j) => j.engine));
  const job = engines.size === 1 ? `blender-${[...engines][0]}` : "blender-mixed";
  const frames = jobs.reduce((n, j) => n + j.frames, 0);
  const weighted = jobs.reduce((n, j) => n + j.frames * ASSUMED_RENTED_BLENDER.secondsPerFrame[j.engine], 0) / Math.max(1, frames);
  // one Blender start per round of processes side by side (Eevee, then Cycles)
  const role = machine.roles.blender ?? {};
  const rounds = ([["eevee", role.eeveeProcesses ?? DEFAULT_EEVEE_PROCESSES], ["cycles", role.cyclesProcesses ?? DEFAULT_CYCLES_PROCESSES]] as const)
    .reduce((n, [engine, width]) => n + Math.ceil(jobs.filter((j) => j.engine === engine).length / Math.max(1, width)), 0);
  return estimateRented(libraryRoot, machine, job, frames, {
    startSeconds: ASSUMED_RENTED_BLENDER.startSeconds, secondsPerUnit: weighted, overheadSeconds: rounds * ASSUMED_RENTED_BLENDER.overheadSecondsPerJob,
  });
}

/**
 * On a rented machine, a call without the cap the operator approved (or one
 * under the estimate) is answered with the estimate and the cap to ask for,
 * before the tool makes anything; null when it may go on (here, a fixed
 * workstation, or approved).
 */
export function blenderApprovalAnswer(where: BlenderPlace, libraryRoot: string, jobs: { frames: number; engine: BlenderEngine }[], approvedUsd: number | undefined) {
  if (where.kind !== "rented") return null;
  const asked = rentedApproval(libraryRoot, [rentedBlenderEstimate(libraryRoot, where.machine, jobs)], approvedUsd, `Blender (${jobs.reduce((n, j) => n + j.frames, 0)} frames)`);
  return asked ? approvalAnswer(new RentedApprovalNeeded(asked)) : null;
}

/**
 * Runs a batch of Blender jobs where `where` says. Here and on a fixed
 * workstation, one after the other. On a rented machine, one machine for the whole
 * batch: started, made an engine, the jobs side by side (Eevee processes per
 * GPU, then Cycles), deleted, its cost in the unit's budget (or the library's).
 */
export async function runBlenderBatch<T extends object>(
  where: BlenderPlace,
  jobs: BlenderJobSpec<T>[],
  options: { libraryRoot: string; unit?: RentedUnit; owner?: string; signal?: AbortSignal; onLog?: (line: string) => void; approvedUsd?: number },
): Promise<BlenderBatchResult<T>> {
  const log = options.onLog ?? (() => undefined);
  if (where.kind !== "rented") {
    const results: BlenderJobResult<T>[] = [];
    for (const job of jobs) {
      try {
        results.push({ ok: true, value: await runBlenderAt(where, job.kind, job.request, job.local, { key: job.key, allowedRoots: job.allowedRoots, ...(options.signal ? { signal: options.signal } : {}), onLog: log, timeoutMs: job.timeoutMs }) });
      } catch (e) {
        results.push({ ok: false, error: asError(e) });
      }
    }
    return { results };
  }

  const machine = where.machine;
  const role = machine.roles.blender ?? {};
  const deps = machineDeps().blender ?? {};
  const remote = deps.run ?? runBlenderRemote;
  const bootstrap = deps.bootstrap ?? bootstrapEngine;
  const estimate = rentedBlenderEstimate(options.libraryRoot, machine, jobs);
  log(`Blender on the rented ${estimateLine(estimate, "frames")}`);
  const recipe = blenderRecipeFingerprint();
  const outcome = await runRented({
    libraryRoot: options.libraryRoot, machine: machine.name, job: estimate.job, units: estimate.units, unitName: "frames",
    ...(options.unit ? { unit: options.unit } : {}), estimate, ...(options.approvedUsd !== undefined ? { approvedUsd: options.approvedUsd } : {}),
    recipe: "blender", ...(recipe ? { fingerprint: recipe } : {}),
    ...(options.owner ? { owner: options.owner } : {}), ...(options.signal ? { signal: options.signal } : {}), onLog: log,
    work: async (session) => {
      const target: EngineTarget = {
        name: machine.name, destination: session.destination, repo: role.repo ?? DEFAULT_REPO,
        ...(role.cache ? { cache: role.cache } : {}), port: session.address.port, knownHostsFile: knownHostsFile(session.lease),
      };
      log(`${machine.name} is up (${session.lease.type}${session.lease.region ? `, ${session.lease.region}` : ""}, $${session.lease.pricePerHour}/h): installing the Blender engine`);
      const engine = await bootstrap({ exec: session.exec, target, role: "blender", onLog: log, signal: session.signal });
      session.ready();
      log(`engine ready in ${Math.round(engine.seconds)} s; ${jobs.length} job(s)`);
      const bin = role.bin ?? engine.bin!;
      const serialize = queue();
      const runOne = (job: BlenderJobSpec<T>) => remote<T>(job.kind, job.request, {
        target, key: job.key, bin, allowedRoots: job.allowedRoots, exec: session.exec, serialize, signal: session.signal, onLog: log,
        ...(job.timeoutMs !== undefined ? { timeoutMs: job.timeoutMs } : {}),
      });
      const indexed = jobs.map((job, i) => ({ job, i }));
      const results: BlenderJobResult<T>[] = new Array(jobs.length);
      for (const [engineName, width] of [["eevee", role.eeveeProcesses ?? DEFAULT_EEVEE_PROCESSES], ["cycles", role.cyclesProcesses ?? DEFAULT_CYCLES_PROCESSES]] as const) {
        const these = indexed.filter((x) => x.job.engine === engineName);
        if (these.length === 0) continue;
        log(`${these.length} ${engineName} job(s), ${Math.min(width, these.length)} at once`);
        const settled = await pool(these, width, (x) => runOne(x.job));
        settled.forEach((s, k) => {
          results[these[k]!.i] = s.status === "fulfilled" ? { ok: true, value: s.value } : { ok: false, error: asError(s.reason) };
        });
      }
      return results;
    },
  });
  const { result, ...rented } = outcome;
  log(`Blender on the rented ${rentedLine(rented)}`);
  // Drawn by a machine that is paid for: owed until it is in the unit (paid-work.ts).
  if (options.unit) {
    const dir = episodePath(options.libraryRoot, options.unit.channel, options.unit.series, options.unit.episode);
    for (const [i, r] of result.entries()) {
      const { outputDir } = jobs[i]!.request as { outputDir?: string };
      if (r.ok && outputDir && existsSync(outputDir)) oweFiles(dir, `${jobs[i]!.kind} on ${machine.name}`, await stagedFiles(outputDir, dir));
    }
  }
  return { results: result, rented };
}

/**
 * Runs `kind` where `where` says: `local` is the @av/blender function itself;
 * a machine runs the same function there; a rented machine is started for it
 * (its cost recorded in `unit`'s budget, or the library's) and deleted after.
 * The result is the function's, plus `machine` when it ran elsewhere, and
 * `rented` when it ran on a rented machine.
 */
export async function runBlenderAt<T extends object>(
  where: BlenderPlace,
  kind: BlenderKind,
  request: object & { outputDir: string },
  local: () => Promise<T>,
  options: {
    key: string; allowedRoots: string[]; signal?: AbortSignal; onLog?: (line: string) => void; timeoutMs?: number | undefined;
    /** On a rented machine: where its cost is recorded, who pays, the frames its estimate counts, and the cap the operator approved. */
    libraryRoot?: string; unit?: RentedUnit; frames?: number; engine?: BlenderEngine; approvedUsd?: number | undefined;
  },
): Promise<T & { machine?: BlenderMachine; rented?: RentedSummary }> {
  if (where.kind === "local") return local();
  if (where.kind === "rented") {
    if (!options.libraryRoot) throw new Error(`${where.machine.name} is rented: this tool cannot start it (no library to record its cost in)`);
    const batch = await runBlenderBatch<T>(where, [{
      kind, request, local, key: options.key, allowedRoots: options.allowedRoots, frames: options.frames ?? 48, engine: options.engine ?? "eevee", timeoutMs: options.timeoutMs,
    }], {
      libraryRoot: options.libraryRoot, ...(options.unit ? { unit: options.unit } : {}),
      ...(options.signal ? { signal: options.signal } : {}), ...(options.onLog ? { onLog: options.onLog } : {}),
      ...(options.approvedUsd !== undefined ? { approvedUsd: options.approvedUsd } : {}),
    });
    const only = batch.results[0]!;
    if (!only.ok) throw new Error(`${only.error.message} (on the rented ${rentedLine(batch.rented!)})`, { cause: only.error });
    return { ...only.value, ...(batch.rented ? { rented: batch.rented } : {}) };
  }
  return runBlenderRemote<T>(kind, request, {
    target: where.target, key: options.key, bin: where.bin,
    ...(where.gpuLock ? { gpuLock: where.gpuLock, lockWaitSeconds: BLENDER_LOCK_WAIT_SECONDS } : {}),
    allowedRoots: options.allowedRoots, exec: machineDeps().exec,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onLog ? { onLog: options.onLog } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
}
