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
  madeNothing,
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
export { V1BaseContract, ProfileContract, ModelProfileContract, RigProfileContract, MotionProfileContract, SoundProfileContract } from "./contracts/v1.js";

// Profiles: all of the file, so that a new one is written there and in no list here
export * from "./profiles.js";

// The profiles in the shape every provider's models are read in
export { modelProfileOf, modelProfiles } from "./model-profiles.js";

// What a request costs
export { describePrice, priceOf, requirePrice } from "./pricing.js";
export type { MeasuredInput, PriceAnswer, PricedProfile } from "./pricing.js";

// A tool's work, read from a profile
export { falWork } from "./work.js";
export type { FalWork, WorkCall, WorkPrice, WorkResult } from "./work.js";

// Client
export { FalClientImpl, createFalClient } from "./client.js";
export type { FalClient, FalUpload } from "./client.js";
