// GET and POST {level}/places, PATCH {level}/places/:place (ADR-0133): the places
// of a channel and of a series, by the functions the agent's tools go by; what is
// replaced is kept, and put back by the revisions' route. And location.yaml by
// the file routes: a person's, refused to the agent.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createPlace, listPlaces, ownerLabel } from "@studio/cast";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { validatePlaceAnswer, type PlaceAnswer } from "@studio/contracts/src/place-answers.mjs";
import type { LevelPlaces, SeenPlace } from "@studio/contracts/bindings/ts/place-answers.ts";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { registerPlaceRoutes } from "../src/routes/level-places.js";
import { READ_CEILINGS, type Ceilings } from "../src/workspace/held-reading.js";
import { changePlace, levelPlaces } from "../src/workspace/level-places.js";

type Who = "agent" | "person";
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const savedRoot = process.env.AVG_LIBRARY_ROOT;
const CHANNEL = "/api/channels/lessons", SERIES = `${CHANNEL}/series/physics`, FILM = "/api/channels/tide";
const OF = { channel: "lessons" }, OF_SERIES = { channel: "lessons", series: "physics" };
const SCENE = `${FILM}/series/shore`;
const FILE = "locations/quay/location.yaml", OWL = "characters/owl/character.yaml";
const HERE = { [CHANNEL]: "lessons", [SERIES]: "lessons/series/physics" } as Record<string, string>;
let gateway: GatewayInstance;
let box: string;
let root: string;
const tokens = { agent: "", person: "" };

const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string | Buffer) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const text = (file: string) => readFileSync(at(file), "utf-8");
const ask = async (who: Who, method: Method, url: string, payload?: object) => {
  const answer = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
  expect(answer.body).not.toContain(box);
  return { status: answer.statusCode, body: answer.json() };
};
const held = (definition: PlaceAnswer, body: unknown) => expect(validatePlaceAnswer(definition, body)).toEqual([]);
const read = async (level = SERIES, who: Who = "person"): Promise<LevelPlaces> => {
  const { status, body } = await ask(who, "GET", `${level}/places`);
  expect(status, JSON.stringify(body)).toBe(200);
  held("LevelPlaces", body);
  return body;
};
const own = async (level = SERIES, id = "quay"): Promise<SeenPlace> => (await read(level)).places.find((place) => place.id === id)!;
/** Make or change a place as a person does, and hold what is answered: the place as it is then read. */
const write = async (method: "POST" | "PATCH", level: string, change: { id?: string } & Record<string, unknown>, id = "quay"): Promise<SeenPlace> => {
  const { status, body } = await ask("person", method, `${level}/places${method === "PATCH" ? `/${id}` : ""}`, change);
  expect(status, JSON.stringify(body)).toBe(method === "POST" ? 201 : 200);
  held("PlaceChanged", body);
  expect(body.limits).toEqual([]);
  expect(body.place).toEqual(await own(level, change.id ?? id));
  return body.place;
};
/** Ask what is refused, and hold that nothing was written. */
const refused = async (method: Method, url: string, change?: object, who: Who = "person") => {
  const all = () => (readdirSync(root, { recursive: true }) as string[]).filter((path) => !/(^|\/)\.(locks|cache)(\/|$)/.test(path)).sort().map((path) => {
    const stat = lstatSync(at(path));
    return [path, stat.ino, stat.isFile() ? readFileSync(at(path), "base64") : null];
  });
  const before = all();
  const { status, body } = await ask(who, method, url, change);
  held("PlaceRefusal", body);
  expect(all()).toEqual(before);
  return { status, error: body.error, details: body.details, message: body.message as string };
};
const seen = ({ places }: LevelPlaces) => places.map(({ id, at: level, state, hides, instead }) => [id, level.level, state, hides?.at.level ?? null, instead?.at.level ?? null]);

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  box = mkdtempSync(join(tmpdir(), "gw-places-"));
  root = join(box, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(box, "token");
  config.operatorKey.file = join(box, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent);
  tokens.person = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
}, 60_000);
beforeEach(() => {
  for (const name of readdirSync(root)) if (!name.startsWith(".")) rmSync(at(name), { recursive: true, force: true });
  rmSync(join(box, "elsewhere"), { recursive: true, force: true });
  put("lessons/channel.md", "# Lessons\n");
  for (const [series, episode] of [["physics", "tides"], ["physics", "waves"], ["history", "ports"]]) put(`lessons/series/${series}/episodes/${episode}/episode.json`, JSON.stringify({ title: episode }));
  put("tide/film.yaml", "title: Tide\n");
  put("tide/scenes/shore/scene.yaml", "title: Shore\n");
});
afterAll(async () => {
  await gateway.stop?.();
  await gateway.app.close();
  rmSync(box, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = savedRoot;
});

describe.each([["a channel", CHANNEL], ["a series", SERIES]])("a place of %s", (_what, level) => {
  const file = `${HERE[level]}/${FILE}`;

  it("is made, changed, and an earlier one is put back by the revisions' route", async () => {
    expect((await read(level)).places).toEqual([]);
    put(`${HERE[level]}/locations/quay/pictures/a.png`, "a picture");
    const made = await write("POST", level, { id: "quay", name: "The quay", text: "Of stone.", pictures: [{ path: "pictures/a.png", note: "at dusk" }, { path: "pictures/b.png" }], tags: ["outside"] });
    expect(made).toMatchObject({ state: "usable", name: "The quay", text: "Of stone.", tags: ["outside"], hides: null, instead: null, usedIn: [], revision: revisionOf(readFileSync(at(file))) });
    // A picture that is not there yet is said, and served by the level's own file route once it is.
    expect(made.pictures).toEqual([{ file: { path: "locations/quay/pictures/a.png", there: true, bytes: 9, contentType: "image/png" }, note: "at dusk" }, { file: { path: "locations/quay/pictures/b.png", there: false, bytes: null, contentType: "image/png" }, note: null }]);
    expect(made.problems.map(({ code }) => code)).toEqual(["missing"]);
    expect((await gateway.app.inject({ url: `${level}/file/${made.pictures[0]!.file.path}`, headers: { authorization: `Bearer ${tokens.person}` } })).statusCode).toBe(200);

    const first = text(file);
    const changed = await write("PATCH", level, { text: "Of wood.", pictures: null, expectedRevision: made.revision! });
    expect(changed).toMatchObject({ name: "The quay", text: "Of wood.", pictures: [], tags: ["outside"], createdAt: made.createdAt });

    const { body } = await ask("person", "GET", `${level}/revisions?path=${FILE}`);
    expect(body.revisions).toHaveLength(1);
    const back = await ask("person", "POST", `${level}/revisions/restore`, { path: FILE, id: body.revisions[0].id, expectedRevision: changed.revision });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(text(file)).toBe(first);
    expect(await own(level)).toEqual(made);
  });

  it("has each change in the journal of its level, a person's, and the first one's undo takes it away", async () => {
    const made = await write("POST", level, { id: "quay", name: "The quay" });
    await write("PATCH", level, { name: "The pier", expectedRevision: made.revision! });
    const { body } = await ask("person", "GET", `${level}/journal?own=true`);
    // The latest first.
    const [change, making] = body.entries;
    for (const { event } of [change, making]) expect([event.type, event.actor, event.data.path, event.data.origin]).toEqual(["file-changed", "human", FILE, "human"]);
    for (const { undo } of [change, making]) expect((await ask("person", undo.method, undo.path, undo.body ?? undefined)).status).toBe(200);
    expect((await read(level)).places).toEqual([]);
  });

  it("of two windows, the second is refused with the revision there is; and of two at once one is made", async () => {
    const { revision } = await write("POST", level, { id: "quay", name: "The quay" });
    const now = (await write("PATCH", level, { text: "Of stone.", expectedRevision: revision! })).revision;
    expect(await refused("PATCH", `${level}/places/quay`, { text: "Of wood.", expectedRevision: revision })).toMatchObject({ status: 409, error: "CONFLICT", details: { path: FILE, currentRevision: now, expectedRevision: revision } });
    const both = await Promise.all(["Wet.", "Dry."].map((said) => ask("person", "PATCH", `${level}/places/quay`, { text: said, expectedRevision: now })));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    const made = await Promise.all(["One", "Two"].map((name) => ask("person", "POST", `${level}/places`, { id: "pier", name })));
    expect(made.map(({ status, body }) => [status, body.error]).sort()).toEqual([[201, undefined], [409, "place-exists"]]);
    // The same said again is no change, and answers the same state.
    const same = await own(level);
    expect((await write("PATCH", level, { name: "The quay", expectedRevision: same.revision! })).revision).toBe(same.revision);
  });

  it("is never made over what is there, whatever that holds, and one that is no place is left as it is", async () => {
    await write("POST", level, { id: "quay", name: "The quay" });
    expect(await refused("POST", `${level}/places`, { id: "quay", name: "Another" })).toMatchObject({ status: 409, error: "place-exists" });
    for (const broken of ["name: [", "kind: Character\n", "", Buffer.from([0x61, 0xe9])]) {
      put(file, broken);
      const { state, revision, problems } = await own(level);
      expect([state, problems[0]!.path]).toEqual(["broken", FILE]);
      expect(await refused("POST", `${level}/places`, { id: "quay", name: "Another" })).toMatchObject({ status: 409, error: "place-exists" });
      expect(await refused("PATCH", `${level}/places/quay`, { name: "Another", expectedRevision: revision })).toMatchObject({ status: 422, error: "invalid-place" });
      expect(await refused("PATCH", `${level}/places/quay`, { name: "Another", expectedRevision: "0123456789abcdef" })).toMatchObject({ status: 409, details: { currentRevision: revision } });
    }
  });

  it("goes through no link: not at its folder, not at locations/, not at its record", async () => {
    await createPlace(root, level === CHANNEL ? OF : OF_SERIES, { id: "quay", name: "The quay" });
    const { revision } = await own(level);
    const elsewhere = join(box, "elsewhere");
    for (const place of ["locations", "locations/quay", FILE]) {
      const linked = at(HERE[level]!, place);
      renameSync(linked, elsewhere);
      symlinkSync(elsewhere, linked);
      const answer = await read(level);
      expect(JSON.stringify(answer)).not.toContain("The quay");
      const [problem] = place === "locations" ? answer.problems : answer.places[0]!.problems;
      expect([problem!.code, problem!.path]).toEqual(["link", place]);
      if (place !== "locations") expect([answer.places[0]!.state, answer.places[0]!.revision]).toEqual(["not-read", null]);
      expect(await refused("PATCH", `${level}/places/quay`, { name: "x", expectedRevision: revision })).toMatchObject({ status: 422, error: "not-read", details: { problem: { code: "link" } } });
      expect(await refused("POST", `${level}/places`, { id: "quay", name: "x" })).toMatchObject({ status: 422, error: "not-read" });
      rmSync(linked);
      renameSync(elsewhere, linked);
    }
  });

  it("is a person's to make and change here: the agent's credential reads it, and has its tools", async () => {
    const { revision } = await write("POST", level, { id: "quay", name: "The quay" });
    expect(await read(level, "agent")).toEqual(await read(level));
    for (const [method, url, body] of [["POST", "/places", { id: "pier", name: "x" }], ["PATCH", "/places/quay", { name: "x", expectedRevision: revision }]] as const) expect(await refused(method, level + url, body, "agent")).toMatchObject({ status: 403, error: "OPERATOR_REQUIRED" });
  });

  it("is not the agent's to change by the file routes, by any way they have; its pictures are", async () => {
    await write("POST", level, { id: "quay", name: "The quay" });
    await write("PATCH", level, { name: "The pier", expectedRevision: (await own(level)).revision! });
    const { body: { revisions: [{ id }] } } = await ask("person", "GET", `${level}/revisions?path=${FILE}`);
    put(`${HERE[level]}/notes/made.yaml`, "x");
    put(`${HERE[level]}/notes/places/pier/location.yaml`, "x");
    const before = text(file);
    for (const [method, url, body] of [
      ["PUT", "/files", { path: FILE, content: "x" }], ["PUT", `/file/${FILE}`, { content: "x" }], ["POST", "/files", { path: "locations/pier/location.yaml", kind: "file", content: "x" }],
      ["POST", "/files", { path: "locations/pier/LOCATION.yaml", kind: "file", content: "x" }],
      ["DELETE", `/files?path=${FILE}`], ["DELETE", "/files?path=locations/quay&recursive=true"], ["DELETE", "/files?path=locations&recursive=true"],
      ["POST", "/move", { from: FILE, to: "notes/kept.yaml" }], ["POST", "/move", { from: "notes/made.yaml", to: "locations/pier/location.yaml" }],
      ["POST", "/move", { from: "locations/quay", to: "locations/pier" }], ["POST", "/move", { from: "locations", to: "kept" }], ["POST", "/move", { from: "notes/places/pier", to: "locations/pier" }],
      ["POST", "/revisions/restore", { path: FILE, id }],
    ] as const) {
      const { status, body: answer } = await ask("agent", method, level + url, body);
      expect([status, answer.error], `${method} ${url} ${JSON.stringify(body)}`).toEqual([403, "operator"]);
    }
    expect(text(file)).toBe(before);
    expect((await ask("agent", "POST", `${level}/files`, { path: "locations/quay/notes.md", kind: "file", content: "x" })).status).toBe(201);
    expect((await ask("person", "PUT", `${level}/files`, { path: FILE, content: before.replace("The pier", "The mole") })).status).toBe(200);
    expect((await own(level)).name).toBe("The mole");
  });

  it("is refused where a file is in the way of its folder, and the read says so", async () => {
    for (const place of ["locations", "locations/quay"]) {
      put(`${HERE[level]}/${place}`, "a file");
      expect(await refused("POST", `${level}/places`, { id: "quay", name: "x" }), place).toMatchObject({ status: 422, error: "not-read", details: { problem: { code: "not-regular", path: place } } });
      expect((await read(level)).problems.map(({ code, path }) => [code, path])).toEqual([["not-regular", place]]);
      rmSync(at(HERE[level]!, "locations"), { recursive: true });
    }
  });

  it("refuses what is no place: a body it does not take, a path for an id, a picture outside its folder", async () => {
    const { revision: expectedRevision } = await write("POST", level, { id: "quay", name: "The quay" });
    for (const body of [undefined, {}, { id: "../quay", name: "x" }, { id: "tide/quay", name: "x" }, { id: "pier" }, { id: "pier", name: "  " }, { id: "pier", name: "x", sets: [] }, { id: "pier", name: "x", pictures: [{ path: "../quay/a.png" }] }, { id: "pier", name: "x", pictures: [{ path: "a.png" }, { path: "a.png", note: "again" }] }]) {
      expect(await refused("POST", `${level}/places`, body), JSON.stringify(body)).toMatchObject({ status: 400, error: "BAD_REQUEST" });
    }
    for (const [id, body] of [["quay", {}], ["quay", { name: "x", expectedRevision: null }], ["quay", { name: null, expectedRevision }], ["quay", { id: "pier", expectedRevision }], ["Quay", { name: "x", expectedRevision }], ["..%2Fquay", { name: "x", expectedRevision }], ["lessons%2Fquay", { name: "x", expectedRevision }]] as const) {
      expect(await refused("PATCH", `${level}/places/${id}`, body), id).toMatchObject({ status: 400, error: "BAD_REQUEST" });
    }
    expect(await refused("PATCH", `${level}/places/pier`, { name: "x", expectedRevision })).toMatchObject({ status: 404, error: "no-place" });
  });
});

describe("a record's name", () => {
  // What is at a record's place is the record, and a file.
  const RECORDS = [["a place's", `${SERIES}`, FILE], ["a channel's place's", CHANNEL, FILE], ["a series' cast", SERIES, "cast.yaml"], ["a film's cast", FILM, "cast.yaml"],
    ["a series' character's", SERIES, OWL], ["a channel's character's", CHANNEL, OWL], ["a film's character's", FILM, OWL], ["a scene's character's", SCENE, OWL]] as const;
  it.each(RECORDS)("%s is not made a folder with the agent's credential, by any way the file routes have", async (_what, level, file) => {
    const dir = { ...HERE, [FILM]: "tide", [SCENE]: "tide/scenes/shore" }[level]!;
    const kept = () => { for (const name of ["kept", `holds/${basename(file)}`]) put(`${dir}/notes/${name}/x.md`, "x"); };
    kept();
    const upload = (into: string) => [`--b`, `Content-Disposition: form-data; name="dir"`, "", into, `--b`, `Content-Disposition: form-data; name="file"; filename="x.md"`, "Content-Type: text/plain", "", "x", "--b--", ""].join("\r\n");
    const before = readdirSync(at(dir), { recursive: true }).sort();
    const holder = dirname(file);
    const asks: readonly (readonly [Method, string, object])[] = [
      ["PUT", "/files", { path: `${file}/x.md`, content: "x" }], ["POST", "/files", { path: `${file}/x.md`, kind: "file", content: "x" }], ["PUT", `/file/${file}/a/b.md`, { content: "x" }],
      ["POST", "/files", { path: file, kind: "directory" }], ["POST", "/files", { path: `${file}/a`, kind: "directory" }],
      ["POST", "/move", { from: "notes/kept", to: file }], ["POST", "/move", { from: "notes/kept/x.md", to: `${file}/x.md` }], ["POST", "/move", { from: "notes/kept", to: join(holder, basename(file).toUpperCase()) }],
      ...(holder === "." ? [] : [["POST", "/move", { from: "notes/holds", to: holder }] as const]),
    ];
    for (const [method, url, body] of asks) {
      const answer = await ask("agent", method, level + url, body);
      expect([answer.status, answer.body.error], `${method} ${url} ${JSON.stringify(body)}`).toEqual([403, "operator"]);
    }
    for (const path of [file, `${file}/deeper`]) {
      const sent = await gateway.app.inject({ method: "POST", url: `${level}/upload`, headers: { authorization: `Bearer ${tokens.agent}`, "content-type": "multipart/form-data; boundary=b" }, payload: upload(path) });
      expect(sent.statusCode, sent.body).toBe(403);
    }
    expect(readdirSync(at(dir), { recursive: true }).sort()).toEqual(before);
    // Each is a person's to do, and to take away.
    for (const [method, url, body] of asks) {
      const answer = await ask("person", method, level + url, body);
      expect(answer.status, `${method} ${url} ${JSON.stringify(body)} ${JSON.stringify(answer.body)}`).toBeLessThan(300);
      rmSync(at(dir, "notes"), { recursive: true, force: true });
      rmSync(at(dir, file.split("/")[0]!), { recursive: true, force: true });
      rmSync(at(dir, "CAST.YAML"), { recursive: true, force: true });
      kept();
    }
    expect((await ask("person", "PUT", `${level}/files`, { path: `${file}/x.md`, content: "x" })).status).toBe(200);
    for (const url of [`/files?path=${file}&recursive=true`, `/files?path=${file}/x.md`]) expect((await ask("agent", "DELETE", level + url)).status, url).toBe(403);
  });

  it("is held where a link leads to the series, for a write, a folder and a move", async () => {
    await createPlace(root, OF_SERIES, { id: "quay", name: "The quay" });
    renameSync(at("lessons/series"), at("lessons/kept"));
    symlinkSync(at("lessons/kept"), at("lessons/series"));
    const kept = `kept/physics/${FILE}`;
    put("lessons/notes/a/x.md", "x");
    put(`lessons/kept/physics/${OWL}`, "x");
    for (const [method, url, body] of [
      ["PUT", "/files", { path: kept, content: "x" }], ["PUT", "/files", { path: "kept/physics/locations/new/location.yaml/x.md", content: "x" }], ["PUT", "/files", { path: "kept/other/cast.yaml/x.md", content: "x" }],
      ["POST", "/move", { from: "kept/physics/locations/quay", to: "notes/quay" }], ["POST", "/move", { from: kept, to: "notes/quay.yaml" }], ["POST", "/move", { from: "notes/a", to: "kept/physics/locations/new/location.yaml" }],
      ["PUT", "/files", { path: `kept/physics/${OWL}`, content: "x" }], ["PUT", "/files", { path: "kept/physics/characters/new/character.yaml/x.md", content: "x" }], ["PUT", "/files", { path: `kept/other/${OWL}/x.md`, content: "x" }],
      ["POST", "/move", { from: "kept/physics/characters/owl", to: "notes/owl" }], ["POST", "/move", { from: `kept/physics/${OWL}`, to: "notes/owl.yaml" }], ["POST", "/move", { from: "notes/a", to: "kept/physics/characters/new/character.yaml" }],
    ] as const) {
      const { status, body: answer } = await ask("agent", method, CHANNEL + url, body);
      expect([status, answer.error], JSON.stringify(body)).toEqual([403, "operator"]);
    }
    expect((await own()).name).toBe("The quay");
  });

  it("and that of a level's settings, is not made a folder with the agent's credential", async () => {
    for (const [url, path] of [[CHANNEL, "settings.yaml"], [SERIES, "settings.yaml"], [`${SERIES}/episodes/tides`, "settings.yaml"], [CHANNEL, "series/physics/settings.yaml"]] as const) {
      const { status, body } = await ask("agent", "PUT", `${url}/files`, { path: `${path}/x.md`, content: "x" });
      expect([status, body.error], `${url} ${path}`).toEqual([403, "operator"]);
    }
    expect((await ask("agent", "PUT", `${CHANNEL}/files`, { path: "notes/settings.yaml/x.md", content: "x" })).status).toBe(200);
  });

  it("in a series that the agent renames goes with it", async () => {
    await createPlace(root, OF_SERIES, { id: "quay", name: "The quay" });
    put("lessons/series/physics/cast.yaml", "x");
    const { status, body } = await ask("agent", "POST", `${CHANNEL}/move`, { from: "series/physics", to: "series/optics" });
    expect(status, JSON.stringify(body)).toBe(200);
    expect((await own(`${CHANNEL}/series/optics`)).name).toBe("The quay");
  });
});

describe("the places a series sees", () => {
  it("are its own and its channel's, its own of the same id whole in place of the channel's", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay", text: "Of stone.", tags: ["outside"] });
    await createPlace(root, OF, { id: "cellar", name: "The cellar" });
    expect(seen(await read())).toEqual([["cellar", "channel", "usable", null, null], ["quay", "channel", "usable", null, null]]);
    // The channel's is not the series' to change.
    const theirs = text(`lessons/${FILE}`);
    expect(await refused("PATCH", `${SERIES}/places/quay`, { name: "x", expectedRevision: (await own()).revision })).toMatchObject({ status: 404, error: "no-place", message: expect.stringMatching(/it sees lessons's/) });
    const made = await write("POST", SERIES, { id: "quay", name: "The old quay" });
    expect(made).toMatchObject({ text: null, tags: [], hides: { at: { level: "channel", channel: "lessons" }, path: "locations/quay" } });
    expect(seen(await read())).toEqual([["quay", "series", "usable", "channel", null], ["cellar", "channel", "usable", null, null]]);
    expect(seen(await read(CHANNEL))).toEqual([["cellar", "channel", "usable", null, null], ["quay", "channel", "usable", null, null]]);
    expect(text(`lessons/${FILE}`)).toBe(theirs);
  });

  it("with one of its own broken, say so and which is used instead; past a link that is not known", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    put(`lessons/series/physics/${FILE}`, "name: [");
    put("lessons/series/physics/locations/pier/location.yaml", "name: [");
    expect(seen(await read())).toEqual([["pier", "series", "broken", null, null], ["quay", "series", "broken", null, "channel"], ["quay", "channel", "usable", null, null]]);
    rmSync(at("lessons/series/physics/locations"), { recursive: true });
    mkdirSync(at("lessons/series/physics/locations"));
    symlinkSync(at("lessons/locations/quay"), at("lessons/series/physics/locations/quay"));
    // One whose place is not known is used in none that is known, and is not said to be missing.
    put("lessons/series/physics/episodes/tides/episode.json", JSON.stringify({ places: ["quay"] }));
    expect([(await read()).missing, (await read()).places.map(({ usedIn }) => usedIn)]).toEqual([[], [[], []]]);
    expect(seen(await read())).toEqual([["quay", "series", "not-read", null, null], ["quay", "channel", "usable", null, null]]);
  });

  it("are the same that the agent's tools see", async () => {
    for (const [level, id] of [[OF, "a"], [OF, "b"], [OF, "c"], [OF_SERIES, "b"], [OF_SERIES, "d"]] as const) await createPlace(root, level, { id, name: id });
    put("lessons/series/physics/locations/c/location.yaml", "x");
    symlinkSync(box, at("lessons/series/physics/locations/a"));
    for (const [url, level] of [[CHANNEL, OF], [SERIES, OF_SERIES]] as const) {
      const label = (owner: readonly string[] | null) => owner && (owner.length === 2 ? "series" : "channel");
      expect((await listPlaces(root, level)).places.map(({ id, owner, read: one, hides, instead }) => [id, label(owner), one.state, label(hides), label(instead)])).toEqual(seen(await read(url)));
    }
    expect(ownerLabel(["lessons", "physics"])).toBe("lessons/physics");
  });
});

describe("the 3D sets of a place", () => {
  /** A set as the agent's tools keep one, in the place at `dir`. */
  const set = (dir: string, name: string, doc: object = {}) => {
    put(`${dir}/locations/quay/sets/${name}/set.json`, JSON.stringify({ version: 1, location: "quay", set: name, provider: "worldlabs-atlas", createdAt: "2026-12-31T10:00:00.000Z", size: "1280x720", pictures: [{ file: "locations/quay/a.png" }], views: {}, splats: {}, meshes: { draft: { file: "draft.glb", from: "draft", at: "2026-12-31T10:01:00.000Z" } }, askedBy: { channel: "lessons", series: "physics", episode: "tides" }, ...doc }));
    put(`${dir}/locations/quay/sets/${name}/draft.glb`, "a mesh");
  };
  const note = (dir: string, name: string, doc: object = {}) => put(`${dir}/.place-jobs/quay/${name}.json`, JSON.stringify({ version: 1, step: "splat-draft", by: { channel: "lessons", series: "physics", episode: "waves" }, startedAt: "2026-12-31T10:05:00.000Z", operationId: "op_1", ...doc }));

  it("are said with it: what each holds, who began it, and the job it has, whose own place each is", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    await createPlace(root, OF_SERIES, { id: "quay", name: "Its own" });
    put("lessons/locations/quay/a.png", "a picture");
    set("lessons", "a");
    set("lessons", "b", { askedBy: undefined });
    note("lessons", "a");
    const [place] = (await read(CHANNEL)).places;
    const by = { series: "physics", episode: "tides" };
    expect(place!.sets.map(({ set: { name, path, state, pictures, meshes, pending }, askedBy, job }) => [name, path, state, pictures[0]?.there ?? null, meshes[0]!.file.bytes, pending, askedBy, job])).toEqual([
      ["a", "locations/quay/sets/a", "there", true, 6, ["splat-draft"], by, { step: "splat-draft", askedBy: { series: "physics", episode: "waves" }, startedAt: "2026-12-31T10:05:00.000Z", heard: true }],
      ["b", "locations/quay/sets/b", "there", true, 6, [], null, null],
    ]);
    expect(place!.problems).toEqual([]);
    // The series sees its own place whole, which has none yet.
    expect((await own(SERIES)).sets).toEqual([]);
    set("lessons/series/physics", "c");
    note("lessons/series/physics", "c", { operationId: null });
    expect((await own(SERIES)).sets.map(({ set: one, job }) => [one.name, job?.heard])).toEqual([["c", false]]);
    // As the answer to a change says it too.
    expect((await write("PATCH", CHANNEL, { text: "Old.", expectedRevision: place!.revision! })).sets).toHaveLength(2);
  });

  it("are said from when the first job is noted, before there is a folder; and a job that is over is none", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    note("lessons", "a", { step: "pose", operationId: null, over: null });
    put("lessons/.place-jobs/quay/a.request.json", "{}");
    put("lessons/.place-jobs/quay/a.record.json", JSON.stringify({ version: 1 }));
    expect((await own(CHANNEL)).sets.map(({ set: one, askedBy, job }) => [one.name, one.path, one.state, one.pending, askedBy, job])).toEqual([
      ["a", "locations/quay/sets/a", "not-read", ["pose"], null, { step: "pose", askedBy: { series: "physics", episode: "waves" }, startedAt: "2026-12-31T10:05:00.000Z", heard: false }],
    ]);
    note("lessons", "a", { over: { spent: true } });
    expect((await own(CHANNEL)).sets).toEqual([]);
    set("lessons", "a");
    expect((await own(CHANNEL)).sets.map(({ set: one, job }) => [one.state, one.pending, job])).toEqual([["there", [], null]]);
  });

  it("say what cannot be read of one, follow no link, and name no episode of another channel", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    set("lessons", "a", { askedBy: { channel: "elsewhere", series: "x", episode: "y" } });
    put("lessons/.place-jobs/quay/a.json", "{");
    put("away/set.json", JSON.stringify({ provider: "secret" }));
    symlinkSync(at("away"), at("lessons/locations/quay/sets/b"));
    put("lessons/locations/quay/sets/c/set.json", "[]");
    const { sets } = await own(CHANNEL);
    expect(sets.map(({ set: { name, state, provider, problems }, askedBy, job }) => [name, state, provider, askedBy, job, problems.map(({ code, path }) => [code, path])])).toEqual([
      ["a", "there", "worldlabs-atlas", null, null, [["unreadable", ".place-jobs/quay/a.json"], ["missing", "locations/quay/a.png"]]],
      ["b", "not-read", null, null, null, [["link", "locations/quay/sets/b"]]],
      ["c", "there", null, null, null, [["invalid", "locations/quay/sets/c/set.json"]]],
    ]);
  });

  it("have the notes of their jobs written by no route of files, and move with their level", async () => {
    await createPlace(root, OF_SERIES, { id: "quay", name: "Its own" });
    note("lessons/series/physics", "a");
    for (const who of ["agent", "person"] as const) {
      for (const [method, url, body] of [["PUT", `${SERIES}/files`, { path: ".place-jobs/quay/a.json", content: "{}" }], ["PUT", `${SERIES}/files`, { path: ".place-jobs/quay/new.json", content: "{}" }], ["DELETE", `${SERIES}/files?path=.place-jobs/quay/a.json`, undefined]] as const) {
        const answer = await ask(who, method, url, body);
        expect([answer.status, answer.body.error, answer.body.details.record], `${who} ${method} ${url}`).toEqual([403, "ENGINE_RECORD", "place-jobs"]);
      }
    }
  });
});

describe("where a place is used", () => {
  const uses = async (level: string) => Object.fromEntries((await read(level)).places.map(({ id, at: owner, usedIn }) => [`${owner.level} ${id}`, usedIn.map(({ series, episode }) => `${series}/${episode}`)]));
  const say = async (series: string, episode: string, places: string[] | null) => {
    const { status, body } = await ask("person", "PUT", `${CHANNEL}/series/${series}/episodes/${episode}/manifest`, { set: { places } });
    expect(status, JSON.stringify(body)).toBe(200);
    return body;
  };

  it("is what the episodes say, each by what its own series sees under the id", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    await createPlace(root, OF, { id: "cellar", name: "The cellar" });
    expect((await say("physics", "tides", ["quay", "cellar"])).manifest).toEqual({ title: "tides", places: ["quay", "cellar"] });
    await say("history", "ports", ["quay", "nowhere"]);
    expect(await uses(CHANNEL)).toEqual({ "channel cellar": ["physics/tides"], "channel quay": ["history/ports", "physics/tides"] });
    // What nothing has is said, with who names it, and is no error.
    expect((await read(CHANNEL)).missing).toEqual([{ id: "nowhere", namedIn: [{ series: "history", episode: "ports" }] }]);
    expect((await read(SERIES)).missing).toEqual([]);
    // With a place of its own, the series' episodes use that one, and the other series' the channel's still.
    await createPlace(root, OF_SERIES, { id: "quay", name: "The old quay" });
    expect(await uses(CHANNEL)).toEqual({ "channel cellar": ["physics/tides"], "channel quay": ["history/ports"] });
    expect(await uses(SERIES)).toEqual({ "series quay": ["physics/tides"], "channel cellar": ["physics/tides"] });
    put(`lessons/series/physics/${FILE}`, "name: [");
    expect(await uses(SERIES)).toEqual({ "series quay": [], "channel quay": ["physics/tides"], "channel cellar": ["physics/tides"] });
    // An episode renamed takes what it says with it.
    renameSync(at("lessons/series/physics/episodes/tides"), at("lessons/series/physics/episodes/moon"));
    expect((await uses(SERIES))["channel cellar"]).toEqual(["physics/moon"]);
    await say("physics", "moon", null);
    expect(JSON.parse(text("lessons/series/physics/episodes/moon/episode.json"))).toEqual({ title: "tides" });
    expect((await uses(SERIES))["channel cellar"]).toEqual([]);
  });

  it("is said of a place no one has, or that is broken with none above it; and the channel's is seen again when the series' own is taken away", async () => {
    await say("physics", "tides", ["quay", "pier"]);
    const namedIn = [{ series: "physics", episode: "tides" }];
    expect((await read()).missing).toEqual([{ id: "quay", namedIn }, { id: "pier", namedIn }]);
    put("lessons/series/physics/locations/pier/location.yaml", "name: [");
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    await createPlace(root, OF_SERIES, { id: "quay", name: "The old quay" });
    expect([(await read()).missing, (await own()).name]).toEqual([[{ id: "pier", namedIn }], "The old quay"]);
    expect((await ask("person", "DELETE", `${SERIES}/files?path=${FILE}`)).status).toBe(200);
    expect(await own()).toMatchObject({ name: "The quay", at: { level: "channel" }, usedIn: namedIn });
    // The series' own is among the versions kept.
    const { body } = await ask("person", "GET", `${SERIES}/revisions?path=${FILE}`);
    expect((await ask("person", "POST", `${SERIES}/revisions/restore`, { path: FILE, id: body.revisions[0].id })).status).toBe(200);
    expect(await own()).toMatchObject({ name: "The old quay", at: { level: "series" }, usedIn: namedIn });
  });

  it("is refused for what is no list of ids, and one in the file is said and names nothing", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    for (const places of [["Quay"], ["quay", "quay"], ["lessons/quay"], "quay"]) expect((await ask("person", "PUT", `${SERIES}/episodes/tides/manifest`, { set: { places } })).status).toBe(400);
    put("lessons/series/physics/episodes/tides/episode.json", JSON.stringify({ places: "quay" }));
    put("lessons/series/physics/episodes/waves/episode.json", "{");
    const answer = await read();
    expect(answer.places[0]!.usedIn).toEqual([]);
    expect(answer.problems.map(({ code, at: where, path }) => [code, where.episode, path])).toEqual([["invalid", "tides", "episode.json"], ["unreadable", "waves", "episode.json"]]);
  });

  it("finds the series and the episodes that their owner keeps elsewhere through a link", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    await say("physics", "tides", ["quay"]);
    for (const place of ["lessons/series/physics/episodes/tides", "lessons/series/physics/episodes", "lessons/series/physics", "lessons/series"]) {
      renameSync(at(place), join(box, "elsewhere"));
      symlinkSync(join(box, "elsewhere"), at(place));
      expect((await uses(CHANNEL))["channel quay"], place).toEqual(["physics/tides"]);
      rmSync(at(place));
      renameSync(join(box, "elsewhere"), at(place));
    }
    symlinkSync(join(box, "nothing"), at("lessons/series/gone"));
    expect((await uses(CHANNEL))["channel quay"]).toEqual(["physics/tides"]);
  });
});

describe("what is no level of such places", () => {
  it("a film, whose own places stay as they are, also one named as a channel's", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    put("tide/locations/quay.md", "# Quay\n");
    put("tide/locations/pier/location.yaml", "name: a file of the film's\n");
    const before = (await ask("person", "GET", "/api/films/tide/places")).body;
    expect(before.places.map(({ name, description }: { name: string; description: { path: string } | null }) => [name, description?.path ?? null])).toEqual([["pier", null], ["quay", "locations/quay.md"]]);
    for (const level of [FILM, `${FILM}/series/shore`]) {
      for (const [method, url, body] of [["GET", "/places", undefined], ["POST", "/places", { id: "quay", name: "x" }], ["PATCH", "/places/quay", { name: "x", expectedRevision: "0123456789abcdef" }]] as const) expect(await refused(method, level + url, body), level + url).toMatchObject({ status: 404, error: "a-film" });
    }
    // A film's folder is the agent's by the file routes, as it was.
    expect((await ask("agent", "PUT", `${FILM}/files`, { path: "tide/locations/pier/location.yaml".slice(5), content: "x" })).status).toBe(200);
    expect((await ask("person", "GET", "/api/films/tide/places")).body).toEqual(before);
  });

  it("one that is not there, or a name that is none", async () => {
    for (const [url, status, error] of [["/api/channels/nobody", 404, "CHANNEL_NOT_FOUND"], [`${CHANNEL}/series/none`, 404, "SERIES_NOT_FOUND"], [`${CHANNEL}/series/_`, 400, "BAD_REQUEST"]] as const) expect(await refused("GET", `${url}/places`), url).toMatchObject({ status, error });
  });

  it("an older library: folders of the same name with no record are no places, and nothing is written there", async () => {
    put("lessons/locations/quay/notes.md", "a quay");
    put("lessons/locations/pier.md", "a pier");
    expect((await refused("GET", "/api/channels/nobody/places")).status).toBe(404);
    const { places, problems, limits } = await read();
    expect([places, problems, limits]).toEqual([[], [], []]);
    expect(readdirSync(at("lessons/locations")).sort()).toEqual(["pier.md", "quay"]);
  });
});

describe("the reading of places", () => {
  const small = async (ceilings: Partial<Ceilings>, url = SERIES): Promise<LevelPlaces> => {
    const app = Fastify();
    registerPlaceRoutes(app, { root, ceilings: { ...READ_CEILINGS, ...ceilings } });
    const answer = await app.inject(`${url}/places`);
    await app.close();
    expect(answer.statusCode, answer.body).toBe(200);
    held("LevelPlaces", answer.json());
    return answer.json();
  };

  it("has a ceiling for the places, the records and the answer, and says one it reached", async () => {
    for (const id of ["a", "b", "c"]) await createPlace(root, OF, { id, name: id, text: "x".repeat(2000) });
    await createPlace(root, OF_SERIES, { id: "b", name: "b" });
    const few = await small({ places: 2 });
    expect(seen(few)).toEqual([["b", "series", "usable", "channel", null], ["a", "channel", "usable", null, null]]);
    expect(few.limits.map(({ what, most }) => [what, most])).toEqual([["places", 2]]);
    const short = await small({ answer: 3000 });
    expect([short.places.length, short.limits.map(({ what }) => what)]).toEqual([2, ["answer"]]);
    const read = await small({ bytes: 2500 }, CHANNEL);
    expect(read.places.map(({ state }) => state).sort()).toEqual(["not-read", "not-read", "usable"]);
    expect(read.limits.map(({ what }) => what)).toEqual(["bytes"]);
  });

  it("keeps what names a place, and what names none, under the ceiling of the answer, and says it: of a change too", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    for (let i = 0; i < 40; i += 1) put(`lessons/series/physics/episodes/e${i}/episode.json`, JSON.stringify({ places: ["quay", "nowhere"] }));
    const whole = await small({}, CHANNEL);
    expect([whole.places[0]!.usedIn.length, whole.missing[0]!.namedIn.length, whole.limits]).toEqual([40, 40, []]);
    const some = await small({ answer: 1500 }, CHANNEL);
    expect(some.places[0]!.usedIn.length).toBeLessThan(40);
    expect(some.missing[0]!.namedIn.length).toBeLessThan(40);
    expect(some.limits.map(({ what }) => what)).toEqual(["answer"]);
    const changed = await changePlace(root, OF, "quay", { text: "Of stone." }, some.places[0]!.revision!, {}, { ceilings: { ...READ_CEILINGS, answer: 300 } });
    held("PlaceChanged", changed);
    expect([changed.place.usedIn.length < 40, changed.limits.map(({ what }) => what)]).toEqual([true, ["answer"]]);
  });

  it("waits on no pipe, reads no record past its length, and writes nothing", async () => {
    mkdirSync(at("lessons/locations/pipe"), { recursive: true });
    execFileSync("mkfifo", [at("lessons/locations/pipe/location.yaml")]);
    put("lessons/locations/long/location.yaml", `# ${"x".repeat(256 * 1024)}`);
    put("lessons/locations/Quay/location.yaml", "x");
    const before = readdirSync(root, { recursive: true });
    const answer = await read();
    expect(answer.places.map(({ id, state, problems }) => [id, state, problems[0]!.code])).toEqual([["long", "not-read", "too-large"], ["pipe", "not-read", "not-regular"]]);
    expect(answer.problems.map(({ code, path }) => [code, path])).toEqual([["name", "locations/Quay"]]);
    expect(readdirSync(root, { recursive: true })).toEqual(before);
  });

  it("ends with who asked", async () => {
    await createPlace(root, OF, { id: "quay", name: "The quay" });
    await expect(levelPlaces(root, OF, { signal: AbortSignal.abort(new Error("gone")) })).rejects.toThrow("gone");
  });
});
