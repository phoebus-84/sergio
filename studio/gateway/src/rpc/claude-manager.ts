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

import { holdStartFolder } from "./start-folder.js";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ownRuntime } from "@av/start-environment/runtime";
import type { EffortLevel, ModelInfo, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { codeDenials, recordDenials } from "@studio/agent/cli/code-denials.mjs";
import type { ComponentHealth } from "../health/index.js";
import { removeOwnFolder } from "../lib/own-folder.js";
import { createEvent, isAgents, type EventBus, type EventSubscriber, type GatewayEvent } from "../events/bus.js";
import type { AgentSessionManager, LiveSessionView } from "./agent-sessions.js";
import { piSpawnEnv, type AgentGateway } from "./client.js";
import type { SessionHandle, SessionIdentity } from "./process-manager.js";
import { turnContext, turnFor, type TurnContext } from "./turns.js";
import { NO_TURN_FILES, type TurnFiles, type UnitTurns } from "./turn-files.js";
import { RunChoiceKeeper, type AgentModel, type ModelsSaid, type SessionRuns } from "./run-choice.js";

// The words of a turn moved to turns.ts, shared with Pi; said here too for those who import them from here.
export { turnFor, unitWords, type TurnContext, type UnitLevel } from "./turns.js";

/**
 * The part of a Claude Agent SDK query this manager drives. The control
 * methods that choose a model and a level, and list the models, are the
 * SDK's (sdk.d.ts: Query.setModel, applyFlagSettings, supportedModels);
 * optional here so a query without them is driven as before.
 */
export interface AgentQuery extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  setModel?(model?: string): Promise<void>;
  applyFlagSettings?(settings: { effortLevel?: EffortLevel | null }): Promise<void>;
  supportedModels?(): Promise<ModelInfo[]>;
  /** Settles once Claude Code runs and has answered its first question, before any message. */
  initializationResult?(): Promise<unknown>;
}

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => AgentQuery;

export interface ClaudeManagerOptions {
  /** The library the gateway serves; the agent's tools write there. */
  libraryRoot: string;
  bus: EventBus;
  /** Repository root: where CLAUDE.md, .claude/ and the MCP server live. Resolved when omitted. */
  repoRoot?: string;
  /** The model when none is chosen; the Claude Code default when omitted (AVG_CLAUDE_MODEL). */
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
  /**
   * How long a call to a live session's controls (setModel,
   * applyFlagSettings, supportedModels) may take before it is taken as
   * failed (CHOICE_CALL_TIMEOUT_MS).
   */
  choiceTimeoutMs?: number;
  /** Told when a unit's agent begins to work and when it is done (turn-files.ts); nothing is recorded without it. */
  turnFiles?: TurnFiles;
}

/**
 * What a headless session may do without a person to ask: the studio's tools,
 * reading and editing files, the shell and skills — what Pi has. Anything
 * else is denied ("dontAsk"), since nobody is there to approve it.
 */
export const DEFAULT_ALLOWED_TOOLS = ["mcp__pva", "Skill", "Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebSearch", "WebFetch"];

/** Variables naming the Claude Code session a process runs in; never passed on. */
export const INHERITED_SESSION_ENV = ["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION"];

/**
 * What the query that only lists the models is not given of a session's
 * environment: the gateway's address and agent token, the library, the
 * keys file and the hooks' state folder, which only Sergio's tools and hooks
 * read, and it loads neither.
 */
const LISTING_LEAVES_OUT = ["AVG_GATEWAY_URL", "AVG_GATEWAY_TOKEN", "SERGIO_ENV_FILE", "AVG_LIBRARY_ROOT", "AVG_CLAUDE_STATE_DIR"];

/**
 * What logs Claude Code in from the environment alone, by name: with one of
 * these a turn needs no login kept on the machine. Set is said, never that
 * the provider takes it. Of keys, only one GET /api/keys lists (#238): with
 * another, health says that the first turn will tell.
 */
const LOGIN_NAMES = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] as const;

/** The refusals of a turn that say the account cannot converse, until a person does something about it (sdk.d.ts, SDKAssistantMessageError). */
const ACCOUNT_REFUSALS = new Set(["authentication_failed", "oauth_org_not_allowed", "cloud_credential_error", "account_on_hold", "verification_required", "billing_error"]);

const LOG_IN = "run `claude` as the user who runs the gateway and log in with /login, or start the gateway with ANTHROPIC_API_KEY in its environment.";

/** Whether the Claude Code the Agent SDK starts is here: the binary of this system, an optional package an install can leave out. */
export function claudeCodeHere(from: string = import.meta.url): boolean {
  try {
    const sdk = createRequire(createRequire(from).resolve("@anthropic-ai/claude-agent-sdk"));
    const system = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
    const binary = process.platform === "win32" ? "claude.exe" : "claude";
    return [system, `${system}-musl`].some((name) => {
      try {
        return existsSync(sdk.resolve(`${name}/${binary}`));
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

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

  get isClosed(): boolean {
    return this.closed;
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

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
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
    // One it opened itself is nobody's feedback.
    if (isAgents(event)) return null;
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
  /** The version of the studio's choice this session was last given (RunChoiceKeeper). */
  choiceVersion = 0;
  /** A change could not be given: the session keeps what it runs until the unit's next session. */
  choiceFailed = false;
  /** The model and level it said it runs (its init, its replies); null until said. */
  said: { model: string | null; effort: string | null } = { model: null, effort: null };
  /** Hands to the agent wait for this: a change of model or level being given. */
  private ready: Promise<void> = Promise.resolve();
  /** Settles once Claude Code runs; rejects with why when it does not start. */
  started: Promise<void> = Promise.resolve();
  private running = false;
  private notStarted: (why: string) => void = () => {};
  private readonly input = new InputQueue();
  private readonly abort = new AbortController();
  private query: AgentQuery | null = null;
  /** The session's messages, read to their end: the agent writes nothing after. */
  private consumed: Promise<void> = Promise.resolve();
  /** Stops asked so far: words not handed over yet when one is asked are not handed over. */
  private stops = 0;
  private readonly subscriptions = new Map<string, Array<(data: Record<string, unknown>) => void>>();

  constructor(
    readonly episodeSlug: string,
    private readonly publish: (type: string, data: Record<string, unknown>) => void,
    private readonly stateDir: string,
    private readonly runChoice: RunChoiceKeeper,
    private readonly stderr: (line: string) => void = () => {},
    private readonly choiceTimeoutMs: number = CHOICE_CALL_TIMEOUT_MS,
    private readonly turns: UnitTurns = NO_TURN_FILES.session(episodeSlug),
    /** Told what each of the agent's own replies says of the account: null when it was taken, else why not. */
    private readonly onAccount: (refusal: string | null) => void = () => {},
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
    this.choiceVersion = this.runChoice.version;
    this.query = queryFn({ prompt: this.input, options: { ...options, abortController: this.abort } });
    // A Claude Code that cannot run says so only as it is read, so it is
    // asked its first question before it is said to have started. A query that
    // takes no question is given one turn of the loop to fail.
    const query = this.query;
    const answered = query.initializationResult
      ? withTimeout(query.initializationResult(), START_TIMEOUT_MS, "it did not answer in time")
      : new Promise<void>((resolve) => { setImmediate(resolve); });
    this.started = new Promise<void>((resolve, reject) => {
      this.notStarted = (why) => reject(new Error(`Claude Code did not start: ${why}`));
      answered.then(() => resolve(), (err: unknown) => this.notStarted(err instanceof Error ? err.message : String(err)));
    }).then(() => { this.running = true; });
    this.started.catch(() => { /* said to whoever asked for the session */ });
    this.consumed = this.consume(query);
    void this.consumed.finally(onEnd);
  }

  /** A turn is in progress, or waits for one to end. */
  get busy(): boolean {
    return this.pending > 0;
  }

  /**
   * Hands a turn to the agent; `answers` names the person's message it
   * answers, when it does. With no turn open and the studio's choice changed
   * since the session was given it, the change is given first (ADR-0078),
   * and the words wait for it: never into a turn in progress. They wait too
   * for the unit's files to be noted as they are (ADR-0090), and a stop asked
   * meanwhile ends the turn before the agent has them.
   */
  send(text: string, origin: string, answers?: string): void {
    if (this.input.isClosed) throw new Error("the session is closed");
    this.touch();
    if (this.pending === 0) this.giveChoice();
    this.pending += 1;
    this.publish("agent_start", { origin, ...(answers ? { answers } : {}) });
    const { stops } = this;
    const noted = this.turns.begin();
    this.ready = this.ready.then(() => noted).then(() => {
      if (this.input.isClosed) return;
      if (this.stops === stops) {
        this.input.push(text);
        return;
      }
      this.pending = Math.max(0, this.pending - 1);
      if (this.pending > 0) return;
      this.stopping = false;
      this.emit("agent_cancelled", { costUsd: this.lastTotal ?? 0, turnCostUsd: 0, turns: 0, queued: 0 });
      this.turns.end();
    });
  }

  /** What it runs, as said, and whether it runs the present choice. */
  get runs(): SessionRuns {
    const takesHold = this.choiceFailed || !this.query?.setModel || !this.query.applyFlagSettings ? "next-session" : "next-turn";
    return { model: this.said.model, effort: this.said.effort, choice: this.runChoice.sessionChoice(this.choiceVersion, takesHold) };
  }

  /**
   * Gives the session the studio's present choice, when it was given
   * another and no turn is open: the model (the chosen one, else the
   * gateway's default, else Claude Code's) by Query.setModel, the level by
   * applyFlagSettings (null: the model's default). Hands wait for it.
   */
  giveChoice(): void {
    const version = this.runChoice.version;
    if (version === this.choiceVersion || this.choiceFailed || this.pending > 0 || !this.alive) return;
    const query = this.query;
    if (!query?.setModel || !query.applyFlagSettings) return;
    const { effort } = this.runChoice.choice;
    const model = this.runChoice.model;
    const given = this.choiceVersion;
    this.choiceVersion = version;
    // Each call is bounded: one that does not answer in time is taken as
    // failed, and the words waiting behind it go to the session as it is.
    this.ready = this.ready.then(async () => {
      try {
        await withTimeout(query.setModel!(model ?? undefined), this.choiceTimeoutMs, "Claude Code did not answer setModel in time");
        await withTimeout(query.applyFlagSettings!({ effortLevel: (effort as EffortLevel | null) ?? null }), this.choiceTimeoutMs, "Claude Code did not answer applyFlagSettings in time");
      } catch (err) {
        // What it runs is not known to be the choice: never said as held.
        this.choiceFailed = true;
        this.choiceVersion = given;
        this.stderr(`Claude did not take the model and level chosen (${model ?? "its default"}, ${effort ?? "the model's default"}): ${err instanceof Error ? err.message : String(err)}. The session keeps what it runs; the unit's next session runs the choice.`);
      }
    });
  }

  /** The models Claude can run, asked of this session's query: bounded like every call to its controls. */
  async supportedModels(): Promise<ModelInfo[] | null> {
    return this.query?.supportedModels
      ? withTimeout(this.query.supportedModels(), this.choiceTimeoutMs, "Claude Code did not list its models in time")
      : null;
  }

  /**
   * Interrupts the turn in progress; says whether there was one. Its own
   * result, which the SDK sends after the interrupt, ends it as cancelled.
   */
  async stop(): Promise<boolean> {
    const working = this.busy;
    this.stops += 1;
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
    removeOwnFolder(this.stateDir, this.stderr);
    this.turns.close(atMost(this.consumed, CLOSE_WAIT_MS));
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
      const why = err instanceof Error ? err.message : String(err);
      if (!this.running) this.notStarted(why);
      else if (this.alive) this.emit("agent_error", { error: why });
    } finally {
      if (!this.running) this.notStarted("it ended at once");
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
    if (this.pending > 0) return;
    this.pending = 1;
    // A turn no send began here: its files are noted as it is heard, not before.
    void this.turns.begin();
  }

  private handle(message: SDKMessage): void {
    switch (message.type) {
      case "system": {
        if (message.subtype !== "init") return;
        this.claudeSessionId = message.session_id;
        // Each init says the model; the level only where the host publishes it (sdk.d.ts: `effort`).
        const effort = (message as { effort?: unknown }).effort;
        this.said = { model: message.model ?? this.said.model, effort: typeof effort === "string" ? effort : effort === null ? null : this.said.effort };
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
        if (!message.error) this.onAccount(null);
        else if (ACCOUNT_REFUSALS.has(message.error)) this.onAccount(message.error);
        // The reply names the model that wrote it.
        if (message.parent_tool_use_id === null && typeof message.message.model === "string" && message.message.model) {
          this.said = { ...this.said, model: message.message.model };
        }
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
        // The turn ended: a change of model or level made during it is given now, before the next.
        if (this.pending === 0) {
          this.giveChoice();
          this.turns.end();
        }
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
  /** The model and level the studio chose (ADR-0078): a session takes a change at its next turn. */
  readonly runChoice: RunChoiceKeeper;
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

  /** What the last reply said of the account: null before the first one. */
  private account: { refusal: string | null; at: string } | null = null;
  /** The last session did not start; until one does. */
  private startFailed = false;

  /** Who leaves a question about the models when the manager stops. */
  private readonly leaving = new Set<() => void>();

  constructor(private readonly options: ClaudeManagerOptions) {
    this.env = options.env ?? process.env;
    this.queryFn = options.queryFn ?? null;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60_000;
    this.maxProcesses = options.maxProcesses ?? 4;
    this.evictionScanMs = options.evictionScanMs ?? 60_000;
    this.runChoice = new RunChoiceKeeper("claude", "next-turn", options.model ?? (this.env.AVG_CLAUDE_MODEL || null), () => this.askModels());
  }

  /**
   * Health, as GET /health says it, from what is known without a turn (#308):
   * down when Claude Code is not here or the last session did not start;
   * degraded when the last reply was a refusal of the account; ready when a
   * reply was taken, or the environment holds what logs it in; else unknown:
   * a login kept by Claude Code itself (a file, the system's keychain) is not
   * looked for, and is known at the first turn.
   */
  health(): Pick<ComponentHealth, "status" | "detail"> {
    if (!this.queryFn && !claudeCodeHere()) {
      return { status: "down", detail: "Claude Code is not in this installation of Sergio: run `bun install` in Sergio's folder without leaving out optional packages, or install Sergio again." };
    }
    if (this.startFailed) return { status: "down", detail: "The last Claude session did not start: the unit's session says why." };
    if (this.account?.refusal) return { status: "degraded", detail: `Claude Code was found, but its last turn was refused for the account (${this.account.refusal}): ${LOG_IN}` };
    const n = this.activeSessions;
    const live = `Claude Code: ${n} live session${n === 1 ? "" : "s"}`;
    if (this.account) return { status: "ready", detail: live };
    const name = LOGIN_NAMES.find((key) => !["", "0", "false"].includes((this.env[key] ?? "").trim().toLowerCase()));
    if (name) return { status: "ready", detail: `${live}; ${name} is set (not checked here)` };
    return { status: "unknown", detail: `${live}. Whether it is logged in is known at its first turn. If that is refused, ${LOG_IN}` };
  }

  /** When a turn last said something of the account; null before the first. */
  get askedAt(): string | null {
    return this.account?.at ?? null;
  }

  /** The SDK's query(), imported when first needed. */
  private async query(): Promise<QueryFn> {
    return this.queryFn ?? (this.queryFn = (await import("@anthropic-ai/claude-agent-sdk")).query as unknown as QueryFn);
  }

  /**
   * What Claude can run: Query.supportedModels() of a live session, else of
   * a query started only for the question. That query is sent no message,
   * so no turn runs; it keeps no transcript, loads no plugin, server or tool,
   * and is closed once it has answered. It runs with the login a session
   * runs with: a Claude Code that cannot start says why.
   */
  private async askModels(): Promise<ModelsSaid> {
    const live = [...this.sessions.values()].find((session) => session.alive);
    if (live) {
      try {
        const asked = await this.unlessStopped(live.supportedModels());
        if (asked) return { models: asked.map(claudeModel) };
      } catch (err) {
        return { reason: err instanceof Error ? err.message : String(err) };
      }
    }
    const queryFn = await this.query();
    const stateDir = mkdtempSync(join(tmpdir(), "pva-claude-models-"));
    const input = new InputQueue();
    const abort = new AbortController();
    try {
      const base = this.sdkOptions("", stateDir);
      // A query that only lists the models needs the login and the PATH, not
      // what a session's tools and hooks read: no gateway, library or keys file.
      const env = { ...base.env } as Record<string, string>;
      for (const key of LISTING_LEAVES_OUT) delete env[key];
      const query = queryFn({
        prompt: input,
        options: {
          cwd: base.cwd,
          env,
          settingSources: [],
          mcpServers: {},
          strictMcpConfig: true,
          allowedTools: [],
          permissionMode: "dontAsk",
          persistSession: false,
          abortController: abort,
        },
      });
      if (!query.supportedModels) return { reason: "This Claude Agent SDK does not list its models." };
      const listed = await this.unlessStopped(withTimeout(query.supportedModels(), MODELS_TIMEOUT_MS, "Claude Code did not list its models in time"));
      return { models: listed.map(claudeModel) };
    } finally {
      input.close();
      abort.abort();
      removeOwnFolder(stateDir, () => { /* only its models were asked */ });
    }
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

  /** `promise`, or a refusal as soon as the manager stops: a question is never what holds a stop. */
  private unlessStopped<T>(promise: Promise<T>): Promise<T> {
    let leave!: () => void;
    const stopped = new Promise<never>((_, reject) => { leave = () => reject(new Error("The gateway is stopping.")); });
    this.leaving.add(leave);
    return Promise.race([promise, stopped]).finally(() => this.leaving.delete(leave));
  }

  async stop(): Promise<void> {
    for (const leave of [...this.leaving]) leave();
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
    // Before the look at what is live: nothing waits between it and the session made, so two asks at once make one.
    const queryFn = await this.query();
    const existing = this.sessions.get(episodeSlug);
    if (existing?.alive) {
      existing.touch();
      await existing.started; // one being started is not handed out before it has
      return this.handle(existing);
    }
    if (existing) this.sessions.delete(episodeSlug);

    if (this.sessions.size >= this.maxProcesses) this.evictOne();

    const stateDir = mkdtempSync(join(tmpdir(), "pva-claude-"));
    let session!: ClaudeSession;
    session = new ClaudeSession(
      episodeSlug,
      (type, data) => this.options.bus.publish(createEvent("pi", type, { backend: "claude", episodeSlug, ...data }, episodeSlug)),
      stateDir,
      this.runChoice,
      (line) => this.options.bus.publish(createEvent("adapter", "pi-stderr", { episodeSlug, sessionId: session.identity.sessionId, line }, episodeSlug)),
      this.options.choiceTimeoutMs ?? CHOICE_CALL_TIMEOUT_MS,
      (this.options.turnFiles ?? NO_TURN_FILES).session(episodeSlug),
      (refusal) => { this.account = { refusal, at: new Date().toISOString() }; },
    );
    this.sessions.set(episodeSlug, session);

    // Said gone once, whether it ended by itself or never started.
    const gone = () => {
      if (this.sessions.get(episodeSlug) !== session) return;
      this.sessions.delete(episodeSlug);
      this.options.bus.publish(createEvent("pi", "session-closed", { backend: "claude", episodeSlug, sessionId: session.identity.sessionId }, episodeSlug));
    };
    try {
      session.start(queryFn, this.sdkOptions(episodeSlug, stateDir), () => {
        if (session.claudeSessionId) this.resumable.set(episodeSlug, session.claudeSessionId);
        gone();
      });
    } catch (err) {
      this.startFailed = true;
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
    try {
      await session.started;
    } catch (err) {
      this.startFailed = true;
      gone();
      session.close();
      throw err;
    }
    this.startFailed = false;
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
    return { identity: { ...session.identity }, working: session.busy, runs: session.runs };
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
    holdStartFolder("Claude Code", this.options.libraryRoot);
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
    // The studio's choice (ADR-0078), else AVG_CLAUDE_MODEL, else Claude Code's default.
    const model = this.runChoice.model;
    const effort = this.runChoice.choice.effort as EffortLevel | null;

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
          ...ownRuntime([join(repoRoot, "bin", "sergio"), "mcp"]),
          env: agentEnv,
        },
      },
      strictMcpConfig: true,
      // No settings file is read (settingSources is empty), so the rules a studio
      // folder's settings carry are given here: the producer does not edit Sergio, nor research's records.
      settings: { permissions: { deny: [...codeDenials(realpathOr(repoRoot), realpathOr(this.options.libraryRoot)), ...recordDenials(realpathOr(this.options.libraryRoot))] } },
      allowedTools: allowed,
      permissionMode: this.options.permissionMode ?? (env.AVG_CLAUDE_PERMISSION_MODE as Options["permissionMode"] | undefined) ?? "dontAsk",
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(resume ? { resume } : {}),
    };
  }

  /** How a turn about `episodeSlug` names it and the units it refers to: by what the library holds. */
  private context(episodeSlug: string): TurnContext {
    return turnContext(this.options.libraryRoot, episodeSlug);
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

/** How long Claude Code has to start and answer its first question, on a loaded machine too. */
const START_TIMEOUT_MS = 60_000;
/** How long Claude Code has to list its models when asked only for that. */
const MODELS_TIMEOUT_MS = 30_000;
/**
 * How long a call to a live query's controls may take (setModel,
 * applyFlagSettings, supportedModels): a control request to a Claude Code
 * already running, answered at once in practice, so a call slower than this
 * is not going to answer. Below LIST_WAIT_MS, so that a choice still holds to
 * the list a probe can give when a live session does not answer.
 */
export const CHOICE_CALL_TIMEOUT_MS = 10_000;

/** A model of Claude's, as the SDK lists it (ModelInfo), in the words of GET /api/agent/models. */
export function claudeModel(info: ModelInfo): AgentModel {
  const efforts = info.supportsEffort === false ? [] : [...(info.supportedEffortLevels ?? [])];
  return {
    id: info.value,
    label: info.displayName || info.value,
    ...(info.description ? { description: info.description } : {}),
    ...(info.resolvedModel && info.resolvedModel !== info.value ? { resolvesTo: info.resolvedModel } : {}),
    // Claude Code's default row is named `default`: the model it runs when none is chosen.
    isDefault: info.value === "default",
    takesEffort: efforts.length > 0,
    efforts,
  };
}

/** How long a session closed in its turn is waited for before what it wrote is recorded. */
const CLOSE_WAIT_MS = 2_000;

/** Settles when `promise` does, or once `ms` have passed. */
function atMost(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => { clearTimeout(timer); resolve(); };
    promise.then(done, done);
  });
}

/** `promise`, or a refusal saying `what` once `ms` have passed. */
function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} (${ms / 1000} s).`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** The real path of a folder, or the path itself when it is not there. */
function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
