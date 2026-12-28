// ---------------------------------------------------------------------------
// Whether a cut is one the engine keeps a record of, for whoever takes it away
// ---------------------------------------------------------------------------
// What a person locked in a cut holds because the engine recorded the cut, and
// what was done to it is kept in its history. With its file gone there would be
// nothing to hold to them, and the next cut would read as a unit's first
// (ADR-0116). So the agent takes away no cut that has either: it changes one by
// the cut's tools. A person may, and the record then says so.
//
// Told by names, in a unit set aside as in one that is read: a person brings it
// back with what it has.
// ---------------------------------------------------------------------------

import { lstatSync } from "node:fs";
import * as path from "node:path";
import { CUT_HISTORY_DIR, guardedName } from "./engine-records.mjs";

const isThere = (file) => lstatSync(file, { throwIfNoEntry: false }) !== undefined;

/** Whether what is at `entry` is a unit's cut, or the folder it is in, and its record, or its history, is there. */
export function takesKeptCut(entry) {
  const [folder, name] = path.resolve(entry).split(path.sep).slice(-2).map(guardedName);
  const artifacts = folder === "artifacts" && name === "cut.json" ? path.dirname(entry) : name === "artifacts" ? entry : null;
  if (artifacts === null || !isThere(path.join(artifacts, "cut.json"))) return false;
  return isThere(path.join(artifacts, "cut-record.json")) || isThere(path.join(path.dirname(artifacts), CUT_HISTORY_DIR, "index.json"));
}
