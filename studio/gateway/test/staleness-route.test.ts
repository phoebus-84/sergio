// The staleness route is gone (#212). It answered
// `{ stale: [], affected: [], staleCount: 0 }` for every unit, whatever its
// stages were, so the web studio, pva_check_staleness and
// pva_gather_context all said that nothing was stale. What it would answer
// is already the status route's: each stage's state, `stale` with its
// reason, and the takes route's drift. Its callers read those now.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

let dir: string;
let gateway: GatewayInstance;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-staleness-route-"));
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(dir, "library", "chan", "series", "ser", "episodes", "ep1"), { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.libraryRoots = [join(dir, "library")];
  gateway = await createGateway(config, resolveToken(config.token));
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("GET …/staleness (#212)", () => {
  it("is not a route: it can no longer say that nothing is stale", async () => {
    const res = await gateway.app.inject({
      method: "GET",
      url: "/api/channels/chan/series/ser/episodes/ep1/staleness",
      headers: { authorization: `Bearer ${gateway.token}` },
    });
    expect(res.statusCode).toBe(404);
    expect(gateway.app.printRoutes()).not.toContain("staleness");
  });
});
