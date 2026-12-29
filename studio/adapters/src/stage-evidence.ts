// ---------------------------------------------------------------------------
// The studio's stage evidence (avg-qwc)
// ---------------------------------------------------------------------------
// A spec-driven series episode is made with the studio's tools, which write
// files: its stages are read from them (@studio/episode's
// seriesStageEvidence). The gateway and `vpr` compose this into their
// execution service; the runtime knows no episode format.
// ---------------------------------------------------------------------------

import { isSpecDriven, SERIES_STAGES, seriesStageAcceptance, seriesStageEvidence } from "@studio/episode";
import { EPISODE_SPEC_PATH } from "@studio/contracts/src/layout.mjs";
import type { StageEvidence } from "@studio/runtime";

export function createStudioStageEvidence(): StageEvidence {
  return {
    // Only for the series-production stages: another pipeline run on the same
    // episode, or a series that adds stages of its own, keeps the journal.
    appliesTo: ({ episodeDir, stageIds }) =>
      isSpecDriven(episodeDir) && stageIds.every((id) => (SERIES_STAGES as readonly string[]).includes(id)),
    stages: async ({ ref, episodeDir, operatorKey }) =>
      seriesStageEvidence(episodeDir, { episodeRef: ref, key: operatorKey }) ?? {},
    // The spec is decided on as any stage is (ADR-0099). The sheet has a
    // review of its own, which the render asks for (avg-3th.2).
    reviewed: (stageId) => (stageId === "spec" ? [EPISODE_SPEC_PATH] : null),
    acceptance: ({ stageId, episodeDir }) => seriesStageAcceptance(episodeDir, stageId),
  };
}
