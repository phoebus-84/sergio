// ---------------------------------------------------------------------------
// `status` answers for who asks (#218)
// ---------------------------------------------------------------------------
// `status` asked `whyBlocked` without a principal, so it answered for the
// agent alone: a stage the operator can take read `blocked` to the operator
// too, while the operator's dry-run claim said `would-run`. And what blocked
// a stage was told only by a sentence.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ExecutionService } from "../../../src/execution/service.js";
import type { Principal } from "../../../src/execution/types.js";
import { ok } from "../../../src/result.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PIPELINES = resolve(__dirname, "../../../../pipelines/pipelines");

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** The film itself: `<film>/_/_`. */
const FILM = { channel: "a-film", series: "_", episode: "_" };
const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };

async function newFilm() {
  const root = await mkdtemp(join(tmpdir(), "status-caller-"));
  roots.push(root);
  await mkdir(join(root, FILM.channel), { recursive: true });
  await writeFile(join(root, FILM.channel, "film.yaml"), "title: A film\n");
  return new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget });
}

async function development(svc: ExecutionService, principal?: Principal) {
  const status = await svc.status(FILM, "film-project", principal ? { principal } : undefined);
  if (!status.ok) throw new Error(JSON.stringify(status.error));
  return status.value.stages.find((s) => s.stageId === "development")!;
}

describe("status for who asks (#218)", () => {
  it("reads a stage the operator can take as runnable to the operator, and as blocked by attendance to the agent", async () => {
    const svc = await newFilm();

    const asOperator = await development(svc, "operator");
    expect(asOperator.state).toBe("runnable");
    const asAgent = await development(svc);
    expect(asAgent.state).toBe("blocked");
    expect(asAgent.stateReasonCode).toBe("attendance");
    expect(asAgent.attended).toBe(true);
    expect(asOperator.stateReasonCode).toBeUndefined();
    expect(asOperator.attended).toBe(true);

    // A dry-run claim agrees with each.
    const agentDry = await svc.claim(FILM, "film-project", { stage: "development", dryRun: true });
    expect(agentDry.ok && agentDry.value.status).toBe("blocked");
    expect(agentDry.ok && agentDry.value.reasonCode).toBe("attendance");
    const operatorDry = await svc.claim(FILM, "film-project", { stage: "development", dryRun: true, principal: "operator" });
    expect(operatorDry.ok && operatorDry.value.status).toBe("would-run");

    // After the operator's claim, both read it running with the lease.
    const claimed = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator" });
    expect(claimed.ok && claimed.value.status).toBe("claimed");
    for (const principal of [undefined, "operator"] as const) {
      const stage = await development(svc, principal);
      expect(stage.state).toBe("running");
      expect(stage.lease.state).toBe("live");
    }
  });

  it("gives every blocked or pending stage the code of what holds it", async () => {
    const svc = await newFilm();
    const status = await svc.status(FILM, "film-project", { principal: "operator" });
    if (!status.ok) throw new Error(JSON.stringify(status.error));
    const screenplay = status.value.stages.find((s) => s.stageId === "screenplay")!;
    expect(screenplay.state).toBe("pending");
    expect(screenplay.stateReasonCode).toBe("dependencies");
    // A stage that needs no person says nothing of attendance.
    const unattended = status.value.stages.filter((s) => !s.attended);
    expect(unattended.length).toBeGreaterThan(0);
    for (const s of unattended) expect(s).not.toHaveProperty("attended");
  });

  it("names the budget when the budget refuses", async () => {
    const root = await mkdtemp(join(tmpdir(), "status-caller-"));
    roots.push(root);
    await mkdir(join(root, FILM.channel), { recursive: true });
    await writeFile(join(root, FILM.channel, "film.yaml"), "title: A film\n");
    const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES });
    const stage = await development(svc, "operator");
    expect(stage.state).toBe("blocked");
    expect(stage.stateReasonCode).toBe("budget");
  });

  it("says to the agent what holds an attended stage that failed: its claim is refused by attendance", async () => {
    const svc = await newFilm();
    const claim = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator" });
    if (!claim.ok || claim.value.status !== "claimed") throw new Error("claim failed");
    // The operator's claim is the operator's to close (#216).
    await svc.complete(FILM, "film-project", "development", {
      leaseId: claim.value.leaseId, failed: true, error: "it broke", principal: "operator",
    });

    const asAgent = await development(svc);
    expect(asAgent.state).toBe("failed");
    const agentClaim = await svc.claim(FILM, "film-project", { stage: "development", dryRun: true });
    expect(agentClaim.ok && agentClaim.value.reasonCode).toBe("attendance");
    expect(asAgent.stateReasonCode).toBe("attendance");
    const asOperator = await development(svc, "operator");
    expect(asOperator.state).toBe("failed");
    expect(asOperator.stateReasonCode).toBeUndefined();
  });
});
