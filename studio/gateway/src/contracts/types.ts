/** Types shared between gateway routes and browser contracts. */

// What the gateway is (GET /) and how its parts are (GET /health), generated
// from gateway-info.schema.json (#185).
export type {
  EngineVersion,
  AgentRun,
  GatewayInfo,
  ReadinessState as HealthStatus,
  ComponentHealth,
  HealthReport,
} from "@studio/contracts/bindings/ts/gateway-info.ts";

// The answers that list the library and read an episode are the contracts'
// (ADR-0063): their types are the bindings generated from
// library-answers.schema.json, not declared here, so the gateway cannot build
// an answer its schema does not describe. test/library-answers.test.ts holds
// what the routes actually send to the same schema.
export type {
  ProjectKind,
  ChannelSummary,
  SeriesSummary,
  EpisodeStatus,
  EpisodeSummary,
  StageState,
  PipelineStage,
  EpisodeScene,
  EpisodeRender,
  EpisodeDetail,
  FilmSummary,
  FilmTree,
  RenderInProgress,
  UnitManifest,
  ReviewOrigin,
  ReviewRecord,
  WaitingReview,
  ReviewsWaiting,
  ChannelCreated,
  SeriesCreated,
} from "@studio/contracts/bindings/ts/library-answers.ts";

// A film's units made through the gateway (#196), a unit's manifest (#193), its change (#194)
// and how the film routes refuse, generated from film-units.schema.json.
export type {
  LibraryFile,
  UnitDirectory,
  AppliedStyle,
  StyleNotApplied,
  FilmCreated,
  SceneCreated,
  ShotCreated,
  UnitControl,
  UnitControlChange,
  UnitManifestAnswer,
  UnitManifestChange,
  FilmRefusal,
} from "@studio/contracts/bindings/ts/film-units.ts";

// A unit's session with the agent (#188, ADR-0064): the entries the gateway
// records and its routes' answers, generated from agent-session.schema.json.
export type {
  EntryId,
  UnitKey,
  UnitLevel,
  AgentUnit,
  AgentReference,
  PersonEntry,
  TurnStartEntry,
  AgentTextEntry,
  ToolEntry,
  ToolEndEntry,
  TurnEndEntry,
  AgentEntry,
  SessionState,
  LiveSession,
  AgentSessionQuery,
  AgentSessionPage,
  AgentMessage,
  AgentMessageAnswer,
  AgentStopAnswer,
  AgentSessionErrorCode,
  AgentSessionError,
} from "@studio/contracts/bindings/ts/agent-session.ts";

export interface ConnectionState {
  gateway: boolean;
  pi: boolean;
  runtime: boolean;
  adapter: boolean;
  since: string;
}

// A tool the operator runs (ADR-0085): the tools, a run, a unit's runs and
// what starts one, generated from tool-runs.schema.json.
export type {
  RunnableTool,
  RunnableTools,
  ToolRun,
  ToolRunAnswer,
  ToolRunErrorCode,
  ToolRunRequest,
  ToolRunResult,
  ToolRuns,
} from "@studio/contracts/bindings/ts/tool-runs.ts";
// What a unit takes on disk, and freeing it (ADR-0094), generated from unit-space.schema.json.
export type { SpaceErrorCode, SpaceFreed, SpaceFreeRequest, UnitSpace } from "@studio/contracts/bindings/ts/unit-space.ts";
// The models the studio can reach (ADR-0091), generated from model-profile.schema.json.
export type { ModelList, ModelProfile, ModelQuery } from "@studio/contracts/bindings/ts/model-profile.ts";
// The archives a person can search, and how a result's preview is refused (ADR-0109), generated from archives.schema.json.
export type { ArchiveList, PreviewErrorCode, PreviewReason } from "@studio/contracts/bindings/ts/archives.ts";
// The characters a level sees, a cast and a film's places (ADR-0120), generated from character-answers.schema.json.
export type { CastRead, CastRoleChange, CastRoleChanged, CastRoleRemoval, CharacterChange, CharacterChanged, CharacterCopy, CharacterCreation, CharacterRefusal, CharacterList, PlaceList } from "@studio/contracts/bindings/ts/character-answers.ts";
// The places of a channel and of a series (ADR-0133), generated from place-answers.schema.json.
export type { LevelPlaces, PlaceChange, PlaceChanged, PlaceCreation } from "@studio/contracts/bindings/ts/place-answers.ts";
// What a level's research holds (ADR-0095), generated from research.schema.json.
export type { ResearchReferences, ResearchSources } from "@studio/contracts/bindings/ts/research.ts";
export type { Origin } from "@studio/contracts/bindings/ts/journal-event.ts";
