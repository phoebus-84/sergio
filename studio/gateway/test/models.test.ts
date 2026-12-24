// GET /api/models (ADR-0091): what the studio's packages declare, held to the
// contracts' schema, with a library's and a channel's own ComfyUI workflows.
// No provider is asked: any request out fails the test.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import type { ModelList } from "../src/contracts/types.js";
import { registerModelRoutes } from "../src/routes/models.js";

let root: string;
let app: FastifyInstance;
const asked = vi.fn(async () => { throw new Error("no test asks a provider"); });

beforeEach(async () => {
  vi.stubGlobal("fetch", asked);
  root = mkdtempSync(join(tmpdir(), "gw-models-"));
  mkdirSync(join(root, "a-channel", "comfyui", "workflows"), { recursive: true });
  writeFileSync(join(root, "a-channel", "comfyui", "workflows", "z-image-turbo.json"), JSON.stringify({
    description: "The channel's own", kind: "image", inputs: { prompt: { type: "text" } }, outputs: { "9": "image" },
    prompt: { "9": { class_type: "SaveImage", inputs: { text: "{{prompt}}", filename_prefix: "{{outputPrefix}}" } } },
  }));
  app = Fastify();
  registerModelRoutes(app, { root });
  await app.ready();
}, 60_000);

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
  expect(asked).not.toHaveBeenCalled();
});

const get = async (query = "") => app.inject({ method: "GET", url: `/api/models${query}` });
const list = async (query = ""): Promise<ModelList> => {
  const answer = await get(query);
  expect(answer.statusCode, answer.body).toBe(200);
  expect(validateModelProfile("ModelList", answer.json())).toEqual([]);
  return answer.json();
};

describe("GET /api/models", () => {
  it("lists every provider's models, in the contracts' shape", async () => {
    const { models, unusable } = await list();
    expect([...new Set(models.map((m) => m.provider))].sort()).toEqual(["atlas", "codex", "comfyui", "elevenlabs", "fal", "local"]);
    expect(unusable).toEqual([]);
    expect(JSON.stringify(models)).not.toContain(root);
  }, 60_000);

  it("narrows by provider, by what goes in and by what comes out", async () => {
    const { models } = await list("?provider=fal&input=image&output=video");
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(model.provider).toBe("fal");
      expect(model.inputs.map((i) => i.kind)).toContain("image");
      expect(model.outputs.map((o) => o.kind)).toContain("video");
    }
  });

  it("narrows by a kind of work, and lists every kind with who asks for it", async () => {
    const { models, roles } = await list("?role=clip-from-first-frame");
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) expect(model.roles).toContain("clip-from-first-frame");
    expect(roles.length).toBeGreaterThan(1);
    expect(roles.every((role) => role.askedBy!.length > 0)).toBe(true);
  });

  it("has a channel's own workflows with the channel, in place of the built-in ones", async () => {
    const of = ({ models }: ModelList) => models.find((m) => m.id === "comfyui:z-image-turbo")!.runs;
    expect(of(await list("?provider=comfyui"))).toMatchObject({ origin: "built-in" });
    expect(of(await list("?provider=comfyui&channel=a-channel"))).toMatchObject({ origin: "a-channel", hides: "built-in" });
  });

  it("says which model would do a kind of work in a unit now, by whose choice, and which tools follow it", async () => {
    mkdirSync(join(root, "a-channel", "series", "s", "episodes", "e"), { recursive: true });
    writeFileSync(join(root, "a-channel", "pipeline.yaml"), "models:\n  still-from-prompt: comfyui:z-image-turbo\n");
    const { choice } = await list("?channel=a-channel&series=s&episode=e&role=still-from-prompt");
    expect(choice).toMatchObject({
      role: "still-from-prompt", unit: { channel: "a-channel", series: "s", episode: "e" }, refused: null,
      binding: { rule: "unit", from: "a-channel/pipeline.yaml", model: "comfyui:z-image-turbo", declared: true },
    });
    expect(choice!.wouldDo.length).toBeGreaterThan(0);
    expect(choice!.tools.length).toBeGreaterThan(0);
    // A model of its own, which this tool cannot use: shown, and said.
    expect(choice!.tools.find((tool) => tool.tool === "pva_generate_image")).toMatchObject({ uses: false });
    expect((await list("?role=still-from-prompt")).choice).toBeUndefined();
    const nowhere = await get("?channel=a-channel&series=gone&role=still-from-prompt");
    expect([nowhere.statusCode, nowhere.json().error]).toEqual([404, "UNIT_NOT_FOUND"]);
  });

  it("says which are proven in a pipeline's stage, and refuses a stage that is not there or does not ask the work", async () => {
    const stage = "role=still-from-prompt&pipeline=series-production&stage=pictures";
    const { models } = await list(`?${stage}`);
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((model) => model.standing?.standing === "on-trial")).toBe(true);
    const { choice } = await list(`?channel=a-channel&${stage}`);
    expect(choice).toMatchObject({ binding: { rule: "default" }, standing: { standing: "on-trial" } });
    const refused = async (query: string) => { const answer = await get(query); return [answer.statusCode, answer.json().error]; };
    expect(await refused("?role=still-from-prompt&pipeline=nowhere&stage=pictures")).toEqual([404, "NOT_FOUND"]);
    expect(await refused("?role=still-from-prompt&pipeline=series-production&stage=nowhere")).toEqual([404, "NOT_FOUND"]);
    expect(await refused("?role=still-from-prompt&pipeline=series-production&stage=takes")).toEqual([400, "BAD_REQUEST"]);
    expect(await refused("?pipeline=series-production&stage=pictures")).toEqual([400, "BAD_REQUEST"]);
    expect(await refused("?role=still-from-prompt&stage=pictures")).toEqual([400, "BAD_REQUEST"]);
  }, 60_000);

  it("says what it cannot read by its place in the library, in no word of the system's: no absolute path is in any answer", async () => {
    const channel = join(root, "a-channel");
    const breaks: Record<string, () => void> = {
      "a link to nothing": () => symlinkSync(join(root, "link", "pipeline.yaml"), join(channel, "pipeline.yaml")),
      "a link to itself": () => symlinkSync("pipeline.yaml", join(channel, "pipeline.yaml")),
      "a folder": () => mkdirSync(join(channel, "pipeline.yaml")),
      "too large": () => { writeFileSync(join(channel, "pipeline.yaml"), "a: 1\n"); truncateSync(join(channel, "pipeline.yaml"), 5 * 1024 * 1024); },
      "no YAML": () => writeFileSync(join(channel, "pipeline.yaml"), `here: ${root}\nmodels: [unclosed\nthere: ${root}\n`),
      "a manifest that is no YAML": () => { mkdirSync(join(channel, "pipelines")); writeFileSync(join(channel, "pipelines", "p.yaml"), `[${root}\n`); },
      "pipelines that lead to themselves": () => symlinkSync("pipelines", join(channel, "pipelines")),
      "machines that are no JSON": () => { mkdirSync(join(root, ".render")); writeFileSync(join(root, ".render", "machines.json"), "{"); },
      "machines that are a folder": () => mkdirSync(join(root, ".render", "machines.json"), { recursive: true }),
      "a server's settings that are no JSON": () => { mkdirSync(join(root, ".render")); writeFileSync(join(root, ".render", "comfyui.json"), "{"); },
      "a server's settings that are a folder": () => mkdirSync(join(root, ".render", "comfyui.json"), { recursive: true }),
    };
    mkdirSync(join(channel, "series", "s", "episodes", "e"), { recursive: true });
    for (const [name, make] of Object.entries(breaks)) {
      make();
      for (const role of ["still-from-prompt", "speech-from-text"]) {
        const answer = await list(`?channel=a-channel&series=s&episode=e&role=${role}`);
        expect(JSON.stringify(answer), name).not.toContain(root);
        const { choice, unusable } = answer;
        expect(JSON.stringify({ choice, unusable }), name).not.toMatch(/(?:^|[\s"'(:])\/[\w.-]+\/|\bE[A-Z]{4,}\b|\bERR_/);
        if (!/machines|server/.test(name)) expect(choice!.refused?.code, name).toBe("unreadable");
      }
      for (const made of ["pipeline.yaml", "pipelines"]) rmSync(join(channel, made), { recursive: true, force: true });
      rmSync(join(root, ".render"), { recursive: true, force: true });
    }
    // A unit whose folder leads to itself is none.
    symlinkSync("loop", join(channel, "series", "loop"));
    const looped = await get("?channel=a-channel&series=loop&role=still-from-prompt");
    expect([looped.statusCode, looped.body.includes(root)]).toEqual([404, false]);
  }, 60_000);

  it("refuses a question it does not take, and a channel that is not there", async () => {
    for (const query of ["?provider=someone", "?output=hologram", "?role=nothing", "?episode=e", "?channel=a-channel&series=s", "?channel=a-channel&role=still-from-prompt&series=..%2Fa", "?channel=..%2Fa", "?channel=a..b", "?provider=fal&provider=atlas"]) {
      const answer = await get(query);
      expect(answer.statusCode, query).toBe(400);
      expect(answer.json()).toMatchObject({ error: "BAD_REQUEST" });
    }
    const missing = await get("?channel=nowhere");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: "CHANNEL_NOT_FOUND" });
  });
});
