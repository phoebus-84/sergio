// ---------------------------------------------------------------------------
// A person's decision, judged by the operator key alone
// ---------------------------------------------------------------------------
// What `peopleOf` (people.mjs) answers for a channel that is not shared, for
// who has no library at hand: apart from it, since engine-records.mjs, which
// people.mjs stands on, stands on readers that ask this.
// ---------------------------------------------------------------------------

import { verifyReceipt } from "./receipt.mjs";

/** The judge of a channel that is not shared: by `key`, and not at all with none. */
export const byKeyAlone = (key) => ({
  shared: false,
  standingOf(record) {
    if (!key) return { standing: "unchecked", permits: null };
    return verifyReceipt(record, key) ? { standing: "yours", permits: true } : { standing: "unproven", permits: false };
  },
});

/** Whose a decision is, for a sentence. */
export function whoseDecision({ standing, by, name }) {
  const who = name ? `${name}'s` : by ? `of ${by.slice(0, 8)}…, whom this channel does not know` : null;
  if (standing === "left") return `${who}, who left, and is not among those kept`;
  if (standing === "revoked") return `${who}, whose key no longer counts`;
  if (who) return who;
  return "of somebody this copy cannot tell";
}

/**
 * That a person took a stage for the agent, as the record it is judged by: a
 * lease says it of itself, and in a shared channel is signed for it.
 */
export function leaseDecision({ stageId, attemptNumber, leaseId, ttlMs, expiresAt, holder, by, sig }, episode) {
  return { stageId, decision: "for-agent", origin: "human", episode, binding: { attemptNumber, leaseId, ttlMs, expiresAt, holder }, ...(by === undefined ? {} : { by }), ...(sig === undefined ? {} : { sig }) };
}
