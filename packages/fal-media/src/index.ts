// ─── Public API surface ───────────────────────────────────────────────
// Everything a consumer is expected to import from this package.

// Types
export type {
  EndpointBinding,
  GenerationInput,
  GenerationResult,
  JobStatus,
  OutputAsset,
  CostBreakdown,
  Transport,
  HttpRequest,
  HttpResponse,
  Clock,
  Sleeper,
  Downloader,
  DownloadResult,
  FalAdapterConfig,
  // Profile types
  EndpointProfile,
  ParameterField,
  EndpointCapabilities,
  PricingMetadata,
  PriceDeclaration,
  PriceParameterValue,
  PriceRule,
  RuleAmount,
  DeprecationInfo,
  NotFoundInfo,
  ProfileOperation,
  MediaKind,
  Bounds,
  InputDeclaration,
  OutputDeclaration,
} from "./types.js";

// Errors
export {
  FalAdapterError,
  FalUnavailableError,
  FalHttpError,
  FalNetworkError,
  FalHostRefusedError,
  FalCancelledError,
  FalTimeoutError,
  FalContractError,
  FalValidationError,
  FalDeprecatedProfileError,
  FalDownloadError,
} from "./errors.js";

// Configuration
export { resolveConfig, requireConfig, redactKey } from "./config.js";

// Logger
export { createLogger, redactRecord, redactHeaders } from "./logger.js";
export type { Logger, LogEntry, LogLevel } from "./logger.js";

// Transport
export { FetchTransport, PublicTransport } from "./transport.js";

// Clock
export { SystemClock, ManualClock } from "./clock.js";

// Sleeper
export { SystemSleeper, NoopSleeper } from "./sleeper.js";

// Downloader
export { HttpDownloader, MAX_DOWNLOAD_BYTES } from "./downloader.js";

// Contracts
export type { EndpointContract } from "./contracts/v1.js";
export { createFalServer } from "./server.js";
export type { FalServerHandle } from "./server.js";
export { V1BaseContract, ProfileContract, ModelProfileContract, RigProfileContract, MotionProfileContract } from "./contracts/v1.js";

// Profiles
export {
  getProfile,
  listProfiles,
  computeSchemaFingerprint,
  validateParameters,
  requireValidParameters,
  deprecationDiagnostic,
  fluxDevV1,
  fluxFillV1,
  flux3MaxTextToVideo,
  flux3MaxImageToVideo,
  wan22TurboImageToVideo,
  WAN_22_TURBO_PRICES_USD,
  H3_PRICES_PER_SECOND_USD,
  H3_MAX_TURBO_PRICES_PER_SECOND_USD,
  H3_MAX_LIP_SYNC,
  h3MaxLipSyncPriceUsd,
  minimaxH3ImageToVideo,
  minimaxH3MaxTurboImageToVideo,
  minimaxH3MaxLipSync,
  TRIPO_H31,
  tripoH31PriceUsd,
  tripoH31ImageTo3d,
  HYPER3D_RIG,
  hyper3dRigging,
  MESHY_RIG,
  meshyRigPriceUsd,
  meshyRigging,
  HUNYUAN_MOTION,
  hunyuanMotion,
  HYPER3D_CLIP_CATEGORIES,
  HYPER3D_CLIPS_ENDPOINT,
  readStockClips,
} from "./profiles.js";
export type { Hyper3dClipCategory, StockClip } from "./profiles.js";

// The profiles in the shape every provider's models are read in
export { modelProfileOf, modelProfiles } from "./model-profiles.js";

// What a request costs
export { priceOf, requirePrice } from "./pricing.js";
export type { MeasuredInput, PriceAnswer, PricedProfile } from "./pricing.js";

// Client
export { FalClientImpl, createFalClient } from "./client.js";
export type { FalClient, FalUpload } from "./client.js";
export type { H3MaxLipSyncResolution, TripoTexture, Hyper3dRigTemplate, Hyper3dSkinning, MeshyRigTemplate } from "./profiles.js";
