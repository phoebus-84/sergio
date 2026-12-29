// GET {level}/characters, {level}/cast and /api/films/:film/places (ADR-0120):
// what a level sees, in the contracts' shape, read without following a link,
// waiting on a pipe or going past a ceiling.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RecordNotRead, castRole, castSeen, createCharacter, releaseForm, resolveCast, updateCharacter, type Owner, type Production, type RecordAsked, type RecordOptions, type RecordRead } from "@studio/cast";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { validateCharacterAnswer, type CharacterAnswer } from "@studio/contracts/src/character-answers.mjs";
import type { CastMember, CastRead, CharacterList, CharacterRelease, PlaceList, SeenCharacter } from "@studio/contracts/bindings/ts/character-answers.ts";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";
import { registerChannelFileRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { registerCharacterRoutes } from "../src/routes/characters.js";
import { castRead, charactersSeen } from "../src/workspace/characters.js";
import { HeldLevel, HeldReading, READ_CEILINGS, YAML_LIMIT, namesOf, type Ceilings } from "../src/workspace/held-reading.js";
import { placesOf } from "../src/workspace/places.js";

/** What a test puts in the place of the reader of YAML; null of it is the reader's own answer. */
const reading = vi.hoisted(() => ({ instead: null as null | ((asked: RecordAsked, options: RecordOptions) => Promise<RecordRead | null>) }));
vi.mock("@studio/cast", async (original) => {
  const real = await original<typeof import("@studio/cast")>();
  return { ...real, readRecord: async (asked: RecordAsked, options: RecordOptions) => (await reading.instead?.(asked, options)) ?? real.readRecord(asked, options) };
});

const CHANNEL: Owner = ["lessons"];
const SERIES: Owner = ["lessons", "physics"];
const PRODUCTION: Production = { channel: "lessons", series: "physics" };
const FILM: Production = { film: "tide" };
const AT = { channel: "/api/channels/lessons", series: "/api/channels/lessons/series/physics", film: "/api/channels/tide", scene: "/api/channels/tide/series/010-shore" };
const FOX = "lessons/characters/fox";
const RIG = `${FOX}/forms/rig/v1`;
const SET = "tide/locations/harbour/sets/dusk";

let box: string;
let root: string;
let app: FastifyInstance;
let hashed: string[];

const put = (path: string, content: unknown) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
};
const start = async (ceilings?: Partial<Ceilings>) => {
  await app?.close();
  app = Fastify();
  hashed = [];
  registerChannelFileRoutes(app, root);
  registerSeriesFileRoutes(app, root);
  registerCharacterRoutes(app, {
    root, ...(ceilings ? { ceilings: { ...READ_CEILINGS, ...ceilings } } : {}),
    hashOf: async (file) => { hashed.push(file); return createHash("sha256").update(readFileSync(file)).digest("hex"); },
  });
  await app.ready();
};
/** Put a link where something was, to the same thing kept outside the library: followed, it would be read. */
const linkOut = (path: string) => {
  const outside = join(box, "outside", path);
  mkdirSync(dirname(outside), { recursive: true });
  renameSync(join(root, path), outside);
  symlinkSync(outside, join(root, path));
};
const pipe = (path: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  rmSync(join(root, path), { recursive: true, force: true });
  execFileSync("mkfifo", [join(root, path)]);
};

const ask = async <T>(url: string, definition: CharacterAnswer): Promise<T> => {
  const answer = await app.inject(url);
  expect(answer.statusCode, answer.body.slice(0, 600)).toBe(200);
  expect(validateCharacterAnswer(definition, answer.json())).toEqual([]);
  expect(answer.body).not.toContain(box);
  return answer.json() as T;
};
const characters = (url: string) => ask<CharacterList>(`${url}/characters`, "CharacterList");
const cast = (url: string) => ask<CastRead>(`${url}/cast`, "CastRead");
const places = () => ask<PlaceList>("/api/films/tide/places", "PlaceList");
const one = (list: CharacterList, id = "fox"): SeenCharacter => list.characters.find((character) => character.id === id)!;
const releaseOf = async (id = "v1"): Promise<CharacterRelease> => one(await characters(AT.channel)).forms.find((form) => form.id === "rig")!.releases.find((release) => release.id === id)!;
const codes = (problems: { code: string; path: string }[]) => problems.map(({ code, path }) => [code, path]);

const FORM = {
  version: 1, tool: "pva_release_model", medium: "rig-3d", entry: "rig.glb",
  from: { channel: "lessons", series: "physics", episode: "tides", path: "assets/models/fox.glb", sha256: "a".repeat(64) },
  faces: "+z", floor: 0, size: [0.5, 1.2, 0.4], stand: { degrees: 0 }, skeleton: { joints: 24, kind: "biped", influences: 4 },
  clips: [{ name: "walk", file: "clips/walk.glb", seconds: 1.5, travel: 0.8, made: "came with the rig", sheet: "sheets/clip.walk.png", from: { path: "x", sha256: "b" } }],
  leftOut: [{ name: "run", why: "not played on the rig's sheet" }],
  sheet: { poses: "sheets/poses.png", report: "sheets/sheet.json", pulled: [] },
  face: { dir: "face", sheet: "sheets/face.json", picture: "sheets/face.png", found: "painted" },
  files: [{ file: "rig.glb", from: "x", sha256: "c" }, { file: "reference/preview.png", from: "y", sha256: "d" }], madeAt: "2026-01-10T10:00:00.000Z",
};
const RELEASED = ["rig.glb", "clips/walk.glb", "sheets/clip.walk.png", "sheets/poses.png", "sheets/sheet.json", "sheets/face.json", "sheets/face.png", "face/face.json", "face/base.png", "reference/preview.png"];

/** The fox of the channel, with a rig released once, as pva_release_model leaves one. */
const releaseRig = (id: string, form: unknown = FORM) => {
  for (const file of RELEASED) put(`${FOX}/forms/rig/${id}/${file}`, `${file} of ${id}`);
  put(`${FOX}/forms/rig/${id}/form.json`, form);
  releaseForm(root, CHANNEL, "fox", { form: "rig", release: id, entry: "rig.glb", licence: { id: "CC0-1.0" }, madeWith: [{ tool: "pva_rig_model" }] });
};
const SAID = {
  version: 1, film: "tide", location: "harbour", set: "dusk", provider: "worldlabs-atlas", createdAt: "2026-01-10T10:00:00.000Z", size: "1280x720",
  pictures: [{ file: "references/quay.png", sha256: "a", bytes: 1 }], prompt: "a quay at dusk",
  posed: { operationId: "o1", at: "2026-01-10T10:05:00.000Z", costUsd: 0.1, costBasis: "estimate", frames: 1, kept: ["posed/depth-000001.exr"] },
  views: { around: { at: "2026-01-10T11:00:00.000Z", dir: "views/around", frames: 2, width: 1280, height: 720, path: "an orbit", depth: true, plate: "plate.mp4" } },
  splats: { draft: { at: "2026-01-10T12:00:00.000Z", file: "draft.spz", sha256: "a", bytes: 1, frames: 3, splats: 40000, withViews: [] } },
  meshes: { draft: { at: "2026-01-10T13:00:00.000Z", file: "draft.glb", sha256: "a", bytes: 1, from: "draft", texture: "baked", targetFaces: 20000 } },
};

beforeEach(async () => {
  box = mkdtempSync(join(tmpdir(), "gw-characters-"));
  root = join(box, "library");
  put("tide/film.yaml", "title: Tide\n");
  mkdirSync(join(root, "tide/scenes/010-shore/shots"), { recursive: true });
  mkdirSync(join(root, "lessons/series/physics/episodes"), { recursive: true });
  createCharacter(root, CHANNEL, { id: "fox", name: "Fox", summary: "A fox", voice: { profile: "low" }, tags: ["animal"] });
  updateCharacter(root, CHANNEL, "fox", { form: { id: "rig", medium: "rig-3d", can: { actions: ["walk"], gaze: true } } });
  releaseRig("v1");
  put(`${SET}/set.json`, SAID);
  put(`${SET}/licence.json`, { version: 1, plan: "paid", commercialUse: true });
  put(`${SET}/jobs/splat-refined.json`, {});
  for (const file of ["posed/depth-000001.exr", "views/around/000001.jpg", "views/around/000002.jpg", "views/around/views.json", "views/around/plate.mp4", "draft.spz", "draft.glb"]) put(`${SET}/${file}`, "x");
  put("tide/references/quay.png", "x");
  put("tide/locations/harbour.md", "# Harbour\n");
  await start();
});
afterEach(async () => {
  reading.instead = null;
  await app.close();
  rmSync(box, { recursive: true, force: true });
});

describe("the characters a level sees", () => {
  it("each with its forms, its releases and what each holds; every path is served by the file route of its level", async () => {
    const list = await characters(AT.channel);
    expect([list.at, list.problems, list.limits]).toEqual([{ level: "channel", channel: "lessons" }, [], []]);
    const fox = one(list);
    expect(fox).toMatchObject({ id: "fox", at: list.at, path: "characters/fox", state: "usable", name: "Fox", summary: "A fox", status: "draft", voice: "low", tags: ["animal"], hides: null, problems: [] });
    expect(fox.documents.map(({ as, file }) => [as, file.path])).toEqual([["identity", "characters/fox/character.md"], ["backstory", "characters/fox/backstory.md"], ["performance", "characters/fox/performance.md"]]);
    expect(fox.forms).toHaveLength(1);
    expect(fox.forms[0]).toMatchObject({ id: "rig", medium: "rig-3d", can: { actions: ["walk"], gaze: true }, isDefault: true, current: "v1" });
    const at = "characters/fox/forms/rig/v1";
    const release = fox.forms[0]!.releases[0]!;
    expect(release).toMatchObject({
      id: "v1", path: at, current: true, state: "there", licence: { id: "CC0-1.0" }, madeWith: [{ tool: "pva_rig_model" }], problems: [], tree: { files: 11 },
      entry: { path: `${at}/rig.glb`, there: true, bytes: 13, contentType: "model/gltf-binary" }, preview: { path: `${at}/reference/preview.png` },
      clips: [{ name: "walk", file: { path: `${at}/clips/walk.glb` }, seconds: 1.5, travel: 0.8, made: "came with the rig", sheet: { path: `${at}/sheets/clip.walk.png` } }],
      face: { path: `${at}/face`, layer: { path: `${at}/face/face.json` }, sheet: { path: `${at}/sheets/face.json` }, picture: { path: `${at}/sheets/face.png` }, found: "painted" },
      record: { path: `${at}/form.json`, medium: "rig-3d", faces: "+z", size: [0.5, 1.2, 0.4], skeleton: { joints: 24, kind: "biped" }, leftOut: [{ name: "run", why: "not played on the rig's sheet" }], from: { channel: "lessons", series: "physics", episode: "tides", path: "assets/models/fox.glb" }, madeAt: FORM.madeAt },
    });
    expect(release.sheets.map(({ path }) => path)).toEqual([`${at}/sheets/poses.png`, `${at}/sheets/sheet.json`]);
    const files = [...fox.documents.map(({ file }) => file), release.entry!, release.preview!, release.clips[0]!.file, release.face!.layer, ...release.sheets];
    for (const { path } of files) expect((await app.inject(`${AT.channel}/file/${path}`)).statusCode, path).toBe(200);
  });

  it("a series' own first, and its whole character in place of the channel's of the same id, which is said and not merged", async () => {
    createCharacter(root, CHANNEL, { id: "owl", name: "Owl" });
    createCharacter(root, SERIES, { id: "fox", name: "Another fox" });
    createCharacter(root, SERIES, { id: "wren", name: "Wren" });
    const list = await characters(AT.series);
    expect(list.characters.map(({ id, name, at }) => [id, name, at.level])).toEqual([["fox", "Another fox", "series"], ["wren", "Wren", "series"], ["owl", "Owl", "channel"]]);
    expect(one(list, "wren").hides).toBeNull();
    expect(one(list)).toMatchObject({ at: { level: "series", channel: "lessons", series: "physics" }, forms: [], hides: { at: { level: "channel", channel: "lessons" }, path: "characters/fox" } });
    expect(one(list, "owl").hides).toBeNull();
    expect((await characters(AT.channel)).characters.map(({ name }) => name)).toEqual(["Fox", "Owl"]);
  });

  it("one that is broken hides nothing: a casting passes it over, and so does the list", async () => {
    put("lessons/series/physics/characters/fox/character.yaml", "id: [\n");
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    const list = await characters(AT.series);
    expect(list.characters.map(({ at, state, hides }) => [at.level, state, hides])).toEqual([["series", "broken", null], ["channel", "usable", null]]);
    expect(list.characters[0]!.problems).toMatchObject([{ code: "invalid", path: "characters/fox/character.yaml" }]);
    expect((await cast(AT.series)).roles[0]).toMatchObject({ state: "ready", found: { at: { level: "channel" } } });
  });

  it("a film its own; a scene its own and then the film's, as a casting there does; a film's `_` is the film", async () => {
    createCharacter(root, ["tide"], { id: "gull", name: "Gull" });
    createCharacter(root, ["tide", "010-shore"], { id: "crab", name: "Crab" });
    expect((await characters(AT.film)).characters.map(({ id, at }) => [id, at])).toEqual([["gull", { level: "film", channel: "tide" }]]);
    expect((await characters(`${AT.film}/series/_`)).characters.map(({ id }) => id)).toEqual(["gull"]);
    expect((await characters(AT.scene)).characters.map(({ id, at }) => [id, at.level])).toEqual([["crab", "scene"], ["gull", "film"]]);
  });

  it("a level with none answers an empty list, and one that is not there 404", async () => {
    expect((await characters(AT.film)).characters).toEqual([]);
    for (const [url, error] of [["/api/channels/nobody/characters", "CHANNEL_NOT_FOUND"], ["/api/channels/lessons/series/none/cast", "SERIES_NOT_FOUND"], ["/api/films/nobody/places", "CHANNEL_NOT_FOUND"], ["/api/films/lessons/places", "not-a-film"], [`${AT.channel}/cast`, "no-cast"]] as const) {
      const answer = await app.inject(url);
      expect([answer.statusCode, answer.json().error], url).toEqual([404, error]);
    }
  });

  it("which release is current, and one that is on record and gone", async () => {
    releaseRig("v2");
    updateCharacter(root, CHANNEL, "fox", { form: { id: "rig", current: "v1" } });
    rmSync(join(root, `${FOX}/forms/rig/v2`), { recursive: true });
    expect([(await releaseOf("v1")).current, (await releaseOf("v2")).current, (await releaseOf("v2")).state]).toEqual([true, false, "missing"]);
    expect(codes((await releaseOf("v2")).problems)).toEqual([["missing", "characters/fox/forms/rig/v2"]]);
  });

  it("a release with no form.json: its entry as the record has it, and a picture of its folder to show it by", async () => {
    updateCharacter(root, CHANNEL, "fox", { form: { id: "look", medium: "images" } });
    for (const file of ["b.png", "a.txt", "c.jpg"]) put(`${FOX}/forms/look/v1/${file}`, "x");
    releaseForm(root, CHANNEL, "fox", { form: "look", release: "v1" });
    releaseForm(root, CHANNEL, "fox", { form: "look", release: "v2", path: "forms/look/v1", entry: "c.jpg" });
    const { forms } = one(await characters(AT.channel));
    expect(forms.map(({ isDefault }) => isDefault)).toEqual([false, false]);
    expect(forms[1]!.releases.map(({ entry, preview, record, problems }) => [entry?.path, preview?.path, record, problems])).toEqual([
      [undefined, "characters/fox/forms/look/v1/b.png", null, []], ["characters/fox/forms/look/v1/c.jpg", "characters/fox/forms/look/v1/c.jpg", null, []],
    ]);
  });

  it("a picture lying beside an entry that is none is not what the release looks like: a texture is not", async () => {
    updateCharacter(root, CHANNEL, "fox", { form: { id: "clay", medium: "model-3d" } });
    for (const file of ["body.obj", "body.png"]) put(`${FOX}/forms/clay/v1/${file}`, "x");
    releaseForm(root, CHANNEL, "fox", { form: "clay", release: "v1", entry: "body.obj" });
    expect(one(await characters(AT.channel)).forms[1]!.releases[0]).toMatchObject({ entry: { contentType: "model/obj" }, preview: null, problems: [] });
  });

  it.each([["of another version", { version: 2 }], ["with no entry", { entry: 3 }], ["with no list of clips", { clips: {} }]])("a form.json %s is not taken for one, and the character's record says the entry", async (_name, change) => {
    put(`${RIG}/form.json`, { ...FORM, ...change });
    expect(await releaseOf()).toMatchObject({ state: "there", record: null, clips: [], entry: { path: "characters/fox/forms/rig/v1/rig.glb" }, problems: [{ code: "invalid", path: "characters/fox/forms/rig/v1/form.json" }] });
  });

  it("a file the record names and that is gone is said, and the rest is there", async () => {
    rmSync(join(root, `${RIG}/clips/walk.glb`));
    const release = await releaseOf();
    expect(release.clips[0]!.file).toMatchObject({ there: false, bytes: null });
    expect(codes(release.problems)).toEqual([["missing", "characters/fox/forms/rig/v1/clips/walk.glb"]]);
    expect(release.entry!.there).toBe(true);
  });

  it("reads and makes nothing on disk", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    /** Every name, and every file's bytes and times. */
    const all = () => (readdirSync(root, { recursive: true }) as string[]).sort().map((path) => {
      const at = lstatSync(join(root, path));
      return [path, at.mode, at.mtimeMs, at.isFile() ? readFileSync(join(root, path), "base64") : null];
    });
    const before = all();
    await characters(AT.series);
    await cast(AT.series);
    await places();
    expect(all()).toEqual(before);
  });
});

describe("a cast", () => {
  const roles = async (url = AT.series): Promise<CastMember[]> => (await cast(url)).roles;

  it("says who plays what, where the character was found and what is pinned", async () => {
    const { role } = await castRole(root, PRODUCTION, { role: "guide", character: "fox", name: "The guide", standing: "lead", note: "calm" });
    const answer = await cast(AT.series);
    expect(answer).toMatchObject({ at: { level: "series", channel: "lessons", series: "physics" }, path: "cast.yaml", exists: true, revision: revisionOf(readFileSync(join(root, "lessons/series/physics/cast.yaml"))), problems: [], limits: [] });
    expect(answer.roles).toEqual([{
      role: "guide", name: "The guide", standing: "lead", voice: "low", note: "calm", character: "fox", pinned: { form: "rig", release: "v1", treeSha256: role.treeSha256 },
      state: "ready", reason: 'Fox as "rig" v1', found: { id: "fox", name: "Fox", at: { level: "channel", channel: "lessons" }, path: "characters/fox" },
      medium: "rig-3d", releasePath: "characters/fox/forms/rig/v1", current: "v1",
      castAt: { level: "series", channel: "lessons", series: "physics" },
    }]);
  });

  it("none is no cast, not a broken one", async () => {
    expect(await cast(AT.series)).toMatchObject({ exists: false, roles: [], problems: [] });
    await castRole(root, FILM, { role: "guide", character: "lessons/fox" });
    expect(await roles(AT.film)).toMatchObject([{ state: "ready", character: "lessons/fox", found: { at: { level: "channel", channel: "lessons" } } }]);
  });

  describe("of a film's scene (issue 429)", () => {
    const SCENE: Production = { channel: "tide", series: "010-shore" };
    const AT_FILM = { level: "film", channel: "tide" }, AT_SCENE = { level: "scene", channel: "tide", series: "010-shore" };
    const who = (members: readonly CastMember[]) => members.map(({ role, standing, castAt }) => [role, standing, castAt]);
    /** What the tools take, by the same names. */
    const tools = (production: Production) => castSeen(root, production, { verify: true }).roles.map(({ role, castIn }) => [role.role, role.standing ?? null, "film" in castIn ? AT_FILM : AT_SCENE]);

    beforeEach(async () => {
      for (const role of ["guide", "keeper"]) await castRole(root, FILM, { role, character: "lessons/fox", standing: "lead" });
    });

    it("has the film's roles, and says that they are the film's and that it has no cast of its own", async () => {
      const answer = await cast(AT.scene);
      expect(answer).toMatchObject({ at: AT_SCENE, exists: false, problems: [], limits: [] });
      expect(answer.roles.map(({ state }) => state)).toEqual(["ready", "ready"]);
      expect(who(answer.roles)).toEqual([["guide", "lead", AT_FILM], ["keeper", "lead", AT_FILM]]);
      expect(who(answer.roles)).toEqual(tools(SCENE));
    });

    it("has its own in the place of the film's of that name, and the film keeps its own", async () => {
      await castRole(root, SCENE, { role: "keeper", character: "lessons/fox", standing: "guest" });
      const answer = await cast(AT.scene);
      expect(answer.exists).toBe(true);
      expect(who(answer.roles)).toEqual([["keeper", "guest", AT_SCENE], ["guide", "lead", AT_FILM]]);
      expect(who(answer.roles)).toEqual(tools(SCENE));
      expect(who(await roles(AT.film))).toEqual([["guide", "lead", AT_FILM], ["keeper", "lead", AT_FILM]]);
    });

    it("has none of the film's while its own cannot be read, and its own while the film's cannot", async () => {
      await castRole(root, SCENE, { role: "keeper", character: "lessons/fox" });
      const own = readFileSync(join(root, "tide/scenes/010-shore/cast.yaml"), "utf8");
      put("tide/scenes/010-shore/cast.yaml", "roles: [");
      expect(await cast(AT.scene)).toMatchObject({ exists: true, roles: [], problems: [{ code: "invalid", at: AT_SCENE, path: "cast.yaml" }] });
      expect(() => castSeen(root, SCENE)).toThrow(/tide\/010-shore cannot be read/);
      put("tide/scenes/010-shore/cast.yaml", own);
      put("tide/cast.yaml", "roles: [");
      const answer = await cast(AT.scene);
      expect(answer).toMatchObject({ exists: true, problems: [{ code: "invalid", at: AT_FILM, path: "cast.yaml" }] });
      expect(who(answer.roles)).toEqual([["keeper", "lead", AT_SCENE]]);
      expect(who(answer.roles)).toEqual(tools(SCENE));
    });

    it("finds a film role's character in the film, whatever the scene has of that name", async () => {
      createCharacter(root, ["tide"], { id: "seal", name: "The film's" });
      createCharacter(root, ["tide", "010-shore"], { id: "seal", name: "The scene's" });
      await castRole(root, FILM, { role: "swimmer", character: "seal" });
      const found = async () => (await roles(AT.scene)).find(({ role }) => role === "swimmer")!.found;
      expect(await found()).toMatchObject({ name: "The film's", at: AT_FILM });
      expect(castSeen(root, SCENE).roles.find(({ role }) => role.role === "swimmer")!.character!.name).toBe("The film's");
      await castRole(root, SCENE, { role: "swimmer", character: "seal" });
      expect(await found()).toMatchObject({ name: "The scene's", at: AT_SCENE });
    });

    it("says of a film's role that its files changed, as the tools do when they read them", async () => {
      appendFileSync(join(root, `${RIG}/rig.glb`), "!");
      expect((await roles(AT.scene)).map(({ state }) => state)).toEqual(["broken", "broken"]);
      expect(castSeen(root, SCENE, { verify: true }).roles.map(({ state }) => state)).toEqual(["broken", "broken"]);
    });

    it("has no role where the tools refuse the scene's name, and says why", async () => {
      mkdirSync(join(root, "tide/scenes/010.shore"));
      const answer = await cast("/api/channels/tide/series/010.shore");
      expect(answer).toMatchObject({ exists: false, roles: [], problems: [{ code: "name", at: { level: "scene", series: "010.shore" }, path: "cast.yaml", message: expect.stringMatching(/"010\.shore" must be lowercase letters, digits and single hyphens/) }] });
      expect(() => castSeen(root, { channel: "tide", series: "010.shore" })).toThrow(/"010\.shore" must be lowercase/);
    });

    it("asks nothing of the film's cast while its own cannot be read", async () => {
      put("tide/scenes/010-shore/cast.yaml", "roles: [");
      put("tide/cast.yaml", "roles: [");
      expect((await cast(AT.scene)).problems.map(({ at }) => at)).toEqual([AT_SCENE]);
    });

    it("is cut at one ceiling for both casts, said where the first left out is", async () => {
      await castRole(root, SCENE, { role: "keeper", character: "lessons/fox" });
      await start({ roles: 1 });
      const answer = await cast(AT.scene);
      expect(who(answer.roles)).toEqual([["keeper", "lead", AT_SCENE]]);
      expect(answer.limits).toEqual([{ what: "roles", most: 1, left: 1, at: AT_FILM, path: "cast.yaml" }]);
    });
  });

  // Whatever is done to the character, the answer is what the engine's own check of the same disk says.
  it.each<[string, string, () => void]>([
    ["nothing changed", "ready", () => undefined],
    ["a file changed", "broken", () => appendFileSync(join(root, `${RIG}/rig.glb`), "!")],
    ["a file added", "broken", () => put(`${RIG}/extra.txt`, "x")],
    ["a file renamed", "broken", () => renameSync(join(root, `${RIG}/face/base.png`), join(root, `${RIG}/face/other.png`))],
    ["what a desktop leaves", "ready", () => put(`${RIG}/.DS_Store`, "x")],
    ["a file beside a folder of its name", "ready", async () => { put(`${FOX}/forms/rig/v3/a/x`, "1"); put(`${FOX}/forms/rig/v3/a.txt`, "2"); put(`${FOX}/forms/rig/v3/a-b`, "3"); releaseForm(root, CHANNEL, "fox", { form: "rig", release: "v3" }); await castRole(root, PRODUCTION, { role: "guide", character: "fox" }); }],
    ["the folder gone", "broken", () => rmSync(join(root, RIG), { recursive: true })],
    ["the folder emptied", "broken", () => { rmSync(join(root, RIG), { recursive: true }); mkdirSync(join(root, RIG)); }],
    ["a newer release", "behind", () => releaseRig("v2")],
    ["a newer release, and the pinned one changed", "broken", () => { releaseRig("v2"); appendFileSync(join(root, `${RIG}/rig.glb`), "!"); }],
    ["the character gone", "broken", () => rmSync(join(root, FOX), { recursive: true })],
    ["the record of the release changed", "broken", () => put(`${FOX}/character.yaml`, readFileSync(join(root, `${FOX}/character.yaml`), "utf-8").replace(/tree:\n(\s+)sha256: \w+/, `tree:\n$1sha256: ${"0".repeat(64)}`))],
  ])("%s: %s", async (_name, state, change) => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    await change();
    const [role] = await roles();
    const [engine] = resolveCast(root, PRODUCTION, { verify: true });
    expect([role!.state, role!.reason]).toEqual([state, engine!.reason]);
    expect(engine!.state).toBe(state);
  });

  it("a cast.yaml that is too long with its aliases written out is said so, and nobody is said to be cast", async () => {
    put("lessons/series/physics/cast.yaml", `apiVersion: studio.video/v1alpha1\nkind: Cast\nroles:\n  - &r {role: a, character: fox, note: "${"x".repeat(20_000)}"}\n${"  - *r\n".repeat(80)}`);
    const answer = await cast(AT.series);
    expect([answer.exists, answer.roles, answer.problems.map(({ code, message }) => [code, message])]).toEqual([true, [], [["too-large", "cast.yaml says more, written out, than a record may"]]]);
  });

  it("a role with nothing to pin, and one whose owner is not there", async () => {
    createCharacter(root, SERIES, { id: "owl", name: "Owl" });
    await castRole(root, PRODUCTION, { role: "judge", character: "owl" });
    put("lessons/series/physics/cast.yaml", `${readFileSync(join(root, "lessons/series/physics/cast.yaml"), "utf-8")}  - role: guest\n    character: nobody/fox\n  - role: extra\n    character: heron\n`);
    expect((await roles()).map(({ state, reason, found }) => [state, reason, found?.path ?? null])).toEqual([
      ["on-paper", "Owl has no form yet", "characters/owl"], ["broken", "there is no channel or film nobody in the library", null], ["broken", 'there is no character "heron" in lessons/physics or lessons', null],
    ]);
  });

  it("a release several roles pin is hashed once", async () => {
    for (const role of ["guide", "guest"]) await castRole(root, PRODUCTION, { role, character: "fox" });
    expect((await roles()).map(({ state }) => state)).toEqual(["ready", "ready"]);
    expect([hashed.length, new Set(hashed).size]).toEqual([11, 11]);
  });

  it.each([["not YAML", "roles: ["], ["not a cast", "roles: 3\n"], ["two of one role", "apiVersion: studio.video/v1alpha1\nkind: Cast\nroles:\n  - {role: a, character: fox}\n  - {role: a, character: fox}\n"]])("a cast.yaml that is %s is said", async (_name, text) => {
    put("lessons/series/physics/cast.yaml", text);
    const answer = await cast(AT.series);
    expect([answer.exists, answer.roles, codes(answer.problems)]).toEqual([true, [], [["invalid", "cast.yaml"]]]);
  });
});

describe("a film's places", () => {
  it("each with its text and its sets, and what each set holds", async () => {
    put("tide/locations/Old Pier.md", "# Pier\n");
    put("tide/locations/README.md", "what goes here");
    mkdirSync(join(root, "tide/locations/tunnel"));
    const answer = await places();
    expect([answer.at, answer.problems, answer.limits]).toEqual([{ level: "film", channel: "tide" }, [], []]);
    expect(answer.places.map(({ name, path, description, sets }) => [name, path, description?.path ?? null, sets.length])).toEqual([
      ["Old Pier", "locations/Old Pier", "locations/Old Pier.md", 0], ["harbour", "locations/harbour", "locations/harbour.md", 1], ["tunnel", "locations/tunnel", null, 0],
    ]);
    const at = "locations/harbour/sets/dusk";
    const [set] = answer.places[1]!.sets;
    expect(set).toMatchObject({
      name: "dusk", path: at, state: "there", provider: "worldlabs-atlas", createdAt: SAID.createdAt, size: "1280x720", prompt: "a quay at dusk", problems: [], pending: ["splat-refined"], licence: { plan: "paid", commercialUse: true },
      pictures: [{ path: "references/quay.png", there: true }], posed: { at: SAID.posed.at, frames: 1, files: [{ path: `${at}/posed/depth-000001.exr` }] },
      splats: [{ quality: "draft", file: { path: `${at}/draft.spz`, contentType: "model/x-spz" }, frames: 3, splats: 40000, approvedBy: null }],
      meshes: [{ id: "draft", file: { path: `${at}/draft.glb`, contentType: "model/gltf-binary" }, from: "draft", texture: "baked", targetFaces: 20000 }],
      views: [{ id: "around", path: `${at}/views/around`, along: "an orbit", width: 1280, height: 720, depth: true, plate: { path: `${at}/views/around/plate.mp4` } }],
    });
    expect(set!.views[0]!.stills.map(({ path }) => path)).toEqual([`${at}/views/around/000001.jpg`, `${at}/views/around/000002.jpg`]);
    for (const { path } of [answer.places[1]!.description!, set!.pictures[0]!, set!.splats[0]!.file, ...set!.views[0]!.stills]) expect((await app.inject(`${AT.film}/file/${path}`)).statusCode, path).toBe(200);
  });

  it.each([["not JSON", "{", "unreadable"], ["a list", "[]", "invalid"], ["not there", null, "missing"]])("a set whose set.json is %s is still in the list", async (_name, text, code) => {
    if (text === null) rmSync(join(root, `${SET}/set.json`));
    else put(`${SET}/set.json`, text);
    const [set] = (await places()).places[0]!.sets;
    expect([set!.state, codes(set!.problems), set!.pending]).toEqual(["there", [[code, "locations/harbour/sets/dusk/set.json"]], ["splat-refined"]]);
  });

  it("the notes of jobs/ are its files: no hidden one, and no folder of such a name", async () => {
    put(`${SET}/jobs/.draft.json`, {});
    put(`${SET}/jobs/notes.txt`, "x");
    mkdirSync(join(root, `${SET}/jobs/old.json`));
    expect((await places()).places[0]!.sets[0]!.pending).toEqual(["splat-refined"]);
  });

  it("a set.json of other kinds than it should be fails nothing", async () => {
    put(`${SET}/set.json`, { size: 3, prompt: {}, pictures: [3, null, { file: { toString: 1 } }], posed: { kept: "x", frames: -1 }, views: { a: 3, b: { dir: "../../x" }, c: { dir: "views/around", width: "wide" } }, splats: [], meshes: { m: { file: "../../../../harbour.md" } } });
    const [set] = (await places()).places[0]!.sets;
    expect(set).toMatchObject({ size: null, prompt: null, pictures: [], posed: { frames: null, files: [] }, splats: [], meshes: [], views: [{ id: "c", width: null }] });
    expect(set!.problems.map(({ code, message }) => [code, message.replace(/^.*set\.json: /, "")])).toEqual([
      ["invalid", "its size is not a text"], ["invalid", "its prompt is not a text"], ["invalid", "one of its pictures is not a mapping"], ["invalid", "one of its pictures is not a mapping"], ["name", "a file is named there by a path that is not one of its folder: it is no text"],
      ["invalid", "its frames is not a whole number"], ["invalid", "its kept is not a list"], ["invalid", "its splats is not a mapping"], ["name", 'a file is named there by a path that is not one of its folder: "../../../../harbour.md"'],
      ["invalid", "one of its views is not a mapping"], ["name", 'the views "b" are recorded at a path that is not one of the set\'s folder'], ["invalid", "its width is not a whole number"],
    ]);
  });
});

describe("the whole gateway", () => {
  it("answers a person's credential and the agent's alike, and nobody else, with the files it hashes itself", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
    vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
    const config = loadConfig();
    config.token.file = join(box, "keys", "token");
    config.operatorKey.file = join(box, "keys", "operator-key");
    config.agentChoiceFile = join(box, "keys", "agent-choice.json");
    config.libraryRoots = [root];
    mkdirSync(join(box, "keys"));
    const gateway = await createGateway(config, resolveToken(config.token));
    try {
      for (const url of [`${AT.series}/characters`, `${AT.series}/cast`, "/api/films/tide/places"]) {
        const answers = await Promise.all([gateway.token, readFileSync(config.operatorKey.file, "utf-8").trim()].map((key) => gateway.app.inject({ url, headers: { authorization: `Bearer ${key}` } })));
        expect(answers.map(({ statusCode }) => statusCode), url).toEqual([200, 200]);
        expect(answers[0]!.body).toBe(answers[1]!.body);
        expect((await gateway.app.inject(url)).statusCode).toBe(401);
        if (url.endsWith("/cast")) expect(answers[0]!.json().roles).toMatchObject([{ state: "ready" }]);
      }
    } finally {
      await gateway.stop();
      vi.unstubAllEnvs();
    }
  });
});

describe("a client that leaves while a cast is compared", () => {
  /** A gateway that listens, whose hashing goes on until its signal ends it or `finish` is called. */
  const listening = async () => {
    await app.close();
    app = Fastify();
    const calls: { signal: AbortSignal; finish: () => void }[] = [];
    /** What was taken for a failure of the gateway's. */
    const failed: Error[] = [];
    app.addHook("onError", async (_request, _reply, error) => { failed.push(error); });
    let first!: () => void;
    const begun = new Promise<void>((resolve) => { first = resolve; });
    registerCharacterRoutes(app, {
      root,
      hashOf: (file, signal) => new Promise((resolve, reject) => {
        calls.push({ signal, finish: () => resolve(createHash("sha256").update(readFileSync(file)).digest("hex")) });
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        first();
      }),
    });
    const url = `${await app.listen({ port: 0, host: "127.0.0.1" })}${AT.series}/cast`;
    return { calls, begun, url, failed };
  };

  it("ends the hashing under way, and no other file of the release is begun", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    const { calls, begun, url, failed } = await listening();
    const leaving = new AbortController();
    const asked = fetch(url, { signal: leaving.signal }).catch((error: Error) => error.name);
    await begun;
    expect(calls[0]!.signal.aborted).toBe(false);
    const ended = new Promise<void>((resolve) => { calls[0]!.signal.addEventListener("abort", () => resolve(), { once: true }); });
    leaving.abort();
    expect(await asked).toBe("AbortError");
    await ended;
    await app.close();
    expect([calls.length, failed]).toEqual([1, []]);
  });

  it("ends nobody else's", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    const { calls, begun, url } = await listening();
    const asked = fetch(url);
    await begun;
    // Each file is begun once the one before it is done.
    for (let done = 0; done < 11; done++) {
      await vi.waitUntil(() => calls.length > done, { timeout: 30_000 });
      calls[done]!.finish();
    }
    expect((await (await asked).json() as CastRead).roles[0]!.state).toBe("ready");
    expect(calls.every(({ signal }) => !signal.aborted)).toBe(true);
  });
});

/** 200 KB of YAML that its parser reads in minutes: each stray bracket is held against all the others. */
const ENDLESS = "}".repeat(200_000);

describe("a record that takes its reader long", () => {
  it("holds nobody else: others are answered while it is read, a cast's or a character's", async () => {
    put("lessons/characters/slow/character.yaml", ENDLESS);
    put("lessons/series/physics/cast.yaml", ENDLESS);
    for (const url of [`${AT.channel}/characters`, `${AT.series}/cast`]) {
      const leaving = new AbortController();
      const settled = vi.fn();
      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      const slow = fetch(`${address}${url}`, { signal: leaving.signal }).then(settled, () => undefined);
      for (let i = 0; i < 5; i++) expect((await fetch(`${address}${AT.film}/characters`)).status).toBe(200);
      expect(settled).not.toHaveBeenCalled();
      leaving.abort();
      await slow;
      await start();
    }
  });

  it("is given up at its time, and the answer's time with it: said, and the rest is there", async () => {
    put("lessons/characters/ant/character.yaml", ENDLESS);
    await start({ time: 300 });
    const list = await characters(AT.channel);
    expect(list.characters.map(({ id, state, problems }) => [id, state, codes(problems)])).toEqual([["ant", "not-read", [["too-costly", "characters/ant/character.yaml"]]], ["fox", "not-read", [["too-costly", "characters/fox/character.yaml"]]]]);
    expect(list.limits).toEqual([{ what: "time", most: 300, left: null, at: null, path: null }]);
    put("lessons/series/physics/cast.yaml", ENDLESS);
    expect(codes((await cast(AT.series)).problems)).toEqual([["too-costly", "cast.yaml"]]);
  });

  it.each([["10,000 lists deep", `metadata: {a: ${"[".repeat(10_000)}${"]".repeat(10_000)}}`], ["100,000 mappings deep", `metadata:\n  ${"? ".repeat(100_000)}x`], ["aliases of aliases", `metadata:\n  a: &a [1, 1]\n${Array.from({ length: 20 }, (_, i) => `  b${i}: &b${i} [${`*${i === 0 ? "a" : `b${i - 1}`}, `.repeat(9)}]\n`).join("")}`]])("%s is one character's problem", async (_name, text) => {
    put("lessons/characters/deep/character.yaml", `apiVersion: studio.video/v1alpha1\nkind: Character\nid: deep\nname: Deep\n${text}\n`);
    const list = await characters(AT.channel);
    expect(list.characters.map(({ id, state }) => [id, state])).toEqual([["deep", "broken"], ["fox", "usable"]]);
  });

  it("20,000 keys are read, as the engine's tools read them", async () => {
    put("lessons/characters/wide/character.yaml", `apiVersion: studio.video/v1alpha1\nkind: Character\nid: wide\nname: Wide\nmetadata:\n${Array.from({ length: 20_000 }, (_, i) => ` k${i}: 1\n`).join("")}`);
    expect(one(await characters(AT.channel), "wide")).toMatchObject({ state: "usable", name: "Wide" });
  });
});

describe("a record its reader could not take", () => {
  it.each([
    ["failed", "unreadable", "what reads the records did not begin, or ended by itself", []], ["busy", "not-read", "the engine was busy with other records, and its turn did not come in time", [["waiting", 1]]],
    ["memory", "too-costly", "it takes more memory to read than a record is given", []], ["time", "too-costly", "it takes too long to read", []],
  ] as const)("%s: said of the one entry in its own words, and the others are there", async (why, code, words, limits) => {
    createCharacter(root, CHANNEL, { id: "owl", name: "Owl" });
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    const asked: RecordOptions[] = [];
    reading.instead = async (record, options) => {
      asked.push(options);
      if (record.id === "fox") throw new RecordNotRead(why, { cause: new Error(`at ${box}`) });
      return null;
    };
    const list = await characters(AT.channel);
    expect(list.characters.map(({ id, state, problems }) => [id, state, problems.map((problem) => [problem.code, problem.message])])).toEqual([["fox", "not-read", [[code, `characters/fox/character.yaml was not read: ${words}`]]], ["owl", "usable", []]]);
    expect(list.limits.map(({ what, left }) => [what, left])).toEqual(limits);
    expect((await cast(AT.series)).roles).toMatchObject([{ state: "not-checked", reason: `not checked: characters/fox/character.yaml was not read: ${words}` }]);
    reading.instead = async (record) => { throw new RecordNotRead(record.kind === "cast" ? why : "failed"); };
    expect((await cast(AT.series)).problems).toMatchObject([{ code, message: `cast.yaml was not read: ${words}` }]);
    // No one record has all the time of an answer, nor all its wait more than once.
    expect(asked.every(({ ms, waitMs }) => ms <= READ_CEILINGS.time / 2 && waitMs <= READ_CEILINGS.waiting)).toBe(true);
  });

  it("one that is not tried again at once says in how long it is", async () => {
    reading.instead = async () => { throw Object.assign(new RecordNotRead("time"), { retryMs: 41_200 }); };
    expect(one(await characters(AT.channel)).problems).toMatchObject([{ code: "too-costly", message: "characters/fox/character.yaml was not read: it takes too long to read. Ask again in 42 s: it is tried again then" }]);
  });

  it("a person's asks are told from the agent's, by the credential", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    const asked: (boolean | undefined)[] = [];
    reading.instead = async (_record, { person }) => { asked.push(person); return null; };
    for (const principal of ["operator", "agent"] as const) {
      await app.close();
      app = Fastify();
      app.addHook("preHandler", async (request) => { request.principal = principal; });
      registerCharacterRoutes(app, { root, hashOf: async () => "" });
      await characters(AT.channel);
      await cast(AT.series);
    }
    expect(asked).toEqual([true, true, true, false, false, false]);
  });

  it("what an answer has waited, and that a record of it was slow, goes with its next one", async () => {
    createCharacter(root, CHANNEL, { id: "owl", name: "Owl" });
    const asked: RecordOptions[] = [];
    reading.instead = async (_record, options) => {
      asked.push(options);
      const error = new RecordNotRead("time");
      Object.assign(error.cost, { took: 1000, waited: 4000, slow: true });
      throw error;
    };
    await characters(AT.channel);
    expect(asked.map(({ ms, waitMs, slow }) => [ms, waitMs, slow])).toEqual([[5000, 10_000, false], [5000, 6000, true]]);
    await start({ time: 1500 });
    asked.length = 0;
    await characters(AT.channel);
    expect(asked.map(({ ms }) => ms)).toEqual([1500, 500]);
  });
});

describe("the reading ends with who asked", () => {
  it.each<[string, (signal: AbortSignal) => Promise<unknown>]>([
    ["characters", (signal) => charactersSeen(root, { channel: "lessons", series: "physics" }, { signal })], ["a cast", (signal) => castRead(root, { channel: "lessons", series: "physics" }, { signal, hashOf: async () => "" })], ["places", (signal) => placesOf(root, "tide", { signal })],
  ])("%s: wherever it is, nothing more is looked at, listed or read", async (_name, read) => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    const real = HeldReading.prototype.take;
    const looks = vi.spyOn(HeldReading.prototype, "take");
    try {
      await read(new AbortController().signal);
      const whole = looks.mock.calls.length;
      expect(whole).toBeGreaterThan(5);
      for (let stop = 1; stop < whole; stop += 3) {
        const leaving = new AbortController();
        let taken = 0;
        looks.mockImplementation(function (this: HeldReading, ...asked) {
          if (++taken === stop) leaving.abort(new Error("gone"));
          return real.apply(this, asked);
        });
        await expect(read(leaving.signal), `at ${stop}`).rejects.toThrow("gone");
        expect(taken).toBe(stop);
      }
    } finally {
      looks.mockRestore();
    }
  });
});

describe("a record under way", () => {
  it("is given up when who asked goes", async () => {
    const leaving = new AbortController();
    const read = new HeldReading(READ_CEILINGS, leaving.signal).record({ kind: "cast", id: "", text: ENDLESS }, { at: { level: "channel", channel: "lessons" }, path: "cast.yaml" });
    leaving.abort(new Error("gone"));
    await expect(read).rejects.toThrow("gone");
  });
});

describe("between the look and the reading", () => {
  const levelOf = () => new HeldReading().level({ level: "channel", channel: "lessons" }, join(root, "lessons"));

  it("a record that became a link, or went, is not read, and the machine's path is not said", async () => {
    const level = await levelOf();
    linkOut(`${FOX}/character.yaml`);
    for (const names of [["characters", "fox", "character.yaml"], ["characters", "nobody"], ["characters"]]) {
      const read = await level.text(names, { bytes: 10 });
      expect(read).toEqual({ problem: "unreadable", message: `${names.join("/")} could not be read` });
    }
  });

  it("a folder that cannot be listed is not whole, and a release with one is not checked", async () => {
    const level = await levelOf();
    // Listed once, whoever asks again.
    expect(level.names(["characters", "fox"])).toBe(level.names(["characters", "fox"]));
    expect(await level.names(["characters", "nobody"])).toEqual({ found: [], whole: false });
    expect(level.reading.problems).toMatchObject([{ code: "unreadable", path: "characters/nobody", message: "characters/nobody could not be listed" }]);
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    const names = HeldLevel.prototype.names;
    const listing = vi.spyOn(HeldLevel.prototype, "names").mockImplementation(function (this: HeldLevel, at) {
      return at.at(-1) === "clips" ? Promise.resolve({ found: [], whole: false }) : names.call(this, at);
    });
    try {
      expect((await cast(AT.series)).roles[0]!.state).toBe("not-checked");
    } finally {
      listing.mockRestore();
    }
  });
});

describe("a link is named and not followed", () => {
  it.each<[string, string, () => Promise<[string, string][] | string[][]>]>([
    ["characters/", "lessons/characters", async () => codes((await characters(AT.channel)).problems)],
    ["a character", FOX, async () => codes(one(await characters(AT.channel)).problems)],
    ["a character.yaml", `${FOX}/character.yaml`, async () => codes(one(await characters(AT.channel)).problems)],
    ["a document", `${FOX}/character.md`, async () => codes(one(await characters(AT.channel)).problems)],
    ["forms/", `${FOX}/forms`, async () => codes((await releaseOf()).problems)],
    ["a form", `${FOX}/forms/rig`, async () => codes((await releaseOf()).problems)],
    ["a release", RIG, async () => codes((await releaseOf()).problems)],
    ["a form.json", `${RIG}/form.json`, async () => codes((await releaseOf()).problems)],
    ["the entry", `${RIG}/rig.glb`, async () => codes((await releaseOf()).problems)],
    ["a folder in a release", `${RIG}/clips`, async () => codes((await releaseOf()).problems)],
  ])("%s", async (_name, path, problems) => {
    linkOut(path);
    expect(await problems()).toEqual([["link", path.replace("lessons/", "")]]);
  });

  it("a character that is one has no name, no form and no release in the answer", async () => {
    linkOut(FOX);
    expect(one(await characters(AT.channel))).toMatchObject({ state: "not-read", name: null, forms: [], documents: [] });
  });

  it("a series' character that is one hides nothing from sight: which of the two is cast is not known", async () => {
    createCharacter(root, SERIES, { id: "fox", name: "Another fox" });
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    linkOut("lessons/series/physics/characters/fox");
    expect((await characters(AT.series)).characters.map(({ at, state, hides }) => [at.level, state, hides])).toEqual([["series", "not-read", null], ["channel", "usable", null]]);
    expect((await cast(AT.series)).roles[0]).toMatchObject({ state: "not-checked", found: null, medium: null, reason: expect.stringMatching(/characters\/fox is a symbolic link.*The agent's tools follow the link/) });
  });

  it.each([["the release", RIG], ["a file of it", `${RIG}/face/base.png`], ["a folder of it", `${RIG}/face`], ["the form's folder", `${FOX}/forms/rig`]])("a role whose release is not all its own, %s, is not checked, and never ready", async (_name, path) => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    linkOut(path);
    const [role] = (await cast(AT.series)).roles;
    expect([role!.state, role!.found?.path]).toEqual(["not-checked", "characters/fox"]);
    expect(role!.reason).toBe(`not checked: ${path.replace("lessons/", "")} is a symbolic link: it is not followed, and nothing in it is read. The agent's tools follow the link and use what it leads to`);
    expect(resolveCast(root, PRODUCTION, { verify: true })[0]!.state).toBe("ready");
    expect(hashed).toEqual([]);
  });

  it("a cast.yaml", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    linkOut("lessons/series/physics/cast.yaml");
    const answer = await cast(AT.series);
    expect([answer.roles, codes(answer.problems)]).toEqual([[], [["link", "cast.yaml"]]]);
  });

  it.each<[string, string, (answer: PlaceList) => { code: string; path: string }[]]>([
    ["locations/", "tide/locations", (answer) => answer.problems],
    ["a place's text", "tide/locations/harbour.md", (answer) => answer.places[0]!.problems],
    ["a place", "tide/locations/harbour", (answer) => answer.places[0]!.problems],
    ["sets/", "tide/locations/harbour/sets", (answer) => answer.places[0]!.problems],
    ["a set", SET, (answer) => answer.places[0]!.sets[0]!.problems],
    ["a set.json", `${SET}/set.json`, (answer) => answer.places[0]!.sets[0]!.problems],
    ["jobs/", `${SET}/jobs`, (answer) => answer.places[0]!.sets[0]!.problems],
    ["a splat", `${SET}/draft.spz`, (answer) => answer.places[0]!.sets[0]!.problems],
    ["the folder of some views", `${SET}/views/around`, (answer) => answer.places[0]!.sets[0]!.problems],
    ["a still", `${SET}/views/around/000002.jpg`, (answer) => answer.places[0]!.sets[0]!.problems],
  ])("of a film's places, %s", async (_name, path, problems) => {
    linkOut(path);
    const said = codes(problems(await places()));
    expect(said.length).toBeGreaterThan(0);
    // What a linked folder holds is said by the link on the way to it.
    for (const problem of said) expect(problem).toEqual(["link", path.replace("tide/", "")]);
  });

  it("a level its owner keeps elsewhere is the level: its folder may be one", async () => {
    linkOut("lessons/series/physics");
    createCharacter(root, SERIES, { id: "owl", name: "Owl" });
    expect((await characters(AT.series)).characters.map(({ id, state }) => [id, state])).toEqual([["owl", "usable"], ["fox", "usable"]]);
  });
});

/** Not every system has pipes in its folders, or the program that makes one. */
const PIPES = spawnSync("mkfifo", ["--version"]).error === undefined;

describe.skipIf(!PIPES)("a pipe is not waited on", () => {
  it.each([[`${FOX}/character.yaml`], [`${RIG}/form.json`], [`${RIG}/rig.glb`], [`${FOX}/forms/rig/v1`], ["lessons/characters"], ["lessons/characters/heron"]])("%s", async (path) => {
    pipe(path);
    const list = await characters(AT.channel);
    const all = [...list.problems, ...list.characters.flatMap((character) => [...character.problems, ...character.forms.flatMap(({ releases }) => releases.flatMap(({ problems }) => problems))])];
    expect(codes(all)).toEqual([["not-regular", path.replace("lessons/", "")]]);
  });

  it("one inside a release is no part of it, as the engine's own check has it", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    pipe(`${RIG}/clips/pipe.glb`);
    expect(resolveCast(root, PRODUCTION, { verify: true })[0]!.state).toBe("ready");
    expect((await cast(AT.series)).roles[0]!.state).toBe("ready");
  });

  it("a cast.yaml, a character of the cast, and what a set says", async () => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    pipe(`${FOX}/character.yaml`);
    expect((await cast(AT.series)).roles[0]!.state).toBe("not-checked");
    pipe("lessons/series/physics/cast.yaml");
    expect(codes((await cast(AT.series)).problems)).toEqual([["not-regular", "cast.yaml"]]);
    pipe(`${SET}/set.json`);
    pipe(`${SET}/licence.json`);
    pipe("tide/locations/pier.md");
    pipe("tide/locations/harbour/sets/dawn");
    const answer = await places();
    expect(codes(answer.places[0]!.sets[0]!.problems)).toEqual([["not-regular", "locations/harbour/sets/dusk/licence.json"], ["not-regular", "locations/harbour/sets/dusk/set.json"]]);
    expect(codes(answer.places.flatMap(({ problems }) => problems))).toEqual([["not-regular", "locations/harbour/sets/dawn"], ["not-regular", "locations/pier.md"]]);
  });
});

describe("a name that is not one", () => {
  const LEADING_OUT = ["../secret.glb", "a/../../secret.glb", "/etc/hostname", "a\n/../../../../../secret.glb", "a\\..\\b", ".hidden/x", "x/.revisions/y", "a\0b", ""];

  it("a path that leads out, up or through a hidden name is held; one written loosely is read", () => {
    for (const path of [...LEADING_OUT, ".", "/", "..", 3, null, { toString: 1 }, "x".repeat(1025)]) expect(namesOf(path), JSON.stringify(path)).toBeNull();
    expect(namesOf("./forms//rig/v1/")).toEqual(["forms", "rig", "v1"]);
    expect(namesOf("Il gatto/però #1?.glb")).toEqual(["Il gatto", "però #1?.glb"]);
  });

  it("in a form.json: nothing is read through it, and the release is there with the rest", async () => {
    put("lessons/secret.glb", "secret");
    put(`${RIG}/form.json`, { ...FORM, entry: "../../../../../secret.glb", clips: LEADING_OUT.map((file, i) => ({ name: `c${i}`, file })), files: [{ file: "reference/preview./../../../../../../secret.png" }] });
    const release = await releaseOf();
    expect([release.state, release.entry, release.clips, release.preview?.path]).toEqual(["there", null, [], "characters/fox/forms/rig/v1/sheets/poses.png"]);
    expect(release.problems.filter(({ code }) => code === "name")).toHaveLength(LEADING_OUT.length + 1);
  });

  it.each([["out of it", String.raw`"forms\n/../../../kept"`, "broken", "broken"], ["in a hidden folder of it", ".kept/v1", "usable", "not-checked"]])("a release recorded %s is not looked into, in the list or in the cast", async (_name, path, state, role) => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    for (const to of ["lessons/kept", `${FOX}/.kept/v1`]) cpSync(join(root, RIG), join(root, to), { recursive: true });
    const yaml = readFileSync(join(root, `${FOX}/character.yaml`), "utf-8");
    put(`${FOX}/character.yaml`, yaml.replace("path: forms/rig/v1", `path: ${path}`));
    const fox = one(await characters(AT.channel));
    expect(fox.state).toBe(state);
    if (state === "usable") expect(fox.forms[0]!.releases[0]).toMatchObject({ state: "not-read", entry: null, clips: [], path: "characters/fox", problems: [{ code: "name" }] });
    else expect(fox).toMatchObject({ forms: [], problems: [{ code: "invalid" }] });
    expect((await cast(AT.series)).roles[0]).toMatchObject({ state: role, releasePath: null });
    expect(hashed).toEqual([]);
  });

  it("a folder no casting could name is said beside the list, and one with no record is not one", async () => {
    for (const name of ["Vol. 2", "x".repeat(65), "è #1?%2e"]) put(`lessons/characters/${name}/character.yaml`, "x");
    mkdirSync(join(root, "lessons/characters/notes"));
    mkdirSync(join(root, "lessons/characters/Notes 2"));
    put("lessons/characters/README.md", "x");
    put("lessons/characters/.keep/character.yaml", "x");
    const list = await characters(AT.channel);
    expect(list.characters.map(({ id }) => id)).toEqual(["fox"]);
    expect(codes(list.problems)).toEqual([["name", "characters/Vol. 2"], ["name", `characters/${"x".repeat(65)}`], ["name", "characters/è #1?%2e"]]);
  });

  it("a folder that says it is another character is broken", async () => {
    renameSync(join(root, FOX), join(root, "lessons/characters/wolf"));
    expect(one(await characters(AT.channel), "wolf")).toMatchObject({ state: "broken", forms: [], problems: [{ code: "invalid" }] });
  });

  it("a set's", async () => {
    put("tide/locations/harbour/sets/Dusk 2/set.json", SAID);
    const [place] = (await places()).places;
    expect([place!.sets.length, codes(place!.problems)]).toEqual([1, [["name", "locations/harbour/sets/Dusk 2"]]]);
  });
});

describe("the reading is bounded, and says where it stopped", () => {
  it("5,000 characters: the first by name, and the ceiling", async () => {
    const yaml = (id: string) => `apiVersion: studio.video/v1alpha1\nkind: Character\nid: ${id}\nname: ${id}\n`;
    for (let i = 0; i < 5000; i++) {
      const id = `c${String(i).padStart(4, "0")}`;
      put(`lessons/characters/${id}/character.yaml`, yaml(id));
    }
    const list = await characters(AT.series);
    expect(list.characters).toHaveLength(READ_CEILINGS.characters);
    expect(list.characters[499]!.id).toBe("c0499");
    expect(list.limits).toEqual([{ what: "characters", most: 500, left: 4501, at: { level: "channel", channel: "lessons" }, path: "characters/c0500" }]);
  });

  it("a form.json of 50 MB is not parsed, nor a character.yaml longer than one is read", async () => {
    truncateSync(join(root, `${RIG}/form.json`), 50 * 1024 * 1024);
    const release = await releaseOf();
    expect([release.state, release.record, release.entry?.path, codes(release.problems)]).toEqual(["there", null, "characters/fox/forms/rig/v1/rig.glb", [["too-large", "characters/fox/forms/rig/v1/form.json"]]]);
    appendFileSync(join(root, `${FOX}/character.yaml`), `#${"x".repeat(YAML_LIMIT)}\n`);
    expect(one(await characters(AT.channel))).toMatchObject({ state: "not-read", problems: [{ code: "too-large" }] });
  });

  it("a list a record gives is said up to its ceiling, with how many are left out", async () => {
    const wide = (n: number, make: (i: number) => unknown) => Array.from({ length: n }, (_, i) => make(i));
    put(`${RIG}/form.json`, { ...FORM, clips: wide(7, () => FORM.clips[0]), leftOut: wide(8, () => FORM.leftOut[0]) });
    updateCharacter(root, CHANNEL, "fox", { tags: wide(6, (i) => `t${i}`) as string[], form: { id: "rig", can: { actions: wide(5, (i) => `a${i}`) as string[] } } });
    put(`${SET}/set.json`, { ...SAID, pictures: wide(9, () => SAID.pictures[0]), posed: { ...SAID.posed, kept: wide(4, () => SAID.posed.kept[0]) }, splats: { a: SAID.splats.draft, b: SAID.splats.draft }, meshes: { a: SAID.meshes.draft, b: SAID.meshes.draft, c: SAID.meshes.draft } });
    put(`${SET}/jobs/another.json`, {});
    await start({ clips: 2, "left-out": 3, makers: 0, tags: 1, names: 1, pictures: 4, posed: 1, splats: 1, meshes: 1, stills: 1, pending: 1 });
    const said = (limits: CharacterList["limits"]) => limits.map(({ what, most, left }) => [what, most, left]).sort();
    const list = await characters(AT.channel);
    expect(said(list.limits)).toEqual([["clips", 2, 5], ["left-out", 3, 5], ["makers", 0, 1], ["names", 1, 4], ["tags", 1, 5]]);
    const fox = one(list);
    expect([fox.tags.length, fox.forms[0]!.can!.actions!.length, fox.forms[0]!.releases[0]!.clips.length, fox.forms[0]!.releases[0]!.record!.leftOut.length, fox.forms[0]!.releases[0]!.madeWith.length]).toEqual([1, 1, 2, 3, 0]);
    const answer = await places();
    expect(said(answer.limits)).toEqual([["meshes", 1, 2], ["pending", 1, 1], ["pictures", 4, 5], ["posed", 1, 3], ["splats", 1, 1], ["stills", 1, 1]]);
    const [set] = answer.places[0]!.sets;
    expect([set!.pictures.length, set!.posed!.files.length, set!.splats.length, set!.meshes.length, set!.views[0]!.stills.length, set!.pending.length]).toEqual([4, 1, 1, 1, 1, 1]);
  });

  it("a list of 250,000 of what it should not hold is a few problems, not an answer of megabytes", async () => {
    put(`${SET}/set.json`, `{"pictures":[${Array(250_000).fill(1).join(",")}],"prompt":"${"x".repeat(4001)}"}`);
    const { body } = await app.inject("/api/films/tide/places");
    expect(body.length).toBeLessThan(20_000);
    const answer = JSON.parse(body) as PlaceList;
    expect(validateCharacterAnswer("PlaceList", answer)).toEqual([]);
    const [set] = answer.places[0]!.sets;
    expect([set!.prompt, set!.pictures, set!.problems.length]).toEqual([null, [], READ_CEILINGS["entry-problems"]]);
    expect(answer.limits.map(({ what, left }) => [what, left])).toEqual([["pictures", 249_800], ["entry-problems", 181]]);
  });

  it("an answer has a length, and says that it was reached; what is there is whole", async () => {
    for (let i = 0; i < 20; i++) createCharacter(root, CHANNEL, { id: `owl-${i}`, name: "Owl", summary: "x".repeat(400) });
    await start({ answer: 6000 });
    const list = await characters(AT.channel);
    expect(list.limits.map(({ what }) => what)).toEqual(["answer"]);
    expect(list.characters.length).toBeGreaterThan(1);
    expect(list.characters.length).toBeLessThan(21);
    for (let i = 0; i < 30; i++) cpSync(join(root, SET), join(root, `tide/locations/harbour/sets/s${i}`), { recursive: true });
    const answer = await places();
    expect(answer.limits.map(({ what }) => what)).toEqual(["answer"]);
    expect(answer.places[0]!.sets.length).toBeLessThan(31);
    for (const role of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p"]) await castRole(root, PRODUCTION, { role, character: "fox", note: "x".repeat(500) });
    expect((await cast(AT.series)).limits.map(({ what }) => what)).toEqual(["answer"]);
  });

  it("the length of an answer is that of its bytes, whatever they write", async () => {
    for (let i = 0; i < 30; i++) createCharacter(root, CHANNEL, { id: `owl-${i}`, name: "\u{1F989}".repeat(50), summary: "\u2603".repeat(400) });
    await start({ answer: 20_000 });
    const { rawPayload } = await app.inject(`${AT.channel}/characters`);
    expect(rawPayload.length).toBeLessThan(28_000);
    expect(JSON.parse(rawPayload.toString()).limits).toMatchObject([{ what: "answer" }]);
  });

  it("whatever the answer is made of, it is no longer than its ceiling but for the texts and the problems of what is in it", async () => {
    for (let i = 2; i < 12; i++) releaseRig(`v${i}`);
    put(`${SET}/set.json`, { ...SAID, views: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`v${i}`, SAID.views.around])) });
    for (let i = 0; i < 10; i++) cpSync(join(root, SET), join(root, `tide/locations/harbour/sets/s${i}`), { recursive: true });
    for (const answer of [1000, 5000, 9000, 20_000]) {
      await start({ answer });
      for (const url of [`${AT.channel}/characters`, "/api/films/tide/places"]) {
        const { body } = await app.inject(url);
        expect(body.length, `${url} at ${answer}`).toBeLessThan(answer + 1500);
        expect(JSON.parse(body).limits, url).toMatchObject([{ what: "answer", most: answer }]);
      }
    }
  });

  it("a folder many releases or many views name is listed once, and what is listed is counted over the answer", async () => {
    updateCharacter(root, CHANNEL, "fox", { form: { id: "look", medium: "images" } });
    for (let i = 0; i < 30; i++) put(`${FOX}/forms/look/v0/${i}.png`, "x");
    for (let i = 0; i < 10; i++) releaseForm(root, CHANNEL, "fox", { form: "look", release: `r${i}`, path: "forms/look/v0" });
    put(`${SET}/set.json`, { ...SAID, views: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`v${i}`, SAID.views.around])) });
    // The names of characters/ and of the one folder; of locations/, sets/, jobs/ and the one of the views.
    await start({ listed: 31 });
    const list = await characters(AT.channel);
    expect([list.limits, one(list).forms[1]!.releases.map(({ preview }) => preview?.path)]).toEqual([[], Array(10).fill("characters/fox/forms/look/v0/0.png")]);
    await start({ listed: 8 });
    expect((await places()).limits).toEqual([]);
    await start({ listed: 20 });
    expect((await characters(AT.channel)).limits.map(({ what }) => what)).toEqual(["listed"]);
  });

  it("a record that says a long thing many times over is not written out", async () => {
    const actions = Array.from({ length: 8000 }, (_, i) => `a${i}`).join(", ");
    put("lessons/characters/echo/character.yaml", `apiVersion: studio.video/v1alpha1\nkind: Character\nid: echo\nname: Echo\nforms:\n  - {id: f0, medium: other, mediumNote: x, can: &can {actions: [${actions}]}}\n${Array.from({ length: 40 }, (_, i) => `  - {id: g${i}, medium: other, mediumNote: x, can: *can}\n`).join("")}`);
    expect(one(await characters(AT.channel), "echo")).toMatchObject({ state: "not-read", forms: [], problems: [{ code: "too-large" }] });
  });

  it.each<[Partial<Ceilings>, string, (list: CharacterList) => unknown, unknown]>([
    [{ forms: 1 }, "forms", (list) => one(list).forms.length, 1],
    [{ releases: 1 }, "releases", (list) => one(list).forms[0]!.releases.length, 1],
    [{ bytes: 10 }, "bytes", (list) => one(list).state, "not-read"],
    [{ files: 2 }, "files", (list) => one(list).state, "not-read"],
    [{ entries: 0 }, "entries", (list) => list.characters.length, 0],
  ])("of characters: %o", async (ceilings, what, seen, expected) => {
    updateCharacter(root, CHANNEL, "fox", { form: { id: "look", medium: "images" } });
    releaseRig("v2");
    await start(ceilings);
    const list = await characters(AT.channel);
    expect([seen(list), list.limits.map((limit) => [limit.what, limit.most])]).toEqual([expected, [[what, Object.values(ceilings)[0]]]]);
    expect(list.limits[0]).toMatchObject({ at: { level: "channel" }, path: expect.stringContaining("characters") });
  });

  it("of problems, and of places, sets and views", async () => {
    for (const name of ["A 1", "A 2", "A 3"]) put(`lessons/characters/${name}/character.yaml`, "x");
    put(`${SET}/set.json`, { ...SAID, views: { a: SAID.views.around, b: SAID.views.around } });
    cpSync(join(root, SET), join(root, "tide/locations/harbour/sets/night"), { recursive: true });
    put("tide/locations/pier.md", "x");
    await start({ problems: 1, places: 1, sets: 1, views: 1 });
    const list = await characters(AT.channel);
    expect([list.problems.length, list.limits]).toEqual([1, [{ what: "problems", most: 1, left: 2, at: { level: "channel", channel: "lessons" }, path: "characters/A 2" }]]);
    const answer = await places();
    expect([answer.places.length, answer.places[0]!.sets.length, answer.places[0]!.sets[0]!.views.length, answer.limits.map(({ what }) => what).sort()]).toEqual([1, 1, 1, ["places", "sets", "views"]]);
  });

  it.each<[Partial<Ceilings>, string]>([[{ "hashed-bytes": 20 }, "hashed-bytes"], [{ entries: 3 }, "entries"], [{ files: 12 }, "files"], [{ listed: 3 }, "listed"]])("a release too large to compare is not checked, and never ready: %o", async (ceilings, what) => {
    await castRole(root, PRODUCTION, { role: "guide", character: "fox" });
    await start(ceilings);
    const answer = await cast(AT.series);
    expect([answer.roles[0]!.state, answer.limits.map((limit) => limit.what)]).toEqual(["not-checked", [what]]);
    expect(hashed).toEqual([]);
  });

  it("of roles; and a file that cannot be hashed leaves its role not checked", async () => {
    for (const role of ["guide", "guest"]) await castRole(root, PRODUCTION, { role, character: "fox" });
    await start({ roles: 1 });
    expect(await cast(AT.series)).toMatchObject({ roles: [{ role: "guide" }], limits: [{ what: "roles", most: 1, left: 1 }] });
    await app.close();
    app = Fastify();
    registerCharacterRoutes(app, { root, hashOf: async (file) => { throw new Error(`gone: ${file}`); } });
    expect((await cast(AT.series)).roles.map(({ state }) => state)).toEqual(["not-checked", "not-checked"]);
  });
});
