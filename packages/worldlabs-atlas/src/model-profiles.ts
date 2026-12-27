// ---------------------------------------------------------------------------
// The tasks, in the shape every provider's models are read in
// ---------------------------------------------------------------------------
// One entry for each price, since a draft and a refined splat are two things
// to choose between: they cost, and take, different amounts. The limits are
// wire.ts's and cameras.ts's, the price is pricing.ts's. `atlasChisel` is not
// here: this package has its name and its price's, and no request of its own.
// The shape is the reader's, who holds this to its own type.
// ---------------------------------------------------------------------------

import { ATLAS_TARGET_SIZES } from "./cameras.js";
import { estimate, type OperatorCredits, type PriceKey } from "./pricing.js";
import type { AtlasTask } from "./types.js";
import { MESH_CAMERAS, MESH_TEXTURE_SIDE, MESH_TEXTURES, POSED_PICTURES, SPLAT_FRAME_LIMITS, TEXT_TO_IMAGE_ASPECTS, WIRE } from "./wire.js";

type Kind = "text" | "image" | "model3d" | "splat" | "posed-frames";
interface Input { name: string; kind: Kind; required: boolean; role?: "source" | "reference"; count?: { min?: number; max?: number }; description?: string }
interface Output { kind: Kind; sizes?: string[]; aspects?: string[]; formats?: string[] }
interface Task {
  task: AtlasTask;
  /** What sets the price apart from the task's other one. */
  refine?: boolean;
  description: string;
  inputs: Input[];
  outputs: Output[];
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
}

const PROMPT: Input = { name: "prompt", kind: "text", required: false, description: "What the place is and looks like." };
const ENHANCE = { enhancePrompt: { type: "boolean" } };
const SEED = { seed: { type: "integer" } };
const DEPTH = { returnDepth: { type: "boolean", description: "Give each picture its camera and depth, so that it can be a frame of the next task." } };

const splat = (refine: boolean): Task => {
  const [min, max] = SPLAT_FRAME_LIMITS[refine ? "refined" : "draft"];
  return {
    task: "posedImages2Splats",
    refine,
    description: refine ? "A Gaussian splat of a place, refined." : "A draft of a Gaussian splat, to judge a place's geometry and coverage.",
    inputs: [{ name: "posedFrames", kind: "posed-frames", required: true, role: "source", count: { min, max } }, PROMPT],
    outputs: [{ kind: "splat" }],
    properties: { ...ENHANCE },
  };
};

const TASKS: Readonly<Record<Exclude<PriceKey, "atlasChisel">, Task>> = {
  images2PosedRGBD: {
    task: "images2PosedRGBD",
    description: "The camera and the depth of each picture of one place.",
    inputs: [{ name: "images", kind: "image", required: true, role: "source", count: { ...POSED_PICTURES } }],
    outputs: [{ kind: "posed-frames" }],
    properties: {
      targetResolution: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 2, maxItems: 2, description: "One width and height for picture, depth and camera." },
      refinePoses: { type: "boolean", description: "Adjust the cameras to each other, for two or more pictures." },
    },
  },
  "posedImages2Splats.draft": splat(false),
  "posedImages2Splats.refined": splat(true),
  splats2Mesh: {
    task: "splats2Mesh",
    description: "A mesh of a splat's surface.",
    inputs: [{ name: "splat", kind: "splat", required: true, role: "source" }],
    outputs: [{ kind: "model3d", formats: ["glb"] }],
    properties: {
      texture: { type: "string", enum: [...MESH_TEXTURES] },
      textureSize: { type: "integer", minimum: MESH_TEXTURE_SIDE.min, maximum: MESH_TEXTURE_SIDE.max, description: "The side of the texture atlas, in pixels." },
      targetFaces: { type: "integer", minimum: 1 },
      cameras: { type: "string", enum: [...MESH_CAMERAS] },
    },
  },
  "atlasGenerate.perView": {
    task: "atlasGenerate",
    description: "Pictures of a place from cameras of one's choosing.",
    inputs: [{ name: "contextFrames", kind: "posed-frames", required: true, role: "reference", count: { min: 1 } }, PROMPT],
    outputs: [{ kind: "image", sizes: ATLAS_TARGET_SIZES.map(([width, height]) => `${width}x${height}`) }],
    properties: { targetCameras: { type: "array", minItems: 1, items: { type: "object" }, description: "The cameras to see it from, all of one size." }, ...ENHANCE, ...DEPTH, ...SEED },
    required: ["targetCameras"],
  },
  atlasTextToImage: {
    task: "atlasTextToImage",
    description: "A picture from words.",
    inputs: [{ ...PROMPT, required: true }],
    outputs: [{ kind: "image", aspects: [...TEXT_TO_IMAGE_ASPECTS] }],
    properties: { aspectRatio: { type: "string", enum: [...TEXT_TO_IMAGE_ASPECTS] }, numSamples: { type: "integer", minimum: 1 }, ...ENHANCE, ...DEPTH, ...SEED },
  },
};

/** The steps that make a place, and the model whose request each is: a tool that sends one of these can use no other. */
export const PLACE_MODELS = {
  posed: "atlas:images2PosedRGBD", draft: "atlas:posedImages2Splats.draft", refined: "atlas:posedImages2Splats.refined", mesh: "atlas:splats2Mesh", seen: "atlas:atlasGenerate.perView",
} as const satisfies Readonly<Record<string, `atlas:${keyof typeof TASKS}`>>;

/** The tasks; `operator` is the account's own rate card, which raises a published price. */
export function modelProfiles(operator: OperatorCredits = {}) {
  return Object.entries(TASKS).map(([key, { task, refine, description, inputs, outputs, properties, required }]) => {
    const { priced, usd, basis } = estimate(task, refine === undefined ? {} : { refine }, operator);
    const ran = (WIRE.ranLive.tasks as readonly string[]).includes(refine === undefined ? task : `${task} (${refine ? "refined" : "draft"})`);
    return {
      id: `atlas:${key}`,
      provider: "atlas" as const,
      runs: { kind: "endpoint" as const, name: task },
      description,
      inputs: inputs.map((input) => ({ ...input })),
      outputs: outputs.map((output) => ({ ...output })),
      parameters: { type: "object" as const, properties: structuredClone(properties), ...(required ? { required: [...required] } : {}), additionalProperties: false as const },
      price: priced && basis !== "unknown"
        ? { basis: "rate" as const, amount: usd, currency: "USD", per: task === "atlasGenerate" ? "view" as const : "run" as const, from: basis }
        : { basis: "not-known" as const, reason: "Atlas publishes no price for it: it is on the account's rate card" },
      where: { places: ["cloud" as const] },
      ...(ran ? { verifiedOn: `the provider's API, ${WIRE.ranLive.on}` } : {}),
    };
  });
}
