// ─── Versioned endpoint contracts ─────────────────────────────────────
// Each endpoint profile defines input validation, parameter defaults, and
// response normalization for a specific fal.ai model/version binding.
//
// Contracts can be backed by an EndpointProfile for automatic parameter
// validation and profile identity recording, or extend V1BaseContract
// directly for custom validation logic.

import type {
  GenerationInput,
  GenerationResult,
  CostBreakdown,
  OutputAsset,
  EndpointProfile,
} from "../types.js";
import { FalContractError } from "../errors.js";
import { requireValidParameters } from "../profiles.js";

// ─── Contract interface ───────────────────────────────────────────────

/**
 * A versioned contract knows how to build the fal API request body and
 * how to normalise the API response into a `GenerationResult`.
 */
export interface EndpointContract {
  /** Contract identifier that must match the binding's contractVersion. */
  readonly version: string;

  /** The profile that backs this contract, if any. */
  readonly profile?: EndpointProfile;

  /** Validate & normalise caller-supplied parameters. */
  validateParameters(params: Record<string, unknown>): Record<string, unknown>;

  /** Build an API request body from the typed input. */
  buildRequestBody(input: GenerationInput): Record<string, unknown>;

  /**
   * Parse a raw fal API response into a `GenerationResult`.
   * Throws `FalContractError` on structural violations.
   */
  parseResponse(
    input: GenerationInput,
    raw: Record<string, unknown>,
  ): GenerationResult;
}

// ─── V1 base contract (fal queue REST API) ────────────────────────────

/**
 * V1 base for fal queue endpoints.  Extend this for custom parameter
 * validation or use {@link ProfileContract} for profile-backed validation.
 */
export abstract class V1BaseContract implements EndpointContract {
  abstract readonly version: string;
  abstract readonly endpointPath: string;
  readonly profile?: EndpointProfile;

  abstract validateParameters(
    params: Record<string, unknown>,
  ): Record<string, unknown>;

  buildRequestBody(input: GenerationInput): Record<string, unknown> {
    return {
      ...this.validateParameters(input.parameters),
    };
  }

  parseResponse(
    input: GenerationInput,
    raw: Record<string, unknown>,
  ): GenerationResult {
    const requestId = raw["request_id"];
    if (typeof requestId !== "string" || requestId.length === 0) {
      throw new FalContractError(
        "request_id",
        "non-empty string",
        String(requestId),
      );
    }

    const status = raw["status"];
    if (status !== "COMPLETED") {
      throw new FalContractError(
        "status",
        "COMPLETED",
        String(status),
      );
    }

    const rawResult = raw["result"];
    if (
      !rawResult ||
      typeof rawResult !== "object" ||
      Array.isArray(rawResult)
    ) {
      throw new FalContractError(
        "result",
        "object",
        typeof rawResult,
      );
    }
    const result = rawResult as Record<string, unknown>;

    const outputs = this.parseOutputs(result);

    const cost = this.parseCost(raw);

    return {
      idempotencyKey: input.idempotencyKey,
      status: "completed",
      outputs,
      providerRequestId: requestId,
      profileId: this.profile?.profileId ?? input.binding.endpointId,
      schemaFingerprint: this.profile?.schemaFingerprint ?? "",
      cost,
      startedAt: new Date(),
      completedAt: new Date(),
    };
  }

  /** Subclasses can override to parse model-specific output shapes. */
  protected parseOutputs(
    result: Record<string, unknown>,
  ): OutputAsset[] {
    const images = result["images"];
    if (!Array.isArray(images)) {
      return [];
    }

    return images.map((img: unknown) => {
      if (!img || typeof img !== "object") {
        throw new FalContractError(
          "images[]",
          "object",
          typeof img,
        );
      }
      const i = img as Record<string, unknown>;
      return {
        url: asString(i["url"], "url"),
        contentType: asString(i["content_type"] ?? "image/png", "content_type"),
        contentLength: optionalNumber(i["content_length"] ?? i["file_size"]),
        sha256: optionalString(i["sha256"] ?? i["hash"]),
      };
    });
  }

  protected parseCost(raw: Record<string, unknown>): CostBreakdown | null {
    const cost = raw["cost"];
    if (!cost || typeof cost !== "object" || Array.isArray(cost)) {
      return null;
    }
    const c = cost as Record<string, unknown>;
    if (typeof c["amount"] !== "number") return null;
    return {
      amount: c["amount"] as number,
      currency: asString(c["currency"] ?? "USD", "currency"),
      breakdown:
        typeof c["breakdown"] === "object" && !Array.isArray(c["breakdown"])
          ? (c["breakdown"] as Record<string, number>)
          : {},
    };
  }
}

// ─── Profile-backed contract ──────────────────────────────────────────

/**
 * A concrete contract backed by an {@link EndpointProfile}.
 *
 * Parameter validation is delegated to the profile's schema so unknown
 * parameters are rejected before any HTTP request (spend) is made.
 * Profile identity and schema fingerprint are recorded in every result.
 */
export class ProfileContract implements EndpointContract {
  readonly version: string;
  readonly profile: EndpointProfile;
  /** The fal API path segment (e.g. "fal-ai/flux/dev"). */
  readonly endpointPath: string;

  constructor(profile: EndpointProfile) {
    this.profile = profile;
    this.version = profile.contractVersion;
    this.endpointPath = profile.endpointId;
  }

  validateParameters(
    params: Record<string, unknown>,
  ): Record<string, unknown> {
    return requireValidParameters(this.profile, params);
  }

  buildRequestBody(input: GenerationInput): Record<string, unknown> {
    return {
      ...this.validateParameters(input.parameters),
    };
  }

  parseResponse(
    input: GenerationInput,
    raw: Record<string, unknown>,
  ): GenerationResult {
    // Reuse the V1 base logic using a throwaway helper.
    const helper = new ProfileContractParseHelper(
      input,
      raw,
      this.profile,
      this.parseOutputs.bind(this),
    );
    const parsed = helper.parse();
    const result = raw["result"] as Record<string, unknown>;
    const details = this.parseDetails(result);
    return details && Object.keys(details).length > 0 ? { ...parsed, details } : parsed;
  }

  /** What an endpoint says beside its files that a later call needs. None by default. */
  protected parseDetails(_result: Record<string, unknown>): Record<string, string> | undefined {
    return undefined;
  }

  /** Overridable output parsing – defaults to the V1 images array. */
  protected parseOutputs(
    result: Record<string, unknown>,
  ): OutputAsset[] {
    const images = result["images"];
    if (!Array.isArray(images)) {
      return [];
    }

    return images.map((img: unknown) => {
      if (!img || typeof img !== "object") {
        throw new FalContractError(
          "images[]",
          "object",
          typeof img,
        );
      }
      const i = img as Record<string, unknown>;
      return {
        url: asString(i["url"], "url"),
        contentType: asString(i["content_type"] ?? "image/png", "content_type"),
        contentLength: optionalNumber(i["content_length"] ?? i["file_size"]),
        sha256: optionalString(i["sha256"] ?? i["hash"]),
      };
    });
  }
}

// ─── Internal helper for response parsing ─────────────────────────────

class ProfileContractParseHelper {
  constructor(
    private readonly input: GenerationInput,
    private readonly raw: Record<string, unknown>,
    private readonly profile: EndpointProfile,
    private readonly parseOutputsFn: (
      result: Record<string, unknown>,
    ) => OutputAsset[],
  ) {}

  parse(): GenerationResult {
    const requestId = this.raw["request_id"];
    if (typeof requestId !== "string" || requestId.length === 0) {
      throw new FalContractError(
        "request_id",
        "non-empty string",
        String(requestId),
      );
    }

    const status = this.raw["status"];
    if (status !== "COMPLETED") {
      throw new FalContractError(
        "status",
        "COMPLETED",
        String(status),
      );
    }

    const rawResult = this.raw["result"];
    if (
      !rawResult ||
      typeof rawResult !== "object" ||
      Array.isArray(rawResult)
    ) {
      throw new FalContractError(
        "result",
        "object",
        typeof rawResult,
      );
    }

    const outputs = this.parseOutputsFn(
      rawResult as Record<string, unknown>,
    );

    const cost = this.parseCost();

    return {
      idempotencyKey: this.input.idempotencyKey,
      status: "completed",
      outputs,
      providerRequestId: requestId,
      profileId: this.profile.profileId,
      schemaFingerprint: this.profile.schemaFingerprint,
      cost,
      startedAt: new Date(),
      completedAt: new Date(),
    };
  }

  private parseCost(): CostBreakdown | null {
    const cost = this.raw["cost"];
    if (!cost || typeof cost !== "object" || Array.isArray(cost)) {
      return null;
    }
    const c = cost as Record<string, unknown>;
    if (typeof c["amount"] !== "number") return null;
    return {
      amount: c["amount"] as number,
      currency: asString(c["currency"] ?? "USD", "currency"),
      breakdown:
        typeof c["breakdown"] === "object" &&
        !Array.isArray(c["breakdown"])
          ? (c["breakdown"] as Record<string, number>)
          : {},
    };
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────

function asString(val: unknown, field: string): string {
  if (typeof val !== "string") {
    throw new FalContractError(field, "string", typeof val);
  }
  return val;
}

function optionalString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val !== "string") return null;
  return val;
}

function optionalNumber(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val !== "number") return null;
  return val;
}

// ── Video-producing endpoints ───────────────────────────────────────────────

/**
 * A profile-backed contract whose endpoint returns one video rather than an
 * array of images.
 *
 * MiniMax H3 answers `{ video: { url, content_type, file_name, file_size } }`.
 * The default parser looks for `images`, so without this every H3 generation
 * would report zero outputs and the render would find nothing to use.
 */
export class VideoProfileContract extends ProfileContract {
  protected override parseOutputs(
    result: Record<string, unknown>,
  ): OutputAsset[] {
    const video = result["video"];
    if (!video || typeof video !== "object" || Array.isArray(video)) {
      throw new FalContractError("video", "object", typeof video);
    }

    const file = video as Record<string, unknown>;
    return [
      {
        url: asString(file["url"], "video.url"),
        contentType: asString(file["content_type"] ?? "video/mp4", "video.content_type"),
        contentLength: optionalNumber(file["file_size"]),
        sha256: optionalString(file["sha256"]),
      },
    ];
  }
}

// ── Sound-producing endpoints ───────────────────────────────────────────────

/**
 * A profile-backed contract whose endpoint returns one sound, speech or music.
 * The file is read as `audio` or `audio_file`: no endpoint here is asked by it
 * yet, and which one a new one has is on its page. The file name is kept,
 * since the type fal gives is not always the file's.
 */
export class SoundProfileContract extends ProfileContract {
  protected override parseOutputs(result: Record<string, unknown>): OutputAsset[] {
    const audio = result["audio"] ?? result["audio_file"];
    if (!audio || typeof audio !== "object" || Array.isArray(audio)) throw new FalContractError("audio", "object", typeof audio);
    const file = audio as Record<string, unknown>;
    return [{
      url: asString(file["url"], "audio.url"),
      contentType: asString(file["content_type"] ?? "application/octet-stream", "audio.content_type"),
      contentLength: optionalNumber(file["file_size"]),
      sha256: optionalString(file["sha256"]),
      ...(typeof file["file_name"] === "string" && file["file_name"] ? { fileName: file["file_name"] } : {}),
    }];
  }
}

// ── 3D-model-producing endpoints ────────────────────────────────────────────

/**
 * A profile-backed contract whose endpoint returns a 3D model.
 *
 * Tripo answers `{ model_mesh: { url, file_name, … }, rendered_image?: { … },
 * task_id? }`. The model comes first among the outputs, with the role
 * "model"; its preview render follows as "preview". The content type fal
 * gives a mesh is not to be trusted (its own example says image/png), so the
 * file name is kept: its extension is what tells a GLB from an FBX.
 */
export class ModelProfileContract extends ProfileContract {
  protected override parseOutputs(result: Record<string, unknown>): OutputAsset[] {
    const mesh = result["model_mesh"];
    if (!mesh || typeof mesh !== "object" || Array.isArray(mesh)) {
      throw new FalContractError("model_mesh", "object", typeof mesh);
    }
    const file = (value: Record<string, unknown>, role: string, at: string, otherwise: string): OutputAsset => ({
      url: asString(value["url"], `${at}.url`),
      contentType: asString(value["content_type"] ?? otherwise, `${at}.content_type`),
      contentLength: optionalNumber(value["file_size"]),
      sha256: optionalString(value["sha256"]),
      role,
      ...(typeof value["file_name"] === "string" && value["file_name"] ? { fileName: value["file_name"] } : {}),
    });
    const outputs = [file(mesh as Record<string, unknown>, "model", "model_mesh", "model/gltf-binary")];
    const preview = result["rendered_image"];
    if (preview && typeof preview === "object" && !Array.isArray(preview) && typeof (preview as Record<string, unknown>)["url"] === "string") {
      outputs.push(file(preview as Record<string, unknown>, "preview", "rendered_image", "image/webp"));
    }
    return outputs;
  }

  protected override parseDetails(result: Record<string, unknown>): Record<string, string> | undefined {
    const taskId = result["task_id"];
    return typeof taskId === "string" && taskId ? { taskId } : undefined;
  }
}

/**
 * A rigging endpoint's answer: the model with a skeleton, and whatever clips
 * came with it. Two providers answer in two shapes and this reads both:
 *
 * - Hyper3D: `model_mesh` (the rig, with every clip asked for inside it),
 *   `rigged_character_glb` (the rig alone), `fbx_file`, and `animations`, one
 *   GLB per clip, named by the preset it plays;
 * - Meshy: `rigged_character_glb` and `rigged_character_fbx`, the walk and
 *   the run it always adds (`basic_animations`), and `animation_glb` when one
 *   preset was asked for.
 *
 * The outputs are roles a caller can rely on: `rig` first and exactly once
 * (the GLB without clips when there is one), then `rig-with-clips`,
 * `rig-fbx`, and `clip:<name>` for each clip. An answer with no rigged model
 * in it is refused: a clip is of no use without the skeleton it moves.
 */
export class RigProfileContract extends ProfileContract {
  protected override parseOutputs(result: Record<string, unknown>): OutputAsset[] {
    const fileAt = (value: unknown): Record<string, unknown> | null =>
      value && typeof value === "object" && !Array.isArray(value) && typeof (value as Record<string, unknown>)["url"] === "string"
        ? (value as Record<string, unknown>)
        : null;
    const asset = (value: Record<string, unknown>, role: string, otherwise: string): OutputAsset => ({
      url: value["url"] as string,
      contentType: typeof value["content_type"] === "string" && value["content_type"] ? (value["content_type"] as string) : otherwise,
      contentLength: optionalNumber(value["file_size"]),
      sha256: optionalString(value["sha256"]),
      role,
      ...(typeof value["file_name"] === "string" && value["file_name"] ? { fileName: value["file_name"] } : {}),
    });

    const alone = fileAt(result["rigged_character_glb"]);
    const whole = fileAt(result["model_mesh"]);
    const fbx = fileAt(result["rigged_character_fbx"]) ?? fileAt(result["fbx_file"]);
    if (!alone && !whole && !fbx) throw new FalContractError("rigged_character_glb", "object", typeof result["rigged_character_glb"]);

    const outputs: OutputAsset[] = [];
    if (alone) outputs.push(asset(alone, "rig", "model/gltf-binary"));
    // With no clips asked for, Hyper3D gives the one file under both names: it is the rig, once.
    if (whole && whole["url"] !== alone?.["url"]) outputs.push(asset(whole, alone ? "rig-with-clips" : "rig", "model/gltf-binary"));
    if (fbx) outputs.push(asset(fbx, alone || whole ? "rig-fbx" : "rig", "application/octet-stream"));

    const clip = (name: string, value: unknown): void => {
      const file = fileAt(value);
      if (file && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) outputs.push(asset(file, `clip:${name}`, "model/gltf-binary"));
    };
    const basic = result["basic_animations"];
    if (basic && typeof basic === "object" && !Array.isArray(basic)) {
      clip("walking", (basic as Record<string, unknown>)["walking_glb"]);
      clip("running", (basic as Record<string, unknown>)["running_glb"]);
    }
    clip("action", result["animation_glb"]);
    if (Array.isArray(result["animations"])) {
      for (const entry of result["animations"]) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        if (typeof record["action_id"] === "string") clip(record["action_id"], record["animation_glb"]);
      }
    }
    return outputs;
  }

  protected override parseDetails(result: Record<string, unknown>): Record<string, string> | undefined {
    const taskId = result["rig_task_id"];
    return typeof taskId === "string" && taskId ? { taskId } : undefined;
  }
}

/**
 * A motion endpoint's answer: one file that holds a skeleton and how it
 * moves, and the seed that made it. No body comes with it worth keeping: the
 * motion is carried to a rig by whoever asked.
 */
export class MotionProfileContract extends ProfileContract {
  protected override parseOutputs(result: Record<string, unknown>): OutputAsset[] {
    const file = result["fbx_file"];
    if (!file || typeof file !== "object" || Array.isArray(file) || typeof (file as Record<string, unknown>)["url"] !== "string") {
      throw new FalContractError("fbx_file", "object", file === null ? "null" : typeof file);
    }
    const value = file as Record<string, unknown>;
    return [{
      url: value["url"] as string,
      contentType: typeof value["content_type"] === "string" && value["content_type"] ? (value["content_type"] as string) : "application/octet-stream",
      contentLength: optionalNumber(value["file_size"]),
      sha256: optionalString(value["sha256"]),
      role: "motion",
      ...(typeof value["file_name"] === "string" && value["file_name"] ? { fileName: value["file_name"] } : {}),
    }];
  }

  protected override parseDetails(result: Record<string, unknown>): Record<string, string> | undefined {
    const seed = result["seed"];
    return typeof seed === "number" && Number.isFinite(seed) ? { seed: String(seed) } : undefined;
  }
}
