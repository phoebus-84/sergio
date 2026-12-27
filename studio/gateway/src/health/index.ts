/**
 * Health check model for the gateway.
 *
 * Four independent readiness signals:
 *  - gateway   – the HTTP/WS server is accepting connections
 *  - runtime   – the video pipeline runtime is reachable
 *  - pi        – the agent the gateway runs (`agent` says which) can converse
 *  - adapter   – extension bridge adapters are connected
 *
 * Each is reported as one of: "ready" | "degraded" | "down" | "unknown"
 */
// What GET /health answers is the contracts' (ADR-0063, #185): its types are
// the bindings generated from gateway-info.schema.json, so the gateway cannot
// build a report its schema does not describe. test/gateway-info.test.ts holds
// what the route sends to the same schema.
import type { ComponentHealth, HealthAgent, HealthReport, ReadinessState } from "@studio/contracts/bindings/ts/gateway-info.ts";
export type { ComponentHealth, HealthAgent, HealthReport, ReadinessState };

// ── Health check function signatures ─────────────────────────────────────────

export type HealthChecker = () => Promise<ComponentHealth> | ComponentHealth;

/**
 * Build a composite health report from individual checkers. `agent` is the
 * one the `pi` part speaks of; `shown` is what each part's detail is said
 * through (withoutMachinePlaces, for the route).
 */
export async function collectHealth(checkers: {
  gateway: HealthChecker;
  runtime: HealthChecker;
  pi: HealthChecker;
  adapter: HealthChecker;
}, { agent = null, shown = (detail) => detail }: { agent?: HealthAgent | null; shown?: (detail: string) => string } = {}): Promise<HealthReport> {
  async function safeCheck(checker: HealthChecker): Promise<ComponentHealth> {
    const health = await answered(checker);
    return health.detail === undefined ? health : { ...health, detail: shown(health.detail) };
  }
  async function answered(checker: HealthChecker): Promise<ComponentHealth> {
    try {
      return await checker();
    } catch (err) {
      return {
        status: "down" as const,
        detail: err instanceof Error ? err.message : String(err),
        askedAt: null,
        lastChecked: new Date().toISOString(),
      };
    }
  }

  const [gateway, runtime, pi, adapter] = await Promise.all([
    safeCheck(checkers.gateway),
    safeCheck(checkers.runtime),
    safeCheck(checkers.pi),
    safeCheck(checkers.adapter),
  ]);

  const allUp = [gateway, runtime, pi, adapter].every(
    (c) => c.status === "ready" || c.status === "degraded" || c.status === "unknown",
  );

  return {
    overall: allUp ? "healthy" : "unhealthy",
    timestamp: new Date().toISOString(),
    gateway,
    runtime,
    agent,
    pi,
    adapter,
  };
}

/** Gateway health: always ready when the server can respond. */
export function gatewayHealth(): ComponentHealth {
  return {
    status: "ready",
    askedAt: new Date().toISOString(),
    lastChecked: new Date().toISOString(),
  };
}

/** Create a default "unknown" component health for components not yet wired. */
export function unknownHealth(detail?: string): ComponentHealth {
  return {
    status: "unknown",
    detail: detail ?? "Component not yet configured",
    askedAt: null,
    lastChecked: new Date().toISOString(),
  };
}
