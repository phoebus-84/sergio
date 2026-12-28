// Every reader of a person's decision asks whose it is of one judge (people.mjs,
// ADR-0127). What each does with the answer in a shared channel: what lets
// something go on needs proof, and what holds back counts until it is cleared.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { leaseDecision } from "../src/by-key.mjs";
import { deriveExecutionState } from "../src/execution-state.mjs";
import { buildGateReview, deriveGateState } from "../src/gate-review.mjs";
import { decisionBody, peopleOf } from "../src/people.mjs";
import { personKeyOf, signAs } from "../src/person-key.mjs";
import { signReceipt } from "../src/receipt.mjs";
import { buildSheetReview, verifySheetReview } from "../src/sheet-reviews.mjs";
import { decisionTime, requireNotSentBack, sentBack } from "../src/spec-hold.mjs";
import { buildTakeSelection, deriveTakes } from "../src/takes.mjs";
import { accept, decidedBy, listBy, newKey, putList } from "./lib/shared-channel.mjs";

const UNIT = "boats/reef/one";
const PLAN = "a".repeat(64);
const day = (n) => `2026-02-${String(n).padStart(2, "0")}T00:00:00.000Z`;

/** A channel that Ada, Bea and this copy's Cleo decide in, and Dan and Eve do not: Dan's key was taken, and Eve is in no list. */
function shared(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "readers-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "boats/series/reef/episodes/one");
  mkdirSync(path.join(dir, "journal"), { recursive: true });
  writeFileSync(path.join(dir, "a.md"), "a");
  const [ada, bea, cleo, dan, eve] = Array.from({ length: 5 }, () => newKey());
  const list = listBy(ada, [{ key: ada, name: "Ada" }, { key: bea, name: "Bea" }, { key: cleo, name: "Cleo" }, { key: dan, name: "Dan", standing: "revoked" }]);
  putList(root, "boats", list);
  accept(root, null, [["boats", list]]);
  const by = (key) => (record) => decidedBy(record, key, list);
  return { root, dir, people: peopleOf(root, "boats"), ada: by(ada), bea: by(bea), dan: by(dan), eve: by(eve), nobody: (record) => record, theirs: (record) => signReceipt(record, eve), keys: { ada, bea }, list };
}

const outputs = [{ path: "a.md", sha256: createHash("sha256").update("a").digest("hex") }];
const TYPE = { approved: "approval-granted", rejected: "approval-rejected", requested: "approval-requested" };
/** A line of a decision on the stage: `[who, decision, day]`, or a request of the agent's. */
const review = (stageId, [sign, decision, n, more]) => {
  const record = buildGateReview({ stageId, decision, origin: sign ? "human" : "agent", actor: "runtime", at: day(n), episode: UNIT, note: decision === "rejected" ? "No." : undefined, binding: { planHash: PLAN, inputs: [], outputs }, ...more });
  return { type: TYPE[decision], actor: "runtime", at: day(n), data: sign ? sign(record) : record };
};

describe("a stage's review in a shared channel", () => {
  const state = (at, ...lines) => deriveGateState(lines.map((line) => review("script", line)), "script", at.dir, { people: at.people, planHash: PLAN, episode: UNIT });

  it("an approval of whoever decides there counts, and says whose it is", async (t) => {
    const at = shared(t);
    const { state: is, who } = await state(at, [at.ada, "approved", 1]);
    assert.deepEqual([is, who.standing, who.name], ["approved", "trusted", "Ada"]);
  });

  it("any other is shown and does nothing, and what was there before it stands", async (t) => {
    const at = shared(t);
    for (const [who, standing] of [[at.dan, "revoked"], [at.eve, "unknown"], [at.nobody, "unproven"], [at.theirs, "unproven"]]) {
      const alone = await state(at, [who, "approved", 1]);
      assert.deepEqual([alone.state, alone.code, alone.who.standing], ["invalidated", "bad-signature", standing]);
      assert.match(alone.reason, /so it does not count here/);
      assert.equal((await state(at, [at.ada, "approved", 1], [who, "approved", 2])).state, "approved");
      assert.equal((await state(at, [at.ada, "rejected", 1], [who, "approved", 2])).state, "rejected");
      assert.equal((await state(at, [null, "requested", 1], [who, "approved", 2])).state, "requested");
    }
    // Nor one that was signed for another unit.
    const elsewhere = { episode: "boats/reef/two" };
    assert.equal((await state(at, [at.ada, "rejected", 1], [at.bea, "approved", 2, elsewhere])).state, "rejected");
    // Alone it is said to be of that one, and not that its signature is wrong.
    const alone = await state(at, [at.ada, "approved", 1, elsewhere]);
    assert.deepEqual([alone.state, alone.code, alone.who.permits], ["invalidated", "other-episode", true]);
    assert.match(alone.reason, /made for episode "boats\/reef\/two", not "boats\/reef\/one"/);
  });

  it("a reader with no key says so by its code, in a channel that is not shared", async (t) => {
    const { dir, ada } = shared(t);
    const found = await deriveGateState([review("script", [ada, "approved", 1])], "script", dir, { key: null, planHash: PLAN, episode: UNIT });
    assert.deepEqual([found.state, found.code], ["unverifiable", "no-operator-key"]);
  });

  it("a rejection holds whoever's it is, until somebody who decides there approves", async (t) => {
    const at = shared(t);
    for (const who of [at.dan, at.eve, at.nobody, at.theirs]) {
      const held = await state(at, [at.ada, "approved", 1], [who, "rejected", 2]);
      assert.deepEqual([held.state, held.who.permits], ["rejected", false]);
      assert.match(held.reason, /holds until a person of this channel approves it/);
      assert.equal((await state(at, [who, "rejected", 2], [at.eve, "approved", 3])).state, "rejected");
      assert.equal((await state(at, [who, "rejected", 2], [at.bea, "approved", 3])).state, "approved");
      // A later date does not make it more than it is.
      assert.equal((await state(at, [who, "rejected", 9], [at.bea, "approved", 3])).state, "approved");
    }
    // Nor one whose line was given an approval's type: it is no approval, and what was there does not go on past it.
    const retyped = { ...review("script", [at.eve, "rejected", 2]), type: "approval-granted" };
    assert.equal((await deriveGateState([review("script", [at.ada, "approved", 1]), retyped], "script", at.dir, { people: at.people, planHash: PLAN, episode: UNIT })).state, "invalidated");
    const theirs = await state(at, [at.ada, "approved", 1], [at.bea, "rejected", 2]);
    assert.deepEqual([theirs.state, theirs.who.name, theirs.reason], ["rejected", "Bea", undefined]);
  });

  it("the agent's request is as it was", async (t) => {
    const at = shared(t);
    assert.equal((await state(at, [at.ada, "approved", 1], [null, "requested", 2])).state, "requested");
  });
});

it("a chosen take in a shared channel holds when it is of whoever decides there, and changes nothing when it is not", (t) => {
  const at = shared(t);
  const done = (n) => ({ type: "stage-completed", actor: "runtime", at: day(n), data: { stageId: "script", leaseId: `l${n}`, attemptNumber: n, outputs: ["a.md"], digests: outputs } });
  const chosen = (sign, attemptNumber, more = {}) => ({ type: "take-selected", actor: "runtime", at: day(9), data: sign(buildTakeSelection({ stageId: "script", origin: "human", actor: "runtime", attemptNumber, leaseId: `l${attemptNumber}`, outputs, episode: UNIT, at: day(9), ...more })) });
  const take = (...lines) => {
    const { selected, refused } = deriveTakes([done(1), done(2), ...lines], ["script"], { people: at.people, episode: UNIT }).get("script");
    return [selected.attemptNumber, selected.locked, selected.who?.name, refused.length];
  };
  assert.deepEqual(take(chosen(at.ada, 1)), [1, true, "Ada", 0]);
  // One with no receipt is nobody's; those with one that this reader cannot check are told apart below.
  assert.deepEqual(take(chosen(at.nobody, 1)), [2, false, undefined, 1]);
  assert.deepEqual(take(chosen(at.ada, 1), chosen(at.nobody, 2)), [1, true, "Ada", 1]);
  assert.deepEqual(take(chosen(at.ada, 1, { episode: "boats/reef/two" })), [2, false, undefined, 1]);
  assert.deepEqual(take(chosen(at.ada, 1), chosen(at.bea, 2)), [2, true, "Bea", 0]);
});

describe("a take chosen by a receipt alone, to a reader that holds no key", () => {
  /** A copy whose person chose by receipts, and somebody else's receipts beside them. */
  const copy = (t) => {
    const at = shared(t);
    const keys = mkdtempSync(path.join(tmpdir(), "readers-keys-"));
    t.after(() => rmSync(keys, { recursive: true, force: true }));
    const [me, she] = [newKey(keys), newKey()];
    accept(at.root, me, [["boats", at.list]]);
    const done = (n, more = {}) => ({ type: "stage-completed", actor: "runtime", at: day(1), data: { stageId: "script", leaseId: `l${n}`, attemptNumber: n, outputs: ["a.md"], digests: outputs, ...more } });
    const chosen = (sign, n, more = {}) => ({ type: "take-selected", actor: "runtime", at: day(1), data: sign(buildTakeSelection({ stageId: "script", origin: "human", actor: "runtime", attemptNumber: n, leaseId: `l${n}`, outputs, episode: UNIT, at: day(1), ...more })) });
    const read = (key, lines) => deriveTakes(lines, ["script"], { people: peopleOf(at.root, "boats", { key, warn: () => {} }), episode: UNIT }).get("script");
    /** This person's receipt, with a signature that shows nothing to anybody. */
    const junk = (record) => ({ ...signReceipt(record, me), by: personKeyOf(at.keys.ada), sig: "A".repeat(86) });
    const other = (record) => decidedBy(record, me, { ...at.list, id: "z".repeat(26) });
    return { ...at, me, junk, other, done, chosen, mine: (record) => signReceipt(record, me), hers: (record) => signReceipt(record, she), read };
  };

  it("holds the take that stands, and one that would change which it is has no take named, whatever the order", (t) => {
    const at = copy(t);
    const [one, two] = [at.done(1), at.done(2)];
    const named = (key, ...lines) => { const { selected, undecided } = at.read(key, lines); return [selected?.attemptNumber ?? null, selected?.locked ?? false, undecided]; };
    assert.deepEqual(named(null, one, at.chosen(at.mine, 1), at.done(2, { selected: false })), [1, true, undefined]);
    for (const [lines, held] of [
      [[one, at.chosen(at.mine, 1), at.done(2, { selected: false }), at.chosen(at.hers, 2)], 1],
      [[one, two, at.chosen(at.hers, 1), at.chosen(at.mine, 2)], 2],
      [[one, two, at.chosen(at.mine, 1), at.chosen(at.mine, 2), at.chosen(at.hers, 1)], 2],
    ]) {
      assert.deepEqual(named(at.me, ...lines).slice(0, 2), [held, true]);
      const { selected, undecided, refused } = at.read(null, lines);
      assert.deepEqual([selected, undecided.toSorted()], [null, [1, 2]]);
      assert.match(refused.at(-1).reason, /cannot tell whose/);
      // Whoever decides there says which, by a decision that anybody can check.
      assert.deepEqual(named(null, ...lines, at.chosen(at.ada, 1)), [1, true, undefined]);
    }
    // One of another unit, or that chooses nothing, is no person's of this one to anybody.
    for (const wrong of [at.chosen(at.mine, 1, { episode: "boats/reef/two" }), { ...at.chosen(at.mine, 1), data: { ...at.chosen(at.mine, 1).data, decision: "x" } }]) assert.deepEqual(named(null, one, two, wrong), [2, false, undefined]);
  });

  it("of an attempt under another lease is not of the one that stands", (t) => {
    const at = copy(t);
    const { selected, undecided } = at.read(null, [at.done(1), at.chosen(at.mine, 1, { leaseId: "another" })]);
    assert.deepEqual([selected, undecided], [null, [1]]);
  });

  // Each way in which a signature beside this person's own receipt shows nothing to who holds no key.
  const mine = (at) => (record) => decidedBy(record, at.me, at.list);
  for (const [what, sign, first] of [
    ["it is no signature", (at) => at.junk],
    ["it is for another list", (at) => at.other],
    ["its maker is not in the list", mine],
    ["the list is for a later program", mine, (at) => putList(at.root, "boats", listBy(at.keys.ada, [{ key: at.keys.ada, name: "Ada" }], { revision: 2, readableFrom: "999.0.0" }))],
    ["the list is gone", mine, (at) => rmSync(path.join(at.root, "boats/.people"), { recursive: true })],
  ]) {
    it(`is one also beside a signature that shows nothing here: ${what}`, (t) => {
      const at = copy(t);
      first?.(at);
      const by = sign(at);
      for (const lines of [[at.done(1), at.done(2), at.chosen(by, 1)], [at.done(1), at.chosen(by, 1), at.done(2)], [at.done(1), at.done(2), at.chosen(at.mine, 1), at.chosen(by, 2)]]) {
        const [without, held] = [at.read(null, lines).selected, at.read(at.me, lines).selected];
        assert.ok(held.locked);
        assert.equal(without?.attemptNumber ?? held.attemptNumber, held.attemptNumber);
      }
    });
  }

  it("is never another than the one the reader with the key names, in any history", (t) => {
    const at = copy(t);
    let seed = 7;
    const next = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    let named = 0;
    for (let i = 0; i < 3000; i += 1) {
      const lines = [at.done(1)];
      let n = 1;
      for (let j = next(7); j >= 0; j -= 1) {
        const which = 1 + next(n);
        lines.push([() => at.done(n += 1), () => at.done(n += 1, { selected: false }), () => at.chosen(at.mine, which), () => at.chosen(at.hers, which), () => at.chosen(at.ada, which), () => at.chosen(at.eve, which),
          () => at.chosen((record) => ({ ...record, origin: "agent" }), which), () => at.chosen(at.junk, which), () => at.chosen(at.other, which)][next(9)]());
      }
      const [without, held] = [at.read(null, lines).selected, at.read(at.me, lines).selected];
      if (without === null) continue;
      named += 1;
      assert.equal(without.attemptNumber, held.attemptNumber, JSON.stringify(lines.map(({ type, data }) => [type, data.attemptNumber ?? data.binding.attemptNumber, data.selected])));
      if (held.locked) assert.ok(without.locked);
    }
    assert.ok(named > 500, String(named));
  });
});

describe("a spec sent back in a shared channel", () => {
  const lines = (list) => list.map((line) => review("spec", line));
  const holds = (at, ...list) => sentBack(lines(list), { unit: UNIT, people: at.people });

  it("holds whoever sent it back, and is freed by an approval of whoever decides there", (t) => {
    const at = shared(t);
    for (const who of [at.ada, at.dan, at.eve, at.nobody, at.theirs]) {
      const held = holds(at, [who, "rejected", 1]);
      assert.equal(held.rejection.note, "No.");
      assert.equal(/it holds all the same until a person of this channel/.test(held.message), who !== at.ada);
      for (const other of [at.dan, at.eve, at.nobody, at.theirs]) {
        const still = holds(at, [who, "rejected", 1], [other, "approved", 2]);
        assert.ok(still);
        if (other !== at.nobody) assert.match(still.message, /There is an approval since that is .+, so it does not count here/);
      }
      assert.equal(holds(at, [who, "rejected", 1], [at.bea, "approved", 2]), null);
    }
  });

  it("holds what builds, which has no key and goes by the list", (t) => {
    const at = shared(t);
    const write = (...list) => writeFileSync(path.join(at.dir, "journal/events.jsonl"), lines(list).map((line, i) => `${JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "JournalEvent", id: `evt_${i}`, ...line })}\n`).join(""));
    const ref = { channel: "boats", series: "reef", episode: "one" };
    write([at.ada, "rejected", 1], [at.eve, "approved", 2]);
    assert.throws(() => requireNotSentBack(at.dir, ref), { code: "spec-sent-back" });
    write([at.ada, "rejected", 1], [at.bea, "approved", 2]);
    requireNotSentBack(at.dir, ref);
  });

  it("is answered by a decision dated after it, signed or not", (t) => {
    const at = shared(t);
    const events = lines([[at.nobody, "rejected", 20]]);
    assert.equal(decisionTime(events, Date.parse(day(2)), at.people), "2026-02-20T00:00:00.001Z");
    assert.equal(decisionTime(events, Date.parse(day(2))), day(2)); // as it was, in any other channel
  });
});

it("a sheet's approval in a shared channel needs to be of whoever decides there; its rejection does not", (t) => {
  const at = shared(t);
  const about = { episode: UNIT, inputsHash: PLAN };
  const verdict = (sign, decision) => {
    const record = sign(buildSheetReview({ ...about, sheet: { path: "sheet.png", hash: "b".repeat(64) }, report: { path: "sheet.json", hash: "c".repeat(64) }, decision, note: "Read.", at: day(1) }));
    const { state, verified, who } = verifySheetReview({ review: record, key: null, people: at.people, ...about, sheetHash: "b".repeat(64), reportHash: "c".repeat(64) });
    return [state, verified, who?.name];
  };
  assert.deepEqual(verdict(at.ada, "approved"), ["approved", true, "Ada"]);
  assert.deepEqual(verdict(at.ada, "rejected"), ["rejected", true, "Ada"]);
  for (const who of [at.dan, at.eve, at.nobody, at.theirs]) {
    assert.deepEqual(verdict(who, "approved").slice(0, 2), ["invalid", false]);
    assert.deepEqual(verdict(who, "rejected").slice(0, 2), ["rejected", false]);
  }
});

it("a stage is taken for the agent in a shared channel by a claim that is proven to be a person's", (t) => {
  const at = shared(t);
  const lease = { stageId: "script", leaseId: "l1", attemptNumber: 1, ttlMs: 60_000, expiresAt: "2099-01-01T00:00:00.000Z", holder: "gateway/pid-1" };
  const signed = (key, episode = UNIT, of = lease) => ({ by: personKeyOf(key), sig: signAs(key, "decision", decisionBody(leaseDecision(of, episode), { list: at.list.id, by: personKeyOf(key) })) });
  const taken = (more, people = at.people) => deriveExecutionState([{ type: "stage-leased", actor: "runtime", at: day(1), data: { ...lease, attended: true, forAgent: true, ...more } }], ["script"], new Date(day(1)), { people, episode: UNIT }).get("script").attempts[0].forAgent === true;
  assert.equal(taken(signed(at.keys.ada)), true);
  assert.equal(taken({}), false);
  assert.equal(taken(signed(at.keys.ada, "boats/reef/two")), false);
  assert.equal(taken(signed(at.keys.ada, UNIT, { ...lease, leaseId: "l2" })), false);
  assert.equal(taken(signed(newKey())), false);
  // In a channel that is not shared, as it was.
  mkdirSync(path.join(at.root, "ships"));
  assert.equal(taken({}, peopleOf(at.root, "ships")), true);
});

describe("the readers", () => {
  const STUDIO = fileURLToPath(new URL("../../", import.meta.url));
  const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return ["node_modules", "dist", "test", "tests", "fixtures", "scripts", "bindings"].includes(entry.name) ? [] : sources(file);
    return /\.(ts|mjs)$/.test(entry.name) && !/\.d\.m?ts$/.test(entry.name) ? [file] : [];
  });
  const all = readdirSync(STUDIO, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== "web").flatMap((entry) => sources(path.join(STUDIO, entry.name)))
    .map((file) => [path.relative(STUDIO, file).split(path.sep).join("/"), readFileSync(file, "utf-8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")]);
  /** The files that call one of `names`, with what each call is given. */
  const calls = (names) => all.flatMap(([file, text]) => [...text.matchAll(new RegExp(`(?<!function )\\b(${names.join("|")})\\(`, "g"))].map((found) => {
    let [end, depth] = [found.index + found[0].length, 1];
    for (; depth > 0; end += 1) depth += { "(": 1, ")": -1 }[text[end]] ?? 0;
    return [file, text.slice(found.index, end)];
  }));

  it("check no signature of a decision themselves", () => {
    const checking = [...new Set(calls(["verifyReceipt", "verifyAs"]).map(([file]) => file))].sort();
    assert.deepEqual(checking, ["contracts/src/by-key.mjs", "contracts/src/people.mjs"]);
  });

  it("are told whose decisions count by whoever asks them, everywhere in the engine", () => {
    const READERS = ["deriveGateState", "governingReview", "deriveTakes", "deriveExecutionState", "personsRejection", "sentBack", "decisionTime", "verifySheetReview", "verifySeriesReference", "currentRetryGrant", "specUnderReview", "reviewRecordsOf", "standingRejectionsOf"];
    const asked = calls(READERS);
    assert.ok(asked.length > 25, String(asked.length));
    const untold = asked.filter(([, call]) => !/\bpeople\b|this\.whose\(/.test(call));
    assert.deepEqual(untold, []);
  });
});
