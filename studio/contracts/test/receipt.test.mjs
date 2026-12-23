import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { createHash, createHmac } from "node:crypto";
import { PLAN_KEYS, UNPLANNED_KEYS, canonicalJson, planHashOf, signReceipt, verifyReceipt, SIGNED_FIELDS } from "../src/receipt.mjs";

const KEY = "k".repeat(43);
const review = () => ({
  stageId: "script",
  decision: "approved",
  origin: "human",
  actor: "runtime",
  at: "2026-09-24T10:00:00.000Z",
  binding: { planHash: "a".repeat(64), inputs: [], outputs: [{ path: "artifacts/script.md", sha256: "b".repeat(64) }] },
  episode: "chan/series/ep1",
  note: "looks right",
  checks: [],
});

describe("canonicalJson", () => {
  it("does not depend on key order", () => {
    assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });
  it("keeps array order, because order in a list means something", () => {
    assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  });
  it("drops undefined members the way JSON.stringify does", () => {
    assert.equal(canonicalJson({ a: 1, b: undefined }), canonicalJson({ a: 1 }));
  });
});

describe("planHashOf", () => {
  it("is the sha256 of the canonical JSON", () => {
    const def = { id: "script", gates: { review: "human", autopilot: false } };
    assert.equal(planHashOf(def), createHash("sha256").update(canonicalJson(def)).digest("hex"));
  });
  /** A stage as v0.8.0 resolved it (film-shot's takes), and the hash a person's approval of it was signed with. */
  const TAKES = {
    id: "media", name: "Takes", type: "editorial", capabilities: [], dependsOn: ["plan"], produces: [{ kind: "json", label: "shot-takes.json" }],
    consumes: [{ kind: "markdown", label: "shot-plan.md" }], gates: { autopilot: false, review: "human", retryOnFailure: 2 },
  };
  const SIGNED = "b165896e06fbdf9d8881167019d4ab04f2935e752b7051396c128296e17a6834";
  it("is the one an approval was signed with before a stage said which kinds of work it asks (ADR-0096)", () => {
    assert.equal(planHashOf(TAKES), SIGNED);
    assert.equal(planHashOf({ ...TAKES, asks: ["still-from-prompt", "clip-from-first-frame"] }), SIGNED);
    assert.equal(planHashOf({ ...TAKES, asks: [] }), SIGNED);
  });
  it("still changes with everything else a stage says, and with a key nobody decided on", () => {
    const changed = { id: "takes", name: "Shots", type: "capability", capabilities: [{ capability: "video.generate" }], dependsOn: [], produces: [], consumes: [], gates: { ...TAKES.gates, review: "none" } };
    assert.deepEqual(Object.keys(changed).sort(), [...PLAN_KEYS].sort());
    for (const [key, value] of Object.entries(changed)) assert.notEqual(planHashOf({ ...TAKES, [key]: value }), SIGNED, key);
    assert.notEqual(planHashOf({ ...TAKES, somethingNew: true }), SIGNED);
    // Only a stage's own `asks`: the same word further in is the plan's.
    assert.notEqual(planHashOf({ ...TAKES, gates: { ...TAKES.gates, asks: ["x"] } }), SIGNED);
    assert.deepEqual(PLAN_KEYS.filter((key) => UNPLANNED_KEYS.includes(key)), []);
  });
  it("changes when the definition changes", () => {
    assert.notEqual(planHashOf({ id: "s", gates: { review: "human" } }), planHashOf({ id: "s", gates: { review: "none" } }));
  });
});

describe("signReceipt / verifyReceipt", () => {
  it("round-trips", () => {
    assert.equal(verifyReceipt(signReceipt(review(), KEY), KEY), true);
  });
  it("signs exactly the decision-bearing fields", () => {
    assert.deepEqual(SIGNED_FIELDS, ["stageId", "decision", "origin", "binding", "at", "episode", "note", "reviewOf"]);
  });
  // #215: `reviewOf` joined the signed fields. A receipt signed before, over
  // the seven fields it had, must verify as it did.
  it("verifies a receipt signed before reviewOf was signed", () => {
    const old = review();
    const body = {};
    for (const field of ["stageId", "decision", "origin", "binding", "at", "episode", "note"]) body[field] = old[field];
    const signature = createHmac("sha256", KEY).update(canonicalJson(body)).digest("hex");
    assert.equal(verifyReceipt({ ...old, signature }, KEY), true);
  });
  it("fails when what the decision was made about is rewritten, removed or added", () => {
    const about = signReceipt({ ...review(), reviewOf: `1:${"c".repeat(64)}` }, KEY);
    assert.equal(verifyReceipt(about, KEY), true);
    assert.equal(verifyReceipt({ ...about, reviewOf: `2:${"c".repeat(64)}` }, KEY), false);
    assert.equal(verifyReceipt({ ...about, reviewOf: null }, KEY), false);
    const { reviewOf: _gone, ...without } = about;
    assert.equal(verifyReceipt(without, KEY), false);
    const unsaid = signReceipt({ ...review(), reviewOf: null }, KEY);
    assert.equal(verifyReceipt(unsaid, KEY), true);
    assert.equal(verifyReceipt({ ...unsaid, reviewOf: `1:${"c".repeat(64)}` }, KEY), false);
  });
  it("fails for every signed field that is tampered with", () => {
    const signed = signReceipt(review(), KEY);
    const tampered = [
      { ...signed, stageId: "compose" },
      { ...signed, decision: "rejected" },
      { ...signed, origin: "agent" },
      { ...signed, at: "2026-09-25T10:00:00.000Z" },
      { ...signed, binding: { ...signed.binding, planHash: "c".repeat(64) } },
      { ...signed, binding: { ...signed.binding, outputs: [] } },
      // avg-qr4.3 final review: the episode and the note were outside the
      // signature, so a receipt could be moved to another episode and a
      // rejection's reason rewritten without breaking it.
      { ...signed, episode: "chan/series/ep2" },
      { ...signed, note: "rewritten" },
    ];
    for (const t of tampered) assert.equal(verifyReceipt(t, KEY), false, JSON.stringify(t));
  });
  it("fails under another key", () => {
    assert.equal(verifyReceipt(signReceipt(review(), KEY), "x".repeat(43)), false);
  });
  it("fails with no signature, or a signature of the wrong length, without throwing", () => {
    assert.equal(verifyReceipt(review(), KEY), false);
    assert.equal(verifyReceipt({ ...review(), signature: "ab" }, KEY), false);
  });
  it("refuses to sign without a key rather than signing with an empty one", () => {
    assert.throws(() => signReceipt(review(), ""), /key/);
  });
});
