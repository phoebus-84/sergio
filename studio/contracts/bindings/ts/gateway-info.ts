/**
 * TypeScript bindings generated from gateway-info.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/gateway-info.schema.json
 * Auto-generated — do not edit directly.
 */

import type { GatewayError } from "./gateway-error.js";

export interface EngineVersion {
  /** The release, as the repository's package.json says it. */
  version: string;
  /** The commit it was built from, when the engine package's manifest or git can say; null otherwise. */
  commit: string | null;
}

export interface AgentRun {
  backend: AgentBackend;
  /** Its name as people read it. */
  label: string;
  choice?: RunChoice;
  defaultModel?: DefaultModel;
  takesHold?: ChoiceTakesHold;
}

export type AgentBackend = "pi" | "claude" | "codex";

export type ModelId = string;

export type EffortLevel = string;

export interface RunChoice {
  model: ModelId | null;
  effort: EffortLevel | null;
}

export type DefaultModel = ModelId | null;

export type ChoiceTakesHold = "next-turn" | "next-session";

export interface AgentModel {
  /** What a choice names it by. */
  id: ModelId;
  /** Its name as people read it. */
  label: string;
  /** What the backend says of it. */
  description?: string;
  /** The model an alias stands for, when the backend says it (Claude's `opus` for `claude-opus-5-5`). A choice may name either. */
  resolvesTo?: ModelId;
  /** The backend's default, run when no model is chosen and the gateway names none. */
  isDefault: boolean;
  /** Whether a level of effort can be chosen with it. */
  takesEffort: boolean;
  /** The levels it takes, lowest first as the backend lists them; empty when it takes none. */
  efforts: EffortLevel[];
  /** The level it runs when none is chosen, when the backend says. */
  defaultEffort?: EffortLevel | null;
}

export interface AgentModels {
  backend: AgentBackend;
  known: boolean;
  models: AgentModel[];
  /** Why the list is not known, for a person to read. Present when, and only when, `known` is false. */
  reason?: string;
  /** When the backend was asked. */
  askedAt: string;
}

export type AgentChoiceBody = RunChoice;

export interface AgentChoiceAnswer {
  backend: AgentBackend;
  choice: RunChoice;
  defaultModel: DefaultModel;
  takesHold: ChoiceTakesHold;
  /** Whether the choice was held to the backend's list. False when the list could not be asked: then the backend itself says, at the session's start, a model it cannot run. */
  checked: boolean;
  /** Why it was not checked. Present when, and only when, `checked` is false. */
  unchecked?: string;
}

export type AgentChoiceErrorCode = "OPERATOR_REQUIRED" | "BAD_REQUEST" | "MODEL_NOT_OFFERED" | "EFFORT_NOT_OFFERED" | "AGENT_NOT_CHOOSABLE";

export type AgentChoiceError = GatewayError & {
  error?: AgentChoiceErrorCode;
  /** What was refused and why, for a person to read: for a model or a level, those the backend offers. */
  message?: string;
  /** A body's problems, each with its path. */
  details?: Record<string, unknown>;
  retryable?: unknown;
};

export interface GatewayInfo {
  service: "sergio-gateway";
  /** The version of the gateway's API, the one at the top of its API.md. Not the release of Sergio: that is `engine`. */
  version: string;
  engine: EngineVersion;
  /** The version of @studio/contracts the gateway runs with: a client compares it with the version it was built against, by the package's compatibility policy (ADR-0062). */
  contracts: string;
  docs: "/docs";
  health: "/health";
  openapi: "/openapi.json";
  ws: "/ws";
  /** The libraries the gateway serves, as real paths on the machine it runs on. */
  libraryRoots: string[];
  /** The agent the gateway runs; null when it runs none. */
  agent: AgentRun | null;
}

export type ReadinessState = "ready" | "degraded" | "down" | "unknown";

export interface ComponentHealth {
  status: ReadinessState;
  /** Why, for a person to read. Absent when there is nothing to say (the gateway itself, which answers). */
  detail?: string;
  /** When the part itself last said what is told of it; null before it did. For the agent: Pi its models, Codex its login (or when either was last looked for and not found), Claude in a turn; GET /api/agent/models asks the first two again once that is old. The runtime and the adapter are asked as the gateway starts, and again behind a read of GET /health that carries a credential, a minute after the last time or later. */
  askedAt: string | null;
  /** When this answer was made. */
  lastChecked: string;
}

export interface HealthAgent {
  backend: AgentBackend;
  label: string;
}

export interface HealthReport {
  /** `unhealthy` when a part is `down`; `healthy` otherwise, `unknown` and `degraded` parts included. */
  overall: "healthy" | "unhealthy";
  timestamp: string;
  gateway: ComponentHealth;
  /** The pipeline runtime: `ready` when it answers, its detail naming its release and what its doctor finds in the library. */
  runtime: ComponentHealth;
  /** Which agent the `pi` part speaks of; null when the gateway runs none. */
  agent: HealthAgent | null;
  /** How the agent the gateway runs is, whichever it is (`agent` says): `ready` when it can converse as far as is known without a turn; `degraded` when it was found and has nothing to converse with (no model, a refused login); `down` when none can be used, the last session did not start, or a person stopped it; `unknown` while that is being asked, or when only a turn would say. `detail` says why and what to do. */
  pi: ComponentHealth;
  /** The providers the stages call: fal, the speech worker, ffmpeg. Of fal it says whether its key is set, never whether fal accepts it: /health sends no key anywhere (#238); POST /api/keys/fal/check asks. */
  adapter: ComponentHealth;
}

export interface ProviderKey {
  /** The environment variable. */
  name: string;
  /** Whose key it is. */
  provider: string;
  /** What the engine does with it, for a person to read. */
  purpose: string;
  /** Whether the agent the gateway starts has the key, not empty: in the gateway's environment, which the agent inherits, or, for a key the agent also reads from a file (ENV_FILE_KEY_NAMES), in the .env SERGIO_ENV_FILE names (the checkout's, else the library's), read as the agent reads it. */
  set: boolean;
  /** Where the agent finds the key: its environment, which it reads first, or the .env file; null when it is not set. */
  source: "environment" | "env-file" | null;
  /** Whether POST /api/keys/{provider}/check can ask the provider whether it accepts the key: true only for a provider with a request that checks a key without doing work. */
  checkable: boolean;
}

export interface ProviderKeys {
  keys: ProviderKey[];
}

export interface ProviderKeyCheck {
  provider: string;
  /** The name of the key that was checked; null when none of the provider's keys is set, or when nothing was checked. */
  key: string | null;
  /** `accepted`: the provider took the key. `refused`: it does not know it. `account`: it knows it but refuses to work for it (a locked account, no balance). `unset`: no key to check. `unreachable`: the provider did not answer, or answered something else; not kept. `uncheckable`: the provider offers no request that checks a key without doing work, so nothing can be said and nothing was sent. */
  result: "accepted" | "refused" | "account" | "unset" | "unreachable" | "uncheckable";
  /** Why, for a person to read: the provider's own words when it gave some. Never the key. */
  detail: string;
  /** When the provider was asked; null when it was not. */
  checkedAt: string | null;
  /** Until when this result is answered without asking again; null when it is not kept. */
  keptUntil: string | null;
}
