// The rule of a spec a person sent back (ADR-0107): what ends a person's rejection, and what does not.

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGateReview } from "../src/gate-review.mjs";
import { signReceipt } from "../src/receipt.mjs";
import { decisionTime, personsRejection, requireNotSentBack, sentBack } from "../src/spec-hold.mjs";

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

  it("passes over a line that is none", () => {
    assert.equal(held([null, 5, {}, { type: "approval-rejected" }, sent]), true);
    assert.equal(held([null, 5, {}, { type: "approval-granted", data: null }]), false);
  });
});

describe("when a person's decision is dated", () => {
  const now = Date.parse("2026-12-10T10:30:00.000Z");
  /** A decision made now, on a journal that has these. */
  const make = (events, decision, options) => [...events, line(decision, "", { ...options, at: decisionTime(events, now) })];

  it("is now, or just after the latest one, of either kind, whatever name or key it has", () => {
    assert.equal(decisionTime([], now), "2026-12-10T10:30:00.000Z");
    assert.equal(decisionTime([before, sent], now), "2026-12-10T10:30:00.000Z");
    for (const latest of [approved, line("rejected", "11"), line("approved", "11", { episode: "chan/series/ep2" }), line("approved", "11", { key: "another" })]) {
      assert.equal(decisionTime([sent, latest, before], now), "2026-12-10T11:00:00.001Z");
    }
    assert.equal(decisionTime([line("requested", "11"), line("approved", "11", { origin: "agent" }), line("rejected", "11", { stageId: "sheet" })], now), "2026-12-10T10:30:00.000Z");
  });

  it("so the last one made is the one that stands, after any date the others have", () => {
    for (const at of ["2027-01-01T00:00:00.000Z", "8999-12-31T23:59:59.999Z", "9999-12-31T23:59:59.999Z", "+010000-01-01T00:00:00.000Z", "whenever"]) {
      for (const first of ["rejected", "approved"]) {
        let events = [before, sent, line(first, "", { at })].map((one, i) => (i === 2 ? { ...one, data: signReceipt({ ...one.data, at }, KEY) } : one));
        for (const decision of ["approved", "rejected", "rejected", "approved", "approved", "rejected"]) {
          events = make(events, decision);
          assert.equal(held(events), decision === "rejected", `${decision} after ${first} at ${at}`);
        }
      }
    }
  });

  it("and one with no time a clock gives holds until it is answered so", () => {
    const timeless = { ...sent, data: { ...sent.data, at: "whenever" } };
    assert.notEqual(personsRejection([timeless, approved], { unit: UNIT }), null);
    assert.equal(personsRejection(make([timeless, approved], "approved"), { unit: UNIT }), null);
  });
});

describe("what is said of it", () => {
  const said = (events, unit = UNIT, key = null) => sentBack(events, { unit, key }).message;

  it("has its day, its note, and how a person approves it from where they are", () => {
    for (const part of ["on 2026-12-10", '("Shorter.")', "until a person approves it", "`vpr approve chan/series/ep1 spec`", "`POST /api/channels/chan/series/series/episodes/ep1/stages/spec/approve`"]) assert.ok(said([sent]).includes(part), part);
    assert.ok(said([{ ...sent, data: { ...sent.data, note: "x".repeat(5000) } }]).length < 1500);
    assert.ok(!/approved since|does not verify/.test(said([before, sent])));
  });

  it("says that a renamed episode's spec has to name it before it can be approved, and says it of no other", () => {
    const first = /`episodeRef` in episode-spec\.json has to name chan\/series\/renamed first, and until it does a decision on it is refused\. To approve it as it is then/;
    for (const events of [[sent], [sent, approved]]) {
      assert.match(said(events, "chan/series/renamed"), first);
      assert.doesNotMatch(said([sent]), /episodeRef/);
    }
  });

  it("and what became of an approval since: given under another name, or not verifying", () => {
    assert.match(said([sent, approved], "chan/series/renamed"), /approved since as chan\/series\/ep1: .* approve it again under this one/);
    assert.match(said([sent, line("approved", "11", { key: "another" })], UNIT, KEY), /signature does not verify: the operator's key may have been replaced since .* approve it again/);
    assert.equal(sentBack([sent, approved], { unit: UNIT }), null);
    // The same beside the sentence, for who shows it in words of their own (#398).
    const lapsed = (events, unit, key = null) => sentBack(events, { unit, key }).lapsed;
    assert.deepEqual(lapsed([sent, approved], "chan/series/renamed"), { why: "renamed", as: UNIT });
    assert.deepEqual(lapsed([sent, line("approved", "11", { key: "another" })], UNIT, KEY), { why: "unverified" });
    assert.equal("lapsed" in sentBack([sent], { unit: UNIT }), false);
  });
});

describe("the journal it is read from", () => {
  const [channel, series, episode] = UNIT.split("/");
  const ask = (dir) => requireNotSentBack(dir, { channel, series, episode });

  it("is a unit's, or none; one that is no regular file is not waited on, and nothing is built past it", { skip: process.platform === "win32" }, async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "spec-hold-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    ask(dir);
    const file = path.join(dir, "journal", "events.jsonl");
    mkdirSync(path.dirname(file));
    writeFileSync(file, `${JSON.stringify(sent)}\n`);
    assert.throws(() => ask(dir), { code: "spec-sent-back" });
    rmSync(file);
    execFileSync("mkfifo", [file]);
    // Whoever waits on the pipe is let go with an approval after the rejection: it would build.
    const feed = spawn(process.execPath, [fileURLToPath(new URL("../scripts/lib/fed-pipe.mjs", import.meta.url)), file, Buffer.from(`${JSON.stringify(approved)}\n`).toString("base64")], { stdio: "ignore" });
    t.after(() => feed.kill());
    await new Promise((resolve) => feed.once("spawn", resolve));
    assert.throws(() => ask(dir), { code: "NOT_A_REGULAR_FILE" });
  });
});
