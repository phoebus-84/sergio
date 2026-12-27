// Every review thread the gateway serves is the contracts' ReviewThread
// (#187, ADR-0080): the list, one thread, a thread opened, a message added,
// a message's status changed and a thread resolved, each held to the
// definition its route has in REVIEW_THREAD_ROUTES. A thread stored before,
// in the episode or where threads used to be written, still reads.

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REVIEW_THREAD_ROUTES, validateReviewThread } from "@studio/contracts/src/review-thread.mjs";
import { registerReviewRoutes } from "../src/routes/reviews.js";

type Route = keyof typeof REVIEW_THREAD_ROUTES;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const BASE = "/api/channels/lighthouse/series/keepers/episodes/the-lamp/reviews";

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-review-threads-"));
  roots.push(root);
  const episode = join(root, "lighthouse", "series", "keepers", "episodes", "the-lamp");
  await mkdir(episode, { recursive: true });
  const app = Fastify();
  // Asked with the operator's key, as the server's own hook would say; review-authors.test.ts asks with either.
  app.decorateRequest("principal", "operator");
  registerReviewRoutes(app, { root });
  await app.ready();

  /** The route's answer at `url`, with its status, held to the route's definition. */
  async function answer(route: Route, url: string, payload: Record<string, unknown> | undefined, status: number) {
    const method = route.split(" ")[0] as "GET" | "POST" | "PATCH";
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateReviewThread(REVIEW_THREAD_ROUTES[route], body), `${method} ${url}`).toEqual([]);
    return body;
  }

  return { app, root, episode, answer };
}

const R = {
  list: "GET /api/channels/:channel/series/:series/episodes/:episode/reviews",
  one: "GET /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId",
  open: "POST /api/channels/:channel/series/:series/episodes/:episode/reviews",
  add: "POST /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages",
  change: "PATCH /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages/:messageId",
  resolve: "PATCH /api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/resolve",
} as const satisfies Record<string, Route>;

describe("the review threads the gateway serves (#187)", () => {
  it("names a definition for every route of the threads", () => {
    expect(Object.keys(REVIEW_THREAD_ROUTES).sort()).toEqual(Object.values(R).sort());
  });

  it("serves every thread as ReviewThread: opened, listed, read, a message added, its status changed, the thread resolved", async () => {
    const { answer } = await gateway();
    const empty = await answer(R.open, BASE, { anchor: "render/current" }, 201);
    const opened = await answer(R.open, BASE, { anchor: "script/scene-3", body: "The lamp is lit too early." }, 201);
    expect(opened).toMatchObject({ anchor: "script/scene-3", episodeSlug: "lighthouse/keepers/the-lamp", messages: [{ author: "operator", status: "open" }] });
    const added = await answer(R.add, `${BASE}/${opened.id}/messages`, { author: "pi", body: "Moved it after the storm.", agentStatus: "done" }, 201);
    expect(added.thread.messages).toHaveLength(2);
    const changed = await answer(R.change, `${BASE}/${opened.id}/messages/${added.message.id}`, { status: "acknowledged" }, 200);
    expect(changed.messages[1]).toMatchObject({ status: "acknowledged", agentStatus: "done" });
    const resolved = await answer(R.resolve, `${BASE}/${opened.id}/resolve`, undefined, 200);
    expect(resolved.messages.map((m: { status: string }) => m.status)).toEqual(["resolved", "resolved"]);
    expect((await answer(R.one, `${BASE}/${opened.id}`, undefined, 200)).id).toBe(opened.id);
    expect((await answer(R.one, `${BASE}/${empty.id}`, undefined, 200)).messages).toEqual([]);
    const listed = await answer(R.list, BASE, undefined, 200);
    expect(listed.threads.map((t: { id: string }) => t.id).sort()).toEqual([empty.id, opened.id].sort());
  });

  it("still reads a thread stored before, in the episode and where threads used to be written", async () => {
    const { root, episode, answer } = await gateway();
    const stored = {
      id: "review-1767225600000-ab12",
      anchor: "render/render-002.mp4",
      episodeSlug: "lighthouse/keepers/the-lamp",
      messages: [
        { id: "msg-1767225600000-x1y2z3", author: "operator", body: "Too dark at 0:42.", timestamp: "2026-01-01T00:00:00.000Z", status: "open" },
        { id: "msg-1767225700000-a1b2c3", author: "pi", body: "Lifted the shadows.", timestamp: "2026-01-01T00:01:40.000Z", status: "wont-fix", agentStatus: "waiting" },
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:01:40.000Z",
    };
    await mkdir(join(episode, "reviews"), { recursive: true });
    await writeFile(join(episode, "reviews", `${stored.id}.json`), JSON.stringify(stored, null, 2));
    // Layout 1: beside the channel's own files.
    const legacy = join(root, "lighthouse", "keepers", "the-lamp", "reviews");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "rth-old.json"), JSON.stringify({ ...stored, id: "rth-old", anchor: "script", messages: [] }));
    expect(await answer(R.one, `${BASE}/${stored.id}`, undefined, 200)).toEqual(stored);
    expect((await answer(R.one, `${BASE}/rth-old`, undefined, 200)).anchor).toBe("script");
    expect((await answer(R.list, BASE, undefined, 200)).threads).toHaveLength(2);
    // A message added to it is written into the same file, in the same shape.
    await answer(R.add, `${BASE}/${stored.id}/messages`, { author: "operator", body: "Better." }, 201);
    const disk = JSON.parse(await readFile(join(episode, "reviews", `${stored.id}.json`), "utf-8"));
    expect(disk.messages).toHaveLength(3);
    expect(Object.keys(disk).sort()).toEqual(Object.keys(stored).sort());
  });

  it("serves a stored thread as the contract has it, leaving out what the file holds beside it, and lists none that is not a thread", async () => {
    const { app, episode, answer } = await gateway();
    await mkdir(join(episode, "reviews"), { recursive: true });
    const stored = {
      id: "review-1767225600000-cd34",
      anchor: "render/current",
      episodeSlug: "lighthouse/keepers/the-lamp",
      messages: [{ id: "msg-1", author: "operator", body: "Hold the last shot.", timestamp: "2026-01-01T00:00:00.000Z", note: "by hand" }],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      seenBy: ["operator"],
    };
    await writeFile(join(episode, "reviews", `${stored.id}.json`), JSON.stringify(stored));
    // Not a thread: a message with no author, and a record that is not one at all.
    await writeFile(join(episode, "reviews", "review-broken.json"), JSON.stringify({ ...stored, id: "review-broken", messages: [{ id: "m", body: "?" }] }));
    await writeFile(join(episode, "reviews", "notes.json"), JSON.stringify({ hello: "world" }));
    const one = await answer(R.one, `${BASE}/${stored.id}`, undefined, 200);
    expect(one).not.toHaveProperty("seenBy");
    expect(one.messages[0]).not.toHaveProperty("note");
    expect((await answer(R.list, BASE, undefined, 200)).threads.map((t: { id: string }) => t.id)).toEqual([stored.id]);
    // Asked by its id, a file that is not a thread is one that cannot be read, and is not changed.
    const broken = await app.inject({ method: "GET", url: `${BASE}/review-broken` });
    expect(broken.statusCode).toBe(500);
    expect(broken.json()).toMatchObject({ error: "INTERNAL", details: { threadId: "review-broken" } });
    const before = await readFile(join(episode, "reviews", "review-broken.json"), "utf-8");
    expect((await app.inject({ method: "POST", url: `${BASE}/review-broken/messages`, payload: { author: "operator", body: "?" } })).statusCode).toBe(500);
    expect(await readFile(join(episode, "reviews", "review-broken.json"), "utf-8")).toBe(before);
  });
});
