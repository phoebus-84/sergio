// What an episode's archive media owe before it is rendered.
//
// A file brought in from an archive carries a record of its provider, licence
// and credit, and the provider's answer kept as evidence (archive-media.ts).
// `checkProvenance` says when that no longer holds — the file is not the one
// fetched, the evidence is gone or changed, ATTRIBUTIONS.md is behind — and
// only pva_check_provenance asked: a render went ahead on a picture swapped
// under its licence record.
//
// The render asks now. What it does with the answer is the operator's mode
// (agent-mode.mjs): guarded refuses the render, free renders and says so in
// the render's warnings and its report.

import { parse as parseYaml } from "yaml";
import { agentModeOfEpisode, type AgentMode } from "@studio/contracts/src/agent-mode.mjs";
import { checkProvenance } from "./archive-media.js";

export interface ProvenanceProblem { path: string; message: string }

/** An episode's archive media no longer match their records, and the mode holds the render for it. */
export class ProvenanceError extends Error {
  constructor(readonly problems: ProvenanceProblem[]) {
    const shown = problems.slice(0, 5).map((p) => `${p.path}: ${p.message}`).join("; ");
    super(
      `${problems.length} problem${problems.length === 1 ? "" : "s"} with the episode's archive media, so it is not rendered: ${shown}` +
      `${problems.length > 5 ? ` (and ${problems.length - 5} more)` : ""}. pva_check_provenance lists them; fetch the file again or put it back. ` +
      "(settings.yaml `agent: {mode: free}` renders and reports instead.)",
    );
    this.name = "ProvenanceError";
  }
}

/**
 * Hold a render to its archive media's records: throws ProvenanceError in
 * guarded mode, returns one warning per problem in free mode, and nothing
 * when every record holds.
 */
export function provenanceBeforeRender(
  episodeDir: string, mode: AgentMode = agentModeOfEpisode(episodeDir, parseYaml).mode,
): string[] {
  const checked = checkProvenance(episodeDir);
  if (checked.ok) return [];
  if (mode !== "free") throw new ProvenanceError(checked.problems);
  return checked.problems.map((p) => `archive media: ${p.path}: ${p.message}`);
}
