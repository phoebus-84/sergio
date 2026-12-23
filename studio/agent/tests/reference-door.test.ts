// A picture kept as a reference only is no model's content, and may guide one
// (ADR-0095): asked of every tool that gives a model a picture, before it does anything.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { REFERENCE_AS_GUIDANCE, referenceGuide } from "../src/reference-guidance.js";
import { picturesGiven, refuseReferencesGiven, refusingReferences } from "../src/reference-door.js";
import { TOOL_ROLES } from "../src/tool-roles.js";

let root: string;
const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };
const STILL = Buffer.from("a frame");
const put = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "reference-door-"));
  put("tide/film.yaml", "title: Tide\n");
  for (const project of ["lessons", "tide"]) {
    put(`${project}/references/ferry.png`, STILL);
    put(`${project}/${referenceRecordPath("ferry")}`, JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
      file: { path: "references/ferry.png", hash: `sha256:${createHash("sha256").update(STILL).digest("hex")}`, bytes: STILL.length, mime: "image/png", width: 2, height: 2 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
    }));
  }
  for (const unit of ["lessons/series/physics/episodes/tides", "tide/scenes/010-shore/shots/010-sky", "lessons/sources/storm", "tide"]) {
    put(`${unit}/assets/copy.png`, STILL);
    put(`${unit}/assets/own.png`, "mine");
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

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
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit))).toThrow(/copy\.png is kept as a reference only: it is a frame of «A made-up film».*What a model makes from it would be it$/);
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/own.png", unit))).not.toThrow();
    }
  });

  // The owner's rule, "for now": the one line that decides it is REFERENCE_AS_GUIDANCE.
  it.each(GIVEN.filter(({ use }) => use === "reference"))("is allowed as guidance of $tool ($param), and refused if the rule is taken back", ({ tool, param }) => {
    expect(REFERENCE_AS_GUIDANCE).toBe("allowed");
    for (const unit of [EPISODE, SHOT]) {
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit))).not.toThrow();
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit), "refused")).toThrow(/copy\.png is kept as a reference only.*the owner's rule/);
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
    expect(() => refuseReferencesGiven(root, "pva_generate_image", { ...EPISODE, referenceImagePaths: ["references/broken.png"] })).toThrow(/record cannot be read/);
  });

  it("is refused among a workflow's inputs, of a run and of a batch, and from a channel's source", () => {
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, inputs: { prompt: "a sea", start: "assets/copy.png" } })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, batch: [{ inputs: { start: "assets/own.png" } }, { inputs: { start: "assets/copy.png" } }] })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, inputs: { prompt: "a sea ".repeat(400), seed: 3 } })).not.toThrow();
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { channel: "lessons", source: "storm", inputs: { start: "assets/copy.png" } })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_generate_model", { ...EPISODE, imageSource: "storm", imagePath: "assets/copy.png" })).toThrow(/reference only/);
  });

  it("stops the call before the tool starts, and no other", async () => {
    const started: string[] = [];
    const tools = new Map<string, { execute(...args: unknown[]): Promise<unknown> }>();
    const api = refusingReferences({ registerTool: (tool: { name: string; execute(...args: unknown[]): Promise<unknown> }) => tools.set(tool.name, tool) }, () => root);
    for (const name of ["pva_generate_wan_video", "pva_voices"]) api.registerTool({ name, execute: async () => void started.push(name) });
    await expect(tools.get("pva_generate_wan_video")!.execute("1", { ...EPISODE, imagePath: "assets/copy.png" })).rejects.toThrow(/reference only/);
    await tools.get("pva_voices")!.execute("1", { ...EPISODE, imagePath: "assets/copy.png" });
    await tools.get("pva_generate_wan_video")!.execute("1", { ...EPISODE, imagePath: "assets/own.png" });
    expect(started).toEqual(["pva_voices", "pva_generate_wan_video"]);
  });
});
