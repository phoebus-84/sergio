// ---------------------------------------------------------------------------
// "Who decides" changed while a film is under way (ADR-0135)
// ---------------------------------------------------------------------------
// Through the routes a client uses: the control is written, and the status, the
// list of what waits and the claims are read after it. The rule itself is
// tested in the runtime, for a film, a scene, a shot and a library's own.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { EventBus } from "../src/events/bus.js";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerProductionRoutes } from "../src/routes/production.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

const roots: string[] = [];
const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SHOT = "/api/channels/a-film/series/010-shore/episodes/010-sky";
const CONTROL = "/api/films/a-film/units/010-shore/010-sky/control";
type Principal = "operator" | "agent";
interface Stage { stageId: string; state: string; stateReason?: string; stateReasonCode?: string; reviewOf?: string }

async function shot() {
  const root = await mkdtemp(join(tmpdir(), "gw-who-decides-"));
  roots.push(root);
  createFilm(root, { slug: "a-film", title: "A film" });
  createScene(root, { film: "a-film", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "a-film", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  const app = Fastify();
  apps.push(app);
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => {
    request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  registerFilmRoutes(app, { root, bus: new EventBus() });
  registerProductionRoutes(app, {} as unknown as RuntimeClient, new FileSystemWorkspaceService([root]), { libraryRoot: root, operatorKey: "k" });
  await app.ready();

  const ask = async (method: "GET" | "POST" | "PUT", url: string, payload?: object, principal: Principal = "operator") => {
    const res = await app.inject({ method, url, headers: { "x-test-principal": principal }, ...(payload ? { payload } : {}) });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  const stage = async (id: string, principal: Principal = "operator"): Promise<Stage> =>
    (await ask("GET", `${SHOT}/status`, undefined, principal)).data.stages.find((each: Stage) => each.stageId === id);
  const claim = async (id: string, body: object = {}, principal: Principal = "operator") => (await ask("POST", `${SHOT}/stages/${id}/claim`, body, principal)).outcome;
  const perform = async (id: string, file: string, text: string, body: object = {}) => {
    const claimed = await claim(id, body);
    expect(claimed.status, claimed.reason).toBe("claimed");
    await writeFile(join(root, "a-film", "scenes", "010-shore", "shots", "010-sky", "artifacts", file), text);
    return (await ask("POST", `${SHOT}/stages/${id}/complete`, { outputs: [`artifacts/${file}`], leaseId: claimed.leaseId })).outcome;
  };
  const decide = async (decision: "approve" | "reject", body: object = {}) => (await ask("POST", `${SHOT}/stages/media/${decision}`, body)).outcome;
  const control = (pipeline: string) => ask("PUT", CONTROL, { pipeline });
  const waiting = async () => (await ask("GET", "/api/films/a-film/reviews/waiting")).waiting.map((each: { stageId: string }) => each.stageId);
  expect((await perform("plan", "shot-plan.md", "planned")).status).toBe("completed");
  expect((await perform("media", "shot-takes.json", '{"take":1}')).status).toBe("awaiting_review");
  return { ask, stage, claim, perform, decide, control, waiting };
}

describe("a shot changed to film-shot-auto through PUT …/control", () => {
  it("goes on from an approved take, and keeps the approval when it goes back", async () => {
    const { stage, claim, decide, control } = await shot();
    expect((await decide("approve", { reviewOf: (await stage("media")).reviewOf })).status).toBe("approved");
    await control("film-shot-auto");
    expect(await stage("media", "agent")).toMatchObject({ state: "completed" });
    expect(await stage("cut", "agent")).toMatchObject({ state: "runnable" });
    expect((await claim("cut", { dryRun: true }, "agent")).status).toBe("would-run");
    await control("film-shot");
    expect(await stage("media")).toMatchObject({ state: "completed" });
    expect(await stage("cut")).toMatchObject({ state: "runnable" });
  });

  it("goes on from a take that waited, which waits for nobody and takes no decision", async () => {
    const { stage, claim, decide, control, waiting } = await shot();
    expect(await waiting()).toEqual(["media"]);
    const { reviewOf } = await stage("media");
    await control("film-shot-auto");
    expect(await waiting()).toEqual([]);
    const media = await stage("media", "agent");
    expect(media).toMatchObject({ state: "completed" });
    expect(media.stateReason).toBeUndefined();
    expect(await decide("approve", { reviewOf })).toMatchObject({ status: "blocked", reason: '"media" declares no review, so there is nothing to decide' });
    expect((await claim("cut", {}, "agent")).status).toBe("claimed");
  });

  it("is held by a rejected take until it is made again", async () => {
    const { stage, claim, perform, decide, control, waiting } = await shot();
    await decide("reject", { note: "too dark", reviewOf: (await stage("media")).reviewOf });
    await control("film-shot-auto");
    const why = { stateReasonCode: "review", stateReason: expect.stringMatching(/was rejected: too dark.*run again/) };
    expect(await stage("media", "agent")).toMatchObject({ state: "completed", ...why });
    expect(await stage("cut", "agent")).toMatchObject({ state: "blocked", ...why });
    expect(await claim("cut", {}, "agent")).toMatchObject({ status: "blocked", reasonCode: "review" });
    expect((await perform("media", "shot-takes.json", '{"take":2}', { rerun: true })).status).toBe("completed");
    expect(await stage("cut", "agent")).toMatchObject({ state: "runnable" });
    expect(await waiting()).toEqual([]);
  });

  it("changes nothing for a shot that runs film-shot, whatever pipeline a run names", async () => {
    const { ask, stage, waiting } = await shot();
    for (const principal of ["agent", "operator"] as const) {
      const { report } = await ask("POST", `${SHOT}/execute`, { pipeline: "film-shot-auto" }, principal);
      expect(JSON.stringify(report)).toContain("is awaiting review");
    }
    expect(await stage("cut")).toMatchObject({ state: "blocked", stateReasonCode: "review" });
    expect(await waiting()).toEqual(["media"]);
  });
});
