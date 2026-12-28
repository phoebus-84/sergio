// A look at the library asks of every project it has (contracts doors.mjs), so
// a tool that makes a unit takes one, as it makes it: none as it is called, and
// one more only for what it does once the unit is there.

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerFilmTools } from "../src/film-tools.js";
import { stepPerCall } from "../src/run-context.js";
import { registerStyleTools } from "../src/style-tools.js";
import { registerWorkspaceTools } from "../src/workspace-tools.js";

const looked = vi.hoisted(() => ({ times: 0 }));
vi.mock("@studio/contracts/src/guarded-names.mjs", async (original) => {
  const real = await original<typeof import("@studio/contracts/src/guarded-names.mjs")>();
  return { ...real, guardedNames: (...asked: Parameters<typeof real.guardedNames>) => { looked.times += 1; return real.guardedNames(...asked); } };
});

const saved = process.env.AVG_LIBRARY_ROOT;
let root: string;
const tools = new Map<string, { execute: (...asked: unknown[]) => Promise<{ content: { text: string }[]; isError?: boolean }> }>();
const run = async (tool: string, params: object) => {
  const answer = await tools.get(tool)!.execute("1", params, undefined, undefined, {});
  expect(answer.isError, answer.content[0]!.text).toBeFalsy();
  return answer.content[0]!.text;
};
beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "looks-per-tool-")));
  process.env.AVG_LIBRARY_ROOT = root;
  for (const register of [registerFilmTools, registerStyleTools, registerWorkspaceTools]) register(stepPerCall({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) }, () => root) as never);
});
beforeEach(() => { looked.times = 0; });
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
});

it.each<[string, object, string, number]>([
  ["pva_create_channel", { slug: "harbour", title: "H", description: "x" }, "harbour/channel.json", 1],
  ["pva_create_series", { channel: "harbour", slug: "boats", title: "B", description: "x" }, "harbour/series/boats/series.json", 1],
  ["pva_create_episode", { channel: "harbour", series: "boats", slug: "one", title: "O", description: "x" }, "harbour/series/boats/episodes/one/episode.json", 1],
  ["pva_create_film", { slug: "tide", title: "T" }, "tide/film.yaml", 1],
  ["pva_create_scene", { film: "tide", slug: "storm", title: "S", sequence: "one" }, "tide/scenes/storm/scene.yaml", 1],
  ["pva_create_shot", { film: "tide", scene: "storm", slug: "sea", title: "S", source: "stock" }, "tide/scenes/storm/shots/sea/shot.yaml", 1],
  // An edit writes the cut and its record by the look the call took: with none it would be refused.
  ["pva_edit_cut", { film: "tide", scene: "storm", shot: "sea", latest: true, ops: [{ op: "add-clip", track: "v1", clip: { id: "a", source: { color: "#101820" }, duration: 24 } }] }, "tide/scenes/storm/shots/sea/artifacts/cut-record.json", 1],
  ["pva_edit_cut", { channel: "harbour", series: "boats", episode: "one", latest: true, ops: [{ op: "add-clip", track: "v1", clip: { id: "a", source: { color: "#101820" }, duration: 24 } }] }, "harbour/series/boats/episodes/one/artifacts/cut-record.json", 1],
  // What is applied once the series is there is asked for by a look of its own.
  ["pva_create_series", { channel: "harbour", slug: "worn", title: "W", description: "x", style: "risograph" }, "harbour/series/worn/style/style.yaml", 2],
  // And so is the note of which style an episode reads.
  ["pva_create_episode", { channel: "harbour", series: "worn", slug: "one", title: "O", description: "x" }, "harbour/series/worn/episodes/one/source/pins/style.json", 2],
  ["pva_save_style", { channel: "harbour", series: "worn", id: "mine" }, "_styles/mine/style.json", 1],
  ["pva_apply_style", { channel: "harbour", series: "boats", style: "risograph" }, "harbour/series/boats/style/style.yaml", 2],
])("%s %j", async (tool, params, made, times) => {
  await run(tool, params);
  expect([existsSync(join(root, made)), looked.times]).toEqual([true, times]);
});
