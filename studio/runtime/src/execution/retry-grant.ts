// A retry grant permits ONE next attempt, not a reset of the failure history.
// Like a human review, it must be signed. Unlike a review, it accepts no work.
import type { JournalEvent } from "@studio/contracts/src/journal.mjs";
import type { Judge } from "@studio/contracts/src/people.mjs";
import { planHashOf } from "@studio/contracts/src/receipt.mjs";
import type { StageInstance } from "../engine/types.js";
import type { ResolvedStage } from "../pipeline/types.js";

/**
 * What a grant is bound to: the last try and the number of the next.
 *
 * A claim given back (#237) is not a try: it is passed over, so it neither
 * moves the binding nor uses the grant up. `nextAttempt` counts tries, which
 * is the attempt number itself in a journal with no claim given back. Those of
 * the journals set aside count as they did (ADR-0142).
 */
export function retryBinding(stage: ResolvedStage, instance: StageInstance) {
  const tries = instance.attempts.filter((a) => a.outcome !== "released");
  const last = tries[tries.length - 1]!;
  return {
    planHash: planHashOf(stage.definition),
    afterAttempt: last.number,
    afterLeaseId: last.leaseId,
    nextAttempt: (instance.before?.tries ?? 0) + tries.length + 1,
  };
}

/** `people`: whose decisions count in the channel. A reader that cannot tell takes none. Absence, a changed plan, another episode or a consumed grant all refuse. */
export function currentRetryGrant(
  events: JournalEvent[], episode: string, stage: ResolvedStage,
  instance: StageInstance, people: Judge,
): JournalEvent | undefined {
  if (instance.status !== "failed" || !instance.attempts.some((a) => a.outcome !== "released")) return undefined;
  const expected = retryBinding(stage, instance);
  return events.find((event) => {
    if (event.type !== "stage-retry-granted" || event.actor !== "human") return false;
    const data = event.data;
    if (!data || typeof data !== "object") return false;
    const binding = data.binding as Record<string, unknown> | undefined;
    return data.stageId === stage.definition.id && data.decision === "retry" &&
      data.origin === "human" && data.episode === episode &&
      `${event.episodeRef?.channel}/${event.episodeRef?.series}/${event.episodeRef?.episode}` === episode &&
      typeof data.note === "string" && data.note.trim().length > 0 &&
      binding?.planHash === expected.planHash &&
      binding?.afterAttempt === expected.afterAttempt &&
      binding?.afterLeaseId === expected.afterLeaseId &&
      binding?.nextAttempt === expected.nextAttempt && people.standingOf(data).permits === true;
  });
}
