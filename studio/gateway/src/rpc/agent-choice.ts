// ---------------------------------------------------------------------------
// Which binary of an agent the gateway starts
// ---------------------------------------------------------------------------
// Pi and Codex are each found where people install them, or on PATH, and
// each one found is asked its version (`<binary> --version`) before it is
// used: one older than the least version the gateway's client needs is
// passed over for the next, and with none left the gateway says which it
// found and what it needs. The asking holds nothing: it runs without holding
// the event loop, with the environment a session of that agent gets, for at
// most VERSION_TIMEOUT_MS. pi-choice.ts and codex-choice.ts name their
// candidates and their least version; the choice is made here.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { piSpawnEnv } from "./client.js";

/** A binary that can be started: the command, and the arguments before the agent's own. */
export interface AgentCommandLine {
  command: string;
  prefix: string[];
}

/** A binary found, with its version (null when it did not say one) and whether the gateway can drive it. */
export interface AgentFound extends AgentCommandLine {
  /** How a person names it: its path, or `pi on PATH`, … */
  name: string;
  version: string | null;
  usable: boolean;
}

/** A place a binary may be: `given` when the operator named it; `onPath` for the bare name on PATH. */
export interface AgentCandidate extends AgentCommandLine {
  name: string;
  given?: boolean;
  onPath?: boolean;
}

/** What was found, and the one the gateway uses (null when none can be). */
export interface AgentChoice {
  chosen: AgentFound | null;
  found: AgentFound[];
  /** Why none can be used, in sentences a person reads; null when one can. */
  unavailable: string | null;
}

/** Asks a binary its version: what `--version` prints, or null when it does not start or says none. */
export type AgentVersionProbe = (line: AgentCommandLine) => string | null | Promise<string | null>;

/** `x.y.z` as numbers, null for what is not one. */
function parts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `version` is `least` or later; a version that is not `x.y.z` is not. */
export function versionAtLeast(version: string, least: string): boolean {
  const a = parts(version);
  const b = parts(least);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return true;
}

/**
 * How long a binary has to say its version. `pi --version` answers in about
 * a second, `codex --version` in less (neither starts a session); one that
 * takes longer is not waited for.
 */
export const VERSION_TIMEOUT_MS = 5_000;

/**
 * Runs `<binary> --version` without holding the event loop, with `env` (the
 * environment a session gets: no operator key's location), for at most
 * `timeoutMs`; the first `x.y.z` it prints (`codex-cli 0.179.0` says
 * `0.179.0`).
 */
export function askVersion(
  { command, prefix }: AgentCommandLine,
  timeoutMs: number = VERSION_TIMEOUT_MS,
  env: NodeJS.ProcessEnv = piSpawnEnv(process.env),
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, [...prefix, "--version"], { encoding: "utf-8", timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true, env }, (error, stdout) => {
      if (error) return resolve(null);
      const line = /\d+\.\d+\.\d+\S*/.exec(stdout ?? "");
      resolve(line ? line[0] : null);
    }).stdin?.end();
  });
}

/**
 * The first of `candidates` that says a version of `least` or later. The one
 * the operator named is taken though it says no version (a wrapper may not
 * pass `--version` on), its version unknown; one it says is too old is
 * refused all the same. The bare name on PATH that does not start is not a
 * binary found. With none usable, `unavailable(found)` says why.
 */
export async function chooseAgent(
  candidates: AgentCandidate[],
  probe: AgentVersionProbe,
  least: string,
  unavailable: (found: AgentFound[]) => string,
): Promise<AgentChoice> {
  const found: AgentFound[] = [];
  for (const { given, onPath, ...candidate } of candidates) {
    const version = await probe(candidate);
    if (version === null && onPath) continue;
    const usable = version !== null ? versionAtLeast(version, least) : given === true;
    const agent: AgentFound = { ...candidate, version, usable };
    found.push(agent);
    if (usable) return { chosen: agent, found, unavailable: null };
  }
  return { chosen: null, found, unavailable: unavailable(found) };
}

/** `<what> found is a (1.0), b (no version said)`, or `No <what> was found`. */
export function foundWords(what: string, found: AgentFound[]): string {
  return found.length === 0
    ? `No ${what} was found`
    : `The ${what} found ${found.length === 1 ? "is" : "are"} ${found.map((agent) => `${agent.name} (${agent.version ?? "no version said"})`).join(", ")}`;
}
