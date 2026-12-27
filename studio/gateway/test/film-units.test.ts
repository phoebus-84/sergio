// A film's units, made and read through the gateway, are answered as
// @studio/contracts says (#196, #193, ADR-0063): every answer below comes from
// the real routes over a scratch library and is held to the schema its route
// has in FILM_UNIT_ROUTES, and every refusal to FilmRefusal.

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  it("answers a film made with no style as FilmCreated says, and refuses the same film asked again", async () => {
    const { answer, app } = await gateway();
    const made = await answer("POST /api/films", "/api/films", { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } }, 201);
    expect(made).toMatchObject({ level: "film", ref: { channel: "tide", series: "_", episode: "_" }, path: "tide", existingFiles: [], style: null });
    expect(made.createdFiles).toContain(join("tide", "film.yaml"));
    const again = await app.inject({ method: "POST", url: "/api/films", payload: { slug: "tide", title: "Tide" } });
    expect([again.statusCode, validateFilmUnits("FilmRefusal", again.json())], again.body).toEqual([409, []]);
    expect(again.json()).toMatchObject({ error: "name-taken", details: { takenBy: "film", unit: "tide" } });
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
    expect(scene).toMatchObject({ level: "scene", path: join("tide", "scenes", "010-shore"), ref: { channel: "tide", series: "010-shore", episode: "_" } });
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

describe("a manifest changed on the state it was read in (#194)", () => {
  const PUT = "PUT /api/films/:film/units/:scene/:shot/manifest";
  const GET = "GET /api/films/:film/units/:scene/:shot/manifest";
  const SKY = "/api/films/tide/units/010-shore/010-sky/manifest";
  const SHORE = "/api/films/tide/units/010-shore/_/manifest";

  async function library() {
    const it = await gateway();
    createFilm(it.root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(it.root, { film: "tide", slug: "010-shore", title: "The shore" });
    createShot(it.root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    createShot(it.root, { film: "tide", scene: "010-shore", slug: "020-wave", title: "The wave", source: "generated" });
    const files = {
      sky: join(it.root, "tide", "scenes", "010-shore", "shots", "010-sky", "shot.yaml"),
      shore: join(it.root, "tide", "scenes", "010-shore", "scene.yaml"),
    };
    return { ...it, files };
  }

  /** The digest of a file's bytes, as the answer gives it. */
  const digest = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");

  it("says which state the manifest is in: the SHA-256 of its file's bytes", async () => {
    const { answer, files } = await library();
    const read = await answer(GET, SKY, undefined, 200);
    expect(read.hash).toBe(await digest(files.sky));
  });

  it("refuses a change made on a manifest that moved on since it was read, 409 revision-conflict, and writes nothing", async () => {
    const { answer, refusal, files } = await library();
    const read = await answer(GET, SKY, undefined, 200);
    // Someone else changes the file between the read and the change: the agent, on disk.
    await writeFile(files.sky, (await readFile(files.sky, "utf-8")).replace("title: The sky", "title: The sky at dusk"));
    const moved = await readFile(files.sky, "utf-8");
    const refused = await refusal("PUT", SKY, { set: { notes: "Slower." }, expectedHash: read.hash }, 409, "revision-conflict");
    expect(refused.details).toMatchObject({ expectedHash: read.hash, hash: await digest(files.sky) });
    expect(await readFile(files.sky, "utf-8")).toBe(moved);
  });

  it("writes a change made on the manifest as it is, and answers the state it left", async () => {
    const { answer, files } = await library();
    const read = await answer(GET, SKY, undefined, 200);
    const written = await answer(PUT, SKY, { set: { title: "The evening sky" }, expectedHash: read.hash }, 200);
    expect(written.manifest).toMatchObject({ title: "The evening sky" });
    expect(written.hash).toBe(await digest(files.sky));
    expect(written.hash).not.toBe(read.hash);
  });

  it("writes a change that names no state on the manifest as it is, as before", async () => {
    const { answer, files } = await library();
    await writeFile(files.sky, (await readFile(files.sky, "utf-8")).replace("title: The sky", "title: The sky at dusk"));
    const written = await answer(PUT, SKY, { set: { notes: "Slower." } }, 200);
    expect(written.manifest).toMatchObject({ title: "The sky at dusk", notes: "Slower." });
    expect(written.hash).toBe(await digest(files.sky));
  });

  it("holds an order to the state of the manifest that keeps it, and writes neither the fields nor the order when it moved on", async () => {
    const { answer, refusal, files } = await library();
    const read = await answer(GET, SHORE, undefined, 200);
    await writeFile(files.shore, `${await readFile(files.shore, "utf-8")}summary: Waves, by hand.\n`);
    const moved = await readFile(files.shore, "utf-8");
    await refusal("PUT", SHORE, { set: { title: "The long shore" }, order: ["020-wave", "010-sky"], expectedHash: read.hash }, 409, "revision-conflict");
    expect(await readFile(files.shore, "utf-8")).toBe(moved);
    const again = await answer(GET, SHORE, undefined, 200);
    const written = await answer(PUT, SHORE, { set: { title: "The long shore" }, order: ["020-wave", "010-sky"], expectedHash: again.hash }, 200);
    expect(written.manifest).toMatchObject({ title: "The long shore", summary: "Waves, by hand.", shots: ["020-wave", "010-sky"] });
  });

  it("writes neither the fields nor the order when the order is refused", async () => {
    const { refusal, files } = await library();
    const before = await readFile(files.shore, "utf-8");
    await refusal("PUT", SHORE, { set: { title: "The long shore" }, order: ["010-sky", "010-sky"] }, 400, "bad-input");
    expect(await readFile(files.shore, "utf-8")).toBe(before);
  });

  it("writes nothing for a change that changes nothing: a state alone is compared, and the file is left byte for byte", async () => {
    const { answer, refusal, files } = await library();
    // Written by hand: a long quoted line and spaces the writer would not keep.
    const hand = (await readFile(files.sky, "utf-8")).replace("title: The sky", `title:    "${"A sky that goes on and on ".repeat(5).trim()}"`);
    await writeFile(files.sky, hand);
    const read = await answer(GET, SKY, undefined, 200);
    const kept = await answer(PUT, SKY, { expectedHash: read.hash }, 200);
    expect(kept.hash).toBe(read.hash);
    expect(await readFile(files.sky, "utf-8")).toBe(hand);
    await refusal("PUT", SKY, { expectedHash: "0".repeat(64) }, 409, "revision-conflict");
    for (const body of [{}, { set: {} }]) {
      expect((await answer(PUT, SKY, body, 200)).hash).toBe(read.hash);
      expect(await readFile(files.sky, "utf-8")).toBe(hand);
    }
  });

  it("takes the state of no file, null, as the read gave it: it holds while there is still no file, and is 409 once one appeared", async () => {
    const { root, answer, refusal } = await library();
    const bare = join(root, "tide", "scenes", "020-bare");
    await mkdir(bare, { recursive: true });
    const BARE = "/api/films/tide/units/020-bare/_/manifest";
    const read = await answer(GET, BARE, undefined, 200);
    expect(read.hash).toBeNull();
    expect((await answer(PUT, BARE, { expectedHash: null }, 200)).hash).toBeNull();
    // As before for a scene with no manifest: there is nothing to change.
    await refusal("PUT", BARE, { set: { title: "Bare" }, expectedHash: null }, 404, "no-unit");
    const made = "apiVersion: studio.video/v1alpha1\nkind: Scene\nslug: 020-bare\ntitle: Bare by hand\n";
    await writeFile(join(bare, "scene.yaml"), made);
    const refused = await refusal("PUT", BARE, { set: { title: "Bare" }, expectedHash: null }, 409, "revision-conflict");
    expect(refused.details).toEqual({ expectedHash: null, hash: await digest(join(bare, "scene.yaml")) });
    await refusal("PUT", BARE, { expectedHash: null }, 409, "revision-conflict");
    expect(await readFile(join(bare, "scene.yaml"), "utf-8")).toBe(made);
  });

  it("answers two changes sent at once on the same state with one 200 and one 409", async () => {
    const { app, answer } = await library();
    const read = await answer(GET, SKY, undefined, 200);
    const both = await Promise.all(["Dusk", "Dawn"].map((notes) => app.inject({ method: "PUT", url: SKY, payload: { set: { notes }, expectedHash: read.hash } })));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it("refuses a body it does not take, 400 bad-input, rather than drop a state misspelt", async () => {
    const { refusal, files } = await library();
    const before = await readFile(files.sky, "utf-8");
    await refusal("PUT", SKY, { set: { notes: "Slower." }, expectedRevision: 3 }, 400, "bad-input");
    await refusal("PUT", SKY, { set: { notes: "Slower." }, expectedHash: "abc" }, 400, "bad-input");
    await refusal("PUT", SKY, { set: "notes" }, 400, "bad-input");
    expect(await readFile(files.sky, "utf-8")).toBe(before);
  });
});
