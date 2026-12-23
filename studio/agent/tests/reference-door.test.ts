// A picture kept as a reference only is no model's content, and may guide one
// (ADR-0095): asked of every tool that gives a model a picture, before it does anything.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { REFERENCE_AS_GUIDANCE, referenceGuide } from "../src/reference-guidance.js";
import createExtension from "../extensions/index.js";
import { LET_THROUGH, picturesGiven, refuseReferencesGiven, refusingReferences, type Schema } from "../src/reference-door.js";
import { TOOL_ROLES } from "../src/tool-roles.js";

/** One library for the file: some tools read which it is as they are registered. */
const root = mkdtempSync(join(tmpdir(), "reference-door-"));
const previous = process.env.AVG_LIBRARY_ROOT;
process.env.AVG_LIBRARY_ROOT = root;
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});
const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };
const STILL = Buffer.from("a frame");
const put = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};
beforeEach(() => {
  put("tide/film.yaml", "title: Tide\n");
  for (const project of ["lessons", "tide"]) {
    put(`${project}/references/ferry.png`, STILL);
    put(`${project}/${referenceRecordPath("ferry")}`, JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
      file: { path: "references/ferry.png", hash: `sha256:${createHash("sha256").update(STILL).digest("hex")}`, bytes: STILL.length, mime: "image/png", width: 2, height: 2 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
    }));
  }
  for (const unit of ["lessons/series/physics/episodes/tides", "tide/scenes/010-shore/shots/010-sky", "lessons/sources/storm", "lessons", "tide"]) {
    put(`${unit}/assets/copy.png`, STILL);
    put(`${unit}/assets/own.png`, "mine");
  }
});
afterEach(() => { for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true, force: true }); });

/** Every place a tool names a picture it gives a model, and what for. */
const GIVEN = Object.keys(TOOL_ROLES).flatMap((tool) => [...picturesGiven(tool)].map(([param, use]) => ({ tool, param, use })));
const call = (tool: string, param: string, path: string, unit: typeof EPISODE): Record<string, unknown> => {
  if (tool === "pva_location_set") return { film: unit.channel, [param]: [path] };
  const value = param === "referenceImagePaths" ? ["assets/own.png", path] : path;
  return tool === "pva_generate_images" ? { ...unit, images: [{ prompt: "one" }, { prompt: "two", [param]: value }] } : { ...unit, [param]: value };
};

describe("a reference-only picture", () => {
  it("is looked for in every picture a tool gives a model as its content or as guidance", () => {
    expect(GIVEN.map(({ tool, param, use }) => `${tool} ${param} ${use}`).sort()).toEqual([
      "pva_generate_avatar_speech imagePath source", "pva_generate_flux3_max_video endImagePath last-frame", "pva_generate_flux3_max_video imagePath first-frame",
      "pva_generate_image referenceImagePaths reference", "pva_generate_images referenceImagePaths reference",
      "pva_generate_minimax_h3_video firstFramePath first-frame", "pva_generate_minimax_h3_video lastFramePath last-frame",
      "pva_generate_model imagePath source", "pva_generate_wan_video endImagePath last-frame", "pva_generate_wan_video imagePath first-frame",
      "pva_location_set pictures source", "pva_rig_model imagePath reference",
    ]);
  });

  it.each(GIVEN.filter(({ use }) => use !== "reference"))("is refused as the $use of $tool ($param)", ({ tool, param }) => {
    for (const unit of tool === "pva_location_set" ? [SHOT] : [EPISODE, SHOT]) {
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit))).toThrow(/copy\.png is kept as a reference only: it is a frame of «A made-up film».*What is made from it would be it$/);
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/own.png", unit))).not.toThrow();
    }
  });

  // The owner's rule, "for now": the one line that decides it is REFERENCE_AS_GUIDANCE.
  it.each(GIVEN.filter(({ use }) => use === "reference"))("is allowed as guidance of $tool ($param), and refused if the rule is taken back", ({ tool, param }) => {
    expect(REFERENCE_AS_GUIDANCE).toBe("allowed");
    for (const unit of [EPISODE, SHOT]) {
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit))).not.toThrow();
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit), { guidance: "refused" })).toThrow(/copy\.png is kept as a reference only.*the owner's rule/);
    }
  });

  it("named by its id is held by the same line", async () => {
    const workspace = { kind: "episode", dir: "", label: "", ...EPISODE } as const;
    expect((await referenceGuide(root, workspace, "ferry")).reference).toEqual({ id: "ferry", use: "reference-only", at: { level: "channel", channel: "lessons" }, byId: true });
    await expect(referenceGuide(root, workspace, "ferry", "refused")).rejects.toThrow(/the reference ferry is reference-only.*the owner's rule/);
  });

  it("guides nothing when its record cannot be read: what is made could not say which it was", () => {
    put("lessons/series/physics/episodes/tides/references/broken.png", "x");
    put(`lessons/series/physics/episodes/tides/${referenceRecordPath("broken")}`, "{");
    expect(() => refuseReferencesGiven(root, "pva_generate_image", { ...EPISODE, referenceImagePaths: ["references/broken.png"] })).toThrow(/broken\.reference\.json cannot be read/);
  });

  it("is refused among a workflow's inputs, of a run and of a batch, and from a channel's source", () => {
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, inputs: { prompt: "a sea", start: "assets/copy.png" } })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, batch: [{ inputs: { start: "assets/own.png" } }, { inputs: { start: "assets/copy.png" } }] })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, inputs: { prompt: "a sea ".repeat(400), seed: 3 } })).not.toThrow();
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { channel: "lessons", source: "storm", inputs: { start: "assets/copy.png" } })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_generate_model", { ...EPISODE, imageSource: "storm", imagePath: "assets/copy.png" })).toThrow(/reference only/);
  });

  it("stops the call before the tool starts, whether or not it asks a model, and no other call", async () => {
    const started: string[] = [];
    const tools = new Map<string, { execute(...args: unknown[]): Promise<unknown> }>();
    const api = refusingReferences({ registerTool: (tool: { name: string; execute(...args: unknown[]): Promise<unknown> }) => tools.set(tool.name, tool) }, () => root);
    for (const name of ["pva_generate_wan_video", "pva_made_up"]) api.registerTool({ name, execute: async () => void started.push(name) });
    for (const name of tools.keys()) {
      await expect(tools.get(name)!.execute("1", { ...EPISODE, thing: { anywhere: ["assets/copy.png"] } })).rejects.toThrow(/^thing\.anywhere|^\S+: .*reference only/);
      await tools.get(name)!.execute("1", { ...EPISODE, thing: { anywhere: ["assets/own.png"] } });
    }
    expect(started).toEqual(["pva_generate_wan_video", "pva_made_up"]);
  });
});

/** The studio's tools, as its extension registers them: with whatever stands around each. */
interface Registered { name: string; parameters: Schema; execute(...args: unknown[]): Promise<unknown> }
const registered = new Map<string, Registered>();
createExtension(new Proxy({}, { get: (_target, key) => (key === "registerTool" ? (tool: Registered) => registered.set(tool.name, tool) : () => undefined) }) as never);

/** Every text parameter of a tool, by its place in its schema, with a call that gives it one value. */
function textParameters(schema: Schema, at = "", wrap: (value: unknown) => unknown = (value) => value): { param: string; call: (text: string) => Record<string, unknown> }[] {
  const branches = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  if (branches.length > 0) return branches.flatMap((branch) => textParameters(branch, at, wrap));
  if (schema.type === "array") return textParameters(schema.items ?? {}, `${at}[]`, (value) => wrap([value]));
  if (schema.type === "object" || schema.properties) {
    const named = Object.entries(schema.properties ?? {}).flatMap(([name, one]) => textParameters(one, at ? `${at}.${name}` : name, (value) => wrap({ [name]: value })));
    return schema.properties ? named : [{ param: `${at}.*`, call: (text) => wrap({ "any-name": text }) as Record<string, unknown> }];
  }
  if (schema.type === "string" ? "enum" in schema || "const" in schema : schema.type !== undefined || "const" in schema) return [];
  return [{ param: at, call: (text) => wrap(text) as Record<string, unknown> }];
}
const UNIT = new Set(["channel", "series", "episode", "film", "scene", "shot", "source", "imageSource", "owner", "project"]);
const unitOf = ({ properties = {} }: Schema): Record<string, unknown> =>
  properties.film ? { film: "tide", ...(properties.scene ? { scene: "010-shore" } : {}), ...(properties.shot ? { shot: "010-sky" } : {}) }
    : properties.channel ? { ...EPISODE } : properties.owner ? { owner: "lessons" } : properties.project ? { project: "lessons" } : {};
/** The call with the unit's names, those it has in it kept beside the text. */
const callOf = (tool: Registered, one: { call(text: string): Record<string, unknown> }, text: string) => ({ ...unitOf(tool.parameters), ...one.call(text) });

describe("every tool the studio registers", () => {
  const all = [...registered.values()].flatMap((tool) => textParameters(tool.parameters).filter(({ param }) => !UNIT.has(param)).map((one) => ({ tool, one })));

  it("is looked at in each of its text parameters, or named with why not: a new one is held with no word here", () => {
    expect(registered.size).toBeGreaterThan(130);
    expect(all.length).toBeGreaterThan(300);
    const passed: string[] = [];
    for (const { tool, one } of all) {
      const guides = picturesGiven(tool.name).get(one.param.replace(/\[\]/g, "").split(".").at(-1)!) === "reference";
      // Where a call names no unit, a path is whole.
      const file = Object.keys(unitOf(tool.parameters)).length > 0 ? "assets/copy.png" : join(root, "tide/assets/copy.png");
      try {
        refuseReferencesGiven(root, tool.name, callOf(tool, one, file), { schema: tool.parameters, guidance: guides ? "refused" : "allowed" });
        passed.push(`${tool.name} ${one.param}`);
      } catch (error) {
        expect((error as Error).message, `${tool.name} ${one.param}`).toMatch(/kept as a reference only/);
      }
    }
    expect(passed.sort()).toEqual(Object.entries(LET_THROUGH).flatMap(([tool, params]) => Object.keys(params).map((param) => `${tool} ${param}`)).sort());
    for (const why of Object.values(LET_THROUGH).flatMap((params) => Object.values(params))) expect(why.length).toBeGreaterThan(15);
  });

  it("is refused a folder that holds one, not the level's own references beside it, and a file its schema gives when none is named", () => {
    const folders = ["pva_run_job units[].dir", "pva_update_character release.path", "pva_rig_sheet rigPath"];
    for (const { tool, one } of all.filter(({ tool: { name }, one: { param } }) => folders.includes(`${name} ${param}`))) {
      const lead = tool.name === "pva_run_job" ? "lessons/series/physics/episodes/tides/" : "";
      put("lessons/series/physics/episodes/tides/frames/deep/still.png", STILL);
      put("lessons/frames/deep/still.png", STILL);
      put("lessons/series/physics/episodes/tides/clean/own.png", "mine");
      expect(() => refuseReferencesGiven(root, tool.name, callOf(tool, one, `${lead}frames/`)), `${tool.name} ${one.param}`).toThrow(/still\.png is kept as a reference only/);
      expect(() => refuseReferencesGiven(root, tool.name, callOf(tool, one, `${lead}clean/`))).not.toThrow();
    }
    // A search for a word is no folder.
    expect(() => refuseReferencesGiven(root, "pva_search_local_media", { ...EPISODE, query: "assets" })).not.toThrow();
    put("lessons/series/physics/episodes/tides/assets/animation/visuals.mp4", STILL);
    const multitrack = registered.get("pva_compose_multitrack_video")!;
    expect(() => refuseReferencesGiven(root, multitrack.name, { ...EPISODE }, { schema: multitrack.parameters })).toThrow(/^videoPath: assets\/animation\/visuals\.mp4 is kept as a reference only/);
  });

  // Through what the extension registers, called as a harness calls it: the door is not there unless it is put there.
  it("refuses one as content through the registration itself, and lets one guide", async () => {
    const asked = vi.fn(async () => { throw new Error("no test asks a provider"); });
    vi.stubGlobal("fetch", asked);
    const ctx = { modelRegistry: { getApiKeyForProvider: async () => undefined } };
    const said = async (name: string, params: Record<string, unknown>): Promise<string> => {
      try {
        const answer = await registered.get(name)!.execute("c", { ...EPISODE, ...params }, undefined, undefined, ctx) as { content: { text: string }[] };
        return answer.content[0]!.text;
      } catch (error) {
        return (error as Error).message;
      }
    };
    try {
      for (const [name, params] of [
        ["pva_compose_multitrack_video", { videoPath: "assets/copy.png" }], ["pva_stitch_video_clips", { clipPaths: ["assets/own.png", "assets/copy.png"] }],
        ["pva_generate_wan_video", { name: "a", prompt: "x", imagePath: "assets/copy.png" }], ["pva_generate_minimax_h3_video", { shotId: "a", prompt: "x", firstFramePath: "assets/copy.png" }],
      ] as const) expect(await said(name, params), name).toMatch(/copy\.png is kept as a reference only.*What is made from it would be it/);
      const guided = await said("pva_generate_image", { sceneId: "s1", prompt: "x", provider: "openai-codex", referenceImagePaths: ["assets/copy.png"], referenceIds: ["ferry"] });
      expect(guided).not.toMatch(/reference only/);
      expect(guided).toMatch(/ChatGPT|openai-codex|log/i);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
