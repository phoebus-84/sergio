// A unit's cut, read, written, assembled, checked and rendered through the
// gateway, is answered as @studio/contracts says (#190, ADR-0063): every answer
// below comes from the real routes over a scratch library and is held to the
// schema its route has in FILM_CUT_ROUTES; the refusals met on the way to
// film-units' FilmRefusal.

import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILM_CUT_ROUTES, validateFilmCut } from "@studio/contracts/src/film-cut.mjs";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { createFilm, createScene, createShot, cutPath, editCut, shotUnit } from "@studio/film";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { registerFilmRoutes } from "../src/routes/films.js";

type Route = keyof typeof FILM_CUT_ROUTES;

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-film-cut-"));
  roots.push(root);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  const events: GatewayEvent[] = [];
  const bus = new EventBus();
  bus.subscribe({ send: (event) => events.push(event), close: () => undefined, isAlive: () => true });
  const app = Fastify();
  registerFilmRoutes(app, { root, bus });
  await app.ready();

  /** The route's answer at `url`, with the status it is sent with, held to the route's schema. */
  async function answer(route: Route, url: string, payload: Record<string, unknown> | undefined, status: number) {
    const method = route.split(" ")[0] as "GET" | "POST" | "PUT" | "DELETE";
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateFilmCut(FILM_CUT_ROUTES[route], body), url).toEqual([]);
    return body;
  }

  /** The refusal at `url`, with its status and code, held to FilmRefusal. */
  async function refusal(method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload: Record<string, unknown> | undefined, status: number, code: string) {
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateFilmUnits("FilmRefusal", body), url).toEqual([]);
    expect(body.error, url).toBe(code);
    return body;
  }

  return { app, root, events, answer, refusal };
}

const SKY = "/api/films/tide/units/010-shore/010-sky/cut";
const SHORE = "/api/films/tide/units/010-shore/_/cut";

it.skipIf(!hasFfmpeg)("a render stopped while it reads what its cut names is said cancelled, as one stopped later is", async () => {
  const { app, root, events, answer } = await gateway();
  const ref = shotUnit("tide", "010-shore", "010-sky");
  const video = join(root, "tide/scenes/010-shore/shots/010-sky/assets/video");
  spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=1", join(video, "a.mp4")]);
  editCut(root, ref, [{ op: "add-clip", track: "v1", clip: { id: "a", source: { path: "assets/video/a.mp4" }, duration: 24 } }]);
  // An ffprobe that says it started, and never ends.
  const bin = await mkdtemp(join(tmpdir(), "gw-film-bin-"));
  roots.push(bin);
  await writeFile(join(bin, "ffprobe"), `#!/bin/sh\n: > '${join(bin, "started")}'\nexec sleep 60\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    await answer("POST /api/films/:film/units/:scene/:shot/cut/render", `${SKY}/render`, {}, 202);
    await vi.waitFor(() => expect(existsSync(join(bin, "started"))).toBe(true), { timeout: 20_000, interval: 5 });
    expect((await app.inject({ method: "DELETE", url: "/api/films/tide/render" })).statusCode).toBe(200);
    const failed = await vi.waitFor(() => {
      const event = events.find((one) => JSON.stringify(one).includes("render.failed"));
      expect(event).toBeDefined();
      return event;
    }, { timeout: 20_000, interval: 5 });
    expect(JSON.stringify(failed)).toContain('"code":"cancelled"');
  } finally {
    process.env.PATH = path;
  }
}, 60_000);

describe("a unit's cut", () => {
  it("answers a unit with no cut, a cut written by ops and whole, and a cut that is not one, as CutAnswer says", async () => {
    const { app, root, answer, refusal } = await gateway();
    const none = await answer("GET /api/films/:film/units/:scene/:shot/cut", SKY, undefined, 200);
    expect(none).toMatchObject({ unit: { channel: "tide", series: "010-shore", episode: "010-sky" }, level: "shot", cut: null, exists: false, hash: null, status: { state: "no-cut" } });

    const first = await answer("PUT /api/films/:film/units/:scene/:shot/cut", SKY, { expectedRevision: 0, ops: [
      { op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 24 } },
    ] }, 200);
    expect(first).toMatchObject({ exists: true, cut: { revision: 1 }, hash: expect.stringMatching(/^[0-9a-f]{64}$/), status: { state: "not-rendered" } });
    const cut = first.cut;
    cut.tracks[0].clips[0].duration = 48;
    expect(await answer("PUT /api/films/:film/units/:scene/:shot/cut", SKY, { cut, expectedRevision: 1 }, 200)).toMatchObject({ cut: { revision: 2 } });

    await refusal("PUT", SKY, { cut, expectedRevision: 1 }, 409, "revision-conflict");
    cut.tracks[0].clips[0].duration = 0;
    const invalid = await refusal("PUT", SKY, { cut, expectedRevision: 2 }, 422, "invalid-cut");
    expect(invalid.details.problems[0].path).toBe("$.tracks[0].clips[0].duration");

    // A cut.json that is no cut is answered with a null cut, and its status says why.
    await writeFile(cutPath(root, shotUnit("tide", "010-shore", "010-sky")), "{ not json");
    const broken = await answer("GET /api/films/:film/units/:scene/:shot/cut", SKY, undefined, 200);
    expect(broken).toMatchObject({ exists: true, cut: null, status: { state: "invalid-cut" } });
    await app.close();
  });

  it("answers an assemble as CutAssembled says, and a check as CutCheck", async () => {
    const { app, root, answer } = await gateway();
    editCut(root, shotUnit("tide", "010-shore", "010-sky"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 12 } }]);
    const assembled = await answer("POST /api/films/:film/units/:scene/:shot/cut/assemble", `${SHORE}/assemble`, {}, 200);
    expect(assembled).toMatchObject({ level: "scene", exists: true, notes: ["010-sky: added, 12 frames (its cut)"] });
    const check = await answer("GET /api/films/:film/units/:scene/:shot/cut/check", `${SHORE}/check`, undefined, 200);
    expect(check.problems.map((p: { code: string }) => p.code)).toEqual(["unit-not-rendered"]);
    expect(await answer("GET /api/films/:film/units/:scene/:shot/cut/check", `${SKY}/check?quality=preview`, undefined, 200)).toEqual({ problems: [] });
    await app.close();
  });

  it.skipIf(!hasFfmpeg)("answers a render started as CutRenderStarted says, and a render stopped as RenderStopping", async () => {
    const { app, root, events, answer, refusal } = await gateway();
    editCut(root, shotUnit("tide", "010-shore", "010-sky"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 12 } }]);
    await refusal("DELETE", "/api/films/tide/render", undefined, 404, "no-render");
    const started = await answer("POST /api/films/:film/units/:scene/:shot/cut/render", `${SKY}/render`, { quality: "preview" }, 202);
    expect(started).toEqual({ rendering: "tide/010-shore/010-sky", quality: "preview", startedAt: expect.any(String) });
    await refusal("POST", `${SKY}/render`, {}, 409, "render-in-progress");
    const stopping = await answer("DELETE /api/films/:film/render", "/api/films/tide/render", undefined, 200);
    expect(stopping).toEqual({ stopping: "tide/010-shore/010-sky" });
    await expect.poll(() => events.some((e) => e.type === "render.completed" || e.type === "render.failed"), { timeout: 60_000, interval: 100 }).toBe(true);
    await app.close();
  }, 120_000);

  it("refuses a render while another process is taking the film's lease, naming no unit it does not know (#201)", async () => {
    const { app, root, refusal } = await gateway();
    await mkdir(join(root, "tide", ".cut"), { recursive: true });
    // Half a lease: its writer has created the file and not yet filled it.
    await writeFile(join(root, "tide", ".cut", "render.lease.json"), "");
    const refused = await refusal("POST", `${SKY}/render`, {}, 409, "render-in-progress");
    expect(refused).toEqual({
      error: "render-in-progress", message: "A render of the film is being started by another process, the agent's or a stage's: wait for it",
      correlationId: expect.any(String), details: { rendering: null }, retryable: true,
    });
    await app.close();
  });
});
