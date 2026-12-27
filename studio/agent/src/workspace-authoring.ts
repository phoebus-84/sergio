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

import { existsSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { DoorRefused, inOneGo } from "@studio/contracts/src/doors.mjs";
import { keptInOneGo } from "@studio/contracts/src/kept-in-one-go.mjs";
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
import { approachMade } from "./approach-tools.js";
import { resolveConfig } from "./config.js";
import { refuseLinkToNothing, writePlace } from "./trust-guards.js";

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export interface WorkspaceCreateResult {
  kind: "channel" | "series" | "episode";
  slug: string;
  path: string;
  createdFiles: string[];
  existingFiles: string[];
  /** There only when someone else made the unit while this call was making it: it is theirs, whole, and this call made nothing of it. */
  late?: { code: "made-meanwhile"; message: string };
}

export interface CreateChannelInput {
  slug: string;
  title: string;
  description: string;
  pipelineYaml?: string;
}

export interface CreateSeriesInput extends CreateChannelInput {
  channel: string;
  /** How its episodes are meant to be made, for the most part (ADR-0082). */
  approach?: unknown;
}

export interface CreateEpisodeInput {
  channel: string;
  series: string;
  slug: string;
  title: string;
  description: string;
  episodeRequest?: string;
  pipelineYaml?: string;
  /** The episode's own parts of how it is made; the rest is its series'. */
  approach?: unknown;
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
 * How often the making is asked for. The gateway's route gives a unit its
 * name by a rename onto its folder, when that is empty (ADR-0098): a create
 * under way in the folder replaced is answered ENOENT, though the unit is
 * there (#353). Asked again it finds the route's file. One more is for a unit
 * the route then took back.
 */
const CREATES = 3;

/** An episode's journal, and a settings file that says nothing, are made with their unit. */
const ownOf = (file: string, content: string) => (content === "" && file.endsWith(path.join("journal", "events.jsonl")) ? { own: "journal" as const } : {});

/**
 * Make what a unit is made with, whole or not at all: what is there is kept,
 * said and not asked for; every other file is asked for before anything is
 * made, and all is made in the same go (contracts doors.mjs `inOneGo`), so that
 * no part of one holds its name. `foldersFirst`: its folders come before its
 * files, and no other maker finds it empty and takes its place; else one that
 * does is found whole, asked again.
 *
 * `files[0]` is what makes the unit one. Not there as this began, and there
 * without this having made it, the unit is someone else's who was first: this
 * was late, says so (`late`), and puts nothing in it. A refusal met on the way
 * is not the answer then, for nothing was to be written over.
 */
async function makeWhole(root: string, dir: string, files: readonly [relative: string, content: string][], folders: readonly string[], result: WorkspaceCreateResult, { foldersFirst = false } = {}): Promise<void> {
  for (const [relative] of files) assertContained(root, path.join(dir, relative));
  /** Whether the unit was there as this began, and whether this made it one. */
  let was: boolean | undefined;
  let mine = false;
  for (let left = CREATES; ; left -= 1) {
    let isOne = "";
    try {
      refuseLinkToNothing(root, dir);
      const places: [target: string, place: string, content: string][] = [];
      for (const [relative, content] of files) places.push([path.join(dir, relative), await writePlace(root, root, path.join(dir, relative)), content]);
      const made: string[] = [await writePlace(root, root, dir)];
      for (const relative of folders) made.push(await writePlace(root, root, path.join(dir, relative)));
      isOne = places[0]![1];
      // What a channel or a series that was there lacked is a change of it; one made here begins with an empty history.
      const isLacking = existsSync(isOne) && !mine && places.some(([, place]) => !existsSync(place));
      const inGo = <T>(work: () => T) => (isLacking ? keptInOneGo(root, dir, ["."], work) : inOneGo(root, work));
      const there = await inGo(() => {
        refuseLinkToNothing(root, dir);
        const present = existsSync(isOne);
        was ??= present;
        if (present && !was && !mine) return null;
        const already = new Set(places.filter(([, place]) => existsSync(place)).map(([target]) => target));
        const missing = places.filter(([target]) => !already.has(target));
        for (const [target, place, content] of missing) placeAsked(place, { ...ownOf(target, content), content });
        const makeFolders = () => made.forEach((folder) => mkdirSync(folder, { recursive: true }));
        if (foldersFirst) makeFolders();
        for (const [target, place, content] of missing) {
          try {
            putFile(place, content, { fresh: true, ...ownOf(target, content) });
            if (place === isOne) mine = true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            if (place === isOne) return null;
            already.add(target);
          }
        }
        makeFolders();
        return already;
      });
      if (there === null) {
        result.existingFiles.push(...places.filter(([, place]) => existsSync(place)).map(([target]) => path.relative(root, target)));
        result.late = { code: "made-meanwhile", message: `The ${result.kind} ${result.slug} was made by someone else while this was making it: it is theirs, and nothing of it, nor in it, was made by this call` };
        return;
      }
      for (const [target] of places) (there.has(target) ? result.existingFiles : result.createdFiles).push(path.relative(root, target));
      return;
    } catch (error) {
      const isLate = error instanceof DoorRefused && was === false && !mine && existsSync(isOne);
      if ((!isLate && (error as NodeJS.ErrnoException).code !== "ENOENT") || left <= 1) throw error;
    }
  }
}

function markdownDocument(title: string, description: string): string {
  return `# ${title.trim()}\n\n${description.trim()}\n`;
}

function jsonDocument(value: Record<string, unknown>): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function workspaceContract(kind: "channel" | "series", title: string, description: string): [relative: string, content: string][] {
  const now = new Date().toISOString();
  return [
    [path.join(".workspace", "contract.json"), jsonDocument({ schema: "video-workspace-contracts/workspace-v1", version: "0.1.0", type: kind, createdAt: now, updatedAt: now })],
    [path.join(".workspace", "metadata.json"), jsonDocument({ title: title.trim(), description: description.trim(), createdAt: now, updatedAt: now })],
  ];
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

  const now = new Date().toISOString();
  // The channel's own knowledge folders, plus the container its series live in.
  // `series/` is created up front so an empty channel still looks like Layout 2
  // rather than like a channel whose series happen to be missing.
  await makeWhole(root, dir, [
    ["channel.json", jsonDocument({ version: 1, slug: input.slug, title: input.title.trim(), description: input.description.trim() })],
    ["README.md", markdownDocument(input.title, input.description)],
    ...workspaceContract("channel", input.title, input.description),
    ["channel.md", `---\nchannelId: ${input.slug}\ntitle: ${input.title.trim()}\ncreatedAt: ${now}\n---\n`],
    ["settings.yaml", `# Channel settings for ${input.slug}\n`],
    ...(input.pipelineYaml !== undefined ? [["pipeline.yaml", `${input.pipelineYaml.trim()}\n`] as [string, string]] : []),
  ], [...CHANNEL_KNOWLEDGE, SERIES_CONTAINER], result);

  return result;
}

export async function createSeriesWorkspace(input: CreateSeriesInput, libraryRoot?: string): Promise<WorkspaceCreateResult> {
  validateSlug("Channel slug", input.channel);
  validateSlug("Series slug", input.slug);
  validateText("Series title", input.title, 120);
  validateText("Series description", input.description, 4000);
  validatePipelineYaml(input.pipelineYaml);
  const approach = approachMade(input.approach);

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

  const now = new Date().toISOString();
  // Series knowledge folders, plus the container its episodes live in.
  await makeWhole(root, dir, [
    ["series.json", jsonDocument({ version: 1, channel: input.channel, slug: input.slug, title: input.title.trim(), description: input.description.trim(), ...(approach === undefined ? {} : { approach }) })],
    ["README.md", markdownDocument(input.title, input.description)],
    ...workspaceContract("series", input.title, input.description),
    ["series.md", `---\nseriesId: ${input.slug}\ntitle: ${input.title.trim()}\ncreatedAt: ${now}\n---\n`],
    ["settings.yaml", `# Series settings for ${input.slug}\n`],
    ["visual-bible.md", `# Visual Bible for ${input.title.trim()}\n`],
    ...(input.pipelineYaml !== undefined ? [["pipeline.yaml", `${input.pipelineYaml.trim()}\n`] as [string, string]] : []),
  ], [...SERIES_KNOWLEDGE, EPISODES_CONTAINER], result);

  return result;
}

export async function createEpisodeWorkspace(input: CreateEpisodeInput, libraryRoot?: string): Promise<WorkspaceCreateResult> {
  validateSlug("Channel slug", input.channel);
  validateSlug("Series slug", input.series);
  validateSlug("Episode slug", input.slug);
  validateText("Episode title", input.title, 120);
  validateText("Episode description", input.description, 4000);
  validatePipelineYaml(input.pipelineYaml);
  const approach = approachMade(input.approach);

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
    request: input.episodeRequest, pipeline: input.pipelineYaml, approach,
  });
  const result: WorkspaceCreateResult = {
    kind: "episode",
    slug: `${input.channel}/${input.series}/${input.slug}`,
    path: dir,
    createdFiles: [],
    existingFiles: [],
  };

  await makeWhole(root, dir, files, folders, result, { foldersFirst: true });

  return result;
}
