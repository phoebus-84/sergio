// ---------------------------------------------------------------------------
// A claim given back is not a failure (#237)
// ---------------------------------------------------------------------------
// The only way to give a claim back was `complete { failed: true }`, which
// counted toward the stage's retry limit: after three, the stage was refused
// with a sentence naming a command the gateway's client cannot give.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerProductionRoutes } from "../src/routes/production.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const BASE = "/api/channels/childrens/series/fairy-tales/episodes/ep";

describe("POST …/complete with released (#237)", () => {
  it("gives a claim back as often as asked, and the stage can still be claimed", async () => {
    const root = await mkdtemp(join(tmpdir(), "gw-give-back-"));
    roots.push(root);
    await mkdir(join(root, "childrens", "series", "fairy-tales", "episodes", "ep", "artifacts"), { recursive: true });
    const app = Fastify();
    const workspace = { getEpisode: async () => null } as unknown as WorkspaceService;
    registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
    await app.ready();
    const post = async (path: string, payload: Record<string, unknown>) =>
      (await app.inject({ method: "POST", url: `${BASE}${path}`, payload })).json();

    for (let i = 0; i < 4; i++) {
      const claim = await post("/stages/brief/claim", {});
      expect(claim.outcome.status).toBe("claimed");
      const given = await post("/stages/brief/complete", { leaseId: claim.outcome.leaseId, released: true, reason: "not now" });
      expect(given.outcome.status).toBe("released");
    }
    const status = (await app.inject({ method: "GET", url: `${BASE}/status` })).json();
    expect(status.data.stages.find((s: { stageId: string }) => s.stageId === "brief").state).toBe("runnable");
    expect((await post("/stages/brief/claim", {})).outcome.status).toBe("claimed");
  });

  it("gives a claim back only to the holder that names its lease", async () => {
    const root = await mkdtemp(join(tmpdir(), "gw-give-back-"));
    roots.push(root);
    await mkdir(join(root, "childrens", "series", "fairy-tales", "episodes", "ep", "artifacts"), { recursive: true });
    const app = Fastify();
    const workspace = { getEpisode: async () => null } as unknown as WorkspaceService;
    registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
    await app.ready();
    const post = (path: string, payload: Record<string, unknown>) => app.inject({ method: "POST", url: `${BASE}${path}`, payload });

    const claim = (await post("/stages/brief/claim", {})).json();
    expect(claim.outcome.status).toBe("claimed");
    const anonymous = await post("/stages/brief/complete", { released: true });
    expect(anonymous.statusCode).toBe(400);
    expect(anonymous.json().message).toMatch(/leaseId is required/);
    const wrong = (await post("/stages/brief/complete", { leaseId: "not-the-lease", released: true })).json();
    expect(wrong.outcome.status).toBe("blocked");
    const status = (await app.inject({ method: "GET", url: `${BASE}/status` })).json();
    expect(status.data.stages.find((s: { stageId: string }) => s.stageId === "brief").state).toBe("running");
  });
});
