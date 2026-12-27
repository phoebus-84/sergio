// ─── Core types for fal-media-adapter ────────────────────────────────
// Versioned contracts, configuration, and injectable dependency shapes.

/**
 * fal.ai API endpoint binding chosen by Pi and recorded in the pipeline
 * snapshot.  The adapter only executes what is explicitly approved.
 */
export interface EndpointBinding {
  /** Stable endpoint identity (e.g. "fal-ai/flux/dev") */
  readonly endpointId: string;
  /** Request shape version identifier */
  readonly contractVersion: string;
  /** Resolved API base URL */
  readonly baseUrl: string;
}

/**
 * Input shape for a tracked generation / edit request.
 * Concrete profiles refine this via versioned contracts.
 */
export interface GenerationInput {
  /** Caller-chosen idempotency key – must survive restarts. */
  readonly idempotencyKey: string;
  /** Endpoint binding from the resolved pipeline snapshot. */
  readonly binding: EndpointBinding;
  /** Endpoint-specific payload (validated by the versioned contract). */
  readonly parameters: Record<string, unknown>;
  /** Maximum wall-clock wait before the caller gives up (ms). */
  readonly timeoutMs: number;
}

/** Lifecycle status of a remote fal job. */
export type JobStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled";

/** Normalized result envelope returned by every successful invocation. */
export interface GenerationResult {
  readonly idempotencyKey: string;
  readonly status: "completed";
  readonly outputs: readonly OutputAsset[];
  readonly providerRequestId: string;
  /** The profile identity used for this generation. */
  readonly profileId: string;
  /** Immutable schema fingerprint of the profile at generation time. */
  readonly schemaFingerprint: string;
  readonly cost: CostBreakdown | null;
  readonly startedAt: Date;
  readonly completedAt: Date;
  /**
   * What the provider said beside the files, when a later call needs it: the
   * task a 3D model was made by, to rig it without sending it again.
   */
  readonly details?: Readonly<Record<string, string>>;
}

/** One downloadable output asset produced by a generation. */
export interface OutputAsset {
  readonly url: string;
  readonly contentType: string;
  readonly contentLength: number | null;
  readonly sha256: string | null;
  /** What this file is among an endpoint's outputs, when it returns files of different kinds: "model", "preview". */
  readonly role?: string;
  /** The file's name as the provider gave it: its extension says what a content type does not. */
  readonly fileName?: string;
}

/** Machine-readable cost breakdown (fal.ai pricing). */
export interface CostBreakdown {
  readonly amount: number;
  readonly currency: string;
  readonly breakdown: Record<string, number>;
}

// ─── Injectable dependency interfaces ─────────────────────────────────

/** Abstract HTTP transport so tests never hit the network. */
export interface Transport {
  request(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse>;
}

export interface HttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  /** JSON as text, or the bytes of a file being uploaded. */
  readonly body?: string | Uint8Array;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Abstract clock for deterministic time in tests. */
export interface Clock {
  now(): Date;
  /** Milliseconds since epoch (same source as now()). */
  nowMs(): number;
}

/** Abstract sleeper so tests don't actually wait. */
export interface Sleeper {
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Abstract downloader that writes a remote URL to a local path. */
export interface Downloader {
  download(
    url: string,
    destPath: string,
    expectedSha256?: string,
    signal?: AbortSignal,
  ): Promise<DownloadResult>;
}

export interface DownloadResult {
  readonly destPath: string;
  readonly contentLength: number;
  readonly sha256: string;
}

// ─── Configuration ────────────────────────────────────────────────────

/** Resolved configuration after environment and defaults are applied. */
export interface FalAdapterConfig {
  readonly falKey: string;
  readonly baseUrl: string;
  readonly defaultTimeoutMs: number;
  readonly maxRetries: number;
}

// ─── Endpoint profiles ────────────────────────────────────────────────

/** Supported image-generation operations. */
export type ProfileOperation =
  | "text-to-image"
  | "image-edit"
  // Video-producing operations. These are separate from image ones because
  // they return a single file rather than an array and are billed per second.
  | "text-to-video"
  | "image-to-video"
  | "reference-to-video"
  // A 3D model from a picture: one mesh file, a preview render beside it, and
  // a price per model that depends on what is asked of it.
  | "image-to-3d"
  // A skeleton and skin weights for a model that has none: the model goes in
  // as a file, and comes back rigged, sometimes with clips that move it.
  | "model-to-rig"
  // A motion from words: no body, only a skeleton that moves, to be carried
  // to whatever rig will play it.
  | "text-to-motion"
  // A sound, music or a voice: one audio file.
  | "text-to-audio";

/** A single parameter definition in an endpoint profile. */
export interface ParameterField {
  readonly name: string;
  readonly type:
    | "string"
    | "number"
    | "boolean"
    | "enum"
    | "integer"
    /** A list of values, e.g. the reference URL arrays H3 takes. */
    | "array";
  readonly required: boolean;
  readonly defaultValue?: unknown;
  readonly enumValues?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly description: string;
}

/** A medium, or a text, that goes in or comes out. */
export type MediaKind = "text" | "image" | "video" | "audio" | "model3d" | "motion";

/** From `min` to `max`, both included. */
export interface Bounds {
  readonly min?: number;
  readonly max?: number;
}

/**
 * What a parameter carries when it is a text or a medium rather than a
 * setting, with the limits fal states for it that a parameter's own `min` and
 * `max` cannot say. Whether it is required, and how many a list may hold, is
 * read from the parameter.
 */
export interface InputDeclaration {
  readonly kind: MediaKind;
  readonly role?: "first-frame" | "last-frame" | "reference" | "source" | "mask" | "speech";
  readonly seconds?: Bounds;
  /** Width over height. */
  readonly aspectRatio?: Bounds;
  /** The files it takes, by extension. */
  readonly formats?: readonly string[];
}

/** What an endpoint makes. A limit a parameter holds is named by that parameter, never written twice. */
export interface OutputDeclaration {
  readonly kind: MediaKind;
  /** What this file is among several, as the contract's assets name it. */
  readonly role?: string;
  /** The parameter that says how many. */
  readonly count?: { readonly parameter: string };
  readonly seconds?: Bounds | { readonly parameter: string };
  /** The parameter that names the size. */
  readonly sizes?: { readonly parameter: string };
  /** The parameter that names the shape. */
  readonly aspects?: { readonly parameter: string };
  readonly formats?: readonly string[] | { readonly parameter: string };
}

/** Capability constraints declared by an endpoint profile. */
export interface EndpointCapabilities {
  readonly supportedAspectRatios: readonly string[];
  readonly supportsSeed: boolean;
  readonly supportsReferenceImages: boolean;
  readonly maxReferenceImages: number;
  readonly supportsNegativePrompt: boolean;
  readonly defaultImageSize: string;
}

/** A value of a request's parameter that a price can turn on. */
export type PriceParameterValue = string | number | boolean;

/** One amount, or one for each value of a parameter ("resolution": 480p, 720p…). */
export type RuleAmount =
  | number
  | { readonly parameter: string; readonly amounts: Readonly<Record<string, number>> };

/**
 * How fal charges for an endpoint, as data (ADR-0089). `priceOf` (pricing.ts)
 * is the only reader: a price is a rule here plus the request's parameters,
 * never arithmetic in a tool. A parameter the request does not name has its
 * default from the profile's parameter schema.
 */
export type PriceRule =
  /** An amount for the request, and what is added when every parameter of `when` has that value. */
  | {
      readonly per: "request";
      readonly amount: RuleAmount;
      readonly extras?: readonly { readonly when: Readonly<Record<string, PriceParameterValue>>; readonly add: number }[];
      /** The parameter that says how many outputs are made, each at this price. */
      readonly times?: string;
    }
  /** An amount for each second of output. */
  | {
      readonly per: "second";
      readonly amount: RuleAmount;
      /** The parameter that says how many, or, when none does, what the caller measures: `least` is the shortest there can be. */
      readonly seconds: { readonly parameter: string } | { readonly measured: string; readonly least: number };
      /** An output longer than `overSeconds` costs `multiplier` times as much, all of it. */
      readonly longer?: { readonly overSeconds: number; readonly multiplier: number };
      /** What is added, whatever the length, for each item of a list parameter past the first `free` ones. */
      readonly beyond?: { readonly parameter: string; readonly free: number; readonly add: number };
    }
  /** An amount for each megapixel (a million pixels) of output, rounded up to a whole one. */
  | {
      readonly per: "megapixel";
      readonly amount: number;
      /** The parameter that names the size, and the width and height behind each name. */
      readonly size: { readonly parameter: string; readonly pixels: Readonly<Record<string, readonly [number, number]>> };
      readonly times?: string;
    }
  /** Not known before the call. `reserve`: what is held for it all the same; without it the price is not known. */
  | { readonly per: "token"; readonly reserve?: number };

/** A price as a profile declares it: the rule, when it was read and where. */
export interface PriceDeclaration {
  readonly rule: PriceRule;
  readonly currency: string;
  /** `readOn`: the day (YYYY-MM-DD) the price was read there; null marks one nobody has read, and `unverified` then says so. */
  readonly source: { readonly readOn: string | null; readonly from: string };
  /** What of the rule nobody has verified, as a sentence: whoever is told the price is told this. */
  readonly unverified?: string;
}

/** Pricing metadata for spend estimation. */
export interface PricingMetadata extends PriceDeclaration {
  readonly unit: "inference";
  /**
   * What the endpoint's default request costs, worked out from the rule; null
   * when it is not known. For showing a profile: what a given request costs is
   * `priceOf`'s to say.
   */
  readonly estimatedUnitCost: number | null;
}

/** fal answered that the endpoint does not exist. Nothing is refused for it: whoever is shown the profile is told. */
export interface NotFoundInfo {
  /** The day (YYYY-MM-DD) it was looked for. */
  readonly on: string;
  readonly message: string;
}

/** Deprecation information for a profile that should no longer be used. */
export interface DeprecationInfo {
  readonly message: string;
  readonly migrationTarget?: string;
  readonly sunsetDate?: string;
}

/**
 * A versioned, immutable endpoint profile representing a tested fal.ai
 * endpoint. Profiles are pure data – they do not encode pipeline behavior.
 * Unknown input parameters must fail validation before any spend occurs.
 */
export interface EndpointProfile {
  /** Stable identity, e.g. "fal-ai/flux/dev@v1". */
  readonly profileId: string;
  /** The fal.ai endpoint, e.g. "fal-ai/flux/dev". */
  readonly endpointId: string;
  /** The operation category. */
  readonly operation: ProfileOperation;
  /** Contract version used for request/response handling. */
  readonly contractVersion: string;
  /** Immutable hash of the parameter schema at definition time. */
  readonly schemaFingerprint: string;
  /** All accepted parameters for this endpoint. */
  readonly parameterSchema: readonly ParameterField[];
  /** The parameters that carry a text or a medium, by name. */
  readonly inputs: Readonly<Record<string, InputDeclaration>>;
  /** What a call makes. */
  readonly outputs: readonly OutputDeclaration[];
  /** Capability constraints. */
  readonly capabilities: EndpointCapabilities;
  /** Pricing metadata for spend estimation. */
  readonly pricing: PricingMetadata;
  /** Non-null if the profile is deprecated. */
  readonly deprecation: DeprecationInfo | null;
  /** Only on a profile whose endpoint fal said is not there. */
  readonly notFound?: NotFoundInfo;
}
