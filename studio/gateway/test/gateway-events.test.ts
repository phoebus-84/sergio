// What the event stream sends a client is the schema of @studio/contracts
// (gateway-event.schema.json, #183). test/support/hold-events.ts holds every
// event the gateway publishes in any test; this file holds what the two
// routes send a client themselves, and sees that the hold is armed.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { validateGatewayEvent } from "@studio/contracts/src/gateway-events.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { held } from "./support/hold-events.js";

describe("the event stream, as a client receives it", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-events-schema-"));
    keys = mkdtempSync(join(tmpdir(), "gw-events-schema-keys-"));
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
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  /** The messages of GET /events until `until` holds of the ones read. */
  async function readSse(until: (events: Record<string, unknown>[]) => boolean, act?: () => Promise<void>): Promise<Record<string, unknown>[]> {
    const response = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${token}` } });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const events: Record<string, unknown>[] = [];
    let buffer = "";
    let acted = false;
    try {
      while (!until(events)) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const message = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = message.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
          if (data) events.push(JSON.parse(data) as Record<string, unknown>);
        }
        if (!acted && events.length > 0 && act) {
          acted = true;
          await act();
        }
      }
    } finally {
      await reader.cancel();
    }
    return events;
  }

  it("opens GET /events with a `connected` its schema takes", async () => {
    const [connected] = await readSse((events) => events.length >= 1);
    expect(connected).toMatchObject({ channel: "workspace", type: "connected", data: { protocol: "sse" } });
    expect(validateGatewayEvent(connected)).toEqual([]);
  });

  it("opens GET /ws with a `connected` its schema takes", async () => {
    const socket = new WebSocket(`${base.replace(/^http/, "ws")}/ws?token=${encodeURIComponent(token)}`);
    try {
      const first = await new Promise<Record<string, unknown>>((resolve, reject) => {
        socket.once("message", (raw) => resolve(JSON.parse(String(raw)) as Record<string, unknown>));
        socket.once("error", reject);
      });
      expect(first).toMatchObject({ channel: "workspace", type: "connected", data: { protocol: "websocket" } });
      expect(validateGatewayEvent(first)).toEqual([]);
    } finally {
      socket.close();
    }
  });

  it("holds what a route publishes, as a client receives it", async () => {
    const before = held.get("UnitManifestChanged") ?? 0;
    const created = await fetch(`${base}/api/films`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ slug: "harbour", title: "Harbour", format: "scope-24" }),
    });
    expect(created.status).toBeLessThan(300);
    const events = await readSse((read) => read.some((e) => e.type === "unit.manifest-changed"), async () => {
      const put = await fetch(`${base}/api/films/harbour/units/_/_/manifest`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ set: { logline: "A boat comes in." } }),
      });
      expect(put.status).toBe(200);
    });
    const changed = events.find((e) => e.type === "unit.manifest-changed")!;
    expect(changed).toMatchObject({ episodeSlug: "harbour/_/_", data: { unit: "harbour/_/_" } });
    expect(validateGatewayEvent(changed)).toEqual([]);
    // The hold in test/support saw it too: it is armed in every test file.
    expect(held.get("UnitManifestChanged")).toBe(before + 1);
  });
});
