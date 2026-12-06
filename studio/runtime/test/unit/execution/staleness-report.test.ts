import { describe, expect, it } from "vitest";
import { stalenessOf } from "../../../src/execution/staleness-report.js";
import type { StageStatusReport } from "../../../src/execution/types.js";

const stage = (stageId: string, state: StageStatusReport["state"], dependsOn: string[] = [], stateReason?: string): StageStatusReport => ({
  stageId, name: stageId, status: state === "stale" || state === "completed" ? "completed" : "pending", attempts: 1,
  outputArtifacts: [], lease: { state: "none" }, dependenciesMet: true, state, dependsOn, produces: [],
  ...(stateReason ? { stateReason } : {}),
});

describe("stalenessOf", () => {
  it("lists the stale stages with their reasons, and the stages each one holds", () => {
    const summary = stalenessOf([
      stage("script", "completed"),
      stage("pictures", "stale", ["script"], '"pictures" is stale: an upstream stage changed after it ran'),
      stage("edit", "stale", ["pictures"], '"edit" is stale: an upstream stage changed after it ran'),
      stage("render", "blocked", ["edit"]),
      stage("captions", "runnable", ["script"]),
    ]);
    expect(summary.stale).toEqual(["pictures", "edit"]);
    expect(summary.affected).toEqual(["render"]);
    expect(summary.staleCount).toBe(2);
    expect(summary.affectedCount).toBe(1);
    expect(summary.reasons.pictures).toMatch(/upstream stage changed/);
    expect(summary.holds).toEqual({ edit: ["render"] });
  });

  it("is empty when nothing is stale", () => {
    expect(stalenessOf([stage("script", "completed"), stage("edit", "runnable", ["script"])]))
      .toEqual({ stale: [], affected: [], staleCount: 0, affectedCount: 0, reasons: {}, holds: {} });
  });
});
