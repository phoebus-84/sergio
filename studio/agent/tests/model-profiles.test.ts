// Every declaration of every provider is a profile of the contracts' shape
// (ADR-0091), and pva_list_models lists them, a library's and a channel's own
// workflows among them. No provider is asked: any request out fails the test.

import table from "./fixtures/model-roles.json" with { type: "json" };
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listWorkflows } from "@av/comfyui";
import { listProfiles, priceOf } from "@av/fal-media";
import { MODEL_PROVIDERS, validateModelProfile, type ModelList } from "@studio/contracts/src/model-profile.mjs";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import { listModels } from "../src/model-profiles.js";
import { listModels as throughTheDoor } from "../mcp/models.mjs";
import { describeModels, registerModelProfileTools } from "../src/model-profile-tools.js";
import { qwenPins, QWEN_SIZES } from "../src/qwen-rented.js";
import { VOICE_MODELS } from "../src/voice-package.js";

let root: string;
const asked = vi.fn(async () => { throw new Error("no test asks a provider"); });
const savedRoot = process.env.AVG_LIBRARY_ROOT;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-models-"));
  process.env.AVG_LIBRARY_ROOT = root;
  vi.stubGlobal("fetch", asked);
});
afterEach(() => {
  expect(asked).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  if (savedRoot === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = savedRoot;
  rmSync(root, { recursive: true, force: true });
});

const file = (path: string, value: unknown) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value));
};
const workflow = (description: string, more: Record<string, unknown> = {}) => ({
  description, kind: "image", inputs: { prompt: { type: "text" } }, outputs: { "9": "image" },
  prompt: { "9": { class_type: "SaveImage", inputs: { text: "{{prompt}}", filename_prefix: "{{outputPrefix}}" } } }, ...more,
});
const LIBRARY = ".render/comfyui/workflows";
const byId = ({ models }: ModelList, id: string) => models.find((m) => m.id === id);

async function call(params: Record<string, unknown> = {}): Promise<{ text: string; details: ModelList }> {
  let tool: any;
  registerModelProfileTools({ registerTool: (t: unknown) => { tool = t; } } as never);
  const result = await tool.execute("call-1", params);
  return { text: result.content[0].text, details: result.details };
}

describe("every declaration is a profile", () => {
  it("of every provider, each valid, each id once", () => {
    const { models, roles, unusable } = listModels(root);
    for (const model of models) expect(validateModelProfile("ModelProfile", model), model.id).toEqual([]);
    expect(validateModelProfile("ModelList", { models, roles, unusable })).toEqual([]);
    expect(unusable).toEqual([]);
    expect([...new Set(models.map((m) => m.provider))].sort()).toEqual([...MODEL_PROVIDERS].sort());
  });

  it("none left out: fal's registry but its made-up example, every built-in workflow, both voice catalogues", () => {
    const ids = listModels(root).models.map((m) => m.id);
    const fal = listProfiles().filter((p) => !p.deprecation).map((p) => `fal:${p.profileId}`);
    expect(ids.filter((id) => id.startsWith("fal:"))).toEqual(fal);
    expect(ids).toEqual(expect.arrayContaining(listWorkflows([]).map((w) => `comfyui:${w.name}`)));
    const catalogued = ["mlx", "torch"].flatMap((backend) => (JSON.parse(readFileSync(join(VOICE_MODELS, `${backend}-catalog.json`), "utf-8")) as { repository: string }[]).map((one) => `local:${one.repository}`));
    expect(ids.filter((id) => id.startsWith("local:"))).toEqual(catalogued);
  });

  it("with the price a call is reserved at, where the default request has one", () => {
    const { models } = listModels(root, { provider: "fal" });
    for (const profile of listProfiles().filter((p) => !p.deprecation)) {
      const { price } = models.find((m) => m.id === `fal:${profile.profileId}`)!;
      expect(price.basis === "rule" && price.rule).toEqual(profile.pricing.rule);
      const { seconds } = { seconds: undefined, ...profile.pricing.rule } as { seconds?: { least?: number } };
      const answer = priceOf(profile, {}, seconds?.least === undefined ? {} : { seconds: seconds.least });
      if (answer.known) expect(price.basis === "rule" && price.usual, profile.profileId).toBe(answer.amount);
    }
  });

  it("a local checkpoint says a rented machine only where the rented batch speaks with it, at its pin", () => {
    const rented = listModels(root, { provider: "local" }).models.filter((m) => m.where.places.includes("rented")).map((m) => `${m.runs.name}@${m.runs.version}`);
    expect(rented.sort()).toEqual(QWEN_SIZES.flatMap((size) => { const { voice, clone } = qwenPins(size); return [voice, clone]; }).sort());
  });

  it("prices Atlas by the account's own card when the library has it", () => {
    file(".render/worldlabs-atlas.json", { credits: { splats2Mesh: 250 } });
    expect(byId(listModels(root), "atlas:splats2Mesh")!.price).toMatchObject({ basis: "rate", amount: 0.25, from: "operator" });
  });
});

describe("a profile says no more than is so", () => {
  it("a recording's length, and a text's, are held wherever it runs; an instruction's, by this machine's worker and not by the rented batch", () => {
    const { models } = listModels(root, { provider: "local", input: "audio" });
    for (const model of models) {
      for (const input of model.inputs.filter((i) => i.seconds ?? i.characters)) expect(input.limitsAt, `${model.id} ${input.name}`).toBeUndefined();
      expect(model.inputs.find((i) => i.role === "voice-sample")!.seconds).toEqual({ min: 3, max: 30 });
    }
    for (const instruct of listModels(root, { provider: "local" }).models.flatMap((m) => m.inputs.filter((i) => i.name === "instruct"))) expect(instruct.limitsAt).toEqual(["this-machine"]);
    const rented = models.find((m) => m.where.places.includes("rented"))!;
    expect(rented.parameters.properties.temperature!.description).toMatch(/this machine/);
  });

  it("an endpoint fal says does not exist is said so in the list and in the tool's text", async () => {
    const fill = byId(listModels(root), "fal:fal-ai/flux/fill@v1")!;
    expect(fill.notFound).toMatchObject({ on: "2026-12-22" });
    expect(listModels(root).models.filter((m) => m.notFound)).toHaveLength(1);
    const { text } = await call({ provider: "fal" });
    expect(text.split("\n- ").find((entry) => entry.includes("flux/fill"))).toMatch(/fal answered.*does not exist/);
  });

  it("a price that is an estimate is called one", async () => {
    for (const model of listModels(root, { provider: "elevenlabs" }).models) expect(model.price).toMatchObject({ basis: "rate", estimate: true });
    expect((await call({ provider: "elevenlabs" })).text).toMatch(/0\.3 USD a thousand characters, an estimate/);
  });
});

describe("the library's and a project's own workflows", () => {
  it("take the place of the built-in ones of their name, the project's last", () => {
    file(`${LIBRARY}/z-image-turbo.json`, workflow("The library's"));
    file("a-film/comfyui/workflows/z-image-turbo.json", workflow("The film's"));
    file("a-film/comfyui/workflows/own.json", workflow("Only the film's"));
    expect(byId(listModels(root), "comfyui:z-image-turbo")).toMatchObject({ description: "The library's", runs: { origin: "library", hides: "built-in" } });
    expect(byId(listModels(root), "comfyui:own")).toBeUndefined();
    const film = listModels(root, { channel: "a-film" });
    expect(byId(film, "comfyui:z-image-turbo")).toMatchObject({ description: "The film's", runs: { origin: "a-film", hides: "library" } });
    expect(byId(film, "comfyui:own")).toBeDefined();
    expect(validateModelProfile("ModelList", film)).toEqual([]);
  });

  it("that cannot be used are said, with why, and leave the others listed", () => {
    file(`${LIBRARY}/not-json.json`, "{");
    file(`${LIBRARY}/no-output.json`, workflow("Saves nothing", { outputs: {} }));
    // What ComfyUI's own check lets through and the shape does not take.
    file(`${LIBRARY}/odd.json`, workflow("Odd limits", {
      inputs: { prompt: { type: "text" }, steps: { type: "integer", min: "one" } },
      prompt: { "9": { class_type: "SaveImage", inputs: { text: "{{prompt}}", steps: "{{steps}}", filename_prefix: "{{outputPrefix}}" } } },
    }));
    const found = listModels(root);
    expect(validateModelProfile("ModelList", found)).toEqual([]);
    expect(found.unusable.map((u) => [u.id, u.origin])).toEqual([["comfyui:no-output", "library"], ["comfyui:not-json", "library"], ["comfyui:odd", "library"]]);
    expect(byId(found, "comfyui:z-image-turbo")).toBeDefined();
    expect(JSON.stringify(found)).not.toContain(root);
  });

  it("fail alone: each is named by its place in the library, in the engine's words, and the rest stays listed", () => {
    const outside = mkdtempSync(join(tmpdir(), "pva-models-outside-"));
    try {
      file(`${LIBRARY}/good.json`, workflow("A good one"));
      file(`${LIBRARY}/kinds.json`, workflow("Nodes of no kind", { optionalNodes: { prompt: 5 } }));
      file(`${LIBRARY}/nulls.json`, workflow("Parts that are nothing", { outputs: { "9": null }, requires: { models: [null] } }));
      file(`${LIBRARY}/secret.json`, "TOPSECRET words that are not JSON");
      mkdirSync(join(root, LIBRARY, "folder.json"));
      writeFileSync(join(outside, "notes.txt"), "TOPSECRET of another place");
      writeFileSync(join(outside, "workflow.json"), JSON.stringify(workflow("TOPSECRET workflow")));
      symlinkSync(join(root, "gone.json"), join(root, LIBRARY, "dangling.json"));
      symlinkSync(join(outside, "notes.txt"), join(root, LIBRARY, "led-out.json"));
      symlinkSync(join(outside, "workflow.json"), join(root, LIBRARY, "led-out-too.json"));
      symlinkSync(join(root, LIBRARY, "good.json"), join(root, LIBRARY, "linked.json"));
      const found = listModels(root);
      expect(validateModelProfile("ModelList", found)).toEqual([]);
      expect(found.models.map((m) => m.id)).toEqual(expect.arrayContaining([...listWorkflows([]).map((w) => `comfyui:${w.name}`), "comfyui:good", "comfyui:linked"]));
      const bad = ["dangling", "folder", "kinds", "led-out", "led-out-too", "nulls", "secret"];
      expect(found.unusable.map((u) => u.id).sort()).toEqual(bad.map((name) => `comfyui:${name}`));
      for (const u of found.unusable) {
        expect(u.file).toBe(`${LIBRARY}/${u.id.slice("comfyui:".length)}.json`);
        expect(u.problems.join(" ")).not.toMatch(/ENOENT|EISDIR|TypeError|undefined|is not a function|iterable/);
      }
      const why = (name: string) => found.unusable.find((u) => u.id === `comfyui:${name}`)!.problems.join("; ");
      expect(why("led-out")).toMatch(/link.*outside/);
      expect(why("kinds")).toMatch(/optionalNodes/);
      for (const text of [JSON.stringify(found), describeModels(found)]) {
        expect(text).not.toContain("TOPSECRET");
        expect(text).not.toContain(root);
        expect(text).not.toContain(outside);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("with settings that do not read, leave every model listed, the workflows with their own defaults", () => {
    file(".render/comfyui.json", { workflowDefaults: [] });
    const found = listModels(root);
    expect(found.unusable).toEqual([{ id: "comfyui:*", origin: "library", file: ".render/comfyui.json", problems: [expect.stringContaining("workflowDefaults")] }]);
    expect(byId(found, "comfyui:z-image-turbo")).toBeDefined();
    expect(found.models.some((m) => m.provider === "fal")).toBe(true);
    expect(validateModelProfile("ModelList", found)).toEqual([]);
  });

  it("are asked of a project that is there", () => {
    expect(() => listModels(root, { channel: "nowhere" })).toThrow("there is no channel or film nowhere");
    expect(() => listModels(root, { channel: "../x" })).toThrow("is not a slug");
  });
});

describe("the kinds of work", () => {
  it("are on each model and in the list whole, with who asks, whatever was asked", () => {
    const { roles } = listModels(root);
    expect(roles.map((r) => r.id)).toEqual(MODEL_ROLES.map((r) => r.id));
    for (const role of roles) expect(role.askedBy!.length, role.id).toBeGreaterThan(0);
    const narrowed = listModels(root, { role: "clip-between-frames" });
    expect(narrowed.roles).toEqual(roles);
    expect(narrowed.models.map((m) => m.id)).toEqual(listModels(root).models.filter((m) => m.roles!.includes("clip-between-frames")).map((m) => m.id));
    expect(narrowed.models.length).toBeGreaterThan(0);
    expect(listModels(root, { role: "clip-between-frames", provider: "comfyui" }).models).toEqual([]);
    expect(() => listModels(root, { role: "nothing" })).toThrow(/there is no kind of work "nothing": it is one of still-from-prompt/);
  });

  it("are computed for a project's own workflow, by what its inputs are said to be for", () => {
    const clip = (role?: string) => workflow("A clip", {
      kind: "video", inputs: { prompt: { type: "text" }, start: { type: "image", ...(role ? { role } : {}) } }, outputs: { "9": "video" },
      prompt: { "9": { class_type: "SaveVideo", inputs: { text: "{{prompt}}", start: "{{start}}", filename_prefix: "{{outputPrefix}}" } } },
    });
    file("a-film/comfyui/workflows/said.json", clip("first-frame"));
    file("a-film/comfyui/workflows/unsaid.json", clip());
    const film = listModels(root, { channel: "a-film" });
    expect(byId(film, "comfyui:said")!.roles).toEqual(["clip-from-first-frame"]);
    expect(byId(film, "comfyui:unsaid")!.roles).toEqual([]);
  });

  it("are in the tool's text: what each model fits, and how many fit each", async () => {
    const { text, details } = await call({ role: "model-from-picture" });
    // As many as the table of fixtures/model-roles.json says: one more is a line there, and none here.
    const fit = Object.values(table).filter((roles) => (roles as string[]).includes("model-from-picture")).length;
    expect(details.models).toHaveLength(fit);
    expect(text).toContain("fits: model-from-picture");
    expect(text).toMatch(new RegExp(`- model-from-picture: .* ${fit} of these fit\\. Asked by .*pva_generate_model\\b`));
  });
});

describe("pva_list_models", () => {
  it("says a price nobody knows is not known, and never gives an amount for it", async () => {
    const { text, details } = await call({ provider: "atlas" });
    expect(details.models.find((m) => m.id === "atlas:splats2Mesh")!.price).toEqual({ basis: "not-known", reason: expect.any(String) });
    const lines = text.slice(text.indexOf("- atlas:splats2Mesh")).split("\n").slice(0, 3).join("\n");
    expect(lines).toContain("price not known");
    expect(lines).not.toMatch(/USD|free/);
    for (const { price } of listModels(root).models) if ("amount" in price) expect(price.amount).toBeGreaterThan(0);
  });

  it("answers what the gateway is answered, narrowed as asked, and writes nothing", async () => {
    file(`${LIBRARY}/broken.json`, "{");
    const { text, details } = await call({ output: "motion" });
    expect(details).toEqual(throughTheDoor(root, { output: "motion" }));
    expect(details.models.map((m) => m.id)).toContain("fal:fal-ai/hunyuan-motion@v1");
    expect(details.models.every((m) => m.outputs.some((o) => o.kind === "motion"))).toBe(true);
    expect(text).toContain("0.08 USD with its defaults");
    expect(text).toContain("comfyui:broken (.render/comfyui/workflows/broken.json): ❌ unusable — not JSON");
    expect(readdirSync(root)).toEqual([".render"]);
  });

  it("gives one in full by its id, and says when there is none", async () => {
    const { text, details } = await call({ id: "comfyui:wan22-ti2v-5b" });
    expect(details.models).toHaveLength(1);
    expect(text).toContain('"sha256"');
    await expect(call({ id: "comfyui:nothing" })).rejects.toThrow('there is no model "comfyui:nothing"');
  });
});
