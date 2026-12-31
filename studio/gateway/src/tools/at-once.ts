// ---------------------------------------------------------------------------
// How many runs of one tool a unit has at once (ADR-0085, ADR-0105)
// ---------------------------------------------------------------------------
// One asset has one run at a time, whatever the tool: two would make the same
// thing at once, and each put it over the other's. For different assets runs
// stand beside each other, of one tool up to a number: what each puts aside is
// asked of the budget under its lock, so together they never pass it, and what
// each writes is its own files'. Of a tool whose asset is not known from its
// parameters (a cut's render), one at a time, as it was.
//
// A tool that holds its process runs in one of its own, of which two work at
// once in all (ADR-0093): that stays, and the next waits its turn as a run
// that is running.
// ---------------------------------------------------------------------------

import { sameAsset } from "@studio/agent/mcp/made-assets.mjs";
import type { ToolRun } from "../contracts/types.js";

/** The most runs of one tool a unit has at once. */
export const MAX_RUNS_OF_A_TOOL = 4;

/** Why a call cannot start beside the runs in progress on the unit; null when it can. */
export function refusedBeside(running: readonly ToolRun[], call: { tool: string; params: Record<string, unknown> }): { why: "same"; run: ToolRun } | { why: "many"; runs: ToolRun[] } | null {
  const same = running.find((run) => sameAsset(run, call) ?? run.tool === call.tool);
  if (same) return { why: "same", run: same };
  const ofTool = running.filter(({ tool }) => tool === call.tool);
  return ofTool.length >= MAX_RUNS_OF_A_TOOL ? { why: "many", runs: ofTool } : null;
}

/** The units a tool works on, from what holds it to its unit (operator-tools.ts `prepareParams`): a series' episode, a film's, or both. */
export function unitsOf(tool: { episodeOnly: boolean; filmOrEpisode?: boolean; parameters: Record<string, unknown> }): ("episode" | "film")[] {
  if (tool.episodeOnly) return ["episode"];
  const named = (tool.parameters.properties ?? {}) as object;
  return Object.hasOwn(named, "film") && !(tool.filmOrEpisode && Object.hasOwn(named, "episode")) ? ["film"] : ["episode", "film"];
}
