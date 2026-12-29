// ---------------------------------------------------------------------------
// Codex agent sessions (`codex app-server`, ADR-0076)
// ---------------------------------------------------------------------------
// The third backend behind AgentSessionManager (AVG_AGENT_BACKEND=codex).
// Each unit gets one long-lived `codex app-server` process, driven over its
// JSON-RPC on stdio (codex-client.ts), with one thread: what the studio asks
// becomes the words of a turn (turnFor, as for Pi and Claude); a message
// while a turn runs goes into it (`turn/steer`), new work (a production
// prompt, a rerun) is held by the gateway until the turn ends, then starts
// its own (`turn/start`); a stop is `turn/interrupt`.
//
// Sergio's tools are the `pva` MCP server the Claude backend gives, named on
// Codex's command line (`-c mcp_servers.pva.*`), approved for every call; its
// skills are the plugin's folder, given with `skills/extraRoots/set`. Nothing
// is written to any Codex configuration file: the operator's own CODEX_HOME
// (or AVG_CODEX_HOME) is read as it is, login included. A turn runs
// unattended: approvals never asked (`approvalPolicy: "never"`), the model's
// own shell and edits held to the unit's folder and the temporary folders,
// with no network (`workspaceWrite`), and a request of Codex's that asks a
// person something is refused at once.
//
// What a session does goes to the event bus on the "pi" channel in the words
// the other backends use (ADR-0064, ADR-0075), each with backend: "codex".
// Codex says what a turn used in tokens, never in money: a turn's end says
// `costKnown: false` and its tokens.
// ---------------------------------------------------------------------------

import { GatewayError } from "../errors/index.js";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ownRuntime } from "@av/start-environment/runtime";
import { makeEngineFolder } from "@studio/contracts/src/engine-folder.mjs";
import { LOCKS_DIR, RENDER_CACHES } from "@studio/contracts/src/engine-records.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { createEvent, type EventBus, type EventSubscriber } from "../events/bus.js";
import type { ComponentHealth } from "../health/index.js";
import type { AgentSessionManager, LiveSessionView } from "./agent-sessions.js";
import { AgentChooser, askVersionOrSilence, VERSION_TIMEOUT_MS, type AgentChoice, type AgentCommandLine, type AgentVersionProbe } from "./agent-choice.js";
import { INHERITED_SESSION_ENV, resolveRepoRoot, reviewTurn } from "./claude-manager.js";
import { holdStartFolder } from "./start-folder.js";
import { piSpawnEnv, type AgentGateway } from "./client.js";
import { chooseCodex, codexCandidates } from "./codex-choice.js";
import { CodexClient, CodexRequestError, type CodexExit, type CodexServerRequest } from "./codex-client.js";
import { boundWords, MAX_LINE_BYTES, unreadWords } from "./lines.js";
import { OneAtATime } from "./one-at-a-time.js";
import type { SessionHandle, SessionIdentity } from "./process-manager.js";
import { turnContext, turnFor } from "./turns.js";
import { NO_TURN_FILES, type TurnFiles, type UnitTurns } from "./turn-files.js";
import { modelNamed, RunChoiceKeeper, type AgentModel, type ModelsSaid, type SessionRuns } from "./run-choice.js";

export interface CodexManagerOptions {
  /** The library the gateway serves. */
  libraryRoot: string;
  bus: EventBus;
  /** The Codex to start (AVG_CODEX_COMMAND); found when omitted. */
  codexCommand?: string;
  /** The CODEX_HOME Codex reads (AVG_CODEX_HOME); the operator's own when omitted. */
  codexHome?: string;
  /** How a Codex found is asked its version; `codex --version` when omitted. Injected by tests. */
  versionOf?: AgentVersionProbe;
  /** Repository root: where `bin/sergio` and `plugin/skills` are. Resolved when omitted. */
  repoRoot?: string;
  /** The environment sessions are made from; this process's when omitted. */
  env?: NodeJS.ProcessEnv;
  idleTimeoutMs?: number;
  maxProcesses?: number;
  evictionScanMs?: number;
  /** This gateway's address and token, handed to each session and its pva server. */
  gateway?: AgentGateway;
  /** How long a stop waits for Codex to answer turn/interrupt (60 s). */
  interruptTimeoutMs?: number;
  /** How long a Codex that said it is not logged in is believed before it is asked again (10 s). */
  loginRecheckMs?: number;
  /** How long a choice that found no Codex to drive is kept before it is made again (RECHOOSE_MS). */
  rechooseMs?: number;
  /** Told when a unit's agent begins to work and when it is done (turn-files.ts); nothing is recorded without it. */
  turnFiles?: TurnFiles;
}

/** How long Codex has to answer a request of a session's start (thread/start waits for the pva server). */
const START_TIMEOUT_MS = 60_000;
/** How long a stop waits: Codex answers turn/interrupt once the turn has ended. */
const INTERRUPT_TIMEOUT_MS = 60_000;
/** How long a Codex that said it is not logged in is believed before it is asked again. */
const LOGIN_RECHECK_MS = 10_000;

/** The notifications of every streamed word and byte: a turn is read whole (ADR-0064), so Codex is asked not to send them. */
export const DELTAS = [
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/textDelta",
  "item/commandExecution/outputDelta",
  "item/commandExecution/terminalInteraction",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "item/mcpToolCall/progress",
  "command/exec/outputDelta",
  "process/outputDelta",
  "thread/sample/textDelta",
  "turn/diff/updated",
];

/** New work, held until the turn in progress ends: as Pi's `followUp`. */
const AFTER_THE_TURN = new Set(["pva_run_pipeline", "pva_plan_rerun"]);

/** What a sender dropped by a stop is told. */
const NOT_SENT = "Not sent: the turn was stopped before Codex could take this message.";

/**
 * How long Codex lets one call of a pva tool run (`tool_timeout_sec`; 300 s
 * when not given, shorter than a render). Two days: above the longest bound
 * a tool keeps itself, a rented machine's life (a day, studio/agent's
 * RENTED_MAX_SECONDS) with the hour a run may wait for a machine's lock
 * (BLENDER_LOCK_WAIT_SECONDS) and the waits to stop and delete it. Codex's
 * time-out is never the one that ends a tool: each tool has its own, and a
 * stop is the person's. A paid call cut off by Codex would end as failed
 * while it still ran, and the model might call it again.
 */
export const PVA_TOOL_TIMEOUT_SEC = 2 * 86_400;

/**
 * The pva server's command, as the Claude backend gives it: this runtime,
 * `bin/sergio mcp`. The agent starts it, in the library, and may start it again
 * in the middle of a session: the command itself says that no settings and no
 * environment of a folder are read (ADR-0114).
 */
export function pvaServer(repoRoot: string): { command: string; args: string[] } {
  return ownRuntime([join(repoRoot, "bin", "sergio"), "mcp"]);
}

/**
 * Codex's arguments for a unit's session, after the command that starts it:
 * the app-server on stdio, and the `pva` server given on the command line
 * (never written to a config file): its command, its folder (the library),
 * the variables of Codex's environment it is handed by name (their values
 * stay off the command line), every tool approved, required, so that a
 * server that does not start fails the thread rather than leave it without
 * Sergio's tools, and a time-out no tool reaches (PVA_TOOL_TIMEOUT_SEC). And
 * what its own commands and edits may write (`PERMISSIONS`): the unit's folder,
 * which is the thread's, and /tmp and $TMPDIR, with no network, and nothing in
 * the folders that are the engine's. It is given here, where a thread that is
 * resumed takes it too, and no request then gives a sandbox, which would win.
 */
export function codexArguments({ repoRoot, libraryRoot, envNames }: { repoRoot: string; libraryRoot: string; envNames: string[] }): string[] {
  const pva = pvaServer(repoRoot);
  const set = (key: string, value: unknown) => ["-c", `mcp_servers.pva.${key}=${JSON.stringify(value)}`];
  return [
    "app-server",
    ...set("command", pva.command),
    ...set("args", pva.args),
    ...set("cwd", libraryRoot),
    ...set("env_vars", envNames),
    ...set("default_tools_approval_mode", "approve"),
    ...set("required", true),
    ...set("tool_timeout_sec", PVA_TOOL_TIMEOUT_SEC),
    // An inline table of TOML: Codex reads the value as that, and not as JSON.
    "-c", `default_permissions=${JSON.stringify(PERMISSIONS)}`,
    "-c", `permissions.${PERMISSIONS}={extends=":workspace",filesystem={":workspace_roots"={${ENGINES_FOLDERS.map((folder) => `${JSON.stringify(folder)}="read"`).join(",")}}},network={enabled=false}}`,
  ];
}

/** The permission profile the gateway's Codex runs under, in Codex's configuration. */
const PERMISSIONS = "sergio-unit";
/**
 * What of a unit's folder Codex's own commands and edits only read (ADR-0117):
 * the engine's locks, its notes on the cuts and the sections, and what is kept
 * of an episode's renders.
 */
const ENGINES_FOLDERS = [LOCKS_DIR, ".cut", ...Object.values(RENDER_CACHES)];

/**
 * Each of those there, a folder, before a turn's commands run. One that is not
 * is held all the same, by a file Codex puts at its name for as long as a
 * command runs: which the engine, at work beside it, would find in its way.
 * One that cannot be made, or is a link, is left as it is, and said.
 */
async function makeEnginesFolders(folder: string, warn: (line: string) => void): Promise<void> {
  for (const place of ENGINES_FOLDERS) {
    await makeEngineFolder(folder, ...place.split("/")).catch((error: unknown) => warn(`${place} could not be made before the turn: ${error instanceof Error ? error.message : String(error)}`));
  }
}

/** What the gateway gives the pva server, against which the configuration Codex runs with is read. */
export interface PvaGiven {
  command: string;
  args: string[];
  cwd: string;
  /** The variables handed to it by name. */
  envNames: string[];
}

/**
 * What in the configuration Codex says it runs with (`config/read`) changes
 * the pva server the gateway gives it, each with the file that says it; null
 * when nothing does. The command line's `-c` wins over the operator's
 * config.toml for what it sets, but not for what it leaves out: the server
 * turned off, some of its tools turned off or the others left out, a call
 * that asks for approval (which nobody answers), or variables of its own
 * that would point it at another library or gateway. What the command line
 * sets is read too, should another layer ever win over it.
 */
export function pvaConfigProblems(read: unknown, given: PvaGiven): string | null {
  const config = record(record(read)?.config);
  const origins = record(record(read)?.origins) ?? {};
  const where = (key: string): string => {
    const files = new Set<string>();
    for (const [path, origin] of Object.entries(origins)) {
      if (path !== `mcp_servers.pva.${key}` && !path.startsWith(`mcp_servers.pva.${key}.`)) continue;
      const name = record(record(origin)?.name);
      files.add(str(name?.file) ?? (name?.type === "sessionFlags" ? "the command line" : String(name?.type ?? "a layer of Codex's configuration")));
    }
    return files.size ? ` (in ${[...files].join(", ")})` : "";
  };
  const pva = record(record(config?.mcp_servers)?.pva);
  if (!pva) return "Codex's configuration has no pva server: Codex did not take the one the gateway gives it on the command line.";
  const problems: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (pva.enabled === false) problems.push(`mcp_servers.pva.enabled is false${where("enabled")}`);
  const disabled = Array.isArray(pva.disabled_tools) ? pva.disabled_tools.map(String) : [];
  if (disabled.length) problems.push(`mcp_servers.pva.disabled_tools turns off ${disabled.join(", ")}${where("disabled_tools")}`);
  if (Array.isArray(pva.enabled_tools)) problems.push(`mcp_servers.pva.enabled_tools keeps only ${pva.enabled_tools.map(String).join(", ") || "no tool"}${where("enabled_tools")}`);
  for (const [tool, settings] of Object.entries(record(pva.tools) ?? {})) {
    const mode = record(settings)?.approval_mode;
    if (mode !== undefined && mode !== null && mode !== "approve") problems.push(`mcp_servers.pva.tools.${tool}.approval_mode is ${JSON.stringify(mode)}, so its calls would be refused${where(`tools.${tool}`)}`);
  }
  const env = Object.keys(record(pva.env) ?? {}).filter((name) => given.envNames.includes(name));
  if (env.length) problems.push(`mcp_servers.pva.env sets ${env.join(", ")}, which the gateway hands it${where("env")}`);
  if (pva.command !== given.command) problems.push(`mcp_servers.pva.command is ${JSON.stringify(pva.command)}, not ${JSON.stringify(given.command)}${where("command")}`);
  if (!same(pva.args, given.args)) problems.push(`mcp_servers.pva.args is ${JSON.stringify(pva.args)}${where("args")}`);
  if (pva.cwd !== given.cwd) problems.push(`mcp_servers.pva.cwd is ${JSON.stringify(pva.cwd)}, not the library${where("cwd")}`);
  if (pva.default_tools_approval_mode !== "approve") problems.push(`mcp_servers.pva.default_tools_approval_mode is ${JSON.stringify(pva.default_tools_approval_mode)}${where("default_tools_approval_mode")}`);
  if (pva.required !== true) problems.push(`mcp_servers.pva.required is not true${where("required")}`);
  if (!(typeof pva.tool_timeout_sec === "number" && pva.tool_timeout_sec >= PVA_TOOL_TIMEOUT_SEC)) problems.push(`mcp_servers.pva.tool_timeout_sec is ${JSON.stringify(pva.tool_timeout_sec ?? null)}, under the ${PVA_TOOL_TIMEOUT_SEC} s the gateway gives${where("tool_timeout_sec")}`);
  if (!problems.length) return null;
  return `Codex's configuration changes the pva server the gateway gives it: ${problems.join("; ")}. ` +
    "Take that out of the file named, then send the message again; or start the gateway with another AVG_AGENT_BACKEND (pi or claude).";
}

/**
 * The environment a Codex session gets: the one Pi gets (no operator key,
 * headless, this gateway's address and token), without the variables of a
 * Claude Code session the gateway may run in, pointed at the library, at a
 * state folder of the pva server's own, at the checkout's .env (as the
 * Claude backend's), and at AVG_CODEX_HOME when one is named.
 */
export function codexSpawnEnv(
  env: NodeJS.ProcessEnv,
  { gateway, libraryRoot, repoRoot, codexHome, stateDir }: { gateway?: AgentGateway; libraryRoot: string; repoRoot: string; codexHome?: string; stateDir?: string },
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(piSpawnEnv(env, gateway))) {
    if (value !== undefined) out[key] = value;
  }
  for (const key of INHERITED_SESSION_ENV) delete out[key];
  out.AVG_LIBRARY_ROOT = libraryRoot;
  if (stateDir) out.AVG_CLAUDE_STATE_DIR = stateDir;
  if (!out.SERGIO_ENV_FILE && existsSync(join(repoRoot, ".env"))) out.SERGIO_ENV_FILE = join(repoRoot, ".env");
  if (codexHome) out.CODEX_HOME = codexHome;
  return out;
}

/** This gateway as Codex's client names it (`initialize`). */
function clientInfo(): { name: string; title: string; version: string } {
  let version = "0.0.0";
  try {
    version = (createRequire(import.meta.url)("../../package.json") as { version?: string }).version ?? version;
  } catch { /* a name is enough */ }
  return { name: "sergio-gateway", title: "Sergio's gateway", version };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

// ── Models ──────────────────────────────────────────────────────────────────

/** How many pages of `model/list` are read at most. */
const MODEL_PAGES = 20;

/** A model of Codex's (`model/list`'s Model) in the words of GET /api/agent/models; null for one hidden from the picker. */
export function codexModel(model: unknown): AgentModel | null {
  const it = record(model);
  const id = str(it?.id) ?? str(it?.model);
  if (!it || !id || it.hidden === true) return null;
  const efforts = Array.isArray(it.supportedReasoningEfforts)
    ? (it.supportedReasoningEfforts as unknown[]).map((option) => str(record(option)?.reasoningEffort)).filter((level): level is string => level !== null)
    : [];
  return {
    id,
    label: str(it.displayName) ?? id,
    ...(str(it.description) ? { description: str(it.description)! } : {}),
    isDefault: it.isDefault === true,
    takesEffort: efforts.length > 0,
    efforts,
    ...(str(it.defaultReasoningEffort) ? { defaultEffort: str(it.defaultReasoningEffort) } : {}),
  };
}

/** Every page of Codex's `model/list`. */
async function listModels(client: CodexClient): Promise<AgentModel[]> {
  const models: AgentModel[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MODEL_PAGES; page++) {
    const answer = record(await client.request("model/list", { ...(cursor ? { cursor } : {}) }, { timeoutMs: START_TIMEOUT_MS }));
    if (!Array.isArray(answer?.data)) throw new Error("Codex answered model/list without a list of models.");
    for (const model of answer.data) {
      const said = codexModel(model);
      if (said) models.push(said);
    }
    cursor = str(answer.nextCursor);
    if (!cursor) break;
  }
  return models;
}

// ── Tokens ──────────────────────────────────────────────────────────────────

export interface TokenCounts {
  input: number;
  cachedInput: number;
  output: number;
  reasoningOutput: number;
  total: number;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0);

/** Codex's TokenUsageBreakdown as the contract counts it. */
export function tokensOf(breakdown: unknown): TokenCounts {
  const b = record(breakdown) ?? {};
  return {
    input: count(b.inputTokens),
    cachedInput: count(b.cachedInputTokens),
    output: count(b.outputTokens),
    reasoningOutput: count(b.reasoningOutputTokens),
    total: count(b.totalTokens),
  };
}

function less(a: TokenCounts, b: TokenCounts): TokenCounts {
  const d = (x: number, y: number) => Math.max(0, x - y);
  return { input: d(a.input, b.input), cachedInput: d(a.cachedInput, b.cachedInput), output: d(a.output, b.output), reasoningOutput: d(a.reasoningOutput, b.reasoningOutput), total: d(a.total, b.total) };
}

// ── Items ───────────────────────────────────────────────────────────────────

/** The name a tool item is said by: the MCP tool's own (`pva_journal`, as under Pi), else what Codex did. */
function toolNameOf(item: Record<string, unknown>): string | null {
  switch (item.type) {
    case "mcpToolCall": return str(item.tool);
    case "dynamicToolCall": return str(item.tool);
    case "commandExecution": return "shell";
    case "fileChange": return "apply_patch";
    case "webSearch": return "web_search";
    case "imageView": return "view_image";
    case "collabAgentToolCall": return str(item.tool) ?? "agent";
    default: return null;
  }
}

/** Whether a tool item that completed failed. */
function failed(item: Record<string, unknown>): boolean {
  const status = item.status;
  if (status === "failed" || status === "declined") return true;
  if (item.type === "mcpToolCall") return item.error != null;
  if (item.type === "commandExecution") return typeof item.exitCode === "number" && item.exitCode !== 0;
  if (item.type === "dynamicToolCall") return item.success === false;
  return false;
}

// ── A unit's session ────────────────────────────────────────────────────────

/** What one turn, from its start to `turn/completed`, came to. */
interface Run {
  turnId: string | null;
  /** The thread's tokens when the turn began; null until known. */
  startTokens: TokenCounts | null;
  /** Reports of token usage whose total grew: the model's responses. */
  turns: number;
  /** An `error` Codex said it will not retry. */
  error: string | null;
  /** Lines over the bound, not read. */
  dropped: number;
}

const freshRun = (turnId: string | null, startTokens: TokenCounts | null): Run => ({ turnId, startTokens, turns: 0, error: null, dropped: 0 });

/** A send handed to Codex: counted (its start said) once, by whichever of its answer or its turn's notifications is read first. */
interface Flight {
  origin: string;
  answers?: string;
  counted: boolean;
}

/** How many ended turns' ids a session remembers, so that none is reopened by what comes late. */
const ENDED_KEPT = 64;

/** A follow-up the gateway holds until the turn in progress ends. */
interface Held {
  text: string;
  origin: string;
  answers?: string;
  resolve: () => void;
  reject: (error: Error) => void;
}

/**
 * A unit's session. Codex's answer to `turn/start` and the turn's own
 * notifications (`turn/started`, its items, `turn/completed`) may be read in
 * any order, so a turn is known by its id from whichever comes first, and the
 * send that began it is counted once, by whichever comes first. An ended
 * turn's id is kept: nothing read after its end reopens it, and a
 * `turn/completed` of another turn than the one in progress ends nothing.
 */
class CodexSession {
  readonly identity: SessionIdentity;
  lastActive = Date.now();
  /** Codex's id of the unit's thread. */
  threadId = "";
  /** Sends counted whose turn has not ended. */
  private pending = 0;
  /** The turn in progress, by Codex's id. */
  private turnId: string | null = null;
  /** The ids of the thread's turns that ended, the newest last. */
  private readonly endedTurns: string[] = [];
  /** A `turn/start` sent whose answer has not been read. */
  private starting: Flight | null = null;
  /** The start in flight is on its way to Codex: before, a stop drops it. */
  private written = false;
  /** Stops asked so far. */
  private stops = 0;
  /** The turn a stop interrupted: its `interrupted` end is the stop's. */
  private stoppingTurn: string | null = null;
  /** Who waits for the id of the turn a start in flight began. */
  private waitingForTurn: Array<() => void> = [];
  private run: Run = freshRun(null, null);
  /** The thread's tokens at the last report; null before the first. */
  private tokens: TokenCounts | null = null;
  private held: Held[] = [];
  /** The version of the studio's choice the thread was last given (RunChoiceKeeper). */
  choiceVersion = 0;
  /** A cleared choice could not be given back: the thread keeps what it runs until the unit's next session. */
  choiceStuck = false;
  /** What the thread was last given of the choice, so that a cleared part is given back. */
  private overridden = { model: false, effort: false };
  /** The thread's model and effort as Codex said them when it started (thread/start, thread/resume). */
  baseline: { model: string | null; effort: string | null } = { model: null, effort: null };
  /** The model and effort the thread runs, as Codex last said them. */
  said: { model: string | null; effort: string | null } = { model: null, effort: null };
  private readonly handOver = new OneAtATime(NOT_SENT);
  private readonly subscriptions = new Map<string, Array<(data: Record<string, unknown>) => void>>();

  constructor(
    readonly episodeSlug: string,
    readonly folder: string,
    readonly client: CodexClient,
    readonly stateDir: string,
    private readonly publish: (type: string, data: Record<string, unknown>) => void,
    private readonly stderr: (line: string) => void,
    private readonly runChoice: RunChoiceKeeper = new RunChoiceKeeper("codex", "next-turn", null, async () => ({ models: [] })),
    readonly turns: UnitTurns = NO_TURN_FILES.session(episodeSlug),
  ) {
    const now = new Date().toISOString();
    this.identity = {
      sessionId: `codex-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      episodeSlug,
      pid: null,
      createdAt: now,
      lastActiveAt: now,
    };
  }

  get alive(): boolean {
    return this.client.connected;
  }

  /** A turn is in progress, a send waits for one to end, or a turn/start is on its way. */
  get busy(): boolean {
    return this.pending > 0 || this.starting !== null;
  }

  /** Codex has nothing of the unit's left to do: what it wrote is recorded. */
  private done(): void {
    if (!this.busy) this.turns.end();
  }

  touch(): void {
    this.lastActive = Date.now();
    this.identity.lastActiveAt = new Date().toISOString();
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

  private emit(type: string, data: Record<string, unknown>): void {
    for (const handler of this.subscriptions.get(type) ?? []) {
      try { handler(data); } catch { /* a subscriber's problem */ }
    }
    this.publish(type, data);
  }

  /**
   * Hands Codex the words of a turn. Into the turn in progress (`turn/steer`
   * with its id) when one runs, unless it is new work (`followUp`), which is
   * held until that turn ends and then starts its own; else a new turn
   * (`turn/start`). One at a time; a stop drops what waits, and what is held.
   */
  async send(text: string, origin: string, behavior: "steer" | "followUp", answers?: string): Promise<void> {
    this.touch();
    // A held follow-up is waited for outside the hand-over (wrapped, so that
    // the hand-over does not wait for it): the messages after it are not held.
    const { waiting } = await this.handOver.run(async (): Promise<{ waiting: Promise<void> | null }> => {
      if (behavior === "followUp" && this.turnId !== null) {
        return {
          waiting: new Promise<void>((resolve, reject) => {
            this.held.push({ text, origin, ...(answers ? { answers } : {}), resolve, reject });
          }),
        };
      }
      if (this.turnId !== null) {
        try {
          await this.steer(text, origin, answers);
          return { waiting: null };
        } catch (error) {
          // Refused: the turn may have ended in Codex before its end was
          // read. The message is not lost to that race: it goes as a
          // turn/start, which Codex folds into a turn still in progress, or
          // begins a turn of its own with. Codex gone, or silent, is not a refusal.
          if (!(error instanceof CodexRequestError)) throw error;
        }
      }
      await this.start(text, origin, answers);
      return { waiting: null };
    });
    if (waiting) await waiting;
  }

  private input(text: string): unknown[] {
    return [{ type: "text", text, text_elements: [] }];
  }

  private ended(turnId: string | null): boolean {
    return turnId !== null && this.endedTurns.includes(turnId);
  }

  private remember(turnId: string): void {
    if (this.endedTurns.includes(turnId)) return;
    this.endedTurns.push(turnId);
    if (this.endedTurns.length > ENDED_KEPT) this.endedTurns.shift();
  }

  /** A send is taken: counted, and its start said, once. */
  private count(flight: Flight): void {
    if (flight.counted) return;
    flight.counted = true;
    this.pending += 1;
    this.emit("agent_start", { origin: flight.origin, ...(flight.answers ? { answers: flight.answers } : {}) });
  }

  /** Wakes whoever waits for the id of the turn a start began (or for the start's end). */
  private turnKnown(): void {
    for (const wake of this.waitingForTurn.splice(0)) wake();
  }

  /**
   * The thread starts as Codex said it. What a cleared choice gives back is
   * what the thread runs with nothing chosen, known only when its start
   * carried no model: one started with a chosen model answers that model,
   * and the level Codex took with it, not its own. Then nothing is known to
   * give back, and a clear waits for the unit's next session.
   */
  started(answer: Record<string, unknown> | null): void {
    const model = str(answer?.model);
    const effort = str(answer?.reasoningEffort);
    const chosenAtStart = this.runChoice.choice.model !== null;
    this.baseline = chosenAtStart ? { model: null, effort: null } : { model, effort };
    this.said = { model, effort };
    this.choiceVersion = this.runChoice.version;
    // A model chosen was given to thread/start: what the thread runs is the choice's.
    this.overridden = { model: chosenAtStart, effort: false };
  }

  /** What the thread runs, as Codex said it, and whether it runs the present choice. */
  get runs(): SessionRuns {
    return { ...this.said, choice: this.runChoice.sessionChoice(this.choiceVersion, this.choiceStuck ? "next-session" : "next-turn") };
  }

  /**
   * The overrides a `turn/start` carries (ADR-0078): the chosen model and
   * effort, which Codex keeps "for this turn and subsequent turns"; for a
   * part cleared after the thread was given one, the thread's own from its
   * start (or, for an effort it started without, its model's default, when
   * the list of models says it). A steer carries none: a change is never
   * given in the middle of a turn.
   */
  private overrides(): Record<string, unknown> {
    const { model, effort } = this.runChoice.choice;
    const given: Record<string, unknown> = {};
    let stuck = false;
    if (model !== null) given.model = model;
    else if (this.overridden.model) {
      if (this.baseline.model) given.model = this.baseline.model;
      else stuck = true;
    }
    if (effort !== null) given.effort = effort;
    else if (this.overridden.effort) {
      const known = this.runChoice.known;
      const runs = typeof given.model === "string" ? given.model : stuck ? null : this.baseline.model;
      const back = this.baseline.effort ?? (known && runs ? modelNamed(known, runs)?.defaultEffort ?? null : null);
      if (back) given.effort = back;
      else stuck = true;
    }
    // A part chosen is in place; one given back is the thread's own again; one that could not be stays as it was.
    this.overridden = {
      model: model !== null || (this.overridden.model && !("model" in given)),
      effort: effort !== null || (this.overridden.effort && !("effort" in given)),
    };
    // Never said as held while it runs something the choice is not: it takes the choice at its unit's next session.
    this.choiceStuck = stuck;
    if (!stuck) this.choiceVersion = this.runChoice.version;
    return given;
  }

  private async start(text: string, origin: string, answers?: string): Promise<void> {
    const flight: Flight = { origin, ...(answers ? { answers } : {}), counted: false };
    this.starting = flight;
    try {
      // The unit's files are noted as they are before Codex has the words (ADR-0090).
      const { stops } = this;
      await this.turns.begin();
      await makeEnginesFolders(this.folder, this.stderr);
      if (this.stops !== stops) throw new Error(NOT_SENT);
      this.written = true;
      await this.client.request("turn/start", {
        threadId: this.threadId,
        input: this.input(text),
        ...this.overrides(),
        approvalPolicy: "never",
        // What the model's own commands and edits may write is the profile of
        // codexArguments; Sergio's tools and the operator's MCP servers run
        // outside it, as MCP servers do, with the network.
      }, {
        onAnswer: (answer) => {
          if (answer.error) return;
          const turnId = str(record(record(answer.result)?.turn)?.id);
          // Its turn ended before Codex answered: its start and its end were said then.
          if (this.ended(turnId)) return;
          if (turnId) this.begin(turnId);
          this.count(flight);
        },
      });
    } finally {
      if (this.starting === flight) this.starting = null;
      this.written = false;
      this.turnKnown();
      this.done();
    }
  }

  private async steer(text: string, origin: string, answers?: string): Promise<void> {
    const expected = this.turnId;
    await this.client.request("turn/steer", { threadId: this.threadId, input: this.input(text), expectedTurnId: expected }, {
      onAnswer: (answer) => {
        if (answer.error || expected === null || this.ended(expected)) return;
        this.count({ origin, ...(answers ? { answers } : {}), counted: false });
      },
    });
  }

  /** A turn began (by its answer or its own notification): what it uses is counted from here, and a start in flight is its. */
  private begin(turnId: string): void {
    if (this.ended(turnId) || this.turnId === turnId) return;
    this.turnId = turnId;
    if (this.run.turnId !== turnId) this.run = this.run.turnId === null ? { ...this.run, turnId } : freshRun(turnId, this.tokens);
    if (this.starting && this.pending === 0) this.count(this.starting);
    this.turnKnown();
  }

  /**
   * Interrupts the turn in progress; says whether there was one. Its own
   * `turn/completed`, `interrupted`, ends it as cancelled. What waits to be
   * handed over, and what is held for after the turn, is dropped, each sender
   * told it was not sent. A stop asked while a `turn/start` is on its way
   * (a message, or new work started at the end of the turn before) is not
   * lost: it waits for the id of the turn that start began, and interrupts
   * it, all within its time. A refusal, or no answer, fails the stop and
   * ends nothing: Codex may still be running.
   */
  async stop(interruptTimeoutMs: number = INTERRUPT_TIMEOUT_MS): Promise<boolean> {
    this.handOver.drop();
    this.stops += 1;
    for (const held of this.held.splice(0)) held.reject(new Error(NOT_SENT));
    const working = this.busy;
    if (!working) return false;
    // Not written yet, and now it will not be: there is nothing to interrupt.
    if (this.turnId === null && this.starting !== null && !this.written) return working;
    const deadline = Date.now() + interruptTimeoutMs;
    if (this.turnId === null && this.starting !== null) {
      const known = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), interruptTimeoutMs);
        timer.unref?.();
        this.waitingForTurn.push(() => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      if (!known) throw new Error(`Codex did not say, within ${interruptTimeoutMs} ms, which turn it started: the stop was not sent, and that turn may run.`);
    }
    // No turn: the start was refused, or its turn ended while the stop waited.
    const turnId = this.turnId;
    if (turnId === null) return working;
    this.stoppingTurn = turnId;
    try {
      await this.client.request("turn/interrupt", { threadId: this.threadId, turnId }, { timeoutMs: Math.max(1, deadline - Date.now()) });
    } catch (error) {
      // Refused because the turn had already ended: the stop found it ended.
      if (this.turnId !== turnId) return working;
      this.stoppingTurn = null;
      throw error;
    }
    return working;
  }

  /** A line over the bound was not read: the turn's end says so. */
  dropped(): void {
    this.run.dropped += 1;
  }

  /** Codex went away: a turn in progress ends with the reason, and what is held is not sent. */
  exited(exit: CodexExit): void {
    for (const held of this.held.splice(0)) held.reject(new Error("Not sent: Codex exited before it could take this message."));
    if (this.pending === 0) return;
    if (this.turnId) this.remember(this.turnId);
    this.pending = 0;
    this.turnId = null;
    this.stoppingTurn = null;
    this.run = freshRun(null, this.tokens);
    this.turnKnown();
    this.done();
    const how = exit.signal ? `signal ${exit.signal}` : `code ${exit.code}`;
    this.emit("agent_error", { error: `Codex exited during the turn (${how})${exit.said ? `: ${exit.said}` : ""}` });
  }

  /**
   * The agent says or does something of a turn in its own thread: that turn
   * is open, whatever was counted. Of a turn that ended, it changes nothing
   * and is not kept: said on stderr, it says false.
   */
  private speaking(params: Record<string, unknown>, what: string): boolean {
    const turnId = str(params.turnId);
    if (this.ended(turnId)) {
      this.stderr(`Codex said ${what} of turn ${turnId} after its end; it is not kept.`);
      return false;
    }
    if (turnId && this.turnId === null) this.begin(turnId);
    if (this.pending === 0) {
      if (this.starting) this.count(this.starting);
      else {
        this.pending = 1;
        // A turn no send began here: its files are noted as it is heard, not before.
        void this.turns.begin();
      }
    }
    return true;
  }

  /** One of Codex's notifications, read for what the record keeps. */
  handle(method: string, params: Record<string, unknown>): void {
    const own = params.threadId === this.threadId;
    switch (method) {
      case "turn/started": {
        const turn = record(params.turn);
        if (!own || typeof turn?.id !== "string") return;
        this.begin(turn.id);
        return;
      }
      case "item/started": {
        const item = record(params.item);
        const name = item ? toolNameOf(item) : null;
        if (!item || !name || typeof item.id !== "string") return;
        if (own && !this.speaking(params, `the start of ${name}`)) return;
        this.emit("tool_execution_start", { toolName: name, toolUseId: item.id });
        return;
      }
      case "item/completed": {
        const item = record(params.item);
        if (!item) return;
        if (item.type === "agentMessage") {
          const text = str(item.text);
          if (!text) return;
          if (own && !this.speaking(params, "a message")) return;
          this.emit("message_end", { text, subagent: !own });
          return;
        }
        const name = toolNameOf(item);
        if (!name || typeof item.id !== "string") return;
        if (own && !this.speaking(params, `the end of ${name}`)) return;
        this.emit("tool_execution_end", { toolUseId: item.id, isError: failed(item) });
        return;
      }
      case "thread/settings/updated": {
        // What the thread runs, as Codex says it once a turn's overrides are taken.
        const settings = record(params.threadSettings);
        if (!own || !settings) return;
        this.said = { model: str(settings.model) ?? this.said.model, effort: "effort" in settings ? str(settings.effort) : this.said.effort };
        return;
      }
      case "model/rerouted": {
        // Codex moved the turn to another model than the one asked for.
        const to = str(params.toModel);
        if (own && to) this.said = { ...this.said, model: to };
        return;
      }
      case "thread/tokenUsage/updated": {
        const usage = record(params.tokenUsage);
        if (!own || !usage) return;
        const total = tokensOf(usage.total);
        if (this.ended(str(params.turnId))) {
          // An ended turn's last report: the next turn counts from it.
          if (this.run.turnId === null && this.run.turns === 0) this.run.startTokens = total;
        } else {
          if (this.run.startTokens === null) this.run.startTokens = less(total, tokensOf(usage.last));
          if (this.tokens === null || total.total > this.tokens.total) this.run.turns += 1;
        }
        this.tokens = total;
        return;
      }
      case "error": {
        const error = record(params.error);
        const message = str(error?.message) ?? "Codex said an error with no words";
        const details = str(error?.additionalDetails);
        const words = details ? `${message} (${details})` : message;
        const retry = params.willRetry === true;
        this.stderr(`Codex says${retry ? ", and retries" : ""}: ${words}`);
        if (own && !retry && !this.ended(str(params.turnId))) this.run.error = words;
        return;
      }
      case "turn/completed": {
        if (!own) return;
        this.settle(record(params.turn) ?? {});
        return;
      }
      case "warning":
      case "guardianWarning":
        if (str(params.message)) this.stderr(`Codex warns: ${String(params.message)}`);
        return;
      case "configWarning":
      case "deprecationNotice":
        if (str(params.summary)) this.stderr(`Codex warns: ${String(params.summary)}${str(params.details) ? ` (${String(params.details)})` : ""}`);
        return;
      default:
        return;
    }
  }

  /**
   * A turn ended. Only the turn in progress (or, with none known, the one a
   * start in flight began) ends: every send it took ends with it, and a
   * follow-up held starts the next. A turn that ended already, or another
   * turn than the one in progress, ends nothing.
   */
  private settle(turn: Record<string, unknown>): void {
    const turnId = str(turn.id);
    if (this.ended(turnId)) return;
    if (turnId !== null && this.turnId !== null && turnId !== this.turnId) {
      this.remember(turnId);
      this.stderr(`Codex says turn ${turnId} ended, which is not the turn in progress (${this.turnId}): nothing is ended.`);
      return;
    }
    if (turnId !== null) this.remember(turnId);
    // A start not yet answered is this turn's: its start is said before its end.
    if (this.starting && this.pending === 0) this.count(this.starting);
    const run = this.run;
    const counted = this.pending > 0;
    this.turnId = null;
    this.pending = 0;
    this.run = freshRun(null, this.tokens);
    const stopping = this.stoppingTurn !== null && (turnId === null || this.stoppingTurn === turnId);
    this.stoppingTurn = null;
    this.turnKnown();
    this.done();
    if (counted) {
      const tokens = this.tokens && run.startTokens ? { tokens: { turn: less(this.tokens, run.startTokens), session: this.tokens } } : {};
      const spent = { costUsd: 0, costKnown: false, ...tokens, turns: run.turns, queued: 0 };
      if (turn.status === "interrupted") {
        if (!stopping) this.stderr("Codex says the turn was interrupted, though the gateway did not stop it.");
        this.emit("agent_cancelled", spent);
      } else {
        const turnError = record(turn.error);
        const said = str(turnError?.message);
        const details = str(turnError?.additionalDetails);
        const error = turn.status === "failed"
          ? (said ? (details ? `${said} (${details})` : said) : run.error ?? "Codex says the turn failed, and not why.")
          : null;
        const unread = unreadWords("Codex", run.dropped);
        if (error !== null || unread !== null) {
          this.emit("agent_end", { isError: true, subtype: "error", error: [error, unread].filter((part): part is string => part !== null).join(" "), ...spent });
        } else {
          this.emit("agent_end", { isError: false, subtype: "success", ...spent });
        }
      }
    }
    const next = this.held.shift();
    if (next) {
      this.handOver.run(() => this.start(next.text, next.origin, next.answers)).then(next.resolve, next.reject);
    }
  }

  /**
   * A request of Codex's that asks a person something: nobody is there, so
   * it is refused at once and said; Codex never waits for it.
   */
  answer(request: CodexServerRequest): void {
    const { id, method } = request;
    const nobody = "Nobody is there to answer: the gateway runs Codex unattended.";
    switch (method) {
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval":
        this.client.respond(id, { decision: "decline" });
        break;
      case "execCommandApproval":
      case "applyPatchApproval":
        this.client.respond(id, { decision: { denied: { rejection: nobody } } });
        break;
      case "mcpServer/elicitation/request":
        this.client.respond(id, { action: "decline", content: null, _meta: null });
        break;
      default:
        this.client.refuse(id, -32000, nobody);
        break;
    }
    const about = str(request.params.reason) ?? str(request.params.message) ?? str(request.params.command) ?? str(request.params.serverName);
    this.stderr(`Codex asked "${method}"${about ? ` (${about})` : ""}; refused: nobody is there to answer it.`);
  }
}

// ── The manager ─────────────────────────────────────────────────────────────

type Login = { state: "unknown" } | { state: "in" } | { state: "out"; words: string } | { state: "failed"; words: string };

export class CodexSessionManager implements AgentSessionManager {
  readonly backend = "codex" as const;
  readonly label = "Codex";
  private readonly sessions = new Map<string, CodexSession>();
  /** Codex thread ids by unit, so a session evicted while idle resumes its thread. Not kept past the gateway. */
  private readonly resumable = new Map<string, string>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly given: string | undefined;
  private readonly codexHome: string | undefined;
  /** The last choice of Codex that settled. */
  private chosen: AgentChoice | null = null;
  private readonly chooser: AgentChooser;
  private login: Login = { state: "unknown" };
  /** How Codex's configuration changes the pva server, when it does (pvaConfigProblems). */
  private configured: string | null = null;
  private loginAsked = 0;
  /** When it last said so, or failed to; 0 before. */
  private loginSaid = 0;
  private asking: Promise<void> | null = null;
  /** Why the last session did not start, until one does (after "did not start: "). */
  private startFailure: string | null = null;
  /** When it was refused before it was started, for what is in a folder or the engine's own file: the same question, which throws while it is so. */
  private startRefused: (() => void) | null = null;
  private evictionTimer: ReturnType<typeof setInterval> | null = null;
  private reviewSubscriber: EventSubscriber | null = null;
  private readonly idleTimeoutMs: number;
  private readonly maxProcesses: number;
  private readonly evictionScanMs: number;
  /** The model and effort the studio chose (ADR-0078): a live thread takes a change at its next turn/start. */
  readonly runChoice: RunChoiceKeeper;

  constructor(private readonly options: CodexManagerOptions) {
    this.env = options.env ?? process.env;
    this.given = options.codexCommand ?? (this.env.AVG_CODEX_COMMAND || undefined);
    this.codexHome = options.codexHome ?? (this.env.AVG_CODEX_HOME ? resolve(this.env.AVG_CODEX_HOME) : undefined);
    this.idleTimeoutMs = options.idleTimeoutMs ?? 30 * 60_000;
    this.maxProcesses = options.maxProcesses ?? 4;
    this.evictionScanMs = options.evictionScanMs ?? 60_000;
    const probe = options.versionOf ?? ((line) => askVersionOrSilence(line, VERSION_TIMEOUT_MS, this.spawnEnv()));
    this.chooser = new AgentChooser(() => chooseCodex(codexCandidates(this.given), probe), options.rechooseMs, (chosen) => {
      this.chosen = chosen;
      if (chosen.chosen) void this.askLogin();
    });
    this.runChoice = new RunChoiceKeeper("codex", "next-turn", null, () => this.askModels());
  }

  /**
   * What Codex can run (`model/list`, every page, hidden models left out):
   * asked of a live session's app-server, else of one started only for the
   * question, as the login is asked, that starts no thread and no turn.
   * Codex lists its models without a login.
   */
  private async askModels(): Promise<ModelsSaid> {
    const live = [...this.sessions.values()].find((session) => session.alive);
    if (live) return { models: await listModels(live.client) };
    const choice = await this.choosing();
    const codex = choice.chosen;
    if (!codex) return { reason: choice.unavailable ?? "No Codex can be driven." };
    // What it throws is said as it is: nothing was started to say anything else.
    const client = this.asker(codex, this.spawnEnv());
    try {
      await client.connect();
      await client.request("initialize", { clientInfo: clientInfo(), capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: DELTAS } });
      client.notify("initialized");
      return { models: await listModels(client) };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const said = client.lastStderr;
      return { reason: `Codex (${codex.name}) did not list its models: ${reason}${said && !reason.includes(said) ? `; it said last on stderr: ${said}` : ""}` };
    } finally {
      await client.shutdown().catch(() => {});
    }
  }

  /** A Codex started only to be asked, in the library, as a session's is. Throws when the server of Sergio's tools could not be started (pvaServer). */
  private asker(codex: AgentCommandLine, env: Record<string, string>): CodexClient {
    return new CodexClient({
      command: codex.command,
      args: [...codex.prefix, ...codexArguments({ repoRoot: this.repoRoot, libraryRoot: this.options.libraryRoot, envNames: Object.keys(env) })],
      cwd: this.options.libraryRoot,
      env,
      defaultTimeoutMs: START_TIMEOUT_MS,
    });
  }

  private get repoRoot(): string {
    return this.options.repoRoot ?? resolveRepoRoot();
  }

  /** The environment of a session (and of the questions asked before one). */
  spawnEnv(stateDir?: string): Record<string, string> {
    return codexSpawnEnv(this.env, {
      libraryRoot: this.options.libraryRoot,
      repoRoot: this.repoRoot,
      ...(this.options.gateway ? { gateway: this.options.gateway } : {}),
      ...(this.codexHome ? { codexHome: this.codexHome } : {}),
      ...(stateDir ? { stateDir } : {}),
    });
  }

  /**
   * Chooses the Codex this manager starts, without holding the event loop,
   * then asks it whether it is logged in. Begun by start(), or by the first
   * question that needs it; kept once it found a Codex, made again a short
   * while after it found none (AgentChooser).
   */
  choosing(): Promise<AgentChoice> {
    return this.chooser.choose();
  }

  /** What the gateway gives the pva server of a session with this environment. */
  private pvaGiven(env: Record<string, string>): PvaGiven {
    return { ...pvaServer(this.repoRoot), cwd: this.options.libraryRoot, envNames: Object.keys(env) };
  }

  /**
   * Asks the chosen Codex whether it is logged in (`account/read`), and how
   * its configuration leaves the pva server (`config/read`), in an
   * app-server of its own, started as a session's is, that starts no thread
   * and no turn. Once at a time.
   */
  askLogin(): Promise<void> {
    if (this.asking) return this.asking;
    const codex = this.chosen?.chosen;
    if (!codex) return Promise.resolve();
    this.loginAsked = Date.now();
    this.asking = (async () => {
      let client: CodexClient | null = null;
      try {
        const env = this.spawnEnv();
        client = this.asker(codex, env);
        await client.connect();
        await client.request("initialize", { clientInfo: clientInfo(), capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: DELTAS } });
        client.notify("initialized");
        const login = this.loginOf(await client.request("account/read", {}));
        this.configured = pvaConfigProblems(await client.request("config/read", { cwd: this.options.libraryRoot, includeLayers: false }), this.pvaGiven(env));
        this.login = login;
      } catch (error) {
        const said = client?.lastStderr;
        const reason = error instanceof Error ? error.message : String(error);
        const named = this.given ? ", named by AVG_CODEX_COMMAND" : "";
        // refused before it was started: in the gateway's own words, and it is not about the login
        this.login = { state: "failed", words: client === null || error instanceof GatewayError ? reason : `Codex (${codex.name}${named}) did not say whether it is logged in: ${reason}${said && !reason.includes(said) ? `; it said last on stderr: ${said}` : ""}` };
      } finally {
        this.loginSaid = Date.now();
        await client?.shutdown().catch(() => {});
        this.asking = null;
      }
    })();
    return this.asking;
  }

  /** What `account/read` says of the login. */
  private loginOf(answer: unknown): Login {
    const read = record(answer);
    if (read?.account == null && read?.requiresOpenaiAuth === true) {
      const home = this.codexHome ? `CODEX_HOME=${this.codexHome} ` : "";
      return {
        state: "out",
        words: `Codex is not logged in${this.codexHome ? ` (its CODEX_HOME is ${this.codexHome}, named by AVG_CODEX_HOME)` : ""}, so it cannot take a message. ` +
          `Run \`${home}codex login\` as the user who runs the gateway, then send the message again; or start the gateway with another AVG_AGENT_BACKEND (pi or claude).`,
      };
    }
    return { state: "in" };
  }

  /**
   * Why no Codex can be driven (which were found, their versions, the least
   * needed), that it is not logged in or could not be asked (a command that
   * is not there, a Codex that does not start), or how its configuration
   * changes the pva server, with what to do; null otherwise, and while it is
   * being asked. A Codex that said one of the last three is asked again when
   * this is read, at most every few seconds: a person who ran `codex login`,
   * or mended the file, does not restart the gateway.
   */
  get unavailable(): string | null {
    void this.chooser.last;
    const words = this.held;
    if (words !== null && !this.chosen?.unavailable && Date.now() - this.loginAsked >= (this.options.loginRecheckMs ?? LOGIN_RECHECK_MS)) void this.askLogin();
    return words;
  }

  /** What `unavailable` says, from what is known: it asks nothing and starts nothing. */
  private get held(): string | null {
    if (!this.chosen) return null;
    if (this.chosen.unavailable) return this.chosen.unavailable;
    return this.login.state === "out" || this.login.state === "failed" ? this.login.words : this.configured;
  }

  /**
   * Health, as GET /health says it: unknown while the Codex is first chosen
   * and asked whether it is logged in; down with why none can be used, why it
   * cannot be asked, that it is not logged in, or why the last session did
   * not start; else which Codex, its version, and the sessions live. It only
   * reads what is known: nothing is chosen or asked again for it, since the
   * route takes no token; a unit's page and a message do that.
   */
  health(): Pick<ComponentHealth, "status" | "detail"> {
    const unavailable = this.held;
    if (!this.chosen) return { status: "unknown", detail: "Choosing which Codex to start: each one found is asked its version." };
    const codex = this.chosen.chosen;
    if (!codex) return { status: "down", detail: unavailable ?? "No Codex can be driven." };
    const which = `Codex ${codex.version ?? "(version unknown)"} (${codex.name})`;
    if (this.login.state === "unknown") return { status: "unknown", detail: `Asking ${which} whether it is logged in.` };
    if (this.login.state === "failed") return { status: "down", detail: `${which} did not say whether it is logged in, so it takes no message: a unit's session says why.` };
    if (this.login.state === "out") return { status: "down", detail: this.login.words };
    if (this.configured) return { status: "down", detail: this.configured };
    // What refused the last start may be gone, or be another file by now: asked again, as it costs a look and starts nothing.
    // Its words are the gateway's own; what Codex printed is not said here.
    if (this.startRefused) this.holds(this.startRefused);
    if (this.startFailure) return { status: "down", detail: `The last Codex session did not start: ${this.startRefused ? this.startFailure : "the unit's session says why."}` };
    const n = this.activeSessions;
    return { status: "ready", detail: `${which}: ${n} live session${n === 1 ? "" : "s"}` };
  }

  /** When Codex last said whether it is logged in, or, with none to ask, when it was last looked for. */
  get askedAt(): string | null {
    return this.loginSaid ? new Date(this.loginSaid).toISOString() : this.chooser.heldAt;
  }

  /** Reading `unavailable` asks again what is due; this waits for the answer. */
  async askAgain(): Promise<void> {
    await this.choosing();
    void this.unavailable;
    await this.asking;
  }

  start(): void {
    void this.choosing();
    if (!this.evictionTimer) {
      this.evictionTimer = setInterval(() => this.evictIdle(), this.evictionScanMs);
      this.evictionTimer.unref?.();
    }
    if (!this.reviewSubscriber) {
      // As under Claude, the gateway is the one that hears review activity:
      // nothing of Codex's listens to the gateway's stream (piSpawnEnv says so
      // to its MCP server, which runs the extension that would).
      let open = true;
      this.reviewSubscriber = {
        channels: ["review"],
        isAlive: () => open,
        close: () => { open = false; },
        send: (event) => {
          const text = reviewTurn(event);
          const session = event.episodeSlug ? this.sessions.get(event.episodeSlug) : undefined;
          if (text && session?.alive) void session.send(text, "review", "followUp").catch(() => {});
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
    const choice = await this.choosing();
    const codex = choice.chosen;
    if (!codex) throw new Error(choice.unavailable ?? "No Codex can be driven.");
    const [channel, series, episode] = episodeSlug.split("/");
    const folder = resolve(channel && series && episode
      ? episodePath(this.options.libraryRoot, channel, series, episode)
      : join(this.options.libraryRoot, episodeSlug));
    // Both folders, before anything is made or ended for the session, so that
    // the person is told which file it is and no other unit's session makes room
    // for one that does not start: the library, where Codex starts the server of
    // Sergio's tools, and the unit's own, where Codex is started. What holds the
    // server for as long as the session lives is its command (pvaServer).
    const refuse = () => {
      for (const one of [this.options.libraryRoot, folder]) holdStartFolder("Codex", one);
      pvaServer(this.repoRoot); // throws where that command cannot be made
    };
    const refused = this.holds(refuse);
    if (refused) throw refused.error;
    if (existing) await this.shutdownSession(episodeSlug);
    if (this.sessions.size >= this.maxProcesses) await this.evictOne();

    const stateDir = mkdtempSync(join(tmpdir(), "pva-codex-"));
    const env = this.spawnEnv(stateDir);
    const client = new CodexClient({
      command: codex.command,
      args: [...codex.prefix, ...codexArguments({ repoRoot: this.repoRoot, libraryRoot: this.options.libraryRoot, envNames: Object.keys(env) })],
      cwd: folder,
      env,
      defaultTimeoutMs: 30_000,
    });
    const publish = (type: string, data: Record<string, unknown>) =>
      this.options.bus.publish(createEvent("pi", type, { backend: "codex", episodeSlug, ...data }, episodeSlug));
    let session!: CodexSession;
    const stderr = (line: string) => this.options.bus.publish(createEvent("adapter", "pi-stderr", { episodeSlug, sessionId: session.identity.sessionId, line }, episodeSlug));
    session = new CodexSession(episodeSlug, folder, client, stateDir, publish, stderr, this.runChoice, (this.options.turnFiles ?? NO_TURN_FILES).session(episodeSlug));

    client.on("stderr", stderr);
    client.on("notification", (method, params) => {
      session.touch();
      session.handle(method, params);
    });
    client.on("server-request", (request) => session.answer(request));
    client.on("dropped", (bytes) => {
      stderr(`Codex wrote a line of ${bytes} bytes, over the gateway's bound of ${boundWords(MAX_LINE_BYTES)}; it was not read.`);
      session.dropped();
    });
    client.on("exit", (exit) => {
      session.exited(exit);
      session.turns.close();
      rmSync(stateDir, { recursive: true, force: true });
      if (this.sessions.get(episodeSlug) !== session) return;
      this.sessions.delete(episodeSlug);
      if (session.threadId) this.resumable.set(episodeSlug, session.threadId);
      publish("session-closed", { sessionId: session.identity.sessionId });
    });

    try {
      await client.connect();
      session.identity.pid = client.processPid;
      await client.request("initialize", { clientInfo: clientInfo(), capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: DELTAS } }, { timeoutMs: START_TIMEOUT_MS });
      client.notify("initialized");
      const login = this.loginOf(await client.request("account/read", {}, { timeoutMs: START_TIMEOUT_MS }));
      this.login = login;
      this.loginAsked = this.loginSaid = Date.now();
      if (login.state === "out") throw new Error(login.words);
      this.configured = pvaConfigProblems(await client.request("config/read", { cwd: folder, includeLayers: false }, { timeoutMs: START_TIMEOUT_MS }), this.pvaGiven(env));
      if (this.configured) throw new Error(this.configured);
      await client.request("skills/extraRoots/set", { extraRoots: [resolve(this.repoRoot, "plugin", "skills")] }, { timeoutMs: START_TIMEOUT_MS });
      session.threadId = await this.thread(client, session, episodeSlug, folder, stderr);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const said = client.lastStderr;
      await client.shutdown().catch(() => {});
      rmSync(stateDir, { recursive: true, force: true });
      this.startRefused = null;
      // Refused before it was started, in the gateway's own words.
      if (error instanceof GatewayError) {
        this.startFailure = reason;
        this.startRefused = refuse;
        throw error;
      }
      // Why, said once: the client's own failure to start already says "Codex did not start".
      const why = reason.replace(/^Codex did not start: /, "");
      this.startFailure = `${why}${said && !why.includes(said) ? `; Codex said last on stderr: ${said}` : ""}`;
      throw new Error(`Codex did not start: ${this.startFailure}`);
    }
    this.startFailure = null;
    this.sessions.set(episodeSlug, session);
    publish("session-created", { sessionId: session.identity.sessionId, pid: session.identity.pid });
    return this.handle(session);
  }

  /** Asks what refuses a start: kept, with its words, while it does, and forgotten once it does not. */
  private holds(refuse: () => void): { error: unknown } | null {
    try {
      refuse();
    } catch (error) {
      this.startFailure = error instanceof Error ? error.message : String(error);
      this.startRefused = refuse;
      return { error };
    }
    if (this.startRefused) this.startFailure = null;
    this.startRefused = null;
    return null;
  }

  /** The unit's thread: the one it had, resumed, or a new one. */
  private async thread(client: CodexClient, session: CodexSession, episodeSlug: string, folder: string, stderr: (line: string) => void): Promise<string> {
    // The chosen model is the thread's from its start; the effort, which
    // thread/start does not take, is given with each turn (ADR-0078).
    const { model } = this.runChoice.choice;
    const settings = { cwd: folder, approvalPolicy: "never", ...(model ? { model } : {}) };
    const before = this.resumable.get(episodeSlug);
    if (before) {
      try {
        const resumed = record(await client.request("thread/resume", { threadId: before, ...settings }, { timeoutMs: START_TIMEOUT_MS }));
        const id = record(resumed?.thread)?.id;
        session.started(resumed);
        if (typeof id === "string") return id;
      } catch (error) {
        stderr(`Codex did not resume the unit's thread ${before}: ${error instanceof Error ? error.message : String(error)}; a new thread is started.`);
      }
    }
    const started = record(await client.request("thread/start", settings, { timeoutMs: START_TIMEOUT_MS }));
    session.started(started);
    const id = record(started?.thread)?.id;
    if (typeof id !== "string") throw new Error("Codex started a thread and did not say its id.");
    return id;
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
    if (session.threadId) this.resumable.set(episodeSlug, session.threadId);
    const gone = session.client.shutdown().catch(() => {});
    session.turns.close(gone);
    await gone;
    rmSync(session.stateDir, { recursive: true, force: true });
    this.options.bus.publish(createEvent("pi", "session-closed", { backend: "codex", episodeSlug, sessionId: session.identity.sessionId }, episodeSlug));
  }

  get activeSessions(): number {
    return [...this.sessions.values()].filter((s) => s.alive).length;
  }

  private handle(session: CodexSession): SessionHandle {
    const words = (method: string, params: Record<string, unknown>) =>
      turnFor(session.episodeSlug, method, params, turnContext(this.options.libraryRoot, session.episodeSlug));
    return {
      identity: { ...session.identity },
      request: async (method, params = {}) => {
        session.touch();
        if (method === "pva_version" || method === "health") {
          return { backend: "codex", sessionId: session.identity.sessionId, codexThreadId: session.threadId, busy: session.busy };
        }
        if (method === "pva_cancel") {
          const stopped = await session.stop(this.options.interruptTimeoutMs);
          return { cancelled: true, stopped, sessionId: session.identity.sessionId };
        }
        const text = words(method, params);
        if (!text) throw new Error(`The Codex session takes no "${method}" request`);
        await session.send(text, method, AFTER_THE_TURN.has(method) ? "followUp" : "steer", typeof params.answers === "string" ? params.answers : undefined);
        return { accepted: true, sessionId: session.identity.sessionId, codexThreadId: session.threadId };
      },
      notify: (method, params = {}) => {
        // pva_review_added is not turned into a turn here: the review routes
        // publish the same activity on the bus, which start() turns into one.
        const text = method === "pva_review_added" ? null : words(method, params);
        if (text && session.alive) void session.send(text, method, AFTER_THE_TURN.has(method) ? "followUp" : "steer").catch(() => {});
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

  private async evictOne(): Promise<void> {
    let oldest: CodexSession | null = null;
    for (const session of this.sessions.values()) {
      if (session.busy) continue;
      if (!oldest || session.lastActive < oldest.lastActive) oldest = session;
    }
    if (oldest) await this.shutdownSession(oldest.episodeSlug);
  }
}
