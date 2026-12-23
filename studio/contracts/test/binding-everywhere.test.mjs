import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateImageProvenance } from "../src/image-provenance.mjs";
import { validateNarrationTakes } from "../src/narration-takes.mjs";
import { validateWordTiming } from "../src/word-timing.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), "utf-8"));
const BINDING = { role: "still-from-prompt", rule: "default", provider: "fal", model: "fal:owner/a-model@v1", declared: true, where: ["cloud"] };

for (const [name, validate, document, at] of [
  ["a picture's record", validateImageProvenance, read("image-provenance/valid.json")[0], (doc) => doc],
  ["a take's voice", validateNarrationTakes, read("narration-takes/valid/il-lampo.json"), (doc) => doc.takes[0].voice],
  ["a take's timing", validateWordTiming, read("word-timing/valid/epoca-take.json"), (doc) => doc.alignment],
]) {
  test(`${name} may say how its model was chosen, and one made before holds as it is`, () => {
    assert.deepEqual(validate(document), []);
    const with_ = (binding) => { const copy = structuredClone(document); at(copy).binding = binding; return validate(copy); };
    assert.deepEqual(with_(BINDING), []);
    assert.notDeepEqual(with_({ ...BINDING, rule: "luck" }), []);
    assert.notDeepEqual(with_({ ...BINDING, model: undefined, declared: false }), [], "not known, and nothing said of it");
  });
}
