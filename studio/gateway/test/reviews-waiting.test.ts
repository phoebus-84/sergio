// ---------------------------------------------------------------------------
// What waits for a person's review, and when it is asked or answered (#209)
// ---------------------------------------------------------------------------
// A client that shows "what waits for you" asked every unit's status in turn,
// matched the journal's approval events to its stages by hand, and learnt of a
// rejection by nothing: the stage stays `awaiting_review`, and the publisher
// compared `state` alone.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene } from "@studio/film";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { registerProductionRoutes } from "../src/routes/production.js";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { EventPublisher } from "../src/events/publisher.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import type { WorkspaceService } from "../src/workspace/service.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SCENE = { channel: "a-film", series: "010-shore", episode: "_" };
const SCENE_URL = "/api/channels/a-film/series/010-shore/episodes/_";
const OPERATOR = { "x-test-principal": "operator" };

describe("GET /api/films/:film/reviews/waiting and review.* events (#209)", () => {
  it("lists a scene's stage waiting for review, says its rejection and its approval, and empties", async () => {
    const root = await mkdtemp(join(tmpdir(), "gw-reviews-waiting-"));
    roots.push(root);
    createFilm(root, { slug: "a-film", title: "A film" });
    createScene(root, { film: "a-film", slug: "010-shore", title: "The shore" });

    const app = Fastify();
    app.addHook("preHandler", async (req) => {
      (req as { principal?: string }).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
    });
    const pipelineOf = (_c: string, series: string, episode: string) =>
      series === "_" ? "film-project" : episode === "_" ? "film-scene" : "film-shot";
    const workspace = {
      getEpisode: async (c: string, s: string, e: string) => ({ pipeline: pipelineOf(c, s, e) }),
    } as unknown as WorkspaceService;
    registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
    await app.ready();

    const bus = new EventBus();
    const events: GatewayEvent[] = [];
    bus.subscribe({ send: (event) => events.push(event), close: () => {}, isAlive: () => true });
    const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: "k" });
    await publisher.prime([SCENE], async () => "film-scene");
    const read = async () => {
      await publisher.pollForEpisode(SCENE, "film-scene");
      return events.splice(0).filter((e) => e.type.startsWith("review."));
    };

    const post = async (path: string, payload: Record<string, unknown>) =>
      (await app.inject({ method: "POST", url: `${SCENE_URL}${path}`, headers: OPERATOR, payload })).json();
    const shown = async () =>
      (await app.inject({ method: "GET", url: `${SCENE_URL}/status`, headers: OPERATOR })).json().data.stages.find((s: { stageId: string }) => s.stageId === "direction").reviewOf as string;
    const waiting = async () => {
      const res = await app.inject({ method: "GET", url: "/api/films/a-film/reviews/waiting", headers: OPERATOR });
      expect(res.statusCode).toBe(200);
      const answer = res.json();
      expect(validateLibraryAnswer("ReviewsWaiting", answer)).toEqual([]);
      return answer;
    };

    const claim = await post("/stages/direction/claim", {});
    expect(claim.outcome.status).toBe("claimed");
    await writeFile(join(root, "a-film", "scenes", "010-shore", "artifacts", "scene-direction.md"), "# Direction\n");
    const done = await post("/stages/direction/complete", { outputs: ["artifacts/scene-direction.md"], leaseId: claim.outcome.leaseId });
    expect(done.outcome.status).toBe("awaiting_review");

    const requested = await read();
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({
      channel: "pipeline", type: "review.requested",
      data: { unit: "a-film/010-shore/_", stageId: "direction", origin: "policy" },
    });
    let list = await waiting();
    expect(list.unread).toEqual([]);
    expect(list.waiting).toHaveLength(1);
    expect(list.waiting[0]).toMatchObject({
      unit: "a-film/010-shore/_", level: "scene", stageId: "direction",
      outputArtifacts: ["artifacts/scene-direction.md"],
      request: { at: requested[0]!.data.at, origin: "policy" },
      rejection: null,
    });

    expect((await post("/stages/direction/reject", { note: "the coverage is thin", reviewOf: await shown() })).ok).toBe(true);
    const rejected = await read();
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      type: "review.answered",
      data: { unit: "a-film/010-shore/_", stageId: "direction", decision: "rejected", origin: "human", note: "the coverage is thin" },
    });
    list = await waiting();
    expect(list.waiting).toHaveLength(1);
    expect(list.waiting[0].rejection).toMatchObject({ at: rejected[0]!.data.at, origin: "human", note: "the coverage is thin" });

    // The work done again after the rejection is asked a new review: the old
    // rejection is not shown beside it.
    const again = await post("/stages/direction/claim", { rerun: true });
    expect(again.outcome.status).toBe("claimed");
    await writeFile(join(root, "a-film", "scenes", "010-shore", "artifacts", "scene-direction.md"), "# Direction, covered\n");
    const redone = await post("/stages/direction/complete", { outputs: ["artifacts/scene-direction.md"], leaseId: again.outcome.leaseId });
    expect(redone.outcome.status).toBe("awaiting_review");
    const asked = await read();
    expect(asked).toMatchObject([{ type: "review.requested", data: { stageId: "direction", origin: "policy" } }]);
    list = await waiting();
    expect(list.waiting).toHaveLength(1);
    expect(list.waiting[0].request).toMatchObject({ at: asked[0]!.data.at });
    expect(list.waiting[0].rejection).toBeNull();

    expect((await post("/stages/direction/approve", { reviewOf: await shown() })).ok).toBe(true);
    const approved = await read();
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({ type: "review.answered", data: { stageId: "direction", decision: "approved", origin: "human" } });
    list = await waiting();
    expect(list.waiting).toEqual([]);

    // Nothing new in the journal: nothing said again.
    expect(await read()).toEqual([]);
    publisher.stop();
  });

  it("keeps showing a rejection when a review is asked again with no new work", async () => {
    const root = await mkdtemp(join(tmpdir(), "gw-reviews-waiting-"));
    roots.push(root);
    createFilm(root, { slug: "a-film", title: "A film" });
    createScene(root, { film: "a-film", slug: "010-shore", title: "The shore" });
    const app = Fastify();
    app.addHook("preHandler", async (req) => {
      (req as { principal?: string }).principal = req.headers["x-test-principal"] === "operator" ? "operator" : "agent";
    });
    const workspace = { getEpisode: async () => ({ pipeline: "film-scene" }) } as unknown as WorkspaceService;
    registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
    await app.ready();
    const post = async (path: string, payload: Record<string, unknown>, headers: Record<string, string> = OPERATOR) =>
      (await app.inject({ method: "POST", url: `${SCENE_URL}${path}`, headers, payload })).json();
    const shown = async () =>
      (await app.inject({ method: "GET", url: `${SCENE_URL}/status`, headers: OPERATOR })).json().data.stages.find((s: { stageId: string }) => s.stageId === "direction").reviewOf as string;
    const waiting = async () =>
      (await app.inject({ method: "GET", url: "/api/films/a-film/reviews/waiting", headers: OPERATOR })).json();

    const claim = await post("/stages/direction/claim", {});
    await writeFile(join(root, "a-film", "scenes", "010-shore", "artifacts", "scene-direction.md"), "# Direction\n");
    await post("/stages/direction/complete", { outputs: ["artifacts/scene-direction.md"], leaseId: claim.outcome.leaseId });
    await post("/stages/direction/reject", { note: "the coverage is thin", reviewOf: await shown() });
    // The agent asks again, having done nothing (pva_request_approval).
    expect((await post("/stages/direction/approve", { request: true, note: "please look again" }, {})).ok).toBe(true);

    const list = await waiting();
    expect(list.waiting).toHaveLength(1);
    expect(list.waiting[0].request).toMatchObject({ origin: "agent", note: "please look again" });
    expect(list.waiting[0].rejection).toMatchObject({ origin: "human", note: "the coverage is thin" });
  });

  it("answers 404 for a film that is not in the library", async () => {
    const root = await mkdtemp(join(tmpdir(), "gw-reviews-waiting-"));
    roots.push(root);
    const app = Fastify();
    const workspace = { getEpisode: async () => null } as unknown as WorkspaceService;
    registerProductionRoutes(app, {} as unknown as RuntimeClient, workspace, { libraryRoot: root, operatorKey: "k" });
    await app.ready();
    const res = await app.inject({ method: "GET", url: "/api/films/no-film/reviews/waiting" });
    expect(res.statusCode).toBe(404);
  });
});
