/**
 * No parameter of any tool reaches a folder only the engine reads (ADR-0103):
 * a level's `.requests`, whose answers are one credential's. Every text of
 * every tool the extension registers (its own list, so one added later is
 * asked too), at whatever depth its schema has it, is given a path there, by
 * its text and through a link, and each call is refused before the tool runs.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PATH_ENGINE_ONLY } from "@studio/contracts/src/path-guard.mjs";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { namesUnit } from "@studio/contracts/src/unit-address.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { createToolHost, runHostedTool, type ToolHost } from "../mcp/host.js";

const NAMES: Record<string, string> = { channel: "kitchen", project: "kitchen", owner: "kitchen", series: "basics", episode: "ep-one", film: "tide", scene: "010-shore", shot: "010-sky" };
const EPISODE = "kitchen/series/basics/episodes/ep-one";
const SHOT = "tide/scenes/010-shore/shots/010-sky";
const KEY = `${"0".repeat(64)}.json`;
let library: string;
let host: ToolHost;

beforeAll(async () => {
  library = realpathSync(mkdtempSync(join(tmpdir(), "pva-engine-only-")));
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated" });
  for (const unit of [EPISODE, SHOT, "tide", "tide/scenes/010-shore", "kitchen", "kitchen/series/basics"]) {
    mkdirSync(join(library, unit, ".requests"), { recursive: true });
    writeFileSync(join(library, unit, ".requests", KEY), JSON.stringify({ answer: "KEPT-ANSWER" }));
    symlinkSync(join(library, unit, ".requests", KEY), join(library, unit, "linked.json"));
  }
  vi.stubGlobal("fetch", async () => { throw new Error("nothing is fetched here"); });
  vi.stubEnv("AVG_LIBRARY_ROOT", library);
  vi.stubEnv("AVG_GATEWAY_URL", "http://127.0.0.1:9");
  host = createToolHost({ mode: "mcp", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify() {}, setStatus() {}, message() {} });
  const { default: extension } = await import("../extensions/index.js");
  await (extension as unknown as (api: unknown) => void)(host.api);
}, 120_000);

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(library, { recursive: true, force: true });
});

type Node = { type?: string; enum?: unknown[]; const?: unknown; properties?: Record<string, Node>; items?: Node; anyOf?: Node[]; oneOf?: Node[]; additionalProperties?: Node | boolean };

/** Every place of a schema that holds a text a caller writes, as a function from the text to the parameters around it. */
function texts(node: Node, at = "$"): { at: string; put: (text: string) => unknown }[] {
  if (node.enum || "const" in node) return [];
  const branches = node.anyOf ?? node.oneOf;
  if (branches) return branches.flatMap((branch, i) => texts(branch, `${at}|${i}`));
  if (node.type === "string") return [{ at, put: (text) => text }];
  if (node.type === "array" && node.items) return texts(node.items, `${at}[]`).map(({ at: below, put }) => ({ at: below, put: (text) => [put(text)] }));
  const open = typeof node.additionalProperties === "object" ? { any: node.additionalProperties } : {};
  return Object.entries({ ...node.properties, ...open }).flatMap(([name, property]) =>
    texts(property, `${at}.${name}`).map(({ at: below, put }) => ({ at: below, put: (text) => ({ [name]: put(text) }) })));
}

describe("a path into what only the engine reads", () => {
  it("is refused in every text of every tool, by its words and through a link, before the tool runs", async () => {
    const wrong: string[] = [];
    let asked = 0;
    for (const tool of host.tools.values()) {
      const schema = tool.parameters as Node;
      const unit = Object.fromEntries(Object.keys(schema.properties ?? {}).filter((name) => Object.hasOwn(NAMES, name)).map((name) => [name, NAMES[name]!]));
      const dir = "shot" in unit ? SHOT : "scene" in unit ? "tide/scenes/010-shore" : "film" in unit ? "tide" : "episode" in unit ? EPISODE : "series" in unit ? "kitchen/series/basics" : ["channel", "project", "owner"].some((name) => name in unit) ? "kitchen" : null;
      for (const { at, put } of texts(schema)) {
        // A unit's own name is one folder's, and never a path: held by its own guard (unit-address.test.ts).
        if (namesUnit(at.split(/[.[\]|]+/).filter((part) => part && !/^\d+$/.test(part)).at(-1)!)) continue;
        for (const path of [`.requests/${KEY}`, `assets/../.requests/${KEY}`, `.Requests/${KEY}`, join(library, EPISODE, ".requests", KEY), `${EPISODE}/linked.json`, join(library, EPISODE, "linked.json"), ...(dir ? ["linked.json"] : [])]) {
          asked += 1;
          const result = await runHostedTool(host, tool.name, { ...unit, ...(put(path) as object) }, { signal: AbortSignal.timeout(5_000) });
          // A channel's source is a folder's name too, and refused as one that is a path before this is asked.
          if ((result.thrown as { code?: unknown } | undefined)?.code !== PATH_ENGINE_ONLY && !(result.thrown instanceof UnitNameError)) wrong.push(`${tool.name} ${at} ${path.replace(library, "")}: ${JSON.stringify(result.content).slice(0, 90)}`);
        }
      }
    }
    if (wrong.length > 0) throw new Error(`${wrong.length} of ${asked} were not refused:\n${wrong.slice(0, 40).join("\n")}`);
    expect(asked).toBeGreaterThan(2000);
  }, 120_000);

  it("is not found in a text that only speaks of one, nor in a name that begins alike", async () => {
    for (const text of ["Ask of the .requests folder, then stop.", "assets/.requests.json", "my.requests/a.png"]) {
      const result = await runHostedTool(host, "pva_probe_media", { channel: "kitchen", series: "basics", episode: "ep-one", assetPath: text });
      expect((result.thrown as { code?: unknown } | undefined)?.code, text).not.toBe(PATH_ENGINE_ONLY);
    }
  });
});
