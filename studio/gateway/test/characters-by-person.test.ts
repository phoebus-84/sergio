// POST {level}/characters and PATCH {level}/characters/:id (ADR-0134): a person
// makes a character and changes it by the functions the agent's tools call;
// what is replaced is kept, and put back by the routes every file has.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs, { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { castRole, createCharacter, releaseForm, updateCharacter } from "@studio/cast";
import { validateCharacterAnswer, type CharacterAnswer } from "@studio/contracts/src/character-answers.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import type { SeenCharacter } from "@studio/contracts/bindings/ts/character-answers.ts";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

type Who = "agent" | "person";
type Method = "GET" | "POST" | "PUT" | "PATCH";
const savedRoot = process.env.AVG_LIBRARY_ROOT;
const CHANNEL = "/api/channels/lessons", SERIES = `${CHANNEL}/series/physics`, FILM = "/api/channels/tide", SCENE = `${FILM}/series/shore`;
const DIRS: Record<string, string> = { [CHANNEL]: "lessons", [SERIES]: "lessons/series/physics", [FILM]: "tide", [SCENE]: "tide/scenes/shore" };
const FOX = "lessons/characters/fox/character.yaml";
let gateway: GatewayInstance;
let box: string;
let root: string;
const tokens = { agent: "", person: "" };

const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string | Buffer) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const text = (file: string) => readFileSync(at(file), "utf-8");
const ask = async (who: Who, method: Method, url: string, payload?: object, headers: Record<string, string> = {}) => {
  const answer = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}`, ...headers }, ...(payload ? { payload } : {}) });
  expect(answer.body).not.toContain(box);
  return { status: answer.statusCode, body: answer.json() };
};
const held = (definition: CharacterAnswer, body: unknown) => expect(validateCharacterAnswer(definition, body)).toEqual([]);
const read = async (level: string, id: string): Promise<SeenCharacter> => {
  const { status, body } = await ask("person", "GET", `${level}/characters`);
  expect(status).toBe(200);
  held("CharacterList", body);
  return body.characters.find((one: SeenCharacter) => one.id === id);
};
/** Make or change a character as a person does, and hold what is answered: the character as the level then sees it. */
const done = async (method: "POST" | "PATCH", url: string, body: object, headers?: Record<string, string>): Promise<SeenCharacter> => {
  const answer = await ask("person", method, url, body, headers);
  expect(answer.status, JSON.stringify(answer.body)).toBe(method === "POST" ? 201 : 200);
  held("CharacterChanged", answer.body);
  const { character } = answer.body;
  expect(character).toEqual(await read(url.replace(/\/characters.*$/, ""), character.id));
  return character;
};
/** Change it on the state it is at. */
const change = async (level: string, id: string, body: object) => done("PATCH", `${level}/characters/${id}`, { ...body, expectedRevision: (await read(level, id)).revision });
/** Ask what is refused, and hold that nothing was written. */
const refused = async (method: Method, url: string, body: object, who: Who = "person") => {
  const all = () => (readdirSync(root, { recursive: true }) as string[]).filter((path) => !/(^|\/)\.(locks|cache)(\/|$)/.test(path)).sort().map((path) => {
    const stat = lstatSync(at(path));
    return [path, stat.ino, stat.isFile() ? readFileSync(at(path), "base64") : null];
  });
  const before = all();
  const answer = await ask(who, method, url, body);
  held("CharacterRefusal", answer.body);
  expect(all()).toEqual(before);
  return { status: answer.status, error: answer.body.error, details: answer.body.details, message: answer.body.message as string };
};
/** Have what a killed process held lapse, as it does by itself after 30 seconds: nothing here waits for a clock. */
const lapse = () => {
  for (const name of readdirSync(root, { recursive: true }) as string[]) {
    if (name.endsWith(".lock")) put(name, JSON.stringify({ ...JSON.parse(text(name)), expiresAt: new Date(0).toISOString() }));
  }
};
/** Copy the seal in a process of its own that is killed at the point named: the signal it ended by. */
const killedCopy = ({ channel, series }: { channel: string; series: string }, revision: string, when: string) =>
  spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./character-copy-killed.worker.ts", import.meta.url)), root, channel, series, "seal", revision, when], { stdio: "inherit" }).signal;
const lines = (dir: string): any[] => (existsSync(at(dir, "journal/events.jsonl")) ? text(`${dir}/journal/events.jsonl`).trim().split("\n").map((line) => JSON.parse(line)) : []);

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  box = mkdtempSync(join(tmpdir(), "gw-characters-"));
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
  put("lessons/series/physics/series.md", "# Physics\n");
  mkdirSync(at("lessons/series/physics/episodes"));
  put("tide/film.yaml", "title: Tide\n");
  put("tide/scenes/shore/scene.yaml", "title: Shore\n");
  createCharacter(root, ["lessons"], { id: "fox", name: "Fox", summary: "A fox", voice: { profile: "low", note: "hoarse" }, tags: ["animal"] });
  updateCharacter(root, ["lessons"], "fox", { form: { id: "rig", medium: "rig-3d", title: "Clay" } });
  for (const version of ["v1", "v2"]) {
    put(`lessons/characters/fox/forms/rig/${version}/a.glb`, version);
    releaseForm(root, ["lessons"], "fox", { form: "rig", release: version, entry: "a.glb" });
  }
});
afterAll(async () => {
  await gateway.stop?.();
  await gateway.app.close();
  rmSync(box, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = savedRoot;
});

describe.each([["a channel", CHANNEL], ["a series", SERIES], ["a film", FILM], ["a film's scene", SCENE]])("%s", (_what, level) => {
  const dir = DIRS[level]!;
  const file = "characters/owl/character.yaml";

  it("makes a character, changes it, and puts back an earlier one by the revisions' route", async () => {
    const likeness = { of: "A teacher who agreed", permission: "Signed release, 2026" };
    const made = await done("POST", `${level}/characters`, { id: "owl", name: "Owl", summary: "Who explains", nature: "an owl", voice: "low", likeness, tags: ["bird"], identity: "Never blinks." });
    expect(made).toMatchObject({ id: "owl", state: "usable", status: "draft", name: "Owl", voice: "low", likeness, tags: ["bird"], forms: [], hides: null });
    expect(made.documents.map(({ as }) => as)).toEqual(["identity", "backstory", "performance"]);
    expect(text(`${dir}/characters/owl/character.md`)).toBe("# Owl\n\nNever blinks.\n");
    const first = text(`${dir}/${file}`);
    expect(made.revision).toBe(revisionOf(Buffer.from(first)));

    expect(await change(level, "owl", { name: "Old owl", summary: null, status: "ready", voice: null, tags: [] })).toMatchObject({ name: "Old owl", summary: null, nature: "an owl", status: "ready", voice: null, likeness, tags: [] });
    const { body } = await ask("person", "GET", `${level}/revisions?path=${file}`);
    expect(body.revisions).toHaveLength(1);
    const back = await ask("person", "POST", `${level}/revisions/restore`, { path: file, id: body.revisions[0].id, expectedRevision: (await read(level, "owl")).revision });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(text(`${dir}/${file}`)).toBe(first);
    expect(await read(level, "owl")).toEqual(made);
  });

  it("says each change once in its history, a person's, and undoes a making whole", async () => {
    const step = "run_01KCAW2Q0000000000000000G1";
    await done("POST", `${level}/characters`, { id: "owl", name: "Owl" }, { "x-correlation-id": step });
    await change(level, "owl", { name: "Old owl" });
    await change(level, "owl", { name: "Old owl" }); // says the same: no line
    const said = lines(dir).filter(({ type }) => type === "file-changed");
    expect(said.map(({ actor, data }) => [actor, data.origin, data.path, data.fromNothing === true])).toEqual([
      ...["character.yaml", "character.md", "backstory.md", "performance.md"].map((name) => ["human", "human", `characters/owl/${name}`, true]),
      ["human", "human", file, false],
    ]);
    expect(said.map(({ correlationId }) => correlationId === step)).toEqual([true, true, true, true, false]);

    // Undone at the address of what has the journal: a film's and a scene's is their unit's.
    const address = level === FILM ? `${FILM}/series/_/episodes/_` : level === SCENE ? `${SCENE}/episodes/_` : level;
    for (const { correlationId } of [said[4], said[0]]) {
      const undone = await ask("person", "POST", `${address}/generations/undo`, { step: correlationId });
      expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    }
    expect(await read(level, "owl")).toBeUndefined();
    expect((readdirSync(at(dir, "characters"), { recursive: true }) as string[]).filter((name) => name.startsWith("owl/"))).toEqual([]);
  });

  it("that would say the same leaves the file as a person wrote it", async () => {
    await done("POST", `${level}/characters`, { id: "owl", name: "Owl" });
    put(`${dir}/${file}`, `# written by hand\n${text(`${dir}/${file}`)}`);
    const before = text(`${dir}/${file}`);
    expect((await change(level, "owl", { name: "Owl", summary: null })).revision).toBe(revisionOf(Buffer.from(before)));
    expect(text(`${dir}/${file}`)).toBe(before);
  });
});

describe("a character made", () => {
  it("never overwrites: an id that is taken is refused, whatever is there, and a text that is there stays", async () => {
    expect(await refused("POST", `${CHANNEL}/characters`, { id: "fox", name: "Another" })).toMatchObject({ status: 409, error: "character-exists" });
    put("lessons/characters/owl/character.yaml", "not: a character\n");
    expect(await refused("POST", `${CHANNEL}/characters`, { id: "owl", name: "Owl" })).toMatchObject({ status: 409, error: "character-exists" });
    put("lessons/characters/wren/character.md", "written before");
    await done("POST", `${CHANNEL}/characters`, { id: "wren", name: "Wren", identity: "another" });
    expect(text("lessons/characters/wren/character.md")).toBe("written before");
  });

  it("is refused where a file is in the way of its folder", async () => {
    for (const [place, status, error] of [["tide/characters", 422, "not-read"], ["tide/characters/owl", 409, "character-exists"]] as const) {
      put(place, "a file");
      expect(await refused("POST", `${FILM}/characters`, { id: "owl", name: "Owl" }), place).toMatchObject({ status, error });
      rmSync(at("tide/characters"), { recursive: true });
      mkdirSync(dirname(at(place)), { recursive: true });
      execFileSync("mkfifo", [at(place)]);
      const answer = await ask("person", "POST", `${FILM}/characters`, { id: "owl", name: "Owl" });
      expect([answer.status, answer.body.error], `a pipe at ${place}`).toEqual([status, error]);
      held("CharacterRefusal", answer.body);
      expect(lstatSync(at(place)).isFIFO()).toBe(true);
      rmSync(at("tide/characters"), { recursive: true });
    }
  });

  it("asked by two at once is made by one", async () => {
    const both = await Promise.all(["One", "Two"].map((name) => ask("person", "POST", `${CHANNEL}/characters`, { id: "owl", name })));
    expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect((await read(CHANNEL, "owl")).name).toBe(both.find(({ status }) => status === 201)!.body.character.name);
  });

  it("in a series with an id of the channel's hides that one, which is left as it is", async () => {
    const before = text(FOX);
    const made = await done("POST", `${SERIES}/characters`, { id: "fox", name: "The series' fox" });
    expect(made.hides).toEqual({ at: { level: "channel", channel: "lessons" }, path: "characters/fox" });
    expect((await read(CHANNEL, "fox")).name).toBe("Fox");
    expect(text(FOX)).toBe(before);
  });

  it("is refused by a name that is none, with a likeness nobody permitted, and with what it does not take", async () => {
    for (const body of [{ id: "../fox", name: "x" }, { id: "lessons/fox", name: "x" }, { id: "owl" }, { id: "owl", name: "" }, { id: "owl", name: "Owl", likeness: { of: "Somebody" } }, { id: "owl", name: "Owl", forms: [] }]) {
      expect(await refused("POST", `${CHANNEL}/characters`, body), JSON.stringify(body)).toMatchObject({ status: 400, error: "BAD_REQUEST" });
    }
    expect(await refused("POST", "/api/channels/nobody/characters", { id: "owl", name: "Owl" })).toMatchObject({ status: 404, error: "CHANNEL_NOT_FOUND" });
  });
});

describe("a character changed", () => {
  it("goes to an earlier release and back for the next casting, and leaves the roles that are cast", async () => {
    await castRole(root, { channel: "lessons", series: "physics" }, { role: "guide", character: "fox" });
    const cast = text("lessons/series/physics/cast.yaml");
    const now = await change(CHANNEL, "fox", { form: { id: "rig", title: "In clay", description: "Worn outdoors", current: "v1" }, defaultForm: "rig", status: "retired" });
    expect(now).toMatchObject({ status: "retired", forms: [{ id: "rig", medium: "rig-3d", title: "In clay", description: "Worn outdoors", isDefault: true, current: "v1" }] });
    expect(now.forms[0]!.releases.map(({ id, current }) => [id, current])).toEqual([["v1", true], ["v2", false]]);
    // Retired, it stays cast where it was, in the release that was pinned.
    expect(text("lessons/series/physics/cast.yaml")).toBe(cast);
    const { body } = await ask("person", "GET", `${SERIES}/cast`);
    expect(body.roles[0]).toMatchObject({ role: "guide", state: "behind", pinned: { release: "v2" }, current: "v1" });
    expect((await change(CHANNEL, "fox", { form: { id: "rig", title: null, current: "v2" } })).forms[0]).toMatchObject({ title: null, description: "Worn outdoors", current: "v2" });
  });

  it("keeps what is not named, what else its voice says, and what a person wrote in its metadata", async () => {
    put(FOX, `${text(FOX)}metadata:\n  mood: &m { is: calm }\n  again: *m\n`);
    expect(await change(CHANNEL, "fox", { voice: "gruff" })).toMatchObject({ voice: "gruff", summary: "A fox", tags: ["animal"] });
    expect(text(FOX)).toMatch(/voice:\n {2}profile: gruff\n {2}note: hoarse/);
    expect(text(FOX)).toMatch(/mood: &\w+\n {4}is: calm\n {2}again: \*\w+/);
    await change(CHANNEL, "fox", { voice: null });
    expect(text(FOX)).toMatch(/voice:\n {2}note: hoarse/);
  });

  it("of two windows, the second is refused with the revision there is, and its own again passes", async () => {
    const { revision } = await read(CHANNEL, "fox");
    await change(CHANNEL, "fox", { name: "First" });
    const now = (await read(CHANNEL, "fox")).revision;
    expect(await refused("PATCH", `${CHANNEL}/characters/fox`, { name: "Second", expectedRevision: revision })).toMatchObject({ status: 409, error: "CONFLICT", details: { path: "characters/fox/character.yaml", expectedRevision: revision, currentRevision: now } });
    await done("PATCH", `${CHANNEL}/characters/fox`, { name: "Second", expectedRevision: now });
    const at = (await read(CHANNEL, "fox")).revision;
    const both = await Promise.all(["Third", "Fourth"].map((name) => ask("person", "PATCH", `${CHANNEL}/characters/fox`, { name, expectedRevision: at })));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it("is the level's own: the channel's is not changed from a series, nor is one that is not there", async () => {
    const expectedRevision = (await read(CHANNEL, "fox")).revision;
    const above = await refused("PATCH", `${SERIES}/characters/fox`, { name: "x", expectedRevision });
    expect(above).toMatchObject({ status: 404, error: "no-character" });
    expect(above.message).toContain("of the level above");
    expect((await refused("PATCH", `${CHANNEL}/characters/nobody`, { name: "x", expectedRevision })).message).not.toContain("above");
    for (const [id, error] of [["Fox", "bad-slug"], ["tide%2Ffox", "BAD_REQUEST"], ["..%2Ffox", "BAD_REQUEST"]]) expect(await refused("PATCH", `${CHANNEL}/characters/${id}`, { name: "x", expectedRevision }), id).toMatchObject({ status: 400, error });
  });

  it("is refused where the result would not hold, and with what a person does not write", async () => {
    const expectedRevision = (await read(CHANNEL, "fox")).revision;
    const ask = (body: object) => refused("PATCH", `${CHANNEL}/characters/fox`, { ...body, expectedRevision });
    expect(await ask({ form: { id: "rig", current: "v9" } })).toMatchObject({ status: 422, error: "invalid-character", details: { problems: [{ code: "unknown-release" }] } });
    expect(await ask({ defaultForm: "statue" })).toMatchObject({ status: 422, error: "invalid-character" });
    expect(await ask({ form: { id: "statue", title: "x" } })).toMatchObject({ status: 422, error: "no-form" });
    for (const body of [{ id: "owl" }, { name: null }, { likeness: { of: "Somebody" } }, { form: { id: "rig", releases: [] } }, { form: { id: "rig", can: {} } }, { status: "approved" }]) {
      expect(await ask(body), JSON.stringify(body)).toMatchObject({ status: 400, error: "BAD_REQUEST" });
    }
    expect(await refused("PATCH", `${CHANNEL}/characters/fox`, { name: "x" })).toMatchObject({ status: 400 });
  });

  it("leaves as it is a character.yaml that is not one, one with a byte that is no text's, and one that is too long", async () => {
    const good = text(FOX);
    for (const [content, status, error] of [["name: [", 422, "invalid-character"], ["kind: Cast\n", 422, "invalid-character"], [Buffer.concat([Buffer.from(`${good}# `), Buffer.from([0xff]), Buffer.from("\n")]), 422, "not-read"], [`${good}# ${"x".repeat(300_000)}\n`, 422, "not-read"]] as const) {
      put(FOX, content);
      const expectedRevision = revisionOf(readFileSync(at(FOX)));
      expect(await refused("PATCH", `${CHANNEL}/characters/fox`, { name: "x", expectedRevision })).toMatchObject({ status, error });
    }
  });

  it("goes through no link: the record, its folder or the folder of them all", async () => {
    const expectedRevision = (await read(CHANNEL, "fox")).revision;
    for (const linked of [FOX, "lessons/characters/fox", "lessons/characters"]) {
      const kept = join(box, "elsewhere");
      renameSync(at(linked), kept);
      symlinkSync(kept, at(linked));
      const before = readdirSync(box);
      expect(await refused("PATCH", `${CHANNEL}/characters/fox`, { name: "x", expectedRevision }), linked).toMatchObject({ status: 422, error: "not-read", details: { problem: { code: "link" } } });
      const made = await refused("POST", `${CHANNEL}/characters`, { id: linked.endsWith("characters") ? "owl" : "fox", name: "x" });
      expect([made.status, made.error], linked).toEqual([422, "link"]);
      expect(readdirSync(box)).toEqual(before);
      rmSync(at(linked));
      renameSync(kept, at(linked));
    }
  });
});

describe.each([["a series, of its channel's", SERIES, CHANNEL, { level: "channel", channel: "lessons" }], ["a film's scene, of its film's", SCENE, FILM, { level: "film", channel: "tide" }]])("a copy of a character in %s", (_what, level, above, at_) => {
  const [dir, from] = [DIRS[level]!, DIRS[above]!];
  const owner = [from] as const;
  const production = { channel: from, series: dir.split("/").at(-1)! };
  const files = (folder: string) => Object.fromEntries((readdirSync(at(folder), { recursive: true }) as string[]).filter((name) => lstatSync(at(folder, name)).isFile()).sort().map((name) => [name, readFileSync(at(folder, name), "base64")]));
  const copy = async () => done("POST", `${level}/characters/seal/copy`, { expectedRevision: (await read(above, "seal")).revision });
  const refusedCopy = (expectedRevision: string | null) => refused("POST", `${level}/characters/seal/copy`, { expectedRevision });

  beforeEach(() => {
    createCharacter(root, owner, { id: "seal", name: "Seal", voice: { profile: "low" } });
    updateCharacter(root, owner, "seal", { form: { id: "rig", medium: "rig-3d" } });
    for (const version of ["v1", "v2"]) {
      put(`${from}/characters/seal/forms/rig/${version}/rig.glb`, version);
      put(`${from}/characters/seal/forms/rig/${version}/clips/walk.glb`, `${version} walks`);
      releaseForm(root, owner, "seal", { form: "rig", release: version, entry: "rig.glb" });
    }
  });

  it("is the whole of it, hides the other, and leaves a role in the release it pinned", async () => {
    await castRole(root, production, { role: "guide", character: "seal", release: "v1" });
    const cast = text(`${dir}/cast.yaml`);
    const source = files(`${from}/characters/seal`);
    const made = await copy();
    expect(made.hides).toEqual({ at: at_, path: "characters/seal" });
    expect(files(`${dir}/characters/seal`)).toEqual(source);
    expect(files(`${from}/characters/seal`)).toEqual(source);
    expect(text(`${dir}/cast.yaml`)).toBe(cast);
    const role = async () => (await ask("person", "GET", `${level}/cast`)).body.roles[0];
    expect(await role()).toMatchObject({ state: "behind", pinned: { release: "v1" }, found: { at: made.at } });
    // What is changed after in one does not arrive in the other.
    await change(above, "seal", { name: "The other", form: { id: "rig", current: "v1" } });
    await change(level, "seal", { voice: "gruff" });
    expect([(await read(level, "seal")).name, (await read(level, "seal")).voice, (await read(above, "seal")).voice]).toEqual(["Seal", "gruff", "low"]);
    expect(await role()).toMatchObject({ state: "behind", current: "v2" });
  });

  it("is one step of the level's history, which says what it is a copy of, and is undone whole", async () => {
    const { revision } = await read(above, "seal");
    await copy();
    const said = lines(dir).filter(({ type }) => type === "file-changed");
    expect(said.map(({ data }) => data.path).sort()).toEqual(Object.keys(files(`${from}/characters/seal`)).map((name) => `characters/seal/${name}`).sort());
    expect(new Set(said.map(({ correlationId }) => correlationId)).size).toBe(1);
    expect(said.every(({ actor, data }) => actor === "human" && data.fromNothing === true)).toBe(true);
    expect(said.filter(({ data }) => data.copiedFrom).map(({ data }) => [data.path, data.copiedFrom])).toEqual([["characters/seal/character.yaml", { channel: from, path: "characters/seal/character.yaml", revision }]]);
    const url = level === SCENE ? "/api/channels/tide/series/shore/episodes/_" : level;
    const undone = await ask("person", "POST", `${url}/generations/undo`, { step: said[0].correlationId });
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect((await read(level, "seal")).at).toEqual(at_);
    // And one is made again where it was.
    await copy();
  });

  it("never overwrites, and is made once when it is asked twice at once", async () => {
    const { revision } = await read(above, "seal");
    const both = await Promise.all([1, 2].map(() => ask("person", "POST", `${level}/characters/seal/copy`, { expectedRevision: revision })));
    expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await refusedCopy(revision)).toMatchObject({ status: 409, error: "character-exists" });
    rmSync(at(`${dir}/characters/seal`), { recursive: true });
    put(`${dir}/characters/seal/notes.md`, "somebody's");
    expect(await refusedCopy(revision)).toMatchObject({ status: 409, error: "character-exists" });
  });

  it("is refused, and leaves nothing, of one that moved on, is not there, or is not one", async () => {
    const { revision } = await read(above, "seal");
    await change(above, "seal", { name: "Old seal" });
    const now = (await read(above, "seal")).revision;
    expect(await refusedCopy(revision)).toMatchObject({ status: 409, error: "CONFLICT", details: { currentRevision: now } });
    expect(await refused("POST", `${level}/characters/nobody/copy`, { expectedRevision: now })).toMatchObject({ status: 404, error: "no-character" });
    expect(await refusedCopy(null)).toMatchObject({ status: 400 });
    expect(await refused("POST", `${level}/characters/seal/copy`, { expectedRevision: now }, "agent")).toMatchObject({ status: 403, error: "OPERATOR_REQUIRED" });
    put(`${from}/characters/seal/character.yaml`, "kind: Cast\n");
    expect(await refusedCopy(revisionOf(Buffer.from("kind: Cast\n")))).toMatchObject({ status: 422, error: "invalid-character" });
  });

  it("is refused, and leaves nothing, where a release is not what was released, is not there, or is behind a link", async () => {
    const { revision } = await read(above, "seal");
    const clip = `${from}/characters/seal/forms/rig/v2/clips/walk.glb`;
    put(clip, "another walk");
    expect(await refusedCopy(revision)).toMatchObject({ status: 422, error: "release-changed", message: expect.stringContaining('"v2"') });
    put(clip, "v2 walks");
    put("tide/kept.glb", "v2 walks");
    rmSync(at(clip));
    symlinkSync(at("tide/kept.glb"), at(clip));
    expect(await refusedCopy(revision)).toMatchObject({ status: 422, error: "not-read" });
    rmSync(at(`${from}/characters/seal/forms/rig/v2`), { recursive: true });
    expect(await refusedCopy(revision)).toMatchObject({ status: 422, error: "release-changed" });
    expect(readdirSync(at(dir)).filter((name) => name === ".making")).toEqual([]);
  });

  it("is refused, with why, where the level's characters are on another disk than the level", async () => {
    const { revision } = await read(above, "seal");
    mkdirSync(at(dir, "characters"), { recursive: true });
    const { renameSync: rename } = fs;
    fs.renameSync = (source, to) => {
      if (String(to).endsWith(join("characters", "seal"))) throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
      rename(source, to);
    };
    syncBuiltinESMExports();
    try {
      expect(await refusedCopy(revision)).toMatchObject({ status: 422, error: "other-disk" });
    } finally {
      fs.renameSync = rename;
      syncBuiltinESMExports();
    }
    await copy();
  });

  it.each(["copying", "placing"])("whose process is killed as it is %s is not there at all, and what was made aside goes with the next", { timeout: 60_000 }, async (when) => {
    const { revision } = await read(above, "seal");
    const before = await read(level, "seal");
    expect(killedCopy(production, revision!, when)).toBe("SIGKILL");
    expect(readdirSync(at(dir, ".making")).length).toBeGreaterThan(0);
    // The level sees what it saw, by every road: no name of the copy is anywhere but aside, and no line says it.
    expect(await read(level, "seal")).toEqual(before);
    expect(existsSync(at(dir, "characters/seal"))).toBe(false);
    expect(JSON.stringify((await ask("person", "GET", `${level}/files?recursive=true`)).body)).not.toContain("making");
    expect(lines(dir).filter(({ type }) => type === "file-changed")).toEqual([]);
    lapse();
    await copy();
    expect(files(`${dir}/characters/seal`)).toEqual(files(`${from}/characters/seal`));
    expect(existsSync(at(dir, ".making"))).toBe(false);
  });

  it("whose process is killed once it has its place is there whole, and the history does not say it", { timeout: 60_000 }, async () => {
    const { revision } = await read(above, "seal");
    expect(killedCopy(production, revision!, "placed")).toBe("SIGKILL");
    expect(files(`${dir}/characters/seal`)).toEqual(files(`${from}/characters/seal`));
    expect((await read(level, "seal")).hides).toEqual({ at: at_, path: "characters/seal" });
    expect(lines(dir).filter(({ type }) => type === "file-changed")).toEqual([]);
    // It is a character like another from then on.
    lapse();
    expect((await change(level, "seal", { name: "The series' seal" })).name).toBe("The series' seal");
  });

  /** Do `then` once, as soon as the file of the other that ends so is copied, or `first`, before it is. */
  const during = async <T>(ending: string, { first, then }: { first?: () => void; then?: () => void }, work: () => Promise<T>): Promise<T> => {
    const { copyFile } = fsp;
    let times = 0;
    fsp.copyFile = async (...args: Parameters<typeof copyFile>) => {
      const isIt = String(args[0]).endsWith(ending) && (times += 1) === 1;
      if (isIt) first?.();
      await copyFile(...args);
      if (isIt) then?.();
    };
    syncBuiltinESMExports();
    try {
      return await work();
    } finally {
      fsp.copyFile = copyFile;
      syncBuiltinESMExports();
      expect(times).toBe(1);
    }
  };
  const nothingCopied = () => expect([".making", "characters/seal"].filter((name) => existsSync(at(dir, name)))).toEqual([]);
  const record = `${from}/characters/seal/character.yaml`;

  it("is refused, and leaves nothing, of one that is changed while it is copied, for good or only as its record is read", async () => {
    const { revision } = await read(above, "seal");
    const before = text(record);
    const other = before.replace("name: Seal", "name: Another");
    const change = () => put(record, other);
    const back = () => put(record, before);
    const asked = () => ask("person", "POST", `${level}/characters/seal/copy`, { expectedRevision: revision });
    for (const [ending, on] of [["v1/rig.glb", { then: change }], ["character.yaml", { first: change, then: back }]] as const) {
      const { status, body } = await during(ending, on, asked);
      expect([status, body.error, body.details], `${ending} ${JSON.stringify(body)}`).toEqual([409, "CONFLICT", { path: "characters/seal/character.yaml", expectedRevision: revision, currentRevision: revisionOf(Buffer.from(other)) }]);
      nothingCopied();
      back();
    }
    await copy();
  });

  it("has the files its record names, its voice's sound and what permits its likeness among them; one that is a link is refused, and so is one there is no room to compare", async () => {
    put(record, `${text(record).replace("voice:", "voice:\n  motif: sounds/motif.wav")}likeness:\n  of: A teacher who agreed\n  permission: Signed\n  evidence: papers/release.pdf\n`);
    put(`${from}/characters/seal/sounds/motif.wav`, "a sound");
    put(`${from}/characters/seal/papers/release.pdf`, "a paper");
    const { revision } = await read(above, "seal");
    for (const name of ["character.md", "sounds/motif.wav", "papers/release.pdf"]) {
      const file = at(from, "characters/seal", name);
      const was = readFileSync(file);
      rmSync(file);
      put("tide/kept.md", was);
      symlinkSync(at("tide/kept.md"), file);
      const { status, error, message } = await refusedCopy(revision);
      expect([status, error, message], name).toEqual([422, "not-read", expect.stringMatching(/symbolic link.*Nothing was copied$/)]);
      nothingCopied();
      rmSync(file);
      // As long as three gigabytes, and none of the disk's.
      put(`${from}/characters/seal/${name}`, "");
      truncateSync(file, 3 * 1024 ** 3);
      const answer = await ask("person", "POST", `${level}/characters/seal/copy`, { expectedRevision: revision });
      expect([answer.status, answer.body.error], name).toEqual([422, "not-read"]);
      nothingCopied();
      rmSync(file);
      put(`${from}/characters/seal/${name}`, was);
    }
    await copy();
    expect(files(`${dir}/characters/seal`)).toEqual(files(`${from}/characters/seal`));
  });

  it("is refused where a file, or a link, is in the way of its folder, or of the one it is made aside in", async () => {
    const { revision } = await read(above, "seal");
    put(`${dir}/characters`, "a file");
    expect(await refusedCopy(revision)).toMatchObject({ status: 422, error: "not-read", details: { problem: { code: "not-regular", path: "characters" } } });
    rmSync(at(dir, "characters"));
    put(`${dir}/.making`, "a file");
    expect(await refusedCopy(revision)).toMatchObject({ status: 409, error: "ENGINE_FOLDER" });
    rmSync(at(dir, ".making"));
    mkdirSync(join(box, "elsewhere"));
    symlinkSync(join(box, "elsewhere"), at(dir, ".making"));
    expect(await refusedCopy(revision)).toMatchObject({ status: 409, error: "ENGINE_FOLDER" });
    rmSync(at(dir, ".making"));
    await copy();
  });

  it("goes through no link in the level it is made in", async () => {
    const { revision } = await read(above, "seal");
    mkdirSync(join(box, "elsewhere"));
    symlinkSync(join(box, "elsewhere"), at(`${dir}/characters`));
    expect(await refusedCopy(revision)).toMatchObject({ status: 422, error: "not-read" });
    expect(readdirSync(join(box, "elsewhere"))).toEqual([]);
  });
});

it("a channel and a film have no level above them to copy a character from", async () => {
  const { revision } = await read(CHANNEL, "fox");
  createCharacter(root, ["tide"], { id: "fox", name: "Fox" });
  for (const url of [`${CHANNEL}/series/_`, `${FILM}/series/_`]) expect(await refused("POST", `${url}/characters/fox/copy`, { expectedRevision: revision }), url).toMatchObject({ status: 400, error: "BAD_REQUEST" });
});

it("the agent's credential makes and changes no character here", async () => {
  const expectedRevision = (await read(CHANNEL, "fox")).revision;
  for (const level of Object.keys(DIRS)) {
    expect(await refused("POST", `${level}/characters`, { id: "owl", name: "Owl" }, "agent"), level).toMatchObject({ status: 403, error: "OPERATOR_REQUIRED" });
    expect(await refused("PATCH", `${level}/characters/fox`, { name: "x", expectedRevision }, "agent"), level).toMatchObject({ status: 403, error: "OPERATOR_REQUIRED" });
  }
});

describe("character.yaml, by the routes of files", () => {
  const content = () => Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).filter((path) => !/(^|\/)(\.\w+|journal)(\/|$)/.test(path) && lstatSync(at(path)).isFile()).map((path) => [path, text(path)]));

  it.each([["a channel's", CHANNEL, "", CHANNEL], ["a series'", SERIES, "", SERIES], ["a series', by its channel's", CHANNEL, "series/physics/", SERIES], ["a film's", FILM, "", FILM], ["a scene's, by its film's", FILM, "scenes/shore/", SCENE]])("%s route: not the agent's to write, make, move, delete or restore; a person's to do all", async (_what, route, inside, level) => {
    await done("POST", `${level}/characters`, { id: "owl", name: "Owl" });
    await change(level, "owl", { name: "Old owl" });
    const folder = `${inside}characters/owl`, path = `${folder}/character.yaml`;
    put(`${DIRS[level]}/drafts/owl/character.yaml`, "x");
    const [{ id }] = (await ask("person", "GET", `${route}/revisions?path=${path}`)).body.revisions;
    const asks: [Method | "DELETE", string, object?][] = [
      ["PUT", `${route}/files`, { path, content: "x" }], ["POST", `${route}/revisions/restore`, { path, id }], ["POST", `${route}/files`, { path: `${inside}characters/new/character.yaml`, content: "x" }],
      ["POST", `${route}/move`, { from: `${inside}drafts/owl`, to: `${inside}characters/wren` }], ["POST", `${route}/move`, { from: path, to: `${inside}aside.yaml` }], ["POST", `${route}/move`, { from: folder, to: `${inside}aside` }],
      ["POST", `${route}/move`, { from: `${inside}characters`, to: `${inside}people` }], ["DELETE", `${route}/files?path=${path}`], ["DELETE", `${route}/files?path=${folder}&recursive=true`],
    ];
    const before = content();
    for (const [method, url, body] of asks) {
      const { status, body: said } = await ask("agent", method as Method, url, body);
      expect([status, said.error], `${method} ${url} ${JSON.stringify(body)}`).toEqual([403, "operator"]);
    }
    expect(content()).toEqual(before);
    // Its texts, and a form's files before they are released, are the agent's to write.
    for (const file of ["character.md", "forms/rig/v9/a.txt"]) expect((await ask("agent", "PUT", `${route}/files`, { path: `${folder}/${file}`, content: "y" })).status, file).toBe(200);
    for (const [method, url, body] of asks.slice(0, 4)) expect((await ask("person", method as Method, url, body)).status, url).toBeLessThan(300);
    expect((await ask("person", "POST", asks[5]![1], asks[5]![2])).status).toBe(200);
  });

  describe.each([["a channel", CHANNEL], ["a series", SERIES], ["a film", FILM], ["a film's scene", SCENE]])("kept elsewhere through a link, of %s", (_what, level) => {
    const dir = DIRS[level]!, project = dir.split("/")[0]!, top = `/api/channels/${project}`;
    it.each([["its record", "characters/owl/character.yaml"], ["its folder", "characters/owl"], ["the folder of them all", "characters"]])("the link at %s: not the agent's to write, make, upload onto, restore, move or delete, and a person's to do all", async (_where, below) => {
      await done("POST", `${level}/characters`, { id: "owl", name: "Owl" });
      await change(level, "owl", { name: "Old owl" });
      const kept = `kept${below.endsWith(".yaml") ? "/character.yaml" : ""}`;
      mkdirSync(at(project, "kept"), { recursive: true });
      if (!below.endsWith(".yaml")) rmSync(at(project, "kept"), { recursive: true });
      renameSync(at(dir, below), at(project, kept));
      symlinkSync(at(project, kept), at(dir, below));
      // The file by the path it has where it is kept: no name of a character's.
      const path = `${kept}${"characters/owl/character.yaml".slice(below.length)}`;
      const folder = below.endsWith(".yaml") ? path : path.replace(/\/character\.yaml$/, "");
      const upload = async (who: Who) => {
        const body = `--b\r\ncontent-disposition: form-data; name="dir"\r\n\r\n${dirname(path)}\r\n--b\r\ncontent-disposition: form-data; name="file"; filename="character.yaml"\r\ncontent-type: text/plain\r\n\r\nuploaded\r\n--b--\r\n`;
        const answer = await gateway.app.inject({ method: "POST", url: `${top}/upload`, headers: { authorization: `Bearer ${tokens[who]}`, "content-type": "multipart/form-data; boundary=b" }, payload: body });
        return { status: answer.statusCode, body: answer.json() };
      };
      expect((await ask("person", "PUT", `${top}/files`, { path, content: "one" })).status).toBe(200);
      expect((await ask("person", "PUT", `${top}/files`, { path, content: "two" })).status).toBe(200);
      const [{ id }] = (await ask("person", "GET", `${top}/revisions?path=${path}`)).body.revisions;
      const asks: [string, (who: Who) => Promise<{ status: number; body: any }>][] = [
        ["write", (who) => ask(who, "PUT", `${top}/files`, { path, content: "three" })],
        ["restore", (who) => ask(who, "POST", `${top}/revisions/restore`, { path, id })],
        ["upload", upload],
        ["move", (who) => ask(who, "POST", `${top}/move`, { from: path, to: "aside.yaml" })],
        ["move its folder", (who) => ask(who, "POST", `${top}/move`, { from: folder, to: "aside" })],
        ["delete", (who) => ask(who, "DELETE" as Method, `${top}/files?path=${path}`)],
      ];
      const before = content();
      for (const [what, act] of asks) {
        const { status, body } = await act("agent");
        expect([status, body.error], what).toEqual([403, "operator"]);
      }
      expect(content()).toEqual(before);
      for (const [what, act] of asks.filter(([name]) => !name.startsWith("move"))) expect((await act("person")).status, what).toBeLessThan(300);
      // Gone, it is not the agent's to make again where the link leads; and it is a person's.
      const make = (who: Who) => ask(who, "POST", `${top}/files`, { path, content: "made" });
      expect((await make("agent")).status).toBe(403);
      expect((await make("person")).status).toBeLessThan(300);
      expect((await asks.find(([name]) => name === "move")![1]("person")).status).toBe(200);
    });
  });

  it("goes with a series that the agent renames or sets aside, and is brought back by a person", async () => {
    await done("POST", `${SERIES}/characters`, { id: "owl", name: "Owl" });
    const move = async (who: Who, from: string, to: string) => (await ask(who, "POST", `${CHANNEL}/move`, { from, to })).status;
    expect(await move("agent", "series/physics", "series/optics")).toBe(200);
    expect(await move("agent", "series/optics", "aside")).toBe(200);
    expect(await move("agent", "aside", "series/physics")).toBe(403);
    expect(await move("person", "aside", "series/physics")).toBe(200);
    expect((await read(SERIES, "owl")).name).toBe("Owl");
  });
});
