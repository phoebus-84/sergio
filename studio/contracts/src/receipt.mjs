// ---------------------------------------------------------------------------
// Review receipts
// ---------------------------------------------------------------------------
// A journal line is plain JSONL, and anything running as the operator's user
// can append one. avg-qr4.3: a human approval has to carry proof of where it
// came from, or the review gate cannot tell a person's decision from a line an
// agent wrote with its file tools. The proof is an HMAC keyed by the operator
// key — a file the browser and CLI hold and Pi is never given.
//
// What this does NOT defend against: a same-user process that deliberately
// reads the key file. That boundary is avg-qr4.8's OS isolation.
// ---------------------------------------------------------------------------

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * The fields a signature covers: everything that says what was decided about
 * what, where, and why. `episode` and `note` joined after the final review of
 * avg-qr4.3: without the episode, a receipt copied into a sibling episode with
 * the same plan and identical bytes still verified; without the note, a
 * rejection's reason could be rewritten under a valid signature. `reviewOf`
 * (#215) joined so that what a decision says it was made about, or that it
 * said nothing, cannot be rewritten either. A field a record does not carry is
 * left out of what is signed, so a receipt made before a field joined
 * verifies as it did.
 */
export const SIGNED_FIELDS = Object.freeze(["stageId", "decision", "origin", "binding", "at", "episode", "note", "reviewOf"]);

/** JSON with object keys sorted at every depth, so equal values hash equally. */
export function canonicalJson(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortKeys(value[key]);
    }
    return out;
  }
  return value;
}

/** What of a stage's definition an approval is an approval of: what it does, from what, to what, and who accepts it. */
export const PLAN_KEYS = Object.freeze(["id", "name", "type", "capabilities", "dependsOn", "produces", "consumes", "gates"]);
/**
 * What it says besides, and no approval turns on: `asks`, the kinds of work it
 * has a model do (ADR-0096), which says of a stage what it did already. A new
 * key goes in one list or the other, decided: hashed, it asks every person who
 * updates to approve again what they had (the runtime's plan-keys.test.ts).
 */
export const UNPLANNED_KEYS = Object.freeze(["asks"]);

/**
 * Hash of a stage's resolved definition: what the approval was an approval OF.
 * What does not count is left out here alone, so that whoever signs and whoever
 * reads leave out the same. A key on neither list is hashed: what nobody decided
 * on asks again, and never lets an approval stand for a stage it was not of.
 */
export function planHashOf(definition) {
  const plan = Object.fromEntries(Object.entries(definition).filter(([key]) => !UNPLANNED_KEYS.includes(key)));
  return createHash("sha256").update(canonicalJson(plan)).digest("hex");
}

function mac(review, key) {
  const body = {};
  for (const field of SIGNED_FIELDS) body[field] = review[field];
  return createHmac("sha256", key).update(canonicalJson(body)).digest("hex");
}

export function signReceipt(review, key) {
  if (typeof key !== "string" || key.length === 0) {
    throw new Error("Cannot sign a receipt without an operator key");
  }
  return { ...review, signature: mac(review, key) };
}

export function verifyReceipt(review, key) {
  if (typeof review?.signature !== "string" || typeof key !== "string" || key.length === 0) return false;
  const expected = Buffer.from(mac(review, key), "hex");
  const actual = Buffer.from(review.signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
