// ---------------------------------------------------------------------------
// The archives a person can search (ADR-0109)
// ---------------------------------------------------------------------------
// One client of the archives of media and one of the stills for all of this
// process: the tools search by them, GET /api/archives lists what their
// providers declare, and a result's small picture is fetched by them, so that
// each provider's pace is one whoever asks. Nothing here names a provider: one
// added to its package is listed, searched and shown with no line written.
// ---------------------------------------------------------------------------

import { homedir } from "node:os";
import { join } from "node:path";
import { ArchiveError, createArchive, NotDrawn, type Archive, type DrawnPicture, type NotDrawnWhy, type PreviewOptions } from "@av/archive-media";
import { createStills, StillsError, type QueryField, type Stills } from "@av/reference-stills";
import type { Archive as ListedArchive, ArchiveList } from "@studio/contracts/bindings/ts/archives.ts";
import { ARCHIVE_ENV_KEYS, readEnv } from "./config.js";

const cacheOf = (name: string) => join(homedir(), ".cache", "sergio", name);
const userAgent = (name: string) => `sergio-${name}/0.1 (https://github.com/phoebus-84/sergio)`;

let media: { keys: string; archive: Archive } | undefined;
let stills: Stills | undefined;

/** The archives of media, with the keys there are now: from the environment, else the .env, never in output. */
export async function sharedArchive(envFile?: string): Promise<Archive> {
  const found = await readEnv(envFile);
  const env = Object.fromEntries(ARCHIVE_ENV_KEYS.map((key) => [key, found[key]]));
  const keys = JSON.stringify(env);
  if (media?.keys !== keys) media = { keys, archive: createArchive({ userAgent: userAgent("archive-media"), cacheDir: cacheOf("archive-media"), env }) };
  return media.archive;
}

export const sharedStills = (): Stills => (stills ??= createStills({ userAgent: userAgent("reference-stills"), cacheDir: cacheOf("reference-stills") }));

/** What pva_search_reference_pictures calls each thing a still is sought by: `film` names a unit in every tool, so a film's title is `title`. */
const stillsParam = (field: QueryField): Exclude<QueryField, "film"> | "title" => (field === "film" ? "title" : field);

/** Every provider, as it declares itself. `envFile`: the .env the keys are looked for in, when it is not the one this process is told of. */
export async function listArchives(envFile?: string): Promise<ArchiveList> {
  const ofMedia = (await sharedArchive(envFile)).providers().map((one): ListedArchive => ({
    id: one.id, name: one.label, site: one.site, use: "material", media: [...one.mediaTypes],
    key: one.keyEnv ? { name: one.keyEnv, set: one.enabled } : null, ready: one.enabled, ...(one.reason ? { why: one.reason } : {}),
    licences: [...one.licences], licencePerItem: one.licencePerItem, previews: one.previews,
    search: { tool: "pva_search_media", by: [{ by: one.searchedBy, param: "query" }] },
  }));
  const ofStills = sharedStills().providers().map((one): ListedArchive => ({
    id: one.id, name: one.label, site: one.site, use: "reference-only", media: ["image"],
    key: null, ready: one.ready, ...(one.ready ? {} : { why: `to be found out first: ${one.unverified!.join("; ")}` }),
    licences: [], licencePerItem: false, previews: true,
    search: {
      tool: "pva_search_reference_pictures",
      by: one.searches.map((field) => ({ by: stillsParam(field), param: stillsParam(field), ...(field === "genre" && one.genres ? { values: [...one.genres] } : {}) })),
    },
  }));
  return { archives: [...ofMedia, ...ofStills] };
}

/** A small picture as a search's result named it. */
export interface NamedPreview {
  of: "media" | "stills";
  provider: string;
  url: string;
}

/** Why a preview is not given. `retryable`: it may be, asked again. `reason`: of one that is an SVG and was not drawn, why. */
export class PreviewError extends Error {
  constructor(readonly why: "unavailable" | "host-refused" | "too-large" | "not-a-picture" | "not-started", message: string, readonly retryable = false, readonly reason?: NotDrawnWhy) {
    super(message);
    this.name = "PreviewError";
  }
}

/** A client's failure as whoever shows the picture is told it: what is of the moment, of this installation, or of the picture. */
export function previewError(error: unknown): PreviewError {
  const code = error instanceof ArchiveError || error instanceof StillsError ? error.code : undefined;
  const message = error instanceof Error ? error.message : String(error);
  const reason = error instanceof Error && error.cause instanceof NotDrawn ? error.cause.why : undefined;
  if (reason === "too-slow" || reason === "too-busy") return new PreviewError("unavailable", message, true, reason);
  if (reason === "not-started" || reason === "no-bound") return new PreviewError("not-started", message, false, reason);
  if (code === "host-refused" || code === "too-large") return new PreviewError(code, message);
  if (code === "wrong-type" || code === "no-file") return new PreviewError("not-a-picture", message, false, reason);
  return new PreviewError("unavailable", message, code === "http" || code === undefined);
}

/** Fetch a preview into a file by its provider's own client: what it is, by its bytes. */
export async function savePreview({ of, provider, url }: NamedPreview, options: PreviewOptions): Promise<DrawnPicture> {
  try {
    return await (of === "media" ? await sharedArchive() : sharedStills()).preview(provider, url, options);
  } catch (error) {
    throw previewError(error);
  }
}
