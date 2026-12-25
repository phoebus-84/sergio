// ---------------------------------------------------------------------------
// A cut's own history: the cuts it replaced, and what can be taken back
// ---------------------------------------------------------------------------
// A cut was written over the one before, and nothing could put that back:
// the record beside it holds the current cut, the journal says who wrote
// which revision. A person who edits wants to take a step back, their own or
// the agent's, from any window and after a restart.
//
// Every cut the store writes or takes note of is kept here as a state, in
// the unit's `.cut/history/`, the engine's own folder: `<n>.json` is one
// state, `index.json` the steps between them. A step goes from one state to
// another and says who made it, when, and what it changed, counted. Two
// lists: the steps that can be undone, oldest first, and those that were
// undone and can be done again. An undo writes the state before its step as
// a new revision of the cut, never a revision that existed; any other write
// empties what can be done again.
//
// The history follows the cut, never leads it: it is written after the cut
// is, and a history that could not be written loses a step back, not the
// edit. It knows the cut it last saw by a hash of its content; a cut that is
// not that one was written past it, and is taken as a step of its own before
// anything else is.
//
// Every function here is called under the cut's lock (cut-lock.ts). Its
// files are written and taken away as the cut's record is, by the helper
// every writer of a library's files asks (contracts guarded-write.mjs).
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { engineFolderSync, makeEngineFolderSync } from "@studio/contracts/src/engine-folder-now.mjs";
import { takeAway } from "@studio/contracts/src/guarded-write.mjs";
import type { CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import { writeAtomically } from "./authoring.js";
import type { CutRecord } from "./cut-record.js";
import { unitDir, type UnitRef } from "./units.js";

/** Where a unit keeps its cut's history: in the engine's own folder for the cut, beside the pieces of its renders. */
export const CUT_HISTORY_DIR: readonly string[] = [".cut", "history"];
/** How many steps back are kept. The oldest go first. */
export const CUT_HISTORY_KEPT = 200;
/** How many steps of each list an answer gives. */
export const CUT_HISTORY_SHOWN = 20;

/** Who made a step: who wrote the cut through the store, or `outside` for a cut found changed outside the tools. */
export type CutStepBy = CutRecord["by"];

/** What a step changed, counted by comparing the cut before and after it. */
export interface CutChange {
  /** Clips, by their ids, on every track. `moved`: another frame or another track and nothing else; `changed`: anything else of the clip. */
  clips: { added: number; removed: number; moved: number; changed: number };
  /** Tracks, by their ids. `moved`: another place among the tracks; `changed`: anything of the track but its clips. */
  tracks: { added: number; removed: number; moved: number; changed: number };
  markers: { added: number; removed: number; changed: number };
  /** Whether anything else of the cut changed: its master, its format. */
  other: boolean;
}

/** A step, as an answer gives it. */
export interface CutHistoryEntry {
  /** The revision the step's write gave the cut, when it was made. */
  revision: number;
  by: CutStepBy;
  at: string;
  change: CutChange;
}

/** What can be undone and done again, the nearest first. */
export interface CutHistory {
  undo: CutHistoryEntry[];
  redo: CutHistoryEntry[];
}

interface Step extends CutHistoryEntry {
  /** The states it goes between, by their numbers. */
  before: number;
  after: number;
}

interface Index {
  schema: "cut-history/v1";
  /** The number the next state takes. */
  next: number;
  /** The state the cut was when the history last saw it, with the hash of its content. */
  head: { state: number; hash: string } | null;
  /** Oldest first. */
  undo: Step[];
  /** The last undone last. */
  redo: Step[];
}

const INDEX = "index.json";
const empty = (): Index => ({ schema: "cut-history/v1", next: 1, head: null, undo: [], redo: [] });

/** A value's JSON with its keys in order, so two writers' spellings of one cut are one content. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** A cut's content, whatever its revision: an undo gives an earlier content a new one. */
const contentOf = (cut: CutTimeline): string => canonical({ ...cut, revision: 0 });
const hashOf = (cut: CutTimeline): string => createHash("sha256").update(contentOf(cut)).digest("hex");

const isStep = (step: unknown): step is Step => {
  const s = step as Partial<Step> | null;
  return !!s && Number.isInteger(s.before) && Number.isInteger(s.after) && typeof s.at === "string" && typeof s.by === "string" && !!s.change;
};

/** The history's folder when it is there, a folder of its own; null when there is none, or a link stands at one of its names. */
function folder(root: string, ref: UnitRef): string | null {
  try {
    return engineFolderSync(unitDir(root, ref), ...CUT_HISTORY_DIR);
  } catch {
    return null;
  }
}

function readIndex(dir: string | null): Index {
  if (!dir) return empty();
  try {
    const doc = JSON.parse(readFileSync(join(dir, INDEX), "utf-8")) as Partial<Index>;
    if (doc.schema !== "cut-history/v1" || !Number.isInteger(doc.next) || !Array.isArray(doc.undo) || !Array.isArray(doc.redo)) return empty();
    const head = doc.head && Number.isInteger(doc.head.state) && typeof doc.head.hash === "string" ? doc.head : null;
    return { schema: "cut-history/v1", next: doc.next!, head, undo: doc.undo.filter(isStep), redo: doc.redo.filter(isStep) };
  } catch {
    return empty();
  }
}

function readState(dir: string | null, state: number): CutTimeline | null {
  if (!dir) return null;
  try {
    const doc = JSON.parse(readFileSync(join(dir, `${state}.json`), "utf-8")) as CutTimeline;
    return doc && Array.isArray(doc.tracks) ? doc : null;
  } catch {
    return null;
  }
}

/** What `after` changed of `before`, counted. */
export function countChange(before: CutTimeline | null, after: CutTimeline): CutChange {
  const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
  const clipsOf = (cut: CutTimeline | null) => new Map((cut?.tracks ?? []).flatMap((track) => (track.clips ?? []).map((clip) => [clip.id, { track: track.id, clip }] as const)));
  const [had, has] = [clipsOf(before), clipsOf(after)];
  const clips = { added: 0, removed: 0, moved: 0, changed: 0 };
  for (const [id, now] of has) {
    const was = had.get(id);
    if (!was) clips.added += 1;
    else if (!same({ ...was.clip, at: 0 }, { ...now.clip, at: 0 })) clips.changed += 1;
    else if (was.clip.at !== now.clip.at || was.track !== now.track) clips.moved += 1;
  }
  for (const id of had.keys()) if (!has.has(id)) clips.removed += 1;

  const bare = (track: CutTimeline["tracks"][number]) => ({ ...track, clips: [] });
  const tracks = { added: 0, removed: 0, moved: 0, changed: 0 };
  const earlier = before?.tracks ?? [];
  for (const track of after.tracks) {
    const was = earlier.find((candidate) => candidate.id === track.id);
    if (!was) tracks.added += 1;
    else if (!same(bare(was), bare(track))) tracks.changed += 1;
  }
  for (const track of earlier) if (!after.tracks.some((candidate) => candidate.id === track.id)) tracks.removed += 1;
  // Among the tracks both have, those that are not where they were.
  const kept = (list: CutTimeline["tracks"], other: CutTimeline["tracks"]) => list.map((track) => track.id).filter((id) => other.some((track) => track.id === id));
  const [order, orderBefore] = [kept(after.tracks, earlier), kept(earlier, after.tracks)];
  tracks.moved = order.filter((id, at) => orderBefore[at] !== id).length;

  const markers = { added: 0, removed: 0, changed: 0 };
  const [marked, marks] = [before?.markers ?? [], after.markers ?? []];
  for (const marker of marks) {
    const was = marked.find((candidate) => candidate.id === marker.id);
    if (!was) markers.added += 1;
    else if (!same(was, marker)) markers.changed += 1;
  }
  for (const marker of marked) if (!marks.some((candidate) => candidate.id === marker.id)) markers.removed += 1;

  const rest = (cut: CutTimeline | null) => ({ ...(cut ?? {}), tracks: null, markers: null, revision: null, unit: null });
  return { clips, tracks, markers, other: before !== null && !same(rest(before), rest(after)) };
}

/** A history being changed: read once, written once. */
class Changing {
  private readonly dir: string;
  readonly index: Index;

  constructor(root: string, ref: UnitRef) {
    this.dir = makeEngineFolderSync(unitDir(root, ref), ...CUT_HISTORY_DIR);
    this.index = readIndex(this.dir);
  }

  state(state: number): CutTimeline | null {
    return readState(this.dir, state);
  }

  private keep(cut: CutTimeline): number {
    const state = this.index.next;
    this.index.next += 1;
    writeAtomically(join(this.dir, `${state}.json`), `${JSON.stringify(cut)}\n`);
    return state;
  }

  /**
   * Bring the history to `cut`, the cut as it now is: when it is not the one
   * last seen, it was written past the history, and is a step of its own,
   * `by` whoever is known to have written it. A cut with no history starts
   * one, with no step: there is nothing kept to go back to.
   */
  see(cut: CutTimeline, by: CutStepBy): void {
    const hash = hashOf(cut);
    const head = this.index.head;
    if (head?.hash === hash) return;
    const before = head ? this.state(head.state) : null;
    const state = this.keep(cut);
    if (head && before) this.step({ before: head.state, after: state, revision: typeof cut.revision === "number" ? cut.revision : 0, by, at: new Date().toISOString(), change: countChange(before, cut) });
    else {
      // No history yet, or its last state is gone: it starts again here.
      this.index.undo = [];
      this.index.redo = [];
    }
    this.index.head = { state, hash };
  }

  /** A step made: what was undone cannot be done again after it. */
  private step(step: Step): void {
    this.index.undo.push(step);
    this.index.redo = [];
  }

  /** `after` was written over `before` (null: there was no cut). */
  wrote(before: CutTimeline | null, after: CutTimeline, by: CutStepBy): void {
    if (before) this.see(before, "outside");
    const state = this.keep(after);
    const head = this.index.head;
    if (before && head) this.step({ before: head.state, after: state, revision: after.revision, by, at: new Date().toISOString(), change: countChange(before, after) });
    this.index.head = { state, hash: hashOf(after) };
  }

  /** The last step was undone, or the last undone done again: `written` is the cut that says so. */
  moved(way: "undo" | "redo", written: CutTimeline): void {
    const [from, to] = way === "undo" ? [this.index.undo, this.index.redo] : [this.index.redo, this.index.undo];
    const step = from.pop();
    if (!step) return;
    to.push(step);
    this.index.head = { state: way === "undo" ? step.before : step.after, hash: hashOf(written) };
  }

  /** Write the index, and remove the states no step goes to or from any more. */
  save(): void {
    this.index.undo.splice(0, Math.max(0, this.index.undo.length - CUT_HISTORY_KEPT));
    writeAtomically(join(this.dir, INDEX), `${JSON.stringify(this.index, null, 2)}\n`);
    const named = new Set([...this.index.undo, ...this.index.redo].flatMap((step) => [step.before, step.after]));
    if (this.index.head) named.add(this.index.head.state);
    for (const name of readdirSync(this.dir)) {
      const state = /^([0-9]+)\.json$/.exec(name)?.[1];
      if (state !== undefined && !named.has(Number(state))) takeAway(join(this.dir, name));
    }
  }
}

/** The history follows the cut: one that cannot be written loses a step back, never the write it is about. */
function follow(work: () => void): void {
  try {
    work();
  } catch {
    // A full disk, a link where the folder goes: the cut stands as written.
  }
}

/** Take note that `after` was written over `before` by the store. The caller holds the cut's lock. */
export function noteCutStored(root: string, ref: UnitRef, before: CutTimeline | null, after: CutTimeline, by: CutStepBy, way?: "undo" | "redo"): void {
  follow(() => {
    const history = new Changing(root, ref);
    if (way) history.moved(way, after);
    else history.wrote(before, after, by);
    history.save();
  });
}

/** Take note of the cut as it is, written past the store by `by`. The caller holds the cut's lock. */
export function noteCutSeen(root: string, ref: UnitRef, cut: CutTimeline, by: CutStepBy): void {
  follow(() => {
    const history = new Changing(root, ref);
    history.see(cut, by);
    history.save();
  });
}

/**
 * The step an undo or a redo would take, with the cut it leads to; null when
 * there is none, or the cut it leads to is no longer kept. `cut` is the cut
 * as it is: a change made past the history is taken as a step first, so it
 * is the one undone. The caller holds the cut's lock.
 */
export function nextCutStep(root: string, ref: UnitRef, cut: CutTimeline, way: "undo" | "redo"): { entry: CutHistoryEntry; cut: CutTimeline } | null {
  const history = new Changing(root, ref);
  const seen = history.index.head?.hash;
  history.see(cut, "outside");
  if (history.index.head?.hash !== seen) history.save();
  const step = (way === "undo" ? history.index.undo : history.index.redo).at(-1);
  const leads = step ? history.state(way === "undo" ? step.before : step.after) : null;
  return step && leads ? { entry: entryOf(step), cut: leads } : null;
}

const entryOf = ({ revision, by, at, change }: Step): CutHistoryEntry => ({ revision, by, at, change });

/** What can be undone and done again of a unit's cut, the nearest first, at most `shown` of each. Reads only. */
export function cutHistory(root: string, ref: UnitRef, shown = CUT_HISTORY_SHOWN): CutHistory {
  const dir = folder(root, ref);
  const index = readIndex(dir);
  // A step whose cut is no longer kept cannot be taken: it and what is past it are not offered.
  const offered = (steps: Step[], state: (step: Step) => number): CutHistoryEntry[] => {
    const out: CutHistoryEntry[] = [];
    for (const step of [...steps].reverse().slice(0, shown)) {
      if (!dir || !existsSync(join(dir, `${state(step)}.json`))) break;
      out.push(entryOf(step));
    }
    return out;
  };
  return { undo: offered(index.undo, (step) => step.before), redo: offered(index.redo, (step) => step.after) };
}
