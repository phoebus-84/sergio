// The files that say what a person pays (ADR-0115), through the file routes: a
// `budget:` in a settings.yaml, of any level, is a person's to change, as
// `agent.mode` is; the rest of the file stays the agent's. And the library's
// .render is reached by no link: the prices a person writes there are not the
// agent's, and the records of rented machines are nobody's but the engine's.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let root: string;
let keys: string;
const tokens = { agent: "", operator: "" };
const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string) => {
  mkdirSync(dirname(at(file)), { recursive: true });
  writeFileSync(at(file), text);
};
const read = (file: string) => (existsSync(at(file)) ? readFileSync(at(file), "utf-8") : null);
const ask = (who: keyof typeof tokens, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = mkdtempSync(join(tmpdir(), "gw-money-"));
  keys = mkdtempSync(join(tmpdir(), "gw-money-keys-"));
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent);
  tokens.operator = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
}, 60_000);

beforeEach(() => {
  for (const name of ["harbour", "tide", ".render", "kept"]) rmSync(at(name), { recursive: true, force: true });
  put("harbour/channel.md", "# Harbour\n");
  put("harbour/series/boats/series.md", "# Boats\n");
  put("harbour/series/boats/episodes/one/episode.json", "{}");
  put("harbour/series/boats/episodes/one/journal/events.jsonl", "");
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

/** The route of each level's files, and the level's folder. */
const LEVELS: [what: string, route: string, dir: string][] = [
  ["a channel", "/api/channels/harbour", "harbour"],
  ["a series", "/api/channels/harbour/series/boats", "harbour/series/boats"],
  ["an episode", "/api/channels/harbour/series/boats/episodes/one", "harbour/series/boats/episodes/one"],
  ["a film", "/api/channels/tide", "tide"],
  ["a scene", "/api/channels/tide/series/shore", "tide/scenes/shore"],
  ["a shot", "/api/channels/tide/series/shore/episodes/close", "tide/scenes/shore/shots/close"],
];
const FIVE = "budget:\n  currency: USD\n  limitMicros: 5000000\n";

describe("a budget in a settings.yaml", () => {
  for (const [what, route, dir] of LEVELS) {
    it(`${what}'s: the agent neither makes, raises, spoils nor removes one, a person does, and the rest of the file is the agent's`, async () => {
      const file = `${dir}/settings.yaml`;
      const write = (who: keyof typeof tokens, content: string) => ask(who, "PUT", `${route}/files`, { path: "settings.yaml", content });
      const refused = async (answer: ReturnType<typeof ask>, was: string | null) => {
        const res = await answer;
        expect(res.statusCode, res.body).toBe(403);
        expect(res.json()).toMatchObject({ error: "operator", message: expect.stringContaining("budget") });
        expect(read(file)).toBe(was);
      };
      await refused(write("agent", FIVE), null);
      expect((await write("operator", FIVE)).statusCode).toBeLessThan(300);
      await refused(write("agent", FIVE.replace("5000000", "50000000")), FIVE);
      await refused(write("agent", "notes: none\n"), FIVE);
      await refused(write("agent", `${FIVE}: [`), FIVE);
      await refused(ask("agent", "DELETE", `${route}/files?path=settings.yaml`), FIVE);
      await refused(ask("agent", "POST", `${route}/move`, { from: "settings.yaml", to: "old.yaml" }), FIVE);
      const more = `# ours\n${FIVE}notes: seen\n`;
      const kept = await write("agent", more);
      expect(kept.statusCode, kept.body).toBeLessThan(300);
      expect(read(file)).toBe(more);
      // The same budget otherwise written: its keys in another order, on one line.
      const same = await write("agent", "budget: { limitMicros: 5000000, currency: USD } # five\nnotes: seen\n");
      expect(same.statusCode, same.body).toBeLessThan(300);
      await refused(write("agent", "x: &a\n  budget: { limitMicros: 9 }\n<<: *a\n"), "budget: { limitMicros: 5000000, currency: USD } # five\nnotes: seen\n");
    });
  }

  it("is not brought to a level by the agent by a move, and goes with its level when that is renamed", async () => {
    const route = "/api/channels/harbour/series/boats";
    put("harbour/series/boats/notes/settings.yaml", FIVE);
    const brought = await ask("agent", "POST", `${route}/move`, { from: "notes/settings.yaml", to: "episodes/one/settings.yaml" });
    expect(brought.statusCode, brought.body).toBe(403);
    put("harbour/series/boats/notes/episode.json", "{}");
    const level = await ask("agent", "POST", `${route}/move`, { from: "notes", to: "episodes/two" });
    expect(level.statusCode, level.body).toBe(403);
    put("harbour/series/boats/episodes/one/settings.yaml", FIVE);
    const renamed = await ask("agent", "POST", `${route}/move`, { from: "episodes/one", to: "episodes/three" });
    expect(renamed.statusCode, renamed.body).toBeLessThan(300);
    expect(read("harbour/series/boats/episodes/three/settings.yaml")).toBe(FIVE);
  });

  it("is held where an episode keeps its settings through a link", async () => {
    put("harbour/kept/one.yaml", FIVE);
    symlinkSync(at("harbour/kept/one.yaml"), at("harbour/series/boats/episodes/one/settings.yaml"));
    const res = await ask("agent", "PUT", "/api/channels/harbour/files", { path: "kept/one.yaml", content: "notes: none\n" });
    expect(res.statusCode, res.body).toBe(403);
    expect(read("harbour/kept/one.yaml")).toBe(FIVE);
  });
});

describe("what the library's .render keeps, reached from a channel through a link", () => {
  const route = "/api/channels/harbour/files";
  it("a person's prices are not the agent's to write", async () => {
    for (const name of ["machines.json", "worldlabs-atlas.json", "settings.yaml"]) {
      const [text, other] = name === "settings.yaml" ? [FIVE, "notes: none\n"] : ["{}", "{ }"];
      put(`harbour/kept/${name}`, text);
      mkdirSync(at(".render"), { recursive: true });
      symlinkSync(at(`harbour/kept/${name}`), at(".render", name));
      const path = `kept/${name}`;
      for (const res of [await ask("agent", "PUT", route, { path, content: other }), await ask("agent", "DELETE", `${route}?path=${path}`)]) {
        expect(res.statusCode, `${name}: ${res.body}`).toBe(403);
        expect(res.json().error).toBe("operator");
      }
      expect(read(`harbour/${path}`)).toBe(text);
      expect((await ask("operator", "PUT", route, { path, content: other })).statusCode, name).toBeLessThan(300);
    }
  });

  it("the records of rented machines are nobody's", async () => {
    put("harbour/kept/leases/a.json", "{}");
    put("harbour/kept/speeds.json", "{}");
    put("harbour/kept/approvals/cloud-gpu.json", "{}");
    mkdirSync(at(".render"), { recursive: true });
    symlinkSync(at("harbour/kept/leases"), at(".render/leases"));
    symlinkSync(at("harbour/kept/approvals"), at(".render/approvals"));
    symlinkSync(at("harbour/kept/speeds.json"), at(".render/rented-speeds.json"));
    for (const path of ["kept/leases/a.json", "kept/speeds.json", "kept/approvals/cloud-gpu.json"]) for (const who of ["agent", "operator"] as const) {
      const res = await ask(who, "PUT", route, { path, content: "{ }" });
      expect(res.statusCode, `${path}: ${res.body}`).toBe(403);
      expect(res.json()).toMatchObject({ error: "ENGINE_RECORD", details: { record: "rentals" } });
      expect(validateLevelFiles("EngineRecordRefusal", res.json())).toEqual([]);
      expect(read(`harbour/${path}`)).toBe("{}");
    }
  });

  it(".render is no channel: no route of a level's files reaches it", async () => {
    put(".render/machines.json", "{}");
    for (const channel of [".render", "%2erender"]) {
      const res = await ask("agent", "PUT", `/api/channels/${channel}/files`, { path: "machines.json", content: "{ }" });
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    }
    expect(read(".render/machines.json")).toBe("{}");
  });
});
