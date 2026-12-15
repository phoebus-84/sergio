/**
 * TypeScript bindings generated from gateway-info.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/gateway-info.schema.json
 * Auto-generated — do not edit directly.
 */

export interface EngineVersion {
  /** The release, as the repository's package.json says it. */
  version: string;
  /** The commit it was built from, when the engine package's manifest or git can say; null otherwise. */
  commit: string | null;
}

export interface AgentRun {
  backend: "pi" | "claude";
  /** Its name as people read it. */
  label: string;
}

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
  lastChecked: string;
}

export interface HealthReport {
  /** `unhealthy` when a part is `down`; `healthy` otherwise, `unknown` and `degraded` parts included. */
  overall: "healthy" | "unhealthy";
  timestamp: string;
  gateway: ComponentHealth;
  /** The pipeline runtime: `ready` when it answers, its detail naming its release and what its doctor finds in the library. */
  runtime: ComponentHealth;
  /** The agent the gateway runs. */
  pi: ComponentHealth;
  /** The providers the stages call: fal, the speech worker, ffmpeg. */
  adapter: ComponentHealth;
}
