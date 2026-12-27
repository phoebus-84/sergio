import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENERATIONS_DEFINITIONS, GENERATIONS_PAGE_LIMIT, validateGenerations } from "../src/generations.mjs";
import { MAX_LINE_PARAMS, MAX_LINE_TEXT, assetOfFile, assetOfPrompt, assetOfRecord, boundedParams, isAsset, isGivenName, kindOfAsset, moneyOfSpends, promptPathOf } from "../src/generation-assets.mjs";
import { isNameHeld, withNameHeld } from "../src/file-locks.mjs";
import { keptIdsOf, recordRevision } from "../src/file-revisions.mjs";
import { buildJournalEvent } from "../src/journal.mjs";
import { isJournalEvent } from "../src/journal-answers.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/generations/valid.json");

test("the listing's documents hold, and each invalid one is refused by the rule it names (ADR-0105)", () => {
  assert.deepEqual(Object.keys(valid), [...GENERATIONS_DEFINITIONS]);
  for (const name of GENERATIONS_DEFINITIONS) for (const doc of valid[name]) assert.deepEqual(validateGenerations(name, doc), []);
  for (const { name, definition, base, patch, code } of read("../fixtures/generations/invalid.json")) {
    assert.ok(validateGenerations(definition, applyPatch(valid[definition][base], patch)).some((p) => p.code === code), name);
  }
  assert.throws(() => validateGenerations("Generation", {}), /not a definition/);
  assert.ok(GENERATIONS_PAGE_LIMIT.default <= GENERATIONS_PAGE_LIMIT.max);
});

test("an asset is its file's path without the extension, and its prompt a file under prompts/", () => {
  assert.equal(assetOfFile("assets/images/s1.v2.jpg"), "assets/images/s1.v2");
  assert.equal(promptPathOf("assets/images/s1"), "prompts/assets/images/s1.txt");
  assert.equal(assetOfPrompt("prompts/assets/images/s1.txt"), "assets/images/s1");
  for (const other of ["prompts/s1.txt", "prompts/assets/images/s1.md", "notes/assets/s1.txt", "prompts/../assets/s1.txt"]) assert.equal(assetOfPrompt(other), null, other);
  for (const bad of ["", "s1", "../a/b", "assets/../b", "/assets/a", "assets//a", "assets/.hidden", "assets\\a/b", undefined, 3]) assert.equal(isAsset(bad), false, String(bad));
});

test("a record is told from what it is a record of, whichever way it is named", () => {
  assert.equal(assetOfRecord("assets/images/s1.provenance.json"), "assets/images/s1");
  assert.equal(assetOfRecord("artifacts/narration/s1.synthesis.json"), "artifacts/narration/s1");
  assert.equal(assetOfRecord("music/theme.wav.music.json"), "music/theme");
  assert.equal(assetOfRecord("assets/images/a-1.png.comfyui.json"), "assets/images/a-1");
  assert.equal(assetOfRecord("artifacts/timing.json"), null);
});

test("an asset's kind is its file's, and its folder's when it has none", () => {
  assert.equal(kindOfAsset("assets/video/s1", ["JPG"]), "image");
  assert.deepEqual(["assets/images/a", "assets/video/a", "artifacts/narration/a", "music/a", "assets/sounds/a"].map((asset) => kindOfAsset(asset)), ["image", "video", "voice", "music", "sound"]);
  assert.equal(kindOfAsset("artifacts/narration/a", ["wav"]), "voice");
  assert.deepEqual(["assets/motion/a", "assets/models/a", "", "output/a"].map((asset) => kindOfAsset(asset)), ["model3d", "model3d", "unknown", "unknown"]);
  for (const extension of ["glb", "gltf", "fbx", "obj", "ply", "spz", "blend"]) assert.equal(kindOfAsset("assets/other/a", [extension]), "model3d", extension);
});

test("what a run spent is added up, and is not known while something is open", () => {
  const usd = (micros, currency = "USD") => ({ currency, micros });
  const reserved = (reserveId, micros, more = {}) => ({ type: "spend-reserved", data: { reserveId, estimate: usd(micros), ...more } });
  const settled = (reserveId, micros) => ({ type: "spend-settled", data: { reserveId, cost: usd(micros) } });
  assert.deepEqual(moneyOfSpends([]), { reserved: null, settled: null, open: false });
  assert.deepEqual(moneyOfSpends([reserved("a", 5), reserved("b", 7), settled("a", 4)]), { reserved: usd(12), settled: null, open: true });
  assert.deepEqual(moneyOfSpends([reserved("a", 5), reserved("b", 7), settled("a", 4), { type: "spend-released", data: { reserveId: "b" } }]), { reserved: usd(12), settled: usd(4), open: false });
  assert.deepEqual(moneyOfSpends([reserved("a", 0, { priced: false }), settled("a", 9)]), { reserved: null, settled: usd(9), open: false });
});

test("a run's line says the assets it was asked for and the prompt each was made from", () => {
  const line = (data) => buildJournalEvent({ type: "tool-run", actor: "pi", episode: { channel: "a", series: "b", episode: "c" }, data: { tool: "pva_x", origin: "agent", outcome: "completed", correlationId: "step_1", params: {}, ...data } });
  const prompt = { path: "prompts/assets/images/s1.txt", revision: "0123456789abcdef", written: true };
  assert.equal(isJournalEvent(line({})), true);
  assert.equal(isJournalEvent(line({ assets: [{ asset: "assets/images/s1", prompt }, { asset: "assets/sounds/surf" }] })), true);
  assert.equal(isJournalEvent(line({ assets: [{ asset: "assets/images/s1", prompt: { path: prompt.path } }] })), false);
  assert.equal(isJournalEvent(line({ outcome: "failed", error: "x", waitsFor: "cost-approval" })), true);
  assert.equal(isJournalEvent(line({ outcome: "failed", error: "x", waitsFor: "an answer" })), false);
});

test("a name is held while its work goes on, and a kept content is found by its revision", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "generations-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await isNameHeld(root, "run a"), false);
  await withNameHeld(root, "run a", async () => {
    assert.equal(await isNameHeld(root, "run a"), true);
    assert.equal(await isNameHeld(root, "run a", () => Date.now() + 60_000), false);
  }, () => new Error("taken"));
  assert.equal(await isNameHeld(root, "run a"), false);

  const places = [{ levelDir: root, key: "a.txt" }];
  assert.deepEqual([...await keptIdsOf(places)], []);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "a.txt"), "one");
  const one = await recordRevision(places, join(root, "a.txt"));
  await writeFile(join(root, "a.txt"), "two");
  const two = await recordRevision(places, join(root, "a.txt"));
  assert.deepEqual(new Map(await keptIdsOf(places)), new Map([[one.revision, one.id], [two.revision, two.id]]));
});

test("a name a tool takes is letters, digits, _ and -, up to its length", () => {
  assert.deepEqual(["s1", "a_b-C9", "x".repeat(64)].map((name) => isGivenName(name)), [true, true, true]);
  for (const bad of ["", "a/b", "a b", "a.b", "-a", "_a", "x".repeat(65), undefined, 3]) assert.equal(isGivenName(bad), false, String(bad));
  assert.equal(isGivenName("x".repeat(49), 48), false);
});

test("a line keeps parameters whole, but for the texts that are too long, which it says by place, length and hash", () => {
  const small = { sceneId: "s1", prompt: "a lamp" };
  assert.deepEqual(boundedParams(small), { params: small, left: [], texts: new Map() });
  const long = "x".repeat(MAX_LINE_TEXT + 1);
  const { params, left, texts } = boundedParams({ images: [{ sceneId: "s1", prompt: long }, { sceneId: "s2", prompt: "a" }], list: [long, "b"] });
  assert.deepEqual(params, { images: [{ sceneId: "s1" }, { sceneId: "s2", prompt: "a" }], list: [null, "b"] });
  assert.deepEqual(left.map(({ at, bytes }) => [at, bytes]), [["$.images[0].prompt", long.length], ["$.list[0]", long.length]]);
  assert.deepEqual([...texts], [["$.images[0].prompt", long], ["$.list[0]", long]]);
  assert.match(left[0].sha256, /^[0-9a-f]{64}$/);
  // Many that each fit, and together do not: the longest go until the rest fits.
  const many = boundedParams({ images: Array.from({ length: 20 }, (_, i) => ({ prompt: "y".repeat(10_000 + i) })) });
  assert.ok(Buffer.byteLength(JSON.stringify(many.params)) <= MAX_LINE_PARAMS);
  assert.ok(many.left.some(({ at }) => at === "$.images[19].prompt") && !many.left.some(({ at }) => at === "$.images[0].prompt"));
  // Bulk that is no text is left out whole.
  assert.deepEqual(boundedParams({ n: Array.from({ length: 60_000 }, (_, i) => i) }).left.map(({ at }) => at), ["$"]);
});

test("a run that starts has a line of its own, which must say its run", () => {
  const data = { tool: "pva_x", origin: "agent", params: {}, assets: [{ asset: "assets/images/s1", kind: "image" }] };
  const line = buildJournalEvent({ type: "tool-run-started", actor: "pi", episode: { channel: "a", series: "b", episode: "c" }, correlationId: "run_1", data });
  assert.equal(isJournalEvent(line), true);
  const { correlationId: _, ...without } = line;
  assert.equal(isJournalEvent(without), false);
});
