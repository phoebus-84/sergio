// ---------------------------------------------------------------------------
// Which Codex the gateway starts
// ---------------------------------------------------------------------------
// A Codex is found where people install it, or on PATH; AVG_CODEX_COMMAND
// names one instead. Each one found is asked `codex --version` (as a Pi is,
// agent-choice.ts) before it is used, and one older than LEAST_CODEX_VERSION
// is passed over. Codex is not a dependency of the repository: the operator
// installs it.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { askVersionOrSilence, chooseAgent, foundWords, type AgentCandidate, type AgentChoice, type AgentVersionProbe } from "./agent-choice.js";

/**
 * The least Codex the gateway drives: 0.179.0, the version whose
 * `codex app-server` protocol the gateway's client was written from and
 * checked against (its generated schema and its source at rust-v0.179.0).
 * It is the one verified, not a measured minimum: an older Codex may speak
 * the same methods, and is refused only because nobody looked (ADR-0076).
 */
export const LEAST_CODEX_VERSION = "0.179.0";

/**
 * Where a Codex may be, in the order they are tried: what the operator named
 * (alone, when named); else the usual install folders, and `codex` on PATH.
 */
export function codexCandidates(given?: string): AgentCandidate[] {
  if (given) return [{ command: given, prefix: [], name: given, given: true }];
  const folders = [
    join(homedir(), ".local", "bin", "codex"),
    join(homedir(), ".bun", "bin", "codex"),
    "/usr/local/bin/codex",
    "/opt/homebrew/bin/codex",
  ].filter((path) => existsSync(path)).map((path) => ({ command: path, prefix: [], name: path }));
  return [...folders, { command: "codex", prefix: [], name: "codex on PATH", onPath: true }];
}

/**
 * The first Codex of `candidates` that says a version the gateway can drive;
 * the one the operator named is taken though it says no version, and refused
 * when it says one too old.
 */
export function chooseCodex(candidates: AgentCandidate[], probe: AgentVersionProbe = askVersionOrSilence): Promise<AgentChoice> {
  return chooseAgent(candidates, probe, LEAST_CODEX_VERSION, (found) =>
    `${foundWords("Codex", found)}; the gateway needs Codex ${LEAST_CODEX_VERSION} or later, the version its client was written from. ` +
    `Install a newer Codex (npm install -g @openai/codex), name one with AVG_CODEX_COMMAND, or start the gateway with another AVG_AGENT_BACKEND (pi or claude).`);
}
