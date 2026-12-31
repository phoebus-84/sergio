// ---------------------------------------------------------------------------
// The places of a channel and of a series (ADR-0133)
// ---------------------------------------------------------------------------
// `locations/<id>/location.yaml` in the folder of a channel or of one of its
// series. A series looks for a place in itself and then in its channel, and the
// nearest that can be used is taken whole: the two are never merged. Which that
// is, is said once (`judgePlaces`), of what somebody read in their own way: the
// agent's tools through `readPlace`, the gateway through its held reading.
//
// What a change makes of a record (`newPlace`, `patchedPlace`) reads no file,
// and one function writes it (`writePlace`), as history keeps a change of files,
// whoever asks. No link is followed below the level's own folder, to read or to
// write. A film's places have no record, and nothing here is of a film.
// ---------------------------------------------------------------------------

import { isUtf8 } from "node:buffer";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { whoAsks } from "@studio/contracts/src/doors.mjs";
import { revisionOf, writeFiles, type FileRefusal } from "@studio/contracts/src/file-history.mjs";
import { LOCATIONS_DIR, PLACE_MANIFEST, placePath, projectKind } from "@studio/contracts/src/layout.mjs";
import { PLACE_API_VERSION, isPlaceId, validatePlace, type Place, type PlacePicture } from "@studio/contracts/src/place.mjs";
import { readCheckedFile } from "@studio/contracts/src/read-checked.mjs";
import { newStepId } from "@studio/contracts/src/step-id.mjs";
import type { CastBy } from "./casting.js";
import { serializeYaml, type Problem } from "./characters.js";
import { ownerDir, ownerLabel, type Owner } from "./owners.js";
import { LONGEST } from "./record-reader.js";

export type { Place, PlacePicture } from "@studio/contracts/src/place.mjs";

export class PlaceError extends Error {
  constructor(message: string, readonly code: string, readonly problems: readonly Problem[] = []) {
    super(message);
    this.name = "PlaceError";
  }
}

/** A channel, or one of its series. */
export interface PlaceLevel { channel: string; series?: string | undefined }

/** The level itself, as an owner. */
export const placeOwner = ({ channel, series }: PlaceLevel): Owner => (series === undefined ? [channel] : [channel, series]);

/** Where a level looks for a place, the nearest first: a series in itself and then in its channel. A film has none so: refused. */
export function placeOwners(root: string, level: PlaceLevel): Owner[] {
  if (projectKind(root, level.channel) === "film") {
    throw new PlaceError(`${level.channel} is a film: its places are its own, a text in locations/<name>.md and their sets, and have no record`, "a-film");
  }
  return level.series === undefined ? [[level.channel]] : [[level.channel, level.series], [level.channel]];
}

const levelOf = (owner: Owner): PlaceLevel => ({ channel: owner[0], ...(owner.length === 2 ? { series: owner[1] } : {}) });

export function assertPlaceId(id: unknown): asserts id is string {
  if (!isPlaceId(id)) throw new PlaceError(`a place's id ${JSON.stringify(String(id).slice(0, 80))} must be lowercase letters, digits and single hyphens, at most 64 characters`, "bad-slug");
}

// ── What is read of one, and which is used ──────────────────────────────────

/** A place's record as somebody read it. `not-read`: something is there, and what it says is not known. */
export type PlaceRead =
  | { state: "usable"; place: Place; revision: string }
  | { state: "broken"; revision: string; problems: readonly Problem[] }
  | { state: "not-read"; revision: null; problem: Problem };

/** What the text of a location.yaml in the folder `id` says, for whoever read it in its own way; `read`, a reading of YAML that gives what `parse` does. */
export function placeFrom(id: string, text: () => string, read: (text: string) => unknown = parse): { place: Place | null; problems: Problem[] } {
  let doc: unknown;
  try {
    doc = read(text());
  } catch (error) {
    return { place: null, problems: [{ code: "yaml", path: "$", message: `${PLACE_MANIFEST} is not YAML: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  const problems = validatePlace(doc);
  if (problems.length === 0 && (doc as Place).id !== id) problems.push({ code: "id-mismatch", path: "$.id", message: `the folder is ${id} and the record says ${(doc as Place).id}` });
  return { place: problems.length === 0 ? (doc as Place) : null, problems };
}

/** What is said of a record with a byte that is no text's: it is not used, since written again it would lose it. */
export const PLACE_DAMAGED: Problem = { code: "unreadable", path: "$", message: `${PLACE_MANIFEST} has a byte that is not UTF-8: mend it by hand` };

/** One place of an id that a level sees. `hides` and `instead` are places in the list of owners that were asked. */
export interface JudgedPlace<T> {
  owner: number;
  read: T;
  /** Of the one that is used: the first further up of the same id, which it is seen in place of, whole. */
  hides: number | null;
  /** Of a broken one: the one that is used while it is; null when none is, or it is not known. */
  instead: number | null;
}

/**
 * Of the places of one id, as each owner has it (the nearest first; null for
 * none), which is used and which a level sees. The nearest that can be used is
 * taken whole, a broken one is passed over, and past one that was not read
 * nothing is known: it may be the one. `used`: that one's place in the list;
 * null for none, `"unknown"` when it cannot be told.
 */
export function judgePlaces<T extends { state: PlaceRead["state"] }>(reads: readonly (T | null)[]): { used: number | null | "unknown"; seen: JudgedPlace<T>[] } {
  const first = reads.findIndex((read) => read !== null && read.state !== "broken");
  const used = first < 0 ? null : reads[first]!.state === "usable" ? first : "unknown";
  const seen = reads.flatMap((read, owner): JudgedPlace<T>[] => {
    if (read === null || (typeof used === "number" && owner > used)) return [];
    const above = reads.findIndex((other, at) => at > owner && other !== null);
    return [{ owner, read, hides: owner === used && above >= 0 ? above : null, instead: read.state === "broken" && typeof used === "number" ? used : null }];
  });
  return { used, seen };
}

/** A place's record as it is on disk, no link followed below the owner's folder; null where there is none. */
export async function readPlace(root: string, owner: Owner, id: string): Promise<PlaceRead | null> {
  assertPlaceId(id);
  const level = await realpath(ownerDir(root, owner));
  const names = [LOCATIONS_DIR, id, PLACE_MANIFEST];
  const notRead = (code: string, path: string, message: string): PlaceRead => ({ state: "not-read", revision: null, problem: { code, path, message } });
  let long = 0;
  for (let much = 1; much <= names.length; much += 1) {
    const at = names.slice(0, much).join("/");
    let entry;
    try {
      entry = await lstat(join(level, at));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? null : notRead("unreadable", at, `${at} could not be looked at (${code ?? "unknown"})`);
    }
    if (entry.isSymbolicLink()) return notRead("link", at, `${at} is a symbolic link: it is not followed, and nothing in it is read`);
    long = entry.size;
    if (much < names.length ? !entry.isDirectory() : !entry.isFile()) return much < names.length ? null : notRead("not-regular", at, `${at} is not a regular file`);
  }
  const path = names.join("/");
  if (long > LONGEST) return notRead("too-large", path, `${path} is ${long} bytes: a record is read up to ${LONGEST}`);
  let bytes: Buffer;
  try {
    bytes = await readCheckedFile(level, join(level, path), { maxBytes: LONGEST });
  } catch {
    // What the system says names the machine's own path.
    return notRead("unreadable", path, `${path} could not be read`);
  }
  return placeRead(bytes, placeFrom(id, () => bytes.toString("utf-8")));
}

/** A record that was read from `bytes`, as it is judged. */
export function placeRead(bytes: Buffer, { place, problems }: { place: Place | null; problems: readonly Problem[] }): PlaceRead {
  const revision = revisionOf(bytes);
  if (!isUtf8(bytes)) return { state: "broken", revision, problems: [PLACE_DAMAGED] };
  return place ? { state: "usable", revision, place } : { state: "broken", revision, problems };
}

export interface FoundPlace { owner: Owner; place: Place; /** Its folder. */ dir: string }

/** The place a level means by an id: a series' own, whole, and else its channel's. */
export async function findPlace(root: string, level: PlaceLevel, id: string): Promise<FoundPlace | { missing: string }> {
  assertPlaceId(id);
  const owners = placeOwners(root, level);
  const reads = await Promise.all(owners.map((owner) => readPlace(root, owner, id)));
  const { used } = judgePlaces(reads);
  for (const [i, read] of reads.entries()) {
    if (used === "unknown" && read?.state === "not-read") return { missing: `which place "${id}" is, is not known: in ${ownerLabel(owners[i]!)}, ${read.problem.message}` };
    if (used === i && read?.state === "usable") return { owner: owners[i]!, place: read.place, dir: placePath(root, levelOf(owners[i]!), id) };
  }
  for (const [i, read] of reads.entries()) if (read?.state === "broken") return { missing: cannotRead(owners[i]!, id, read.problems) };
  return { missing: `there is no place "${id}" in ${owners.map(ownerLabel).join(" or ")}` };
}

export type SeenOnDisk = Omit<JudgedPlace<PlaceRead>, "owner" | "hides" | "instead"> & { id: string; owner: Owner; hides: Owner | null; instead: Owner | null };

/** The places a level sees, as they are on disk: its own by id, then its channel's. `unread`: a folder of places that could not be listed. */
export async function listPlaces(root: string, level: PlaceLevel): Promise<{ places: SeenOnDisk[]; unread: string[] }> {
  const owners = placeOwners(root, level);
  const unread: string[] = [];
  const idsOf = async (owner: Owner): Promise<string[]> => {
    const dir = join(await realpath(ownerDir(root, owner)), LOCATIONS_DIR);
    const said = `${ownerLabel(owner)}/${LOCATIONS_DIR}`;
    const entry = await lstat(dir).catch(() => null);
    if (!entry) return [];
    if (!entry.isDirectory()) {
      unread.push(`${said} is ${entry.isSymbolicLink() ? "a symbolic link: it is not followed" : "not a folder"}`);
      return [];
    }
    const names = await readdir(dir, { withFileTypes: true }).catch(() => (unread.push(`${said} could not be listed`), []));
    for (const name of names) if (name.isFile() && isPlaceId(name.name)) unread.push(`${said}/${name.name} is a file, where a place's folder would be`);
    return names.filter((name) => isPlaceId(name.name) && !name.isFile()).map(({ name }) => name).sort();
  };
  const ids = await Promise.all(owners.map(idsOf));
  const places: SeenOnDisk[] = [];
  for (const id of new Set(ids.flat())) {
    const reads = await Promise.all(owners.map((owner) => readPlace(root, owner, id)));
    for (const { owner, read, hides, instead } of judgePlaces(reads).seen) {
      places.push({ id, owner: owners[owner]!, read, hides: hides === null ? null : owners[hides]!, instead: instead === null ? null : owners[instead]! });
    }
  }
  const rank = (place: SeenOnDisk): number => owners.findIndex((owner) => ownerLabel(owner) === ownerLabel(place.owner));
  return { places: places.sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1)), unread };
}

// ── What a change makes of one ──────────────────────────────────────────────

export interface PlaceInput { id: string; name: string; text?: string; pictures?: PlacePicture[]; tags?: string[] }
/** What to change: what is not named stays, null takes away. */
export interface PlacePatch { name?: string; text?: string | null; pictures?: PlacePicture[] | null; tags?: string[] | null }

const inWords = (problems: readonly Problem[]): string => problems.map((p) => `${p.path} ${p.message}`).slice(0, 4).join("; ");
const cannotRead = (owner: Owner, id: string, problems: readonly Problem[]): string => `the place ${ownerLabel(owner)}/${id} cannot be used: ${inWords(problems)}`;

/** The record of these fields, each thing said out: a record read may have one thing in two places (a YAML alias), and a text may be empty. */
function recordOf({ id, name, text, pictures, tags, createdAt }: Omit<PlaceInput, "text" | "pictures" | "tags"> & { [K in "text" | "pictures" | "tags"]?: PlaceInput[K] | null } & { createdAt?: string | undefined }): Place {
  const place: Place = {
    apiVersion: PLACE_API_VERSION, kind: "Place", id, name,
    ...(text ? { text } : {}),
    ...(pictures?.length ? { pictures: pictures.map(({ path, note }) => ({ path, ...(note ? { note } : {}) })) } : {}),
    ...(tags?.length ? { tags: [...tags] } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
  const problems = validatePlace(place);
  if (problems.length > 0) throw new PlaceError(`the place was not written: ${inWords(problems)}`, "bad-input", problems);
  return place;
}

/** The record of a new place. */
export function newPlace(input: PlaceInput, now: Date = new Date()): Place {
  assertPlaceId(input.id);
  return recordOf({ ...input, createdAt: now.toISOString() });
}

/** The record with these fields changed. Reads nothing, and writes nothing. */
export const patchedPlace = (place: Place, patch: PlacePatch): Place =>
  recordOf({ ...place, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) } as Parameters<typeof recordOf>[0]);

/** The record of one that is changed; throws for one that is not there, or cannot be used as it is. `above`: whether a level above has one of this id. */
export function usablePlace(owner: Owner, id: string, read: PlaceRead | null, above: boolean): { place: Place; revision: string } {
  if (read === null) {
    throw new PlaceError(`${ownerLabel(owner)} has no place "${id}" of its own${above ? `: it sees ${owner[0]}'s. Change that one there, for every series, or make one of this id here, which is seen in its place` : ""}`, "no-place");
  }
  if (read.state === "not-read") throw new PlaceError(`the place ${ownerLabel(owner)}/${id} was not changed: ${read.problem.message}`, "not-read", [read.problem]);
  if (read.state === "broken") throw new PlaceError(cannotRead(owner, id, read.problems), "invalid-place", read.problems);
  return read;
}

// ── A place, written ────────────────────────────────────────────────────────

type NotWritten = FileRefusal | { outcome: "exists" | "link" | "not-a-folder"; path: string };

/** A place was not written, and is as it was. */
export class PlaceNotWritten extends PlaceError {
  constructor(owner: Owner, id: string, readonly refusal: NotWritten) {
    super(`the place ${ownerLabel(owner)}/${id} was not written: ${whyNot(refusal)}`, CODES[refusal.outcome] ?? "not-written");
    this.name = "PlaceNotWritten";
  }
}
const CODES: Partial<Record<NotWritten["outcome"], string>> = { record: "ENGINE_RECORD", busy: "FILE_BUSY", stale: "stale", outside: "not-read", link: "not-read", "not-a-folder": "not-read", exists: "place-exists" };
function whyNot(refusal: NotWritten): string {
  switch (refusal.outcome) {
    case "stale": return refusal.stale.message;
    case "exists": return "there is one already, and it is not written over: change it, or give the new one another id";
    case "outside": return "a symbolic link leads out of its level";
    case "link": return `${refusal.path} is a symbolic link: no place is written through one`;
    case "not-a-folder": return `${refusal.path} is a file, where a folder should be`;
    case "record": return `it is, or leads to, a record only the engine writes (${refusal.hit.record})`;
    case "busy": return refusal.why ?? "another request or process is changing it: try again";
    default: return `no file can be at ${refusal.path}`;
  }
}

/**
 * Write a place over the one that was read, only while the file is as `read`
 * says, or, with `read` null, only where there is none: what it replaces is kept
 * and the change is a line of the journal of its channel or its series, with who
 * asked. One that says the same is left as it is. Answers the state the file is
 * in; throws PlaceNotWritten.
 */
export async function writePlace(root: string, owner: Owner, read: { place: Place; revision: string } | null, place: Place, by: CastBy = {}): Promise<string> {
  if (read && isDeepStrictEqual(read.place, place)) return read.revision;
  const dir = placePath(root, levelOf(owner), place.id);
  const content = Buffer.from(serializeYaml(place));
  if (content.length > LONGEST) throw new PlaceError(`the place was not written: it would be ${content.length} bytes, over the ${LONGEST} a record is read to`, "bad-input");
  const path = [LOCATIONS_DIR, place.id, PLACE_MANIFEST].join("/");
  const asker = whoAsks();
  /** What is in the way of the record: a link, or a file where a folder should be. */
  const inTheWay = async (): Promise<{ outcome: "link" | "not-a-folder"; path: string } | null> => {
    for (const [at, named] of [[join(dir, ".."), LOCATIONS_DIR], [dir, `${LOCATIONS_DIR}/${place.id}`], [join(dir, PLACE_MANIFEST), path]] as const) {
      const entry = await lstat(at).catch(() => null);
      if (!entry) return null;
      if (entry.isSymbolicLink()) return { outcome: "link", path: named };
      if (named !== path && !entry.isDirectory()) return { outcome: "not-a-folder", path: named };
    }
    return null;
  };
  const way = await inTheWay();
  if (way) throw new PlaceNotWritten(owner, place.id, way);
  const written = await writeFiles({
    root, unit: null, levelDir: ownerDir(root, owner),
    origin: by.origin ?? asker.origin, writer: by.writer ?? asker.writer ?? "pi", correlationId: by.correlationId ?? asker.step ?? newStepId(), warn: by.warn ?? ((message) => console.warn(message)),
  }, [{ path, content, own: "location", expected: read?.revision ?? null }], {
    // Looked at again as it is written, whatever was read before.
    allow: inTheWay,
  });
  if (written.outcome === "written") return written.files[0]!.revision;
  if (written.outcome === "refused") throw new PlaceNotWritten(owner, place.id, written.refusal);
  if (written.outcome === "too-large" || written.outcome === "exists") throw new Error(`a place was refused for ${written.outcome}, which was not asked`);
  // Written as a change of nothing, so that its line has an undo, which takes it away again.
  if (written.outcome === "stale" && read === null) throw new PlaceNotWritten(owner, place.id, { outcome: "exists", path });
  throw new PlaceNotWritten(owner, place.id, written);
}

/** Make a place of a channel or a series, for the agent's tool. Never over one that is there. */
export async function createPlace(root: string, level: PlaceLevel, input: PlaceInput, by?: CastBy): Promise<Place> {
  placeOwners(root, level);
  const place = newPlace(input);
  await writePlace(root, placeOwner(level), null, place, by);
  return place;
}

/** How many times a change is made again on a place that moved on: each time, another's change was made. */
const TRIES = 20;

/** Change a place of the level itself, for the agent's tool: again, on what there is then, when another changed it between. */
export async function updatePlace(root: string, level: PlaceLevel, id: string, patch: PlacePatch, by?: CastBy): Promise<Place> {
  const [owner, ...above] = placeOwners(root, level) as [Owner, ...Owner[]];
  for (let left = TRIES; ; left -= 1) {
    const read = await readPlace(root, owner, id);
    const own = usablePlace(owner, id, read, read === null && (await Promise.all(above.map((one) => readPlace(root, one, id)))).some((one) => one !== null));
    const place = patchedPlace(own.place, patch);
    try {
      await writePlace(root, owner, own, place, by);
      return place;
    } catch (error) {
      if (!(error instanceof PlaceNotWritten) || error.refusal.outcome !== "stale") throw error;
      if (left <= 1) throw new PlaceNotWritten(owner, id, { outcome: "busy", path: PLACE_MANIFEST });
    }
  }
}
