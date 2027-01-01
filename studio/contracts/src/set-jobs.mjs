// ---------------------------------------------------------------------------
// The folders that a job of a 3D set is noted for (ADR-0138)
// ---------------------------------------------------------------------------
// A job a set has at a provider is noted beside the places, by the name of the
// set and of its place (layout.mjs). So while one is noted, that set's folder is
// not moved, renamed or deleted by the engine, nor is any folder it is in below
// its level: by its new name the set would have no job, and the step would be
// paid again. A level moved whole takes its notes with it.
//
// Whoever notes a job does it under the lock of the set's folder
// (file-locks.mjs), as whoever moves one holds it: of the two, one is first.
// ---------------------------------------------------------------------------

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { entryPathOf, foldPath, foldsCaseAt, realPathOf } from "./file-place.mjs";
import { LOCATIONS_DIR, PLACE_JOBS_DIR, isSetName, isSetStep } from "./layout.mjs";
import { readRegularFileSync } from "./regular-file.mjs";

const LONGEST_NOTE = 256 * 1024;
/** What is kept beside a note has a dot in its name. */
const NOTE = /^([^.]+)\.json$/;

const entriesOf = (dir) => fs.readdir(dir, { withFileTypes: true }).catch((error) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
  throw error;
});

/** What a note says of its job: null when that is over, and `step: null` when it cannot be read. */
function jobIn(file) {
  try {
    const { step, by, over } = JSON.parse(readRegularFileSync(file, { maxBytes: LONGEST_NOTE }).toString("utf-8"));
    if (typeof step !== "string" || step === "" || over === undefined) return { step: null, by: null };
    if (over !== null) return null;
    const names = [by?.channel, by?.series, by?.episode];
    return { step, by: names.every((name) => typeof name === "string") && by.series !== "_" ? names.join("/") : null };
  } catch (error) {
    return error?.code === "ENOENT" ? null : { step: null, by: null };
  }
}

/**
 * The jobs noted in a level: each with the folder of its set, as a path of the
 * level. A set of a film has one for each step, in a folder of its own; any
 * other has one (layout.mjs). Either form holds its set at every level: that a
 * folder is a film's is said by a file in it, which decides nothing here. By the
 * names these notes have alone: what is at any other is no note.
 */
export async function setJobsIn(level) {
  const jobs = [];
  const notes = path.join(level, PLACE_JOBS_DIR);
  for (const place of (await entriesOf(notes)).filter((one) => one.isDirectory())) {
    const add = (set, file) => {
      const job = jobIn(file);
      if (job) jobs.push({ set: `${LOCATIONS_DIR}/${place.name}/sets/${set}`, ...job });
    };
    const dir = path.join(notes, place.name);
    for (const entry of await entriesOf(dir)) {
      const at = path.join(dir, entry.name);
      const set = NOTE.exec(entry.name)?.[1];
      if (isSetName(set)) add(set, at);
      else if (entry.isDirectory() && isSetName(entry.name)) for (const step of await entriesOf(at)) if (isSetStep(NOTE.exec(step.name)?.[1])) add(entry.name, path.join(at, step.name));
    }
  }
  return jobs;
}

/**
 * The first job noted for a set that is at one of `targets`, or in one: null when
 * none is. Asked of every level that a target is in, down from the library.
 */
export async function setJobAt(root, levelDir, targets) {
  const library = await realPathOf(path.resolve(root));
  const levels = new Set([await realPathOf(path.resolve(levelDir))]);
  const at = [];
  for (const target of targets) {
    const entry = await entryPathOf(path.resolve(target));
    at.push(entry);
    for (let dir = path.dirname(entry); dir.startsWith(library + path.sep); dir = path.dirname(dir)) levels.add(dir);
  }
  for (const level of levels) {
    const jobs = await setJobsIn(level);
    if (jobs.length === 0) continue;
    const folds = await foldsCaseAt(level, true);
    const isAtOrIn = (place, folder) => `${foldPath(place, folds)}${path.sep}`.startsWith(`${foldPath(folder, folds)}${path.sep}`);
    for (const job of jobs) {
      const set = path.join(level, ...job.set.split("/"));
      const places = [set, await realPathOf(set)];
      if (at.some((target) => places.some((place) => isAtOrIn(place, target)))) return job;
    }
  }
  return null;
}
