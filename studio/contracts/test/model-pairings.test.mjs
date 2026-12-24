// Proven pairings (ADR-0102): that none can name a production, how a library's
// are kept, when a model is proven, and what the rule would refuse.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import schema from "../schemas/v1alpha1/model-profile.schema.json" with { type: "json" };
import manifest from "../schemas/v1alpha1/pipeline-manifest.schema.json" with { type: "json" };
import { engineRecordAt } from "../src/engine-records.mjs";
import { PAIRINGS_DECIDE, asShipped, dropPairing, heldBack, keepPairing, pairingId, readLibraryPairing, readLibraryPairings, standingOf } from "../src/model-pairings.mjs";
import { validateModelProfile } from "../src/model-profile.mjs";

const [pairing] = JSON.parse(readFileSync(new URL("../fixtures/model-profile/valid.json", import.meta.url), "utf-8")).ModelPairing;
const roots = [];
const library = () => { const root = mkdtempSync(path.join(tmpdir(), "pairings-")); roots.push(root); return root; };
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const stage = { pipeline: pairing.pipeline, stage: pairing.stage, stagePlan: pairing.stagePlan };
const asked = { role: pairing.role, model: pairing.model, revision: pairing.revision, stages: [stage], shipped: [], library: [] };

/** Every text of a definition that is not a constant or one of a list, by where it is. */
function textsOf(definition) {
  const strings = [];
  const walk = (node, at, of = schema) => {
    if (node.$ref) {
      const [id, pointer] = node.$ref.split("#");
      const from = !id ? of : id.endsWith("pipeline-manifest.schema.json") ? manifest : assert.fail(`${at} is of ${id}`);
      return walk(from.$defs[pointer.split("/").at(-1)], at, from);
    }
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, `${at} is closed`);
      return Object.entries(node.properties).forEach(([name, one]) => walk(one, `${at}.${name}`, of));
    }
    if (node.type === "array") return walk(node.items, `${at}[]`, of);
    if (node.type === "string") strings.push([at, node]);
    else assert.ok(node.const !== undefined || node.enum || ["integer", "number"].includes(node.type), `${at} is closed`);
  };
  walk(schema.$defs[definition], "$");
  return strings;
}

test("a shipped pairing has no text of its own: constants, dates, digests, and five that must be Sergio's", () => {
  const free = textsOf("ShippedPairing").filter(([, { pattern, format }]) => format !== "date-time" && pattern !== schema.$defs.Digest.pattern && pattern !== "^[A-Z]{3}$").map(([at]) => at);
  // Each of these is compared with what Sergio has, by `badPairings` (the agent's tests), before it is written and by check:pipelines.
  assert.deepEqual(free, ["$.pipeline", "$.stage", "$.role", "$.model", "$.revision"]);
  const { requestId, ...evidence } = pairing.evidence;
  const named = { ...pairing, evidence: { ...evidence, requestId: "a-films-name" } };
  assert.deepEqual(validateModelProfile("ShippedPairing", asShipped(named)), []);
  assert.doesNotMatch(JSON.stringify(asShipped(named)), /a-films-name/);
  assert.notDeepEqual(validateModelProfile("ShippedPairing", named), []);
  assert.equal(asShipped({ ...pairing, evidence }).evidence.requestDigest, undefined);
});

test("a stage and a pipeline are called as a manifest calls them, by the manifest's own patterns", () => {
  const ref = (name) => `${manifest.$id}#/$defs/${name}`;
  assert.equal(manifest.$defs.PipelineStage.properties.id.$ref, "#/$defs/StageId");
  assert.equal(manifest.$defs.PipelineManifest.properties.pipeline.properties.id.$ref, "#/$defs/PipelineId");
  for (const definition of ["ModelPairing", "ShippedPairing", "ModelQuery"]) {
    const { pipeline, stage } = schema.$defs[definition].properties;
    assert.deepEqual([pipeline.$ref, stage.$ref], [ref("PipelineId"), ref("StageId")], definition);
  }
  for (const [pipeline, stage] of [["my--pipe", "still_frames"], ["p-", "Pictures"], ["0", "scene.1"], ["a", "words, and a / in them"]]) {
    const one = { ...pairing, pipeline, stage };
    assert.deepEqual(validateModelProfile("ModelPairing", one), [], stage);
    const root = library();
    const { id } = keepPairing(root, one);
    assert.deepEqual(readLibraryPairing(root, one), { pairing: one });
    assert.match(id, /^[a-f0-9]{16}$/);
    assert.deepEqual(validateModelProfile("ModelQuery", { pipeline, stage, role: pairing.role }), []);
  }
});

test("a library keeps a pairing once, in a file named by what it proves, and its first evidence stays", () => {
  const root = library();
  assert.deepEqual(readLibraryPairings(root), { pairings: [], problems: [] });
  assert.deepEqual(keepPairing(root, pairing), { id: pairingId(pairing), made: true, approvedAt: pairing.evidence.approvedAt });
  const again = { ...pairing, evidence: { ...pairing.evidence, approvedAt: "2026-12-23T00:00:00.000Z" } };
  assert.deepEqual(keepPairing(root, again), { id: pairingId(pairing), made: false, approvedAt: pairing.evidence.approvedAt });
  assert.deepEqual(readLibraryPairings(root).pairings, [pairing]);
  assert.equal(keepPairing(root, { ...pairing, revision: "v2" }).made, true);
  assert.equal(readLibraryPairings(root).pairings.length, 2);
  assert.deepEqual(readLibraryPairing(root, pairing), { pairing });
  assert.equal(readLibraryPairing(root, { ...pairing, role: "still-from-references" }), null);
  dropPairing(root, pairingId(pairing));
  assert.equal(readLibraryPairing(root, pairing), null);
  assert.throws(() => keepPairing(root, { ...pairing, episode: "ep001" }), /not a pairing/);
});

test("a .pairings that is a link is not followed, to read or to write; nor is a file that is one", () => {
  const [root, elsewhere] = [library(), library()];
  symlinkSync(elsewhere, path.join(root, ".pairings"));
  assert.match(readLibraryPairings(root).problems[0].problem, /not followed/);
  assert.match(readLibraryPairing(root, pairing).problem, /not followed/);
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
