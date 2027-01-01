// ---------------------------------------------------------------------------
// A unit's review records, as its journal holds them (#209)
// ---------------------------------------------------------------------------
// The requests for a review and their answers (`approval-requested`,
// `approval-granted`, `approval-rejected`), in the order they were written.
// What the list of reviews that wait and the `review.*` events say: the
// records as written. Whether a person's decision holds is the review gate's
// to say (it verifies the signature against the operator's key), and the
// stage's `state` is what it concluded; these records are what a person reads
// beside it: when it was asked, by whom, and why it was turned down. In a
// channel that several people decide in, each answer of a person's says whose it
// is (contracts people.mjs), and one that does not count hides no other.
// ---------------------------------------------------------------------------

import { readHeldText } from "@studio/contracts/src/held-files.mjs";
import * as path from "node:path";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { parseJournal } from "@studio/contracts/src/journal.mjs";
import type { Decider, Judge } from "@studio/contracts/src/people.mjs";
import type { EpisodeRef } from "./client.js";

export type ReviewDecision = "requested" | "approved" | "rejected";
export type ReviewRecordOrigin = "human" | "agent" | "policy";

export interface UnitReviewRecord {
  stageId: string;
  decision: ReviewDecision;
  /** The record's own `at`, else the journal line's. */
  at: string;
  origin: ReviewRecordOrigin;
  note?: string;
  /** Whose a person's answer is, in a channel that several people decide in. */
  who?: Decider;
}

/** The decision each review event's type records; its type, not its data, as the gate holds a mismatch invalid. */
const DECISION_OF: Record<string, ReviewDecision> = {
  "approval-requested": "requested",
  "approval-granted": "approved",
  "approval-rejected": "rejected",
};

const ORIGINS = new Set<string>(["human", "agent", "policy"]);

/** The review records of parsed journal events, in file order; `people` tells whose each is (`peopleOf`). */
export function reviewRecordsOf(events: readonly { type?: unknown; at?: unknown; actor?: unknown; data?: unknown }[], people: Judge): UnitReviewRecord[] {
  const records: UnitReviewRecord[] = [];
  for (const event of events) {
    const decision = typeof event.type === "string" ? DECISION_OF[event.type] : undefined;
    const data = (event.data ?? {}) as { stageId?: unknown; at?: unknown; origin?: unknown; note?: unknown };
    if (!decision || typeof data.stageId !== "string" || data.stageId === "") continue;
    const at = typeof data.at === "string" && data.at !== "" ? data.at : typeof event.at === "string" ? event.at : "";
    if (at === "") continue;
    // A record from before `origin` was written: a human's by its actor, the agent's otherwise, as the gate reads it.
    const origin = typeof data.origin === "string" && ORIGINS.has(data.origin)
      ? data.origin as ReviewRecordOrigin
      : event.actor === "human" ? "human" : "agent";
    records.push({
      stageId: data.stageId,
      decision,
      at,
      origin,
      ...(typeof data.note === "string" && data.note !== "" ? { note: data.note } : {}),
      ...(people.shared && origin === "human" && decision !== "requested" ? { who: people.standingOf(event.data) as Decider } : {}),
    });
  }
  return records;
}

export type ParsedEvent = { type?: unknown; at?: unknown; actor?: unknown; data?: unknown };

/** A unit's parsed journal; empty when it keeps none. */
export async function readEvents(libraryRoot: string, ref: EpisodeRef): Promise<ParsedEvent[]> {
  const file = path.join(episodePath(libraryRoot, ref.channel, ref.series, ref.episode), "journal", "events.jsonl");
  let contents: string;
  try {
    contents = await readHeldText("journal", file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return parseJournal(contents) as ParsedEvent[];
}

/** A unit's review records, in the order its journal holds them; none when it keeps no journal. */
export async function readReviewRecords(libraryRoot: string, ref: EpisodeRef, people: Judge): Promise<UnitReviewRecord[]> {
  return reviewRecordsOf(await readEvents(libraryRoot, ref), people);
}

/** The events that put new work under a stage's review: a completion, or another take selected. */
const WORK_EVENTS = new Set(["stage-completed", "take-selected"]);

/**
 * The rejection of each stage's work under review (#209): its last review
 * answer when that is a rejection and no work was completed or selected for
 * the stage after it. A request asked again with no new work (the agent's
 * `pva_request_approval`) leaves the rejection standing; a completion or a
 * selection puts other work under review, which the rejection did not see.
 * Compared by place in the journal, which only grows, not by `at`.
 */
export async function readStandingRejections(libraryRoot: string, ref: EpisodeRef, people: Judge): Promise<Map<string, UnitReviewRecord>> {
  return standingRejectionsOf(await readEvents(libraryRoot, ref), people);
}

/** The same, of a journal read already. */
export function standingRejectionsOf(events: readonly ParsedEvent[], people: Judge): Map<string, UnitReviewRecord> {
  const answers = new Map<string, { index: number; record: UnitReviewRecord }>();
  const work = new Map<string, number>();
  events.forEach((event, index) => {
    const stageId = (event.data as { stageId?: unknown } | undefined)?.stageId;
    if (typeof stageId !== "string") return;
    if (typeof event.type === "string" && WORK_EVENTS.has(event.type)) work.set(stageId, index);
    const [record] = reviewRecordsOf([event], people);
    // An approval that does not count here answers nothing: the gate passes it over too.
    if (record && record.decision !== "requested" && !(record.decision === "approved" && record.who?.permits === false)) answers.set(stageId, { index, record });
  });
  const standing = new Map<string, UnitReviewRecord>();
  for (const [stageId, { index, record }] of answers) {
    if (record.decision === "rejected" && index > (work.get(stageId) ?? -1)) standing.set(stageId, record);
  }
  return standing;
}
