// ---------------------------------------------------------------------------
// Keeping candidates and putting a take in place (avg-qr4.6)
// ---------------------------------------------------------------------------
// Performers write canonical paths — `artifacts/script.md`, `output/output.mp4`
// — and nothing kept what they replaced. The service now copies an accepted
// attempt's files into `attempts/<stageId>/<attemptNumber>/` before recording
// it, and selecting a take copies them back. The journal says which take is
// selected; this module only moves bytes and says whether they are intact.
//
// Every path here comes from a performer or from the journal, so every one is
// checked to stay inside the episode before it is read or written.
// ---------------------------------------------------------------------------

import { createReadStream, lstatSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, rename, rm, stat, constants } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import * as path from "node:path";
import { candidatePath } from "@studio/contracts/src/takes.mjs";
import type { ArtifactHash } from "@studio/contracts/src/gate-review.mjs";
import { LibraryGone, heldFiles, inOneGo, isRefusal, reasonOf } from "@studio/contracts/src/doors.mjs";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { putMade, takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { whereUnitIs } from "@studio/contracts/src/unit-outputs.mjs";
import { writePlaceSync } from "@studio/contracts/src/write-place.mjs";

/** The absolute path of `relative`, or a throw if it is not inside the episode. */
function inside(episodeDir: string, relative: string): string {
  if (path.isAbsolute(relative) || path.normalize(relative).split(/[\\/]/).includes("..")) {
    throw new Error(`"${relative}" is not a path inside the episode`);
  }
  return path.join(episodeDir, relative);
}

/** The same, of a file about to be put there or taken away: refused when a link on its way leads out of the episode (ADR-0104). */
function insideToWrite(episodeDir: string, relative: string): string {
  const file = inside(episodeDir, relative);
  // The folder: the file itself is replaced or removed, and a link there is not followed.
  // The unit's own, of a file directly in it, is where it is asked from: nothing is on the way.
  const folder = path.dirname(path.resolve(file));
  if (folder !== path.resolve(episodeDir)) writePlaceSync(episodeDir, episodeDir, folder);
  return file;
}

/** A file that a take left as it was; `golden`, a render that a golden reference of the series names. */
export interface Left {
  path: string;
  golden: boolean;
}

/**
 * Those of `files`, relative to the episode, that are not a stage's to make,
 * replace or take away, whoever asks: a person's files, what says what a unit
 * is (`scene.yaml`, `episode.json`, `pipeline.yaml`), and the engine's records
 * (contracts doors.mjs `heldFiles`). With `golden`, also the renders that a
 * golden reference names: a stage makes one and its take puts it back, and
 * another take, which does not have it, does not take it away.
 */
export async function notAStages(episodeDir: string, files: readonly string[], { golden = false } = {}): Promise<Left[]> {
  const held = await heldFiles(whereUnitIs(episodeDir).root, files.map((file) => path.resolve(episodeDir, file)));
  return files.map((file, i) => ({ path: file, record: held[i] })).filter(({ record }) => record !== null && (golden || record !== "reference-source"))
    .map(({ path: file, record }) => ({ path: file, golden: record === "reference-source" }));
}

export const pathsOf = (left: readonly Left[]): string[] => left.map((file) => file.path);

/** Said of what a take left as it was: which, and what they are. Nothing when there is none. */
export function leftAsTheyWere(left: readonly Left[]): string {
  const said = (files: readonly Left[], what: string) =>
    (files.length === 0 ? [] : [`${pathsOf(files).join(", ")} ${files.length === 1 ? "was" : "were"} left as ${files.length === 1 ? "it is" : "they are"}: ${what}`]);
  return [
    ...said(left.filter((file) => !file.golden), "a person's file, or a record of the engine's, is no part of a take"),
    ...said(left.filter((file) => file.golden), "a render that a golden reference names is not taken away for another take"),
  ].join("; ");
}

/** sha256 of a file, streamed: a take can be a rendered video. */
export function digestFile(absolute: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(absolute)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * The files an attempt's outputs name, relative to the episode and sorted.
 *
 * A performer may report a directory (`illustrations/` is a contract that is
 * one); a candidate is the files inside it, because a directory has no bytes
 * to hash and no single file to restore.
 */
export async function expandOutputs(episodeDir: string, outputs: string[]): Promise<string[]> {
  const files = new Set<string>();
  const walk = async (relative: string): Promise<void> => {
    const absolute = inside(episodeDir, relative);
    const info = await stat(absolute);
    if (!info.isDirectory()) {
      files.add(path.normalize(relative));
      return;
    }
    for (const entry of await readdir(absolute)) {
      await walk(path.join(relative, entry));
    }
  };
  for (const output of outputs) await walk(output);
  if (files.size === 0) throw new Error("the outputs name no files");
  return [...files].sort();
}

/**
 * Copy an attempt's files into its candidate directory, read-only, and hash
 * the copies.
 *
 * The hashes are of the COPIES, so they describe exactly the bytes that were
 * kept even if a performer is still touching the originals. The copies land in
 * a temporary directory renamed into place, so a candidate is whole or absent.
 * A directory already at the destination was left by an attempt the journal
 * never recorded — this attempt number was just leased — and is replaced.
 */
export async function preserveCandidate(
  episodeDir: string, stageId: string, attemptNumber: number, files: string[],
): Promise<ArtifactHash[]> {
  const final = insideToWrite(episodeDir, candidatePath(stageId, attemptNumber));
  const staging = path.join(path.dirname(final), `.${attemptNumber}.${randomUUID()}.tmp`);
  const digests: ArtifactHash[] = [];
  try {
    for (const relative of files) {
      const target = path.join(staging, relative);
      await mkdir(path.dirname(target), { recursive: true });
      // A reflink where the filesystem has one; a plain copy where it does not.
      await copyFile(inside(episodeDir, relative), target, constants.COPYFILE_FICLONE);
      await chmod(target, 0o444);
      digests.push({ path: relative, sha256: await digestFile(target) });
    }
    await rm(final, { recursive: true, force: true });
    await rename(staging, final);
  } catch (e) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw e;
  }
  return digests;
}

/** Why a candidate's kept files are not what its record says, or null. */
export async function verifyCandidate(
  episodeDir: string, stageId: string, attemptNumber: number, outputs: ArtifactHash[],
): Promise<string | null> {
  for (const { path: relative, sha256 } of outputs) {
    let absolute: string;
    try {
      absolute = inside(episodeDir, candidatePath(stageId, attemptNumber, relative));
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    let actual: string;
    try {
      actual = await digestFile(absolute);
    } catch {
      return `the kept copy of "${relative}" from attempt ${attemptNumber} is missing`;
    }
    if (actual !== sha256) {
      return `the kept copy of "${relative}" from attempt ${attemptNumber} has changed since it was recorded`;
    }
  }
  return null;
}

/**
 * Put a candidate's files at their canonical paths, and remove the files of
 * the take it displaces that it does not have itself.
 *
 * Each file is copied next to its destination and renamed over it, so a
 * reader sees the old file or the new one, never half of either. The set as a
 * whole is not atomic — no filesystem offers that — which is why the journal
 * append that follows is the commit point, and `driftOf` is how a crash in
 * between is noticed. Callers verify the candidate first.
 *
 * What is not a stage's (`notAStages`) is neither written nor removed: a take
 * recorded before this was so may name it. A render that a golden reference
 * names is written as any file, and not removed. Answers which were left.
 *
 * The place of every file is asked for before the first is touched: a take
 * that cannot be put in place whole leaves the one there as it was.
 */
export async function materialize(
  episodeDir: string, stageId: string, attemptNumber: number, outputs: ArtifactHash[], displaced: string[] = [],
): Promise<Left[]> {
  const left = await notAStages(episodeDir, outputs.map((o) => o.path));
  const going = onlyIn(displaced, outputs.map((o) => o.path));
  const touched = [...outputs.map((o) => o.path), ...going];
  const staying = pathsOf([...left, ...await notAStages(episodeDir, going, { golden: true })]);
  for (const relative of touched) if (!staying.includes(relative)) refuseFolderAt(insideToWrite(episodeDir, relative), relative);
  for (const { path: relative } of outputs) {
    if (left.some((file) => file.path === relative)) continue;
    const destination = insideToWrite(episodeDir, relative);
    const source = inside(episodeDir, candidatePath(stageId, attemptNumber, relative));
    const temporary = `${destination}.${randomUUID()}.tmp`;
    // Copied before it is asked for and put in place: a render is long to copy, and nothing waits for it at once.
    try {
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(source, temporary, constants.COPYFILE_FICLONE);
      await chmod(temporary, 0o644);
      await inOneGo(whereUnitIs(episodeDir).root, () => putMade(temporary, destination));
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
  return [...left, ...await removeDisplaced(episodeDir, outputs.map((o) => o.path), displaced)];
}

/** Throw where a folder is at the place of a take's file: it is not replaced, nor taken away, as a file is. */
function refuseFolderAt(file: string, relative: string): void {
  let folder = false;
  try {
    folder = lstatSync(file).isDirectory();
  } catch { /* nothing there, or nothing that can be looked at: the write answers it */ }
  if (folder) throw new Error(`a folder is at "${relative}", where the take has a file`);
}

/** The files of a displaced take that the incoming one does not have. */
function onlyIn(displaced: string[], incoming: string[]): string[] {
  const keep = new Set(incoming.map((p) => path.normalize(p)));
  return displaced.filter((relative) => !keep.has(path.normalize(relative)));
}

/**
 * Remove the files of a displaced take that the incoming take does not have.
 *
 * A stage whose output is a directory — frames, say — can produce fewer
 * files on one attempt than on another, and a reader that lists the
 * directory would otherwise build on frames nobody selected. The displaced
 * files are not lost: their take keeps its own copy under `attempts/`. What is
 * not a stage's stays, and is answered.
 */
export async function removeDisplaced(episodeDir: string, incoming: string[], displaced: string[]): Promise<Left[]> {
  const going = onlyIn(displaced, incoming);
  const left = await notAStages(episodeDir, going, { golden: true });
  for (const relative of going) {
    if (left.some((file) => file.path === relative)) continue;
    const file = insideToWrite(episodeDir, relative);
    await inOneGo(whereUnitIs(episodeDir).root, () => takeAway(file));
  }
  return left;
}

/** The system's errors that pass by themselves. */
const PASSING = new Set(["EAGAIN", "EBUSY", "EMFILE", "ENFILE", "ETXTBSY"]);

/** Why a take could not be put in place, and whether choosing it again, with nothing else done, can finish it. */
export function whyNotInPlace(episodeDir: string, error: unknown): string {
  const passes = (error instanceof FilesBusyError && !(error instanceof LibraryGone)) || PASSING.has((error as NodeJS.ErrnoException | null)?.code ?? "");
  const said = error instanceof Error ? error.message : String(error);
  // A path is said as the unit has it. That nothing was changed is not known here: `whoseInPlace` looks.
  const why = (isRefusal(error) && !(error instanceof LibraryGone) ? reasonOf(said) : said).replaceAll(`${path.resolve(episodeDir)}${path.sep}`, "");
  return passes ? `${why}; select it again to finish` : `${why}; selecting it again answers the same until that is mended`;
}

/** Up to five files by name, and how many more. */
const some = (files: readonly string[]): string => (files.length <= 5 ? files.join(", ") : `${files.slice(0, 5).join(", ")} and ${files.length - 5} more`);

/**
 * Said after a selection that failed: which take's files are in place, by
 * their bytes. `chosen` is the take that was to be put there, `before` the
 * one that is still the stage's by the record, when another. A file that both
 * have the same is not named, nor one that is no stage's (`notAStages`).
 */
export async function whoseInPlace(
  episodeDir: string, chosen: { attemptNumber: number; outputs: ArtifactHash[] }, before: { attemptNumber: number; outputs: ArtifactHash[] | null } | null,
): Promise<string> {
  const takes = [...(before?.outputs && before.attemptNumber !== chosen.attemptNumber ? [before] : []), chosen]
    .map(({ attemptNumber, outputs }) => ({ attemptNumber, has: new Map(outputs!.map((o) => [o.path, o.sha256])) }));
  const named = [...new Set(takes.flatMap(({ has }) => [...has.keys()]))].sort();
  const persons = pathsOf(await notAStages(episodeDir, named));
  const files = named.filter((file) => !persons.includes(file));
  /** What is there: its hash, undefined for nothing, null for what cannot be read as a file. */
  const there = new Map<string, string | null | undefined>();
  for (const file of files) {
    there.set(file, await digestFile(inside(episodeDir, file)).catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" || error.code === "ENOTDIR" ? undefined : null)));
  }
  const isOf = (file: string, take: (typeof takes)[number]) => there.get(file) === take.has.get(file);
  const whole = takes.find((take) => files.every((file) => isOf(file, take)));
  if (whole) return `the files in place are those of attempt ${whole.attemptNumber}`;
  const said = (what: string, of: string[]) => (of.length === 0 ? [] : [`${what}, ${some(of.map((file) => (there.get(file) === undefined ? `${file} (not there)` : file)))}`]);
  const parts = [
    ...takes.flatMap((take) => said(`of attempt ${take.attemptNumber}`, files.filter((file) => isOf(file, take) && (takes.length === 1 || !takes.every((each) => isOf(file, each)))))),
    ...said(takes.length === 1 ? "of something else" : "of neither", files.filter((file) => !takes.some((take) => isOf(file, take)))),
  ];
  return `the files in place are not all of one take: ${parts.join("; ")}`;
}

/**
 * A file of a take that is not as its record says (#232): `changed` when its
 * bytes differ, `missing` when it cannot be read (removed, most often). A
 * person acts on the two differently: one is an edit to keep or undo, the
 * other a file to put back.
 */
export interface TakeDrift {
  path: string;
  kind: "changed" | "missing";
}

/** The files of a take whose canonical copy is missing or differs from the record, each hashed. */
export async function driftOf(episodeDir: string, outputs: ArtifactHash[]): Promise<TakeDrift[]> {
  const drift: TakeDrift[] = [];
  for (const { path: relative, sha256 } of outputs) {
    let actual: string;
    try {
      actual = await digestFile(inside(episodeDir, relative));
    } catch {
      drift.push({ path: relative, kind: "missing" });
      continue;
    }
    if (actual !== sha256) drift.push({ path: relative, kind: "changed" });
  }
  return drift;
}

/**
 * `driftOf`, cheap enough for a polled `status` (#232): a file is stat-ed, and
 * hashed only when it was modified after `since` (and then once while the
 * file stays the one hashed: see `rememberedDigest`), the moment its take was
 * recorded or selected. A file written before that is the take's own: the
 * performer wrote it before its completion was recorded, and a selection
 * copies it before the selection is. So a polled reading of an untouched
 * take hashes nothing.
 *
 * What it cannot see: an edit whose modification time is not after the take,
 * because it was set back (`touch -d`, a copy that keeps times) or because it
 * was made within the few milliseconds by which a file's time, kept by the
 * system's coarser clock, can trail the journal's. `takes()` hashes every
 * file and sees those too.
 */
export async function quickDriftOf(episodeDir: string, outputs: ArtifactHash[], since: Date): Promise<TakeDrift[]> {
  const drift: TakeDrift[] = [];
  for (const { path: relative, sha256 } of outputs) {
    let absolute: string;
    let info: FileStamp;
    try {
      absolute = inside(episodeDir, relative);
      const found = await stat(absolute);
      if (!found.isFile()) throw new Error("not a file");
      info = found;
    } catch {
      drift.push({ path: relative, kind: "missing" });
      continue;
    }
    if (!(info.mtimeMs > since.getTime())) continue;
    try {
      if (await rememberedDigest(absolute, info) !== sha256) drift.push({ path: relative, kind: "changed" });
    } catch {
      drift.push({ path: relative, kind: "missing" });
    }
  }
  return drift;
}

/**
 * Every file of a take as it is now, for a reading that names what a review
 * is about (#215): what `review()` would hash, so the two cannot disagree.
 * Each file is hashed once, and again only when its stamp moves (see
 * `rememberedDigest`), whatever its modification time says: an edit made in
 * the instant of the take, or with its time set back, is seen at the next
 * reading. `files` is null when one cannot be hashed (missing, not a file, or
 * empty, which `hashArtifacts` refuses): no decision can be signed on it.
 */
export async function currentFilesOf(
  episodeDir: string, outputs: ArtifactHash[],
): Promise<{ drift: TakeDrift[]; files: ArtifactHash[] | null }> {
  const drift: TakeDrift[] = [];
  const files: ArtifactHash[] = [];
  let signable = true;
  for (const { path: relative, sha256 } of outputs) {
    let absolute: string;
    let info: FileStamp & { size: number };
    try {
      absolute = inside(episodeDir, relative);
      const found = await stat(absolute);
      if (!found.isFile()) throw new Error("not a file");
      info = found;
    } catch {
      drift.push({ path: relative, kind: "missing" });
      signable = false;
      continue;
    }
    let actual: string;
    try {
      actual = await rememberedDigest(absolute, info);
    } catch {
      drift.push({ path: relative, kind: "missing" });
      signable = false;
      continue;
    }
    if (actual !== sha256) drift.push({ path: relative, kind: "changed" });
    if (info.size === 0) signable = false;
    files.push({ path: relative, sha256: actual });
  }
  return { drift, files: signable ? files : null };
}

/**
 * How many files' digests are remembered, for one process (one gateway)
 * across every unit of its library. The status reads every file of every
 * take that waits for its review (#215), at every reading, and a bound
 * smaller than the files in play hashes them all at every reading: 512 did,
 * from 513 files. A film of a few hundred shots, each waiting with a take of
 * a few files, and its scenes and episodes beside it, is some thousands; an
 * entry is a path, a hash and four numbers, a few hundred bytes, so 20,000
 * cost a few megabytes. The least recently used goes first beyond it.
 */
const REMEMBERED_DIGESTS = 20_000;

/**
 * What says a file is the one hashed before: its modification time and size,
 * which a writer can set back, and its change time and inode, which it
 * cannot: a rewrite moves the change time, a file renamed into place moves
 * the inode (and its change time).
 */
interface FileStamp { mtimeMs: number; size: number; ctimeMs: number; ino: number }

const sameStamp = (a: FileStamp, b: FileStamp): boolean =>
  a.mtimeMs === b.mtimeMs && a.size === b.size && a.ctimeMs === b.ctimeMs && a.ino === b.ino;

/** Digests by absolute path, with the stamp of the file they were taken of; oldest first. */
const digests = new Map<string, FileStamp & { sha256: string }>();

/**
 * A file's digest, hashed again only when its stamp (modification time,
 * size, change time, inode) moved since it was last hashed (#232). An edited take's file is hashed at
 * the first polled reading after the edit, not at every one: the publisher
 * reads every 10 s, and a take can be a render. Bounded: the least recently
 * used entry goes first.
 */
async function rememberedDigest(absolute: string, info: FileStamp): Promise<string> {
  const known = digests.get(absolute);
  if (known && sameStamp(known, info)) {
    digests.delete(absolute);
    digests.set(absolute, known);
    return known.sha256;
  }
  const sha256 = await digestFile(absolute);
  digests.delete(absolute);
  digests.set(absolute, { mtimeMs: info.mtimeMs, size: info.size, ctimeMs: info.ctimeMs, ino: info.ino, sha256 });
  while (digests.size > REMEMBERED_DIGESTS) digests.delete(digests.keys().next().value!);
  return sha256;
}
