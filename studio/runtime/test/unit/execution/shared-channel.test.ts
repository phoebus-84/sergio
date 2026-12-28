// A channel that several people decide in (ADR-0127), through the service: what
// one decided on their copy counts on another's when it is signed for the
// channel's list, and not when nothing shows whose it is. Every program that
// reads a stage asks the same: the gateway and `vpr`, which hold a key, and
// the agent's tools, which hold none.

import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import eventSchema from "@studio/contracts/schemas/v1alpha1/execution-event.schema.json" with { type: "json" };
import { leaseDecision } from "@studio/contracts/src/by-key.mjs";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { decisionBody } from "@studio/contracts/src/people.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { personKeyOf, signAs } from "@studio/contracts/src/person-key.mjs";
import { accept, decidedBy, listBy, newKey, putList } from "../../../../contracts/test/lib/shared-channel.mjs";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ok, type Result } from "../../../src/result.js";

const REF = { channel: "harbour", series: "boats", episode: "one" };
const UNIT = "harbour/boats/one";
const PIPELINE = "shared-test";
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const made = (name: string) => { const dir = mkdtempSync(join(tmpdir(), name)); dirs.push(dir); return dir; };
function value<T>(result: Result<T, unknown>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function studio() {
  const [root, keys] = [made("shared-"), made("shared-keys-")];
  const dir = join(root, "harbour/series/boats/episodes/one");
  mkdirSync(join(dir, "artifacts"), { recursive: true });
  mkdirSync(join(root, "pipelines"));
  const stage = (id: string, gates: object, depends_on: string[] = []) => ({ id, name: id, type: "editorial", description: id, inputs: [], outputs: [], gates: { autopilot: true, review: "none", retry_on_failure: 0, ...gates }, depends_on });
  writeFileSync(join(root, "pipelines", `${PIPELINE}.yaml`), JSON.stringify({ pipeline: { id: PIPELINE, version: "1.0.0", description: "For this test.", stages: [
    { ...stage("draft", { review: "human" }), outputs: [{ contract: "draft.md", version: "1.0.0" }] }, { ...stage("cut", {}, ["draft"]), inputs: [{ contract: "draft.md", version: "1.0.0" }] }, stage("sound", {}), stage("grade", { autopilot: false }),
  ] } }));
  const [ada, bea, eve] = [newKey(keys), newKey(keys), newKey(keys)];
  const list = listBy(ada, [{ key: ada, name: "Ada" }, { key: bea, name: "Bea" }]);
  /** The studio of whoever holds `key`; null, a tool's, which holds none. */
  const of = (key: string | null) => new ExecutionService({
    libraryRoot: root, operatorKey: key, review: new JournalReviewGate(key), budget: { maySpend: async () => ok({ reserveId: "none", estimatedCost: 0 }) }, log: () => {},
  });
  const share = () => { putList(root, "harbour", list); accept(root, bea, [["harbour", list]]); };
  const file = join(dir, JOURNAL_RELATIVE_PATH);
  const lines = () => parseJournal(readFileSync(file, "utf-8"), { strict: true });
  /** Each line of the journal changed so: as another program would have written it. */
  const rewrite = (change: (line: JournalEvent) => object) => writeFileSync(file, lines().map((line) => `${JSON.stringify({ ...line, data: change(line) })}\n`).join(""));
  const make = async (svc: ExecutionService, stageId: string, text: string, rerun = false) => {
    writeFileSync(join(dir, `artifacts/${stageId}.md`), text);
    const claim = value(await svc.claim(REF, PIPELINE, { stage: stageId, principal: "operator", ...(rerun ? { rerun } : {}) }));
    expect(claim.status, claim.reason).toBe("claimed");
    return value(await svc.complete(REF, PIPELINE, stageId, { leaseId: claim.leaseId!, outputs: [`artifacts/${stageId}.md`], principal: "operator" }));
  };
  const stageOf = async (svc: ExecutionService, id: string) => {
    const status = value(await svc.status(REF, PIPELINE));
    for (const one of status.stages) expect(validateProductionAnswer("StageStatusReport", one)).toEqual([]);
    return status.stages.find((one) => one.stageId === id)!;
  };
  return { root, dir, ada, bea, eve, list, of, share, lines, rewrite, make, stageOf };
}
const ajv = new Ajv2020({ strict: false, formats: { "date-time": true } });
ajv.addSchema(eventSchema);
/** Whether a line's data is as the contracts say a chosen take's or a claim's is. */
const asSaid = (line: JournalEvent) => {
  const name = { "take-selected": "TakeSelected", "stage-leased": "StageLeased" }[line.type as string];
  if (name) expect(ajv.validate(`${eventSchema.$id}#/$defs/${name}`, line.data), JSON.stringify(ajv.errors)).toBe(true);
};
/** The data of a line as its maker signs it for the list; a line that is no person's decision is left. */
const signedBy = (key: string, list: ReturnType<typeof listBy>) => (line: JournalEvent) => {
  const data = line.data as Record<string, unknown>;
  if (data.forAgent === true) {
    const by = personKeyOf(key);
    return { ...data, by, sig: signAs(key, "decision", decisionBody(leaseDecision(data, UNIT), { list: list.id, by })) };
  }
  if (typeof data.signature !== "string") return data;
  const { signature: _signature, ...record } = data;
  return decidedBy(record, key, list);
};

describe("a decision made on another copy", () => {
  it("an approval lets the stages after it begin when it is signed by somebody of the channel, and not otherwise", async () => {
    const s = studio();
    await s.make(s.of(s.ada), "draft", "a draft");
    expect(value(await s.of(s.ada).review(REF, PIPELINE, "draft", { decision: "approved", principal: "operator" })).status).toBe("approved");
    // Not shared, as it was: another's key tells it false, and none tells nothing.
    expect((await s.stageOf(s.of(s.bea), "draft")).state).toBe("awaiting_review");
    s.share();
    const begins = async (key: string | null) => value(await s.of(key).claim(REF, PIPELINE, { stage: "cut", dryRun: true })).status;
    for (const [who, does] of [[null, "blocked"], [s.eve, "blocked"], [s.ada, "would-run"]] as const) {
      if (who) s.rewrite(signedBy(who, s.list));
      for (const reader of [s.bea, null]) expect(await begins(reader), `${who === s.ada}`).toBe(does);
    }
    expect((await s.stageOf(s.of(null), "draft")).state).toBe("completed");
  });

  it("a rejection holds them whoever's it is, until somebody of the channel approves", async () => {
    const s = studio();
    await s.make(s.of(s.eve), "draft", "a draft");
    expect(value(await s.of(s.eve).review(REF, PIPELINE, "draft", { decision: "rejected", note: "Dull.", principal: "operator" })).status).toBe("rejected");
    s.share();
    const draft = await s.stageOf(s.of(s.bea), "draft");
    expect([draft.state, draft.stateReason]).toEqual(["awaiting_review", expect.stringContaining("Dull.")]);
    expect(value(await s.of(s.bea).review(REF, PIPELINE, "draft", { decision: "approved", principal: "operator" })).status).toBe("approved");
    expect((await s.stageOf(s.of(s.bea), "draft")).state).toBe("completed");
  });

  it("a take they chose stays chosen, and says whose it is", async () => {
    const s = studio();
    await s.make(s.of(s.ada), "sound", "take 1");
    await s.make(s.of(s.ada), "sound", "take 2", true);
    expect(value(await s.of(s.ada).select(REF, PIPELINE, "sound", { attemptNumber: 1, principal: "operator" })).status).toBe("selected");
    s.share();
    const taken = async (key: string | null) => {
      const takes = value(await s.of(key).takes(REF, PIPELINE));
      const sound = takes.stages.find((one) => one.stageId === "sound")!;
      expect(validateProductionAnswer("StageTakesReport", sound)).toEqual([]);
      return [sound.selected?.attemptNumber, sound.selected?.locked, sound.selected?.who?.name, sound.refused.length];
    };
    // Nothing shows it to Bea's studio to be of anybody there. A tool holds no key, and cannot tell: it names none.
    expect(await taken(s.bea)).toEqual([2, false, undefined, 1]);
    expect(await taken(null)).toEqual([undefined, undefined, undefined, 1]);
    s.rewrite(signedBy(s.eve, s.list));
    // Signed by somebody the channel does not know: the receipt beside it may still be Bea's.
    expect(await taken(s.bea)).toEqual([2, false, undefined, 1]);
    expect(await taken(null)).toEqual([undefined, undefined, undefined, 1]);
    s.rewrite(signedBy(s.ada, s.list));
    for (const key of [s.bea, null]) expect(await taken(key)).toEqual([1, true, "Ada", 0]);
    s.lines().forEach(asSaid);
  });

  it("a take held by this copy's person before there was a list holds for the agent's tools too", async () => {
    const s = studio();
    await s.make(s.of(s.bea), "sound", "take 1");
    expect(value(await s.of(s.bea).select(REF, PIPELINE, "sound", { attemptNumber: 1, principal: "operator" })).status).toBe("selected");
    s.share();
    const agent = s.of(null);
    writeFileSync(join(s.dir, "artifacts/sound.md"), "the agent's");
    const claim = value(await agent.claim(REF, PIPELINE, { stage: "sound", rerun: true }));
    const done = value(await agent.complete(REF, PIPELINE, "sound", { leaseId: claim.leaseId!, outputs: ["artifacts/sound.md"] }));
    expect(done.reason).toContain("the operator's take, attempt 1, stays selected");
    expect(readFileSync(join(s.dir, "artifacts/sound.md"), "utf-8")).toBe("take 1");
    for (const key of [s.bea, null]) expect(value(await s.of(key).takes(REF, PIPELINE)).stages.find((one) => one.stageId === "sound")!.selected).toMatchObject({ attemptNumber: 1, locked: true });
  });

  it("another's receipt beside it puts nothing of theirs in the episode: the agent's tools make nothing over it, until a person says which", async () => {
    const s = studio();
    const mine = s.of(s.bea);
    const sound = () => readFileSync(join(s.dir, "artifacts/sound.md"), "utf-8");
    await s.make(mine, "sound", "take 1");
    await mine.select(REF, PIPELINE, "sound", { attemptNumber: 1, principal: "operator" });
    await s.make(mine, "sound", "take 2", true);
    // A claim taken before the other copy's lines came.
    const open = value(await mine.claim(REF, PIPELINE, { stage: "sound", rerun: true }));
    const [chosen] = s.lines().filter(({ type }) => type === "take-selected");
    const [, second] = s.lines().filter(({ type }) => type === "stage-completed").map(({ data }) => data as { leaseId: string; digests: object[] });
    const { signature: _signature, ...record } = chosen!.data as Record<string, unknown>;
    await appendJournalEvent(s.dir, { type: "take-selected", actor: "runtime", episode: REF, data: signReceipt({ ...record, binding: { attemptNumber: 2, leaseId: second!.leaseId, outputs: second!.digests } } as never, s.ada) as never });
    s.share();
    const agent = s.of(null);
    const holds = async () => {
      const [kept] = [value(await s.of(s.bea).takes(REF, PIPELINE)).stages.find((one) => one.stageId === "sound")!];
      expect(kept.selected).toMatchObject({ attemptNumber: 1, locked: true });
    };
    // What the agent made meanwhile is kept, and put in the place of none.
    writeFileSync(join(s.dir, "artifacts/sound.md"), "take 3");
    const done = value(await agent.complete(REF, PIPELINE, "sound", { leaseId: open.leaseId!, outputs: ["artifacts/sound.md"] }));
    expect(done).toMatchObject({ status: "completed", reason: expect.stringMatching(/kept as a candidate.+cannot tell whose/) });
    expect(s.lines().filter(({ type }) => type === "stage-completed").at(-1)!.data).toMatchObject({ attemptNumber: 3, selected: false });
    expect(sound()).toBe("take 3");
    await holds();
    for (const dryRun of [true, false]) expect(value(await agent.claim(REF, PIPELINE, { stage: "sound", rerun: true, dryRun }))).toMatchObject({ status: "blocked", reasonCode: "operator", reason: expect.stringMatching(/cannot tell whose/) });
    expect(value(await agent.select(REF, PIPELINE, "sound", { attemptNumber: 2, principal: "agent" }))).toMatchObject({ status: "blocked", reasonCode: "operator", reason: expect.stringMatching(/cannot tell whose/) });
    expect(sound()).toBe("take 3");
    // The person's own studio puts it right, and goes on.
    expect(value(await mine.select(REF, PIPELINE, "sound", { attemptNumber: 1, principal: "operator" })).status).toBe("selected");
    expect(sound()).toBe("take 1");
    expect(value(await mine.claim(REF, PIPELINE, { stage: "sound", rerun: true, dryRun: true })).status).toBe("would-run");
  });

  it("a completion that names no take still says what its claim kept of what somebody had changed", async () => {
    const s = studio();
    const mine = s.of(s.bea);
    await s.make(mine, "sound", "take 1");
    await s.make(mine, "sound", "take 2", true);
    await mine.select(REF, PIPELINE, "sound", { attemptNumber: 1, principal: "operator" });
    s.share();
    writeFileSync(join(s.dir, "artifacts/sound.md"), "changed by hand");
    // The person's studio can tell which take is the stage's, and claims it; a tool that cannot completes it.
    const claim = value(await mine.claim(REF, PIPELINE, { stage: "sound", rerun: true }));
    expect(claim.reason).toMatch(/sound\.md had been changed/);
    writeFileSync(join(s.dir, "artifacts/sound.md"), "take 3");
    const done = value(await s.of(null).complete(REF, PIPELINE, "sound", { leaseId: claim.leaseId!, outputs: ["artifacts/sound.md"] }));
    expect(done.reason).toMatch(/cannot tell whose/);
    expect(done.reason).toContain(claim.reason);
  });

  it("a stage that failed since says that it cannot be taken, where a claim of it is refused", async () => {
    const s = studio();
    const mine = s.of(s.bea);
    await s.make(mine, "sound", "take 1");
    await s.make(mine, "sound", "take 2", true);
    await mine.select(REF, PIPELINE, "sound", { attemptNumber: 1, principal: "operator" });
    const claim = value(await mine.claim(REF, PIPELINE, { stage: "sound", rerun: true }));
    await mine.complete(REF, PIPELINE, "sound", { leaseId: claim.leaseId!, failed: true, error: "no" });
    s.share();
    const agent = s.of(null);
    expect(value(await agent.claim(REF, PIPELINE, { stage: "sound" }))).toMatchObject({ status: "blocked", reasonCode: "operator" });
    expect(await s.stageOf(agent, "sound")).toMatchObject({ state: "failed", stateReasonCode: "operator", stateReason: expect.stringMatching(/cannot tell whose/) });
    expect((await s.stageOf(mine, "sound")).stateReasonCode).toBeUndefined();
    // And one that nothing was made of on this copy, chosen on another.
    const [chosen] = s.lines().filter(({ type }) => type === "take-selected");
    expect((await s.stageOf(agent, "draft")).state).toBe("runnable");
    const { signature: _signature, ...record } = chosen!.data as Record<string, unknown>;
    await appendJournalEvent(s.dir, { type: "take-selected", actor: "runtime", episode: REF, data: signReceipt({ ...record, stageId: "draft" } as never, s.ada) as never });
    expect(value(await agent.claim(REF, PIPELINE, { stage: "draft" }))).toMatchObject({ status: "blocked", reasonCode: "operator" });
    expect(await s.stageOf(agent, "draft")).toMatchObject({ state: "blocked", stateReasonCode: "operator" });
    expect((await s.stageOf(mine, "draft")).state).toBe("runnable");
  });

  it("an approval that does not count ends no staleness, and one that does ends it", async () => {
    const s = studio();
    await s.make(s.of(s.ada), "draft", "a draft");
    await s.of(s.ada).review(REF, PIPELINE, "draft", { decision: "approved", principal: "operator" });
    await s.make(s.of(s.ada), "cut", "a cut");
    await s.make(s.of(s.ada), "draft", "another", true);
    await s.of(s.ada).review(REF, PIPELINE, "draft", { decision: "approved", principal: "operator" });
    s.share();
    s.rewrite(signedBy(s.ada, s.list));
    expect((await s.stageOf(s.of(s.bea), "cut")).state).toBe("stale");
    const [approval] = s.lines().filter(({ type }) => type === "approval-granted");
    for (const [who, state] of [[s.eve, "stale"], [s.ada, "completed"]] as const) {
      const { signature: _signature, by: _by, sig: _sig, ...record } = approval!.data as Record<string, unknown>;
      await appendJournalEvent(s.dir, { type: "approval-granted", actor: "runtime", episode: REF, data: decidedBy({ ...record, stageId: "cut", at: new Date().toISOString() }, who, s.list) as never });
      expect((await s.stageOf(s.of(s.bea), "cut")).state).toBe(state);
    }
  });

  it("one more try that they allowed is allowed, once it is shown to be theirs", async () => {
    const s = studio();
    const theirs = s.of(s.ada);
    for (let i = 0; i < 3; i += 1) {
      const claim = value(await theirs.claim(REF, PIPELINE, { stage: "sound" }));
      await theirs.complete(REF, PIPELINE, "sound", { leaseId: claim.leaseId!, failed: true, error: "no" });
    }
    expect(value(await theirs.grantRetry(REF, PIPELINE, "sound", { principal: "operator", afterAttempt: 3, note: "Mended." })).status).toBe("retry_granted");
    const again = async (key: string | null) => value(await s.of(key).claim(REF, PIPELINE, { stage: "sound", dryRun: true })).status;
    // Not shared, as it was: who holds no key takes nobody's word for it.
    expect(await again(null)).toBe("blocked");
    s.share();
    for (const key of [s.bea, null]) expect(await again(key)).toBe("blocked");
    s.rewrite(signedBy(s.ada, s.list));
    for (const key of [s.bea, null]) expect(await again(key)).toBe("would-run");
  });

  it("a stage they took for the agent is the agent's, once it is shown that they did", async () => {
    const s = studio();
    const taken = value(await s.of(s.ada).claim(REF, PIPELINE, { stage: "grade", principal: "operator", forAgent: true }));
    expect(taken.status).toBe("claimed");
    const asAgent = async () => value(await s.of(null).claim(REF, PIPELINE, { stage: "grade" }));
    expect(await asAgent()).toMatchObject({ status: "claimed", forAgent: true });
    s.share();
    expect((await asAgent()).status).toBe("blocked");
    const closed = value(await s.of(null).complete(REF, PIPELINE, "grade", { leaseId: taken.leaseId!, outputs: [] }));
    expect(closed).toMatchObject({ status: "blocked", reasonCode: "holder" });
    s.rewrite(signedBy(s.ada, s.list));
    expect(await asAgent()).toMatchObject({ status: "claimed", forAgent: true, leaseId: taken.leaseId });
    s.lines().forEach(asSaid);
  });
});
