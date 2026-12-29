// PUT and DELETE {level}/cast/:role (ADR-0129): a person gives a role, moves it
// to another release and back, or takes it out, by the functions the agent's
// tool casts with; what is replaced is kept, and put back by the revisions'
// route. And cast.yaml by the file routes: a person's, refused to the agent.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { castRole, createCharacter, releaseForm, updateCharacter, type NotReadWhy, type Owner } from "@studio/cast";
import { validateCharacterAnswer, type CharacterAnswer } from "@studio/contracts/src/character-answers.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import type { CastMember, CastRead } from "@studio/contracts/bindings/ts/character-answers.ts";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

/** Why the thread that writes a cast out gives it up, when a test has it do so; and how many it was asked. */
const writing = vi.hoisted(() => ({ fails: null as NotReadWhy | null, asked: 0 }));
vi.mock("@studio/cast", async (original) => {
  const real = await original<typeof import("@studio/cast")>();
  return { ...real, writeOut: async (...args: Parameters<typeof real.writeOut>) => {
    writing.asked += 1;
    if (writing.fails) throw new real.RecordNotRead(writing.fails);
    return real.writeOut(...args);
  } };
});

type Who = "agent" | "person";
type Method = "GET" | "POST" | "PUT" | "DELETE";
const savedRoot = process.env.AVG_LIBRARY_ROOT;
const SERIES = "/api/channels/lessons/series/physics", FILM = "/api/channels/tide", SCENE = `${FILM}/series/shore`;
const DIRS = { [SERIES]: "lessons/series/physics", [FILM]: "tide", [SCENE]: "tide/scenes/shore" } as Record<string, string>;
let gateway: GatewayInstance;
let box: string;
let root: string;
const tokens = { agent: "", person: "" };

const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const text = (file: string) => readFileSync(at(file), "utf-8");
const ask = async (who: Who, method: Method, url: string, payload?: object) => {
  const answer = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
  expect(answer.body).not.toContain(box);
  return { status: answer.statusCode, body: answer.json() };
};
const held = (definition: CharacterAnswer, body: unknown) => expect(validateCharacterAnswer(definition, body)).toEqual([]);
const read = async (level = SERIES): Promise<CastRead> => {
  const { status, body } = await ask("person", "GET", `${level}/cast`);
  expect(status).toBe(200);
  held("CastRead", body);
  return body;
};
/** Change a role as a person does, and hold what is answered: the role as the cast then says it, at the state the cast is then in. */
const give = async (role: string, change: object, level = SERIES): Promise<CastMember> => {
  const { status, body } = await ask("person", "PUT", `${level}/cast/${role}`, change);
  expect(status, JSON.stringify(body)).toBe(200);
  held("CastRoleChanged", body);
  const now = await read(level);
  expect([body.at, body.path, body.revision, body.role]).toEqual([now.at, now.path, now.revision, now.roles.find((one) => one.role === role)]);
  return body.role;
};
/** Ask what is refused, and hold that nothing was written. */
const refused = async (method: Method, url: string, change?: object, who: Who = "person") => {
  const all = () => (readdirSync(root, { recursive: true }) as string[]).filter((path) => !/(^|\/)\.(locks|cache)(\/|$)/.test(path)).sort().map((path) => {
    const stat = lstatSync(at(path));
    return [path, stat.ino, stat.isFile() ? readFileSync(at(path), "base64") : null];
  });
  const before = all();
  const { status, body } = await ask(who, method, url, change);
  held("CastRefusal", body);
  expect(all()).toEqual(before);
  return { status, error: body.error, details: body.details, message: body.message as string };
};

const release = (owner: Owner, id: string, form: string, version: string) => {
  put(join(...(owner.length === 2 ? [owner[0], "series", owner[1]] : [owner[0]]), "characters", id, "forms", form, version, "a.glb"), `${form} ${version}`);
  releaseForm(root, owner, id, { form, release: version, entry: "a.glb" });
};
const FOX = "lessons/characters/fox";

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  box = mkdtempSync(join(tmpdir(), "gw-cast-"));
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
  for (const owner of [["lessons"], ["tide"]] as const) {
    createCharacter(root, owner, { id: "fox", name: "Fox", voice: { profile: "low" } });
    updateCharacter(root, owner, "fox", { form: { id: "rig", medium: "rig-3d" } });
    release(owner, "fox", "rig", "v1");
    release(owner, "fox", "rig", "v2");
  }
});
afterAll(async () => {
  await gateway.stop?.();
  await gateway.app.close();
  rmSync(box, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = savedRoot;
});

describe.each([["a series", SERIES], ["a film", FILM], ["a film's scene", SCENE]])("%s", (_what, level) => {
  const file = `${DIRS[level]}/cast.yaml`;

  it("gives a role, moves it to v2 and back, and puts back an earlier cast by the revisions' route", async () => {
    const none = await read(level);
    expect([none.exists, none.revision]).toEqual([false, null]);
    const first = await give("guide", { character: "fox", form: "rig", release: "v1", name: "The guide", standing: "lead", voice: "gruff", note: "calm", expectedRevision: null }, level);
    expect(first).toMatchObject({ state: "behind", pinned: { form: "rig", release: "v1" }, current: "v2" });
    const texts = [text(file)];
    const { revision } = await read(level);
    expect(revision).toBe(revisionOf(Buffer.from(texts[0]!)));

    const kept = { name: "The guide", standing: "lead", voice: "gruff", note: "calm" };
    expect(await give("guide", { character: "fox", form: "rig", release: "v2", expectedRevision: revision }, level)).toMatchObject({ ...kept, state: "ready", pinned: { release: "v2" } });
    texts.push(text(file));
    expect(await give("guide", { character: "fox", form: "rig", release: "v1", expectedRevision: (await read(level)).revision }, level)).toMatchObject({ ...kept, state: "behind", pinned: { release: "v1" } });
    expect(text(file)).toBe(texts[0]);

    // Each cast that was replaced is kept, and v2's is put back.
    const { body } = await ask("person", "GET", `${level}/revisions?path=cast.yaml`);
    const versions = await Promise.all(body.revisions.map(async ({ id }: { id: string }) =>
      [id, (await gateway.app.inject({ url: `${level}/revisions?path=cast.yaml&id=${id}`, headers: { authorization: `Bearer ${tokens.person}` } })).body] as const));
    expect(versions.map(([, said]) => said).sort()).toEqual([...texts].sort());
    const [id] = versions.find(([, said]) => said === texts[1])!;
    const back = await ask("person", "POST", `${level}/revisions/restore`, { path: "cast.yaml", id, expectedRevision: (await read(level)).revision });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await read(level)).roles[0]).toMatchObject({ ...kept, pinned: { release: "v2" } });
  });

  it("each change is one line of its history, a person's", async () => {
    await give("guide", { character: "fox", expectedRevision: null }, level);
    await ask("person", "DELETE", `${level}/cast/guide?expectedRevision=${(await read(level)).revision}`);
    // What a client asks under one id is one step.
    const step = "run_01KCAW2Q0000000000000000G1";
    const asked = await gateway.app.inject({ method: "PUT", url: `${level}/cast/guide`, headers: { authorization: `Bearer ${tokens.person}`, "x-correlation-id": step }, payload: { character: "fox", expectedRevision: (await read(level)).revision } });
    expect(asked.statusCode).toBe(200);
    const lines = readFileSync(at(DIRS[level]!, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines.map(({ type, actor, data }) => [type, actor, data.path, data.origin, data.fromNothing === true])).toEqual([["file-changed", "human", "cast.yaml", "human", true], ["file-changed", "human", "cast.yaml", "human", false], ["file-changed", "human", "cast.yaml", "human", false]]);
    expect(lines.at(-1).correlationId).toBe(step);
  });
});

describe("a change of a cast", () => {
  it("of two windows, the second is refused with the revision there is, and its own again passes", async () => {
    await give("guide", { character: "fox", release: "v1", expectedRevision: null });
    const { revision } = await read();
    await give("guide", { character: "fox", release: "v2", expectedRevision: revision });
    const now = (await read()).revision;
    for (const [method, url, body] of [["PUT", `${SERIES}/cast/guide`, { character: "fox", release: "v1", expectedRevision: revision }], ["PUT", `${SERIES}/cast/guest`, { character: "fox", expectedRevision: null }], ["DELETE", `${SERIES}/cast/guide?expectedRevision=${revision}`, undefined]] as const) {
      expect(await refused(method, url, body), url).toMatchObject({ status: 409, error: "CONFLICT", details: { path: "cast.yaml", currentRevision: now } });
    }
    await give("guide", { character: "fox", release: "v1", expectedRevision: now });
    rmSync(at("lessons/series/physics/cast.yaml"));
    expect(await refused("PUT", `${SERIES}/cast/guide`, { character: "fox", expectedRevision: now })).toMatchObject({ status: 409, details: { currentRevision: null } });
  });

  it("asked by two at once is made by one", async () => {
    await give("guide", { character: "fox", release: "v1", expectedRevision: null });
    const { revision } = await read();
    const both = await Promise.all(["guest", "judge"].map((role) => ask("person", "PUT", `${SERIES}/cast/${role}`, { character: "fox", expectedRevision: revision })));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect((await read()).roles).toHaveLength(2);
  });

  it("leaves the others as they are, in their order, also one that holds another owner's character", async () => {
    const series = { channel: "lessons", series: "physics" };
    await castRole(root, series, { role: "guest", character: "tide/fox", release: "v1", note: "of the film" });
    await castRole(root, series, { role: "guide", character: "fox", release: "v1" });
    await castRole(root, series, { role: "judge", character: "fox" });
    const before = await read();
    await give("guide", { character: "fox", release: "v2", expectedRevision: before.revision });
    const after = await read();
    expect(after.roles.map(({ role }) => role)).toEqual(["guest", "guide", "judge"]);
    expect([after.roles[0], after.roles[2]]).toEqual([before.roles[0], before.roles[2]]);
  });

  it("gives name, voice and note anew, takes them away when empty, and one that says the same writes nothing", async () => {
    await give("guide", { character: "fox", name: "The guide", standing: "lead", voice: "gruff", note: "calm", expectedRevision: null });
    const said = await give("guide", { character: "fox", name: "", standing: "guest", voice: "", note: "loud", expectedRevision: (await read()).revision });
    expect(said).toMatchObject({ name: null, standing: "guest", voice: "low", note: "loud" });
    const file = lstatSync(at("lessons/series/physics/cast.yaml")).ino;
    await give("guide", { character: "fox", expectedRevision: (await read()).revision });
    expect(lstatSync(at("lessons/series/physics/cast.yaml")).ino).toBe(file);
  });

  it("casts the series' own character in place of the channel's of the same id", async () => {
    createCharacter(root, ["lessons", "physics"], { id: "fox", name: "Another fox" });
    expect(await give("guide", { character: "fox", expectedRevision: null })).toMatchObject({ state: "on-paper", found: { name: "Another fox", at: { level: "series" } } });
    expect(await refused("PUT", `${SERIES}/cast/guide`, { character: "fox", form: "rig", expectedRevision: (await read()).revision })).toMatchObject({ status: 422, error: "no-form" });
  });

  it("keeps the character a role holds when what GET said is sent back, another owner's too", async () => {
    for (const [level, production, character, owner] of [[FILM, { film: "tide" }, "lessons/fox", "channel"], [FILM, { film: "tide" }, "tide/fox", "film"], [SERIES, { channel: "lessons", series: "physics" }, "tide/fox", "film"]] as const) {
      await castRole(root, production, { role: "host", character, release: "v1" });
      const { revision, roles: [host] } = await read(level);
      expect(host).toMatchObject({ character, found: { at: { level: owner } } });
      expect(await give("host", { character: host!.character, release: "v2", expectedRevision: revision }, level)).toMatchObject({ character, found: { at: { level: owner } }, pinned: { release: "v2" } });
    }
    // A path that begins as this level's names another level's: a scene's is none the film sees.
    createCharacter(root, ["tide", "shore"], { id: "fox", name: "Shore's fox" });
    expect(await refused("PUT", `${FILM}/cast/guest`, { character: "tide/shore/fox", expectedRevision: (await read(FILM)).revision })).toMatchObject({ status: 400, error: "other-owner" });
    // Another role is not given to it: that is said, with what to send.
    const { revision } = await read();
    const answer = await refused("PUT", `${SERIES}/cast/guest`, { character: "tide/fox", expectedRevision: revision });
    expect(answer).toMatchObject({ status: 400, error: "other-owner" });
    expect(answer.message).toMatch(/"guest" does not hold tide\/fox.*by its id alone/);
    expect((await give("guest", { character: "lessons/fox", expectedRevision: revision })).found!.at.level).toBe("channel");
  });

  it("of a film's scene is of the scene's own cast: the film's role is given anew there, and is not taken out there", async () => {
    await castRole(root, { film: "tide" }, { role: "host", character: "lessons/fox", release: "v1", standing: "lead" });
    const film = text("tide/cast.yaml");
    const seen = await read(SCENE);
    expect([seen.exists, seen.revision, seen.roles.map(({ role, castAt }) => [role, castAt.level])]).toEqual([false, null, [["host", "film"]]]);
    const filmsOwn = { status: 404, error: "no-role", message: expect.stringMatching(/"host" is not cast by tide\/shore: it is of the film's cast \(tide\)/) };
    expect(await refused("DELETE", `${SCENE}/cast/host`)).toMatchObject(filmsOwn);
    expect(await refused("DELETE", `${SCENE}/cast/nobody`)).toMatchObject({ status: 400, error: "BAD_REQUEST" });

    // What the scene showed is sent back, for another release in this scene alone.
    expect(await give("host", { character: "lessons/fox", release: "v2", expectedRevision: null }, SCENE)).toMatchObject({ castAt: { level: "scene" }, character: "lessons/fox", pinned: { release: "v2" } });
    expect(text("tide/cast.yaml")).toBe(film);
    await give("guest", { character: "fox", expectedRevision: (await read(SCENE)).revision }, SCENE);
    expect((await ask("person", "DELETE", `${SCENE}/cast/host?expectedRevision=${(await read(SCENE)).revision}`)).status).toBe(200);
    const after = await read(SCENE);
    expect(after.roles.map(({ role, castAt }) => [role, castAt.level])).toEqual([["guest", "scene"], ["host", "film"]]);
    expect(await refused("DELETE", `${SCENE}/cast/host?expectedRevision=${after.revision}`)).toMatchObject(filmsOwn);
  });

  it("of a role of the film's at a scene starts from the film's: its name, standing, voice and note stay unless given anew", async () => {
    await castRole(root, { film: "tide" }, { role: "host", character: "fox", release: "v1", name: "The host", standing: "lead", voice: "gruff", note: "calm" });
    const film = text("tide/cast.yaml");
    expect(await give("host", { character: "fox", release: "v2", note: "wet", expectedRevision: null }, SCENE)).toMatchObject({ castAt: { level: "scene" }, name: "The host", standing: "lead", voice: "gruff", note: "wet" });
    // From then on it is the scene's: what is taken away there does not come back from the film.
    await give("host", { character: "fox", name: "", expectedRevision: (await read(SCENE)).revision }, SCENE);
    expect(await give("host", { character: "fox", expectedRevision: (await read(SCENE)).revision }, SCENE)).toMatchObject({ name: null, standing: "lead", note: "wet" });
    expect(text("tide/cast.yaml")).toBe(film);
  });

  it("begins bare at a scene while the film's cast has a byte that is no text's: nothing damaged is copied", async () => {
    await castRole(root, { film: "tide" }, { role: "host", character: "lessons/fox", name: "The host", note: "calm" });
    const [before, after] = text("tide/cast.yaml").split("calm");
    writeFileSync(at("tide/cast.yaml"), Buffer.concat([Buffer.from(`${before}cal`), Buffer.from([0xe9]), Buffer.from(after!)]));
    // Who holds it is known all the same.
    expect(await give("host", { character: "lessons/fox", expectedRevision: null }, SCENE)).toMatchObject({ character: "lessons/fox", name: null, note: null });
    expect(text("tide/scenes/shore/cast.yaml")).not.toContain("\ufffd");
  });

  it("by a bare id at a scene takes the scene's own character of that id, and by owner/id the film's", async () => {
    await castRole(root, { film: "tide" }, { role: "host", character: "fox" });
    createCharacter(root, ["tide", "shore"], { id: "fox", name: "Shore's fox" });
    expect((await read(SCENE)).roles[0]).toMatchObject({ character: "fox", found: { at: { level: "film" } } });
    expect(await give("host", { character: "fox", expectedRevision: null }, SCENE)).toMatchObject({ found: { name: "Shore's fox", at: { level: "scene" } } });
    expect(await give("host", { character: "tide/fox", expectedRevision: (await read(SCENE)).revision }, SCENE)).toMatchObject({ found: { name: "Fox", at: { level: "film" } } });
  });

  it("at a scene with no cast of its own, against a revision, is told so", async () => {
    await castRole(root, { film: "tide" }, { role: "host", character: "fox" });
    const { revision } = await read(FILM);
    for (const [method, url, change] of [["PUT", `${SCENE}/cast/host`, { character: "fox", expectedRevision: revision }], ["DELETE", `${SCENE}/cast/host?expectedRevision=${revision}`, undefined]] as const) {
      expect(await refused(method, url, change)).toMatchObject({ status: 409, error: "CONFLICT", details: { currentRevision: null }, message: expect.stringMatching(/^tide\/shore has no cast of its own.*may be the film's/) });
    }
  });

  it("at a scene whose film's cast cannot be read says that what the film's is, is not known", async () => {
    put("tide/cast.yaml", "roles: [");
    const film = { level: "film", channel: "tide" };
    expect(await refused("PUT", `${SCENE}/cast/host`, { character: "lessons/fox", expectedRevision: null }))
      .toMatchObject({ status: 422, error: "not-read", details: { problem: { code: "invalid", at: film } }, message: expect.stringMatching(/whether the film's "host" holds lessons\/fox is not known/) });
    await give("guest", { character: "fox", expectedRevision: null }, SCENE);
    expect(await refused("DELETE", `${SCENE}/cast/host?expectedRevision=${(await read(SCENE)).revision}`))
      .toMatchObject({ status: 404, error: "no-role", message: expect.stringMatching(/no role "host" of its own, and whether the film casts it is not known/) });
    // With its own broken too, that is what is said: it is the one to mend.
    put("tide/scenes/shore/cast.yaml", "roles: [");
    expect(await refused("PUT", `${SCENE}/cast/host`, { character: "lessons/fox", expectedRevision: (await read(SCENE)).revision })).toMatchObject({ status: 422, error: "invalid-cast" });
  });

  it("keeps what else a cast says: its note and its metadata", async () => {
    await give("guide", { character: "fox", expectedRevision: null });
    const file = "lessons/series/physics/cast.yaml";
    put(file, `${text(file)}note: of the first season\nmetadata:\n  season: 1\n  tags: [a, b]\n`);
    await give("guest", { character: "fox", expectedRevision: (await read()).revision });
    expect(text(file)).toMatch(/note: of the first season\nmetadata:\n  season: 1\n  tags:\n    - a\n    - b\n/);
  });

  it("keeps the metadata of a cast that was slow to be read, and so is remembered as GET shows it", async () => {
    await give("guide", { character: "fox", expectedRevision: null });
    const file = "lessons/series/physics/cast.yaml";
    // Its anchors take its reader over the 50 ms from which what came of a text is remembered.
    put(file, `${text(file)}metadata:\n  season: 1\n${Array.from({ length: 2000 }, (_, i) => `  k${i}: &k${i} {}\n`).join("")}`);
    const { revision } = await read();
    await read();
    await give("guest", { character: "fox", expectedRevision: revision });
    expect(text(file)).toMatch(/metadata:\n  season: 1\n  k0: \{\}\n/);
  });

  it("takes a role out, and answers that nobody has it", async () => {
    await give("guide", { character: "fox", expectedRevision: null });
    await give("guest", { character: "fox", expectedRevision: (await read()).revision });
    const { status, body } = await ask("person", "DELETE", `${SERIES}/cast/guide?expectedRevision=${(await read()).revision}`);
    held("CastRoleChanged", body);
    const now = await read();
    expect([status, body.role, body.revision, now.roles.map(({ role }) => role)]).toEqual([200, null, now.revision, ["guest"]]);
    expect(await refused("DELETE", `${SERIES}/cast/guide?expectedRevision=${now.revision}`)).toMatchObject({ status: 404, error: "no-role" });
  });

  it("is refused for what is not there to cast", async () => {
    updateCharacter(root, ["lessons"], "fox", { form: { id: "flat", medium: "puppet-2d" } });
    await give("guide", { character: "fox", form: "rig", release: "v1", expectedRevision: null });
    const { revision: expectedRevision } = await read();
    for (const [change, error] of [[{ character: "owl" }, "no-character"], [{ character: "fox", form: "statue" }, "no-form"], [{ character: "fox" }, "form-needed"], [{ character: "fox", form: "rig", release: "v9" }, "no-release"]] as const) {
      expect(await refused("PUT", `${SERIES}/cast/guide`, { ...change, expectedRevision }), error).toMatchObject({ status: 422, error });
    }
  });

  it("to a release whose files are gone is made as the agent's tool makes it, and said to be broken", async () => {
    rmSync(at(`${FOX}/forms/rig/v1`), { recursive: true });
    expect(await give("guide", { character: "fox", release: "v1", expectedRevision: null })).toMatchObject({ state: "broken", pinned: { release: "v1" }, reason: expect.stringMatching(/are not there/) });
  });

  it("takes no other owner's character, no tree, no revision left out and no name that is none", async () => {
    const good = { character: "fox", expectedRevision: null };
    for (const body of [undefined, [], { ...good, character: "Tide/fox" }, { ...good, treeSha256: "0".repeat(64) }, { character: "fox" }, { expectedRevision: null }, { ...good, expectedRevision: "*" }, { ...good, standing: "star" }]) {
      expect(await refused("PUT", `${SERIES}/cast/guide`, body as object), JSON.stringify(body)).toMatchObject({ status: 400, error: "BAD_REQUEST" });
    }
    expect(await refused("PUT", `${SERIES}/cast/The%20Guide`, good)).toMatchObject({ status: 400, error: "bad-slug" });
    for (const query of ["", "?expectedRevision=x", `?expectedRevision=${"0".repeat(16)}&more=1`]) expect(await refused("DELETE", `${SERIES}/cast/guide${query}`), query).toMatchObject({ status: 400, error: "BAD_REQUEST" });
  });

  it("is a person's: the agent's credential is refused, whatever it asks", async () => {
    await give("guide", { character: "fox", expectedRevision: null });
    const { revision } = await read();
    expect(await refused("PUT", `${SERIES}/cast/guide`, { character: "fox", release: "v1", expectedRevision: revision }, "agent")).toMatchObject({ status: 403, error: "OPERATOR_REQUIRED" });
    expect(await refused("DELETE", `${SERIES}/cast/guide?expectedRevision=${revision}`, undefined, "agent")).toMatchObject({ status: 403, error: "OPERATOR_REQUIRED" });
  });

  it("is refused at a channel, which casts nobody, and at a level that is not there", async () => {
    const body = { character: "fox", expectedRevision: null };
    for (const [level, error] of [["/api/channels/lessons", "no-cast"], ["/api/channels/none", "CHANNEL_NOT_FOUND"], ["/api/channels/lessons/series/none", "SERIES_NOT_FOUND"], [`${FILM}/series/none`, "SCENE_NOT_FOUND"]] as const) {
      expect(await refused("PUT", `${level}/cast/guide`, body), level).toMatchObject({ status: 404, error });
    }
  });
});

describe("a level kept elsewhere through a link its owner made", () => {
  it.each([["a series", SERIES, DIRS[SERIES]!], ["a film", FILM, DIRS[FILM]!], ["a scene", SCENE, DIRS[SCENE]!], ["a series of a linked channel", SERIES, "lessons"]])("%s is cast in as any, with its history there", async (_what, level, linked) => {
    const outside = join(box, "elsewhere/level");
    mkdirSync(dirname(outside), { recursive: true });
    renameSync(at(linked), outside);
    symlinkSync(outside, at(linked));
    await give("guide", { character: "fox", release: "v1", expectedRevision: null }, level);
    const first = (await read(level)).revision;
    await give("guide", { character: "fox", release: "v2", expectedRevision: first }, level);
    const there = join(outside, DIRS[level]!.slice(linked.length));
    expect(readFileSync(join(there, "cast.yaml"), "utf-8")).toBe(text(`${DIRS[level]}/cast.yaml`));
    expect(readFileSync(join(there, "journal/events.jsonl"), "utf-8").trim().split("\n").filter((line) => line.includes("cast.yaml"))).toHaveLength(2);
    const [{ id }] = (await ask("person", "GET", `${level}/revisions?path=cast.yaml`)).body.revisions;
    expect((await ask("person", "POST", `${level}/revisions/restore`, { path: "cast.yaml", id })).status).toBe(200);
    expect((await read(level)).revision).toBe(first);
  });

  it("one series by two names: of two changes at once with one revision, one is made", async () => {
    symlinkSync(at(DIRS[SERIES]!), at("lessons/series/optics"));
    await give("guide", { character: "fox", expectedRevision: null });
    const { revision } = await read();
    const both = await Promise.all([[SERIES, "guest"], ["/api/channels/lessons/series/optics", "judge"]].map(([level, role]) => ask("person", "PUT", `${level}/cast/${role}`, { character: "fox", expectedRevision: revision })));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect((await read()).roles).toHaveLength(2);
  });
});

describe("a cast that cannot be changed is left as it is", () => {
  const body = { character: "fox" };
  const file = "lessons/series/physics/cast.yaml";

  it.each([["not YAML", "roles: ["], ["no cast", "kind: Cast\nroles: nobody\n"]])("%s", async (_what, said) => {
    put(file, said);
    const { revision } = await read();
    expect(revision).toBe(revisionOf(Buffer.from(said)));
    for (const [method, url, change] of [["PUT", `${SERIES}/cast/guide`, { ...body, expectedRevision: revision }], ["DELETE", `${SERIES}/cast/guide?expectedRevision=${revision}`, undefined]] as const) {
      const answer = await refused(method, url, change);
      expect(answer).toMatchObject({ status: 422, error: "invalid-cast" });
      expect(answer.details.problems.length).toBeGreaterThan(0);
    }
    // A person mends it by the file's own route.
    expect((await ask("person", "PUT", `${SERIES}/files`, { path: "cast.yaml", content: "apiVersion: studio.video/v1alpha1\nkind: Cast\nroles: []\n", expectedRevision: revision })).status).toBe(200);
    await give("guide", { ...body, expectedRevision: (await read()).revision });
  });

  const notRead = (path: string, code: string) => ({ status: 422, error: "not-read", details: { problem: { code, path } } });

  it.each([["out of the library", () => join(box, "elsewhere/cast.yaml")], ["to a file beside it", () => at("lessons/series/physics/kept.yaml")]])("a link at cast.yaml, %s", async (_what, where) => {
    await give("guide", { ...body, expectedRevision: null });
    const { revision } = await read();
    mkdirSync(dirname(where()), { recursive: true });
    renameSync(at(file), where());
    symlinkSync(where(), at(file));
    const was = readFileSync(where(), "utf-8");
    for (const expectedRevision of [null, revision]) expect(await refused("PUT", `${SERIES}/cast/guide`, { ...body, release: "v1", expectedRevision })).toMatchObject(notRead("cast.yaml", "link"));
    expect(await refused("DELETE", `${SERIES}/cast/guide?expectedRevision=${revision}`)).toMatchObject(notRead("cast.yaml", "link"));
    expect(readFileSync(where(), "utf-8")).toBe(was);
  });

  it("a pipe at cast.yaml, or at the character's record, which is not waited on", async () => {
    execFileSync("mkfifo", [at(file)]);
    expect(await refused("PUT", `${SERIES}/cast/guide`, { ...body, expectedRevision: null })).toMatchObject(notRead("cast.yaml", "not-regular"));
    rmSync(at(file));
    rmSync(at(`${FOX}/character.yaml`));
    execFileSync("mkfifo", [at(`${FOX}/character.yaml`)]);
    expect(await refused("PUT", `${SERIES}/cast/guide`, { ...body, expectedRevision: null })).toMatchObject(notRead("characters/fox/character.yaml", "not-regular"));
  });

  it("one with a byte that is no text's, whichever role is changed: it is shown, with what is wrong", async () => {
    await give("guide", { ...body, note: "calm", expectedRevision: null });
    const [before, after] = text(file).split("calm");
    writeFileSync(at(file), Buffer.concat([Buffer.from(`${before}cal`), Buffer.from([0xe9]), Buffer.from(after!)]));
    const { revision, roles, problems } = await read();
    expect([roles.length, problems.map(({ code, path }) => [code, path])]).toEqual([1, [["unreadable", "cast.yaml"]]]);
    expect(await refused("PUT", `${SERIES}/cast/guest`, { ...body, expectedRevision: revision })).toMatchObject(notRead("cast.yaml", "unreadable"));
    expect(await refused("DELETE", `${SERIES}/cast/guide?expectedRevision=${revision}`)).toMatchObject(notRead("cast.yaml", "unreadable"));
  });

  const HEAD = "apiVersion: studio.video/v1alpha1\nkind: Cast\nroles:\n  - role: guide\n    character: fox\nmetadata:\n";
  it.each([
    ["whose text would be longer than one that is read", `  tags: [${Array(60_000).fill("1").join(",")}]\n`, /would be \d+ bytes, over the 262144 a cast is read to/],
    ["that indented would be longer, though it is short", `  a: ${"{b: ".repeat(600)}1${"}".repeat(600)}\n`, /would be \d+ bytes|nested too deep/],
  ])("one %s, by its metadata", async (_what, metadata, why) => {
    put(file, HEAD + metadata);
    const { revision, roles } = await read();
    expect(roles).toHaveLength(1);
    for (const [method, url, change] of [["PUT", `${SERIES}/cast/guest`, { ...body, expectedRevision: revision }], ["DELETE", `${SERIES}/cast/guide?expectedRevision=${revision}`, undefined]] as const) {
      const answer = await refused(method, url, change);
      expect([answer.status, answer.error]).toEqual([422, "too-large"]);
      expect(answer.message).toMatch(why);
    }
  });

  it("one nested deeper than it can be written out is refused, with why", async () => {
    put(file, `${HEAD}  a: ${"{b: ".repeat(1100)}1${"}".repeat(1100)}\n`);
    const { revision } = await read();
    const answer = await refused("PUT", `${SERIES}/cast/guest`, { ...body, expectedRevision: revision });
    // How deep is too deep to be read, and to be written, is the machine's stack's to say.
    expect([answer.status, answer.error, answer.message]).toEqual([422, expect.stringMatching(/^(too-large|invalid-cast)$/), expect.stringMatching(/nested too deep|cannot be read/)]);
  });

  it("one of a level whose name the tools refuse", async () => {
    const dir = "lessons/series/Odd_name", level = "/api/channels/lessons/series/Odd_name";
    put(`${dir}/series.md`, "# Odd\n");
    mkdirSync(at(dir, "episodes"));
    expect(await refused("PUT", `${level}/cast/guide`, { ...body, expectedRevision: null })).toMatchObject(notRead("cast.yaml", "name"));
    const said = "apiVersion: studio.video/v1alpha1\nkind: Cast\nroles:\n  - role: guide\n    character: fox\n";
    put(`${dir}/cast.yaml`, said);
    expect(await refused("DELETE", `${level}/cast/guide?expectedRevision=${revisionOf(Buffer.from(said))}`)).toMatchObject(notRead("cast.yaml", "name"));
  });

  it("a scene's, which is not said to leave its role to the film", async () => {
    await castRole(root, { film: "tide" }, { role: "host", character: "fox" });
    put("tide/scenes/shore/cast.yaml", "roles: [");
    expect(await refused("DELETE", `${SCENE}/cast/host`)).toMatchObject({ status: 400, error: "BAD_REQUEST" });
  });

  it("one that the thread does not write out: its turn did not come, or it takes too long", async () => {
    await give("guide", { ...body, expectedRevision: null });
    const { revision } = await read();
    const before = writing.asked;
    try {
      for (const [why, status, error] of [["busy", 409, "FILE_BUSY"], ["time", 422, "too-large"], ["memory", 422, "too-large"]] as const) {
        writing.fails = why;
        expect(await refused("PUT", `${SERIES}/cast/guest`, { ...body, expectedRevision: revision }), why).toMatchObject({ status, error });
      }
    } finally {
      writing.fails = null;
    }
    expect(writing.asked).toBe(before + 3);
  });

  it("one whose metadata, with its aliases written out, says more than a record may: it is shown, and not changed", async () => {
    put(file, `${HEAD}  a: &a "${"x".repeat(100_000)}"\n  b: [${Array(12).fill("*a").join(", ")}]\n`);
    const { revision, roles, problems } = await read();
    expect([roles.length, problems]).toEqual([1, []]);
    expect(await refused("PUT", `${SERIES}/cast/guest`, { ...body, expectedRevision: revision })).toMatchObject(notRead("cast.yaml", "too-large"));
  });

  it("a series' character that was not read, before the channel's of the same id is taken for it", async () => {
    mkdirSync(at("lessons/series/physics/characters"), { recursive: true });
    symlinkSync(at(FOX), at("lessons/series/physics/characters/fox"));
    expect(await refused("PUT", `${SERIES}/cast/guide`, { ...body, expectedRevision: null })).toMatchObject(notRead("characters/fox", "link"));
  });
});

describe("cast.yaml, by the routes of files", () => {
  /** What is there, but for the engine's own folders. */
  const content = () => Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).filter((path) => !/(^|\/)(\.\w+|journal)(\/|$)/.test(path) && lstatSync(at(path)).isFile()).map((path) => [path, text(path)]));

  it.each([
    ["a series', by its own", SERIES, "", "lessons/series/physics"], ["a series', by its channel's", "/api/channels/lessons", "series/physics/", "lessons/series/physics"],
    ["a film's", FILM, "", "tide"], ["a scene's", SCENE, "", "tide/scenes/shore"], ["a scene's, by its film's", FILM, "scenes/shore/", "tide/scenes/shore"],
  ])("%s route: not the agent's to write, make, move, delete or restore; a person's to do all", async (_what, route, inside, dir) => {
    const level = Object.keys(DIRS).find((each) => DIRS[each] === dir)!;
    await give("guide", { character: "fox", release: "v1", expectedRevision: null }, level);
    await give("guide", { character: "fox", release: "v2", expectedRevision: (await read(level)).revision }, level);
    put(join(dir, "other.yaml"), "kind: Cast\nroles: nobody\n");
    const path = `${inside}cast.yaml`, other = `${inside}other.yaml`;
    const [{ id }] = (await ask("person", "GET", `${route}/revisions?path=${path}`)).body.revisions;
    const asks: [Method, string, object?][] = [
      ["PUT", `${route}/files`, { path, content: "x" }], ["POST", `${route}/move`, { from: path, to: `${inside}set-aside.yaml` }], ["POST", `${route}/revisions/restore`, { path, id }],
      ["DELETE", `${route}/files?path=${path}`], ["POST", `${route}/files`, { path, content: "x" }], ["POST", `${route}/move`, { from: other, to: path }],
    ];
    const before = content();
    for (const [method, url, body] of asks) {
      const { status, body: said } = await ask("agent", method, url, body);
      if (said.error !== "CONFLICT") expect([status, said.error], `${method} ${url}`).toEqual([403, "operator"]);
      else expect(said.message).toMatch(/exists/);
    }
    expect(content()).toEqual(before);
    // Where there is none, one is not made either.
    rmSync(at(dir, "cast.yaml"));
    const none = content();
    for (const [method, url, body] of asks.slice(-2)) expect((await ask("agent", method, url, body)).status, url).toBe(403);
    expect(content()).toEqual(none);
    // What is beside it is the agent's as it was, and a person does each.
    expect((await ask("agent", "PUT", `${route}/files`, { path: other, content: "y" })).status).toBe(200);
    for (const [method, url, body] of [asks[4]!, asks[0]!, asks[2]!, asks[1]!]) expect((await ask("person", method, url, body)).status, url).toBeLessThan(300);
    expect((await ask("person", "POST", `${route}/move`, { from: `${inside}set-aside.yaml`, to: path })).status).toBe(200);
    expect((await ask("person", "DELETE", asks[3]![1])).status).toBe(200);
  });

  it("a folder with a cast in it is not made a series by the agent; a series is renamed and set aside with its own, and brought back by a person", async () => {
    await give("guide", { character: "fox", expectedRevision: null });
    put("lessons/prepared/cast.yaml", "x");
    const move = (who: Who, from: string, to: string) => ask(who, "POST", "/api/channels/lessons/move", { from, to });
    expect((await move("agent", "prepared", "series/prepared")).status).toBe(403);
    expect((await move("agent", "series/physics", "series/optics")).status).toBe(200);
    expect((await move("agent", "series/optics", "aside")).status).toBe(200);
    expect((await move("agent", "aside", "series/physics")).status).toBe(403);
    expect((await move("person", "aside", "series/physics")).status).toBe(200);
    expect((await read()).roles).toHaveLength(1);
  });
});
