// ---------------------------------------------------------------------------
// Agent sessions, whichever agent runs them
// ---------------------------------------------------------------------------
// The intent router, the UI bridge, health, the start route and a unit's
// session routes need one thing from the agent: a session per unit (an
// episode, or a film's unit) they can send requests to. Pi
// provides it (PiProcessManager, Pi RPC subprocesses); so does Claude
// (ClaudeSessionManager, the Claude Agent SDK), and so does Codex
// (CodexSessionManager, `codex app-server`). The gateway picks one with
// AVG_AGENT_BACKEND; Pi is the default.
// ---------------------------------------------------------------------------

import type { SessionHandle, SessionIdentity } from "./process-manager.js";
import type { ComponentHealth } from "../health/index.js";
import type { RunChoiceKeeper, SessionRuns } from "./run-choice.js";

export type { SessionHandle, SessionIdentity };

export type AgentBackend = "pi" | "claude" | "codex";

/** A unit's live session, as a reader may see it without touching it. */
export interface LiveSessionView {
  identity: SessionIdentity;
  /** A turn is in progress. */
  working: boolean;
  /** What it runs, as its backend said it, and whether it runs the studio's present choice (ADR-0078). */
  runs?: SessionRuns;
}

export interface AgentSessionManager {
  /** Which agent this manager runs. */
  readonly backend: AgentBackend;
  /** The agent's name as people read it ("Pi", "Claude", "Codex"). */
  readonly label: string;
  /**
   * Why a person cannot converse with this agent through the gateway, or
   * null when they can: whole sentences a person reads (what cannot be
   * done, and what to do instead), shown as they are by a unit's session
   * page and its two refusals. Known without starting anything: the routes
   * of a unit's session ask it before they would make a session.
   */
  readonly unavailable: string | null;
  start(): void;
  stop(): Promise<void>;
  /** Get or create the session for an episode (`channel/series/episode`). */
  session(episodeSlug: string): Promise<SessionHandle>;
  /** An existing live session, without creating one. */
  get(episodeSlug: string): SessionHandle | null;
  /** An existing live session and whether it is working, without creating it or counting the look as activity. */
  peek(episodeSlug: string): LiveSessionView | null;
  listSessions(): SessionIdentity[];
  shutdownSession(episodeSlug: string): Promise<void>;
  readonly activeSessions: number;
  /**
   * The agent's own word on its health, for GET /health: `down` when it
   * takes no message, `degraded` when it was found and has nothing to
   * converse with, `unknown` while that cannot be said, each with why and
   * what to do. It reads what is known and starts
   * no process: GET /health takes no token. What a program of
   * the agent's printed is not in it: that is said where a credential is asked. Optional: health says of an agent without it
   * that it does not say.
   */
  health?(): Pick<ComponentHealth, "status" | "detail">;
  /** When what `health` says was last learnt of the agent itself; null before it was. */
  readonly askedAt?: string | null;
  /**
   * Asks again an agent that could not take a message when last asked (its
   * login, its configuration), where the models' list does not ask it: for a
   * request that carries a credential, never for GET /health.
   */
  askAgain?(): Promise<void>;
  /**
   * The model and effort the studio chose for this agent, and what it can
   * run (ADR-0078). Optional: a manager without it is one whose model
   * cannot be chosen, and PUT /api/agent/choice refuses it.
   */
  readonly runChoice?: RunChoiceKeeper;
}

/** The backend named by AVG_AGENT_BACKEND, defaulting to Pi. */
export function agentBackendFrom(env: NodeJS.ProcessEnv = process.env): AgentBackend {
  const value = (env.AVG_AGENT_BACKEND ?? "pi").trim().toLowerCase();
  if (value === "pi" || value === "") return "pi";
  if (value === "claude") return "claude";
  if (value === "codex") return "codex";
  throw new Error(`AVG_AGENT_BACKEND must be "pi", "claude" or "codex", not "${env.AVG_AGENT_BACKEND}"`);
}
