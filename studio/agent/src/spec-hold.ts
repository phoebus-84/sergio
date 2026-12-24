// ---------------------------------------------------------------------------
// The tools that build from an episode's spec, and one sent back (ADR-0107)
// ---------------------------------------------------------------------------
// Whether the building is held is the runtime's one function's to say
// (@studio/runtime/spec-hold), which the status and the stages ask too. Here
// is how a tool asks it, when its work starts and never after, and how it
// answers: the same whoever called it, the agent or a person.
// ---------------------------------------------------------------------------

import { requireSpecNotSentBack, specHold, SpecSentBackError, type SpecHold } from "@studio/runtime/spec-hold";
import { builtInPipelines } from "./model-pairings.js";

type Episode = { channel: string; series: string; episode: string };

/** What a spec sent back holds of the episode, or null: for the tool of several, which says it of each. */
export const heldBySpec = (libraryRoot: string, ref: Episode): Promise<SpecHold | null> => specHold({ libraryRoot, ref, builtinPipelines: builtInPipelines() });

/** Throws when a person sent the episode's spec back and nobody decided on it since. */
export const requireBuildable = (libraryRoot: string, ref: Episode): Promise<void> =>
  requireSpecNotSentBack({ libraryRoot, ref, builtinPipelines: builtInPipelines() });

/** The tool's answer when that is what stopped it, `details` being the contracts' SpecHold; null for any other error. */
export function sentBackAnswer(err: unknown): { content: { type: "text"; text: string }[]; details: Record<string, unknown>; isError: true } | null {
  if (!(err instanceof SpecSentBackError)) return null;
  return {
    content: [{ type: "text", text: `⛔ ${err.code}: ${err.hold.message}` }],
    details: { ...err.hold },
    isError: true,
  };
}
