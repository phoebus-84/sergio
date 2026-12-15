// ---------------------------------------------------------------------------
// A claim runs finished work again only when asked to (#235)
// ---------------------------------------------------------------------------
// A claim that named a completed stage, or one waiting for its review, reset
// it and ran it again; a dry run said `would-run` for it as for a first run.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerProductionRoutes } from "../src/routes/production.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const BASE = "/api/channels/a-film/series/_/episodes/_";
const OPERATOR = { "x-test-principal": "operator" };

describe("POST …/stages/:stage/claim on finished work (#235)", () => {
  it("refuses a stage that waits for its review unless a rerun is asked for, and says what a claim is", async () => {
    const root = await mkdtemp(join(tmpdir(), "gw-claim-rerun-"));
    roots.push(root);
    await mkdir(join(root, "a-film", "artifacts"), { recursive: true });
    await writeFile(join(root, "a-film", "film.yaml"), "title: A film\n");
    const app = Fastify();
    app.addHook("preHandler", async (req) => {
      (req as { principal?: string }).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
    });
    const workspace = { getEpisode: async () => ({ pipeline: "film-project" }) } as unknown as WorkspaceService;
    registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
    await app.ready();
    const post = async (path: string, payload: Record<string, unknown>) =>
      (await app.inject({ method: "POST", url: `${BASE}${path}`, headers: OPERATOR, payload })).json();

    const dry = await post("/stages/development/claim", { dryRun: true });
    expect(dry.outcome).toMatchObject({ status: "would-run", claimKind: "first" });
    const claim = await post("/stages/development/claim", {});
    await writeFile(join(root, "a-film", "artifacts", "treatment.md"), "# Treatment\n");
    const done = await post("/stages/development/complete", { outputs: ["artifacts/treatment.md"], leaseId: claim.outcome.leaseId });
    expect(done.outcome.status).toBe("awaiting_review");

    const again = await post("/stages/development/claim", {});
    expect(again.outcome).toMatchObject({ status: "blocked", reasonCode: "completed" });
    expect(again.outcome.reason).toMatch(/waits for its review/);
    const status = (await app.inject({ method: "GET", url: `${BASE}/status`, headers: OPERATOR })).json();
    const development = status.data.stages.find((s: { stageId: string }) => s.stageId === "development");
    expect(development).toMatchObject({ state: "awaiting_review", claimKind: "rerun" });

    const rerun = await post("/stages/development/claim", { rerun: true });
    expect(rerun.outcome).toMatchObject({ status: "claimed", claimKind: "rerun", attemptNumber: 2 });
  });
});
