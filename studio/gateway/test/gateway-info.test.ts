// What the gateway is (GET /) and how its parts are (GET /health), as it
// serves them, are what @studio/contracts says they are (#185, ADR-0063):
// every answer below comes from a real gateway over a scratch library and is
// held to the schema its route has in GATEWAY_INFO_ROUTES.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATEWAY_INFO_ROUTES, validateGatewayInfo } from "@studio/contracts/src/gateway-info.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { collectHealth, gatewayHealth } from "../src/health/index.js";

type Route = keyof typeof GATEWAY_INFO_ROUTES;

// createGateway reads AVG_LIBRARY_ROOT before its config: these tests name their own library.
const savedRoot = process.env.AVG_LIBRARY_ROOT;
beforeAll(() => {
  delete process.env.AVG_LIBRARY_ROOT;
  // A stand-in for every provider /health would ask with a key: none is set,
  // so the adapter's probe asks nobody outside this machine.
  vi.stubEnv("FAL_KEY", "");
  vi.stubEnv("AVG_AGENT_BACKEND", "pi");
});
afterAll(() => {
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  vi.unstubAllEnvs();
});

describe("GET / and GET /health", () => {
  let root: string;
  let keys: string;
  let gateway: GatewayInstance;
  let base: string;
  let token: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gw-info-"));
    keys = mkdtempSync(join(tmpdir(), "gw-info-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    base = await gateway.start();
  }, 60_000);

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
  });

  /** The route's answer, held to the route's schema. */
  async function answer(route: Route, path: string, init: RequestInit = {}) {
    const response = await fetch(base + path, init);
    expect(response.status, path).toBe(200);
    const body = await response.json();
    expect(validateGatewayInfo(GATEWAY_INFO_ROUTES[route], body), path).toEqual([]);
    return body;
  }

  it("says what the gateway is, as GET /'s schema says", async () => {
    const info = await answer("GET /", "/", { headers: { authorization: `Bearer ${token}` } });
    expect(info).toMatchObject({ service: "sergio-gateway", agent: { backend: "pi" }, health: "/health" });
    expect(info.libraryRoots).toHaveLength(1);
  });

  it("says how its parts are, as GET /health's schema says, without a token", async () => {
    const health = await answer("GET /health", "/health");
    expect(health.gateway).toEqual({ status: "ready", askedAt: expect.any(String), lastChecked: expect.any(String) });
    for (const part of ["runtime", "pi", "adapter"]) expect(typeof health[part].detail, part).toBe("string");
  });
});

describe("the health report a part that fails to answer makes", () => {
  it("is down with why, and the report unhealthy, as the schema says", async () => {
    const report = await collectHealth({
      gateway: gatewayHealth,
      runtime: () => { throw new Error("vpr is not there"); },
      pi: () => ({ status: "unknown", detail: "not wired", askedAt: null, lastChecked: new Date().toISOString() }),
      adapter: async () => ({ status: "degraded", detail: "ffmpeg without loudnorm", askedAt: null, lastChecked: new Date().toISOString() }),
    });
    const served = JSON.parse(JSON.stringify(report)) as unknown;
    expect(validateGatewayInfo("HealthReport", served)).toEqual([]);
    expect(report).toMatchObject({ overall: "unhealthy", runtime: { status: "down", detail: "vpr is not there" } });
  });
});
