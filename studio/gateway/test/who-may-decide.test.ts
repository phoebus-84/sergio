// ---------------------------------------------------------------------------
// Who may change who decides in a film, at every way in (ADR-0136)
// ---------------------------------------------------------------------------
// The rule is one, and its whole table is the runtime's (who-decides.test.ts).
// Here each route that can write what says who decides is held to it, with a shot
// under way: the agent's credential is refused what asks a person less, and is
// let do the rest; a person's is refused nothing.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import type { UnitControl } from "@studio/contracts/bindings/ts/film-units.ts";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerPersonWrites } from "../src/journal/person-writes.js";
import { registerChannelFileRoutes, registerEditorRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerProductionRoutes } from "../src/routes/production.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import type { RuntimeClient } from "../src/runtime/client.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const FILM = "/api/channels/tide";
const SCENE = `${FILM}/series/010-shore`;
const SHOT = `${SCENE}/episodes/010-sky`;
const LEVELS = [["channel", "/api/channels/:channel"], ["series", "/api/channels/:channel/series/:series"], ["episode", "/api/channels/:channel/series/:series/episodes/:episode"]] as const;
const UNIT = "scenes/010-shore/shots/010-sky";
type By = "operator" | "agent";
type Method = "GET" | "PUT" | "POST" | "DELETE";

/** A film whose shot `010-sky` is under way, run by film-shot unless `files` say otherwise; its scene `020-cove` has nothing under way. */
async function tide(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "gw-who-may-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  createFilm(root, { slug: "tide", title: "Tide" });
  for (const scene of ["010-shore", "020-cove"]) createScene(root, { film: "tide", slug: scene, title: scene });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  const at = (file: string) => join(root, "tide", file);
  const put = (file: string, text: string) => {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  };
  const app = Fastify();
  cleanups.push(() => app.close());
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => { request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent"; });
  // What says who asks, to what writes: as the server registers it.
  registerErrorHandler(app, { libraryRoots: [root] });
  registerPersonWrites(app, root);
  await app.register(multipart);
  registerFilmRoutes(app, { root });
  registerProductionRoutes(app, {} as unknown as RuntimeClient, new FileSystemWorkspaceService([root]), { libraryRoot: root, operatorKey: "k" });
  for (const [level, prefix] of LEVELS) registerWorkspaceFileRoutes(app, { root, level, prefix });
  registerEditorRoutes(app, { root });
  registerChannelFileRoutes(app, root);
  registerSeriesFileRoutes(app, root);
  await app.ready();
  const ask = async (by: By, method: Method, url: string, payload?: object | string, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { "x-test-principal": by, ...headers }, ...(payload === undefined ? {} : { payload }) });
  expect((await ask("operator", "POST", `${SHOT}/stages/plan/claim`, {})).json().outcome.status).toBe("claimed");
  for (const [file, text] of Object.entries(files)) put(file, text);
  const control = async (unit = "010-shore/010-sky"): Promise<UnitControl> => (await ask("agent", "GET", `/api/films/tide/units/${unit}/control`)).json();
  return { root, at, put, ask, control };
}
type Tide = Awaited<ReturnType<typeof tide>>;

const upload = (files: Record<string, string>, dir = "") => {
  const boundary = "----who-may-decide";
  const parts = [...(dir ? [`Content-Disposition: form-data; name="dir"\r\n\r\n${dir}`] : []), ...Object.entries(files).map(([name, text]) => `Content-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/yaml\r\n\r\n${text}`)];
  return [`${parts.map((part) => `--${boundary}\r\n${part}\r\n`).join("")}--${boundary}--\r\n`, { "content-type": `multipart/form-data; boundary=${boundary}` }] as const;
};

const AUTO = "pipeline: film-shot-auto\n";
const DIRECTED = "pipeline: film-shot-directed\n";
const stages = (ids: string[]) => ids.map((id, i) => `    - { id: ${id}, name: ${id}, type: editorial, outputs: [{ contract: ${id}.md, version: "1.0.0" }], gates: { autopilot: true, review: none, retry_on_failure: 0 }, depends_on: [${ids[i - 1] ?? ""}] }\n`).join("");
/** A manifest of film-shot's id that asks nobody. */
const LAX = `pipeline:\n  id: film-shot\n  version: "1.0.0"\n  stages:\n${stages(["plan", "media", "cut", "render"])}`;

/** Each way that would have a person asked less of the shot under way: what is there before, and the request. */
const WAYS: [string, Record<string, string>, (t: Tide, by: By) => Promise<{ statusCode: number; json(): unknown; body: string }>][] = [
  ["PUT …/control of the shot", {}, (t, by) => t.ask(by, "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: "film-shot-auto" })],
  ["PUT …/control of its scene", {}, (t, by) => t.ask(by, "PUT", "/api/films/tide/units/010-shore/_/control", { shots: "film-shot-auto" })],
  ["PUT …/control of its film", {}, (t, by) => t.ask(by, "PUT", "/api/films/tide/units/_/_/control", { shots: "film-shot-auto" })],
  ["PUT …/control taking a declaration away", { [`${UNIT}/pipeline.yaml`]: DIRECTED }, (t, by) => t.ask(by, "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: null })],
  ["PUT files at the shot", {}, (t, by) => t.ask(by, "PUT", `${SHOT}/files`, { path: "pipeline.yaml", content: AUTO })],
  ["PUT files at the film", {}, (t, by) => t.ask(by, "PUT", `${FILM}/files`, { path: `${UNIT}/pipeline.yaml`, content: AUTO })],
  ["PUT file/* at the shot", {}, (t, by) => t.ask(by, "PUT", `${SHOT}/file/pipeline.yaml`, { content: AUTO })],
  ["PUT file/* at the scene", {}, (t, by) => t.ask(by, "PUT", `${SCENE}/file/pipeline.yaml`, { content: "shots: film-shot-auto\n" })],
  ["PUT file/* at the film", {}, (t, by) => t.ask(by, "PUT", `${FILM}/file/pipeline.yaml`, { content: "shots: film-shot-auto\n" })],
  ["POST files", {}, (t, by) => t.ask(by, "POST", `${SHOT}/files`, { path: "pipeline.yaml", content: AUTO })],
  ["a file made through its name", {}, (t, by) => t.ask(by, "POST", `${SHOT}/files`, { path: "pipeline.yaml/notes.md", content: "x" })],
  ["a folder made by its name", {}, (t, by) => t.ask(by, "POST", `${SHOT}/files`, { path: "pipeline.yaml", kind: "directory" })],
  ["an upload", {}, (t, by) => t.ask(by, "POST", `${SHOT}/upload`, ...upload({ "pipeline.yaml": AUTO }))],
  ["a move to it", { [`${UNIT}/ready.yaml`]: AUTO }, (t, by) => t.ask(by, "POST", `${SHOT}/move`, { from: "ready.yaml", to: "pipeline.yaml" })],
  ["a move from it", { [`${UNIT}/pipeline.yaml`]: DIRECTED }, (t, by) => t.ask(by, "POST", `${SHOT}/move`, { from: "pipeline.yaml", to: "was.yaml" })],
  ["a delete", { [`${UNIT}/pipeline.yaml`]: DIRECTED }, (t, by) => t.ask(by, "DELETE", `${SHOT}/files?path=pipeline.yaml`)],
  ["a restore", { [`${UNIT}/pipeline.yaml`]: AUTO }, async (t, by) => {
    expect((await t.ask("operator", "PUT", `${SHOT}/files`, { path: "pipeline.yaml", content: DIRECTED })).statusCode).toBe(200);
    const { revisions } = (await t.ask("agent", "GET", `${SHOT}/revisions?path=pipeline.yaml`)).json() as { revisions: { id: string }[] };
    return t.ask(by, "POST", `${SHOT}/revisions/restore`, { path: "pipeline.yaml", id: revisions[0]!.id });
  }],
  ["a manifest written in its scene", {}, (t, by) => t.ask(by, "PUT", `${SCENE}/file/pipelines/any.yaml`, { content: LAX })],
  ["a manifest made in its film", {}, (t, by) => t.ask(by, "POST", `${FILM}/files`, { path: "pipelines/any.yaml", content: LAX })],
  ["a manifest written among the library's own", { "../pipelines/notes.txt": "x" }, (t, by) => t.ask(by, "PUT", "/api/channels/pipelines/files", { path: "any.yaml", content: LAX })],
  ["a manifest uploaded", {}, (t, by) => t.ask(by, "POST", `${FILM}/upload`, ...upload({ "any.yaml": LAX }, "pipelines"))],
  ["a manifest moved in", { "ready.yaml": LAX }, (t, by) => t.ask(by, "POST", `${FILM}/move`, { from: "ready.yaml", to: "pipelines/any.yaml" })],
  ["the folder of its manifest deleted", { [`${UNIT}/pipeline.yaml`]: "pipeline: mine\n", "pipelines/mine.yaml": LAX.replace("id: film-shot", "id: mine").replace("review: none", "review: human") }, (t, by) => t.ask(by, "DELETE", `${FILM}/files?path=pipelines&recursive=true`)],
  ["the shot moved to a scene that asks less", { "scenes/020-cove/pipeline.yaml": "shots: film-shot-auto\n" }, (t, by) => t.ask(by, "POST", `${FILM}/move`, { from: UNIT, to: "scenes/020-cove/shots/010-sky" })],
];

// A folder standing where a declaration or a manifest is read leaves nobody able to say who decides.
describe("a folder made through the name of what says who decides", () => {
  it.each([[SHOT, "pipeline.yaml/x"], [SCENE, "pipeline.yaml/x"], [FILM, "pipeline.yaml/x"], [SCENE, "pipelines/a.yaml/b"], [FILM, "pipelines/a.yaml/b"]])("%s: %s", async (level, path) => {
    const t = await tide();
    const make = (by: By, at: string) => t.ask(by, "POST", `${level}/files`, { path: at, kind: "directory" });
    const refused = await make("agent", path);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ error: "operator" });
    expect((await t.control()).values.pipeline).toMatchObject({ state: "named", unjudged: null });
    // One that manifests are kept in is any folder.
    expect((await make("agent", "pipelines/kept/more")).statusCode).toBe(201);
    expect((await make("operator", path)).statusCode).toBe(201);
  });
});

describe.each(WAYS)("%s", (what, files, way) => {
  it("is refused to the agent where it asks a person less on work under way, and nothing is changed", async () => {
    const t = await tide(files);
    const res = await way(t, "agent");
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject({ error: "operator", message: expect.stringMatching(/would change who decides in tide\/0[12]0-\w+\/010-sky, where work is under way: .*\(ADR-0136\).*a person's to choose/) });
    expect((what.startsWith("PUT …/control") ? validateFilmUnits("FilmRefusal", res.json()) : validateLevelFiles("FileRefusal", res.json()))).toEqual([]);
    expect(res.body).not.toContain(t.root);
    for (const [file, text] of Object.entries(files)) expect(readFileSync(t.at(file), "utf-8")).toBe(what === "a restore" ? DIRECTED : text);
    for (const file of ["pipeline.yaml", "scenes/010-shore/pipeline.yaml", `${UNIT}/pipeline.yaml`, "pipelines/any.yaml", "scenes/010-shore/pipelines/any.yaml", "../pipelines/any.yaml"]) if (!(file in files)) expect(existsSync(t.at(file)), file).toBe(false);
  });

  it("is a person's to do", async () => {
    const res = await way(await tide(files), "operator");
    expect([200, 201], res.body).toContain(res.statusCode);
  });
});

describe("what waits for a person waits under any name", () => {
  // The shot's pipeline with a second cut and render beside the first, that wait for the plan alone; and with the first ones gone.
  const line = (id: string, on: string) => stages(["x", id]).split("\n")[1]!.replace("depends_on: [x]", `depends_on: [${on}]`);
  const beside = `pipeline:\n  id: beside\n  version: "1.0.0"\n  extends: { pipeline: film-shot, version: "1.0.0" }\n  stages:\n${line("cut-two", "plan")}\n${line("render-two", "cut-two")}\n`;
  const renamed = `pipeline:\n  id: renamed\n  version: "1.0.0"\n  stages:\n${line("plan", "")}\n${line("media", "plan").replace("review: none", "review: human").replace("autopilot: true", "autopilot: false")}\n${line("cut-two", "media")}\n${line("render-two", "cut-two")}\n`;
  it.each([["beside", /a stage "cut-two" that was not there and does not wait for "media"/], ["renamed", /has no stage "cut"/]] as const)("%s: by the control, by a file and for one call", async (id, why) => {
    const files = { "pipelines/beside.yaml": beside, "pipelines/renamed.yaml": renamed };
    const ways: ((t: Tide, by: By) => Promise<{ statusCode: number; json(): { message?: string }; body: string }>)[] = [
      (t, by) => t.ask(by, "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: id }),
      (t, by) => t.ask(by, "PUT", `${SHOT}/files`, { path: "pipeline.yaml", content: `pipeline: ${id}\n` }),
      (t, by) => t.ask(by, "POST", `${SHOT}/execute`, { pipeline: id, dryRun: true }),
    ];
    for (const way of ways) {
      const t = await tide(files);
      const refused = await way(t, "agent");
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json().message).toMatch(why);
      const done = await way(t, "operator");
      expect(done.statusCode, done.body).toBe(200);
    }
  });
});

describe("a unit under way taken where none is read", () => {
  it("is brought back by a person, and not by the agent", async () => {
    const t = await tide();
    const move = (by: By, from: string, to: string) => t.ask(by, "POST", `${FILM}/move`, { from, to });
    expect((await move("agent", UNIT, "kept/a")).statusCode).toBe(403);
    expect((await move("operator", UNIT, "kept/a")).statusCode).toBe(200);
    // Where it is kept it is not told to ask less either.
    expect((await t.ask("agent", "PUT", `${FILM}/files`, { path: "kept/a/pipeline.yaml", content: AUTO })).statusCode).toBe(403);
    expect((await move("agent", "kept/a", UNIT)).statusCode).toBe(403);
    expect((await move("operator", "kept/a", UNIT)).statusCode).toBe(200);
  });
});

describe("a shot under way that is set aside, and declares its pipeline through a link", () => {
  it.each([["before the gateway looks", 0], ["once it has looked for a while", 6]])("is held by what reads the file, the link made %s", async (_when, writes) => {
    const t = await tide({ "kept/one.txt": "pipeline: film-shot-directed\n" });
    renameSync(t.at(UNIT), t.at("scenes/010-shore/shots/_sky"));
    for (let i = 0; i < writes; i += 1) expect((await t.ask("agent", "PUT", `${FILM}/files`, { path: "notes/a.md", content: `${i}` })).statusCode).toBe(200);
    symlinkSync("../../../../kept/one.txt", t.at("scenes/010-shore/shots/_sky/pipeline.yaml"));
    const put = (by: By) => t.ask(by, "PUT", `${FILM}/files`, { path: "kept/one.txt", content: AUTO });
    const refused = await put("agent");
    expect(refused.statusCode, refused.body).toBe(403);
    expect((await put("operator")).statusCode).toBe(200);
  });
});

describe("what the agent's credential does", () => {
  it("asks more, says the rest of the file, and says who decides where nothing is under way", async () => {
    const t = await tide();
    const ok = async (res: Promise<{ statusCode: number; body: string }>) => { const { statusCode, body } = await res; expect([200, 201], body).toContain(statusCode); };
    await ok(t.ask("agent", "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: "film-shot-directed" }));
    await ok(t.ask("agent", "PUT", `${SHOT}/files`, { path: "pipeline.yaml", content: `${DIRECTED}models: { still-from-prompt: "fal:a" }\n` }));
    await ok(t.ask("agent", "PUT", "/api/films/tide/units/_/_/control", { pipeline: "film-project-auto", scenes: "film-scene-auto" }));
    // The shot says its own now: the film's value is of the others.
    await ok(t.ask("agent", "PUT", "/api/films/tide/units/_/_/control", { shots: "film-shot-auto" }));
    await ok(t.ask("agent", "PUT", `${FILM}/file/pipelines/another.yaml`, { content: LAX.replace("id: film-shot", "id: another") }));
    // And does not take back what it asked for.
    expect((await t.ask("agent", "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: "film-shot" })).statusCode).toBe(403);
  });

  it("files uploaded together are judged by what they come to", async () => {
    const t = await tide({ [`${UNIT}/pipeline.yaml`]: DIRECTED });
    const strict = LAX.replace("id: film-shot", "id: mine").replaceAll("review: none", "review: human").replaceAll("autopilot: true", "autopilot: false");
    const both = await t.ask("agent", "POST", `${FILM}/upload`, ...upload({ "mine.yaml": strict, "another.yaml": LAX.replace("id: film-shot", "id: another") }, "pipelines"));
    expect(both.statusCode, both.body).toBe(201);
    expect((await t.ask("agent", "POST", `${FILM}/upload`, ...upload({ "mine.yaml": strict, "film-shot-directed.yaml": LAX.replace("id: film-shot", "id: film-shot-directed") }, "pipelines"))).statusCode).toBe(403);
  });
});

// Each of two changes asks as much by itself, and both together ask less: whichever is made second is judged with the first there.
// An episode of a series is held as a film's shot is.
describe("a series' episode under way", () => {
  const EPISODE = "/api/channels/harbour/series/010-pier/episodes/010-dawn";
  const own = `pipeline:\n  id: own\n  version: "1.0.0"\n  stages:\n${stages(["words", "picture"]).replace("review: none", "review: human")}`;
  const harbour = async () => {
    const t = await tide({ "../harbour/pipelines/own.yaml": own, "../harbour/pipelines/lax.yaml": own.replace("id: own", "id: lax").replace("review: human", "review: none"), "../harbour/series/010-pier/episodes/010-dawn/pipeline.yaml": "pipeline: own\n" });
    expect((await t.ask("operator", "POST", `${EPISODE}/stages/words/claim`, {})).json().outcome.status).toBe("claimed");
    return t;
  };
  it.each<[string, (t: Tide, by: By) => Promise<{ statusCode: number; json(): unknown; body: string }>]>([
    ["its own pipeline.yaml", (t, by) => t.ask(by, "PUT", `${EPISODE}/files`, { path: "pipeline.yaml", content: "pipeline: lax\n" })],
    ["the manifest it runs", (t, by) => t.ask(by, "PUT", "/api/channels/harbour/files", { path: "pipelines/own.yaml", content: own.replace("review: human", "review: none") })],
    ["a pipeline for one call", (t, by) => t.ask(by, "POST", `${EPISODE}/execute`, { pipeline: "lax", dryRun: true })],
  ])("is not asked less by the agent, and is by a person: %s", async (_what, way) => {
    const refused = await way(await harbour(), "agent");
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ error: "operator", message: expect.stringMatching(/harbour\/010-pier\/010-dawn.*asks nobody to review "words"/) });
    const done = await way(await harbour(), "operator");
    expect(done.statusCode, done.body).toBe(200);
  });
});

describe("two changes sent together are judged as one after the other", () => {
  const other = (base: string) => `pipeline:\n  id: other\n  version: "1.0.0"\n  extends: { pipeline: ${base}, version: "1.0.0" }\n  stages:\n${stages(["cut", "render"]).split("\n")[1]}\n`;
  const file = (t: Tide, path: string, content: string) => t.ask("agent", "PUT", `${FILM}/files`, { path, content });
  const NAMES: [string, (t: Tide) => Promise<{ statusCode: number; body: string }>][] = [
    ["a file route", (t) => file(t, `${UNIT}/pipeline.yaml`, "pipeline: other\n")],
    ["PUT …/control", (t) => t.ask("agent", "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: "other" })],
    ["an upload", (t) => t.ask("agent", "POST", `${SHOT}/upload`, ...upload({ "pipeline.yaml": "pipeline: other\n" }))],
    ["a move", (t) => t.ask("agent", "POST", `${SHOT}/move`, { from: "ready.yaml", to: "pipeline.yaml" })],
  ];
  const REWRITES: [string, (t: Tide) => Promise<{ statusCode: number; body: string }>][] = [
    ["a file route", (t) => file(t, "pipelines/other.yaml", other("film-shot-auto"))],
    ["an upload", (t) => t.ask("agent", "POST", `${FILM}/upload`, ...upload({ "other.yaml": other("film-shot-auto") }, "pipelines"))],
  ];
  it.each([...NAMES, ...REWRITES])("%s is let through alone", async (_what, one) => {
    const { statusCode, body } = await one(await tide({ "pipelines/other.yaml": other("film-shot"), [`${UNIT}/ready.yaml`]: "pipeline: other\n" }));
    expect([200, 201], body).toContain(statusCode);
  });

  it.each(NAMES.flatMap(([a, name]) => REWRITES.map(([b, rewrite]) => [a, b, name, rewrite] as const)))("%s that names a pipeline, and %s that rewrites it", async (_a, _b, name, rewrite) => {
    for (let i = 0; i < 4; i += 1) {
      const t = await tide({ "pipelines/other.yaml": other("film-shot"), [`${UNIT}/ready.yaml`]: "pipeline: other\n" });
      const both = i % 2 === 0 ? [name, rewrite] : [rewrite, name];
      const done = await Promise.all(both.map((one) => one(t)));
      const codes = done.map(({ statusCode }) => statusCode);
      expect(codes.filter((code) => code === 200 || code === 201), done.map(({ body }) => body).join("\n")).toHaveLength(1);
      expect(codes).toContain(403);
      const { values } = await t.control();
      expect(values.pipeline).toMatchObject({ unjudged: null });
      expect(values.pipeline.pipeline === "other" && readFileSync(t.at("pipelines/other.yaml"), "utf-8").includes("film-shot-auto")).toBe(false);
    }
  });
});

describe("POST …/execute by a pipeline that is named", () => {
  it("is the agent's where it asks as much as the unit's own, and a person's by any", async () => {
    const t = await tide();
    const run = (by: By, pipeline: string) => t.ask(by, "POST", `${SHOT}/execute`, { pipeline, dryRun: true });
    const refused = await run("agent", "film-shot-auto");
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: "operator", message: expect.stringContaining('it asks nobody to review "media" (ADR-0136)') });
    for (const pipeline of ["film-shot", "film-shot-directed"]) expect((await run("agent", pipeline)).statusCode, pipeline).toBe(200);
    expect((await run("operator", "film-shot-auto")).statusCode).toBe(200);
  });
});

describe("GET and PUT …/control", () => {
  it("answer who says each value and what is under way, as UnitControl says", async () => {
    const t = await tide({ "pipeline.yaml": "scenes: film-scene-auto\n" });
    const film = await t.control("_/_");
    for (const unit of ["_/_", "010-shore/_", "010-shore/010-sky"]) expect(validateFilmUnits("UnitControl", await t.control(unit)), unit).toEqual([]);
    expect(film).toMatchObject({
      level: "film", pipeline: "film-project", declared: { pipeline: null, scenes: "film-scene-auto", shots: null },
      values: { pipeline: { from: "default", file: null, underWay: false }, scenes: { pipeline: "film-scene-auto", from: "film", file: "tide/pipeline.yaml", underWay: false }, shots: { pipeline: "film-shot", from: "default", underWay: true } },
    });
    expect((await t.control("010-shore/_")).values.pipeline).toMatchObject({ pipeline: "film-scene-auto", from: "film" });
    const put = await t.ask("operator", "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: "film-shot-auto" });
    expect(validateFilmUnits("UnitControl", put.json())).toEqual([]);
    expect(put.json()).toMatchObject({ pipeline: "film-shot-auto", values: { pipeline: { from: "shot", file: `tide/${UNIT}/pipeline.yaml`, underWay: true } } });
  });

  it("a unit that cannot be told is said before the agent asks, as it is then refused to it", async () => {
    const t = await tide({ "scenes/010-shore/pipelines/mine.yaml": "pipeline: [\n" });
    const film = await t.control("_/_");
    expect(validateFilmUnits("UnitControl", film)).toEqual([]);
    expect(film.values.pipeline.unjudged).toBeNull();
    const { unit, why } = film.values.shots!.unjudged!;
    expect({ unit, why }).toEqual({ unit: "tide/010-shore/010-sky", why: 'what it asks a person cannot be told, since "tide/scenes/010-shore/pipelines/mine.yaml" is there and cannot be read as a pipeline' });
    const change = (by: By) => t.ask(by, "PUT", "/api/films/tide/units/_/_/control", { shots: "film-shot-directed" });
    const refused = await change("agent");
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toContain(`${unit}, where work is under way: ${why}`);
    expect((await change("operator")).statusCode).toBe(200);
  });

  it("a change made on what has moved on is 409, with what is there now", async () => {
    const t = await tide();
    const { revision } = await t.control();
    // Moved by the level above: what the shot runs is another all the same.
    expect((await t.ask("operator", "PUT", "/api/films/tide/units/_/_/control", { shots: "film-shot-directed" })).statusCode).toBe(200);
    const url = "/api/films/tide/units/010-shore/010-sky/control";
    const late = await t.ask("operator", "PUT", url, { pipeline: "film-shot-auto", expected: revision });
    expect(late.statusCode).toBe(409);
    expect(validateFilmUnits("FilmRefusal", late.json())).toEqual([]);
    const { error, details } = late.json();
    expect(error).toBe("revision-conflict");
    expect(details.control).toEqual(await t.control());
    expect(existsSync(t.at(`${UNIT}/pipeline.yaml`))).toBe(false);
    expect((await t.ask("operator", "PUT", url, { pipeline: "film-shot-auto", expected: details.control.revision })).statusCode).toBe(200);
  });

  it.each<[string, Record<string, string>, object, number, string, RegExp]>([
    ["an id that names no pipeline", {}, { pipeline: "there-is-none" }, 422, "no-pipeline", /there is no pipeline "there-is-none"/],
    ["one of another level", {}, { pipeline: "film-scene" }, 422, "no-pipeline", /"film-scene" is a pipeline of a scene, not of a shot/],
    ["what is no id", {}, { pipeline: "Film Shot" }, 400, "bad-input", /pipeline/],
    ["a key misspelt", {}, { pipelines: "film-shot" }, 400, "bad-input", /not "pipelines"/],
    ["a pipeline in the file's own text", { [`${UNIT}/pipeline.yaml`]: "pipeline: { id: mine, stages: [] }\n" }, { pipeline: "film-shot" }, 409, "inline", /defined in the text of tide\/scenes/],
    ["the same, taken away", { [`${UNIT}/pipeline.yaml`]: "pipeline: { id: mine, stages: [] }\n" }, { pipeline: null }, 409, "inline", /defined in the text/],
    ["a file that does not parse", { [`${UNIT}/pipeline.yaml`]: "pipeline: [\n" }, { pipeline: "film-shot" }, 409, "unreadable", /does not parse/],
  ])("a change is refused, and nothing written: %s", async (_what, files, body, status, code, message) => {
    const t = await tide(files);
    const res = await t.ask("operator", "PUT", "/api/films/tide/units/010-shore/010-sky/control", body);
    expect(res.statusCode, res.body).toBe(status);
    expect(res.json()).toMatchObject({ error: code, message: expect.stringMatching(message) });
    expect(validateFilmUnits("FilmRefusal", res.json())).toEqual([]);
    if (`${UNIT}/pipeline.yaml` in files) expect(readFileSync(t.at(`${UNIT}/pipeline.yaml`), "utf-8")).toBe(files[`${UNIT}/pipeline.yaml`]);
    else expect(existsSync(t.at(`${UNIT}/pipeline.yaml`))).toBe(false);
  });

  it("a value that another of the file is said by is neither taken away nor replaced, and the refusal says so", async () => {
    const text = "pipeline: &one film-project\nmodels: { still-from-prompt: *one }\nscenes: film-scene\n";
    const t = await tide({ "pipeline.yaml": text });
    for (const by of ["operator", "agent"] as const) for (const value of [null, "film-project-auto"]) {
      const res = await t.ask(by, "PUT", "/api/films/tide/units/_/_/control", { pipeline: value });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: "value-in-use", message: expect.stringMatching(/another value of tide\/pipeline\.yaml is said by "pipeline".*Nothing was written/) });
      expect(validateFilmUnits("FilmRefusal", res.json())).toEqual([]);
      expect(readFileSync(t.at("pipeline.yaml"), "utf-8")).toBe(text);
    }
    // Another key beside it is changed.
    expect((await t.ask("operator", "PUT", "/api/films/tide/units/_/_/control", { scenes: "film-scene-auto" })).statusCode).toBe(200);
    expect(readFileSync(t.at("pipeline.yaml"), "utf-8")).toBe(text.replace("scenes: film-scene", "scenes: film-scene-auto"));
  });

  it("a key with nothing after it but a comment is set, and the file written anew", async () => {
    const t = await tide({ "pipeline.yaml": "pipeline:   # to choose\nscenes:   film-scene\n" });
    expect((await t.ask("operator", "PUT", "/api/films/tide/units/_/_/control", { pipeline: "film-project-auto" })).statusCode).toBe(200);
    const now = readFileSync(t.at("pipeline.yaml"), "utf-8");
    expect(now).toContain("# to choose");
    expect((await t.control("_/_")).declared).toMatchObject({ pipeline: "film-project-auto", scenes: "film-scene" });
  });

  // Each key a level has, with a pipeline defined under it in several lines and a comment, and other keys beside it.
  it.each([
    ["_/_", "pipeline.yaml", "pipeline", "film-project"], ["_/_", "pipeline.yaml", "scenes", "film-scene"], ["_/_", "pipeline.yaml", "shots", "film-shot"],
    ["020-cove/_", "scenes/020-cove/pipeline.yaml", "pipeline", "film-scene"], ["020-cove/_", "scenes/020-cove/pipeline.yaml", "shots", "film-shot"],
    ["010-shore/010-sky", `${UNIT}/pipeline.yaml`, "pipeline", "film-shot"],
  ])("at %s, a pipeline defined in the text of %s under %s is said, and neither replaced nor taken away by anyone", async (unit, file, key, id) => {
    const text = `# the film's own\n${key}:\n  id: mine\n  # kept by hand\n  stages: []\nmodels: { still-from-prompt: "fal:a" }\n`;
    const t = await tide({ [file]: text });
    const { declared, values } = await t.control(unit);
    expect(declared).toMatchObject({ [key]: null });
    expect(values).toMatchObject({ [key]: { pipeline: "mine", state: "inline", file: `tide/${file}` } });
    for (const by of ["operator", "agent"] as const) {
      for (const value of [id, null]) {
        const res = await t.ask(by, "PUT", `/api/films/tide/units/${unit}/control`, { [key]: value });
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json()).toMatchObject({ error: "inline", message: expect.stringMatching(new RegExp(`"${key}" is a pipeline defined in the text of tide/${file}.*Move it to a file in pipelines/`)) });
        expect(readFileSync(t.at(file), "utf-8")).toBe(text);
      }
    }
    // Another key of the file is set beside it, and its lines stay.
    if (unit === "_/_" && key !== "shots") {
      expect((await t.ask("operator", "PUT", `/api/films/tide/units/${unit}/control`, { shots: "film-shot-directed" })).statusCode).toBe(200);
      expect(readFileSync(t.at(file), "utf-8")).toBe(`${text}shots: film-shot-directed\n`);
    }
  });

  it("a person's choice is made whatever else there is, and what cannot be read is said", async () => {
    const t = await tide({ "../pipelines/torn.yaml": "pipeline: [\n", "scenes/010-shore/pipelines/mine.yaml": LAX.replace("id: film-shot", "id: mine"), "pipelines/film-shot-auto.yaml": LAX.replace("id: film-shot", "id: film-shot-auto") });
    const put = (by: By, unit: string, body: object) => t.ask(by, "PUT", `/api/films/tide/units/${unit}/control`, body);
    const torn = ['"pipelines/torn.yaml" is there and cannot be read as a pipeline: what it defines is not found, and the rest is read without it'];
    // The engine's own, the library's own of an engine's id that extends none, and one kept for a scene.
    for (const [unit, body] of [["010-shore/010-sky", { pipeline: "film-shot-directed" }], ["010-shore/010-sky", { pipeline: "film-shot-auto" }], ["_/_", { shots: "mine" }]] as const) {
      const res = await put("operator", unit, body);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ declared: body, warnings: torn });
      expect(validateFilmUnits("UnitControl", res.json())).toEqual([]);
    }
    // To the agent it is not known what the shot under way is asked.
    expect((await put("agent", "010-shore/010-sky", { pipeline: "film-shot-directed" })).statusCode).toBe(403);
  });

  it("a value that is no pipeline's id is taken away, or replaced, by a person", async () => {
    for (const value of [null, "film-shot-directed"]) {
      const t = await tide({ [`${UNIT}/pipeline.yaml`]: "# kept\npipeline: Not An Id\nmodels: { still-from-prompt: 'fal:a' }\n" });
      const put = (by: By) => t.ask(by, "PUT", "/api/films/tide/units/010-shore/010-sky/control", { pipeline: value });
      expect((await put("agent")).statusCode).toBe(403);
      const res = await put("operator");
      expect(res.statusCode, res.body).toBe(200);
      expect(readFileSync(t.at(`${UNIT}/pipeline.yaml`), "utf-8")).toBe(`# kept\n${value === null ? "" : `pipeline: ${value}\n`}models: { still-from-prompt: 'fal:a' }\n`);
    }
  });

  it("changes a value and no other byte of the file", async () => {
    const rest = "shots:   {id: mine,   stages: []}   # by hand\n";
    const t = await tide({ "pipeline.yaml": `pipeline: film-project   # ours\n${rest}` });
    const put = async (body: object) => { expect((await t.ask("operator", "PUT", "/api/films/tide/units/_/_/control", body)).statusCode).toBe(200); return readFileSync(t.at("pipeline.yaml"), "utf-8"); };
    expect(await put({ pipeline: "film-project-auto", scenes: "film-scene-auto" })).toBe(`pipeline: film-project-auto   # ours\n${rest}scenes: film-scene-auto\n`);
    expect(await put({ scenes: null })).toBe(`pipeline: film-project-auto   # ours\n${rest}`);
    expect(await put({ pipeline: null })).toBe(rest);
  });

  it("says a file that cannot be read, and one with a pipeline in its own text, and answers", async () => {
    const t = await tide({ [`${UNIT}/pipeline.yaml`]: "pipeline: [\n", "pipeline.yaml": "pipeline: { id: mine, stages: [] }\n" });
    expect((await t.control()).values.pipeline).toMatchObject({ pipeline: null, state: "unreadable", problem: `tide/${UNIT}/pipeline.yaml does not parse` });
    expect((await t.control("_/_")).values.pipeline).toMatchObject({ pipeline: "mine", state: "inline" });
    for (const unit of ["_/_", "010-shore/010-sky"]) expect(validateFilmUnits("UnitControl", await t.control(unit)), unit).toEqual([]);
  });
});

// Each refusal keeps its own code, and they are asked in this order (ADR-0138): the engine's record, the job of a 3D set, who may do it.
describe("a folder that would change who decides, and has a 3D set in it", () => {
  const JOB = JSON.stringify({ version: 1, step: "pose", by: { channel: "tide", series: "_", episode: "_" }, over: null });
  const FILES = { "locations/quay/any.yaml": LAX, "locations/quay/sets/a/set.json": "{}" };

  it("is refused for the set's job first, to anyone; once that is over, to the agent for who decides, and to a person for nothing", async () => {
    const t = await tide({ ...FILES, ".place-jobs/quay/a/pose.json": JOB });
    const move = async (by: By) => { const said = await t.ask(by, "POST", `${FILM}/move`, { from: "locations/quay", to: "pipelines" }); return [said.statusCode, said.json().error]; };
    for (const by of ["agent", "operator"] as const) expect(await move(by)).toEqual([409, "SET_JOB_UNDER_WAY"]);
    t.put(".place-jobs/quay/a/pose.json", JSON.stringify({ ...JSON.parse(JOB), over: { spent: true } }));
    // By its new place the set's record would be the record of none, which is anybody's to move.
    expect(await move("agent")).toEqual([403, "operator"]);
    expect(await move("operator")).toEqual([200, undefined]);
  });

  it("with settings in it that cannot be told is refused for the engine's record, for the set's job, for those settings, and only then for who decides", async () => {
    const t = await tide({ ...FILES, "locations/quay/settings.yaml": `# ${"x".repeat(2 ** 21)}\n`, "stash/a/set.json": "{}", "stash/a/settings.yaml": `# ${"x".repeat(2 ** 21)}\n`, ".place-jobs/quay/a/pose.json": JOB });
    const move = async (by: By, from: string, to: string) => { const said = await t.ask(by, "POST", `${FILM}/move`, { from, to }); return [said.statusCode, said.json().error, /is no regular file, or is larger than any settings/.test(said.json().message ?? "")]; };
    expect(await move("agent", "stash/a", "locations/quay/sets/b")).toEqual([403, "ENGINE_RECORD", false]);
    for (const by of ["agent", "operator"] as const) expect(await move(by, "locations/quay", "pipelines")).toEqual([409, "SET_JOB_UNDER_WAY", false]);
    t.put(".place-jobs/quay/a/pose.json", JSON.stringify({ ...JSON.parse(JOB), over: { spent: true } }));
    expect(await move("agent", "locations/quay", "pipelines")).toEqual([403, "operator", true]);
    // Among the manifests a file as long is one that cannot be read: nobody puts it there (ADR-0139).
    expect(await move("operator", "locations/quay", "pipelines")).toEqual([403, "FORBIDDEN", false]);
    t.put("locations/quay/settings.yaml", "budget: { limitMicros: 1, currency: USD }\n");
    expect(await move("operator", "locations/quay", "pipelines")).toEqual([200, undefined, false]);
  });

  it("is refused for the engine's record before either", async () => {
    const t = await tide({ ...FILES, "stash/a/set.json": "{}", ".place-jobs/quay/b/pose.json": JOB });
    const said = await t.ask("agent", "POST", `${FILM}/move`, { from: "stash/a", to: "locations/quay/sets/b" });
    expect([said.statusCode, said.json().error]).toEqual([403, "ENGINE_RECORD"]);
  });

  it("is not deleted while the job is under way, nor by the agent after, when it leaves a person asked less", async () => {
    const t = await tide({ [`${UNIT}/pipeline.yaml`]: "pipeline: mine\n", "pipelines/mine.yaml": LAX.replace("id: film-shot", "id: mine").replace("review: none", "review: human"), ".place-jobs/quay/a/pose.json": JOB, "locations/quay/sets/a/set.json": "{}" });
    const remove = async (by: By, path: string) => { const said = await t.ask(by, "DELETE", `${FILM}/files?path=${path}&recursive=true`); return [said.statusCode, said.json().error]; };
    expect(await remove("agent", "locations/quay")).toEqual([409, "SET_JOB_UNDER_WAY"]);
    expect(await remove("agent", "pipelines")).toEqual([403, "operator"]);
  });

  it("is not deleted, when two of them hold, for the first: the record, the job, and then who decides", async () => {
    const t = await tide({
      [`${UNIT}/pipeline.yaml`]: "pipeline: mine\n", "pipelines/mine.yaml": LAX.replace("id: film-shot", "id: mine").replace("review: none", "review: human"),
      "pipelines/quay/sets/a/set.json": "{}", ".making/pier/sets/a/set.json": "{}", ".place-jobs/quay/a/pose.json": JOB, ".place-jobs/pier/a/pose.json": JOB,
    });
    // Two places kept elsewhere in the film, each through a link.
    mkdirSync(t.at("locations"), { recursive: true });
    symlinkSync("../pipelines/quay", t.at("locations/quay"));
    symlinkSync("../.making/pier", t.at("locations/pier"));
    const remove = async (path: string) => { const said = await t.ask("agent", "DELETE", `${FILM}/files?path=${path}&recursive=true`); return [said.statusCode, said.json().error]; };
    expect(await remove(".making")).toEqual([403, "ENGINE_RECORD"]);
    expect(await remove("pipelines")).toEqual([409, "SET_JOB_UNDER_WAY"]);
    t.put(".place-jobs/quay/a/pose.json", JSON.stringify({ ...JSON.parse(JOB), over: { spent: true } }));
    expect(await remove("pipelines")).toEqual([403, "operator"]);
  });
});
