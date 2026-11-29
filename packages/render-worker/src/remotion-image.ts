// The Remotion engine on a rented machine (ADR-0057): the recipe its prepared
// image is built with, and what a machine just started needs before it
// renders.
//
// The recipe (for @av/machines' buildImage, which knows no engine):
//   fingerprint  packages/render-worker/setup.sh and engine.env: a change to
//                either makes the recorded image stale;
//   install      the clone made, this commit pushed, setup.sh, engine.sh sync
//                (bootstrapEngine), then the engine's tuning;
//   verify       `engine.sh version` answers with no pin mismatch and the
//                Remotion browser present;
//   warm-up      ~/sergio/node_modules and ~/sergio/.engine read once right
//                after a boot: a disk born from a snapshot fetches each block
//                on first read (the first render took 35–45 s instead of 24).
//
// The tuning is sized on the machine's real CPUs, never on what a container's
// nproc says (a RunPod pod saw 256 for 36): half of them as Chrome tabs and as
// many browsers, measured best on an AWS c8a.24xlarge (96 vCPU: 48/48 drew the
// 38 s reference short in 24 s; 48/24 25 s, 72/36 26 s, 96/96 25 s). The
// render's temporary files go to RAM (/dev/shm). A machine role's own
// `concurrency` and `browsers` win.
//
// prepareRentedEngine: started from a prepared image that still matches, the
// engine only gets its tuning (the commit is synced by the render as on any
// engine) while the disk warms up; from the provider's base image, from a
// stale image, or when the engine does not answer, it is installed (or updated
// in place) at start, which the caller states first.

import { knownHostsFile, warmUp as warmDisk, type ImageRecipe, type Lease, type RecipeContext } from "@av/machines";
import { bootstrapEngine } from "./bootstrap.js";
import type { Git } from "./code-sync.js";
import { DEFAULT_REPO, engineCommand, probeEngine, type EngineTarget } from "./hosts.js";
import { lastJsonLine, RenderWorkerError, type EngineVersion } from "./protocol.js";
import { shellPath, shellQuote, type Exec } from "./ssh.js";

/** The recipe's name in the installation's images record: the role it installs. */
export const REMOTION_RECIPE = "remotion";

/** What the image installs, relative to the repository: its fingerprint. */
export const REMOTION_RECIPE_FILES = ["packages/render-worker/setup.sh", "packages/render-worker/engine.env"] as const;

/** Where a rented engine's render puts its temporary files: RAM. engine.sh makes it on each call. */
export const ENGINE_TMPDIR = "/dev/shm/sergio-tmp";

/**
 * What building the image takes, measured on 2026-11-29 (ami_build.sh): the
 * install 3–4 min, the image with its reboot and wait about as long again;
 * the snapshot holds the used blocks of the disk (Ubuntu, the engine,
 * node_modules, the browser), about 8 GB.
 */
export const REMOTION_IMAGE_ESTIMATE = { installSeconds: 240, buildSeconds: 900, imageGb: 8 } as const;

export interface EngineTuning {
  concurrency: number;
  browsers: number;
  tmpdir: string;
}

/** Tabs and browsers for `cpus` real CPUs: half as tabs, as many browsers; a role's own numbers win. */
export function engineTuning(cpus: number, fixed: { concurrency?: number; browsers?: number } = {}): EngineTuning {
  const concurrency = fixed.concurrency ?? Math.max(1, Math.floor(cpus / 2));
  return { concurrency, browsers: Math.max(1, Math.min(fixed.browsers ?? concurrency, concurrency)), tmpdir: ENGINE_TMPDIR };
}

/**
 * Prints the CPUs the machine really has for this process: nproc, lowered to
 * the cgroup's quota when one is set (a container's nproc counts the host's).
 */
export const REAL_CPUS_COMMAND = [
  "n=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN)",
  "q=$(awk '$1 != \"max\" && $2 > 0 { printf \"%d\", $1 / $2 }' /sys/fs/cgroup/cpu.max 2>/dev/null || true)",
  "if [ -n \"$q\" ] && [ \"$q\" -gt 0 ] && [ \"$q\" -lt \"$n\" ]; then n=$q; fi",
  "echo \"$n\"",
].join("; ");

/** The machine's real CPUs, over SSH. */
export async function realCpus(exec: Exec, destination: string, signal?: AbortSignal): Promise<number> {
  const run = await exec(destination, REAL_CPUS_COMMAND, signal ? { signal } : {});
  const n = Number(run.stdout.trim().split(/\s+/).pop());
  if (run.code !== 0 || !Number.isInteger(n) || n < 1) throw new RenderWorkerError("engine-failed", `could not count ${destination}'s CPUs: ${run.stderr.trim() || run.stdout.trim() || `exit ${run.code}`}`);
  return n;
}

/** Writes the tuning into the engine's .engine/env.sh, replacing earlier tuning; setup.sh keeps AVG_ lines. */
export function tuneCommand(repo: string, tuning: EngineTuning): string {
  const env = `${shellPath(repo)}/.engine/env.sh`;
  const lines = [
    `export AVG_RENDER_CONCURRENCY=${tuning.concurrency}`,
    `export AVG_RENDER_BROWSERS=${tuning.browsers}`,
    `export AVG_ENGINE_TMPDIR=${tuning.tmpdir}`,
  ];
  return [
    `sed -i '/^export AVG_RENDER_CONCURRENCY=/d; /^export AVG_RENDER_BROWSERS=/d; /^export AVG_ENGINE_TMPDIR=/d' ${env}`,
    `printf '%s\\n' ${lines.map(shellQuote).join(" ")} >> ${env}`,
  ].join(" && ");
}

/** Sizes the engine's tabs on its real CPUs and writes them; returns what it wrote. */
export async function tuneEngine(exec: Exec, target: EngineTarget, fixed: { concurrency?: number; browsers?: number } = {}, signal?: AbortSignal): Promise<{ cpus: number; tuning: EngineTuning }> {
  const cpus = await realCpus(exec, target.destination, signal);
  const tuning = engineTuning(cpus, fixed);
  const run = await exec(target.destination, tuneCommand(target.repo, tuning), signal ? { signal } : {});
  if (run.code !== 0) throw new RenderWorkerError("engine-failed", `${target.name} could not write its tuning: ${run.stderr.trim().split("\n").pop() ?? `exit ${run.code}`}`);
  return { cpus, tuning };
}

/** The directories a boot from the image reads once: the dependencies and the engine's binaries and browser. */
export function warmUpDirectories(repo = DEFAULT_REPO): string[] {
  const r = repo.replace(/\/+$/, "");
  return [`${r}/node_modules`, `${r}/.engine`];
}

/** Checks an engine's `version` answer: no pin mismatch, the Remotion browser there. Throws what is wrong. */
export function checkEngineVersion(version: EngineVersion, name: string): void {
  const problems = [...version.mismatches, ...(version.browser ? [] : ["the Remotion browser is not installed"])];
  if (problems.length > 0) throw new RenderWorkerError("engine-failed", `${name}'s engine is not what engine.env pins: ${problems.join("; ")}`);
}

export interface RemotionRecipeOptions {
  /** The engine's clone on the machine; default ~/sergio. */
  repo?: string;
  /** The machine role's own tabs and browsers. */
  fixed?: { concurrency?: number; browsers?: number };
  /** This repository (for the commit pushed); default the one this package is in. */
  repoRoot?: string;
  git?: Git;
  sha?: string;
  sshProgram?: string;
  bootstrap?: typeof bootstrapEngine;
}

/** The engine's target on a builder or a machine just started: its own port and known-hosts file. */
export function rentedTarget(name: string, at: { destination: string; port?: number; lease?: Lease }, role: { repo?: string; cache?: string } = {}): EngineTarget {
  return {
    name, destination: at.destination, repo: role.repo ?? DEFAULT_REPO,
    ...(role.cache ? { cache: role.cache } : {}),
    ...(at.port ? { port: at.port } : {}),
    ...(at.lease ? { knownHostsFile: knownHostsFile(at.lease) } : {}),
  };
}

const contextExec = (context: RecipeContext): Exec => (_destination, command, input) => context.exec(command, input);

/** The Remotion engine's image recipe, for @av/machines' buildImage and ensureImage (root: this repository). */
export function remotionRecipe(options: RemotionRecipeOptions = {}): ImageRecipe {
  const repo = options.repo ?? DEFAULT_REPO;
  const bootstrap = options.bootstrap ?? bootstrapEngine;
  return {
    name: REMOTION_RECIPE,
    fingerprint: { files: [...REMOTION_RECIPE_FILES] },
    async install(context) {
      const target = rentedTarget(context.lease?.machine ?? context.destination, context, { repo });
      const exec = contextExec(context);
      await bootstrap({
        exec, target, role: "remotion", onLog: context.log, signal: context.signal,
        ...(options.repoRoot ? { repoRoot: options.repoRoot } : {}), ...(options.git ? { git: options.git } : {}),
        ...(options.sha ? { sha: options.sha } : {}), ...(options.sshProgram ? { sshProgram: options.sshProgram } : {}),
      });
      const { cpus, tuning } = await tuneEngine(exec, target, options.fixed, context.signal);
      context.log(`engine tuned on ${cpus} CPUs: ${tuning.concurrency} tabs, ${tuning.browsers} browsers, temporary files in ${tuning.tmpdir}`);
    },
    async verify(context) {
      const answer = await context.run(engineCommand({ name: context.destination, destination: context.destination, repo }, ["version"]));
      checkEngineVersion(lastJsonLine<EngineVersion>(answer), context.lease?.machine ?? context.destination);
    },
    warmUp: warmUpDirectories(repo),
    estimate: { ...REMOTION_IMAGE_ESTIMATE },
  };
}

export interface PrepareRentedEngineOptions {
  exec: Exec;
  target: EngineTarget;
  /** The image the machine started from (its lease's): none or "base" means nothing is installed yet. */
  image?: { source: "declared" | "recorded" | "base"; stale?: boolean };
  fixed?: { concurrency?: number; browsers?: number };
  repoRoot?: string;
  git?: Git;
  sha?: string;
  sshProgram?: string;
  bootstrap?: typeof bootstrapEngine;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
  now?: () => number;
}

export interface PreparedEngine {
  target: EngineTarget;
  /** Why the engine was installed (or updated) at start; absent when the image had it. */
  installed?: string;
  cpus: number;
  tuning: EngineTuning;
  seconds: number;
  /** The disk's warm-up, still running while the work starts; never fails. */
  warm: Promise<{ ok: boolean; seconds: number; skipped?: true }>;
}

/**
 * Readies a machine just started for Remotion: the disk warmed (in the
 * background), the engine installed when the image does not have it, the
 * tuning on its real CPUs. The render then syncs this commit as on any engine.
 */
export async function prepareRentedEngine(options: PrepareRentedEngineOptions): Promise<PreparedEngine> {
  const now = options.now ?? Date.now;
  const started = now();
  const { exec, target } = options;
  const log = options.onLog ?? (() => undefined);
  const prepared = options.image && options.image.source !== "base";
  let installed: string | undefined;
  let warm: PreparedEngine["warm"] = Promise.resolve({ ok: true, seconds: 0, skipped: true as const });
  if (!prepared) installed = "no prepared image: the engine installs at start";
  else if (options.image!.stale) installed = "its image was built from another setup.sh or engine.env: the engine is updated in place";
  else {
    // Started without awaiting: the disk is read while the engine answers, its tuning is written and the files travel.
    warm = warmDisk({ exec, destination: target.destination, ...(options.signal ? { signal: options.signal } : {}) }, { warmUp: warmUpDirectories(target.repo) }, { now })
      .catch(() => ({ ok: false, seconds: 0 }));
    const probe = await probeEngine(exec, target);
    if (!probe.ok) installed = `its engine did not answer (${probe.reason}): the engine installs at start`;
    else if (probe.version.mismatches.length > 0) installed = `its engine differs from engine.env (${probe.version.mismatches.join("; ")}): the engine is updated in place`;
  }
  if (installed) {
    log(`${target.name}: ${installed}`);
    const bootstrap = options.bootstrap ?? bootstrapEngine;
    await bootstrap({
      exec, target, role: "remotion", onLog: log, ...(options.signal ? { signal: options.signal } : {}),
      ...(options.repoRoot ? { repoRoot: options.repoRoot } : {}), ...(options.git ? { git: options.git } : {}),
      ...(options.sha ? { sha: options.sha } : {}), ...(options.sshProgram ? { sshProgram: options.sshProgram } : {}),
    });
  }
  const { cpus, tuning } = await tuneEngine(exec, target, options.fixed, options.signal);
  log(`${target.name}: ${cpus} CPUs, ${tuning.concurrency} tabs, ${tuning.browsers} browsers, temporary files in ${tuning.tmpdir}`);
  return { target, ...(installed ? { installed } : {}), cpus, tuning, seconds: (now() - started) / 1000, warm };
}
