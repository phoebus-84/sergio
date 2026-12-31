// ---------------------------------------------------------------------------
// What earlier reviews say of a stage nobody is asked about now (ADR-0135)
// ---------------------------------------------------------------------------
// A unit's pipeline can be changed while the unit is under way, and its journal
// keeps what the pipeline before it asked and was answered. Where the pipeline
// the unit runs now declares no review of a stage, an approval given earlier
// and a request nobody answered hold nothing: no one is waited for. A rejection
// is not undone by the change: it is a no to the files it was made on, and holds
// until the stage stands on others, completed after it.
//
// One function for a film, a scene, a shot and an episode, asked by the review
// gate alone. It reads the records and writes none. It says nothing of a stage
// that declares a review: that is `deriveGateState`'s, and stays as strict.
// ---------------------------------------------------------------------------

import { REVIEW_EVENT_FOR } from "@studio/contracts/src/gate-review.mjs";
import type { JournalEvent } from "@studio/contracts/src/journal.mjs";
import type { Judge } from "@studio/contracts/src/people.mjs";
import { deriveTakes } from "@studio/contracts/src/takes.mjs";

interface Named { path: string; sha256: string }
interface Decision { stageId?: string; decision?: string; origin?: string; at?: string; episode?: string; note?: string; binding?: { outputs?: Named[] }; outputs?: Named[] }
interface Completion { stageId?: string; leaseId?: string; digests?: Named[] }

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
 * Whether a take gives something else in place of what was rejected: the bytes
 * of at least one rejected file are gone from it, and it holds bytes that were
 * not rejected. Told by the bytes, whatever the files are called. So neither a
 * file renamed, nor one left out, nor one put beside them is an answer. Where
 * the rejection names no files, or the take kept none to compare, it is one.
 */
function isSomethingElse(rejection: JournalEvent, take: readonly Named[] | null | undefined): boolean {
  const { binding, outputs } = dataOf(rejection);
  const rejected = new Set((binding?.outputs ?? outputs ?? []).map(({ sha256 }) => sha256));
  if (rejected.size === 0 || !take || take.length === 0) return true;
  const given = new Set(take.map(({ sha256 }) => sha256));
  return [...rejected].some((sha) => !given.has(sha)) && [...given].some((sha) => !rejected.has(sha));
}

/** A rejection that holds, and what of the stage's takes says what would free it. */
export interface StandingRejection {
  note?: string;
  /** A take was completed that no rejection holds, and the stage does not stand on it: choosing it is enough. */
  elsewhere: boolean;
  /** The take it stands on was completed since, and gives nothing else in place of what was rejected. */
  same: boolean;
  /** A person chose the take it stands on, and only a person changes that. */
  locked: boolean;
}

/**
 * The rejection that holds a stage nobody is asked about, or null.
 *
 * It ends in one of two ways. The stage stands on a take completed after it, by
 * the place of the lines, that gives something else (`isSomethingElse`). Or it
 * was answered by a later approval. A person's is answered only by a
 * person's, proven and of this unit, and told by when the two were signed where
 * both are proven, so that an earlier approval written again answers nothing. A
 * request answers nothing.
 */
export function standingRejection(
  events: readonly JournalEvent[], stageId: string, { people, episode }: { people: Judge; episode: string },
): StandingRejection | null {
  const proven = (event: JournalEvent): boolean => people.standingOf(event.data).permits === true && dataOf(event).episode === episode;
  const answers = (approval: JournalEvent, at: number, rejection: JournalEvent, rejectedAt: number): boolean => {
    if (approval.type !== "approval-granted" || dataOf(approval).stageId !== stageId || dataOf(approval).decision !== "approved") return false;
    if (isPersons(approval) ? !proven(approval) : isPersons(rejection)) return false;
    return isPersons(rejection) && proven(rejection)
      ? Date.parse(dataOf(approval).at ?? "") > Date.parse(dataOf(rejection).at ?? "")
      : at > rejectedAt;
  };

  const { selected, candidates } = deriveTakes([...events], [stageId], { people, episode }).get(stageId)!;
  const standing = events.flatMap((event, at) =>
    (isRejection(event, stageId) && !events.some((other, i) => answers(other, i, event, at)) ? [{ rejection: event, at }] : []));
  const completions = new Map(events.flatMap((event, at) =>
    (event.type === "stage-completed" && dataOf(event).stageId === stageId ? [[(event.data as Completion).leaseId, { at, digests: (event.data as Completion).digests }] as const] : [])));
  const holds = (leaseId: string | undefined, { rejection, at }: { rejection: JournalEvent; at: number }): boolean => {
    const take = completions.get(leaseId);
    return !take || take.at < at || !isSomethingElse(rejection, take.digests);
  };

  // The latest that holds the take it stands on; what could be chosen instead is one that none of them holds.
  const held = standing.filter((one) => holds(selected?.leaseId, one)).at(-1);
  if (!held) return null;
  const { note } = dataOf(held.rejection);
  return {
    ...(note ? { note } : {}),
    elsewhere: candidates.some(({ leaseId }) => !standing.some((one) => holds(leaseId, one))),
    same: (completions.get(selected?.leaseId)?.at ?? -1) > held.at,
    locked: selected?.locked === true,
  };
}

/** Why it holds and what frees it, said after the stage's name. */
export const whyRejectionHolds = ({ note, elsewhere, same, locked }: StandingRejection): string =>
  `was rejected: ${note ?? "no note given"}. Nobody is asked to review it now, and the rejection holds all the same` +
  (elsewhere
    ? locked
      ? " until a person chooses a take made since that gives something else in place of what was rejected: a person chose the one it stands on, and only a person changes that"
      : " until a take made since that gives something else in place of what was rejected is chosen: the one it stands on does not"
    : `${same ? ": the take it stands on was made since, and gives nothing else in place of what was rejected. It holds" : ""}` +
      " until it is run again (a rerun) and gives something else in place of what was rejected" +
      (locked ? ", and a person chooses that: a person chose the take it stands on, and only a person changes that" : ""));

/** Why a review holds a stage nobody is asked about, when what the library asks could not be read, and what frees it. */
export const whyUnreadHolds = ([first, ...more]: readonly string[]): string =>
  `Nobody is asked to review it by the pipeline that was found, but "${first}"${more.length > 0 ? ` (and ${more.length} more)` : ""} is there and could not be read, ` +
  "so what the library asks is not known: every review on record holds until that is mended or taken away";
