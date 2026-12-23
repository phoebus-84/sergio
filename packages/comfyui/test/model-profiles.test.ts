// A declared workflow read as a model: its own file, and nothing beside it.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_WORKFLOWS_DIR, listWorkflows, modelProfileOf, type DeclaredWorkflow } from "../src/index.js";

const builtIn = () => listWorkflows([]);
const of = (name: string) => modelProfileOf(builtIn().find((e) => e.name === name)!)!;

describe("a workflow read as a model", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "models-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const changed = (name: string, change: (w: DeclaredWorkflow) => void) => {
    const w = JSON.parse(readFileSync(join(BUILT_IN_WORKFLOWS_DIR, `${name}.json`), "utf-8")) as DeclaredWorkflow;
    change(w);
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(w));
    return listWorkflows([{ dir, origin: "library" }]).find((e) => e.name === name)!;
  };

  it("has every declared input once: a text or a file, or a setting", () => {
    for (const entry of builtIn()) {
      const { inputs, parameters } = modelProfileOf(entry)!;
      expect([...inputs.map((i) => i.name), ...Object.keys(parameters.properties)].sort(), entry.name).toEqual(Object.keys(entry.workflow!.inputs).sort());
    }
  });

  it("says what is needed, what is not, and the limits of the settings", () => {
    const clip = of("wan22-ti2v-5b");
    expect(clip.inputs.map(({ name, kind, required }) => [name, kind, required])).toEqual([["prompt", "text", true], ["negativePrompt", "text", false], ["image", "image", false]]);
    expect(clip.inputs[1]!.default).toContain("blurry");
    expect(clip.parameters.properties.length).toMatchObject({ type: "integer", minimum: 5, maximum: 241, default: 121 });
    expect(clip.parameters.properties.seed).toEqual({ type: "integer", minimum: 0 });
    expect(clip.outputs).toEqual([{ kind: "video" }]);
    expect(clip.verifiedOn).toMatch(/^ComfyUI/);
    expect(of("ace-step-v1-music")).not.toHaveProperty("verifiedOn");
  });

  it("says what a file is for where the workflow does, and what a sound is by the workflow's kind", () => {
    expect(of("wan22-ti2v-5b").inputs.find((i) => i.name === "image")).toMatchObject({ role: "first-frame" });
    expect(of("flux2-klein-edit").inputs.find((i) => i.name === "image")).toMatchObject({ role: "source" });
    expect(of("ace-step-v1-music").outputs).toEqual([{ kind: "audio", role: "music" }]);
    const odd = changed("flux2-klein-edit", (w) => { (w.inputs.image as { role: string }).role = "hero"; });
    expect(odd.problems).toEqual([{ level: "warning", message: expect.stringContaining("inputs.image.role") }]);
    expect(modelProfileOf(odd)!.inputs.find((i) => i.name === "image")).not.toHaveProperty("role");
  });

  it("carries the files, the first guess for a rented GPU and where it can run", () => {
    const picture = of("z-image-turbo");
    expect(picture.where.places).toEqual(["own-server", "rented"]);
    expect(picture.where.files).toHaveLength(3);
    for (const file of picture.where.files!) expect(file).toMatchObject({ folder: expect.any(String), url: expect.stringMatching(/^https:/), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(picture.price).toMatchObject({ basis: "machine-time", secondsPerRun: 15, gpuMemoryGb: 16 });
  });

  it("is not for a rented machine when the installer could not download it", () => {
    const entry = changed("z-image-turbo", (w) => { delete w.requires!.models![0]!.sha256; });
    expect(modelProfileOf(entry)!.where.places).toEqual(["own-server"]);
  });

  it("says whose it is and whose it hides; one with an error is no model", () => {
    expect(modelProfileOf(changed("z-image-turbo", () => undefined))!.runs).toEqual({ kind: "workflow", name: "z-image-turbo", origin: "library", hides: "built-in" });
    expect(modelProfileOf(changed("z-image-turbo", (w) => { w.outputs = {}; }))).toBeNull();
  });
});
