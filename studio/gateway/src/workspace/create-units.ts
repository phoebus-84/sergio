// ---------------------------------------------------------------------------
// A channel and a series, made on disk by the gateway's routes (#299), and what
// makes a unit once, for an episode (create-episode.ts, ADR-0098) and a film's
// units (create-film-units.ts, ADR-0125) too
// ---------------------------------------------------------------------------
// POST /api/channels and POST /api/channels/:channel/series make a unit once
// and refuse a name taken (ADR-0083); the agent's pva_create_channel and
// pva_create_series ensure one instead, and keep their own code.
//
// What is a channel, a film or a series is what the library's listing shows
// (listed.ts). A name is the engine's slug (@studio/film's assertSlug), so a
// unit made here is one every other route takes. A pipeline is read by the
// runtime's own reading of a declaration before it is written.
//
// A unit is built whole in a hidden folder beside its place and given its
// name in one rename (makeUnit): another writer making the same unit at the
// same time has the name or does not, and neither writes in the other's nor
// takes it back (ADR-0098). Creation never removes what it did not write: what
// a caller takes back later (a style that cannot be applied) is the files this
// call wrote, then the folders it made, each only when empty. No error leaving
// here names a place on the machine.
// ---------------------------------------------------------------------------

import { existsSync, lstatSync, mkdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { PathRefused, refuseLinkToNothing } from "@studio/contracts/src/write-place.mjs";
import * as path from "node:path";
import {
  CHANNEL_KNOWLEDGE, EPISODES_CONTAINER, FILM_MANIFEST, SCENES_CONTAINER, SCENE_MANIFEST, SERIES_CONTAINER, SERIES_KNOWLEDGE, SHOTS_CONTAINER, SHOT_MANIFEST, WORKSPACE_DIR,
  channelPath, episodesContainerPath, seriesContainerPath, seriesPath,
} from "@studio/contracts/src/layout.mjs";
import { MovedMeanwhile, inOneGo, isRefusal } from "@studio/contracts/src/doors.mjs";
import { placeAsked, putMade, takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { temporaryFor, temporaryOf } from "@studio/contracts/src/write-temporary.mjs";
import { validateApproach, writtenApproach, type Approach } from "@studio/contracts/src/film.mjs";
import { inWords } from "@studio/contracts/src/problems-said.mjs";
import { FilmError, assertSlug } from "@studio/film";
import { PipelineDeclarationError, modelsDeclaredIn, pipelineDeclaredIn } from "@studio/runtime";
import { listedEntry, listedProject, listedSeries } from "./listed.js";
import { readHeldSync } from "@studio/contracts/src/held-files.mjs";

/** Why a unit was not made; `details` says which field, what holds the name, or what is not there. */
export type UnitCreationCode = "bad-slug" | "bad-input" | "name-taken" | "no-channel" | "no-series" | "outside-library" | "write-failed";

/** What already holds a name asked for: what the listing shows it as, or `folder` for what it does not show. */
export type NameHolder = "channel" | "series" | "film" | "scene" | "shot" | "episode" | "folder";

/** What a route makes once. */
export type MadeKind = "channel" | "series" | "episode" | "film" | "scene" | "shot";

export class UnitCreationError extends Error {
  /** `stays`: something is still at the unit's place, which its making could not take back whole. */
  constructor(message: string, readonly code: UnitCreationCode, readonly details?: Record<string, unknown>, readonly stays = false) {
    super(message);
    this.name = "UnitCreationError";
  }
}

/** A unit that is made and is there, though what comes after its making failed: asking for it again makes nothing. */
export class MadeUnfinished extends Error {
  readonly code = "made-unfinished";
  readonly details: { unit: string; kind: MadeKind; made: true };
  constructor(kind: MadeKind, unit: string, cause: unknown, lacks = "") {
    super(`${unit} is made and is in the library, but its making did not end as it should${lacks && `: ${lacks}`}. Open it, and look at it. Asking for it again makes nothing`, { cause });
    this.name = "MadeUnfinished";
    this.details = { unit, kind, made: true };
  }
}

/** Whether a unit is there is not known: the disk did not say when it was looked at. */
export class MakingNotKnown extends Error {
  readonly code = "making-not-known";
  readonly details: { unit: string; kind: MadeKind };
  constructor(kind: MadeKind, unit: string, cause: unknown) {
    super(`Whether ${unit} is made is not known: its making failed, and the disk could not be looked at after. Look in the library for it before asking again`, { cause });
    this.name = "MakingNotKnown";
    this.details = { unit, kind };
  }
}

export interface UnitInput {
  slug: unknown;
  title: unknown;
  description?: unknown;
  /** The unit's pipeline.yaml, as text. */
  pipeline?: unknown;
  /** How a series is meant to be made (ADR-0082); a channel has none. */
  approach?: unknown;
}

/** A unit made, and how to take back what this call wrote. */
export interface MadeUnit {
  kind: "channel" | "series";
  channel: string;
  slug: string;
  title: string;
  /** The unit's folder on this machine: never sent to a client. */
  dir: string;
  /** Which folder it is (Placed). */
  folder: string | null;
  /** What was written, by its place in the library. */
  createdFiles: string[];
  /**
   * Remove what this call wrote, and nothing else: its files, then its
   * folders when empty. Answers what stayed of the unit's folders, by their
   * place in the library, because something else wrote into them.
   */
  undo(): Promise<string[]>;
}

/**
 * Called with the unit's names once every check has passed and before anything
 * is written: a caller's own check (the gateway looks for the style asked for)
 * refuses by throwing, and nothing is made.
 */
export type BeforeWrite = (unit: string) => void | Promise<void>;

/** The longest title and description each kind takes. */
export const UNIT_LIMITS = Object.freeze({
  channel: Object.freeze({ title: 120, description: 2000 }),
  series: Object.freeze({ title: 120, description: 4000 }),
  episode: Object.freeze({ title: 120, description: 4000, request: 100_000 }),
});

export function slug(label: string, value: unknown, field: string): string {
  try {
    assertSlug(label, value as string);
  } catch (error) {
    if (error instanceof FilmError) throw new UnitCreationError(`${label} must be lowercase letters, digits and single hyphens, at most 64 characters`, "bad-slug", { field });
    throw error;
  }
  return value as string;
}

export function text(label: string, field: string, value: unknown, max: number, required: boolean): string {
  if (value === undefined || value === null) {
    if (required) throw new UnitCreationError(`${label} must not be empty`, "bad-input", { field });
    return "";
  }
  if (typeof value !== "string") throw new UnitCreationError(`${label} must be text`, "bad-input", { field });
  const trimmed = value.trim();
  if (required && !trimmed) throw new UnitCreationError(`${label} must not be empty`, "bad-input", { field });
  if (trimmed.length > max) throw new UnitCreationError(`${label} is longer than ${max} characters`, "bad-input", { field });
  return trimmed;
}

/**
 * The pipeline.yaml to write, read as the runtime will read it: a text that
 * would make every unit under it fail is refused, and so is a model that is
 * not there, or does other work than it is said for (ADR-0096).
 */
export async function pipelineText(value: unknown, root: string, channel?: string): Promise<string | undefined> {
  if (value === undefined || value === null) return undefined;
  const refuse = (why: string) => new UnitCreationError(`the pipeline ${why}`, "bad-input", { field: "pipeline" });
  if (typeof value !== "string") throw refuse("must be the text of a pipeline.yaml");
  try {
    pipelineDeclaredIn(value, "pipeline", "pipeline.yaml");
  } catch (error) {
    if (error instanceof PipelineDeclarationError) throw refuse(`is not one the runtime reads: ${error.message}`);
    throw error;
  }
  const { models, problems } = modelsDeclaredIn(value, "pipeline.yaml");
  // The models there are, loaded only for a text that names one.
  const bad = problems.length > 0 ? problems.map(({ message }) => message)
    : Object.keys(models).length > 0 ? (await import("@studio/agent/mcp/model-choice.mjs")).badModels(root, models, channel) : [];
  if (bad.length > 0) throw refuse(`names models that cannot be used: ${bad.join("; ")}`);
  return `${value.trim()}\n`;
}

/** The approach a series or an episode is made with, as it is written; one that does not hold is refused with where. */
export function approachMade(value: unknown): Approach | undefined {
  if (value === undefined || value === null) return undefined;
  const written = writtenApproach(value);
  if (written === undefined) return undefined;
  const { problems, left } = validateApproach(written);
  if (problems.length === 0) return written as Approach;
  throw new UnitCreationError(`the approach does not hold: ${inWords(problems, left)}`, "bad-input", { field: "approach", problems, ...(left > 0 ? { problemsLeft: left } : {}) });
}

export function refuseTaken(kind: MadeKind, holder: NameHolder, unit: string): never {
  const what = `${inWordsOf(holder)}${holder === "folder" ? " of the library" : ""}`;
  throw new UnitCreationError(
    `${unit} is already ${what}: ${kind === "episode" ? "an" : "a"} ${kind} needs a name of its own`,
    "name-taken",
    { takenBy: holder, unit },
  );
}

/** What holds the channel's name, if anything does. */
export function projectHolder(root: string, name: string): NameHolder | null {
  const listed = listedProject(root, name);
  if (listed) return listed;
  return pathTaken(channelPath(root, name)) ? "folder" : null;
}

/** What holds the series' name, if anything does. */
function seriesHolder(root: string, channel: string, name: string): NameHolder | null {
  if (listedSeries(root, channel, name)) return "series";
  return pathTaken(seriesPath(root, channel, name)) ? "folder" : null;
}

/** Whether something is at a path; null where the disk does not say. */
export function isAt(target: string): boolean | null {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") ? false : null;
  }
}

/** Which folder is at a path, by the disk's own number for it: the same after a rename. Null where the disk does not say. */
function folderAt(target: string): string | null {
  try {
    const { dev, ino } = lstatSync(target);
    return ino ? `${dev}:${ino}` : null;
  } catch {
    return null;
  }
}

/** Whether every file of a unit is there: false once one is not, and null where the disk does not say of one. */
export function areThere(files: readonly string[]): boolean | null {
  const there = files.map(isAt);
  return there.includes(false) ? false : there.includes(null) ? null : true;
}

/** What each unit has that says what it is; a channel, a series and an episode are a folder where the listing looks. */
const SAYS_WHAT: Partial<Record<MadeKind, string>> = { film: FILM_MANIFEST, scene: SCENE_MANIFEST, shot: SHOT_MANIFEST };

/** What the listing shows at a unit's place, as `name-taken` says it: a unit, or `folder` for what is none. Null where the disk does not say. */
export function shownAt(root: string, kind: MadeKind, dir: string): NameHolder | null {
  const name = path.basename(dir);
  if (kind === "channel" || kind === "film") return isAt(dir) === null || isAt(path.join(dir, FILM_MANIFEST)) === null ? null : listedProject(root, name) ?? "folder";
  const says = isAt(SAYS_WHAT[kind] === undefined ? dir : path.join(dir, SAYS_WHAT[kind]));
  return says === null ? null : says && listedEntry(name, lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true) ? kind : "folder";
}

/** What a person does about a name that something else has. What the listing shows as a unit may be somebody's work: nobody is told to remove it. */
export function wayOut(root: string, kind: MadeKind, dir: string): string {
  const [place, shown] = [path.relative(root, dir), shownAt(root, kind, dir)];
  return shown === "folder" ? `. ${place} has the name and is no unit: look at what is in it, and move it away or remove it before you ask again`
    : shown === null ? `. ${place} could not be looked at: look at what is there before you ask again`
    : `. The library shows it as ${inWordsOf(shown)}, and it is not the one asked for: look at what is in it, and ask again with another name`;
}

export const inWordsOf = (holder: NameHolder): string => (holder === "folder" ? "a file or folder" : holder === "episode" ? "an episode" : `a ${holder}`);

/** An error as the log has it: by its code, since its words can name a place of the machine. */
export const inLog = (error: unknown): { code: string } => {
  const { code, name } = (error ?? {}) as { code?: string; name?: string };
  return { code: code ?? name ?? "error" };
};

/** A unit given its name: its files on this machine, and which folder it is, null where the disk does not say. */
export interface Placed { kind: MadeKind; unit: string; dir: string; folder: string | null }

/**
 * Refuse where the folder at a unit's place is not the one that was made:
 * somebody's own is there since, moved or made, and is said as `name-taken` says
 * it. Nothing of it is this making's to say, or to take away.
 */
export function refuseAnothers(root: string, { kind, unit, dir, folder }: Placed, cause: unknown): void {
  if (folder === null || isAt(dir) === false) return;
  const now = folderAt(dir);
  if (now === folder) return;
  const shown = now === null ? null : shownAt(root, kind, dir);
  if (shown === null) throw new MakingNotKnown(kind, unit, cause);
  const place = path.relative(root, dir);
  throw new UnitCreationError(`${unit} is not made: ${place} is ${inWordsOf(shown)} that somebody else put there meanwhile, and nothing of it was changed${wayOut(root, kind, dir)}`, "name-taken", { takenBy: shown, unit, left: [place] }, true);
}

/**
 * What a making that failed says, once the disk was looked at: never what the
 * failure, or the attempt to take the unit back, lets one suppose. A unit whose
 * files are all there is made; of one that is not, what stays at its place is
 * named (`left`), with what to do about it; one of which nothing stays is null,
 * its failure being the caller's to say; and where the disk does not say, no
 * more is said than that.
 */
export function asFound(root: string, placed: Placed & { files: readonly string[] }, cause: unknown, { lacks, left = [] }: { lacks?: string | undefined; left?: string[] } = {}): MadeUnfinished | MakingNotKnown | UnitCreationError | null {
  const { kind, unit, dir, files } = placed;
  const there = isAt(dir);
  if (there === false) return null;
  try {
    refuseAnothers(root, placed, cause);
  } catch (refusal) {
    return refusal as MakingNotKnown | UnitCreationError;
  }
  const whole = there === null ? null : areThere(files);
  if (whole === null) return new MakingNotKnown(kind, unit, cause);
  if (whole) return new MadeUnfinished(kind, unit, cause, lacks);
  const stayed = [...new Set([path.relative(root, dir), ...left])].sort();
  return new UnitCreationError(`${unit} could not be made (${inLog(cause).code}). What this call wrote was taken back as far as it could be, but ${stayed.join(", ")} stayed${wayOut(root, kind, dir)}`, "write-failed", { unit, left: stayed }, true);
}

/** Something is at the path: a file, a folder or a link, even one that leads nowhere. */
export function pathTaken(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/** Refuse a folder whose real place is outside the library: a link on its way leads out. */
export async function refuseOutside(root: string, dir: string): Promise<void> {
  const [realRoot, real] = await Promise.all([realpath(root), realpath(dir)]);
  const inside = path.relative(realRoot, real);
  if (inside.startsWith("..") || path.isAbsolute(inside)) {
    throw new UnitCreationError("a link on the way leads out of the library: nothing was written", "outside-library");
  }
}

const json = (value: Record<string, unknown>): string => `${JSON.stringify(value, null, 2)}\n`;

/** A front matter whose values are quoted: a title with a colon, a quote or a line break of its own stays one value. */
const frontMatter = (fields: Record<string, string>): string =>
  `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n")}\n---\n`;

const readme = (title: string, description: string) => `# ${title}\n\n${description}${description ? "\n" : ""}`;

function workspaceFiles(kind: "channel" | "series", title: string, description: string, now: string): [string, string][] {
  return [
    [path.join(WORKSPACE_DIR, "contract.json"), json({ schema: "video-workspace-contracts/workspace-v1", version: "0.1.0", type: kind, createdAt: now, updatedAt: now })],
    [path.join(WORKSPACE_DIR, "metadata.json"), json({ title, description, createdAt: now, updatedAt: now })],
  ];
}

const isErrno = (error: unknown, code: string) => (error as NodeJS.ErrnoException)?.code === code;

/** Whether the folder at a unit's place is the one that was made, where the disk tells one from another. */
export const isStillIt = ({ dir, folder }: Pick<Placed, "dir" | "folder">): boolean => folder === null || folderAt(dir) === folder;

/** Whether a file has the bytes it was written with: asked just before it is taken away, with nothing waited for between. One that cannot be read is not said to have them. */
export function isAsWritten(file: string, wrote: string | Buffer | undefined): boolean {
  if (wrote === undefined) return false;
  try {
    const stat = lstatSync(file);
    return stat.isFile() && stat.size === Buffer.byteLength(wrote) && readHeldSync("media", file).equals(Buffer.from(wrote));
  } catch {
    return false;
  }
}

/** What this call wrote, in the order it wrote it, and how to take it back. */
export class Written {
  readonly files: string[] = [];
  readonly folders: string[] = [];
  /** The folder the unit was to be in, where this call made it: it goes when it is empty, and is no part of the unit where another's is in it. */
  readonly around: string[] = [];
  /** What each file was written with. */
  readonly wrote = new Map<string, string>();
  /** The unit's own folder, once it has its name, and which it is. */
  place: { dir: string; folder: string | null } | null = null;

  constructor(private readonly root: string) {}

  /** Make a folder, exclusively; false when something else made it first. */
  folder(dir: string): boolean {
    try {
      mkdirSync(dir);
    } catch (error) {
      if (isErrno(error, "EEXIST")) return false;
      throw error;
    }
    this.folders.push(dir);
    return true;
  }

  /** Make a file, exclusively; false when something else wrote it first. */
  file(target: string, content: string): boolean {
    try {
      writeFileSync(target, content, { encoding: "utf-8", flag: "wx" });
    } catch (error) {
      if (isErrno(error, "EEXIST")) return false;
      throw error;
    }
    this.files.push(target);
    this.wrote.set(target, content);
    return true;
  }

  /**
   * Remove this call's files, then its folders, deepest first, each only when
   * empty, and only while they are this call's: a file that has the bytes it
   * wrote, in the folder it made. Whatever else is there is somebody's, and
   * stays. Answers what stayed: files, and the folders they are in. The library
   * is looked at again (contracts doors.mjs): what may not be taken away stays.
   */
  async undo(): Promise<string[]> {
    const stayed = new Set<string>();
    const stays = (at: string) => stayed.add(path.relative(this.root, at));
    const take = (away: () => void): boolean => {
      try {
        away();
        return true;
      } catch (error) {
        if (isErrno(error, "ENOENT")) return true;
        // Nothing is taken away yet: the library is looked at again.
        if (error instanceof MovedMeanwhile) throw error;
        if (isRefusal(error) || isErrno(error, "ENOTEMPTY") || isErrno(error, "EEXIST")) return false;
        throw error;
      }
    };
    if (this.files.length + this.folders.length === 0) return [];
    await inOneGo(this.root, () => {
      stayed.clear();
      const { place } = this;
      /** Somebody else's own has the unit's place: asked before each is taken, of a place that is there still. */
      const isAnothers = () => place !== null && isAt(place.dir) !== false && !isStillIt(place);
      for (const file of [...this.files].reverse()) {
        if (isAt(file) === false) continue;
        if (isAnothers()) return void stays(place!.dir);
        if (!isAsWritten(file, this.wrote.get(file)) || !take(() => takeAway(file, { own: "journal", quiet: true }))) stays(file);
      }
      for (const dir of [...this.around, ...this.folders].sort((a, b) => b.length - a.length)) {
        if (isAnothers()) return void stays(place!.dir);
        if (!take(() => takeFolder(dir, { empty: true })) && !this.around.includes(dir)) stays(dir);
      }
    }).catch((error: unknown) => {
      if (!isRefusal(error)) throw error;
      this.folders.forEach(stays);
    });
    return [...stayed].sort();
  }
}

/** Said of a scene whose film could not be told of it. */
const NOT_JOINED = "it may not be in the sequence of its film that was asked for";

/** What a rename onto a name something else took fails with, by system. */
const TAKEN = new Set(["ENOTEMPTY", "EEXIST", "ENOTDIR", "EISDIR", "EPERM", "EACCES"]);

/**
 * Make a unit, whole or not at all: built in a folder of this call's own,
 * hidden beside its place, and given its name in one rename. Two that make the
 * same unit at once never write in each other's: the one whose name is there
 * first has it, and the other finds that out before anyone saw what it made.
 * The name is free, or has an empty folder that someone is about to fill, who
 * then finds the unit in it, whole.
 *
 * It is done in one go (contracts doors.mjs `inOneGo`): its name and each file
 * under it are asked for before anything is made, and again as it is given its
 * name (putMade); where something was moved meanwhile, what was built goes and
 * the library is looked at again. `inside`, the folder its level keeps such
 * units in, is made with it where there is none, and goes with it. `beside` is
 * what is written elsewhere for it once it has its name, in the same go: where
 * that fails, the unit is taken back.
 */
export async function makeUnit(
  root: string, dir: string, kind: MadeKind, unit: string, holder: () => NameHolder,
  files: [string, string][], folders: readonly string[], inside?: string, beside?: { file: string; join: () => void },
): Promise<Written> {
  const building = temporaryFor(dir);
  const inPlace = (at: string) => path.join(dir, path.relative(building, at));
  let notJoined: { error: unknown } | null = null;
  try {
    const all = await inOneGo(root, () => {
      if (inside !== undefined) refuseLinkToNothing(root, inside);
      placeAsked(dir, { here: true });
      for (const [relative, content] of files) placeAsked(path.join(dir, relative), { own: "journal", content });
      if (beside) placeAsked(beside.file, { here: true });
      const made = new Written(root);
      const container = new Written(root);
      let moved = false;
      /** A folder of the unit, and those on the way to it, unless it was made already. */
      const folder = (at: string): void => {
        if (made.folders.includes(at)) return;
        if (at !== building) folder(path.dirname(at));
        made.folder(at);
      };
      try {
        if (inside !== undefined && !existsSync(inside)) container.folder(inside);
        folder(building);
        for (const [relative, content] of files) {
          const target = path.join(building, relative);
          folder(path.dirname(target));
          made.file(target, content);
        }
        for (const each of folders) folder(path.join(building, each));
        const built = folderAt(building);
        const placed = { kind, unit, dir, folder: built, files: made.files.map(inPlace) };
        try {
          // An episode is made with its journal, empty.
          putMade(building, dir, { own: "journal" });
        } catch (error) {
          // A name can be given and the disk say that it was not, as one on a network does. The place is looked at, whatever is seen where it was built.
          const [at, still] = [folderAt(dir), isAt(building)];
          if (still === false || (built !== null && at === built)) {
            moved = true;
            const found = asFound(root, placed, error, { lacks: beside && NOT_JOINED });
            if (found) throw found;
          } else if (isAt(dir) !== false && (still === null || at === null)) {
            moved = true;
            throw new MakingNotKnown(kind, unit, error);
          }
          if (TAKEN.has((error as NodeJS.ErrnoException).code ?? "") && pathTaken(dir)) throw new Taken();
          throw error;
        }
      } catch (error) {
        // The name it was built under is this call's alone: nothing in it is another's, but once it may have its
        // place, that name can still lead there on a disk that sees it late. The folder around it may be another's by now.
        for (const away of [...(moved ? [] : [() => rmSync(building, { recursive: true, force: true })]), ...container.folders.map((each) => () => rmdirSync(each))]) {
          try {
            away();
          } catch { /* what was built is swept later (sweepUnfinished); the folder around it holds another's */ }
        }
        throw error;
      }
      const written = new Written(root);
      written.files.push(...made.files.map(inPlace));
      written.folders.push(...made.folders.map(inPlace));
      written.around.push(...container.folders);
      for (const [file, content] of made.wrote) written.wrote.set(inPlace(file), content);
      written.place = { dir, folder: folderAt(dir) };
      try {
        beside?.join();
      } catch (error) {
        notJoined = { error };
      }
      return written;
    });
    if (!notJoined) return all;
    const { error } = notJoined as { error: unknown };
    // What cannot be taken back is found there.
    const left = await all.undo().catch(() => []);
    throw asFound(root, { kind, unit, dir, folder: all.place?.folder ?? null, files: all.files }, error, { lacks: NOT_JOINED, left }) ?? error;
  } catch (error) {
    if (error instanceof Taken) refuseTaken(kind, holder(), unit);
    if (isRefusal(error) || error instanceof MadeUnfinished || error instanceof MakingNotKnown || error instanceof UnitCreationError || (notJoined as { error: unknown } | null)?.error === error) throw error;
    if (error instanceof PathRefused) throw new UnitCreationError(error.message, "outside-library");
    const { code = "error", path: at } = error as NodeJS.ErrnoException;
    const where = at && !path.relative(building, at).startsWith("..") ? path.relative(root, inPlace(at)) : unit;
    throw new UnitCreationError(
      `${unit} could not be written (${code} at ${where}): nothing of it was kept`, "write-failed", { unit },
    );
  }
}

/** How old a unit still being built is before it is one that a kill left: a making takes milliseconds. */
const LEFT_AFTER_MS = 60 * 60_000;

/**
 * Remove what a gateway killed while it made a unit left beside its place
 * (makeUnit): folders by the name only makeUnit gives one, untouched for an
 * hour. By their age and not by the process in their name, which is another
 * one, or none, in another container. Answers how many it removed.
 */
export async function sweepUnfinished(root: string, now = Date.now()): Promise<number> {
  let swept = 0;
  const foldersOf = (dir: string) => readdir(dir, { withFileTypes: true }).then((all) => all.filter((entry) => entry.isDirectory()).map(({ name }) => name), () => []);
  const sweep = async (container: string): Promise<string[]> => {
    const names = await foldersOf(container);
    for (const name of names.filter((each) => temporaryOf(each)?.what === "write")) {
      const left = path.join(container, name);
      const age = await lstat(left).then((stat) => now - stat.mtimeMs, () => 0);
      if (age > LEFT_AFTER_MS) await rm(left, { recursive: true, force: true }).then(() => { swept += 1; }, () => undefined);
    }
    return names.filter((name) => listedEntry(name, true));
  };
  for (const project of await sweep(root)) {
    if (listedProject(root, project) === "film") {
      const scenes = path.join(channelPath(root, project), SCENES_CONTAINER);
      for (const scene of await sweep(scenes)) await sweep(path.join(scenes, scene, SHOTS_CONTAINER));
      continue;
    }
    for (const series of await sweep(seriesContainerPath(root, project))) await sweep(episodesContainerPath(root, project, series));
  }
  return swept;
}

/** Something else has the name. */
class Taken extends Error {}

/**
 * A system's error on the way (a folder that cannot be read, a link that
 * vanished) said without the machine's place: by its code, and the path in
 * the library. The caller's own check (beforeWrite) refuses as it threw.
 */
export async function withoutPlaces<T>(root: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    if (error instanceof UnitCreationError || typeof errno?.code !== "string" || !errno.syscall) throw error;
    const where = errno.path ? ` at ${path.relative(root, errno.path)}` : "";
    throw new UnitCreationError(`the unit could not be made (${errno.code}${where})`, "write-failed");
  }
}

/** Make a channel: refused when its name is taken by a channel, a film, or anything else at the library's top. */
export async function createChannel(root: string, input: UnitInput, beforeWrite?: BeforeWrite): Promise<MadeUnit> {
  return withoutPlaces(root, () => makeChannel(root, input, beforeWrite));
}

async function makeChannel(root: string, input: UnitInput, beforeWrite?: BeforeWrite): Promise<MadeUnit> {
  const name = slug("The channel's name", input.slug, "slug");
  const limits = UNIT_LIMITS.channel;
  const title = text("The channel's title", "title", input.title, limits.title, true);
  const description = text("The channel's description", "description", input.description, limits.description, false);
  const pipeline = await pipelineText(input.pipeline, root);
  if (input.approach !== undefined && input.approach !== null) {
    throw new UnitCreationError("a channel has no approach: each of its series says its own", "bad-input", { field: "approach" });
  }

  const dir = channelPath(root, name);
  const holder = projectHolder(root, name);
  if (holder) refuseTaken("channel", holder, name);
  await refuseOutside(root, path.dirname(dir));
  await beforeWrite?.(name);

  const now = new Date().toISOString();
  const files: [string, string][] = [
    ["channel.json", json({ version: 1, slug: name, title, description })],
    ["README.md", readme(title, description)],
    ...workspaceFiles("channel", title, description, now),
    ["channel.md", frontMatter({ channelId: name, title, createdAt: now })],
    ["settings.yaml", `# Channel settings for ${name}\n`],
    ...(pipeline ? [["pipeline.yaml", pipeline] as [string, string]] : []),
  ];
  // The channel's own knowledge folders, and `series/` up front, so an empty
  // channel still looks like one whose series are in their container.
  const written = await makeUnit(root, dir, "channel", name, () => projectHolder(root, name) ?? "folder", files, [...CHANNEL_KNOWLEDGE, SERIES_CONTAINER]);
  return made("channel", name, name, title, dir, written, root);
}

/** Make a series in what the listing shows as a channel: refused when there is none (or a film), or the name is taken. */
export async function createSeries(root: string, channel: string, input: UnitInput, beforeWrite?: BeforeWrite): Promise<MadeUnit> {
  return withoutPlaces(root, () => makeSeries(root, channel, input, beforeWrite));
}

async function makeSeries(root: string, channel: string, input: UnitInput, beforeWrite?: BeforeWrite): Promise<MadeUnit> {
  slug("The channel's name", channel, "channel");
  const name = slug("The series' name", input.slug, "slug");
  const limits = UNIT_LIMITS.series;
  const title = text("The series' title", "title", input.title, limits.title, true);
  const description = text("The series' description", "description", input.description, limits.description, false);
  const pipeline = await pipelineText(input.pipeline, root, channel);
  const approach = approachMade(input.approach);

  const listed = listedProject(root, channel);
  if (listed !== "channel") {
    throw new UnitCreationError(
      listed === "film" ? `${channel} is a film, not a channel: a film's scenes are made as its scenes` : `there is no channel ${channel}`,
      "no-channel",
      { level: "channel", unit: channel },
    );
  }
  const unit = `${channel}/${name}`;
  // `<channel>/series/<name>`: inside the container, not beside the channel's own knowledge folders.
  const dir = seriesPath(root, channel, name);
  const holder = seriesHolder(root, channel, name);
  if (holder) refuseTaken("series", holder, unit);
  await refuseOutside(root, channelPath(root, channel));
  const container = seriesContainerPath(root, channel);
  if (existsSync(container)) await refuseOutside(root, container);
  await beforeWrite?.(unit);

  if (existsSync(container)) await refuseOutside(root, container);

  const now = new Date().toISOString();
  const files: [string, string][] = [
    ["series.json", json({ version: 1, channel, slug: name, title, description, ...(approach ? { approach } : {}) })],
    ["README.md", readme(title, description)],
    ...workspaceFiles("series", title, description, now),
    ["series.md", frontMatter({ seriesId: name, title, createdAt: now })],
    ["settings.yaml", `# Series settings for ${name}\n`],
    ["visual-bible.md", `# Visual Bible for ${title}\n`],
    ...(pipeline ? [["pipeline.yaml", pipeline] as [string, string]] : []),
  ];
  // A channel with no `series/` yet gets it; it is the channel's, and is taken back with the series only when empty.
  const written = await makeUnit(root, dir, "series", unit, () => seriesHolder(root, channel, name) ?? "folder", files, [...SERIES_KNOWLEDGE, EPISODES_CONTAINER], container);
  return made("series", channel, name, title, dir, written, root);
}

function made(kind: "channel" | "series", channel: string, slug: string, title: string, dir: string, written: Written, root: string): MadeUnit {
  return {
    kind, channel, slug, title, dir, folder: written.place?.folder ?? null,
    createdFiles: written.files.map((file) => path.relative(root, file)),
    undo: () => written.undo(),
  };
}
