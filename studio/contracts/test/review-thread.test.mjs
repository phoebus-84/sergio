import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REVIEW_THREAD_DEFINITIONS, REVIEW_THREAD_ROUTES, validateReviewThread } from "../src/review-thread.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/review/valid.json");
const invalid = read("../fixtures/review/invalid.json");
const schema = read("../schemas/v1alpha1/review-thread.schema.json");

test("every route of the review threads names the answer it gives (#187)", () => {
  const episode = "/api/channels/:channel/series/:series/episodes/:episode/reviews";
  assert.deepEqual(REVIEW_THREAD_ROUTES, {
    [`GET ${episode}`]: "ReviewThreadList",
    [`GET ${episode}/:threadId`]: "ReviewThread",
    [`POST ${episode}`]: "ReviewThread",
    [`POST ${episode}/:threadId/messages`]: "ReviewMessageAdded",
    [`PATCH ${episode}/:threadId/messages/:messageId`]: "ReviewThread",
    [`PATCH ${episode}/:threadId/resolve`]: "ReviewThread",
  });
  for (const name of REVIEW_THREAD_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("every document in the fixtures holds", () => {
  assert.deepEqual(Object.keys(valid).sort(), [...REVIEW_THREAD_DEFINITIONS].sort());
  for (const name of REVIEW_THREAD_DEFINITIONS) {
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateReviewThread(name, doc), [], `${name} ${i}`);
  }
});

test("a thread is the one the gateway writes: an anchor as a string, its messages each with a status, none on the thread (ADR-0080)", () => {
  const written = {
    id: "review-1767225600000-ab12",
    anchor: "render/current",
    episodeSlug: "tide/_/_",
    messages: [{ id: "msg-1767225600000-x1y2z3", author: "operator", body: "Hold the last shot.", timestamp: "2026-01-01T00:00:00.000Z", status: "open" }],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  assert.deepEqual(validateReviewThread("ReviewThread", written), []);
  assert.deepEqual(
    validateReviewThread("ReviewThread", { ...written, apiVersion: "studio.video/v1alpha1", kind: "ReviewThread", status: "open" }).map((p) => p.path).sort(),
    ["$.apiVersion", "$.kind", "$.status"],
  );
});

test("every invalid fixture is refused by the rule it names", () => {
  for (const entry of invalid) {
    const problems = validateReviewThread(entry.definition, applyPatch(valid[entry.definition][entry.base], entry.patch));
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
  }
});

test("refuses to hold a document to a definition there is not", () => {
  assert.throws(() => validateReviewThread("ReviewComment", {}), /not a definition of the review threads/);
});
