// The engine renders with the code this machine would: the same commit. The
// commit is pushed to the engine's clone over SSH (git's own transfer, so only
// what is new travels), checked out there, and `engine.sh sync` installs and
// builds what that commit changed. Uncommitted changes to the code that
// renders cannot travel this way, so they stop the render instead of being
// silently left out.

import { spawn } from "node:child_process";
import { RenderWorkerError } from "./protocol.js";
import { shellPath, shellQuote, type Exec } from "./ssh.js";
import { engineCommand, type EngineTarget } from "./hosts.js";

/** What decides the rendered pixels and how the engine runs: changes here must be committed first. */
export const RENDER_CODE = ["packages/remotion-composer", "packages/media-input", "packages/render-worker", "packages/machines", "package.json", "bun.lock"];

/** Where the pushed commit lands on the engine before it is checked out. */
export const INCOMING_REF = "refs/render-worker/incoming";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Git {
  (args: readonly string[], options?: { env?: Record<string, string> }): GitResult | Promise<GitResult>;
}

/**
 * git in `repoRoot`, as a child process the event loop does not wait on: a
 * push takes seconds, and the other engines and this machine's bundle go on.
 */
export function localGit(repoRoot: string): Git {
  return (args, options = {}) => new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: repoRoot, windowsHide: true, env: { ...process.env, ...options.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf-8").on("data", (d: string) => (stderr += d));
    child.on("error", (e) => reject(new RenderWorkerError("code-sync-failed", `git could not run: ${e.message}`)));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/**
 * The commit to run with; refuses when the code that shapes the job has
 * uncommitted changes: the render's (RENDER_CODE) by default, a Blender
 * job's (BLENDER_CODE) for one.
 */
export async function renderCommit(git: Git, code: readonly string[] = RENDER_CODE): Promise<string> {
  const head = await git(["rev-parse", "HEAD"]);
  if (head.code !== 0) throw new RenderWorkerError("code-sync-failed", `not a git checkout: ${head.stderr.trim()}`);
  const status = await git(["status", "--porcelain", "--untracked-files=all", "--", ...code]);
  if (status.code !== 0) throw new RenderWorkerError("code-sync-failed", `git status failed: ${status.stderr.trim()}`);
  const dirty = status.stdout.split("\n").map((l) => l.slice(3).trim()).filter(Boolean);
  if (dirty.length > 0) {
    throw new RenderWorkerError(
      "dirty-code",
      `the engine runs committed code only, and ${dirty.length} file(s) that shape ${code === RENDER_CODE ? "the render" : "the job"} are not committed: ${dirty.slice(0, 8).join(", ")}${dirty.length > 8 ? ", …" : ""}. Commit them (a local branch is enough), or run here.`,
    );
  }
  return head.stdout.trim();
}

/** The engine's clone as a git remote: ssh://[user@]address[:port]/<path>, "~/…" kept for the remote shell. */
export function gitRemote(target: EngineTarget): string {
  const repo = target.repo.startsWith("~/") ? `~/${target.repo.slice(2)}` : target.repo;
  return `ssh://${target.destination}${target.port ? `:${target.port}` : ""}${repo.startsWith("/") ? "" : "/"}${repo}`;
}

/** The ssh command git pushes with: batch mode, and a rented machine's own known-hosts file. */
export function gitSshCommand(target: EngineTarget, sshProgram = process.env.AVG_RENDER_SSH ?? "ssh"): string {
  const knownHosts = target.knownHostsFile
    ? ` -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${shellQuote(target.knownHostsFile.replace(/\\/g, "/"))}`
    : "";
  return `${sshProgram} -o BatchMode=yes -o ConnectTimeout=10${knownHosts}`;
}

/** Pushes `sha` to the engine's clone, under INCOMING_REF: git's own transfer, so only what is new travels. */
export async function pushCommit(options: { git: Git; target: EngineTarget; sha: string; sshProgram?: string }): Promise<void> {
  const { git, target, sha } = options;
  const push = await git(["push", "--quiet", gitRemote(target), `+${sha}:${INCOMING_REF}`], {
    env: { GIT_SSH_COMMAND: gitSshCommand(target, options.sshProgram) },
  });
  if (push.code !== 0) throw new RenderWorkerError("code-sync-failed", `git push to ${target.name} failed: ${push.stderr.trim()}`);
}

/**
 * Puts `sha` on the engine, checked out and built. `synced` is what the
 * engine reported it already has; when it matches nothing is sent.
 */
export async function syncCode(options: {
  git: Git;
  exec: Exec;
  target: EngineTarget;
  sha: string;
  synced: string | null;
  sshProgram?: string;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}): Promise<boolean> {
  const { git, exec, target, sha } = options;
  if (options.synced === sha) return false;
  options.onLog?.(`sending commit ${sha.slice(0, 10)} to ${target.name}`);
  await pushCommit({ git, target, sha, ...(options.sshProgram ? { sshProgram: options.sshProgram } : {}) });
  // The checkout runs before engine.sh, so a clone that predates the engine code still gets it.
  const command = [
    `cd ${shellPath(target.repo)}`,
    `git checkout --quiet --force -B engine ${shellQuote(sha)}`,
    engineCommand(target, ["sync", sha]),
  ].join(" && ");
  const run = await exec(target.destination, command, {
    ...(options.onLog ? { onStderrLine: options.onLog } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (run.code !== 0) throw new RenderWorkerError("code-sync-failed", `${target.name} could not check out and build ${sha.slice(0, 10)}: ${run.stderr.split("\n").slice(-5).join(" | ")}`);
  return true;
}
