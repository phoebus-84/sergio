// ---------------------------------------------------------------------------
// What the hold on a cut stands on is a person's, through the gateway's routes
// ---------------------------------------------------------------------------
// A cut changed outside the studio's tools against a person's lock is held
// until a person keeps it (ADR-0073). The hold stands on two files: the cut's
// record (a unit's artifacts/cut-record.json), which says what was stored,
// and the settings.yaml that sets the operator's `agent.mode`. The gateway's
// file routes write any file of a level, those two among them: with the
// agent's credential, deleting the record, forging it or writing
// `agent: {mode: free}` released a held cut, and the accept route that
// refuses the agent (403 `operator`) was beside the point.
//
// Through the studio's routes the credential is known, so those two are a
// person's: every route that writes, makes, uploads, moves, deletes or
// restores a file asks here first, and the agent's credential is refused a
// change of a cut's record, and a change of a settings.yaml whose result
// changes the mode (one that leaves the mode as it was is the agent's to make,
// so it can still edit other settings). A person's credential is not refused.
// The same door holds a reference picture's record (ADR-0095): it says whether
// the picture may be used, which only a person says, so the agent's credential
// neither makes, changes, moves, deletes nor restores one. A series, an episode,
// a scene or a shot renamed takes its own with it, as they were: that is no
// change of them.
// Which file a change is of is told by where it is, not by how it is named: the
// path as asked, its real place, and the place of each of these files that a
// person keeps through a link, whichever end of the link is written
// (`placesOf`). A hard link is no such name: every write of the routes puts a
// new file in its place, and the other name keeps what it had.
// A shell is still not held: this is the gateway's door, not a sandbox.
// ---------------------------------------------------------------------------

import type { FastifyReply, FastifyRequest } from "fastify";
import { promises as fs, readFileSync, readdirSync, type Dirent } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { agentModeOfFiles } from "@studio/contracts/src/agent-mode.mjs";
import { EPISODES_CONTAINER, SCENES_CONTAINER, SERIES_CONTAINER, SHOTS_CONTAINER, channelPath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { REVISIONS_DIR, guardedName } from "@studio/contracts/src/engine-records.mjs";
import { REFERENCES_DIR, REFERENCE_SUFFIX } from "@studio/contracts/src/research.mjs";
import { realPathOfSync } from "@studio/contracts/src/write-place.mjs";
import { CUT_RECORD_PATH } from "@studio/film";
import { unitAt } from "../events/production-watch.js";
import { originOf } from "./edits.js";
import { refuse } from "../errors/index.js";

/**
 * A change a route is about to make: the file at `absolute` holds `after`, or
 * is gone (null). A function is asked for the text only of a file that is
 * judged by it (a settings.yaml), so that a kept render is not read for it.
 */
export interface FileChange {
  absolute: string;
  after: Buffer | string | null | (() => string);
  /** The entry alone is taken away, a link: what it leads to stays. */
  entry?: true;
  /** The path as the request named it, said in the refusal; `absolute` relative to the root when absent. */
  named?: string;
}

/** Why the agent's credential may not make these changes, with the path refused; null when it may, or the credential is a person's. */
export interface OperatorRefusal {
  message: string;
  path: string;
}

const SETTINGS = "settings.yaml";

// Names are compared as the widest of the disks that do not tell names apart
// takes them (contracts `guardedName`). The operator's disk (macOS, by
// default) does not tell `SETTINGS.YAML` from `settings.yaml`, nor
// `ARTIFACTS/CUT-RECORD.JSON` from a unit's record, and Windows leaves out the
// dot or the space a name ends with: there a write under one spelling is a
// write of the other. What a disk would do with the name of a file that is not
// there cannot be asked of it without making the file. On a disk that does
// tell them apart this refuses the agent a second file, `Settings.yaml` that
// would set another mode or `ARTIFACTS/cut-record.json` in a unit, that the
// studio never reads: that over-refusal is accepted, a person's credential
// being refused none of it.
const foldedPath = (file: string): string => path.resolve(file).split(path.sep).map(guardedName).join(path.sep);
const same = (a: string, b: string): boolean => foldedPath(a) === foldedPath(b);
const isUnder = (folder: string, file: string): boolean => foldedPath(file).startsWith(foldedPath(folder) + path.sep);

/** The parts of `place` below the library's root, by its names; null when it is not below it. */
function partsOf(root: string, place: string): string[] | null {
  const rel = path.relative(root, place);
  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep);
}

// ── Where a file is ─────────────────────────────────────────────────────────

/** One of the files held here that a person keeps through a link: its place in the library, and where it really is. */
interface Linked {
  place: string;
  real: string;
}

/** The library's root as the disk has it, and the files held here that are kept through a link: looked for once, when first asked. */
interface Library {
  root: string;
  linked(): Linked[];
}

function libraryAt(root: string): Library {
  const real = realPathOfSync(path.resolve(root));
  let found: Linked[] | undefined;
  return { root: real, linked: () => (found ??= linkedFiles(real)) };
}

function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Whether an entry may be a level's folder: a folder, or a link, whose name is not kept aside ("_old") or hidden. */
const mayBeLevel = (entry: Dirent): boolean => !/^[._]/.test(entry.name) && (entry.isDirectory() || entry.isSymbolicLink());

/**
 * The settings, the cut records and the reference pictures' records of the
 * library's levels that a link is on the way to: the level's folder, the
 * folder the file is in, or the file. Folders alone are listed; where a file
 * is, is asked only when a link leads to it.
 */
function linkedFiles(root: string): Linked[] {
  const found: Linked[] = [];
  const add = (place: string): void => void found.push({ place, real: realPathOfSync(place) });
  const [recordFolder, recordName] = CUT_RECORD_PATH.split("/") as [string, string];

  /** The level at `dir`, reached `through` a link or not, and the levels in it: `containers` are those from it down. */
  const level = (dir: string, through: boolean, film: boolean, holdsMode: boolean, containers: readonly string[]): void => {
    for (const entry of entriesOf(dir)) {
      const at = path.join(dir, entry.name);
      const link = through || entry.isSymbolicLink();
      const name = guardedName(entry.name);
      if (name === SETTINGS) {
        if (holdsMode && link) add(at);
      } else if (film && name === recordFolder) {
        const record = entriesOf(at).find((file) => guardedName(file.name) === recordName);
        // One that is not there yet has its place all the same.
        if (link || record?.isSymbolicLink()) add(path.join(at, record?.name ?? recordName));
      } else if (name === REFERENCES_DIR) {
        for (const file of entriesOf(at)) if (namesReference(file.name) && (link || file.isSymbolicLink())) add(path.join(at, file.name));
      } else if (name === containers[0]) {
        for (const unit of entriesOf(at)) {
          if (mayBeLevel(unit)) level(path.join(at, unit.name), link || unit.isSymbolicLink(), film, !film && containers.length === 2, containers.slice(1));
        }
      }
    }
  };
  for (const project of entriesOf(root)) {
    if (!mayBeLevel(project)) continue;
    const film = projectKind(root, project.name) === "film";
    level(path.join(root, project.name), project.isSymbolicLink(), film, true, film ? [SCENES_CONTAINER, SHOTS_CONTAINER] : [SERIES_CONTAINER, EPISODES_CONTAINER]);
  }
  return found;
}

/** A path's entry itself: its folders' links followed, its last name as written. */
const entryAt = (file: string): string => path.join(realPathOfSync(path.dirname(path.resolve(file))), path.basename(path.resolve(file)));

/**
 * Every place in the library that a change is of, links followed both ways:
 * the path as asked, the entry it names, where it really is, and the place of
 * each file held here that leads there. A link taken away is its entry alone.
 */
function placesOf(library: Library, root: string, change: FileChange): string[] {
  const asked = path.resolve(change.absolute);
  const spelled = partsOf(path.resolve(root), asked);
  const places = [...(spelled ? [path.join(library.root, ...spelled)] : []), entryAt(asked)];
  if (!change.entry) {
    const real = realPathOfSync(asked);
    places.push(real, ...library.linked().filter((each) => same(each.real, real)).map((each) => each.place));
  }
  return [...new Set(places)];
}

// ── What a place is ─────────────────────────────────────────────────────────

/** Whether `place` is a film unit's cut record. */
function isCutRecord(root: string, place: string): boolean {
  const parts = partsOf(root, place);
  const record = CUT_RECORD_PATH.split("/");
  if (!parts || parts.length < record.length + 1) return false;
  if (parts.slice(-record.length).map(guardedName).join("/") !== CUT_RECORD_PATH) return false;
  try {
    if (projectKind(root, parts[0]!) !== "film") return false;
    const ref = unitAt(root, parts.slice(0, -record.length).join("/"));
    return ref !== null && ref !== undefined;
  } catch {
    return false;
  }
}

const namesReference = (name: string): boolean => guardedName(name).endsWith(REFERENCE_SUFFIX);

/**
 * Which level's folder `place` is, by where it is, whether or not it is
 * there: a series', an episode's, a scene's, a shot's. Null for any other
 * folder, and for a name no level has (one kept aside, "_old", or hidden).
 */
function levelAt(root: string, place: string): string | null {
  const parts = partsOf(root, place);
  if (!parts || (parts.length !== 3 && parts.length !== 5) || parts.some((part) => /^[._]/.test(part))) return null;
  const film = projectKind(root, parts[0]!) === "film";
  if (parts[1] !== (film ? SCENES_CONTAINER : SERIES_CONTAINER)) return null;
  if (parts.length === 3) return film ? "scene" : "series";
  if (parts[3] !== (film ? SHOTS_CONTAINER : EPISODES_CONTAINER)) return null;
  return film ? "shot" : "episode";
}

/** Whether `place` is where a reference picture's record is, at any level. */
function isReferenceRecord(root: string, place: string): boolean {
  const parts = partsOf(root, place);
  return parts !== null && parts.length > 2 && namesReference(parts.at(-1)!) && guardedName(parts.at(-2)!) === REFERENCES_DIR;
}

/**
 * The settings files the mode is read from when `place` is one of them,
 * nearest first, `place` first; null when it is not: a channel's or a
 * film's settings.yaml, and a series' (never a film's scene's).
 */
function modeSettingsAt(root: string, place: string): string[] | null {
  const parts = partsOf(root, place);
  if (!parts || guardedName(parts.at(-1)!) !== SETTINGS) return null;
  const channel = parts[0]!;
  const channelFile = path.join(channelPath(root, channel), SETTINGS);
  if (same(place, channelFile)) return [channelFile];
  if (parts.length !== 4) return null;
  try {
    if (projectKind(root, channel) === "film") return null;
    const seriesFile = path.join(seriesPath(root, channel, parts[2]!), SETTINGS);
    return same(place, seriesFile) ? [seriesFile, channelFile] : null;
  } catch {
    return null;
  }
}

const gone = (file: string): never => {
  throw Object.assign(new Error(`${file} is not there`), { code: "ENOENT" });
};

/** The mode the settings `files` set, with `file` holding `text` (null: gone) instead of what is on disk. */
function modeWith(files: string[], file: string | null, text: string | null): string {
  const read = (candidate: string): string => {
    if (file !== null && same(candidate, file)) return text ?? gone(candidate);
    return readFileSync(candidate, "utf-8");
  };
  return agentModeOfFiles(files, parseYaml, read).mode;
}

/**
 * Whether the request's credential may make `changes`: a person's may make
 * any; the agent's is refused a change of a cut's record, of a reference
 * picture's, and one of a settings.yaml that changes the operator's mode. Asked before anything is
 * changed. The one place the file routes and `PUT …/file/*` ask it.
 */
export function refusedToAgent(
  root: string, request: Pick<FastifyRequest, "principal">, changes: readonly FileChange[],
): OperatorRefusal | null {
  if (originOf(request) === "human") return null;
  const library = libraryAt(root);
  for (const change of changes) {
    const named = change.named ?? path.relative(root, change.absolute).split(path.sep).join("/");
    const places = placesOf(library, root, change);
    if (places.some((place) => isCutRecord(library.root, place))) {
      return {
        path: named,
        message: `${named} is the record a cut is held to (ADR-0073): it is a person's to change, not the agent's. Nothing was changed`,
      };
    }
    if (places.some((place) => isReferenceRecord(library.root, place))) {
      return {
        path: named,
        message: `${named} is the record of a reference picture, which says whether the picture may be used (ADR-0095): it is a person's to change, not the agent's. The agent keeps one with pva_save_reference_picture. Nothing was changed`,
      };
    }
    const settings = places.map((place) => modeSettingsAt(library.root, place)).filter((files) => files !== null);
    if (settings.length === 0) continue;
    const text = change.after === null ? null : typeof change.after === "function" ? change.after() : change.after.toString();
    for (const files of settings) {
      const before = modeWith(files, null, null);
      const after = modeWith(files, files[0]!, text);
      if (before !== after) {
        return {
          path: named,
          message: `${named} would change the operator's agent.mode from ${before} to ${after} (ADR-0073): that is a person's to choose, not the agent's. Nothing was changed`,
        };
      }
    }
  }
  return null;
}

/** The refusal, as the file routes send it: 403 `operator` (level-files.schema.json: FileRefusal). */
export function refuseToAgent(reply: FastifyReply, refusal: OperatorRefusal): FastifyReply {
  return refuse(reply, 403, "operator", refusal.message, { path: refusal.path });
}

/**
 * The changes a move or a delete of a folder makes to the files that matter
 * here: each cut record, reference picture's record and settings.yaml under `from` is gone, and, for a
 * move, is at its place under `to` with the same text. A file that is not a
 * folder is itself.
 *
 * A record whose unit's folder is `from` or inside it is no change: the unit
 * travels whole, its cut and its record together, or goes whole (main's
 * answer to a unit renamed, moved or deleted, which releases nothing). Its
 * `artifacts` folder alone, or the record alone, is still a change: taken
 * away, it leaves a cut with nothing to compare; brought into another unit,
 * a cut with a record the agent chose.
 *
 * A reference picture's record is no change only when its level is renamed:
 * `from` and `to` are both the folder of a series, or of an episode, a scene
 * or a shot, and the record is that level's or one's inside it. It is read
 * there as it was, with the versions kept of it. Gone with its level, or taken
 * where no level is, it is a change: nothing would say what the picture is.
 *
 * One of these files that is kept through a link, and really is under `from`
 * or would be under `to`, is among them by its real place, whatever it is
 * called there; and so is one whose folder, a link, is what is taken away.
 */
export async function changesOfTree(root: string, from: string, to: string | null): Promise<FileChange[]> {
  const changes: FileChange[] = [];
  const library = libraryAt(root);
  const taken = entryAt(from);
  const add = async (file: string): Promise<void> => {
    const link = await fs.lstat(file).then((stat) => stat.isSymbolicLink(), () => false);
    changes.push({ absolute: file, after: null, ...(link ? { entry: true as const } : {}) });
    if (to !== null) {
      const text = await fs.readFile(file).catch(() => null);
      changes.push({ absolute: path.join(to, path.relative(from, file)), after: text });
    }
  };
  /** Whether `file` is at a unit's record place, and that unit's folder is `from` or inside it. */
  const travelsWithItsUnit = (file: string): boolean => {
    const parts = path.resolve(file).split(path.sep);
    const record = CUT_RECORD_PATH.split("/");
    if (parts.slice(-record.length).map(guardedName).join("/") !== CUT_RECORD_PATH) return false;
    const unit = parts.slice(0, -record.length).join(path.sep);
    return [path.resolve(from), taken].some((folder) => same(folder, unit) || isUnder(folder, unit));
  };
  /** The same of a file a unit in the folder keeps as its record through a link of its own. */
  const goesWithItsUnit = (file: string): boolean =>
    travelsWithItsUnit(file) || library.linked().some(({ place, real }) => travelsWithItsUnit(place) && same(real, realPathOfSync(file)));
  const levelOf = (folder: string) => levelAt(library.root, realPathOfSync(folder));
  const renamed = to !== null && levelOf(from) !== null && levelOf(from) === levelOf(to);
  /** Whether `file` is a reference picture's record of a level that is renamed, or of one inside it. */
  const travelsWithItsLevel = (file: string): boolean => {
    if (!renamed || !isReferenceRecord(library.root, realPathOfSync(file))) return false;
    const holder = path.dirname(path.dirname(file));
    return levelOf(path.basename(holder) === REVISIONS_DIR ? path.dirname(holder) : holder) !== null;
  };
  const stat = await fs.lstat(from).catch(() => null);
  if (!stat) return changes;
  if (!stat.isDirectory()) {
    await add(from);
    if (stat.isSymbolicLink()) {
      for (const { place } of library.linked()) if (isUnder(taken, place) && !travelsWithItsUnit(place)) changes.push({ absolute: place, after: null, entry: true });
    }
    return changes;
  }
  const put = to === null ? null : realPathOfSync(to);
  for (const { place, real } of library.linked()) {
    // One whose own place is in the folder too goes, or travels, with it: the walk below says it.
    if (isUnder(taken, real) && !isUnder(taken, place) && !travelsWithItsUnit(real)) changes.push({ absolute: real, after: null });
    if (put !== null && isUnder(put, real)) {
      const text = await fs.readFile(path.join(from, ...real.split(path.sep).slice(put.split(path.sep).length))).catch(() => null);
      if (text !== null) changes.push({ absolute: real, after: text });
    }
  }
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, entry.name);
      // What a record said before is kept in a folder of its name, that of one deleted since too: it goes as the record does.
      if (entry.isDirectory() && namesReference(entry.name)) {
        if (!travelsWithItsLevel(file)) changes.push({ absolute: file, after: null });
      } else if (entry.isDirectory()) await walk(file);
      else if (guardedName(entry.name) === SETTINGS) await add(file);
      else if (namesReference(entry.name)) {
        if (!travelsWithItsLevel(file)) await add(file);
      }
      else if (guardedName(entry.name) === path.basename(CUT_RECORD_PATH) && !goesWithItsUnit(file)) await add(file);
    }
  };
  await walk(from);
  return changes;
}
