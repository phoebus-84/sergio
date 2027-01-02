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
// candidates and their least version; the choice is made here, and kept by
// AgentChooser: for good when it found a binary the gateway can drive, and
// for a short while only when it did not (RECHOOSE_MS), so that a binary
// slow to answer on a loaded machine, or installed while the gateway runs,
// is taken without a restart.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { hearPipes } from "../lib/pipes.js";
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
  /** When it said no version because it did not answer in time: the time it had. */
  silentForMs?: number;
  /** Why it is not asked its version: the engine cannot start it. */
  problem?: string;
  usable: boolean;
}

/** A binary that did not say its version within the time it had (rather than saying none). */
export interface VersionNotSaid {
  notSaidWithinMs: number;
}

/** A place a binary may be: `given` when the operator named it; `onPath` for the bare name on PATH. */
export interface AgentCandidate extends AgentCommandLine {
  name: string;
  given?: boolean;
  onPath?: boolean;
  /** Why the engine cannot start it: it is said among those found, and not asked. */
  problem?: string;
}

/** What was found, and the one the gateway uses (null when none can be). */
export interface AgentChoice {
  chosen: AgentFound | null;
  found: AgentFound[];
  /** Why none can be used, in sentences a person reads; null when one can. */
  unavailable: string | null;
}

/** Asks a binary its version: what `--version` prints, null when it does not start or says none, or that it did not answer in time. */
export type AgentVersionProbe = (line: AgentCommandLine) => VersionAnswer | Promise<VersionAnswer>;

/** A command that is not there, or that this person cannot run. */
export interface NotRunnable {
  notRunnable: true;
}

export type VersionAnswer = string | null | VersionNotSaid | NotRunnable;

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
export async function askVersion(
  line: AgentCommandLine,
  timeoutMs: number = VERSION_TIMEOUT_MS,
  env: NodeJS.ProcessEnv = piSpawnEnv(process.env),
): Promise<string | null> {
  const said = await askVersionOrSilence(line, timeoutMs, env);
  return typeof said === "string" ? said : null;
}

/** As askVersion, but saying a binary killed at its time-out as one that did not answer in time. */
export function askVersionOrSilence(
  { command, prefix }: AgentCommandLine,
  timeoutMs: number = VERSION_TIMEOUT_MS,
  env: NodeJS.ProcessEnv = piSpawnEnv(process.env),
): Promise<VersionAnswer> {
  return new Promise((resolve) => {
    const asked = execFile(command, [...prefix, "--version"], { encoding: "utf-8", timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true, env }, (error, stdout) => {
      // execFile kills it at the time-out: `killed`, by the signal it was given.
      if (error) return resolve(error.killed && error.signal === "SIGKILL" ? { notSaidWithinMs: timeoutMs } : ["ENOENT", "EACCES"].includes(String(error.code)) ? { notRunnable: true } : null);
      const line = /\d+\.\d+\.\d+\S*/.exec(stdout ?? "");
      resolve(line ? line[0] : null);
    });
    hearPipes(asked).stdin?.end();
  });
}

/**
 * The first of `candidates` that says a version of `least` or later. The one
 * the operator named is taken though it says no version (a wrapper may not
 * pass `--version` on), its version unknown, but not when it is not there to
 * run; one it says is too old is refused all the same. The bare name on PATH that does not start is not a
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
    if (candidate.problem !== undefined) {
      found.push({ ...candidate, version: null, usable: false });
      continue;
    }
    const said = await probe(candidate);
    const version = typeof said === "string" ? said : null;
    const notRunnable = said !== null && typeof said === "object" && "notRunnable" in said;
    if ((said === null || notRunnable) && onPath) continue;
    const usable = version !== null ? versionAtLeast(version, least) : given === true && !notRunnable;
    const agent: AgentFound = { ...candidate, version, ...(said !== null && typeof said === "object" && "notSaidWithinMs" in said ? { silentForMs: said.notSaidWithinMs } : {}), ...(notRunnable ? { problem: "not there, or not to be run" } : {}), usable };
    found.push(agent);
    if (usable) return { chosen: agent, found, unavailable: null };
  }
  return { chosen: null, found, unavailable: unavailable(found) };
}

/** `<what> found is a (1.0), b (no version said)`, or `No <what> was found`. */
export function foundWords(what: string, found: AgentFound[]): string {
  return found.length === 0
    ? `No ${what} was found`
    : `The ${what} found ${found.length === 1 ? "is" : "are"} ${found.map((agent) => `${agent.name} (${versionWords(agent)})`).join(", ")}`;
}

function versionWords(agent: AgentFound): string {
  if (agent.problem !== undefined) return agent.problem;
  if (agent.version !== null) return agent.version;
  if (agent.silentForMs !== undefined) return `did not say its version within ${agent.silentForMs / 1000} s`;
  return "no version said";
}

/**
 * How long a choice that found no binary the gateway can drive is kept
 * before it is made again, when it is next asked for: long enough not to ask
 * every binary its version at each read of the page, short enough that a
 * person who installs one does not wait.
 */
export const RECHOOSE_MS = 10_000;

/**
 * A manager's choice of binary. Made when first asked for; kept for good
 * once it found one the gateway can drive; when it found none, made again
 * when next asked for, once `againMs` have passed since it settled. While
 * it is made again, `last` is still the choice before (so health and the
 * page keep saying it), and `choose()` waits for the new one.
 */
export class AgentChooser {
  private settled: AgentChoice | null = null;
  private settledAt = 0;
  private making: Promise<AgentChoice> | null = null;

  constructor(
    private readonly make: () => Promise<AgentChoice>,
    private readonly againMs: number = RECHOOSE_MS,
    private readonly onChosen: (choice: AgentChoice) => void = () => {},
  ) {}

  /** The last choice that settled (null before the first), beginning a new one when it is due. */
  get last(): AgentChoice | null {
    this.due();
    return this.settled;
  }

  /** The last choice that settled, beginning none: what GET /health reads, which starts no process (#308). */
  get held(): AgentChoice | null {
    return this.settled;
  }

  /** When `held` was settled; null before the first. */
  get heldAt(): string | null {
    return this.settled ? new Date(this.settledAt).toISOString() : null;
  }

  /** The choice: the one being made, when one is, else the one kept. */
  choose(): Promise<AgentChoice> {
    this.due();
    return this.making ?? Promise.resolve(this.settled!);
  }

  private due(): void {
    if (this.making) return;
    if (this.settled && (this.settled.chosen || Date.now() - this.settledAt < this.againMs)) return;
    this.making = this.make().then(
      (choice) => {
        this.settled = choice;
        this.settledAt = Date.now();
        this.making = null;
        this.onChosen(choice);
        return choice;
      },
      (error: unknown) => {
        this.making = null;
        throw error;
      },
    );
    // Who only reads the last choice waits for none: whoever does is told.
    this.making.catch(() => undefined);
  }
}
