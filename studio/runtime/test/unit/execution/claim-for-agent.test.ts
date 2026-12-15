// ---------------------------------------------------------------------------
// The operator takes an attended stage for the agent (#216, ADR-0068)
// ---------------------------------------------------------------------------
// A stage that declares `autopilot: false` was the operator's to claim, and
// the agent's to perform only if the operator copied the claim's id to it by
// hand. The agent's own claim was refused by attendance whatever the operator
// had done, and the agent could complete the operator's own claim, with its
// id or with none.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { ExecutionService, agentClaimMaxTtl, MAX_TIMER_MS } from "../../../src/execution/service.js";
import type { ExecutionServiceOptions } from "../../../src/execution/types.js";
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

async function newFilm(options: Partial<ExecutionServiceOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), "claim-for-agent-"));
  roots.push(root);
  await mkdir(join(root, FILM.channel), { recursive: true });
  await writeFile(join(root, FILM.channel, "film.yaml"), "title: A film\n");
  const dir = episodePath(root, FILM.channel, FILM.series, FILM.episode);
  const svc = new ExecutionService({ libraryRoot: root, builtinPipelines: PIPELINES, budget, ...options });
  return { svc, dir };
}

async function journal(dir: string): Promise<string> {
  return readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8").catch(() => "");
}

async function treatment(dir: string): Promise<string> {
  await mkdir(join(dir, "development"), { recursive: true });
  await writeFile(join(dir, "development", "treatment.md"), "# The film on paper\n");
  return "development/treatment.md";
}

describe("the operator takes an attended stage for the agent (#216)", () => {
  it("refuses the agent's claim for the agent, and writes nothing", async () => {
    const { svc, dir } = await newFilm();
    const before = await journal(dir);

    const out = await svc.claim(FILM, "film-project", { stage: "development", forAgent: true });

    expect(out.ok && out.value).toMatchObject({ status: "blocked", reasonCode: "operator" });
    expect(await journal(dir)).toBe(before);
  });

  it("refuses to take for the agent a stage the agent claims itself, and a length without it", async () => {
    const { svc, dir } = await newFilm();

    const unattended = await svc.claim(FILM, "film-project", { stage: "scenes", principal: "operator", forAgent: true });
    expect(unattended.ok && unattended.value.status).toBe("blocked");
    expect(unattended.ok && unattended.value.reason).toMatch(/autopilot: false/);

    const lengthAlone = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", ttlMs: 3_600_000 });
    expect(lengthAlone.ok && lengthAlone.value.status).toBe("blocked");

    for (const ttlMs of [1_000, 9 * 60 * 60 * 1000]) {
      const outOfBounds = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true, ttlMs });
      expect(outOfBounds.ok && outOfBounds.value.status).toBe("blocked");
    }
    expect(await journal(dir)).toBe("");
  });

  it("answers the agent's claim with the claim held for it, and lets the agent complete it without its id", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const { svc, dir } = await newFilm({ now: () => now });

    const refused = await svc.claim(FILM, "film-project", { stage: "development" });
    expect(refused.ok && refused.value.reasonCode).toBe("attendance");

    const taken = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true });
    if (!taken.ok || taken.value.status !== "claimed") throw new Error(JSON.stringify(taken));
    expect(taken.value.forAgent).toBe(true);
    // Two hours by default: longer than a run's claim.
    expect(Date.parse(taken.value.expiresAt!) - now.getTime()).toBe(2 * 60 * 60 * 1000);
    const leased = (await journal(dir)).split("\n").filter(Boolean).map((l) => JSON.parse(l))
      .find((e) => e.type === "stage-leased");
    expect(leased.data).toMatchObject({ attended: true, forAgent: true, ttlMs: 2 * 60 * 60 * 1000 });

    const status = await svc.status(FILM, "film-project");
    const development = status.ok && status.value.stages.find((s) => s.stageId === "development");
    expect(development && development.lease).toMatchObject({ state: "live", forAgent: true });

    const before = await journal(dir);
    const asAgent = await svc.claim(FILM, "film-project", { stage: "development" });
    expect(asAgent.ok && asAgent.value).toMatchObject({
      status: "claimed", forAgent: true, leaseId: taken.value.leaseId, expiresAt: taken.value.expiresAt,
    });
    expect(await journal(dir)).toBe(before);

    // A run is not answered so: it would dispatch beside the agent.
    const run = await svc.run(FILM, "film-project", { stage: "development" });
    expect(run.ok && run.value.status).toBe("blocked");
    expect(await journal(dir)).toBe(before);

    const done = await svc.complete(FILM, "film-project", "development", { outputs: [await treatment(dir)] });
    expect(done.ok && done.value.status).toBe("awaiting_review");
  });

  // Review fix M1: the dry run answered as a claim, with the lease's id.
  it("answers the agent's dry run of a stage held for it as a dry run, without the claim's id", async () => {
    const { svc, dir } = await newFilm();
    const taken = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true });
    if (!taken.ok || taken.value.status !== "claimed") throw new Error(JSON.stringify(taken));
    const before = await journal(dir);

    const dry = await svc.claim(FILM, "film-project", { stage: "development", dryRun: true });

    expect(dry.ok && dry.value).toMatchObject({ status: "would-run", dryRun: true, forAgent: true, expiresAt: taken.value.expiresAt });
    expect(dry.ok && dry.value.leaseId).toBeUndefined();
    expect(await journal(dir)).toBe(before);
  });

  // Review fix M3: the operator could not give back a claim taken for the
  // agent from a page that no longer shows its id.
  it("gives the open claim's id in the operator's status, and to no one else", async () => {
    const { svc } = await newFilm();
    const taken = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true });
    if (!taken.ok || taken.value.status !== "claimed") throw new Error(JSON.stringify(taken));

    const asOperator = await svc.status(FILM, "film-project", { principal: "operator" });
    const operatorSees = asOperator.ok && asOperator.value.stages.find((s) => s.stageId === "development")!.lease;
    expect(operatorSees).toMatchObject({ state: "live", forAgent: true, leaseId: taken.value.leaseId });
    const asAgent = await svc.status(FILM, "film-project");
    expect(JSON.stringify(asAgent)).not.toContain(taken.value.leaseId!);

    const back = await svc.complete(FILM, "film-project", "development", {
      leaseId: taken.value.leaseId, released: true, reason: "taken back", principal: "operator",
    });
    expect(back.ok && back.value.status).toBe("released");
  });

  it("lets the operator say how long, within bounds", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const { svc } = await newFilm({ now: () => now, agentClaimMaxTtlMs: 4 * 60 * 60 * 1000 });

    const over = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true, ttlMs: 5 * 60 * 60 * 1000 });
    expect(over.ok && over.value.status).toBe("blocked");

    const taken = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true, ttlMs: 3 * 60 * 60 * 1000 });
    expect(taken.ok && Date.parse(taken.value.expiresAt!) - now.getTime()).toBe(3 * 60 * 60 * 1000);
  });

  // Review fix M2: a bad bound refused every claim ("between 60000 and NaN
  // ms"), or let one through the engine could not start.
  it("reads the bound on a claim's life from its setting, and keeps the default for one that is not a length", () => {
    expect(agentClaimMaxTtl(undefined)).toEqual({ ms: 8 * 60 * 60 * 1000 });
    expect(agentClaimMaxTtl("14400000")).toEqual({ ms: 4 * 60 * 60 * 1000 });
    for (const bad of ["0", "NaN", "abc", "30000", "1e20", "3600000.5", String(MAX_TIMER_MS + 1)]) {
      const read = agentClaimMaxTtl(bad);
      expect(read.ms).toBe(8 * 60 * 60 * 1000);
      expect(read.warning).toMatch(/AVG_AGENT_CLAIM_MAX_TTL_MS/);
    }
  });

  it("refuses with the true bounds, whatever bound it was given", async () => {
    for (const agentClaimMaxTtlMs of [Number.NaN, 0, 1e20]) {
      const { svc, dir } = await newFilm({ agentClaimMaxTtlMs });
      const taken = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true });
      expect(taken.ok && taken.value.status).toBe("claimed");
      const huge = await svc.claim(FILM, "film-project", { stage: "screenplay", principal: "operator", forAgent: true, ttlMs: 1e19 });
      expect(huge.ok && huge.value.reason).toMatch(/between 60000 and 28800000 ms/);
      expect(dir).toBeTruthy();
    }
  });

  it("does not answer the agent with a claim held for it that has lapsed", async () => {
    let now = new Date("2026-12-01T10:00:00Z");
    const { svc } = await newFilm({ now: () => now });
    await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true, ttlMs: 60_000 });

    now = new Date("2026-12-01T10:02:00Z");
    const asAgent = await svc.claim(FILM, "film-project", { stage: "development" });
    expect(asAgent.ok && asAgent.value).toMatchObject({ status: "blocked", reasonCode: "attendance" });
  });

  it("keeps the operator's own claim of an attended stage the operator's to close", async () => {
    const { svc, dir } = await newFilm();
    const taken = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator" });
    if (!taken.ok || taken.value.status !== "claimed") throw new Error(JSON.stringify(taken));
    const outputs = [await treatment(dir)];
    const before = await journal(dir);

    // The agent's claim is not answered with it.
    const asAgent = await svc.claim(FILM, "film-project", { stage: "development" });
    expect(asAgent.ok && asAgent.value.status).toBe("blocked");
    expect(JSON.stringify(asAgent)).not.toContain(taken.value.leaseId!);

    for (const input of [
      { outputs },
      { outputs, leaseId: taken.value.leaseId },
      { leaseId: taken.value.leaseId, released: true },
      { leaseId: taken.value.leaseId, failed: true, error: "x" },
    ]) {
      const out = await svc.complete(FILM, "film-project", "development", input);
      expect(out.ok && out.value).toMatchObject({ status: "blocked", reasonCode: "holder" });
    }
    expect(await journal(dir)).toBe(before);

    const done = await svc.complete(FILM, "film-project", "development", { outputs, principal: "operator" });
    expect(done.ok && done.value.status).toBe("awaiting_review");
  });

  it("names the open claim's id only to the operator when the id given is another", async () => {
    const { svc } = await newFilm();
    const taken = await svc.claim(FILM, "film-project", { stage: "development", principal: "operator", forAgent: true });
    if (!taken.ok || taken.value.status !== "claimed") throw new Error(JSON.stringify(taken));

    const asAgent = await svc.complete(FILM, "film-project", "development", { leaseId: "not-it", released: true });
    expect(asAgent.ok && asAgent.value).toMatchObject({ status: "blocked", reasonCode: "holder" });
    expect(JSON.stringify(asAgent)).not.toContain(taken.value.leaseId!);

    const asOperator = await svc.complete(FILM, "film-project", "development", { leaseId: "not-it", released: true, principal: "operator" });
    expect(asOperator.ok && asOperator.value.reason).toContain(taken.value.leaseId!);
  });
});
