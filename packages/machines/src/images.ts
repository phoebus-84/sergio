// Prepared machine images belong to the installation (ADR-0057): an AWS AMI
// exists in one account and one region, a registry image in one account, so
// another installation can never use ours. A rented machine whose `image` is
// absent or "auto" starts from the image this installation recorded for its
// provider, place and recipe; without one, from the provider's base image,
// and the role installs at start (slower, never blocked).
//
// The record lives in the library's dot folder (the caller names the file,
// e.g. <library>/.render/images.json). Each image carries the fingerprint of
// what it installed, so a caller can tell when it no longer matches.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MachineError } from "./errors.js";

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
  note?: string;
}

export interface ImagesFile {
  version: 1;
  images: ImageRecord[];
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

/** The images an installation recorded; none when the file is missing. */
export function readImages(file: string): ImageRecord[] {
  if (!existsSync(file)) return [];
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf-8"));
  } catch (e) {
    throw new MachineError("bad-images-file", `${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const images = (value as Partial<ImagesFile> | null)?.images;
  if (!Array.isArray(images)) throw new MachineError("bad-images-file", `${file}: no "images" list`);
  const problems: string[] = [];
  (images as unknown[]).forEach((item, i) => {
    const r = item as Record<string, unknown> | null;
    for (const k of ["provider", "place", "recipe", "image", "fingerprint", "built"]) {
      if (typeof r?.[k] !== "string" || !(r[k] as string).trim()) problems.push(`images[${i}].${k}: required`);
    }
  });
  if (problems.length > 0) throw new MachineError("bad-images-file", `${file} is not valid: ${problems.join("; ")}`);
  return images as ImageRecord[];
}

const sameKey = (a: Pick<ImageRecord, "provider" | "place" | "recipe">, b: Pick<ImageRecord, "provider" | "place" | "recipe">) =>
  a.provider === b.provider && a.place === b.place && a.recipe === b.recipe;

export function findImage(records: ImageRecord[], key: Pick<ImageRecord, "provider" | "place" | "recipe">): ImageRecord | undefined {
  return records.find((r) => sameKey(r, key));
}

/** Records an image, replacing the one of the same provider, place and recipe. Returns the one replaced, to delete. */
export function recordImage(file: string, record: ImageRecord): ImageRecord | undefined {
  const records = readImages(file);
  const old = findImage(records, record);
  const next: ImagesFile = { version: 1, images: [...records.filter((r) => !sameKey(r, record)), record] };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return old;
}

/** Whether a block's `image` names an image itself, or asks for this installation's ("auto", absent). */
export function asksForRecordedImage(image: unknown): boolean {
  return image === undefined || image === "auto";
}
