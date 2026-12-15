// ---------------------------------------------------------------------------
// A claim runs finished work again only when asked to (#235)
// ---------------------------------------------------------------------------
// A claim that named a stage took it whatever state it was in: a completed
// stage, or one waiting for a person's review, was reset and run again, and
// a dry run said `would-run` for a first run, a retry and a rerun alike.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ExecutionService } from "../../../src/execution/service.js";
import type { StageDispatcher } from "../../../src/execution/types.js";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { ok } from "../../../src/result.js";
import { DEFAULT_ENGINE_CONFIG } from "../../../src/engine/types.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PIPELINES = resolve(__dirname, "../../../../pipelines/pipelines");
const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const NIV = "narrated-illustrated-video";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function episode() {
  const root = await mkdtemp(join(tmpdir(), "claim-rerun-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  return { root, dir };
}

const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };

function writer(dir: string): StageDispatcher {
  return {
    dispatch: async (stage) => {
      const file = join(dir, "artifacts", `${stage.definition.id}.md`);
      await writeFile(file, "output");
      return [file];
    },
  };
}

const journalText = (dir: string) => readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8");

describe("a claim on a completed stage (#235)", () => {
  it("is refused unless a rerun is asked for, and writes nothing", async () => {
    const { root, dir } = await episode();
    const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget, dispatcher: writer(dir) });
    expect((await svc.run(REF, NIV, { stage: "brief" })).ok).toBe(true);
    const before = await journalText(dir);

    const claimed = await svc.claim(REF, NIV, { stage: "brief" });
    expect(claimed.ok && claimed.value.status).toBe("blocked");
    expect(claimed.ok && claimed.value.reasonCode).toBe("completed");
    const dry = await svc.claim(REF, NIV, { stage: "brief", dryRun: true });
    expect(dry.ok && dry.value.status).toBe("blocked");
    expect(dry.ok && dry.value.reason).toBe(claimed.ok && claimed.value.reason);
    const ran = await svc.run(REF, NIV, { stage: "brief" });
    expect(ran.ok && ran.value.status).toBe("blocked");
    expect(await journalText(dir)).toBe(before);

    const dryRerun = await svc.claim(REF, NIV, { stage: "brief", dryRun: true, rerun: true });
    expect(dryRerun.ok && dryRerun.value.status).toBe("would-run");
    expect(dryRerun.ok && dryRerun.value.claimKind).toBe("rerun");
    const rerun = await svc.claim(REF, NIV, { stage: "brief", rerun: true });
    expect(rerun.ok && rerun.value.status).toBe("claimed");
    expect(rerun.ok && rerun.value.claimKind).toBe("rerun");
    expect(rerun.ok && rerun.value.attemptNumber).toBe(2);
  });

  it("is refused on a stage that waits for a person's review", async () => {
    const { root, dir } = await episode();
    const pipelines = await reviewChainPipeline(roots);
    const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: pipelines, budget, dispatcher: writer(dir) });
    await svc.run(REF, "review-chain", { stage: "upstream" });
    const gated = await svc.run(REF, "review-chain", { stage: "gated" });
    expect(gated.ok && gated.value.status).toBe("awaiting_review");

    const claimed = await svc.claim(REF, "review-chain", { stage: "gated" });
    expect(claimed.ok && claimed.value.status).toBe("blocked");
    expect(claimed.ok && claimed.value.reasonCode).toBe("completed");
    expect(claimed.ok && claimed.value.reason).toMatch(/review/);
  });

  it("says a first run and a retry for what they are", async () => {
    const { root, dir } = await episode();
    const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget, dispatcher: writer(dir) });
    const first = await svc.claim(REF, NIV, { stage: "brief", dryRun: true });
    expect(first.ok && first.value.claimKind).toBe("first");
    const claimed = await svc.claim(REF, NIV, { stage: "brief" });
    if (!claimed.ok) throw new Error("claim failed");
    await svc.complete(REF, NIV, "brief", { leaseId: claimed.value.leaseId, failed: true, error: "it broke" });
    const retry = await svc.claim(REF, NIV, { stage: "brief", dryRun: true });
    expect(retry.ok && retry.value.claimKind).toBe("retry");
  });
});

describe("status says what a claim would be (#235)", () => {
  it("names a first run, a retry and a rerun, and a failed stage at its retry limit", async () => {
    const { root, dir } = await episode();
    let fail = false;
    const svc = new ExecutionService({
      libraryRoot: root, builtinPipelines: PIPELINES, budget,
      dispatcher: { dispatch: async (stage, ctx) => {
        if (fail) throw new Error("the renderer died");
        return writer(dir).dispatch(stage, ctx);
      } },
    });
    const stage = async (id: string) => {
      const status = await svc.status(REF, NIV);
      if (!status.ok) throw new Error(JSON.stringify(status.error));
      return status.value.stages.find((s) => s.stageId === id)!;
    };

    expect((await stage("brief")).claimKind).toBe("first");
    await svc.run(REF, NIV, { stage: "brief" });
    expect((await stage("brief")).claimKind).toBe("rerun");

    fail = true;
    await svc.run(REF, NIV, { stage: "brief", rerun: true });
    const failed = await stage("brief");
    expect(failed.state).toBe("failed");
    expect(failed.claimKind).toBe("retry");
    expect(failed).not.toHaveProperty("stateReasonCode");
    for (let i = 1; i < DEFAULT_ENGINE_CONFIG.maxAttempts; i++) await svc.run(REF, NIV, { stage: "brief" });
    const spent = await stage("brief");
    expect(spent.state).toBe("failed");
    expect(spent.stateReasonCode).toBe("retry-limit");
    expect(spent.stateReason).toMatch(/retry limit/);
  });
});

describe("a claim on a stale stage (#235)", () => {
  it("is refused as stale, as status says it, and runs when a rerun is asked for", async () => {
    const { root, dir } = await episode();
    const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget, dispatcher: writer(dir) });
    expect((await svc.run(REF, NIV, { stage: "brief" })).ok).toBe(true);
    await appendJournalEvent(dir, {
      type: "staleness-marked", actor: "runtime", episode: REF,
      data: { stageId: "source", trigger: "source", affected: [{ stageId: "brief", path: ["source", "brief"] }] },
    });
    const status = await svc.status(REF, NIV);
    const brief = status.ok ? status.value.stages.find((s) => s.stageId === "brief")! : null;
    expect(brief).toMatchObject({ state: "stale", stateReasonCode: "stale", claimKind: "rerun" });

    const claimed = await svc.claim(REF, NIV, { stage: "brief", dryRun: true });
    expect(claimed.ok && claimed.value).toMatchObject({ status: "blocked", reasonCode: "stale" });
    expect(claimed.ok && claimed.value.reason).toMatch(/rerun/);
    const rerun = await svc.claim(REF, NIV, { stage: "brief", rerun: true, dryRun: true });
    expect(rerun.ok && rerun.value.status).toBe("would-run");
  });
});

