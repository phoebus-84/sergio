// ---------------------------------------------------------------------------
// Filesystem workspace authoring
// ---------------------------------------------------------------------------
// Creates channels, series, and episodes in the canonical library. Operations
// are idempotent, never overwrite existing metadata, and only accept safe slug
// components so all writes remain below the configured library root.
//
// Every path here comes from `@studio/contracts/src/layout.mjs`. This file used
// to join its own — `channel/<series>` and `channel/<series>/<episode>`, the
// pre-migration layout — which put series loose in the channel directory and
// episodes loose in the series. Discovery looks under `series/` and
// `episodes/`, so a channel authored this way came back empty: the studio
// listed nothing while a finished episode sat on disk. Build paths with the
// helpers below and the two cannot drift again.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { placeAsked, putFile } from "@studio/contracts/src/guarded-write.mjs";
import * as path from "node:path";
import { load as loadYaml } from "js-yaml";
import {
  channelPath,
  seriesPath,
  episodePath,
  CHANNEL_KNOWLEDGE,
  SERIES_KNOWLEDGE,
  SERIES_CONTAINER,
  EPISODES_CONTAINER,
} from "@studio/contracts/src/layout.mjs";
import { newEpisodeLayout } from "@studio/episode";
import { resolveConfig } from "./config.js";
import { writePlace } from "./trust-guards.js";

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export interface WorkspaceCreateResult {
  kind: "channel" | "series" | "episode";
  slug: string;
  path: string;
  createdFiles: string[];
  existingFiles: string[];
}

export interface CreateChannelInput {
  slug: string;
  title: string;
  description: string;
  pipelineYaml?: string;
}

export interface CreateSeriesInput extends CreateChannelInput {
  channel: string;
}

export interface CreateEpisodeInput {
  channel: string;
  series: string;
  slug: string;
  title: string;
  description: string;
  episodeRequest?: string;
  pipelineYaml?: string;
}

function validateSlug(label: string, value: string): void {
  if (!SLUG_PATTERN.test(value)) {
    throw new Error(`${label} must be a lowercase kebab-case slug of 1-64 characters`);
  }
}

function validateText(label: string, value: string, max: number): void {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} must not be empty`);
  if (trimmed.length > max) throw new Error(`${label} exceeds ${max} characters`);
}

function validatePipelineYaml(value: string | undefined): void {
  if (value === undefined) return;
  const parsed = loadYaml(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("pipelineYaml must contain a YAML mapping");
  }
}

function assertContained(root: string, target: string): void {
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}${path.sep}`)) {
    throw new Error("Workspace path escapes the configured library root");
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await readFile(target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR") return code === "EISDIR";
    throw error;
  }
}

/**
 * How often a file's create is asked. The gateway's route gives a unit its
 * name by a rename onto its folder, when that is empty (ADR-0098): a create
 * under way in the folder replaced is answered ENOENT, though the unit is
 * there (#353). Asked again it finds the route's file. One more is for a unit
 * the route then took back.
 */
const CREATES = 3;

/** An episode's journal, and a settings file that says nothing, are made with their unit. */
const ownOf = (file: string, content: string) => (content === "" && file.endsWith(path.join("journal", "events.jsonl")) ? { own: "journal" as const } : {});

/** Write a file where there is none; one that is there is kept, and said. */
async function writeExclusive(
  root: string,
  target: string,
  content: string,
  result: WorkspaceCreateResult,
): Promise<void> {
  assertContained(root, target);
  for (let left = CREATES; ; left -= 1) {
    try {
      const place = await writePlace(root, root, target);
      await inOneGo(root, () => putFile(place, content, { fresh: true, ...ownOf(target, content) }));
      result.createdFiles.push(path.relative(root, target));
      return;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "EEXIST") {
        result.existingFiles.push(path.relative(root, target));
        return;
      }
      if (code !== "ENOENT" || left <= 1) throw error;
    }
  }
}

function markdownDocument(title: string, description: string): string {
  return `# ${title.trim()}\n\n${description.trim()}\n`;
}

function jsonDocument(value: Record<string, unknown>): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function createWorkspaceContract(
  root: string,
  dir: string,
  kind: "channel" | "series" | "episode",
  title: string,
  description: string,
  result: WorkspaceCreateResult,
): Promise<void> {
  const now = new Date().toISOString();
  await writeExclusive(root, path.join(dir, ".workspace", "contract.json"), jsonDocument({
    schema: "video-workspace-contracts/workspace-v1",
    version: "0.1.0",
    type: kind,
    createdAt: now,
    updatedAt: now,
  }), result);
  await writeExclusive(root, path.join(dir, ".workspace", "metadata.json"), jsonDocument({
    title: title.trim(),
    description: description.trim(),
    createdAt: now,
    updatedAt: now,
  }), result);
}

export async function createChannelWorkspace(input: CreateChannelInput, libraryRoot?: string): Promise<WorkspaceCreateResult> {
  validateSlug("Channel slug", input.slug);
  validateText("Channel title", input.title, 120);
  validateText("Channel description", input.description, 2000);
  validatePipelineYaml(input.pipelineYaml);

  const root = libraryRoot ?? (await resolveConfig()).libraryRoot;
  const dir = channelPath(root, input.slug);
  assertContained(root, dir);

  const result: WorkspaceCreateResult = {
    kind: "channel",
    slug: input.slug,
    path: dir,
    createdFiles: [],
    existingFiles: [],
  };

  await writeExclusive(root, path.join(dir, "channel.json"), jsonDocument({
    version: 1,
    slug: input.slug,
    title: input.title.trim(),
    description: input.description.trim(),
  }), result);
  await writeExclusive(root, path.join(dir, "README.md"), markdownDocument(input.title, input.description), result);
  await createWorkspaceContract(root, dir, "channel", input.title, input.description, result);
  const now = new Date().toISOString();
  await writeExclusive(root, path.join(dir, "channel.md"), `---\nchannelId: ${input.slug}\ntitle: ${input.title.trim()}\ncreatedAt: ${now}\n---\n`, result);
  await writeExclusive(root, path.join(dir, "settings.yaml"), `# Channel settings for ${input.slug}\n`, result);
  // The channel's own knowledge folders, plus the container its series live in.
  // `series/` is created up front so an empty channel still looks like Layout 2
  // rather than like a channel whose series happen to be missing.
  for (const relative of [...CHANNEL_KNOWLEDGE, SERIES_CONTAINER]) {
    await mkdir(await writePlace(root, root, path.join(dir, relative)), { recursive: true });
  }
  if (input.pipelineYaml !== undefined) {
    await writeExclusive(root, path.join(dir, "pipeline.yaml"), `${input.pipelineYaml.trim()}\n`, result);
  }

  return result;
}

export async function createSeriesWorkspace(input: CreateSeriesInput, libraryRoot?: string): Promise<WorkspaceCreateResult> {
  validateSlug("Channel slug", input.channel);
  validateSlug("Series slug", input.slug);
  validateText("Series title", input.title, 120);
  validateText("Series description", input.description, 4000);
  validatePipelineYaml(input.pipelineYaml);

  const root = libraryRoot ?? (await resolveConfig()).libraryRoot;
  const channelDir = channelPath(root, input.channel);
  if (!(await pathExists(path.join(channelDir, "channel.json")))) {
    throw new Error(`Channel does not exist: ${input.channel}`);
  }

  // `<root>/<channel>/series/<slug>` — inside the container, not beside the
  // channel's own knowledge folders.
  const dir = seriesPath(root, input.channel, input.slug);
  assertContained(root, dir);

  const result: WorkspaceCreateResult = {
    kind: "series",
    slug: `${input.channel}/${input.slug}`,
    path: dir,
    createdFiles: [],
    existingFiles: [],
  };

  await writeExclusive(root, path.join(dir, "series.json"), jsonDocument({
    version: 1,
    channel: input.channel,
    slug: input.slug,
    title: input.title.trim(),
    description: input.description.trim(),
  }), result);
  await writeExclusive(root, path.join(dir, "README.md"), markdownDocument(input.title, input.description), result);
  await createWorkspaceContract(root, dir, "series", input.title, input.description, result);
  const now = new Date().toISOString();
  await writeExclusive(root, path.join(dir, "series.md"), `---\nseriesId: ${input.slug}\ntitle: ${input.title.trim()}\ncreatedAt: ${now}\n---\n`, result);
  await writeExclusive(root, path.join(dir, "settings.yaml"), `# Series settings for ${input.slug}\n`, result);
  await writeExclusive(root, path.join(dir, "visual-bible.md"), `# Visual Bible for ${input.title.trim()}\n`, result);
  // Series knowledge folders, plus the container its episodes live in.
  for (const relative of [...SERIES_KNOWLEDGE, EPISODES_CONTAINER]) {
    await mkdir(await writePlace(root, root, path.join(dir, relative)), { recursive: true });
  }
  if (input.pipelineYaml !== undefined) {
    await writeExclusive(root, path.join(dir, "pipeline.yaml"), `${input.pipelineYaml.trim()}\n`, result);
  }

  return result;
}

export async function createEpisodeWorkspace(input: CreateEpisodeInput, libraryRoot?: string): Promise<WorkspaceCreateResult> {
  validateSlug("Channel slug", input.channel);
  validateSlug("Series slug", input.series);
  validateSlug("Episode slug", input.slug);
  validateText("Episode title", input.title, 120);
  validateText("Episode description", input.description, 4000);
  validatePipelineYaml(input.pipelineYaml);

  const root = libraryRoot ?? (await resolveConfig()).libraryRoot;
  const seriesDir = seriesPath(root, input.channel, input.series);
  if (!(await pathExists(path.join(seriesDir, "series.json")))) {
    throw new Error(`Series does not exist: ${input.channel}/${input.series}`);
  }

  // `<root>/<channel>/series/<series>/episodes/<slug>`.
  const dir = episodePath(root, input.channel, input.series, input.slug);
  assertContained(root, dir);
  // What an episode is made of is @studio/episode's, for this and for the gateway's route (ADR-0098).
  const { folders, files } = newEpisodeLayout({
    channel: input.channel, series: input.series, slug: input.slug, title: input.title, description: input.description,
    request: input.episodeRequest, pipeline: input.pipelineYaml,
  });
  // Asked for before anything is made: refused here, nothing of it is there. Its folders come before its files, so that no other maker finds it empty and takes its place.
  await inOneGo(root, () => {
    for (const [relative, content] of files) if (!existsSync(path.join(dir, relative))) placeAsked(path.join(dir, relative), { ...ownOf(relative, content), content });
  });
  for (const relative of folders) {
    await mkdir(await writePlace(root, root, path.join(dir, relative)), { recursive: true });
  }
  const result: WorkspaceCreateResult = {
    kind: "episode",
    slug: `${input.channel}/${input.series}/${input.slug}`,
    path: dir,
    createdFiles: [],
    existingFiles: [],
  };

  for (const [relative, content] of files) await writeExclusive(root, path.join(dir, relative), content, result);

  return result;
}
