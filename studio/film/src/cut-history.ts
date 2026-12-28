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
// edit, and says so to who wrote (`HistoryOptions`). It knows the cut it last
// saw by a hash of its content; a cut that is not that one was written past
// it, and is taken as a step of its own before anything else is.
//
// The folder is one of the engine's records (contracts engine-records.mjs):
// no route of files writes in it. And a state is what was kept: each step has
// the hash of the bytes of the two states it goes between, and one that is
// not those bytes any more is never written as the cut. A step is offered
// only while it can be taken; `damaged` says why one is not.
//
// Every function here is called under the cut's lock (cut-lock.ts). All that
// is written goes through the four functions under "What is written", in the
// engine's own name, by the helper every writer of a library's files asks
// (contracts guarded-write.mjs).
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { engineFolderSync, makeEngineFolderSync } from "@studio/contracts/src/engine-folder-now.mjs";
import { askTheDoors, lookedAt } from "@studio/contracts/src/doors.mjs";
import { takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { movingIn } from "@studio/contracts/src/move-at-once.mjs";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { CUT_HISTORY_DIR as HISTORY } from "@studio/contracts/src/engine-records.mjs";
import { hasCutErrors, validateCutTimeline, type CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { writeAtomically } from "./authoring.js";
import type { CutRecord } from "./cut-record.js";
import { cutUnitDir, unitLabel, type UnitRef } from "./units.js";

/** Where a unit keeps its cut's history: in the engine's own folder for the cut, beside the pieces of its renders. */
export const CUT_HISTORY_DIR: readonly string[] = HISTORY.split("/");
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
  /** Of a step an assembly made: who asked for it, when that is known. */
  askedBy?: "person" | "agent";
  /** Of a step taken back: who took it back. */
  takenBackBy?: "person" | "agent";
  at: string;
  change: CutChange;
}

/** What can be undone and done again, the nearest first. */
export interface CutHistory {
  undo: CutHistoryEntry[];
  redo: CutHistoryEntry[];
  /** What of the history cannot be used any more, and what that costs, in words for a person. Left out when all of it can. */
  damaged?: string;
}

/** What a writer of a cut says of the history beside it. */
export interface HistoryOptions {
  /** Told why when the cut was written and its step back was not kept. Left out, the process's log is told. */
  historyNotKept?: (why: string) => void;
}

/** A state as it was kept: its number, the hash of its file's bytes, and whether it is a cut that can be written again. */
interface Kept {
  state: number;
  sha256: string;
  usable: boolean;
}

interface Step extends CutHistoryEntry {
  /** The states it goes between. */
  before: Kept;
  after: Kept;
}

interface Index {
  schema: "cut-history/v1";
  /** The number the next state takes. */
  next: number;
  /** The state the cut was when the history last saw it, with the hash of its content. */
  head: (Kept & { content: string }) | null;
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
const bytesHash = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");
const hashOf = (cut: CutTimeline): string => bytesHash(contentOf(cut));

const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
const areCounts = (value: unknown, names: readonly string[]): boolean =>
  !!value && typeof value === "object" && Object.keys(value).length === names.length && names.every((name) => isCount((value as Record<string, unknown>)[name]));
const isKept = (value: unknown): value is Kept => {
  const kept = value as Partial<Kept> | null | undefined;
  return !!kept && isCount(kept.state) && typeof kept.sha256 === "string" && typeof kept.usable === "boolean";
};
const WRITERS: ReadonlySet<unknown> = new Set<CutStepBy>(["person", "agent", "assemble", "outside", "unknown"]);
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** A step whole: what an answer gives of it is what the answer's schema takes. */
const isStep = (step: unknown): step is Step => {
  const s = step as Partial<Step> | null;
  return !!s && isKept(s.before) && isKept(s.after) && isCount(s.revision) && WRITERS.has(s.by)
    && (s.askedBy === undefined || s.askedBy === "person" || s.askedBy === "agent")
    && (s.takenBackBy === undefined || s.takenBackBy === "person" || s.takenBackBy === "agent") && typeof s.at === "string" && INSTANT.test(s.at) && !Number.isNaN(Date.parse(s.at))
    && !!s.change && areCounts(s.change.clips, ["added", "removed", "moved", "changed"]) && areCounts(s.change.tracks, ["added", "removed", "moved", "changed"])
    && areCounts(s.change.markers, ["added", "removed", "changed"]) && typeof s.change.other === "boolean";
};

/** The history's folder when it is there, a folder of its own; null when there is none, or a link stands at one of its names. */
function folder(root: string, ref: UnitRef): string | null {
  try {
    return engineFolderSync(cutUnitDir(root, ref), ...CUT_HISTORY_DIR);
  } catch {
    return null;
  }
}

interface Read {
  index: Index;
  /** Why some of the index, or all of it, was left out. */
  damaged: string | null;
}

/** The steps after the last one that is not whole: past it nothing can be reached, a cut being taken back a step at a time. */
function wholeSteps(steps: unknown[]): Step[] {
  return steps.slice(steps.map(isStep).lastIndexOf(false) + 1) as Step[];
}

function readIndex(dir: string | null): Read {
  if (!dir) return { index: empty(), damaged: null };
  const unreadable = { index: empty(), damaged: "the list of its steps cannot be read, so none of those made until now can be taken" };
  let text: string;
  try {
    text = readRegularFileSync(join(dir, INDEX)).toString("utf-8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { index: empty(), damaged: null } : unreadable;
  }
  let doc: Partial<Index> | null;
  try {
    doc = JSON.parse(text) as Partial<Index> | null;
  } catch {
    return unreadable;
  }
  if (doc?.schema !== "cut-history/v1" || !isCount(doc.next) || !Array.isArray(doc.undo) || !Array.isArray(doc.redo)) return unreadable;
  const [undo, redo] = [wholeSteps(doc.undo), wholeSteps(doc.redo)];
  const lost = doc.undo.length - undo.length + doc.redo.length - redo.length;
  const head = isKept(doc.head) && typeof doc.head.content === "string" ? doc.head : null;
  if (!head && doc.undo.length + doc.redo.length > 0) return unreadable;
  return {
    index: { schema: "cut-history/v1", next: doc.next!, head, undo, redo },
    damaged: lost > 0 ? `the list of its steps is damaged: ${lost} of them cannot be taken` : null,
  };
}

/** The cut kept as a state; null when its file is not there, or is not the one that was kept. */
function readState(dir: string, kept: Kept): CutTimeline | null {
  let bytes: Buffer;
  try {
    bytes = readRegularFileSync(join(dir, `${kept.state}.json`));
  } catch {
    return null;
  }
  return bytesHash(bytes) === kept.sha256 ? JSON.parse(bytes.toString("utf-8")) as CutTimeline : null;
}

/** Why the cut a step leads to cannot be written; null when it can. `glance` asks only that its file is there. */
function whyNot(dir: string, kept: Kept, glance = false): string | null {
  if (!kept.usable) return "the cut it leads to was made outside the tools and does not hold as a cut";
  if (glance ? statSync(join(dir, `${kept.state}.json`), { throwIfNoEntry: false })?.isFile() : readState(dir, kept)) return null;
  return "the cut it leads to is not there any more as it was kept";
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

/** Whose a step is: who made it, who asked for it, and who took it back. */
export type StepMaker = Pick<CutHistoryEntry, "by" | "askedBy" | "takenBackBy" | "revision">;

/**
 * Whether the agent may take a step back, or do it again (ADR-0112, point
 * 6): its own alone, its edits and the assemblies it asked for, and none
 * again that a person took back. A person may take any.
 */
export const isAgentsToTake = (way: "undo" | "redo", step: StepMaker): boolean =>
  (step.by === "agent" || (step.by === "assemble" && step.askedBy === "agent")) && !(way === "redo" && step.takenBackBy === "person");

// ── What is written ─────────────────────────────────────────────────────────
// In the engine's own name, `cut-history`, and nowhere else in this package.

const OWN = "cut-history";
const historyFolder = (root: string, ref: UnitRef): string => makeEngineFolderSync(cutUnitDir(root, ref), ...CUT_HISTORY_DIR);
const putState = (dir: string, state: number, text: string): void => writeAtomically(join(dir, `${state}.json`), text, OWN);
const putIndex = (dir: string, index: Index): void => writeAtomically(join(dir, INDEX), `${JSON.stringify(index, null, 2)}\n`, OWN);
/** By the look of what is being served; with none taken, the library's other processes are told all the same (contracts move-at-once.mjs). */
function dropState(root: string, dir: string, name: string): void {
  const file = join(dir, name);
  if (lookedAt() !== undefined) return takeAway(file, { own: OWN });
  // Said to the log when a person's write took no look. Its refusal is not reachable today: with no look taken only the agent is
  // refused, and the cut it wrote just before, by the same asker, was refused already. So no test tells this line from none.
  askTheDoors(file, file, { own: OWN, gone: true });
  movingIn(file, () => rmSync(file, { force: true }), root);
}

/** Who made a write, and, of an assembly, who asked for it. */
export interface MadeBy {
  by: CutStepBy;
  askedBy?: "person" | "agent";
}

/** A history being changed: read once, written once. */
class Changing {
  private readonly dir: string;
  readonly index: Index;
  /** What of it was found damaged, in words for a person. */
  damaged: string | null;
  /** The index as it was read, whatever it says, and the states kept since: what it takes to put them back. */
  private readonly was: string | null;
  private readonly kept: number[] = [];

  constructor(private readonly root: string, ref: UnitRef) {
    this.dir = historyFolder(root, ref);
    this.was = statSync(join(this.dir, INDEX), { throwIfNoEntry: false })?.isFile() ? readRegularFileSync(join(this.dir, INDEX)).toString("utf-8") : null;
    ({ index: this.index, damaged: this.damaged } = readIndex(this.dir));
  }

  state(kept: Kept): CutTimeline | null {
    return readState(this.dir, kept);
  }

  whyNot(kept: Kept): string | null {
    return whyNot(this.dir, kept);
  }

  /** Whether `cut` is the one the history last saw. */
  isHead(cut: CutTimeline): boolean {
    return this.index.head?.content === hashOf(cut);
  }

  private keep(cut: CutTimeline): Kept & { content: string } {
    const state = this.index.next;
    this.index.next += 1;
    const text = `${JSON.stringify(cut)}\n`;
    putState(this.dir, state, text);
    this.kept.push(state);
    // As it would be written again: at a revision of its own.
    return { state, sha256: bytesHash(text), usable: !hasCutErrors(validateCutTimeline({ ...cut, revision: 1 })), content: hashOf(cut) };
  }

  /**
   * Bring the history to `cut`, the cut as it now is: when it is not the one
   * last seen, it was written past the history, and is a step of its own,
   * `by` whoever is known to have written it. A cut with no history starts
   * one, with no step: there is nothing kept to go back to.
   */
  see(cut: CutTimeline, by: CutStepBy): void {
    if (this.isHead(cut)) return;
    const { head } = this.index;
    const before = head ? this.state(head) : null;
    const after = this.keep(cut);
    if (head && before) this.step({ before: head, after, revision: isCount(cut.revision) ? cut.revision : 0, by, at: new Date().toISOString(), change: countChange(before, cut) });
    else {
      // No history yet, or its last state is not as it was kept: it starts again here.
      if (head) this.damaged ??= "the cut it last kept is not there any more as it was kept, so none of the steps before can be taken";
      this.index.undo = [];
      this.index.redo = [];
    }
    this.index.head = after;
  }

  /** A step made: what was undone cannot be done again after it. */
  private step({ before, after, ...entry }: Step): void {
    const bare = ({ state, sha256, usable }: Kept): Kept => ({ state, sha256, usable });
    this.index.undo.push({ ...entry, before: bare(before), after: bare(after) });
    this.index.redo = [];
  }

  /** `after` was written over `before` (null: there was no cut). */
  wrote(before: CutTimeline | null, after: CutTimeline, made: MadeBy): void {
    if (before) {
      this.see(before, "outside");
      // Its state is not as it was kept, and the cut is here to be kept again: the step made now can be taken back.
      if (!this.state(this.index.head!)) this.index.head = this.keep(before);
    }
    const kept = this.keep(after);
    if (before) this.step({ before: this.index.head!, after: kept, revision: after.revision, ...made, at: new Date().toISOString(), change: countChange(before, after) });
    this.index.head = kept;
  }

  /** The last step was undone, or the last undone done again: `written` is the cut that says so. */
  moved(way: "undo" | "redo", written: CutTimeline, by: CutStepBy): void {
    const [from, to] = way === "undo" ? [this.index.undo, this.index.redo] : [this.index.redo, this.index.undo];
    const step = from.pop();
    if (!step) return;
    const { takenBackBy: _before, ...bare } = step;
    to.push(way === "undo" ? { ...bare, takenBackBy: by === "agent" ? "agent" : "person" } : bare);
    this.index.head = { ...(way === "undo" ? step.before : step.after), content: hashOf(written) };
  }

  /** Write the index, and remove the states no step goes to or from any more. Answers what puts the history back as it was read. */
  save(): () => void {
    const gone: [state: number, text: string][] = [];
    this.index.undo.splice(0, Math.max(0, this.index.undo.length - CUT_HISTORY_KEPT));
    putIndex(this.dir, this.index);
    const named = new Set([...this.index.undo, ...this.index.redo].flatMap((step) => [step.before.state, step.after.state]));
    if (this.index.head) named.add(this.index.head.state);
    for (const name of readdirSync(this.dir)) {
      const state = /^([0-9]+)\.json$/.exec(name)?.[1];
      if (state === undefined || named.has(Number(state))) continue;
      gone.push([Number(state), readRegularFileSync(join(this.dir, name)).toString("utf-8")]);
      dropState(this.root, this.dir, name);
    }
    return () => {
      for (const [state, text] of gone) putState(this.dir, state, text);
      if (this.was === null) dropState(this.root, this.dir, INDEX);
      else writeAtomically(join(this.dir, INDEX), this.was, OWN);
      for (const state of this.kept) dropState(this.root, this.dir, `${state}.json`);
    };
  }
}

/** Why a history could not be written, naming no place of the machine. */
function whyUnkept(error: unknown): string {
  if (error instanceof EngineFolderRefused) return "a link, or a file, stands where its folder goes (.cut/history)";
  const { code, name, message } = error as NodeJS.ErrnoException;
  if (code === "ENOSPC" || code === "EDQUOT") return "the disk is full";
  if (name === "DoorRefused") return message;
  return code ?? "it could not be written";
}

/**
 * The history follows the cut: one that cannot be written loses a step back,
 * never the write it is about, and who wrote is told. Answers what puts the
 * history back, for a write that is itself put back: one that cannot be is told of too.
 */
function follow(root: string, ref: UnitRef, options: HistoryOptions, work: (history: Changing) => void): () => void {
  const say = options.historyNotKept ?? ((why: string) => console.warn(`[cut-history] ${unitLabel(ref)}: ${why}`));
  try {
    const history = new Changing(root, ref);
    work(history);
    const back = history.save();
    if (history.damaged) say(`the cut's history was damaged, and goes on from here: ${history.damaged}`);
    return () => {
      try {
        back();
      } catch (error) {
        say(`the cut was put back as it was, but its history could not be: it says a step that was not made (${whyUnkept(error)})`);
      }
    };
  } catch (error) {
    say(`the cut stands as it was written, but its history could not be: this step cannot be taken back by itself (${whyUnkept(error)})`);
    return () => undefined;
  }
}

/** Take note that `after` was written over `before` by the store. The caller holds the cut's lock. */
export function noteCutStored(root: string, ref: UnitRef, before: CutTimeline | null, after: CutTimeline, made: MadeBy, way?: "undo" | "redo", options: HistoryOptions = {}): void {
  follow(root, ref, options, (history) => (way ? history.moved(way, after, made.by) : history.wrote(before, after, made)));
}

/** Take note of the cut as it is, written past the store by `by`; answers what takes that back, where the write is. The caller holds the cut's lock, for both. */
export function noteCutSeen(root: string, ref: UnitRef, cut: CutTimeline, by: CutStepBy, options: HistoryOptions = {}): () => void {
  return follow(root, ref, options, (history) => history.see(cut, by));
}

/** The step an undo or a redo would take, with the cut it leads to; or why there is none that can be taken, `damaged` when one was. */
export type NextCutStep = { entry: CutHistoryEntry; cut: CutTimeline } | { entry: null; damaged: string | null };

/**
 * The step an undo or a redo would take. `cut` is the cut as it is: a change
 * made past the history is taken as a step first, so it is the one undone.
 * `may` is asked of the step before anything is written, and throws when who
 * asks may not take it. The caller holds the cut's lock.
 */
export function nextCutStep(root: string, ref: UnitRef, cut: CutTimeline, way: "undo" | "redo", may: (entry: StepMaker) => void = () => undefined): NextCutStep {
  const history = new Changing(root, ref);
  const { index } = history;
  if (!history.isHead(cut)) {
    // Nothing is kept of what was, and nothing is written over it by an ask that takes no step.
    if (!index.head || !history.state(index.head)) return { entry: null, damaged: history.damaged ?? (index.head ? "the cut it last kept is not there any more as it was kept" : null) };
    if (way === "undo") may({ by: "outside", revision: isCount(cut.revision) ? cut.revision : 0 });
    history.see(cut, "outside");
    history.save();
  }
  const step = (way === "undo" ? index.undo : index.redo).at(-1);
  if (!step) return { entry: null, damaged: history.damaged };
  may(step);
  const leads = way === "undo" ? step.before : step.after;
  const why = history.whyNot(leads);
  return why === null ? { entry: entryOf(step), cut: history.state(leads)! } : { entry: null, damaged: `the step that made revision ${step.revision} cannot be ${way === "undo" ? "taken back" : "done again"}: ${why}` };
}

const entryOf = ({ revision, by, askedBy, takenBackBy, at, change }: Step): CutHistoryEntry =>
  ({ revision, by, ...(askedBy ? { askedBy } : {}), ...(takenBackBy ? { takenBackBy } : {}), at, change });

/**
 * What can be undone and done again of a unit's cut, the nearest first, at
 * most `shown` of each. Reads only. A step that cannot be taken is not
 * offered, nor what is past it: the nearest CUT_HISTORY_SHOWN are held to the
 * bytes that were kept, and any further only to being there. To the agent
 * (`asker`) the lists end where a step is not its to take; what is damaged is
 * said to it all the same.
 */
export function cutHistory(root: string, ref: UnitRef, shown = CUT_HISTORY_SHOWN, asker: "person" | "agent" = "person"): CutHistory {
  const dir = folder(root, ref);
  const { index, damaged } = readIndex(dir);
  const said = damaged ? [damaged] : [];
  const offered = (steps: Step[], way: "undo" | "redo"): CutHistoryEntry[] => {
    const out: CutHistoryEntry[] = [];
    let mayTake = true;
    for (const [i, step] of [...steps].reverse().slice(0, shown).entries()) {
      const why = whyNot(dir!, way === "undo" ? step.before : step.after, i >= CUT_HISTORY_SHOWN);
      if (why !== null) {
        said.push(`the step that made revision ${step.revision} cannot be ${way === "undo" ? "taken back, nor any before it" : "done again, nor any after it"}: ${why}`);
        break;
      }
      mayTake &&= asker === "person" || isAgentsToTake(way, step);
      if (mayTake) out.push(entryOf(step));
    }
    return out;
  };
  const history = { undo: offered(index.undo, "undo"), redo: offered(index.redo, "redo") };
  return { ...history, ...(said.length > 0 ? { damaged: said.join("; ") } : {}) };
}
