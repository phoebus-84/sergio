// Prepared machine images belong to the installation (ADR-0060): an AWS AMI
// exists in one account and one region, a registry image in one account, so
// another installation can never use ours. A rented machine whose `image` is
// absent or "auto" starts from the image this installation recorded for its
// provider, place and recipe; without one, from the provider's base image,
// and the role installs at start (slower, never blocked).
//
// The record lives in the library's dot folder (the caller names the file,
// e.g. <library>/.render/images.json). Each image carries the fingerprint of
// what it installed, so a caller can tell when it no longer matches. An image
// no start uses any more (replaced, or made by a build that stopped) stays in
// the file's `retired` list until its deletion is confirmed, so an image that
// may still bill is never out of the record.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { MachineError } from "./errors.js";
import { withFileLock, writeWhole } from "./file-lock.js";

export interface ImageRecord {
  /** The provider: "aws", "runpod", … */
  provider: string;
  /** Where the image exists: an AWS region, a registry. */
  place: string;
  /** What it has installed: a role ("remotion") or a recipe's name. */
  recipe: string;
  /** The provider's id for it: ami-…, a registry reference. */
  image: string;
  /** The fingerprint of what it installed (see `fingerprint`). */
  fingerprint: string;
  /** When it was built (ISO time). */
  built: string;
  /** The account it belongs to, when the provider has one. */
  account?: string;
  /** What building it cost, in dollars. */
  cost?: number;
  /** The commit of the code it installed, when the builder was told. */
  commit?: string;
  /** Its disk in GB, as the provider reports it: the most its snapshot bills each month. */
  sizeGb?: number;
  /**
   * Its snapshots (AWS), recorded before the image is deregistered: a snapshot
   * whose delete failed still bills, and is found and deleted on a later
   * pass even once the image is gone.
   */
  snapshots?: string[];
  note?: string;
}

/**
 * An image no start uses any more that may still exist (and bill its
 * snapshots): kept in the record until its deletion is confirmed, so it can
 * always be found and deleted later.
 */
export interface RetiredImage extends ImageRecord {
  /** When it was retired (ISO time). */
  retired: string;
  /** replaced: a newer build took its place; unfinished: a build made it and stopped before it was recorded. */
  why: "replaced" | "unfinished";
  /** Why it is not deleted yet, when a deletion was tried. */
  problem?: string;
  /** Kept on purpose (a build told `deleteReplaced: false`): `deleteRetiredImages` leaves it unless told `includeKept`. */
  kept?: true;
  /**
   * For an unfinished image: the lease file of the builder making it. While
   * that file exists its build may still be running, and the image is left
   * alone; it goes once the builder is stopped.
   */
  building?: string;
}

export interface ImagesFile {
  version: 1;
  images: ImageRecord[];
  /** Images to delete: retired, and not yet shown deleted. */
  retired?: RetiredImage[];
}

/** Where an image is used from, as a start reports it. */
export type ImageSource = "declared" | "recorded" | "base";

export interface ChosenImage {
  id: string;
  source: ImageSource;
  /** For a recorded image: the fingerprint it was built with. */
  fingerprint?: string;
}

/** A stable fingerprint of an install recipe: its files' contents (and any extra words), in order. */
export function fingerprint(parts: (string | Buffer)[]): string {
  const hash = createHash("sha256");
  for (const p of parts) {
    const bytes = typeof p === "string" ? Buffer.from(p, "utf-8") : p;
    hash.update(`${bytes.length}:`);
    hash.update(bytes);
  }
  return `sha256:${hash.digest("hex")}`;
}

/** The images an installation recorded, and those it retired; none when the file is missing. */
export function readImagesFile(file: string): ImagesFile {
  if (!existsSync(file)) return { version: 1, images: [], retired: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf-8"));
  } catch (e) {
    throw new MachineError("bad-images-file", `${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const body = value as Partial<ImagesFile> | null;
  const images = body?.images;
  if (!Array.isArray(images)) throw new MachineError("bad-images-file", `${file}: no "images" list`);
  const retired = body?.retired ?? [];
  if (!Array.isArray(retired)) throw new MachineError("bad-images-file", `${file}: "retired" is not a list`);
  const problems: string[] = [];
  const check = (list: unknown[], name: string) => list.forEach((item, i) => {
    const r = item as Record<string, unknown> | null;
    for (const k of ["provider", "place", "recipe", "image", "fingerprint", "built"]) {
      if (typeof r?.[k] !== "string" || !(r[k] as string).trim()) problems.push(`${name}[${i}].${k}: required`);
    }
  });
  check(images, "images");
  check(retired, "retired");
  if (problems.length > 0) throw new MachineError("bad-images-file", `${file} is not valid: ${problems.join("; ")}`);
  return { version: 1, images: images as ImageRecord[], retired: retired as RetiredImage[] };
}

/** The images an installation recorded; none when the file is missing. */
export function readImages(file: string): ImageRecord[] {
  return readImagesFile(file).images;
}

/** The images retired and not yet shown deleted. */
export function readRetiredImages(file: string): RetiredImage[] {
  return readImagesFile(file).retired ?? [];
}

/** Writes the record whole; only inside `withFileLock(file, …)`, around the read it changes. */
function writeImagesFile(file: string, body: ImagesFile): void {
  const next: ImagesFile = { version: 1, images: body.images, ...(body.retired && body.retired.length > 0 ? { retired: body.retired } : {}) };
  writeWhole(file, `${JSON.stringify(next, null, 2)}\n`);
}

const sameKey = (a: Pick<ImageRecord, "provider" | "place" | "recipe">, b: Pick<ImageRecord, "provider" | "place" | "recipe">) =>
  a.provider === b.provider && a.place === b.place && a.recipe === b.recipe;

const sameImage = (a: Pick<ImageRecord, "provider" | "place" | "image">, b: Pick<ImageRecord, "provider" | "place" | "image">) =>
  a.provider === b.provider && a.place === b.place && a.image === b.image;

export function findImage(records: ImageRecord[], key: Pick<ImageRecord, "provider" | "place" | "recipe">): ImageRecord | undefined {
  return records.find((r) => sameKey(r, key));
}

/**
 * Records an image, replacing the one of the same provider, place and recipe,
 * in one write. The one replaced (another image) moves to the retired list,
 * where it stays until `forgetRetiredImage` says it is deleted; the image
 * recorded leaves that list. Returns the one replaced, to delete.
 */
export function recordImage(file: string, record: ImageRecord, now = Date.now): ImageRecord | undefined {
  return withFileLock(file, () => {
    const body = readImagesFile(file);
    const old = findImage(body.images, record);
    let retired = (body.retired ?? []).filter((r) => !sameImage(r, record));
    if (old && !sameImage(old, record)) {
      retired = [...retired.filter((r) => !sameImage(r, old)), { ...old, retired: new Date(now()).toISOString(), why: "replaced" }];
    }
    writeImagesFile(file, { version: 1, images: [...body.images.filter((r) => !sameKey(r, record)), record], retired });
    return old;
  });
}

/** Adds an image to the retired list (or updates its entry, e.g. with why it is not deleted yet). */
export function retireImage(
  file: string,
  record: ImageRecord,
  why: RetiredImage["why"],
  options: { problem?: string; now?: () => number; kept?: boolean; building?: string } = {},
): RetiredImage {
  return withFileLock(file, () => {
    const body = readImagesFile(file);
    const before = (body.retired ?? []).find((r) => sameImage(r, record));
    const { retired: _r, why: _w, problem: _p, kept: _k, building: _b, ...plain } = record as RetiredImage;
    const building = options.building ?? before?.building;
    // kept once, kept until told otherwise
    const kept = options.kept ?? before?.kept === true;
    // snapshots once recorded are never dropped: they may still bill
    const snapshots = [...new Set([...(before?.snapshots ?? []), ...(plain.snapshots ?? [])])];
    const entry: RetiredImage = {
      ...plain,
      ...(snapshots.length > 0 ? { snapshots } : {}),
      retired: before?.retired ?? new Date((options.now ?? Date.now)()).toISOString(),
      why: before?.why ?? why,
      ...(options.problem ? { problem: options.problem } : {}),
      ...(kept ? { kept: true as const } : {}),
      ...(building ? { building } : {}),
    };
    writeImagesFile(file, { version: 1, images: body.images, retired: [...(body.retired ?? []).filter((r) => !sameImage(r, record)), entry] });
    return entry;
  });
}

/** Takes an image off the retired list, once it is shown deleted. */
export function forgetRetiredImage(file: string, image: Pick<ImageRecord, "provider" | "place" | "image">): void {
  withFileLock(file, () => {
    const body = readImagesFile(file);
    const retired = body.retired ?? [];
    if (!retired.some((r) => sameImage(r, image))) return;
    writeImagesFile(file, { version: 1, images: body.images, retired: retired.filter((r) => !sameImage(r, image)) });
  });
}

/** Whether a block's `image` names an image itself, or asks for this installation's ("auto", absent). */
export function asksForRecordedImage(image: unknown): boolean {
  return image === undefined || image === "auto";
}

/**
 * This computer's installation id: made once and kept in the user's state
 * directory ($XDG_STATE_HOME/sergio/installation, else
 * ~/.local/state/sergio/installation), outside any library, since a library
 * may be synced between computers. Every image a build makes is tagged with
 * it, and only an image with this computer's tag is ever deleted here: two
 * installations on one cloud account never delete each other's images.
 */
export function installationId(options: { env?: NodeJS.ProcessEnv; home?: string } = {}): string {
  const env = options.env ?? process.env;
  const state = env.XDG_STATE_HOME || path.join(options.home ?? homedir(), ".local", "state");
  const file = path.join(state, "sergio", "installation");
  const read = () => (existsSync(file) ? readFileSync(file, "utf-8").trim() : "");
  const known = read();
  if (known) return known;
  mkdirSync(path.dirname(file), { recursive: true });
  // written whole, then linked in place: a reader never sees it half made, and of two processes the first one's id holds
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${randomUUID()}\n`);
  try {
    linkSync(temp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    rmSync(temp, { force: true });
  }
  return read();
}
