// ---------------------------------------------------------------------------
// Candidates and the selected take
// ---------------------------------------------------------------------------
// ADR-0021: every generated result is an immutable attempt, and selection is a
// small pointer. Until avg-qr4.6 neither half existed. A stage's outputs were
// whatever its last completion wrote, in place, so a rerun destroyed the take
// it replaced, and "which take counts" meant "whichever ran last".
//
// A completion that carries `digests` is a CANDIDATE: the service kept a
// read-only copy of every file under `attempts/<stageId>/<attemptNumber>/`,
// and the hashes say whether anyone has touched it since. The SELECTED take is
// decided by the journal, like everything else about execution:
//
//   - `stage-completed` selects its own candidate unless it says
//     `selected: false`;
//   - `take-selected` selects an earlier candidate explicitly.
//
// A `take-selected` record is shaped like a gate review — `decision:
// "selected"`, the attempt and its hashes in `binding` — so an operator's
// selection is signed by the same receipt an approval is, and a selection
// retyped as `approval-granted` reads as tampered (gate-review.mjs checks that
// the type implies the decision).
//
// Replayed separately from execution state on purpose: which take is selected
// never changes whether a stage ran, and keeping deriveExecutionState as it
// was keeps every journal ever written meaning what it meant.
// ---------------------------------------------------------------------------

import path from "node:path";
import { JOURNAL_ACTORS } from "./journal.mjs";
import { REVIEW_ORIGINS } from "./gate-review.mjs";
import { byKeyAlone, whoseDecision } from "./by-key.mjs";

/** Where candidates are kept, relative to the episode directory. Named by the layout contract. */
export const ATTEMPTS_DIR = "attempts";

const SHA256 = /^[0-9a-f]{64}$/;

/** Where attempt `attemptNumber` of `stageId` keeps its copy of `relative`. */
export function candidatePath(stageId, attemptNumber, relative = "") {
  return path.join(ATTEMPTS_DIR, stageId, String(attemptNumber), relative);
}

/**
 * Shape a `take-selected` record, without writing or signing it.
 *
 * Refuses a selection of nothing for the same reason buildGateReview refuses
 * an approval of nothing: a record that names no hashes cannot be checked
 * against the bytes it claims to have put in place.
 */
export function buildTakeSelection({
  stageId, origin, actor, attemptNumber, leaseId, outputs, episode, previous = null, at, left = [],
}) {
  if (!stageId) throw new Error("A take selection must name its stage");
  if (!REVIEW_ORIGINS.includes(origin)) {
    throw new Error(`Unknown take selection origin: ${origin} (expected ${REVIEW_ORIGINS.join(", ")})`);
  }
  if (!JOURNAL_ACTORS.includes(actor)) throw new Error(`Unknown take selection actor: ${actor}`);
  if (!Number.isInteger(attemptNumber) || attemptNumber < 1) {
    throw new Error(`Stage "${stageId}": a take selection must name the attempt it selects`);
  }
  if (!leaseId) throw new Error(`Stage "${stageId}": a take selection must name the lease of the attempt it selects`);
  if (!Array.isArray(outputs) || outputs.length === 0) {
    throw new Error(
      `Stage "${stageId}" cannot select attempt ${attemptNumber} without naming its files: ` +
      `a selection of nothing cannot be checked against anything`,
    );
  }
  for (const digest of outputs) {
    if (typeof digest?.path !== "string" || !SHA256.test(digest?.sha256 ?? "")) {
      throw new Error(`Stage "${stageId}": every selected file needs a path and a sha256`);
    }
  }
  if (!episode) {
    throw new Error(
      `Stage "${stageId}": a take selection must name its episode, ` +
      `or a signed one could be copied into another episode and still read as made there`,
    );
  }
  return {
    stageId,
    decision: "selected",
    origin,
    actor,
    at: at ?? new Date().toISOString(),
    episode,
    binding: { attemptNumber, leaseId, outputs: outputs.map(({ path: p, sha256 }) => ({ path: p, sha256 })) },
    previous,
    // What the attempt had named and is no part of a take: said, and not signed.
    ...(left.length > 0 ? { left: [...left] } : {}),
  };
}

/** Said where which take is a stage's turns on a receipt that the reader cannot check. */
export const UNDECIDED = "a person chose a take by a decision that only their own studio can check, and this program cannot tell whose it is: it names none, and makes nothing over it. " +
  "It stays so for this program: none writes yet a decision that it could check. The person's own studio, and `vpr`, go on";

/**
 * Each stage's candidates and selected take, replayed from the journal.
 *
 * `opts.people` tells whose an operator's selection is (people.mjs), or
 * `opts.key` alone does; `opts.episode` is the
 * "channel/series/episode" slug it must have been signed for. A selection is
 * LOCKED when it is the operator's and nothing shows it forged: verified
 * under the key, or — with no key to check against — taken at its word,
 * because the alternative lets an unattended rerun displace exactly the take
 * a lock exists to protect. A forged lock can only make things stricter.
 *
 * A locked take is replaced only by the operator's next selection: one that
 * verifies under the key, or, with no key, one taken at its word as above. A
 * later completion that selects itself, an agent's or a policy's selection,
 * and an operator's selection whose signature fails are not written by the
 * service once a take is locked, so in a journal they are lines someone
 * appended; each stays a candidate where it is one, changes nothing, and is
 * listed in `refused`. This is the rule reviews already follow: the latest
 * verified human decision governs (gate-review.mjs).
 *
 * In a shared channel a reader that holds no key cannot tell a receipt of this
 * copy's person from another's (`people.mayHold`). It never names another take
 * than a reader with the key does: a receipt that names the take that stands
 * holds it, and one that would change which it is leaves none selected, with the
 * attempts it may be in `undecided`, until a decision that anybody can check.
 *
 * Events naming a stage outside `stageIds` are ignored; deriveExecutionState
 * already refuses those for the same journal.
 */
export function deriveTakes(events, stageIds, opts = {}) {
  const people = opts.people ?? byKeyAlone(opts.key);
  const takes = new Map();
  for (const stageId of stageIds) takes.set(stageId, { stageId, candidates: [], selected: null, refused: [] });
  const undecide = (entry, attempts) => {
    entry.undecided = [...new Set([...(entry.undecided ?? []), ...attempts])];
    entry.selected = null;
  };
  /** Whether the operator's take stands against this record; if so, the record is listed and skipped. */
  const heldByOperator = (entry, event, attemptNumber, why) => {
    // One that is held by a receipt alone, which this reader cannot check: whether what follows took its place turns on whose it is.
    if (entry.selected?.unsure) undecide(entry, [entry.selected.attemptNumber]);
    if (entry.undecided) {
      entry.refused.push({ type: event.type, attemptNumber, at: event.data?.at ?? event.at, reason: UNDECIDED });
      return true;
    }
    if (!entry.selected?.locked) return false;
    entry.refused.push({
      type: event.type,
      attemptNumber,
      at: event.data?.at ?? event.at,
      reason: `${why}; the operator selected attempt ${entry.selected.attemptNumber}, and only the operator can change it`,
    });
    return true;
  };

  for (const event of events) {
    const data = event.data ?? {};
    const entry = takes.get(data.stageId);
    if (!entry) continue;

    if (event.type === "stage-completed") {
      if (Array.isArray(data.digests)) {
        const candidate = {
          attemptNumber: data.attemptNumber,
          leaseId: data.leaseId,
          at: event.at,
          outputs: data.digests.map(({ path: p, sha256 }) => ({ path: p, sha256 })),
        };
        entry.candidates.push(candidate);
        if (data.selected !== false && !heldByOperator(entry, event, candidate.attemptNumber, "a completion selected itself")) {
          entry.selected = {
            attemptNumber: candidate.attemptNumber,
            leaseId: candidate.leaseId,
            origin: "policy",
            at: event.at,
            outputs: candidate.outputs,
            paths: candidate.outputs.map((d) => d.path),
            locked: false,
            verified: null,
          };
        }
      } else if (data.selected !== false && !heldByOperator(entry, event, data.attemptNumber, "a completion selected itself")) {
        // A completion from before candidates were kept. Still the stage's
        // take — that is what it was when it was written — but with no copy
        // to restore and no hashes to compare, so it can never be selected
        // again once something displaces it.
        entry.selected = {
          attemptNumber: data.attemptNumber,
          leaseId: data.leaseId,
          origin: "policy",
          at: event.at,
          outputs: null,
          paths: [...(data.outputs ?? [])],
          locked: false,
          verified: null,
        };
      }
      continue;
    }

    if (event.type === "take-selected") {
      const binding = data.binding ?? {};
      const origin = data.origin;
      let verified = null;
      let who;
      if (origin === "human") {
        who = people.standingOf(data);
        const said = data.decision === "selected" && (opts.episode === undefined || data.episode === opts.episode);
        if (who.permits !== null) verified = who.permits && said;
        // By a receipt alone, to a reader that holds no key: it may be this copy's person's or another's.
        if (verified === false && said && people.mayHold?.(data)) {
          const { selected } = entry;
          if (selected && selected.attemptNumber === binding.attemptNumber && selected.leaseId === binding.leaseId) {
            // The take that stands, whoever says so: it is held.
            if (!selected.locked) entry.selected = { ...selected, origin, at: data.at ?? event.at, locked: true, verified: null, unsure: true };
          } else {
            undecide(entry, [...(selected?.unsure ? [selected.attemptNumber] : []), binding.attemptNumber]);
            entry.refused.push({ type: event.type, attemptNumber: binding.attemptNumber, at: data.at ?? event.at, reason: UNDECIDED });
          }
          continue;
        }
      }
      // In a shared channel a selection that nothing shows to be a person's of it changes nothing, whatever was selected.
      if (people.shared && verified === false) {
        entry.refused.push({ type: event.type, attemptNumber: binding.attemptNumber, at: data.at ?? event.at, reason: `a selection ${whoseDecision(who)}, so it does not count here` });
        continue;
      }
      const outputs = Array.isArray(binding.outputs) ? binding.outputs : [];
      const operators = origin === "human" && verified !== false;
      if (!operators && heldByOperator(entry, event, binding.attemptNumber,
        origin === "human" ? "a selection signed as the operator's does not verify" : `a selection by ${origin ?? "nobody"} followed`)) {
        continue;
      }
      delete entry.undecided;
      entry.selected = {
        attemptNumber: binding.attemptNumber,
        leaseId: binding.leaseId,
        origin,
        at: data.at ?? event.at,
        outputs,
        paths: outputs.map((d) => d.path),
        locked: operators,
        verified,
        ...(people.shared && who?.permits ? { who } : {}),
      };
    }
  }
  return takes;
}
