// A channel, a series, an episode, a film, a scene, a shot, and a style applied
// to one or kept as a template, are made for the agent beside another
// process that moves things in the library: looked at again, they are made; and
// one that is refused leaves nothing where it was to be (contracts doors.mjs).
//
// The other process is told of here, as it tells of itself, while the library
// is looked at: no clock is counted on.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { looks } from "@studio/contracts/src/doors.mjs";
import { movesBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let top: string;
let root: string;
let moves: ReturnType<typeof movesBeside>;
const at = (...parts: string[]) => join(root, ...parts);
const post = (url: string, payload: object) => gateway.app.inject({ method: "POST", url, payload, headers: { authorization: "Bearer the-agent" } });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  moves = movesBeside(() => root);
  top = realpathSync(mkdtempSync(join(tmpdir(), "gw-made-beside-")));
  root = join(top, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  gateway = await createGateway(config, "the-agent");
  await gateway.app.ready();
}, 60_000);
beforeEach(() => { moves.left = 0; });
afterAll(async () => {
  await gateway?.app.close();
  moves?.end();
  rmSync(top, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

const KINDS: [kind: string, dir: (name: string) => string, ask: (name: string) => [url: string, payload: object]][] = [
  ["a channel", (name) => name, (slug) => ["/api/channels", { slug, title: "New" }]],
  ["a series", (name) => `harbour/series/${name}`, (slug) => ["/api/channels/harbour/series", { slug, title: "New" }]],
  ["an episode", (name) => `harbour/series/boats/episodes/${name}`, (slug) => ["/api/channels/harbour/series/boats/episodes", { slug, title: "New" }]],
  ["an episode begun by the runtime", (name) => `harbour/series/boats/episodes/${name}`, (name) => [`/api/channels/harbour/series/boats/episodes/${name}/init`, {}]],
  ["a film", (name) => name, (slug) => ["/api/films", { slug, title: "New" }]],
  ["a film made with a style", (name) => name, (slug) => ["/api/films", { slug, title: "New", style: "risograph" }]],
  ["a scene", (name) => `tide/scenes/${name}`, (slug) => ["/api/films/tide/scenes", { slug, title: "New", sequence: "one" }]],
  ["a shot", (name) => `tide/scenes/storm/shots/${name}`, (slug) => ["/api/films/tide/scenes/storm/shots", { slug, title: "New", source: "footage" }]],
  ["a style kept as a template", (name) => `_styles/${name}`, (id) => ["/api/styles", { project: "tide", id }]],
];

describe.each(KINDS)("%s", (kind, dir, ask) => {
  const word = kind.replaceAll(" ", "-");
  const beside = (name: string) => { try { return readdirSync(join(at(dir(name)), "..")).filter((each) => each.includes(name)); } catch { return []; } };
  beforeAll(async () => {
    moves.left = 0;
    if (!existsSync(at("harbour"))) expect((await post("/api/channels", { slug: "harbour", title: "Harbour" })).statusCode).toBe(201);
    if (!existsSync(at("harbour/series/boats"))) expect((await post("/api/channels/harbour/series", { slug: "boats", title: "Boats" })).statusCode).toBe(201);
    if (existsSync(at("tide"))) return;
    for (const [url, payload] of [["/api/films", { slug: "tide", title: "Tide", style: "risograph" }], ["/api/films/tide/scenes", { slug: "storm", title: "Storm" }]] as const) {
      expect((await post(url, payload)).statusCode).toBe(201);
    }
  });

  it("is made though something is moved while the library is looked at, time and again", async () => {
    for (let n = 1; n <= 6; n += 1) {
      moves.left = 4 * n;
      const made = await post(...ask(`${word}-${n}`));
      expect(made.statusCode, made.body).toBeLessThan(300);
      expect(moves.left).toBe(0);
      expect(existsSync(at(dir(`${word}-${n}`)))).toBe(true);
      expect(beside(`${word}-${n}`)).toEqual([`${word}-${n}`]);
    }
  });

  it("is refused where the moves never end, and leaves nothing where it was to be", async () => {
    const most = looks.most;
    looks.most = 3;
    moves.left = Infinity;
    try {
      const refused = await post(...ask(`${word}-never`));
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: "FILE_BUSY" });
      expect(beside(`${word}-never`)).toEqual([]);
    } finally {
      looks.most = most;
    }
    // Its name is free.
    moves.left = 0;
    const again = await post(...ask(`${word}-never`));
    expect(again.statusCode, again.body).toBeLessThan(300);
  });
}, 60_000);

it("a style is applied, and takes the place of another, or leaves what was there, and can be asked for again", async () => {
  for (const [film, before] of [["plain", null], ["styled", "risograph"]] as const) {
    moves.left = 0;
    expect((await post("/api/films", { slug: film, title: "F", ...(before ? { style: before } : {}) })).statusCode).toBe(201);
    const apply = () => post(`/api/style/${film}/_`, { style: "cut-paper", replace: before !== null });
    const styles = () => (existsSync(at(film, "style")) ? readFileSync(at(film, "style/style.yaml"), "utf-8").match(/id: (\S+)/)![1] : null);
    const most = looks.most;
    looks.most = 3;
    moves.left = Infinity;
    try {
      const refused = await apply();
      expect([refused.statusCode, refused.json().error], refused.body).toEqual([409, "FILE_BUSY"]);
      expect([styles(), existsSync(at(film, "style")), existsSync(at(film, ".style-history"))]).toEqual([before, before !== null, false]);
    } finally {
      looks.most = most;
    }
    moves.left = 9;
    const applied = await apply();
    expect(applied.statusCode, applied.body).toBe(201);
    expect([moves.left, styles()]).toEqual([0, "cut-paper"]);
  }
}, 60_000);

it("the first series of a channel, and the first episode of a series, are refused with no folder left for them", async () => {
  mkdirSync(at("bare/.workspace"), { recursive: true });
  mkdirSync(at("harbour/series/empty/.workspace"), { recursive: true });
  const most = looks.most;
  looks.most = 2;
  moves.left = Infinity;
  try {
    for (const url of ["/api/channels/bare/series", "/api/channels/harbour/series/empty/episodes"]) {
      const refused = await post(url, { slug: "first", title: "First" });
      expect(refused.statusCode, refused.body).toBe(409);
    }
  } finally {
    looks.most = most;
  }
  expect([readdirSync(at("bare")), readdirSync(at("harbour/series/empty"))]).toEqual([[".workspace"], [".workspace"]]);
});
