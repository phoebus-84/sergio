// ---------------------------------------------------------------------------
// A refusal of a request's credential is final
// ---------------------------------------------------------------------------
// Fastify goes on to the next hook, and to the route, until the answer has
// left. A refusal sent by a hook that only ends is on its way still while an
// `onSend` hook works on it: whatever runs next then runs for a request with
// no credential. The gateway's hook answers with the reply, which stops there.

import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";

const ran: string[] = [];
// The gateway's app is ready when it is made: what is added to it is, just before, after all of its own.
vi.mock("fastify", async (original) => {
  const real = await original<typeof import("fastify")>();
  const make = ((...args: Parameters<typeof real.default>) => {
    const app = real.default(...args);
    const ready = app.ready.bind(app);
    let added = false;
    app.ready = ((...rest: []) => {
      if (!added) {
        added = true;
        app.addHook("preHandler", (_request, _reply, done) => { ran.push("a later hook"); done(); });
        app.addHook("onSend", async (_request, _reply, payload) => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return payload;
        });
        app.route({ method: ["GET", "POST"], url: "/api/held", handler: async () => { ran.push("the route"); return {}; } });
      }
      return ready(...rest);
    }) as typeof app.ready;
    return app;
  }) as typeof real.default;
  return { ...real, default: Object.assign(make, real.default), fastify: make };
});

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it("runs no later hook and no route, however long the answer takes to leave", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "auth-final-"));
  cleanups.push(() => rmSync(scratch, { recursive: true, force: true }));
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [join(scratch, "library")] });
  config.token.file = join(scratch, "token");
  config.operatorKey.file = join(scratch, "operator-key");
  config.logging.level = "fatal";
  const gateway = await createGateway(config, resolveToken(config.token));
  const operator = resolveOperatorKey(config.operatorKey.file);
  const base = await gateway.start();
  cleanups.push(() => gateway.stop());
  for (const method of ["GET", "POST"]) {
    for (const headers of [{}, { authorization: "Bearer wrong" }] as Record<string, string>[]) {
      expect((await fetch(`${base}/api/held`, { method, headers })).status).toBe(401);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ran).toEqual([]);
    }
  }
  expect((await fetch(`${base}/api/held`, { headers: { authorization: `Bearer ${operator}` } })).status).toBe(200);
  expect(ran).toEqual(["a later hook", "the route"]);
});
