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
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { FREE } from "../src/unit-params.js";
import { createToolHost, runHostedTool, type ToolHost } from "../mcp/host.js";
import { openOperatorTools } from "../mcp/operator-tools.js";

/** In the content, and the names, of everything beside the library: in no request. */
const CONTENT = "LEAKED-CONTENT";

const PLACES = {
  channel: ["kitchen", "kitchen/series/basics", "kitchen/series/basics/episodes/ep-one"],
  film: ["tide", "tide/scenes/010-shore", "tide/scenes/010-shore/shots/010-sky"],
} as const;
type Kind = keyof typeof PLACES;
/** What stands in the library as a link to another disk, and what it is a copy of. */
const LINKED = [
  ["kitchen/series/basics/episodes/ep-one", "kitchen/series/basics/episodes/ep-far"],
  ["tide/scenes/010-shore/shots/010-sky", "tide/scenes/010-shore/shots/020-far"],
  ["tide", "tide-far"],
  ["kitchen/sources/walked", "kitchen/sources/far"],
] as const;
/** The level each parameter that names a unit is of; `source` is a channel's shared material, where a tool has it beside `episode`. */
const LEVEL: Record<string, 0 | 1 | 2> = { channel: 0, project: 0, owner: 0, film: 0, series: 1, scene: 1, episode: 2, shot: 2 };

let base: string;
let library: string;
let outside: string;
let kept: string;
let elsewhere: string;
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
    ["a leading .", ".held"], ["a leading _", "_held"],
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
  elsewhere = join(base, "another-disk");
  mkdirSync(library);
  mkdirSync(outside);
  fill(library, "Within");
  fill(outside, CONTENT);
  cpSync(outside, kept, { recursive: true });
  for (const place of Object.values(PLACES).flat()) {
    for (const name of [".held", "_held"]) {
      const held = join(dirname(join(library, place)), name);
      if (!existsSync(held)) cpSync(join(library, place), held, { recursive: true });
    }
  }
  // An episode, a shot, a film and a source that their owner keeps on another disk.
  for (const [place, link] of LINKED) {
    cpSync(join(library, place), join(elsewhere, link), { recursive: true });
    symlinkSync(join(elsewhere, link), join(library, link));
  }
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
const unitParamsOf = (tool: { name: string; parameters: unknown }) => {
  const properties = propertiesOf(tool);
  // What is a person's text and no unit's name is exempted by name (FREE), and has a test of its own.
  return Object.keys(properties).filter((name) => !Object.hasOwn(FREE[tool.name] ?? {}, `$.${name}`)).filter((name) => Object.hasOwn(LEVEL, name) || (name === "source" && "episode" in properties));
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
    for (const params of [{ channel: "../outside/kitchen", series: "basics", episode: "ep-one" }, { channel: "kitchen", series: "basics", episode: "../ep-one" }]) {
      expect((await run("pva_estimate_cost", { tool: "pva_generate_image", params })).thrown).toBeInstanceOf(UnitNameError);
    }
    for (const params of [{ film: "tide", channel: "../outside/kitchen" }, { film: "../outside/tide", channel: "kitchen" }]) {
      expect((await run("pva_cast", { action: "read", ...params })).thrown).toBeInstanceOf(UnitNameError);
    }
  });

  it("is refused by a tool added tomorrow, wherever its schema puts the unit", async () => {
    const { holdingUnitNames } = await import("../src/unit-params.js");
    const added = createToolHost({ mode: "mcp", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify() {}, setStatus() {}, message() {} });
    const unit = { type: "object", properties: { channel: { type: "string" }, source: { type: "string" } } };
    const schemas: Record<string, [object, (channel: string) => object]> = {
      pva_nested: [{ type: "object", properties: { unit } }, (channel) => ({ unit: { channel } })],
      pva_list: [{ type: "object", properties: { units: { type: "array", items: unit } } }, (channel) => ({ units: [{ channel: "kitchen" }, { channel }] })],
      pva_any: [{ anyOf: [unit, { type: "object", properties: { film: { type: "string" } } }] }, (film) => ({ film })],
      pva_one: [{ oneOf: [unit] }, (channel) => ({ channel })],
      pva_all: [{ allOf: [{ type: "object", properties: { at: { anyOf: [unit] } } }] }, (channel) => ({ at: { channel } })],
      pva_open: [{ type: "object", properties: { anything: {} } }, (shot) => ({ anything: { deep: [{ shot }] } })],
      pva_source: [{ type: "object", properties: { unit } }, (source) => ({ unit: { channel: "kitchen", source } })],
      pva_ref: [{ $ref: "#/$defs/unit", $defs: { unit } }, (channel) => ({ channel })],
    };
    const ran: string[] = [];
    const api = holdingUnitNames(added.api) as unknown as { registerTool(tool: object): void };
    for (const [name, [parameters]] of Object.entries(schemas)) api.registerTool({ name, description: name, parameters, execute: async () => { ran.push(name); return { content: [] }; } });
    for (const [name, [, params]] of Object.entries(schemas)) {
      for (const bad of ["../outside/kitchen", "a\\b", "_held"]) expect((await runHostedTool(added, name, params(bad))).thrown, `${name} ${bad}`).toBeInstanceOf(UnitNameError);
    }
    expect(ran).toEqual([]);
    for (const [name, [, params]] of Object.entries(schemas)) expect((await runHostedTool(added, name, params("Vol. 2"))).isError, name).toBe(false);
    expect(ran).toEqual(Object.keys(schemas));
  });

  it("is not looked for where such a word is a document's own: a cut's file, a manifest's fields, a workflow's inputs", async () => {
    for (const [name, params] of [
      ["pva_edit_cut", { film: "tide", ops: [{ op: "add-clip", track: "v1", clip: { id: "c", source: { project: "footage/sea.mp4" }, duration: 24 } }] }],
      ["pva_update_unit", { film: "tide", set: { metadata: { scene: "day / night" } } }],
      ["pva_comfyui_run", { channel: "kitchen", series: "basics", episode: "ep-one", workflow: "walked", inputs: { scene: "a / b" }, batch: [{ inputs: { shot: "../x" } }] }],
      ["pva_run_job", { job: "walked", units: [{ id: "one", params: { scene: "scenes/a.blend" } }] }],
      ["pva_estimate_cost", { tool: "pva_comfyui_run", params: { channel: "kitchen", inputs: { scene: "a / b" } } }],
    ] as const) {
      expect((await runHostedTool(host, name, params, { signal: AbortSignal.timeout(5_000) })).thrown, name).not.toBeInstanceOf(UnitNameError);
    }
  });

  it.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("is not looked for in what a clip of the footage is said to be for: a person's text, kept, filtered by and shown as given", async () => {
    const before = beside();
    const film = () => readdirSync(join(library, "tide"), { recursive: true, encoding: "utf-8" }).filter((name) => !name.startsWith("footage") && !name.includes(".cache")).sort();
    const units = film();
    const run = async (name: string, params: object) => {
      const result = await runHostedTool(host, name, { film: "tide", ...params });
      expect(result.isError, `${name} ${JSON.stringify(params)}: ${JSON.stringify(result.content)}`).toBe(false);
      return (result.content as unknown as { text: string }[]).map(({ text }) => text).join("\n");
    };
    const logged = () => (JSON.parse(readFileSync(join(library, "tide", "footage", "catalog.json"), "utf-8")) as { clips: { id: string; originalName: string; scene?: string; shot?: string }[] }).clips;
    let n = 0;
    for (const [scene, shot] of [["INT. KITCHEN / DAY", "3/4"], ["../x", "../../../outside/note.md"]] as const) {
      const name = `sea-${n += 1}.png`;
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=blue:s=3${n}x32`, "-frames:v", "1", join(base, name)]);
      await run("pva_ingest_footage", { files: [join(base, name)], scene, shot });
      const { id } = logged().find((clip) => clip.originalName === name)!;
      expect(logged().find((clip) => clip.id === id)).toMatchObject({ scene, shot });
      const found = await run("pva_footage", { scene });
      expect(found).toContain(`for ${scene}/${shot}`);
      expect(found.match(/sea-\d/g)!.every((clip) => name.startsWith(clip)), found).toBe(true);
      await run("pva_footage", { annotate: { id, scene: shot, shot: scene } });
      expect(logged().find((clip) => clip.id === id)).toMatchObject({ scene: shot, shot: scene });
      expect(await run("pva_footage", { scene: shot })).toContain(`for ${shot}/${scene}`);
    }
    // Nothing is made of the text but the log: no unit in the film, nothing beside the library.
    expect(film()).toEqual(units);
    expect(beside()).toBe(before);
  });

  it("has every place below the top of a tool's parameters said: a unit's name, or a document's own", async () => {
    // The places the schemas name one of the words in, or leave open to any. A new one is said here or in FREE.
    const SAID: Record<string, string> = {
      "pva_estimate_cost $.params": "another tool's call: held as that tool's, with its free places",
    };
    const found = new Set<string>();
    const atTop = new Set<string>();
    const walk = (tool: string, schema: unknown, at: string): void => {
      const node = (schema ?? {}) as Record<string, unknown>;
      const open = Object.keys(node).every((key) => key === "description") || (node.type === "object" && !node.properties);
      if (open) found.add(`${tool} ${at}`);
      for (const [name, inner] of Object.entries((node.properties ?? {}) as object)) {
        if (Object.hasOwn(LEVEL, name)) (at === "$" ? atTop : found).add(`${tool} ${at}.${name}`);
        walk(tool, inner, `${at}.${name}`);
      }
      if (node.items) walk(tool, node.items, `${at}[]`);
      for (const branch of [node.anyOf, node.oneOf, node.allOf].flat()) if (branch) walk(tool, branch, at);
    };
    for (const tool of host.tools.values()) walk(tool.name, tool.parameters, "$");
    const free = new Set(Object.entries(FREE).flatMap(([tool, places]) => Object.keys(places).map((place) => `${tool} ${place}`)));
    const isFree = (place: string) => [...free].some((said) => place === said || place.startsWith(`${said}.`) || place.startsWith(`${said}[`));
    expect([...found].filter((place) => !isFree(place)).sort()).toEqual(Object.keys(SAID).sort());
    // And no exemption outlives what it was for.
    expect([...free].filter((said) => ![...found, ...atTop].some((place) => place === said || place.startsWith(`${said}[`)))).toEqual([]);
  });

  it("is refused in a run a person asks of the gateway's host", async () => {
    const tools = await openOperatorTools({ cwd: library, environment: { AVG_LIBRARY_ROOT: library } });
    try {
      for (const params of [{ channel: "kitchen", series: "basics", episode: "../ep-one" }, { channel: "../outside/kitchen", series: "basics", episode: "ep-one" }]) {
        const result = await tools.run("pva_music", params, { signal: AbortSignal.timeout(5_000), context: { origin: "human", actor: "human", correlationId: "run_01KCAW2Q0000000000000000G1" }, onUpdate() {} });
        expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("is no name of a unit") }] });
        expect(JSON.stringify(result)).not.toContain(CONTENT);
      }
    } finally {
      await tools.close();
    }
  });

  describe("is refused by a tool that runs in a process of its own exactly as by one that runs in the gateway's", () => {
    /** The tools that run apart, and what each is given beside the unit. */
    const APART: Record<string, object> = {
      pva_music_render: { path: "music/a.strudel", cycles: 1 }, pva_release_model: {}, pva_render_graphics: { contentKind: "overlay", text: "t" }, pva_stitch_video_clips: {}, pva_synthesize_sound: {},
    };
    // One name a level: a way out, a separator, a name the library keeps.
    const UNITS = [{ channel: "../outside/kitchen", series: "basics", episode: "ep-one" }, { channel: "kitchen", series: "a\\b", episode: "ep-one" }, { channel: "tide", series: "010-shore", episode: "_held" }];
    /** What one run may take: it starts a process, which loads the studio's tools, some seconds on a busy machine. A test has three. */
    const A_RUN_MS = 20_000;

    it("these run apart, and no other", () => {
      expect([...host.tools.values()].filter((tool) => tool.apart).map(({ name }) => name).sort()).toEqual(Object.keys(APART).sort());
    });

    it.each(Object.entries(APART))("%s", async (name, given) => {
      const before = beside();
      const answers = async (here: boolean) => {
        const tools = await openOperatorTools({ cwd: library, environment: { AVG_LIBRARY_ROOT: library }, here });
        try {
          const all = [];
          // One after the other: few run at once, and a run's time begins when it is asked, also while it waits for its turn.
          for (const unit of UNITS) {
            const params = { ...(paramsFor(host.tools.get(name)!.parameters) as object), ...given, ...unit };
            const result = await tools.run(name, params, { signal: AbortSignal.timeout(A_RUN_MS), context: { origin: "human", actor: "human", correlationId: "run_01KCAW2Q0000000000000000G1" }, onUpdate() {} });
            all.push({ unit, isError: result.isError, stopped: result.stopped, content: result.content });
          }
          return all;
        } finally {
          await tools.close();
        }
      };
      const inOne = await answers(true);
      for (const { unit, isError, content } of inOne) expect([isError, JSON.stringify(content)], JSON.stringify(unit)).toEqual([true, expect.stringContaining("is no name of a unit")]);
      expect(await answers(false)).toEqual(inOne);
      expect(beside()).toBe(before);
    }, UNITS.length * A_RUN_MS);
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

  it("may be one its owner keeps on another disk, through a link: read, and written, as it was", async () => {
    const run = async (name: string, params: object) => {
      const result = await runHostedTool(host, name, params);
      expect(result.isError, `${name} ${JSON.stringify(params)}: ${JSON.stringify(result.content)}`).toBe(false);
      return JSON.stringify(result.content);
    };
    for (const unit of [{ channel: "kitchen", series: "basics", episode: "ep-far" }, { channel: "tide", series: "010-shore", episode: "020-far" }, { channel: "kitchen", source: "far" }]) {
      await run("pva_music", unit);
      await run("pva_check_provenance", unit);
    }
    expect(await run("pva_film", { film: "tide-far" })).toContain("Within");
    await run("pva_update_unit", { film: "tide", scene: "010-shore", shot: "020-far", set: { title: "Far" } });
    expect(readFileSync(join(elsewhere, LINKED[1][1], "shot.yaml"), "utf-8")).toContain("Far");
    await run("pva_create_scene", { film: "tide-far", slug: "020-made", title: "Made" });
    expect(existsSync(join(elsewhere, "tide-far", "scenes", "020-made", "scene.yaml"))).toBe(true);
    // A tool that holds its unit's own path by the path guard (#280) goes on refusing one: that is its rule, not this one's.
    const refused = await runHostedTool(host, "pva_music_check", { channel: "kitchen", series: "basics", episode: "ep-far", path: "README.md" });
    expect(JSON.stringify(refused.content)).toContain("through a symbolic link");
  });
});
