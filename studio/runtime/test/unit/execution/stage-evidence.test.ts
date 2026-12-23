import { afterEach, describe, expect, it } from "vitest";
import { appendFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionService } from "../../../src/execution/service.js";
import type { StageEvidence } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

/**
 * An episode whose stages follow its files (avg-qwc): status reads them from
 * the injected evidence. Other episodes, and claims, keep the journal.
 */

const REF = { channel: "dentro-i-versi", series: "short", episode: "san-martino" };
const OTHER = { channel: "dentro-i-versi", series: "short", episode: "explainer" };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function setup(evidence?: StageEvidence, operatorKey: string | null = "test-operator-key") {
  const root = await mkdtemp(join(tmpdir(), "exec-evidence-"));
  roots.push(root);
  for (const ref of [REF, OTHER]) await mkdir(join(root, ref.channel, "series", ref.series, "episodes", ref.episode), { recursive: true });
  const pipelines = await reviewChainPipeline(roots);
  const svc = new ExecutionService({
    libraryRoot: root,
    builtinPipelines: pipelines,
    budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
    operatorKey,
    ...(evidence ? { stageEvidence: evidence } : {}),
  });
  const serviceWith = (key: string | null) => new ExecutionService({
    libraryRoot: root, builtinPipelines: pipelines, budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
    operatorKey: key, ...(evidence ? { stageEvidence: evidence } : {}),
  });
  return { root, svc, serviceWith };
}

/** The episode REF follows its files: upstream done, gated awaiting the operator, the rest not said. */
const evidence: StageEvidence = {
  appliesTo: ({ ref, stageIds }) => ref.episode === REF.episode && stageIds.includes("upstream"),
  stages: async ({ operatorKey }) => ({
    upstream: { state: "completed", reason: `made (key ${operatorKey ? "held" : "absent"})` },
    gated: { state: "awaiting_review", reason: "the operator reads it" },
  }),
};

describe("an episode whose stages follow its files", () => {
  it("reports each stage as its files stand, with the operator key passed on", async () => {
    const { svc } = await setup(evidence);
    const status = await svc.status(REF, "review-chain");
    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.value.source).toBe("files");
    const by = Object.fromEntries(status.value.stages.map((s) => [s.stageId, s]));
    expect(by.upstream).toMatchObject({ state: "completed", status: "completed", stateReason: "made (key held)", dependenciesMet: true });
    expect(by.gated).toMatchObject({ state: "awaiting_review", status: "completed", stateReason: "the operator reads it" });
    expect(by.downstream).toMatchObject({ state: "pending", status: "pending", dependenciesMet: false, stateReason: "the episode's files say nothing about this stage" });
  });

  it("leaves other episodes, and a service without evidence, on the journal", async () => {
    const { svc } = await setup(evidence);
    const other = await svc.status(OTHER, "review-chain");
    expect(other.ok && other.value.source).toBeUndefined();
    expect(other.ok && other.value.stages.find((s) => s.stageId === "upstream")!.state).toBe("runnable");
    const plain = (await setup()).svc;
    const status = await plain.status(REF, "review-chain");
    expect(status.ok && status.value.stages.find((s) => s.stageId === "upstream")!.state).toBe("runnable");
  });

  it("says the files cannot be read rather than guessing", async () => {
    const { svc } = await setup({ appliesTo: () => true, stages: async () => { throw new Error("bad spec"); } });
    const status = await svc.status(REF, "review-chain");
    expect(!status.ok && status.error.code).toBe("EVIDENCE_UNREADABLE");
  });
});

describe("a decision on a stage of files (ADR-0099)", () => {
  /** `gated` declares a person's review: its file is made, and what is decided on it is kept in the journal. */
  const reviewed: StageEvidence = {
    appliesTo: () => true,
    stages: async () => ({ upstream: { state: "completed", reason: "made" }, gated: { state: "completed", reason: "written" }, downstream: { state: "completed", reason: "made" } }),
    reviewed: (stageId) => (stageId === "gated" ? ["spec.json"] : null),
  };
  async function decided(decision: "approved" | "rejected" | null = "approved") {
    const it = await setup(reviewed);
    const dir = join(it.root, REF.channel, "series", REF.series, "episodes", REF.episode);
    await writeFile(join(dir, "spec.json"), "one");
    if (decision) {
      const out = await it.svc.review(REF, "review-chain", "gated", { decision, principal: "operator", note: "read" });
      expect(out.ok && out.value.status).toBe(decision);
    }
    const journal = join(dir, "journal", "events.jsonl");
    const gated = async (svc = it.svc) => {
      const status = await svc.status(REF, "review-chain");
      if (!status.ok) throw new Error(status.error.message);
      return Object.fromEntries(status.value.stages.map((s) => [s.stageId, s])) as Record<string, (typeof status.value.stages)[number]>;
    };
    return { ...it, dir, journal, gated };
  }

  it("marks nothing stale: what follows a changed file is read from the files", async () => {
    const { journal } = await decided();
    expect((await readFile(journal, "utf-8")).trim().split("\n").map((line) => JSON.parse(line).type)).toEqual(["approval-granted"]);
  });

  it("is told from a decision that does not hold for another reason, and from one this reader cannot verify", async () => {
    const { journal, gated, serviceWith } = await decided();
    expect((await gated(serviceWith(null))).gated).toMatchObject({ state: "awaiting_review", review: { state: "unverifiable" } });
    expect((await gated(serviceWith("another-key"))).gated!.review).toMatchObject({ state: "invalid", reason: expect.stringContaining("signature") });
    // A line written by hand: no signature, whatever it says of itself.
    const line = JSON.parse((await readFile(journal, "utf-8")).trim());
    delete line.data.signature;
    await appendFile(journal, `${JSON.stringify(line)}\n`);
    expect((await gated()).gated).toMatchObject({ state: "awaiting_review", stateReasonCode: "review", review: { state: "invalid" } });
  });

  it("signed for another episode is none of this one's, even on the same bytes", async () => {
    const { journal, gated } = await decided();
    const line = JSON.parse((await readFile(journal, "utf-8")).trim());
    line.data.episode = "dentro-i-versi/short/explainer";
    await writeFile(journal, `${JSON.stringify(line)}\n`);
    expect((await gated()).gated!.review!.state).toBe("invalid");
  });

  it("is not guessed from a journal that cannot be read, nor taken into one", async () => {
    const { svc, journal, gated } = await decided();
    await appendFile(journal, "{ half a line\n");
    expect((await gated()).gated).toMatchObject({ state: "awaiting_review", review: { state: "invalid", files: [] } });
    const out = await svc.review(REF, "review-chain", "gated", { decision: "approved", principal: "operator" });
    expect(!out.ok && out.error.code).toBe("JOURNAL_UNREADABLE");
  });

  it("leaves a stage nobody decided on as its files show it, and one with no review without one", async () => {
    const { gated } = await decided(null);
    const stages = await gated();
    expect(stages.gated).toMatchObject({ state: "completed", stateReason: "written", review: { state: "unreviewed" } });
    expect([stages.upstream!.review, stages.downstream!.dependenciesMet]).toEqual([undefined, true]);
  });
});
