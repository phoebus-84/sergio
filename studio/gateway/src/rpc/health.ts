// ---------------------------------------------------------------------------
// Pi RPC health manager
// ---------------------------------------------------------------------------
// Reports health status for the Pi RPC component.
// Wires into AgentSessionManager when available.
// ---------------------------------------------------------------------------

import type { AgentSessionManager } from "./agent-sessions.js";
import type { ComponentHealth } from "../health/index.js";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * What health says of the agent before any session with it has started: the
 * gateway starts one when a unit's session is first asked for (a message, or
 * POST /api/pi/start).
 */
export const AGENT_NOT_STARTED = "No session with the agent has started yet: the gateway starts one when a unit's session is first asked for.";

export class PiRpcHealth {
  private manager: AgentSessionManager | null = null;
  private _connected = false;
  private _error: string | null = null;
  private _agentPackageFound: boolean;

  constructor() {
    // Detect if pi-video-agent package exists
    const pkgPath = resolve(__dirname, "..", "..", "..", "pi-video-agent", "package.json");
    this._agentPackageFound = existsSync(pkgPath);
  }

  /** Wire to a running AgentSessionManager. */
  setManager(manager: AgentSessionManager): void {
    this.manager = manager;
    this._connected = true;
    this._error = null;
  }

  /** Report health for the gateway /health endpoint. */
  check(): ComponentHealth {
    const now = new Date().toISOString();

    if (this._error) {
      return { status: "down", detail: this._error, lastChecked: now };
    }

    if (this._connected && this.manager) {
      const sessions = this.manager.activeSessions;
      return {
        status: "ready",
        detail: `${this.manager.backend === "pi" ? "Pi, over its RPC" : `${this.manager.label}, through the Agent SDK`}: ${sessions} live session${sessions !== 1 ? "s" : ""}`,
        lastChecked: now,
      };
    }

    if (this._agentPackageFound) {
      return {
        status: "degraded",
        detail: "Pi agent package found. Start with POST /api/pi/start.",
        lastChecked: now,
      };
    }

    return {
      status: "unknown",
      detail: AGENT_NOT_STARTED,
      lastChecked: now,
    };
  }

  /** Mark as errored. */
  setError(message: string): void {
    this._error = message;
    this._connected = false;
  }
}
