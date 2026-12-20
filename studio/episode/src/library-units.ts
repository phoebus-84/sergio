// ---------------------------------------------------------------------------
// A channel and a series, made on disk (#299)
// ---------------------------------------------------------------------------
// One implementation for the agent's tools (pva_create_channel,
// pva_create_series) and the gateway's routes (POST /api/channels, POST
// /api/channels/:channel/series), so the two cannot make a different thing
// or refuse a different one.
//
// A unit is made with a name and a title; a description and a pipeline are
// optional. It is made once and never over anything: a name a channel, a
// series, a film or any other folder already has is refused (`name-taken`,
// with what holds it), and nothing is written. The unit's folder is made
// exclusively, so of two asked at once one is made and the other refused;
// a unit whose files could not all be written is taken away whole.
//
// Every path comes from `@studio/contracts/src/layout.mjs`. Nothing is
// written through a link that leads out of the library (`outside-library`).
// ---------------------------------------------------------------------------

import { constants, existsSync, lstatSync } from "node:fs";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { load as loadYaml } from "js-yaml";
import {
  CHANNEL_KNOWLEDGE, EPISODES_CONTAINER, FILM_MANIFEST, SERIES_CONTAINER, SERIES_KNOWLEDGE, WORKSPACE_DIR,
  channelPath, seriesPath,
} from "@studio/contracts/src/layout.mjs";

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Why a unit was not made; `details` says which field, what holds the name, or what is not there. */
export type LibraryUnitCode = "bad-slug" | "bad-input" | "name-taken" | "no-channel" | "outside-library";

/** What already holds a name asked for. */
export type NameHolder = "channel" | "series" | "film" | "folder";

export class LibraryUnitError extends Error {
  constructor(message: string, readonly code: LibraryUnitCode, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "LibraryUnitError";
  }
}

export interface WorkspaceCreateResult {
  kind: "channel" | "series";
  /** The channel's slug; `channel/series` for a series. */
  slug: string;
  /** The unit's folder, as a full path on this machine. */
  path: string;
  /** What was written, by its path inside the library. */
  createdFiles: string[];
  /** Always empty: a unit is made whole or refused. Kept for the readers of the agent's result. */
  existingFiles: string[];
}

export interface CreateChannelInput {
  slug: string;
  title: string;
  description?: string;
  /** The unit's pipeline.yaml, a YAML mapping. */
  pipelineYaml?: string;
}

export interface CreateSeriesInput extends CreateChannelInput {
  channel: string;
}

/**
 * Called once every check has passed and before anything is written: a
 * caller's own check (the gateway looks for the style asked for) refuses by
 * throwing, and nothing is made.
 */
export type BeforeWrite = () => void | Promise<void>;

/** The longest title and description each kind takes. */
export const LIBRARY_UNIT_LIMITS = Object.freeze({
  channel: Object.freeze({ title: 120, description: 2000 }),
  series: Object.freeze({ title: 120, description: 4000 }),
});

function validateSlug(label: string, value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !SLUG_PATTERN.test(value)) {
    throw new LibraryUnitError(`${label} must be a lowercase kebab-case slug of 1-64 characters`, "bad-slug", { field });
  }
}

function text(label: string, field: string, value: unknown, max: number, required: boolean): string {
  if (value === undefined || value === null) {
    if (required) throw new LibraryUnitError(`${label} must not be empty`, "bad-input", { field });
    return "";
  }
  if (typeof value !== "string") throw new LibraryUnitError(`${label} must be text`, "bad-input", { field });
  const trimmed = value.trim();
  if (required && !trimmed) throw new LibraryUnitError(`${label} must not be empty`, "bad-input", { field });
  if (trimmed.length > max) throw new LibraryUnitError(`${label} is longer than ${max} characters`, "bad-input", { field });
  return trimmed;
}

function pipelineOf(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = typeof value === "string" ? loadYaml(value) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LibraryUnitError("the pipeline must be a YAML mapping", "bad-input", { field: "pipeline" });
  }
  return `${(value as string).trim()}\n`;
}

/** What holds a folder of the library, if anything does. */
function holderOf(dir: string, kind: "channel" | "series"): NameHolder | null {
  try {
    lstatSync(dir);
  } catch {
    return null;
  }
  if (kind === "series") return "series";
  if (existsSync(path.join(dir, FILM_MANIFEST))) return "film";
  if (isChannel(dir)) return "channel";
  return "folder";
}

/** A channel's folder: what this module, the runtime's init or a hand made, not a film. */
function isChannel(dir: string): boolean {
  if (existsSync(path.join(dir, FILM_MANIFEST))) return false;
  return ["channel.json", "channel.md", path.join(WORKSPACE_DIR, "contract.json")].some((file) => existsSync(path.join(dir, file)));
}

function refuseTaken(kind: "channel" | "series", holder: NameHolder, unit: string): never {
  const what = holder === "folder" ? "a folder that is not a channel" : `a ${holder}`;
  throw new LibraryUnitError(`${unit} is already ${what} of this library: a ${kind} needs a name of its own`, "name-taken", { takenBy: holder, unit });
}

/** Refuse a folder whose real place is outside the library: a link on its way leads out. */
async function refuseOutside(root: string, dir: string): Promise<void> {
  const [realRoot, real] = await Promise.all([realpath(root), realpath(dir)]);
  const inside = path.relative(realRoot, real);
  if (inside.startsWith("..") || path.isAbsolute(inside)) {
    throw new LibraryUnitError("a link on the way leads out of the library: nothing was written", "outside-library");
  }
}

function contained(root: string, target: string): void {
  const inside = path.relative(path.resolve(root), path.resolve(target));
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) {
    throw new LibraryUnitError("the unit would be outside the library", "outside-library");
  }
}

const json = (value: Record<string, unknown>): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Make the unit's folder, exclusively, and what is in it; take it away whole
 * when a write fails. `files` are relative to the folder.
 */
async function makeUnit(
  root: string, dir: string, kind: "channel" | "series", unit: string,
  files: [string, string][], folders: readonly string[],
): Promise<string[]> {
  try {
    await mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") refuseTaken(kind, holderOf(dir, kind) ?? kind, unit);
    throw error;
  }
  const created: string[] = [];
  try {
    for (const [relative, content] of files) {
      const target = path.join(dir, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, { encoding: "utf-8", flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY });
      created.push(path.relative(root, target));
    }
    for (const folder of folders) await mkdir(path.join(dir, folder), { recursive: true });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return created;
}

function workspaceFiles(kind: "channel" | "series", title: string, description: string, now: string): [string, string][] {
  return [
    [path.join(WORKSPACE_DIR, "contract.json"), json({ schema: "video-workspace-contracts/workspace-v1", version: "0.1.0", type: kind, createdAt: now, updatedAt: now })],
    [path.join(WORKSPACE_DIR, "metadata.json"), json({ title, description, createdAt: now, updatedAt: now })],
  ];
}

/** A front matter whose values are quoted: a title with a colon, a quote or a line break of its own stays one value. */
const frontMatter = (fields: Record<string, string>): string =>
  `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n")}\n---\n`;

const readme = (title: string, description: string) => `# ${title}\n\n${description}${description ? "\n" : ""}`;

/** Make a channel: refused when its name is taken by a channel, a film or any folder. */
export async function createChannelWorkspace(root: string, input: CreateChannelInput, beforeWrite?: BeforeWrite): Promise<WorkspaceCreateResult> {
  validateSlug("The channel's slug", input.slug, "slug");
  const limits = LIBRARY_UNIT_LIMITS.channel;
  const title = text("The channel's title", "title", input.title, limits.title, true);
  const description = text("The channel's description", "description", input.description, limits.description, false);
  const pipeline = pipelineOf(input.pipelineYaml);

  const dir = channelPath(root, input.slug);
  contained(root, dir);
  const holder = holderOf(dir, "channel");
  if (holder) refuseTaken("channel", holder, input.slug);
  await refuseOutside(root, path.dirname(dir));
  await beforeWrite?.();

  const now = new Date().toISOString();
  const files: [string, string][] = [
    ["channel.json", json({ version: 1, slug: input.slug, title, description })],
    ["README.md", readme(title, description)],
    ...workspaceFiles("channel", title, description, now),
    ["channel.md", frontMatter({ channelId: input.slug, title, createdAt: now })],
    ["settings.yaml", `# Channel settings for ${input.slug}\n`],
    ...(pipeline ? [["pipeline.yaml", pipeline] as [string, string]] : []),
  ];
  // The channel's own knowledge folders, and `series/` up front, so an empty
  // channel still looks like one whose series are in their container.
  const createdFiles = await makeUnit(root, dir, "channel", input.slug, files, [...CHANNEL_KNOWLEDGE, SERIES_CONTAINER]);
  return { kind: "channel", slug: input.slug, path: dir, createdFiles, existingFiles: [] };
}

/** Make a series in a channel that is there: refused when the channel is not (or is a film), or the series' name is taken. */
export async function createSeriesWorkspace(root: string, input: CreateSeriesInput, beforeWrite?: BeforeWrite): Promise<WorkspaceCreateResult> {
  validateSlug("The channel's slug", input.channel, "channel");
  validateSlug("The series' slug", input.slug, "slug");
  const limits = LIBRARY_UNIT_LIMITS.series;
  const title = text("The series' title", "title", input.title, limits.title, true);
  const description = text("The series' description", "description", input.description, limits.description, false);
  const pipeline = pipelineOf(input.pipelineYaml);

  const channelDir = channelPath(root, input.channel);
  contained(root, channelDir);
  if (!isChannel(channelDir)) {
    const film = existsSync(path.join(channelDir, FILM_MANIFEST));
    throw new LibraryUnitError(
      film ? `${input.channel} is a film, not a channel: a film's scenes are made as its scenes` : `there is no channel ${input.channel}`,
      "no-channel",
      { level: "channel", unit: input.channel },
    );
  }
  const unit = `${input.channel}/${input.slug}`;
  // `<channel>/series/<slug>`: inside the container, not beside the channel's own knowledge folders.
  const dir = seriesPath(root, input.channel, input.slug);
  contained(root, dir);
  const holder = holderOf(dir, "series");
  if (holder) refuseTaken("series", holder, unit);
  const container = path.dirname(dir);
  await refuseOutside(root, channelDir);
  await beforeWrite?.();
  await mkdir(container, { recursive: true });
  await refuseOutside(root, container);

  const now = new Date().toISOString();
  const files: [string, string][] = [
    ["series.json", json({ version: 1, channel: input.channel, slug: input.slug, title, description })],
    ["README.md", readme(title, description)],
    ...workspaceFiles("series", title, description, now),
    ["series.md", frontMatter({ seriesId: input.slug, title, createdAt: now })],
    ["settings.yaml", `# Series settings for ${input.slug}\n`],
    ["visual-bible.md", `# Visual Bible for ${title}\n`],
    ...(pipeline ? [["pipeline.yaml", pipeline] as [string, string]] : []),
  ];
  const createdFiles = await makeUnit(root, dir, "series", unit, files, [...SERIES_KNOWLEDGE, EPISODES_CONTAINER]);
  return { kind: "series", slug: unit, path: dir, createdFiles, existingFiles: [] };
}
