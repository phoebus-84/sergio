// A film's units, made and read through the gateway, are answered as
// @studio/contracts says (#196, #193, ADR-0063): every answer below comes from
// the real routes over a scratch library and is held to the schema its route
// has in FILM_UNIT_ROUTES, and every refusal to FilmRefusal.

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILM_UNIT_ROUTES, validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { registerFilmRoutes } from "../src/routes/films.js";

type Route = keyof typeof FILM_UNIT_ROUTES;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-film-units-"));
  roots.push(root);
  const app = Fastify();
  registerFilmRoutes(app, { root });
  await app.ready();

  /** The route's answer at `url`, with the status it is sent with, held to the route's schema. */
  async function answer(route: Route, url: string, payload: Record<string, unknown> | undefined, status: number) {
    const method = route.split(" ")[0] as "GET" | "POST" | "PUT";
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateFilmUnits(FILM_UNIT_ROUTES[route], body), url).toEqual([]);
    return body;
  }

  /** The refusal at `url`, with its status and code, held to FilmRefusal. */
  async function refusal(method: "GET" | "PUT", url: string, payload: Record<string, unknown> | undefined, status: number, code: string) {
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateFilmUnits("FilmRefusal", body), url).toEqual([]);
    expect(body.error, url).toBe(code);
    return body;
  }

  return { app, root, answer, refusal };
}

describe("making a film's units", () => {
  it("answers a film made with no style, and the same film asked again, as FilmCreated says", async () => {
    const { answer } = await gateway();
    const made = await answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } }, 201);
    expect(made).toMatchObject({ level: "film", ref: { channel: "tide", series: "_", episode: "_" }, existingFiles: [], style: null });
    expect(made.createdFiles).toContain(join("tide", "film.yaml"));
    const again = await answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } }, 201);
    expect(again).toMatchObject({ createdFiles: [], style: null });
    expect(again.existingFiles).toContain(join("tide", "film.yaml"));
  });

  it("answers a film made in a style, with the style applied, as FilmCreated says", async () => {
    const { answer } = await gateway();
    const made = await answer("POST /api/films", "/api/films", { slug: "riso", title: "Riso", style: "risograph" }, 201);
    expect(made.style).toMatchObject({ id: "risograph", title: "Risograph print" });
  });

  it("answers a scene and a shot made, as SceneCreated and ShotCreated say", async () => {
    const { answer } = await gateway();
    await answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } }, 201);
    const scene = await answer("POST /api/films/:film/scenes", "/api/films/tide/scenes", { slug: "010-shore", title: "The shore", sequence: "dusk" }, 201);
    expect(scene).toMatchObject({ level: "scene", ref: { channel: "tide", series: "010-shore", episode: "_" } });
    const shot = await answer("POST /api/films/:film/scenes/:scene/shots", "/api/films/tide/scenes/010-shore/shots", { slug: "010-sky", title: "The sky", source: "generated" }, 201);
    expect(shot).toMatchObject({ level: "shot", ref: { channel: "tide", series: "010-shore", episode: "010-sky" } });
  });
});

describe("a unit's manifest (#193)", () => {
  const GET = "GET /api/films/:film/units/:scene/:shot/manifest";
  const PUT = "PUT /api/films/:film/units/:scene/:shot/manifest";
  const url = (scene: string, shot: string, film = "tide") => `/api/films/${film}/units/${scene}/${shot}/manifest`;

  async function library() {
    const it = await gateway();
    createFilm(it.root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(it.root, { film: "tide", slug: "010-shore", title: "The shore" });
    createShot(it.root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    createShot(it.root, { film: "tide", scene: "010-shore", slug: "020-bed", title: "The bed", source: "footage" });
    createShot(it.root, { film: "tide", scene: "010-shore", slug: "030-knot", title: "A knot", source: "footage" });
    const shots = join(it.root, "tide", "scenes", "010-shore", "shots");
    await writeFile(join(shots, "020-bed", "shot.yaml"), "apiVersion: studio.video/v1alpha1\nkind: Shot\nslug: 020-bed\ntitle: The bed\nsource: telepathy\n");
    await writeFile(join(shots, "030-knot", "shot.yaml"), "title: [unclosed\n");
    // A scene's folder with no manifest in it.
    await mkdir(join(it.root, "tide", "scenes", "020-bare"), { recursive: true });
    return it;
  }

  it("reads a manifest that holds, one with problems, one that does not parse and one that is not there, as UnitManifestAnswer says", async () => {
    const { answer } = await library();
    expect(await answer(GET, url("010-shore", "010-sky"), undefined, 200)).toMatchObject({ level: "shot", manifest: { title: "The sky" }, problems: [] });
    expect((await answer(GET, url("010-shore", "020-bed"), undefined, 200)).problems.map((p: { path: string }) => p.path)).toEqual(["$.source"]);
    expect(await answer(GET, url("010-shore", "030-knot"), undefined, 200)).toMatchObject({ manifest: null, problems: [{ code: "yaml", path: "$" }] });
    expect(await answer(GET, url("020-bare", "_"), undefined, 200)).toMatchObject({ level: "scene", manifest: null, problems: [{ code: "missing", path: "$" }] });
    expect(await answer(GET, url("_", "_"), undefined, 200)).toMatchObject({ level: "film", problems: [] });
  });

  it("answers a change, as UnitManifestAnswer says", async () => {
    const { answer } = await library();
    expect(await answer(PUT, url("010-shore", "010-sky"), { set: { title: "The evening sky" } }, 200)).toMatchObject({ manifest: { title: "The evening sky" }, problems: [] });
  });

  it("refuses a scene or a shot that is not there 404 no-unit, on a read as on a change, and a film that is not there 404 not-a-film", async () => {
    const { refusal } = await library();
    await refusal("GET", url("010-shore", "090-gone"), undefined, 404, "no-unit");
    await refusal("GET", url("090-gone", "_"), undefined, 404, "no-unit");
    await refusal("PUT", url("010-shore", "090-gone"), { set: { title: "Gone" } }, 404, "no-unit");
    await refusal("PUT", url("010-shore", "090-gone"), {}, 404, "no-unit");
    await refusal("GET", url("_", "_", "nowhere"), undefined, 404, "not-a-film");
  });

  it("refuses a change it does not take, and one that would not hold, as FilmRefusal says", async () => {
    const { refusal } = await library();
    await refusal("PUT", url("010-shore", "010-sky"), { set: { slug: "other" } }, 400, "bad-input");
    const bad = await refusal("PUT", url("010-shore", "010-sky"), { set: { source: "telepathy" } }, 422, "bad-manifest");
    expect(bad.details.problems.map((p: { path: string }) => p.path)).toEqual(["$.source"]);
  });
});
