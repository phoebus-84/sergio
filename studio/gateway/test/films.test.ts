// A film through the gateway: listed beside the channels, read as a tree,
// its cut edited by a person, shown at a frame and rendered.

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleCut, createFilm, createScene, createShot, cutPath, editCut, filmUnit, readCut, sceneUnit, shotUnit } from "@studio/film";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerFootageRoutes } from "../src/routes/footage.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function film() {
  const root = await mkdtemp(join(tmpdir(), "gw-films-"));
  roots.push(root);
  createFilm(root, { slug: "tide", title: "Tide", logline: "A keeper counts the waves.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "020-lamp", title: "The lamp", sequence: "night", act: "I" });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore", sequence: "dusk" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "020-wave", title: "A wave", source: "footage" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  await mkdir(join(root, "lessons", "series", "poems", "episodes", "ep01"), { recursive: true });
  const events: GatewayEvent[] = [];
  const bus = new EventBus();
  bus.subscribe({ send: (event) => events.push(event), close: () => undefined, isAlive: () => true });
  const app = Fastify();
  // The credential a request came with, as the auth middleware sets it: the
  // operator key is a person's, anything else the agent's.
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => {
    request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  registerFilmRoutes(app, { root, bus });
  registerFootageRoutes(app, { root });
  await app.ready();
  return { app, root, events };
}

describe("a picture kept as a reference only (ADR-0095)", () => {
  it("is refused as footage and in a cut, 409 reference-only with the sentence, and nothing is written", async () => {
    const { app, root } = await film();
    const still = Buffer.from("a frame");
    const picture = join(root, "tide", "references", "ferry.png");
    await mkdir(join(root, "tide", "references"), { recursive: true });
    await writeFile(picture, still);
    await writeFile(join(root, "tide", referenceRecordPath("ferry")), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
      file: { path: "references/ferry.png", hash: `sha256:${createHash("sha256").update(still).digest("hex")}`, bytes: still.length, mime: "image/png", width: 2, height: 2 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
    }));
    const refused = { error: "reference-only", message: expect.stringMatching(/is kept as a reference only: it is a frame of «A made-up film»/) };
    // Nothing a body says takes the place of the look.
    const footage = await app.inject({ method: "POST", url: "/api/films/tide/footage", payload: { files: [picture], references: null } });
    expect([footage.statusCode, footage.json()]).toEqual([409, expect.objectContaining(refused)]);
    expect((await app.inject("/api/films/tide/footage")).json()).toEqual([]);
    const assembled = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/010-sky/cut/assemble", headers: { "x-test-principal": "operator" }, payload: { media: "project:references/ferry.png" } });
    expect([assembled.statusCode, assembled.json()]).toEqual([409, expect.objectContaining(refused)]);
    expect(readCut(root, shotUnit("tide", "010-shore", "010-sky")).exists).toBe(false);
  });
});

describe("nothing a request asks goes through a link of a unit's own folders", () => {
  const cut = (root: string) => editCut(root, shotUnit("tide", "010-shore", "010-sky"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 12 } }]);
  const outsideOf = async (root: string) => {
    const outside = `${root}-outside`;
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "precious.txt"), "theirs");
    return outside;
  };

  it.skipIf(!hasFfmpeg)("a frame asked where .making, .cache or .cache/previews is a link: refused, and the folder it leads to is as it was", async () => {
    const { app, root } = await film();
    cut(root);
    const sky = join(root, "tide/scenes/010-shore/shots/010-sky");
    const outside = await outsideOf(root);
    for (const at of [".making", ".cache", ".cache/previews"]) {
      await mkdir(join(sky, at, ".."), { recursive: true });
      await symlink(outside, join(sky, at));
      const res = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/010-sky/cut/frame", payload: { frame: 3, width: 160 } });
      expect(res.statusCode, `${at}: ${res.body}`).toBe(409);
      expect(res.json()).toMatchObject({ error: "ENGINE_FOLDER" });
      expect(readdirSync(outside), at).toEqual(["precious.txt"]);
      await rm(join(sky, at.split("/")[0]!), { recursive: true });
    }
    await rm(outside, { recursive: true });
    await app.close();
  });

  it.skipIf(!hasFfmpeg)("a render whose cache is a link is refused, and draws nothing through it", async () => {
    const { app, root, events } = await film();
    cut(root);
    const sky = join(root, "tide/scenes/010-shore/shots/010-sky");
    const outside = await outsideOf(root);
    for (const at of [".cut", ".cut/scratch", ".cache", ".cache/media", ".cache/media/cut-pieces"]) {
      for (const own of [".cut", ".cache"]) await rm(join(sky, own), { recursive: true, force: true });
      await mkdir(join(sky, at, ".."), { recursive: true });
      await symlink(outside, join(sky, at));
      const from = events.length;
      await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/010-sky/cut/render", payload: { quality: "preview", force: true } });
      await expect.poll(() => events.slice(from).some((e) => e.type === "render.failed" || e.type === "render.completed"), { timeout: 60_000, interval: 50 }).toBe(true);
      expect(readdirSync(outside), at).toEqual(["precious.txt"]);
      expect(events.slice(from).at(-1), at).toMatchObject({ type: "render.failed", data: { code: "ENGINE_FOLDER", message: expect.stringMatching(/^tide\/.*not a folder of its own/) } });
    }
    await rm(outside, { recursive: true });
    await app.close();
  });

  it.skipIf(!hasFfmpeg)("a render whose output leads out lands nowhere but the unit's recovered files, whatever id was sent", async () => {
    const { app, root, events } = await film();
    cut(root);
    const sky = join(root, "tide/scenes/010-shore/shots/010-sky");
    const outside = await outsideOf(root);
    await rm(join(sky, "output"), { recursive: true, force: true });
    await symlink(outside, join(sky, "output"));
    for (const id of ["../../../zz-escaped", "run_01KCAW2Q0000000000000000G1"]) {
      const from = events.length;
      const started = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/010-sky/cut/render", headers: { "x-correlation-id": id }, payload: { quality: "preview" } });
      expect(started.statusCode, started.body).toBe(202);
      await expect.poll(() => events.slice(from).some((e) => e.type === "render.failed" || e.type === "render.completed"), { timeout: 60_000, interval: 50 }).toBe(true);
      expect(events.slice(from).map((e) => e.type)).toContain("render.failed");
    }
    expect(readdirSync(outside)).toEqual(["precious.txt"]);
    expect(readdirSync(join(root, "..")).filter((name) => name.includes("zz-escaped"))).toEqual([]);
    expect(existsSync(join(root, "_recovered"))).toBe(false);
    const runs = readdirSync(join(sky, ".cache/recovered"));
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run).toMatch(/^step_[0-9a-f-]{36}$/);
    await rm(outside, { recursive: true });
    await app.close();
  });
});

describe("a film in the library listing", () => {
  it("is listed beside the channels, its scenes in running order and its shots in cutting order", async () => {
    const { root } = await film();
    const workspace = new FileSystemWorkspaceService([root]);
    expect(await workspace.listChannels()).toEqual([
      { slug: "lessons", title: null, seriesCount: 1, kind: "channel" },
      { slug: "tide", title: "Tide", seriesCount: 2, kind: "film" },
    ]);
    expect(await workspace.listSeries("tide")).toEqual([
      { slug: "020-lamp", title: "The lamp", episodeCount: 0, sequence: "night", act: "I" },
      { slug: "010-shore", title: "The shore", episodeCount: 2, sequence: "dusk", act: null },
    ]);
    const shots = await workspace.listEpisodes("tide", "010-shore");
    expect(shots.map((shot) => [shot.slug, shot.title, shot.status, shot.pipeline])).toEqual([
      ["010-sky", "The sky", "idle", "film-shot"],
      ["020-wave", "A wave", "idle", "film-shot"],
    ]);
  });

  it("describes each of a film's units by its cut and render, and names each level's pipeline", async () => {
    const { root } = await film();
    const workspace = new FileSystemWorkspaceService([root]);
    editCut(root, shotUnit("tide", "010-shore", "010-sky"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 12 } }]);
    await assembleCut(root, sceneUnit("tide", "010-shore"));
    expect(await workspace.getEpisode("tide", "010-shore", "010-sky")).toMatchObject({ title: "The sky", status: "running", pipeline: "film-shot", scenes: [], render: null });
    expect(await workspace.getEpisode("tide", "010-shore", "_")).toMatchObject({ title: "The shore", status: "blocked", pipeline: "film-scene", blocked: true });
    expect(await workspace.getEpisode("tide", "_", "_")).toMatchObject({ title: "Tide", status: "idle", pipeline: "film-project" });
    expect(await workspace.getEpisode("tide", "010-shore", "nowhere")).toBeNull();
  });
});

describe("film routes", () => {
  it("serves the films, the formats and the effects", async () => {
    const { app } = await film();
    expect((await app.inject({ method: "GET", url: "/api/films" })).json()).toEqual([
      { slug: "tide", title: "Tide", logline: "A keeper counts the waves.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } },
    ]);
    expect((await app.inject({ method: "GET", url: "/api/film-formats" })).json().map((f: { id: string }) => f.id)).toContain("scope-24");
    const effects = (await app.inject({ method: "GET", url: "/api/cut-effects" })).json();
    expect(effects.find((e: { type: string }) => e.type === "exposure")).toMatchObject({ domain: "video", params: { stops: { kind: "number", min: -3, max: 3 } } });
    await app.close();
  });

  it("serves the film as a tree in running order, with where each unit stands and what is next", async () => {
    const { app } = await film();
    const tree = (await app.inject({ method: "GET", url: "/api/films/tide/tree" })).json();
    expect(tree).toMatchObject({ slug: "tide", key: "tide/_/_", url: "/library/tide", rendering: null, totals: { scenes: 2, shots: 2 } });
    expect(tree.scenes.map((s: { slug: string; sequence: string; url: string }) => [s.slug, s.sequence, s.url])).toEqual([
      ["020-lamp", "night", "/library/tide/scenes/020-lamp"],
      ["010-shore", "dusk", "/library/tide/scenes/010-shore"],
    ]);
    expect(tree.scenes[1].shots.map((s: { key: string; status: { state: string } }) => [s.key, s.status.state])).toEqual([
      ["tide/010-shore/010-sky", "no-cut"], ["tide/010-shore/020-wave", "no-cut"],
    ]);
    expect(tree.next[0]).toMatchObject({ unit: "tide/020-lamp/_", state: "no-cut" });
    expect((await app.inject({ method: "GET", url: "/api/films/nothing/tree" })).statusCode).toBe(404);
    await app.close();
  });

  it("makes scenes and shots, refusing what cannot be one", async () => {
    const { app, root } = await film();
    const scene = await app.inject({ method: "POST", url: "/api/films/tide/scenes", payload: { slug: "030-dawn", title: "Dawn", sequence: "dusk" } });
    expect(scene.statusCode).toBe(201);
    const shot = await app.inject({ method: "POST", url: "/api/films/tide/scenes/030-dawn/shots", payload: { slug: "010-sun", title: "The sun", source: "stock" } });
    expect(shot.statusCode).toBe(201);
    expect(existsSync(join(root, "tide/scenes/030-dawn/shots/010-sun/shot.yaml"))).toBe(true);
    expect((await app.inject({ method: "POST", url: "/api/films/tide/scenes/030-dawn/shots", payload: { slug: "Bad Slug", title: "x", source: "stock" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/films", payload: { slug: "lessons", title: "Lessons" } })).json().error).toBe("name-taken");
    await app.close();
  });

  it("changes a manifest through its contract, and an order", async () => {
    const { app } = await film();
    const url = "/api/films/tide/units/010-shore/010-sky/manifest";
    expect((await app.inject({ method: "GET", url })).json()).toMatchObject({ level: "shot", manifest: { title: "The sky", source: "generated" }, problems: [] });
    const changed = await app.inject({ method: "PUT", url, payload: { set: { size: "wide", durationSeconds: 2.5, notes: null } } });
    expect(changed.json().manifest).toMatchObject({ size: "wide", durationSeconds: 2.5 });
    const refused = await app.inject({ method: "PUT", url, payload: { set: { size: "enormous" } } });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().details.problems[0]).toMatchObject({ code: "enum", path: "$.size" });
    expect((await app.inject({ method: "PUT", url, payload: { set: { slug: "other" } } })).statusCode).toBe(400);
    const ordered = await app.inject({ method: "PUT", url: "/api/films/tide/units/010-shore/_/manifest", payload: { order: ["020-wave", "010-sky"] } });
    expect(ordered.json().manifest.shots).toEqual(["020-wave", "010-sky"]);
    await app.close();
  });

  it("says which pipeline a unit runs, and lets a level decide for the levels under it", async () => {
    const { app, root } = await film();
    const shot = "/api/films/tide/units/010-shore/010-sky/control";
    expect((await app.inject({ method: "GET", url: shot })).json()).toMatchObject({ level: "shot", pipeline: "film-shot", declared: { pipeline: null } });
    const set = await app.inject({ method: "PUT", url: "/api/films/tide/units/_/_/control", payload: { shots: "film-shot-auto", scenes: "film-scene-auto" } });
    expect(set.json()).toMatchObject({ level: "film", pipeline: "film-project", declared: { pipeline: null, scenes: "film-scene-auto", shots: "film-shot-auto" } });
    expect((await app.inject({ method: "GET", url: shot })).json().pipeline).toBe("film-shot-auto");
    // One scene directed by a person in an automatic film; one shot of it its own way.
    await app.inject({ method: "PUT", url: "/api/films/tide/units/010-shore/_/control", payload: { shots: "film-shot-directed" } });
    expect((await app.inject({ method: "GET", url: shot })).json().pipeline).toBe("film-shot-directed");
    await app.inject({ method: "PUT", url: shot, payload: { pipeline: "film-shot" } });
    expect((await app.inject({ method: "GET", url: shot })).json()).toMatchObject({ pipeline: "film-shot", declared: { pipeline: "film-shot" } });
    await app.inject({ method: "PUT", url: shot, payload: { pipeline: null } });
    expect((await app.inject({ method: "GET", url: shot })).json().pipeline).toBe("film-shot-directed");
    expect(readFileSync(join(root, "tide", "pipeline.yaml"), "utf-8")).toBe("shots: film-shot-auto\nscenes: film-scene-auto\n");
    expect((await app.inject({ method: "PUT", url: shot, payload: { shots: "film-shot" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: shot, payload: { pipeline: "Not An Id" } })).statusCode).toBe(400);
    await app.close();
  });

  it("writes a person's edit of a cut only on the revision it was made on", async () => {
    const { app, events } = await film();
    const url = "/api/films/tide/units/010-shore/010-sky/cut";
    expect((await app.inject({ method: "GET", url })).json()).toMatchObject({ exists: false, cut: null, status: { state: "no-cut" } });
    const lockedClip = { op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 24, locked: true } };
    // Sent with no operator key, the edit is the agent's, and the agent locks nothing (#229).
    const byAgent = await app.inject({ method: "PUT", url, payload: { expectedRevision: 0, ops: [lockedClip] } });
    expect(byAgent.statusCode).toBe(400);
    expect(byAgent.json().message).toMatch(/only a person locks or unlocks/);
    const first = await app.inject({ method: "PUT", url, headers: { "x-test-principal": "operator" }, payload: { expectedRevision: 0, ops: [lockedClip] } });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ cut: { revision: 1 }, status: { state: "not-rendered" } });
    // Who wrote it is the credential, not a constant (#229).
    expect(events.at(-1)).toMatchObject({ type: "cut.changed", episodeSlug: "tide/010-shore/010-sky", data: { by: "human", change: "edit" } });

    // The clip is a person's lock: the whole cuts below are a person's edits (the agent's is refused, #266).
    const cut = first.json().cut;
    cut.tracks[0].clips[0].duration = 48;
    const person = { "x-test-principal": "operator" };
    expect((await app.inject({ method: "PUT", url, headers: person, payload: { cut, expectedRevision: 1 } })).json().cut).toMatchObject({ revision: 2 });
    expect((await app.inject({ method: "PUT", url, headers: person, payload: { cut, expectedRevision: 1 } })).statusCode).toBe(409);
    expect((await app.inject({ method: "PUT", url, headers: person, payload: { cut } })).statusCode).toBe(400);
    cut.tracks[0].clips[0].duration = 0;
    const invalid = await app.inject({ method: "PUT", url, headers: person, payload: { cut, expectedRevision: 2 } });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().details.problems[0].path).toBe("$.tracks[0].clips[0].duration");

    const assembled = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/_/cut/assemble", payload: {} });
    expect(assembled.json().notes).toEqual(["010-sky: added, 48 frames (its cut)", "020-wave: added, 48 frames (a placeholder: it has no cut yet)"]);
    const check = (await app.inject({ method: "GET", url: "/api/films/tide/units/010-shore/_/cut/check" })).json();
    expect(check.problems.map((p: { code: string }) => p.code)).toEqual(["unit-not-rendered", "unit-not-rendered"]);
    await app.close();
  });

  it("holds a cut changed outside the tools against a lock, until a person keeps it", async () => {
    const { app, root } = await film();
    const shot = shotUnit("tide", "010-shore", "010-sky");
    const url = "/api/films/tide/units/010-shore/010-sky/cut";
    editCut(root, shot, [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#101820" }, duration: 24, locked: true } }], { editor: "person" });

    // Written straight to the file, as an agent with a shell would.
    const file = join(root, "tide", "scenes", "010-shore", "shots", "010-sky", "artifacts", "cut.json");
    const cut = JSON.parse(readFileSync(file, "utf-8"));
    cut.tracks[0].clips[0].duration = 12;
    writeFileSync(file, JSON.stringify(cut));

    const view = (await app.inject({ method: "GET", url })).json();
    expect(view.outside).toMatchObject({ held: true, touched: ['clip "c"'], mode: "guarded" });
    expect(view.status).toMatchObject({ state: "blocked", outside: { held: true } });
    expect(view.status.reason).toMatch(/changed outside the studio's tools/);
    const check = (await app.inject({ method: "GET", url: `${url}/check` })).json();
    expect(check.problems[0]).toMatchObject({ code: "outside-change", severity: "error" });

    // Keeping it is a person's: the agent's credential is refused (ADR-0073).
    const byAgent = await app.inject({ method: "POST", url: `${url}/accept` });
    expect(byAgent.statusCode).toBe(403);
    expect(byAgent.json().error).toBe("operator");
    const kept = await app.inject({ method: "POST", url: `${url}/accept`, headers: { "x-test-principal": "operator" } });
    expect(kept.statusCode).toBe(200);
    expect(kept.json()).toMatchObject({ outside: null, cut: { revision: 1 } });
    expect(kept.json().cut.tracks[0].clips[0].duration).toBe(12);
    expect(kept.json().status.reason).not.toMatch(/outside/);
    await app.close();
  });

  it.skipIf(!hasFfmpeg)("shows a frame of a cut, renders it once at a time, and says when it is done", async () => {
    const { app, root, events } = await film();
    editCut(root, shotUnit("tide", "010-shore", "010-sky"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 12 } }]);
    editCut(root, shotUnit("tide", "010-shore", "020-wave"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#305020" }, duration: 12 } }]);
    await assembleCut(root, sceneUnit("tide", "010-shore"));
    editCut(root, filmUnit("tide"), [{ op: "add-clip", track: "v1", clip: { id: "010-shore", source: { unit: "010-shore" }, duration: 24 } }]);

    const frame = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/010-sky/cut/frame", payload: { frame: 3, width: 160 } });
    expect(frame.json()).toMatchObject({ frame: 3, url: "/library/tide/scenes/010-shore/shots/010-sky/.cache/previews/frame-000003-r1.jpg" });
    // A cache of what the cut says: asked again it is written over, with no line and nothing kept (ADR-0088).
    await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/010-sky/cut/frame", payload: { frame: 3, width: 320 } });
    const sky = join(root, "tide/scenes/010-shore/shots/010-sky");
    expect(existsSync(join(sky, ".cache/previews/frame-000003-r1.jpg"))).toBe(true);
    expect([existsSync(join(sky, ".revisions")), readFileSync(join(sky, "journal/events.jsonl"), "utf-8")]).toEqual([false, expect.not.stringContaining("frames/")]);

    expect((await app.inject({ method: "POST", url: "/api/films/tide/units/020-lamp/_/cut/render", payload: {} })).statusCode).toBe(409);
    const started = await app.inject({ method: "POST", url: "/api/films/tide/units/_/_/cut/render", payload: { quality: "final" } });
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ rendering: "tide/_/_", quality: "final" });
    const second = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/_/cut/render", payload: {} });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe("render-in-progress");
    expect((await app.inject({ method: "GET", url: "/api/films/tide/tree" })).json().rendering).toMatchObject({ unit: "tide/_/_" });

    await expect.poll(() => events.some((e) => e.type === "render.completed" || e.type === "render.failed"), { timeout: 60_000, interval: 100 }).toBe(true);
    const done = events.find((e) => e.type === "render.completed")!;
    expect(done.data).toMatchObject({ unit: "tide/_/_", quality: "final", current: true, frames: 24 });
    // Its frame rate and size, so a client can place a frame in it without opening the file (#245).
    expect(done.data).toMatchObject({ fps: 24, width: expect.any(Number), height: expect.any(Number) });
    // The studio says what the render drew and what it kept: the gateway passes the render's own count on.
    expect(done.data.work).toMatchObject({ pictureChunks: expect.any(Number), pictureReused: expect.any(Number) });
    expect((done.data.units as { unit: string }[]).map((u) => u.unit)).toEqual(["tide/010-shore/010-sky", "tide/010-shore/020-wave", "tide/010-shore/_", "tide/_/_"]);
    expect(existsSync(join(root, done.data.path as string))).toBe(true);
    expect(events.some((e) => e.type === "render.progress")).toBe(true);

    const tree = (await app.inject({ method: "GET", url: "/api/films/tide/tree" })).json();
    expect(tree).toMatchObject({ rendering: null, status: { state: "current" } });
    expect(tree.status.final).toMatchObject({ frames: 24, fps: 24, width: done.data.width, height: done.data.height });
    expect(tree.renderUrl).toMatch(/^\/library\/tide\/output\/final-\d+-[a-f0-9]{8}\.mp4$/);
    expect((await app.inject({ method: "DELETE", url: "/api/films/tide/render" })).statusCode).toBe(404);
    await app.close();
  }, 120_000);
});

describe("a render's quality (#247)", () => {
  for (const quality of ["draft", "Preview", 2]) {
    it(`refuses ${JSON.stringify(quality)}, naming final and preview, and starts nothing`, async () => {
      const { app, events } = await film();
      const res = await app.inject({ method: "POST", url: "/api/films/tide/units/_/_/cut/render", payload: { quality } });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "bad-input" });
      expect(res.json().message).toMatch(/final.*preview/);
      expect(events.filter((event) => event.type.startsWith("render"))).toEqual([]);
      const check = await app.inject({ method: "GET", url: `/api/films/tide/units/_/_/cut/check?quality=${quality}` });
      expect(check.statusCode).toBe(400);
      expect(check.json()).toMatchObject({ error: "bad-input" });
    });
  }

  it("takes a null quality as the default, final", async () => {
    const { app } = await film();
    // The test film has no cut: past the quality, the render is refused for that.
    const res = await app.inject({ method: "POST", url: "/api/films/tide/units/_/_/cut/render", payload: { quality: null } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("no-cut");
  });

  for (const query of ["quality=", "quality=final&quality=preview"]) {
    it(`refuses a check asked with ${query}`, async () => {
      const { app } = await film();
      const res = await app.inject({ method: "GET", url: `/api/films/tide/units/_/_/cut/check?${query}` });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "bad-input" });
    });
  }

  it("takes an absent quality as final, and preview as preview", async () => {
    const { app } = await film();
    expect((await app.inject({ method: "GET", url: "/api/films/tide/units/_/_/cut/check" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/films/tide/units/_/_/cut/check?quality=preview" })).statusCode).toBe(200);
  });
});

describe("an assemble's body (#250)", () => {
  const assemble = "/api/films/tide/units/010-shore/010-sky/cut/assemble";
  const sky = shotUnit("tide", "010-shore", "010-sky");
  const color = [{ op: "add-clip" as const, track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 12 } }];

  /** The film, with a picture for the sky to be cut from. */
  async function withPicture() {
    const made = await film();
    await mkdir(join(made.root, "tide/scenes/010-shore/shots/010-sky/assets/images"), { recursive: true });
    spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=navy:size=160x90", "-frames:v", "1", join(made.root, "tide/scenes/010-shore/shots/010-sky/assets/images/sky.png")]);
    return made;
  }

  for (const [what, body, code] of [
    ["a field it does not take", { medium: "assets/images/sky.png" }, "additionalProperties"],
    ["a revision that is not a number", { expectedRevision: "0" }, "type"],
    ["a revision below none", { expectedRevision: -1 }, "minimum"],
    ["a replace that is not true or false", { replace: "yes" }, "type"],
  ] as const) {
    it(`refuses ${what} as its schema does, and writes nothing`, async () => {
      const { app, root } = await film();
      expect(validateFilmCut("CutAssemble", body).map((p) => p.code)).toContain(code);
      const res = await app.inject({ method: "POST", url: "/api/films/tide/units/010-shore/_/cut/assemble", payload: body });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "bad-input" });
      expect(res.json().details.problems.map((p: { code: string }) => p.code)).toContain(code);
      expect(existsSync(cutPath(root, sceneUnit("tide", "010-shore")))).toBe(false);
    });
  }

  it("takes each field its schema names", async () => {
    const body = { media: "assets/images/sky.png", in: 0, seconds: 1, replace: true, expectedRevision: 0, transition: { type: "dissolve", duration: 6 } };
    expect(validateFilmCut("CutAssemble", body)).toEqual([]);
  });

  it.skipIf(!hasFfmpeg)("guards a shot that had no cut with 0: refused once a cut is made meanwhile", async () => {
    const { app, root } = await withPicture();
    expect((await app.inject({ method: "GET", url: "/api/films/tide/units/010-shore/010-sky/cut" })).json()).toMatchObject({ exists: false });
    editCut(root, sky, color);
    const res = await app.inject({ method: "POST", url: assemble, payload: { replace: true, expectedRevision: 0 } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "revision-conflict" });
    expect(readCut(root, sky).cut?.tracks[0]!.clips[0]!.source).toEqual({ color: "#203050" });
  });

  it.skipIf(!hasFfmpeg)("guards a cut stored with no revision with 0: refused once a cut with a revision is there", async () => {
    const { app, root } = await withPicture();
    editCut(root, sky, color);
    const broken = { ...readCut(root, sky).cut!, revision: undefined };
    writeFileSync(cutPath(root, sky), JSON.stringify(broken));
    expect((await app.inject({ method: "GET", url: "/api/films/tide/units/010-shore/010-sky/cut" })).json().status).toMatchObject({ state: "invalid-cut", cut: { revision: null } });
    editCut(root, sky, [{ op: "set-clip", clip: "c", set: { duration: 24 } }], { expectedRevision: 0 });
    const res = await app.inject({ method: "POST", url: assemble, payload: { replace: true, expectedRevision: 0 } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "revision-conflict" });
    expect(readCut(root, sky).cut).toMatchObject({ revision: 1 });
  });

  it.skipIf(!hasFfmpeg)("replaces with 0 where there is still no cut, or one with no revision", async () => {
    const { app, root } = await withPicture();
    const first = await app.inject({ method: "POST", url: assemble, payload: { replace: true, expectedRevision: 0 } });
    expect(first.statusCode).toBe(200);
    expect(first.json().cut).toMatchObject({ revision: 1 });
    writeFileSync(cutPath(root, sky), JSON.stringify({ ...readCut(root, sky).cut!, revision: undefined }));
    const again = await app.inject({ method: "POST", url: assemble, payload: { replace: true, expectedRevision: 0 } });
    expect(again.statusCode).toBe(200);
    expect(again.json().cut).toMatchObject({ revision: 1 });
  });
});
