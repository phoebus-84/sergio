// ---------------------------------------------------------------------------
// The status never disagrees with a claim (ADR-0066, 0067, 0068; #169)
// ---------------------------------------------------------------------------
// `status` says, for who asks, whether a stage can be claimed and why not
// (`state`, `stateReasonCode`, `claimKind`, the lease). A stale stage holds
// the stages built on it (#169): if the status said so of a pending
// stage and not of a completed one, or the claim refused for one reason
// while the status named another, a client would act on a word nothing
// keeps. This builds a unit in each state a test can reach and, for every
// stage and both callers, holds a dry-run claim to what the status said.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import type { Principal, StageDispatcher, StageReasonCode, StageStatusReport } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };
const KEY = "operator-key-for-tests";
const P = "review-chain";
const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** Writes "take <n>" to `artifacts/<stage>.md`, n counting that stage's dispatches: a rerun's bytes differ. */
function counting(dir: string): StageDispatcher {
  const counts = new Map<string, number>();
  return {
    dispatch: async (stage) => {
      const id = stage.definition.id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
      const file = join(dir, "artifacts", `${id}.md`);
      await writeFile(file, `take ${counts.get(id)}`);
      return [file];
    },
  };
}

async function unit() {
  const root = await mkdtemp(join(tmpdir(), "status-claim-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: await reviewChainPipeline(roots), budget,
    dispatcher: counting(dir), review: new JournalReviewGate(KEY), operatorKey: KEY,
  });
  return svc;
}

const must = <T>(r: { ok: boolean; value?: T; error?: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value as T;
};
const approve = async (svc: ExecutionService, stage: string) =>
  must(await svc.review(REF, P, stage, { decision: "approved", principal: "operator" }));

/** Each state a unit's stages can be built into, by what is done to a fresh unit. */
const SCENARIOS: Record<string, (svc: ExecutionService) => Promise<void>> = {
  "nothing run yet": async () => {},
  "a stage waits for its review": async (svc) => {
    await svc.run(REF, P, { stage: "upstream" });
    await svc.run(REF, P, { stage: "gated" });
  },
  "everything run and approved": async (svc) => {
    await svc.run(REF, P, { stage: "upstream" });
    await svc.run(REF, P, { stage: "gated" });
    await approve(svc, "gated");
    await svc.run(REF, P, { stage: "downstream" });
    await svc.run(REF, P, { stage: "skilled" });
    await approve(svc, "skilled");
  },
  "stale, its dependents stale and held": async (svc) => {
    await SCENARIOS["everything run and approved"]!(svc);
    await svc.run(REF, P, { stage: "upstream", rerun: true });
  },
  "stale, its dependent not run yet and held": async (svc) => {
    await svc.run(REF, P, { stage: "upstream" });
    await svc.run(REF, P, { stage: "gated" });
    await approve(svc, "gated");
    await svc.run(REF, P, { stage: "upstream", rerun: true });
  },
  "a stale stage approved as it stands": async (svc) => {
    await SCENARIOS["stale, its dependent not run yet and held"]!(svc);
    await approve(svc, "gated");
  },
  "an attended stage taken for the agent": async (svc) => {
    await svc.run(REF, P, { stage: "upstream" });
    must(await svc.claim(REF, P, { stage: "attended", principal: "operator", forAgent: true }));
  },
  "a claim given back": async (svc) => {
    await svc.run(REF, P, { stage: "upstream" });
    const claimed = must(await svc.claim(REF, P, { stage: "skilled" }));
    must(await svc.complete(REF, P, "skilled", { leaseId: claimed.leaseId, released: true, reason: "not now" }));
  },
  "a stage that failed": async (svc) => {
    await svc.run(REF, P, { stage: "upstream" });
    const claimed = must(await svc.claim(REF, P, { stage: "skilled" }));
    must(await svc.complete(REF, P, "skilled", { leaseId: claimed.leaseId, failed: true, error: "it broke" }));
  },
};

interface Expected { status: "would-run" | "blocked"; reasonCode?: StageReasonCode }

/**
 * What a dry-run claim of the stage must answer, from the status alone; null
 * where the status makes no statement (a rerun of finished work that nothing
 * holds: what would refuse it is asked only when the rerun is).
 */
function fromStatus(r: StageStatusReport, principal: Principal, rerun: boolean): Expected | null {
  if (r.state === "running") {
    // The agent's claim of a stage the operator took for it is answered with that claim.
    return r.lease.forAgent && principal === "agent" ? { status: "would-run" } : { status: "blocked" };
  }
  if (r.stateReasonCode === "stale-upstream") return { status: "blocked", reasonCode: "stale-upstream" };
  if (r.claimKind === "rerun") {
    if (rerun) return null;
    return { status: "blocked", reasonCode: r.state === "stale" ? "stale" : "completed" };
  }
  if (r.state === "runnable") return { status: "would-run" };
  if (r.state === "failed" && !r.stateReasonCode) return { status: "would-run" };
  return { status: "blocked", ...(r.stateReasonCode ? { reasonCode: r.stateReasonCode } : {}) };
}

describe("the status never disagrees with a claim", () => {
  const seen = new Set<string>();

  for (const [name, build] of Object.entries(SCENARIOS)) {
    it(`${name}: every stage, for the agent and the operator`, async () => {
      const svc = await unit();
      await build(svc);
      for (const principal of ["agent", "operator"] as const) {
        const status = must(await svc.status(REF, P, { principal }));
        for (const report of status.stages) {
          seen.add(`${report.state}/${report.stateReasonCode ?? "-"}`);
          for (const rerun of [false, true]) {
            const expected = fromStatus(report, principal, rerun);
            if (!expected) continue;
            const claim = must(await svc.claim(REF, P, { stage: report.stageId, dryRun: true, principal, rerun }));
            const said = `${principal} ${report.stageId} (${report.state}/${report.stateReasonCode ?? "-"}, rerun ${rerun})`;
            expect({ said, status: claim.status, reasonCode: claim.reasonCode }).toEqual({ said, ...expected, reasonCode: expected.reasonCode });
          }
        }
      }
    });
  }

  it("has met each state the rule is about", () => {
    for (const state of [
      "pending/dependencies", "runnable/-", "blocked/attendance", "blocked/review", "awaiting_review/review",
      "completed/-", "stale/stale", "stale/stale-upstream", "blocked/stale-upstream", "running/-", "failed/-",
    ]) {
      expect(seen, state).toContain(state);
    }
  });
});

describe("a stale stage says which stages it holds", () => {
  it("names its direct dependents in `holds`, a stale one among them, and nothing else does", async () => {
    const svc = await unit();
    await SCENARIOS["stale, its dependents stale and held"]!(svc);
    const status = must(await svc.status(REF, P));
    const by = Object.fromEntries(status.stages.map((s) => [s.stageId, s]));
    // "upstream" ran again into other bytes: its dependents are stale, and
    // "gated", stale itself, holds "downstream".
    expect(by.gated!.state).toBe("stale");
    expect(by.gated!.holds).toEqual(["downstream"]);
    expect(by.downstream!.state).toBe("stale");
    expect(by.downstream!.stateReasonCode).toBe("stale-upstream");
    expect(by.downstream!.stateReason).toMatch(/"downstream" cannot run: "gated" is stale: .*; run "gated" again first, or have it approved as it stands/);
    expect(by.upstream).not.toHaveProperty("holds");
  });
});
