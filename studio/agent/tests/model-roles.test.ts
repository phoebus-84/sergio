// The kinds of work the tools ask models for (ADR-0092): each tool says which,
// and the model it uses today fits it.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ELEVENLABS_PROFILES } from "@av/elevenlabs";
import type { Integration } from "@av/integration";
import { MODEL_ROLES, modelRole, satisfies } from "@studio/contracts/src/model-roles.mjs";
import { AVATAR_PROFILE } from "../src/avatar-tools.js";
import { h3Price } from "../src/capability-tools.js";
import { FLUX3_MAX_IMAGE_PROFILE_ID, FLUX3_MAX_TEXT_PROFILE_ID } from "../src/flux3-max-tools.js";
import { DEFAULT_CODEX_MODEL } from "../src/image-provider.js";
import { checkPicture } from "../src/image-request.js";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { listModels } from "../src/model-profiles.js";
import { MODEL_PROFILE } from "../src/model-tools.js";
import { motionPrice } from "../src/motion-tools.js";
import { QWEN_SIZES, qwenPins } from "../src/qwen-rented.js";
import { RIG_ENGINES, RIG_ENGINE_TERMS } from "../src/rig-tools.js";
import { ASK_WITHOUT_ROLE, TOOL_ROLES, type ToolRoles } from "../src/tool-roles.js";
import createExtension from "../extensions/index.js";
import { askingTools } from "./asking-tools.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "pva-roles-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const unit = { channel: "c", series: "s", episode: "e" };
const comfy = (name: string) => `comfyui:${name}`;
const speech = (name: string) => comfy(`speech/${name}`);
const local = (kind: "CustomVoice" | "Base" | "VoiceDesign") => listModels(root, { provider: "local" }).models.map((m) => m.id).filter((id) => id.includes(`-${kind}`));
const rented = (which: "voice" | "clone") => QWEN_SIZES.map((size) => `local:${qwenPins(size)[which].split("@")[0]}`);
const picture = (provider: "fal" | "openai-codex") => checkPicture(root, unit, { provider }).plan.model;
/** An integration's tool is one model's own: each time it asks, it is the one its price is of. */
const integrationTools = () => Object.fromEntries((INTEGRATIONS as readonly Integration[]).flatMap((i) => i.tools).flatMap((tool) => {
  if (!tool.modelRoles) return [];
  const { provider, model } = tool.price!({})!;
  return [[tool.name, Object.fromEntries(Object.keys(tool.modelRoles.asks).map((when) => [when, [`${provider}:${model}`]]))]];
}));

/** The models each tool uses today, each time it asks: read from the tool where it has a function or a constant that says so. */
const used = (): Record<string, Record<string, string[]>> => {
  const pictures = {
    "from the prompt": [`fal:${picture("fal")}@v1`, `codex:${picture("openai-codex")}`],
    "with reference pictures": [`codex:${DEFAULT_CODEX_MODEL}`],
  };
  const h3 = (["h3", "h3-max-turbo"]).map((model) => `fal:${h3Price({ model, durationSeconds: 5 }).profile.profileId}`);
  return {
    pva_generate_image: pictures,
    pva_generate_images: pictures,
    pva_generate_minimax_h3_video: { "from the opening picture": h3, "with a closing picture": h3 },
    pva_generate_flux3_max_video: {
      "from the prompt": [`fal:${FLUX3_MAX_TEXT_PROFILE_ID}`],
      "from an opening picture": [`fal:${FLUX3_MAX_IMAGE_PROFILE_ID}`],
      "with a closing picture": [`fal:${FLUX3_MAX_IMAGE_PROFILE_ID}`],
    },
    ...integrationTools(),
    pva_generate_avatar_speech: { "from a picture and a recording": [`fal:${AVATAR_PROFILE.profileId}`] },
    pva_synthesize_speech: {
      "in a voice of the model's, or one saved": [...local("CustomVoice"), ...rented("voice"), speech("speaker"), speech("saved-voice"), "elevenlabs:text-to-speech"],
      "like a recording": [speech("clone"), speech("clean-clone")],
      "like a recording whose words are known": [speech("clone"), speech("clean-clone"), ...rented("clone")],
      "in a voice enrolled": local("Base"),
      "in a voice described": [speech("design")],
    },
    pva_align_take: { "of a take and its text": ["elevenlabs:forced-alignment"] },
    pva_clean_voice: { "of a recording": [speech("clean")] },
    pva_generate_model: { "from a picture": [`fal:${MODEL_PROFILE.profileId}`] },
    pva_rig_model: { "of a model": RIG_ENGINES.map((engine) => `fal:${RIG_ENGINE_TERMS[engine].profile.profileId}`) },
    pva_generate_motion: { "from a sentence": [`fal:${motionPrice().model}`] },
    pva_location_set: { "from pictures": ["atlas:images2PosedRGBD"] },
    pva_location_views: { "from a set's frames": ["atlas:atlasGenerate.perView"] },
    pva_location_splat: { "from a set's frames, a draft or refined": ["atlas:posedImages2Splats.draft", "atlas:posedImages2Splats.refined"] },
    pva_location_mesh: { "from a set's splat": ["atlas:splats2Mesh"] },
    pva_comfyui_run: {
      "with a workflow of kind image": [comfy("z-image-turbo")],
      "with a workflow of kind image-edit": [comfy("flux2-klein-edit")],
      "with a workflow of kind video": [comfy("wan22-ti2v-5b")],
      "with a workflow of kind video, and a first frame": [comfy("wan22-ti2v-5b")],
      "with a workflow of kind music": [comfy("ace-step-v1-music")],
    },
  };
};

interface Schema { type?: string; enum?: unknown; anyOf?: unknown; description?: string; properties?: Record<string, Schema>; items?: Schema; patternProperties?: unknown }

/**
 * The parameters of a tool that name a file, wherever they are in its schema,
 * and those open to any name: by how they are called, or by what is said of them.
 */
function fileParameters(schema: Schema | undefined): string[] {
  return Object.entries(schema?.properties ?? {}).flatMap(([name, parameter]) => {
    const one = parameter.type === "array" ? parameter.items ?? {} : parameter;
    const text = one.type === "string" && !one.enum;
    const named = /(?:paths?|pictures?|images?|videos?|clips?|sounds?|audios?|files?|frames?|masks?|references?|url)$/i.test(name);
    const said = /\b(?:episode|workspace|film|unit)-relative\b|\((?:png|jpe?g|wav|mp3|mp4|glb|fbx)\b/i.test(parameter.description ?? "");
    const open = one.type === "object" && !one.properties;
    return [...((text && (named || said)) || open ? [name] : []), ...fileParameters(one)];
  });
}

/** What does not hold between what a tool takes and the kinds of work it says it asks for. */
function modeProblems(tool: string, schema: Schema, { asks, besides = {} }: ToolRoles): string[] {
  const problems: string[] = [];
  const files = new Set(fileParameters(schema));
  const declared = new Set([...Object.values(asks).flatMap((ask) => Object.keys(ask.files ?? {})), ...Object.keys(besides)]);
  for (const name of files) if (!declared.has(name)) problems.push(`${tool}: ${name} names a file, and no kind of work it asks for says what it is for`);
  for (const name of declared) if (!files.has(name)) problems.push(`${tool}: ${name} is said to name a file, and the tool takes none by that name`);
  for (const [when, ask] of Object.entries(asks)) {
    const media = modelRole(ask.role)!.gives.filter((given) => given.kind !== "text");
    const uses = Object.values(ask.files ?? {});
    for (const use of uses) if (!media.some((given) => given.role === use)) problems.push(`${tool}, ${when}: ${ask.role} gives nothing for ${use}`);
    for (const given of media) if (given.required && !uses.includes(given.role!) && !ask.held) problems.push(`${tool}, ${when}: nothing says where ${ask.role}'s ${given.role} comes from`);
  }
  return problems;
}

/** The studio's tools, as they are registered. */
const registered = (): Map<string, { name: string; parameters: Schema }> => {
  const tools = new Map<string, { name: string; parameters: Schema }>();
  createExtension(new Proxy({}, { get: (_t, key) => (key === "registerTool" ? (tool: { name: string; parameters: Schema }) => tools.set(tool.name, tool) : () => undefined) }) as never);
  return tools;
};

describe("each tool that asks a model says for which kind of work", () => {
  it("of the kinds there are, and every kind there is is asked for", () => {
    const asked = Object.values(TOOL_ROLES).flatMap(({ asks }) => Object.values(asks).map((ask) => ask.role));
    for (const id of asked) expect(modelRole(id), id).not.toBeNull();
    expect([...new Set(asked)].sort()).toEqual(MODEL_ROLES.map((role) => role.id).sort());
  });

  it("found in what it calls: each that comes to a model says a kind of work, or why it is none", () => {
    const found = askingTools();
    expect([...found.keys()].filter((name) => !name.startsWith("pva_made_up")).sort(), "every tool registered is read").toEqual([...registered().keys()].sort());
    const asking = [...found].filter(([, asks]) => asks.length > 0).map(([name]) => name).sort();
    expect(asking, "a tool that asks a model is in TOOL_ROLES, or in ASK_WITHOUT_ROLE with why").toEqual([...Object.keys(TOOL_ROLES), ...Object.keys(ASK_WITHOUT_ROLE)].sort());
  }, 120_000);

  it("and a tool nobody listed would be: one that pays, however far down, and one that posts by hand", () => {
    const found = askingTools([fileURLToPath(new URL("./fixtures/made-up-tools.ts", import.meta.url))]);
    expect(found.get("pva_made_up_pays")).toEqual(["paidCall"]);
    expect(found.get("pva_made_up_posts")).toEqual(["POST `${address}/draw`"]);
    expect(found.get("pva_made_up_reads")).toEqual([]);
  }, 120_000);

  it("each file a tool takes is given in one of the times it asks, for what the work has it for", () => {
    const tools = registered();
    expect(Object.entries(TOOL_ROLES).flatMap(([name, roles]) => modeProblems(name, tools.get(name)!.parameters, roles)).join("\n")).toBe("");
  });

  it("so a file parameter that is new, a use the work has not, and a file nobody gives are said", () => {
    const roles: ToolRoles = { asks: { "with a picture": { role: "clip-from-first-frame", files: { imagePath: "first-frame" } } } };
    const takes = (...names: string[]): Schema => ({ properties: Object.fromEntries(names.map((name) => [name, name.endsWith("s") ? { type: "array", items: { type: "string" } } : { type: "string" }])) });
    expect(modeProblems("t", takes("imagePath", "prompt"), roles)).toEqual([]);
    expect(modeProblems("t", takes("imagePath", "referenceImagePaths"), roles)).toEqual(["t: referenceImagePaths names a file, and no kind of work it asks for says what it is for"]);
    expect(modeProblems("t", { properties: { ...takes("imagePath").properties, hero: { type: "string", description: "Episode-relative picture" } } }, roles)).toHaveLength(1);
    expect(modeProblems("t", { properties: { batch: { type: "array", items: takes("imagePath", "maskPath") } } }, roles)).toHaveLength(1);
    expect(modeProblems("t", takes("imagePath"), { asks: { x: { role: "clip-from-first-frame", files: { imagePath: "mask" } } } })).toEqual([
      "t, x: clip-from-first-frame gives nothing for mask", "t, x: nothing says where clip-from-first-frame's first-frame comes from",
    ]);
    expect(modeProblems("t", takes(), roles)).toEqual(["t: imagePath is said to name a file, and the tool takes none by that name"]);
  });

  it("and the model it uses today fits that kind, each time it asks", () => {
    const models = new Map(listModels(root).models.map((m) => [m.id, m]));
    const today = used();
    expect(Object.keys(today).sort()).toEqual(Object.keys(TOOL_ROLES).sort());
    const misfits: string[] = [];
    for (const [tool, { asks }] of Object.entries(TOOL_ROLES)) {
      expect(Object.keys(today[tool]!).sort(), tool).toEqual(Object.keys(asks).sort());
      for (const [when, { role }] of Object.entries(asks)) {
        expect(today[tool]![when]!.length, `${tool} ${when}`).toBeGreaterThan(0);
        for (const id of today[tool]![when]!) {
          const model = models.get(id);
          expect(model, `${tool} uses ${id}, which is no model of the list`).toBeDefined();
          const { satisfied, reasons } = satisfies(model!, modelRole(role)!);
          if (!satisfied) misfits.push(`${tool}, ${when}: ${id} is no ${role}: ${reasons.join("; ")}`);
        }
      }
    }
    expect(misfits).toEqual([]);
  });
});
