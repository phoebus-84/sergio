// Whose decisions count in a channel is said by files of its `.people` folder,
// and in the library's which lists were accepted (contracts people.mjs,
// ADR-0127). They are a person's to change, by every route that writes files
// and by every tool's writer: refused to the agent's credential, 403
// `operator`, by any name that leads there, with nothing changed.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askedThrough, atTheDoors, heldFiles } from "@studio/contracts/src/doors.mjs";
import { putFile, takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { NO_AGENT } from "./support/no-agent.js";

type Who = "agent" | "person";
type Method = "GET" | "POST" | "PUT" | "DELETE";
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
  const line = "----people-files";
  const res = await gateway.app.inject({
    method: "POST", url: `${route}/upload`, headers: { authorization: `Bearer ${tokens[who]}`, "content-type": `multipart/form-data; boundary=${line}` },
    payload: `--${line}\r\nContent-Disposition: form-data; name="dir"\r\n\r\n${dir}\r\n--${line}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${line}--\r\n`,
  });
  return { status: res.statusCode, body: res.json(), text: res.body };
};
/** The text of every file of the library but its journals and kept versions; a link by where it leads. */
const library = (dir = root): Record<string, unknown> => Object.fromEntries(readdirSync(dir, { withFileTypes: true }).filter(({ name }) => ![".locks", ".revisions"].includes(name)).map((entry) => {
  const file = join(dir, entry.name);
  return [entry.name, entry.isDirectory() ? library(file) : entry.isFile() ? readFileSync(file, "utf-8") : "a link"];
}));

const CHANNEL = "/api/channels/harbour";
const TIDE = "/api/channels/tide";
/** Each `.people`, by a route that reaches it: the route, the folder from there, the folder in the library. */
const REACHED: [what: string, route: string, inside: string, dir: string][] = [
  ["a channel's", CHANNEL, ".people", "harbour/.people"],
  ["a film's", TIDE, ".people", "tide/.people"],
  ["a channel's, by a link to it", CHANNEL, "way", "harbour/.people"],
  ["a channel's kept elsewhere, by its own name", "/api/channels/quay", ".people", "kept/quay/.people"],
  ["the library's, by a link of a channel to it", CHANNEL, "up", ".people"],
];

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = realpathSync(mkdtempSync(join(tmpdir(), "gw-people-files-")));
  keys = mkdtempSync(join(tmpdir(), "gw-people-files-keys-"));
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
  for (const name of readdirSync(root)) rmSync(at(name), { recursive: true, force: true });
  put("harbour/channel.md", "# Harbour\n");
  put("harbour/notes/list.json", "{}");
  put("harbour/notes/deep/list.json", "{}");
  put("tide/film.yaml", "title: Tide\n");
  put("tide/notes/list.json", "{}");
  put("tide/notes/deep/list.json", "{}");
  put("kept/quay/channel.md", "# Quay\n");
  put("kept/quay/notes/list.json", "{}");
  put("kept/quay/notes/deep/list.json", "{}");
  symlinkSync(at("kept/quay"), at("quay"));
  for (const [, , , dir] of REACHED) { put(`${dir}/list.json`, "as it was"); put(`${dir}/vouched/k.json`, "as it was"); }
  symlinkSync(at("harbour/.people"), at("harbour/way"));
  symlinkSync(at(".people"), at("harbour/up"));
});
afterAll(async () => {
  await gateway?.app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

const DOORS: Record<string, (who: Who, route: string, inside: string) => ReturnType<typeof ask>> = {
  "written": (who, route, inside) => ask(who, "PUT", `${route}/files`, { path: `${inside}/list.json`, content: "{}" }),
  "written where none was": (who, route, inside) => ask(who, "PUT", `${route}/files`, { path: `${inside}/left/new.json`, content: "{}" }),
  "written by its address": (who, route, inside) => ask(who, "PUT", `${route}/file/${inside}/vouched/k.json`, { content: "{}" }),
  "uploaded over": (who, route, inside) => upload(who, route, inside, "list.json", "{}"),
  "moved in": (who, route, inside) => ask(who, "POST", `${route}/move`, { from: "notes/list.json", to: `${inside}/new.json` }),
  "moved in with its folder": (who, route, inside) => ask(who, "POST", `${route}/move`, { from: "notes/deep", to: `${inside}/deep` }),
  "moved away": (who, route, inside) => ask(who, "POST", `${route}/move`, { from: `${inside}/list.json`, to: "notes/away.json" }),
  "moved away with its folder": (who, route, inside) => ask(who, "POST", `${route}/move`, { from: `${inside}/vouched`, to: "notes/away" }),
  "deleted": (who, route, inside) => ask(who, "DELETE", `${route}/files?path=${inside}/list.json`),
  "deleted with its folder": (who, route, inside) => ask(who, "DELETE", `${route}/files?path=${inside}/vouched&recursive=true`),
};

describe.each(REACHED)("the people of %s", (_what, route, inside, dir) => {
  it.each(Object.entries(DOORS))("%s: refused to the agent, and nothing changed", async (_door, go) => {
    const before = library();
    const refused = await go("agent", route, inside);
    // The library's own is no level's: most routes refuse a link out of theirs, whoever asks.
    expect([refused.status, dir === ".people" ? /^(operator|FORBIDDEN)$/.test(refused.body.error) : refused.body.error === "operator"], refused.text).toEqual([403, true]);
    expect(library()).toEqual(before);
  });

  it.skipIf(dir === ".people")("a person writes them", async () => {
    const done = await DOORS.written!("person", route, inside);
    expect(done.status, done.text).toBe(200);
    expect(readFileSync(at(dir, "list.json"), "utf-8")).toBe("{}");
  });

  it("no tool's writer writes, takes away or moves them for the agent, and no stage makes them", async () => {
    const before = library();
    const project = join(root, route.split("/").at(-1)!);
    const list = join(project, inside, "list.json");
    for (const work of [() => putFile(list, "{}"), () => takeAway(list), () => takeFolder(join(project, inside, "vouched")), () => putFile(join(project, inside, "new.json"), "{}")]) {
      await expect(askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, work))).rejects.toMatchObject({ code: "operator" });
    }
    expect(library()).toEqual(before);
    expect(await heldFiles(root, [list, join(project, inside, "new.json")])).toEqual(["people", "people"]);
  });
});

it("the folder itself is not moved or deleted by the agent, nor another put in its place", async () => {
  const before = library();
  for (const [route] of [[CHANNEL], [TIDE]]) {
    const made: [Method, string, object?][] = [["POST", `${route}/move`, { from: ".people", to: "aside" }], ["DELETE", `${route}/files?path=.people&recursive=true`]];
    for (const [method, url, body] of made) expect((await ask("agent", method, url, body)).body.error, url).toBe("operator");
    renameSync(at(`${route!.split("/").at(-1)}/.people`), at("aside"));
    expect((await ask("agent", "POST", `${route}/move`, { from: "notes", to: ".people" })).body.error).toBe("operator");
    renameSync(at("aside"), at(`${route!.split("/").at(-1)}/.people`));
  }
  expect(library()).toEqual(before);
});

it("a name with a backslash is no way there, and nothing is made by it", async () => {
  const before = library();
  for (const path of [".people\\list.json", ".people\\vouched\\k.json"]) {
    const refused = await ask("agent", "PUT", `${CHANNEL}/files`, { path, content: "{}" });
    expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
  }
  expect(library()).toEqual(before);
});

it("the agent writes what has another name, also of a folder so called further down", async () => {
  for (const path of ["people/list.json", "notes/.people/list.json", ".peoples/list.json"]) {
    const done = await ask("agent", "PUT", `${CHANNEL}/files`, { path, content: "{}" });
    expect(done.status, done.text).toBeLessThan(300);
    expect(existsSync(at("harbour", path))).toBe(true);
  }
});
