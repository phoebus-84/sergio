// Whose a decision is, and whether it counts (people.mjs, ADR-0127).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { placeOfKey } from "../src/operator-key.mjs";
import { acceptedBeside, decisionBody, keepAccepted, peopleOf, validatePeople, vouching } from "../src/people.mjs";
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

/** What the library says of the lists accepted: what is kept beside the key, written again. */
const foldersOf = (at) => JSON.parse(readFileSync(path.join(at.root, ".people/accepted.json"), "utf-8")).accepted;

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
      if (beside === "none") rmSync(acceptedBeside(at.bea), { recursive: true });
      else accept(at.root, at.bea, [["reefs", listBy(at.ada, at.people, { id: "z".repeat(26) })]]);
      assert.equal(trusts(at), false);
      assert.match(at.judge(at.bea).said, /^the people list of boats is not taken: this copy's person has not accepted it\. Until/);
    }
    // The library's copy is no acceptance to who holds the key, and is all there is for who does not.
    accept(at.root, null, [["boats", at.list]]);
    rmSync(acceptedBeside(at.bea), { recursive: true });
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
    const kept = () => readdirSync(acceptedBeside(at.bea)).filter((name) => name.startsWith("list-"));
    assert.deepEqual(kept(), ["list-abcdefghijklmnopqrstuvwxyz-0000000000000001.json"]);
    assert.equal(trusts(at), true);
    assert.deepEqual(kept(), ["list-abcdefghijklmnopqrstuvwxyz-0000000000000007.json"]);
    assert.deepEqual(foldersOf(at), [{ folders: ["boats"], list: newer }]);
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
    rmSync(acceptedBeside(at.bea), { recursive: true });
    assert.equal(at.judge(at.bea).shared, true);
  });

  it("goes with its channel, whatever that is called, and to a copy of it", (t) => {
    const at = shared(t);
    renameSync(path.join(at.root, "boats"), path.join(at.root, "ships"));
    assert.equal(trusts(at, at.bea, "ships"), true);
    assert.deepEqual(foldersOf(at)[0].folders, ["ships"]);
    // The name it had is free again.
    mkdirSync(path.join(at.root, "boats"));
    assert.equal(at.judge(at.bea).shared, false);
    putList(at.root, "boats", at.list);
    assert.equal(trusts(at), true);
    assert.deepEqual(foldersOf(at)[0].folders, ["boats", "ships"]);
    assert.deepEqual(at.said, []);
  });

  it("accepted in one library says nothing in another, and writes nothing there", (t) => {
    const at = shared(t);
    const other = realpathSync(mkdtempSync(path.join(tmpdir(), "people-other-")));
    t.after(() => rmSync(other, { recursive: true, force: true }));
    mkdirSync(path.join(other, "boats"));
    const judge = peopleOf(other, "boats", { key: at.bea, warn: (one) => at.said.push(one) });
    assert.equal(judge.shared, false);
    assert.equal(existsSync(path.join(other, ".people")), false);
    // The library moved whole takes its channel with it, list and all.
    renameSync(at.root, path.join(other, "moved"));
    const moved = peopleOf(path.join(other, "moved"), "boats", { key: at.bea, warn: (one) => at.said.push(one) });
    assert.equal(moved.standingOf(decidedBy(RECORD, at.ada, at.list)).permits, true);
    assert.deepEqual(at.said, []);
    rmSync(path.join(other, "moved/boats/.people"), { recursive: true });
    assert.equal(peopleOf(path.join(other, "moved"), "boats", { key: at.bea, warn: () => {} }).shared, true);
  });

  it("newer is never lost to an older one that another process saw", (t) => {
    const at = shared(t);
    const [two, three] = [2, 3].map((revision) => listBy(at.ada, at.people.map((one) => (one.key === at.cleo || revision < 3 ? one : { ...one, standing: one.key === at.dan ? "revoked" : "trusted" })), { revision }));
    putList(at.root, "boats", three);
    assert.equal(at.judge(at.bea).list.revision, 3);
    // As a process that read revision 2 before, and keeps it after.
    keepAccepted(at.root, at.bea, "boats", two);
    putList(at.root, "boats", two);
    const judge = at.judge(at.bea);
    assert.equal(judge.list.revision, 3);
    assert.match(judge.said, /older \(revision 2\) than one seen already \(3\)/);
  });

  it("in the library trusts nobody where what is beside the key cannot be used, or the key is of no file", (t) => {
    const at = shared(t);
    const beside = acceptedBeside(at.bea);
    const away = path.join(at.keys, "away");
    renameSync(beside, away);
    symlinkSync(away, beside, "dir");
    assert.equal(trusts(at), false);
    assert.match(at.said.join("\n"), /kept beside the operator key, cannot be used, and nobody is trusted by them: it is a link/);
    assert.equal(at.judge(newKey()).standingOf(decidedBy(RECORD, at.ada, at.list)).permits, false);
  });

  it("under another's name beside the key is not believed", (t) => {
    const at = shared(t);
    const beside = acceptedBeside(at.bea);
    const [name] = readdirSync(beside).filter((each) => each.startsWith("list-"));
    const other = listBy(at.eve, [{ key: at.eve, name: "Eve" }], { id: "e".repeat(26) });
    for (const [as, list] of [[name.replace(/1\.json$/, "9.json"), at.list], [name.replace(at.list.id, "z".repeat(26)), other]]) writeFileSync(path.join(beside, as), JSON.stringify(list));
    putList(at.root, "boats", { ...other });
    assert.equal(at.judge(at.bea).standingOf(decidedBy(RECORD, at.eve, other)).permits, false);
    putList(at.root, "boats", at.list);
    // The one it says it is newer than is not told by it: nobody is trusted until the folder is put right.
    assert.equal(trusts(at), false);
  });

  it("put back to an older one in the library, by hand, is mended by the next reading with the key", (t) => {
    const at = shared(t);
    const later = listBy(at.ada, at.people.map((one) => (one.key === at.bea ? { ...one, standing: "revoked" } : one)), { revision: 2 });
    accept(at.root, at.cleo, [["boats", at.list]]);
    putList(at.root, "boats", later);
    const record = decidedBy(RECORD, at.bea, at.list);
    const without = () => at.judge(null).standingOf(record).standing;
    at.judge(at.cleo);
    assert.equal(without(), "revoked");
    putList(at.root, "boats", at.list);
    accept(at.root, null, [["boats", at.list]]);
    assert.equal(without(), "trusted"); // a limit: what holds no key has only this to go by
    at.judge(at.cleo);
    assert.equal(without(), "revoked");
  });

  it("whose newest cannot be read is not stood for by an older one", (t) => {
    const at = shared(t);
    const beside = acceptedBeside(at.bea);
    writeFileSync(path.join(beside, `list-${at.list.id}-${"9".padStart(16, "0")}.json`), "{ half");
    assert.equal(trusts(at), false);
    assert.match(at.said.join("\n"), /kept beside the operator key, cannot be used: list-/);
  });

  it("is kept by every process that sees one at once, and the newest stands", (t) => {
    const at = shared(t);
    const lists = Array.from({ length: 8 }, (_, i) => listBy(at.ada, at.people, { revision: i + 2 }));
    const program = (list) => `const { keepAccepted } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/people.mjs")).href)}); const { readOperatorKey } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/operator-key.mjs")).href)});
      const key = readOperatorKey(${JSON.stringify(placeOfKey(at.bea))}); for (let i = 0; i < 20; i += 1) keepAccepted(${JSON.stringify(at.root)}, key, "boats", ${JSON.stringify(list)});`;
    const file = path.join(at.keys, "all.mjs");
    writeFileSync(file, `import { spawn } from "node:child_process"; const all = ${JSON.stringify(lists.map(program))}.map((text) => new Promise((done) => spawn(process.execPath, ["--input-type=module", "-e", text], { stdio: "inherit" }).on("close", done))); const codes = await Promise.all(all); process.exit(codes.some(Boolean) ? 1 : 0);`);
    execFileSync(process.execPath, [file], { stdio: ["ignore", "ignore", "inherit"] });
    putList(at.root, "boats", lists[3]);
    assert.equal(at.judge(at.bea).list.revision, 9);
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
        const key = readOperatorKey(${JSON.stringify(placeOfKey(at.bea))}); const said = []; for (const _ of [1, 2]) peopleOf(${JSON.stringify(at.root)}, "boats", { key, warn: (one) => said.push(one) }); console.log(JSON.stringify(said));`;
      said.push(...JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf-8" })));
      assert.deepEqual(said, ["the lists of people accepted in this library were not those kept beside the operator key: they were written again from there"]);
      assert.equal(readFileSync(file, "utf-8"), right);
    }
  });
});

it("no vouching is made that its reader would not take, told by its bytes", (t) => {
  const at = library(t);
  const key = newKey(at.keys);
  const of = (letter) => Array.from({ length: 2500 }, (_, i) => ({ unit: "boats/reef/one", where: `${letter.repeat(1000)}${i}`, record: { i } }));
  assert.throws(() => vouching(at.root, "boats", key, of("決")), /boats.+longer than 4194304 bytes/);
  assert.equal(existsSync(path.join(at.root, "boats/.people")), false);
  const { added, write } = vouching(at.root, "boats", key, of("a"));
  write();
  assert.equal(added, 2500);
  assert.equal(vouching(at.root, "boats", key, of("a")).added, 0);
});

it("a signed file that was read is not taken for another person's", (t) => {
  const at = shared(t);
  const record = signReceipt(RECORD, at.eve);
  putVouched(at.root, "boats", at.eve, at.list, [record]);
  const vouched = path.join(at.root, "boats/.people/vouched");
  // Read and found good as Eve's, by a list that trusts her; then given Ada's name.
  const withEve = listBy(at.ada, [...at.people, { key: at.eve, name: "Eve" }], { id: "e".repeat(26) });
  mkdirSync(path.join(at.root, "ships/.people/vouched"), { recursive: true });
  putList(at.root, "ships", withEve);
  keepAccepted(at.root, at.bea, "ships", withEve);
  const text = readFileSync(path.join(vouched, `${personKeyOf(at.eve)}.json`), "utf-8").replace(at.list.id, withEve.id);
  writeFileSync(path.join(at.root, "ships/.people/vouched", `${personKeyOf(at.eve)}.json`), text);
  putVouched(at.root, "ships", at.eve, withEve, [record]);
  const good = readFileSync(path.join(at.root, "ships/.people/vouched", `${personKeyOf(at.eve)}.json`), "utf-8");
  assert.equal(at.judge(at.bea, "ships").standingOf(record).name, "Eve");
  writeFileSync(path.join(at.root, "ships/.people/vouched", `${personKeyOf(at.ada)}.json`), good);
  rmSync(path.join(at.root, "ships/.people/vouched", `${personKeyOf(at.eve)}.json`));
  assert.equal(at.judge(at.bea, "ships").standingOf(record).permits, false);
  assert.match(at.said.at(-1), /its signature is not of whoever/);
});

it("whoever's key was taken vouches for nothing, for themselves on their own copy neither", (t) => {
  const at = shared(t);
  accept(at.root, at.dan, [["boats", at.list]]);
  const record = signReceipt(RECORD, at.eve);
  putVouched(at.root, "boats", at.dan, at.list, [record]);
  for (const key of [at.dan, at.bea, null]) assert.equal(at.judge(key).standingOf(record).permits, false);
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
