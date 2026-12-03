// An engine on a machine that has nothing yet: a rented machine started a
// minute ago (ADR-0060). The clone is made, this commit pushed and checked
// out, setup.sh run for the role (the pinned Node, FFmpeg and Bun, and for
// Blender the official build engine.env pins, its sha256 checked), and
// `engine.sh sync` installs the dependencies. After it, the engine answers as
// any other and a job finds it at this commit, so nothing is synced again.
//
// The same steps on an engine that has them are quick: setup.sh skips what is
// installed and sync what the commit did not change.

import { BLENDER_CODE } from "./blender-job.js";
import { localGit, pushCommit, renderCommit, RENDER_CODE, type Git } from "./code-sync.js";
import { engineCommand, type EngineTarget } from "./hosts.js";
import { RenderWorkerError } from "./protocol.js";
import { DEFAULT_REPO_ROOT } from "./remote.js";
import { shellPath, shellQuote, type Exec } from "./ssh.js";

/** The roles setup.sh can install an engine for. */
export type EngineRole = "remotion" | "blender";

/** Where a Blender engine's own Blender is, under its clone. */
export const ENGINE_BLENDER = ".engine/blender/blender";

/** The Blender a Blender engine installed, in its clone `repo` ("~/…" allowed). */
export function engineBlenderBin(repo: string): string {
  return `${repo.replace(/\/+$/, "")}/${ENGINE_BLENDER}`;
}

export interface BootstrapOptions {
  exec: Exec;
  target: EngineTarget;
  role: EngineRole;
  git?: Git;
  repoRoot?: string;
  /** The commit; default this checkout's HEAD, refused when the role's code is not committed. */
  sha?: string;
  sshProgram?: string;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}

export interface Bootstrapped {
  sha: string;
  seconds: number;
  /** For a Blender engine: the Blender it installed. */
  bin?: string;
}

/** The command that makes the clone (and installs git when the machine lacks it). */
export function cloneCommand(repo: string): string {
  const sudo = `$([ "$(id -u)" = 0 ] || echo sudo -n)`;
  return [
    `if ! command -v git >/dev/null 2>&1; then ${sudo} env DEBIAN_FRONTEND=noninteractive apt-get update -qq && ${sudo} env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git >&2; fi`,
    `mkdir -p ${shellPath(repo)}`,
    `cd ${shellPath(repo)}`,
    `(git rev-parse --git-dir >/dev/null 2>&1 || git init -q)`,
  ].join(" && ");
}

/** The command that checks out `sha`, installs the role and syncs the dependencies; its progress on stderr. */
export function installCommand(target: EngineTarget, sha: string, role: EngineRole): string {
  return [
    `cd ${shellPath(target.repo)}`,
    `git checkout --quiet --force -B engine ${shellQuote(sha)}`,
    `SETUP_ROLE=${role} bash packages/render-worker/setup.sh 1>&2`,
    engineCommand(target, ["sync", sha]),
  ].join(" && ");
}

/** Makes `target` an engine for `role` at this commit, from nothing. */
export async function bootstrapEngine(options: BootstrapOptions): Promise<Bootstrapped> {
  const started = Date.now();
  const { exec, target, role } = options;
  const log = options.onLog ?? (() => undefined);
  const withSignal = options.signal ? { signal: options.signal } : {};
  const git = options.git ?? localGit(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const sha = options.sha ?? await renderCommit(git, role === "blender" ? BLENDER_CODE : RENDER_CODE);

  log(`making the clone on ${target.name}`);
  const clone = await exec(target.destination, cloneCommand(target.repo), { onStderrLine: log, ...withSignal });
  if (clone.code !== 0) throw new RenderWorkerError("code-sync-failed", `${target.name} could not make its clone: ${clone.stderr.split("\n").slice(-3).join(" | ")}`);

  log(`sending commit ${sha.slice(0, 10)} to ${target.name}`);
  await pushCommit({ git, target, sha, ...(options.sshProgram ? { sshProgram: options.sshProgram } : {}) });

  log(`installing the ${role} engine on ${target.name}`);
  const install = await exec(target.destination, installCommand(target, sha, role), { onStderrLine: log, ...withSignal });
  if (install.code !== 0) throw new RenderWorkerError("code-sync-failed", `${target.name} could not install the ${role} engine: ${install.stderr.split("\n").slice(-5).join(" | ")}`);

  return { sha, seconds: (Date.now() - started) / 1000, ...(role === "blender" ? { bin: engineBlenderBin(target.repo) } : {}) };
}
