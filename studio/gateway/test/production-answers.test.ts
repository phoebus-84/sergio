// Where a unit's stages stand, a gate's decision and the takes, through the
// gateway, are answered as @studio/contracts says (#195, ADR-0063): every
// answer below comes from the real production routes over a scratch library,
// and is held to the schema its route has in PRODUCTION_ROUTES, or to
// ProductionRefusal when the runtime's service refuses. The status route has
// no Fastify response schema, on purpose: this is where its answer is held.
//
// The composition is review-routes.test.ts's: the shipped pipeline, a decoy
// AVG_LIBRARY_ROOT, and a hook that sets the principal from a test header.

import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { PRODUCTION_ROUTES, validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { registerProductionRoutes } from "../src/routes/production.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";

type Route = keyof typeof PRODUCTION_ROUTES;

const KEY = "operator-key-for-production-answers-test";
const REF = { channel: "acme", series: "s1", episode: "ep-01" };
const BASE = `/api/channels/${REF.channel}/series/${REF.series}/episodes/${REF.episode}`;
const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";
const STAGE = "illustrations";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

let seeded = 0;
/** A stage completed, as a real run records it: leased, started, completed. */
async function seedCompleted(dir: string, stageId: string) {
  const leaseId = `seeded-${stageId}-${seeded++}`;
  const common = { episode: REF, actor: "runtime" as const };
  await appendJournalEvent(dir, {
    type: "stage-leased", ...common,
    data: { stageId, leaseId, attemptNumber: 1, ttlMs: 600_000, expiresAt: new Date(Date.now() + 600_000).toISOString(), holder: "seed" },
  });
  await appendJournalEvent(dir, { type: "stage-started", ...common, data: { stageId, leaseId, attemptNumber: 1 } });
  await appendJournalEvent(dir, { type: "stage-completed", ...common, data: { stageId, leaseId, attemptNumber: 1, outputs: [] } });
}

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-production-answers-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  await mkdir(join(dir, "assets", "images"), { recursive: true });
  const decoy = await mkdtemp(join(tmpdir(), "gw-decoy-env-"));
  roots.push(decoy);
  vi.stubEnv("AVG_LIBRARY_ROOT", decoy);
  const app = Fastify();
  app.addHook("preHandler", async (req) => {
    (req as { principal?: string }).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  const workspace = { getEpisode: async () => null } as unknown as WorkspaceService;
  registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: KEY });
  await app.ready();

  async function call(method: "GET" | "POST", url: string, payload?: Record<string, unknown>, operator = false) {
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}), ...(operator ? { headers: { "x-test-principal": "operator" } } : {}) });
    expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(200);
    return response.json();
  }

  /** The route's answer at `url`, held to the route's schema. */
  async function answer(route: Route, url: string, payload?: Record<string, unknown>, operator = false) {
    const body = await call(route.split(" ")[0] as "GET" | "POST", url, payload, operator);
    expect(validateProductionAnswer(PRODUCTION_ROUTES[route], body), url).toEqual([]);
    return body;
  }

  /** The service's refusal at `url`, held to ProductionRefusal. */
  async function refusal(method: "GET" | "POST", url: string, payload: Record<string, unknown> | undefined, code: string) {
    const body = await call(method, url, payload);
    expect(validateProductionAnswer("ProductionRefusal", body), url).toEqual([]);
    expect(body.error.code, url).toBe(code);
    return body;
  }

  /** `illustrations` driven to awaiting its review: its dependencies seeded, then performed for real. */
  async function toAwaitingReview() {
    for (const id of ["brief", "script", "art-direction"]) await seedCompleted(dir, id);
    await writeFile(join(dir, "assets", "images", "s1.png"), "not really a png, but bytes");
    const res = await app.inject({ method: "POST", url: `${BASE}/stages/${STAGE}/execute`, payload: {} });
    if (res.json().outcome?.status !== "awaiting_review") throw new Error(`setup failed: ${res.body}`);
  }

  return { app, dir, answer, refusal, toAwaitingReview };
}

describe("where a unit's stages stand", () => {
  it("answers a unit with nothing run, and one whose stage waits for its review, as StatusAnswer says", async () => {
    const { app, answer, toAwaitingReview } = await gateway();
    const fresh = await answer(`GET ${UNIT}/status`, `${BASE}/status`);
    expect(fresh.data).toMatchObject({ source: "journal" });
    expect(fresh.data.stages.length).toBeGreaterThan(0);

    await toAwaitingReview();
    const waiting = await answer(`GET ${UNIT}/status`, `${BASE}/status`);
    const stage = waiting.data.stages.find((s: { stageId: string }) => s.stageId === STAGE);
    expect(stage).toMatchObject({ state: "awaiting_review", take: { attemptNumber: 1 }, reviewOf: expect.any(String) });
    // To the operator, an attended stage that nothing else holds reads runnable (#218): the same schema.
    await answer(`GET ${UNIT}/status`, `${BASE}/status`, undefined, true);
    await app.close();
  });
});

describe("a gate's decision", () => {
  it("answers an approval asked for, a rejection the agent may not make, and one the operator makes, as OutcomeAnswer says", async () => {
    const { app, answer, toAwaitingReview } = await gateway();
    await toAwaitingReview();
    const { reviewOf } = (await answer(`GET ${UNIT}/status`, `${BASE}/status`, undefined, true)).data.stages.find((s: { stageId: string }) => s.stageId === STAGE);
    expect((await answer(`POST ${UNIT}/stages/:stage/approve`, `${BASE}/stages/${STAGE}/approve`, {})).outcome).toMatchObject({ stageId: STAGE, status: "requested" });
    expect((await answer(`POST ${UNIT}/stages/:stage/reject`, `${BASE}/stages/${STAGE}/reject`, { note: "too dark" })).outcome).toMatchObject({ status: "blocked", reasonCode: "operator" });
    expect((await answer(`POST ${UNIT}/stages/:stage/reject`, `${BASE}/stages/${STAGE}/reject`, { note: "too dark", reviewOf }, true)).outcome).toMatchObject({ status: "rejected" });
    await app.close();
  });

  it("answers an approval by the operator as OutcomeAnswer says, and refuses one of a stage there is not as ProductionRefusal", async () => {
    const { app, answer, refusal, toAwaitingReview } = await gateway();
    await toAwaitingReview();
    const { reviewOf } = (await answer(`GET ${UNIT}/status`, `${BASE}/status`, undefined, true)).data.stages.find((s: { stageId: string }) => s.stageId === STAGE);
    expect((await answer(`POST ${UNIT}/stages/:stage/approve`, `${BASE}/stages/${STAGE}/approve`, { note: "good", reviewOf }, true)).outcome).toMatchObject({ status: "approved" });
    await refusal("POST", `${BASE}/stages/nope/approve`, {}, "STAGE_UNKNOWN");
    await app.close();
  });
});

describe("which take counts", () => {
  it("answers the takes as TakesAnswer says, a selection as OutcomeAnswer, and refuses one of a stage there is not as ProductionRefusal", async () => {
    const { app, answer, refusal, toAwaitingReview } = await gateway();
    await toAwaitingReview();
    const takes = await answer(`GET ${UNIT}/takes`, `${BASE}/takes`);
    expect(takes).toMatchObject({ ok: true, ref: REF });
    expect(takes.stages.find((s: { stageId: string }) => s.stageId === STAGE)).toMatchObject({ selected: { attemptNumber: 1 }, candidates: [{ attemptNumber: 1, selected: true }] });
    const chosen = await answer(`POST ${UNIT}/stages/:stage/select`, `${BASE}/stages/${STAGE}/select`, { attempt: 1, expected: 1 }, true);
    expect(chosen.outcome).toMatchObject({ stageId: STAGE, status: "selected", attemptNumber: 1 });
    await refusal("POST", `${BASE}/stages/nope/select`, { attempt: 1 }, "STAGE_UNKNOWN");
    await app.close();
  });
});
