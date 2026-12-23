import { test } from "node:test";
import assert from "node:assert/strict";
import { keyShaped, nameable } from "../src/nameable.mjs";
import { modelsIn, chooseModel } from "../src/model-choice.mjs";
import { MODEL_ROLES } from "../src/model-roles.mjs";

/** Shapes keys have; none is one. */
export const PLANTED = [
  "sk-live-1234", "sk_test_4242", "ghp_abcdefghijklmnopqrstuvwxyz012345", "github_pat_11ABCDE", "AKIAIOSFODNN7EXAMPLE", "hf_abcdefgh", "r8_abcdefgh",
  "11111111-2222-3333-4444-555555555555", "0123456789abcdef0123456789abcdef", "a1b2c3d4e5f6a7b8c9d0", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc", "Zx81QmPq7Lw02KdTrV",
];

test("what has a key's shape is never named, by itself or in an id", () => {
  for (const key of PLANTED) {
    assert.ok(keyShaped(key), key);
    for (const value of [key, `fal:${key}`, `fal:someone/${key}@v1`, `codex:${key}`]) assert.equal(nameable(value, "model"), false, value);
    assert.equal(nameable(key), false, key);
  }
});

test("what is named has the shape of an id: a name, or a provider's model", () => {
  for (const { id } of MODEL_ROLES) assert.ok(nameable(id), id);
  for (const id of ["ours", "narrated-illustrated-video", "still-from-promt", "fal:someone/gone"]) assert.ok(nameable(id), id);
  for (const value of ["Not An Id", "../x", "two words", "", "a".repeat(82), "$HOME", 3n, null, {}, "Still"]) assert.equal(nameable(value), false, String(value));
  // A provider's own names have capitals, and its version after an @.
  for (const id of ["fal:someone/gone@v1", "local:mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit"]) assert.deepEqual([nameable(id, "model"), nameable(id)], [true, false], id);
  for (const value of ["Some/Thing@v1", "nobody:x@v1", "fal:a b"]) assert.equal(nameable(value, "model"), false, value);
});

test("a wrong entry of `models` is said by its line when it cannot be named", () => {
  const line = (path) => path.length;
  for (const key of PLANTED) {
    for (const doc of [{ models: { [key]: "fal:a@v1" } }, { models: { "still-from-prompt": key } }, { models: { "still-from-prompt": [key] } }, { models: { "still-from-prompt": { [key]: 1 } } }, { models: key }, { models: [key] }]) {
      const { problems } = modelsIn(doc, line);
      assert.equal(problems.length, 1, JSON.stringify(doc));
      assert.equal(JSON.stringify(problems).includes(key), false, problems[0].message);
      assert.match(problems[0].message, /line [12]/);
    }
    const { refused } = chooseModel({ role: "still-from-prompt", choices: [{ rule: "unit", from: "f", model: `fal:${key}`, line: 4 }], models: [] });
    assert.equal(JSON.stringify(refused).includes(key), false);
    assert.match(refused.reason, /f \(line 4\) says for still-from-prompt a model that is not there/);
  }
  assert.match(modelsIn({ models: { stills: "x" } }, line).problems[0].message, /no kind of work "stills"/);
});
