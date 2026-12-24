// Proven pairings (ADR-0102): that none can name a production, how a library's
// are kept, when a model is proven, and what the rule would refuse.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import schema from "../schemas/v1alpha1/model-profile.schema.json" with { type: "json" };
import { engineRecordAt } from "../src/engine-records.mjs";
import { PAIRINGS_DECIDE, heldBack, keepPairing, pairingId, readLibraryPairings, standingOf } from "../src/model-pairings.mjs";
import { validateModelProfile } from "../src/model-profile.mjs";

const [pairing] = JSON.parse(readFileSync(new URL("../fixtures/model-profile/valid.json", import.meta.url), "utf-8")).ModelPairing;
const roots = [];
const library = () => { const root = mkdtempSync(path.join(tmpdir(), "pairings-")); roots.push(root); return root; };
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const stage = { pipeline: pairing.pipeline, stage: pairing.stage, stagePlan: pairing.stagePlan };
const asked = { role: pairing.role, model: pairing.model, revision: pairing.revision, stages: [stage], shipped: [], library: [] };

test("no field of a pairing is free text: each is closed, or held to a shape no path or sentence has", () => {
  const { $defs } = schema;
  const strings = [];
  const walk = (node, at) => {
    if (node.$ref) return walk($defs[node.$ref.split("/").at(-1)], at);
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, `${at} is closed`);
      return Object.entries(node.properties).forEach(([name, one]) => walk(one, `${at}.${name}`));
    }
    if (node.type === "array") return walk(node.items, `${at}[]`);
    if (node.type === "string") strings.push([at, node]);
    else assert.ok(node.const !== undefined || node.enum || ["integer", "number"].includes(node.type), `${at} is closed`);
  };
  walk($defs.ModelPairing, "$");
  assert.ok(strings.length > 8);
  for (const [at, { pattern, format }] of strings) {
    assert.ok(pattern || format === "date-time", `${at} has a shape`);
    if (pattern) for (const text of ["A title, with words", "/home/someone/film"]) assert.ok(!new RegExp(pattern, "u").test(text), `${at} takes "${text}"`);
  }
  // What a slug could be put in: these three alone, and the check of the list that ships holds each to what Sergio has.
  const slugs = strings.filter(([, { pattern }]) => pattern && new RegExp(pattern, "u").test("a-series-name")).map(([at]) => at);
  assert.deepEqual(slugs, ["$.pipeline", "$.stage", "$.role", "$.revision", "$.evidence.requestId"]);
});

test("a library keeps a pairing once, in a file named by what it proves, and its first evidence stays", () => {
  const root = library();
  assert.deepEqual(readLibraryPairings(root), { pairings: [], problems: [] });
  assert.deepEqual(keepPairing(root, pairing), { id: pairingId(pairing), made: true });
  const again = { ...pairing, evidence: { ...pairing.evidence, approvedAt: "2026-12-23T00:00:00.000Z" } };
  assert.equal(keepPairing(root, again).made, false);
  assert.deepEqual(readLibraryPairings(root).pairings, [pairing]);
  assert.equal(keepPairing(root, { ...pairing, revision: "v2" }).made, true);
  assert.equal(readLibraryPairings(root).pairings.length, 2);
  assert.throws(() => keepPairing(root, { ...pairing, episode: "ep001" }), /not a pairing/);
});

test("a .pairings that is a link is not followed, to read or to write; nor is a file that is one", () => {
  const [root, elsewhere] = [library(), library()];
  symlinkSync(elsewhere, path.join(root, ".pairings"));
  assert.match(readLibraryPairings(root).problems[0].problem, /not followed/);
  assert.throws(() => keepPairing(root, pairing), { code: "ENGINE_FOLDER" });
  assert.deepEqual(readdirSync(elsewhere), []);

  const other = library();
  keepPairing(elsewhere, pairing);
  const name = `${pairingId(pairing)}.json`;
  const theirs = path.join(elsewhere, ".pairings", name);
  const before = readFileSync(theirs, "utf-8");
  mkdirSync(path.join(other, ".pairings"));
  symlinkSync(theirs, path.join(other, ".pairings", name));
  assert.deepEqual(readLibraryPairings(other), { pairings: [], problems: [{ file: `.pairings/${name}`, problem: "it is a link, or no file" }] });
  assert.equal(keepPairing(other, pairing).made, true); // the link's place is taken, and what it led to is as it was
  assert.equal(readFileSync(theirs, "utf-8"), before);
  assert.deepEqual(readLibraryPairings(other).pairings, [pairing]);
});

test("a file that is no pairing proves nothing, and is said without a word of it", () => {
  const root = library();
  keepPairing(root, pairing);
  const folder = path.join(root, ".pairings");
  writeFileSync(path.join(folder, "0000000000000000.json"), JSON.stringify(pairing));
  writeFileSync(path.join(folder, "1111111111111111.json"), "a secret");
  const { pairings, problems } = readLibraryPairings(root);
  assert.equal(pairings.length, 1);
  assert.deepEqual(problems.map(({ problem }) => problem), ["its name is not the one of what it proves", "it cannot be read, or is not JSON"]);
  assert.ok(existsSync(folder));
  assert.equal(engineRecordAt([".pairings", "0000000000000000.json"]), "pairings");
});

test("a model is proven at its revision, for its work, in the stage as it was: nothing else is", () => {
  const proven = { standing: "proven", from: "shipped", on: pairing.evidence.approvedAt };
  assert.deepEqual(standingOf({ ...asked, shipped: [pairing] }), proven);
  assert.deepEqual(standingOf({ ...asked, shipped: [pairing], library: [pairing] }), { ...proven, from: "library" });
  for (const other of [{ revision: "v2" }, { revision: undefined }, { model: "fal:owner/other@v1" }, { role: "still-from-references" }, { stages: [] },
    { stages: [{ ...stage, stagePlan: "f".repeat(64) }] }, { stages: [{ ...stage, pipeline: "another" }] }, { stages: [{ ...stage, stage: "another" }] }]) {
    assert.deepEqual(standingOf({ ...asked, shipped: [pairing], ...other }), { standing: "on-trial" }, JSON.stringify(other));
  }
});

test("the rule: anyone uses what is proven, a person what is on trial, and a default is used from the start", () => {
  const [proven, trial] = [{ standing: "proven", from: "shipped", on: pairing.evidence.approvedAt }, { standing: "on-trial" }];
  const says = (by, rule, standing) => heldBack({ role: pairing.role, model: pairing.model, rule, by, standing });
  for (const by of ["person", "agent", "unknown"]) for (const rule of ["call", "tool", "unit", "pipeline"]) assert.equal(says(by, rule, proven), null);
  assert.equal(says("person", "call", trial), null);
  assert.equal(says("unknown", "default", trial), null);
  for (const by of ["agent", "unknown"]) {
    const refusal = says(by, "call", trial);
    assert.deepEqual(validateModelProfile("ModelRefusal", refusal), []);
    assert.equal(refusal.code, "on-trial");
    assert.match(refusal.reason, /becomes proven when a person runs it from the application in that stage and approves/);
  }
  assert.equal(PAIRINGS_DECIDE, false, "nothing is refused for it yet: turning it on is the owner's decision");
});
