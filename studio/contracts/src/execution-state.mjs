// ---------------------------------------------------------------------------
// Execution state, derived
// ---------------------------------------------------------------------------
// Which stages ran, how many times, and how each attempt ended — computed by
// replaying the journal, not read from a second copy that could disagree with
// it. The same principle deriveGateState works on: the answer is computed from
// the record at the moment of asking, so there is nowhere for a stale truth to
// live.
//
// StageInstance mirrors the shape studio/runtime/src/engine/types.ts defines,
// so the engine's own executor and the rerun planner can consume it. The types
// are duplicated rather than imported because the dependency runs the other
// way: runtime depends on contracts, never the reverse.
//
// Validation boundary: this module trusts `event.data` field-by-field. The
// write path (buildJournalEvent in journal.mjs) checks that the event's `type`
// is known, that `actor` is present, that `data` is an object, and — for the
// five execution events — that every field execution-event.schema.json marks
// required is actually present. That last check is what lets the replay below
// assume a terminal event names the lease it closes.
//
// Presence is all it checks, because that module is imported at runtime by
// packages that carry no ajv. So a wrong-TYPED field (an `attemptNumber` that
// is a string, say) still passes through here silently; the guarantee that
// `data` matches its declared payload shape in full comes only from a caller
// that validates against the JSON Schema before appending, not from this
// replay.
// ---------------------------------------------------------------------------

import { leaseDecision } from "./by-key.mjs";

/** The first line of a journal that took the place of one set aside (ADR-0142, journal-aside.mjs). */
const SET_ASIDE = "journal-set-aside";
const whole = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
/** What of a stage is in the journals set aside alone: how many `attempts` and `tries` (those not given back), the `highest` number one had, and how many `takes`. */
const leftBehind = ({ attempts, tries, highest, takes } = {}) => ({ attempts: whole(attempts), tries: whole(tries), highest: whole(highest), takes: whole(takes) });

/**
 * The number of a stage's next attempt: one past the highest any has had, in
 * this journal or in one set aside, and never how many there are. What an
 * attempt made is kept by its number, and one used again would take the place
 * of the copy of an older take.
 */
export const nextAttempt = ({ attempts, before }) =>
  attempts.reduce((highest, { number }, i) => Math.max(highest, whole(number) || i + 1), before?.highest ?? 0) + 1;

/** Journal event types this module interprets. Everything else is ignored. */
const EXECUTION_EVENTS = Object.freeze([
  "stage-leased", "stage-started", "stage-completed", "stage-failed", "stage-released", "attempt-recorded",
]);

/**
 * The transitions replay accepts. Deliberately NOT identical to
 * VALID_TRANSITIONS in studio/runtime/src/engine/types.ts, and the difference
 * is the point — do not "restore fidelity" to the engine's table.
 *
 * The engine's map governs one in-memory run: within a single execution a
 * stage that has completed is finished, and nothing may move it again. This
 * map governs a cumulative, append-only log that spans every run an episode
 * ever had and is never truncated. So `completed` cannot be terminal here:
 * re-running a completed stage is a first-class operation (see
 * studio/runtime/src/rerun/planner.ts and rerun/recovery.ts), and the journal
 * records that re-run as a fresh `stage-leased` on a stage the log already
 * shows as completed.
 *
 * Under the engine's table that lease is an illegal transition, so replay
 * throws — and because the journal can never be rewritten, it throws on every
 * future replay too: one re-run would make that episode's execution state
 * permanently underivable. `completed -> pending` is therefore allowed here.
 * It is a legitimate retry, not a violation.
 *
 * Exported, and pinned equal to the engine's copy by
 * studio/runtime/test/unit/engine/transition-table-agreement.test.ts.
 */
export const VALID_TRANSITIONS = Object.freeze({
  pending: ["running"],
  running: ["completed", "failed"],
  completed: ["pending"],
  failed: ["pending"],
});

/** Maps an attempt-recorded outcome to the status it settles the stage into. */
const OUTCOME_STATUS = Object.freeze({
  success: "completed",
  failure: "failed",
  timeout: "failed",
});

function transition(instance, to, because) {
  const from = instance.status;
  if (from === to) return;
  if (!VALID_TRANSITIONS[from].includes(to)) {
    throw new Error(
      `Stage "${instance.stageId}" cannot go from ${from} to ${to} (${because}): ` +
      `the state machine does not allow it, and coercing it would invent history`,
    );
  }
  instance.status = to;
}

/** How many of an instance's first attempts are known to have ended: none is opened again. */
const ended = new WeakMap();
/** The first attempt that has no end, or undefined. */
function openOf(instance) {
  const { attempts } = instance;
  let i = ended.get(instance) ?? 0;
  while (i < attempts.length && attempts[i].outcome !== undefined) i += 1;
  ended.set(instance, i);
  return attempts[i];
}

/**
 * If `instance` has an open attempt whose lease has expired at or before
 * `now`, close it: the holder is gone and is not coming back. Expiry is not
 * a status of its own — the attempt becomes a timeout, and the stage lands
 * on whatever OUTCOME_STATUS.timeout maps to (failed), which is the state
 * the machine already allows a retry from.
 *
 * Called from two places: inline during replay, right before an event for
 * this stage is processed (so a retry lease arriving after a crash finds the
 * stage already failed, not stuck running), and once more after the loop, to
 * close an attempt left open at the end of the journal with no later event
 * to trigger the inline check.
 *
 * An attempt closed here while the stage is still `pending` never recorded
 * its start, and now never will — see the marker below.
 */
function closeIfExpired(instance, now) {
  const open = openOf(instance);
  if (!open || !open.expiresAt) return;
  if (new Date(open.expiresAt).getTime() > now.getTime()) return;
  open.outcome = "timeout";
  open.endedAt = open.expiresAt;
  // `pending` with an open attempt means the only event this attempt ever
  // wrote was its `stage-leased`: `stage-started` would have moved the stage
  // to `running`. That is exactly the state the service leaves behind when
  // the `stage-started` write does not land — it stops, releases nothing,
  // and the lease lapses with no terminal event ever arriving. Since
  // noteMissingStart only fires on a terminal event, without this the most
  // common way a gap is produced would be the one gap nothing can report.
  //
  // Only on the close. A live attempt that has not started yet is normal —
  // every claim passes through it between its two appends — and calling that
  // a gap would flag healthy runs mid-flight. Expiry is what settles that
  // the start is not coming.
  if (instance.status === "pending") open.startRecorded = false;
  if (instance.status === "running") transition(instance, OUTCOME_STATUS.timeout, "the lease expired");
}

/**
 * A terminal event has arrived for an attempt that never recorded its start.
 *
 * The `stage-started` write was lost — the journal is append-only, so it can
 * never be added, and refusing here would throw on every future replay of this
 * episode rather than only this one. That is not failing closed, it is failing
 * dead: `status`, `run`, `claim` and `complete` would all be permanently
 * unavailable for the episode because one write did not land.
 *
 * So the attempt passes through `running` — a transition the table already
 * allows — and carries `startRecorded: false` to say the step was inferred
 * rather than witnessed. The marker is absent on a healthy attempt: it exists
 * to mark the exception, not to annotate the rule.
 *
 * This is the same argument the table comment above makes for
 * `completed -> pending`, applied to the case it did not reach. Note what is
 * NOT done here: `pending -> completed` is not added to VALID_TRANSITIONS. The
 * table still describes what a healthy run may do, and this records that this
 * run was not healthy.
 */
function noteMissingStart(instance, attempt) {
  if (instance.status !== "pending") return;
  // ...and only for the attempt that is still open. `pending` is also what a
  // NEWER lease leaves behind, so a terminal event naming a superseded
  // attempt — one already closed as a timeout before that lease was granted
  // — reaches here with its own `stage-started` sitting in the log above it.
  // Marking it would tell the operator something the journal flatly
  // contradicts, overwrite the timeout with the terminal event's outcome,
  // and settle the stage while the newer lease is still live. A gap inside
  // the open attempt is survivable evidence; a terminal event for a closed
  // one is a contradictory log, so let `transition` refuse it as it did
  // before this function existed. Same call the mirror case already makes.
  if (openOf(instance) !== attempt) return;
  attempt.startRecorded = false;
  transition(instance, "running", "the attempt started, unrecorded");
}

/**
 * The status a stage had before `attempt` was leased: what the attempt before
 * it settled the stage into, passing over the ones given back. A claim given
 * back leaves the stage there (#237): a first run is `pending` again, a rerun
 * of completed work `completed`, a retry of a failure `failed`.
 */
function statusBefore(instance, attempt) {
  const index = instance.attempts.lastIndexOf(attempt);
  for (let i = index - 1; i >= 0; i--) {
    const outcome = instance.attempts[i].outcome;
    if (outcome === "released" || outcome === undefined) continue;
    return OUTCOME_STATUS[outcome];
  }
  return "pending";
}

/**
 * Replay a journal into per-stage execution state.
 *
 * `stageIds` are the stages the resolved pipeline declares. `now` is the clock
 * — passed in rather than read, so a replay is reproducible. `people` tells
 * whose a decision is (people.mjs), of the unit `episode`: in a shared channel a
 * stage is taken for the agent only by a claim that is proven to be a person's.
 *
 * Fails closed rather than skipping: an event naming an undeclared stage, or
 * closing an attempt that was never opened, means the journal and the pipeline
 * disagree about reality, and guessing which is right is how file-existence
 * inference got into the codebase in the first place.
 */
export function deriveExecutionState(events, stageIds, now = new Date(), { people = null, episode } = {}) {
  const state = new Map();
  for (const stageId of stageIds) {
    state.set(stageId, {
      stageId,
      status: "pending",
      attempts: [],
      outputArtifacts: [],
      createdAt: null,
    });
  }

  /** Each stage's attempts by their lease: looked through at each line, thousands would take seconds. */
  const opened = new Map();
  const named = (stageId) => {
    const instance = state.get(stageId);
    if (!instance) {
      throw new Error(
        `Journal names stage "${stageId}", which this pipeline does not declare. ` +
        `The pipeline changed under a running episode.`,
      );
    }
    return instance;
  };
  for (const event of events) {
    if (event.type === SET_ASIDE) {
      for (const [stageId, left] of Object.entries(event.data?.stages ?? {})) {
        const instance = named(stageId), was = instance.before, more = leftBehind(left);
        // Of two such lines, of journals merged, neither takes from the other.
        instance.before = was ? Object.fromEntries(Object.entries(more).map(([key, n]) => [key, Math.max(n, was[key])])) : more;
      }
      continue;
    }
    if (!EXECUTION_EVENTS.includes(event.type)) continue;

    const data = event.data ?? {};
    const { stageId, leaseId } = data;
    const instance = named(stageId);
    if (instance.createdAt === null) instance.createdAt = event.at;

    if (event.type === "stage-leased") {
      // A retry lease for a crashed holder is the realistic path — nothing
      // forces a stage-failed or attempt-recorded event for a holder that
      // just died. Close any expired open attempt from an EARLIER lease on
      // this stage before granting the new one, so the stage is already
      // `failed` (not stuck `running`) by the time this lease moves it to
      // `pending`. This must run only here, not before every event: an
      // event that continues the CURRENTLY open attempt (stage-started,
      // stage-completed, ...) is itself the authoritative account of what
      // happened to that attempt, and must not be preempted by a timeout
      // guess just because `now` has drifted past its expiry.
      // By the clock the new lease was taken on, where that is later: one put
      // back since does not have the claim before it at work again.
      const taken = Date.parse(data.expiresAt) - data.ttlMs;
      closeIfExpired(instance, taken > now.getTime() ? new Date(taken) : now);

      if (opened.get(instance)?.has(leaseId)) {
        throw new Error(
          `Journal leases attempt "${leaseId}" on stage "${stageId}" twice. ` +
          `A duplicate lease id describes something impossible, and inventing a ` +
          `second attempt for it would be a guess.`,
        );
      }
      transition(instance, "pending", "a new lease");
      instance.attempts.push({
        number: data.attemptNumber,
        leaseId,
        startedAt: event.at,
        ttlMs: data.ttlMs,
        expiresAt: data.expiresAt,
        holder: data.holder,
        // The operator took it for the agent to perform (#216). Only when
        // the record says so: an attempt from an older lease is as it was.
        ...(data.forAgent === true && (!people?.shared || people.standingOf(leaseDecision(data, episode)).permits) ? { forAgent: true } : {}),
      });
      if (!opened.has(instance)) opened.set(instance, new Map());
      opened.get(instance).set(leaseId, instance.attempts.at(-1));
      continue;
    }

    const attempt = opened.get(instance)?.get(leaseId);
    if (!attempt) {
      throw new Error(
        `Journal closes attempt "${leaseId}" on stage "${stageId}", which was never opened. ` +
        `A terminal event without its lease cannot be placed in the history.`,
      );
    }

    switch (event.type) {
      case "stage-started":
        transition(instance, "running", "the attempt started");
        break;
      case "stage-completed":
        noteMissingStart(instance, attempt);
        transition(instance, "completed", "the attempt completed");
        attempt.endedAt = event.at;
        attempt.outcome = "success";
        instance.outputArtifacts = data.outputs ?? [];
        break;
      case "stage-failed":
        noteMissingStart(instance, attempt);
        transition(instance, "failed", "the attempt failed");
        attempt.endedAt = event.at;
        attempt.outcome = "failure";
        attempt.error = data.error;
        attempt.retryable = data.retryable;
        break;
      case "stage-released":
        // A claim given back (#237): not a failure, so it is not one of the
        // attempts the retry limit counts, and the stage is left as it was.
        //
        // Not through `transition`: the stage goes back to where it was, and
        // for a stage that had not completed before the claim that is
        // `pending`, which the table does not let `running` reach — and must
        // not, since a lease arriving while a stage runs is a contradiction
        // replay refuses. The release is the one event that undoes a lease;
        // it closes only the open attempt, so a release of a superseded one
        // still fails closed.
        noteMissingStart(instance, attempt);
        if (attempt.outcome !== undefined || instance.status !== "running") {
          throw new Error(
            `Stage "${instance.stageId}" cannot give back attempt "${leaseId}" from ${instance.status}: ` +
            `only the open attempt of a running stage can be given back`,
          );
        }
        instance.status = statusBefore(instance, attempt);
        attempt.endedAt = event.at;
        attempt.outcome = "released";
        if (data.reason !== undefined) attempt.reason = data.reason;
        break;
      case "attempt-recorded":
        noteMissingStart(instance, attempt);
        transition(instance, OUTCOME_STATUS[data.outcome], "the attempt was recorded");
        attempt.endedAt = event.at;
        attempt.outcome = data.outcome;
        if (data.outputs) instance.outputArtifacts = data.outputs;
        break;
    }
  }

  // A journal whose last event leaves an attempt open still needs that
  // attempt timed out if its lease has expired by `now` — no later event
  // will arrive to trigger the inline check above.
  for (const instance of state.values()) {
    closeIfExpired(instance, now);
  }

  return state;
}

/**
 * The lease on a stage, now.
 *
 * A lease is live when an attempt is open and its expiry has not passed. The
 * journal records that a lease was granted; it cannot arbitrate who won a race,
 * which is what the Lock port is for. This answers only "is someone holding
 * this, and until when".
 */
export function leaseState(instance, now = new Date()) {
  const open = instance.attempts.find((a) => a.outcome === undefined);
  if (open && open.expiresAt) {
    // Trust `now` here too, not just whatever the replay already concluded:
    // a caller can ask leaseState with a later clock than the one the replay
    // used, and an attempt open-but-past-expiry at THAT moment is expired
    // regardless of what deriveExecutionState decided at its own `now`.
    const forAgent = open.forAgent ? { forAgent: true } : {};
    if (new Date(open.expiresAt).getTime() > now.getTime()) {
      return { state: "live", holder: open.holder, expiresAt: open.expiresAt, ...forAgent };
    }
    return { state: "expired", holder: open.holder, expiresAt: open.expiresAt, ...forAgent };
  }

  // An attempt timed out by the replay is closed, not live — a stage whose
  // holder vanished must be retryable, not blocked forever. But report that
  // only while the timeout is still the last word: once a later attempt has
  // run (retried and succeeded, failed, or is itself open), the dead
  // holder's lease is no longer what the caller should be told about.
  const last = instance.attempts[instance.attempts.length - 1];
  if (last && last.outcome === "timeout") {
    return { state: "expired", holder: last.holder, expiresAt: last.expiresAt };
  }
  return { state: "none" };
}
