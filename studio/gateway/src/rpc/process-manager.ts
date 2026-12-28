// ---------------------------------------------------------------------------
// Pi process manager
// ---------------------------------------------------------------------------
// Manages Pi RPC processes per unit: spawn, idle eviction, session
// identity, graceful shutdown. Each unit's process is driven over Pi's RPC
// (`pi --mode rpc`, docs/rpc.md of @earendil-works/pi-coding-agent): what
// the studio asks becomes the words of a `prompt` (turnFor, as for Claude),
// a stop is an `abort`, and Pi's events are read for what the agent says and
// does and for when its turn ends.
//
// What a session does goes to the event bus on the "pi" channel in the words
// the Claude backend uses (ADR-0064, ADR-0075): agent_start when Pi took a
// message, message_end, tool_execution_start, tool_execution_end, and
// agent_end or agent_cancelled when Pi has settled (`agent_settled`), each
// with backend: "pi". Pi's own events are not forwarded: a tool's input and
// output, and every streamed word, stay between the gateway and Pi.
// ---------------------------------------------------------------------------

import { GatewayError } from "../errors/index.js";
import { MAX_PI_LINE_BYTES, PiRpcClient } from "../rpc/client.js";
import { holdStartFolder } from "./start-folder.js";
import { boundWords, unreadWords } from "./lines.js";
import { OneAtATime } from "./one-at-a-time.js";
import type { AgentGateway, PiExit, PiUiRequest, RpcState, RpcEvent } from "../rpc/client.js";
import { EventBus, createEvent } from "../events/bus.js";
import type { AgentSessionManager, LiveSessionView } from "./agent-sessions.js";
import type { ComponentHealth } from "../health/index.js";
import { turnContext, turnFor } from "./turns.js";
import { NO_TURN_FILES, type TurnFiles, type UnitTurns } from "./turn-files.js";
import { choosePi, piCandidates, type PiChoice, type PiVersionProbe } from "./pi-choice.js";
import { AgentChooser } from "./agent-choice.js";
import { RunChoiceKeeper, type AgentModel, type ModelsSaid, type SessionRuns } from "./run-choice.js";
import { createRequire } from "node:module";
import { episodePath } from "@studio/contracts/src/layout.mjs";

// ── Types ───────────────────────────────────────────────────────────────────

export interface SessionIdentity {
  /** Unique session ID (UUID). */
  sessionId: string;
  /** Episode slug this session is attached to. */
  episodeSlug: string;
  /** Process ID of the Pi process. */
  pid: number | null;
  /** When the session was created. */
  createdAt: string;
  /** When the session was last active (request or event received). */
  lastActiveAt: string;
}

export interface ProcessManagerOptions {
  /** Path to the Pi executable. Resolved when omitted. */
  piCommand?: string;
  /** How a Pi found is asked its version; `pi --version` when omitted. Injected by tests. */
  versionOf?: PiVersionProbe;
  /** What asks the chosen Pi its models; a Pi started only for that when omitted. Injected by tests. */
  askModels?: () => Promise<ModelsSaid>;
  /** How long a choice that found no Pi to drive is kept before it is made again (RECHOOSE_MS). */
  rechooseMs?: number;
  /** Studio extension Pi loads, giving it the production tools. */
  agentExtension?: string;
  /** Library root for working directories. */
  libraryRoot: string;
  /** Event bus for publishing state changes. */
  bus: EventBus;
  /** Idle timeout in ms after which inactive sessions are evicted (default 300s). */
  idleTimeoutMs?: number;
  /** Max concurrent processes (default 4). */
  maxProcesses?: number;
  /** Period between idle eviction scans (default 60s). */
  evictionScanMs?: number;
  /** This gateway's address and token, handed to every Pi session. */
  gateway?: AgentGateway;
  /** Told when a unit's agent begins to work and when it is done (turn-files.ts); nothing is recorded without it. */
  turnFiles?: TurnFiles;
}

export interface SessionHandle {
  identity: SessionIdentity;
  /** Send an RPC request to this session's Pi process. */
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  /** Send a fire-and-forget notification. */
  notify(method: string, params?: Record<string, unknown>): void;
  /** Subscribe to Pi events forwarded to the event bus. */
  onEvent(type: string, handler: (data: Record<string, unknown>) => void): () => void;
  /** Close this session (graceful shutdown). */
  shutdown(): Promise<void>;
  /** Whether the session is still connected. */
  isAlive(): boolean;
}

// ── Implementation ──────────────────────────────────────────────────────────

/**
 * The studio's Pi package, which Pi must load to have any production tools
 * at all: as a package directory, so its skills come with its extension.
 */
export function resolveAgentExtension(): string {
  try {
    const manifest = createRequire(import.meta.url).resolve("@studio/agent/package.json");
    return manifest.replace(/[\\/]package\.json$/, "");
  } catch {
    return "";
  }
}

/**
 * Pi's arguments for a unit's session, after the command that starts Pi:
 * with the studio's choice of model (`provider/id`) and thinking level when
 * there is one (ADR-0078), which Pi takes for the session alone.
 */
export function piArguments({ sessionId, sessionDir, agentExtension, model, thinking }: { sessionId: string; sessionDir: string; agentExtension: string; model?: string | null; thinking?: string | null }): string[] {
  return [
    "--mode", "rpc",
    // What a unit's folder holds for Pi (.pi/, .agents/skills) is the
    // library's, and is not run nor followed, whatever folder above it the
    // person trusts; an extension given with -e is loaded all the same.
    "--no-approve",
    "--session-id", sessionId,
    "--session-dir", sessionDir,
    // Without the studio extension Pi starts with none of the production
    // tools, so a session would connect and be unable to do anything.
    ...(agentExtension ? ["-e", agentExtension] : []),
    ...(model ? ["--model", model] : []),
    ...(thinking ? ["--thinking", thinking] : []),
  ];
}

/**
 * The arguments of a Pi started only to say its models: no session kept, no
 * extension, skill, template or context file loaded, nothing fetched at its
 * start. It is asked `get_state` and `get_available_models`, never a prompt.
 */
export const PI_MODELS_ARGUMENTS = Object.freeze([
  "--mode", "rpc", "--no-approve", "--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--offline",
]);

/** Pi's thinking levels, lowest first (pi-ai's EXTENDED_THINKING_LEVELS). */
export const PI_THINKING_LEVELS = Object.freeze(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** A model as Pi says it (docs/rpc.md, Model): the part read here. */
interface PiModel {
  id?: unknown;
  name?: unknown;
  provider?: unknown;
  reasoning?: unknown;
  thinkingLevelMap?: Record<string, unknown>;
}

/** `provider/id`, how a choice and Pi's `--model` name a model of Pi's. */
export function piModelId(model: PiModel | null | undefined): string | null {
  return model && typeof model.provider === "string" && typeof model.id === "string" ? `${model.provider}/${model.id}` : null;
}

/**
 * A model of Pi's in the words of GET /api/agent/models. Its levels are those
 * Pi gives it, by Pi's own rule (pi-ai's getSupportedThinkingLevels): none
 * for a model that does not reason; else each level its thinkingLevelMap
 * does not mark null, xhigh and max only when the map names them.
 */
export function piModel(model: PiModel, defaultId: string | null): AgentModel | null {
  const id = piModelId(model);
  if (!id) return null;
  const map = model.thinkingLevelMap ?? {};
  const efforts = model.reasoning !== true ? [] : PI_THINKING_LEVELS.filter((level) => {
    const mapped = map[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
  return { id, label: typeof model.name === "string" && model.name ? model.name : id, isDefault: id === defaultId, takesEffort: efforts.length > 0, efforts };
}

/** How long Pi has to answer its first command before its session is given up. */
const START_TIMEOUT_MS = 30_000;

/** How long a stop waits for Pi to settle: Pi answers an abort once the turn has ended. */
const ABORT_TIMEOUT_MS = 60_000;

/** The client's bound on a line from Pi, as said. */
const BOUND = boundWords(MAX_PI_LINE_BYTES);

/** A turn's cost is said to the billionth of a dollar, as the Claude backend says it. */
const COST_STEP = 1e9;
const dollars = (value: number) => Math.round(value * COST_STEP) / COST_STEP;

/**
 * How a request waits while a turn runs (`streamingBehavior` of Pi's
 * `prompt`): new work, after the turn in progress ("followUp"); what bears on
 * the work in progress, into it, before the agent's next step ("steer").
 */
const AFTER_THE_TURN = new Set(["pva_run_pipeline", "pva_plan_rerun"]);

export class PiProcessManager implements AgentSessionManager {
  readonly backend = "pi" as const;
  readonly label = "Pi";
  private readonly given: string | undefined;
  private readonly chooser: AgentChooser;
  /** Why the last session did not start, until one does. */
  private startFailure: string | null = null;
  /** The Pi started only to say its models, while it is asked. */
  private asked: PiRpcClient | null = null;
  /** The folder it was refused in before it was started, for what is there. */
  private refusedIn: string | null = null;
  private libraryRoot: string;
  private bus: EventBus;
  private idleTimeoutMs: number;
  private maxProcesses: number;
  private sessions = new Map<string, SessionInstance>();
  private evictionTimer: ReturnType<typeof setInterval> | null = null;
  private evictionScanMs: number;
  private agentExtension: string;
  private gateway: AgentGateway | undefined;
  private readonly turnFiles: TurnFiles;
  /**
   * The model and level the studio chose (ADR-0078). A live Pi keeps its
   * own until its unit's next session: Pi's set_model and
   * set_thinking_level would also write them as the operator's own Pi
   * defaults (its settings file), which the gateway does not touch.
   */
  readonly runChoice: RunChoiceKeeper;

  constructor(options: ProcessManagerOptions) {
    this.libraryRoot = options.libraryRoot;
    this.gateway = options.gateway;
    this.bus = options.bus;
    this.turnFiles = options.turnFiles ?? NO_TURN_FILES;
    // `pi` is frequently a shell function or a bun-installed script rather than
    // a binary on PATH, and spawn() does not consult the shell — so spawning
    // the bare name failed with ENOENT. Resolve it, and let an operator
    // override.
    this.given = options.piCommand ?? process.env.AVG_PI_COMMAND;
    const given = this.given;
    this.chooser = new AgentChooser(() => choosePi(piCandidates(given), options.versionOf), options.rechooseMs);
    this.agentExtension = options.agentExtension ?? process.env.AVG_AGENT_EXTENSION ?? resolveAgentExtension();
    this.idleTimeoutMs = options.idleTimeoutMs ?? 300_000; // 5 minutes
    this.maxProcesses = options.maxProcesses ?? 4;
    this.evictionScanMs = options.evictionScanMs ?? 60_000; // 1 minute
    this.runChoice = new RunChoiceKeeper("pi", "next-session", null, options.askModels ?? (() => this.askModels()));
  }

  /**
   * What Pi can run, asked of a Pi started only for the question
   * (PI_MODELS_ARGUMENTS): its `get_available_models`, and its `get_state`
   * for the model it runs when none is chosen. No login is needed to ask,
   * and no prompt is sent. A live session is not asked: what it runs may be
   * the studio's choice, not Pi's default.
   */
  private async askModels(): Promise<ModelsSaid> {
    const choice = await this.choosing();
    const pi = choice.chosen;
    if (!pi) return { reason: choice.unavailable ?? "No Pi can be driven." };
    const client = new PiRpcClient({
      piCommand: pi.command,
      piArgs: [...pi.prefix, ...PI_MODELS_ARGUMENTS],
      cwd: this.libraryRoot,
      defaultTimeoutMs: START_TIMEOUT_MS,
    });
    this.asked = client;
    try {
      await client.connect();
      const state = await client.request({ type: "get_state" }, START_TIMEOUT_MS) as { model?: PiModel | null } | undefined;
      const listed = await client.request({ type: "get_available_models" }, START_TIMEOUT_MS) as { models?: unknown } | undefined;
      if (!Array.isArray(listed?.models)) return { reason: "Pi answered get_available_models without a list of models." };
      const defaultId = piModelId(state?.model);
      return { models: (listed.models as PiModel[]).map((model) => piModel(model, defaultId)).filter((model): model is AgentModel => model !== null) };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const said = client.lastStderr;
      return { reason: `Pi (${pi.name}) did not say its models: ${reason}${said && !reason.includes(said) ? `; Pi said last on stderr: ${said}` : ""}` };
    } finally {
      this.asked = null;
      await client.shutdown().catch(() => {});
    }
  }

  /**
   * Chooses the Pi this manager starts, without holding the event loop: each
   * Pi found is asked its version, and one older than LEAST_PI_VERSION is
   * passed over (pi-choice.ts). Begun by start(), or by the first question
   * that needs it; kept once it found a Pi, made again a short while after
   * it found none (AgentChooser).
   */
  choosing(): Promise<PiChoice> {
    return this.chooser.choose();
  }

  /**
   * Why no Pi can be driven (which were found, their versions, the least
   * needed), or null: null too while the first choice is being made, since a
   * session waits for it. A choice made again says the one before until it
   * settles.
   */
  get unavailable(): string | null {
    return this.chooser.last?.unavailable ?? null;
  }

  /**
   * Health, as GET /health says it: unknown while the Pi is first chosen and
   * until its models are known; down with why no Pi can be used, or why the
   * last session did not start; degraded when the Pi found has no model it
   * can run (no provider's key and no login, #308); else which Pi, its
   * version, the sessions live, and when its models were asked. It only reads
   * what is held and starts no process, since the route takes no token: Pi is
   * asked at the gateway's start, and again by the models route and a
   * session's start once the answer is old (RunChoiceKeeper).
   */
  health(): Pick<ComponentHealth, "status" | "detail"> {
    const last = this.chooser.held;
    if (!last) return { status: "unknown", detail: "Choosing which Pi to start: each one found is asked its version." };
    const { chosen, unavailable } = last;
    if (!chosen) return { status: "down", detail: unavailable ?? "No Pi can be driven." };
    if (this.refusedIn !== null) this.askFolderAgain(this.refusedIn);
    // A refusal's words are the gateway's own; what Pi printed is not said here.
    if (this.startFailure) return { status: "down", detail: `The last Pi session did not start: ${this.refusedIn !== null ? this.startFailure : "the unit's session says why."}` };
    const n = this.activeSessions;
    const which = `Pi ${chosen.version ?? "(version unknown)"} (${chosen.name})`;
    const live = `${which}: ${n} live session${n === 1 ? "" : "s"}`;
    if (n > 0) return { status: "ready", detail: live };
    const said = this.runChoice.last;
    if (!said) return { status: "unknown", detail: `${which}: which models it can run is not known yet.` };
    if (!said.known) return { status: "unknown", detail: `${which}: which models it can run is not known yet: Pi was asked and did not say. GET /api/agent/models says why.` };
    if (said.models.length === 0) {
      return { status: "degraded", detail: `${which} was found, but it had no model to converse with when asked at ${said.askedAt}: no provider's key is set and Pi is not logged in to one. ` +
        "Run `pi` as the user who runs the gateway and log in with /login, or start the gateway with a provider's key in its environment." };
    }
    return { status: "ready", detail: `${live}; ${said.models.length} model${said.models.length === 1 ? "" : "s"} it can run, asked at ${said.askedAt}` };
  }

  /** When Pi last said its models, or, with none to ask, when it was last looked for. */
  get askedAt(): string | null {
    return this.runChoice.last?.askedAt ?? this.chooser.heldAt;
  }

  /** What refused the last start may be gone, or be another file by now. */
  private askFolderAgain(folder: string): void {
    try {
      holdStartFolder("Pi", folder);
      this.startFailure = null;
      this.refusedIn = null;
    } catch (error) {
      this.startFailure = error instanceof Error ? error.message : String(error);
    }
  }

  /** Start the idle eviction scanner, choose the Pi, and ask it its models once: a gateway's start is a person's act. */
  start(): void {
    const chosen = this.choosing();
    if (!this.evictionTimer) this.evictionTimer = setInterval(() => this.evictIdle(), this.evictionScanMs);
    // Not after a stop, nor when there is no Pi to ask.
    void chosen.then((choice) => { if (choice.chosen && this.evictionTimer) void this.runChoice.models(); }, () => { /* said where a session is asked for */ });
  }

  /** Stop the eviction scanner and shut down all sessions. */
  async stop(): Promise<void> {
    if (this.evictionTimer) {
      clearInterval(this.evictionTimer);
      this.evictionTimer = null;
    }
    await this.asked?.shutdown().catch(() => { /* ignore */ });

    const sessions = [...this.sessions.values()];
    this.sessions.clear();

    for (const session of sessions) {
      const gone = session.client.shutdown().catch(() => { /* ignore */ });
      session.turns.close(gone);
      await gone;
    }
  }

  /**
   * Get or create a Pi session for an episode.
   * Returns an existing session if one exists, otherwise spawns a new one.
   */
  async session(episodeSlug: string): Promise<SessionHandle> {
    // Check for existing session
    const existing = this.sessions.get(episodeSlug);
    if (existing && existing.client.currentState === "connected") {
      existing.touch();
      return this.wrapHandle(existing);
    }

    const choice = await this.choosing();
    const pi = choice.chosen;
    if (!pi) throw new Error(choice.unavailable ?? "No Pi can be driven.");
    // What /health says of its models is asked again here, when it is old; the session does not wait for it.
    void this.runChoice.models();

    // Evict dead sessions
    if (existing) {
      await existing.client.shutdown().catch(() => {});
      this.sessions.delete(episodeSlug);
    }

    // Enforce max processes
    if (this.sessions.size >= this.maxProcesses) {
      await this.evictOne();
    }

    // Spawn new Pi process
    // Layout 2: an episode is not `<library>/<channel>/<series>/<episode>`.
    // Joining that by hand pointed Pi at a directory that does not exist.
    const [channel, series, episode] = episodeSlug.split("/");
    const sessionDir = channel && series && episode
      ? episodePath(this.libraryRoot, channel, series, episode)
      : `${this.libraryRoot}/${episodeSlug}`;
    const sessionId = `pi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const { effort } = this.runChoice.choice;
    const client = new PiRpcClient({
      piCommand: pi.command,
      piArgs: [...pi.prefix, ...piArguments({ sessionId, sessionDir, agentExtension: this.agentExtension, model: this.runChoice.model, thinking: effort })],
      cwd: sessionDir,
      unit: episodeSlug,
      // The library this gateway serves, as Claude Code and Codex are given it:
      // its configuration may name it, which Pi does not read.
      env: { ...process.env, AVG_LIBRARY_ROOT: this.libraryRoot },
      defaultTimeoutMs: 30_000,
      ...(this.gateway ? { gateway: this.gateway } : {}),
    });

    const now = new Date().toISOString();
    const identity: SessionIdentity = {
      sessionId,
      episodeSlug,
      pid: null,
      createdAt: now,
      lastActiveAt: now,
    };

    const instance = new SessionInstance(
      episodeSlug,
      identity,
      client,
      Date.now(),
      (type, data) => this.bus.publish(createEvent("pi", type, { backend: "pi", episodeSlug, ...data }, episodeSlug)),
      this.turnFiles.session(episodeSlug),
    );
    instance.choiceVersion = this.runChoice.version;

    // Forward Pi state changes to event bus
    client.on("state", (state: RpcState) => {
      instance.identity.lastActiveAt = new Date().toISOString();
      this.bus.publish(createEvent(
        "pi",
        "state-changed",
        { episodeSlug, sessionId, state },
        episodeSlug,
      ));
    });

    // Forward stderr
    const stderr = (line: string) => this.bus.publish(createEvent(
      "adapter",
      "pi-stderr",
      { episodeSlug, sessionId, line },
      episodeSlug,
    ));
    client.on("stderr", stderr);

    // What Pi does, in the agent's words; an extension's error is said with
    // Pi's diagnostics.
    client.on("event", (event: RpcEvent) => {
      if (event.type === "extension_error") {
        const { extensionPath, event: during, error } = event.data;
        stderr(`An extension failed (${String(extensionPath ?? "unknown")}, on ${String(during ?? "unknown")}): ${String(error ?? "no reason given")}`);
        return;
      }
      instance.touch();
      instance.handle(event);
    });

    // A line over the client's bound was not read: said, and the turn it fell
    // in does not end as if nothing had happened.
    client.on("dropped", (bytes: number) => {
      stderr(`Pi wrote a line of ${bytes} bytes, over the gateway's bound of ${BOUND}; it was not read.`);
      instance.dropped();
    });

    // An extension's dialog was refused by the client (nobody is there to
    // answer it): said where Pi's diagnostics go, so it is not silent.
    // A notice (an extension's boot error or warning, as often as not) is
    // said there too.
    client.on("ui-request", (request: PiUiRequest) => {
      if (request.dialog) stderr(`An extension asked "${request.title ?? request.method}" (${request.method}); refused: nobody is there to answer it.`);
      else if (request.method === "notify") stderr(`An extension says (${request.notifyType ?? "info"}): ${request.message ?? ""}`);
    });

    // Pi went away on its own: the session is gone, and a turn in progress
    // with it.
    client.on("exit", (exit: PiExit) => {
      if (this.sessions.get(episodeSlug) !== instance) return;
      this.sessions.delete(episodeSlug);
      instance.ended(exit);
      instance.turns.close();
      this.bus.publish(createEvent("pi", "session-closed", { backend: "pi", episodeSlug, sessionId }, episodeSlug));
    });

    // Pi answers its first command once it has started, with its extensions
    // loaded; a Pi that cannot start (no model, a broken extension) exits
    // instead, and says why on stderr.
    try {
      await client.connect();
      instance.identity.pid = client.processPid;
      const state = await client.request({ type: "get_state" }, START_TIMEOUT_MS) as { sessionId?: unknown; model?: PiModel | null; thinkingLevel?: unknown } | undefined;
      instance.piSessionId = typeof state?.sessionId === "string" ? state.sessionId : null;
      // What it runs, as Pi says it at its start: the model and level it took (a level Pi clamps is said clamped).
      instance.said = { model: piModelId(state?.model), effort: typeof state?.thinkingLevel === "string" ? state.thinkingLevel : null };
    } catch (err) {
      // A Pi that exited says why in the error already; one that never
      // answered (a time-out) is given up with what it said last on stderr.
      const reason = err instanceof Error ? err.message : String(err);
      const said = client.lastStderr;
      await client.shutdown().catch(() => {});
      this.refusedIn = null;
      // refused before it was started, in the gateway's own words
      if (err instanceof GatewayError) {
        this.startFailure = reason;
        this.refusedIn = sessionDir;
        throw err;
      }
      this.startFailure = `Pi did not start: ${reason}${said && !reason.includes(said) ? `; Pi said last on stderr: ${said}` : ""}`;
      throw new Error(this.startFailure);
    }
    this.startFailure = null;
    this.refusedIn = null;

    this.sessions.set(episodeSlug, instance);

    this.bus.publish(createEvent(
      "pi",
      "session-created",
      { backend: "pi", episodeSlug, sessionId, pid: instance.identity.pid },
      episodeSlug,
    ));

    return this.wrapHandle(instance);
  }

  /** Get an existing session handle (does not create). */
  get(episodeSlug: string): SessionHandle | null {
    const instance = this.sessions.get(episodeSlug);
    if (instance && instance.client.currentState === "connected") {
      instance.touch();
      return this.wrapHandle(instance);
    }
    return null;
  }

  /** A connected session and whether a turn is in progress in it, without touching it. */
  peek(episodeSlug: string): LiveSessionView | null {
    const instance = this.sessions.get(episodeSlug);
    if (!instance || instance.client.currentState !== "connected") return null;
    const runs: SessionRuns = { ...instance.said, choice: this.runChoice.sessionChoice(instance.choiceVersion) };
    return { identity: { ...instance.identity }, working: instance.busy, runs };
  }

  /** List all active session identities. */
  listSessions(): SessionIdentity[] {
    return [...this.sessions.values()]
      .filter((s) => s.client.currentState === "connected")
      .map((s) => ({ ...s.identity }));
  }

  /** Shut down a specific episode session. */
  async shutdownSession(episodeSlug: string): Promise<void> {
    const instance = this.sessions.get(episodeSlug);
    if (!instance) return;

    this.sessions.delete(episodeSlug);
    const gone = instance.client.shutdown().catch(() => {});
    instance.turns.close(gone);
    await gone;

    this.bus.publish(createEvent(
      "pi",
      "session-closed",
      { backend: "pi", episodeSlug, sessionId: instance.identity.sessionId },
      episodeSlug,
    ));
  }

  /** Number of active sessions. */
  get activeSessions(): number {
    return [...this.sessions.values()].filter((s) => s.client.currentState === "connected").length;
  }

  // ── Internals ─────────────────────────────────────────────────────────

  private wrapHandle(instance: SessionInstance): SessionHandle {
    const words = (method: string, params: Record<string, unknown>) =>
      turnFor(instance.episodeSlug, method, params, turnContext(this.libraryRoot, instance.episodeSlug));
    return {
      identity: { ...instance.identity },
      request: async (method, params = {}) => {
        instance.touch();
        if (method === "pva_version" || method === "health") {
          const state = await instance.client.request({ type: "get_state" }) as Record<string, unknown> | undefined;
          return {
            backend: "pi",
            sessionId: instance.identity.sessionId,
            piSessionId: instance.piSessionId,
            busy: instance.busy,
            streaming: state?.isStreaming === true,
          };
        }
        if (method === "pva_cancel") {
          const stopped = await instance.stop();
          return { cancelled: true, stopped, sessionId: instance.identity.sessionId };
        }
        const text = words(method, params);
        if (!text) throw new Error(`The Pi session takes no "${method}" request`);
        await instance.send(text, method, AFTER_THE_TURN.has(method) ? "followUp" : "steer", typeof params.answers === "string" ? params.answers : undefined);
        return { accepted: true, sessionId: instance.identity.sessionId, piSessionId: instance.piSessionId };
      },
      notify: (method, params = {}) => {
        // Review activity is not turned into a turn here: under Pi the studio
        // extension hears it over the gateway's WebSocket and starts the turn
        // itself. Doing both would ask the agent twice.
        const text = method === "pva_review_added" ? null : words(method, params);
        if (text && instance.client.currentState === "connected") {
          void instance.send(text, method, AFTER_THE_TURN.has(method) ? "followUp" : "steer").catch(() => {});
        }
      },
      onEvent(type, handler) {
        let subs = instance.eventSubscriptions.get(type);
        if (!subs) {
          subs = [];
          instance.eventSubscriptions.set(type, subs);
        }
        subs.push(handler);
        return () => {
          const idx = subs!.indexOf(handler);
          if (idx >= 0) subs!.splice(idx, 1);
        };
      },
      shutdown: () => this.shutdownSession(instance.episodeSlug),
      isAlive: () => instance.client.currentState === "connected",
    };
  }

  private evictIdle(): void {
    const now = Date.now();
    const threshold = this.idleTimeoutMs;

    for (const [episodeSlug, instance] of this.sessions) {
      if (!instance.busy && now - instance.lastActive > threshold) {
        this.shutdownSession(episodeSlug);
      }
    }
  }

  private async evictOne(): Promise<void> {
    // Evict the least recently active session
    let oldestSlug: string | null = null;
    let oldestTime = Infinity;

    for (const [slug, instance] of this.sessions) {
      if (instance.busy) continue;
      if (instance.lastActive < oldestTime) {
        oldestTime = instance.lastActive;
        oldestSlug = slug;
      }
    }

    if (oldestSlug) {
      await this.shutdownSession(oldestSlug);
    }
  }
}

// ── A unit's session with Pi ────────────────────────────────────────────────

/** What one stretch of Pi's work, from its first event to `agent_settled`, came to. */
interface Run {
  /** Pi said it worked: an agent_start, or something said or done. */
  seen: boolean;
  /** The model's error that ended its last run, when one did. */
  error: string | null;
  /** The last run was aborted. */
  aborted: boolean;
  /** What its messages cost, by their usage. */
  cost: number;
  /** The model's round trips (`turn_end`). */
  turns: number;
  /** Lines Pi wrote over the client's bound, not read: what they said is not known. */
  dropped: number;
}

/** What the sender of a message a stop dropped is told. */
const NOT_SENT = "Not sent: the turn was stopped before Pi could take this message.";

const freshRun = (): Run => ({ seen: false, error: null, aborted: false, cost: 0, turns: 0, dropped: 0 });

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

/** What a message cost, by its usage (`usage.cost.total`), 0 when it does not say. */
function costOf(message: Record<string, unknown>): number {
  const total = record(record(message.usage)?.cost)?.total;
  return typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : 0;
}

class SessionInstance {
  episodeSlug: string;
  identity: SessionIdentity;
  client: PiRpcClient;
  eventSubscriptions = new Map<string, Array<(data: Record<string, unknown>) => void>>();
  lastActive: number;
  /** Pi's own id of its session, from its first `get_state`. */
  piSessionId: string | null = null;
  /** The version of the studio's choice it was started with (RunChoiceKeeper). */
  choiceVersion = 0;
  /** The model (`provider/id`) and thinking level it said it runs at its start. */
  said: { model: string | null; effort: string | null } = { model: null, effort: null };
  /**
   * Sends Pi took whose turn has not ended. Pi settles once it has nothing
   * left to do, steered and followed-up messages included, so a settle ends
   * them all. What Pi says or does with none counted is a turn all the same
   * (one the studio extension started, on review activity): it counts one.
   */
  private pending = 0;
  /** A stop was asked of the turn in progress: its settle ends it as cancelled. */
  private stopping = false;
  /** Sends Pi has not answered yet: the unit's files are being noted, or the prompt is on its way. */
  private handing = 0;
  /** Stops asked so far: a message not written yet when one is asked is not written. */
  private stops = 0;
  private run: Run = freshRun();
  /** One prompt at a time; a stop drops those still waiting to be written. */
  private readonly handOver = new OneAtATime(NOT_SENT);
  /** What the session's messages cost since Pi started: the running total. */
  private total = 0;

  constructor(
    episodeSlug: string,
    identity: SessionIdentity,
    client: PiRpcClient,
    lastActive: number,
    private readonly publish: (type: string, data: Record<string, unknown>) => void,
    readonly turns: UnitTurns,
  ) {
    this.episodeSlug = episodeSlug;
    this.identity = identity;
    this.client = client;
    this.lastActive = lastActive;
  }

  touch(): void {
    this.lastActive = Date.now();
    this.identity.lastActiveAt = new Date().toISOString();
  }

  /** A turn is in progress, waits for one to end, or is being handed to Pi. */
  get busy(): boolean {
    return this.pending > 0 || this.handing > 0;
  }

  /** Pi has nothing of the unit's left to do: what it wrote is recorded. */
  private done(): void {
    if (!this.busy) this.turns.end();
  }

  /**
   * Hands Pi the words of a turn; `answers` names the person's message it
   * answers. The turn is counted, and its start said, when Pi's answer is
   * read and before any event Pi wrote after it. A refusal throws with Pi's
   * reason and counts nothing.
   */
  async send(text: string, origin: string, behavior: "steer" | "followUp", answers?: string): Promise<void> {
    this.touch();
    // One prompt at a time: Pi reads its input lines concurrently and asks
    // whether a run is streaming before a prompt's asynchronous preflight, so
    // a second prompt written inside that window is answered `success: true`,
    // never run, and settles at once while the first runs. The next prompt is
    // written once Pi has answered the one before; by then the run it started
    // is streaming, and `streamingBehavior` says how the next one waits (Pi
    // reads it only while a run streams).
    // A stop drops what is still waiting to be written: it would run after
    // the person stopped.
    await this.handOver.run(async () => {
      this.handing += 1;
      try {
        // The unit's files are noted as they are before Pi has the words (ADR-0090).
        const { stops } = this;
        await this.turns.begin();
        if (this.stops !== stops) throw new Error(NOT_SENT);
        await this.client.request({ type: "prompt", message: text, streamingBehavior: behavior }, undefined, (response) => {
          if (!response.success) return;
          this.pending += 1;
          this.emit("agent_start", { origin, ...(answers ? { answers } : {}) });
        });
        await this.idleCheck();
      } finally {
        this.handing -= 1;
        this.done();
      }
    });
  }

  /**
   * Pi may take a prompt and start no run (an extension's command, an
   * `input` handler that handles it), and then nothing settles. Asked after
   * the prompt's answer: a run it started streams by then, and one that has
   * already ended settled before the answer to this. Pi idle with a send not
   * ended ends the turn.
   */
  private async idleCheck(): Promise<void> {
    let state: Record<string, unknown> | null;
    try {
      state = record(await this.client.request({ type: "get_state" }));
    } catch {
      return;
    }
    if (state?.isStreaming === false && this.pending > 0) this.settle();
  }

  /** Asks Pi to abort the turn in progress; says whether there was one. */
  async stop(): Promise<boolean> {
    this.handOver.drop();
    this.stops += 1;
    const working = this.busy;
    if (working) this.stopping = true;
    try {
      await this.client.request({ type: "abort" }, ABORT_TIMEOUT_MS);
      // Pi answers an abort once it is idle, after its settle. A turn still
      // open here is one Pi is not running (it took a message and started no
      // run): the stop ends it, as cancelled. An abort Pi refused or never
      // answered ends nothing: Pi may still be running, and the stop fails.
      if (this.pending > 0) this.settle();
    } finally {
      // A stop still standing found nothing to end, and must not end the next turn.
      this.stopping = false;
    }
    return working;
  }

  /** Pi went away: a turn in progress ends with the reason. */
  ended(exit: PiExit): void {
    if (this.pending === 0) return;
    this.pending = 0;
    this.done();
    this.stopping = false;
    this.run = freshRun();
    const how = exit.signal ? `signal ${exit.signal}` : `code ${exit.code}`;
    this.emit("agent_error", { error: `Pi exited during the turn (${how})${exit.said ? `: ${exit.said}` : ""}` });
  }

  emit(type: string, data: Record<string, unknown>): void {
    for (const handler of this.eventSubscriptions.get(type) ?? []) {
      try { handler(data); } catch { /* a subscriber's problem */ }
    }
    this.publish(type, data);
  }

  /** A line of Pi's was over the bound and not read: the run's end says so. */
  dropped(): void {
    this.run.dropped += 1;
  }

  /** The agent says or does something: a turn is open, whatever was counted. */
  private speaking(): void {
    this.run.seen = true;
    if (this.pending > 0) return;
    this.pending = 1;
    // A run Pi began by itself: the unit's files are noted as it is heard, before the model has answered.
    void this.turns.begin();
  }

  /** One of Pi's events (docs/rpc.md, "Events"), read for what the record keeps. */
  handle(event: RpcEvent): void {
    const data = event.data;
    switch (event.type) {
      case "agent_start":
        // A run's outcome is its last one's: a retry follows an error.
        this.speaking();
        this.run.error = null;
        this.run.aborted = false;
        return;
      case "turn_end":
        this.run.turns += 1;
        return;
      case "message_end": {
        const message = record(data.message);
        if (!message) return;
        const cost = costOf(message);
        this.run.cost += cost;
        this.total += cost;
        if (message.role !== "assistant") return;
        this.speaking();
        if (message.stopReason === "error") {
          this.run.error = typeof message.errorMessage === "string" && message.errorMessage.trim() ? message.errorMessage : "the model answered with an error";
        } else if (message.stopReason === "aborted") {
          this.run.aborted = true;
        }
        const content = Array.isArray(message.content) ? message.content : [];
        for (const block of content) {
          const part = record(block);
          if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
            this.emit("message_end", { text: part.text, subagent: false });
          }
        }
        return;
      }
      case "tool_execution_start": {
        this.speaking();
        if (typeof data.toolName === "string" && typeof data.toolCallId === "string") {
          this.emit("tool_execution_start", { toolName: data.toolName, toolUseId: data.toolCallId });
        }
        return;
      }
      case "tool_execution_end": {
        this.speaking();
        if (typeof data.toolCallId === "string") {
          this.emit("tool_execution_end", { toolUseId: data.toolCallId, isError: data.isError === true });
        }
        return;
      }
      case "agent_settled":
        this.settle();
        return;
      default:
        return;
    }
  }

  /** Pi has nothing left to do: every send it took has ended, as the last run did. */
  private settle(): void {
    const run = this.run;
    const counted = this.pending > 0;
    this.run = freshRun();
    if (!counted && !run.seen) return;
    this.pending = 0;
    this.done();
    const spent = { costUsd: dollars(this.total), turnCostUsd: dollars(run.cost), turns: run.turns, queued: 0 };
    if (this.stopping || run.aborted) {
      this.stopping = false;
      this.emit("agent_cancelled", spent);
      return;
    }
    const unread = unreadWords("Pi", run.dropped, MAX_PI_LINE_BYTES);
    if (run.error !== null || unread !== null) {
      const error = [run.error, unread].filter((part): part is string => part !== null).join(" ");
      this.emit("agent_end", { isError: true, subtype: "error", error, ...spent });
      return;
    }
    this.emit("agent_end", { isError: false, subtype: "success", ...spent });
  }
}
