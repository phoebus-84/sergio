// ---------------------------------------------------------------------------
// Which stages are stale, read off a status report
// ---------------------------------------------------------------------------
// `status()` decides what is stale; this only gathers it. Kept apart from the
// service because it is the same answer for every caller that wants the list
// rather than the pipeline: the studio's stale counts, the agent's
// `pva_check_staleness`, the CLI.
// ---------------------------------------------------------------------------

import type { StageStatusReport } from "./types.js";

export interface StalenessSummary {
  /** Completed stages that no longer describe what they depend on. */
  stale: string[];
  /** Stages that are not stale themselves and cannot run because a stage they depend on is. */
  affected: string[];
  staleCount: number;
  affectedCount: number;
  /** Why each stale stage is stale, as `status()` words it. */
  reasons: Record<string, string>;
  /** For each stale stage, the stages that depend on it directly: what running it again frees. */
  holds: Record<string, string[]>;
}

export function stalenessOf(stages: StageStatusReport[]): StalenessSummary {
  const stale = stages.filter((s) => s.state === "stale");
  const ids = new Set(stale.map((s) => s.stageId));
  const holds: Record<string, string[]> = {};
  const affected: string[] = [];
  for (const stage of stages) {
    if (ids.has(stage.stageId)) continue;
    const held = stage.dependsOn.filter((dep) => ids.has(dep));
    if (held.length === 0) continue;
    affected.push(stage.stageId);
    for (const dep of held) (holds[dep] ??= []).push(stage.stageId);
  }
  return {
    stale: stale.map((s) => s.stageId),
    affected,
    staleCount: stale.length,
    affectedCount: affected.length,
    reasons: Object.fromEntries(stale.map((s) => [s.stageId, s.stateReason ?? `"${s.stageId}" is stale`])),
    holds,
  };
}
