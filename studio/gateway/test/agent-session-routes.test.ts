// ---------------------------------------------------------------------------
// A unit's session with the agent, through the gateway (#188, ADR-0064)
// ---------------------------------------------------------------------------
// No client could reach the agent through the gateway, and nothing of a
// conversation was kept: the web studio's bar posts to /api/intent, which no
// gateway mounts. These run a real gateway on a scratch library holding an
// episode and a film with a scene and a shot, with the Claude backend given
// a scripted query() as claude-manager.test.ts does, and hold every answer
// to the schema @studio/contracts has for it.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AGENT_SESSION_ROUTES, validateAgentSession, type AgentSessionDefinition } from "@studio/contracts/src/agent-session.mjs";
import { AGENT_SESSION_PATH, episodePath } from "@studio/contracts/src/layout.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import type { AgentEntry, AgentSessionPage } from "@studio/contracts/bindings/ts/agent-session.ts";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";
import { PI_NOT_WIRED, type SessionHandle } from "../src/rpc/process-manager.js";
import type { GatewayEvent } from "../src/events/bus.js";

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

interface Running {
  gateway: GatewayInstance;
  request: (path: string, init?: { method?: string; body?: unknown }) => Promise<{ status: number; body: any }>;
  events: GatewayEvent[];
  stop: () => Promise<void>;
}

/**
 * The Claude backend, whose hand-over of a person's message throws while
 * `refuse` holds a reason: the session is there, and a turn may be open in it.
 */
class RefusingManager extends ClaudeSessionManager {
  /** The one the gateway made last. */
  static made: RefusingManager | null = null;
  refuse: string | null = null;

  constructor(...args: ConstructorParameters<typeof ClaudeSessionManager>) {
    super(...args);
    RefusingManager.made = this;
  }

  override async session(episodeSlug: string): Promise<SessionHandle> {
    const handle = await super.session(episodeSlug);
    const reason = this.refuse;
    if (reason === null) return handle;
    return {
      ...handle,
      request: async (method, params) => {
        if (method === "pva_steer") throw new Error(reason);
        return handle.request(method, params);
      },
    };
  }
}

async function gatewayOver(root: string, script: Script | null, make: typeof ClaudeSessionManager = ClaudeSessionManager): Promise<Running> {
  const keys = mkdtempSync(join(tmpdir(), "agent-session-keys-"));
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const gateway = await createGateway(config, token, undefined, script
    ? { agent: ({ libraryRoot, bus }) => new make({ libraryRoot, bus, repoRoot: "/repo", queryFn: script.fn, env: { PATH: "/usr/bin" } }) }
    : undefined);
  const base = await gateway.start();
  const events: GatewayEvent[] = [];
  gateway.events.bus.subscribe({ send: (e) => events.push(e), close: () => {}, isAlive: () => true });
  const request = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const response = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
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

describe("a unit's session with the agent, on the Claude backend", () => {
  let root: string;
  let script: Script;
  let running: Running;

  beforeAll(async () => {
    root = library();
    script = scriptedAgent();
    running = await gatewayOver(root, script);
  });

  afterAll(async () => {
    await running.stop();
    rmSync(root, { recursive: true, force: true });
  });

  afterEach(() => {
    script.hold = false;
    script.release();
  });

  it("can be read (it answered 404 before #188)", async () => {
    const page = await read(running, EPISODE_UNIT);
    expect(page).toEqual({
      unit: { channel: CHANNEL, series: SERIES, episode: EPISODE, level: "episode" },
      agent: { backend: "claude", label: "Claude", unavailable: null },
      state: "none",
      session: null,
      entries: [],
      earlier: null,
    });
  });

  it("says on every unit's page that the agent takes messages, before anything is written (#213)", async () => {
    for (const unit of [EPISODE_UNIT, unitPath(FILM, "_", "_"), unitPath(FILM, SCENE, "_"), unitPath(FILM, SCENE, SHOT)]) {
      const page = await read(running, unit);
      expect(page.agent, unit).toEqual({ backend: "claude", label: "Claude", unavailable: null });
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
      script.hold = true;
      const sent = await running.request(`${unit}/messages`, { method: "POST", body: { text: `Tighten the ${level}.`, references: [{ path: "artifacts/cut.json" }] } });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      holds(ROUTE.message, sent.body);
      expect(sent.body.handedOver).toBe(true);
      expect(sent.body.entry).toMatchObject({ kind: "person", text: `Tighten the ${level}.`, references: [{ path: "artifacts/cut.json" }] });

      const working = await until(running, unit, "working");
      expect(working.unit).toEqual({ channel, series, episode, level });
      expect(working.session).toMatchObject({ sessionId: expect.stringMatching(/^claude-/) });
      script.release();
      const idle = await until(running, unit, "idle");

      const turn = script.received.length;
      expect(shape(idle.entries)).toEqual([
        `person:Tighten the ${level}.`,
        "turn-start:message",
        `agent:On it (${turn}).`,
        "tool:Read",
        "tool:mcp__pva__pva_journal",
        "tool-end:ok",
        "tool-end:failed",
        `agent:Done (${turn}).`,
        "turn-end:done",
      ]);
      expect(idle.entries[0]).toEqual(sent.body.entry);
      expect(idle.entries[1]).toMatchObject({ kind: "turn-start", origin: "message", answers: sent.body.entry.id });
      // The unit's session is new: its running total is this turn's own cost (#214).
      expect(idle.entries.at(-1)).toMatchObject({ kind: "turn-end", outcome: "done", costUsd: 0.01 * turn, turnCostUsd: 0.01 * turn, turns: 3 });
      const ids = idle.entries.map((entry) => entry.id);
      expect([...ids].sort()).toEqual(ids);

      // What the agent was told names the unit in the domain's words, and what the message is about.
      const words = { episode: `episode ${CHANNEL}/${SERIES}/${EPISODE}`, film: `film ${FILM}`, scene: `scene ${FILM}/${SCENE}`, shot: `shot ${FILM}/${SCENE}/${SHOT}` }[level];
      expect(script.received.at(-1)).toMatch(new RegExp(`^Operator guidance for ${words.replace(/[/]/g, "\\/")}:\\n\\nTighten the ${level}\\.`));
      expect(script.received.at(-1)).toMatch(/artifacts\/cut\.json/);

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

    script.hold = true;
    expect((await running.request(`${scene}/messages`, { method: "POST", body: { text: "Take your time." } })).status).toBe(202);
    await until(running, scene, "working");
    const interrupts = script.interrupts;
    const stopped = await running.request(`${scene}/stop`, { method: "POST" });
    expect(stopped.status).toBe(200);
    holds(ROUTE.stop, stopped.body);
    expect(stopped.body).toEqual({ stopped: true });
    expect(script.interrupts).toBe(interrupts + 1);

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
    script.failStart = "no credentials for Claude";
    const sent = await running.request(`${film}/messages`, { method: "POST", body: { text: "Are you there?" } });
    expect(sent.status, JSON.stringify(sent.body)).toBe(502);
    holds(ROUTE.message, sent.body);
    expect(sent.body.handedOver).toBe(false);
    expect(sent.body.failure).toMatchObject({ kind: "turn-end", outcome: "failed", answers: sent.body.entry.id, error: expect.stringMatching(/no credentials for Claude/) });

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

  it("starts a turn for review activity, recorded as such, with no message of a person's", async () => {
    const sent = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Ready for review." } });
    expect(sent.status).toBe(202);
    await until(running, EPISODE_UNIT, "idle");
    const reviewed = await running.request(`/api/channels/${CHANNEL}/series/${SERIES}/episodes/${EPISODE}/reviews`, { method: "POST", body: { anchor: "scene-2", body: "Too long." } });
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
    expect(script.received.at(-1)).toMatch(/New review thread on "scene-2"/);
  });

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
    const second = await gatewayOver(root, scriptedAgent());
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
    const second = await gatewayOver(root, scriptedAgent());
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

describe("a message the agent did not take, while a turn is in progress (#217)", () => {
  let root: string;
  let script: Script;
  let running: Running;
  let manager: RefusingManager;

  beforeAll(async () => {
    root = library();
    script = scriptedAgent();
    running = await gatewayOver(root, script, RefusingManager);
    manager = RefusingManager.made!;
  });

  afterAll(async () => {
    script.hold = false;
    script.release();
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
    script.hold = true;
    const first = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "Make the opening shorter." } });
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    await until(running, EPISODE_UNIT, "working");

    manager.refuse = "the session's queue refused it";
    const second = await running.request(`${EPISODE_UNIT}/messages`, { method: "POST", body: { text: "And the ending too." } });
    manager.refuse = null;
    expect(second.status, JSON.stringify(second.body)).toBe(502);
    holds(ROUTE.message, second.body);
    expect(second.body.failure).toMatchObject({ kind: "turn-end", outcome: "failed", answers: second.body.entry.id, error: expect.stringMatching(/did not take the message: the session's queue refused it/) });

    // A second window reads the record while the first turn is still open.
    const during = turnsOf((await read(running, EPISODE_UNIT, "?limit=200")).entries);
    expect(during.turns).toEqual([{ answers: first.body.entry.id, end: null }]);
    expect(during.notTaken.get(second.body.entry.id)).toEqual(second.body.failure);

    script.release();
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
      "tool:Read",
      "tool:mcp__pva__pva_journal",
      "tool-end:ok",
      "tool-end:failed",
      "agent:Done (1).",
      "person:And the ending too.",
      "turn-end:failed",
      "turn-end:done",
    ]);
    const after = turnsOf(entries);
    expect(after.turns).toEqual([{ answers: first.body.entry.id, end: entries.at(-1) }]);
    expect(after.turns[0]!.end).toMatchObject({ kind: "turn-end", outcome: "done", costUsd: 0.01, turns: 3 });
    expect([...after.notTaken.keys()]).toEqual([second.body.entry.id]);
    // The message not taken has no turn of its own, and the agent was never told it.
    expect(entries.filter((entry) => entry.kind === "turn-start")).toHaveLength(1);
    expect(script.received).toHaveLength(1);
  });
});

describe("a unit's session with the agent, on the Pi backend", () => {
  let root: string;
  let running: Running;
  let spawned: string;
  const saved = process.env.AVG_PI_COMMAND;

  beforeAll(async () => {
    root = library();
    // Pi stands in as a script that counts how often it is started.
    const bin = mkdtempSync(join(tmpdir(), "agent-session-pi-"));
    spawned = join(bin, "started");
    const pi = join(bin, "pi");
    writeFileSync(pi, `#!/bin/sh\necho started >> "${spawned}"\nsleep 30\n`, { mode: 0o755 });
    process.env.AVG_PI_COMMAND = pi;
    delete process.env.AVG_AGENT_BACKEND;
    running = await gatewayOver(root, null);
    // What an earlier session left in the record is still served.
    const file = join(root, CHANNEL, "series", SERIES, "episodes", EPISODE, AGENT_SESSION_PATH);
    writeFileSync(file, `${JSON.stringify({ id: "01M9FPAF800000000000000000", at: "2026-12-10T10:00:00.000Z", kind: "person", text: "Said to Claude, yesterday.", references: [] })}\n`);
  });

  afterAll(async () => {
    await running.stop();
    if (saved === undefined) delete process.env.AVG_PI_COMMAND;
    else process.env.AVG_PI_COMMAND = saved;
    rmSync(root, { recursive: true, force: true });
  });

  it("reads the record with no live session, and refuses the message and the stop as not wired, starting nothing", async () => {
    const page = await read(running, EPISODE_UNIT);
    expect(page.agent).toEqual({ backend: "pi", label: "Pi", unavailable: PI_NOT_WIRED });
    // A sentence a person reads: what cannot be done, and what to do instead; no tracker's id.
    expect(page.agent.unavailable).toMatch(/^Pi cannot take messages or be stopped from here yet\./);
    expect(page.agent.unavailable).toMatch(/AVG_AGENT_BACKEND=claude/);
    expect(page.agent.unavailable).not.toMatch(/vsg-|RPC/);
    expect(page.state).toBe("none");
    expect(page.session).toBeNull();
    expect(shape(page.entries)).toEqual(["person:Said to Claude, yesterday."]);

    for (const [path, body] of [["messages", { text: "Hello, Pi." }], ["stop", undefined]] as const) {
      const answer = await running.request(`${EPISODE_UNIT}/${path}`, { method: "POST", body });
      expect(answer.status, path).toBe(503);
      refused(answer.body, "AGENT_NOT_WIRED");
      // The page said it first, in the refusal's own words (#213).
      expect(answer.body.message).toBe(page.agent.unavailable);
    }
    expect((await read(running, EPISODE_UNIT)).entries).toEqual(page.entries);
    expect((await running.request("/api/pi/sessions")).body).toEqual({ sessions: [] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(existsSync(spawned)).toBe(false);
  });
});
