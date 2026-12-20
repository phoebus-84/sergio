// A channel and a series made through the gateway (#299): POST /api/channels
// and POST /api/channels/:channel/series take a name and a title, answer 201
// with what was made, and never make anything over what is there. Every
// answer, made or refused, is held to its schema in @studio/contracts.

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerLibraryCreationRoutes } from "../src/routes/library-units.js";
import { registerWorkspaceRoutes } from "../src/routes/workspace.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-library-creation-"));
  roots.push(root);
  const bus = new EventBus();
  const events: GatewayEvent[] = [];
  bus.subscribe({ send: (event) => events.push(event), close: () => {}, isAlive: () => true });
  const app = Fastify();
  registerFilmRoutes(app, { root, bus });
  registerLibraryCreationRoutes(app, { root, bus });
  registerWorkspaceRoutes(app, new FileSystemWorkspaceService([root]), root, null);
  await app.ready();
  const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as object });
  /** Everything in the library, so a refusal can be seen to have written nothing. */
  const tree = (dir = root): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? [join(dir, entry.name), ...tree(join(dir, entry.name))] : [join(dir, entry.name)]);
  return { app, root, events, post, tree };
}

const refusal = (body: unknown) => expect(validateLibraryAnswer("UnitCreationRefusal", body)).toEqual([]);

describe("POST /api/channels (#299)", () => {
  it("makes a channel with a name and a title, and answers what it made, inside the library", async () => {
    const { app, root, post } = await gateway();
    const made = await post("/api/channels", { slug: "harbour", title: "  Harbour  " });
    expect(made.statusCode).toBe(201);
    const body = made.json();
    expect(validateLibraryAnswer("ChannelCreated", body)).toEqual([]);
    expect(body).toMatchObject({ kind: "channel", slug: "harbour", title: "Harbour", style: null });
    expect(body.createdFiles).toContain(join("harbour", "channel.json"));
    for (const file of body.createdFiles as string[]) {
      expect(file.startsWith(root)).toBe(false);
      expect(existsSync(join(root, file))).toBe(true);
    }
    expect(JSON.parse(readFileSync(join(root, "harbour", "channel.json"), "utf-8"))).toMatchObject({ slug: "harbour", title: "Harbour", description: "" });
    expect(JSON.stringify(body)).not.toContain(root);

    // The library's listing has it.
    const listed = (await app.inject({ method: "GET", url: "/api/channels" })).json();
    expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ slug: "harbour", kind: "channel", title: "Harbour" })]));
  });

  it("takes a description and a pipeline, and nothing else is needed", async () => {
    const { root, post } = await gateway();
    const made = await post("/api/channels", { slug: "harbour", title: "Harbour", description: "Boats.", pipeline: "stages: []" });
    expect(made.statusCode).toBe(201);
    expect(JSON.parse(readFileSync(join(root, "harbour", "channel.json"), "utf-8")).description).toBe("Boats.");
    expect(readFileSync(join(root, "harbour", "pipeline.yaml"), "utf-8")).toBe("stages: []\n");
  });

  it("refuses a name a channel has, 409 name-taken, and changes nothing", async () => {
    const { root, post, tree } = await gateway();
    await post("/api/channels", { slug: "harbour", title: "Harbour", description: "The first." });
    const before = tree();
    const again = await post("/api/channels", { slug: "harbour", title: "Another harbour" });
    expect(again.statusCode).toBe(409);
    refusal(again.json());
    expect(again.json()).toMatchObject({ error: "name-taken", details: { takenBy: "channel", unit: "harbour" } });
    expect(tree()).toEqual(before);
    expect(JSON.parse(readFileSync(join(root, "harbour", "channel.json"), "utf-8"))).toMatchObject({ title: "Harbour", description: "The first." });
  });

  it("refuses a name a film has, 409 name-taken by a film", async () => {
    const { post, tree } = await gateway();
    expect((await post("/api/films", { slug: "tide", title: "Tide" })).statusCode).toBe(201);
    const before = tree();
    const taken = await post("/api/channels", { slug: "tide", title: "Tide" });
    expect(taken.statusCode).toBe(409);
    refusal(taken.json());
    expect(taken.json()).toMatchObject({ error: "name-taken", details: { takenBy: "film", unit: "tide" } });
    expect(tree()).toEqual(before);
  });

  it("refuses a name that is no slug, and a title out of bounds, 400 in the one shape", async () => {
    const { post, tree } = await gateway();
    for (const [payload, code, field] of [
      [{ slug: "Harbour Town", title: "Harbour" }, "bad-slug", "slug"],
      [{ slug: "../out", title: "Harbour" }, "bad-slug", "slug"],
      // The engine's rule, as every other route takes a name: single hyphens, at most 64 characters.
      [{ slug: "a--b", title: "Harbour" }, "bad-slug", "slug"],
      [{ slug: "x".repeat(65), title: "Harbour" }, "bad-slug", "slug"],
      [{ title: "Harbour" }, "bad-slug", "slug"],
      [{ slug: "harbour" }, "bad-input", "title"],
      [{ slug: "harbour", title: "   " }, "bad-input", "title"],
      [{ slug: "harbour", title: "x".repeat(121) }, "bad-input", "title"],
      [{ slug: "harbour", title: "Harbour", description: "x".repeat(2001) }, "bad-input", "description"],
      [{ slug: "harbour", title: "Harbour", pipeline: "- a list" }, "bad-input", "pipeline"],
      // What the runtime would refuse when it reads the file for every episode under the unit.
      [{ slug: "harbour", title: "Harbour", pipeline: "pipeline: 123" }, "bad-input", "pipeline"],
      [{ slug: "harbour", title: "Harbour", pipeline: 123 }, "bad-input", "pipeline"],
    ] as const) {
      const refused = await post("/api/channels", payload);
      expect(refused.statusCode, JSON.stringify(payload)).toBe(400);
      refusal(refused.json());
      expect(refused.json()).toMatchObject({ error: code, details: { field } });
    }
    expect(tree()).toEqual([]);
  });

  it("is said on the event stream, once, when made; a refusal is not", async () => {
    const { events, post } = await gateway();
    await post("/api/channels", { slug: "harbour", title: "Harbour" });
    await post("/api/channels", { slug: "harbour", title: "Harbour" });
    const said = events.filter((event) => event.type === "unit-created");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ channel: "workspace", data: { kind: "channel", channel: "harbour", series: null, unit: "harbour" } });
  });

  it("applies a style asked for, and refuses one there is not before it makes anything", async () => {
    const { root, post, tree } = await gateway();
    const made = await post("/api/channels", { slug: "harbour", title: "Harbour", style: "risograph" });
    expect(made.statusCode).toBe(201);
    expect(validateLibraryAnswer("ChannelCreated", made.json())).toEqual([]);
    expect(made.json().style).toMatchObject({ id: "risograph", title: "Risograph print" });
    expect(existsSync(join(root, "harbour", "style"))).toBe(true);

    const before = tree();
    const unknown = await post("/api/channels", { slug: "quay", title: "Quay", style: "nothing-like-it" });
    expect(unknown.statusCode).toBe(404);
    refusal(unknown.json());
    expect(unknown.json().error).toBe("no-style");
    expect(tree()).toEqual(before);
  });
});

describe("POST /api/channels/:channel/series (#299)", () => {
  it("makes a series in a channel that is there, and answers it by its own name beside its channel's", async () => {
    const { app, root, events, post } = await gateway();
    await post("/api/channels", { slug: "harbour", title: "Harbour" });
    const made = await post("/api/channels/harbour/series", { slug: "tides", title: "Tides" });
    expect(made.statusCode).toBe(201);
    const body = made.json();
    expect(validateLibraryAnswer("SeriesCreated", body)).toEqual([]);
    expect(body).toMatchObject({ kind: "series", channel: "harbour", slug: "tides", title: "Tides", style: null });
    expect(body.createdFiles).toContain(join("harbour", "series", "tides", "series.json"));
    expect(JSON.stringify(body)).not.toContain(root);
    const listed = (await app.inject({ method: "GET", url: "/api/channels/harbour/series" })).json();
    expect(listed).toEqual([expect.objectContaining({ slug: "tides", title: "Tides" })]);
    expect(events.filter((event) => event.type === "unit-created").map((event) => event.data)).toEqual([
      { kind: "channel", channel: "harbour", series: null, unit: "harbour" },
      { kind: "series", channel: "harbour", series: "tides", unit: "harbour/tides" },
    ]);
  });

  it("refuses a series made twice, 409, and changes nothing", async () => {
    const { post, tree } = await gateway();
    await post("/api/channels", { slug: "harbour", title: "Harbour" });
    await post("/api/channels/harbour/series", { slug: "tides", title: "Tides" });
    const before = tree();
    const again = await post("/api/channels/harbour/series", { slug: "tides", title: "Tides again" });
    expect(again.statusCode).toBe(409);
    refusal(again.json());
    expect(again.json()).toMatchObject({ error: "name-taken", details: { takenBy: "series", unit: "harbour/tides" } });
    expect(tree()).toEqual(before);
  });

  it("refuses a series in a channel that is not there, or in a film, 404 as the listing does", async () => {
    const { post, tree } = await gateway();
    const missing = await post("/api/channels/nowhere/series", { slug: "tides", title: "Tides" });
    expect(missing.statusCode).toBe(404);
    refusal(missing.json());
    expect(missing.json()).toMatchObject({ error: "CHANNEL_NOT_FOUND", details: { level: "channel", unit: "nowhere" } });
    expect(tree()).toEqual([]);

    await post("/api/films", { slug: "tide", title: "Tide" });
    const before = tree();
    const inFilm = await post("/api/channels/tide/series", { slug: "tides", title: "Tides" });
    expect(inFilm.statusCode).toBe(404);
    refusal(inFilm.json());
    expect(inFilm.json()).toMatchObject({ error: "CHANNEL_NOT_FOUND", details: { level: "channel", unit: "tide" } });
    expect(tree()).toEqual(before);
  });

  it("refuses a bad name or title 400, and applies a style asked for", async () => {
    const { root, post } = await gateway();
    await post("/api/channels", { slug: "harbour", title: "Harbour" });
    const bad = await post("/api/channels/harbour/series", { slug: "Tides!", title: "Tides" });
    expect(bad.statusCode).toBe(400);
    refusal(bad.json());
    expect(bad.json()).toMatchObject({ error: "bad-slug", details: { field: "slug" } });
    const long = await post("/api/channels/harbour/series", { slug: "tides", title: "x".repeat(121) });
    expect(long.statusCode).toBe(400);
    expect(long.json()).toMatchObject({ error: "bad-input", details: { field: "title" } });

    const styled = await post("/api/channels/harbour/series", { slug: "tides", title: "Tides", style: "risograph" });
    expect(styled.statusCode).toBe(201);
    expect(validateLibraryAnswer("SeriesCreated", styled.json())).toEqual([]);
    expect(styled.json().style).toMatchObject({ id: "risograph" });
    expect(existsSync(join(root, "harbour", "series", "tides", "style"))).toBe(true);
  });
});

describe("what the listing shows is what the making reads (#299)", () => {
  it("makes a series in whatever GET /api/channels lists as a channel, and refuses a name it shows as that", async () => {
    const { app, root, post } = await gateway();
    mkdirSync(join(root, "bare"));
    mkdirSync(join(root, "initch", ".workspace"), { recursive: true });
    writeFileSync(join(root, "initch", ".workspace", "contract.json"), "{}\n");
    await post("/api/films", { slug: "tide", title: "Tide" });
    writeFileSync(join(root, "loose"), "a file, not a folder\n");
    symlinkSync(join(root, "bare"), join(root, "linked"));

    const listed = new Map<string, string>(
      ((await app.inject({ method: "GET", url: "/api/channels" })).json() as { slug: string; kind: string }[]).map((c) => [c.slug, c.kind]),
    );
    for (const name of ["bare", "initch", "tide", "loose", "linked"]) {
      const taken = await post("/api/channels", { slug: name, title: "Again" });
      expect(taken.statusCode, name).toBe(409);
      refusal(taken.json());
      // A name the listing shows is taken by what it shows it as; what it does not show, by a folder.
      expect(taken.json().details, name).toEqual({ takenBy: listed.get(name) ?? "folder", unit: name });
      const series = await post(`/api/channels/${name}/series`, { slug: "tides", title: "Tides" });
      expect(series.statusCode, name).toBe(listed.get(name) === "channel" ? 201 : 404);
    }
    expect([...listed.keys()].sort()).toEqual(["bare", "initch", "tide"]);
    const series = (await app.inject({ method: "GET", url: "/api/channels/bare/series" })).json();
    expect(series).toEqual([expect.objectContaining({ slug: "tides", title: "Tides" })]);
  });
});
