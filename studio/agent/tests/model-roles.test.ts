// The kinds of work the tools ask models for (ADR-0092): each tool says which,
// and the model it uses today fits it.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { TOOL_ROLES } from "../src/tool-roles.js";
import { OPERATOR_TOOLS } from "../mcp/operator-tools.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "pva-roles-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const unit = { channel: "c", series: "s", episode: "e" };
const comfy = (name: string) => `comfyui:${name}`;
const speech = (name: string) => comfy(`speech/${name}`);
const local = (kind: "CustomVoice" | "Base" | "VoiceDesign") => listModels(root, { provider: "local" }).models.map((m) => m.id).filter((id) => id.includes(`-${kind}`));
const rented = (which: "voice" | "clone") => QWEN_SIZES.map((size) => `local:${qwenPins(size)[which].split("@")[0]}`);
const picture = (provider: "fal" | "openai-codex") => checkPicture(root, unit, { provider }).plan.model;
const integrationModel = (name: string) => (INTEGRATIONS as readonly Integration[]).flatMap((i) => i.tools).find((t) => t.name === name)!.price!({})!.model;

/** The models each tool uses today, each time it asks: read from the tool where it has a function or a constant that says so. */
const used = (): Record<string, Record<string, string[]>> => {
  const pictures = {
    "from the prompt": [`fal:${picture("fal")}@v1`, `codex:${picture("openai-codex")}`],
    "with reference pictures": [`codex:${DEFAULT_CODEX_MODEL}`],
  };
  const h3 = (["h3", "h3-max-turbo"]).map((model) => `fal:${h3Price({ model, durationSeconds: 5 }).profile.profileId}`);
  const wan = [`fal:${integrationModel("pva_generate_wan_video")}`];
  return {
    pva_generate_image: pictures,
    pva_generate_images: pictures,
    pva_generate_minimax_h3_video: { "from the opening picture": h3, "with a closing picture": h3 },
    pva_generate_flux3_max_video: {
      "from the prompt": [`fal:${FLUX3_MAX_TEXT_PROFILE_ID}`],
      "from an opening picture": [`fal:${FLUX3_MAX_IMAGE_PROFILE_ID}`],
      "with a closing picture": [`fal:${FLUX3_MAX_IMAGE_PROFILE_ID}`],
    },
    pva_generate_wan_video: { "from the opening picture": wan, "with a closing picture, or as a loop": wan },
    pva_generate_avatar_speech: { "from a picture and a recording": [`fal:${AVATAR_PROFILE.profileId}`] },
    pva_synthesize_speech: {
      "in a voice of the model's, or one saved": [...local("CustomVoice"), ...rented("voice"), speech("speaker"), speech("saved-voice"), "elevenlabs:text-to-speech"],
      "like a recording": [speech("clone"), speech("clean-clone")],
      "like a recording whose words are known, or a voice enrolled": [speech("clone"), speech("clean-clone"), ...local("Base"), ...rented("clone")],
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

/** Tools that make a picture, a clip, a sound or a model and ask no model of a provider for it, each with what makes it. */
const ASK_NO_MODEL: Record<string, string> = {
  pva_cut_frame: "the cut's own renderer", pva_layout_sheet: "the episode's renderer", pva_render_vector_animation: "ImageMagick and FFmpeg",
  pva_compose_video: "the composers", pva_compose_multitrack_video: "FFmpeg", pva_extend_episode: "FFmpeg", pva_render_cut: "the cut's renderer",
  pva_rig_shot: "Blender", pva_stage_shot: "Blender", pva_blender_render: "Blender", pva_rig_sheet: "Blender", pva_make_face: "Blender",
  pva_retarget_clip: "arithmetic on bones", pva_synthesize_nonverbal_audio: "a synthesizer written here", pva_music_render: "Strudel", pva_music_check: "Strudel",
};

describe("each tool that asks a model says for which kind of work", () => {
  it("of the kinds there are, and every kind there is is asked for", () => {
    const asked = Object.values(TOOL_ROLES).flatMap((asks) => Object.values(asks));
    for (const id of asked) expect(modelRole(id), id).not.toBeNull();
    expect([...new Set(asked)].sort()).toEqual(MODEL_ROLES.map((role) => role.id).sort());
  });

  it("none left out: a tool that makes media asks for a kind of work, or is said to ask no model", () => {
    const makers = Object.entries(OPERATOR_TOOLS).filter(([, t]) => ["image", "video", "voice", "music", "sound", "model3d"].includes(t.kind)).map(([name]) => name);
    expect(makers.filter((name) => !(name in TOOL_ROLES) && !(name in ASK_NO_MODEL))).toEqual([]);
    expect(Object.keys(ASK_NO_MODEL).filter((name) => name in TOOL_ROLES)).toEqual([]);
  });

  it("and the model it uses today fits that kind, each time it asks", () => {
    const models = new Map(listModels(root).models.map((m) => [m.id, m]));
    const today = used();
    expect(Object.keys(today).sort()).toEqual(Object.keys(TOOL_ROLES).sort());
    const misfits: string[] = [];
    for (const [tool, asks] of Object.entries(TOOL_ROLES)) {
      expect(Object.keys(today[tool]!).sort(), tool).toEqual(Object.keys(asks).sort());
      for (const [when, role] of Object.entries(asks)) {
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
