// ---------------------------------------------------------------------------
// An episode, made on disk by the gateway's route (ADR-0098)
// ---------------------------------------------------------------------------
// Made once, as a channel and a series are (create-units.ts, ADR-0083): its
// folder and everything in it exclusively, and on a refusal what this call
// wrote is taken back and nothing else. What an episode is made of is
// @studio/episode's `newEpisodeLayout`, which the agent's pva_create_episode
// writes too.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import * as path from "node:path";
import { newEpisodeLayout } from "@studio/episode";
import { createDefaultLoader, pipelineDeclaredIn, resolvePipeline } from "@studio/runtime";
import { episodePath, episodesContainerPath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { slugFromTitle } from "@studio/contracts/src/unit-title.mjs";
import { isName } from "../agent/session-record.js";
import { builtinPipelinesPath } from "../runtime/client.js";
import {
  UNIT_LIMITS, UnitCreationError, approachMade, makeUnit, pathTaken, pipelineText, refuseOutside, refuseTaken, slug, text, withoutPlaces,
  type BeforeWrite, type NameHolder,
} from "./create-units.js";
import { listedEpisode, listedProject, listedSeries } from "./listed.js";

/** What a client sends: a title; the rest is optional. */
export interface EpisodeInput {
  title: unknown;
  slug?: unknown;
  description?: unknown;
  request?: unknown;
  pipeline?: unknown;
  approach?: unknown;
}

const FIELDS = new Set(["title", "slug", "description", "request", "pipeline", "approach"]);

/** An episode made, and how to take back what this call wrote. */
export interface MadeEpisode {
  channel: string;
  series: string;
  slug: string;
  title: string;
  /** The episode's folder on this machine: never sent to a client. */
  dir: string;
  /** Which folder it is (Placed). */
  folder: string | null;
  createdFiles: string[];
  undo(): Promise<string[]>;
}

/** The series the listing shows, refused as the listing refuses one it does not. A film's scene is none. */
function listedSeriesOf(root: string, channel: string, series: string): void {
  const listed = isName(channel) ? listedProject(root, channel) : null;
  if (listed !== "channel") {
    throw new UnitCreationError(
      listed === "film" ? `${channel} is a film, not a channel: it has scenes and shots, by the film's routes` : `there is no channel ${channel}`,
      "no-channel", { level: "channel", unit: channel },
    );
  }
  if (!isName(series) || !listedSeries(root, channel, series)) {
    throw new UnitCreationError(`There is no series ${series} in the channel ${channel}.`, "no-series", { level: "series", unit: `${channel}/${series}` });
  }
}

/** A pipeline named that no folder of the library, nor the engine, has: every status of the episode would fail on it. */
async function refuseUnknownPipeline(root: string, ref: { channel: string; series: string; episode: string }, pipeline: string | undefined): Promise<void> {
  const name = pipeline === undefined ? null : pipelineDeclaredIn(pipeline, "pipeline", "pipeline.yaml");
  if (name === null) return;
  try {
    const resolved = await resolvePipeline(createDefaultLoader(root, builtinPipelinesPath() || undefined, ref), name);
    if (resolved && resolved.stages.length > 0) return;
  } catch { /* refused below, in words that name no place of the machine */ }
  throw new UnitCreationError(`the pipeline ${name} is not one this series can run: it is in no pipelines folder of the library, nor the engine's own`, "bad-input", { field: "pipeline" });
}

/** Make an episode in what the listing shows as a series: refused when there is none, or the name is taken. */
export function createEpisode(root: string, channel: string, series: string, input: EpisodeInput, beforeWrite?: BeforeWrite): Promise<MadeEpisode> {
  return withoutPlaces(root, () => make(root, channel, series, input, beforeWrite));
}

async function make(root: string, channel: string, series: string, input: EpisodeInput, beforeWrite?: BeforeWrite): Promise<MadeEpisode> {
  for (const field of Object.keys(input)) {
    if (!FIELDS.has(field)) throw new UnitCreationError(`an episode takes no ${field}: ${[...FIELDS].join(", ")}`, "bad-input", { field });
  }
  const limits = UNIT_LIMITS.episode;
  const title = text("The episode's title", "title", input.title, limits.title, true);
  const given = input.slug !== undefined && input.slug !== null;
  const made = given ? input.slug : slugFromTitle(title);
  if (!given && made === "") {
    throw new UnitCreationError("no name can be made of this title, which has no Latin letter and no digit: give the episode a name too", "bad-slug", { field: "slug" });
  }
  const name = slug("The episode's name", made, "slug");
  const description = text("The episode's description", "description", input.description, limits.description, false);
  const request = text("The episode's request", "request", input.request, limits.request, false);
  const approach = approachMade(input.approach);

  listedSeriesOf(root, channel, series);
  const pipeline = await pipelineText(input.pipeline, root, channel);
  const unit = `${channel}/${series}/${name}`;
  const dir = episodePath(root, channel, series, name);
  const holder = (): NameHolder | null => (listedEpisode(root, channel, series, name) ? "episode" : pathTaken(dir) ? "folder" : null);
  const taken = holder();
  if (taken) refuseTaken("episode", taken, unit);
  await refuseOutside(root, seriesPath(root, channel, series));
  const container = episodesContainerPath(root, channel, series);
  await refuseUnknownPipeline(root, { channel, series, episode: name }, pipeline);

  const { files, folders } = newEpisodeLayout({ channel, series, slug: name, title, description, request, pipeline, approach });
  if (existsSync(container)) await refuseOutside(root, container);
  await beforeWrite?.(unit);
  // A series with no `episodes/` yet (git keeps no empty folder) gets it; it is taken back with the episode only when empty.
  const written = await makeUnit(root, dir, "episode", unit, () => holder() ?? "folder", files, folders, container);
  return {
    channel, series, slug: name, title, dir, folder: written.place?.folder ?? null,
    createdFiles: written.files.map((file) => path.relative(root, file)),
    undo: () => written.undo(),
  };
}
