// ---------------------------------------------------------------------------
// A step of a cut, said in its unit's journal (ADR-0070, ADR-0112)
// ---------------------------------------------------------------------------
// Every write of a cut is a line of the unit's journal, `cut-changed`,
// whoever made it: a person through the gateway, the agent through the
// gateway or through its own tool. One function makes the line, so the
// journal is one history of the cut: what `{unit}/journal` lists is what the
// cut's own history can take back (cut-history.ts), step for step.
//
// The line is appended after the write, never instead of it: one that cannot
// be appended leaves the cut as it was written, and `warn` is told.
// ---------------------------------------------------------------------------

import { journalChange } from "@studio/contracts/src/file-history.mjs";
import type { CutTimeline } from "@studio/contracts/src/cut-timeline.mjs";
import type { CutHistoryEntry } from "./cut-history.js";
import type { UnitRef } from "./units.js";

/** How a cut was changed, as its line says it. */
export type CutChangeKind = "edit" | "assemble" | "accept" | "undo" | "redo";

export interface CutLine {
  change: CutChangeKind;
  /** The cut as written, or as kept; null for one a person kept gone. */
  cut: CutTimeline | null;
  /** Who asked: a person, or the agent. */
  origin: "human" | "agent";
  /** The revision before; one less than the cut's unless said (an `accept` writes no cut). */
  previousRevision?: number;
  /** For an `accept`: what a person had locked that the kept change went against. */
  touched?: string[];
  /** For an `undo` and a `redo`: the step it was. */
  step?: Pick<CutHistoryEntry, "revision" | "by">;
}

export interface CutLineBy {
  /** Who writes the line when a person did not ask: `gateway` by default. */
  writer?: string;
  correlationId?: string;
  warn?: (message: string) => void;
}

/** Append the line of a cut's step to its unit's journal. Resolves whether it was written; never throws. */
export function journalCutChange(root: string, ref: UnitRef, line: CutLine, by: CutLineBy = {}): Promise<boolean> {
  const revision = typeof line.cut?.revision === "number" ? line.cut.revision : line.previousRevision ?? 0;
  return journalChange(root, ref, {
    type: "cut-changed",
    data: {
      change: line.change,
      revision,
      previousRevision: line.previousRevision ?? Math.max(0, revision - 1),
      clips: (line.cut?.tracks ?? []).reduce((count, track) => count + track.clips.length, 0),
      tracks: line.cut?.tracks.length ?? 0,
      ...(line.touched ? { touched: line.touched } : {}),
      ...(line.step ? { step: { revision: line.step.revision, by: line.step.by } } : {}),
      origin: line.origin,
    },
  }, { ...(by.writer ? { writer: by.writer } : {}), ...(by.warn ? { warn: by.warn } : {}), ...(by.correlationId ? { correlationId: by.correlationId } : {}) } as never);
}
