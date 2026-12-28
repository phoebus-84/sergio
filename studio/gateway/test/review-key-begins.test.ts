// A reply to a thread that is not there starts nothing: it is refused before
// the request's key says that its work begins (requests/keys.ts `workStarts`).

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const begun = vi.hoisted(() => ({ times: 0 }));
vi.mock("../src/requests/keys.js", async (original) => ({ ...await original<object>(), workStarts: async () => { begun.times += 1; } }));
const { registerReviewRoutes } = await import("../src/routes/reviews.js");

const REVIEWS = "/api/channels/harbour/series/boats/episodes/one/reviews";
let root: string;
let app: FastifyInstance;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "gw-review-key-"));
  mkdirSync(join(root, "harbour/series/boats/episodes/one"), { recursive: true });
  app = Fastify();
  app.decorateRequest("principal", "operator");
  registerReviewRoutes(app, { root });
  await app.ready();
});
afterAll(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });

it("begins for a thread that is there, and not for one that is not", async () => {
  const { id } = (await app.inject({ method: "POST", url: REVIEWS, payload: { anchor: "script" } })).json();
  begun.times = 0;
  const reply = (thread: string) => app.inject({ method: "POST", url: `${REVIEWS}/${thread}/messages`, payload: { body: "b" } });
  expect([(await reply("none")).statusCode, begun.times]).toEqual([404, 0]);
  expect([(await reply(id)).statusCode, begun.times]).toEqual([201, 1]);
});
