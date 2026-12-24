// ---------------------------------------------------------------------------
// A spec sent back holds the timeline and what is built on it (ADR-0107, #360)
// ---------------------------------------------------------------------------
// The claims and the runs of a unit whose journal has every stage done: the
// stages a spec's decision did not reach before, since each depends on one
// that completed. An episode and a film's shot whose pipeline has the stages.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ExecutionService } from "../../../src/execution/service.js";
import { specHold, SPEC_HELD_TOOLS } from "../../../src/execution/spec-hold.js";
import type { Principal, StageEvidence } from "../../../src/execution/types.js";
import { ok, type Result } from "../../../src/result.js";

const EPISODE = { channel: "harbour", series: "tides", episode: "one" };
const SHOT = { channel: "shore", series: "010-dawn", episode: "010-sky" };
const KEY = "test-operator-key";
const PIPELINE = "from-spec";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))); });

const STAGES = { pictures: ["spec"], timeline: ["spec", "pictures"], sheet: ["timeline"], render: ["sheet"], notes: ["pictures"] };
const stage = (id: string, on: string[], review = "none") => [
  `    - id: ${id}`, `      name: "${id}"`, "      type: editorial", "      outputs:", `        - contract: ${id}.md`, '          version: "1.0.0"',
  "      gates:", "        autopilot: true", `        review: ${review}`, "        retry_on_failure: 1", `      depends_on: [${on.join(", ")}]`,
];

const must = <T>(result: Result<T, { message: string }>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

async function setup(ref: typeof EPISODE, evidence?: StageEvidence) {
  const root = await mkdtemp(join(tmpdir(), "spec-hold-"));
  roots.push(root);
  if (ref === SHOT) {
    await mkdir(join(root, ref.channel), { recursive: true });
    await writeFile(join(root, ref.channel, "film.json"), "{}");
  }
  await mkdir(join(root, "pipelines"), { recursive: true });
  /** The pipeline as it is, its spec asking for `review`, or with no such stage. */
  const pipeline = (review: string | null) => writeFile(join(root, "pipelines", `${PIPELINE}.yaml`), [
    "pipeline:", `  id: ${PIPELINE}`, '  version: "1.0.0"', "  stages:", ...(review ? stage("spec", [], review) : []),
    ...Object.entries(STAGES).flatMap(([id, on]) => stage(id, on.filter((one) => review || one !== "spec"))), "",
  ].join("\n"));
  await pipeline("human");
  const dir = episodePath(root, ref.channel, ref.series, ref.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  await writeFile(join(dir, "pipeline.yaml"), `pipeline: ${PIPELINE}\n`);
  const svc = new ExecutionService({
    libraryRoot: root, budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
    operatorKey: KEY, review: new JournalReviewGate(KEY), ...(evidence ? { stageEvidence: evidence } : {}),
    dispatcher: { canDispatch: () => true, dispatch: async (one: { definition: { id: string } }) => {
      await writeFile(join(dir, "artifacts", `${one.definition.id}.md`), "made");
      return { ok: true, outputs: [`artifacts/${one.definition.id}.md`] };
    } } as never,
  });
  let made = 0;
  const complete = async (id: string, leaseId: string) => {
    await writeFile(join(dir, "artifacts", `${id}.md`), `# ${id} ${made += 1}\n`);
    return must(await svc.complete(ref, PIPELINE, id, { leaseId, outputs: [`artifacts/${id}.md`], principal: "operator" } as never));
  };
  const claim = async (id: string, principal: Principal = "operator", dryRun = false) => must(await svc.claim(ref, PIPELINE, { stage: id, rerun: true, principal, dryRun }));
  const decide = async (decision: "approved" | "rejected") => must(await svc.review(ref, PIPELINE, "spec", { decision, principal: "operator", note: "Shorter." }));
  const stages = async () => Object.fromEntries(must(await svc.status(ref, PIPELINE, { principal: "operator" })).stages.map((s) => [s.stageId, s]));
  const make = async (id: string) => complete(id, (await claim(id)).leaseId!);
  return { root, dir, svc, claim, complete, decide, stages, make, pipeline };
}

for (const [what, ref] of [["an episode", EPISODE], ["a film's shot whose pipeline has the same stages", SHOT]] as const) {
  describe(`a spec sent back, of ${what}`, () => {
    it("holds the timeline and every stage after it, for the agent and for a person, until it is approved", async () => {
      const s = await setup(ref);
      await s.make("spec");
      await s.decide("approved");
      for (const id of Object.keys(STAGES)) await s.make(id);
      expect((await s.stages()).spec!.hold).toBeUndefined();
      expect(await s.claim("render", "agent", true)).toMatchObject({ status: "would-run" });

      await s.decide("rejected");
      for (const principal of ["agent", "operator"] as const) {
        for (const id of ["timeline", "sheet", "render"]) {
          expect(await s.claim(id, principal), id).toMatchObject({ status: "blocked", reasonCode: "spec-sent-back", reason: expect.stringContaining("Shorter.") });
          const run = must(await s.svc.run(ref, PIPELINE, { stage: id, rerun: true, principal }));
          expect(run, id).toMatchObject({ status: "blocked", reasonCode: "spec-sent-back" });
        }
      }
      // What feeds the timeline is as it was: refused where it rests on the spec itself, and by the code it had.
      expect(await s.claim("pictures")).toMatchObject({ status: "blocked", reasonCode: "review" });
      expect(await s.claim("notes", "agent", true)).toMatchObject({ status: "would-run" });
      expect(await s.claim("spec", "agent", true)).toMatchObject({ status: "would-run" });
      expect((await s.stages()).spec!.hold).toMatchObject({
        code: "spec-sent-back", unit: `${ref.channel}/${ref.series}/${ref.episode}`, stage: "spec", note: "Shorter.", stages: ["timeline", "sheet", "render"], tools: [...SPEC_HELD_TOOLS],
      });
      // The tools' reading is the status', whoever holds the key.
      expect(await specHold({ libraryRoot: s.root, ref })).toEqual((await s.stages()).spec!.hold);

      // Written again by a claim of its own, it is a new attempt, not a new decision.
      await s.make("spec");
      expect(await s.claim("render")).toMatchObject({ reasonCode: "spec-sent-back" });
      await s.decide("approved");
      expect((await s.stages()).spec!.hold).toBeUndefined();
      expect(await specHold({ libraryRoot: s.root, ref })).toBeNull();
      expect(await s.claim("timeline", "agent", true)).toMatchObject({ status: "would-run" });
    });

    it("is held by the newest note, and an approval of an attempt before the one sent back does not free it", async () => {
      const s = await setup(ref);
      const shown = async () => must(await s.svc.takes(ref, PIPELINE)).stages.find(({ stageId }) => stageId === "spec")!.reviewOf!;
      await s.make("spec");
      const first = await shown();
      must(await s.svc.review(ref, PIPELINE, "spec", { decision: "approved", principal: "operator", reviewOf: first }));
      const file = join(s.dir, JOURNAL_RELATIVE_PATH);
      const approval = (await readFile(file, "utf-8")).trim().split("\n").at(-1)!;
      expect(JSON.parse(approval)).toMatchObject({ type: "approval-granted", data: { reviewOf: first } });
      await s.make("spec");
      const second = await shown();
      expect([first.split(":")[0], second.split(":")[0]]).toEqual(["1", "2"]);
      for (const note of ["Shorter.", "Still too long."]) {
        must(await s.svc.review(ref, PIPELINE, "spec", { decision: "rejected", principal: "operator", note, reviewOf: second }));
        expect((await s.stages()).spec!.hold).toMatchObject({ note, message: expect.stringContaining(note) });
      }
      // Decided now on the first attempt, it is refused and records nothing; its old approval, put again, is no decision.
      expect(must(await s.svc.review(ref, PIPELINE, "spec", { decision: "approved", principal: "operator", reviewOf: first }))).toMatchObject({ status: "blocked", reasonCode: "changed" });
      expect((await s.stages()).spec!.hold).toMatchObject({ note: "Still too long." });
      await appendFile(file, `${approval}\n`);
      expect((await s.stages()).spec!.hold).toMatchObject({ note: "Still too long." });
      expect(await s.claim("timeline")).toMatchObject({ reasonCode: "spec-sent-back" });
      must(await s.svc.review(ref, PIPELINE, "spec", { decision: "approved", principal: "operator", reviewOf: second }));
      expect((await s.stages()).spec!.hold).toBeUndefined();
    });

    it("holds, and is a person's to approve, when its pipeline comes to ask no review of it, or to have no such stage", async () => {
      for (const review of ["none", null]) {
        const s = await setup(ref);
        await s.make("spec");
        await s.decide("approved");
        for (const id of Object.keys(STAGES)) await s.make(id);
        await s.decide("rejected");
        const { reviewOf } = (await specHold({ libraryRoot: s.root, ref }))!;
        await s.pipeline(review);
        const status = await s.svc.status(ref, PIPELINE, { principal: "operator" });
        // A journal with a stage the pipeline has no more does not replay: the status says that, as before.
        if (review) {
          expect(must(status)).toMatchObject({ hold: { note: "Shorter.", reviewOf } });
          expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", reviewOf, hold: { reviewOf } });
          expect(await s.claim("render")).toMatchObject({ reasonCode: "spec-sent-back" });
        } else expect(status).toMatchObject({ ok: false, error: { code: "REPLAY_INVALID" } });
        expect(await specHold({ libraryRoot: s.root, ref })).toMatchObject({ reviewOf });
        const approved = must(await s.svc.review(ref, PIPELINE, "spec", { decision: "approved", principal: "operator", reviewOf, sayWhat: true }));
        expect(approved).toMatchObject({ status: "approved" });
        expect(await specHold({ libraryRoot: s.root, ref })).toBeNull();
      }
    });

    it("is not ended by an approval that does not verify, where the key is held; and is by a person's on a clock put back", async () => {
      const s = await setup(ref);
      await s.make("spec");
      await s.decide("approved");
      for (const id of ["pictures", "timeline"]) await s.make(id);
      const file = join(s.dir, JOURNAL_RELATIVE_PATH);
      const lines = async () => (await readFile(file, "utf-8")).trim().split("\n").map((line) => JSON.parse(line));
      const approval = (await lines()).find(({ type }) => type === "approval-granted");
      await s.decide("rejected");
      await appendFile(file, `${JSON.stringify({ ...approval, data: signReceipt({ ...approval.data, at: new Date(Date.now() + 1000).toISOString() }, "another key") })}\n`);
      expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", hold: { code: "spec-sent-back" } });
      expect(await s.claim("sheet")).toMatchObject({ reasonCode: "spec-sent-back" });
      // The rejection signed an hour from now, by the clock of then.
      const ahead = new Date(Date.now() + 3_600_000).toISOString();
      const all = (await lines()).slice(0, -1).map((line) => (line.type === "approval-rejected" ? { ...line, data: signReceipt({ ...line.data, at: ahead }, KEY) } : line));
      await writeFile(file, `${all.map((line) => JSON.stringify(line)).join("\n")}\n`);
      expect((await s.stages()).spec!.hold).toMatchObject({ at: ahead });
      await s.decide("approved");
      expect((await s.stages()).spec!.hold).toBeUndefined();
      expect((await s.stages()).spec!.state).toBe("completed");
    });

    it("lets a stage claimed before it end, and refuses the next claim", async () => {
      const s = await setup(ref);
      await s.make("spec");
      await s.decide("approved");
      for (const id of ["pictures", "timeline", "sheet"]) await s.make(id);
      const { leaseId } = await s.claim("render", "agent");
      await s.decide("rejected");
      expect(await s.complete("render", leaseId!)).toMatchObject({ status: "completed" });
      expect(await s.claim("render", "agent")).toMatchObject({ status: "blocked", reasonCode: "spec-sent-back" });
    });

    it("says of a stage never run what a claim of it is refused for", async () => {
      const s = await setup(ref);
      await s.make("spec");
      await s.decide("approved");
      await s.make("pictures");
      await s.decide("rejected");
      const { timeline } = await s.stages();
      expect(timeline).toMatchObject({ state: "blocked", stateReasonCode: "spec-sent-back" });
      expect(await s.claim("timeline", "agent", true)).toMatchObject({ status: "blocked", reasonCode: "spec-sent-back", reason: timeline!.stateReason });
    });
  });
}

describe("a rejection as its record may be, and a person's to end whatever the pipeline", () => {
  const files: StageEvidence = {
    appliesTo: ({ stageIds }) => stageIds.includes("spec"),
    stages: async () => ({ spec: { state: "completed", reason: "written" } }),
    reviewed: (id) => (id === "spec" ? ["episode-spec.json"] : null),
  };
  const held = async (s: Awaited<ReturnType<typeof setup>>) => specHold({ libraryRoot: s.root, ref: EPISODE });
  const sent = async () => {
    const s = await setup(EPISODE, files);
    await writeFile(join(s.dir, "episode-spec.json"), "{}");
    await s.decide("rejected");
    return s;
  };
  type Data = Record<string, unknown>;
  const kinds: [string, (data: Data) => Data][] = [
    ["at the last instant that can be read", (data) => ({ ...data, at: "8999-12-31T23:59:59.999Z" })],
    ["at a time past any clock's", (data) => ({ ...data, at: "9999-12-31T23:59:59.999Z" })],
    ["at no time a clock gives", (data) => ({ ...data, at: "whenever" })],
    ["on no files", ({ binding: _binding, ...data }) => data],
  ];
  it.each(kinds.flatMap(([what, change]) => (["human", null] as const).map((review) => [what, review ? "with its spec stage" : "with no such stage", review, change] as const)))(
    "made %s, in a pipeline %s: held, approved, sent back again and approved again", async (_what, _where, review, change) => {
      const s = await sent();
      const file = join(s.dir, JOURNAL_RELATIVE_PATH);
      const line = JSON.parse(await readFile(file, "utf-8"));
      await writeFile(file, `${JSON.stringify({ ...line, data: signReceipt(change(line.data) as never, KEY) })}\n`);
      await s.pipeline(review);
      for (const decision of ["approved", "rejected", "approved"] as const) {
        const hold = await held(s);
        expect(hold !== null, `before it is ${decision}`).toBe(decision === "approved");
        // With no `spec` stage a person decides on a spec sent back, and on no other.
        if (!review && decision === "rejected") return;
        const { reviewOf } = hold ?? { reviewOf: undefined };
        const outcome = must(await s.svc.review(EPISODE, PIPELINE, "spec", { decision, principal: "operator", note: "Shorter.", ...(reviewOf ? { reviewOf } : {}) }));
        expect(outcome.status).toBe(decision);
      }
      expect(await held(s)).toBeNull();
    });

  it.each(["skill", "human-or-skill"])("where the stage's review is `%s`, the agent's approval is a request, and holds on", async (review) => {
    const s = await sent();
    await s.pipeline(review);
    expect(must(await s.svc.review(EPISODE, PIPELINE, "spec", { decision: "approved", principal: "agent" }))).toMatchObject({ status: "requested" });
    expect((await s.stages()).spec).toMatchObject({ state: "awaiting_review", review: { state: "requested", origin: "agent" }, hold: { code: "spec-sent-back" } });
    await s.decide("approved");
    expect(await held(s)).toBeNull();
  });
});

describe("how often the unit's journal is read", () => {
  /** The journal's openings while `work` runs, by whichever of Node's readings. */
  const reads = async (work: () => Promise<unknown>) => {
    const { openSync, readFileSync, createReadStream, open } = fs;
    const { readFile: whole, open: handle } = fs.promises;
    let count = 0;
    const counted = <F extends (...args: never[]) => unknown>(real: F): F => ((...args: Parameters<F>) => {
      if (String(args[0]).endsWith(JOURNAL_RELATIVE_PATH)) count += 1;
      return real(...args);
    }) as F;
    Object.assign(fs, { openSync: counted(openSync as never), readFileSync: counted(readFileSync as never), createReadStream: counted(createReadStream as never), open: counted(open as never) });
    Object.assign(fs.promises, { readFile: counted(whole as never), open: counted(handle as never) });
    syncBuiltinESMExports();
    try {
      await work();
    } finally {
      Object.assign(fs, { openSync, readFileSync, createReadStream, open });
      Object.assign(fs.promises, { readFile: whole, open: handle });
      syncBuiltinESMExports();
    }
    return count;
  };

  it.each([["an episode", EPISODE], ["a film's shot", SHOT]] as const)("is as often with the spec of %s sent back as before: the hold is told from what was read", async (_what, ref) => {
    const s = await setup(ref);
    await s.make("spec");
    await s.decide("approved");
    for (const id of Object.keys(STAGES)) await s.make(id);
    const status = () => s.svc.status(ref, PIPELINE);
    const claim = () => s.claim("sheet", "agent", true);
    const before = [await reads(status), await reads(claim)];
    expect(before.every((n) => n > 0)).toBe(true);
    await s.decide("rejected");
    // Refused by the hold, a claim asks no review gate, which reads the journal for itself.
    const after = [await reads(status), await reads(claim)];
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBeLessThanOrEqual(before[1]!);
  });

  it("is once for the status and once for a claim, of a unit whose stages follow its files", async () => {
    const all: StageEvidence = { appliesTo: () => true, stages: async () => ({ spec: { state: "completed", reason: "written" } }), reviewed: (id) => (id === "spec" ? ["episode-spec.json"] : null) };
    const s = await setup(EPISODE, all);
    await writeFile(join(s.dir, "episode-spec.json"), "{}");
    for (const decision of ["approved", "rejected"] as const) {
      await s.decide(decision);
      expect([await reads(() => s.svc.status(EPISODE, PIPELINE)), await reads(() => s.claim("render", "agent", true))], decision).toEqual([1, 1]);
    }
  });
});

describe("the status of an episode whose stages follow its files", () => {
  const evidence = (spec: "completed" | "pending"): StageEvidence => ({
    appliesTo: () => true,
    stages: async () => Object.fromEntries(["spec", ...Object.keys(STAGES)].map((id) => [id, { state: id === "spec" ? spec : "completed" as const, reason: "as its files are" }])),
    reviewed: (id) => (id === "spec" ? ["artifacts/spec.md"] : null),
  });

  it("says what is held, and no longer that nothing is", async () => {
    const s = await setup(EPISODE, evidence("completed"));
    await writeFile(join(s.dir, "artifacts/spec.md"), "one");
    expect((await s.stages()).spec!.hold).toBeUndefined();
    await s.decide("rejected");
    const { spec, render } = await s.stages();
    expect(spec).toMatchObject({ state: "awaiting_review", stateReasonCode: "review", hold: { code: "spec-sent-back", stages: ["timeline", "sheet", "render"] } });
    expect(spec!.stateReason).toContain('"timeline", "sheet", "render", and the tools that build and render are held until a person approves it');
    expect(spec!.stateReason).not.toContain("not held");
    expect(render!.state).toBe("completed");
    // Rewritten, or asked about again: the review stands elsewhere, and what it holds is the same.
    await writeFile(join(s.dir, "artifacts/spec.md"), "two");
    expect((await s.stages()).spec).toMatchObject({ review: { state: "changed", decision: "rejected" }, hold: { note: "Shorter." } });
    must(await s.svc.review(EPISODE, PIPELINE, "spec", { decision: "requested", principal: "agent" }));
    expect((await s.stages()).spec).toMatchObject({ review: { state: "requested" }, hold: { note: "Shorter." } });
    await s.decide("approved");
    expect((await s.stages()).spec!.hold).toBeUndefined();
    // Changed after an approval: held by nothing, as before.
    await writeFile(join(s.dir, "artifacts/spec.md"), "three");
    const changed = (await s.stages()).spec!;
    expect(changed.hold).toBeUndefined();
    expect(changed.stateReason).toContain("the later stages are not held for it");
  });

  it("says it of a spec half rewritten too, which is not to be reviewed yet", async () => {
    const s = await setup(EPISODE, evidence("completed"));
    await writeFile(join(s.dir, "artifacts/spec.md"), "one");
    await s.decide("rejected");
    const half = new ExecutionService({ libraryRoot: s.root, operatorKey: KEY, stageEvidence: evidence("pending") });
    const { stages } = must(await half.status(EPISODE, PIPELINE));
    expect(stages.find(({ stageId }) => stageId === "spec")).toMatchObject({ state: "pending", hold: { code: "spec-sent-back" } });
  });
});
