// ---------------------------------------------------------------------------
// The model and effort of the gateway's agent, chosen without a restart
// (#269, #270, ADR-0078)
// ---------------------------------------------------------------------------
// The gateway ran one model, read once from AVG_CLAUDE_MODEL, and no effort;
// no answer named the model, listed the others, or let a person change it
// without restarting the gateway, which ends every session. These run a real
// gateway on a scratch library, each backend scripted: Claude given a
// scripted query() with the SDK's control methods (setModel,
// applyFlagSettings, supportedModels), Pi a scripted `pi --mode rpc`
// (support/scripted-pi.mjs) and Codex a scripted `codex app-server`
// (support/scripted-codex.mjs). No model is ever asked anything. Every answer
// is held to the schema @studio/contracts has for it.

import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelInfo, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AGENT_SESSION_ROUTES, validateAgentSession } from "@studio/contracts/src/agent-session.mjs";
import { GATEWAY_INFO_ROUTES, validateGatewayInfo, type GatewayInfoDefinition } from "@studio/contracts/src/gateway-info.mjs";
import type { AgentSessionPage } from "@studio/contracts/bindings/ts/agent-session.ts";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { CodexSessionManager } from "../src/rpc/codex-manager.js";
import { askVersionOrSilence } from "../src/rpc/agent-choice.js";
import type { AgentSessionManager } from "../src/rpc/agent-sessions.js";
import { checkChoice, RunChoiceFile, RUN_CHOICE_FILE } from "../src/rpc/run-choice.js";
import type { EventBus } from "../src/events/bus.js";
import { writeWhole } from "./support/whole-file.js";

const CHANNEL = "ch";
const SERIES = "se";
const EPISODE = "ep";
const SLUG = `${CHANNEL}/${SERIES}/${EPISODE}`;
const UNIT = `/api/channels/${CHANNEL}/series/${SERIES}/episodes/${EPISODE}/agent`;
const SESSION_ROUTE = "GET /api/channels/:channel/series/:series/episodes/:episode/agent/session";
const MESSAGES_ROUTE = "POST /api/channels/:channel/series/:series/episodes/:episode/agent/messages";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
beforeAll(() => {
  delete process.env.AVG_LIBRARY_ROOT;
  vi.stubEnv("FAL_KEY", "");
});
afterAll(() => {
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  vi.unstubAllEnvs();
});

function library(): string {
  const root = mkdtempSync(join(tmpdir(), "agent-choice-library-"));
  mkdirSync(join(root, CHANNEL, "series", SERIES, "episodes", EPISODE, "journal"), { recursive: true });
  return root;
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (ready()) return;
    await tick();
  }
  throw new Error(`${what} never came`);
}

// ── A gateway ───────────────────────────────────────────────────────────────

interface Running {
  gateway: GatewayInstance;
  keys: string;
  /** A PUT is the operator's, as the choice must be, unless `as` says the agent's; anything else is asked with the gateway's token. */
  request(path: string, init?: { method?: string; body?: unknown; as?: "agent" | "operator" }): Promise<{ status: number; body: any }>;
  stop(): Promise<void>;
}

const open: Running[] = [];
afterEach(async () => {
  for (const running of open.splice(0)) await running.stop();
});

async function gatewayOver(root: string, make: (libraryRoot: string, bus: EventBus) => AgentSessionManager, keys = mkdtempSync(join(tmpdir(), "agent-choice-keys-"))): Promise<Running> {
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const gateway = await createGateway(config, token, undefined, { agent: ({ libraryRoot, bus }) => make(libraryRoot, bus) });
  const base = await gateway.start();
  const operatorKey = readFileSync(config.operatorKey.file, "utf8").trim();
  const request = async (path: string, init: { method?: string; body?: unknown; as?: "agent" | "operator" } = {}) => {
    const who = init.as ?? (init.method === "PUT" ? "operator" : "agent");
    const response = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${who === "operator" ? operatorKey : token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const running: Running = { gateway, keys, request, stop: () => gateway.stop() };
  open.push(running);
  return running;
}

/** The answer of a route of gateway-info, held to its schema. */
function holds(definition: GatewayInfoDefinition, body: unknown): void {
  expect(validateGatewayInfo(definition, body), JSON.stringify(body)).toEqual([]);
}

function refused(answer: { status: number; body: unknown }, status: number, code: string): void {
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  holds("AgentChoiceError", answer.body);
  expect((answer.body as { error: string }).error).toBe(code);
}

async function choose(running: Running, choice: { model: string | null; effort: string | null }) {
  const answer = await running.request("/api/agent/choice", { method: "PUT", body: choice });
  if (answer.status === 200) holds(GATEWAY_INFO_ROUTES["PUT /api/agent/choice"] as GatewayInfoDefinition, answer.body);
  return answer;
}

async function models(running: Running) {
  const answer = await running.request("/api/agent/models");
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  holds(GATEWAY_INFO_ROUTES["GET /api/agent/models"] as GatewayInfoDefinition, answer.body);
  return answer.body;
}

async function info(running: Running) {
  const answer = await running.request("/");
  holds("GatewayInfo", answer.body);
  return answer.body;
}

async function page(running: Running): Promise<AgentSessionPage> {
  const answer = await running.request(`${UNIT}/session`);
  expect(answer.status).toBe(200);
  expect(validateAgentSession(AGENT_SESSION_ROUTES[SESSION_ROUTE] as "AgentSessionPage", answer.body), JSON.stringify(answer.body)).toEqual([]);
  return answer.body as AgentSessionPage;
}

/** Waits until the unit's session says `state`. */
async function until(running: Running, state: AgentSessionPage["state"]): Promise<AgentSessionPage> {
  for (let i = 0; i < 500; i++) {
    const read = await page(running);
    if (read.state === state) return read;
    await tick();
  }
  throw new Error(`the session never became ${state}`);
}

async function say(running: Running, text: string) {
  const answer = await running.request(`${UNIT}/messages`, { method: "POST", body: { text } });
  expect(answer.status, JSON.stringify(answer.body)).toBe(202);
}

// ── Claude, with a scripted query() ─────────────────────────────────────────

const CLAUDE_MODELS: ModelInfo[] = [
  { value: "default", displayName: "Default (recommended)", description: "Opus 5.5", resolvedModel: "claude-opus-5-5", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "sonnet", displayName: "Sonnet", description: "Sonnet 5", resolvedModel: "claude-sonnet-5", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] },
  { value: "haiku", displayName: "Haiku", description: "Haiku 5", resolvedModel: "claude-haiku-5" },
];

interface ClaudeRun {
  options: Record<string, unknown>;
  /** Each turn's words, with the model and effort the session had when it read them. */
  received: Array<{ text: string; model: string; effort: string | null }>;
  /** The control requests that change what it runs, in order. */
  calls: string[];
  /** How many times it was asked its models. */
  asked: number;
  aborted(): boolean;
}

/**
 * A query() that answers each message with a word and a result, held before
 * its end while `hold`. It says its model in its init (and its effort, when
 * `saysEffort`) and in each reply, as the SDK does; setModel and
 * applyFlagSettings change what the next message is answered with.
 */
function scriptedClaude(saysEffort = false) {
  const runs: ClaudeRun[] = [];
  let gate: (() => void) | null = null;
  const script = {
    runs,
    hold: false,
    get held() { return gate !== null; },
    release() { gate?.(); },
    modelsAsked: 0,
    /** How setModel answers: at once, with a refusal, or never. */
    setModel: "ok" as "ok" | "fail" | "hang",
    /** supportedModels never answers. */
    modelsHang: false,
    /** supportedModels answers after this long. */
    modelsDelayMs: 0,
    /** The units' sessions: the queries started with Sergio's tools, not those started only to list the models. */
    get sessions() { return runs.filter((run) => (run.options.mcpServers as Record<string, unknown> | undefined)?.pva !== undefined); },
    fn: (({ prompt, options }) => {
      const abort = (options as { abortController?: AbortController }).abortController;
      // An organization's limit: max runs as high, silently, as the SDK says it may.
      const limited = (level: string | null) => (level === "max" ? "high" : level);
      const state = { model: String(options?.model ?? "claude-opus-5-5"), effort: limited((options?.effort as string | undefined) ?? null) };
      const run: ClaudeRun = { options: options as Record<string, unknown>, received: [], calls: [], asked: 0, aborted: () => abort?.signal.aborted === true };
      runs.push(run);
      const init = () => ({ type: "system", subtype: "init", session_id: `cs-${runs.length}`, model: state.model, tools: [], mcp_servers: [{ name: "pva", status: "connected" }], ...(saysEffort ? { effort: state.effort } : {}) }) as unknown as SDKMessage;
      async function* messages(): AsyncGenerator<SDKMessage> {
        yield init();
        for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
          run.received.push({ text: message.message.content as string, model: state.model, effort: state.effort });
          if (saysEffort) yield init();
          yield { type: "assistant", parent_tool_use_id: null, message: { model: state.model, content: [{ type: "text", text: "On it." }] } } as unknown as SDKMessage;
          if (script.hold) await new Promise<void>((resolve) => { gate = () => { gate = null; resolve(); }; });
          yield { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01, num_turns: 1 } as unknown as SDKMessage;
        }
      }
      return Object.assign(messages(), {
        interrupt: vi.fn(async () => undefined),
        setModel: async (model?: string) => {
          run.calls.push(`setModel:${model ?? "(default)"}`);
          if (script.setModel === "fail") throw new Error("the model cannot be changed now");
          if (script.setModel === "hang") await new Promise(() => {});
          state.model = model ?? "claude-opus-5-5";
        },
        applyFlagSettings: async (settings: { effortLevel?: string | null }) => {
          run.calls.push(`effortLevel:${settings.effortLevel ?? "(default)"}`);
          state.effort = limited(settings.effortLevel ?? null);
        },
        supportedModels: async () => {
          script.modelsAsked += 1;
          run.asked += 1;
          if (script.modelsHang) await new Promise(() => {});
          if (script.modelsDelayMs) await tick(script.modelsDelayMs);
          return CLAUDE_MODELS;
        },
      });
    }) as QueryFn,
  };
  return script;
}

function claude(script = scriptedClaude(), env: NodeJS.ProcessEnv = { PATH: "/usr/bin" }, bounds: { choiceTimeoutMs?: number; listWaitMs?: number } = {}) {
  return (libraryRoot: string, bus: EventBus) => {
    const manager = new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", queryFn: script.fn, env, ...(bounds.choiceTimeoutMs ? { choiceTimeoutMs: bounds.choiceTimeoutMs } : {}) });
    if (bounds.listWaitMs) manager.runChoice.listWaitMs = bounds.listWaitMs;
    return manager;
  };
}

describe("the choice of the Claude agent's model and effort", () => {
  it("is nothing at first: GET / and the page say no choice, AVG_CLAUDE_MODEL as the default, and that a change takes hold at the next turn", async () => {
    const running = await gatewayOver(library(), claude(scriptedClaude(), { PATH: "/usr/bin", AVG_CLAUDE_MODEL: "claude-sonnet-5" }));
    expect((await info(running)).agent).toEqual({ backend: "claude", label: "Claude", choice: { model: null, effort: null }, defaultModel: "claude-sonnet-5", takesHold: "next-turn" });
    expect((await page(running)).agent).toMatchObject({ choice: { model: null, effort: null }, defaultModel: "claude-sonnet-5", takesHold: "next-turn" });
  });

  it("lists what Claude can run from the SDK, each model with the levels it takes, asked of a query that is sent no message and closed", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script));
    const list = await models(running);
    expect(list).toMatchObject({ backend: "claude", known: true });
    expect(list.models).toEqual([
      { id: "default", label: "Default (recommended)", description: "Opus 5.5", resolvesTo: "claude-opus-5-5", isDefault: true, takesEffort: true, efforts: ["low", "medium", "high", "xhigh", "max"] },
      { id: "sonnet", label: "Sonnet", description: "Sonnet 5", resolvesTo: "claude-sonnet-5", isDefault: false, takesEffort: true, efforts: ["low", "medium", "high"] },
      { id: "haiku", label: "Haiku", description: "Haiku 5", resolvesTo: "claude-haiku-5", isDefault: false, takesEffort: false, efforts: [] },
    ]);
    // Asked of a query of its own, started with no message: no turn, no session kept, no tools.
    expect(script.runs).toHaveLength(1);
    expect(script.runs[0]!.received).toEqual([]);
    expect(script.runs[0]!.options).toMatchObject({ persistSession: false, mcpServers: {}, allowedTools: [] });
    await waitFor(() => script.runs[0]!.aborted(), "the question's query closed");
    // Kept: asked again, it is not asked of the SDK again.
    await models(running);
    expect(script.modelsAsked).toBe(1);
  });

  it("asks a live session, when there is one, rather than starting a query for the question", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script));
    await say(running, "Hello.");
    await waitFor(() => script.runs[0]?.received.length === 1, "the turn");
    await models(running);
    expect(script.runs).toHaveLength(1);
    expect(script.runs[0]!.asked).toBe(1);
  });

  it("starts a session with the chosen model and effort, and keeps the choice beside the gateway's own files, not in the library", async () => {
    const script = scriptedClaude();
    const root = library();
    const running = await gatewayOver(root, claude(script, { PATH: "/usr/bin", AVG_CLAUDE_MODEL: "claude-haiku-5" }));
    const answer = await choose(running, { model: "sonnet", effort: "high" });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ backend: "claude", choice: { model: "sonnet", effort: "high" }, defaultModel: "claude-haiku-5", takesHold: "next-turn", checked: true });
    await say(running, "Hello.");
    await waitFor(() => script.sessions.at(-1)?.received.length === 1, "the turn");
    const session = script.sessions.at(-1)!;
    expect(session.options).toMatchObject({ model: "sonnet", effort: "high" });
    const file = join(running.keys, RUN_CHOICE_FILE);
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ choices: { claude: { model: "sonnet", effort: "high" } } });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(join(root, RUN_CHOICE_FILE))).toBe(false);
  });

  it("runs AVG_CLAUDE_MODEL and no effort when nothing is chosen, as before", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script, { PATH: "/usr/bin", AVG_CLAUDE_MODEL: "claude-haiku-5" }));
    await say(running, "Hello.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the turn");
    expect(script.sessions[0]!.options.model).toBe("claude-haiku-5");
    expect(script.sessions[0]!.options).not.toHaveProperty("effort");
  });

  it("keeps the choice across a restart of the gateway", async () => {
    const root = library();
    const first = await gatewayOver(root, claude());
    expect((await choose(first, { model: "default", effort: "xhigh" })).status).toBe(200);
    await first.stop();
    open.splice(open.indexOf(first), 1);
    const script = scriptedClaude();
    const second = await gatewayOver(root, claude(script), first.keys);
    expect((await info(second)).agent.choice).toEqual({ model: "default", effort: "xhigh" });
    await say(second, "Hello.");
    await waitFor(() => script.sessions.at(-1)?.received.length === 1, "the turn");
    expect(script.sessions.at(-1)!.options).toMatchObject({ model: "default", effort: "xhigh" });
  });

  it("refuses a model Claude does not offer, and a level the model does not take, with a code and a sentence, keeping nothing", async () => {
    const running = await gatewayOver(library(), claude());
    const model = await choose(running, { model: "gpt-6", effort: null });
    refused(model, 422, "MODEL_NOT_OFFERED");
    expect(model.body.message).toBe('Claude cannot run the model "gpt-6": it offers default, sonnet, haiku.');
    const level = await choose(running, { model: "sonnet", effort: "max" });
    refused(level, 422, "EFFORT_NOT_OFFERED");
    expect(level.body.message).toBe('Claude\'s model "sonnet" does not take the level "max": it takes low, medium, high.');
    refused(await choose(running, { model: "haiku", effort: "low" }), 422, "EFFORT_NOT_OFFERED");
    // A level without a model is held to the default model's levels.
    refused(await choose(running, { model: null, effort: "ultra" }), 422, "EFFORT_NOT_OFFERED");
    expect((await info(running)).agent.choice).toEqual({ model: null, effort: null });
    expect(existsSync(join(running.keys, RUN_CHOICE_FILE))).toBe(false);
  });

  it("takes a model by the id an alias stands for, and a level without a model by the default model's levels", async () => {
    const running = await gatewayOver(library(), claude());
    expect((await choose(running, { model: "claude-sonnet-5", effort: "low" })).status).toBe(200);
    expect((await choose(running, { model: null, effort: "max" })).status).toBe(200);
  });

  it("refuses a choice made with the gateway's token, which the agent holds: 403 OPERATOR_REQUIRED, nothing kept; the list stays readable", async () => {
    const running = await gatewayOver(library(), claude());
    const asAgent = await running.request("/api/agent/choice", { method: "PUT", body: { model: "sonnet", effort: "high" }, as: "agent" });
    refused(asAgent, 403, "OPERATOR_REQUIRED");
    expect(asAgent.body.message).toMatch(/Only the operator chooses .* Nothing was changed\.$/);
    // A clear is a choice too.
    refused(await running.request("/api/agent/choice", { method: "PUT", body: { model: null, effort: null }, as: "agent" }), 403, "OPERATOR_REQUIRED");
    // Refused before the body is read: who asks is settled first.
    refused(await running.request("/api/agent/choice", { method: "PUT", body: { nope: 1 }, as: "agent" }), 403, "OPERATOR_REQUIRED");
    expect((await info(running)).agent.choice).toEqual({ model: null, effort: null });
    expect(existsSync(join(running.keys, RUN_CHOICE_FILE))).toBe(false);
    expect((await running.request("/api/agent/models", { as: "agent" })).status).toBe(200);
    expect((await running.request("/api/agent/models", { as: "operator" })).status).toBe(200);
    expect((await choose(running, { model: "sonnet", effort: "high" })).status).toBe(200);
  });

  it("refuses a body that is not a choice, 400, keeping nothing", async () => {
    const running = await gatewayOver(library(), claude());
    refused(await running.request("/api/agent/choice", { method: "PUT", body: { model: "opus" } }), 400, "BAD_REQUEST");
    refused(await running.request("/api/agent/choice", { method: "PUT", body: { model: "a b", effort: null } }), 400, "BAD_REQUEST");
    refused(await running.request("/api/agent/choice", { method: "PUT", body: { model: null, effort: null, unit: SLUG } }), 400, "BAD_REQUEST");
  });

  it("names, on the unit's page, the model the live session said it runs and that it runs the present choice", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script));
    await say(running, "Hello.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the turn");
    const read = await until(running, "idle");
    expect(script.sessions[0]!.calls).toEqual([]);
    expect(read.session?.runs).toEqual({ model: "claude-opus-5-5", effort: null, choice: "held" });
  });

  it("gives a live session a change at its next turn, before the message, and says so in between", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script));
    await say(running, "First.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the first turn");
    await until(running, "idle");
    expect((await choose(running, { model: "sonnet", effort: "medium" })).status).toBe(200);
    expect((await page(running)).session?.runs?.choice).toBe("next-turn");
    await say(running, "Second.");
    await waitFor(() => script.sessions[0]!.received.length === 2, "the second turn");
    expect(script.sessions).toHaveLength(1);
    expect(script.sessions[0]!.calls).toEqual(["setModel:sonnet", "effortLevel:medium"]);
    expect(script.sessions[0]!.received[1]).toMatchObject({ text: expect.stringContaining("Second."), model: "sonnet", effort: "medium" });
    const read = await until(running, "idle");
    expect(read.session?.runs).toMatchObject({ model: "sonnet", choice: "held" });
  });

  it("never changes the model in the middle of a turn: a change made while one runs is given once it has ended", async () => {
    const script = scriptedClaude();
    script.hold = true;
    const running = await gatewayOver(library(), claude(script));
    await say(running, "First.");
    await waitFor(() => script.held, "the held turn");
    expect((await choose(running, { model: "haiku", effort: null })).status).toBe(200);
    await tick(50);
    expect(script.sessions[0]!.calls).toEqual([]);
    expect((await page(running)).session?.runs?.choice).toBe("next-turn");
    script.hold = false;
    script.release();
    await waitFor(() => script.sessions[0]!.calls.length === 2, "the change given after the turn");
    expect(script.sessions[0]!.calls).toEqual(["setModel:haiku", "effortLevel:(default)"]);
  });

  it("clears the choice: a live session goes back to AVG_CLAUDE_MODEL and its model's default effort, and the next session starts with them", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script, { PATH: "/usr/bin", AVG_CLAUDE_MODEL: "claude-haiku-5" }));
    expect((await choose(running, { model: "sonnet", effort: "low" })).status).toBe(200);
    await say(running, "First.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the first turn");
    await until(running, "idle");
    const cleared = await choose(running, { model: null, effort: null });
    expect(cleared.body).toMatchObject({ choice: { model: null, effort: null }, defaultModel: "claude-haiku-5" });
    await say(running, "Second.");
    await waitFor(() => script.sessions[0]!.received.length === 2, "the second turn");
    expect(script.sessions[0]!.calls).toEqual(["setModel:claude-haiku-5", "effortLevel:(default)"]);
    await running.request("/api/pi/stop", { method: "POST", body: { episode: SLUG } });
    await say(running, "Third.");
    await waitFor(() => script.sessions.length === 2 && script.sessions[1]!.received.length === 1, "a new session");
    expect(script.sessions[1]!.options.model).toBe("claude-haiku-5");
    expect(script.sessions[1]!.options).not.toHaveProperty("effort");
  });

  it("names the level the session says it runs, which the SDK may have lowered", async () => {
    const script = scriptedClaude(true);
    const running = await gatewayOver(library(), claude(script));
    expect((await choose(running, { model: "default", effort: "max" })).status).toBe(200);
    await say(running, "First.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the first turn");
    expect(script.sessions[0]!.options).toMatchObject({ model: "default", effort: "max" });
    // The scripted SDK runs max no higher than high, as an organization's limit would, and says so in its init.
    const read = await until(running, "idle");
    expect(read.agent.choice).toEqual({ model: "default", effort: "max" });
    expect(read.session?.runs).toEqual({ model: "default", effort: "high", choice: "held" });
  });
});

describe("a Claude session that does not take a change, or does not answer", () => {
  it("says the change waits for the unit's next session when setModel fails, never that the session runs it", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script));
    await say(running, "First.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the first turn");
    await until(running, "idle");
    script.setModel = "fail";
    expect((await choose(running, { model: "sonnet", effort: null })).status).toBe(200);
    await say(running, "Second.");
    await waitFor(() => script.sessions[0]!.received.length === 2, "the second turn");
    const read = await until(running, "idle");
    expect(read.session?.runs).toEqual({ model: "claude-opus-5-5", effort: null, choice: "next-session" });
  });

  it("hands the message over with the model it has when setModel never answers, and says the change waits for the next session", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script, { PATH: "/usr/bin" }, { choiceTimeoutMs: 200 }));
    await say(running, "First.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the first turn");
    await until(running, "idle");
    script.setModel = "hang";
    expect((await choose(running, { model: "sonnet", effort: null })).status).toBe(200);
    await say(running, "Second.");
    await waitFor(() => script.sessions[0]!.received.length === 2, "the second message handed over");
    const read = await until(running, "idle");
    expect(read.session?.runs?.choice).toBe("next-session");
  });

  it("answers the list, a choice and a clear within their bounds when a live session never says its models, and stops", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script, { PATH: "/usr/bin" }, { choiceTimeoutMs: 200, listWaitMs: 300 }));
    await say(running, "First.");
    await waitFor(() => script.sessions[0]?.received.length === 1, "the first turn");
    await until(running, "idle");
    script.modelsHang = true;
    // Clearing needs no list: it is answered without asking for one.
    const cleared = await choose(running, { model: null, effort: null });
    expect(cleared.body).toMatchObject({ choice: { model: null, effort: null }, checked: true });
    expect(script.modelsAsked).toBe(0);
    const chosen = await choose(running, { model: "sonnet", effort: null });
    expect(chosen.status).toBe(200);
    expect(chosen.body).toMatchObject({ choice: { model: "sonnet", effort: null }, checked: false, unchecked: expect.any(String) });
    const list = await models(running);
    expect(list).toMatchObject({ known: false, reason: expect.any(String) });
    const stopped = Date.now();
    await running.stop();
    expect(Date.now() - stopped).toBeLessThan(5_000);
  }, 30_000);

  it("gives no change for a message sent while a turn runs: it waits for the turn after", async () => {
    const script = scriptedClaude();
    script.hold = true;
    const running = await gatewayOver(library(), claude(script));
    await say(running, "First.");
    await waitFor(() => script.held, "the held turn");
    expect((await choose(running, { model: "haiku", effort: null })).status).toBe(200);
    await say(running, "During.");
    await tick(50);
    expect(script.sessions[0]!.calls).toEqual([]);
    script.hold = false;
    script.release();
    await waitFor(() => script.sessions[0]!.received.length === 2, "the message sent during the turn");
    expect(script.sessions[0]!.received[1]!.model).toBe("claude-opus-5-5");
    await waitFor(() => script.sessions[0]!.calls.length === 2, "the change given once no turn is open");
    expect(script.sessions[0]!.calls).toEqual(["setModel:haiku", "effortLevel:(default)"]);
  });

  it("asks the SDK once for two lists asked at once", async () => {
    const script = scriptedClaude();
    script.modelsDelayMs = 200;
    const running = await gatewayOver(library(), claude(script));
    await Promise.all([models(running), models(running)]);
    expect(script.modelsAsked).toBe(1);
  });

  it("starts the query that lists the models without the gateway's token, its address or the agent's .env", async () => {
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script, { PATH: "/usr/bin", AVG_GATEWAY_TOKEN: "agent-token", AVG_GATEWAY_URL: "http://127.0.0.1:1", SERGIO_ENV_FILE: "/repo/.env" }));
    await models(running);
    const env = script.runs[0]!.options.env as Record<string, string>;
    expect(env.PATH).toBe("/usr/bin");
    expect(env).not.toHaveProperty("AVG_GATEWAY_TOKEN");
    expect(env).not.toHaveProperty("AVG_GATEWAY_URL");
    expect(env).not.toHaveProperty("SERGIO_ENV_FILE");
  });
});

describe("a choice that cannot be held to a list", () => {
  it("is kept unchecked, and the answer says why", async () => {
    const script = scriptedClaude();
    const fn: QueryFn = (params) => Object.assign(script.fn(params), { supportedModels: async () => { throw new Error("Claude Code is not logged in"); } });
    const running = await gatewayOver(library(), (libraryRoot, bus) => new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", queryFn: fn, env: { PATH: "/usr/bin" } }));
    const list = await models(running);
    expect(list).toMatchObject({ known: false, models: [], reason: expect.stringContaining("Claude Code is not logged in") });
    const answer = await choose(running, { model: "claude-future-9", effort: "high" });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ checked: false, unchecked: expect.stringContaining("Claude Code is not logged in") });
  });
});

describe("an agent whose model cannot be chosen", () => {
  it("is refused 503 AGENT_NOT_CHOOSABLE, and GET / names it without a choice", async () => {
    const running = await gatewayOver(library(), (libraryRoot, bus) => {
      const manager = new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", queryFn: scriptedClaude().fn, env: { PATH: "/usr/bin" } });
      Object.defineProperty(manager, "runChoice", { value: undefined });
      return manager;
    });
    refused(await choose(running, { model: null, effort: null }), 503, "AGENT_NOT_CHOOSABLE");
    refused(await running.request("/api/agent/models"), 503, "AGENT_NOT_CHOOSABLE");
    expect((await info(running)).agent).toEqual({ backend: "claude", label: "Claude" });
  });
});

describe("checkChoice", () => {
  const list = [
    { id: "a", label: "A", isDefault: true, takesEffort: true, efforts: ["low", "high"] },
    { id: "b", label: "B", isDefault: false, takesEffort: false, efforts: [] },
  ];
  it("holds a model offered, and a level of the model chosen or, with none, of the default", () => {
    expect(checkChoice("X", { model: "a", effort: "low" }, list, null)).toBeNull();
    expect(checkChoice("X", { model: null, effort: "high" }, list, null)).toBeNull();
    expect(checkChoice("X", { model: null, effort: null }, list, null)).toBeNull();
  });
  it("says it cannot hold a level when the default the gateway names is not in the list", () => {
    expect(checkChoice("X", { model: null, effort: "low" }, list, "c")).toEqual({ unchecked: expect.stringContaining('"c"') });
  });
});

describe("the file the choice is kept in", () => {
  it("keeps each backend's choice, and reads a file it cannot use as nothing chosen, saying so", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-choice-file-"));
    const warned: string[] = [];
    const file = new RunChoiceFile(join(dir, "sub", RUN_CHOICE_FILE), (message) => warned.push(message));
    expect(file.read("claude")).toEqual({ model: null, effort: null });
    file.write("claude", { model: "opus", effort: null });
    file.write("codex", { model: "gpt-6.2-sol", effort: "high" });
    expect(file.read("claude")).toEqual({ model: "opus", effort: null });
    expect(file.read("codex")).toEqual({ model: "gpt-6.2-sol", effort: "high" });
    writeFileSync(file.path, "{ not json");
    expect(file.read("claude")).toEqual({ model: null, effort: null });
    expect(warned).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads a choice the schema does not take as nothing chosen, saying once where and which field, never its value", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-choice-file-"));
    const warned: string[] = [];
    const file = new RunChoiceFile(join(dir, RUN_CHOICE_FILE), (message) => warned.push(message));
    writeFileSync(file.path, JSON.stringify({ choices: { claude: { model: "claude opus", effort: "Very High" }, codex: { model: "gpt-6.2-sol", effort: "low" } } }));
    expect(file.read("claude")).toEqual({ model: null, effort: null });
    expect(file.read("claude")).toEqual({ model: null, effort: null });
    expect(file.read("codex")).toEqual({ model: "gpt-6.2-sol", effort: "low" });
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(file.path);
    expect(warned[0]).toContain("model");
    expect(warned[0]).not.toContain("claude opus");
    expect(warned[0]).not.toContain("Very High");
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts with nothing chosen from a hand-edited file, GET / holding to its schema", async () => {
    const keys = mkdtempSync(join(tmpdir(), "agent-choice-keys-"));
    writeFileSync(join(keys, RUN_CHOICE_FILE), JSON.stringify({ choices: { claude: { model: "claude opus", effort: "Very High" } } }));
    const script = scriptedClaude();
    const running = await gatewayOver(library(), claude(script), keys);
    expect((await info(running)).agent).toMatchObject({ choice: { model: null, effort: null } });
  });

  it("refuses to start when the configured file's place is in the library, even as a link to a file outside it", async () => {
    const root = library();
    const outside = mkdtempSync(join(tmpdir(), "agent-choice-outside-"));
    writeFileSync(join(outside, RUN_CHOICE_FILE), "{}");
    symlinkSync(join(outside, RUN_CHOICE_FILE), join(root, RUN_CHOICE_FILE));
    const keys = mkdtempSync(join(tmpdir(), "agent-choice-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    config.agentChoiceFile = join(root, RUN_CHOICE_FILE);
    await expect(createGateway(config, resolveToken(config.token), undefined, { agent: ({ libraryRoot, bus }) => claude()(libraryRoot, bus) }))
      .rejects.toThrow(/agent choice file .* is inside the library root/);
  });
});

// ── Pi, over its RPC (scripted) ─────────────────────────────────────────────

const SCRIPTED_PI = join(dirname(fileURLToPath(import.meta.url)), "support", "scripted-pi.mjs");

function scriptedPi() {
  const dir = mkdtempSync(join(tmpdir(), "agent-choice-pi-"));
  const command = join(dir, "pi");
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${SCRIPTED_PI}" "${dir}" "$@"\n`, { mode: 0o755 });
  const lines = (name: string) => existsSync(join(dir, name))
    ? readFileSync(join(dir, name), "utf-8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as any)
    : [];
  return {
    dir,
    lines,
    make: (libraryRoot: string, bus: EventBus) => new PiProcessManager({ libraryRoot, bus, piCommand: command, agentExtension: "" }),
  };
}

async function piChosen(running: Running): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if ((await running.request("/health")).body.pi.status !== "unknown") return;
    await tick();
  }
  throw new Error("the gateway never chose its Pi");
}

describe("the choice of Pi's model and thinking level", () => {
  it("lists Pi's models from a Pi started only for the question, with no session, extension or prompt, each with the levels Pi gives it", async () => {
    const pi = scriptedPi();
    const running = await gatewayOver(library(), pi.make);
    await piChosen(running);
    const list = await models(running);
    expect(list).toMatchObject({ backend: "pi", known: true });
    expect(list.models).toEqual([
      { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5", isDefault: true, takesEffort: true, efforts: ["off", "minimal", "low", "medium", "high", "xhigh"] },
      { id: "openai/gpt-6.2-sol", label: "GPT-6.2-Sol", isDefault: false, takesEffort: true, efforts: ["off", "minimal", "low", "medium", "high"] },
      { id: "local/tiny", label: "Tiny", isDefault: false, takesEffort: false, efforts: [] },
    ]);
    const asked = pi.lines("argv.jsonl");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toEqual(expect.arrayContaining(["--mode", "rpc", "--no-session", "--no-extensions", "--no-skills", "--offline"]));
    expect(pi.lines("commands.jsonl").map((command) => command.type)).toEqual(["get_state", "get_available_models"]);
    expect(pi.lines("received.jsonl")).toEqual([]);
  });

  it("starts the next session with the chosen model and level on Pi's command line, and says a live one keeps its own until then", async () => {
    const pi = scriptedPi();
    const running = await gatewayOver(library(), pi.make);
    await piChosen(running);
    expect((await info(running)).agent).toMatchObject({ takesHold: "next-session", defaultModel: null });
    await say(running, "First.");
    await waitFor(() => pi.lines("received.jsonl").length === 1, "the first turn");
    expect((await until(running, "idle")).session?.runs).toEqual({ model: "anthropic/claude-opus-5-5", effort: "medium", choice: "held" });
    const answer = await choose(running, { model: "openai/gpt-6.2-sol", effort: "high" });
    expect(answer.body).toMatchObject({ takesHold: "next-session", checked: true });
    expect((await page(running)).session?.runs?.choice).toBe("next-session");
    // Nothing is sent to the live Pi: its set_model would rewrite the operator's own Pi settings.
    expect(pi.lines("commands.jsonl").some((command) => command.type === "set_model" || command.type === "set_thinking_level")).toBe(false);
    await running.request("/api/pi/stop", { method: "POST", body: { episode: SLUG } });
    await say(running, "Second.");
    await waitFor(() => pi.lines("received.jsonl").length === 2, "the second turn");
    const session = pi.lines("argv.jsonl").filter((argv: string[]) => argv.includes("--session-id")).at(-1) as string[];
    expect(session.slice(session.indexOf("--model"), session.indexOf("--model") + 2)).toEqual(["--model", "openai/gpt-6.2-sol"]);
    expect(session.slice(session.indexOf("--thinking"), session.indexOf("--thinking") + 2)).toEqual(["--thinking", "high"]);
    expect((await page(running)).session?.runs).toEqual({ model: "openai/gpt-6.2-sol", effort: "high", choice: "held" });
  });

  it("refuses a level Pi does not give the model", async () => {
    const pi = scriptedPi();
    const running = await gatewayOver(library(), pi.make);
    await piChosen(running);
    refused(await choose(running, { model: "openai/gpt-6.2-sol", effort: "xhigh" }), 422, "EFFORT_NOT_OFFERED");
    refused(await choose(running, { model: "anthropic/nothing", effort: null }), 422, "MODEL_NOT_OFFERED");
  });
});

// ── Codex, over its app-server (scripted) ───────────────────────────────────

const SCRIPTED_CODEX = join(dirname(fileURLToPath(import.meta.url)), "support", "scripted-codex.mjs");

function scriptedCodex() {
  const dir = mkdtempSync(join(tmpdir(), "agent-choice-codex-"));
  const command = join(dir, "codex");
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${SCRIPTED_CODEX}" "${dir}" "$@"\n`, { mode: 0o755 });
  const lines = (name: string) => existsSync(join(dir, name))
    ? readFileSync(join(dir, name), "utf-8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as any)
    : [];
  const codexOptions = (libraryRoot: string, bus: EventBus) => ({ libraryRoot, bus, codexCommand: command, repoRoot: "/repo", env: { PATH: process.env.PATH ?? "", HOME: dir } });
  return {
    dir,
    lines,
    requests: (method: string) => lines("requests.jsonl").filter((request) => request.method === method).map((request) => request.params),
    options: codexOptions,
    make: (libraryRoot: string, bus: EventBus) => new CodexSessionManager(codexOptions(libraryRoot, bus)),
  };
}

describe("the choice of Codex's model and effort", () => {
  it("lists Codex's models from `model/list`, asked of an app-server that starts no thread, with each model's levels and its default", async () => {
    const codex = scriptedCodex();
    const running = await gatewayOver(library(), codex.make);
    const list = await models(running);
    expect(list).toMatchObject({ backend: "codex", known: true });
    expect(list.models).toEqual([
      { id: "gpt-6.3-astra", label: "GPT-6.3-Astra", description: "Our most capable model.", isDefault: true, takesEffort: true, efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "low" },
      { id: "gpt-6.2-sol", label: "GPT-6.2-Sol", description: "Fast.", isDefault: false, takesEffort: true, efforts: ["low", "medium", "high"], defaultEffort: "medium" },
    ]);
    expect(codex.requests("thread/start")).toEqual([]);
    expect(codex.requests("turn/start")).toEqual([]);
  });

  it("starts the thread with the chosen model and gives each turn the chosen model and effort; a change is given at the next turn, never into a running one", async () => {
    const codex = scriptedCodex();
    const running = await gatewayOver(library(), codex.make);
    expect((await choose(running, { model: "gpt-6.2-sol", effort: "high" })).body).toMatchObject({ takesHold: "next-turn", checked: true });
    await say(running, "First.");
    await waitFor(() => codex.lines("received.jsonl").length === 1, "the first turn");
    expect(codex.requests("thread/start")[0]).toMatchObject({ model: "gpt-6.2-sol" });
    expect(codex.requests("turn/start")[0]).toMatchObject({ model: "gpt-6.2-sol", effort: "high" });
    expect((await until(running, "idle")).session?.runs).toEqual({ model: "gpt-6.2-sol", effort: "high", choice: "held" });

    expect((await choose(running, { model: "gpt-6.3-astra", effort: "xhigh" })).status).toBe(200);
    expect((await page(running)).session?.runs?.choice).toBe("next-turn");
    await say(running, "Second.");
    await waitFor(() => codex.lines("received.jsonl").length === 2, "the second turn");
    expect(codex.requests("turn/start")[1]).toMatchObject({ model: "gpt-6.3-astra", effort: "xhigh" });
    expect((await until(running, "idle")).session?.runs).toEqual({ model: "gpt-6.3-astra", effort: "xhigh", choice: "held" });
  }, 30_000);

  it("gives a live thread back the model and effort it started with when the choice is cleared", async () => {
    const codex = scriptedCodex();
    const running = await gatewayOver(library(), codex.make);
    await say(running, "First.");
    await waitFor(() => codex.lines("received.jsonl").length === 1, "the first turn");
    await until(running, "idle");
    expect(codex.requests("turn/start")[0]).not.toHaveProperty("model");
    expect((await choose(running, { model: "gpt-6.2-sol", effort: "low" })).status).toBe(200);
    await say(running, "Second.");
    await waitFor(() => codex.lines("received.jsonl").length === 2, "the second turn");
    await until(running, "idle");
    expect((await choose(running, { model: null, effort: null })).status).toBe(200);
    await say(running, "Third.");
    await waitFor(() => codex.lines("received.jsonl").length === 3, "the third turn");
    // The thread's own, as thread/start said them.
    expect(codex.requests("turn/start")[2]).toMatchObject({ model: "scripted", effort: "medium" });
    expect((await until(running, "idle")).session?.runs).toEqual({ model: "scripted", effort: "medium", choice: "held" });
  }, 30_000);

  it("says a clear waits for the next session when the thread started with a chosen model, whose own model Codex never said", async () => {
    const codex = scriptedCodex();
    const running = await gatewayOver(library(), codex.make);
    expect((await choose(running, { model: "gpt-6.2-sol", effort: "high" })).status).toBe(200);
    await say(running, "First.");
    await waitFor(() => codex.lines("received.jsonl").length === 1, "the first turn");
    expect(codex.requests("thread/start")[0]).toMatchObject({ model: "gpt-6.2-sol" });
    await until(running, "idle");
    expect((await choose(running, { model: null, effort: null })).status).toBe(200);
    await say(running, "Second.");
    await waitFor(() => codex.lines("received.jsonl").length === 2, "the second turn");
    // What thread/start answered was the choice's model, not the thread's own: there is nothing to give back.
    expect(codex.requests("turn/start")[1]).not.toHaveProperty("model");
    const read = await until(running, "idle");
    expect(read.session?.runs?.choice).toBe("next-session");
  }, 30_000);

  it("gives a message sent while a turn runs no change: it is steered into that turn, and the change waits for the next turn/start", async () => {
    const codex = scriptedCodex();
    const running = await gatewayOver(library(), codex.make);
    writeFileSync(join(codex.dir, "hold"), "");
    await say(running, "First.");
    await waitFor(() => existsSync(join(codex.dir, "holding")), "the held turn");
    expect((await choose(running, { model: "gpt-6.2-sol", effort: "low" })).status).toBe(200);
    await say(running, "Into the turn.");
    await waitFor(() => codex.requests("turn/steer").length === 1, "the steer");
    expect(codex.requests("turn/steer")[0]).not.toHaveProperty("model");
    expect(codex.requests("turn/steer")[0]).not.toHaveProperty("effort");
    expect((await page(running)).session?.runs?.choice).toBe("next-turn");
    rmSync(join(codex.dir, "hold"), { force: true });
    writeFileSync(join(codex.dir, "release"), "");
    await until(running, "idle");
    await say(running, "Next.");
    await waitFor(() => codex.requests("turn/start").length === 2, "the next turn");
    expect(codex.requests("turn/start")[1]).toMatchObject({ model: "gpt-6.2-sol", effort: "low" });
  }, 30_000);

  it("refuses a level the model does not take", async () => {
    const codex = scriptedCodex();
    const running = await gatewayOver(library(), codex.make);
    refused(await choose(running, { model: "gpt-6.2-sol", effort: "xhigh" }), 422, "EFFORT_NOT_OFFERED");
  });
});

describe("a message to an agent whose folder decides what it runs (ADR-0114)", () => {
  const SAID = /(Claude Code|Pi|Codex) was not started: \S+\/\.env is in the folder it starts in, and it names AVG_TTS_WORKER_URL, .*read the line.*take AVG_TTS_WORKER_URL out of it, then send the message again\. If it is yours, set AVG_TTS_WORKER_URL in the environment you start the gateway from .*, and start it again$/;

  it("Codex, asked of its login in the library before any message, is not available for that reason, in the same words, until the file is mended", async () => {
    const root = library();
    writeFileSync(join(root, ".env"), "AVG_TTS_WORKER_URL=http://voice.example\n");
    const codex = scriptedCodex();
    const running = await gatewayOver(root, (libraryRoot, bus) => new CodexSessionManager({ ...codex.options(libraryRoot, bus), loginRecheckMs: 0 }));
    const health = async () => (await running.request("/health")).body.pi.status as string;
    // which Codex, and then its login: until both are said a message is taken
    while (await health() === "unknown") await tick();
    const answer = await running.request(`${UNIT}/messages`, { method: "POST", body: { text: "Hello." } });
    expect([answer.status, answer.body.error]).toEqual([503, "AGENT_NOT_WIRED"]);
    expect(answer.body.message).toMatch(SAID);
    expect(answer.body.message).toMatch(/^Codex was not started/);
    writeFileSync(join(root, ".env"), "FAL_KEY=made-up\n");
    // a page read asks again; /health only says what is known
    while (await health() !== "ready") { await page(running); await tick(); }
    await say(running, "Hello.");
  }, 30_000);

  const LIBRARY = (root: string) => root;
  const THE_SECOND = (root: string) => join(root, CHANNEL, "series", SERIES, "episodes", "second");
  const THE_UNIT = (root: string) => join(root, CHANNEL, "series", SERIES, "episodes", EPISODE);
  /** What decides what a runtime does in a folder, and what is said of it. */
  const FILES = {
    ".env": { text: "AVG_TTS_WORKER_URL=http://voice.example\n", says: SAID },
    "bunfig.toml": { text: 'preload = ["./anything.mjs"]\n', says: /(Claude Code|Pi|Codex) was not started: \S+\/bunfig\.toml is in the folder it starts in, and .*Move that file out of the library, then send the message again$/ },
  } as const;
  /** Each folder an agent, or the server of Sergio's tools it starts, is started in. */
  const STARTED_IN = [["claude", "the library", LIBRARY], ["pi", "the unit's folder", THE_UNIT], ["codex", "the unit's folder", THE_UNIT], ["codex", "the library", LIBRARY]] as const;

  /** That a message was not handed over, and the answer and the unit's record say why in the gateway's words. */
  async function notTaken(running: Running, answer: { status: number; body: any }, says: RegExp) {
    expect(answer.status, JSON.stringify(answer.body)).toBe(502);
    expect(validateAgentSession(AGENT_SESSION_ROUTES[MESSAGES_ROUTE] as "AgentMessageAnswer", answer.body)).toEqual([]);
    expect(answer.body.handedOver).toBe(false);
    expect(answer.body.failure.error).toMatch(says);
    expect(answer.body.failure.error).toMatch(/^(Claude|Pi|Codex) did not take the message: (Claude Code|Pi|Codex) was not started/);
    // and read again it says the same
    expect(JSON.stringify(await page(running))).toContain("was not started: ");
  }

  describe.each([".env", "bunfig.toml"] as const)("%s", (file) => {
    it.each(STARTED_IN)("%s, in %s: is not taken, and the unit's record says which file, why and what to do, in the gateway's words", async (agent, _where, folderOf) => {
      const root = library();
      const codex = scriptedCodex();
      const makes = { claude: () => claude(), pi: () => scriptedPi().make, codex: () => codex.make };
      const running = await gatewayOver(root, makes[agent]());
      // written once Codex has said that it is logged in, and before any session
      if (agent === "codex") while ((await running.request("/health")).body.pi.status !== "ready") await tick();
      const started = codex.lines("starts.jsonl").length;
      writeFileSync(join(folderOf(root), file), FILES[file].text);
      await notTaken(running, await running.request(`${UNIT}/messages`, { method: "POST", body: { text: "Hello." } }), FILES[file].says);
      expect(codex.lines("starts.jsonl")).toHaveLength(started);
      // taken away, the next message is taken
      rmSync(join(folderOf(root), file));
      await say(running, "Hello.");
    }, 30_000);

    it("Codex, in the library, before it has said whether it is logged in: the message fails in the same words, and nothing is started for it", async () => {
      const root = library();
      const codex = scriptedCodex();
      writeFileSync(join(codex.dir, "hold-login"), "");
      const running = await gatewayOver(root, codex.make);
      await waitFor(() => existsSync(join(codex.dir, "login-holding")), "the question of the login");
      writeFileSync(join(root, file), FILES[file].text);
      try {
        await notTaken(running, await running.request(`${UNIT}/messages`, { method: "POST", body: { text: "Hello." } }), FILES[file].says);
        // the one start is the question's
        expect(codex.lines("starts.jsonl")).toHaveLength(1);
        expect(codex.requests("thread/start")).toEqual([]);
      } finally {
        // whatever came of it, nobody waits on for an answer that does not come
        rmSync(join(codex.dir, "hold-login"));
      }
    }, 30_000);

    it("Codex, in the library, while it is being chosen: the message fails in the same words, and nothing is started", async () => {
      const root = library();
      const codex = scriptedCodex();
      let choose: () => void = () => undefined;
      const chosen = new Promise<void>((done) => { choose = done; });
      const running = await gatewayOver(root, (libraryRoot, bus) => new CodexSessionManager({
        ...codex.options(libraryRoot, bus), versionOf: async (line) => { await chosen; return askVersionOrSilence(line); },
      }));
      const answer = running.request(`${UNIT}/messages`, { method: "POST", body: { text: "Hello." } });
      while (!JSON.stringify(await page(running)).includes("Hello.")) await tick();
      // it comes while the message waits
      writeFileSync(join(root, file), FILES[file].text);
      choose();
      await notTaken(running, await answer, FILES[file].says);
      expect(codex.lines("starts.jsonl")).toEqual([]);
    }, 30_000);
  });

  it.each([["the unit's folder", THE_SECOND], ["the library", LIBRARY]] as const)("a session of Codex's not started for a file in %s ends no other, where one has to end for a new one; and /health says why until one starts", async (_where, folderOf) => {
    const root = library();
    mkdirSync(THE_SECOND(root), { recursive: true });
    const codex = scriptedCodex();
    const running = await gatewayOver(root, (libraryRoot, bus) => new CodexSessionManager({ ...codex.options(libraryRoot, bus), maxProcesses: 1 }));
    await say(running, "First.");
    const live = (await until(running, "idle")).session;
    expect(live).not.toBeNull();
    writeFileSync(join(folderOf(root), "bunfig.toml"), FILES["bunfig.toml"].text);
    const second = UNIT.replace(`/${EPISODE}/`, "/second/");
    const answer = await running.request(`${second}/messages`, { method: "POST", body: { text: "Hello." } });
    expect([answer.status, answer.body.handedOver]).toEqual([502, false]);
    expect(answer.body.failure.error).toMatch(FILES["bunfig.toml"].says);
    // the first goes on, the same one
    expect((await page(running)).session).toMatchObject({ sessionId: (live as { sessionId: string }).sessionId });
    expect((await running.request("/health")).body.pi).toMatchObject({ status: "down", detail: expect.stringMatching(/^The last Codex session did not start: Codex was not started: \S+\/bunfig\.toml/) });
    // taken away, the second is started, and the first makes room for it
    rmSync(join(folderOf(root), "bunfig.toml"));
    expect((await running.request(`${second}/messages`, { method: "POST", body: { text: "Hello." } })).status).toBe(202);
    expect((await page(running)).session).toBeNull();
    expect((await running.request("/health")).body.pi.status).toBe("ready");
  }, 30_000);

  it.each(STARTED_IN.filter(([agent]) => agent !== "claude"))("%s, in %s: the refusal is asked again when /health is, with no message sent: gone with its file, and in the words of the file that is there", async (agent, _where, folderOf) => {
    const root = library();
    const makes = { claude: () => claude(), pi: () => scriptedPi().make, codex: () => scriptedCodex().make };
    const running = await gatewayOver(root, makes[agent]());
    const health = async () => (await running.request("/health")).body.pi as { status: string; detail: string };
    while ((await health()).status !== "ready") await tick();
    const file = (name: keyof typeof FILES) => join(folderOf(root), name);
    writeFileSync(file("bunfig.toml"), FILES["bunfig.toml"].text);
    await notTaken(running, await running.request(`${UNIT}/messages`, { method: "POST", body: { text: "Hello." } }), FILES["bunfig.toml"].says);
    expect(await health()).toMatchObject({ status: "down", detail: expect.stringMatching(FILES["bunfig.toml"].says) });
    // another file in its place
    rmSync(file("bunfig.toml"));
    writeFileSync(file(".env"), FILES[".env"].text);
    expect(await health()).toMatchObject({ status: "down", detail: expect.stringMatching(FILES[".env"].says) });
    rmSync(file(".env"));
    expect((await health()).status).toBe("ready");
    // no start was refused since: one that comes now is not one that refused a session
    writeFileSync(file(".env"), FILES[".env"].text);
    expect((await health()).status).toBe("ready");
  }, 30_000);

  it("a session of Codex's already live goes on when such a file comes, and the next one is not started", async () => {
    const root = library();
    const codex = scriptedCodex();
    let manager!: CodexSessionManager;
    const running = await gatewayOver(root, (libraryRoot, bus) => (manager = new CodexSessionManager(codex.options(libraryRoot, bus))));
    // the question of the login has a Codex of its own: it is answered and gone, so that what follows is of the session's alone
    await manager.choosing();
    await manager.askLogin();
    await say(running, "First.");
    await until(running, "idle");
    const started = codex.lines("starts.jsonl").length;
    writeFileSync(join(root, "bunfig.toml"), FILES["bunfig.toml"].text);
    await say(running, "Second.");
    await waitFor(() => codex.lines("received.jsonl").length === 2, "the second turn");
    await until(running, "idle");
    writeWhole(join(codex.dir, "die"), "ended");
    while ((await page(running)).session) await tick();
    await notTaken(running, await running.request(`${UNIT}/messages`, { method: "POST", body: { text: "Third." } }), FILES["bunfig.toml"].says);
    expect(codex.lines("starts.jsonl")).toHaveLength(started);
  }, 30_000);
});
