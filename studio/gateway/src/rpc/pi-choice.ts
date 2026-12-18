// ---------------------------------------------------------------------------
// Which Pi the gateway starts
// ---------------------------------------------------------------------------
// A Pi is found where people install it, or with the repository, or on PATH.
// Each one found is asked its version (`pi --version`) before it is used: a
// Pi older than the least version that speaks what the gateway's client needs
// is passed over for the next, and with none left the gateway says which it
// found and what it needs, rather than start one that cannot end a turn.
// ---------------------------------------------------------------------------

import { spawnSync } from "node:child_process";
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

/** What was found, and the one the gateway uses (null when none can be). */
export interface PiChoice {
  chosen: PiFound | null;
  found: PiFound[];
  /** Why no Pi can be used, in sentences a person reads; null when one can. */
  unavailable: string | null;
}

/** Asks a Pi its version: what `pi --version` prints, or null when it does not start or says none. */
export type PiVersionProbe = (line: PiCommandLine) => string | null;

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

/** Runs `pi --version` (it starts no session, reads no stdin), for at most 15 s. */
export const askVersion: PiVersionProbe = ({ command, prefix }) => {
  const result = spawnSync(command, [...prefix, "--version"], { encoding: "utf-8", timeout: 15_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  if (result.error || result.status !== 0) return null;
  const line = /\d+\.\d+\.\d+\S*/.exec(result.stdout ?? "");
  return line ? line[0] : null;
};

/**
 * Where a Pi may be, in the order they are tried: what the operator named
 * (alone, when named); else the usual install folders, the Pi installed with
 * the repository (run by this Node, since its launcher asks PATH for `node`),
 * and `pi` on PATH.
 */
export function piCandidates(given?: string): Array<PiCommandLine & { name: string }> {
  if (given) return [{ command: given, prefix: [], name: given }];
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

/** The first Pi of `candidates` that says a version the gateway can drive. */
export function choosePi(candidates: Array<PiCommandLine & { name: string }>, probe: PiVersionProbe = askVersion): PiChoice {
  const found: PiFound[] = [];
  for (const candidate of candidates) {
    const version = probe(candidate);
    // `pi on PATH` that does not start is not a Pi found.
    if (version === null && candidate.name === "pi on PATH") continue;
    const usable = version !== null && atLeast(version);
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
