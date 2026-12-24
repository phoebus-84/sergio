// ─── Versioned endpoint profiles ──────────────────────────────────────
// Each profile is pure data – no pipeline behavior is hardcoded here.
// The profile defines what parameters are accepted, what capabilities
// the endpoint has, and how it is priced.  Unknown parameters fail
// validation before any HTTP request (spend) is made.

import { createHash } from "node:crypto";
import type {
  EndpointProfile,
  ParameterField,
  EndpointCapabilities,
  InputDeclaration,
  OutputDeclaration,
  PriceDeclaration,
  PriceRule,
  DeprecationInfo,
  NotFoundInfo,
  ProfileOperation,
} from "./types.js";
import { FalValidationError } from "./errors.js";
import { checkPricing, defaultPrice, requirePrice } from "./pricing.js";

// ─── Profile registry ─────────────────────────────────────────────────

/** Look up a profile by its stable id. Returns undefined if not found. */
export function getProfile(
  profileId: string,
): EndpointProfile | undefined {
  return PROFILE_MAP.get(profileId);
}

/** Return all registered profiles. */
export function listProfiles(): readonly EndpointProfile[] {
  return PROFILES;
}

// ─── Schema fingerprinting ────────────────────────────────────────────

/**
 * Compute an immutable fingerprint for a parameter schema.
 * The fingerprint is a SHA-256 hex digest of the canonical JSON
 * representation with sorted keys, so it is stable across runs.
 */
export function computeSchemaFingerprint(
  schema: readonly ParameterField[],
): string {
  const canonical = schema.map((f) => ({
    name: f.name,
    type: f.type,
    required: f.required,
    defaultValue: f.defaultValue ?? null,
    enumValues: f.enumValues ?? null,
    min: f.min ?? null,
    max: f.max ?? null,
  }));
  // Sort by name for deterministic output
  canonical.sort((a, b) => a.name.localeCompare(b.name));
  return createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

// ─── Parameter validation ─────────────────────────────────────────────

/** Result of validating parameters against a profile. */
export interface ValidationResult {
  /** Normalised parameter map (defaults applied). */
  readonly params: Record<string, unknown>;
  /** List of diagnostic messages (empty on success). */
  readonly errors: readonly string[];
}

/**
 * Validate user-supplied parameters against a profile's parameter schema.
 * Unknown parameters are rejected.  Missing required parameters are flagged.
 * Type/constraint violations are diagnosed individually.
 *
 * This runs **before** any HTTP request – no spend occurs on invalid input.
 */
export function validateParameters(
  profile: EndpointProfile,
  rawParams: Record<string, unknown>,
): ValidationResult {
  const schemaByName = new Map<string, ParameterField>();
  for (const field of profile.parameterSchema) {
    schemaByName.set(field.name, field);
  }

  const errors: string[] = [];
  const params: Record<string, unknown> = {};

  // Check for unknown parameters
  for (const key of Object.keys(rawParams)) {
    if (!schemaByName.has(key)) {
      errors.push(
        `Unknown parameter "${key}" is not accepted by profile "${profile.profileId}". ` +
          `Accepted parameters: ${profile.parameterSchema.map((f) => f.name).join(", ")}`,
      );
    }
  }

  // If there are unknown parameters, stop here – no point validating further
  if (errors.length > 0) {
    return { params: {}, errors };
  }

  // Validate each defined field
  for (const field of profile.parameterSchema) {
    const raw = rawParams[field.name];

    if (raw === undefined || raw === null) {
      if (field.required) {
        errors.push(
          `Required parameter "${field.name}" is missing.`,
        );
      } else if (field.defaultValue !== undefined) {
        params[field.name] = field.defaultValue;
      }
      continue;
    }

    const validated = validateField(field, raw);
    if (validated.error) {
      errors.push(validated.error);
    } else {
      params[field.name] = validated.value;
    }
  }

  return { params, errors };
}

function validateField(
  field: ParameterField,
  raw: unknown,
): { error?: string; value?: unknown } {
  switch (field.type) {
    case "string":
      if (typeof raw !== "string") {
        return {
          error: `Parameter "${field.name}" must be a string, got ${typeof raw}.`,
        };
      }
      return { value: raw };

    case "number":
      if (typeof raw !== "number" || Number.isNaN(raw)) {
        return {
          error: `Parameter "${field.name}" must be a number, got ${typeof raw}.`,
        };
      }
      if (field.min !== undefined && raw < field.min) {
        return {
          error: `Parameter "${field.name}" must be >= ${field.min}, got ${raw}.`,
        };
      }
      if (field.max !== undefined && raw > field.max) {
        return {
          error: `Parameter "${field.name}" must be <= ${field.max}, got ${raw}.`,
        };
      }
      return { value: raw };

    case "integer":
      if (typeof raw !== "number" || !Number.isInteger(raw)) {
        return {
          error: `Parameter "${field.name}" must be an integer, got ${typeof raw === "number" ? String(raw) : typeof raw}.`,
        };
      }
      if (field.min !== undefined && raw < field.min) {
        return {
          error: `Parameter "${field.name}" must be >= ${field.min}, got ${raw}.`,
        };
      }
      if (field.max !== undefined && raw > field.max) {
        return {
          error: `Parameter "${field.name}" must be <= ${field.max}, got ${raw}.`,
        };
      }
      return { value: raw };

    case "boolean":
      if (typeof raw !== "boolean") {
        return {
          error: `Parameter "${field.name}" must be a boolean, got ${typeof raw}.`,
        };
      }
      return { value: raw };

    case "enum":
      if (typeof raw !== "string") {
        return {
          error: `Parameter "${field.name}" must be a string (enum), got ${typeof raw}.`,
        };
      }
      if (field.enumValues && !field.enumValues.includes(raw)) {
        return {
          error: `Parameter "${field.name}" value "${raw}" is not allowed. ` +
            `Allowed values: ${field.enumValues.join(", ")}.`,
        };
      }
      return { value: raw };

    case "array":
      // Reference URL lists. The count limit matters before a request is made:
      // exceeding it is a paid failure, and the provider's own message would
      // arrive after the spend.
      if (!Array.isArray(raw)) {
        return {
          error: `Parameter "${field.name}" must be an array, got ${typeof raw}.`,
        };
      }
      if (raw.some((item) => typeof item !== "string")) {
        return {
          error: `Parameter "${field.name}" must contain only strings (URLs).`,
        };
      }
      if (field.max !== undefined && raw.length > field.max) {
        return {
          error: `Parameter "${field.name}" accepts at most ${field.max} item(s), got ${raw.length}.`,
        };
      }
      return { value: raw };

    default:
      return {
        error: `Internal: unknown field type "${field.type}" for "${field.name}".`,
      };
  }
}

/**
 * Validate and throw a typed error on failure.
 * Returns the normalised parameter map on success.
 */
export function requireValidParameters(
  profile: EndpointProfile,
  rawParams: Record<string, unknown>,
): Record<string, unknown> {
  const result = validateParameters(profile, rawParams);
  if (result.errors.length > 0) {
    throw new FalValidationError(
      `Parameter validation failed for profile "${profile.profileId}"`,
      { errors: result.errors, profileId: profile.profileId },
    );
  }
  return result.params;
}

// ─── Deprecation diagnostics ──────────────────────────────────────────

/**
 * Check whether a profile is deprecated and return a human-readable
 * diagnostic message.  Returns `null` if the profile is current.
 */
export function deprecationDiagnostic(
  profile: EndpointProfile,
): string | null {
  if (!profile.deprecation) return null;

  let msg = `Profile "${profile.profileId}" is deprecated: ${profile.deprecation.message}`;
  if (profile.deprecation.migrationTarget) {
    msg += ` Migrate to "${profile.deprecation.migrationTarget}".`;
  }
  if (profile.deprecation.sunsetDate) {
    msg += ` Sunset date: ${profile.deprecation.sunsetDate}.`;
  }
  return msg;
}

// ─── Helper builders ──────────────────────────────────────────────────

/** Freezes an object and everything in it, so that a profile's price is as immutable as the profile. */
function deepFreeze<T extends object>(value: T): T {
  for (const inner of Object.values(value)) if (inner !== null && typeof inner === "object") deepFreeze(inner);
  return Object.freeze(value);
}

/** A price in dollars, read on the endpoint's own page at fal on 2026-12-22. */
const readAtFal = (endpointId: string, rule: PriceRule): PriceDeclaration => ({
  rule,
  currency: "USD",
  source: { readOn: "2026-12-22", from: `https://fal.ai/models/${endpointId}/llms.txt` },
});

/** Refuses inputs and outputs that do not agree with the parameters, naming the profile. */
function checkMedia(profileId: string, schema: readonly ParameterField[], inputs: Readonly<Record<string, InputDeclaration>>, outputs: readonly OutputDeclaration[]): void {
  const names = new Set(schema.map((field) => field.name));
  const refuse = (problem: string): never => { throw new FalValidationError(`${profileId}: ${problem}`, { profileId }); };
  for (const name of Object.keys(inputs)) if (!names.has(name)) refuse(`inputs.${name} is not a parameter`);
  // fal is given a file by its address: one nobody declared would be offered as a setting.
  for (const name of names) if (/_urls?$/.test(name) && !Object.hasOwn(inputs, name)) refuse(`${name} carries a file: say what it is in inputs`);
  if (outputs.length === 0) refuse("outputs must say what is made");
  for (const [i, output] of outputs.entries()) {
    for (const [limit, value] of Object.entries(output)) {
      const parameter = typeof value === "object" && value !== null && "parameter" in value ? (value as { parameter: string }).parameter : undefined;
      if (parameter !== undefined && !names.has(parameter)) refuse(`outputs.${i}.${limit} names ${parameter}, which is not a parameter`);
    }
  }
}

/** Defines an immutable profile. Throws on a price that could not be used (checkPricing), and on inputs or outputs that do not agree with the parameters. */
export function defineProfile(opts: {
  profileId: string;
  endpointId: string;
  operation: ProfileOperation;
  contractVersion: string;
  parameterSchema: ParameterField[];
  inputs: Readonly<Record<string, InputDeclaration>>;
  outputs: readonly OutputDeclaration[];
  capabilities: EndpointCapabilities;
  pricing: PriceDeclaration;
  deprecation?: DeprecationInfo;
  notFound?: NotFoundInfo;
}): EndpointProfile {
  // Freeze schema so it is truly immutable
  const frozenSchema: readonly ParameterField[] = Object.freeze(
    opts.parameterSchema.map((f) => Object.freeze({ ...f })),
  );

  checkMedia(opts.profileId, frozenSchema, opts.inputs, opts.outputs);
  checkPricing(opts.profileId, opts.pricing);
  const pricing = deepFreeze({ ...opts.pricing });
  const estimatedUnitCost = defaultPrice({ profileId: opts.profileId, parameterSchema: frozenSchema, pricing });

  return Object.freeze({
    profileId: opts.profileId,
    endpointId: opts.endpointId,
    operation: opts.operation,
    contractVersion: opts.contractVersion,
    schemaFingerprint: computeSchemaFingerprint(frozenSchema),
    parameterSchema: frozenSchema,
    inputs: deepFreeze({ ...opts.inputs }),
    outputs: deepFreeze([...opts.outputs]),
    capabilities: Object.freeze({ ...opts.capabilities }),
    pricing: Object.freeze({ ...pricing, unit: "inference" as const, estimatedUnitCost }),
    deprecation: opts.deprecation
      ? Object.freeze({ ...opts.deprecation })
      : null,
    ...(opts.notFound ? { notFound: Object.freeze({ ...opts.notFound }) } : {}),
  });
}

// ─── Predefined profiles ──────────────────────────────────────────────

/** In the order they are written in below, which is the order they are listed and offered in: a new one goes last. */
const PROFILES: EndpointProfile[] = [];
const PROFILE_MAP = new Map<string, EndpointProfile>();

/** Defines a profile and puts it in the registry, in one step: a profile written below is one a call may use, and none is left out by forgetting it. */
function registered(opts: Parameters<typeof defineProfile>[0]): EndpointProfile {
  const profile = defineProfile(opts);
  if (PROFILE_MAP.has(profile.profileId)) throw new FalValidationError(`${profile.profileId} is defined twice`, { profileId: profile.profileId });
  PROFILES.push(profile);
  PROFILE_MAP.set(profile.profileId, profile);
  return profile;
}

/**
 * Width and height behind fal's names for a size. NOT verified: fal's page and
 * its OpenAPI schema list the names without their pixels (2026-12-22), and a
 * price that uses these says so.
 */
const FLUX_IMAGE_SIZES: Readonly<Record<string, readonly [number, number]>> = {
  square_hd: [1024, 1024],
  square: [512, 512],
  portrait_4_3: [768, 1024],
  portrait_16_9: [576, 1024],
  landscape_4_3: [1024, 768],
  landscape_16_9: [1024, 576],
};

/** FLUX.1 [dev] – text-to-image generation. */
export const fluxDevV1: EndpointProfile = registered({
  profileId: "fal-ai/flux/dev@v1",
  endpointId: "fal-ai/flux/dev",
  operation: "text-to-image",
  contractVersion: "v1",
  parameterSchema: [
    {
      name: "prompt",
      type: "string",
      required: true,
      description: "Text prompt describing the desired image.",
    },
    {
      name: "image_size",
      type: "enum",
      required: false,
      defaultValue: "landscape_4_3",
      enumValues: [
        "square_hd",
        "square",
        "portrait_4_3",
        "portrait_16_9",
        "landscape_4_3",
        "landscape_16_9",
      ],
      description: "Output image dimensions.",
    },
    {
      name: "num_images",
      type: "integer",
      required: false,
      defaultValue: 1,
      min: 1,
      max: 4,
      description: "Number of images to generate.",
    },
    {
      name: "seed",
      type: "integer",
      required: false,
      min: 0,
      description: "Deterministic seed for reproducible outputs.",
    },
    {
      name: "guidance_scale",
      type: "number",
      required: false,
      defaultValue: 3.5,
      min: 0,
      max: 20,
      description: "Classifier-free guidance scale.",
    },
    {
      name: "num_inference_steps",
      type: "integer",
      required: false,
      defaultValue: 28,
      min: 1,
      max: 50,
      description: "Number of denoising steps.",
    },
    {
      name: "negative_prompt",
      type: "string",
      required: false,
      description: "Text prompt describing what to avoid.",
    },
    {
      name: "enable_safety_checker",
      type: "boolean",
      required: false,
      defaultValue: true,
      description: "Whether to run the safety checker on outputs.",
    },
  ],
  inputs: { prompt: { kind: "text" }, negative_prompt: { kind: "text" } },
  outputs: [{ kind: "image", count: { parameter: "num_images" }, aspects: { parameter: "image_size" } }],
  capabilities: {
    supportedAspectRatios: [
      "square_hd",
      "square",
      "portrait_4_3",
      "portrait_16_9",
      "landscape_4_3",
      "landscape_16_9",
    ],
    supportsSeed: true,
    supportsReferenceImages: false,
    maxReferenceImages: 0,
    supportsNegativePrompt: true,
    defaultImageSize: "landscape_4_3",
  },
  pricing: {
    // "Images are billed by rounding up to the nearest megapixel":
    // https://fal.ai/models/fal-ai/flux/dev, read on 2026-12-22.
    ...readAtFal("fal-ai/flux/dev", { per: "megapixel", amount: 0.025, size: { parameter: "image_size", pixels: FLUX_IMAGE_SIZES }, times: "num_images" }),
    unverified: "The pixels behind fal's names for a size are not on its pages, so they are not verified: if fal's are more, it charges more",
  },
});

/** FLUX.1 [fill] – inpainting / image editing. */
export const fluxFillV1: EndpointProfile = registered({
  profileId: "fal-ai/flux/fill@v1",
  endpointId: "fal-ai/flux/fill",
  operation: "image-edit",
  contractVersion: "v1",
  parameterSchema: [
    {
      name: "prompt",
      type: "string",
      required: true,
      description: "Text prompt describing the desired edit.",
    },
    {
      name: "image_url",
      type: "string",
      required: true,
      description: "URL of the source image to edit.",
    },
    {
      name: "mask_url",
      type: "string",
      required: true,
      description: "URL of the mask image (white = editable area).",
    },
    {
      name: "image_size",
      type: "enum",
      required: false,
      defaultValue: "landscape_4_3",
      enumValues: [
        "square_hd",
        "square",
        "portrait_4_3",
        "portrait_16_9",
        "landscape_4_3",
        "landscape_16_9",
      ],
      description: "Output image dimensions.",
    },
    {
      name: "num_images",
      type: "integer",
      required: false,
      defaultValue: 1,
      min: 1,
      max: 4,
      description: "Number of edited variants to produce.",
    },
    {
      name: "seed",
      type: "integer",
      required: false,
      min: 0,
      description: "Deterministic seed for reproducible edits.",
    },
    {
      name: "guidance_scale",
      type: "number",
      required: false,
      defaultValue: 3.5,
      min: 0,
      max: 20,
      description: "Classifier-free guidance scale.",
    },
    {
      name: "num_inference_steps",
      type: "integer",
      required: false,
      defaultValue: 28,
      min: 1,
      max: 50,
      description: "Number of denoising steps.",
    },
    {
      name: "negative_prompt",
      type: "string",
      required: false,
      description: "Text prompt describing what to avoid.",
    },
    {
      name: "strength",
      type: "number",
      required: false,
      defaultValue: 0.85,
      min: 0,
      max: 1,
      description: "How strongly the edit is applied (0 = original, 1 = full regeneration).",
    },
  ],
  inputs: {
    prompt: { kind: "text" },
    negative_prompt: { kind: "text" },
    image_url: { kind: "image", role: "source" },
    mask_url: { kind: "image", role: "mask" },
  },
  outputs: [{ kind: "image", count: { parameter: "num_images" }, aspects: { parameter: "image_size" } }],
  capabilities: {
    supportedAspectRatios: [
      "square_hd",
      "square",
      "portrait_4_3",
      "portrait_16_9",
      "landscape_4_3",
      "landscape_16_9",
    ],
    supportsSeed: true,
    supportsReferenceImages: true,
    maxReferenceImages: 2,
    supportsNegativePrompt: true,
    defaultImageSize: "landscape_4_3",
  },
  pricing: {
    rule: { per: "request", amount: 0.006 },
    currency: "USD",
    source: { readOn: null, from: "the profile as first written; the model's page at fal, its llms.txt and its schema answer 404" },
    unverified: "This model was not found at fal on 2026-12-22, and nobody has read its price there: the endpoint looks retired",
  },
  notFound: { on: "2026-12-22", message: "fal answered that this endpoint does not exist (404 for its page and its schema)" },
});

// ─── Nano Banana Pro ─────────────────────────────────────────────────

export const nanoBananaPro: EndpointProfile = registered({
  profileId: "fal-ai/nano-banana-pro@v1",
  endpointId: "fal-ai/nano-banana-pro",
  operation: "text-to-image",
  contractVersion: "v1",
  parameterSchema: [
    {
      name: "prompt",
      type: "string",
      required: true,
      description: "Text prompt describing the desired image. Supports multi-language text rendering.",
    },
    {
      name: "aspect_ratio",
      type: "enum",
      required: false,
      defaultValue: "16:9",
      enumValues: ["1:1", "16:9", "9:16", "4:3", "3:4"],
      description: "Aspect ratio of the output image.",
    },
    {
      name: "resolution",
      type: "enum",
      required: false,
      defaultValue: "1K",
      enumValues: ["1K", "2K", "4K"],
      description: "Resolution of the output image. 1K ≈ 1080p, 2K ≈ 1440p, 4K ≈ 2160p.",
    },
    {
      name: "output_format",
      type: "enum",
      required: false,
      defaultValue: "jpeg",
      enumValues: ["jpeg", "png"],
      description: "Output image format.",
    },
    {
      name: "num_images",
      type: "integer",
      required: false,
      defaultValue: 1,
      min: 1,
      max: 4,
      description: "Number of images to generate.",
    },
    {
      // fal's schema gives it no bounds:
      // https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/nano-banana-pro (2026-12-22)
      name: "seed",
      type: "integer",
      required: false,
      description: "The seed for the random number generator.",
    },
  ],
  inputs: { prompt: { kind: "text" } },
  outputs: [{
    kind: "image", count: { parameter: "num_images" }, sizes: { parameter: "resolution" }, aspects: { parameter: "aspect_ratio" }, formats: { parameter: "output_format" },
  }],
  capabilities: {
    // Declared with the aspect ratios this endpoint actually accepts, which
    // are ratio strings rather than the named sizes FLUX uses.
    supportedAspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4"],
    supportsSeed: true,
    supportsReferenceImages: false,
    maxReferenceImages: 0,
    supportsNegativePrompt: false,
    defaultImageSize: "16:9",
  },
  // Web search (enable_web_search at fal) is not in the schema above, so no
  // request can ask for it yet.
  pricing: readAtFal("fal-ai/nano-banana-pro", {
    per: "request",
    amount: { parameter: "resolution", amounts: { "1K": 0.15, "2K": 0.15, "4K": 0.3 } },
    extras: [{ when: { enable_web_search: true }, add: 0.015 }],
    times: "num_images",
  }),
});


// ─── FLUX 3 Max ─────────────────────────────────────────────────────────

const FLUX3_MAX_COMMON: ParameterField[] = [
  { name: "prompt", type: "string", required: true, description: "The video scene, action, camera and audio to generate." },
  { name: "duration", type: "integer", required: false, defaultValue: 5, min: 5, max: 20, description: "Whole seconds of output video." },
  { name: "resolution", type: "enum", required: false, defaultValue: "720p", enumValues: ["720p", "1080p"], description: "Output resolution." },
  { name: "reasoning_level", type: "enum", required: false, defaultValue: "high", enumValues: ["low", "high"], description: "Prompt reasoning effort." },
  { name: "aspect_ratio", type: "enum", required: false, defaultValue: "auto", enumValues: ["auto", "21:9", "2:1", "16:9", "4:3", "1:1", "3:4", "9:16"], description: "Frame shape; auto is 16:9 for text prompts." },
  { name: "generate_audio", type: "boolean", required: false, defaultValue: true, description: "Generate synchronized native audio." },
  { name: "seed", type: "integer", required: false, min: 0, description: "Random seed; omitted means provider-selected." },
];

const FLUX3_MAX_CAPABILITIES: EndpointCapabilities = {
  supportedAspectRatios: ["21:9", "2:1", "16:9", "4:3", "1:1", "3:4", "9:16"],
  supportsSeed: true,
  supportsReferenceImages: false,
  maxReferenceImages: 0,
  supportsNegativePrompt: false,
  defaultImageSize: "16:9",
};

const FLUX3_MAX_OUTPUTS: readonly OutputDeclaration[] = [
  { kind: "video", seconds: { parameter: "duration" }, sizes: { parameter: "resolution" }, aspects: { parameter: "aspect_ratio" } },
];

// The list price. An account may be charged less ($0.0425 a second at
// 720p has been seen): the studio reserves at the price fal gives the account
// when the clip is made, not at this one (ADR-0089).
const flux3MaxPricing = (endpointId: string) => readAtFal(endpointId, {
  per: "second",
  amount: { parameter: "resolution", amounts: { "720p": 0.17, "1080p": 0.29, "2K": 0.4, "4K": 0.8 } },
  seconds: { parameter: "duration" },
});

/** FLUX 3 Max — text to video with optional native audio. */
export const flux3MaxTextToVideo: EndpointProfile = registered({
  profileId: "blackforestlabs/flux-3-max/text-to-video@v1",
  endpointId: "blackforestlabs/flux-3-max/text-to-video",
  operation: "text-to-video",
  contractVersion: "v1",
  parameterSchema: FLUX3_MAX_COMMON,
  inputs: { prompt: { kind: "text" } },
  outputs: FLUX3_MAX_OUTPUTS,
  capabilities: FLUX3_MAX_CAPABILITIES,
  pricing: flux3MaxPricing("blackforestlabs/flux-3-max/text-to-video"),
});

/** FLUX 3 Max — image to video, optionally constrained by a closing frame. */
export const flux3MaxImageToVideo: EndpointProfile = registered({
  profileId: "blackforestlabs/flux-3-max/image-to-video@v1",
  endpointId: "blackforestlabs/flux-3-max/image-to-video",
  operation: "image-to-video",
  contractVersion: "v1",
  parameterSchema: [
    { name: "image_url", type: "string", required: true, description: "Opening image (PNG, JPEG or WebP)." },
    { name: "end_image_url", type: "string", required: false, description: "Optional closing image (PNG, JPEG or WebP)." },
    ...FLUX3_MAX_COMMON,
  ],
  inputs: {
    prompt: { kind: "text" },
    image_url: { kind: "image", role: "first-frame", formats: ["png", "jpg", "webp"] },
    end_image_url: { kind: "image", role: "last-frame", formats: ["png", "jpg", "webp"] },
  },
  outputs: FLUX3_MAX_OUTPUTS,
  capabilities: { ...FLUX3_MAX_CAPABILITIES, supportsReferenceImages: true, maxReferenceImages: 2 },
  pricing: flux3MaxPricing("blackforestlabs/flux-3-max/image-to-video"),
});

// ─── MiniMax H3 ──────────────────────────────────────────────────────────
//
// Three endpoints, one model. Parameters and enums are taken from the live
// fal API documentation rather than assumed; the skill in skills/studio tells
// Pi how to write for it, and reminds it to check the live interface, whose
// limits always win over any snapshot.

/** Shared across all three H3 endpoints. */
const H3_COMMON: ParameterField[] = [
  {
    name: "prompt",
    type: "string",
    required: true,
    description: "Scene description. Reference assets are addressed by modality and order (Image1, Video1, Audio1).",
  },
  {
    name: "duration",
    type: "integer",
    required: false,
    defaultValue: 5,
    min: 4,
    max: 15,
    description: "Seconds of video.",
  },
  {
    name: "resolution",
    type: "enum",
    required: false,
    defaultValue: "2K",
    enumValues: ["480P", "768P", "2K", "4K"],
    description: "Output resolution.",
  },
  {
    name: "seed",
    type: "integer",
    required: false,
    description: "Fixing this makes a generation reproducible.",
  },
  {
    name: "enable_prompt_expansion",
    type: "boolean",
    required: false,
    defaultValue: true,
    description: "Let a vision-language model expand the prompt. Turn off when the prompt is already exact and must not drift.",
  },
  {
    name: "enable_safety_checker",
    type: "boolean",
    required: false,
    defaultValue: true,
    description: "Provider-side safety filter.",
  },
];

const H3_CAPABILITIES: EndpointCapabilities = {
  supportedAspectRatios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
  supportsSeed: true,
  supportsReferenceImages: false,
  maxReferenceImages: 0,
  supportsNegativePrompt: false,
  defaultImageSize: "16:9",
};

/** The shape follows the pictures given… */
const H3_OUTPUTS: readonly OutputDeclaration[] = [{ kind: "video", seconds: { parameter: "duration" }, sizes: { parameter: "resolution" } }];
/** …unless the endpoint asks for one. */
const H3_SHAPED_OUTPUTS: readonly OutputDeclaration[] = [{ ...H3_OUTPUTS[0]!, aspects: { parameter: "aspect_ratio" } }];

/** Per-second prices (USD) of the three H3 endpoints, by resolution. */
export const H3_PRICES_PER_SECOND_USD: Readonly<Record<"480P" | "768P" | "2K" | "4K", number>> = Object.freeze({
  "480P": 0.05,
  "768P": 0.06,
  "2K": 0.13,
  "4K": 0.16,
});

const H3_RULE = {
  per: "second" as const,
  amount: { parameter: "resolution", amounts: H3_PRICES_PER_SECOND_USD },
  seconds: { parameter: "duration" },
};

/** MiniMax H3 — text to video. */
export const minimaxH3TextToVideo: EndpointProfile = registered({
  profileId: "minimax/h3/text-to-video@v1",
  endpointId: "minimax/h3/text-to-video",
  operation: "text-to-video",
  contractVersion: "v1",
  parameterSchema: [
    ...H3_COMMON,
    {
      name: "aspect_ratio",
      type: "enum",
      required: false,
      defaultValue: "16:9",
      enumValues: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
      description: "Frame shape.",
    },
  ],
  inputs: { prompt: { kind: "text" } },
  outputs: H3_SHAPED_OUTPUTS,
  capabilities: H3_CAPABILITIES,
  pricing: readAtFal("minimax/h3/text-to-video", H3_RULE),
});

// The image-to-video endpoints, read from fal's live pages (llms.txt) on
// 2026-11-07: the closing frame is `end_image_url` (the old `last_image_url`
// was not a field fal knows, so the end frame was silently dropped), and
// prompt expansion is `prompt_expansion_mode`, not a boolean.

/**
 * H3 Max Turbo, list price from 2026-11-16 (a promotion runs below it until
 * then; the reservation keeps the list price, the ledger settles at fal's).
 */
export const H3_MAX_TURBO_PRICES_PER_SECOND_USD: Readonly<Record<"480P" | "768P" | "1080P", number>> = Object.freeze({
  "480P": 0.025,
  "768P": 0.04,
  "1080P": 0.08,
});

const H3_I2V_FRAMES: ParameterField[] = [
  {
    name: "image_url",
    type: "string",
    required: true,
    description: "Opening frame. Sets the canvas (aspect ratio follows the image).",
  },
  {
    name: "end_image_url",
    type: "string",
    required: false,
    description: "Closing frame. The same image as image_url closes an exact loop.",
  },
];

const H3_I2V_COMMON: ParameterField[] = [
  ...H3_COMMON.filter((f) => f.name !== "enable_prompt_expansion"),
  {
    name: "prompt_expansion_mode",
    type: "enum",
    required: false,
    defaultValue: "balanced",
    enumValues: ["disabled", "fast", "balanced", "quality"],
    description: "Prompt expansion. 'disabled' keeps an exact prompt from drifting.",
  },
  ...H3_I2V_FRAMES,
];

const H3_I2V_INPUTS: Readonly<Record<string, InputDeclaration>> = {
  prompt: { kind: "text" },
  image_url: { kind: "image", role: "first-frame" },
  end_image_url: { kind: "image", role: "last-frame" },
};

/** MiniMax H3 — image to video, including first/last frame. */
export const minimaxH3ImageToVideo: EndpointProfile = registered({
  profileId: "minimax/h3/image-to-video@v1",
  endpointId: "minimax/h3/image-to-video",
  operation: "image-to-video",
  contractVersion: "v1",
  parameterSchema: H3_I2V_COMMON,
  inputs: H3_I2V_INPUTS,
  outputs: H3_OUTPUTS,
  capabilities: { ...H3_CAPABILITIES, supportsReferenceImages: true, maxReferenceImages: 2 },
  pricing: readAtFal("minimax/h3/image-to-video", H3_RULE),
});

/** MiniMax H3 Max Turbo — image to video, first/last frame, cheaper and faster, up to 1080P. */
export const minimaxH3MaxTurboImageToVideo: EndpointProfile = registered({
  profileId: "minimax/h3-max-turbo/image-to-video@v1",
  endpointId: "minimax/h3-max-turbo/image-to-video",
  operation: "image-to-video",
  contractVersion: "v1",
  parameterSchema: H3_I2V_COMMON.map((f) => {
    if (f.name === "resolution") {
      return { ...f, defaultValue: "768P", enumValues: ["480P", "768P", "1080P"] };
    }
    if (f.name === "duration") return { ...f, type: "number" as const, min: 1, max: 15 };
    if (f.name === "prompt_expansion_mode") return { ...f, enumValues: ["disabled", "balanced", "quality"] };
    return f;
  }),
  inputs: H3_I2V_INPUTS,
  outputs: H3_OUTPUTS,
  capabilities: { ...H3_CAPABILITIES, supportsReferenceImages: true, maxReferenceImages: 2 },
  pricing: readAtFal("minimax/h3-max-turbo/image-to-video", {
    per: "second",
    amount: { parameter: "resolution", amounts: H3_MAX_TURBO_PRICES_PER_SECOND_USD },
    seconds: { parameter: "duration" },
  }),
});

/** How long a video or a sound given as a reference may be. */
const H3_REFERENCE_SECONDS = { min: 2, max: 15 };

/** MiniMax H3 — reference to video, driven by multimodal references. */
export const minimaxH3ReferenceToVideo: EndpointProfile = registered({
  profileId: "minimax/h3/reference-to-video@v1",
  endpointId: "minimax/h3/reference-to-video",
  operation: "reference-to-video",
  contractVersion: "v1",
  parameterSchema: [
    ...H3_COMMON,
    {
      name: "aspect_ratio",
      type: "enum",
      required: false,
      defaultValue: "adaptive",
      enumValues: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
      description: "Frame shape. Adaptive follows the references.",
    },
    {
      name: "reference_image_urls",
      type: "array",
      required: false,
      max: 9,
      description: "Subject and style references, addressed in order as Image1, Image2, …",
    },
    {
      name: "reference_video_urls",
      type: "array",
      required: false,
      max: 3,
      description: `Motion and camera references, ${H3_REFERENCE_SECONDS.min}-${H3_REFERENCE_SECONDS.max}s each, addressed as Video1, …`,
    },
    {
      name: "reference_audio_urls",
      type: "array",
      required: false,
      max: 3,
      description: `Voice references, ${H3_REFERENCE_SECONDS.min}-${H3_REFERENCE_SECONDS.max}s each, addressed as Audio1, … Requires at least one image or video.`,
    },
  ],
  inputs: {
    prompt: { kind: "text" },
    reference_image_urls: { kind: "image", role: "reference" },
    reference_video_urls: { kind: "video", role: "reference", seconds: H3_REFERENCE_SECONDS },
    reference_audio_urls: { kind: "audio", role: "reference", seconds: H3_REFERENCE_SECONDS },
  },
  outputs: H3_SHAPED_OUTPUTS,
  capabilities: { ...H3_CAPABILITIES, supportsReferenceImages: true, maxReferenceImages: 9 },
  // The page: "the first 5 reference images are free and each additional image costs $0.08".
  pricing: readAtFal("minimax/h3/reference-to-video", { ...H3_RULE, beyond: { parameter: "reference_image_urls", free: 5, add: 0.08 } }),
});

// ─── MiniMax H3 Max lip-sync ───────────────────────────────────────────
//
// A photo and a voice recording in, the person in the photo saying it out.
// Schema, limits and prices from fal's live API page,
// https://fal.ai/models/minimax/h3-max/lip-sync/image-to-video/api
// (read 2026-11-11). The video is as long as the audio, and the price is per
// second of it, so everything a caller needs to price and to refuse a request
// before it is sent is here, beside the profile, and nowhere else.

export type H3MaxLipSyncResolution = "480P" | "768P" | "1080P" | "2K";

export const H3_MAX_LIP_SYNC: Readonly<{
  /** USD per second of output video, by resolution. */
  pricesPerSecondUsd: Readonly<Record<H3MaxLipSyncResolution, number>>;
  defaultResolution: H3MaxLipSyncResolution;
  /** A video longer than `overSeconds` costs `priceMultiplier` times the per-second price, all of it. */
  longVideo: Readonly<{ overSeconds: number; priceMultiplier: number }>;
  /** The audio fal accepts (`min`), and the longest one call is given (`max`). */
  audioSeconds: Readonly<{ min: number; max: number }>;
  /** Width / height the image must stay within. */
  imageAspectRatio: Readonly<{ min: number; max: number }>;
}> = Object.freeze({
  pricesPerSecondUsd: Object.freeze({ "480P": 0.05, "768P": 0.08, "1080P": 0.16, "2K": 0.32 }),
  defaultResolution: "768P",
  longVideo: Object.freeze({ overSeconds: 15, priceMultiplier: 1.2 }),
  audioSeconds: Object.freeze({ min: 5, max: 60 }),
  imageAspectRatio: Object.freeze({ min: 0.4, max: 2.5 }),
});

/** MiniMax H3 Max — lip-sync: one image and one audio to a talking video. */
export const minimaxH3MaxLipSync: EndpointProfile = registered({
  profileId: "minimax/h3-max/lip-sync/image-to-video@v1",
  endpointId: "minimax/h3-max/lip-sync/image-to-video",
  operation: "image-to-video",
  contractVersion: "v1",
  parameterSchema: [
    {
      name: "image_url",
      type: "string",
      required: true,
      description: `The person who speaks. Aspect ratio ${H3_MAX_LIP_SYNC.imageAspectRatio.min}–${H3_MAX_LIP_SYNC.imageAspectRatio.max}.`,
    },
    {
      name: "audio_url",
      type: "string",
      required: true,
      description: `What they say: at least ${H3_MAX_LIP_SYNC.audioSeconds.min} s. The video is as long as the audio.`,
    },
    {
      name: "resolution",
      type: "enum",
      required: false,
      defaultValue: H3_MAX_LIP_SYNC.defaultResolution,
      enumValues: Object.keys(H3_MAX_LIP_SYNC.pricesPerSecondUsd),
      description: "Output resolution; it sets the price per second.",
    },
    {
      name: "enable_transcription",
      type: "boolean",
      required: false,
      defaultValue: true,
      description: "Transcribe the audio to guide the mouth.",
    },
    { name: "seed", type: "integer", required: false, description: "Fixing this makes a generation reproducible." },
    { name: "enable_safety_checker", type: "boolean", required: false, defaultValue: true, description: "Provider-side safety filter." },
  ],
  inputs: {
    image_url: { kind: "image", role: "source", aspectRatio: H3_MAX_LIP_SYNC.imageAspectRatio },
    audio_url: { kind: "audio", role: "speech", seconds: H3_MAX_LIP_SYNC.audioSeconds },
  },
  outputs: [{ kind: "video", seconds: H3_MAX_LIP_SYNC.audioSeconds, sizes: { parameter: "resolution" } }],
  capabilities: { ...H3_CAPABILITIES, supportsReferenceImages: true, maxReferenceImages: 1 },
  pricing: readAtFal("minimax/h3-max/lip-sync/image-to-video", {
    per: "second",
    amount: { parameter: "resolution", amounts: H3_MAX_LIP_SYNC.pricesPerSecondUsd },
    seconds: { measured: "the audio", least: H3_MAX_LIP_SYNC.audioSeconds.min },
    longer: { overSeconds: H3_MAX_LIP_SYNC.longVideo.overSeconds, multiplier: H3_MAX_LIP_SYNC.longVideo.priceMultiplier },
  }),
});

/** What `seconds` of lip-synced video cost at a resolution, in USD. Throws on a resolution or a length it has no price for. */
export function h3MaxLipSyncPriceUsd(resolution: H3MaxLipSyncResolution, seconds: number): number {
  return requirePrice(minimaxH3MaxLipSync, { resolution }, { seconds });
}

// ─── Wan 2.2 A14B (turbo) ──────────────────────────────────────────────
//
// Image to video, optionally toward an end frame (the same image twice makes
// a closed loop). Schema and prices from fal's live API page,
// https://fal.ai/models/fal-ai/wan/v2.2-a14b/image-to-video/turbo/api
// (read 2026-10-15): the turbo endpoint takes no frame count, frame rate or
// negative prompt — those belong to the non-turbo endpoint. Prices per video:
// 720p $0.10, 580p $0.075, 480p $0.05.

/** The turbo endpoint's price per video, by resolution (USD). */
export const WAN_22_TURBO_PRICES_USD: Readonly<Record<"480p" | "580p" | "720p", number>> = Object.freeze({
  "480p": 0.05,
  "580p": 0.075,
  "720p": 0.1,
});

/** Wan 2.2 A14B turbo — image to video, with an optional end frame. */
export const wan22TurboImageToVideo: EndpointProfile = registered({
  profileId: "wan/v2.2-a14b/image-to-video/turbo@v1",
  endpointId: "fal-ai/wan/v2.2-a14b/image-to-video/turbo",
  operation: "image-to-video",
  contractVersion: "v1",
  parameterSchema: [
    { name: "image_url", type: "string", required: true, description: "Opening frame." },
    { name: "prompt", type: "string", required: true, description: "What moves, and how." },
    {
      name: "end_image_url",
      type: "string",
      required: false,
      description: "Closing frame. The opening frame again makes a seamless loop.",
    },
    { name: "seed", type: "integer", required: false, description: "Omitted: fal picks one at random." },
    {
      name: "resolution",
      type: "enum",
      required: false,
      defaultValue: "720p",
      enumValues: ["480p", "580p", "720p"],
      description: "Output resolution; it sets the price.",
    },
    {
      name: "aspect_ratio",
      type: "enum",
      required: false,
      defaultValue: "auto",
      enumValues: ["auto", "16:9", "9:16", "1:1"],
      description: "Frame shape; auto follows the input image.",
    },
    { name: "enable_safety_checker", type: "boolean", required: false, defaultValue: false, description: "Input safety check." },
    { name: "enable_output_safety_checker", type: "boolean", required: false, defaultValue: false, description: "Output safety check." },
    { name: "enable_prompt_expansion", type: "boolean", required: false, defaultValue: false, description: "Let an LLM expand the prompt." },
    {
      name: "acceleration",
      type: "enum",
      required: false,
      defaultValue: "regular",
      enumValues: ["none", "regular"],
      description: "Speed-up; none is slower and closer to the full model.",
    },
    {
      name: "video_quality",
      type: "enum",
      required: false,
      defaultValue: "high",
      enumValues: ["low", "medium", "high", "maximum"],
      description: "Encoder quality of the output.",
    },
    {
      name: "video_write_mode",
      type: "enum",
      required: false,
      defaultValue: "balanced",
      enumValues: ["fast", "balanced", "small"],
      description: "Encoder speed/size trade-off.",
    },
  ],
  inputs: {
    prompt: { kind: "text" },
    image_url: { kind: "image", role: "first-frame" },
    end_image_url: { kind: "image", role: "last-frame" },
  },
  outputs: [{ kind: "video", sizes: { parameter: "resolution" }, aspects: { parameter: "aspect_ratio" } }],
  capabilities: {
    supportedAspectRatios: ["16:9", "9:16", "1:1"],
    supportsSeed: true,
    supportsReferenceImages: true,
    maxReferenceImages: 2,
    supportsNegativePrompt: false,
    defaultImageSize: "16:9",
  },
  pricing: readAtFal("fal-ai/wan/v2.2-a14b/image-to-video/turbo", { per: "request", amount: { parameter: "resolution", amounts: WAN_22_TURBO_PRICES_USD } }),
});

// ─── Tripo H3.1 — a 3D model from one picture ─────────────────────────
//
// Schema and prices from fal's own description of the endpoint,
// https://fal.ai/models/tripo3d/h3.1/image-to-3d/llms.txt (read 2026-11-17):
// "$0.20 (without textures), $0.30 (with standard textures), or $0.40 (with
// HD textures), plus an additional $0.20 for detailed geometry and $0.05 for
// quad mesh". It returns `model_mesh` (GLB; FBX when a quad mesh comes out as
// one), `rendered_image` and a `task_id`. Its page says Tripo's rig endpoints
// take that id in place of the model, but fal lists no such endpoint: a model
// has no skeleton, and rigging it is another call to another provider (the
// rigging profiles below).

/** How a Tripo H3.1 model is textured; it sets most of the price. */
export type TripoTexture = "none" | "standard" | "detailed";

/** Everything the image-to-3D profile knows in numbers: prices and limits. */
export const TRIPO_H31: Readonly<{
  pricesUsd: Readonly<Record<TripoTexture, number>>;
  detailedGeometryUsd: number;
  quadUsd: number;
  faceLimit: Readonly<{ min: number; max: number }>;
  defaultTexture: TripoTexture;
}> = Object.freeze({
  pricesUsd: Object.freeze({ none: 0.2, standard: 0.3, detailed: 0.4 }),
  detailedGeometryUsd: 0.2,
  quadUsd: 0.05,
  faceLimit: Object.freeze({ min: 1000, max: 2_000_000 }),
  defaultTexture: "standard",
});

/** Tripo H3.1 — one picture to a textured 3D model. */
export const tripoH31ImageTo3d: EndpointProfile = registered({
  profileId: "tripo3d/h3.1/image-to-3d@v1",
  endpointId: "tripo3d/h3.1/image-to-3d",
  operation: "image-to-3d",
  contractVersion: "v1",
  parameterSchema: [
    { name: "image_url", type: "string", required: true, description: "The picture the model is made from." },
    {
      name: "face_limit", type: "integer", required: false, min: TRIPO_H31.faceLimit.min, max: TRIPO_H31.faceLimit.max,
      description: "Target number of faces. Omitted: the model decides.",
    },
    { name: "texture", type: "boolean", required: false, defaultValue: true, description: "Make textures." },
    { name: "pbr", type: "boolean", required: false, defaultValue: true, description: "Make PBR materials; implies textures." },
    { name: "model_seed", type: "integer", required: false, description: "Seed of the geometry." },
    { name: "texture_seed", type: "integer", required: false, description: "Seed of the textures." },
    {
      name: "texture_quality", type: "enum", required: false, defaultValue: "standard", enumValues: ["standard", "detailed"],
      description: "detailed is HD textures, at the higher price.",
    },
    {
      name: "geometry_quality", type: "enum", required: false, defaultValue: "standard", enumValues: ["standard", "detailed"],
      description: "detailed geometry costs more.",
    },
    {
      name: "texture_alignment", type: "enum", required: false, defaultValue: "original_image", enumValues: ["original_image", "geometry"],
      description: "What the textures are aligned to.",
    },
    { name: "auto_size", type: "boolean", required: false, defaultValue: false, description: "Scale the model to real-world metres." },
    {
      name: "orientation", type: "enum", required: false, defaultValue: "default", enumValues: ["default", "align_image"],
      description: "align_image turns the model to face as the picture does.",
    },
    { name: "quad", type: "boolean", required: false, defaultValue: false, description: "A quad mesh; it may come back as FBX." },
    { name: "enable_safety_checker", type: "boolean", required: false, defaultValue: true, description: "Input safety check." },
  ],
  inputs: { image_url: { kind: "image", role: "source" } },
  outputs: [{ kind: "model3d", role: "model", formats: ["glb", "fbx"] }, { kind: "image", role: "preview" }],
  capabilities: {
    supportedAspectRatios: [],
    supportsSeed: true,
    supportsReferenceImages: true,
    maxReferenceImages: 1,
    supportsNegativePrompt: false,
    defaultImageSize: "",
  },
  pricing: readAtFal("tripo3d/h3.1/image-to-3d", {
    per: "request",
    amount: TRIPO_H31.pricesUsd.none,
    extras: [
      // PBR materials imply textures, so either of the two makes a textured model.
      { when: { texture: true, texture_quality: "standard" }, add: TRIPO_H31.pricesUsd.standard - TRIPO_H31.pricesUsd.none },
      { when: { texture: true, texture_quality: "detailed" }, add: TRIPO_H31.pricesUsd.detailed - TRIPO_H31.pricesUsd.none },
      { when: { texture: false, pbr: true, texture_quality: "standard" }, add: TRIPO_H31.pricesUsd.standard - TRIPO_H31.pricesUsd.none },
      { when: { texture: false, pbr: true, texture_quality: "detailed" }, add: TRIPO_H31.pricesUsd.detailed - TRIPO_H31.pricesUsd.none },
      { when: { geometry_quality: "detailed" }, add: TRIPO_H31.detailedGeometryUsd },
      { when: { quad: true }, add: TRIPO_H31.quadUsd },
    ],
  }),
});

/** What one model costs, from what is asked of it (USD). */
export function tripoH31PriceUsd(options: { texture?: TripoTexture; detailedGeometry?: boolean; quad?: boolean } = {}): number {
  const { texture = TRIPO_H31.defaultTexture, detailedGeometry = false, quad = false } = options;
  return requirePrice(tripoH31ImageTo3d, {
    texture: texture !== "none",
    pbr: texture !== "none",
    ...(texture !== "none" ? { texture_quality: texture } : {}),
    geometry_quality: detailedGeometry ? "detailed" : "standard",
    quad,
  });
}

// ─── Rigging: a skeleton for a model ──────────────────────────────────
// Two endpoints, read from fal's pages (llms.txt and the OpenAPI schema) on
// 2026-11-17. Tripo's own rig endpoints, which its image-to-3D answer names,
// are not on fal.

export type Hyper3dRigTemplate = "auto" | "human" | "quadruped" | "bird" | "dragon" | "kaiju" | "custom";
export type Hyper3dSkinning = "shell" | "core";

/** What the Hyper3D rigging profile knows in numbers and names. */
export const HYPER3D_RIG: Readonly<{
  priceUsd: number;
  templates: readonly Hyper3dRigTemplate[];
  skinning: readonly Hyper3dSkinning[];
  formats: readonly string[];
  maxClips: number;
}> = Object.freeze({
  priceUsd: 0.2,
  templates: Object.freeze(["auto", "human", "quadruped", "bird", "dragon", "kaiju", "custom"] as const),
  skinning: Object.freeze(["shell", "core"] as const),
  formats: Object.freeze(["glb", "fbx", "usdz"]),
  maxClips: 10,
});

/**
 * Hyper3D Rigging — a skeleton for a body of any of six kinds, or one
 * described in words; stock clips come at no further price. It wants the
 * model +y up and facing +z.
 */
export const hyper3dRigging: EndpointProfile = registered({
  profileId: "hyper3d/rigging@v1",
  endpointId: "hyper3d/rigging",
  operation: "model-to-rig",
  contractVersion: "v1",
  parameterSchema: [
    { name: "model_url", type: "string", required: true, description: "The model: OBJ, GLB, STL, FBX or USD with its materials inside, +y up, facing +z." },
    {
      name: "bone_template", type: "enum", required: false, defaultValue: "auto", enumValues: [...HYPER3D_RIG.templates],
      description: "The kind of skeleton. auto chooses among the presets; custom needs skeleton_description.",
    },
    { name: "image_url", type: "string", required: false, description: "A picture of the character, to guide auto and a described skeleton." },
    {
      name: "skinning_method", type: "enum", required: false, defaultValue: "shell", enumValues: [...HYPER3D_RIG.skinning],
      description: "shell: smooth weights on the visible mesh. core: influences held close to the joints.",
    },
    { name: "skeleton_description", type: "string", required: false, description: "Anatomy and limbs in words. Only with bone_template custom." },
    {
      name: "animation_presets", type: "array", required: false, max: HYPER3D_RIG.maxClips,
      description: "Stock animation ids that fit the skeleton (see hyper3d/rigging/animations). Not with animation_urls.",
    },
    {
      name: "animation_urls", type: "array", required: false, max: HYPER3D_RIG.maxClips,
      description: "FBX clips made for this rig, one take each. Not with animation_presets.",
    },
    { name: "in_place", type: "boolean", required: false, defaultValue: false, description: "Looping stock clips stay where they are." },
    {
      name: "geometry_file_format", type: "enum", required: false, defaultValue: "fbx", enumValues: [...HYPER3D_RIG.formats],
      description: "The format of the rigged model.",
    },
  ],
  inputs: {
    model_url: { kind: "model3d", role: "source", formats: ["obj", "glb", "stl", "fbx", "usd"] },
    image_url: { kind: "image", role: "reference" },
    skeleton_description: { kind: "text" },
    animation_urls: { kind: "motion", formats: ["fbx"] },
  },
  outputs: [{ kind: "model3d", role: "rig", formats: { parameter: "geometry_file_format" } }, { kind: "motion", role: "clip", formats: ["glb"] }],
  capabilities: {
    supportedAspectRatios: [],
    supportsSeed: false,
    supportsReferenceImages: true,
    maxReferenceImages: 1,
    supportsNegativePrompt: false,
    defaultImageSize: "",
  },
  pricing: readAtFal("hyper3d/rigging", { per: "request", amount: HYPER3D_RIG.priceUsd }),
});

/** The kinds of body Hyper3D has stock clips for. */
export const HYPER3D_CLIP_CATEGORIES = Object.freeze(["human", "canine", "bird", "fish", "heavyhooved", "leanhooved", "lizard", "rodentia", "seaturtle"] as const);
export type Hyper3dClipCategory = (typeof HYPER3D_CLIP_CATEGORIES)[number];

/** A stock clip Hyper3D can add to a rig it makes: asked for by its id, at no price of its own. */
export interface StockClip {
  id: string;
  category: string;
  name: string;
  description: string;
  seconds: number;
  /** Whether it comes round to where it began, and so can be repeated. */
  loops: boolean;
}

/** The free endpoint that lists them. */
export const HYPER3D_CLIPS_ENDPOINT = "hyper3d/rigging/animations";

/** Read the catalogue's answer: entries that have no id are left out. */
export function readStockClips(answer: Record<string, unknown>): StockClip[] {
  const list = Array.isArray(answer["animations"]) ? (answer["animations"] as unknown[]) : [];
  const clips: StockClip[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = record["animation_id"];
    if (typeof id !== "string" || !id) continue;
    const loop = record["loop"] && typeof record["loop"] === "object" ? (record["loop"] as Record<string, unknown>)["kind"] : undefined;
    clips.push({
      id,
      category: typeof record["category"] === "string" ? (record["category"] as string) : "",
      name: typeof record["display_name"] === "string" && record["display_name"] ? (record["display_name"] as string) : id,
      description: typeof record["content_description"] === "string" ? (record["content_description"] as string) : "",
      seconds: typeof record["duration_seconds"] === "number" ? Math.round((record["duration_seconds"] as number) * 100) / 100 : 0,
      loops: typeof loop === "string" && loop !== "none",
    });
  }
  return clips;
}

export type MeshyRigTemplate =
  | "meshyrig" | "mixamo" | "ue5_mannequin" | "unity_humanoid" | "maya_human_ik"
  | "blender_rigify_basic_human" | "max_biped" | "cc5_hd_neutral_base" | "daz_genesis9";

/** What the Meshy rigging profile knows in numbers and names. */
export const MESHY_RIG: Readonly<{
  priceUsd: number;
  animationUsd: number;
  templates: readonly MeshyRigTemplate[];
  defaultHeightMeters: number;
  actionIds: Readonly<{ min: number; max: number }>;
}> = Object.freeze({
  priceUsd: 0.2,
  animationUsd: 0.12,
  templates: Object.freeze([
    "meshyrig", "mixamo", "ue5_mannequin", "unity_humanoid", "maya_human_ik",
    "blender_rigify_basic_human", "max_biped", "cc5_hd_neutral_base", "daz_genesis9",
  ] as const),
  defaultHeightMeters: 1.7,
  actionIds: Object.freeze({ min: 0, max: 696 }),
});

/**
 * Meshy Rigging — a humanoid's skeleton on one of the industry's standard
 * templates, with a walk and a run added. Humanoids with clear limbs only,
 * and GLB only.
 */
export const meshyRigging: EndpointProfile = registered({
  profileId: "meshy/rigging@v1",
  endpointId: "meshy/rigging",
  operation: "model-to-rig",
  contractVersion: "v1",
  parameterSchema: [
    { name: "model_url", type: "string", required: true, description: "The model, as GLB: a humanoid with clearly defined limbs." },
    { name: "height_meters", type: "number", required: false, defaultValue: MESHY_RIG.defaultHeightMeters, min: 0.01, max: 100, description: "About how tall the character is, in metres." },
    {
      name: "skeleton_template", type: "enum", required: false, enumValues: [...MESHY_RIG.templates],
      description: "The standard the skeleton follows. Omitted: Meshy's own (meshyrig).",
    },
    { name: "include_fingers", type: "boolean", required: false, defaultValue: false, description: "Rig the fingers." },
    { name: "enable_animation", type: "boolean", required: false, defaultValue: false, description: "Apply one preset clip, at a further price." },
    {
      name: "animation_action_id", type: "integer", required: false, min: MESHY_RIG.actionIds.min, max: MESHY_RIG.actionIds.max,
      description: "The preset to apply, from Meshy's animation library. Only with enable_animation.",
    },
    { name: "enable_safety_checker", type: "boolean", required: false, defaultValue: true, description: "Input safety check." },
  ],
  inputs: { model_url: { kind: "model3d", role: "source", formats: ["glb"] } },
  outputs: [{ kind: "model3d", role: "rig", formats: ["glb", "fbx"] }, { kind: "motion", role: "clip", formats: ["glb"] }],
  capabilities: {
    supportedAspectRatios: [],
    supportsSeed: false,
    supportsReferenceImages: false,
    maxReferenceImages: 0,
    supportsNegativePrompt: false,
    defaultImageSize: "",
  },
  pricing: readAtFal("meshy/rigging", {
    per: "request",
    amount: MESHY_RIG.priceUsd,
    extras: [{ when: { enable_animation: true }, add: MESHY_RIG.animationUsd }],
  }),
});

/** What one Meshy rig costs (USD): the rig, and one preset clip when asked. */
export function meshyRigPriceUsd(options: { animation?: boolean } = {}): number {
  return requirePrice(meshyRigging, { enable_animation: options.animation ?? false });
}

/** What the Hunyuan Motion profile knows in numbers. */
export const HUNYUAN_MOTION: Readonly<{
  priceUsd: number;
  seconds: Readonly<{ min: number; max: number; default: number }>;
  guidance: Readonly<{ min: number; max: number; default: number }>;
}> = Object.freeze({
  priceUsd: 0.08,
  seconds: Object.freeze({ min: 0.5, max: 12, default: 5 }),
  guidance: Object.freeze({ min: 1, max: 10, default: 5 }),
});

/**
 * Hunyuan Motion on fal: a human motion from a sentence, as an FBX.
 *
 * What comes back is a skeleton that moves, on a body of its own — the SMPL
 * family's, whose bones are named for the joint they start at (`L_Shoulder`
 * is the upper arm, `L_Knee` the shin) and rest in a T-pose with the pelvis
 * at the origin. It is of no use until it is carried to the rig that will
 * play it. A person's body only: no animal, no object.
 */
export const hunyuanMotion: EndpointProfile = registered({
  profileId: "fal-ai/hunyuan-motion@v1",
  endpointId: "fal-ai/hunyuan-motion",
  operation: "text-to-motion",
  contractVersion: "v1",
  parameterSchema: [
    { name: "prompt", type: "string", required: true, description: "The motion in a sentence: who does what, in which order." },
    { name: "seed", type: "integer", required: false, min: 0, description: "The same seed and sentence give the same motion." },
    {
      name: "duration", type: "number", required: false, defaultValue: HUNYUAN_MOTION.seconds.default,
      min: HUNYUAN_MOTION.seconds.min, max: HUNYUAN_MOTION.seconds.max, description: "Seconds of motion.",
    },
    {
      name: "guidance_scale", type: "number", required: false, defaultValue: HUNYUAN_MOTION.guidance.default,
      min: HUNYUAN_MOTION.guidance.min, max: HUNYUAN_MOTION.guidance.max, description: "How closely the sentence is followed.",
    },
    { name: "output_format", type: "enum", required: false, defaultValue: "fbx", enumValues: ["fbx", "dict"], description: "fbx: an animation file. dict: raw numbers." },
  ],
  inputs: { prompt: { kind: "text" } },
  outputs: [{ kind: "motion", seconds: { parameter: "duration" }, formats: ["fbx"] }],
  capabilities: {
    supportedAspectRatios: [],
    supportsSeed: true,
    supportsReferenceImages: false,
    maxReferenceImages: 0,
    supportsNegativePrompt: false,
    defaultImageSize: "",
  },
  pricing: readAtFal("fal-ai/hunyuan-motion", { per: "request", amount: HUNYUAN_MOTION.priceUsd }),
});

/**
 * Example deprecated profile for testing deprecation diagnostics.
 * This profile is known-deprecated and should trigger clear diagnostics.
 */
export const deprecationExample: EndpointProfile = registered({
  profileId: "fal-ai/legacy/model@v1",
  endpointId: "fal-ai/legacy/model",
  operation: "text-to-image",
  contractVersion: "v1",
  parameterSchema: [
    {
      name: "prompt",
      type: "string",
      required: true,
      description: "Text prompt.",
    },
    {
      name: "image_size",
      type: "enum",
      required: false,
      defaultValue: "square",
      enumValues: ["square", "landscape", "portrait"],
      description: "Output size.",
    },
  ],
  inputs: { prompt: { kind: "text" } },
  outputs: [{ kind: "image", aspects: { parameter: "image_size" } }],
  capabilities: {
    supportedAspectRatios: ["square", "landscape", "portrait"],
    supportsSeed: false,
    supportsReferenceImages: false,
    maxReferenceImages: 0,
    supportsNegativePrompt: false,
    defaultImageSize: "square",
  },
  pricing: {
    rule: { per: "request", amount: 0.01 },
    currency: "USD",
    source: { readOn: null, from: "made up for the example" },
    unverified: "This is an example's price, not fal's",
  },
  deprecation: {
    message:
      "This model is no longer maintained and produces sub-par results.",
    migrationTarget: "fal-ai/flux/dev@v1",
    sunsetDate: "2025-01-15T00:00:00Z",
  },
});

Object.freeze(PROFILES);
