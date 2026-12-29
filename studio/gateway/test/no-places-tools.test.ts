// The studio's own tools, run as a person runs one: what a tool says is said by
// others too (a template's folder, a workflow's, a program's words), and names
// no place of the machine (no-places.test.ts asks the routes themselves).
// Every tool that is free or only reads is run, with no key and no network.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { FREE_TOOLS } from "@studio/agent/src/cost-tools.ts";
import { PROVIDER_KEYS } from "@studio/contracts/src/provider-keys.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

type Doc = Record<string, any>;
const ENGINE = resolve(import.meta.dirname, "../../..");
const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const SHOT = "/api/channels/tide/series/010-shore/episodes/010-sky";

/** A body a JSON schema takes, as far as one is made without guessing: a pattern's value is not. */
function bodyFor(schema: unknown): unknown {
  const node = (schema ?? {}) as Record<string, unknown>;
  if ("const" in node) return node.const;
  if (Array.isArray(node.enum)) return node.enum[0];
  if ("default" in node) return node.default;
  const branches = (node.anyOf ?? node.oneOf) as unknown[] | undefined;
  if (Array.isArray(branches) && branches.length > 0) return bodyFor(branches[0]);
  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  switch (type) {
    case "object": {
      const properties = (node.properties ?? {}) as Record<string, unknown>;
      const required = (node.required ?? []) as string[];
      return Object.fromEntries(required.filter((key) => key in properties).map((key) => [key, bodyFor(properties[key])]));
    }
    case "array": return Array.from({ length: Number(node.minItems ?? 0) }, () => bodyFor(node.items));
    case "integer":
    case "number": return Number(node.minimum ?? 0);
    case "boolean": return false;
    case "null": return null;
    case "string": return "walked-body".padEnd(Number(node.minLength ?? 0), "x").slice(0, Number(node.maxLength ?? 64));
    default: return {};
  }
}

describe("a run of the studio's own tools", () => {
  let studio: GatewayInstance;
  let at: string;
  let own: string;
  let key: string;

  beforeAll(async () => {
    at = mkdtempSync(join(tmpdir(), "gw-no-places-tools-"));
    own = join(at, "library");
    for (const folder of ["home", "keys", "library/kitchen/series/basics/episodes/ep-one/notes"]) mkdirSync(join(at, folder), { recursive: true });
    writeFileSync(join(own, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
    writeFileSync(join(own, "kitchen/series/basics/episodes/ep-one/notes/a.md"), "# a\n");
    createFilm(own, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(own, { film: "tide", slug: "010-shore", title: "The shore" });
    createShot(own, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    vi.stubEnv("HOME", join(at, "home"));
    vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
    vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
    vi.stubEnv("AVG_AGENT_BACKEND", undefined);
    vi.stubEnv("AVG_PI_COMMAND", "/nowhere/pi");
    for (const { name } of PROVIDER_KEYS) vi.stubEnv(name, "");
    // Nothing is asked of the network, here or in a tool's own process.
    vi.stubGlobal("fetch", async (url: unknown) => { throw new Error(`nothing is asked of the network by this test: ${String(url)}`); });
    for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) vi.stubEnv(name, "http://127.0.0.1:9");
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(at, "keys", "token");
    config.operatorKey.file = join(at, "keys", "operator-key");
    config.agentChoiceFile = join(at, "keys", "agent-choice.json");
    config.libraryRoots = [own];
    config.logging.level = "fatal";
    studio = await createGateway(config, resolveToken(config.token), undefined, { previewsDir: join(at, "previews"), keys: { env: {}, envFile: () => null } });
    key = resolveOperatorKey(config.operatorKey.file);
  }, 60_000);
  afterAll(async () => {
    await studio?.stop();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(at, { recursive: true, force: true });
  });

  it("says no place of the machine, whatever the tool answers", async () => {
    const headers = { authorization: `Bearer ${key}` };
    const { tools } = (await studio.app.inject({ url: "/api/tools", headers })).json() as { tools: { name: string; readOnly: boolean; parameters: Doc }[] };
    const runs = tools.filter(({ name, readOnly }) => readOnly || FREE_TOOLS.includes(name));
    const saying: string[] = [];
    const ran: string[] = [];
    await Promise.all(runs.map(async ({ name, parameters }) => {
      const params = { ...(bodyFor(parameters) as Doc), ...(name === "pva_estimate_cost" ? { tool: "pva_generate_image", params: {} } : {}) };
      for (const unit of ["channel", "series", "episode", "film", "scene", "shot"]) delete params[unit];
      let unit = EPISODE;
      let run = await studio.app.inject({ method: "POST", url: `${unit}/tool-runs`, headers, payload: { tool: name, params } });
      if (run.json().error === "UNIT_MISMATCH") {
        unit = SHOT;
        run = await studio.app.inject({ method: "POST", url: `${unit}/tool-runs`, headers, payload: { tool: name, params } });
      }
      const { id, state } = run.json() as { id?: string; state?: string };
      if (id && state === "running") {
        await vi.waitFor(async () => {
          run = await studio.app.inject({ url: `${unit}/tool-runs/${id}`, headers });
          expect(run.json().state, name).not.toBe("running");
        }, { timeout: 60_000, interval: 50 });
      }
      if (["completed", "failed"].includes(run.json().state)) ran.push(name);
      const said = [own, realpathSync(own), join(at, "home"), ENGINE].filter((place) => run.body.includes(place));
      if (said.length > 0) saying.push(`${name}: ${said.join(", ")}`);
    }));
    expect(saying).toEqual([]);
    // They did run: the two that name what the engine and its person keep, and nearly every other.
    expect(ran).toEqual(expect.arrayContaining(["pva_styles", "pva_comfyui_workflows"]));
    expect(ran.length).toBeGreaterThan(runs.length * 0.8);
  }, 180_000);
});
