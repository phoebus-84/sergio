// What the agent's tools make in the library is made beside another process
// that moves things there: looked at again, it is made; refused in the end, it
// leaves nothing where it was to be, and its name is free (contracts doors.mjs).

import { afterAll, beforeAll, expect, it } from "vitest";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { looks } from "@studio/contracts/src/doors.mjs";
import { movesBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { registerFilmTools } from "../src/film-tools.js";
import { stepPerCall } from "../src/run-context.js";
import { registerStyleTools } from "../src/style-tools.js";
import { registerWorkspaceTools } from "../src/workspace-tools.js";

const saved = process.env.AVG_LIBRARY_ROOT;
let root: string;
let moves: ReturnType<typeof movesBeside>;
const tools = new Map<string, { execute: (...asked: unknown[]) => Promise<{ content: { text: string }[]; isError?: boolean }> }>();
const run = async (tool: string, params: object) => {
  const answer = await tools.get(tool)!.execute("1", params, undefined, undefined, {}).catch((error: Error) => ({ isError: true, content: [{ text: error.message }] }));
  return { failed: Boolean(answer.isError), text: answer.content[0]!.text };
};
beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "made-beside-")));
  process.env.AVG_LIBRARY_ROOT = root;
  for (const register of [registerFilmTools, registerStyleTools, registerWorkspaceTools]) register(stepPerCall({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) }, () => root) as never);
  moves = movesBeside(() => root);
  for (const [tool, params] of [
    ["pva_create_channel", { slug: "harbour", title: "Harbour", description: "x" }], ["pva_create_series", { channel: "harbour", slug: "boats", title: "Boats", description: "x" }],
    ["pva_create_film", { slug: "tide", title: "Tide", style: "risograph" }], ["pva_create_scene", { film: "tide", slug: "storm", title: "Storm" }], ["pva_create_film", { slug: "plain", title: "Plain" }],
  ] as const) expect(await run(tool, params)).toMatchObject({ failed: false });
});
afterAll(() => {
  moves?.end();
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
});

it.each<[tool: string, params: (name: string) => object, place: (name: string) => string]>([
  ["pva_create_channel", (slug) => ({ slug, title: "New", description: "x" }), (name) => name],
  ["pva_create_series", (slug) => ({ channel: "harbour", slug, title: "New", description: "x" }), (name) => `harbour/series/${name}`],
  ["pva_create_episode", (slug) => ({ channel: "harbour", series: "boats", slug, title: "New", description: "x" }), (name) => `harbour/series/boats/episodes/${name}`],
  ["pva_create_film", (slug) => ({ slug, title: "New" }), (name) => name],
  ["pva_create_scene", (slug) => ({ film: "tide", slug, title: "New", sequence: "one" }), (name) => `tide/scenes/${name}`],
  ["pva_create_shot", (slug) => ({ film: "tide", scene: "storm", slug, title: "New", source: "footage" }), (name) => `tide/scenes/storm/shots/${name}`],
  ["pva_save_style", (id) => ({ channel: "tide", id }), (name) => `_styles/${name}`],
  ["pva_apply_style", () => ({ channel: "plain", style: "risograph" }), () => "plain/style"],
])("%s", async (tool, params, place) => {
  const name = tool.replaceAll("_", "-");
  const most = looks.most;
  looks.most = 3;
  moves.left = Infinity;
  try {
    expect(await run(tool, params(name))).toMatchObject({ failed: true, text: expect.stringMatching(/moved in the library/) });
    expect(existsSync(join(root, place(name)))).toBe(false);
  } finally {
    looks.most = most;
  }
  moves.left = 7;
  expect(await run(tool, params(name))).toMatchObject({ failed: false });
  expect([moves.left, existsSync(join(root, place(name)))]).toEqual([0, true]);
});
