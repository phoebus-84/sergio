// A film's units, made through the gateway, are answered as
// @studio/contracts says (#196, ADR-0063): every answer below comes from the
// real routes over a scratch library and is held to the schema its route has
// in FILM_UNIT_ROUTES.

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILM_UNIT_ROUTES, validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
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
  async function answer(route: Route, url: string, payload: Record<string, unknown>, status: number) {
    const response = await app.inject({ method: "POST", url, payload });
    expect(response.statusCode, `${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateFilmUnits(FILM_UNIT_ROUTES[route], body), url).toEqual([]);
    return body;
  }

  return { app, root, answer };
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
