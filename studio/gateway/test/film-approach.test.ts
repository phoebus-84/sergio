// How a film is meant to be made, said when it is born and changed later, a
// scene's part read before the film's (#300, ADR-0082): through the real
// routes over a scratch library, each answer held to its route's schema, each
// refusal to FilmRefusal, each journal line to its definition.

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import journalSchema from "@studio/contracts/schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import { FILM_UNIT_ROUTES, validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { registerFilmRoutes } from "../src/routes/films.js";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
ajv.addSchema(journalSchema);
const validLine = ajv.getSchema(`${journalSchema.$id}#/$defs/JournalEvent`)!;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const FORMAT = { id: "tiny-24", width: 160, height: 90, fps: 24 };
const APPROACH = {
  picture: { sources: ["footage", "graphics"], mostly: "footage" },
  sound: { voice: "recorded", music: "code", effects: "stock" },
  direction: "The camera waits; the cuts come late.",
};
const SCENE = "/api/films/tide/units/010-shore/_/manifest";

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-film-approach-"));
  roots.push(root);
  const app = Fastify();
  registerFilmRoutes(app, { root });
  await app.ready();

  async function answer(route: keyof typeof FILM_UNIT_ROUTES, url: string, payload: Record<string, unknown> | undefined, status: number) {
    const method = route.split(" ")[0] as "GET" | "POST" | "PUT";
    const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateFilmUnits(FILM_UNIT_ROUTES[route], body), url).toEqual([]);
    return body;
  }

  async function refusal(method: "POST" | "PUT", url: string, payload: Record<string, unknown>, status: number, code: string) {
    const response = await app.inject({ method, url, payload });
    expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateFilmUnits("FilmRefusal", body), url).toEqual([]);
    expect(body.error, url).toBe(code);
    return body;
  }

  async function tree(film: string) {
    const response = await app.inject({ method: "GET", url: `/api/films/${film}/tree` });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(validateLibraryAnswer("FilmTree", body)).toEqual([]);
    return body;
  }

  const journal = async (...parts: string[]) => {
    const file = join(root, ...parts, "journal", "events.jsonl");
    if (!existsSync(file)) return [];
    const lines = (await readFile(file, "utf-8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    for (const line of lines) expect(validLine(line), JSON.stringify(validLine.errors)).toBe(true);
    return lines.filter((line: { type: string }) => line.type === "manifest-changed");
  };

  return { app, root, answer, refusal, tree, journal };
}

async function filmWithAScene(g: Awaited<ReturnType<typeof gateway>>) {
  await g.answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: FORMAT, approach: APPROACH }, 201);
  await g.answer("POST /api/films/:film/scenes", "/api/films/tide/scenes", { slug: "010-shore", title: "The shore", approach: { sound: { voice: "synthetic" } } }, 201);
  await g.answer("POST /api/films/:film/scenes/:scene/shots", "/api/films/tide/scenes/010-shore/shots", { slug: "010-sky", title: "The sky", source: "generated" }, 201);
}

const SOUND_FROM_FILM = {
  voice: { value: "recorded", from: "film" }, music: { value: "code", from: "film" }, effects: { value: "stock", from: "film" }, ambience: null,
};
const fromFilm = {
  picture: { value: APPROACH.picture, from: "film" },
  sound: SOUND_FROM_FILM,
  direction: { value: APPROACH.direction, from: "film" },
};
/** The scene says its voice alone: the film's music and effects stay in force beside it. */
const SOUND_IN_SCENE = { ...SOUND_FROM_FILM, voice: { value: "synthetic", from: "scene" } };

describe("a film's approach, at its birth (#300)", () => {
  it("keeps what the film was made with, and answers it in force from the film", async () => {
    const g = await gateway();
    await g.answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: FORMAT, approach: APPROACH }, 201);
    const read = await g.answer("GET /api/films/:film/units/:scene/:shot/manifest", "/api/films/tide/units/_/_/manifest", undefined, 200);
    expect(read.manifest.approach).toEqual(APPROACH);
    expect(read.approach).toEqual(fromFilm);
  });

  it("makes a film without one as before, every part answered null", async () => {
    const g = await gateway();
    await g.answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: FORMAT }, 201);
    const read = await g.answer("GET /api/films/:film/units/:scene/:shot/manifest", "/api/films/tide/units/_/_/manifest", undefined, 200);
    expect(read.manifest).not.toHaveProperty("approach");
    expect(read.approach).toEqual({ picture: null, sound: null, direction: null });
  });

  it("refuses a bad approach where it is, 422 in the one shape, and makes nothing", async () => {
    const g = await gateway();
    const refused = await g.refusal("POST", "/api/films", { slug: "tide", title: "Tide", approach: { picture: { sources: ["stock"], mostly: "generated" } } }, 422, "bad-manifest");
    expect(refused.details.problems).toEqual([expect.objectContaining({ code: "mostly-not-a-source", path: "$.approach.picture.mostly" })]);
    expect(existsSync(join(g.root, "tide"))).toBe(false);
    await g.answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: FORMAT }, 201);
    const scene = await g.refusal("POST", "/api/films/tide/scenes", { slug: "010-shore", title: "The shore", approach: { sound: { music: "radio" } } }, 422, "bad-manifest");
    expect(scene.details.problems).toEqual([expect.objectContaining({ code: "enum", path: "$.approach.sound.music" })]);
    expect(existsSync(join(g.root, "tide", "scenes", "010-shore"))).toBe(false);
  });
});

describe("a scene's approach, read part by part and its sound field by field (#300)", () => {
  it("gives a scene its own part and sound field and the film's others, and a shot its scene's, with where each comes from", async () => {
    const g = await gateway();
    await filmWithAScene(g);
    const inScene = { ...fromFilm, sound: SOUND_IN_SCENE };
    expect((await g.answer("GET /api/films/:film/units/:scene/:shot/manifest", SCENE, undefined, 200)).approach).toEqual(inScene);
    expect((await g.answer("GET /api/films/:film/units/:scene/:shot/manifest", "/api/films/tide/units/010-shore/010-sky/manifest", undefined, 200)).approach).toEqual(inScene);

    const tree = await g.tree("tide");
    expect(tree.approach).toEqual(fromFilm);
    expect(tree.scenes[0].approach).toEqual(inScene);
    expect(tree.scenes[0].shots[0].approach).toEqual(inScene);
  });
});

describe("an approach changed through the manifest's route (#300)", () => {
  it("sets a part, removes a part given null, keeps the others, and journals the change", async () => {
    const g = await gateway();
    await filmWithAScene(g);
    const set = await g.answer("PUT /api/films/:film/units/:scene/:shot/manifest", SCENE, { set: { approach: { direction: "Quiet here." } } }, 200);
    expect(set.manifest.approach).toEqual({ sound: { voice: "synthetic" }, direction: "Quiet here." });
    expect(set.approach).toEqual({ ...fromFilm, sound: SOUND_IN_SCENE, direction: { value: "Quiet here.", from: "scene" } });

    const removed = await g.answer("PUT /api/films/:film/units/:scene/:shot/manifest", SCENE, { set: { approach: { sound: null } } }, 200);
    expect(removed.manifest.approach).toEqual({ direction: "Quiet here." });
    expect(removed.approach.sound).toEqual(SOUND_FROM_FILM);

    const film = await g.answer("PUT /api/films/:film/units/:scene/:shot/manifest", "/api/films/tide/units/_/_/manifest", { set: { approach: null } }, 200);
    expect(film.manifest).not.toHaveProperty("approach");
    expect(film.approach).toEqual({ picture: null, sound: null, direction: null });
    expect((await g.tree("tide")).scenes[0].approach).toEqual({ picture: null, sound: null, direction: { value: "Quiet here.", from: "scene" } });

    expect(await g.journal("tide", "scenes", "010-shore")).toEqual([
      expect.objectContaining({ type: "manifest-changed", data: { document: "manifest", keys: ["approach"], origin: "agent" } }),
      expect.objectContaining({ type: "manifest-changed", data: { document: "manifest", keys: ["approach"], origin: "agent" } }),
    ]);
    expect(await g.journal("tide")).toEqual([
      expect.objectContaining({ type: "manifest-changed", data: { document: "manifest", keys: ["approach"], origin: "agent" } }),
    ]);
  });

  it("changes the sound field by field and the picture by its fields, a field null removing it", async () => {
    const g = await gateway();
    await g.answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: FORMAT, approach: { picture: APPROACH.picture, sound: { voice: "cloned" } } }, 201);
    const FILM = "/api/films/tide/units/_/_/manifest";
    const music = await g.answer("PUT /api/films/:film/units/:scene/:shot/manifest", FILM, { set: { approach: { sound: { music: "code" } } } }, 200);
    expect(music.manifest.approach.sound).toEqual({ voice: "cloned", music: "code" });
    expect(music.approach.sound).toEqual({ voice: { value: "cloned", from: "film" }, music: { value: "code", from: "film" }, effects: null, ambience: null });
    const voice = await g.answer("PUT /api/films/:film/units/:scene/:shot/manifest", FILM, { set: { approach: { sound: { voice: null } } } }, 200);
    expect(voice.manifest.approach.sound).toEqual({ music: "code" });
    const mostly = await g.answer("PUT /api/films/:film/units/:scene/:shot/manifest", FILM, { set: { approach: { picture: { mostly: null }, sound: { music: null } } } }, 200);
    expect(mostly.manifest.approach).toEqual({ picture: { sources: APPROACH.picture.sources } });
    expect(mostly.approach.sound).toBeNull();
  });

  it("says to its caller that the approach is merged while every other field is replaced whole", async () => {
    const app = Fastify();
    const described = new Map<string, string>();
    app.addHook("onRoute", (route) => {
      for (const method of [route.method].flat()) described.set(`${method} ${route.url}`, (route.schema as { description?: string } | undefined)?.description ?? "");
    });
    registerFilmRoutes(app, { root: tmpdir() });
    await app.ready();
    const put = [...described].find(([route]) => route.startsWith("PUT ") && route.endsWith("/manifest"))?.[1] ?? "";
    expect(put).toMatch(/every other field is replaced whole/);
    expect(put).toMatch(/`approach` is merged part by part/);
    expect(put).toMatch(/sound field by field/);
    expect(put).toMatch(/null removes/);
    await app.close();
  });

  it("refuses a change into a bad approach where it is, writes nothing and journals nothing", async () => {
    const g = await gateway();
    await filmWithAScene(g);
    const file = join(g.root, "tide", "scenes", "010-shore", "scene.yaml");
    const before = await readFile(file, "utf-8");
    const refused = await g.refusal("PUT", SCENE, { set: { approach: { picture: { sources: ["mixed", "stock"] } } } }, 422, "bad-manifest");
    expect(refused.details.problems).toEqual([expect.objectContaining({ code: "enum", path: "$.approach.picture.sources[0]" })]);
    expect(await readFile(file, "utf-8")).toBe(before);
    expect(await g.journal("tide", "scenes", "010-shore")).toEqual([]);
  });
});
