// ---------------------------------------------------------------------------
// A reference picture as guidance (ADR-0095)
// ---------------------------------------------------------------------------
// A picture given to a model for a style or a subject may be named by its id:
// the level's own, or one of the levels above it, the nearest first, as the
// reads find it. An id is the only thing that reaches above a unit: a path
// stays inside it. No copy is made below.
// ---------------------------------------------------------------------------

import { referenceById, type Level, type ReferenceUse } from "@studio/contracts/src/research.mjs";
import { readCheckedFile } from "./trust-guards.js";
import type { Workspace } from "./workspace-target.js";

/**
 * THE OWNER'S RULE, "for now": a reference-only picture may be given to a
 * model as guidance alone, for a style or a subject (the use `reference` of a
 * role), and never as the content of what it makes. What is made so says in
 * its record which reference guided it. "refused" here takes the decision
 * back, and is the whole of that change.
 */
export const REFERENCE_AS_GUIDANCE: "refused" | "allowed" = "allowed";

/** Said of a reference-only picture that may not guide. */
export const GUIDANCE_REFUSED = "Whether one may guide a model's style or subject is the owner's rule: it is refused, or its record cannot be read. Say in the prompt what you take from it";

/** What a record of what was made says of a reference that guided it. */
export interface GuidedBy { id: string; use: ReferenceUse; at: Level; byId?: true }

/** A reference picture by its id, for a tool to give a model as guidance: its bytes, read inside the level that has it. Throws, naming the id, when it may not or cannot be. */
export async function referenceGuide(root: string, workspace: Workspace, id: string, guidance = REFERENCE_AS_GUIDANCE): Promise<{ file: string; path: string; bytes: Buffer; reference: GuidedBy }> {
  // A channel's source sees what its channel has.
  const ref = workspace.kind === "episode" ? { channel: workspace.channel, series: workspace.series, episode: workspace.episode } : { channel: workspace.channel };
  const { at, dir, file, reference } = referenceById(root, ref, id);
  if (reference.use === "reference-only" && guidance === "refused") throw new Error(`the reference ${id} is reference-only. ${GUIDANCE_REFUSED}`);
  return { file, path: reference.file.path, bytes: await readCheckedFile(dir, file), reference: { id, use: reference.use, at, byId: true } };
}
