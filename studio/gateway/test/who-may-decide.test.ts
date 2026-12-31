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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("a unit under way taken where none is read", () => {
  it("is brought back by a person, and not by the agent", async () => {
    const t = await tide();
    const move = (by: By, from: string, to: string) => t.ask(by, "POST", `${FILM}/move`, { from, to });
    expect((await move("agent", UNIT, "kept/a")).statusCode).toBe(200);
    expect((await move("agent", "kept/a", UNIT)).statusCode).toBe(403);
    expect((await move("operator", "kept/a", UNIT)).statusCode).toBe(200);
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

  it("says a file that cannot be read, and one with a pipeline in its own text, and answers", async () => {
    const t = await tide({ [`${UNIT}/pipeline.yaml`]: "pipeline: [\n", "pipeline.yaml": "pipeline: { id: mine, stages: [] }\n" });
    expect((await t.control()).values.pipeline).toMatchObject({ pipeline: null, state: "unreadable", problem: `tide/${UNIT}/pipeline.yaml does not parse` });
    expect((await t.control("_/_")).values.pipeline).toMatchObject({ pipeline: "mine", state: "inline" });
    for (const unit of ["_/_", "010-shore/010-sky"]) expect(validateFilmUnits("UnitControl", await t.control(unit)), unit).toEqual([]);
  });
});
