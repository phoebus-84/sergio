// ---------------------------------------------------------------------------
// Which Pi the gateway starts
// ---------------------------------------------------------------------------
// A Pi is found where people install it, or with the repository, or on PATH.
// Each one found is asked its version (`pi --version`) before it is used: a
// Pi older than the least version that speaks what the gateway's client needs
// is passed over for the next, and with none left the gateway says which it
// found and what it needs, rather than start one that cannot end a turn.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { piSpawnEnv } from "./client.js";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { installedPi } from "./installed-pi.js";

/**
 * The least Pi the gateway drives: 0.80.4 is the first to send
 * `agent_settled` over its RPC (Pi's CHANGELOG, 0.80.4), the event by which
 * the gateway knows a turn has ended. An older Pi would leave a unit's
 * session working for ever.
 */
export const LEAST_PI_VERSION = "0.80.4";

/** A Pi that can be started: the command, and the arguments before Pi's own. */
export interface PiCommandLine {
  command: string;
  prefix: string[];
}

/** A Pi found, with its version (null when it did not say one) and whether the gateway can drive it. */
export interface PiFound extends PiCommandLine {
  /** How a person names it: its path, or `the Pi installed with the repository (<cli>)`. */
  name: string;
  version: string | null;
  usable: boolean;
}

/** A place a Pi may be; `given` when the operator named it (AVG_PI_COMMAND). */
export interface PiCandidate extends PiCommandLine {
  name: string;
  given?: boolean;
}

/** What was found, and the one the gateway uses (null when none can be). */
export interface PiChoice {
  chosen: PiFound | null;
  found: PiFound[];
  /** Why no Pi can be used, in sentences a person reads; null when one can. */
  unavailable: string | null;
}

/** Asks a Pi its version: what `pi --version` prints, or null when it does not start or says none. */
export type PiVersionProbe = (line: PiCommandLine) => string | null | Promise<string | null>;

/** `x.y.z` as numbers, null for what is not one. */
function parts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `version` is `least` or later; a version that is not `x.y.z` is not. */
export function atLeast(version: string, least: string = LEAST_PI_VERSION): boolean {
  const a = parts(version);
  const b = parts(least);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return true;
}

/**
 * How long a Pi has to say its version. `pi --version` answers in about a
 * second (it starts no session); one that takes longer is not waited for.
 */
export const VERSION_TIMEOUT_MS = 5_000;

/**
 * Runs `pi --version` without holding the event loop, with the environment a
 * session gets (piSpawnEnv: no operator key's location), for at most
 * `timeoutMs`.
 */
export function askVersion({ command, prefix }: PiCommandLine, timeoutMs: number = VERSION_TIMEOUT_MS): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, [...prefix, "--version"], { encoding: "utf-8", timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true, env: piSpawnEnv(process.env) }, (error, stdout) => {
      if (error) return resolve(null);
      const line = /\d+\.\d+\.\d+\S*/.exec(stdout ?? "");
      resolve(line ? line[0] : null);
    }).stdin?.end();
  });
}

/**
 * Where a Pi may be, in the order they are tried: what the operator named
 * (alone, when named); else the usual install folders, the Pi installed with
 * the repository (run by this Node, since its launcher asks PATH for `node`),
 * and `pi` on PATH.
 */
export function piCandidates(given?: string): PiCandidate[] {
  if (given) return [{ command: given, prefix: [], name: given, given: true }];
  const folders = [
    join(homedir(), ".bun", "bin", "pi"),
    join(homedir(), ".local", "bin", "pi"),
    "/usr/local/bin/pi",
    "/opt/homebrew/bin/pi",
  ].filter((path) => existsSync(path)).map((path) => ({ command: path, prefix: [], name: path }));
  const installed = installedPi();
  const repository = installed ? [{ command: process.execPath, prefix: [installed.cli], name: `the Pi installed with the repository (${installed.cli})` }] : [];
  return [...folders, ...repository, { command: "pi", prefix: [], name: "pi on PATH" }];
}

/**
 * The first Pi of `candidates` that says a version the gateway can drive.
 * The Pi the operator named is taken though it says no version (a wrapper
 * may not pass `--version` on), its version unknown; one it says is too old
 * is refused all the same.
 */
export async function choosePi(candidates: PiCandidate[], probe: PiVersionProbe = askVersion): Promise<PiChoice> {
  const found: PiFound[] = [];
  for (const { given, ...candidate } of candidates) {
    const version = await probe(candidate);
    // `pi on PATH` that does not start is not a Pi found.
    if (version === null && candidate.name === "pi on PATH") continue;
    const usable = version !== null ? atLeast(version) : given === true;
    const pi: PiFound = { ...candidate, version, usable };
    found.push(pi);
    if (usable) return { chosen: pi, found, unavailable: null };
  }
  const seen = found.length === 0
    ? "No Pi was found"
    : `The Pi found ${found.length === 1 ? "is" : "are"} ${found.map((pi) => `${pi.name} (${pi.version ?? "no version said"})`).join(", ")}`;
  return {
    chosen: null,
    found,
    unavailable: `${seen}; the gateway needs Pi ${LEAST_PI_VERSION} or later, the first that says when a turn has ended. ` +
      `Install a newer Pi, name one with AVG_PI_COMMAND, or start the gateway with AVG_AGENT_BACKEND=claude.`,
  };
}
