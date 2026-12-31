// ---------------------------------------------------------------------------
// What earlier reviews say of a stage nobody is asked about now (ADR-0135)
// ---------------------------------------------------------------------------
// A unit's pipeline can be changed while the unit is under way, and its journal
// keeps what the pipeline before it asked and was answered. Where the pipeline
// the unit runs now declares no review of a stage, an approval given earlier
// and a request nobody answered hold nothing: no one is waited for. A rejection
// is not undone by the change: it holds until the stage stands on work
// completed after it.
//
// One function for a film, a scene, a shot and an episode, asked by the review
// gate alone. It reads the records and writes none. It says nothing of a stage
// that declares a review: that is `deriveGateState`'s, and stays as strict.
// ---------------------------------------------------------------------------

import { REVIEW_EVENT_FOR } from "@studio/contracts/src/gate-review.mjs";
import type { JournalEvent } from "@studio/contracts/src/journal.mjs";
import type { Judge } from "@studio/contracts/src/people.mjs";
import { deriveTakes } from "@studio/contracts/src/takes.mjs";

interface Decision { stageId?: string; decision?: string; origin?: string; at?: string; episode?: string; note?: string }

const dataOf = (event: JournalEvent): Decision => (event.data ?? {}) as Decision;
/** Whose a decision says it is; a record from before `origin` was written says it by its actor. */
const isPersons = (event: JournalEvent): boolean => (dataOf(event).origin ?? (event.actor === "human" ? "human" : "agent")) === "human";
const REVIEW_EVENTS = new Set<string>(Object.values(REVIEW_EVENT_FOR));
/** A rejection by its type or by what it records: one altered to say otherwise in either holds still. */
const isRejection = (event: JournalEvent, stageId: string): boolean =>
  dataOf(event).stageId === stageId && REVIEW_EVENTS.has(event.type) &&
  (event.type === REVIEW_EVENT_FOR.rejected || dataOf(event).decision === "rejected");

/** Whether the journal holds any rejection of the stage: what is worth asking `standingRejection` about. */
export const wasEverRejected = (events: readonly JournalEvent[], stageId: string): boolean => events.some((event) => isRejection(event, stageId));

/**
 * The rejection that holds a stage nobody is asked about, or null.
 *
 * It ends in one of two ways: the stage's take is one completed after it, by
 * the place of the lines; or it was answered by a later approval. A person's
 * is answered only by a person's, proven and of this unit, and told by when
 * the two were signed where both are proven, so that an earlier approval
 * written again answers nothing. A request answers nothing.
 *
 * `redone`: the stage has completed since, and stands on another take all the
 * same, because a person holds that one or somebody chose it again.
 */
export function standingRejection(
  events: readonly JournalEvent[], stageId: string, { people, episode }: { people: Judge; episode: string },
): { note?: string; redone: boolean } | null {
  const proven = (event: JournalEvent): boolean => people.standingOf(event.data).permits === true && dataOf(event).episode === episode;
  const answers = (approval: JournalEvent, at: number, rejection: JournalEvent, rejectedAt: number): boolean => {
    if (approval.type !== "approval-granted" || dataOf(approval).stageId !== stageId || dataOf(approval).decision !== "approved") return false;
    if (isPersons(approval) ? !proven(approval) : isPersons(rejection)) return false;
    return isPersons(rejection) && proven(rejection)
      ? Date.parse(dataOf(approval).at ?? "") > Date.parse(dataOf(rejection).at ?? "")
      : at > rejectedAt;
  };

  let selected: string | undefined | null = null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const rejection = events[i]!;
    if (!isRejection(rejection, stageId)) continue;
    if (events.some((event, at) => answers(event, at, rejection, i))) continue;
    selected ??= deriveTakes([...events], [stageId], { people, episode }).get(stageId)!.selected?.leaseId;
    const since = events.slice(i + 1).filter((event) => event.type === "stage-completed" && dataOf(event).stageId === stageId);
    if (selected && since.some((event) => (event.data as { leaseId?: string }).leaseId === selected)) continue;
    const { note } = dataOf(rejection);
    return { ...(note ? { note } : {}), redone: since.length > 0 };
  }
  return null;
}

/** Why it holds and what frees it, said after the stage's name. */
export const whyRejectionHolds = ({ note, redone }: { note?: string; redone: boolean }): string =>
  `was rejected: ${note ?? "no note given"}. Nobody is asked to review it now, and the rejection holds all the same until ` +
  (redone
    ? "one completed since is chosen: the take it stands on is from before the rejection"
    : "it is run again (a rerun) and completed");
