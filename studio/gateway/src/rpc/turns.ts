// ---------------------------------------------------------------------------
// The words of a turn, whichever agent takes it
// ---------------------------------------------------------------------------
// The intent router and a unit's session routes ask the agent for things by
// method (`pva_steer`, `pva_run_pipeline`, …). Neither agent takes a method:
// both take a message. turnFor is the one place a request becomes the words
// the agent reads, for the Claude backend (a user message on its input queue)
// and for Pi (a `prompt` command over its RPC), so the two are told the same.
// ---------------------------------------------------------------------------

import { posix, relative, sep } from "node:path";
import { episodePath, unitLevel } from "@studio/contracts/src/layout.mjs";

function parts(episodeSlug: string): { channel: string; series: string; episode: string } {
  const [channel = "", series = "", episode = ""] = episodeSlug.split("/");
  return { channel, series, episode };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export type UnitLevel = "episode" | "film" | "scene" | "shot";

/** A unit in the domain's words: `episode c/s/e`, `film f`, `scene f/s`, `shot f/s/h`. */
export function unitWords(key: string, level: UnitLevel): string {
  const { channel, series, episode } = parts(key);
  switch (level) {
    case "film": return `film ${channel}`;
    case "scene": return `scene ${channel}/${series}`;
    case "shot": return `shot ${channel}/${series}/${episode}`;
    default: return `episode ${key}`;
  }
}

/** What a turn's words need to know of the library. */
export interface TurnContext {
  /** The level of a unit, by its key. */
  level(key: string): UnitLevel;
  /** The unit's folder, relative to the library (where the agent works); null when not known. */
  folder: string | null;
}

/** Without a library to look in, every unit is an episode, as it was before films. */
const EPISODES_ONLY: TurnContext = { level: () => "episode", folder: null };

/** How a turn about `episodeSlug` names it and the units it refers to: by what the library at `root` holds. */
export function turnContext(root: string, episodeSlug: string): TurnContext {
  const level = (key: string): UnitLevel => unitLevel(root, parts(key)) as UnitLevel;
  let folder: string | null = null;
  try {
    const { channel, series, episode } = parts(episodeSlug);
    folder = relative(root, episodePath(root, channel, series, episode)).split(sep).join("/") || null;
  } catch {
    folder = null;
  }
  return { level, folder };
}

/** What a message refers to, one line each: a path inside the unit, or another unit. */
function referenceLines(references: unknown, context: TurnContext): string[] {
  if (!Array.isArray(references)) return [];
  const lines: string[] = [];
  for (const reference of references as Array<Record<string, unknown>>) {
    const path = str(reference?.path);
    const unit = str(reference?.unit);
    if (path) lines.push(`- ${path}${context.folder ? ` (${posix.join(context.folder, path)} in the library)` : ""}`);
    else if (unit) lines.push(`- ${unitWords(unit, context.level(unit))}`);
  }
  return lines;
}

/**
 * The turn a request asks for, or null for a request that is not a turn.
 * The method names are the ones the intent router sends. The unit is named
 * in the domain's words; without a context, as an episode.
 *
 * Every turn begins with the gateway's own words, never with what a person
 * wrote, so a person's text cannot reach the agent as a slash command. Keep
 * it so: under Claude a `/clear` would reset the SDK's running cost, and
 * turnCostOf takes a reset only from a total that went down, so a /clear
 * followed by more spend than the old total would be read as one turn's cost
 * (#214); under Pi a message that begins with `/` runs an extension's
 * command, or expands a skill or a prompt template, before any turn.
 */
export function turnFor(episodeSlug: string, method: string, params: Record<string, unknown>, context: TurnContext = EPISODES_ONLY): string | null {
  const { channel, series, episode } = parts(episodeSlug);
  const target = `channel "${channel}", series "${series}", episode "${episode}"`;
  const level = context.level(episodeSlug);
  const unit = unitWords(episodeSlug, level);
  switch (method) {
    case "pva_run_pipeline":
      return (
        `Production prompt from the operator for ${unit}:\n\n${str(params.prompt)}\n\n` +
        `Load the pva-executive-producer skill, then run the ${level}'s pipeline with ` +
        `pva_run_pipeline (${target}) and work through its stages.`
      );
    case "pva_steer": {
      const stage = str(params.stageId);
      const references = referenceLines(params.references, context);
      return `Operator guidance for ${unit}${stage ? ` (stage "${stage}")` : ""}:\n\n${str(params.guidance)}` +
        (references.length > 0 ? `\n\nIt refers to:\n${references.join("\n")}` : "");
    }
    case "pva_follow_up": {
      const thread = str(params.threadId);
      return `The operator answered${thread ? ` (thread ${thread})` : ""}, about ${unit}:\n\n${str(params.response)}`;
    }
    case "pva_plan_rerun": {
      const stages = Array.isArray(params.stageIds) ? params.stageIds.map(String).join(", ") : "";
      return (
        `The operator asked for a rerun of ${unit}: mode "${str(params.mode) || "retry-current"}"` +
        `${stages ? `, stages ${stages}` : ""}. Plan it with pva_plan_rerun (${target}) and report the plan; ` +
        `run nothing until the operator confirms.`
      );
    }
    case "pva_artifact_changed":
      return (
        `The operator edited ${str(params.artifactPath)} in ${unit}, in the studio. ` +
        `Read it again before relying on an earlier version.`
      );
    default:
      return null;
  }
}
