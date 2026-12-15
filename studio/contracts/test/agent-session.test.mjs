import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AGENT_ENTRY_KINDS,
  AGENT_SESSION_ANSWERS,
  AGENT_SESSION_BODIES,
  AGENT_SESSION_DEFINITIONS,
  AGENT_SESSION_ROUTES,
  PAGE_LIMIT,
  validateAgentSession,
} from "../src/agent-session.mjs";
import { AGENT_SESSION_FILE, AGENT_SESSION_PATH } from "../src/layout.mjs";
import { JOURNAL_RELATIVE_PATH } from "../src/journal.mjs";
import { applyPatch } from "../scripts/lib/json-patch.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const valid = read("../fixtures/agent-session/valid.json");
const invalid = read("../fixtures/agent-session/invalid.json");
const schema = read("../schemas/v1alpha1/agent-session.schema.json");

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode/agent";

test("each route of a unit's session with the agent names the answer it gives, and the body it takes", () => {
  assert.deepEqual(AGENT_SESSION_ROUTES, {
    [`GET ${UNIT}/session`]: "AgentSessionPage",
    [`POST ${UNIT}/messages`]: "AgentMessageAnswer",
    [`POST ${UNIT}/stop`]: "AgentStopAnswer",
  });
  assert.deepEqual(AGENT_SESSION_BODIES, { [`POST ${UNIT}/messages`]: "AgentMessage" });
  assert.deepEqual([...AGENT_SESSION_ANSWERS], ["AgentSessionPage", "AgentMessageAnswer", "AgentStopAnswer"]);
  for (const name of AGENT_SESSION_DEFINITIONS) assert.ok(schema.$defs[name], `${name} is a definition of the schema`);
});

test("an entry is one of six kinds, each a definition of its own", () => {
  assert.deepEqual([...AGENT_ENTRY_KINDS], ["person", "turn-start", "agent", "tool", "tool-end", "turn-end"]);
  assert.equal(schema.$defs.AgentEntry.oneOf.length, AGENT_ENTRY_KINDS.length);
});

test("a page asks for at least one entry and at most the schema's most, fifty when it says none", () => {
  assert.deepEqual(PAGE_LIMIT, { least: 1, most: 200, default: 50 });
  const limit = schema.$defs.AgentSessionQuery.properties.limit;
  assert.deepEqual([limit.minimum, limit.maximum, limit.default], [PAGE_LIMIT.least, PAGE_LIMIT.most, PAGE_LIMIT.default]);
  assert.deepEqual(validateAgentSession("AgentSessionQuery", { limit: 200, before: "01JF0000000000000000000000" }), []);
  assert.ok(validateAgentSession("AgentSessionQuery", { limit: 201 }).some((p) => p.code === "maximum"));
  assert.ok(validateAgentSession("AgentSessionQuery", { limit: 0 }).some((p) => p.code === "minimum"));
  assert.notDeepEqual(validateAgentSession("AgentSessionQuery", { before: "01JF0000000000000000000000", after: "01JF0000000000000000000001" }), []);
});

test("every document in the fixtures holds, the empty session's included", () => {
  assert.deepEqual(Object.keys(valid), [...AGENT_SESSION_DEFINITIONS]);
  for (const name of AGENT_SESSION_DEFINITIONS) {
    assert.ok(valid[name].length > 0, `${name} has a fixture`);
    for (const [i, doc] of valid[name].entries()) assert.deepEqual(validateAgentSession(name, doc), [], `${name} ${i}`);
  }
  for (const kind of AGENT_ENTRY_KINDS) {
    assert.ok(valid.AgentEntry.some((entry) => entry.kind === kind), `an entry of kind ${kind}`);
  }
});

test("what the gateway builds is closed: a tool's input or output has no place in the record", () => {
  const tool = structuredClone(valid.AgentEntry.find((entry) => entry.kind === "tool"));
  tool.input = { secret: "x" };
  assert.deepEqual(validateAgentSession("AgentEntry", tool).map((p) => p.code).includes("additionalProperties"), true);
  const end = structuredClone(valid.AgentEntry.find((entry) => entry.kind === "tool-end"));
  end.output = "a file's contents";
  assert.notDeepEqual(validateAgentSession("AgentEntry", end), []);
});

test("a turn that failed says why, and only a failed one does", () => {
  const failed = valid.AgentEntry.find((entry) => entry.kind === "turn-end" && entry.outcome === "failed");
  assert.ok(failed?.error);
  const { error: _, ...silent } = failed;
  assert.notDeepEqual(validateAgentSession("AgentEntry", silent), []);
  const done = { ...valid.AgentEntry.find((entry) => entry.kind === "turn-end" && entry.outcome === "done"), error: "no" };
  assert.notDeepEqual(validateAgentSession("AgentEntry", done), []);
});

test("a turn a person's message started names the entry it answers; one review activity started names none", () => {
  const byMessage = valid.AgentEntry.find((entry) => entry.kind === "turn-start" && entry.origin === "message");
  assert.match(byMessage.answers, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  const { answers: _, ...unanswered } = byMessage;
  assert.notDeepEqual(validateAgentSession("AgentEntry", unanswered), []);
  const byReview = valid.AgentEntry.find((entry) => entry.kind === "turn-start" && entry.origin === "review");
  assert.equal(byReview.answers, undefined);
  assert.notDeepEqual(validateAgentSession("AgentEntry", { ...byReview, answers: byMessage.answers }), []);
});

test("a turn-end that answers a message ends no turn: a message not taken, failed, with no cost and no count of turns (#217)", () => {
  const notTaken = valid.AgentEntry.find((entry) => entry.kind === "turn-end" && entry.answers);
  assert.equal(notTaken.outcome, "failed");
  assert.ok(notTaken.error);
  for (const outcome of ["done", "stopped"]) {
    const { error: _, ...rest } = notTaken;
    assert.notDeepEqual(validateAgentSession("AgentEntry", { ...rest, outcome }), [], outcome);
  }
  assert.notDeepEqual(validateAgentSession("AgentEntry", { ...notTaken, turns: 1 }), []);
  assert.notDeepEqual(validateAgentSession("AgentEntry", { ...notTaken, costUsd: 0 }), []);
  // A record written before `answers` was said still holds: its failure reads as it did.
  const before = { id: "01M9FPAGPW0000000000000001", at: "2026-12-10T10:00:01.500Z", kind: "turn-end", outcome: "failed", error: "Claude did not take the message: no credentials" };
  assert.deepEqual(validateAgentSession("AgentEntry", before), []);
  const schemaSays = schema.$defs.TurnEndEntry.description;
  assert.match(schemaSays, /with `answers` ends no turn/);
});

test("a turn's end says the session's running cost and the turn's own, each when it is known; an end from before says only the first (#214)", () => {
  const both = valid.AgentEntry.find((entry) => entry.kind === "turn-end" && entry.turnCostUsd !== undefined);
  assert.ok(both.costUsd >= both.turnCostUsd);
  const { costUsd: _, ...turnOnly } = both;
  assert.deepEqual(validateAgentSession("AgentEntry", turnOnly), []);
  const { turnCostUsd: __, ...before } = both;
  assert.deepEqual(validateAgentSession("AgentEntry", before), []);
  const { costUsd, turnCostUsd } = schema.$defs.TurnEndEntry.properties;
  assert.match(costUsd.description, /running total/);
  assert.match(costUsd.description, /Not this turn's cost/);
  assert.match(turnCostUsd.description, /never worked out from an older total/);
  for (const description of [costUsd.description, turnCostUsd.description]) assert.match(description, /An estimate, not a bill\./);
});

test("a message is said in words, about the unit or a path inside it", () => {
  assert.deepEqual(validateAgentSession("AgentMessage", { text: "Shorter, please." }), []);
  for (const text of ["", "   ", "\n\t"]) assert.notDeepEqual(validateAgentSession("AgentMessage", { text }), [], JSON.stringify(text));
  for (const path of ["/etc/passwd", "../other/file.md", "artifacts/../../x", "C:\\x"]) {
    assert.notDeepEqual(validateAgentSession("AgentMessage", { text: "Look", references: [{ path }] }), [], path);
  }
  assert.deepEqual(validateAgentSession("AgentMessage", { text: "Look", references: [{ path: "artifacts/cut.json" }, { unit: "tide/010-shore/_" }] }), []);
  assert.notDeepEqual(validateAgentSession("AgentMessage", { text: "Look", references: [{ unit: "tide" }] }), []);
});

test("a message that could not be handed over says so, with the failure that was recorded, which names the message", () => {
  const lost = valid.AgentMessageAnswer.find((answer) => answer.handedOver === false);
  assert.equal(lost.failure.kind, "turn-end");
  assert.equal(lost.failure.outcome, "failed");
  assert.equal(lost.failure.answers, lost.entry.id);
  assert.notDeepEqual(validateAgentSession("AgentMessageAnswer", { ...lost, failure: { ...lost.failure, outcome: "done", error: undefined } }), []);
  const { failure: _, ...silent } = lost;
  assert.notDeepEqual(validateAgentSession("AgentMessageAnswer", silent), []);
});

test("every invalid fixture is refused with the rule it breaks, at its path", () => {
  for (const entry of invalid) {
    const doc = applyPatch(valid[entry.definition][entry.base], entry.patch);
    const problems = validateAgentSession(entry.definition, doc);
    assert.ok(problems.some((p) => p.code === entry.code), `${entry.name}: expected ${entry.code}, got ${problems.map((p) => p.code).join(", ") || "nothing"}`);
    for (const problem of problems) assert.match(problem.path, /^\$/);
  }
});

test("the record lives in the unit's journal folder, beside the runtime's journal and not in it", () => {
  assert.equal(AGENT_SESSION_FILE, "agent-session.jsonl");
  assert.equal(AGENT_SESSION_PATH.split(/[\\/]/).join("/"), "journal/agent-session.jsonl");
  assert.notEqual(AGENT_SESSION_PATH, JOURNAL_RELATIVE_PATH);
});

test("a definition that is not one of the session's is a mistake, not an empty list of problems", () => {
  assert.throws(() => validateAgentSession("Session", {}), /not a definition of the agent's session/);
});
