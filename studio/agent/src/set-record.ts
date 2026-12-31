// ---------------------------------------------------------------------------
// The record of a 3D set, a film's and a place's: set.json (ADR-0138)
// ---------------------------------------------------------------------------
// What a set holds, what each step was made by and is taken to have cost, and
// by which ids the next step asks for it. So it is the engine's own record
// (`place-set`, engine-records.mjs): read here, written here, and by nothing
// else. The files beside it are anyone's: of those that a step is asked for by
// (posed.json, a views.json) it keeps the hash, and one that is another is refused.
//
// One made before this has the same shape and no hash: it is taken as it is.
// It is in no history of files: a file of the set that is taken away is not
// there, whatever the record says, and its step may be made again.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { atTheDoors } from "@studio/contracts/src/doors.mjs";
import { engineRecordAt } from "@studio/contracts/src/engine-records.mjs";
import { withLibraryLocks } from "@studio/contracts/src/file-locks.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import type { ATLAS_PROVIDER, PlaceMeasure, SplatQuality } from "./location-tools.js";
import type { ModelSummary } from "./model-tools.js";
import { heldBelow, type AskingEpisode } from "./place-jobs.js";
import { writePlaceSync } from "./trust-guards.js";

export interface FileRecord { file: string; sha256: string; bytes: number }
/** What a step is taken to have cost: its price when it was asked for. Atlas does not say what an operation was charged; the account's Usage page does. */
export interface StepRecord { operationId: string; at: string; costUsd: number | null; costBasis: string; /** Of a place of a channel or a series: the episode that asked for the step, and paid it. */ askedBy?: AskingEpisode }
/** The hash of the file with the frames a step returned, which later steps are asked for by; none in a set made before it was kept. */
interface FramesRecord { framesSha256?: string }

export interface LocationSetRecord {
  version: 1;
  /** The film; or `of`, the channel or the series whose place it is, and `askedBy`, the episode that began the set. */
  film?: string;
  of?: { channel: string; series?: string };
  askedBy?: AskingEpisode;
  location: string;
  set: string;
  provider: typeof ATLAS_PROVIDER;
  createdAt: string;
  /** The grid its pictures, depth and cameras are on: width x height. Views that join its splat are on it too. */
  size: string;
  /** The pictures it was made from, by their path in the film, or in the folder of the channel or the series. */
  pictures: (FileRecord & { width?: number; height?: number })[];
  /** The scene in Atlas's own words, from its first render: given back to later steps so they need not caption the pictures again. */
  prompt?: string;
  posed?: StepRecord & FramesRecord & { frames: number; kept: string[]; poseRefinementAccepted?: boolean | null };
  views: Record<string, StepRecord & FramesRecord & { dir: string; frames: number; width: number; height: number; path: string; depth: boolean; plate?: string }>;
  splats: Partial<Record<SplatQuality, StepRecord & FileRecord & { assetId: string | null; frames: number; splats: number | null; withViews: string[]; approvedBy?: string }>>;
  meshes: Record<string, StepRecord & FileRecord & { from: SplatQuality; assetId: string | null; holds: ModelSummary; place?: PlaceMeasure | null; texture?: string; targetFaces?: number }>;
}

/** The longest record, or file of frames, that is read: frames hold their cameras, and name their pictures. */
const LONGEST = 64 * 1024 * 1024;

/** Where a set is: its folder, that of its film, channel or series, and whether no link is followed below that. */
export interface SetFolder { libraryRoot: string; levelDir: string; dir: string; shown: string; shared?: unknown }

const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** A file of the set, its links resolved: refused when it leaves the film or the library; of a place of a channel or a series, when there is a link at all. */
export const inSet = (set: SetFolder, target: string): string => writePlaceSync(set.libraryRoot, set.levelDir, set.shared ? heldBelow(set.levelDir, target) : target);

/** Where the record is. Kept elsewhere through a link, it is a set's there too, or no door would hold it. */
export function setRecordPath(set: SetFolder): string {
  const file = inSet(set, join(set.dir, "set.json"));
  const real = existsSync(file) ? realpathSync(file) : file;
  if (engineRecordAt(real.split(sep), true) !== "place-set") throw new Error(`${set.shown} is kept through a link, in a folder that is no set's: what it says is anyone's to write there, so nothing is asked for by it. Keep it in the \`sets\` of a place`);
  return file;
}

/** What the text of a set.json says; refused in words when it is not what these tools write. */
function recordOf({ shown }: SetFolder, text: string): LocationSetRecord {
  const isMapping = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const has = (value: unknown, ...names: string[]): boolean => isMapping(value) && names.every((name) => typeof value[name] === "string" && value[name] !== "");
  let doc: LocationSetRecord | null = null;
  try {
    doc = JSON.parse(text) as LocationSetRecord;
  } catch { /* said below */ }
  const isWhole = doc !== null && isMapping(doc) && has(doc, "size") && Array.isArray(doc.pictures) && doc.pictures.every((picture) => has(picture, "file", "sha256"))
    && (doc.posed === undefined || has(doc.posed, "operationId")) && isMapping(doc.views) && Object.values(doc.views).every((views) => has(views, "operationId", "dir"))
    && [doc.splats, doc.meshes].every((made) => isMapping(made) && Object.values(made).every((one) => has(one, "operationId", "file")));
  if (!isWhole) {
    throw new Error(`${shown}/set.json is not the record of a set, as these tools write it. It was left as it is, and nothing was asked for. Nothing makes it again: a person mends it on the disk, or starts another set, where each step is paid again`);
  }
  return doc!;
}

/** The text of a file of the set; none, which is no record, for a folder, a pipe or one that is too long. */
function textIn(file: string): string {
  try {
    return readRegularFileSync(file, { maxBytes: LONGEST }).toString("utf-8");
  } catch (error) {
    if (["NOT_A_REGULAR_FILE", "FILE_TOO_LARGE"].includes((error as { code?: string }).code ?? "")) return "";
    throw error;
  }
}

export function readSetRecord(set: SetFolder): LocationSetRecord | null {
  const file = setRecordPath(set);
  return lstatSync(file, { throwIfNoEntry: false }) ? recordOf(set, textIn(file)) : null;
}

/**
 * Change the record as it is on disk now, not as it was when a step began: a
 * step waits for minutes, and another may have written its own result
 * meanwhile. `started` where there is none yet. One that cannot be read is left.
 */
export async function changeSetRecord(set: SetFolder, started: LocationSetRecord, change: (record: LocationSetRecord) => void): Promise<void> {
  await withLibraryLocks(set.libraryRoot, [setRecordPath(set)], async (held) => {
    const record = readSetRecord(set) ?? structuredClone(started);
    change(record);
    await held.check();
    await atTheDoors(set.libraryRoot, () => putFile(setRecordPath(set), `${JSON.stringify(record, null, 2)}\n`, { own: "place-set" }));
  });
}

/** What a step made, when its file is there: one that was taken away since may be made again. */
export function madeIn(set: SetFolder, record: LocationSetRecord | null, step: string): boolean {
  const isThere = (...names: string[]): boolean => existsSync(join(set.dir, ...names));
  if (!record) return false;
  if (step === "pose") return record.posed !== undefined && isThere("posed.json");
  const [, kind, name] = /^(views|splat|mesh)-(.+)$/.exec(step) ?? [];
  if (kind === "views") return record.views[name!] !== undefined && isThere("views", name!, "views.json");
  const made = kind === "splat" ? record.splats[name as SplatQuality] : kind === "mesh" ? record.meshes[name!] : undefined;
  return made !== undefined && isThere(made.file);
}

/** What the file with a step's frames is known by. */
export const framesHash = (text: string): FramesRecord => ({ framesSha256: sha256(text) });

/** The frames a step returned, as they were kept: a later step is asked for by them, so a file that is another is refused. */
export function framesIn<T>(set: SetFolder, kept: FramesRecord | undefined, file: string): T[] {
  const text = textIn(inSet(set, join(set.dir, file)));
  if (kept?.framesSha256 !== undefined && kept.framesSha256 !== sha256(text)) {
    throw new Error(`${set.shown}/${file} is not as it was kept, and what is asked for next is made from it: nothing was asked for. Put back the version that was, which the history of the files has`);
  }
  let frames: unknown;
  try {
    frames = (JSON.parse(text) as { frames?: unknown }).frames;
  } catch { /* said below */ }
  if (!Array.isArray(frames)) throw new Error(`${set.shown}/${file} holds no frames: nothing was asked for. Put back an earlier version of it`);
  return frames as T[];
}
