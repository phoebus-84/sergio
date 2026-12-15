// ---------------------------------------------------------------------------
// `status` answers for who asks (#218)
// ---------------------------------------------------------------------------
// The route read status for the agent whoever asked: on a new film,
// `development` (autopilot: false) read `blocked` with the operator's key
// too, while the operator's dry-run claim of it answered `would-run`.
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

async function filmApp() {
  const root = await mkdtemp(join(tmpdir(), "gw-status-caller-"));
  roots.push(root);
  await mkdir(join(root, "a-film"), { recursive: true });
  await writeFile(join(root, "a-film", "film.yaml"), "title: A film\n");
  const app = Fastify();
  app.addHook("preHandler", async (req) => {
    (req as any).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  const workspace = { getEpisode: async () => ({ pipeline: "film-project" }) } as unknown as WorkspaceService;
  registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
  await app.ready();
  return app;
}

type App = Awaited<ReturnType<typeof filmApp>>;
const as = (principal: "operator" | "agent") => (principal === "operator" ? { "x-test-principal": "operator" } : {});

async function development(app: App, principal: "operator" | "agent") {
  const res = await app.inject({ method: "GET", url: `${BASE}/status`, headers: as(principal) });
  return res.json().data.stages.find((s: { stageId: string }) => s.stageId === "development");
}

async function claim(app: App, principal: "operator" | "agent", dryRun: boolean) {
  const res = await app.inject({
    method: "POST", url: `${BASE}/stages/development/claim`, headers: as(principal), payload: { dryRun },
  });
  return res.json().outcome;
}

describe("GET …/status for who asks (#218)", () => {
  it("reads development runnable to the operator and blocked by attendance to the agent; claims agree; a claim reads running to both", async () => {
    const app = await filmApp();

    const toOperator = await development(app, "operator");
    expect(toOperator.state).toBe("runnable");
    expect(toOperator.attended).toBe(true);
    const toAgent = await development(app, "agent");
    expect(toAgent.state).toBe("blocked");
    expect(toAgent.stateReasonCode).toBe("attendance");
    expect(toAgent.attended).toBe(true);

    expect((await claim(app, "operator", true)).status).toBe("would-run");
    const agentDry = await claim(app, "agent", true);
    expect(agentDry.status).toBe("blocked");
    expect(agentDry.reasonCode).toBe("attendance");

    expect((await claim(app, "operator", false)).status).toBe("claimed");
    for (const principal of ["operator", "agent"] as const) {
      const stage = await development(app, principal);
      expect(stage.state).toBe("running");
      expect(stage.lease.state).toBe("live");
    }
  });
});
