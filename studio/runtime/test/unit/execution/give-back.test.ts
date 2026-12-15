// ---------------------------------------------------------------------------
// A claim given back is not a failure (#237)
// ---------------------------------------------------------------------------
// The only way to give a claim back was to complete the stage as failed,
// which counted toward its retry limit: a stage a person took and gave back
// three times could no longer be started, though no work on it had failed.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ExecutionService } from "../../../src/execution/service.js";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { err, ok } from "../../../src/result.js";
import { DEFAULT_ENGINE_CONFIG } from "../../../src/engine/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PIPELINES = resolve(__dirname, "../../../../pipelines/pipelines");
const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const NIV = "narrated-illustrated-video";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "give-back-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  return { dir, svc: new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget }) };
}

async function brief(svc: ExecutionService) {
  const status = await svc.status(REF, NIV);
  if (!status.ok) throw new Error(JSON.stringify(status.error));
  return status.value.stages.find((s) => s.stageId === "brief")!;
}

describe("giving a claim back (#237)", () => {
  it("does not count toward the retry limit, and leaves the stage as it was before the claim", async () => {
    const { dir, svc } = await setup();
    for (let i = 0; i < DEFAULT_ENGINE_CONFIG.maxAttempts + 1; i++) {
      const claimed = await svc.claim(REF, NIV, { stage: "brief" });
      expect(claimed.ok && claimed.value.status).toBe("claimed");
      if (!claimed.ok) return;
      const given = await svc.complete(REF, NIV, "brief", { leaseId: claimed.value.leaseId, released: true, reason: "changed my mind" });
      expect(given.ok && given.value.status).toBe("released");
      const stage = await brief(svc);
      expect(stage.state).toBe("runnable");
      expect(stage.lease.state).toBe("none");
    }
    const again = await svc.claim(REF, NIV, { stage: "brief" });
    expect(again.ok && again.value.status).toBe("claimed");

    const events = parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"));
    expect(events.filter((e) => e.type === "stage-failed")).toEqual([]);
    const released = events.filter((e) => e.type === "stage-released");
    expect(released).toHaveLength(DEFAULT_ENGINE_CONFIG.maxAttempts + 1);
    expect(released[0]!.data).toMatchObject({ stageId: "brief", attemptNumber: 1, reason: "changed my mind" });
  });

  it("leaves a completed stage completed when its rerun is given back", async () => {
    const { dir, svc } = await setup();
    const first = await svc.claim(REF, NIV, { stage: "brief" });
    if (!first.ok) throw new Error("claim failed");
    await writeFile(join(dir, "artifacts", "brief.md"), "# Brief\n");
    await svc.complete(REF, NIV, "brief", { leaseId: first.value.leaseId, outputs: ["artifacts/brief.md"] });
    const rerun = await svc.claim(REF, NIV, { stage: "brief", rerun: true });
    if (!rerun.ok) throw new Error("rerun failed");
    await svc.complete(REF, NIV, "brief", { leaseId: rerun.value.leaseId, released: true });

    const stage = await brief(svc);
    expect(stage.state).toBe("completed");
    expect(stage.outputArtifacts).toEqual(["artifacts/brief.md"]);
    expect(stage.take?.attemptNumber).toBe(1);
  });

  it("passes over given-back claims of a stage that failed below its limit, however many (#237)", async () => {
    const { svc } = await setup();
    for (let i = 0; i < DEFAULT_ENGINE_CONFIG.maxAttempts - 1; i++) {
      const claimed = await svc.claim(REF, NIV, { stage: "brief" });
      if (!claimed.ok || claimed.value.status !== "claimed") throw new Error(`claim ${i} failed`);
      await svc.complete(REF, NIV, "brief", { leaseId: claimed.value.leaseId, failed: true, error: "it broke" });
    }
    for (let i = 0; i < DEFAULT_ENGINE_CONFIG.maxAttempts + 1; i++) {
      const claimed = await svc.claim(REF, NIV, { stage: "brief" });
      expect(claimed.ok && claimed.value.status).toBe("claimed");
      if (!claimed.ok) return;
      await svc.complete(REF, NIV, "brief", { leaseId: claimed.value.leaseId, released: true });
      const stage = await brief(svc);
      expect(stage.status).toBe("failed");
      expect(stage.stateReasonCode).toBeUndefined();
      expect(stage.claimKind).toBe("retry");
    }
    const again = await svc.claim(REF, NIV, { stage: "brief" });
    expect(again.ok && again.value.status).toBe("claimed");
  });

  it("calls a claim after a given-back first claim a first run, not a retry (#237)", async () => {
    const { svc } = await setup();
    const claimed = await svc.claim(REF, NIV, { stage: "brief" });
    if (!claimed.ok) throw new Error("claim failed");
    await svc.complete(REF, NIV, "brief", { leaseId: claimed.value.leaseId, released: true });
    expect((await brief(svc)).claimKind).toBe("first");
    const dry = await svc.claim(REF, NIV, { stage: "brief", dryRun: true });
    expect(dry.ok && dry.value.claimKind).toBe("first");
  });

  it("gives back a claim only to its holder: a release that names no lease is refused (#237)", async () => {
    const { svc } = await setup();
    const claimed = await svc.claim(REF, NIV, { stage: "brief" });
    if (!claimed.ok) throw new Error("claim failed");
    const anonymous = await svc.complete(REF, NIV, "brief", { released: true });
    expect(anonymous.ok && anonymous.value.status).toBe("blocked");
    expect(anonymous.ok && anonymous.value.reason).toMatch(/leaseId/);
    expect((await brief(svc)).state).toBe("running");
  });

  it("refuses to give back a claim that is not the open one", async () => {
    const { svc } = await setup();
    const claimed = await svc.claim(REF, NIV, { stage: "brief" });
    if (!claimed.ok) throw new Error("claim failed");
    const wrong = await svc.complete(REF, NIV, "brief", { leaseId: "not-the-lease", released: true });
    expect(wrong.ok && wrong.value.status).toBe("blocked");
    expect((await brief(svc)).state).toBe("running");
  });

  it("says of a failed stage the budget would refuse what its claim says: budget", async () => {
    const root = await mkdtemp(join(tmpdir(), "give-back-"));
    roots.push(root);
    await mkdir(join(root, REF.channel, "series", REF.series, "episodes", REF.episode, "artifacts"), { recursive: true });
    let open = true;
    const guard = {
      maySpend: async () => open ? ok({ reserveId: "r", estimatedCost: 0 }) : err({ code: "OVER_BUDGET", message: "the episode's budget is spent" }),
    };
    const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget: guard });
    const claimed = await svc.claim(REF, NIV, { stage: "brief" });
    if (!claimed.ok || claimed.value.status !== "claimed") throw new Error("claim failed");
    await svc.complete(REF, NIV, "brief", { leaseId: claimed.value.leaseId, failed: true, error: "it broke" });
    open = false;

    const dry = await svc.claim(REF, NIV, { stage: "brief", dryRun: true });
    expect(dry.ok && dry.value).toMatchObject({ status: "blocked", reasonCode: "budget" });
    const stage = await brief(svc);
    expect(stage.state).toBe("failed");
    expect(stage.stateReasonCode).toBe("budget");
  });
});

