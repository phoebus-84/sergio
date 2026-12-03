import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FACE_EXPRESSIONS, validateFaceTimeline } from "../src/face-timeline.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = resolve(root, "fixtures/face-timeline");
const read = (path) => JSON.parse(readFileSync(path, "utf-8"));
const greeting = () => read(resolve(dir, "valid/greeting.json"));
const codes = (problems) => [...new Set(problems.map((p) => p.code))].sort();

describe("validateFaceTimeline", () => {
  it("accepts every valid fixture", () => {
    for (const file of readdirSync(resolve(dir, "valid"))) {
      assert.deepEqual(validateFaceTimeline(read(resolve(dir, "valid", file))), [], file);
    }
  });

  it("rejects every invalid fixture with exactly its expected code", () => {
    for (const file of readdirSync(resolve(dir, "invalid"))) {
      const fixture = read(resolve(dir, "invalid", file));
      const doc = applyPatch(read(resolve(dir, "valid", fixture.base)), fixture.patch);
      assert.deepEqual(codes(validateFaceTimeline(doc)), [fixture.expect], file);
    }
  });

  it("rejects a face made for another recording of its take", () => {
    const doc = greeting();
    const other = `sha256:${"9".repeat(64)}`;
    assert.deepEqual(
      validateFaceTimeline(doc, { audioHash: other }).map((p) => [p.code, p.path]),
      [["audio-hash", "$.sources[0].audioSha256"]],
    );
    assert.deepEqual(validateFaceTimeline(doc, { audioHash: doc.sources[0].audioSha256 }), []);
  });

  it("reports schema problems alone", () => {
    const doc = greeting();
    delete doc.visemeSet;
    doc.visemes[0].t = -1;
    assert.deepEqual(codes(validateFaceTimeline(doc)), ["schema"]);
  });

  it("names the six feelings a face shows", () => {
    assert.deepEqual(FACE_EXPRESSIONS, ["neutral", "happy", "sad", "angry", "surprised", "asking"]);
  });
});
