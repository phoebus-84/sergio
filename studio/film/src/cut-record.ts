// ---------------------------------------------------------------------------
// What the studio last stored of a cut, and what changed since outside it
// ---------------------------------------------------------------------------
// A lock on a clip was held by `applyCutOps` alone: it refuses the agent's
// operation. `artifacts/cut.json` is a file, and an agent with a shell can
// write it without going through an operation; nothing noticed, and the next
// render used whatever was there.
//
// Every write through the store now leaves `artifacts/cut-record.json`: the
// hash of the bytes it wrote and the cut itself. A cut whose bytes are not
// the recorded ones was changed outside the studio's tools, and comparing it
// with the recorded cut says whether the change went against a person's
// lock. What happens next is the operator's choice (agent-mode.mjs):
//
// - guarded: a change that touches nothing locked is recorded and accepted;
//   one that changes, moves or removes a locked clip or track, or sets a lock
//   itself, holds the cut — no edit by the agent, no assembly, no render —
//   until a person keeps it as it is or what was locked is put back.
// - free: every change is recorded and accepted, with what it touched.
//
// A person edits the file by hand too, and from the file nobody can tell who
// did: the rule is about what changed, not about who. And the record is a
// file like the cut — a process that sets out to rewrite both leaves nothing
// to compare. This makes outside work visible; it is not a sandbox.
// ---------------------------------------------------------------------------

import { existsSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { agentMode, type AgentMode } from "@studio/contracts/src/agent-mode.mjs";
import type { CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { cutUnitDir, type UnitRef } from "./units.js";

export const CUT_RECORD_PATH = "artifacts/cut-record.json";

/** Who wrote a cut through the store. */
export type CutWriter = "agent" | "person" | "assemble";

/** A change found on disk that the store did not write, and why it was accepted. */
export interface OutsideChange {
  /** When the studio accepted it. */
  at: string;
  /** sha256 of the cut as found; null for one that was gone. */
  hash: string | null;
  /** The revision the found cut carries, and the one the store had last written. */
  revision: number | null;
  fromRevision: number;
  /** What a person had locked that the change went against. */
  touched: string[];
  /** "person": a person kept it; "free": the operator's mode accepts it; "nothing-locked": it went against no lock. */
  accepted: "person" | "free" | "nothing-locked";
}

export interface CutRecord {
  revision: number;
  /** sha256 of the bytes of cut.json as stored or accepted. */
  hash: string;
  /** Who stored it; "outside" when the studio accepted bytes it did not write, "unknown" for a cut older than the record. */
  by: CutWriter | "outside" | "unknown";
  at: string;
  cut: CutTimeline;
  /** The outside changes accepted so far, newest last; the last twenty. */
  outside?: OutsideChange[];
  /** A person took the cut away: its file is not there, by their word, and nothing locked in it holds any more. */
  takenAway?: { by: "person"; at: string };
}

/** A cut on disk that is not the one the store recorded, or is not there. */
export interface CutDrift {
  /** Null when the cut's file is gone. */
  hash: string | null;
  revision: number | null;
  recorded: { revision: number; by: CutRecord["by"]; at: string };
  /** What a person had locked that the change went against. */
  touched: string[];
  mode: AgentMode;
  /** Whether the studio builds no further on this cut until a person keeps it. */
  held: boolean;
  /** Of a cut that is gone: a person took it away. Left out when nobody said so. */
  takenAway?: { by: "person"; at: string };
}

export const recordPath = (root: string, ref: UnitRef): string => join(cutUnitDir(root, ref), CUT_RECORD_PATH);

/** The operator's mode for a unit: the film's settings.yaml; of an episode, its series', else its channel's. */
export const modeOf = (root: string, ref: UnitRef): AgentMode => agentMode(root, ref, parseYaml).mode;

/** The record beside a cut; null when there is none or it cannot be read. */
export function readCutRecord(root: string, ref: UnitRef): CutRecord | null {
  const file = recordPath(root, ref);
  if (!existsSync(file)) return null;
  try {
    const doc = JSON.parse(readRegularFileSync(file).toString("utf-8")) as CutRecord;
    if (!doc || typeof doc.hash !== "string" || !doc.cut || !Array.isArray(doc.cut.tracks)) return null;
    return doc;
  } catch {
    return null;
  }
}

/** A value's JSON with its keys in order, so two writers' spellings of one cut compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * What a person had locked in `before` that `after` does not keep as it was,
 * and the locks `after` carries that `before` did not: locking is a person's
 * too. `after` is null when the cut on disk cannot be read.
 *
 * The place of a locked track, and of one that holds a locked clip, is kept
 * with it: picture tracks stack in the order they are listed. It is its place
 * against the tracks that both cuts have, so it changes whichever of the two
 * was moved past the other, and not when a track is added or removed.
 */
export function lockedTouched(before: CutTimeline, after: CutTimeline | null): string[] {
  const touched: string[] = [];
  for (const track of before.tracks) {
    const now = after?.tracks.find((candidate) => candidate.id === track.id);
    if (track.locked) {
      if (!now || canonical(now) !== canonical(track)) touched.push(`track "${track.id}"`);
      continue;
    }
    for (const clip of track.clips) {
      if (!clip.locked) continue;
      const kept = now?.clips.find((candidate) => candidate.id === clip.id);
      if (!kept || canonical(kept) !== canonical(clip)) touched.push(`clip "${clip.id}"`);
    }
  }
  const [ids, now] = [before.tracks, after?.tracks ?? []].map((tracks) => tracks.map((track) => track.id)) as [string[], string[]];
  const [order, orderNow] = [ids.filter((id) => now.includes(id)), now.filter((id) => ids.includes(id))];
  for (const track of before.tracks) {
    if (!track.locked && !track.clips.some((clip) => clip.locked)) continue;
    const [at, atNow] = [order.indexOf(track.id), orderNow.indexOf(track.id)];
    if (at < 0) continue;
    const under = new Set(order.slice(0, at));
    if (atNow !== at || orderNow.slice(0, atNow).some((id) => !under.has(id))) touched.push(`the place of track "${track.id}"`);
  }
  const wasLocked = new Set(before.tracks.flatMap((track) => track.clips.filter((clip) => clip.locked).map((clip) => clip.id)));
  for (const track of after?.tracks ?? []) {
    const earlier = before.tracks.find((candidate) => candidate.id === track.id);
    if (track.locked && !earlier?.locked) touched.push(`the lock on track "${track.id}"`);
    if (earlier?.locked) continue;
    for (const clip of track.clips ?? []) {
      if (clip.locked && !wasLocked.has(clip.id)) touched.push(`the lock on clip "${clip.id}"`);
    }
  }
  return touched;
}

/** What the cut last recorded holds whoever comes after to: nothing, once a person took it away. */
const holdsTo = (record: CutRecord): CutTimeline => (record.takenAway ? { ...record.cut, tracks: [] } : record.cut);

/** What a cut that is recorded, and whose file is not there, says: null when none was recorded. */
export function goneSince(record: CutRecord | null, mode: () => AgentMode): CutDrift | null {
  if (!record) return null;
  const touched = lockedTouched(holdsTo(record), null);
  const chosen = mode();
  return {
    hash: null, revision: null, recorded: { revision: record.revision, by: record.by, at: record.at },
    touched, mode: chosen, held: chosen === "guarded" && touched.length > 0,
    ...(record.takenAway ? { takenAway: { by: "person", at: record.takenAway.at } } : {}),
  };
}

/** The difference between a cut on disk and its record, or null when they agree or nothing was recorded. */
export function driftOf(
  record: CutRecord | null, hash: string | null, cut: CutTimeline | null, mode: () => AgentMode,
): CutDrift | null {
  if (!record || hash === null || (record.hash === hash && !record.takenAway)) return null;
  const touched = lockedTouched(holdsTo(record), cut);
  const chosen = mode();
  return {
    // Only a revision a cut can have; a word or a fraction found on disk is none (#249).
    hash, revision: typeof cut?.revision === "number" && Number.isSafeInteger(cut.revision) && cut.revision >= 1 ? cut.revision : null,
    recorded: { revision: record.revision, by: record.by, at: record.at },
    // A cut that cannot be read is one nobody can build on, and its status
    // says so (`invalid-cut`); it is not a breach of a lock to hold.
    touched, mode: chosen, held: chosen === "guarded" && touched.length > 0 && cut !== null,
  };
}

/** One sentence on a drift, for a status line or a refusal. */
export function describeDrift(label: string, drift: CutDrift): string {
  if (drift.takenAway) return `the cut of ${label} was taken away by a person on ${drift.takenAway.at.slice(0, 10)}, at revision ${drift.recorded.revision}: the next one is a new cut, and goes on from that revision`;
  if (drift.hash === null) {
    const gone = `the cut of ${label} is gone since revision ${drift.recorded.revision}, taken away by none of the studio's tools`;
    if (!drift.held) return `${gone}: the next one is a new cut, and goes on from that revision`;
    return `${gone}, and with it what a person locked (${drift.touched.slice(0, 5).join(", ")}${drift.touched.length > 5 ? ` and ${drift.touched.length - 5} more` : ""}). None is made in its place until a person puts it back, writes another, or keeps it gone`;
  }
  const since = `the cut of ${label} was changed outside the studio's tools since revision ${drift.recorded.revision}`;
  if (drift.touched.length === 0) return `${since}; nothing a person locked was touched`;
  const what = `${drift.touched.slice(0, 5).join(", ")}${drift.touched.length > 5 ? ` and ${drift.touched.length - 5} more` : ""}`;
  if (drift.held) {
    return `${since}, against what a person locked (${what}). It is not edited, assembled or rendered until a person keeps it as it is (saving it in the editor does) or what was locked is put back`;
  }
  return drift.mode === "free"
    ? `${since}, against what a person locked (${what}); accepted because settings.yaml says agent.mode: free`
    : `${since}, and it cannot be read, so what a person locked (${what}) is not in it. It is not held for that: it cannot be used until it reads as a cut`;
}
