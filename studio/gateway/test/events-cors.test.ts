// The event stream answers a browser of another origin as every other route
// does (#182): /events writes its reply itself, past @fastify/cors, and
// used to drop what that plugin had decided for the request.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

/** The headers a browser reads to decide whether a page of another origin may read the answer. */
const CORS_HEADERS = ["access-control-allow-origin", "access-control-allow-credentials", "access-control-expose-headers", "vary"];

describe("GET /events and a browser of another origin", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-events-cors-"));
    keys = mkdtempSync(join(tmpdir(), "gw-events-cors-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    // The desktop application's window: tauri://localhost, and http://tauri.localhost on Windows.
    config.allowedOrigins = ["tauri://localhost", "http://tauri.localhost"];
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  /** The CORS headers of the answer to `path`, asked from `origin` (none when undefined). */
  async function corsOf(path: string, origin?: string): Promise<Record<string, string | null>> {
    const response = await fetch(base + path, { headers: { authorization: `Bearer ${token}`, ...(origin ? { origin } : {}) } });
    expect(response.status, path).toBe(200);
    const headers = Object.fromEntries(CORS_HEADERS.map((name) => [name, response.headers.get(name)]));
    await response.body?.cancel();
    return headers;
  }

  it.each(["tauri://localhost", "http://tauri.localhost"])("allows %s, an allowed origin, and says the answer varies by origin", async (origin) => {
    const events = await corsOf("/events", origin);
    expect(events["access-control-allow-origin"]).toBe(origin);
    expect(events.vary).toMatch(/\bOrigin\b/);
    expect(events).toEqual(await corsOf("/", origin));
  });

  it("allows no origin that is not allowed, as GET / does not", async () => {
    const events = await corsOf("/events", "http://elsewhere.example");
    expect(events["access-control-allow-origin"]).toBeNull();
    expect(events).toEqual(await corsOf("/", "http://elsewhere.example"));
  });

  it("answers a request with no origin as GET / does", async () => {
    const events = await corsOf("/events");
    expect(events["access-control-allow-origin"]).toBeNull();
    expect(events).toEqual(await corsOf("/"));
  });

  it("is still the event stream", async () => {
    const response = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost" } });
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('"type":"connected"');
    await reader.cancel();
  });
});
