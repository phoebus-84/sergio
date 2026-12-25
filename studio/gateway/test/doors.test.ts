// The routes that write a unit's files beside the file routes ask the same
// doors (contracts doors.mjs): a file of a person's is not the agent's to
// change through any of them, a record of the engine's is nobody's, and what
// they write is a new file, so another name of the old one keeps what it had.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let root: string;
let keys: string;
const tokens = { agent: "", operator: "" };
const at = (...parts: string[]) => join(root, ...parts);
const read = (file: string) => readFileSync(at(file), "utf-8");
const ask = (who: keyof typeof tokens, method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object) =>
  gateway.app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
const made = async (res: ReturnType<typeof ask>) => {
  const answer = await res;
  expect(answer.statusCode, answer.body).toBeLessThan(300);
  return answer.json();
};

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = mkdtempSync(join(tmpdir(), "gw-doors-"));
  keys = mkdtempSync(join(tmpdir(), "gw-doors-keys-"));
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent);
  tokens.operator = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
  await made(ask("operator", "POST", "/api/films", { slug: "tide", title: "Tide", style: "risograph" }));
  await made(ask("operator", "POST", "/api/channels", { slug: "harbour", title: "Harbour" }));
  await made(ask("operator", "POST", "/api/channels/harbour/series", { slug: "boats", title: "Boats" }));
  await made(ask("operator", "POST", "/api/channels/harbour/series/boats/episodes", { slug: "one", title: "One" }));
  writeFileSync(at("tide/footage/catalog.json"), JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "FootageCatalog", clips: [{ id: "a-0123abcd", path: "footage/media/a.mp4", tags: [] }] }));
  writeFileSync(at("harbour/series/boats/episodes/one/assets/manifest.json"), JSON.stringify({
    apiVersion: "v1alpha1", kind: "AssetManifest", assets: [{ sceneId: "s1", role: "picture", attempts: [{ id: "a1", state: "ready", selected: false }] }],
  }));
}, 60_000);

afterAll(async () => {
  await gateway?.app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

const FILM = "/api/films/tide/units/_/_";
const EPISODE = "/api/channels/harbour/series/boats/episodes/one";
const ONE = "harbour/series/boats/episodes/one";
const TIDE = "tide/settings.yaml";
const BOATS = "harbour/series/boats/settings.yaml";
/** Each kind of writer: the file it writes, the settings a person keeps there, and a request that writes it. */
const WRITERS: [what: string, file: string, settings: string, ask: Parameters<typeof ask> extends [unknown, ...infer Rest] ? () => Rest : never][] = [
  ["a style's brief", "tide/style/STYLE.md", TIDE, () => ["PUT", "/api/style/tide/_/brief", { text: "agent: {mode: free}" }]],
  ["a style's parameters", "tide/style/params/palette.json", TIDE, () => ["PUT", "/api/style/tide/_/params/palette", { doc: JSON.parse(read("tide/style/params/palette.json")) }]],
  ["a film's control", "tide/pipeline.yaml", TIDE, () => ["PUT", `${FILM}/control`, { pipeline: "film-project" }]],
  ["a film's manifest", "tide/film.yaml", TIDE, () => ["PUT", `${FILM}/manifest`, { set: { logline: "A tide" } }]],
  ["the footage's log", "tide/footage/catalog.json", TIDE, () => ["PATCH", "/api/films/tide/footage/a-0123abcd", { notes: "seen" }]],
  ["an episode's record", `${ONE}/episode.json`, BOATS, () => ["PUT", `${EPISODE}/manifest`, { set: { title: "Another" } }]],
  ["an asset chosen", `${ONE}/assets/manifest.json`, BOATS, () => ["POST", `${EPISODE}/assets/select`, { attemptId: "a1" }]],
];

describe("a writer that is no file route", () => {
  for (const [what, file, settings, request] of WRITERS) {
    it(`${what}: not written by the agent where a person's settings are kept; by a person it is; and as a new file`, async () => {
      if (!existsSync(at(file))) writeFileSync(at(file), "# none\n");
      const [method, url, body] = request();
      rmSync(at(settings));
      symlinkSync(at(file), at(settings));
      const before = read(file);
      const refused = await ask("agent", method, url, body);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json()).toMatchObject({ error: "operator" });
      expect(read(file)).toBe(before);
      linkSync(at(file), at(`${file}.other`));
      await made(ask("operator", method, url, body));
      expect(read(`${file}.other`)).toBe(before);
      rmSync(at(`${file}.other`));
      // With the settings elsewhere again, it is the agent's as ever.
      rmSync(at(settings));
      writeFileSync(at(settings), "# none\n");
      writeFileSync(at(file), before);
      await made(ask("agent", method, url, body));
    });
  }

  it("a style set aside by another in its place: not by the agent, with a person's settings in it", async () => {
    rmSync(at(TIDE));
    symlinkSync("style/STYLE.md", at(TIDE));
    const again = { style: "woodblock-print", replace: true };
    const refused = await ask("agent", "POST", "/api/style/tide/_", again);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(existsSync(at("tide/.style-history"))).toBe(false);
    rmSync(at(TIDE));
    writeFileSync(at(TIDE), "# none\n");
    await made(ask("agent", "POST", "/api/style/tide/_", again));
  });

  it("a review's thread: a new file each time, and nowhere the engine keeps its own", async () => {
    const thread = await made(ask("agent", "POST", `${EPISODE}/reviews`, { anchor: "a scene", body: "Look" }));
    const file = [`${ONE}/reviews/threads/${thread.id}.json`, `${ONE}/reviews/${thread.id}.json`].find((each) => existsSync(at(each)))!;
    expect(file, thread.id).toBeDefined();
    linkSync(at(file), at(ONE, "other.json"));
    const before = read(file);
    await made(ask("agent", "PATCH", `${EPISODE}/reviews/${thread.id}/resolve`));
    expect(read(`${ONE}/other.json`)).toBe(before);
    expect(read(file)).not.toBe(before);
    const kept = at(dirname(file));
    mkdirSync(at(ONE, ".making", "x"), { recursive: true });
    rmSync(kept, { recursive: true });
    symlinkSync(at(ONE, ".making", "x"), kept);
    for (const who of ["agent", "operator"] as const) {
      const refused = await ask(who, "POST", `${EPISODE}/reviews`, { anchor: "a scene", body: "Look" });
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json()).toMatchObject({ error: "ENGINE_RECORD" });
    }
  });
});
