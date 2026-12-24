// ---------------------------------------------------------------------------
// The tools that build an episode, and a spec a person sent back (ADR-0107)
// ---------------------------------------------------------------------------
// The functions that build refuse it themselves (@studio/episode), so a tool
// has nothing to ask but where it does something slow or paid before it
// builds. Here is that asking, and how a tool answers: with the same document
// as the status, whoever called it, the agent or a person.
//
// A tool holds no operator's key, in the agent's process or in the gateway's.
// ---------------------------------------------------------------------------

import { episodePath } from "@studio/contracts/src/layout.mjs";
import { isSpecSentBack, requireNotSentBack } from "@studio/contracts/src/spec-hold.mjs";
import { specHold, type SpecHold } from "@studio/runtime/spec-hold";
import { builtInPipelines } from "./model-pairings.js";

type Episode = { channel: string; series: string; episode: string };

/** What a spec sent back holds of the episode, or null: for the tool of several, which says it of each. */
export const heldBySpec = (libraryRoot: string, ref: Episode): Promise<SpecHold | null> => specHold({ libraryRoot, ref, builtinPipelines: builtInPipelines() });

/** Throws when a person sent the episode's spec back: before a machine is asked, or paid for. */
export const requireBuildable = (libraryRoot: string, ref: Episode): void =>
  requireNotSentBack(episodePath(libraryRoot, ref.channel, ref.series, ref.episode), ref);

/** The tool's answer when that is what stopped it, `details` being the contracts' SpecHold; null for any other error. */
export async function sentBackAnswer(libraryRoot: string, err: unknown): Promise<{ content: { type: "text"; text: string }[]; details: Record<string, unknown>; isError: true } | null> {
  if (!isSpecSentBack(err)) return null;
  const [channel, series, episode] = err.unit.split("/") as [string, string, string];
  const hold = await heldBySpec(libraryRoot, { channel, series, episode });
  return {
    content: [{ type: "text", text: `⛔ ${err.code}: ${err.message}` }],
    // Approved in the moment since: the refusal is said, and the next call goes.
    details: hold ? { ...hold } : { code: err.code },
    isError: true,
  };
}
