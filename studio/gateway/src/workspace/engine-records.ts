// ---------------------------------------------------------------------------
// The records only the engine writes (#264)
// ---------------------------------------------------------------------------
// A unit's journal is what its stages' state, its takes and its signed
// decisions are replayed from; the file routes wrote it like any other file
// of the level, so a holder of the gateway's token could empty it and a
// stage read as never run. These are the files no route of a level's files
// may write, make, upload onto, move from or to, delete, or restore over;
// reading them stays. The one list: the routes ask it, the watcher and the
// listings ask it which file is a unit's session record. A record added to
// the engine is added here.
//
// Where each is written:
//   journal         `<unit>/journal/events.jsonl` (JOURNAL_RELATIVE_PATH):
//                   appended by the runtime's execution service (runtime
//                   execution/service.ts, appendJournalEvent) and by the
//                   gateway's journal of edits (journal/edits.ts); made empty
//                   when a unit is made (runtime workspace/init.ts, agent
//                   workspace-authoring.ts, film authoring.ts). Its signed
//                   gate reviews, take selections and retry grants are lines
//                   of it.
//   agent-session   `<unit>/journal/agent-session.jsonl` (AGENT_SESSION_PATH):
//                   the gateway's record of the unit's session with the
//                   agent (agent/session-record.ts, ADR-0064).
//   sheet-review    `<episode>/artifacts/layout-sheet/review.json`
//                   (SHEET_REVIEW_PATH): the operator's signed review of a
//                   layout sheet (runtime sheet-review.ts).
//   reference       `<series>/templates/<id>/references/<ref>.json` and
//                   `<ref>.withdrawal.json`: a golden reference's signed
//                   approval and its signed withdrawal, append-only (runtime
//                   references.ts, layout.mjs seriesReferencePath).
//   revisions       `<level>/.revisions/…`: the store of a file's earlier
//                   contents (routes/revisions.ts), any file or folder in it.
//   reference-snapshot
//                   `<episode>/reviews/references/<id>/…`: a proposed
//                   reference's frozen spec, timeline and proposal, made once
//                   (episode references.ts, proposeReference) and hash-checked
//                   by its signed approval (contracts series-references.mjs).
//   reference-source
//                   `<episode>/output/<render>.mp4` and its `.report.json`
//                   when a reference of the series that is not withdrawn
//                   names them: hash-checked as the snapshot is. Decided by
//                   reading the series' references (file-place.ts), not by
//                   name alone: a render no reference names is the episode's.
//
// A path is matched by its last names (the store by any one of them), as the
// watcher always matched the session record: a file of that name in that
// folder is the record, at whatever level the route that names it is.
// ---------------------------------------------------------------------------

import { basename } from "node:path";
import { AGENT_SESSION_PATH } from "@studio/contracts/src/layout.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { SHEET_REVIEW_PATH } from "@studio/contracts/src/sheet-reviews.mjs";
import { REFERENCE_SNAPSHOT_DIR } from "@studio/contracts/src/series-references.mjs";

/** Which record a path is. */
export type EngineRecord = "journal" | "agent-session" | "sheet-review" | "reference" | "reference-snapshot" | "reference-source" | "revisions";

/** The folder of a level's earlier contents (routes/revisions.ts). */
export const REVISIONS_DIR = ".revisions";

const names = (relative: string): string[] => relative.split(/[\\/]/).filter(Boolean);

/** `reviews/references`: a reference's snapshot is anything below it, the folder of one included. */
const SNAPSHOT = names(REFERENCE_SNAPSHOT_DIR);

/** Each record by its last names; `*` is any one name, `*.json` any name so ending. */
const BY_TAIL: ReadonlyArray<{ record: EngineRecord; tail: readonly string[] }> = [
  { record: "journal", tail: names(JOURNAL_RELATIVE_PATH) },
  { record: "agent-session", tail: names(AGENT_SESSION_PATH) },
  { record: "sheet-review", tail: names(SHEET_REVIEW_PATH) },
  { record: "reference", tail: ["templates", "*", "references", "*.json"] },
];

/** The case a name is compared in: folded where the file system folds it. */
export const foldName = (name: string, folds: boolean): string => (folds ? name.normalize("NFC").toLowerCase() : name);

function matches(pattern: string, name: string): boolean {
  if (pattern === "*") return true;
  if (pattern.startsWith("*")) return name.length > pattern.length - 1 && name.endsWith(pattern.slice(1));
  return pattern === name;
}

/**
 * The record a path is, by its names (a level's path, or a whole one): null
 * when it is none. With `folds`, names are compared as a file system that
 * folds case compares them, so `Journal/Events.jsonl` is the journal there and
 * another file where case is kept.
 */
export function engineRecordAt(parts: readonly string[], folds = false): EngineRecord | null {
  return engineRecordIn(parts, folds)?.record ?? null;
}

/**
 * The record a path is, and how many of its first names are the folder it
 * belongs to: the unit whose journal it is, the series whose reference, the
 * level whose store. A folder moved or deleted whole with that one in it
 * takes the record with its owner, unchanged, as a unit renamed or deleted
 * always has (ADR-0073: the cut and its record travel with their unit).
 */
export function engineRecordIn(parts: readonly string[], folds = false): { record: EngineRecord; owner: number } | null {
  const at = parts.map((part) => foldName(part, folds));
  const store = at.indexOf(REVISIONS_DIR);
  if (store >= 0) return { record: "revisions", owner: store };
  for (let i = 0; i + SNAPSHOT.length < at.length; i++) {
    if (SNAPSHOT.every((name, j) => at[i + j] === name)) return { record: "reference-snapshot", owner: i };
  }
  for (const { record, tail } of BY_TAIL) {
    if (at.length < tail.length) continue;
    const end = at.slice(at.length - tail.length);
    if (tail.every((pattern, i) => matches(pattern, end[i]!))) return { record, owner: at.length - tail.length };
  }
  return null;
}

/** Whether `dir/name` is a unit's record of its session with the agent. */
export function isAgentSessionRecord(dir: string, name: string): boolean {
  return engineRecordAt([basename(dir), name]) === "agent-session";
}
