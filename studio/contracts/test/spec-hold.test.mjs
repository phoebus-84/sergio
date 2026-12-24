// The rule of a spec a person sent back (ADR-0107): what ends a person's rejection, and what does not.

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { buildGateReview } from "../src/gate-review.mjs";
import { signReceipt } from "../src/receipt.mjs";
import { personsRejection, sentBackMessage } from "../src/spec-hold.mjs";

const UNIT = "chan/series/ep1";
const KEY = "the operator's";
const TYPE = { requested: "approval-requested", approved: "approval-granted", rejected: "approval-rejected" };
const line = (decision, hour, { origin = "human", episode = UNIT, stageId = "spec", key = KEY, at = `2026-12-10T${hour}:00:00.000Z` } = {}) => {
  const review = buildGateReview({
    stageId, decision, origin, actor: "runtime", episode, note: "Shorter.", at,
    binding: { planHash: "0".repeat(64), outputs: [{ path: "episode-spec.json", sha256: "a".repeat(64) }] },
  });
  return { type: TYPE[decision], actor: "runtime", at, data: origin === "human" && decision !== "requested" && key ? signReceipt(review, key) : review };
};
/** Held, read as whoever holds the key reads it and as whoever does not. */
const held = (events, unit = UNIT) => {
  const both = [KEY, null].map((key) => personsRejection(events, { unit, key }) !== null);
  assert.equal(both[0], both[1], "the key changes nothing where nothing is forged");
  return both[0];
};
const [before, sent, approved] = [line("approved", "09"), line("rejected", "10"), line("approved", "11")];

describe("a person's rejection of a spec", () => {
  it("holds until a person approves it later", () => {
    assert.equal(held([]), false);
    assert.equal(held([sent]), true);
    assert.equal(held([sent, approved]), false);
    assert.equal(held([sent, approved, line("rejected", "12")]), true);
    assert.equal(held([sent, line("rejected", "12"), approved]), true);
    assert.equal(personsRejection([sent, line("rejected", "12")], { unit: UNIT }).at, "2026-12-10T12:00:00.000Z");
  });

  it("is not ended by a request, by the agent's approval, nor by an approval of another stage or episode", () => {
    for (const other of [
      line("requested", "11", { origin: "agent" }), line("requested", "11", { origin: "policy" }), line("requested", "11"),
      line("approved", "11", { origin: "agent" }), line("approved", "11", { origin: "policy" }),
      line("approved", "11", { stageId: "sheet" }), line("approved", "11", { episode: "chan/series/ep2" }), line("approved", "11", { key: null }),
    ]) assert.equal(held([sent, other]), true, JSON.stringify(other.data));
  });

  it("is a person's: the agent's own holds nothing here, and nor does one nobody signed", () => {
    assert.equal(held([line("rejected", "10", { origin: "agent" })]), false);
    assert.equal(held([line("rejected", "10", { key: null })]), false);
  });

  it("is read by when each was signed: the place of a line in the file changes nothing", () => {
    assert.equal(held([before, sent]), true);
    assert.equal(held([sent, before]), true);
    assert.equal(held([before, sent, before]), true);
    assert.equal(held([approved, sent]), false);
    // Made in one instant, they are told by their place.
    const [no, yes] = [line("rejected", "10"), line("approved", "10")];
    assert.equal(held([no, yes]), false);
    assert.equal(held([yes, no]), true);
  });

  it("holds the episode under any name: another's disqualifies an approval, never a rejection", () => {
    assert.equal(held([sent], "chan/series/renamed"), true);
    assert.equal(held([sent, approved], "chan/series/renamed"), true);
    assert.equal(held([sent, approved, line("approved", "12", { episode: "chan/series/renamed" })], "chan/series/renamed"), false);
  });

  it("is not ended, where the key is held, by an approval that does not verify", () => {
    const forged = line("approved", "11", { key: "another" });
    assert.notEqual(personsRejection([sent, forged], { unit: UNIT, key: KEY }), null);
    // Its words changed after it was signed.
    assert.notEqual(personsRejection([sent, { ...before, data: { ...before.data, at: approved.data.at } }], { unit: UNIT, key: KEY }), null);
  });

  it("is one by what was signed, whatever its line was made to say", () => {
    assert.equal(held([{ ...sent, type: "approval-granted" }]), true);
    assert.equal(held([sent, { ...approved, type: "approval-requested" }]), true);
  });

  it("passes over a line that is none, and holds when it says no time a clock gives until an approval after it", () => {
    assert.equal(held([null, 5, {}, { type: "approval-rejected" }, sent]), true);
    for (const at of ["whenever", "9999-12-31T23:59:59.999Z"]) {
      const timeless = { ...sent, data: { ...sent.data, at } };
      assert.equal(personsRejection([timeless], { unit: UNIT }) !== null, true);
      assert.equal(personsRejection([timeless, approved], { unit: UNIT }), null);
    }
  });
});

describe("what is said of it", () => {
  it("has its day, its note, and how a person approves it from where they are", () => {
    const said = sentBackMessage(UNIT, sent.data);
    for (const part of ["on 2026-12-10", '("Shorter.")', "until a person approves it", "`vpr approve chan/series/ep1 spec`", "`POST /api/channels/chan/series/series/episodes/ep1/stages/spec/approve`"]) assert.ok(said.includes(part), part);
    assert.ok(sentBackMessage(UNIT, { ...sent.data, note: "x".repeat(5000) }).length < 1500);
  });
});
