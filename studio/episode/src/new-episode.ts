// ---------------------------------------------------------------------------
// What an episode is made of, the day it is made (ADR-0098)
// ---------------------------------------------------------------------------
// The folders and the files of a new episode, decided here alone. Two make
// one: the agent's pva_create_episode, which ensures it (what is there is
// kept, what is missing filled in), and the gateway's route, which makes it
// once and refuses a name taken (ADR-0083). How each writes is its own; what
// it writes is this.
// ---------------------------------------------------------------------------

import { join } from "node:path";
import { WORKSPACE_DIR } from "@studio/contracts/src/layout.mjs";

export interface NewEpisode {
  channel: string;
  series: string;
  slug: string;
  title: string;
  description: string;
  /** The words it is asked for with, as Markdown. */
  request?: string | undefined;
  /** The text of its own pipeline.yaml: without one it runs its series'. */
  pipeline?: string | undefined;
  /** Its own parts of how it is made (ADR-0082), as they are written; what it does not say is its series'. */
  approach?: unknown;
}

export interface EpisodeLayout {
  /** Relative to the episode's folder, a parent before what is in it. */
  folders: string[];
  /** Relative to the episode's folder, with what each holds. */
  files: [path: string, content: string][];
}

const FOLDERS = [
  "artifacts", "assets", "assets/animation", "assets/audio", "assets/graphics", "assets/images",
  "attempts", "journal", "output", "production", "prompts", "reviews", "source",
];

const json = (value: Record<string, unknown>): string => `${JSON.stringify(value, null, 2)}\n`;

/** The episode's episode.json: what its series' listing calls it by, and how it is meant to be made where that is not as its series. */
export function episodeJson({ channel, series, slug, title, description, approach }: NewEpisode): string {
  return json({ version: 1, channel, series, slug, title, description, ...(approach === undefined ? {} : { approach }) });
}

/**
 * The episode's episode.yaml. The title is quoted: written bare, one with a
 * colon in it (`Tides: the basics`) made a file that no reader could parse.
 */
export function episodeYaml({ slug, title }: Pick<NewEpisode, "slug" | "title">, now: string): string {
  return `# Episode ${slug}\nslug: ${slug}\ntitle: ${JSON.stringify(title)}\ncreatedAt: ${now}\n`;
}

/** The episode's .workspace/metadata.json: what a style's brief calls it by. */
export function episodeMetadata({ title, description }: Pick<NewEpisode, "title" | "description">, now: string): string {
  return json({ title, description, createdAt: now, updatedAt: now });
}

/** Everything a new episode is made of. */
export function newEpisodeLayout(input: NewEpisode, now = new Date().toISOString()): EpisodeLayout {
  const episode = { ...input, title: input.title.trim(), description: input.description.trim() };
  const request = input.request?.trim();
  return {
    folders: [WORKSPACE_DIR, ...FOLDERS.map((folder) => join(...folder.split("/")))],
    files: [
      ["episode.json", episodeJson(episode)],
      [join("artifacts", "episode.json"), json({ version: 1, title: episode.title, description: episode.description, scenes: [] })],
      [join(WORKSPACE_DIR, "contract.json"), json({ schema: "video-workspace-contracts/workspace-v1", version: "0.1.0", type: "episode", createdAt: now, updatedAt: now })],
      [join(WORKSPACE_DIR, "metadata.json"), episodeMetadata(episode, now)],
      ["episode.yaml", episodeYaml(episode, now)],
      [join("assets", "manifest.json"), json({ apiVersion: "v1alpha1", kind: "AssetManifest", assets: [] })],
      [join("reviews", "threads.jsonl"), ""],
      [join("journal", "events.jsonl"), ""],
      [join("output", "current.json"), json({ apiVersion: "v1alpha1", kind: "CurrentDeliverable", renderId: null })],
      ...(request ? [[join("artifacts", "episode-request.md"), `${request}\n`] as [string, string]] : []),
      ...(input.pipeline !== undefined ? [["pipeline.yaml", `${input.pipeline.trim()}\n`] as [string, string]] : []),
    ],
  };
}
