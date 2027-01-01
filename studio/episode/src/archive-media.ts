// Archive and stock media in a workspace (avg-fe8.2): an episode or, later, a
// channel source. A fetched file lands in assets/images, assets/video,
// assets/sounds, assets/animations (inert Lottie JSON) or assets/fonts as <name>.<ext>, with <name>.source.json beside it naming its
// provider, item, licence and credit; the provider's response is kept in
// artifacts/provenance/<sha256>.json as evidence; ATTRIBUTIONS.md is made
// again from every record. checkProvenance says when any of it no longer holds.

import { fileInput } from "@av/media-input";
import { ffprobeOf } from "@av/media-input/programs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { mediaPath, verifyMediaEvidence } from "./media-integrity.js";
import { ArchiveError, type Archive, type LicencePolicy, type MediaType, type Quality } from "@av/archive-media";
import {
  ATTRIBUTIONS_FILE, EVIDENCE_DIR, PROVENANCE_SUFFIX, renderAttributions, validateMediaProvenance, type MediaProvenance,
} from "@studio/contracts/src/media-provenance.mjs";
import { placeAsked, putFile, putMade, takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { orKept } from "./or-kept.js";
import { reportMaking } from "@studio/contracts/src/write-ledger.mjs";
import { notWritable } from "./inside.js";
import { readHeldSync, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export const MEDIA_DIRS: Record<MediaType, string> = {
  image: "assets/images", video: "assets/video", audio: "assets/sounds", animation: "assets/animations", font: "assets/fonts",
};
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const sha256 = (bytes: Buffer | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

export interface FetchIntoWorkspace {
  archive: Archive;
  provider: string;
  id: string;
  /** The asset id: the file's name without extension. */
  name: string;
  policy?: LicencePolicy;
  quality?: Quality;
  maxBytes?: number;
  /** Provider rendition id, as advertised by search. */
  rendition?: string;
  /** Replace a file of that name already fetched. */
  replace?: boolean;
  /** Ends the fetch; nothing is put in the workspace. */
  signal?: AbortSignal;
}

/** Files in the medium's folder whose name, without extension, is `name`. */
function namesakes(dir: string, name: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => !f.startsWith(".") && !f.endsWith(".json") && f.slice(0, f.lastIndexOf(".") > 0 ? f.lastIndexOf(".") : f.length).toLowerCase() === name.toLowerCase());
}

/**
 * Fetch one archive item into the workspace, with its record and evidence,
 * and write ATTRIBUTIONS.md again. Refuses a name already taken (unless
 * `replace`), a licence the policy does not allow, a file below the quality.
 */
export async function fetchIntoWorkspace(workspaceDir: string, options: FetchIntoWorkspace): Promise<{ record: MediaProvenance; path: string; recordPath: string; leftOut?: string[] }> {
  if (!NAME.test(options.name)) throw new ArchiveError("bad-response", `"${options.name}" is not an asset id (letters, digits, _ and -; at most 64)`);
  const here = folderNow(workspaceDir);
  const item = await options.archive.item(options.provider, options.id);
  const selectedRendition = options.rendition ? item.renditions?.find((rendition) => rendition.id === options.rendition) : undefined;
  const folder = MEDIA_DIRS[selectedRendition?.mediaType ?? item.mediaType];
  const dir = join(workspaceDir, folder);
  // Where it writes, before the archive is asked for the file (ADR-0104).
  for (const one of [folder, EVIDENCE_DIR]) {
    const refused = notWritable(workspaceDir, join(workspaceDir, one));
    if (refused) throw new ArchiveError("bad-response", refused);
  }
  const taken = namesakes(dir, options.name);
  if (taken.length > 0 && !options.replace) {
    throw new ArchiveError("bad-response", `${folder} already has ${taken.join(", ")}: choose another name, or replace it`);
  }
  // Only what the archive brought may be replaced: a file without its record is someone's own.
  const previous = existsSync(join(dir, `${options.name}${PROVENANCE_SUFFIX}`))
    ? (JSON.parse(readHeldTextSync("record", join(dir, `${options.name}${PROVENANCE_SUFFIX}`))) as { file?: { path?: string } })
    : null;
  const own = taken.filter((f) => previous?.file?.path !== `${folder}/${f}`);
  if (own.length > 0) {
    throw new ArchiveError("bad-response", `${folder}/${own.join(", ")} is not from the archive (no record names it): it is never replaced; choose another name`);
  }
  // Fetched aside, then put in place: a refusal leaves the workspace as it was.
  const staging = join(dir, `.fetch-${options.name}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    const got = await reportMaking(staging, () => options.archive.fetch(options.provider, options.id, {
      dir: staging, name: options.name,
      ...(options.policy ? { policy: options.policy } : {}), ...(options.quality ? { quality: options.quality } : {}), ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
      ...(options.rendition ? { rendition: options.rendition } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      probe: async (file) => probeMedia(file),
    }));
    const fileName = got.file.slice(staging.length + 1);
    const evidenceText = `${JSON.stringify(got.item.raw, null, 2)}\n`;
    const evidenceHash = sha256(evidenceText);
    const evidencePath = `${EVIDENCE_DIR}/${evidenceHash.slice("sha256:".length)}.json`;
    const record: MediaProvenance = {
      apiVersion: "studio.video/v1alpha1",
      kind: "MediaProvenance",
      file: {
        path: `${folder}/${fileName}`, hash: got.sha256, bytes: got.bytes, mime: got.mime,
        ...(got.width ? { width: got.width } : {}), ...(got.height ? { height: got.height } : {}),
        ...(got.durationSeconds ? { durationSeconds: got.durationSeconds } : {}),
      },
      provider: { id: got.item.provider, label: options.archive.providers().find((p) => p.id === got.item.provider)?.label ?? got.item.provider },
      item: {
        id: got.item.id, title: got.item.title,
        ...(got.item.creator ? { creator: got.item.creator } : {}), ...(got.item.date ? { date: got.item.date } : {}),
        ...(got.item.institution ? { institution: got.item.institution } : {}),
        landingUrl: got.item.landingUrl, fileUrl: got.item.fileUrl, ...(got.item.rendition ? { rendition: got.item.rendition } : {}),
      },
      licence: {
        id: got.item.licence.id, ...(got.item.licence.basis ? { basis: got.item.licence.basis } : {}),
        ...(got.item.licence.url ? { url: got.item.licence.url } : {}),
        attributionRequired: got.item.licence.attributionRequired, statement: got.item.licence.statement,
      },
      attribution: got.item.attribution,
      retrievedAt: got.retrievedAt,
      evidence: { path: evidencePath, hash: evidenceHash },
    };
    const problems = validateMediaProvenance(record);
    if (problems.length > 0) throw new ArchiveError("bad-response", `the provider's record does not make a valid provenance: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
    const recordPath = `${folder}/${options.name}${PROVENANCE_SUFFIX}`;
    // Looked at now, not when the file was asked for: it may have taken a while to come.
    const recordText = `${JSON.stringify(record, null, 2)}\n`;
    await orKept(here, workspaceDir, [{ path: record.file.path, temporary: got.file }, { path: recordPath, content: recordText }, { path: evidencePath, content: evidenceText }], () => {
      // Each is asked for before the first is written.
      for (const file of [evidencePath, recordPath, record.file.path, ATTRIBUTIONS_FILE]) placeAsked(join(workspaceDir, file));
      putFile(join(workspaceDir, evidencePath), evidenceText);
      // The new file and its record first; the old one goes only once they are in place.
      putMade(got.file, join(dir, fileName));
      putFile(join(workspaceDir, recordPath), recordText);
      for (const old of taken) if (old !== fileName) takeAway(join(dir, old));
      writeAttributions(workspaceDir);
    });
    return { record, path: record.file.path, recordPath, ...(got.leftOut ? { leftOut: got.leftOut } : {}) };
  } finally {
    rmSync(staging, { recursive: true, force: true });
    // The unit is elsewhere by now: what the fetch made again where it was, with nothing in it, goes.
    if (!here.isStill()) for (let at = dir; at !== dirname(workspaceDir) && emptied(at); at = dirname(at));
  }
}

/** Remove a folder with nothing in it. False when it holds something, or is not there. */
function emptied(dir: string): boolean {
  try {
    rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

/** A video's or a sound's size and length, by ffprobe; null when it cannot say. */
export function probeMedia(file: string): { width?: number; height?: number; durationSeconds?: number } | null {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const run = spawnSync(ffprobeOf(), ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", ...fileInput(file)], { encoding: "utf-8", timeout: 30_000 });
  if (run.status !== 0 || !run.stdout) return null;
  try {
    const info = JSON.parse(run.stdout) as { streams?: { codec_type?: string; width?: number; height?: number }[]; format?: { duration?: string } };
    const video = info.streams?.find((s) => s.codec_type === "video" && s.width && s.height);
    const duration = Number(info.format?.duration);
    return {
      ...(video ? { width: video.width!, height: video.height! } : {}),
      ...(Number.isFinite(duration) && duration > 0 ? { durationSeconds: duration } : {}),
    };
  } catch {
    return null;
  }
}

/** Every provenance record of the workspace, by its path; unreadable ones as problems. */
export function readProvenance(workspaceDir: string): { records: { path: string; record: MediaProvenance }[]; problems: { path: string; message: string }[] } {
  const records: { path: string; record: MediaProvenance }[] = [];
  const problems: { path: string; message: string }[] = [];
  for (const folder of Object.values(MEDIA_DIRS)) {
    const dir = join(workspaceDir, folder);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((n) => n.endsWith(PROVENANCE_SUFFIX)).sort()) {
      const path = `${folder}/${name}`;
      try {
        const doc = JSON.parse(readHeldTextSync("record", mediaPath(workspaceDir, path)));
        const shape = validateMediaProvenance(doc);
        if (shape.length > 0) problems.push({ path, message: shape.map((p) => `${p.path} ${p.message}`).join("; ") });
        else records.push({ path, record: doc });
      } catch (error) {
        problems.push({ path, message: `not JSON: ${(error as Error).message}` });
      }
    }
  }
  return { records, problems };
}

/** ATTRIBUTIONS.md again, from every valid record. Returns its path, relative to the workspace. */
export function writeAttributions(workspaceDir: string): string {
  const { records } = readProvenance(workspaceDir);
  const file = join(workspaceDir, ATTRIBUTIONS_FILE);
  putFile(file, renderAttributions(records.map((r) => r.record)));
  return ATTRIBUTIONS_FILE;
}

/**
 * Does every archive file still hold: its record valid, its bytes the ones
 * fetched, its evidence there and unchanged, ATTRIBUTIONS.md current?
 */
export function checkProvenance(workspaceDir: string): { ok: boolean; files: number; problems: { path: string; message: string }[] } {
  const { records, problems } = readProvenance(workspaceDir);
  for (const { path, record } of records) {
    try {
      const file = mediaPath(workspaceDir, record.file.path);
      if (!existsSync(file)) problems.push({ path: record.file.path, message: `named by ${path}, but missing` });
      else if (sha256(readHeldSync("media", file)) !== record.file.hash) problems.push({ path: record.file.path, message: `not the file fetched (${path} names another hash)` });
      const evidence = mediaPath(workspaceDir, record.evidence.path);
      if (!existsSync(evidence)) problems.push({ path: record.evidence.path, message: `the evidence ${path} names is missing` });
      else {
        const text = readHeldTextSync("record", evidence);
        if (sha256(text) !== record.evidence.hash) problems.push({ path: record.evidence.path, message: "the evidence changed since it was fetched" });
        else verifyMediaEvidence(record, text);
      }
    } catch (error) { problems.push({ path, message: error instanceof Error ? error.message : String(error) }); }
  }
  const attributions = join(workspaceDir, ATTRIBUTIONS_FILE);
  const expected = renderAttributions(records.map((r) => r.record));
  if (records.length > 0 && (!existsSync(attributions) || readHeldTextSync("record", attributions) !== expected)) {
    problems.push({ path: ATTRIBUTIONS_FILE, message: "not current: make it again from the records" });
  }
  return { ok: problems.length === 0, files: records.length, problems };
}
