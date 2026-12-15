// ---------------------------------------------------------------------------
// A decision says what it is about (#215)
// ---------------------------------------------------------------------------
// A person's approval was signed on the files as they were when it arrived,
// not as they were when the person read them: between the reading and the
// press, the agent could write the file again, or another attempt become the
// stage's take, and the signature went on content nobody had seen. The status
// and the takes' listing now name what a review is about in one value,
// `reviewOf`; a decision sends it back, and the service compares it with what
// it is about to sign, under the stage's lock.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionService } from "../../../src/execution/service.js";
import type { StageDispatcher } from "../../../src/execution/types.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { verifyReceipt } from "@studio/contracts/src/receipt.mjs";

const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const KEY = "operator-key-for-tests";
const PIPELINE = "review-chain";
const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (r) => {
    await chmodTree(r).catch(() => undefined); // kept candidates are read-only
    await rm(r, { recursive: true, force: true });
  }));
});

async function chmodTree(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) await chmodTree(p);
    else await chmod(p, 0o644);
  }
}

/** Writes `artifacts/<stage>.md` holding "take <n>", so each attempt's bytes differ. */
function writer(dir: string): StageDispatcher {
  const counts = new Map<string, number>();
  return {
    dispatch: async (stage) => {
      const id = stage.definition.id;
      const n = (counts.get(id) ?? 0) + 1;
      counts.set(id, n);
      const file = join(dir, "artifacts", `${id}.md`);
      await writeFile(file, `take ${n}`);
      return [file];
    },
  };
}

/** `gated` (human review) waiting for its review, on take 1. */
async function waiting() {
  const root = await mkdtemp(join(tmpdir(), "review-of-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: await reviewChainPipeline(roots),
    dispatcher: writer(dir), budget, review: new JournalReviewGate(KEY), operatorKey: KEY,
  });
  await svc.run(REF, PIPELINE, { stage: "upstream" });
  const done = await svc.run(REF, PIPELINE, { stage: "gated" });
  if (!done.ok || done.value.status !== "awaiting_review") throw new Error(`setup: ${JSON.stringify(done)}`);
  return { svc, dir };
}

async function shown(svc: ExecutionService): Promise<string | undefined> {
  const status = await svc.status(REF, PIPELINE, { principal: "operator" });
  if (!status.ok) throw new Error(JSON.stringify(status.error));
  return status.value.stages.find((s) => s.stageId === "gated")!.reviewOf;
}

/**
 * The agent writes the take's file again. Its time is put a little ahead: an
 * edit made within the same instant as the take's record is not seen by the
 * status's quick reading (#232), only by `review()`, which hashes every file.
 */
async function rewrite(dir: string, text: string) {
  const file = join(dir, "artifacts", "gated.md");
  await writeFile(file, text);
  const later = new Date(Date.now() + 5_000);
  await utimes(file, later, later);
}

async function journal(dir: string) {
  return parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { strict: true });
}

describe("what a review is about (#215)", () => {
  it("is named by the status and by the takes' listing, as one value", async () => {
    const { svc } = await waiting();
    const fromStatus = await shown(svc);
    expect(fromStatus).toMatch(/^1:[0-9a-f]{64}$/);
    const takes = await svc.takes(REF, PIPELINE);
    if (!takes.ok) throw new Error(JSON.stringify(takes.error));
    expect(takes.value.stages.find((s) => s.stageId === "gated")!.reviewOf).toBe(fromStatus);
    // A stage that declares no review is about nothing to decide.
    const status = await svc.status(REF, PIPELINE);
    expect(status.ok && status.value.stages.find((s) => s.stageId === "upstream")!.reviewOf).toBeUndefined();
  });

  for (const decision of ["approved", "rejected"] as const) {
    it(`refuses ${decision === "approved" ? "an approval" : "a rejection"} of files written again since they were shown, and writes nothing`, async () => {
      const { svc, dir } = await waiting();
      const seen = await shown(svc);
      await rewrite(dir, "written again by the agent");
      const before = await journal(dir);

      const out = await svc.review(REF, PIPELINE, "gated", {
        decision, principal: "operator", reviewOf: seen, ...(decision === "rejected" ? { note: "too dark" } : {}),
      });

      expect(out.ok && out.value.status).toBe("blocked");
      expect(out.ok && out.value.reasonCode).toBe("changed");
      expect(out.ok && out.value.reason).toMatch(/changed since it was shown/);
      // What is there now, which the status now names too.
      const now = await shown(svc);
      expect(now).not.toBe(seen);
      expect(out.ok && out.value.reviewOf).toBe(now);
      expect(out.ok && out.value.attemptNumber).toBe(1);
      expect(await journal(dir)).toEqual(before);

      // Named as it is now, the decision is signed, and says what it was about.
      const again = await svc.review(REF, PIPELINE, "gated", {
        decision, principal: "operator", reviewOf: now, ...(decision === "rejected" ? { note: "too dark" } : {}),
      });
      expect(again.ok && again.value.status).toBe(decision);
      const record = (await journal(dir)).filter((e) => e.type === (decision === "approved" ? "approval-granted" : "approval-rejected")).at(-1)!;
      expect((record.data as { reviewOf?: string }).reviewOf).toBe(now);
      expect(verifyReceipt(record.data as object, KEY)).toBe(true);
    });
  }

  it("refuses an approval of take 1 once another attempt is the stage's take", async () => {
    const { svc, dir } = await waiting();
    const seen = await shown(svc);
    const rerun = await svc.run(REF, PIPELINE, { stage: "gated", rerun: true });
    expect(rerun.ok && rerun.value.status).toBe("awaiting_review");
    const before = await journal(dir);

    const out = await svc.review(REF, PIPELINE, "gated", { decision: "approved", principal: "operator", reviewOf: seen });

    expect(out.ok && out.value.status).toBe("blocked");
    expect(out.ok && out.value.reasonCode).toBe("changed");
    expect(out.ok && out.value.attemptNumber).toBe(2);
    expect(out.ok && out.value.reviewOf).toMatch(/^2:/);
    expect(await journal(dir)).toEqual(before);
  });

  it("keeps today's decision for a caller that names nothing, and records that it named nothing", async () => {
    const { svc, dir } = await waiting();
    await rewrite(dir, "written again by the agent");
    const out = await svc.review(REF, PIPELINE, "gated", { decision: "approved", principal: "operator" });
    expect(out.ok && out.value.status).toBe("approved");
    const grant = (await journal(dir)).filter((e) => e.type === "approval-granted").at(-1)!;
    expect((grant.data as { reviewOf?: unknown }).reviewOf).toBeNull();
    expect(verifyReceipt(grant.data as object, KEY)).toBe(true);
  });

  it("refuses a file written again in the instant of its take, which the status's quick reading misses", async () => {
    const { svc, dir } = await waiting();
    const seen = await shown(svc);
    await writeFile(join(dir, "artifacts", "gated.md"), "written again at once");
    const out = await svc.review(REF, PIPELINE, "gated", { decision: "approved", principal: "operator", reviewOf: seen });
    expect(out.ok && out.value.reasonCode).toBe("changed");
    expect(out.ok && out.value.reviewOf).not.toBe(seen);
  });

  it("compares an agent's request too, and leaves a request without reviewOf", async () => {
    const { svc, dir } = await waiting();
    const seen = await shown(svc);
    await rewrite(dir, "written again");
    const refused = await svc.review(REF, PIPELINE, "gated", { decision: "approved", principal: "agent", reviewOf: seen });
    expect(refused.ok && refused.value.reasonCode).toBe("changed");
    const asked = await svc.review(REF, PIPELINE, "gated", { decision: "approved", principal: "agent", reviewOf: await shown(svc) });
    expect(asked.ok && asked.value.status).toBe("requested");
    const request = (await journal(dir)).at(-1)!;
    expect(request.type).toBe("approval-requested");
    expect(request.data).not.toHaveProperty("reviewOf");
  });
});
