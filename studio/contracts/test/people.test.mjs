// Whose a decision is, and whether it counts (people.mjs, ADR-0127).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { acceptedBeside, decisionBody, peopleOf, validatePeople } from "../src/people.mjs";
import { personKeyOf, signAs } from "../src/person-key.mjs";
import { signReceipt } from "../src/receipt.mjs";
import { accept, decidedBy, listBy, newKey, putLeft, putList, putVouched, signed } from "./lib/shared-channel.mjs";

const RECORD = { stageId: "script", decision: "approved", origin: "human", actor: "runtime", at: "2026-02-01T00:00:00.000Z", episode: "boats/reef/one", binding: { planHash: "a".repeat(64), inputs: [], outputs: [] }, checks: [] };

function library(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "people-")));
  const keys = mkdtempSync(path.join(tmpdir(), "people-keys-"));
  t.after(() => [root, keys].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  mkdirSync(path.join(root, "boats"));
  const said = [];
  const judge = (key, folder = "boats") => peopleOf(root, folder, { key, warn: (sentence) => said.push(sentence) });
  return { root, keys, said, judge };
}
/** A channel that `ada` owns and shares with `bea`, `cleo`, who left, and `dan`, whose key was taken; `eve` is in no list. */
function shared(t, more) {
  const at = library(t);
  const [ada, bea, cleo, dan, eve] = Array.from({ length: 5 }, () => newKey(at.keys));
  const people = [{ key: ada, name: "Ada" }, { key: bea, name: "Bea" }, { key: cleo, name: "Cleo", standing: "left" }, { key: dan, name: "Dan", standing: "revoked" }];
  const list = listBy(ada, people, more);
  putList(at.root, "boats", list);
  accept(at.root, bea, [["boats", list]]);
  return { ...at, ada, bea, cleo, dan, eve, people, list };
}
const standing = (judge, record) => {
  const { standing: is, permits, name } = judge.standingOf(record);
  return [is, permits, name];
};

describe("a channel that no list was in", () => {
  it("is judged by the operator key, and not at all without it", (t) => {
    const at = library(t);
    const [ada, bea] = [newKey(at.keys), newKey()];
    for (const key of [ada, "a short key"]) {
      assert.deepEqual(standing(at.judge(key), signReceipt(RECORD, key)), ["yours", true, undefined]);
      assert.deepEqual(standing(at.judge(key), signReceipt(RECORD, bea)), ["unproven", false, undefined]);
      assert.deepEqual(standing(at.judge(key), RECORD), ["unproven", false, undefined]);
    }
    assert.deepEqual(standing(at.judge(null), signReceipt(RECORD, ada)), ["unchecked", null, undefined]);
    assert.equal(at.judge(ada).shared, false);
    assert.deepEqual(at.said, []);
    assert.equal(existsSync(path.join(at.root, ".people")), false);
  });

  it("takes what this copy's person vouched for with the key they have now, of that unit and as it was", (t) => {
    const at = library(t);
    const [old, now] = [newKey(at.keys), newKey(at.keys)];
    const record = signReceipt(RECORD, old);
    putVouched(at.root, "boats", now, null, [record]);
    assert.deepEqual(standing(at.judge(now), record), ["vouched", true, undefined]);
    for (const other of [{ ...record, note: "x" }, { ...record, episode: "boats/reef/two" }, signReceipt({ ...RECORD, stageId: "spec" }, old)]) assert.deepEqual(standing(at.judge(now), other), ["unproven", false, undefined]);
    // Somebody else's word is nobody's here, and one that was changed is no one's.
    assert.deepEqual(standing(at.judge(newKey()), record), ["unproven", false, undefined]);
    const file = path.join(at.root, "boats/.people/vouched", `${personKeyOf(now)}.json`);
    writeFileSync(file, readFileSync(file, "utf-8").replace("evt_1", "evt_2"));
    assert.deepEqual(standing(at.judge(now), record), ["unproven", false, undefined]);
    assert.match(at.said.at(-1), /vouched\/.+ is not taken: its signature is not of whoever/);
  });
});

describe("a shared channel", () => {
  it("takes the decisions of those its list trusts, by name, with the key or without", (t) => {
    const at = shared(t);
    for (const [key, own] of [[at.bea, "yours"], [null, "trusted"]]) {
      assert.deepEqual(standing(at.judge(key), decidedBy(RECORD, at.ada, at.list)), ["trusted", true, "Ada"]);
      assert.deepEqual(standing(at.judge(key), decidedBy(RECORD, at.bea, at.list)), [own, true, "Bea"]);
      assert.deepEqual(standing(at.judge(key), decidedBy(RECORD, at.cleo, at.list)), ["left", false, "Cleo"]);
      assert.deepEqual(standing(at.judge(key), decidedBy(RECORD, at.dan, at.list)), ["revoked", false, "Dan"]);
      assert.deepEqual(standing(at.judge(key), decidedBy(RECORD, at.eve, at.list)), ["unknown", false, undefined]);
      assert.equal(at.judge(key).standingOf(decidedBy(RECORD, at.eve, at.list)).by, personKeyOf(at.eve));
      assert.deepEqual(standing(at.judge(key), RECORD), ["unproven", false, undefined]);
    }
    // One made before there was a list: this copy's key tells it, and nothing does without.
    assert.deepEqual(standing(at.judge(at.bea), signReceipt(RECORD, at.bea)), ["yours", true, "Bea"]);
    assert.deepEqual(standing(at.judge(null), signReceipt(RECORD, at.bea)), ["unproven", false, undefined]);
    assert.deepEqual(standing(at.judge(at.bea), signReceipt(RECORD, at.ada)), ["unproven", false, undefined]);
    assert.deepEqual(at.said, []);
  });

  it("holds a signature to all that was decided, to whom and to this list", (t) => {
    const at = shared(t);
    const made = decidedBy({ ...RECORD, note: "Yes.", reviewOf: `1:${"b".repeat(64)}` }, at.ada, at.list);
    const other = listBy(at.ada, at.people, { id: "z".repeat(26) });
    const changed = {
      unit: { ...made, episode: "boats/reef/two" }, stage: { ...made, stageId: "spec" }, verdict: { ...made, decision: "rejected" }, origin: { ...made, origin: "policy" },
      when: { ...made, at: "2026-02-02T00:00:00.000Z" }, note: { ...made, note: "No." }, reviewOf: { ...made, reviewOf: null },
      content: { ...made, binding: { ...made.binding, outputs: [{ path: "a.md", sha256: "c".repeat(64) }] } }, by: { ...made, by: personKeyOf(at.bea) },
      list: { ...signReceipt(RECORD, at.ada), by: made.by, sig: signAs(at.ada, "decision", decisionBody(RECORD, { list: other.id, by: made.by })) },
      kind: { ...made, sig: signAs(at.ada, "vouched-decisions", decisionBody(made, { list: at.list.id, by: made.by })) },
      absent: { ...made, note: undefined },
    };
    assert.deepEqual(standing(at.judge(null), made), ["trusted", true, "Ada"]);
    for (const [what, record] of Object.entries(changed)) assert.deepEqual(standing(at.judge(null), record), ["unproven", false, undefined], what);
  });

  it("takes what a listed person vouched for, for this list, and nobody else's word", (t) => {
    const at = shared(t);
    for (const [who, list, is] of [[at.ada, at.list, ["vouched", true, "Ada"]], [at.ada, null, ["unproven", false, undefined]], [at.ada, { id: "z".repeat(26) }, ["unproven", false, undefined]],
      [at.cleo, at.list, ["unproven", false, undefined]], [at.dan, at.list, ["unproven", false, undefined]], [at.eve, at.list, ["unproven", false, undefined]]]) {
      const record = signReceipt(RECORD, who);
      putVouched(at.root, "boats", who, list, [record]);
      assert.deepEqual(standing(at.judge(at.bea), record), is);
      assert.deepEqual(standing(at.judge(null), record), is);
      rmSync(path.join(at.root, "boats/.people/vouched"), { recursive: true });
    }
  });

  it("of somebody who left takes what the owner kept, whatever date another says", (t) => {
    const at = shared(t);
    const [kept, before, late] = [RECORD, { ...RECORD, at: "2020-01-01T00:00:00.000Z" }, { ...RECORD, stageId: "spec" }].map((record) => decidedBy(record, at.cleo, at.list));
    const old = signReceipt({ ...RECORD, stageId: "render" }, at.cleo);
    putVouched(at.root, "boats", at.cleo, at.list, [before, old]);
    const judged = () => [kept, before, late, old].map((record) => standing(at.judge(null), record));
    putLeft(at.root, "boats", at.ada, at.cleo, at.list, [kept, old]);
    assert.deepEqual(judged(), [["left", true, "Cleo"], ["left", false, "Cleo"], ["left", false, "Cleo"], ["left", true, "Cleo"]]);
    // Kept by anybody but the owner, or under another list, it is not kept.
    for (const [who, list] of [[at.cleo, at.list], [at.bea, at.list], [at.ada, { id: "z".repeat(26) }]]) {
      putLeft(at.root, "boats", who, at.cleo, list, [kept, old]);
      assert.deepEqual(judged().map(([, permits]) => permits), [false, false, false, false]);
    }
  });

  it("whose person's key was taken takes nothing by it, on their own copy either", (t) => {
    const at = shared(t);
    accept(at.root, at.dan, [["boats", at.list]]);
    assert.deepEqual(standing(at.judge(at.dan), signReceipt(RECORD, at.dan)), ["revoked", false, "Dan"]);
  });
});

describe("the list", () => {
  /** Whom it trusts then: Ada by her signature, and whether this copy's person still is. */
  const trusts = (at, key = at.bea, folder = "boats") => {
    const judge = at.judge(key, folder);
    assert.equal(judge.shared, true);
    if (key) assert.equal(judge.standingOf(signReceipt(RECORD, key)).permits, true);
    return judge.standingOf(decidedBy(RECORD, at.ada, at.list)).permits;
  };

  it("that nobody on this copy accepted makes the channel shared, and trusts nobody but them", (t) => {
    const at = shared(t);
    for (const beside of ["none", "another"]) {
      if (beside === "none") rmSync(acceptedBeside(at.bea));
      else accept(at.root, at.bea, [["reefs", listBy(at.ada, at.people, { id: "z".repeat(26) })]]);
      assert.equal(trusts(at), false);
      assert.match(at.judge(at.bea).said, /^the people list of boats is not taken: this copy's person has not accepted it\. Until/);
    }
    // The library's copy is no acceptance to who holds the key, and is all there is for who does not.
    accept(at.root, null, [["boats", at.list]]);
    rmSync(acceptedBeside(at.bea));
    assert.equal(trusts(at), false);
    assert.equal(trusts(at, null), true);
    rmSync(path.join(at.root, ".people"), { recursive: true });
    assert.equal(trusts(at, null), false);
  });

  it("is taken when it is newer, and is then the one that an older is told by", (t) => {
    const at = shared(t);
    const newer = listBy(at.ada, at.people.filter(({ key }) => key !== at.dan), { revision: 7 });
    putList(at.root, "boats", newer);
    assert.equal(at.judge(null).list.revision, 7); // who holds no key keeps nothing
    assert.equal(JSON.parse(readFileSync(acceptedBeside(at.bea), "utf-8")).accepted[0].list.revision, 1);
    assert.equal(trusts(at), true);
    for (const file of [acceptedBeside(at.bea), path.join(at.root, ".people/accepted.json")]) assert.deepEqual(JSON.parse(readFileSync(file, "utf-8")).accepted, [{ folders: ["boats"], list: newer }]);
    putList(at.root, "boats", at.list);
    const judge = at.judge(at.bea);
    assert.match(judge.said, /it is older \(revision 1\) than one seen already \(7\)\. The one accepted before stands/);
    assert.equal(judge.list.revision, 7);
  });

  it("another in its place is refused, and the one accepted before stands", (t) => {
    const at = shared(t);
    const by = (owner, more, people = at.people) => listBy(owner, people, more);
    const REFUSED = [
      [by(at.ada, { id: "z".repeat(26) }), /has not accepted it/],
      [by(at.eve, { revision: 9 }, [{ key: at.eve, name: "Eve" }]), /another person signed it/],
      [by(at.ada, {}, at.people.slice(0, 3)), /another than the one seen already under its revision/],
      [{ ...at.list, revision: 2 }, /its signature is not of whoever/],
      [{ ...at.list, more: 1 }, /additional properties/],
      [signed({ ...at.list, people: at.list.people.map((one) => ({ ...one, name: " ADA " })) }, at.ada), /alike/],
      [signed({ ...at.list, people: [...at.list.people, { ...at.list.people[1], name: "Bia" }] }, at.ada), /twice/],
      [signed({ ...at.list, people: at.list.people.slice(1) }, at.ada), /the owner is not one of/],
      [signed({ ...at.list, people: at.list.people.map((one, i) => (i ? one : { ...one, name: "Ada\u202e" })) }, at.ada), /cannot be shown/],
      ["not JSON", /not JSON/],
    ];
    for (const [list, why] of REFUSED) {
      putList(at.root, "boats", list);
      assert.equal(trusts(at), true, String(why));
      const judge = at.judge(at.bea);
      assert.match(judge.said, why);
      assert.match(judge.said, /The one accepted before stands$/);
      assert.deepEqual(judge.list, at.list);
      assert.equal(trusts(at, null), true);
    }
    // One for a later program is not known to say what this one reads in it.
    putList(at.root, "boats", by(at.ada, { revision: 2, readableFrom: "999.0.0" }));
    assert.equal(trusts(at), false);
    assert.match(at.judge(at.bea).said, /asks for contracts 999\.0\.0 or later.+update it/);
  });

  it("that is gone leaves the channel shared: only this copy's person counts until it is back", (t) => {
    const at = shared(t);
    rmSync(path.join(at.root, "boats/.people"), { recursive: true });
    assert.equal(trusts(at), false);
    assert.match(at.judge(at.bea).said, /the people list of boats is gone/);
    assert.equal(trusts(at, null), false);
    // Also where only the library's own copy still says so.
    rmSync(acceptedBeside(at.bea));
    assert.equal(at.judge(at.bea).shared, true);
  });

  it("goes with its channel, whatever that is called, and to a copy of it", (t) => {
    const at = shared(t);
    renameSync(path.join(at.root, "boats"), path.join(at.root, "ships"));
    assert.equal(trusts(at, at.bea, "ships"), true);
    assert.deepEqual(JSON.parse(readFileSync(acceptedBeside(at.bea), "utf-8")).accepted[0].folders, ["ships"]);
    // The name it had is free again.
    mkdirSync(path.join(at.root, "boats"));
    assert.equal(at.judge(at.bea).shared, false);
    putList(at.root, "boats", at.list);
    assert.equal(trusts(at), true);
    assert.deepEqual(JSON.parse(readFileSync(acceptedBeside(at.bea), "utf-8")).accepted[0].folders, ["ships", "boats"]);
    assert.deepEqual(at.said, []);
  });

  it("in the library is written again from the one beside the key, which is said", (t) => {
    const at = shared(t);
    const file = path.join(at.root, ".people/accepted.json");
    const right = readFileSync(file, "utf-8");
    for (const wrong of [JSON.stringify({ ...JSON.parse(right), accepted: [] }), "{", null]) {
      if (wrong === null) rmSync(file);
      else writeFileSync(file, wrong);
      const said = [];
      // Each time a program of its own: one says it once.
      const program = `const { peopleOf } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/people.mjs")).href)}); const { readOperatorKey } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/operator-key.mjs")).href)});
        const key = readOperatorKey(${JSON.stringify(acceptedBeside(at.bea).replace(/\.people\.json$/, ""))}); const said = []; for (const _ of [1, 2]) peopleOf(${JSON.stringify(at.root)}, "boats", { key, warn: (one) => said.push(one) }); console.log(JSON.stringify(said));`;
      said.push(...JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf-8" })));
      assert.deepEqual(said, ["the lists of people accepted in this library were not those kept beside the operator key: they were written again from there"]);
      assert.equal(readFileSync(file, "utf-8"), right);
    }
  });
});

describe("the files", { skip: process.platform === "win32" }, () => {
  it("are read as plain ones of a size they may have: not a link, a pipe, a folder or one with no end", (t) => {
    const at = shared(t);
    const file = path.join(at.root, "boats/.people/list.json");
    const right = path.join(at.root, "elsewhere.json");
    renameSync(file, right);
    const WAYS = [() => symlinkSync(right, file), () => execFileSync("mkfifo", [file]), () => mkdirSync(file), () => { writeFileSync(file, ""); truncateSync(file, 2 ** 40); }];
    for (const [i, make] of WAYS.entries()) {
      make();
      const judge = at.judge(at.bea);
      assert.match(judge.said, i === 3 ? /longer than 1048576 bytes/ : /no plain file/);
      assert.deepEqual(judge.list, at.list);
      rmSync(file, { recursive: true });
    }
    rmSync(path.join(at.root, "boats/.people"), { recursive: true });
    mkdirSync(path.join(at.root, "aside"));
    renameSync(right, path.join(at.root, "aside/list.json"));
    symlinkSync(path.join(at.root, "aside"), path.join(at.root, "boats/.people"));
    assert.match(at.judge(at.bea).said, /a link, or no folder, and is not followed/);
  });
});

it("a runtime that cannot check a signature trusts nobody by one, and says why", (t) => {
  const at = shared(t);
  const program = `import crypto from "node:crypto"; crypto.verify = () => true;
    const { peopleOf } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/people.mjs")).href)});
    const judge = (key) => peopleOf(${JSON.stringify(at.root)}, "boats", { key, warn: () => {} });
    console.log(JSON.stringify([judge(${JSON.stringify(at.bea)}).standingOf(${JSON.stringify(signReceipt(RECORD, at.bea))}), judge(null).standingOf(${JSON.stringify(decidedBy(RECORD, at.ada, at.list))}), judge(null).said, judge(null).shared]));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf-8" });
  assert.equal(run.status, 0, run.stderr);
  const [mine, theirs, said, isShared] = JSON.parse(run.stdout);
  assert.deepEqual([mine, theirs, isShared], [{ standing: "yours", permits: true }, { standing: "unproven", permits: false }, true]);
  assert.match(said, /Node\.js .+ cannot be used for persons' keys/);
});

it("a document is held to its definition", (t) => {
  const at = shared(t);
  assert.deepEqual(validatePeople("PeopleList", at.list), []);
  assert.throws(() => validatePeople("People", at.list), /not a definition/);
  assert.notDeepEqual(validatePeople("AcceptedLists", { apiVersion: "studio.video/v1alpha1", kind: "AcceptedLists", accepted: [{ folders: ["../x"], list: at.list }] }), []);
});
