// ---------------------------------------------------------------------------
// The agent's part of GET /health
// ---------------------------------------------------------------------------
// The gateway runs one agent (AVG_AGENT_BACKEND: Pi, Claude or Codex), and its
// manager says its own health: whether it was found, whether it has what a
// conversation needs, and why not. Here is added what only the routes know:
// that a person stopped it, or that POST /api/pi/start could not start it.
// ---------------------------------------------------------------------------

import type { AgentSessionManager } from "./agent-sessions.js";
import type { ComponentHealth } from "../health/index.js";

export class PiRpcHealth {
  private agent: AgentSessionManager | null = null;
  private error: string | null = null;

  /** The gateway's agent, asked for its health from the gateway's start. */
  watch(agent: AgentSessionManager): void {
    this.agent = agent;
  }

  /** A session was started: what was wrong before no longer is. */
  started(): void {
    this.error = null;
  }

  /** How the agent is, with when it last said so. */
  check(): ComponentHealth {
    return { ...this.said(), askedAt: this.agent?.askedAt ?? null, lastChecked: new Date().toISOString() };
  }

  private said(): Pick<ComponentHealth, "status" | "detail"> {
    if (!this.agent) return { status: "unknown", detail: "This gateway runs no agent." };

    // A message starts a session as POST /api/pi/start does: one that is live is not stopped, nor failed.
    if (this.agent.activeSessions > 0) this.error = null;
    if (this.error) return { status: "down", detail: this.error };

    const own = this.agent.health?.();
    if (own) return own;
    return { status: "unknown", detail: `${this.agent.label} does not say whether it can take a message.` };
  }

  /** Mark as errored. */
  setError(message: string): void {
    this.error = message;
  }
}
