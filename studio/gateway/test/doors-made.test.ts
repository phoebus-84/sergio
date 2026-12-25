// A channel, a series and an episode made by the gateway are asked for by the
// doors (contracts doors.mjs), whole, before they have their name: where a
// person's settings, or a record of the engine's, would be one of their files,
// nothing is made; what the agent may make is made, with its settings, which
// set nothing; and beside a disk that does not answer a person's is made and
// the agent is told to ask again.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beginThread, threads } from "@studio/contracts/src/look-threads.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const HELD = new URL("../../contracts/scripts/lib/silent-disk.mjs", import.meta.url).href;
const was = { ...threads };
const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let top: string;
let root: string;
const tokens = { agent: "", operator: "" };
type Who = keyof typeof tokens;
const at = (...parts: string[]) => join(root, ...parts);
const post = (who: Who, url: string, payload: object = {}) => gateway.app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${tokens[who]}` } });

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  Object.assign(threads, { silentMs: 300, begin: () => beginThread(["--import", HELD]) });
  top = realpathSync(mkdtempSync(join(tmpdir(), "gw-doors-made-")));
  root = join(top, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent);
  tokens.operator = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
  for (const [url, payload] of [["/api/channels", { slug: "harbour", title: "Harbour" }], ["/api/channels/harbour/series", { slug: "boats", title: "Boats" }]] as const) {
    expect((await post("operator", url, payload)).statusCode).toBe(201);
  }
}, 60_000);
afterAll(async () => {
  rmSync(join(top, "silent"), { force: true });
  await gateway?.app.close();
  Object.assign(threads, was);
  rmSync(top, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

const KINDS: [kind: string, dir: (name: string) => string, file: string, ask: (name: string) => [url: string, payload: object]][] = [
  ["a channel", (name) => name, "README.md", (slug) => ["/api/channels", { slug, title: "New" }]],
  ["a series", (name) => `harbour/series/${name}`, "visual-bible.md", (slug) => ["/api/channels/harbour/series", { slug, title: "New" }]],
  ["an episode", (name) => `harbour/series/boats/episodes/${name}`, "episode.json", (slug) => ["/api/channels/harbour/series/boats/episodes", { slug, title: "New" }]],
  ["an episode begun by the runtime", (name) => `harbour/series/boats/episodes/${name}`, "episode.yaml", (name) => [`/api/channels/harbour/series/boats/episodes/${name}/init`, {}]],
];

describe.each(KINDS)("%s", (kind, dir, file, ask) => {
  const word = kind.replaceAll(" ", "-");
  it("is not made where one of its files would be a person's, by the agent, or the engine's, by anyone", async () => {
    for (const [who, link, error] of [
      ["agent", "harbour/series/kept/settings.yaml", "operator"],
      ["operator", "harbour/series/kept/episodes/kept/journal/events.jsonl", "ENGINE_RECORD"],
      ["agent", "harbour/series/kept/episodes/kept/journal/events.jsonl", "ENGINE_RECORD"],
    ] as const) {
      const name = `${word}-${error.toLowerCase().replace("_", "-")}-${who}`;
      mkdirSync(dirname(at(link)), { recursive: true });
      symlinkSync(at(dir(name), file), at(link));
      const refused = await post(who, ...ask(name));
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json()).toMatchObject({ error });
      expect(existsSync(at(dir(name)))).toBe(false);
      expect(readdirSync(dirname(at(dir(name)))).filter((each) => each.includes(name))).toEqual([]);
      rmSync(at("harbour/series/kept"), { recursive: true });
    }
  });

  it("is made for the agent, and for a person, where nothing is kept", async () => {
    for (const who of ["agent", "operator"] as const) {
      const made = await post(who, ...ask(`${word}-${who}`));
      expect(made.statusCode, made.body).toBeLessThan(300);
      expect(existsSync(at(dir(`${word}-${who}`), file))).toBe(true);
    }
  });

  it("is made for a person beside a disk that does not answer, and the agent is told to ask again", async () => {
    mkdirSync(join(top, "silent-disk", "far", "series"), { recursive: true });
    symlinkSync(join(top, "silent-disk", "far"), at("far"));
    writeFileSync(join(top, "silent"), "");
    try {
      const refused = await post("agent", ...ask(`${word}-beside-agent`));
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: "FILE_BUSY", message: expect.stringMatching(/^far does not answer: .*try again$/s) });
      expect(existsSync(at(dir(`${word}-beside-agent`)))).toBe(false);
      const made = await post("operator", ...ask(`${word}-beside-person`));
      expect(made.statusCode, made.body).toBeLessThan(300);
    } finally {
      rmSync(join(top, "silent"), { force: true });
      rmSync(at("far"));
    }
  });
}, 60_000);
