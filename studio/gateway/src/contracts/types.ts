/** Types shared between gateway routes and browser contracts. */

export type HealthStatus = "ready" | "degraded" | "down" | "unknown";

export interface ComponentHealth {
  status: HealthStatus;
  detail: string;
  lastChecked: string;
}

export type OverallHealth = "healthy" | "unhealthy";

export interface HealthReport {
  overall: OverallHealth;
  timestamp: string;
  gateway: ComponentHealth;
  runtime: ComponentHealth;
  pi: ComponentHealth;
  adapter: ComponentHealth;
}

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
} from "@studio/contracts/bindings/ts/library-answers.ts";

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
