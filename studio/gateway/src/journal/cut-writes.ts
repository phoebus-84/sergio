// ---------------------------------------------------------------------------
// A unit's cut written through the gateway's file routes keeps its record
// ---------------------------------------------------------------------------
// Every write through the cut store (@studio/film) leaves the cut's record
// (artifacts/cut-record.json), so a cut changed without it is noticed
// (ADR-0073). The gateway's file routes write any text of a unit, its
// `artifacts/cut.json` among them: a text written, made, uploaded, moved in
// or restored (the journal's undo of a `file-changed` is a restore). Those
// writes did not go through the store, so the record read them as a change
// made outside the tools, and in guarded mode held a person's edit of a
// locked clip until a person kept it.
//
// So the history that a file route changes files by (contracts file-history.mjs)
// is handed the record: it is asked for before the cut is written, and the two
// stand or fall together (`putCutWithRecord`), by the credential that asked: a
// person's write is kept; the agent's is recorded as the agent's, unless it
// went against a lock in guarded mode, where it is held as any change against
// a lock made outside the cut's tools is. Only what was written is accepted as
// whose it is: what another puts in the file after it is not.
//
// A film's units have a cut the engine keeps a record of, and so has a series'
// episode (ADR-0116).
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { DoorRefused } from "@studio/contracts/src/doors.mjs";
import type { FileHistory } from "@studio/contracts/src/file-history.mjs";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { CUT_TIMELINE_PATH } from "@studio/contracts/src/cut-timeline.mjs";
import { realPathOfSync } from "@studio/contracts/src/write-place.mjs";
import { FilmError, askCutRecord, cutPath, cutUnitDir, holdingCut, noteCutTaken, onceCutIsFree, putCutWithRecord, readCutRecord, unitLabel, type UnitRef } from "@studio/film";
import { unitAt, unitContaining } from "../events/production-watch.js";

/** The unit whose cut file `absolute` is, or null. */
export function cutUnitAt(root: string, absolute: string): UnitRef | null {
  const rel = relative(resolve(root), resolve(absolute)).split(sep).join("/");
  if (rel.startsWith("..") || !rel.endsWith(`/${CUT_TIMELINE_PATH}`)) return null;
  const folder = rel.slice(0, -CUT_TIMELINE_PATH.length - 1);
  try {
    const ref = unitAt(root, folder);
    if (!ref) return null;
    return resolve(cutPath(root, ref)) === resolve(absolute) ? ref : null;
  } catch {
    return null;
  }
}

/** The unit whose cut is read from the file that really is at `real`, or null: the cut may be a link to another file of its unit. */
function cutUnitReading(root: string, real: string): UnitRef | null {
  const ref = unitContaining(root, relative(realPathOfSync(root), real).split(sep).join("/"));
  if (!ref) return null;
  return realPathOfSync(cutPath(root, ref)) === real ? ref : null;
}

const refusals: Record<string, (error: FilmError) => Error> = {
  "cut-busy": (error) => Object.assign(new FilesBusyError(error.message), { why: error.message }),
  "bad-input": (error) => new DoorRefused("FORBIDDEN", error.message, { path: CUT_TIMELINE_PATH }),
};

/** A refusal of the film package as the history and the routes answer one. */
function asRefused<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    return rethrown(error);
  }
}
const rethrown = (error: unknown): never => {
  throw error instanceof FilmError && refusals[error.code] ? refusals[error.code]!(error) : error;
};

/** The records the engine keeps of a cut, for a history whose changes `by` asked for (FileHistory `recordOf`); `warn` is told of a step back that was not kept (ADR-0112). */
export const cutRecords = (root: string, by: "person" | "agent", warn?: (message: string) => void): NonNullable<FileHistory["recordOf"]> => ({ target, real, folder = false, from }) => {
  const ref = cutUnitAt(root, target) ?? cutUnitReading(root, real);
  // The unit comes with a folder; else, with no unit there, it is nobody's cut.
  if (!ref || (!folder && !existsSync(cutUnitDir(root, ref)))) return null;
  const label = unitLabel(ref);
  return {
    // The cut that comes with a folder is let go of by its writers where it was: its lock would come with it.
    hold: (work) => (folder ? onceCutIsFree(from ?? real, label, work) : holdingCut(cutPath(root, ref), label, work)).catch(rethrown),
    ask: () => asRefused(() => askCutRecord(root, ref)),
    keep: (bytes, put) => asRefused(() => putCutWithRecord(root, ref, by, bytes === null ? null : bytes.toString("utf-8"), put, {
      historyNotKept: (why) => warn?.(`the cut at ${put.named}: ${why}`),
    })),
  };
};

/** The records of a cut that is taken away (FileHistory `recordGone`): a person's says so in its record; the agent takes none away that has one (contracts doors.mjs). */
export const cutsGone = (root: string, by: "person" | "agent"): NonNullable<FileHistory["recordGone"]> => ({ target, real }) => {
  const ref = by === "person" ? cutUnitAt(root, target) ?? cutUnitReading(root, real) : null;
  if (!ref || !readCutRecord(root, ref)) return null;
  return {
    hold: (work) => holdingCut(cutPath(root, ref), unitLabel(ref), work).catch(rethrown),
    ask: () => asRefused(() => askCutRecord(root, ref)),
    gone: () => asRefused(() => noteCutTaken(root, ref)),
  };
};
