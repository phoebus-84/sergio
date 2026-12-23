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
// A shell is still not held: this is the gateway's door, not a sandbox.
// ---------------------------------------------------------------------------

import type { FastifyReply, FastifyRequest } from "fastify";
import { promises as fs, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { agentModeOfFiles } from "@studio/contracts/src/agent-mode.mjs";
import { EPISODES_CONTAINER, SCENES_CONTAINER, SERIES_CONTAINER, SHOTS_CONTAINER, channelPath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { REVISIONS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { REFERENCES_DIR, REFERENCE_SUFFIX } from "@studio/contracts/src/research.mjs";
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
  /** The path as the request named it, said in the refusal; `absolute` relative to the root when absent. */
  named?: string;
}

/** Why the agent's credential may not make these changes, with the path refused; null when it may, or the credential is a person's. */
export interface OperatorRefusal {
  message: string;
  path: string;
}

const SETTINGS = "settings.yaml";

// Names are compared without regard to case. The operator's disk (macOS, by
// default) does not tell `SETTINGS.YAML` from `settings.yaml`, nor
// `ARTIFACTS/CUT-RECORD.JSON` from a unit's record: there a write under one
// spelling is a write of the other. On a disk that does tell them apart this
// refuses the agent a second file, `Settings.yaml` that would set another
// mode or `ARTIFACTS/cut-record.json` in a unit, that the studio never reads:
// that over-refusal is accepted, a person's credential being refused none of it.
const fold = (name: string): string => name.toLowerCase();
const same = (a: string, b: string): boolean => fold(path.resolve(a)) === fold(path.resolve(b));

/**
 * `absolute` with its folders as the disk spells them: the real path of its
 * nearest folder that is there (its links resolved, and, where the disk does
 * not tell case apart, its names as they are on it), then the rest as written.
 */
function onDisk(absolute: string): string {
  const rest: string[] = [];
  let at = path.resolve(absolute);
  for (;;) {
    try {
      return path.join(realpathSync.native(at), ...rest);
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return path.resolve(absolute);
      rest.unshift(path.basename(at));
      at = parent;
    }
  }
}

/** The parts of `absolute` below the library's root, its folders as the disk has them; null when it is not below it. */
function partsOf(root: string, absolute: string): string[] | null {
  const rel = path.relative(onDisk(root), onDisk(absolute));
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep);
}

/** Whether `absolute` is a film unit's cut record. */
export function isCutRecord(root: string, absolute: string): boolean {
  const parts = partsOf(root, absolute);
  const record = CUT_RECORD_PATH.split("/");
  if (!parts || parts.length < record.length + 1) return false;
  if (fold(parts.slice(-record.length).join("/")) !== fold(CUT_RECORD_PATH)) return false;
  try {
    if (projectKind(onDisk(root), parts[0]!) !== "film") return false;
    const ref = unitAt(onDisk(root), parts.slice(0, -record.length).join("/"));
    return ref !== null && ref !== undefined;
  } catch {
    return false;
  }
}

const namesReference = (name: string): boolean => fold(name).endsWith(REFERENCE_SUFFIX);

/**
 * Which level's folder `absolute` is, by where it is, whether or not it is
 * there: a series', an episode's, a scene's, a shot's. Null for any other
 * folder, and for a name no level has (one kept aside, "_old", or hidden).
 */
function levelAt(root: string, absolute: string): string | null {
  const parts = partsOf(root, absolute);
  if (!parts || (parts.length !== 3 && parts.length !== 5) || parts.some((part) => /^[._]/.test(part))) return null;
  const film = projectKind(onDisk(root), parts[0]!) === "film";
  if (parts[1] !== (film ? SCENES_CONTAINER : SERIES_CONTAINER)) return null;
  if (parts.length === 3) return film ? "scene" : "series";
  if (parts[3] !== (film ? SHOTS_CONTAINER : EPISODES_CONTAINER)) return null;
  return film ? "shot" : "episode";
}

/** Whether `absolute` is where a reference picture's record is, at any level. */
export function isReferenceRecord(root: string, absolute: string): boolean {
  const parts = partsOf(root, absolute);
  return parts !== null && parts.length > 2 && namesReference(parts.at(-1)!) && fold(parts.at(-2)!) === REFERENCES_DIR;
}

/**
 * The settings files the mode is read from when `absolute` is one of them,
 * nearest first, `absolute` first; null when it is not: a channel's or a
 * film's settings.yaml, and a series' (never a film's scene's).
 */
export function modeSettingsAt(root: string, absolute: string): string[] | null {
  const parts = partsOf(root, absolute);
  if (!parts || fold(parts.at(-1)!) !== SETTINGS) return null;
  const base = onDisk(root);
  const channel = parts[0]!;
  const channelFile = path.join(channelPath(base, channel), SETTINGS);
  const at = path.join(base, ...parts);
  if (same(at, channelFile)) return [channelFile];
  if (parts.length !== 4) return null;
  try {
    if (projectKind(base, channel) === "film") return null;
    const seriesFile = path.join(seriesPath(base, channel, parts[2]!), SETTINGS);
    return same(at, seriesFile) ? [seriesFile, channelFile] : null;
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
  for (const change of changes) {
    const named = change.named ?? path.relative(root, change.absolute).split(path.sep).join("/");
    if (isCutRecord(root, change.absolute)) {
      return {
        path: named,
        message: `${named} is the record a cut is held to (ADR-0073): it is a person's to change, not the agent's. Nothing was changed`,
      };
    }
    if (isReferenceRecord(root, change.absolute)) {
      return {
        path: named,
        message: `${named} is the record of a reference picture, which says whether the picture may be used (ADR-0095): it is a person's to change, not the agent's. The agent keeps one with pva_save_reference_picture. Nothing was changed`,
      };
    }
    const files = modeSettingsAt(root, change.absolute);
    if (!files) continue;
    const before = modeWith(files, null, null);
    const text = change.after === null ? null : typeof change.after === "function" ? change.after() : change.after.toString();
    const after = modeWith(files, files[0]!, text);
    if (before !== after) {
      return {
        path: named,
        message: `${named} would change the operator's agent.mode from ${before} to ${after} (ADR-0073): that is a person's to choose, not the agent's. Nothing was changed`,
      };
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
 */
export async function changesOfTree(root: string, from: string, to: string | null): Promise<FileChange[]> {
  const changes: FileChange[] = [];
  const add = async (file: string): Promise<void> => {
    changes.push({ absolute: file, after: null });
    if (to !== null) {
      const text = await fs.readFile(file).catch(() => null);
      changes.push({ absolute: path.join(to, path.relative(from, file)), after: text });
    }
  };
  /** Whether `file` is at a unit's record place, and that unit's folder is `from` or inside it. */
  const travelsWithItsUnit = (file: string): boolean => {
    const parts = path.resolve(file).split(path.sep);
    const record = CUT_RECORD_PATH.split("/");
    if (fold(parts.slice(-record.length).join("/")) !== fold(CUT_RECORD_PATH)) return false;
    const unit = parts.slice(0, -record.length).join(path.sep);
    const inside = path.relative(path.resolve(from), unit);
    return !inside.startsWith("..") && !path.isAbsolute(inside);
  };
  const renamed = to !== null && levelAt(root, from) !== null && levelAt(root, from) === levelAt(root, to);
  /** Whether `file` is a reference picture's record of a level that is renamed, or of one inside it. */
  const travelsWithItsLevel = (file: string): boolean => {
    if (!renamed || !isReferenceRecord(root, file)) return false;
    const holder = path.dirname(path.dirname(file));
    return levelAt(root, path.basename(holder) === REVISIONS_DIR ? path.dirname(holder) : holder) !== null;
  };
  const stat = await fs.lstat(from).catch(() => null);
  if (!stat) return changes;
  if (!stat.isDirectory()) {
    await add(from);
    return changes;
  }
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, entry.name);
      // What a record said before is kept in a folder of its name, that of one deleted since too: it goes as the record does.
      if (entry.isDirectory() && namesReference(entry.name)) {
        if (!travelsWithItsLevel(file)) changes.push({ absolute: file, after: null });
      } else if (entry.isDirectory()) await walk(file);
      else if (fold(entry.name) === SETTINGS) await add(file);
      else if (namesReference(entry.name)) {
        if (!travelsWithItsLevel(file)) await add(file);
      }
      else if (fold(entry.name) === fold(path.basename(CUT_RECORD_PATH)) && !travelsWithItsUnit(file)) await add(file);
    }
  };
  await walk(from);
  return changes;
}
