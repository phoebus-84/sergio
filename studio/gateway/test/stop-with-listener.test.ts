// A gateway that is stopped while a client listens on its event stream
// stops: `stop()` used to wait for the client to leave, since nothing ended
// the streams it had written past Fastify, and the server closes only once
// every connection has. A SIGTERM waited as long, and a test that left a
// stream open hung in its `afterAll` until the client's response was
// collected.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import WebSocket from "ws";
import { EventStreamManager } from "../src/events/bus.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

describe("stopping a gateway that has listeners", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  let stopped = false;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  beforeEach(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-stop-"));
    keys = mkdtempSync(join(tmpdir(), "gw-stop-keys-"));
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
    stopped = false;
  });

  afterEach(async () => {
    // A stop that hangs must not hang the hook too: the test has failed by then.
    if (!stopped) void gateway.stop().catch(() => undefined);
    if (savedRoot === undefined) delete process.env.AVG_LIBRARY_ROOT;
    else process.env.AVG_LIBRARY_ROOT = savedRoot;
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
  });

  it("stops while a client listens on /events, and the client's stream ends", async () => {
    const response = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    // The stream is open and held: its first event has come.
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"type":"connected"');

    await gateway.stop();
    stopped = true;

    // The gateway ended the stream: the client reads its end, or its reset.
    const end = await reader.read().then((chunk) => chunk.done, () => true);
    expect(end).toBe(true);
    await expect(fetch(`${base}/health`)).rejects.toThrow();
  });

  it("stops while two clients listen, one on /events and one on /ws", async () => {
    const response = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${token}` } });
    const reader = response.body!.getReader();
    await reader.read();
    const socket = new WebSocket(`${base.replace(/^http/, "ws")}/ws?token=${token}`);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));

    await gateway.stop();
    stopped = true;

    await closed;
    expect(await reader.read().then((chunk) => chunk.done, () => true)).toBe(true);
  });
});

describe("an event stream asked for while the gateway stops", () => {
  it("refuses a stream asked for once the streams were ended, and does not leave it open", async () => {
    const app = Fastify();
    const events = new EventStreamManager();
    await app.register((await import("@fastify/websocket")).default);
    events.register(app, ["a-token"]);
    await events.end();
    const answer = await app.inject({ method: "GET", url: "/events" });
    expect(answer.statusCode).toBe(503);
    expect(answer.json()).toMatchObject({ error: "GATEWAY_NOT_READY" });
    await app.close();
  });
});
