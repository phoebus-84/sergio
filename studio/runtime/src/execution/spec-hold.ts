// ---------------------------------------------------------------------------
// What a spec a person sent back holds of its episode (ADR-0107)
// ---------------------------------------------------------------------------
// Whether it holds is one rule, the contracts' `personsRejection`, which the
// functions that build ask too (@studio/episode). Here is what is said of it:
// the stages and tools held, and what an approval that frees them is about.
// The status puts it on the unit and its `spec` stage, a claim or a run of a
// held stage is refused by it, and a tool answers with it
// (`@studio/runtime/spec-hold`).
//
// The unit's pipeline says which stages are held, and never whether.
// ---------------------------------------------------------------------------

import { hashArtifacts, reviewOfTake, type GateReview } from "@studio/contracts/src/gate-review.mjs";
import { deriveExecutionState } from "@studio/contracts/src/execution-state.mjs";
import type { JournalEvent } from "@studio/contracts/src/journal.mjs";
import { episodePath, EPISODE_SPEC_PATH } from "@studio/contracts/src/layout.mjs";
import { decidedAtMs, journalLines, sentBack, SPEC_SENT_BACK, SPEC_STAGE, type ApprovalLapsed } from "@studio/contracts/src/spec-hold.mjs";
import { deriveTakes } from "@studio/contracts/src/takes.mjs";
import { peopleOf, type Judge } from "@studio/contracts/src/people.mjs";
import { pipelineOf } from "../pipeline/declared.js";
import { createDefaultLoader } from "../pipeline/fs-loader.js";
import { resolvePipeline } from "../pipeline/resolver.js";
import type { ResolvedStage } from "../pipeline/types.js";
import type { EpisodeRef } from "./types.js";

export { SPEC_SENT_BACK, SPEC_STAGE };
/** The first stage built from the spec: it is held, and every stage that depends on it. */
const TIMELINE_STAGE = "timeline";
/** The agent's tools that build an episode from its spec, by name: what a client is told is refused. */
export const SPEC_HELD_TOOLS = Object.freeze(["pva_build_timeline", "pva_layout_sheet", "pva_compose_video", "pva_compose_videos", "pva_render_sections"] as const);

/** What is held, and what frees it: `SpecHold` of production-answers.schema.json. */
export interface SpecHold {
  code: typeof SPEC_SENT_BACK;
  /** `<channel>/<series>/<episode>`. */
  unit: string;
  stage: typeof SPEC_STAGE;
  /** Who sent it back: a person, always. */
  origin: "human";
  /** When. */
  at: string;
  /** What they said. */
  note?: string;
  /** What an approval made now is about, to send with it (#215). Absent when the spec cannot be read. */
  reviewOf?: string;
  /** The unit's stages held; none when its pipeline has none of them, or cannot be read. */
  stages: string[];
  tools: string[];
  /** Why an approval a person gave since does not count (#398). Absent when none was given. */
  lapsed?: ApprovalLapsed;
  /** What is held, why, and what frees it: a sentence to show. */
  message: string;
}

export interface SpecHoldInput {
  libraryRoot: string;
  ref: EpisodeRef;
  /** The operator's key, where the caller holds it: an approval that does not verify then frees nothing. */
  key?: string | null;
  /** Whose decisions count in its channel, when the caller has asked. */
  people?: Judge;
  /** The folder of the studio's own pipelines, when not on the default path. */
  builtinPipelines?: string;
  /** The stages of the unit's pipeline, when the caller has read them; null when they cannot be. */
  stages?: readonly ResolvedStage[] | null;
  /** The unit's journal, when the caller has read it. */
  events?: readonly unknown[];
}

const unitOf = ({ channel, series, episode }: EpisodeRef): string => `${channel}/${series}/${episode}`;

/** The stages of the pipeline the library declares for the unit, or null when they cannot be read. */
async function stagesOf({ libraryRoot, ref, builtinPipelines }: SpecHoldInput): Promise<readonly ResolvedStage[] | null> {
  try {
    const loader = createDefaultLoader(libraryRoot, builtinPipelines || undefined, ref);
    return (await resolvePipeline(loader, pipelineOf(libraryRoot, ref)))?.stages ?? null;
  } catch {
    return null;
  }
}

/** The timeline and every stage that depends on it, directly or not, in the pipeline's order. */
function builtFrom(stages: readonly ResolvedStage[]): string[] {
  const held = new Set<string>();
  // As many passes as stages: a pipeline may list a stage before what it depends on.
  for (let before = -1; before !== held.size;) {
    before = held.size;
    for (const { definition } of stages) {
      if (definition.id === TIMELINE_STAGE || (definition.dependsOn ?? []).some((id) => held.has(id))) held.add(definition.id);
    }
  }
  return stages.map(({ definition }) => definition.id).filter((id) => held.has(id));
}

/**
 * The attempt a decision is about, by its number: the take's; for an old
 * completion that names none, the last that succeeded; 0 when none of them has
 * one. The one rule of the status and the takes' listing, which say it, and of
 * `review()`, which compares what is sent back with it.
 */
export function attemptDecided(selected: { attemptNumber?: number } | null, attempts: readonly { outcome?: string; number?: number }[]): number {
  return selected?.attemptNumber ?? attempts.filter((a) => a.outcome === "success").at(-1)?.number ?? 0;
}

/** The spec as a person decides on it whatever the unit's pipeline has become: the files the rejection was made on, or its take's, and its attempts. */
export function specUnderReview(events: readonly unknown[], rejection: GateReview, { unit, people, now }: { unit: string; people: Judge; now: Date }) {
  // Its own lines alone: another pipeline's stages in the same journal are not to be replayed for it.
  const own = (events as JournalEvent[]).filter((event) => (event?.data as { stageId?: string } | undefined)?.stageId === SPEC_STAGE);
  const selected = deriveTakes(own, [SPEC_STAGE], { people, episode: unit }).get(SPEC_STAGE)!.selected;
  let attempts: { outcome?: string; number?: number }[] = [];
  try {
    attempts = deriveExecutionState(own, [SPEC_STAGE], now, { people, episode: unit }).get(SPEC_STAGE)!.attempts;
  } catch { /* a journal that does not replay numbers no attempt */ }
  // A record that names no file is of the spec all the same.
  const named = (Array.isArray(rejection.binding?.outputs) ? rejection.binding.outputs : []).flatMap((file) => (typeof file?.path === "string" ? [file.path] : []));
  return { paths: selected?.outputs ? selected.paths : named.length > 0 ? named : [EPISODE_SPEC_PATH], attempt: attemptDecided(selected, attempts), attempts };
}

/** What a spec a person sent back holds of the unit, or null when none stands. Reads only. */
export async function specHold(input: SpecHoldInput): Promise<SpecHold | null> {
  const { libraryRoot, ref } = input;
  const people = input.people ?? peopleOf(libraryRoot, ref.channel, { key: input.key ?? null });
  const dir = episodePath(libraryRoot, ref.channel, ref.series, ref.episode);
  const events = input.events ?? journalLines(dir);
  const unit = unitOf(ref);
  const found = sentBack(events, { unit, people });
  if (!found) return null;
  const { rejection, lapsed, message } = found;
  const stages = input.stages === undefined ? await stagesOf(input) : input.stages;
  let reviewOf: string | undefined;
  try {
    const { paths, attempt } = specUnderReview(events, rejection, { unit, people, now: new Date() });
    reviewOf = reviewOfTake(attempt, await hashArtifacts(dir, paths));
  } catch { /* the spec is gone or empty: there is nothing to approve until it is back */ }
  return {
    code: SPEC_SENT_BACK, unit, stage: SPEC_STAGE, origin: "human",
    at: decidedAtMs(rejection) === null ? new Date(0).toISOString() : rejection.at,
    ...(rejection.note ? { note: rejection.note } : {}), ...(reviewOf ? { reviewOf } : {}),
    stages: stages ? builtFrom(stages) : [], tools: [...SPEC_HELD_TOOLS], ...(lapsed ? { lapsed } : {}), message,
  };
}
