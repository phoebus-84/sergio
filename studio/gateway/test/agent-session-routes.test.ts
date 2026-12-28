// ---------------------------------------------------------------------------
// A unit's session with the agent, through the gateway (#188, ADR-0064)
// ---------------------------------------------------------------------------
// No client could reach the agent through the gateway, and nothing of a
// conversation was kept: the web studio's bar posts to /api/intent, which no
// gateway mounts. These run a real gateway on a scratch library holding an
// episode and a film with a scene and a shot, on each backend: Claude given a
// scripted query() as claude-manager.test.ts does, Pi given a scripted
// process that speaks Pi's RPC (support/scripted-pi.mjs, #206), and Codex a
// scripted `codex app-server` (support/scripted-codex.mjs, #271). Every
// answer is held to the schema @studio/contracts has for it.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AGENT_SESSION_ROUTES, validateAgentSession, type AgentSessionDefinition } from "@studio/contracts/src/agent-session.mjs";
import { GATEWAY_INFO_ROUTES, validateGatewayInfo } from "@studio/contracts/src/gateway-info.mjs";
import { AGENT_SESSION_PATH, episodePath } from "@studio/contracts/src/layout.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import type { AgentEntry, AgentSessionPage } from "@studio/contracts/bindings/ts/agent-session.ts";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";
import { PiProcessManager, type SessionHandle } from "../src/rpc/process-manager.js";
import { MAX_PI_LINE_BYTES } from "../src/rpc/client.js";
import { LEAST_PI_VERSION } from "../src/rpc/pi-choice.js";
import { CodexSessionManager, PVA_TOOL_TIMEOUT_SEC } from "../src/rpc/codex-manager.js";
import { RENTED_DELETE_SECONDS, RENTED_HOLD_WAIT_SECONDS, RENTED_MAX_SECONDS } from "@studio/agent/src/rented.ts";
import { BLENDER_LOCK_WAIT_SECONDS } from "@studio/agent/src/blender-place.ts";
import { LEAST_CODEX_VERSION } from "../src/rpc/codex-choice.js";
import type { AgentBackend, AgentSessionManager } from "../src/rpc/agent-sessions.js";
import type { TurnFiles } from "../src/rpc/turn-files.js";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { writeWhole } from "./support/whole-file.js";

const CHANNEL = "open-source-atlas";
const SERIES = "runtime-guides";
const EPISODE = "pipeline-runtime-tour";
const FILM = "tide";
const SCENE = "010-shore";
const SHOT = "020-close";
const MARKER = "TOOL-INPUT-AND-OUTPUT-MARKER";

const unitPath = (channel: string, series: string, episode: string) =>
  `/api/channels/${channel}/series/${series}/episodes/${episode}/agent`;
const EPISODE_UNIT = unitPath(CHANNEL, SERIES, EPISODE);

/** A library with an episode of a channel's series, and a film with a scene and a shot. */
function library(): string {
  const root = mkdtempSync(join(tmpdir(), "agent-session-library-"));
  const episode = join(root, CHANNEL, "series", SERIES, "episodes", EPISODE);
  mkdirSync(join(episode, "journal"), { recursive: true });
  writeFileSync(join(episode, "journal", "events.jsonl"), "");
  writeFileSync(join(episode, "script.md"), "# Script\n");
  createFilm(root, { slug: FILM, title: "Tide", logline: "The sea comes in.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: FILM, slug: SCENE, title: "Shore" });
  createShot(root, { film: FILM, scene: SCENE, slug: SHOT, title: "Close", source: "generated" });
  return root;
}

// ── The scripted agent ──────────────────────────────────────────────────────

interface Script {
  /** Every turn's text, as the agent received it. */
  received: string[];
  /** query() calls: one per session started. */
  starts: number;
  interrupts: number;
  /** Let the turn in progress end. */
  release(): void;
  /** A turn is held before its end. */
  readonly held: boolean;
  /** Hold every turn before its end until released. */
  hold: boolean;
  /** Make the next session fail to start. */
  failStart: string | null;
  fn: QueryFn;
}

/**
 * A query() that answers each message by saying something, calling two tools
 * (the second fails) given a marker in their input and output, saying
 * something else, and ending the turn, held before the end while `hold`.
 * An interrupt ends the turn in progress as the SDK does: with an error result.
 */
function scriptedAgent(): Script {
  let gate: { open: () => void; promise: Promise<"released" | "interrupted"> } | null = null;
  let interrupted: (() => void) | null = null;
  const script: Script = {
    received: [],
    starts: 0,
    interrupts: 0,
    hold: false,
    failStart: null,
    release: () => gate?.open(),
    get held() { return gate !== null; },
    fn: ({ prompt }) => {
      if (script.failStart) {
        const reason = script.failStart;
        script.failStart = null;
        throw new Error(reason);
      }
      script.starts += 1;
      const n = script.starts;
      async function* messages(): AsyncGenerator<SDKMessage> {
        yield { type: "system", subtype: "init", session_id: `cs-${n}`, model: "claude-test", tools: ["Read"], mcp_servers: [{ name: "pva", status: "connected" }] } as unknown as SDKMessage;
        for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
          const turn = script.received.push(message.message.content as string);
          yield { type: "assistant", parent_tool_use_id: null, message: { content: [
            { type: "text", text: `On it (${turn}).` },
            { type: "tool_use", id: `tu-${turn}-a`, name: "Read", input: { file_path: MARKER } },
            { type: "tool_use", id: `tu-${turn}-b`, name: "mcp__pva__pva_journal", input: { note: MARKER } },
          ] } } as unknown as SDKMessage;
          yield { type: "user", parent_tool_use_id: null, message: { role: "user", content: [
            { type: "tool_result", tool_use_id: `tu-${turn}-a`, content: MARKER },
            { type: "tool_result", tool_use_id: `tu-${turn}-b`, is_error: true, content: [{ type: "text", text: MARKER }] },
          ] } } as unknown as SDKMessage;
          yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: `Done (${turn}).` }] } } as unknown as SDKMessage;
          let how: "released" | "interrupted" = "released";
          if (script.hold) {
            let open!: () => void;
            const promise = new Promise<"released" | "interrupted">((resolve) => {
              open = () => resolve("released");
              interrupted = () => resolve("interrupted");
            });
            gate = { open, promise };
            how = await promise;
            gate = null;
          }
          yield how === "interrupted"
            ? { type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"], total_cost_usd: 0.001, num_turns: 1 } as unknown as SDKMessage
            : { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01 * turn, num_turns: 3 } as unknown as SDKMessage;
        }
      }
      return Object.assign(messages(), {
        interrupt: vi.fn(async () => {
          script.interrupts += 1;
          interrupted?.();
          interrupted = null;
        }),
      });
    },
  };
  return script;
}

// ── A gateway over the library ──────────────────────────────────────────────

/**
 * The Claude backend, whose hand-over of a person's message throws while
 * `refuse` holds a reason: the session is there, and a turn may be open in it.
 */
class RefusingManager extends ClaudeSessionManager {
  refuse: string | null = null;

  override async session(episodeSlug: string): Promise<SessionHandle> {
    const handle = await super.session(episodeSlug);
    return {
      ...handle,
      request: async (method, params) => {
        if (method === "pva_steer" && this.refuse !== null) throw new Error(this.refuse);
        return handle.request(method, params);
      },
    };
  }
}

/** Waits until `ready()` holds, or fails saying what never came. */
async function waitFor(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${what} never came`);
}

/** A scripted agent behind a backend: what the tests ask of either. */
interface Agent {
  backend: AgentBackend;
  label: string;
  /** Every turn's words, as the agent received them. */
  received(): string[];
  interrupts(): number;
  /** Hold every turn before its end until released. */
  setHold(hold: boolean): void;
  /** Let the turn held end, once one is held. */
  release(): Promise<void>;
  releaseIfHeld(): void;
  /** Make the next session fail to start, saying `reason`. */
  failNextStart(reason: string): void;
  /** Refuse to take a person's message while `reason` is set. */
  refuse(reason: string | null): void;
  make(libraryRoot: string, bus: EventBus, turnFiles?: TurnFiles): AgentSessionManager;
  /** What the backend's session ids look like, its two tools' names, and its round trips in a turn. */
  sessionId: RegExp;
  tools: [string, string];
  turns: number;
  /** What a turn's end says it cost, the `n`th message of a new session being its only one. */
  spent(n: number): Record<string, unknown>;
}

/** A turn's end said in dollars: the scripted Claude's and Pi's cost 0.01 a message. */
const dollars = (n: number) => ({ costUsd: 0.01 * n, turnCostUsd: 0.01 * n });

function claudeAgent(): Agent {
  const script = scriptedAgent();
  let manager: RefusingManager | null = null;
  let refusing: string | null = null;
  return {
    backend: "claude",
    label: "Claude",
    received: () => script.received,
    interrupts: () => script.interrupts,
    setHold: (hold) => { script.hold = hold; },
    release: async () => {
      await waitFor(() => script.held, "a held turn");
      script.release();
    },
    releaseIfHeld: () => script.release(),
    failNextStart: (reason) => { script.failStart = reason; },
    refuse: (reason) => {
      refusing = reason;
      if (manager) manager.refuse = reason;
    },
    make: (libraryRoot, bus, turnFiles) => {
      manager = new RefusingManager({ libraryRoot, bus, turnFiles, repoRoot: "/repo", queryFn: script.fn, env: { PATH: "/usr/bin" } });
      manager.refuse = refusing;
      return manager;
    },
    sessionId: /^claude-/,
    tools: ["Read", "mcp__pva__pva_journal"],
    turns: 3,
    spent: dollars,
  };
}

const SCRIPTED_PI = join(dirname(fileURLToPath(import.meta.url)), "support", "scripted-pi.mjs");

/** Pi, as a process that speaks its RPC (support/scripted-pi.mjs), steered through files in `dir`. */
function piAgent(): Agent & { dir: string; lines(name: string): Array<Record<string, unknown>> } {
  const dir = mkdtempSync(join(tmpdir(), "agent-session-pi-"));
  const command = join(dir, "pi");
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${SCRIPTED_PI}" "${dir}" "$@"\n`, { mode: 0o755 });
  const file = (name: string) => join(dir, name);
  const lines = (name: string) => existsSync(file(name))
    ? readFileSync(file(name), "utf-8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
  return {
    backend: "pi",
    label: "Pi",
    dir,
    lines,
    received: () => lines("received.jsonl").map((line) => line.text as string),
    interrupts: () => existsSync(file("aborts")) ? readFileSync(file("aborts"), "utf-8").trim().split("\n").length : 0,
    setHold: (hold) => {
      if (hold) writeFileSync(file("hold"), "");
      else rmSync(file("hold"), { force: true });
    },
    release: async () => {
      await waitFor(() => existsSync(file("holding")), "a held turn");
      writeFileSync(file("release"), "");
    },
    releaseIfHeld: () => {
      if (existsSync(file("holding"))) writeFileSync(file("release"), "");
    },
    failNextStart: (reason) => writeFileSync(file("fail-start"), reason),
    refuse: (reason) => {
      if (reason === null) rmSync(file("refuse"), { force: true });
      else writeFileSync(file("refuse"), reason);
    },
    make: (libraryRoot, bus, turnFiles) => new PiProcessManager({ libraryRoot, bus, turnFiles, piCommand: command, agentExtension: "", askModels: async () => ({ models: [{ id: "local/tiny", label: "Tiny", isDefault: true, takesEffort: false, efforts: [] }] }) }),
    sessionId: /^pi-/,
    tools: ["read", "pva_journal"],
    turns: 2,
    spent: dollars,
  };
}

const SCRIPTED_CODEX = join(dirname(fileURLToPath(import.meta.url)), "support", "scripted-codex.mjs");

/** Codex, as a process that speaks `codex app-server` (support/scripted-codex.mjs), steered through files in `dir`. */
function codexAgent(options: Partial<ConstructorParameters<typeof CodexSessionManager>[0]> = {}): Agent & { dir: string; command: string; lines(name: string): Array<Record<string, unknown>> } {
  const dir = mkdtempSync(join(tmpdir(), "agent-session-codex-"));
  const command = join(dir, "codex");
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${SCRIPTED_CODEX}" "${dir}" "$@"\n`, { mode: 0o755 });
  const file = (name: string) => join(dir, name);
  const lines = (name: string) => existsSync(file(name))
    ? readFileSync(file(name), "utf-8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
  return {
    backend: "codex",
    label: "Codex",
    dir,
    command,
    lines,
    received: () => lines("received.jsonl").map((line) => line.text as string),
    interrupts: () => existsSync(file("interrupts")) ? readFileSync(file("interrupts"), "utf-8").trim().split("\n").length : 0,
    setHold: (hold) => {
      if (hold) writeFileSync(file("hold"), "");
      else rmSync(file("hold"), { force: true });
    },
    release: async () => {
      await waitFor(() => existsSync(file("holding")), "a held turn");
      writeFileSync(file("release"), "");
    },
    releaseIfHeld: () => {
      if (existsSync(file("holding"))) writeFileSync(file("release"), "");
    },
    failNextStart: (reason) => writeFileSync(file("fail-start"), reason),
    refuse: (reason) => {
      if (reason === null) rmSync(file("refuse"), { force: true });
      else writeFileSync(file("refuse"), reason);
    },
    make: (libraryRoot, bus, turnFiles) => new CodexSessionManager({ libraryRoot, bus, turnFiles, codexCommand: command, repoRoot: "/repo", env: { PATH: process.env.PATH ?? "", HOME: dir }, ...options }),
    sessionId: /^codex-/,
    tools: ["shell", "pva_journal"],
    turns: 2,
    // Codex says no cost in money: the record says none.
    spent: () => ({}),
  };
}

/** What GET / and the page say of the model and effort when nothing is chosen (ADR-0078). */
const NOTHING_CHOSEN: Record<AgentBackend, Record<string, unknown>> = {
  claude: { choice: { model: null, effort: null }, defaultModel: null, takesHold: "next-turn" },
  pi: { choice: { model: null, effort: null }, defaultModel: null, takesHold: "next-session" },
  codex: { choice: { model: null, effort: null }, defaultModel: null, takesHold: "next-turn" },
};

const AGENTS: Record<AgentBackend, () => Agent> = { claude: claudeAgent, pi: piAgent, codex: codexAgent };
const LABELS: Record<AgentBackend, string> = { claude: "Claude", pi: "Pi", codex: "Codex" };

async function gatewayOver(root: string, agent: Agent | ((libraryRoot: string, bus: EventBus, turnFiles?: TurnFiles) => AgentSessionManager)): Promise<Running> {
  const keys = mkdtempSync(join(tmpdir(), "agent-session-keys-"));
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const make = typeof agent === "function" ? agent : agent.make;
  const gateway = await createGateway(config, token, undefined, { agent: ({ libraryRoot, bus, turnFiles }) => make(libraryRoot, bus, turnFiles) });
  const base = await gateway.start();
  const events: GatewayEvent[] = [];
  gateway.events.bus.subscribe({ send: (e) => events.push(e), close: () => {}, isAlive: () => true });
  const request = async (path: string, init: { method?: string; body?: unknown; person?: true } = {}) => {
    const response = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${init.person ? readFileSync(config.operatorKey.file, "utf-8").trim() : token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  return {
    gateway,
    request,
    events,
    stop: async () => {
      await gateway.stop();
      rmSync(keys, { recursive: true, force: true });
    },
  };
}

const ROUTE = {
  read: `GET /api/channels/:channel/series/:series/episodes/:episode/agent/session`,
  message: `POST /api/channels/:channel/series/:series/episodes/:episode/agent/messages`,
  stop: `POST /api/channels/:channel/series/:series/episodes/:episode/agent/stop`,
} as const;

/** The answer, held to the schema of the route it came from. */
function holds(route: keyof typeof AGENT_SESSION_ROUTES, body: unknown): void {
  expect(validateAgentSession(AGENT_SESSION_ROUTES[route] as AgentSessionDefinition, body), JSON.stringify(body)).toEqual([]);
}

function refused(body: unknown, code: string): void {
  expect(validateAgentSession("AgentSessionError", body), JSON.stringify(body)).toEqual([]);
  expect((body as { error: string }).error).toBe(code);
}

async function read(running: Running, unit: string, query = ""): Promise<AgentSessionPage> {
  const answer = await running.request(`${unit}/session${query}`);
  expect(answer.status, `${unit}/session${query}: ${JSON.stringify(answer.body)}`).toBe(200);
  holds(ROUTE.read, answer.body);
  return answer.body as AgentSessionPage;
}

/** Waits until the unit's session says `state`, reading it as a client would. */
async function until(running: Running, unit: string, state: AgentSessionPage["state"]): Promise<AgentSessionPage> {
  for (let i = 0; i < 400; i++) {
    const page = await read(running, unit);
    if (page.state === state) return page;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${unit} never became ${state}`);
}

/** What the page says, as /health says it to whoever asks: each file under `dir` by its name alone (#308). */
const placeless = (text: string, dir: string) => text.replace(new RegExp(`${dir}/(?:[^\\s()/]+/)*`, "g"), "");

/** Waits until the gateway has chosen its Pi: health says it, the agent's part no longer `unknown`. */
async function piChosen(running: Running): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if ((await running.request("/health")).body.pi.status !== "unknown") return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the gateway never chose its Pi");
}

const shape = (entries: AgentEntry[]) => entries.map((entry) => {
  switch (entry.kind) {
    case "person": return `person:${entry.text}`;
    case "turn-start": return `turn-start:${entry.origin}`;
    case "agent": return `agent:${entry.text}`;
    case "tool": return `tool:${entry.name}`;
    case "tool-end": return `tool-end:${entry.failed ? "failed" : "ok"}`;
    case "turn-end": return `turn-end:${entry.outcome}`;
  }
});

// ── The tests ───────────────────────────────────────────────────────────────

for (const backend of ["claude", "pi", "codex"] as const) describe(`a unit's session with the agent, on the ${LABELS[backend]} backend`, () => {
  let root: string;
  let agent: Agent;
  let running: Running;

  beforeAll(async () => {
    root = library();
    agent = AGENTS[backend]();
    running = await gatewayOver(root, agent);
  });

  afterAll(async () => {
    await running.stop();
    rmSync(root, { recursive: true, force: true });
  });

  afterEach(() => {
    agent.setHold(false);
    agent.releaseIfHeld();
  });

  it("can be read (it answered 404 before #188)", async () => {
    const page = await read(running, EPISODE_UNIT);
    expect(page).toEqual({
      unit: { channel: CHANNEL, series: SERIES, episode: EPISODE, level: "episode" },
      agent: { backend, label: agent.label, unavailable: null, ...NOTHING_CHOSEN[backend] },
      state: "none",
      session: null,
      entries: [],
      earlier: null,
    });
  });

  it("says on every unit's page that the agent takes messages, before anything is written (#213)", async () => {
    for (const unit of [EPISODE_UNIT, unitPath(FILM, "_", "_"), unitPath(FILM, SCENE, "_"), unitPath(FILM, SCENE, SHOT)]) {
      const page = await read(running, unit);
      expect(page.agent, unit).toEqual({ backend, label: agent.label, unavailable: null, ...NOTHING_CHOSEN[backend] });
    }
  });

  for (const [level, channel, series, episode] of [
    ["episode", CHANNEL, SERIES, EPISODE],
    ["film", FILM, "_", "_"],
    ["scene", FILM, SCENE, "_"],
    ["shot", FILM, SCENE, SHOT],
  ] as const) {
    it(`records a message to the agent about ${level === "episode" ? "an episode" : `a ${level}`}, what it said and did, in order, working and then idle, in the ${level}'s own folder`, async () => {
      const unit = unitPath(channel, series, episode);
      agent.setHold(true);
      const sent = await running.request(`${unit}/messages`, { method: "POST", body: { text: `Tighten the ${level}.`, references: [{ path: "artifacts/cut.json" }] } });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      holds(ROUTE.message, sent.body);
      expect(sent.body.handedOver).toBe(true);
      expect(sent.body.entry).toMatchObject({ kind: "person", text: `Tighten the ${level}.`, references: [{ path: "artifacts/cut.json" }] });

      const working = await until(running, unit, "working");
      expect(working.unit).toEqual({ channel, series, episode, level });
      expect(working.session).toMatchObject({ sessionId: expect.stringMatching(agent.sessionId) });
      await agent.release();
      const idle = await until(running, unit, "idle");

      const turn = agent.received().length;
      expect(shape(idle.entries)).toEqual([
        `person:Tighten the ${level}.`,
        "turn-start:message",
        `agent:On it (${turn}).`,
        `tool:${agent.tools[0]}`,
        `tool:${agent.tools[1]}`,
        "tool-end:ok",
        "tool-end:failed",
        `agent:Done (${turn}).`,
        "turn-end:done",
      ]);
      expect(idle.entries[0]).toEqual(sent.body.entry);
      expect(idle.entries[1]).toMatchObject({ kind: "turn-start", origin: "message", answers: sent.body.entry.id });
      // The unit's session is new: its running total is this turn's own cost (#214).
      expect(idle.entries.at(-1)).toMatchObject({ kind: "turn-end", outcome: "done", ...agent.spent(turn), turns: agent.turns });
      if (backend === "codex") expect(idle.entries.at(-1)).not.toHaveProperty("costUsd");
      const ids = idle.entries.map((entry) => entry.id);
      expect([...ids].sort()).toEqual(ids);

      // What the agent was told names the unit in the domain's words, and what the message is about.
      const words = { episode: `episode ${CHANNEL}/${SERIES}/${EPISODE}`, film: `film ${FILM}`, scene: `scene ${FILM}/${SCENE}`, shot: `shot ${FILM}/${SCENE}/${SHOT}` }[level];
      expect(agent.received().at(-1)).toMatch(new RegExp(`^Operator guidance for ${words.replace(/[/]/g, "\\/")}:\\n\\nTighten the ${level}\\.`));
      expect(agent.received().at(-1)).toMatch(/artifacts\/cut\.json/);

      // The record is the unit's own: in its folder, the shot's in the shot's.
      const folder = episodePath(root, channel, series, episode);
      const expected = {
        episode: join(root, CHANNEL, "series", SERIES, "episodes", EPISODE),
        film: join(root, FILM),
        scene: join(root, FILM, "scenes", SCENE),
        shot: join(root, FILM, "scenes", SCENE, "shots", SHOT),
      }[level];
      expect(folder).toBe(expected);
      const file = readFileSync(join(expected, AGENT_SESSION_PATH), "utf-8");
      expect(file.trimEnd().split("\n").map((line) => JSON.parse(line))).toEqual(idle.entries);
      expect(file).not.toContain(MARKER);
    });
  }

  it("publishes each entry it records on the event stream, once, with the unit's key", async () => {
    const before = running.events.length;
    const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Once more." } });
    expect(sent.status).toBe(202);
    const page = await until(running, EPISODE_UNIT, "idle");
    const published = running.events.slice(before).filter((e) => e.type === "session-entry");
    const fresh = page.entries.slice(page.entries.findIndex((entry) => entry.id === sent.body.entry.id));
    expect(published.map((e) => e.data.entry)).toEqual(fresh);
    for (const event of published) {
      expect(event.channel).toBe("pi");
      expect(event.episodeSlug).toBe(`${CHANNEL}/${SERIES}/${EPISODE}`);
      expect(Object.keys(event.data)).toEqual(["entry"]);
      expect(validateAgentSession("AgentEntry", event.data.entry)).toEqual([]);
    }
  });

  it("serves pages: a limit, the pages before back to the start, and what came after; ids unique and ordered across two messages sent at once", async () => {
    const shot = unitPath(FILM, SCENE, SHOT);
    const [a, b] = await Promise.all([
      running.request(`${shot}/messages`, { method: "POST", body: { text: "First at once." } }),
      running.request(`${shot}/messages`, { method: "POST", body: { text: "Second at once." } }),
    ]);
    expect([a.status, b.status]).toEqual([202, 202]);
    const all = (await until(running, shot, "idle")).entries;
    const ends = () => all.filter((entry) => entry.kind === "turn-end").length;
    for (let i = 0; i < 100 && ends() < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      all.splice(0, all.length, ...(await read(running, shot, "?limit=200")).entries);
    }
    const ids = all.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
    expect(all.filter((entry) => entry.kind === "person").map((entry) => entry.kind === "person" && entry.text).slice(-2).sort()).toEqual(["First at once.", "Second at once."]);
    const starts = all.filter((entry) => entry.kind === "turn-start");
    expect(starts.slice(-2).map((entry) => entry.kind === "turn-start" && entry.answers).sort()).toEqual([a.body.entry.id, b.body.entry.id].sort());

    const pages: AgentEntry[][] = [];
    let page = await read(running, shot, "?limit=4");
    pages.unshift(page.entries);
    while (page.earlier) {
      expect(page.entries).toHaveLength(4);
      page = await read(running, shot, `?limit=4&before=${page.earlier}`);
      pages.unshift(page.entries);
    }
    expect(page.earlier).toBeNull();
    expect(pages.flat()).toEqual(all);

    const since = await read(running, shot, `?after=${all[3]!.id}&limit=5`);
    expect(since.entries).toEqual(all.slice(4, 9));
    expect(since.earlier).toBe(all[4]!.id);
    expect((await read(running, shot, `?after=${all.at(-1)!.id}`)).entries).toEqual([]);

    for (const query of ["?limit=0", "?limit=201", "?limit=two", `?before=${all[1]!.id}&after=${all[0]!.id}`, "?before=not-an-id", "?page=2"]) {
      const answer = await running.request(`${shot}/session${query}`);
      expect(answer.status, query).toBe(400);
      refused(answer.body, "BAD_REQUEST");
    }
  });

  it("serves what came after an entry oldest first, `limit` at a time: a full page is asked again after its last entry", async () => {
    // An episode of its own, so no other test's entries are in its record.
    const episode = join(root, CHANNEL, "series", SERIES, "episodes", "paging-tour");
    mkdirSync(join(episode, "journal"), { recursive: true });
    const ids = Array.from({ length: 6 }, (_, i) => `01M9FPAF80000000000000000${i}`);
    writeFileSync(join(episode, AGENT_SESSION_PATH), ids.map((id, i) => JSON.stringify({ id, at: "2026-12-10T10:00:00.000Z", kind: "agent", text: `Entry ${i}.`, subagent: false })).join("\n") + "\n");
    const unit = unitPath(CHANNEL, SERIES, "paging-tour");

    const pages: string[][] = [];
    let after = ids[0]!;
    for (;;) {
      const page = await read(running, unit, `?after=${after}&limit=2`);
      pages.push(page.entries.map((entry) => entry.id));
      if (page.entries.length < 2) break;
      after = page.entries.at(-1)!.id;
    }
    expect(pages).toEqual([[ids[1], ids[2]], [ids[3], ids[4]], [ids[5]]]);
  });

  it("stops the turn in progress, and says there was none when there is none", async () => {
    const scene = unitPath(FILM, SCENE, "_");
    const none = await running.request(`${scene}/stop`, { method: "POST" });
    expect(none.status).toBe(200);
    holds(ROUTE.stop, none.body);
    expect(none.body).toEqual({ stopped: false });

    agent.setHold(true);
    expect((await running.request(`${scene}/messages`, { method: "POST", body: { text: "Take your time." } })).status).toBe(202);
    await until(running, scene, "working");
    const interrupts = agent.interrupts();
    const stopped = await running.request(`${scene}/stop`, { method: "POST" });
    expect(stopped.status).toBe(200);
    holds(ROUTE.stop, stopped.body);
    expect(stopped.body).toEqual({ stopped: true });
    expect(agent.interrupts()).toBe(interrupts + 1);

    const page = await until(running, scene, "idle");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const after = await read(running, scene, "?limit=200");
    const lastTurn = after.entries.slice(after.entries.findLastIndex((entry) => entry.kind === "person"));
    expect(shape(lastTurn).at(-1)).toBe("turn-end:stopped");
    expect(lastTurn.filter((entry) => entry.kind === "turn-end")).toHaveLength(1);
    expect(page.state).toBe("idle");
    expect((await running.request(`${scene}/stop`, { method: "POST" })).body).toEqual({ stopped: false });
  });

  it("records a failed turn after the message when the agent's session cannot start, and says so", async () => {
    const film = unitPath(FILM, "_", "_");
    await running.request(`/api/pi/stop`, { method: "POST", body: { episode: `${FILM}/_/_` } });
    agent.failNextStart(`no credentials for ${agent.label}`);
    const sent = await running.request(`${film}/messages`, { method: "POST", body: { text: "Are you there?" } });
    expect(sent.status, JSON.stringify(sent.body)).toBe(502);
    holds(ROUTE.message, sent.body);
    expect(sent.body.handedOver).toBe(false);
    expect(sent.body.failure).toMatchObject({ kind: "turn-end", outcome: "failed", answers: sent.body.entry.id, error: expect.stringMatching(new RegExp(`no credentials for ${agent.label}`)) });

    const page = await read(running, film, "?limit=2");
    expect(page.entries).toEqual([sent.body.entry, sent.body.failure]);
    expect(page.state).toBe("none");
  });

  it("refuses a blank message, a reference outside the unit and a field it does not take, recording nothing", async () => {
    const before = (await read(running, EPISODE_UNIT, "?limit=200")).entries;
    for (const body of [{ text: "" }, { text: "  \n\t" }, {}, { text: "Look", references: [{ path: "../../elsewhere.md" }] }, { text: "Look", stageId: "script" }]) {
      const answer = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body });
      expect(answer.status, JSON.stringify(body)).toBe(400);
      refused(answer.body, "BAD_REQUEST");
    }
    expect((await read(running, EPISODE_UNIT, "?limit=200")).entries).toEqual(before);
  });

  it("answers 404 on the three routes for a unit that is not there, and makes no folder for it", async () => {
    for (const unit of [
      unitPath(CHANNEL, SERIES, "nowhere"),
      unitPath(CHANNEL, "nowhere", EPISODE),
      unitPath("nowhere", SERIES, EPISODE),
      unitPath(FILM, "099-nowhere", "_"),
      unitPath(FILM, SCENE, "099-nowhere"),
      unitPath(FILM, "_", SHOT),
      unitPath(CHANNEL, "_", "_"),
    ]) {
      for (const [method, path, body] of [["GET", "session", undefined], ["POST", "messages", { text: "Hello?" }], ["POST", "stop", undefined]] as const) {
        const answer = await running.request(`${unit}/${path}`, { method, body });
        expect(answer.status, `${method} ${unit}/${path}`).toBe(404);
        refused(answer.body, "UNIT_NOT_FOUND");
      }
    }
    expect(existsSync(join(root, CHANNEL, "series", SERIES, "episodes", "nowhere"))).toBe(false);
    expect(existsSync(join(root, FILM, "scenes", "099-nowhere"))).toBe(false);
  });

  if (backend !== "pi") {
    it("starts a turn for review activity, recorded as such, with no message of a person's", async () => {
      const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Ready for review." } });
      expect(sent.status).toBe(202);
      await until(running, EPISODE_UNIT, "idle");
      const reviewed = await running.request(`/api/channels/${CHANNEL}/series/${SERIES}/episodes/${EPISODE}/reviews`, { method: "POST", body: { anchor: "scene-2", body: "Too long." }, person: true });
      expect(reviewed.status).toBe(201);
      let entries: AgentEntry[] = [];
      for (let i = 0; i < 200; i++) {
        entries = (await read(running, EPISODE_UNIT, `?after=${sent.body.entry.id}&limit=200`)).entries;
        if (entries.filter((entry) => entry.kind === "turn-end").length === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const review = entries.slice(entries.findIndex((entry) => entry.kind === "turn-start" && entry.origin === "review"));
      expect(review[0]).toEqual(expect.objectContaining({ kind: "turn-start", origin: "review" }));
      expect(review[0]).not.toHaveProperty("answers");
      expect(review.some((entry) => entry.kind === "person")).toBe(false);
      expect(shape(review).at(-1)).toBe("turn-end:done");
      expect(agent.received().at(-1)).toMatch(/New review thread on "scene-2"/);
    });
  } else {
    // Under Pi the studio extension hears review activity over the gateway's
    // WebSocket and starts the turn itself (studio/agent/src/rpc-hardening.ts);
    // the gateway asking too would ask the agent twice.
    it("leaves review activity to Pi's extension, and records the turn Pi starts on its own, with no start of the gateway's", async () => {
      const pi = agent as ReturnType<typeof piAgent>;
      const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Ready for review." } });
      expect(sent.status).toBe(202);
      await until(running, EPISODE_UNIT, "idle");
      const prompts = pi.lines("commands.jsonl").filter((command) => command.type === "prompt").length;
      const reviewed = await running.request(`/api/channels/${CHANNEL}/series/${SERIES}/episodes/${EPISODE}/reviews`, { method: "POST", body: { anchor: "scene-2", body: "Too long." }, person: true });
      expect(reviewed.status).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(pi.lines("commands.jsonl").filter((command) => command.type === "prompt")).toHaveLength(prompts);

      writeWhole(join(pi.dir, "self-turn"), JSON.stringify({ unit: join(CHANNEL, "series", SERIES, "episodes", EPISODE), text: "New review activity just arrived: New review thread on \"scene-2\"." }));
      let entries: AgentEntry[] = [];
      for (let i = 0; i < 200; i++) {
        entries = (await read(running, EPISODE_UNIT, `?after=${sent.body.entry.id}&limit=200`)).entries;
        if (entries.filter((entry) => entry.kind === "turn-end").length === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const own = entries.slice(entries.findIndex((entry) => entry.kind === "turn-end") + 1);
      const n = agent.received().length;
      expect(shape(own)).toEqual([`agent:On it (${n}).`, `tool:${agent.tools[0]}`, `tool:${agent.tools[1]}`, "tool-end:ok", "tool-end:failed", `agent:Done (${n}).`, "turn-end:done"]);
      expect(agent.received().at(-1)).toMatch(/New review thread on "scene-2"/);
    });
  }

  it("does not list the record among the unit's files, and keeps no tool's input or output in it", async () => {
    const listing = await running.request(`/api/channels/${CHANNEL}/series/${SERIES}/episodes/${EPISODE}/files?recursive=true&showIgnored=true`);
    expect(listing.status).toBe(200);
    const paths = (listing.body.entries as Array<{ path: string }>).map((entry) => entry.path);
    expect(paths).toContain("journal/events.jsonl");
    expect(paths).not.toContain("journal/agent-session.jsonl");
    for (const [channel, series, episode] of [[CHANNEL, SERIES, EPISODE], [FILM, "_", "_"], [FILM, SCENE, "_"], [FILM, SCENE, SHOT]] as const) {
      expect(readFileSync(join(episodePath(root, channel, series, episode), AGENT_SESSION_PATH), "utf-8")).not.toContain(MARKER);
    }
  });

  it("serves the rest of a record with a broken line and a cut last line, and says how many it left out in the log", async () => {
    const file = join(episodePath(root, CHANNEL, SERIES, EPISODE), AGENT_SESSION_PATH);
    const before = (await read(running, EPISODE_UNIT, "?limit=200")).entries;
    appendFileSync(file, "{ this is not an entry\n");
    appendFileSync(file, '{"id":"7ZZZZZZZZZ0000000000000000","at":"2026-12-10T10:00:00.000Z","kind":"age');
    const warn = vi.spyOn(running.gateway.app.log, "warn");
    try {
      const page = await read(running, EPISODE_UNIT, "?limit=200");
      expect(page.entries).toEqual(before);
      expect(page).not.toHaveProperty("skipped");
      expect(warn.mock.calls.map((call) => String(call[0]))).toContainEqual(expect.stringMatching(/agent-session\.jsonl: 2 line\(s\) of the agent's session could not be read/));
    } finally {
      warn.mockRestore();
    }
    const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "After the cut." } });
    expect(sent.status).toBe(202);
    const after = await until(running, EPISODE_UNIT, "idle");
    expect(after.entries.some((entry) => entry.id === sent.body.entry.id)).toBe(true);
  });

  it("is read the same by a second gateway on the same library: what was said is there after a restart", async () => {
    const units = [unitPath(CHANNEL, SERIES, EPISODE), unitPath(FILM, "_", "_"), unitPath(FILM, SCENE, "_"), unitPath(FILM, SCENE, SHOT)];
    const first = await Promise.all(units.map((unit) => read(running, unit, "?limit=200")));
    const second = await gatewayOver(root, AGENTS[backend]());
    try {
      const again = await Promise.all(units.map((unit) => read(second, unit, "?limit=200")));
      for (const [i, page] of again.entries()) {
        expect(page.entries).toEqual(first[i]!.entries);
        expect(page.entries.length).toBeGreaterThan(0);
        expect(page.state).toBe("none");
        expect(page.session).toBeNull();
      }
    } finally {
      await second.stop();
    }
  });

  it("reads the latest page and records a message in little time with 10 000 entries", async () => {
    const film = unitPath(FILM, "_", "_");
    const file = join(root, FILM, AGENT_SESSION_PATH);
    const lines: string[] = [];
    const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    const random = (n: number) => Array.from({ length: 16 }, (_, i) => alphabet[Math.floor(n / 32 ** (15 - i)) % 32]).join("");
    for (let i = 0; i < 10_000; i++) {
      lines.push(JSON.stringify({ id: `01M9FPAF80${random(i)}`, at: "2026-12-10T10:00:00.000Z", kind: "agent", text: `Line ${i} of a long session. `.repeat(6), subagent: false }));
    }
    writeFileSync(file, `${lines.join("\n")}\n`);
    const second = await gatewayOver(root, AGENTS[backend]());
    try {
      let started = performance.now();
      const page = await read(second, film);
      const readMs = performance.now() - started;
      expect(page.entries).toHaveLength(50);
      started = performance.now();
      const sent = await second.request(`${film}/messages`, { method: "POST", body: { text: "And one more." } });
      const messageMs = performance.now() - started;
      expect(sent.status).toBe(202);
      console.log(`10 000 entries through the gateway: GET the latest page in ${readMs.toFixed(1)} ms; POST a message (recorded, handed over, its turn's start recorded) in ${messageMs.toFixed(1)} ms`);
      expect(readMs).toBeLessThan(5_000);
      expect(messageMs).toBeLessThan(5_000);
      await until(second, film, "idle");
    } finally {
      await second.stop();
    }
  });
});

for (const backend of ["claude", "pi", "codex"] as const) describe(`a message the agent did not take, while a turn is in progress (#217), on the ${LABELS[backend]} backend`, () => {
  let root: string;
  let agent: Agent;
  let running: Running;

  beforeAll(async () => {
    root = library();
    agent = AGENTS[backend]();
    running = await gatewayOver(root, agent);
  });

  afterAll(async () => {
    agent.setHold(false);
    agent.releaseIfHeld();
    await running.stop();
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * The turns a reader finds in a record, by what the entries say and not by
   * where they stand: a turn begins at its `turn-start` and ends at the first
   * `turn-end` after it that ends a turn; a `turn-end` that answers a message
   * ends none: it is that message's, not taken.
   */
  function turnsOf(entries: AgentEntry[]) {
    const turns: Array<{ answers: string | null; end: AgentEntry | null }> = [];
    const notTaken = new Map<string, AgentEntry>();
    for (const entry of entries) {
      if (entry.kind === "turn-start") turns.push({ answers: entry.answers ?? null, end: null });
      if (entry.kind !== "turn-end") continue;
      if ("answers" in entry && typeof entry.answers === "string") notTaken.set(entry.answers, entry);
      else {
        const open = turns.find((turn) => turn.end === null);
        if (open) open.end = entry;
      }
    }
    return { turns, notTaken };
  }

  it("reads as one turn that began with the first message and ended as the agent ended it, and one message not taken", async () => {
    agent.setHold(true);
    const first = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Make the opening shorter." } });
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    await until(running, EPISODE_UNIT, "working");
    // It works from the send on, and has the words once the unit's files are noted (ADR-0090): the turn is held after it spoke.
    let page = await read(running, EPISODE_UNIT);
    for (let i = 0; i < 400 && !shape(page.entries).includes("agent:Done (1)."); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      page = await read(running, EPISODE_UNIT);
    }

    agent.refuse("the session's queue refused it");
    const second = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "And the ending too." } });
    agent.refuse(null);
    expect(second.status, JSON.stringify(second.body)).toBe(502);
    holds(ROUTE.message, second.body);
    expect(second.body.failure).toMatchObject({ kind: "turn-end", outcome: "failed", answers: second.body.entry.id, error: expect.stringMatching(/did not take the message: the session's queue refused it/) });

    // A second window reads the record while the first turn is still open.
    const during = turnsOf((await read(running, EPISODE_UNIT, "?limit=200")).entries);
    expect(during.turns).toEqual([{ answers: first.body.entry.id, end: null }]);
    expect(during.notTaken.get(second.body.entry.id)).toEqual(second.body.failure);

    await agent.release();
    await until(running, EPISODE_UNIT, "idle");
    let entries: AgentEntry[] = [];
    for (let i = 0; i < 200 && turnsOf(entries).turns[0]?.end == null; i++) {
      entries = (await read(running, EPISODE_UNIT, "?limit=200")).entries;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // The failure stands between the first turn's words and its end, and does not end it.
    expect(shape(entries)).toEqual([
      "person:Make the opening shorter.",
      "turn-start:message",
      "agent:On it (1).",
      `tool:${agent.tools[0]}`,
      `tool:${agent.tools[1]}`,
      "tool-end:ok",
      "tool-end:failed",
      "agent:Done (1).",
      "person:And the ending too.",
      "turn-end:failed",
      "turn-end:done",
    ]);
    const after = turnsOf(entries);
    expect(after.turns).toEqual([{ answers: first.body.entry.id, end: entries.at(-1) }]);
    expect(after.turns[0]!.end).toMatchObject({ kind: "turn-end", outcome: "done", ...(backend === "codex" ? {} : { costUsd: 0.01 }), turns: agent.turns });
    expect([...after.notTaken.keys()]).toEqual([second.body.entry.id]);
    // The message not taken has no turn of its own, and the agent was never told it.
    expect(entries.filter((entry) => entry.kind === "turn-start")).toHaveLength(1);
    expect(agent.received()).toHaveLength(1);
  });
});

/** Claude, said to be one the gateway cannot converse with: what a backend that is not wired gets. */
class UnwiredManager extends ClaudeSessionManager {
  override readonly unavailable = "This agent cannot take messages or be stopped from here. To talk to it, start the gateway with another backend.";
}

describe("the agent's health", () => {
  let root: string;
  beforeAll(() => { root = library(); });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });
  const health = async (running: Running) => (await running.request("/health")).body.pi as { status: string; detail: string };

  it("speaks, on Claude, of Claude: its sessions, and that a turn says whether it is logged in", async () => {
    const running = await gatewayOver(root, claudeAgent());
    try {
      expect(await health(running)).toMatchObject({ status: "unknown", detail: expect.stringMatching(/^Claude Code: 0 live sessions\. Whether it is logged in is known at its first turn/) });
      expect((await running.request("/api/pi/start", { method: "POST", body: { episode: `${CHANNEL}/${SERIES}/${EPISODE}` } })).status).toBe(200);
      expect(await health(running)).toMatchObject({ status: "unknown", detail: expect.stringMatching(/^Claude Code: 1 live session\./) });
    } finally {
      await running.stop();
    }
  });

  it("says, on Pi, which Pi and its version, and its live sessions", async () => {
    const pi = piAgent();
    const running = await gatewayOver(root, pi);
    try {
      await piChosen(running);
      expect(await health(running)).toEqual(expect.objectContaining({ status: "ready", detail: expect.stringMatching(/^Pi 0\.84\.2 \(pi\): 0 live sessions; 1 model it can run/) }));
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Hello." } })).status).toBe(202);
      expect((await health(running)).detail).toMatch(/: 1 live session$/);
    } finally {
      await running.stop();
    }
  });

  it("is down, on Pi, when no Pi can be used, saying why", async () => {
    const pi = piAgent();
    writeFileSync(join(pi.dir, "version"), "0.79.0");
    const running = await gatewayOver(root, pi);
    try {
      await piChosen(running);
      const said = await health(running);
      expect(said.status).toBe("down");
      expect(said.detail).toMatch(/\(0\.79\.0\); the gateway needs Pi/);
    } finally {
      await running.stop();
    }
  });

  it("is down, on Pi, after a session failed to start, saying why, and ready again once one starts", async () => {
    const pi = piAgent();
    const running = await gatewayOver(root, pi);
    try {
      pi.failNextStart("No models available.");
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Hello?" } })).status).toBe(502);
      const said = await health(running);
      expect(said.status).toBe("down");
      expect(said.detail).toBe("The last Pi session did not start: the unit's session says why.");
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Again." } })).status).toBe(202);
      expect((await health(running)).status).toBe("ready");
    } finally {
      await running.stop();
    }
  });
});

describe("a unit's session with an agent the gateway cannot converse with", () => {
  let root: string;
  let script: Script;
  let running: Running;

  beforeAll(async () => {
    root = library();
    script = scriptedAgent();
    running = await gatewayOver(root, (libraryRoot, bus) => new UnwiredManager({ libraryRoot, bus, repoRoot: "/repo", queryFn: script.fn, env: { PATH: "/usr/bin" } }));
    // What an earlier session left in the record is still served.
    const file = join(root, CHANNEL, "series", SERIES, "episodes", EPISODE, AGENT_SESSION_PATH);
    writeFileSync(file, `${JSON.stringify({ id: "01M9FPAF800000000000000000", at: "2026-12-10T10:00:00.000Z", kind: "person", text: "Said yesterday.", references: [] })}\n`);
  });

  afterAll(async () => {
    await running.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("reads the record with no live session, and refuses the message and the stop in the page's words, starting nothing", async () => {
    const page = await read(running, EPISODE_UNIT);
    expect(page.agent).toEqual({ backend: "claude", label: "Claude", unavailable: expect.stringMatching(/^This agent cannot take messages/), ...NOTHING_CHOSEN.claude });
    expect(page.state).toBe("none");
    expect(page.session).toBeNull();
    expect(shape(page.entries)).toEqual(["person:Said yesterday."]);

    for (const [path, body] of [["messages", { text: "Hello." }], ["stop", undefined]] as const) {
      const answer = await running.request(`${EPISODE_UNIT}/${path}`, { method: "POST", body });
      expect(answer.status, path).toBe(503);
      refused(answer.body, "AGENT_NOT_WIRED");
      // The page said it first, in the refusal's own words (#213).
      expect(answer.body.message).toBe(page.agent.unavailable);
    }
    expect((await read(running, EPISODE_UNIT)).entries).toEqual(page.entries);
    expect((await running.request("/api/pi/sessions")).body).toEqual({ sessions: [] });
    expect(script.starts).toBe(0);
  });
});

// What only Pi does: its process, its RPC, and an extension's dialogs (#206).
describe("a unit's session with Pi, over its RPC", () => {
  let root: string;

  beforeAll(() => {
    root = library();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("starts no Pi older than the least it can drive, and says which it found on the page and in the refusal", async () => {
    const pi = piAgent();
    writeFileSync(join(pi.dir, "version"), "0.79.0");
    const running = await gatewayOver(root, pi);
    try {
      await piChosen(running);
      const page = await read(running, EPISODE_UNIT);
      expect(page.agent.unavailable).toMatch(new RegExp(`\\(0\\.79\\.0\\); the gateway needs Pi ${LEAST_PI_VERSION.replace(/\./g, "\\.")} or later`));
      const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Hello?" } });
      expect(sent.status).toBe(503);
      refused(sent.body, "AGENT_NOT_WIRED");
      expect(sent.body.message).toBe(page.agent.unavailable);
      expect(pi.lines("commands.jsonl")).toEqual([]);
    } finally {
      await running.stop();
    }
  });

  it("speaks Pi's RPC: a prompt with how it waits while a turn runs, an abort for a stop, and no pva_* method", async () => {
    const pi = piAgent();
    const running = await gatewayOver(root, pi);
    try {
      pi.setHold(true);
      const first = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Shorter." } });
      expect(first.status, JSON.stringify(first.body)).toBe(202);
      await until(running, EPISODE_UNIT, "working");
      const second = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "And brighter." } });
      expect(second.status, JSON.stringify(second.body)).toBe(202);
      expect((await running.request(`${EPISODE_UNIT}/stop`, { method: "POST" })).body).toEqual({ stopped: true });

      const commands = pi.lines("commands.jsonl");
      expect(commands.map((command) => command.type)).toEqual(["get_state", "prompt", "get_state", "prompt", "get_state", "abort"]);
      for (const command of commands) {
        expect(command).toHaveProperty("id");
        expect(command).not.toHaveProperty("method");
        expect(command).not.toHaveProperty("params");
      }
      const [a, b] = commands.filter((command) => command.type === "prompt");
      expect(a).toMatchObject({ message: expect.stringMatching(/^Operator guidance for episode .*:\n\nShorter\.$/), streamingBehavior: "steer" });
      expect(b).toMatchObject({ message: expect.stringMatching(/And brighter\.$/), streamingBehavior: "steer" });

      const page = await until(running, EPISODE_UNIT, "idle");
      // Both messages were the one turn Pi stopped: one start each, one end.
      const turn = page.entries.slice(page.entries.findIndex((entry) => entry.kind === "person"));
      expect(turn.filter((entry) => entry.kind === "turn-start")).toHaveLength(2);
      expect(shape(turn.filter((entry) => entry.kind === "turn-end"))).toEqual(["turn-end:stopped"]);
    } finally {
      await running.stop();
    }
  });

  it("asks for new work after the turn in progress, not into it", async () => {
    const pi = piAgent();
    const manager = pi.make(root, new EventBus());
    try {
      const session = await manager.session(`${CHANNEL}/${SERIES}/${EPISODE}`);
      await session.request("pva_run_pipeline", { prompt: "A tour of the runtime." });
      await session.request("pva_plan_rerun", { mode: "from-stage", stageIds: ["script"] });
      await session.request("pva_follow_up", { response: "Yes.", threadId: "t-1" });
      const prompts = pi.lines("commands.jsonl").filter((command) => command.type === "prompt");
      expect(prompts.map((command) => command.streamingBehavior)).toEqual(["followUp", "followUp", "steer"]);
      await expect(session.request("pva_unknown", {})).rejects.toThrow(/takes no "pva_unknown" request/);
    } finally {
      await manager.stop();
    }
  });

  it("writes a session's next prompt only once Pi has answered the one before, so that none falls in Pi's preflight", async () => {
    const pi = piAgent();
    writeFileSync(join(pi.dir, "preflight"), "100");
    pi.setHold(true);
    const bus = new EventBus();
    const published: GatewayEvent[] = [];
    bus.subscribe({ send: (e) => published.push(e), close: () => {}, isAlive: () => true });
    const manager = pi.make(root, bus);
    const unit = `${CHANNEL}/${SERIES}/${EPISODE}`;
    try {
      const session = await manager.session(unit);
      await Promise.all([
        session.request("pva_follow_up", { response: "Shorter.", threadId: "t-1" }),
        session.request("pva_follow_up", { response: "And brighter.", threadId: "t-1" }),
      ]);
      // Each prompt is followed by a question of Pi's state, which tells a prompt taken without a run.
      expect(pi.lines("wire.jsonl")).toEqual([
        "in:get_state", "out:get_state",
        "in:prompt", "out:prompt", "in:get_state", "out:get_state",
        "in:prompt", "out:prompt", "in:get_state", "out:get_state",
      ]);
      expect(existsSync(join(pi.dir, "swallowed"))).toBe(false);
      expect(manager.peek(unit)?.working).toBe(true);
      expect(published.filter((e) => e.type === "agent_end" || e.type === "agent_cancelled")).toEqual([]);
      pi.setHold(false);
      await pi.release();
      await waitFor(() => manager.peek(unit)?.working === false, "the turn's end");
      expect(pi.lines("received.jsonl").map((line) => line.via)).toEqual(["prompt", "steer"]);
      expect(published.filter((e) => e.type === "agent_end")).toHaveLength(1);
    } finally {
      await manager.stop();
    }
  });

  it("reads a tool's end that carries a picture, and ends as failed, saying so, a turn during which a line over the bound was not read", async () => {
    const pi = piAgent();
    const running = await gatewayOver(root, pi);
    const lastTurn = (page: AgentSessionPage) => page.entries.slice(page.entries.findLastIndex((entry) => entry.kind === "person"));
    try {
      writeFileSync(join(pi.dir, "picture"), String(4 * 1024 * 1024));
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "A picture." } })).status).toBe(202);
      const pictured = lastTurn(await until(running, EPISODE_UNIT, "idle"));
      expect(shape(pictured).filter((entry) => /^(tool-end|turn-end)/.test(entry!))).toEqual(["tool-end:ok", "tool-end:failed", "turn-end:done"]);

      writeFileSync(join(pi.dir, "picture"), String(MAX_PI_LINE_BYTES + 1));
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "A bigger one." } })).status).toBe(202);
      const over = lastTurn(await until(running, EPISODE_UNIT, "idle"));
      expect(over.at(-1)).toMatchObject({ kind: "turn-end", outcome: "failed", error: expect.stringMatching(/1 line .*over the gateway's bound of 16 MiB.*not read/) });
      expect(running.events.some((event) => event.type === "pi-stderr" && /Pi wrote a line of \d+ bytes, over the gateway's bound of 16 MiB/.test(String(event.data.line)))).toBe(true);
    } finally {
      await running.stop();
    }
  });

  it("ends the turn of a message Pi takes without a run (an extension's command), so that the session is not left working", async () => {
    const pi = piAgent();
    const running = await gatewayOver(root, pi);
    try {
      writeFileSync(join(pi.dir, "handled"), "");
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "/an-extension-command" } })).status).toBe(202);
      const page = await read(running, EPISODE_UNIT);
      expect(page.state).toBe("idle");
      const turn = page.entries.slice(page.entries.findLastIndex((entry) => entry.kind === "person"));
      expect(shape(turn).slice(1)).toEqual(["turn-start:message", "turn-end:done"]);
      expect(pi.received()).toEqual([]);
    } finally {
      await running.stop();
    }
  });

  it("refuses an extension's dialog during a turn, so that Pi does not wait for a person who is not there", async () => {
    const pi = piAgent();
    writeFileSync(join(pi.dir, "dialog"), "");
    const running = await gatewayOver(root, pi);
    try {
      const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Are you there?" } });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      const page = await until(running, EPISODE_UNIT, "idle");
      expect(pi.lines("ui-answers.jsonl")).toEqual([{ type: "extension_ui_response", id: "dialog-1", cancelled: true }]);
      expect(pi.received().at(-1)).toMatch(/Are you there\?$/);
      expect(shape(page.entries).at(-1)).toBe("turn-end:done");
      expect(running.events.some((event) => event.type === "pi-stderr" && /Allow the scripted extension\?.*refused/.test(String(event.data.line)))).toBe(true);
    } finally {
      await running.stop();
    }
  });

  it("ends the turn in progress as failed, with what Pi said, when Pi exits during it", async () => {
    const pi = piAgent();
    const running = await gatewayOver(root, pi);
    const unit = unitPath(FILM, SCENE, SHOT);
    try {
      pi.setHold(true);
      expect((await running.request(`${unit}/messages`, { method: "POST", body: { text: "Take your time." } })).status).toBe(202);
      await until(running, unit, "working");
      await waitFor(() => existsSync(join(pi.dir, "holding")), "a held turn");
      writeWhole(join(pi.dir, "die"), "out of memory");
      const page = await until(running, unit, "none");
      let last = page.entries.at(-1);
      for (let i = 0; i < 100 && last?.kind !== "turn-end"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        last = (await read(running, unit, "?limit=200")).entries.at(-1);
      }
      expect(last).toMatchObject({ kind: "turn-end", outcome: "failed", error: expect.stringMatching(/Pi exited during the turn \(code 2\): out of memory/) });
    } finally {
      await running.stop();
    }
  });

  it("says why Pi did not start, from what it wrote on stderr, and keeps no session", async () => {
    const pi = piAgent();
    const running = await gatewayOver(root, pi);
    try {
      pi.failNextStart("No models available.");
      const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Hello?" } });
      expect(sent.status).toBe(502);
      expect(sent.body.failure.error).toMatch(/^Pi did not take the message: Pi did not start: .*No models available\./);
      expect((await read(running, EPISODE_UNIT)).state).toBe("none");
    } finally {
      await running.stop();
    }
  });
});

// What only Codex does: its app-server, its JSON-RPC, its login, a stop that
// ends a turn only when Codex says it was interrupted, follow-ups the gateway
// holds, and requests of Codex's that ask a person something (#271).
describe("a unit's session with Codex, over its app-server", () => {
  let root: string;
  const unit = `${CHANNEL}/${SERIES}/${EPISODE}`;

  beforeAll(() => {
    root = library();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A manager over a scripted Codex, with what it published on the bus. */
  function managed(codex: ReturnType<typeof codexAgent>) {
    const bus = new EventBus();
    const published: GatewayEvent[] = [];
    bus.subscribe({ send: (e) => published.push(e), close: () => {}, isAlive: () => true });
    const manager = codex.make(root, bus);
    const ends = () => published.filter((e) => e.type === "agent_end" || e.type === "agent_cancelled" || e.type === "agent_error");
    const stderr = () => published.filter((e) => e.type === "pi-stderr").map((e) => String(e.data.line));
    return { bus, published, manager, ends, stderr };
  }

  /** Waits until the gateway has chosen its Codex and asked whether it is logged in. */
  async function codexKnown(running: Running): Promise<void> {
    for (let i = 0; i < 400; i++) {
      if ((await running.request("/health")).body.pi.status !== "unknown") return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("the gateway never said which Codex");
  }

  it("starts no Codex older than the least it can drive, and says which it found on the page and in the refusal", async () => {
    const codex = codexAgent();
    writeFileSync(join(codex.dir, "version"), "0.170.0");
    const running = await gatewayOver(root, codex);
    try {
      await codexKnown(running);
      const page = await read(running, EPISODE_UNIT);
      expect(page.agent).toMatchObject({ backend: "codex", label: "Codex" });
      expect(page.agent.unavailable).toMatch(new RegExp(`\\(0\\.170\\.0\\); the gateway needs Codex ${LEAST_CODEX_VERSION.replace(/\./g, "\\.")} or later`));
      const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Hello?" } });
      expect(sent.status).toBe(503);
      refused(sent.body, "AGENT_NOT_WIRED");
      expect(sent.body.message).toBe(page.agent.unavailable);
      expect(codex.lines("starts.jsonl")).toEqual([]);
      expect((await running.request("/health")).body.pi).toMatchObject({ status: "down", detail: placeless(page.agent.unavailable!, codex.dir) });
    } finally {
      await running.stop();
    }
  });

  it("says a Codex that is not logged in on the page, in health and in the refusal, with what to do, starting no thread; and takes messages once it is", async () => {
    const codex = codexAgent({ loginRecheckMs: 0 });
    writeFileSync(join(codex.dir, "logged-out"), "");
    const running = await gatewayOver(root, codex);
    try {
      await codexKnown(running);
      const page = await read(running, EPISODE_UNIT);
      expect(page.agent.unavailable).toMatch(/^Codex is not logged in, so it cannot take a message\. Run `codex login` as the user who runs the gateway/);
      expect((await running.request("/health")).body.pi).toMatchObject({ status: "down", detail: placeless(page.agent.unavailable!, codex.dir) });
      for (const [path, body] of [["messages", { text: "Hello." }], ["stop", undefined]] as const) {
        const answer = await running.request(`${EPISODE_UNIT}/${path}`, { method: "POST", body });
        expect(answer.status, path).toBe(503);
        refused(answer.body, "AGENT_NOT_WIRED");
        expect(answer.body.message).toBe(page.agent.unavailable);
      }
      // Asked in an app-server of its own, which starts no thread and no turn.
      const methods = codex.lines("requests.jsonl").map((line) => line.method);
      expect(methods).toEqual(expect.arrayContaining(["initialize", "initialized", "account/read"]));
      expect(methods).not.toContain("thread/start");
      expect(methods).not.toContain("turn/start");
      // Asked as a session's would be: with the pva server, so that its configuration can be read too.
      expect((codex.lines("starts.jsonl")[0]!.args as string[])[0]).toBe("app-server");
      expect(codex.lines("starts.jsonl")[0]!.args).toContain("mcp_servers.pva.required=true");

      rmSync(join(codex.dir, "logged-out"));
      for (let i = 0; i < 400 && (await read(running, EPISODE_UNIT)).agent.unavailable !== null; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      expect((await read(running, EPISODE_UNIT)).agent.unavailable).toBeNull();
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Now?" } })).status).toBe(202);
      await until(running, EPISODE_UNIT, "idle");
      expect((await running.request("/health")).body.pi).toMatchObject({ status: "ready", detail: "Codex 0.179.0 (codex): 1 live session" });
    } finally {
      await running.stop();
    }
  });

  it("is the agent of a gateway started with AVG_AGENT_BACKEND=codex, which GET / names and health says, as their schemas say", async () => {
    const codex = codexAgent();
    vi.stubEnv("AVG_AGENT_BACKEND", "codex");
    vi.stubEnv("AVG_CODEX_COMMAND", codex.command);
    const keys = mkdtempSync(join(tmpdir(), "agent-session-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    const token = resolveToken(config.token);
    const gateway = await createGateway(config, token);
    try {
      const base = await gateway.start();
      const get = async (path: string) => (await fetch(base + path, { headers: { authorization: `Bearer ${token}` } })).json();
      const info = await get("/");
      expect(validateGatewayInfo(GATEWAY_INFO_ROUTES["GET /"], info)).toEqual([]);
      expect(info.agent).toEqual({ backend: "codex", label: "Codex", ...NOTHING_CHOSEN.codex });
      let health = await get("/health");
      for (let i = 0; i < 400 && health.pi.status === "unknown"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        health = await get("/health");
      }
      expect(validateGatewayInfo(GATEWAY_INFO_ROUTES["GET /health"], health)).toEqual([]);
      expect(health.pi).toMatchObject({ status: "ready", detail: "Codex 0.179.0 (the one AVG_CODEX_COMMAND names): 0 live sessions" });
    } finally {
      await gateway.stop();
      vi.unstubAllEnvs();
      rmSync(keys, { recursive: true, force: true });
    }
  });

  for (const [what, toml, said] of [
    ["turns the pva server off", { enabled: false }, /mcp_servers\.pva\.enabled is false/],
    ["turns some of its tools off", { disabled_tools: ["pva_journal"] }, /mcp_servers\.pva\.disabled_tools turns off pva_journal/],
    ["gives it only some of its tools", { enabled_tools: ["pva_journal"] }, /mcp_servers\.pva\.enabled_tools keeps only pva_journal/],
    ["hands it another library", { env: { AVG_LIBRARY_ROOT: "/another/library" } }, /mcp_servers\.pva\.env sets AVG_LIBRARY_ROOT/],
  ] as const) {
    it(`says unavailable, with the file to look at, a Codex whose configuration ${what}, and starts no session; and takes messages once it no longer does`, async () => {
      const codex = codexAgent({ loginRecheckMs: 0 });
      writeFileSync(join(codex.dir, "config-toml"), JSON.stringify(toml));
      const running = await gatewayOver(root, codex);
      try {
        await codexKnown(running);
        const page = await read(running, EPISODE_UNIT);
        expect(page.agent.unavailable).toMatch(/^Codex's configuration changes the pva server the gateway gives it/);
        expect(page.agent.unavailable).toMatch(said);
        expect(page.agent.unavailable).toContain(`(in ${join(codex.dir, ".codex", "config.toml")})`);
        expect((await running.request("/health")).body.pi).toMatchObject({ status: "down", detail: placeless(page.agent.unavailable!, codex.dir) });
        const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Hello?" } });
        expect(sent.status).toBe(503);
        expect(sent.body.message).toBe(page.agent.unavailable);
        expect(codex.lines("requests.jsonl").map((line) => line.method)).not.toContain("thread/start");

        rmSync(join(codex.dir, "config-toml"));
        for (let i = 0; i < 400 && (await read(running, EPISODE_UNIT)).agent.unavailable !== null; i++) await new Promise((resolve) => setTimeout(resolve, 10));
        expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Now?" } })).status).toBe(202);
      } finally {
        await running.stop();
      }
    });
  }

  it("refuses to start a session whose folder's configuration changes the pva server, saying why", async () => {
    const codex = codexAgent();
    const { manager } = managed(codex);
    try {
      await manager.choosing();
      await manager.askLogin();
      expect(manager.unavailable).toBeNull();
      writeFileSync(join(codex.dir, "config-toml"), JSON.stringify({ tools: { pva_render: { approval_mode: "prompt" } }, startup_timeout_sec: 30 }));
      await expect(manager.session(unit)).rejects.toThrow(/Codex's configuration changes the pva server the gateway gives it: mcp_servers\.pva\.tools\.pva_render\.approval_mode is "prompt", so its calls would be refused/);
      expect(manager.unavailable).toMatch(/^Codex's configuration changes the pva server/);
      expect(codex.lines("requests.jsonl").map((line) => line.method)).not.toContain("thread/start");
    } finally {
      await manager.stop();
    }
  });

  it("says unavailable, as health says down, a Codex that cannot be asked whether it is logged in, and asks it again", async () => {
    const codex = codexAgent({ loginRecheckMs: 0 });
    const { manager } = managed(codex);
    try {
      await manager.choosing();
      codex.failNextStart("cannot read its home");
      await manager.askLogin();
      expect(manager.unavailable).toMatch(/^Codex \(.*, named by AVG_CODEX_COMMAND\) did not say whether it is logged in: .*cannot read its home/);
      expect(manager.health()).toMatchObject({ status: "down", detail: expect.stringMatching(/did not say whether it is logged in, so it takes no message/) });
      // Asked again when it is read: it answers now.
      for (let i = 0; i < 400 && manager.unavailable !== null; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(manager.unavailable).toBeNull();
    } finally {
      await manager.stop();
    }
  });

  it("says unavailable a Codex named by AVG_CODEX_COMMAND that is not there, as health says down", async () => {
    const manager = new CodexSessionManager({ libraryRoot: root, bus: new EventBus(), codexCommand: join(root, "no-such-codex"), repoRoot: "/repo", env: { PATH: process.env.PATH ?? "" } });
    try {
      await manager.choosing();
      await manager.askLogin();
      expect(manager.health()).toMatchObject({ status: "down" });
      expect(manager.unavailable).not.toBeNull();
      expect(manager.unavailable).toBe(manager.health().detail);
      expect(manager.unavailable).toContain(join(root, "no-such-codex"));
    } finally {
      await manager.stop();
    }
  });

  it("chooses again, a short while after, when no Codex it can drive was found; a session started meanwhile waits for the new choice", async () => {
    let asked = 0;
    let second!: (version: string) => void;
    const codex = codexAgent({
      rechooseMs: 100,
      versionOf: () => {
        asked += 1;
        return asked === 1 ? "0.170.0" : new Promise<string>((resolve) => { second = resolve; });
      },
    });
    const { manager } = managed(codex);
    try {
      await manager.choosing();
      expect(manager.unavailable).toMatch(/\(0\.170\.0\); the gateway needs Codex/);
      expect(manager.health()).toMatchObject({ status: "down" });
      expect(asked).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 120));
      // Asked again; while it asks, the last answer is said.
      expect(manager.unavailable).toMatch(/\(0\.170\.0\)/);
      expect(asked).toBe(2);
      expect(manager.health()).toMatchObject({ status: "down" });
      let started = false;
      const session = manager.session(unit).then((handle) => { started = true; return handle; });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(started).toBe(false);
      second("0.179.0");
      await session;
      expect(manager.unavailable).toBeNull();
      expect(asked).toBe(2);
    } finally {
      await manager.stop();
    }
  });

  it("says, while it chooses, that it is choosing, without holding the gateway", async () => {
    let answer!: (version: string) => void;
    const manager = new CodexSessionManager({ libraryRoot: root, bus: new EventBus(), codexCommand: "/opt/codex", repoRoot: "/repo", versionOf: () => new Promise<string>((resolve) => { answer = resolve; }) });
    expect(manager.health()).toMatchObject({ status: "unknown", detail: expect.stringMatching(/^Choosing which Codex to start/) });
    expect(manager.unavailable).toBeNull();
    answer("0.169.0");
    await manager.choosing();
    expect(manager.health()).toMatchObject({ status: "down", detail: expect.stringMatching(/\/opt\/codex \(0\.169\.0\); the gateway needs Codex 0\.179\.0 or later/) });
  });

  it("speaks Codex's app-server: Sergio's tools and skills given without a file, unattended and confined, whole messages only, and a steer into the turn in progress", async () => {
    const codex = codexAgent({ codexHome: "/elsewhere/codex-home", gateway: { url: "http://127.0.0.1:5198", token: "live-token" }, env: { PATH: process.env.PATH ?? "", AVG_OPERATOR_KEY_FILE: "/secret/key", CLAUDE_CODE_SESSION_ID: "outer" } });
    const { manager, published } = managed(codex);
    try {
      codex.setHold(true);
      // Its login asked first, in an app-server of its own, so that the session's requests come after.
      await manager.choosing();
      await manager.askLogin();
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Shorter." });
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");
      await session.request("pva_steer", { guidance: "And brighter." });
      codex.setHold(false);
      await codex.release();
      await waitFor(() => manager.peek(unit)?.working === false, "the turn's end");

      const start = codex.lines("starts.jsonl").at(-1)!;
      const args = start.args as string[];
      const folder = episodePath(root, CHANNEL, SERIES, EPISODE);
      expect(args[0]).toBe("app-server");
      const overrides = args.filter((_, i) => args[i - 1] === "-c");
      expect(overrides).toEqual([
        `mcp_servers.pva.command=${JSON.stringify(process.execPath)}`,
        `mcp_servers.pva.args=${JSON.stringify(["/repo/bin/sergio", "mcp"])}`,
        `mcp_servers.pva.cwd=${JSON.stringify(root)}`,
        expect.stringMatching(/^mcp_servers\.pva\.env_vars=\[.*"AVG_GATEWAY_TOKEN".*\]$/),
        `mcp_servers.pva.default_tools_approval_mode="approve"`,
        "mcp_servers.pva.required=true",
        `mcp_servers.pva.tool_timeout_sec=${PVA_TOOL_TIMEOUT_SEC}`,
        'default_permissions="sergio-unit"',
        'permissions.sergio-unit={extends=":workspace",filesystem={":workspace_roots"={".locks"="read",".cut"="read",".cache/remotion"="read",".cache/remotion-sections"="read"}},network={enabled=false}}',
      ]);
      // Codex's own time-out on a tool (300 s unless given) is never the one
      // that ends it: each tool keeps its own bound, and a stop is the person's.
      expect(PVA_TOOL_TIMEOUT_SEC).toBeGreaterThan(RENTED_MAX_SECONDS + BLENDER_LOCK_WAIT_SECONDS + RENTED_HOLD_WAIT_SECONDS + RENTED_DELETE_SECONDS);
      // Values stay off the command line: the pva server is handed them by name.
      expect(args.join(" ")).not.toContain("live-token");
      expect(start.cwd).toBe(folder);
      const env = start.env as Record<string, unknown>;
      expect(env).toMatchObject({ CODEX_HOME: "/elsewhere/codex-home", AVG_LIBRARY_ROOT: root, AVG_HEADLESS: "1", AVG_CLAUDE_STATE_DIR: expect.stringMatching(/pva-codex-/) });
      expect(env.names).not.toContain("AVG_OPERATOR_KEY_FILE");
      expect(env.names).not.toContain("CLAUDE_CODE_SESSION_ID");

      const requests = codex.lines("requests.jsonl");
      // The session's own, after the question of its login asked at the start.
      const sessionRequests = requests.slice(requests.findLastIndex((line) => line.method === "initialize"));
      expect(sessionRequests.map((line) => line.method)).toEqual(["initialize", "initialized", "account/read", "config/read", "skills/extraRoots/set", "thread/start", "turn/start", "turn/steer"]);
      const [init, , , config, skills, thread, turn, steer] = sessionRequests.map((line) => line.params as Record<string, any>);
      expect(config).toEqual({ cwd: folder, includeLayers: false });
      expect(init!.capabilities).toMatchObject({ experimentalApi: false, optOutNotificationMethods: expect.arrayContaining(["item/agentMessage/delta", "item/commandExecution/outputDelta", "item/mcpToolCall/progress"]) });
      expect(skills).toEqual({ extraRoots: ["/repo/plugin/skills"] });
      expect(thread).toEqual({ cwd: folder, approvalPolicy: "never" });
      expect(thread).not.toHaveProperty("model");
      expect(turn).toMatchObject({
        input: [{ type: "text", text: expect.stringMatching(/^Operator guidance for episode .*:\n\nShorter\.$/), text_elements: [] }],
        approvalPolicy: "never",
      });
      // What it may write is the profile of its command line: a sandbox asked for with the thread or the turn would win over it.
      for (const asked of [thread, turn]) for (const key of ["sandbox", "sandboxPolicy", "permissions"]) expect(asked).not.toHaveProperty(key);
      // Each is there before a command runs: one that is not is held by a file at its name, in the engine's way.
      for (const own of [".locks", ".cut", ".cache/remotion", ".cache/remotion-sections"]) expect(statSync(join(folder, own)).isDirectory(), own).toBe(true);
      expect(steer).toMatchObject({ expectedTurnId: "turn-1", input: [{ type: "text", text: expect.stringMatching(/And brighter\.$/) }] });
      expect(codex.lines("received.jsonl").map((line) => line.via)).toEqual(["start", "steer"]);

      // One turn, two sends: two starts, one end; whole messages, no tool's input or output.
      const said = published.filter((e) => e.channel === "pi" && e.data.backend === "codex");
      expect(said.filter((e) => e.type === "agent_start")).toHaveLength(2);
      expect(said.filter((e) => e.type === "agent_end")).toHaveLength(1);
      expect(said.filter((e) => e.type === "message_end").map((e) => e.data.text)).toEqual(["On it (1).", "Done (1).", "On it (2).", "Done (2)."]);
      expect(JSON.stringify(published)).not.toContain(MARKER);
    } finally {
      await manager.stop();
    }
  });

  it("ends a turn with its tokens and a cost said not known, never a cost of zero; the next turn's tokens are its own", async () => {
    const codex = codexAgent();
    const { manager, published, ends } = managed(codex);
    try {
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Go." });
      await waitFor(() => ends().length === 1, "the turn's end");
      const counts = (n: number) => ({ input: 100 * n, cachedInput: 40 * n, output: 10 * n, reasoningOutput: 4 * n, total: 110 * n });
      expect(ends()[0]!.data).toEqual({ backend: "codex", episodeSlug: unit, isError: false, subtype: "success", costUsd: 0, costKnown: false, tokens: { turn: counts(2), session: counts(2) }, turns: 2, queued: 0 });
      await session.request("pva_steer", { guidance: "Again." });
      await waitFor(() => ends().length === 2, "the second turn's end");
      expect(ends()[1]!.data).toMatchObject({ tokens: { turn: counts(2), session: counts(4) }, turns: 2 });
      expect(ends()[1]!.data).not.toHaveProperty("turnCostUsd");
      expect(published.find((e) => e.type === "agent_start")!.data).toEqual({ backend: "codex", episodeSlug: unit, origin: "pva_steer" });
    } finally {
      await manager.stop();
    }
  });

  it("holds new work until the turn in progress ends, then starts it as a turn of its own", async () => {
    const codex = codexAgent();
    const { manager, ends } = managed(codex);
    try {
      codex.setHold(true);
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Shorter." });
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");
      let started = false;
      const pipeline = session.request("pva_run_pipeline", { prompt: "A tour of the runtime." }).then(() => { started = true; });
      // A message after the held one is not held behind it.
      await session.request("pva_follow_up", { response: "Yes.", threadId: "t-1" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(started).toBe(false);
      expect(codex.lines("requests.jsonl").filter((line) => String(line.method).startsWith("turn/")).map((line) => line.method)).toEqual(["turn/start", "turn/steer"]);
      codex.setHold(false);
      await codex.release();
      await pipeline;
      await waitFor(() => ends().length === 2, "the second turn's end");
      expect(codex.lines("requests.jsonl").filter((line) => String(line.method).startsWith("turn/")).map((line) => line.method)).toEqual(["turn/start", "turn/steer", "turn/start"]);
      expect(codex.lines("received.jsonl").map((line) => [line.via, /^Production prompt/.test(String(line.text))])).toEqual([["start", false], ["steer", false], ["start", true]]);
      expect(ends().map((e) => e.type)).toEqual(["agent_end", "agent_end"]);
      await expect(session.request("pva_unknown", {})).rejects.toThrow(/takes no "pva_unknown" request/);
    } finally {
      await manager.stop();
    }
  });

  it("ends a stopped turn as cancelled only when Codex says it was interrupted, and drops what it held, telling each sender", async () => {
    const codex = codexAgent();
    const { manager, ends } = managed(codex);
    try {
      const session = await manager.session(unit);
      expect(await session.request("pva_cancel", {})).toMatchObject({ cancelled: true, stopped: false });
      expect(codex.interrupts()).toBe(0);

      codex.setHold(true);
      await session.request("pva_steer", { guidance: "Take your time." });
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");
      const held = session.request("pva_plan_rerun", { mode: "from-stage", stageIds: ["script"] }).then(() => "sent", (error: Error) => error.message);
      expect(await session.request("pva_cancel", {})).toMatchObject({ stopped: true });
      expect(await held).toBe("Not sent: the turn was stopped before Codex could take this message.");
      expect(ends().map((e) => e.type)).toEqual(["agent_cancelled"]);
      expect(ends()[0]!.data).toMatchObject({ costUsd: 0, costKnown: false, queued: 0 });
      expect(manager.peek(unit)?.working).toBe(false);
      expect(codex.lines("requests.jsonl").filter((line) => line.method === "turn/interrupt").map((line) => line.params)).toEqual([{ threadId: expect.any(String), turnId: "turn-1" }]);
      expect(codex.lines("received.jsonl").some((line) => /rerun/.test(String(line.text)))).toBe(false);

      // A stop with nothing running cancels no later turn.
      codex.setHold(false);
      await session.request("pva_steer", { guidance: "Once more." });
      await waitFor(() => ends().length === 2, "the next turn's end");
      expect(ends()[1]!.type).toBe("agent_end");
    } finally {
      await manager.stop();
    }
  });

  it("does not lose a stop asked before Codex answered the turn's start: it interrupts that turn once its id is known", async () => {
    const codex = codexAgent();
    writeFileSync(join(codex.dir, "hold-answer"), "");
    const { manager, ends } = managed(codex);
    const answerHeld = () => waitFor(() => existsSync(join(codex.dir, "answer-holding")), "a turn/start held");
    const releaseAnswer = () => writeFileSync(join(codex.dir, "answer-release"), "");
    try {
      codex.setHold(true);
      const session = await manager.session(unit);
      const sent = session.request("pva_steer", { guidance: "Go." });
      await answerHeld();
      expect(manager.peek(unit)?.working).toBe(true);
      const stop = session.request("pva_cancel", {});
      await new Promise((resolve) => setTimeout(resolve, 30));
      releaseAnswer();
      expect(await stop).toMatchObject({ stopped: true });
      await sent;
      await waitFor(() => ends().length === 1, "the stopped turn's end");
      expect(ends()[0]!.type).toBe("agent_cancelled");
      expect(codex.lines("requests.jsonl").filter((line) => line.method === "turn/interrupt").map((line) => line.params)).toEqual([{ threadId: expect.any(String), turnId: "turn-1" }]);
      expect(manager.peek(unit)?.working).toBe(false);

      // The same when the turn/start on its way is new work the gateway held until the turn before ended.
      rmSync(join(codex.dir, "hold-answer"));
      await session.request("pva_steer", { guidance: "Once more." });
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");
      const pipeline = session.request("pva_run_pipeline", { prompt: "A tour of the runtime." });
      writeFileSync(join(codex.dir, "hold-answer"), "");
      await codex.release();
      await answerHeld();
      const second = session.request("pva_cancel", {});
      await new Promise((resolve) => setTimeout(resolve, 30));
      releaseAnswer();
      expect(await second).toMatchObject({ stopped: true });
      await pipeline;
      await waitFor(() => ends().length === 3, "the held work's stopped turn");
      expect(ends().map((e) => e.type)).toEqual(["agent_cancelled", "agent_end", "agent_cancelled"]);
      expect(codex.interrupts()).toBe(2);
    } finally {
      codex.setHold(false);
      await manager.stop();
    }
  });

  it("starts a message as a turn of its own when Codex refuses to steer it into a turn that has just ended: the message is not lost", async () => {
    const codex = codexAgent();
    const { manager, ends } = managed(codex);
    try {
      codex.setHold(true);
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Go." });
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");
      writeFileSync(join(codex.dir, "steer-ended"), "");
      codex.setHold(false);
      await session.request("pva_follow_up", { response: "Yes.", threadId: "t-1" });
      await waitFor(() => ends().length === 2, "both turns' ends");
      expect(ends().map((e) => e.type)).toEqual(["agent_end", "agent_end"]);
      expect(codex.lines("requests.jsonl").filter((line) => String(line.method).startsWith("turn/")).map((line) => line.method)).toEqual(["turn/start", "turn/steer", "turn/start"]);
      expect(codex.lines("received.jsonl").map((line) => line.via)).toEqual(["start", "start"]);
      expect(manager.peek(unit)?.working).toBe(false);
    } finally {
      await manager.stop();
    }
  });

  it("fails a stop asked before Codex answered the turn's start when it does not answer within the stop's time", async () => {
    const codex = codexAgent({ interruptTimeoutMs: 200 });
    writeFileSync(join(codex.dir, "hold-answer"), "");
    const { manager } = managed(codex);
    try {
      const session = await manager.session(unit);
      const sent = session.request("pva_steer", { guidance: "Go." }).catch(() => {});
      await waitFor(() => existsSync(join(codex.dir, "answer-holding")), "a turn/start held");
      await expect(session.request("pva_cancel", {})).rejects.toThrow(/did not say, within 200 ms, which turn it started/);
      expect(manager.peek(unit)?.working).toBe(true);
      writeFileSync(join(codex.dir, "answer-release"), "");
      await sent;
    } finally {
      await manager.stop();
    }
  });

  it("fails a stop Codex refuses, or never answers, and leaves the turn working: Codex may still be running", async () => {
    const codex = codexAgent({ interruptTimeoutMs: 300 });
    const { manager, ends } = managed(codex);
    try {
      codex.setHold(true);
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Go." });
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");

      writeFileSync(join(codex.dir, "interrupt-refuse"), "the turn cannot be interrupted now");
      await expect(session.request("pva_cancel", {})).rejects.toThrow("the turn cannot be interrupted now");
      expect(manager.peek(unit)?.working).toBe(true);

      rmSync(join(codex.dir, "interrupt-refuse"));
      writeFileSync(join(codex.dir, "interrupt-silent"), "");
      await expect(session.request("pva_cancel", {})).rejects.toThrow(/did not answer "turn\/interrupt"/);
      expect(manager.peek(unit)?.working).toBe(true);
      expect(ends()).toEqual([]);

      // The turn's own end is still read as Codex says it: done, not cancelled.
      rmSync(join(codex.dir, "interrupt-silent"));
      codex.setHold(false);
      await codex.release();
      await waitFor(() => ends().length === 1, "the turn's end");
      expect(ends()[0]!.type).toBe("agent_end");
    } finally {
      await manager.stop();
    }
  });

  for (const order of ["started-first", "answer-last", "completed-only"] as const) {
    it(`keeps its count of the turn whatever comes first, Codex's answer to turn/start or the turn's own notifications (${order}): an ended turn is never reopened`, async () => {
      const codex = codexAgent();
      writeFileSync(join(codex.dir, "order"), order);
      writeFileSync(join(codex.dir, "fail-turn"), "the model is overloaded");
      const { manager, published, ends } = managed(codex);
      try {
        const session = await manager.session(unit);
        await session.request("pva_steer", { guidance: "Go." });
        await waitFor(() => ends().length === 1, "the turn's end");
        // The send's start is said before the turn's end, once.
        const said = published.filter((e) => e.type === "agent_start" || e.type === "agent_end").map((e) => e.type);
        expect(said).toEqual(["agent_start", "agent_end"]);
        expect(ends()[0]!.data).toMatchObject({ isError: true, error: "the model is overloaded" });
        expect(manager.peek(unit)?.working).toBe(false);
        // A stop finds nothing to stop, and the next message is a turn of its own.
        expect(await session.request("pva_cancel", {})).toMatchObject({ stopped: false });
        expect(codex.interrupts()).toBe(0);
        rmSync(join(codex.dir, "fail-turn"));
        rmSync(join(codex.dir, "order"));
        await session.request("pva_steer", { guidance: "Again." });
        await waitFor(() => ends().length === 2, "the next turn's end");
        expect(ends()[1]!.data).toMatchObject({ isError: false });
        expect(codex.lines("requests.jsonl").filter((line) => String(line.method).startsWith("turn/")).map((line) => line.method)).toEqual(["turn/start", "turn/start"]);
        expect(manager.peek(unit)?.working).toBe(false);
      } finally {
        await manager.stop();
      }
    });
  }

  it("changes nothing when Codex says something of a turn after its end, or ends another turn of the thread", async () => {
    const codex = codexAgent();
    writeFileSync(join(codex.dir, "item-after-end"), "");
    writeFileSync(join(codex.dir, "stray-end"), "");
    const { manager, ends } = managed(codex);
    try {
      codex.setHold(true);
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Go." });
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");
      // Another turn's end ends nothing: the turn in progress still works, and takes a steer.
      expect(ends()).toEqual([]);
      expect(manager.peek(unit)?.working).toBe(true);
      await session.request("pva_steer", { guidance: "And this." });
      codex.setHold(false);
      await codex.release();
      await waitFor(() => ends().length === 1, "the turn's end");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(manager.peek(unit)?.working).toBe(false);
      expect(codex.lines("received.jsonl").map((line) => line.via)).toEqual(["start", "steer"]);
    } finally {
      await manager.stop();
    }
  });

  it("ends a failed turn as failed, with Codex's words", async () => {
    const codex = codexAgent();
    writeFileSync(join(codex.dir, "fail-turn"), "stream disconnected before completion");
    const running = await gatewayOver(root, codex);
    try {
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Go." } })).status).toBe(202);
      const page = await until(running, EPISODE_UNIT, "idle");
      let last = page.entries.at(-1);
      for (let i = 0; i < 100 && last?.kind !== "turn-end"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        last = (await read(running, EPISODE_UNIT, "?limit=200")).entries.at(-1);
      }
      expect(last).toMatchObject({ kind: "turn-end", outcome: "failed", error: "stream disconnected before completion", turns: 2 });
      expect(running.events.some((event) => event.type === "pi-stderr" && /Codex says: stream disconnected/.test(String(event.data.line)))).toBe(true);
    } finally {
      await running.stop();
    }
  });

  it("ends the turn in progress as failed, with what Codex said, when it exits during it, and resumes the unit's thread in the next session", async () => {
    const codex = codexAgent();
    const running = await gatewayOver(root, codex);
    const shot = unitPath(FILM, SCENE, SHOT);
    try {
      codex.setHold(true);
      expect((await running.request(`${shot}/messages`, { method: "POST", body: { text: "Take your time." } })).status).toBe(202);
      await until(running, shot, "working");
      await waitFor(() => existsSync(join(codex.dir, "holding")), "a held turn");
      writeWhole(join(codex.dir, "die"), "out of memory");
      const page = await until(running, shot, "none");
      let last = page.entries.at(-1);
      for (let i = 0; i < 100 && last?.kind !== "turn-end"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        last = (await read(running, shot, "?limit=200")).entries.at(-1);
      }
      expect(last).toMatchObject({ kind: "turn-end", outcome: "failed", error: expect.stringMatching(/^Codex exited during the turn \(code 2\): out of memory/) });

      codex.setHold(false);
      const thread = codex.lines("requests.jsonl").filter((line) => line.method === "thread/start").at(-1)!;
      expect((await running.request(`${shot}/messages`, { method: "POST", body: { text: "Again." } })).status).toBe(202);
      await until(running, shot, "idle");
      const resumed = codex.lines("requests.jsonl").filter((line) => line.method === "thread/resume");
      expect(resumed).toHaveLength(1);
      expect((resumed[0]!.params as Record<string, unknown>).threadId).toBe(readFileSync(join(codex.dir, "threads"), "utf-8").trim().split("\n").at(-1));
      expect(codex.lines("requests.jsonl").filter((line) => line.method === "thread/start")).toEqual([thread]);
    } finally {
      await running.stop();
    }
  });

  it("refuses at once an approval and an elicitation Codex asks for, says so, and the turn goes on", async () => {
    const codex = codexAgent();
    writeFileSync(join(codex.dir, "approval"), "");
    writeFileSync(join(codex.dir, "elicitation"), "");
    const { manager, ends, stderr } = managed(codex);
    try {
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Go." });
      await waitFor(() => ends().length === 1, "the turn's end");
      expect(ends()[0]!.type).toBe("agent_end");
      expect(codex.lines("answers.jsonl")).toEqual([
        { id: "server-1", result: { decision: "decline" } },
        { id: "server-2", result: { action: "decline", content: null, _meta: null } },
      ]);
      expect(stderr()).toEqual(expect.arrayContaining([
        expect.stringMatching(/^Codex asked "item\/commandExecution\/requestApproval" \(It wants to write outside the unit's folder\.\); refused: nobody is there to answer it\.$/),
        expect.stringMatching(/^Codex asked "mcpServer\/elicitation\/request" \(Which take\?\); refused/),
      ]));
    } finally {
      await manager.stop();
    }
  });

  it("says what a sub-agent's thread says as a sub-agent's", async () => {
    const codex = codexAgent();
    writeFileSync(join(codex.dir, "subagent"), "");
    const { manager, published, ends } = managed(codex);
    try {
      const session = await manager.session(unit);
      await session.request("pva_steer", { guidance: "Go." });
      await waitFor(() => ends().length === 1, "the turn's end");
      expect(published.filter((e) => e.type === "message_end").map((e) => [e.data.text, e.data.subagent])).toEqual([
        ["On it (1).", false], ["A helper says (1).", true], ["Done (1).", false],
      ]);
    } finally {
      await manager.stop();
    }
  });

  it("reads a tool's end that carries a picture, and ends as failed, saying so, a turn during which a line over the bound was not read", async () => {
    const codex = codexAgent();
    const running = await gatewayOver(root, codex);
    const lastTurn = (page: AgentSessionPage) => page.entries.slice(page.entries.findLastIndex((entry) => entry.kind === "person"));
    try {
      writeFileSync(join(codex.dir, "picture"), String(4 * 1024 * 1024));
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "A picture." } })).status).toBe(202);
      const pictured = lastTurn(await until(running, EPISODE_UNIT, "idle"));
      expect(shape(pictured).filter((entry) => /^(tool-end|turn-end)/.test(entry!))).toEqual(["tool-end:ok", "tool-end:failed", "turn-end:done"]);

      writeFileSync(join(codex.dir, "picture"), String(MAX_PI_LINE_BYTES + 1));
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "A bigger one." } })).status).toBe(202);
      let over = lastTurn(await until(running, EPISODE_UNIT, "idle"));
      for (let i = 0; i < 100 && over.at(-1)?.kind !== "turn-end"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        over = lastTurn(await read(running, EPISODE_UNIT, "?limit=200"));
      }
      expect(over.at(-1)).toMatchObject({ kind: "turn-end", outcome: "failed", error: expect.stringMatching(/^Codex wrote 1 line .*over the gateway's bound of 16 MiB.*not read/) });
      expect(running.events.some((event) => event.type === "pi-stderr" && /Codex wrote a line of \d+ bytes, over the gateway's bound of 16 MiB/.test(String(event.data.line)))).toBe(true);
    } finally {
      await running.stop();
    }
  });

  it("says why Codex did not start, from what it wrote on stderr, and keeps no session; health says it until one starts", async () => {
    const codex = codexAgent();
    const running = await gatewayOver(root, codex);
    try {
      await codexKnown(running);
      codex.failNextStart("Error loading config.toml: invalid type");
      const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Hello?" } });
      expect(sent.status).toBe(502);
      expect(sent.body.failure.error).toMatch(/^Codex did not take the message: Codex did not start: .*Error loading config\.toml: invalid type/);
      expect((await read(running, EPISODE_UNIT)).state).toBe("none");
      expect((await running.request("/health")).body.pi).toMatchObject({ status: "down", detail: "The last Codex session did not start: the unit's session says why." });
      expect((await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Again." } })).status).toBe(202);
      expect((await running.request("/health")).body.pi.status).toBe("ready");
    } finally {
      await running.stop();
    }
  });
});
