// ---------------------------------------------------------------------------
// How many runs of one tool a unit has at once (ADR-0085, ADR-0105)
// ---------------------------------------------------------------------------
// Two runs of a tool for one asset would make the same thing at once, and the
// second is refused. For different assets they stand beside each other, up to
// a number: what each puts aside is asked of the budget under its lock, so
// together they never pass it, and what each writes is its own files'. Of a
// tool whose asset is not known from its parameters (a cut's render), one at
// a time, as it was.
//
// A tool that holds its process runs in one of its own, of which two work at
// once in all (ADR-0093): that stays, and the next waits its turn as a run
// that is running.
// ---------------------------------------------------------------------------

import { sameAsset } from "@studio/agent/mcp/made-assets.mjs";
import type { ToolRun } from "../contracts/types.js";

/** The most runs of one tool a unit has at once. */
export const MAX_RUNS_OF_A_TOOL = 4;

/** Why a run of a tool cannot start beside those of it in progress on the unit; null when it can. */
export function refusedBeside(running: readonly ToolRun[], params: Record<string, unknown>): { why: "same"; run: ToolRun } | { why: "many"; runs: ToolRun[] } | null {
  const same = running.find((run) => sameAsset(run.tool, run.params, params) !== false);
  if (same) return { why: "same", run: same };
  return running.length >= MAX_RUNS_OF_A_TOOL ? { why: "many", runs: [...running] } : null;
}

/** The units a tool works on, from what holds it to its unit (operator-tools.ts `prepareParams`): a series' episode, a film's, or both. */
export function unitsOf(tool: { episodeOnly: boolean; parameters: Record<string, unknown> }): ("episode" | "film")[] {
  if (tool.episodeOnly) return ["episode"];
  return Object.hasOwn((tool.parameters.properties ?? {}) as object, "film") ? ["film"] : ["episode", "film"];
}
