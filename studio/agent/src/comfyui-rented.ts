// ---------------------------------------------------------------------------
// ComfyUI workflows on a rented GPU (ADR-0055, ADR-0060)
// ---------------------------------------------------------------------------
// pva_comfyui_run with `machine` naming a rented machine (or a unit whose
// executors.comfyui names one) sends its whole batch to ONE machine:
//
//   1. every run is checked and its outputs placed first, as on the operator's
//      server (prepareComfyUiRun): a bad input or a taken name refuses the
//      batch before anything is rented;
//   2. what the batch's workflows need is gathered from their declarations
//      (@av/comfyui installPlan): only their models, each once, from the url
//      each declares; the packs they name with a repository; their Python
//      packages. A model with no url refuses the batch, nothing is guessed;
//   3. the estimate (start + runs, from this installation's measured runs,
//      else the workflows' `rented` first guesses, else the executor
//      estimates' job type, else a kind's default) is reserved in the unit's
//      budget by runRented, the one door every rented run goes through;
//   4. the machine starts; the install script (ComfyUI at the role's
//      comfyRef, models downloaded in parallel while ComfyUI and the packs
//      install, the server started on its loopback) runs over SSH; a tunnel
//      to its port opens through the lease's address (the same tunnel code a
//      fixed workstation uses, with the lease's port and known-hosts file);
//   5. each workflow is probed once, then the runs go to the server two at a
//      time (one running, the next uploaded and queued), so the GPU never
//      waits between prompts; each result is written into the unit's assets
//      with its receipt the moment it comes back;
//   6. the machine is deleted (also on an error or Ctrl-C) and its real cost
//      settled in the ledger. A run that fails does not stop the others.
// ---------------------------------------------------------------------------

import {
  COMFYUI_REPO, createComfyUiClient, DEFAULT_COMFYUI_REF, describeProbe, installPlan, installScript, launchArgsOf, probeWorkflow, runWorkflow,
  type NodeInfoCache, type WorkflowKind, type WorkflowProbe,
} from "@av/comfyui";
import { DEFAULT_COMFYUI_PORT, fingerprint, knownHostsFile, openTunnel, readEstimates, type Machine } from "@av/machines";
import { comfyUiAnswers } from "./comfyui-speech.js";
import { DEFAULT_RUN_TIMEOUT_SECONDS, prepareComfyUiRun, writeComfyUiRun, type PreparedRun, type RunRequest, type RunResult } from "./comfyui-workflows.js";
import { machineDeps } from "./machines.js";
import { estimateLine, estimateRented, runRented, type RentedEstimate, type RentedOutcome, type RentedUnit } from "./rented.js";

/** The start before any measured run: a machine up, ComfyUI and its packs installed, the models downloaded (1–6 min in the prototype runs). */
export const ASSUMED_COMFYUI_START_SECONDS = 300;
/** Seconds a run of each kind is assumed to take on a rented GPU when its workflow says nothing: on the slow side. */
export const ASSUMED_SECONDS_PER_RUN: Record<WorkflowKind, number> = {
  image: 30, "image-edit": 30, video: 420, music: 120, speech: 30, audio: 60, other: 120,
};
/** Prompts on the server at once: one running, the next uploaded and waiting, so the GPU never idles between them. */
export const QUEUE_DEPTH = 2;

export type RentedSummary = Omit<RentedOutcome<unknown>, "result">;

export type BatchRunResult = { ok: true; value: RunResult } | { ok: false; name: string; workflow: string; error: Error };

export interface RentedComfyUiBatch {
  results: BatchRunResult[];
  rented: RentedSummary;
  estimate: RentedEstimate;
  /** What was installed: the models downloaded and the packs. */
  installed: { models: string[]; packs: string[] };
}

const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

/** A run's seconds before any is measured: the workflow's own guess, else its job type's rented profiles, else its kind's. */
function guessedSeconds(p: PreparedRun, estimates: ReturnType<typeof readEstimates> | null): { run: number; start: number } {
  const hints = p.workflow.rented;
  const profiles = hints?.job ? (estimates?.profiles ?? []).filter((x) => x.job === hints.job && x.kind === "rented") : [];
  const fromJob = profiles.length > 0 ? { run: Math.max(...profiles.map((x) => x.unitSeconds)), start: Math.max(...profiles.map((x) => x.startSeconds)) } : null;
  return {
    run: hints?.secondsPerRun ?? fromJob?.run ?? ASSUMED_SECONDS_PER_RUN[p.workflow.kind],
    start: Math.max(ASSUMED_COMFYUI_START_SECONDS, fromJob?.start ?? 0),
  };
}

/** The job a batch is measured as: its workflow's name when it has one, else "comfyui-mixed". */
export function comfyUiJob(prepared: readonly PreparedRun[]): string {
  const names = new Set(prepared.map((p) => p.entry.name));
  return names.size === 1 ? `comfyui-${[...names][0]}` : "comfyui-mixed";
}

/** What a batch should take and cost on the rented machine, at its cap, before anything starts. */
export function estimateComfyUiBatch(libraryRoot: string, machine: Machine, prepared: readonly PreparedRun[]): RentedEstimate {
  let estimates: ReturnType<typeof readEstimates> | null = null;
  try {
    estimates = readEstimates();
  } catch {
    estimates = null;
  }
  const guesses = prepared.map((p) => guessedSeconds(p, estimates));
  const perRun = guesses.reduce((n, g) => n + g.run, 0) / Math.max(1, guesses.length);
  const start = Math.max(ASSUMED_COMFYUI_START_SECONDS, ...guesses.map((g) => g.start));
  return estimateRented(libraryRoot, machine, comfyUiJob(prepared), prepared.length, { startSeconds: start, secondsPerUnit: perRun });
}

/** Runs `items` at most `width` at a time, in order; every outcome kept, none lost to another's failure. */
async function pool<T, R>(items: readonly T[], width: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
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

/** Every run of the batch checked; all the problems at once, before anything is rented. */
export async function prepareBatch(runs: readonly RunRequest[]): Promise<PreparedRun[]> {
  if (runs.length === 0) throw new Error("the batch has no runs");
  const problems: string[] = [];
  const prepared: PreparedRun[] = [];
  const placed = new Map<string, string>();
  for (const r of runs) {
    try {
      const p = await prepareComfyUiRun(r);
      for (const folder of new Set(p.folders.values())) {
        const key = `${folder}/${r.name}`;
        if (placed.has(key)) throw new Error(`${key} is also the output of ${placed.get(key)}: give each run its own name`);
        placed.set(key, `${r.workflow} ${r.name}`);
      }
      prepared.push(p);
    } catch (e) {
      problems.push(`${r.name} (${r.workflow}): ${asError(e).message}`);
    }
  }
  if (problems.length > 0) throw new Error(`the batch was not started: ${problems.join("; ")}`);
  return prepared;
}

/** The comfyui role's settings for a rented machine, checked. */
function rentedRole(machine: Machine): { port: number; comfyRef: string; launchArgs: string[] } {
  const role = machine.roles.comfyui;
  if (!role) throw new Error(`${machine.name} has no comfyui role in the library's machines file: a rented machine runs workflows only when its entry gives it that role`);
  if (role.url) throw new Error(`${machine.name} is rented: its comfyui role takes port, comfyRef and launchArgs, not url (it has no address until it starts)`);
  return { port: role.port ?? DEFAULT_COMFYUI_PORT, comfyRef: role.comfyRef ?? DEFAULT_COMFYUI_REF, launchArgs: launchArgsOf(role.launchArgs) };
}

/** The recipe a prepared image of this role would carry: what the installer clones before any workflow's own. */
export function comfyUiRecipeFingerprint(machine: Machine): string {
  const role = machine.roles.comfyui ?? {};
  return fingerprint([COMFYUI_REPO, role.comfyRef ?? DEFAULT_COMFYUI_REF]);
}

export interface RentedComfyUiOptions {
  libraryRoot: string;
  machine: Machine;
  runs: readonly RunRequest[];
  /** Who pays: absent, the library's own ledger (a channel source has no budget). */
  unit?: RentedUnit;
  owner?: string;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  /** The cap the operator approved (runRented): without it, or under the estimate, nothing starts (RentedApprovalNeeded). */
  approvedUsd?: number;
}

/**
 * Runs a batch of workflows on one rented machine: checked, estimated and
 * reserved first, installed with only what the batch declares, queued two at
 * a time, each result written with its receipt as it comes back, the machine
 * deleted and its cost settled. Throws before anything starts when a run is
 * wrong, a model has no url, or the estimate does not fit the budget.
 */
export async function runComfyUiBatchRented(o: RentedComfyUiOptions): Promise<RentedComfyUiBatch> {
  const log = o.onLog ?? (() => undefined);
  const { machine } = o;
  if (!machine.provision) throw new Error(`${machine.name} is not rented`);
  const role = rentedRole(machine);
  const prepared = await prepareBatch(o.runs);
  const plan = installPlan(prepared.map((p) => ({ name: p.entry.name, workflow: p.workflow, values: p.values as Record<string, unknown> })));
  if (plan.problems.length > 0) throw new Error(`the batch cannot run on ${machine.name}, nothing was started: ${plan.problems.join("; ")}`);
  const script = installScript(plan, { comfyRef: role.comfyRef, port: role.port, launchArgs: role.launchArgs });
  const estimate = estimateComfyUiBatch(o.libraryRoot, machine, prepared);
  const ledger = o.unit ? `${o.unit.channel}/${o.unit.series}/${o.unit.episode}` : "library";
  log(`ComfyUI on the rented ${estimateLine(estimate, "runs")}; ${plan.models.length} model(s) to download (${plan.models.map((m) => `${m.folder}/${m.file}`).join(", ") || "none"})` +
    `${plan.packs.length > 0 ? `, packs ${plan.packs.map((p) => p.dir).join(", ")}` : ""}`);

  const outcome = await runRented({
    libraryRoot: o.libraryRoot, machine: machine.name, job: estimate.job, units: estimate.units, unitName: "runs",
    ...(o.unit ? { unit: o.unit } : {}), estimate, ...(o.approvedUsd !== undefined ? { approvedUsd: o.approvedUsd } : {}),
    recipe: "comfyui", fingerprint: comfyUiRecipeFingerprint(machine),
    ...(o.owner ? { owner: o.owner } : {}), ...(o.signal ? { signal: o.signal } : {}), onLog: log,
    work: async (session) => {
      log(`${machine.name} is up (${session.lease.type}${session.lease.region ? `, ${session.lease.region}` : ""}, $${session.lease.pricePerHour}/h): installing ComfyUI ${role.comfyRef} and the batch's models`);
      const installed = await session.exec(session.destination, "bash -s", { stdin: script, onStderrLine: log, signal: session.signal });
      if (installed.code !== 0) {
        const said = installed.stderr.split("\n").filter((l) => l.trim()).slice(-6).join(" | ");
        throw new Error(`ComfyUI did not install on ${machine.name} (exit ${installed.code})${said ? `: ${said}` : ""}`);
      }
      const { spawn } = machineDeps();
      const tunnel = await openTunnel({
        destination: session.destination, remoteHost: "127.0.0.1", remotePort: role.port,
        ...(session.address.port ? { port: session.address.port } : {}), knownHostsFile: knownHostsFile(session.lease),
      }, { healthy: comfyUiAnswers, ...(spawn ? { spawn } : {}), timeoutMs: 60_000 });
      try {
        session.ready();
        const client = createComfyUiClient({ baseUrl: tunnel.url });
        const cache: NodeInfoCache = new Map();
        // Each workflow probed once: a node a pack did not bring fails its runs before the GPU is spent on them.
        const probes = new Map<string, WorkflowProbe>();
        for (const p of prepared) {
          if (!probes.has(p.entry.name)) probes.set(p.entry.name, await probeWorkflow(client, p.workflow, { cache, signal: session.signal }));
        }
        const rented = {
          machine: machine.name, provider: machine.provision!.provider, type: session.lease.type, ...(session.lease.region ? { region: session.lease.region } : {}),
          lease: session.lease.id, pricePerHour: session.lease.pricePerHour, ledger,
        };
        log(`ComfyUI answers through ${tunnel.url}; ${prepared.length} run(s), ${QUEUE_DEPTH} on the server at a time`);
        const settled = await pool(prepared, QUEUE_DEPTH, async (p) => {
          const probe = probes.get(p.entry.name)!;
          if (!probe.runnable) {
            throw new Error(`${machine.name} cannot run ${p.entry.name} after the install: ${describeProbe(probe)}${probe.missingNodes.length ? " (declare the pack that brings them, with its repo, in requires.packs)" : ""}`);
          }
          const run = await runWorkflow({
            client, workflow: p.workflow, values: p.values, cache, signal: session.signal,
            // Queue time counts: a prompt may wait for the one before it.
            timeoutMs: DEFAULT_RUN_TIMEOUT_SECONDS * QUEUE_DEPTH * 1000,
            ...(p.request.requestId ? { requestId: p.request.requestId } : {}),
          });
          const written = await writeComfyUiRun(p, run, { rented });
          log(`${p.entry.name} ${p.request.name}: ${written.files.map((f) => f.path).join(", ")}${run.executionSeconds !== null ? ` (${run.executionSeconds.toFixed(1)} s on the GPU)` : ""}`);
          return written;
        });
        return settled.map((s, i): BatchRunResult => (s.status === "fulfilled"
          ? { ok: true, value: s.value }
          : { ok: false, name: prepared[i]!.request.name, workflow: prepared[i]!.entry.name, error: asError(s.reason) }));
      } finally {
        tunnel.close();
      }
    },
  });
  const { result, ...rented } = outcome;
  return { results: result, rented, estimate, installed: { models: plan.models.map((m) => `${m.folder}/${m.file}`), packs: plan.packs.map((p) => p.dir) } };
}

/** What a tool says about a rented run: machine, type, time, cost. */
export function rentedSummaryLine(r: RentedSummary): string {
  return `${r.machine} (${r.provider} ${r.type}${r.region ? `, ${r.region}` : ""}, $${r.pricePerHour}/h): up ${Math.round(r.seconds)} s` +
    `${r.startSeconds !== undefined ? ` (ready after ${Math.round(r.startSeconds)} s)` : ""}, cost $${r.cost.toFixed(4)}, recorded in the ${r.ledger} ledger; deleted`;
}
