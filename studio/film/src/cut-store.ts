// ---------------------------------------------------------------------------
// A unit's cut on disk: read, checked, written, edited
// ---------------------------------------------------------------------------
// `artifacts/cut.json` is edited by the agent and by a person, sometimes in
// the same hour. Every write goes through here: the document is held to its
// contract, its revision goes up by one, and a writer that names the revision
// it read is refused when someone else wrote in between. The read, the check
// and the write are held together by a lock (cut-lock.ts), so that holds
// between two processes too.
//
// An edit is a list of small operations, applied together or not at all. A
// clip or a track a person locked is left as it is by the agent: that is how
// one shot of an automatic film stays hand-made.
//
// Every write leaves a record of what was stored (cut-record.ts), so a cut
// changed without going through here is noticed the next time it is read.
//
// Every write keeps the cut it replaced too (cut-history.ts), whoever wrote
// it: the last step can be undone, and done again, as a new revision: any by
// a person, its own by the agent.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  CUT_TIMELINE_PATH, clipEnd, cutDuration, emptyCut, hasCutErrors, validateCutTimeline,
  type CutClip, type CutFormat, type CutMarker, type CutMaster, type CutProblem, type CutTimeline, type CutTrack,
} from "@studio/contracts/src/cut-timeline.mjs";
import { referenceLook } from "@studio/contracts/src/research.mjs";
import type { FilmManifest } from "@studio/contracts/src/film.mjs";
import { placeAsked, putWithRecord, takeAway, type PutInPlace } from "@studio/contracts/src/guarded-write.mjs";
import { PathRefused, writePlaceSync } from "@studio/contracts/src/write-place.mjs";
import { writeAtomically } from "./authoring.js";
import { withCutLock, type CutLockOptions } from "./cut-lock.js";
import { isAgentsToTake, nextCutStep, noteCutSeen, noteCutStored, type CutHistoryEntry, type HistoryOptions, type StepMaker } from "./cut-history.js";
import {
  describeDrift, goneSince, driftOf, lockedTouched, modeOf, readCutRecord, recordPath,
  type CutDrift, type CutRecord, type CutWriter, type OutsideChange,
} from "./cut-record.js";
import { episodeFormat, projectFile, projectWord } from "./episode-cut.js";
import { FilmError, cutLevelOf, cutUnitDir, existingCutUnitDir, filmUnit, readManifest, unitLabel, type UnitRef } from "./units.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export type { CutTimeline, CutClip, CutTrack, CutProblem };

export const serialize = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
export const sha256 = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");

export const cutPath = (root: string, ref: UnitRef): string => join(cutUnitDir(root, ref), CUT_TIMELINE_PATH);

export interface StoredCut {
  /** The parsed cut, when the file is there and is JSON. */
  cut: CutTimeline | null;
  exists: boolean;
  /** sha256 of the file's bytes; null when there is none. */
  hash: string | null;
  problems: CutProblem[];
  /** How the file differs from what the studio last stored, when it was changed outside its tools; null otherwise. */
  outside: CutDrift | null;
}

/** A unit's cut as it is on disk, with what is wrong with it. Never throws for a bad file. */
export function readCut(root: string, ref: UnitRef): StoredCut {
  const path = cutPath(root, ref);
  if (!existsSync(path)) return { cut: null, exists: false, hash: null, problems: [], outside: goneSince(readCutRecord(root, ref), () => modeOf(root, ref)) };
  const text = textAt(path);
  if (text === null) return { cut: null, exists: true, hash: null, problems: [{ code: "not-a-file", path: "$", message: `${CUT_TIMELINE_PATH} is not a regular file: it is not read`, severity: "error" }], outside: null };
  const hash = sha256(text);
  const { cut, problems } = cutIn(text);
  return { cut, exists: true, hash, problems, outside: driftOf(readCutRecord(root, ref), hash, cut, () => modeOf(root, ref)) };
}

/** The text of the file at `path`; null when what is there is no regular file, or is longer than a cut may be, which is not read: a pipe would hold whoever did. */
function textAt(path: string): string | null {
  try {
    return readHeldTextSync("cut", path);
  } catch (error) {
    if (["NOT_A_REGULAR_FILE", "FILE_TOO_LARGE"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/** The cut that a file's text says, with what is wrong with it. */
function cutIn(text: string): Pick<StoredCut, "cut" | "problems"> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    return { cut: null, problems: [{ code: "json", path: "$", message: `${CUT_TIMELINE_PATH} is not JSON: ${error instanceof Error ? error.message : String(error)}`, severity: "error" }] };
  }
  const problems = validateCutTimeline(doc);
  return { cut: isLaid(doc) ? doc : null, problems };
}

const isMapping = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a document has what makes a cut one to go through, whatever else is wrong with it: tracks, each with clips. */
function isLaid(doc: unknown): doc is CutTimeline {
  return isMapping(doc) && Array.isArray(doc.tracks) && doc.tracks.every((track) => isMapping(track) && Array.isArray(track.clips) && track.clips.every(isMapping));
}

/** Refuse to write what is no cut. */
function refuseInvalid(ref: UnitRef, problems: CutProblem[]): void {
  const errors = problems.filter((p) => p.severity === "error");
  if (errors.length > 0) throw new FilmError(`the cut of ${unitLabel(ref)} was not written: ${errors.map((p) => `${p.path} ${p.message}`).slice(0, 5).join("; ")}`, "invalid-cut", problems);
}

/**
 * Refuse to build on a cut that was changed outside the tools against a
 * person's lock, unless a person is the one going on.
 */
function refuseHeld(ref: UnitRef, stored: StoredCut, by: CutWriter | "render"): void {
  if (stored.outside?.held && by !== "person") {
    throw new FilmError(describeDrift(unitLabel(ref), stored.outside), "outside-change");
  }
}

/** The entry the record keeps of a drift that is being accepted. */
function accepted(drift: CutDrift, by: CutWriter | "render"): OutsideChange {
  return {
    at: new Date().toISOString(), hash: drift.hash, revision: drift.revision, fromRevision: drift.recorded.revision,
    touched: drift.touched,
    accepted: drift.touched.length === 0 ? "nothing-locked" : by === "person" && drift.mode !== "free" ? "person" : "free",
  };
}

/** Where the cut is written, and its record beside it: refused when a link leads out of the unit, before its lock or anything else is made there (ADR-0104). */
function cutToWrite(root: string, ref: UnitRef): string {
  const path = cutPath(root, ref);
  try {
    for (const file of [path, recordPath(root, ref)]) writePlaceSync(cutUnitDir(root, ref), cutUnitDir(root, ref), file);
  } catch (error) {
    if (!(error instanceof PathRefused)) throw error;
    throw new FilmError(`the cut of ${unitLabel(ref)} was not written: a symbolic link leads it out of the unit`, "bad-input");
  }
  if (statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory() === false) {
    throw new FilmError(`the cut of ${unitLabel(ref)} was not written: a file stands where its ${basename(dirname(path))} folder goes. Take it away, or give it another name, and ask again`, "blocked");
  }
  return path;
}

/** Write the record of a cut whose bytes are `text`. The caller holds the cut's lock. */
function record(root: string, ref: UnitRef, cut: CutTimeline, text: string, by: CutRecord["by"], outside: OutsideChange[]): void {
  const next: CutRecord = {
    revision: revisionOf(cut), hash: sha256(text), by, at: new Date().toISOString(), cut,
    ...(outside.length > 0 ? { outside: outside.slice(-20) } : {}),
  };
  writeAtomically(recordPath(root, ref), serialize(next), "cut-record");
}

/** The format a unit's cut is made in: a film's, by its manifest; an episode's, by the timeline compiled for it. */
export function formatOf(root: string, ref: UnitRef): CutFormat {
  if (cutLevelOf(root, ref) === "episode") return episodeFormat(root, ref);
  const { manifest } = readManifest<FilmManifest>(root, filmUnit(ref.channel));
  const format = manifest?.format;
  if (!format || !Number.isInteger(format.width) || !Number.isInteger(format.height) || !Number.isInteger(format.fps)) {
    throw new FilmError(`${ref.channel}/film.yaml states no usable format`, "bad-manifest");
  }
  return { id: format.id, width: format.width, height: format.height, fps: format.fps };
}

export interface WriteCutOptions extends CutLockOptions, HistoryOptions {
  /** The revision the writer read. A cut that moved on since is not overwritten. */
  expectedRevision?: number;
  /** Who writes: a person (the default), the agent, or an assembly. */
  by?: CutWriter;
  /** Of an assembly: who asked for it, kept with its step. */
  askedBy?: Editor;
}

/**
 * The revision a writer names a stored cut by: its own when it is a whole
 * number from 1 that one more still counts, else 0, as for no cut at all. A cut broken from outside may
 * hold none, or a word; its status says `revision: null` (#249), and a writer
 * that read it guards its write with 0 (#250).
 */
export function revisionOf(cut: CutTimeline | null | undefined): number {
  const revision: unknown = cut?.revision;
  // Below Number.MAX_SAFE_INTEGER: there, one more is the same number, and the
  // guard of a write (`current + 1`, compared) stops guarding.
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 1 && revision < Number.MAX_SAFE_INTEGER ? revision : 0;
}

/**
 * Refuse the agent a cut that does not keep what a person locked as it was:
 * a locked clip or track changed, moved or removed, a track holding a locked
 * clip removed, or a lock set or taken off. One rule, `lockedTouched`, for
 * the agent's operations, its whole cut and a change found outside the
 * tools; refused as an operation on a locked clip is (`bad-edit`), in either
 * mode: the mode is about work done outside the tools.
 */
export function refuseLockedToAgent(before: CutTimeline | null, after: CutTimeline): void {
  if (!before) return;
  const touched = lockedTouched(before, after);
  if (touched.length === 0) return;
  const locks = touched.filter((what) => what.startsWith("the lock on "));
  const kept = touched.filter((what) => !what.startsWith("the lock on "));
  const said = [
    ...(kept.length > 0 ? [`${kept.join(", ")} ${kept.length > 1 ? "are" : "is"} locked by a person`] : []),
    ...(locks.length > 0 ? [`only a person locks or unlocks (${locks.join(", ")})`] : []),
  ];
  throw new FilmError(`the agent's cut was not written: ${said.join("; ")}`, "bad-edit");
}

/** The files a cut names, as its sources do: each once, with its place on disk. */
function filesOf(root: string, ref: UnitRef, cut: CutTimeline | null): Map<string, string> {
  const files = new Map<string, string>();
  for (const { source } of (cut?.tracks ?? []).flatMap((track) => (Array.isArray(track?.clips) ? track.clips : []))) {
    if (typeof source?.path === "string") files.set(source.path, join(cutUnitDir(root, ref), source.path));
    else if (typeof source?.project === "string") {
      const { file, refused } = projectFile(root, ref, source.project);
      // One that is not an episode's to use is not looked into: its check and its render refuse it.
      if (!refused || projectWord(root, ref) === "film") files.set(`the ${projectWord(root, ref)}'s ${source.project}`, file);
    }
  }
  return files;
}

/**
 * Refuse a cut that comes to use a picture kept as a reference only
 * (ADR-0095), whoever writes it. One that names it already, by a file changed
 * outside the tools or a record made since, can still be edited: its check
 * and its render refuse it until the clip is taken out.
 */
function refuseReferences(root: string, ref: UnitRef, before: CutTimeline | null, after: CutTimeline): void {
  const had = filesOf(root, ref, before);
  const look = referenceLook(root, ref.channel);
  for (const [named, file] of filesOf(root, ref, after)) {
    const kept = had.has(named) ? null : look.refusal(file, named);
    if (kept) throw new FilmError(kept, "reference-only");
  }
}

/**
 * Refuse a cut that comes to name a file in one of the engine's own folders,
 * whose names begin with a dot: a file's proxy, a kept version, a piece of a
 * render (ADR-0111). They are made from the work and dropped to free space;
 * a clip names the file itself. No route shows, measures or makes a proxy of
 * a file so named, so an editor could not show the clip. One that names such
 * a file already is read, rendered and edited as ever, as for a reference; so
 * a step of the cut's history that leads to one is not asked.
 */
function refuseEngineFiles(ref: UnitRef, before: CutTimeline | null, after: CutTimeline): void {
  const sources = (cut: CutTimeline | null): string[] => (cut?.tracks ?? []).flatMap((track) => (Array.isArray(track?.clips) ? track.clips : []))
    .flatMap(({ source }) => [source?.path, source?.project].filter((file): file is string => typeof file === "string"));
  const had = new Set(sources(before));
  const own = sources(after).find((file) => !had.has(file) && file.split("/").some((name) => name.startsWith(".")));
  if (own) throw new FilmError(`the cut of ${unitLabel(ref)} was not written: ${own} is in one of the engine's own folders, not a file of the work, or has a name of that kind, beginning with a dot. A clip names the file itself; its proxy is played in its place, and is never its source`, "bad-edit");
}

/** Check and write a cut, and record what was written. The caller holds the cut's lock. */
function storeCut(
  root: string, ref: UnitRef, cut: CutTimeline, expectedRevision: number | undefined, stillHeld: () => void, by: CutWriter, way?: "undo" | "redo", options: Pick<WriteCutOptions, "askedBy" | "historyNotKept"> = {},
): CutTimeline {
  const stored = readCut(root, ref);
  if (stored.exists && stored.hash === null) throw new FilmError(`the cut of ${unitLabel(ref)} was not written: ${stored.problems[0]!.message}. Take away what is in its place first`, "invalid-cut", stored.problems);
  refuseHeld(ref, stored, by);
  if (!isLaid(cut)) refuseInvalid(ref, validateCutTimeline(cut));
  // One that cannot be read says nothing of what was locked: the record does, and it is held to that.
  const unread = stored.exists && !stored.cut && stored.outside?.mode === "guarded" ? readCutRecord(root, ref) : null;
  if (by === "agent") refuseLockedToAgent(unread && !unread.takenAway ? unread.cut : stored.cut, cut);
  refuseReferences(root, ref, stored.cut, cut);
  if (!way) refuseEngineFiles(ref, stored.cut, cut);
  // One that is gone goes on from what was recorded of it; to whoever finds none, it is at 0, as a unit's first is.
  const gone = stored.exists ? null : stored.outside;
  const current = gone ? gone.recorded.revision : revisionOf(stored.cut);
  if (expectedRevision !== undefined && expectedRevision !== current && !(gone && expectedRevision === 0)) {
    throw new FilmError(
      `the cut of ${unitLabel(ref)} is at revision ${current}, not ${expectedRevision}: someone changed it since it was read. Read it again and repeat the edit`,
      "revision-conflict",
    );
  }
  const next: CutTimeline = { ...cut, unit: { channel: ref.channel, series: ref.series, episode: ref.episode }, revision: current + 1 };
  const problems = validateCutTimeline(next);
  refuseInvalid(ref, problems);
  stillHeld();
  const text = serialize(next);
  const path = cutPath(root, ref);
  const known = readCutRecord(root, ref);
  const earlier = known?.outside ?? [];
  // Both asked for before either is written; and with no record, no cut.
  placeAsked(path, { here: true });
  placeAsked(recordPath(root, ref), { own: "cut-record", here: true });
  const was = stored.exists ? textAt(path) : null;
  putWithRecord({
    named: `the cut of ${unitLabel(ref)}`,
    put: () => writeAtomically(path, text),
    back: () => (was === null ? takeAway(path, { own: "cut-record" }) : writeAtomically(path, was)),
    record: () => record(root, ref, next, text, by, stored.outside && !stored.outside.takenAway ? [...earlier, accepted(stored.outside, by)] : earlier),
  });
  // After the pair, and still under the lock: the history follows the cut. It may fail alone, and says so.
  noteCutStored(root, ref, gone ? known!.cut : stored.cut, next, { by, ...(options.askedBy ? { askedBy: options.askedBy } : {}) }, way, options);
  return next;
}

/**
 * Take note of a cut changed outside the tools before building on it.
 *
 * A change the operator's mode accepts is written into the record, so it is
 * accepted once and stays in the cut's history; one that is held is refused
 * here unless `by` is a person, whose word is what it waits for. A cut older
 * than the record gets its first one. Returns the change that was accepted,
 * or null when the cut is the one the studio stored.
 */
export function acceptOutsideCut(root: string, ref: UnitRef, by: "person" | "render", options: CutLockOptions & HistoryOptions = {}): CutDrift | null {
  existingCutUnitDir(root, ref);
  const before = readCut(root, ref);
  if (!before.exists && by === "person" && before.outside && !before.outside.takenAway) {
    return withCutLock(cutToWrite(root, ref), unitLabel(ref), () => (sayTakenAway(root, ref) ? before.outside : null), options);
  }
  if (!before.exists || !before.cut || before.hash === null) return null;
  if (!before.outside && readCutRecord(root, ref)) return null;
  return withCutLock(cutToWrite(root, ref), unitLabel(ref), (stillHeld) => {
    const stored = readCut(root, ref);
    if (!stored.cut || stored.hash === null) return null;
    const known = readCutRecord(root, ref);
    if (known && !stored.outside) return null;
    refuseHeld(ref, stored, by);
    stillHeld();
    const text = textAt(cutPath(root, ref));
    if (text === null || sha256(text) !== stored.hash) return null; // it moved again: the next read takes note
    const earlier = known?.outside ?? [];
    record(root, ref, stored.cut, text, known ? "outside" : "unknown", stored.outside ? [...earlier, accepted(stored.outside, by)] : earlier);
    // A change kept is a step like another: it can be taken back.
    noteCutSeen(root, ref, stored.cut, "outside", options);
    return stored.outside;
  }, options);
}

/** Say in the record that a person took the cut away, where its file is not there. The caller holds the cut's lock. */
function sayTakenAway(root: string, ref: UnitRef): boolean {
  const known = readCutRecord(root, ref);
  if (!known || existsSync(cutPath(root, ref))) return false;
  writeAtomically(recordPath(root, ref), serialize({ ...known, takenAway: { by: "person", at: new Date().toISOString() } } satisfies CutRecord), "cut-record");
  return true;
}

/**
 * Take note that the unit's cut was taken away by a person, for a writer the
 * caller knows that does not go through the store (`putCutWithRecord`): its
 * file deleted, or moved elsewhere. The record says so, so that the unit does
 * not read as one that never had a cut, nor what comes after as its first.
 */
export function noteCutTaken(root: string, ref: UnitRef, options: CutLockOptions = {}): void {
  withCutLock(cutToWrite(root, ref), unitLabel(ref), () => sayTakenAway(root, ref), options);
}

/**
 * Ask whether the record of a unit's cut may be written, before the cut is:
 * refused as the doors refuse (contracts doors.mjs), or as a cut that a link
 * leads out of its unit is.
 */
export function askCutRecord(root: string, ref: UnitRef): void {
  cutToWrite(root, ref);
  placeAsked(recordPath(root, ref), { own: "cut-record", here: true });
}

/**
 * Put a cut in its file with its record, or neither, for a writer the caller
 * knows that does not go through the store: the gateway's file routes (a text
 * written, created, uploaded, moved in or restored, the journal's undo among
 * them), with the credential that asked. Without the record their write reads as
 * a change made outside the tools, and a person's legitimate edit is held.
 *
 * `text` is what is put there, and that alone is recorded as the asker's: what
 * another writes in the file after it is a change like any other. Null, for a
 * folder that brings its cut with it: what is there once it is put. Both are made
 * under the cut's lock, so that whoever edits the cut finds it before or after.
 *
 * A folder that brings its cut is no write of it: one that went against a lock
 * while it was away is held as a change made outside the tools is, whoever moved
 * the folder.
 *
 * A person's write is kept, as a save in the editor is. The agent's is
 * recorded as the agent's unless it went against a person's lock in guarded
 * mode: then it is left held, as any change against a lock made outside the
 * cut's own tools is. What is no cut has no record: its status says so.
 *
 * The history follows the pair, under the same lock, and may fail alone
 * (`historyNotKept`). In it the agent's write is a step `outside`: a file is
 * replaced whole, and nobody here knows that what it held was the cut last
 * kept, so the step is not known to be the agent's alone (ADR-0112, point 6).
 *
 * Answers what puts the record, and the history, back as they were.
 */
export function putCutWithRecord(root: string, ref: UnitRef, by: "person" | "agent", text: string | null, { named, put, back }: PutInPlace, options: CutLockOptions & HistoryOptions = {}): () => void {
  const path = cutToWrite(root, ref);
  const file = recordPath(root, ref);
  /** The record of `content`; answers what comes after it: the history, and then what puts both back. */
  const write = (content: string): (() => () => void) => {
    const none = () => () => undefined;
    const { cut } = cutIn(content);
    const known = readCutRecord(root, ref);
    const drift = driftOf(known, sha256(content), cut, () => modeOf(root, ref));
    if (!cut || (known && !drift) || (drift?.held && (by === "agent" || text === null))) return none;
    const was = existsSync(file) ? textAt(file) : null;
    const earlier = known?.outside ?? [];
    record(root, ref, cut, content, by, drift && !known?.takenAway ? [...earlier, accepted(drift, by)] : earlier);
    return () => {
      const unnoted = noteCutSeen(root, ref, cut, by === "agent" ? "outside" : by, options);
      return () => locked(() => {
        if (was === null) takeAway(file, { own: "cut-record" });
        else writeAtomically(file, was, "cut-record");
        unnoted();
      });
    };
  };
  const locked = <T>(work: (stillHeld: () => void) => T): T => withCutLock(path, unitLabel(ref), work, options);
  // Its lock is in the folder that comes, and is taken once it is there.
  if (text === null) return putWithRecord({ named, put, back, record: () => locked(() => { const there = existsSync(path) ? textAt(path) : null; return there === null ? () => undefined : write(there)(); }) });
  return locked((stillHeld) => {
    stillHeld();
    return putWithRecord({ named, put, back, record: () => write(text) })();
  });
}

/**
 * Write a unit's cut. Refused when it has an error, or when `expectedRevision`
 * is not the revision on disk. The stored revision is the previous one plus one.
 * One writer at a time, on this machine: two that name the same revision
 * cannot both be accepted.
 */
export function writeCut(root: string, ref: UnitRef, cut: CutTimeline, options: WriteCutOptions = {}): CutTimeline {
  existingCutUnitDir(root, ref);
  return withCutLock(cutToWrite(root, ref), unitLabel(ref), (stillHeld) => storeCut(root, ref, cut, options.expectedRevision, stillHeld, options.by ?? "person", undefined, options), options);
}

/** The unit's cut, or an empty one in the format of its film, or of its episode, when it has none yet. */
export function cutOrEmpty(root: string, ref: UnitRef): CutTimeline {
  const stored = readCut(root, ref);
  if (stored.exists && !stored.cut) throw new FilmError(`the cut of ${unitLabel(ref)} cannot be read: ${stored.problems[0]?.message ?? "it is not a cut"}`, "invalid-cut", stored.problems);
  return stored.cut ?? { ...emptyCut(ref, formatOf(root, ref)), revision: 0 };
}

// ── Editing ─────────────────────────────────────────────────────────────────

type Patch<T> = { [K in keyof T]?: T[K] | null };

export type CutOp =
  | { op: "add-track"; track: Omit<CutTrack, "clips"> & { clips?: CutClip[] }; index?: number }
  | { op: "remove-track"; track: string }
  | { op: "set-track"; track: string; set: Patch<Omit<CutTrack, "id" | "kind" | "clips">> }
  | { op: "move-track"; track: string; index: number }
  | { op: "add-clip"; track: string; clip: Omit<CutClip, "at"> & { at?: number }; after?: string; ripple?: boolean }
  | { op: "set-clip"; clip: string; set: Patch<Omit<CutClip, "id">> }
  | { op: "remove-clip"; clip: string; ripple?: boolean }
  | { op: "move-clip"; clip: string; at?: number; track?: string; after?: string | null; ripple?: boolean }
  | { op: "split-clip"; clip: string; at: number; newId: string }
  | { op: "set-master"; set: Patch<CutMaster> }
  | { op: "set-marker"; marker: CutMarker }
  | { op: "remove-marker"; marker: string };

export type Editor = "agent" | "person";

function applyPatch<T extends object>(target: T, patch: Patch<T>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete (target as Record<string, unknown>)[key];
    else if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  }
}

const sortByStart = (track: CutTrack): void => {
  track.clips.sort((a, b) => a.at - b.at);
};

/**
 * Apply operations to a cut, in order, to a copy. Nothing is written.
 *
 * The agent cannot change, move or remove a clip a person locked, nor a clip
 * of a locked track, nor lock or unlock anything, nor move a locked clip by a
 * ripple, nor add a track with a locked clip in it: locking is how a person
 * says "this one is mine".
 */
export function applyCutOps(cut: CutTimeline, ops: readonly CutOp[], editor: Editor = "person"): CutTimeline {
  const next = structuredClone(cut);
  const refuse = (index: number, message: string): never => {
    throw new FilmError(`operation ${index + 1} (${ops[index]!.op}): ${message}`, "bad-edit");
  };
  const trackOf = (index: number, id: string): CutTrack => next.tracks.find((track) => track.id === id) ?? refuse(index, `there is no track "${id}"`);
  const find = (index: number, id: string): { track: CutTrack; clip: CutClip; position: number } => {
    for (const track of next.tracks) {
      const position = track.clips.findIndex((clip) => clip.id === id);
      if (position >= 0) return { track, clip: track.clips[position]!, position };
    }
    return refuse(index, `there is no clip "${id}"`);
  };
  const guard = (index: number, track: CutTrack, clip?: CutClip): void => {
    if (editor !== "agent") return;
    if (track.locked) refuse(index, `track "${track.id}" is locked by a person`);
    if (clip?.locked) refuse(index, `clip "${clip.id}" is locked by a person`);
  };
  const guardLock = (index: number, patch: { locked?: unknown }): void => {
    if (editor === "agent" && patch.locked !== undefined) refuse(index, "only a person locks or unlocks");
  };
  /**
   * Shift every clip of a track that starts at or after a frame: a ripple.
   * The agent's moves no clip a person locked.
   */
  const shift = (index: number, track: CutTrack, from: number, by: number, except?: CutClip): void => {
    for (const clip of track.clips) {
      if (clip === except || clip.at < from) continue;
      const at = Math.max(0, clip.at + by);
      if (editor === "agent" && clip.locked && at !== clip.at) refuse(index, `clip "${clip.id}" is locked by a person: the ripple would move it`);
      clip.at = at;
    }
  };

  const apply = (operation: CutOp, index: number): void => {
    switch (operation.op) {
      case "add-track": {
        if (next.tracks.some((track) => track.id === operation.track.id)) refuse(index, `track "${operation.track.id}" already exists`);
        guardLock(index, operation.track);
        for (const clip of operation.track.clips ?? []) guardLock(index, clip);
        const track: CutTrack = { ...operation.track, clips: operation.track.clips ?? [] };
        next.tracks.splice(operation.index ?? next.tracks.length, 0, track);
        break;
      }
      case "remove-track": {
        const track = trackOf(index, operation.track);
        guard(index, track);
        if (editor === "agent" && track.clips.some((clip) => clip.locked)) refuse(index, `track "${track.id}" has a clip locked by a person`);
        if (next.tracks.length === 1) refuse(index, "a cut keeps at least one track");
        next.tracks = next.tracks.filter((candidate) => candidate !== track);
        for (const other of next.tracks) {
          if (!other.duck) continue;
          other.duck.under = other.duck.under.filter((id) => id !== track.id);
          if (other.duck.under.length === 0) delete other.duck;
        }
        break;
      }
      case "set-track": {
        const track = trackOf(index, operation.track);
        guard(index, track);
        guardLock(index, operation.set);
        applyPatch(track, operation.set);
        break;
      }
      case "move-track": {
        const track = trackOf(index, operation.track);
        guard(index, track);
        if (!Number.isInteger(operation.index) || operation.index < 0 || operation.index >= next.tracks.length) {
          refuse(index, `index ${String(operation.index)} is no place among ${next.tracks.length} track(s): 0 to ${next.tracks.length - 1}`);
        }
        // Its place among the tracks, counted once it is taken out. Picture tracks stack in this order; a duck names tracks by id, and stays.
        next.tracks = next.tracks.filter((candidate) => candidate !== track);
        next.tracks.splice(operation.index, 0, track);
        break;
      }
      case "add-clip": {
        const track = trackOf(index, operation.track);
        guard(index, track);
        guardLock(index, operation.clip);
        if (next.tracks.some((t) => t.clips.some((clip) => clip.id === operation.clip.id))) refuse(index, `clip "${operation.clip.id}" already exists`);
        let at = operation.clip.at;
        if (operation.after !== undefined) {
          const anchor = track.clips.find((clip) => clip.id === operation.after) ?? refuse(index, `track "${track.id}" has no clip "${operation.after}"`);
          at = clipEnd(anchor) - (operation.clip.transitionIn?.duration ?? 0);
        }
        if (at === undefined) {
          const last = track.clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0);
          at = Math.max(0, last - (track.clips.length > 0 ? operation.clip.transitionIn?.duration ?? 0 : 0));
        }
        const clip: CutClip = { ...operation.clip, at };
        if (operation.ripple) shift(index, track, at + (clip.transitionIn?.duration ?? 0), clip.duration - (clip.transitionIn?.duration ?? 0));
        track.clips.push(clip);
        sortByStart(track);
        break;
      }
      case "set-clip": {
        const { track, clip } = find(index, operation.clip);
        guard(index, track, clip);
        guardLock(index, operation.set);
        applyPatch(clip, operation.set);
        sortByStart(track);
        break;
      }
      case "remove-clip": {
        const { track, clip } = find(index, operation.clip);
        guard(index, track, clip);
        track.clips = track.clips.filter((candidate) => candidate !== clip);
        if (operation.ripple) shift(index, track, clip.at, -clip.duration);
        break;
      }
      case "move-clip": {
        const found = find(index, operation.clip);
        guard(index, found.track, found.clip);
        const target = operation.track ? trackOf(index, operation.track) : found.track;
        guard(index, target);
        if (target.kind !== found.track.kind) refuse(index, `a ${found.track.kind === "video" ? "picture" : "sound"} clip stays on a ${found.track.kind === "video" ? "picture" : "sound"} track`);
        const clip = found.clip;
        found.track.clips = found.track.clips.filter((candidate) => candidate !== clip);
        if (operation.ripple) shift(index, found.track, clip.at, -clip.duration);
        let at = operation.at ?? clip.at;
        if (operation.after === null) at = 0;
        else if (operation.after !== undefined) {
          const anchor = target.clips.find((candidate) => candidate.id === operation.after) ?? refuse(index, `track "${target.id}" has no clip "${operation.after}"`);
          at = clipEnd(anchor) - (clip.transitionIn?.duration ?? 0);
        }
        if (operation.ripple) shift(index, target, at, clip.duration);
        clip.at = Math.max(0, at);
        target.clips.push(clip);
        sortByStart(target);
        break;
      }
      case "split-clip": {
        const { track, clip } = find(index, operation.clip);
        guard(index, track, clip);
        if (!(operation.at > clip.at && operation.at < clipEnd(clip))) refuse(index, `frame ${operation.at} is not inside clip "${clip.id}" (${clip.at}–${clipEnd(clip)})`);
        if (next.tracks.some((t) => t.clips.some((candidate) => candidate.id === operation.newId))) refuse(index, `clip "${operation.newId}" already exists`);
        const first = operation.at - clip.at;
        // Whole, with its link: both halves belong with what the clip belonged with.
        const second: CutClip = { ...structuredClone(clip), id: operation.newId, at: operation.at, duration: clip.duration - first };
        // The second half starts where the first stops in the source, at the clip's speed.
        second.in = Math.round(((clip.in ?? 0) + (first / next.format.fps) * (clip.speed ?? 1)) * 1e6) / 1e6;
        delete second.transitionIn;
        if (track.kind === "audio") delete second.fadeIn;
        else if (second.audio) delete second.audio.fadeIn;
        clip.duration = first;
        delete clip.transitionOut;
        if (track.kind === "audio") delete clip.fadeOut;
        else if (clip.audio) delete clip.audio.fadeOut;
        track.clips.push(second);
        sortByStart(track);
        break;
      }
      case "set-master": {
        const master = { ...(next.master ?? {}) };
        applyPatch(master, operation.set);
        if (Object.keys(master).length === 0) delete next.master;
        else next.master = master;
        break;
      }
      case "set-marker": {
        const markers = (next.markers ?? []).filter((marker) => marker.id !== operation.marker.id);
        markers.push(operation.marker);
        next.markers = markers.sort((a, b) => a.at - b.at);
        break;
      }
      case "remove-marker": {
        next.markers = (next.markers ?? []).filter((marker) => marker.id !== operation.marker);
        if (next.markers.length === 0) delete next.markers;
        break;
      }
      default:
        refuse(index, "is not an operation on a cut");
    }
  };
  ops.forEach((operation, index) => {
    if (!isMapping(operation)) throw new FilmError(`operation ${index + 1} is not an operation on a cut`, "bad-edit");
    try {
      apply(operation, index);
    } catch (error) {
      // A track, a clip or a set that is not one has none of what is looked for in it.
      if (error instanceof TypeError) refuse(index, "what it is given is not what it takes");
      throw error;
    }
  });
  if (!isLaid(next)) throw new FilmError("the operations leave no cut: a track has clips, and each is a mapping", "bad-edit", validateCutTimeline(next));
  // Each operation is refused above with what it did; this is the rule they
  // stand for, the one a whole cut is held to as well.
  if (editor === "agent") refuseLockedToAgent(cut, next);
  return next;
}

export interface EditCutResult {
  cut: CutTimeline;
  /** Warnings of the cut as written. */
  problems: CutProblem[];
  frames: number;
}

/**
 * Edit a unit's cut and write it: the operations hold together, or nothing
 * changes. The cut is read, edited and written under its lock, so an edit
 * that names no revision is applied to the cut as it then is, after any
 * other writer's, and never on top of it.
 */
export function editCut(
  root: string, ref: UnitRef, ops: readonly CutOp[], options: WriteCutOptions & { editor?: Editor } = {},
): EditCutResult {
  existingCutUnitDir(root, ref);
  const editor = options.editor ?? "person";
  const written = withCutLock(cutToWrite(root, ref), unitLabel(ref), (stillHeld) => {
    // Before the operations are applied: on a cut that is held, what they
    // would be refused for is beside the point.
    const stored = readCut(root, ref);
    refuseHeld(ref, stored, editor);
    const current = cutOrEmpty(root, ref);
    const at = revisionOf(current);
    if (stored.exists && options.expectedRevision !== undefined && options.expectedRevision !== at) {
      throw new FilmError(
        `the cut of ${unitLabel(ref)} is at revision ${at}, not ${options.expectedRevision}: someone changed it since it was read. Read it again and repeat the edit`,
        "revision-conflict",
      );
    }
    const edited = applyCutOps(current, ops, editor);
    return storeCut(root, ref, edited, stored.exists ? at : options.expectedRevision, stillHeld, editor, undefined, { historyNotKept: options.historyNotKept });
  }, options);
  return { cut: written, problems: validateCutTimeline(written), frames: cutDuration(written) };
}

// ── Taking a step back, and doing it again ──────────────────────────────────

export interface CutStepOptions extends CutLockOptions, HistoryOptions {
  /** The revision the asker read. A cut that moved on since is left as it is. */
  expectedRevision?: number;
  /** Who asks: a person (the default) or the agent. */
  by?: Editor;
}

export interface CutStepResult extends EditCutResult {
  /** The step taken back, or done again: who had made it, when, and what it changed. */
  step: CutHistoryEntry;
}

/**
 * Refuse the agent a step that is not its own: a person's edit is a person's
 * to take back and to do again (ADR-0112, as ADR-0106 has it of a result
 * chosen). Its own are its edits and the assemblies it asked for. A change
 * found on disk is anyone's, a person's by hand as well, so it is not its own.
 * One of its own that a person took back is the person's to do again.
 */
function refuseOthersStep(ref: UnitRef, way: "undo" | "redo", step: StepMaker): void {
  if (isAgentsToTake(way, step)) return;
  if (way === "redo" && step.takenBackBy === "person") {
    throw new FilmError(`the step that made revision ${step.revision} of the cut of ${unitLabel(ref)} was taken back by a person: it is a person's to do again. Ask them, or leave the cut as it is`, "operator");
  }
  const whose = step.by === "person" || step.askedBy === "person" ? "a person's" : step.by === "outside" ? "a change made outside the tools, which may be a person's" : "not the agent's own";
  throw new FilmError(`the step that made revision ${step.revision} of the cut of ${unitLabel(ref)} is ${whose}: the agent ${way === "undo" ? "takes back" : "does again"} only its own. Edit the cut as it is, or ask the person to ${way === "undo" ? "take it back" : "do it again"}`, "operator");
}

function stepCut(root: string, ref: UnitRef, way: "undo" | "redo", options: CutStepOptions): CutStepResult {
  existingCutUnitDir(root, ref);
  const by = options.by ?? "person";
  const nothing = `nothing-to-${way}` as const;
  return withCutLock(cutToWrite(root, ref), unitLabel(ref), (stillHeld) => {
    const stored = readCut(root, ref);
    if (!stored.cut) throw new FilmError(`${unitLabel(ref)} has no cut a step can be ${way === "undo" ? "taken back in" : "done again in"}`, nothing);
    // A cut held for a change against a lock waits for a person to keep it, or to put back what was locked: a step is neither.
    if (stored.outside?.held) throw new FilmError(describeDrift(unitLabel(ref), stored.outside), "outside-change");
    const current = revisionOf(stored.cut);
    if (options.expectedRevision !== undefined && options.expectedRevision !== current) {
      throw new FilmError(
        `the cut of ${unitLabel(ref)} is at revision ${current}, not ${options.expectedRevision}: someone changed it since it was read. Read it again before a step is ${way === "undo" ? "taken back" : "done again"}`,
        "revision-conflict",
      );
    }
    const next = nextCutStep(root, ref, stored.cut, way, by === "agent" ? (step) => refuseOthersStep(ref, way, step) : undefined);
    if (!next.entry && next.damaged) throw new FilmError(`no step of the cut of ${unitLabel(ref)} was ${way === "undo" ? "taken back" : "done again"}, and nothing was written: ${next.damaged}. The cut itself is as it was; its history goes on from the next edit`, "history-damaged");
    if (!next.entry) throw new FilmError(way === "undo" ? `the cut of ${unitLabel(ref)} has no step to take back: none was made since its history is kept, or the cut before is no longer kept` : `the cut of ${unitLabel(ref)} has no step to do again: none was taken back since it was last written`, nothing);
    // Written as any cut is: held to its contract, refused to the agent when it would not keep what a person locked, at the next revision.
    const written = storeCut(root, ref, next.cut, current, stillHeld, by, way, { historyNotKept: options.historyNotKept });
    return { cut: written, problems: validateCutTimeline(written), frames: cutDuration(written), step: next.entry };
  }, options);
}

/**
 * Take back the last step of a unit's cut: the cut before it is written as a
 * new revision, and the step can be done again until the cut is written
 * otherwise. A person takes back anyone's; the agent its own, else refused
 * `operator`. Refused `nothing-to-undo`, `revision-conflict`,
 * `outside-change` for a cut held, `history-damaged` when what was kept is
 * not there as it was, and to the agent `bad-edit` when the step back would
 * change what a person locked.
 */
export function undoCut(root: string, ref: UnitRef, options: CutStepOptions = {}): CutStepResult {
  return stepCut(root, ref, "undo", options);
}

/** Do again the step last taken back: `undoCut`'s other way, refused `nothing-to-redo`. */
export function redoCut(root: string, ref: UnitRef, options: CutStepOptions = {}): CutStepResult {
  return stepCut(root, ref, "redo", options);
}
