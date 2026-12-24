// ---------------------------------------------------------------------------
// A spec sent back holds the building of its episode (ADR-0107)
// ---------------------------------------------------------------------------
// One function says whether a unit's building is held, and what says it. The
// status puts its answer on the `spec` stage, a claim or a run of a stage is
// refused by it, and the agent's tools ask it before they build, whoever
// called them (`@studio/runtime/spec-hold`): there is no second reading.
//
// What holds is the last decision on the spec, when it is that it goes back.
// An edit of the spec, or a request for its review, is no decision: until a
// person decides again, nothing is built from a text they refused, nor from
// one they have not read. Asked when work starts, and never while it runs.
// ---------------------------------------------------------------------------

import { readFile } from "node:fs/promises";
import path from "node:path";
import { standingDecision } from "@studio/contracts/src/gate-review.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { pipelineOf } from "../pipeline/declared.js";
import { createDefaultLoader } from "../pipeline/fs-loader.js";
import { resolvePipeline } from "../pipeline/resolver.js";
import type { ResolvedStage } from "../pipeline/types.js";
import { REVIEW_SATISFIED_BY } from "./journal-review-gate.js";
import type { EpisodeRef } from "./types.js";

/** The code of every refusal by a spec sent back: a stage's `reasonCode` and a tool's `details.code`. */
export const SPEC_SENT_BACK = "spec-sent-back";
/** The stage whose decision holds. */
export const SPEC_STAGE = "spec";
/** The first stage built from the spec: it is held, and every stage that depends on it. */
const TIMELINE_STAGE = "timeline";
/**
 * The agent's tools that build an episode from its spec. Each asks
 * `requireSpecNotSentBack` when its work starts; a new one is added here
 * (studio/agent's tests hold the two together).
 */
export const SPEC_HELD_TOOLS = Object.freeze(["pva_build_timeline", "pva_layout_sheet", "pva_compose_video", "pva_compose_videos"] as const);

/** What is held, and what frees it: `SpecHold` of production-answers.schema.json. */
export interface SpecHold {
  code: typeof SPEC_SENT_BACK;
  /** `<channel>/<series>/<episode>`. */
  unit: string;
  stage: typeof SPEC_STAGE;
  /** When the spec was sent back. */
  at: string;
  /** What the person who sent it back said. */
  note?: string;
  /** The unit's stages held; none when its pipeline cannot be read. */
  stages: string[];
  tools: string[];
  /** What is held, why, and what frees it: a sentence to show. */
  message: string;
}

/** The building of an episode was refused before anything was written: its spec was sent back. */
export class SpecSentBackError extends Error {
  readonly code = SPEC_SENT_BACK;
  constructor(readonly hold: SpecHold) {
    super(hold.message);
    this.name = "SpecSentBackError";
  }
}

export interface SpecHoldInput {
  libraryRoot: string;
  ref: EpisodeRef;
  /** The folder of the studio's own pipelines, when not on the default path. */
  builtinPipelines?: string;
  /** The stages of the unit's pipeline, when the caller has read them. */
  stages?: readonly ResolvedStage[];
  /** The unit's journal, when the caller has read it. */
  events?: readonly unknown[];
}

/** The longest note the sentence quotes; `note` has it whole. */
const MOST_QUOTED = 300;

/** The unit's journal, a line that cannot be read passed over: the refusal of a person is not lost to a damaged line beside it. */
async function journalOf(episodeDir: string): Promise<unknown[]> {
  try {
    return parseJournal(await readFile(path.join(episodeDir, JOURNAL_RELATIVE_PATH), "utf-8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw e;
  }
}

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
 * What a spec sent back holds of the unit, or null when it holds nothing:
 * nobody decided, the last decision is an approval, or the unit's pipeline
 * asks for no review of a spec, so that nobody could decide again. Of a
 * pipeline that cannot be read nothing of the kind is known, and what a
 * person sent back stays held. Reads only.
 */
export async function specHold(input: SpecHoldInput): Promise<SpecHold | null> {
  const { libraryRoot, ref } = input;
  const events = input.events ?? await journalOf(episodePath(libraryRoot, ref.channel, ref.series, ref.episode));
  // The pipeline is read only when there is something it may hold for.
  if (!events.some((event) => {
    const { type, data } = (event ?? {}) as { type?: string; data?: { stageId?: string } };
    return type === "approval-rejected" && data?.stageId === SPEC_STAGE;
  })) return null;

  const stages = input.stages ?? await stagesOf(input);
  const review = stages ? stages.find(({ definition }) => definition.id === SPEC_STAGE)?.definition.gates.review ?? "none" : "human";
  if (review === "none") return null;
  const unit = `${ref.channel}/${ref.series}/${ref.episode}`;
  const decision = standingDecision(events, SPEC_STAGE, { episode: unit, origins: REVIEW_SATISFIED_BY[review] ?? ["human"] });
  if (decision?.decision !== "rejected") return null;

  const { at, note } = decision;
  const quoted = note && (note.length > MOST_QUOTED ? `${note.slice(0, MOST_QUOTED)}…` : note);
  return {
    code: SPEC_SENT_BACK, unit, stage: SPEC_STAGE, at, ...(note ? { note } : {}),
    stages: stages ? builtFrom(stages) : [],
    tools: [...SPEC_HELD_TOOLS],
    message:
      `the spec of ${unit} was sent back${quoted ? ` ("${quoted}")` : ""}, so nothing is built from it: ` +
      `its timeline, its layout sheet and its render are held until a person approves the spec. ` +
      `Rewriting episode-spec.json does not free them, nor does Sergio asking for its review again: the person reads it as it is then, and approves it. ` +
      `What was built before stays as it is`,
  };
}

/** Throws SpecSentBackError when a spec sent back holds the unit: what a tool asks when its work starts. */
export async function requireSpecNotSentBack(input: SpecHoldInput): Promise<void> {
  const hold = await specHold(input);
  if (hold) throw new SpecSentBackError(hold);
}
