// ---------------------------------------------------------------------------
// A stage's status says who accepts it (ADR-0126)
// ---------------------------------------------------------------------------
// The status said who may take a stage (`attended`) and, once it had run, that
// it waited for a review. Whose acceptance it would need was nowhere before
// then. Here every pipeline the studio ships is performed, stage by stage, in
// a scratch library, and what the status said of each is held against what
// its completion and its approvals came to.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ExecutionService } from "../../../src/execution/service.js";
import type { StageEvidence, StageStatusReport } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";

const PIPELINES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../pipelines/pipelines");
const REF = { channel: "a-channel", series: "a-series", episode: "an-episode" };
const KEY = "test-operator-key";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function library(builtinPipelines: string, stageEvidence?: StageEvidence) {
  const root = await mkdtemp(join(tmpdir(), "acceptance-"));
  roots.push(root);
  const dir = episodePath(root, REF.channel, REF.series, REF.episode);
  await mkdir(dir, { recursive: true });
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines, operatorKey: KEY, review: new JournalReviewGate(KEY),
    budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
    ...(stageEvidence ? { stageEvidence } : {}),
  });
  const stages = async (pipeline: string): Promise<StageStatusReport[]> => {
    const status = await svc.status(REF, pipeline);
    if (!status.ok) throw new Error(status.error.message);
    return status.value.stages;
  };
  const stage = async (pipeline: string, id: string) => (await stages(pipeline)).find((s) => s.stageId === id)!;
  /** Perform a stage with the agent's credential, taken for it by the operator where only they may take it. */
  const perform = async (pipeline: string, { stageId, produces, attended }: StageStatusReport) => {
    const claim = await svc.claim(REF, pipeline, attended ? { stage: stageId, principal: "operator", forAgent: true } : { stage: stageId });
    if (!claim.ok || claim.value.status !== "claimed") throw new Error(`${pipeline} ${stageId}: ${JSON.stringify(claim)}`);
    // Named apart from what is declared: a declaration is answered by its kind, and no contract's own check is in question here.
    const outputs = produces.map((label, i) => join("artifacts", label.endsWith("/") ? join(`${stageId}-${i}`, "one.png") : `${stageId}-${i}-${label}`));
    for (const file of outputs) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), "{}");
    }
    const done = await svc.complete(REF, pipeline, stageId, { outputs });
    if (!done.ok) throw new Error(done.error.message);
    return done.value;
  };
  const approve = async (pipeline: string, stageId: string, principal: "operator" | "agent") => {
    const out = await svc.review(REF, pipeline, stageId, { decision: "approved", principal });
    if (!out.ok) throw new Error(out.error.message);
    return out.value.status;
  };
  return { svc, dir, stages, stage, perform, approve };
}

const shipped = (await readdir(PIPELINES)).filter((name) => name.endsWith(".yaml")).map((name) => name.replace(/\.yaml$/, ""));

describe("who accepts a stage, in every pipeline the studio ships", () => {
  it.each(shipped)("%s: what the status says is what completing each stage comes to", async (pipeline) => {
    const it = await library(PIPELINES);
    const before = await it.stages(pipeline);
    expect(before.length).toBeGreaterThan(0);

    const left = new Map(before.map((s) => [s.stageId, s]));
    while (left.size > 0) {
      const next = [...left.values()].find((s) => s.dependsOn.every((id) => !left.has(id)))!;
      left.delete(next.stageId);
      const said = next.acceptance;
      expect(["nobody", "person"], next.stageId).toContain(said.by);

      const done = await it.perform(pipeline, next);
      const after = await it.stage(pipeline, next.stageId);
      expect(after.acceptance, next.stageId).toEqual(said);
      if (said.by === "nobody") {
        expect([done.status, after.state], next.stageId).toEqual(["completed", "completed"]);
        continue;
      }
      expect([done.status, after.state], next.stageId).toEqual(["awaiting_review", "awaiting_review"]);
      // The agent's approval is a request: the stage waits as it did.
      expect(await it.approve(pipeline, next.stageId, "agent"), next.stageId).toBe("requested");
      expect((await it.stage(pipeline, next.stageId)).state, next.stageId).toBe("awaiting_review");
      expect(await it.approve(pipeline, next.stageId, "operator"), next.stageId).toBe("approved");
      expect(await it.stage(pipeline, next.stageId), next.stageId).toMatchObject({ state: "completed", acceptance: said });
    }
  });
});

/** Pipelines of stages that depend on nothing, each with the review it names; "attended none" is one a person has to take. */
async function pipelines(all: Record<string, Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "acceptance-pipelines-"));
  roots.push(dir);
  for (const [id, stages] of Object.entries(all)) {
    await writeFile(join(dir, `${id}.yaml`), JSON.stringify({
      pipeline: {
        id, version: "1.0.0",
        stages: Object.entries(stages).map(([stage, asks]) => ({
          id: stage, name: stage, type: "editorial", inputs: [], depends_on: [],
          outputs: [{ contract: `${stage}.md`, version: "1.0.0" }], gates: { autopilot: !asks.startsWith("attended "), review: asks.replace("attended ", ""), retry_on_failure: 0 },
        })),
      },
    }));
  }
  return dir;
}

describe("the reviews no shipped pipeline asks for", () => {
  it.each(["skill", "human-or-skill"])("%s: the agent's approval accepts it, and the status says so", async (review) => {
    const it = await library(await pipelines({ one: { reviewed: review } }));
    const before = await it.stage("one", "reviewed");
    expect(before.acceptance).toEqual({ by: "agent" });
    expect((await it.perform("one", before)).status).toBe("awaiting_review");
    expect(await it.approve("one", "reviewed", "agent")).toBe("approved");
    expect(await it.stage("one", "reviewed")).toMatchObject({ state: "completed", acceptance: { by: "agent" } });
  });

  it("auto: no approval satisfies it, not even a person's, and the status claims none does", async () => {
    const it = await library(await pipelines({ one: { reviewed: "auto" } }));
    const before = await it.stage("one", "reviewed");
    expect(before.acceptance).toEqual({ by: "unknown" });
    await it.perform("one", before);
    await it.approve("one", "reviewed", "operator");
    expect(await it.stage("one", "reviewed")).toMatchObject({ state: "awaiting_review", acceptance: { by: "unknown" } });
  });
});

describe("who may do a stage and who accepts it", () => {
  it("are told apart: one only a person may take is done when its work is done", async () => {
    const it = await library(await pipelines({ one: { taken: "attended none", both: "attended human", neither: "none" } }));
    expect((await it.stages("one")).map((s) => [s.stageId, s.attended, s.acceptance])).toEqual([
      ["taken", true, { by: "nobody" }], ["both", true, { by: "person" }], ["neither", undefined, { by: "nobody" }],
    ]);
    expect((await it.perform("one", await it.stage("one", "taken"))).status).toBe("completed");
  });
});

describe("a person's rejection where the agent's approval is enough", () => {
  it("is answered by the agent's next approval, and the stage completes", async () => {
    const it = await library(await pipelines({ one: { reviewed: "skill" } }));
    await it.perform("one", await it.stage("one", "reviewed"));
    await it.svc.review(REF, "one", "reviewed", { decision: "rejected", principal: "operator", note: "Shorter." });
    expect(await it.stage("one", "reviewed")).toMatchObject({ state: "awaiting_review", acceptance: { by: "agent" } });
    expect(await it.approve("one", "reviewed", "agent")).toBe("approved");
    expect(await it.stage("one", "reviewed")).toMatchObject({ state: "completed", acceptance: { by: "agent" } });
  });
});

describe("a spec a person sent back (ADR-0107)", () => {
  it("makes no other stage a person's", async () => {
    const it = await library(await pipelines({ one: { spec: "human", plain: "none", skilled: "skill", taken: "attended none" } }));
    await it.perform("one", await it.stage("one", "spec"));
    await it.svc.review(REF, "one", "spec", { decision: "rejected", principal: "operator", note: "Shorter." });
    const stages = await it.stages("one");
    expect(stages.find((s) => s.stageId === "spec")!.hold).toBeDefined();
    expect(stages.map((s) => [s.stageId, s.acceptance.by])).toEqual([["spec", "person"], ["plain", "nobody"], ["skilled", "agent"], ["taken", "nobody"]]);
  });

  it("is a person's to accept, whatever the pipeline asks of it since", async () => {
    const it = await library(await pipelines({ asks: { spec: "human" }, "asks-nobody": { spec: "none" } }));
    expect((await it.stage("asks-nobody", "spec")).acceptance).toEqual({ by: "nobody" });
    await it.perform("asks", await it.stage("asks", "spec"));
    await it.svc.review(REF, "asks", "spec", { decision: "rejected", principal: "operator", note: "Shorter." });

    expect(await it.stage("asks-nobody", "spec")).toMatchObject({ state: "awaiting_review", acceptance: { by: "person" } });
    expect(await it.approve("asks-nobody", "spec", "agent")).toBe("requested");
    expect((await it.stage("asks-nobody", "spec")).state).toBe("awaiting_review");
    expect(await it.approve("asks-nobody", "spec", "operator")).toBe("approved");
    // Accepted, and nothing holds it: the pipeline asks for no review again.
    expect(await it.stage("asks-nobody", "spec")).toMatchObject({ state: "completed", acceptance: { by: "nobody" } });
  });
});

describe("a unit whose stages follow its files", () => {
  const evidence: StageEvidence = {
    appliesTo: () => true,
    stages: async () => ({ spec: { state: "completed", reason: "written" }, plain: { state: "completed", reason: "made" }, checked: { state: "completed", reason: "passed" } }),
    reviewed: (stageId) => (stageId === "spec" ? ["spec.md"] : null),
    acceptance: ({ stageId }) => (stageId === "checked" ? { by: "rule", rule: "a-rule@1.0.0" } : { by: "files" }),
  };

  it("says what its files' reader does of each stage, and not the review its manifest declares", async () => {
    const it = await library(await pipelines({ one: { plain: "human", checked: "human" } }), evidence);
    expect((await it.stages("one")).map((s) => [s.stageId, s.state, s.acceptance])).toEqual([
      ["plain", "completed", { by: "files" }], ["checked", "completed", { by: "rule", rule: "a-rule@1.0.0" }],
    ]);
  });

  it("says its spec follows its files until someone asks for a review, and is a person's from then on", async () => {
    const it = await library(await pipelines({ one: { spec: "human" } }), evidence);
    await writeFile(join(it.dir, "spec.md"), "one");
    expect(await it.stage("one", "spec")).toMatchObject({ state: "completed", acceptance: { by: "files" } });
    expect(await it.approve("one", "spec", "agent")).toBe("requested");
    expect(await it.stage("one", "spec")).toMatchObject({ state: "awaiting_review", acceptance: { by: "person" } });
    expect(await it.approve("one", "spec", "operator")).toBe("approved");
    expect(await it.stage("one", "spec")).toMatchObject({ state: "completed", acceptance: { by: "person" } });
  });

  it("says a spec sent back is a person's, whatever its pipeline asks of it, and no other stage is", async () => {
    const it = await library(await pipelines({ asks: { spec: "human", plain: "human" }, "asks-nobody": { spec: "none", plain: "none" }, "asks-skill": { spec: "skill", plain: "skill" } }), evidence);
    await writeFile(join(it.dir, "spec.md"), "one");
    const sent = await it.svc.review(REF, "asks", "spec", { decision: "rejected", principal: "operator", note: "Shorter." });
    expect(sent.ok && sent.value.status).toBe("rejected");
    for (const pipeline of ["asks", "asks-nobody", "asks-skill"]) {
      expect((await it.stages(pipeline)).map((s) => [s.stageId, s.state, s.acceptance]), pipeline).toEqual([
        ["spec", "awaiting_review", { by: "person" }], ["plain", "completed", { by: "files" }],
      ]);
    }
  });
});
