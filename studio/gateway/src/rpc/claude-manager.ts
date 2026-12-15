// ---------------------------------------------------------------------------
// Claude agent sessions (Claude Agent SDK)
// ---------------------------------------------------------------------------
// The other backend behind AgentSessionManager (AVG_AGENT_BACKEND=claude).
// Each episode gets one long-lived Claude Agent SDK session whose input is a
// queue: the intents the studio sends become turns, review activity becomes a
// turn, and cancel interrupts the turn in progress. The production tools are
// the studio extension's, served by studio/agent/mcp/server.ts — the same code
// Pi loads — so the gateway stays a bridge: it produces nothing itself.
//
// What the session does goes to the event bus on the "pi" channel (the
// agent's channel, whichever agent it is), named like Pi's own events:
// agent_start, message_end, tool_execution_start, tool_execution_end,
// agent_end, and session-created / session-ready / session-closed. A turn
// that was stopped ends with agent_cancelled in place of its agent_end. Every
// event carries backend: "claude".
//
// The SDK is imported only when the first session starts, so a gateway on Pi
// never loads it.
// ---------------------------------------------------------------------------

import { createRequire } from "node:module";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { codeDenials } from "@studio/agent/cli/code-denials.mjs";
import { episodePath, unitLevel } from "@studio/contracts/src/layout.mjs";
import { createEvent, type EventBus, type EventSubscriber, type GatewayEvent } from "../events/bus.js";
import type { AgentSessionManager, LiveSessionView } from "./agent-sessions.js";
import { piSpawnEnv, type AgentGateway } from "./client.js";
import type { SessionHandle, SessionIdentity } from "./process-manager.js";

/** The part of a Claude Agent SDK query this manager drives. */
export interface AgentQuery extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
}

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => AgentQuery;

export interface ClaudeManagerOptions {
  /** The library the gateway serves; the agent's tools write there. */
  libraryRoot: string;
  bus: EventBus;
  /** Repository root: where CLAUDE.md, .claude/ and the MCP server live. Resolved when omitted. */
  repoRoot?: string;
  /** Claude model; the Claude Code default when omitted (AVG_CLAUDE_MODEL). */
  model?: string;
  /** Permission mode for the headless session (AVG_CLAUDE_PERMISSION_MODE, default "dontAsk"). */
  permissionMode?: Options["permissionMode"];
  /** Tools the agent may use without asking (AVG_CLAUDE_ALLOWED_TOOLS, comma-separated). */
  allowedTools?: string[];
  idleTimeoutMs?: number;
  maxProcesses?: number;
  evictionScanMs?: number;
  /** The SDK's query(); injected by tests. */
  queryFn?: QueryFn;
  env?: NodeJS.ProcessEnv;
  /** This gateway's address and token, handed to each session and its pva server. */
  gateway?: AgentGateway;
}

/**
 * What a headless session may do without a person to ask: the studio's tools,
 * reading and editing files, the shell and skills — what Pi has. Anything
 * else is denied ("dontAsk"), since nobody is there to approve it.
 */
export const DEFAULT_ALLOWED_TOOLS = ["mcp__pva", "Skill", "Read", "Write", "Edit", "Glob", "Grep", "Bash"];

/** Variables naming the Claude Code session a process runs in; never passed on. */
const INHERITED_SESSION_ENV = ["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION"];

/** The repository root, found through the agent package the MCP server ships in. */
/**
 * The .env the agent this gateway starts reads keys from (#238): the file
 * SERGIO_ENV_FILE names, else the checkout's .env when there is one (which
 * the gateway names for it below), else the .env of the library, the folder
 * the agent runs in. What GET /api/keys reads to say which keys it has.
 */
export function agentEnvFile(env: NodeJS.ProcessEnv, repoRoot: string, libraryRoot: string): string {
  if (env.SERGIO_ENV_FILE) return resolve(env.SERGIO_ENV_FILE);
  const checkout = join(repoRoot, ".env");
  return existsSync(checkout) ? checkout : join(libraryRoot, ".env");
}

export function resolveRepoRoot(): string {
  const manifest = createRequire(import.meta.url).resolve("@studio/agent/package.json");
  return resolve(dirname(manifest), "..", "..");
}

// ── Input queue ─────────────────────────────────────────────────────────────

/** An async iterable of user messages that stays open until closed. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | null = null;
  private closed = false;

  push(text: string): void {
    if (this.closed) throw new Error("the session is closed");
    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    };
    if (this.waiting) {
      const resolveNext = this.waiting;
      this.waiting = null;
      resolveNext({ value: message, done: false });
    } else {
      this.items.push(message);
    }
  }

  close(): void {
    this.closed = true;
    if (this.waiting) {
      const resolveNext = this.waiting;
      this.waiting = null;
      resolveNext({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item) return Promise.resolve({ value: item, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolveNext) => { this.waiting = resolveNext; });
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

// ── Turns the studio's requests become ──────────────────────────────────────

function parts(episodeSlug: string): { channel: string; series: string; episode: string } {
  const [channel = "", series = "", episode = ""] = episodeSlug.split("/");
  return { channel, series, episode };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export type UnitLevel = "episode" | "film" | "scene" | "shot";

/** A unit in the domain's words: `episode c/s/e`, `film f`, `scene f/s`, `shot f/s/h`. */
export function unitWords(key: string, level: UnitLevel): string {
  const { channel, series, episode } = parts(key);
  switch (level) {
    case "film": return `film ${channel}`;
    case "scene": return `scene ${channel}/${series}`;
    case "shot": return `shot ${channel}/${series}/${episode}`;
    default: return `episode ${key}`;
  }
}

/** What a turn's words need to know of the library. */
export interface TurnContext {
  /** The level of a unit, by its key. */
  level(key: string): UnitLevel;
  /** The unit's folder, relative to the library (where the agent works); null when not known. */
  folder: string | null;
}

/** Without a library to look in, every unit is an episode, as it was before films. */
const EPISODES_ONLY: TurnContext = { level: () => "episode", folder: null };

/** What a message refers to, one line each: a path inside the unit, or another unit. */
function referenceLines(references: unknown, context: TurnContext): string[] {
  if (!Array.isArray(references)) return [];
  const lines: string[] = [];
  for (const reference of references as Array<Record<string, unknown>>) {
    const path = str(reference?.path);
    const unit = str(reference?.unit);
    if (path) lines.push(`- ${path}${context.folder ? ` (${posix.join(context.folder, path)} in the library)` : ""}`);
    else if (unit) lines.push(`- ${unitWords(unit, context.level(unit))}`);
  }
  return lines;
}

/**
 * The turn a request asks for, or null for a request that is not a turn.
 * The method names are the ones the intent router sends Pi. The unit is named
 * in the domain's words; without a context, as an episode.
 *
 * Every turn begins with the gateway's own words, never with what a person
 * wrote, so a person's text cannot reach the agent as a slash command. Keep
 * it so: a `/clear` would reset the SDK's running cost, and turnCostOf takes
 * a reset only from a total that went down, so a /clear followed by more
 * spend than the old total would be read as one turn's cost (#214).
 */
export function turnFor(episodeSlug: string, method: string, params: Record<string, unknown>, context: TurnContext = EPISODES_ONLY): string | null {
  const { channel, series, episode } = parts(episodeSlug);
  const target = `channel "${channel}", series "${series}", episode "${episode}"`;
  const level = context.level(episodeSlug);
  const unit = unitWords(episodeSlug, level);
  switch (method) {
    case "pva_run_pipeline":
      return (
        `Production prompt from the operator for ${unit}:\n\n${str(params.prompt)}\n\n` +
        `Load the pva-executive-producer skill, then run the ${level}'s pipeline with ` +
        `pva_run_pipeline (${target}) and work through its stages.`
      );
    case "pva_steer": {
      const stage = str(params.stageId);
      const references = referenceLines(params.references, context);
      return `Operator guidance for ${unit}${stage ? ` (stage "${stage}")` : ""}:\n\n${str(params.guidance)}` +
        (references.length > 0 ? `\n\nIt refers to:\n${references.join("\n")}` : "");
    }
    case "pva_follow_up": {
      const thread = str(params.threadId);
      return `The operator answered${thread ? ` (thread ${thread})` : ""}, about ${unit}:\n\n${str(params.response)}`;
    }
    case "pva_plan_rerun": {
      const stages = Array.isArray(params.stageIds) ? params.stageIds.map(String).join(", ") : "";
      return (
        `The operator asked for a rerun of ${unit}: mode "${str(params.mode) || "retry-current"}"` +
        `${stages ? `, stages ${stages}` : ""}. Plan it with pva_plan_rerun (${target}) and report the plan; ` +
        `run nothing until the operator confirms.`
      );
    }
    case "pva_artifact_changed":
      return (
        `The operator edited ${str(params.artifactPath)} in ${unit}, in the studio. ` +
        `Read it again before relying on an earlier version.`
      );
    default:
      return null;
  }
}

/** A turn's cost is said to the billionth of a dollar: what is finer is a float's noise (0.3 - 0.1). */
const COST_STEP = 1e9;

/**
 * What the turn a result ends cost, from the SDK's running total
 * (total_cost_usd, cumulative over the session's query() call), and the
 * total to take the next turn's from (`last`, null when not known) (#214).
 *
 * The cost is the total less `before`, when both are known and the total did
 * not go down. It is not said, and `last` is null so the next turn's is not
 * either (its difference would span more than one turn), when:
 * - the total is missing, not a number or below zero;
 * - the result is a startup failure, or an error with a total of zero: the
 *   SDK says such results may carry zeroed values, so the zero is no total;
 * - the total went down: it was reset (/clear) or zeroed, and what follows
 *   the drop may itself be a zeroed one.
 * With no total before (a resumed session's first turn), it is not said
 * either, and the total is kept for the next turn.
 *
 * A reset is seen only as a drop: a /clear followed by more spend than the
 * old total would read as one turn's cost. turnFor never lets a person's
 * text start a turn, so no /clear reaches the agent from the gateway.
 *
 * One result may end several sends the SDK folded into its turn: the cost is
 * the turn's, all of them together.
 */
export function turnCostOf(
  before: number | null,
  result: { total: unknown; isError: boolean; startupFailure: boolean },
): { last: number | null; turnCostUsd?: number } {
  const total = typeof result.total === "number" && Number.isFinite(result.total) && result.total >= 0 ? result.total : null;
  if (total === null || result.startupFailure || (result.isError && total === 0)) return { last: null };
  if (before === null) return { last: total };
  if (total < before) return { last: null };
  return { last: total, turnCostUsd: Math.round((total - before) * COST_STEP) / COST_STEP };
}

/** The turn review activity starts — the words the extension uses under Pi. */
export function reviewTurn(event: GatewayEvent): string | null {
  if (event.channel !== "review") return null;
  if (event.type === "thread-created") {
    return `New review activity just arrived: New review thread on "${str(event.data.anchor)}". ` +
      `Please call pva_journal to read the latest reviews and respond to the operator's feedback.`;
  }
  if (event.type === "message-added" && event.data.author === "operator") {
    return `New review activity just arrived: New operator comment in review thread. ` +
      `Please call pva_journal to read the latest reviews and respond to the operator's feedback.`;
  }
  return null;
}

// ── A session ───────────────────────────────────────────────────────────────

class ClaudeSession {
  readonly identity: SessionIdentity;
  lastActive = Date.now();
  alive = true;
  claudeSessionId: string | null = null;
  /**
   * Sends whose turn has not ended: the one in progress and those waiting
   * behind it. A result says how many sends still wait, but cannot tell one
   * folded into the turn that ended from one still on its way to the agent,
   * so what the agent says or does with none pending counts as a turn open.
   * Between a turn's end and the agent's first word of the next one, the
   * session reads idle and a stop stops nothing.
   */
  private pending = 0;
  /** The turn in progress was interrupted: its result ends it as cancelled. */
  private stopping = false;
  /**
   * The SDK's running total at the last result, from which the next turn's
   * own cost is its difference; null when it is not known. The SDK's
   * total_cost_usd is cumulative over the query() call (its own types say
   * so), which is this session: 0 before a new one's first turn, and not
   * known before a resumed one's, whose total may continue from what its
   * transcript saved (#214).
   */
  private lastTotal: number | null = 0;
  private readonly input = new InputQueue();
  private readonly abort = new AbortController();
  private query: AgentQuery | null = null;
  private readonly subscriptions = new Map<string, Array<(data: Record<string, unknown>) => void>>();

  constructor(
    readonly episodeSlug: string,
    private readonly publish: (type: string, data: Record<string, unknown>) => void,
    private readonly stateDir: string,
  ) {
    const now = new Date().toISOString();
    this.identity = {
      sessionId: `claude-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      episodeSlug,
      pid: null,
      createdAt: now,
      lastActiveAt: now,
    };
  }

  start(queryFn: QueryFn, options: Options, onEnd: () => void): void {
    this.lastTotal = options.resume ? null : 0;
    this.query = queryFn({ prompt: this.input, options: { ...options, abortController: this.abort } });
    void this.consume(this.query).finally(onEnd);
  }

  /** A turn is in progress, or waits for one to end. */
  get busy(): boolean {
    return this.pending > 0;
  }

  /** Hands a turn to the agent; `answers` names the person's message it answers, when it does. */
  send(text: string, origin: string, answers?: string): void {
    this.touch();
    this.input.push(text);
    this.pending += 1;
    this.publish("agent_start", { origin, ...(answers ? { answers } : {}) });
  }

  /**
   * Interrupts the turn in progress; says whether there was one. Its own
   * result, which the SDK sends after the interrupt, ends it as cancelled.
   */
  async stop(): Promise<boolean> {
    const working = this.busy;
    if (working) this.stopping = true;
    try {
      await this.query?.interrupt();
    } catch (err) {
      this.stopping = false;
      throw err;
    }
    return working;
  }

  close(): void {
    if (!this.alive) return;
    this.alive = false;
    this.input.close();
    this.abort.abort();
    rmSync(this.stateDir, { recursive: true, force: true });
  }

  onEvent(type: string, handler: (data: Record<string, unknown>) => void): () => void {
    const list = this.subscriptions.get(type) ?? [];
    list.push(handler);
    this.subscriptions.set(type, list);
    return () => {
      const i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
    };
  }

  emit(type: string, data: Record<string, unknown>): void {
    for (const handler of this.subscriptions.get(type) ?? []) {
      try { handler(data); } catch { /* a subscriber's problem */ }
    }
    this.publish(type, data);
  }

  touch(): void {
    this.lastActive = Date.now();
    this.identity.lastActiveAt = new Date().toISOString();
  }

  private async consume(query: AgentQuery): Promise<void> {
    try {
      for await (const message of query) {
        this.touch();
        this.handle(message);
      }
    } catch (err) {
      if (this.alive) this.emit("agent_error", { error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.close();
    }
  }

  /** What the turn that just ended cost (turnCostOf), keeping the total for the next. */
  private turnCost(message: Extract<SDKMessage, { type: "result" }>): { turnCostUsd?: number } {
    const { last, turnCostUsd } = turnCostOf(this.lastTotal, {
      total: message.total_cost_usd,
      isError: message.is_error,
      startupFailure: "startup_failure_reason" in message && message.startup_failure_reason !== undefined,
    });
    this.lastTotal = last;
    return turnCostUsd === undefined ? {} : { turnCostUsd };
  }

  /** The agent says or does something: a turn is open, whatever the last result counted. */
  private speaking(): void {
    if (this.pending === 0) this.pending = 1;
  }

  private handle(message: SDKMessage): void {
    switch (message.type) {
      case "system": {
        if (message.subtype !== "init") return;
        this.claudeSessionId = message.session_id;
        const pva = message.mcp_servers.find((s) => s.name === "pva");
        this.emit("session-ready", {
          claudeSessionId: message.session_id,
          model: message.model,
          tools: message.tools.length,
          pva: pva?.status ?? "missing",
        });
        return;
      }
      case "assistant": {
        this.speaking();
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim()) {
            this.emit("message_end", { text: block.text, subagent: message.parent_tool_use_id !== null });
          } else if (block.type === "tool_use" || block.type === "mcp_tool_use") {
            this.emit("tool_execution_start", { toolName: block.name, toolUseId: block.id });
          } else if (block.type === "mcp_tool_result") {
            this.emit("tool_execution_end", { toolUseId: block.tool_use_id, isError: block.is_error === true });
          }
        }
        return;
      }
      case "user": {
        // A tool's answer comes back as a user message of tool_result blocks.
        // Only that it ended, and whether it failed, is said: what it
        // answered can hold secrets and can be large.
        const content = message.message.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type === "tool_result") {
            this.speaking();
            this.emit("tool_execution_end", { toolUseId: block.tool_use_id, isError: block.is_error === true });
          }
        }
        return;
      }
      case "result": {
        // The SDK counts the sends still waiting; an older one does not, and
        // then each result ends one. Sends it folds into one turn end with it.
        const queued = typeof message.queued_turn_count === "number" ? message.queued_turn_count : null;
        this.pending = queued ?? Math.max(0, this.pending - 1);
        const spent = { costUsd: message.total_cost_usd, ...this.turnCost(message), turns: message.num_turns, ...(queued === null ? {} : { queued }) };
        if (this.stopping) {
          this.stopping = false;
          this.emit("agent_cancelled", spent);
          return;
        }
        this.emit("agent_end", {
          isError: message.is_error,
          subtype: message.subtype,
          ...(message.subtype === "success" ? { result: message.result } : {}),
          ...spent,
        });
        return;
      }
      default:
        return;
    }
  }
}

// ── The manager ─────────────────────────────────────────────────────────────

export class ClaudeSessionManager implements AgentSessionManager {
  readonly backend = "claude" as const;
  readonly label = "Claude";
  readonly unavailable: string | null = null;
  private readonly sessions = new Map<string, ClaudeSession>();
  /** Claude session ids by episode, so a session evicted while idle resumes its conversation. */
  private readonly resumable = new Map<string, string>();
  private evictionTimer: ReturnType<typeof setInterval> | null = null;
  private reviewSubscriber: EventSubscriber | null = null;
  private queryFn: QueryFn | null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly idleTimeoutMs: number;
  private readonly maxProcesses: number;
  private readonly evictionScanMs: number;

  constructor(private readonly options: ClaudeManagerOptions) {
    this.env = options.env ?? process.env;
    this.queryFn = options.queryFn ?? null;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60_000;
    this.maxProcesses = options.maxProcesses ?? 4;
    this.evictionScanMs = options.evictionScanMs ?? 60_000;
  }

  start(): void {
    if (!this.evictionTimer) {
      this.evictionTimer = setInterval(() => this.evictIdle(), this.evictionScanMs);
      this.evictionTimer.unref?.();
    }
    if (!this.reviewSubscriber) {
      // Under Pi the extension hears review activity over the gateway's
      // WebSocket and starts a turn. Here the gateway is the one that hears it.
      let open = true;
      this.reviewSubscriber = {
        channels: ["review"],
        isAlive: () => open,
        close: () => { open = false; },
        send: (event) => {
          const text = reviewTurn(event);
          const session = event.episodeSlug ? this.sessions.get(event.episodeSlug) : undefined;
          if (text && session?.alive) session.send(text, "review");
        },
      };
      this.options.bus.subscribe(this.reviewSubscriber);
    }
  }

  async stop(): Promise<void> {
    if (this.evictionTimer) {
      clearInterval(this.evictionTimer);
      this.evictionTimer = null;
    }
    if (this.reviewSubscriber) {
      this.reviewSubscriber.close();
      this.options.bus.unsubscribe(this.reviewSubscriber);
      this.reviewSubscriber = null;
    }
    for (const slug of [...this.sessions.keys()]) await this.shutdownSession(slug);
  }

  async session(episodeSlug: string): Promise<SessionHandle> {
    const existing = this.sessions.get(episodeSlug);
    if (existing?.alive) {
      existing.touch();
      return this.handle(existing);
    }
    if (existing) this.sessions.delete(episodeSlug);

    if (this.sessions.size >= this.maxProcesses) this.evictOne();

    const queryFn = this.queryFn ?? (this.queryFn = (await import("@anthropic-ai/claude-agent-sdk")).query as unknown as QueryFn);
    const stateDir = mkdtempSync(join(tmpdir(), "pva-claude-"));
    const session = new ClaudeSession(
      episodeSlug,
      (type, data) => this.options.bus.publish(createEvent("pi", type, { backend: "claude", episodeSlug, ...data }, episodeSlug)),
      stateDir,
    );
    this.sessions.set(episodeSlug, session);

    try {
      session.start(queryFn, this.sdkOptions(episodeSlug, stateDir), () => {
        if (session.claudeSessionId) this.resumable.set(episodeSlug, session.claudeSessionId);
        if (this.sessions.get(episodeSlug) === session) {
          this.sessions.delete(episodeSlug);
          this.options.bus.publish(createEvent("pi", "session-closed", { backend: "claude", episodeSlug, sessionId: session.identity.sessionId }, episodeSlug));
        }
      });
    } catch (err) {
      // A session that never started is not left behind looking alive.
      this.sessions.delete(episodeSlug);
      session.close();
      throw err;
    }

    this.options.bus.publish(createEvent("pi", "session-created", {
      backend: "claude",
      episodeSlug,
      sessionId: session.identity.sessionId,
      pid: null,
    }, episodeSlug));
    return this.handle(session);
  }

  get(episodeSlug: string): SessionHandle | null {
    const session = this.sessions.get(episodeSlug);
    if (!session?.alive) return null;
    session.touch();
    return this.handle(session);
  }

  peek(episodeSlug: string): LiveSessionView | null {
    const session = this.sessions.get(episodeSlug);
    if (!session?.alive) return null;
    return { identity: { ...session.identity }, working: session.busy };
  }

  listSessions(): SessionIdentity[] {
    return [...this.sessions.values()].filter((s) => s.alive).map((s) => ({ ...s.identity }));
  }

  async shutdownSession(episodeSlug: string): Promise<void> {
    const session = this.sessions.get(episodeSlug);
    if (!session) return;
    this.sessions.delete(episodeSlug);
    if (session.claudeSessionId) this.resumable.set(episodeSlug, session.claudeSessionId);
    session.close();
    this.options.bus.publish(createEvent("pi", "session-closed", { backend: "claude", episodeSlug, sessionId: session.identity.sessionId }, episodeSlug));
  }

  get activeSessions(): number {
    return [...this.sessions.values()].filter((s) => s.alive).length;
  }

  /** The SDK options for an episode's session. Exposed for tests. */
  sdkOptions(episodeSlug: string, stateDir: string): Options {
    const repoRoot = this.options.repoRoot ?? resolveRepoRoot();
    const env = this.env;
    const allowed = this.options.allowedTools
      ?? (env.AVG_CLAUDE_ALLOWED_TOOLS ? env.AVG_CLAUDE_ALLOWED_TOOLS.split(",").map((t) => t.trim()).filter(Boolean) : DEFAULT_ALLOWED_TOOLS);
    // The agent's environment is the one Pi gets (no operator key, headless),
    // pointed at the library this gateway serves and at a state directory of
    // its own, so its hooks never read an interactive session's inbox.
    const agentEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(piSpawnEnv(env, this.options.gateway))) {
      if (value !== undefined) agentEnv[key] = value;
    }
    // A gateway started from inside a Claude Code session would otherwise hand
    // that session's identity to every episode's agent.
    for (const key of INHERITED_SESSION_ENV) delete agentEnv[key];
    agentEnv.AVG_LIBRARY_ROOT = this.options.libraryRoot;
    agentEnv.AVG_CLAUDE_STATE_DIR = stateDir;
    // The producer keeps no memory of its own; the journal is its record. Without
    // this, a library inside the checkout would hand it the developer's memory.
    agentEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
    // The agent works in the library, where no .env is: its keys are this
    // checkout's, as they were when its sessions ran at the repository's root.
    if (!agentEnv.SERGIO_ENV_FILE && existsSync(join(repoRoot, ".env"))) agentEnv.SERGIO_ENV_FILE = join(repoRoot, ".env");
    const resume = this.resumable.get(episodeSlug);
    const model = this.options.model ?? env.AVG_CLAUDE_MODEL;

    return {
      // The producer works in the library, never in Sergio's code: the
      // repository's settings, CLAUDE.md and hooks are its developer's.
      cwd: this.options.libraryRoot,
      env: agentEnv,
      settingSources: [],
      // Sergio as a plugin: the producer's skills and hooks.
      plugins: [{ type: "local", path: join(repoRoot, "plugin") }],
      // The server is given here, with this gateway's library; strict leaves
      // out the plugin's own declaration of it.
      mcpServers: {
        pva: {
          type: "stdio",
          command: process.execPath,
          args: [join(repoRoot, "bin", "sergio"), "mcp"],
          env: agentEnv,
        },
      },
      strictMcpConfig: true,
      // No settings file is read (settingSources is empty), so the rule a studio
      // folder's settings carry is given here: the producer does not edit Sergio.
      settings: { permissions: { deny: codeDenials(realpathOr(repoRoot), realpathOr(this.options.libraryRoot)) } },
      allowedTools: allowed,
      permissionMode: this.options.permissionMode ?? (env.AVG_CLAUDE_PERMISSION_MODE as Options["permissionMode"] | undefined) ?? "dontAsk",
      ...(model ? { model } : {}),
      ...(resume ? { resume } : {}),
    };
  }

  /** How a turn about `episodeSlug` names it and the units it refers to: by what the library holds. */
  private context(episodeSlug: string): TurnContext {
    const root = this.options.libraryRoot;
    const level = (key: string): UnitLevel => unitLevel(root, parts(key)) as UnitLevel;
    let folder: string | null = null;
    try {
      const { channel, series, episode } = parts(episodeSlug);
      folder = relative(root, episodePath(root, channel, series, episode)).split(sep).join("/") || null;
    } catch {
      folder = null;
    }
    return { level, folder };
  }

  private handle(session: ClaudeSession): SessionHandle {
    return {
      identity: { ...session.identity },
      request: async (method, params = {}) => {
        session.touch();
        if (method === "pva_version" || method === "health") {
          return {
            backend: "claude",
            sessionId: session.identity.sessionId,
            claudeSessionId: session.claudeSessionId,
            busy: session.busy,
          };
        }
        if (method === "pva_cancel") {
          const stopped = await session.stop();
          return { cancelled: true, stopped, sessionId: session.identity.sessionId };
        }
        const text = turnFor(session.episodeSlug, method, params, this.context(session.episodeSlug));
        if (!text) throw new Error(`The Claude session takes no "${method}" request`);
        session.send(text, method, typeof params.answers === "string" ? params.answers : undefined);
        return { accepted: true, sessionId: session.identity.sessionId, claudeSessionId: session.claudeSessionId };
      },
      notify: (method, params = {}) => {
        // pva_review_added is not turned into a turn here: the review routes
        // publish the same activity on the bus, which start() already turns
        // into one. Doing both would ask the agent twice.
        const text = method === "pva_review_added" ? null : turnFor(session.episodeSlug, method, params, this.context(session.episodeSlug));
        if (text && session.alive) session.send(text, method);
      },
      onEvent: (type, handler) => session.onEvent(type, handler),
      shutdown: () => this.shutdownSession(session.episodeSlug),
      isAlive: () => session.alive,
    };
  }

  private evictIdle(): void {
    const now = Date.now();
    for (const [slug, session] of this.sessions) {
      if (!session.busy && now - session.lastActive > this.idleTimeoutMs) void this.shutdownSession(slug);
    }
  }

  private evictOne(): void {
    let oldest: ClaudeSession | null = null;
    for (const session of this.sessions.values()) {
      if (session.busy) continue;
      if (!oldest || session.lastActive < oldest.lastActive) oldest = session;
    }
    if (oldest) void this.shutdownSession(oldest.episodeSlug);
  }
}

/** The real path of a folder, or the path itself when it is not there. */
function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
