/**
 * A unit named to a tool never leads out of the library. Every tool the
 * extension registers with a parameter that names a unit (its own list, so one
 * added later is asked too) is run through the host the MCP server and
 * `studio:tool` use, with each such parameter in turn made hostile, over a
 * scratch library with a folder beside it that holds a channel and a film of
 * its own. Each is refused before the tool runs, says nothing of what is
 * beside the library, and leaves it as it was.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { createToolHost, runHostedTool, type ToolHost } from "../mcp/host.js";
import { openOperatorTools } from "../mcp/operator-tools.js";

/** In the content, and the names, of everything beside the library: in no request. */
const CONTENT = "LEAKED-CONTENT";

const PLACES = {
  channel: ["kitchen", "kitchen/series/basics", "kitchen/series/basics/episodes/ep-one"],
  film: ["tide", "tide/scenes/010-shore", "tide/scenes/010-shore/shots/010-sky"],
} as const;
type Kind = keyof typeof PLACES;
/** The level each parameter that names a unit is of; `source` is a channel's shared material, where a tool has it beside `episode`. */
const LEVEL: Record<string, 0 | 1 | 2> = { channel: 0, project: 0, owner: 0, film: 0, series: 1, scene: 1, episode: 2, shot: 2 };

let base: string;
let library: string;
let outside: string;
let kept: string;
let host: ToolHost;
const fetched: string[] = [];

const put = (file: string, content: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

function fill(root: string, says: string): void {
  createFilm(root, { slug: "tide", title: says, format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: says });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: says, source: "generated" });
  for (const places of Object.values(PLACES)) {
    for (const place of places) {
      put(join(root, place, "README.md"), `${says}\n`);
      put(join(root, place, "journal", "events.jsonl"), "");
      put(join(root, place, `${says}.md`), `${says}\n`);
      put(join(root, place, "skills", "walked", "SKILL.md"), `---\nname: walked\ndescription: ${says}\n---\n${says}\n`);
    }
  }
  put(join(root, "kitchen", "channel.json"), JSON.stringify({ title: says }));
  put(join(root, "kitchen", "sources", "walked", "README.md"), `${says}\n`);
}

const up = (n: number) => "../".repeat(n);

function hostile(kind: Kind, param: string): [string, string][] {
  const [level, place, there] = param === "source"
    ? [0.5, "kitchen/sources/walked", "walked"] as const
    : [LEVEL[param]!, PLACES[kind][LEVEL[param]!]!, PLACES[kind][LEVEL[param]!]!.split("/").at(-1)!] as const;
  const away = `${up(level * 2 + 1)}outside/${place}`;
  return [
    ["`..`", ".."], ["`.`", "."], ["../", away], ["a name and then ../", `${there}/../${away}`], ["..\\", away.replaceAll("/", "\\")],
    ["../, encoded", encodeURIComponent(away)], ["an absolute path", join(outside, place)], ["a NUL", `${there}\u0000`],
    ["a leading .", ".held"], ["a leading _", "_held"], ["a link that leads outside", param === "film" || (kind === "film" && level === 0) ? "out-film" : "out-link"],
  ];
}

/** Parameters a tool's schema takes, as far as they are made without guessing. */
function paramsFor(schema: unknown): unknown {
  const node = (schema ?? {}) as Record<string, unknown>;
  if ("const" in node) return node.const;
  if (Array.isArray(node.enum)) return node.enum[0];
  const branch = ((node.anyOf ?? node.oneOf) as unknown[] | undefined)?.[0];
  if (branch) return paramsFor(branch);
  switch (node.type) {
    case "object": return Object.fromEntries(((node.required ?? []) as string[]).map((key) => [key, paramsFor(((node.properties ?? {}) as Record<string, unknown>)[key])]));
    case "array": return Array.from({ length: Number(node.minItems ?? 0) }, () => paramsFor(node.items));
    case "integer":
    case "number": return Number(node.minimum ?? 1);
    case "boolean": return false;
    default: return node.type === "string" ? "walked" : {};
  }
}

const beside = () => readdirSync(outside, { recursive: true, encoding: "utf-8" }).sort()
  .map((name) => `${name}\u0000${lstatSync(join(outside, name)).isFile() ? readFileSync(join(outside, name), "latin1") : ""}`).join("\n");

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "pva-unit-address-")));
  library = join(base, "library");
  outside = join(base, "outside");
  kept = join(base, "kept");
  mkdirSync(library);
  mkdirSync(outside);
  fill(library, "Within");
  fill(outside, CONTENT);
  cpSync(outside, kept, { recursive: true });
  for (const [kind, places] of Object.entries(PLACES)) {
    places.forEach((place, level) => {
      const folder = dirname(join(library, place));
      symlinkSync(join(outside, place), join(folder, kind === "film" && level === 0 ? "out-film" : "out-link"));
      for (const name of [".held", "_held"]) if (!existsSync(join(folder, name))) cpSync(join(library, place), join(folder, name), { recursive: true });
    });
  }
  symlinkSync(join(outside, "kitchen", "sources", "walked"), join(library, "kitchen", "sources", "out-link"));
  // No provider is ever reached, nor a gateway: what a tool asks of either is noted, and refused.
  vi.stubGlobal("fetch", async (address: unknown) => {
    fetched.push(String((address as Request).url ?? address));
    throw new Error("nothing is fetched here");
  });
  vi.stubEnv("AVG_LIBRARY_ROOT", library);
  vi.stubEnv("AVG_GATEWAY_URL", "http://127.0.0.1:9");
  host = createToolHost({ mode: "mcp", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify() {}, setStatus() {}, message() {} });
  const { default: extension } = await import("../extensions/index.js");
  await (extension as unknown as (api: unknown) => void)(host.api);
}, 120_000);

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

const propertiesOf = (tool: { parameters: unknown }) => ((tool.parameters as { properties?: Record<string, unknown> }).properties ?? {});
/** The parameters of a tool that name a unit, or a channel's source. */
const unitParamsOf = (tool: { parameters: unknown }) => {
  const properties = propertiesOf(tool);
  return Object.keys(properties).filter((name) => Object.hasOwn(LEVEL, name) || (name === "source" && "episode" in properties));
};

describe("a unit named to a tool", () => {
  it("is refused by every tool that takes one, when it leads out of the library, and nothing beside it is read or touched", async () => {
    const tools = [...host.tools.values()].filter((tool) => unitParamsOf(tool).length > 0);
    expect(tools.length).toBeGreaterThan(90);
    const before = beside();
    const wrong: string[] = [];
    let asked = 0;
    for (const tool of tools) {
      const properties = propertiesOf(tool);
      const kinds: Kind[] = "film" in properties ? ["film"] : ["channel", "film"];
      for (const kind of kinds) {
        for (const param of unitParamsOf(tool)) {
          if (param === "source" && kind === "film") continue;
          for (const [what, value] of hostile(kind, param)) {
            const named = Object.fromEntries(Object.keys(properties)
              .filter((name) => Object.hasOwn(LEVEL, name) && !(param === "source" && LEVEL[name]! > 0))
              .map((name) => [name, PLACES[kind][LEVEL[name]!]!.split("/").at(-1)!]));
            const result = await runHostedTool(host, tool.name, { ...(paramsFor(tool.parameters) as object), ...named, [param]: value }, { signal: AbortSignal.timeout(5_000) });
            asked += 1;
            const said = JSON.stringify([result.content, result.details]);
            let why: string | null = null;
            if (said.includes(CONTENT)) why = "READ what is beside the library";
            else if (!(result.thrown instanceof UnitNameError)) why = `was not refused for its name: ${result.isError ? "error" : "ANSWERED"} ${said.slice(0, 110)}`;
            if (beside() !== before) {
              why = "WROTE beside the library";
              rmSync(outside, { recursive: true });
              cpSync(kept, outside, { recursive: true });
            }
            if (why) wrong.push(`${tool.name} ${param} (${kind}) ${what}: ${why}`);
          }
        }
      }
    }
    expect(asked).toBeGreaterThan(2000);
    if (wrong.length > 0) throw new Error(`${wrong.length} of ${asked} were not refused:\n${wrong.join("\n")}`);
    expect(fetched).toEqual([]);
  }, 300_000);

  it("is refused in the call that pva_estimate_cost is asked about, and where a tool takes a channel and a film", async () => {
    const run = (name: string, params: object) => runHostedTool(host, name, params);
    for (const params of [{ channel: "../outside/kitchen", series: "basics", episode: "ep-one" }, { channel: "kitchen", series: "basics", episode: "out-link" }]) {
      expect((await run("pva_estimate_cost", { tool: "pva_generate_image", params })).thrown).toBeInstanceOf(UnitNameError);
    }
    for (const params of [{ film: "tide", channel: "../outside/kitchen" }, { film: "out-film", channel: "kitchen" }]) {
      expect((await run("pva_cast", { action: "read", ...params })).thrown).toBeInstanceOf(UnitNameError);
    }
  });

  it("is refused in a run a person asks of the gateway's host", async () => {
    const tools = await openOperatorTools({ cwd: library, environment: { AVG_LIBRARY_ROOT: library } });
    try {
      for (const params of [{ channel: "kitchen", series: "basics", episode: "out-link" }, { channel: "../outside/kitchen", series: "basics", episode: "ep-one" }]) {
        const result = await tools.run("pva_music", params, { signal: AbortSignal.timeout(5_000), context: { origin: "human", actor: "human", correlationId: "run_01KCAW2Q0000000000000000G1" }, onUpdate() {} });
        expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("is no") }] });
        expect(JSON.stringify(result)).not.toContain(CONTENT);
      }
    } finally {
      await tools.close();
    }
  });

  it("is taken as a person wrote it: not a slug, a film's level by `_`, an optional name left empty", async () => {
    for (const [name, params] of [
      ["pva_film", { film: "tide" }], ["pva_film", { film: "tide", scene: "010-shore" }],
      ["pva_music", { channel: "tide", series: "010-shore", episode: "_" }], ["pva_film", { film: "tide", scene: "" }],
      ["pva_music", { channel: "kitchen", source: "walked" }], ["pva_music", { channel: "Vol.2", series: "S.1", episode: "Ep.One" }],
    ] as const) {
      mkdirSync(join(library, "Vol.2", "series", "S.1", "episodes", "Ep.One"), { recursive: true });
      const result = await runHostedTool(host, name, params);
      expect(result.thrown, `${name} ${JSON.stringify(params)}`).not.toBeInstanceOf(UnitNameError);
      expect(result.isError, `${name} ${JSON.stringify(params)}: ${JSON.stringify(result.content)}`).toBe(false);
    }
  });
});
