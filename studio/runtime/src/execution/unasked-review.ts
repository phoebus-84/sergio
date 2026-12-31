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

/** Whether a take is what the rejection is of: every file it names, the same to the byte. Not, when either names none to compare. */
function isRejected(rejection: JournalEvent, take: readonly Named[] | null | undefined): boolean {
  const { binding, outputs } = dataOf(rejection);
  const named = binding?.outputs ?? outputs ?? [];
  return named.length > 0 && named.every((file) => (take ?? []).some((one) => one.path === file.path && one.sha256 === file.sha256));
}

/** A rejection that holds, and what of the stage's takes says what would free it. */
export interface StandingRejection {
  note?: string;
  /** Something else was completed since, and the stage does not stand on it: choosing it is enough. */
  elsewhere: boolean;
  /** It was completed since, and gave the files that were rejected each time. */
  same: boolean;
  /** A person chose the take it stands on, and only a person changes that. */
  locked: boolean;
}

/**
 * The rejection that holds a stage nobody is asked about, or null.
 *
 * It ends in one of two ways. The stage stands on a take completed after it, by
 * the place of the lines, that is not the files it names, to the byte; where it
 * names none, or the take keeps none to compare, completed after it is enough.
 * Or it was answered by a later approval. A person's is answered only by a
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

  const { selected } = deriveTakes([...events], [stageId], { people, episode }).get(stageId)!;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const rejection = events[i]!;
    if (!isRejection(rejection, stageId)) continue;
    if (events.some((event, at) => answers(event, at, rejection, i))) continue;
    const since = events.slice(i + 1).flatMap((event) => (event.type === "stage-completed" && dataOf(event).stageId === stageId ? [event.data as Completion] : []));
    const others = since.filter(({ digests }) => !isRejected(rejection, digests));
    if (selected && others.some(({ leaseId }) => leaseId === selected.leaseId)) continue;
    const { note } = dataOf(rejection);
    return { ...(note ? { note } : {}), elsewhere: others.length > 0, same: since.length > 0 && others.length === 0, locked: selected?.locked === true };
  }
  return null;
}

/** Why it holds and what frees it, said after the stage's name. */
export const whyRejectionHolds = ({ note, elsewhere, same, locked }: StandingRejection): string =>
  `was rejected: ${note ?? "no note given"}. Nobody is asked to review it now, and the rejection holds all the same` +
  (elsewhere
    ? locked
      ? " until a person chooses one completed since that gives something else: a person chose the take it stands on, and only a person changes that"
      : " until one completed since that gives something else is chosen: the take it stands on is what was rejected, or from before it"
    : `${same ? ": it was run again since and gave the same files. It holds" : ""} until it is run again (a rerun) and gives something else` +
      (locked ? ", and a person chooses that: a person chose the take it stands on, and only a person changes that" : ""));
