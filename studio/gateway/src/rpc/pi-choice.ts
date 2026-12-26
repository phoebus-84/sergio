// ---------------------------------------------------------------------------
// Which Pi the gateway starts
// ---------------------------------------------------------------------------
// A Pi is found where people install it, or with the repository, or on PATH.
// Each one found is asked its version (`pi --version`) before it is used: a
// Pi older than the least version that speaks what the gateway's client needs
// is passed over for the next, and with none left the gateway says which it
// found and what it needs, rather than start one that cannot end a turn. The
// choice itself is agent-choice.ts's, shared with Codex.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ownRuntime } from "@av/start-environment/runtime";
import { installedPi } from "./installed-pi.js";
import {
  askVersion,
  askVersionOrSilence,
  chooseAgent,
  foundWords,
  versionAtLeast,
  VERSION_TIMEOUT_MS,
  type AgentCandidate,
  type AgentChoice,
  type AgentCommandLine,
  type AgentFound,
  type AgentVersionProbe,
} from "./agent-choice.js";

export { askVersion, VERSION_TIMEOUT_MS };

/**
 * The least Pi the gateway drives: 0.80.4 is the first to send
 * `agent_settled` over its RPC (Pi's CHANGELOG, 0.80.4), the event by which
 * the gateway knows a turn has ended. An older Pi would leave a unit's
 * session working for ever.
 */
export const LEAST_PI_VERSION = "0.80.4";

/** A Pi that can be started: the command, and the arguments before Pi's own. */
export type PiCommandLine = AgentCommandLine;

/** A Pi found, with its version (null when it did not say one) and whether the gateway can drive it. */
export type PiFound = AgentFound;

/** A place a Pi may be; `given` when the operator named it (AVG_PI_COMMAND). */
export type PiCandidate = AgentCandidate;

/** What was found, and the one the gateway uses (null when none can be). */
export type PiChoice = AgentChoice;

/** Asks a Pi its version: what `pi --version` prints, or null when it does not start or says none. */
export type PiVersionProbe = AgentVersionProbe;

/** Whether `version` is `least` or later; a version that is not `x.y.z` is not. */
export function atLeast(version: string, least: string = LEAST_PI_VERSION): boolean {
  return versionAtLeast(version, least);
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
  const repository = installed ? [{ ...startedByUs(installed.cli), name: `the Pi installed with the repository (${installed.cli})` }] : [];
  return [...folders, ...repository, { command: "pi", prefix: [], name: "pi on PATH", onPath: true }];
}

/** The command that runs `cli` with this runtime, or why the engine cannot: another Pi may still be used, and a person is told of this one. */
function startedByUs(cli: string): { command: string; prefix: string[]; problem?: string } {
  try {
    const { command, args } = ownRuntime([cli]);
    return { command, prefix: args };
  } catch (error) {
    return { command: cli, prefix: [], problem: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The first Pi of `candidates` that says a version the gateway can drive.
 * The Pi the operator named is taken though it says no version (a wrapper
 * may not pass `--version` on), its version unknown; one it says is too old
 * is refused all the same.
 */
export async function choosePi(candidates: PiCandidate[], probe: PiVersionProbe = askVersionOrSilence): Promise<PiChoice> {
  return chooseAgent(
    candidates.map((candidate) => ({ ...candidate, onPath: candidate.onPath ?? candidate.name === "pi on PATH" })),
    probe,
    LEAST_PI_VERSION,
    (found) => `${foundWords("Pi", found)}; the gateway needs Pi ${LEAST_PI_VERSION} or later, the first that says when a turn has ended. ` +
      `Install a newer Pi, name one with AVG_PI_COMMAND, or start the gateway with AVG_AGENT_BACKEND=claude.`,
  );
}
