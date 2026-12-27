// A review thread is a file of its unit (`reviews/<id>.json`), and what is said
// in it is kept to whoever said it by the review routes (review-authors.test.ts).
// So the file itself is a person's to change, by every door that writes files:
// refused to the agent's credential, 403 `operator`, by any name that leads to
// it; a person edits, moves and deletes it as any file. The review routes go on
// writing it for both.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { NO_AGENT } from "./support/no-agent.js";

type Who = "agent" | "person";
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let root: string;
let keys: string;
const tokens = { agent: "", person: "" };
const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const ask = async (who: Who, method: Method, url: string, payload?: object) => {
  const res = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json(), text: res.body };
};
const upload = async (who: Who, route: string, dir: string, name: string, content: string) => {
  const line = "----review-files";
  const res = await gateway.app.inject({
    method: "POST", url: `${route}/upload`, headers: { authorization: `Bearer ${tokens[who]}`, "content-type": `multipart/form-data; boundary=${line}` },
    payload: `--${line}\r\nContent-Disposition: form-data; name="dir"\r\n\r\n${dir}\r\n--${line}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${line}--\r\n`,
  });
  return { status: res.statusCode, body: res.json(), text: res.body };
};

const THREAD = (unit: string, body = "Too dark.") => JSON.stringify({
  id: "t1", anchor: "script", episodeSlug: unit, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  messages: [{ id: "m1", author: "operator", body, timestamp: "2026-01-01T00:00:00.000Z", status: "open" }],
});
const ONE = "harbour/series/boats/episodes/one";
const CHANNEL = "/api/channels/harbour", SERIES = `${CHANNEL}/series/boats`, EPISODE = `${SERIES}/episodes/one`;
const TIDE = "/api/channels/tide";

/** Each unit, by a route of files that reaches it: the route, the unit's path from it, its folder, its key. */
const REACHED: [what: string, route: string, inside: string, dir: string, unit: string][] = [
  ["an episode, by its own route", EPISODE, "", ONE, "harbour/boats/one"],
  ["an episode, by its series'", SERIES, "episodes/one/", ONE, "harbour/boats/one"],
  ["an episode, by its channel's", CHANNEL, "series/boats/episodes/one/", ONE, "harbour/boats/one"],
  ["where an episode's threads used to be", CHANNEL, "boats/one/", "harbour/boats/one", "harbour/boats/one"],
  ["a film", TIDE, "", "tide", "tide/_/_"],
  ["a scene", `${TIDE}/series/shore`, "", "tide/scenes/shore", "tide/shore/_"],
  ["a shot", `${TIDE}/series/shore/episodes/close`, "", "tide/scenes/shore/shots/close", "tide/shore/close"],
  ["a shot, by its film's", TIDE, "scenes/shore/shots/close/", "tide/scenes/shore/shots/close", "tide/shore/close"],
];

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = mkdtempSync(join(tmpdir(), "gw-review-files-"));
  keys = mkdtempSync(join(tmpdir(), "gw-review-files-keys-"));
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent, undefined, NO_AGENT);
  tokens.person = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
}, 60_000);
beforeEach(() => {
  for (const name of ["harbour", "tide"]) rmSync(at(name), { recursive: true, force: true });
  put("harbour/channel.md", "# Harbour\n");
  put("harbour/series/boats/series.md", "# Boats\n");
  put(`${ONE}/episode.json`, "{}");
  put("tide/film.yaml", "slug: tide\ntitle: Tide\n");
  put("tide/scenes/shore/scene.yaml", "title: Shore\n");
  put("tide/scenes/shore/shots/close/shot.yaml", "title: Close\n");
});
afterAll(async () => {
  await gateway?.app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

/** What is in the library, each file with its text; not what the engine keeps for itself. */
const library = () => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true, encoding: "utf-8" })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).filter((file) => !/[\\/](\.locks|\.revisions|journal|\.cache)[\\/]/.test(file)).sort().map((file) => [file, readFileSync(file, "utf-8")]));

/** Every way through the file routes to make, change, or take away the thread at `inside`reviews/t1.json; `ready`, what is there first. */
interface Door { ready?: (dir: string, unit: string) => void; go: (who: Who, route: string, inside: string, unit: string) => ReturnType<typeof ask>; gone?: true }
const there = (dir: string, unit: string) => put(`${dir}/reviews/t1.json`, THREAD(unit));
const outside = (dir: string, unit: string) => put(`${dir}/notes/t1.json`, THREAD(unit, "Other words."));
const DOORS: Record<string, Door> = {
  "made": { go: (who, route, inside, unit) => ask(who, "POST", `${route}/files`, { path: `${inside}reviews/t1.json`, content: THREAD(unit) }) },
  "made a folder": { go: (who, route, inside) => ask(who, "POST", `${route}/files`, { path: `${inside}reviews/t1.json`, kind: "directory" }) },
  "written, where none was": { go: (who, route, inside, unit) => ask(who, "PUT", `${route}/files`, { path: `${inside}reviews/t1.json`, content: THREAD(unit) }) },
  "written": { ready: there, go: (who, route, inside, unit) => ask(who, "PUT", `${route}/files`, { path: `${inside}reviews/t1.json`, content: THREAD(unit, "Other words.") }) },
  "written by its address": { ready: there, go: (who, route, inside, unit) => ask(who, "PUT", `${route}/file/${inside}reviews/t1.json`, { content: THREAD(unit, "Other words.") }) },
  "uploaded, where none was": { go: (who, route, inside, unit) => upload(who, route, `${inside}reviews`, "t1.json", THREAD(unit)) },
  "uploaded over": { ready: there, go: (who, route, inside, unit) => upload(who, route, `${inside}reviews`, "t1.json", THREAD(unit, "Other words.")) },
  "moved in": { ready: outside, go: (who, route, inside) => ask(who, "POST", `${route}/move`, { from: `${inside}notes/t1.json`, to: `${inside}reviews/t1.json` }) },
  "moved in with its folder": { ready: outside, go: (who, route, inside) => ask(who, "POST", `${route}/move`, { from: `${inside}notes`, to: `${inside}reviews` }) },
  "moved away": { ready: there, go: (who, route, inside) => ask(who, "POST", `${route}/move`, { from: `${inside}reviews/t1.json`, to: `${inside}notes/t1.json` }), gone: true },
  "given another name": { ready: there, go: (who, route, inside) => ask(who, "POST", `${route}/move`, { from: `${inside}reviews/t1.json`, to: `${inside}reviews/t2.json` }), gone: true },
  "moved away with its folder": { ready: there, go: (who, route, inside) => ask(who, "POST", `${route}/move`, { from: `${inside}reviews`, to: `${inside}old` }), gone: true },
  "deleted": { ready: there, go: (who, route, inside) => ask(who, "DELETE", `${route}/files?path=${inside}reviews/t1.json`), gone: true },
  "deleted with its folder": { ready: there, go: (who, route, inside) => ask(who, "DELETE", `${route}/files?path=${inside}reviews&recursive=true`), gone: true },
};

describe.each(REACHED)("the thread of %s", (_what, route, inside, dir, unit) => {
  it.each(Object.entries(DOORS))("%s: refused to the agent, and nothing changed; a person's to do", async (_door, { ready, go, gone }) => {
    ready?.(dir, unit);
    const before = library();
    const refused = await go("agent", route, inside, unit);
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.error).toBe("operator");
    expect(validateLevelFiles("FileRefusal", refused.body)).toEqual([]);
    expect(library()).toEqual(before);
    const done = await go("person", route, inside, unit);
    expect(done.status, done.text).toBeLessThan(300);
    expect(existsSync(at(dir, "reviews", "t1.json"))).toBe(gone !== true);
  });

  it("put back as it was before: refused to the agent, a person's to do", async () => {
    there(dir, unit);
    const path = `${inside}reviews/t1.json`;
    expect((await ask("person", "PUT", `${route}/files`, { path, content: THREAD(unit, "Lighter.") })).status).toBe(200);
    const { body } = await ask("agent", "GET", `${route}/revisions?path=${path}`);
    const restore = { path, id: body.revisions[0].id };
    const refused = await ask("agent", "POST", `${route}/revisions/restore`, restore);
    expect(refused.status, refused.text).toBe(403);
    expect(readFileSync(at(dir, "reviews/t1.json"), "utf-8")).toBe(THREAD(unit, "Lighter."));
    expect((await ask("person", "POST", `${route}/revisions/restore`, restore)).status).toBe(200);
    expect(readFileSync(at(dir, "reviews/t1.json"), "utf-8")).toBe(THREAD(unit));
  });
});

describe("by another name", () => {
  const folds = () => existsSync(at("HARBOUR"));
  it.each(["Reviews/T1.JSON", "REVIEWS/t1.json", "reviews/t1.Json", "reviews/t1.json.", "reviews/t1.json "])("%s is refused to the agent, whatever the disk does with it", async (path) => {
    const before = library();
    for (const res of [await ask("agent", "PUT", `${EPISODE}/files`, { path, content: THREAD("harbour/boats/one") }), await ask("agent", "POST", `${EPISODE}/files`, { path, content: "{}" })]) expect(res.status, res.text).toBe(403);
    expect(library()).toEqual(before);
    if (!folds()) expect((await ask("person", "PUT", `${EPISODE}/files`, { path, content: "{}" })).status).toBeLessThan(300);
  });

  it("a link to the thread, in the unit or named into it", async () => {
    there(ONE, "harbour/boats/one");
    symlinkSync(at(ONE, "reviews"), at("harbour/way"));
    symlinkSync(at(ONE, "reviews/t1.json"), at("harbour/line.json"));
    for (const path of ["way/t1.json", "line.json", "way/t2.json"]) {
      const res = await ask("agent", "PUT", `${CHANNEL}/files`, { path, content: "{}" });
      expect(res.status, `${path} ${res.text}`).toBe(403);
    }
    expect((await ask("agent", "DELETE", `${CHANNEL}/files?path=way/t1.json`)).status).toBe(403);
    expect(readFileSync(at(ONE, "reviews/t1.json"), "utf-8")).toBe(THREAD("harbour/boats/one"));
    expect((await ask("person", "PUT", `${CHANNEL}/files`, { path: "way/t1.json", content: THREAD("harbour/boats/one", "Mine.") })).status).toBe(200);
  });

  it.each([["its folder", "reviews", ""], ["the unit", "", "reviews/"]])("where %s is kept elsewhere in the library, through a link", async (_what, kept, inside) => {
    there(ONE, "harbour/boats/one");
    renameSync(at(ONE, kept), at("harbour/kept"));
    symlinkSync(at("harbour/kept"), at(ONE, kept));
    const before = library();
    for (const [method, url, payload] of [
      ["PUT", `${CHANNEL}/files`, { path: `kept/${inside}t1.json`, content: "{}" }], ["POST", `${CHANNEL}/files`, { path: `kept/${inside}t2.json`, content: "{}" }],
      ["DELETE", `${CHANNEL}/files?path=kept/${inside}t1.json`, undefined], ["POST", `${CHANNEL}/move`, { from: `kept/${inside}t1.json`, to: "t1.json" }],
      ["PUT", `${EPISODE}/files`, { path: "reviews/t1.json", content: "{}" }],
    ] as const) {
      const res = await ask("agent", method, url, payload);
      expect(res.status, `${method} ${url} ${res.text}`).toBe(403);
      expect(res.body.error).toBe("operator");
    }
    expect(library()).toEqual(before);
    expect((await ask("agent", "PUT", `${CHANNEL}/files`, { path: `kept/${inside}notes.md`, content: "seen" })).status).toBeLessThan(300);
    expect((await ask("person", "DELETE", `${CHANNEL}/files?path=kept/${inside}t1.json`)).status).toBe(200);
  });

  it("a unit kept elsewhere whose reviews are not there yet", async () => {
    renameSync(at(ONE), at("harbour/kept"));
    symlinkSync(at("harbour/kept"), at(ONE));
    expect((await ask("agent", "PUT", `${CHANNEL}/files`, { path: "kept/reviews/t1.json", content: "{}" })).status).toBe(403);
    expect(existsSync(at("harbour/kept/reviews"))).toBe(false);
  });
});

describe("what stays the agent's", () => {
  it("what is beside the threads, the folder with none in it, and a file of that name where no unit is", async () => {
    for (const path of ["reviews/notes.md", "reviews/compare/a--b/report.json", "notes/t1.json", "artifacts/reviews/t1.json"]) {
      const res = await ask("agent", "PUT", `${EPISODE}/files`, { path, content: "{}" });
      expect(res.status, `${path} ${res.text}`).toBeLessThan(300);
    }
    expect((await ask("agent", "POST", `${EPISODE}/move`, { from: "reviews", to: "old" })).status).toBe(200);
    expect((await ask("agent", "POST", `${EPISODE}/files`, { path: "reviews", kind: "directory" })).status).toBe(201);
    expect((await ask("agent", "PUT", `${CHANNEL}/files`, { path: "reviews/t1.json", content: "{}" })).status).toBeLessThan(300);
  });

  it("a unit renamed or deleted whole, with its threads; not one set aside with them, or brought from there", async () => {
    there(ONE, "harbour/boats/one");
    expect((await ask("agent", "POST", `${SERIES}/move`, { from: "episodes/one", to: "aside/one" })).status).toBe(403);
    const renamed = await ask("agent", "POST", `${SERIES}/move`, { from: "episodes/one", to: "episodes/two" });
    expect(renamed.status, renamed.text).toBe(200);
    expect(readFileSync(at("harbour/series/boats/episodes/two/reviews/t1.json"), "utf-8")).toBe(THREAD("harbour/boats/one"));
    expect((await ask("agent", "DELETE", `${SERIES}/files?path=episodes/two&recursive=true`)).status).toBe(200);
    // A link moved to where a unit is read would make one of what it leads to.
    put("harbour/kept/four/reviews/t1.json", THREAD("harbour/boats/four"));
    symlinkSync(at("harbour/kept/four"), at("harbour/series/boats/way"));
    const linked = await ask("agent", "POST", `${SERIES}/move`, { from: "way", to: "episodes/four" });
    expect(linked.status, linked.text).toBe(403);
    // A scene and a shot are renamed as an episode is.
    for (const [from, to] of [["scenes/shore/shots/close", "scenes/shore/shots/far"], ["scenes/shore", "scenes/sea"]] as const) {
      put(`tide/${from}/reviews/t1.json`, THREAD("tide/shore/close"));
      const moved = await ask("agent", "POST", `${TIDE}/move`, { from, to });
      expect(moved.status, moved.text).toBe(200);
    }
    put("harbour/series/boats/aside/three/reviews/t1.json", THREAD("harbour/boats/three"));
    expect((await ask("agent", "POST", `${SERIES}/move`, { from: "aside/three", to: "episodes/three" })).status).toBe(403);
    expect((await ask("person", "POST", `${SERIES}/move`, { from: "aside/three", to: "episodes/three" })).status).toBe(200);
  });

  it.each(["agent", "person"] as const)("the review routes write a thread for the %s, kept elsewhere or not", async (who) => {
    for (const elsewhere of [false, true]) {
      if (elsewhere) {
        renameSync(at(ONE, "reviews"), at("harbour/kept"));
        symlinkSync(at("harbour/kept"), at(ONE, "reviews"));
      }
      const opened = await ask(who, "POST", `${EPISODE}/reviews`, { anchor: "script", body: "Look." });
      // Out of the unit through a link, no thread is written for anyone (ADR-0104).
      expect(opened.status, opened.text).toBe(elsewhere ? 409 : 201);
      if (elsewhere) continue;
      const thread = `${EPISODE}/reviews/${opened.body.id}`;
      expect((await ask(who, "POST", `${thread}/messages`, { body: "Again." })).status).toBe(201);
      expect((await ask(who, "PATCH", `${thread}/messages/${opened.body.messages[0].id}`, { status: "acknowledged" })).status).toBe(200);
      expect((await ask(who, "PATCH", `${thread}/resolve`)).status).toBe(200);
    }
  });

  it("music is rendered into no thread, whoever asks, at an episode, its series or its channel", async () => {
    put(`${ONE}/music/a.strudel`, 's("bd")');
    there(ONE, "harbour/boats/one");
    const before = library();
    for (const [route, within] of [[EPISODE, ""], [SERIES, "episodes/one"], [CHANNEL, "series/boats/episodes/one"]] as const) for (const who of ["agent", "person"] as const) {
      const refused = await ask(who, "POST", `${route}/music/render`, { within, path: "music/a.strudel", cycles: 1, output: "reviews/t1.json" });
      expect([refused.status, refused.body.message], `${route}, ${who}`).toEqual([400, expect.stringMatching(/^output: reviews\/t1\.json must be under one of /)]);
    }
    expect(library()).toEqual(before);
  });

  it("choosing, undoing, finishing and dropping a step of the unit is a person's, whatever is in it", async () => {
    for (const step of ["choose", "undo", "finish", "drop"]) expect((await ask("agent", "POST", `${EPISODE}/generations/${step}`, {})).status).toBe(403);
    // And of the series and the channel above, which have histories too (ADR-0118).
    for (const level of [SERIES, CHANNEL]) for (const step of ["undo", "finish", "drop"]) expect((await ask("agent", "POST", `${level}/generations/${step}`, {})).body.error, `${level} ${step}`).toBe("OPERATOR_REQUIRED");
  });
});
