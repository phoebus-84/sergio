// What a person's routes write goes where the unit really is, and a name in a
// request is held before it is used (ADR-0104). On a bare Fastify over a
// scratch library with a folder outside it, which stays as it was.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { EventBus } from "../src/events/bus.js";
import { registerAssetRoutes } from "../src/routes/assets.js";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerMusicRoutes } from "../src/routes/music.js";
import { registerReviewRoutes } from "../src/routes/reviews.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";

let scratch: string, root: string, outside: string, app: FastifyInstance;
const EPISODE = "/api/channels/canale/series/serie/episodes/uno";
const episode = () => join(root, "canale/series/serie/episodes/uno");
const shot = () => join(root, "tide/scenes/010-shore/shots/010-sky");

beforeEach(async () => {
  scratch = mkdtempSync(join(tmpdir(), "gw-place-"));
  root = join(scratch, "library");
  outside = join(scratch, "elsewhere");
  mkdirSync(episode(), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, "canale/channel.json"), "{}");
  createFilm(root, { slug: "tide", title: "Tide" });
  createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated" });
  app = Fastify();
  const bus = new EventBus();
  registerFilmRoutes(app, { root, bus });
  registerReviewRoutes(app, { root, bus } as never);
  const prefix = "/api/channels/:channel/series/:series/episodes/:episode";
  registerAssetRoutes(app, root);
  registerMusicRoutes(app, { root, level: "episode", prefix });
  registerWorkspaceFileRoutes(app, { root, level: "episode", prefix } as never);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(scratch, { recursive: true, force: true });
});
const ask = async (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: Record<string, unknown>) => {
  const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: response.json() };
};

describe("a route writes inside the unit", () => {
  it("moves nothing out of it, or into it, through a link", async () => {
    writeFileSync(join(episode(), "a.md"), "mine");
    writeFileSync(join(outside, "b.md"), "theirs");
    symlinkSync(outside, join(episode(), "away"), "dir");
    for (const [from, to] of [["a.md", "away/a.md"], ["away/b.md", "b.md"]]) {
      expect((await ask("POST", `${EPISODE}/move`, { from, to })).status, `${from} → ${to}`).toBe(403);
    }
    expect([readdirSync(outside), readFileSync(join(episode(), "a.md"), "utf-8")]).toEqual([["b.md"], "mine"]);
    expect((await ask("POST", `${EPISODE}/move`, { from: "a.md", to: "notes/a.md" })).status).toBe(200);
  });

  it("works on the music of no folder that leads out of the level", async () => {
    mkdirSync(join(outside, "music"));
    writeFileSync(join(outside, "music/theirs.strudel"), "s(\"bd\")");
    symlinkSync(outside, join(episode(), "away"), "dir");
    expect(await ask("GET", `${EPISODE}/music?within=away`)).toMatchObject({ status: 403, body: { error: "forbidden" } });
    expect((await ask("POST", `${EPISODE}/music/render`, { within: "away", path: "music/theirs.strudel", cycles: 1 })).status).toBe(403);
    expect(readdirSync(outside)).toEqual(["music"]);
    expect((await ask("GET", `${EPISODE}/music`)).status).toBe(200);
  });

  it("selects no asset in a manifest that is kept through a link that leads out", async () => {
    const manifest = JSON.stringify({ assets: [{ id: "g", sceneId: "s", attempts: [{ id: "a", sceneId: "s", kind: "image", state: "ready", filePath: "assets/images/a.png", provenance: { createdAt: "2026-08-01T00:00:00Z" } }] }] });
    writeFileSync(join(outside, "manifest.json"), manifest);
    symlinkSync(outside, join(episode(), "assets"), "dir");
    expect(await ask("POST", `${EPISODE}/assets/select`, { attemptId: "a" })).toMatchObject({ status: 409, body: { error: "outside" } });
    expect(readFileSync(join(outside, "manifest.json"), "utf-8")).toBe(manifest);
    expect(readdirSync(outside)).toEqual(["manifest.json"]);
  });

  it("writes no thread, and no unit's control, through a link that leads out", async () => {
    symlinkSync(outside, join(episode(), "reviews"), "dir");
    const thread = await ask("POST", `${EPISODE}/reviews`, { anchor: "script", body: "Look here" });
    expect(thread).toMatchObject({ status: 409, body: { error: "outside" } });
    // Nor changes one that is there.
    const theirs = JSON.stringify({ id: "t1", anchor: "script", episodeSlug: "a/b/c", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages: [{ id: "m1", author: "pi", body: "Look", timestamp: "2026-01-01T00:00:00.000Z", status: "open" }] });
    writeFileSync(join(outside, "t1.json"), theirs);
    for (const [method, path, body] of [["PATCH", "/messages/m1", { status: "resolved" }], ["PATCH", "/resolve", undefined], ["POST", "/messages", { body: "More" }]] as const) {
      expect(await ask(method, `${EPISODE}/reviews/t1${path}`, body), path).toMatchObject({ status: 409, body: { error: "outside" } });
    }
    expect(readFileSync(join(outside, "t1.json"), "utf-8")).toBe(theirs);
    rmSync(join(outside, "t1.json"));
    symlinkSync(join(outside, "pipeline.yaml"), join(shot(), "pipeline.yaml"));
    expect(await ask("PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: "shot" })).toMatchObject({ status: 409, body: { error: "outside" } });
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe("a request's name is held before it is used", () => {
  it("a film's, before its styles are looked for", async () => {
    mkdirSync(join(outside, "styles/theirs"), { recursive: true });
    const refused = await ask("POST", "/api/films", { slug: "../elsewhere", title: "X", style: "nothing-like-it" });
    expect(refused).toMatchObject({ status: 400, body: { error: "bad-slug" } });
  });
});
