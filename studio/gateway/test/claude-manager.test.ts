// ---------------------------------------------------------------------------
// Claude agent sessions: the Claude Agent SDK behind the same interface as Pi
// ---------------------------------------------------------------------------
// The SDK's query() is replaced by a script, so these run without Claude: what
// is under test is what the gateway sends the agent and what it publishes.

import { describe, it, expect, vi, afterEach } from "vitest";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { EventBus, createEvent, type GatewayEvent } from "../src/events/bus.js";
import { createFilm, createScene, createShot } from "@studio/film";
import {
  ClaudeSessionManager,
  DEFAULT_ALLOWED_TOOLS,
  turnCostOf,
  reviewTurn,
  turnFor,
  unitWords,
  type QueryFn,
} from "../src/rpc/claude-manager.js";
import { agentBackendFrom } from "../src/rpc/agent-sessions.js";
import { handleIntent } from "../src/rpc/intent-router.js";

const SLUG = "ch/series/ep";

interface FakeRun {
  options: Record<string, unknown>;
  received: string[];
  interrupt: ReturnType<typeof vi.fn>;
}

/** A query() that answers each user message with a scripted reply. */
function fakeQuery() {
  const runs: FakeRun[] = [];
  const fn: QueryFn = ({ prompt, options }) => {
    const run: FakeRun = { options: options as Record<string, unknown>, received: [], interrupt: vi.fn(async () => undefined) };
    runs.push(run);
    async function* messages(): AsyncGenerator<SDKMessage> {
      yield {
        type: "system",
        subtype: "init",
        session_id: `cs-${runs.length}`,
        model: "claude-opus-5-5",
        tools: ["mcp__pva__pva_journal", "Read"],
        mcp_servers: [{ name: "pva", status: "connected" }],
      } as unknown as SDKMessage;
      for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
        const text = message.message.content as string;
        run.received.push(text);
        yield {
          type: "assistant",
          parent_tool_use_id: null,
          message: { content: [
            { type: "text", text: "On it." },
            { type: "tool_use", id: "tu1", name: "mcp__pva__pva_journal", input: {} },
          ] },
        } as unknown as SDKMessage;
        yield { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01, num_turns: 2 } as unknown as SDKMessage;
      }
    }
    return Object.assign(messages(), { interrupt: run.interrupt });
  };
  return { fn, runs };
}

function collect(bus: EventBus): GatewayEvent[] {
  const events: GatewayEvent[] = [];
  bus.subscribe({ send: (e) => events.push(e), close: () => {}, isAlive: () => true });
  return events;
}

const tick = () => new Promise((r) => setTimeout(r, 10));

let manager: ClaudeSessionManager | null = null;

afterEach(async () => {
  await manager?.stop();
  manager = null;
});

function make(bus = new EventBus(), env: NodeJS.ProcessEnv = { PATH: "/usr/bin" }) {
  const query = fakeQuery();
  manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: query.fn, env });
  manager.start();
  return { manager, query, bus };
}

describe("backend choice", () => {
  it("is Pi unless AVG_AGENT_BACKEND says claude or codex", () => {
    expect(agentBackendFrom({})).toBe("pi");
    expect(agentBackendFrom({ AVG_AGENT_BACKEND: "claude" })).toBe("claude");
    expect(agentBackendFrom({ AVG_AGENT_BACKEND: " Claude " })).toBe("claude");
    expect(agentBackendFrom({ AVG_AGENT_BACKEND: "codex" })).toBe("codex");
    expect(() => agentBackendFrom({ AVG_AGENT_BACKEND: "gpt" })).toThrow(/"pi", "claude" or "codex"/);
  });
});

describe("Claude sessions", () => {
  it("turns a steer intent into a turn and publishes what the agent does", async () => {
    const { manager, query, bus } = make();
    const events = collect(bus);

    const result = await handleIntent(
      { intent: "steer", episodeSlug: SLUG, stageId: "script", payload: { guidance: "Shorter intro" } },
      manager,
      bus,
    );
    expect(result.status).toBe("accepted");
    await tick();

    expect(query.runs).toHaveLength(1);
    expect(query.runs[0]!.received).toEqual(["Operator guidance for episode ch/series/ep (stage \"script\"):\n\nShorter intro"]);
    const agentEvents = events.filter((e) => e.channel === "pi").map((e) => e.type);
    expect(agentEvents).toEqual([
      "session-created",
      "session-ready", // Claude Code runs before it is given a turn
      "agent_start",
      "message_end",
      "tool_execution_start",
      "agent_end",
    ]);
    const end = events.find((e) => e.type === "agent_end")!;
    expect(end.data).toMatchObject({ backend: "claude", episodeSlug: SLUG, isError: false, result: "done", costUsd: 0.01 });
    expect(events.find((e) => e.type === "session-ready")!.data).toMatchObject({ pva: "connected", claudeSessionId: "cs-1" });
  });

  it("says when each tool call ends and whether it failed, and nothing of what it answered", async () => {
    const bus = new EventBus();
    const events = collect(bus);
    const fn: QueryFn = ({ prompt }) => {
      async function* messages(): AsyncGenerator<SDKMessage> {
        for await (const _ of prompt as AsyncIterable<SDKUserMessage>) {
          yield {
            type: "assistant",
            parent_tool_use_id: null,
            message: { content: [
              { type: "tool_use", id: "tu1", name: "Read", input: { file_path: "a.md" } },
              { type: "tool_use", id: "tu2", name: "mcp__pva__pva_journal", input: {} },
            ] },
          } as unknown as SDKMessage;
          yield {
            type: "user",
            parent_tool_use_id: null,
            message: { role: "user", content: [
              { type: "tool_result", tool_use_id: "tu1", content: "TOOL-OUTPUT-MARKER" },
              { type: "tool_result", tool_use_id: "tu2", is_error: true, content: [{ type: "text", text: "TOOL-OUTPUT-MARKER" }] },
            ] },
          } as unknown as SDKMessage;
          yield {
            type: "assistant",
            parent_tool_use_id: null,
            message: { content: [{ type: "mcp_tool_result", tool_use_id: "mcp1", is_error: false, content: [] }] },
          } as unknown as SDKMessage;
          yield { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01, num_turns: 2 } as unknown as SDKMessage;
        }
      }
      return Object.assign(messages(), { interrupt: vi.fn(async () => undefined) });
    };
    manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: fn, env: { PATH: "/usr/bin" } });
    manager.start();
    await (await manager.session(SLUG)).request("pva_steer", { guidance: "Read it" });
    await tick();

    const ends = events.filter((e) => e.type === "tool_execution_end");
    expect(ends.map((e) => e.data)).toEqual([
      { backend: "claude", episodeSlug: SLUG, toolUseId: "tu1", isError: false },
      { backend: "claude", episodeSlug: SLUG, toolUseId: "tu2", isError: true },
      { backend: "claude", episodeSlug: SLUG, toolUseId: "mcp1", isError: false },
    ]);
    expect(ends.every((e) => e.channel === "pi" && e.episodeSlug === SLUG)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("TOOL-OUTPUT-MARKER");
    expect(events.filter((e) => e.channel === "pi").map((e) => e.type)).toEqual([
      "session-created", "agent_start", "tool_execution_start", "tool_execution_start",
      "tool_execution_end", "tool_execution_end", "tool_execution_end", "agent_end",
    ]);
  });

  it("keeps one session per episode across intents", async () => {
    const { manager, query } = make();
    const a = await manager.session(SLUG);
    await a.request("pva_follow_up", { response: "Yes, use the blue one", threadId: "t1" });
    const b = await manager.session(SLUG);
    await b.request("pva_run_pipeline", { prompt: "A fairy tale about a fox" });
    await tick();
    expect(query.runs).toHaveLength(1);
    expect(query.runs[0]!.received[0]).toMatch(/^The operator answered \(thread t1\)/);
    expect(query.runs[0]!.received[1]).toMatch(/A fairy tale about a fox/);
    expect(query.runs[0]!.received[1]).toMatch(/pva_run_pipeline \(channel "ch", series "series", episode "ep"\)/);
    expect(manager.activeSessions).toBe(1);
  });

  it("interrupts the turn in progress on cancel", async () => {
    const { manager, query } = make();
    const session = await manager.session(SLUG);
    await expect(session.request("pva_cancel", {})).resolves.toMatchObject({ cancelled: true });
    expect(query.runs[0]!.interrupt).toHaveBeenCalledOnce();
  });

  it("refuses a request that is not a turn", async () => {
    const { manager } = make();
    const session = await manager.session(SLUG);
    await expect(session.request("pva_nonsense", {})).rejects.toThrow(/takes no "pva_nonsense"/);
  });

  it("starts a turn on operator review activity, not on the agent's own replies", async () => {
    const { manager, query, bus } = make();
    await manager.session(SLUG);
    bus.publish(createEvent("review", "thread-created", { threadId: "t1", anchor: "scene-2" }, SLUG));
    bus.publish(createEvent("review", "message-added", { threadId: "t1", author: "pi" }, SLUG));
    bus.publish(createEvent("review", "message-added", { threadId: "t1", author: "operator" }, SLUG));
    bus.publish(createEvent("review", "thread-created", { threadId: "t9", anchor: "elsewhere" }, "other/series/ep"));
    await tick();
    expect(query.runs[0]!.received).toHaveLength(2);
    expect(query.runs[0]!.received[0]).toMatch(/New review thread on "scene-2".*pva_journal/);
    expect(query.runs[0]!.received[1]).toMatch(/operator comment/);
  });

  it("resumes the conversation after an idle session is shut down", async () => {
    const { manager, query } = make();
    await manager.session(SLUG);
    await tick();
    await manager.shutdownSession(SLUG);
    expect(manager.activeSessions).toBe(0);
    await manager.session(SLUG);
    expect(query.runs).toHaveLength(2);
    expect(query.runs[1]!.options.resume).toBe("cs-1");
  });
});

/**
 * A query() whose turns are held before their end until released, ending
 * each as the SDK does: success, or an error result once interrupted; each
 * result counts the sends still waiting, as queued_turn_count does.
 */
function heldQuery(script: {
  /** The count of waiting sends a result says; by default, those not read yet. */
  queued?: (sent: number, read: number) => number;
  /** Every message after the first is folded into the first turn: read, and answered by nothing. */
  fold?: boolean;
} = {}) {
  const received: string[] = [];
  const waiting: Array<(how: "released" | "interrupted") => void> = [];
  let sent = 0;
  const interrupt = vi.fn(async () => { waiting.shift()?.("interrupted"); });
  const fn: QueryFn = ({ prompt }) => {
    const input = prompt as AsyncIterable<SDKUserMessage>;
    async function* messages(): AsyncGenerator<SDKMessage> {
      for await (const message of input) {
        received.push(message.message.content as string);
        if (script.fold && received.length > 1) continue;
        yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Working." }] } } as unknown as SDKMessage;
        const how = await new Promise<"released" | "interrupted">((resolve) => waiting.push(resolve));
        const queued = script.queued ? script.queued(sent, received.length) : sent - received.length;
        yield how === "interrupted"
          ? { type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"], total_cost_usd: 0.004, num_turns: 1, queued_turn_count: queued } as unknown as SDKMessage
          : { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01, num_turns: 2, queued_turn_count: queued } as unknown as SDKMessage;
      }
    }
    return Object.assign(messages(), { interrupt });
  };
  return { fn, received, interrupt, held: () => waiting.length, release: () => waiting.shift()?.("released"), countSend: () => { sent += 1; } };
}

const settle = async (until: () => boolean) => {
  for (let i = 0; i < 200 && !until(); i++) await tick();
};

describe("a unit's session, as its routes see it", () => {
  it("can converse, and is seen without being made or touched", async () => {
    const { manager } = make();
    expect(manager.unavailable).toBeNull();
    expect(manager.peek(SLUG)).toBeNull();
    expect(manager.activeSessions).toBe(0);
    await manager.session(SLUG);
    await tick();
    const seen = manager.peek(SLUG)!;
    expect(seen).toMatchObject({ working: false, identity: { episodeSlug: SLUG, sessionId: expect.stringMatching(/^claude-/) } });
    await new Promise((r) => setTimeout(r, 15));
    expect(manager.peek(SLUG)!.identity.lastActiveAt).toBe(seen.identity.lastActiveAt);
  });

  it("is working from a turn's hand-over to its end, while the sends it has not reached wait, and says what message a turn answers", async () => {
    const bus = new EventBus();
    const events = collect(bus);
    const query = heldQuery();
    manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: query.fn, env: { PATH: "/usr/bin" } });
    manager.start();
    const session = await manager.session(SLUG);
    for (const answers of ["01M9FPAF800000000000000001", "01M9FPAF800000000000000002"]) {
      query.countSend();
      await session.request("pva_steer", { guidance: `Answer ${answers}`, answers });
    }
    expect(manager.peek(SLUG)!.working).toBe(true);
    expect(events.filter((e) => e.type === "agent_start").map((e) => e.data)).toEqual([
      expect.objectContaining({ origin: "pva_steer", answers: "01M9FPAF800000000000000001" }),
      expect.objectContaining({ origin: "pva_steer", answers: "01M9FPAF800000000000000002" }),
    ]);
    await settle(() => query.held() === 1);
    query.release();
    await settle(() => events.some((e) => e.type === "agent_end"));
    expect(events.find((e) => e.type === "agent_end")!.data).toMatchObject({ queued: 1 });
    expect(manager.peek(SLUG)!.working).toBe(true);
    await settle(() => query.received.length === 2 && query.held() === 1);
    query.release();
    await settle(() => events.filter((e) => e.type === "agent_end").length === 2);
    expect(manager.peek(SLUG)!.working).toBe(false);
  });

  it("ends a stopped turn once, as cancelled, when the interrupted turn's own end comes; a stop with no turn stops nothing", async () => {
    const bus = new EventBus();
    const events = collect(bus);
    const query = heldQuery();
    manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: query.fn, env: { PATH: "/usr/bin" } });
    manager.start();
    const session = await manager.session(SLUG);
    await expect(session.request("pva_cancel", {})).resolves.toMatchObject({ cancelled: true, stopped: false });
    expect(events.some((e) => e.type === "agent_cancelled")).toBe(false);

    query.countSend();
    await session.request("pva_steer", { guidance: "Take your time." });
    await settle(() => query.held() === 1);
    await expect(session.request("pva_cancel", {})).resolves.toMatchObject({ cancelled: true, stopped: true });
    await settle(() => events.some((e) => e.type === "agent_cancelled"));
    await tick();
    const ends = events.filter((e) => ["agent_end", "agent_cancelled", "agent_error"].includes(e.type));
    expect(ends.map((e) => e.type)).toEqual(["agent_cancelled"]);
    expect(ends[0]!.data).toMatchObject({ costUsd: 0.004, turns: 1, queued: 0 });
    expect(manager.peek(SLUG)!.working).toBe(false);
  });

  it("is working again once the agent speaks in a turn whose send it had not counted when the turn before ended, and that turn can be stopped", async () => {
    const bus = new EventBus();
    const events = collect(bus);
    // The second send is on its way when the first turn ends: the result counts no send waiting.
    const query = heldQuery({ queued: () => 0 });
    manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: query.fn, env: { PATH: "/usr/bin" } });
    manager.start();
    const session = await manager.session(SLUG);
    await session.request("pva_steer", { guidance: "First." });
    await session.request("pva_steer", { guidance: "Second." });
    await settle(() => query.held() === 1);
    query.release();
    await settle(() => query.received.length === 2 && query.held() === 1);
    expect(events.filter((e) => e.type === "agent_end")).toHaveLength(1);
    expect(manager.peek(SLUG)!.working).toBe(true);
    await expect(session.request("pva_cancel", {})).resolves.toMatchObject({ stopped: true });
    expect(query.interrupt).toHaveBeenCalledOnce();
    await settle(() => events.some((e) => e.type === "agent_cancelled"));
    expect(events.filter((e) => ["agent_end", "agent_cancelled"].includes(e.type)).map((e) => e.type)).toEqual(["agent_end", "agent_cancelled"]);
    expect(manager.peek(SLUG)!.working).toBe(false);
  });

  it("leaves nothing working when the agent folds two sends into one turn and says nothing after", async () => {
    const bus = new EventBus();
    const events = collect(bus);
    const query = heldQuery({ queued: () => 0, fold: true });
    manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: query.fn, env: { PATH: "/usr/bin" } });
    manager.start();
    const session = await manager.session(SLUG);
    await session.request("pva_steer", { guidance: "First." });
    await session.request("pva_steer", { guidance: "And this too." });
    await settle(() => query.held() === 1);
    query.release();
    await settle(() => events.some((e) => e.type === "agent_end") && query.received.length === 2);
    await tick();
    expect(manager.peek(SLUG)!.working).toBe(false);
    expect(events.filter((e) => ["agent_end", "agent_cancelled"].includes(e.type))).toHaveLength(1);
  });

  it("leaves no session behind when one cannot start, and says why", async () => {
    let fail = true;
    const query = fakeQuery();
    const fn: QueryFn = (params) => {
      if (fail) throw new Error("no credentials for Claude");
      return query.fn(params);
    };
    const bus = new EventBus();
    const events = collect(bus);
    manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: fn, env: { PATH: "/usr/bin" } });
    manager.start();
    await expect(manager.session(SLUG)).rejects.toThrow(/no credentials for Claude/);
    expect(manager.peek(SLUG)).toBeNull();
    expect(manager.get(SLUG)).toBeNull();
    expect(manager.listSessions()).toEqual([]);
    expect(events.some((e) => e.type === "session-created")).toBe(false);
    fail = false;
    await (await manager.session(SLUG)).request("pva_steer", { guidance: "Now?" });
    await tick();
    expect(query.runs[0]!.received).toHaveLength(1);
  });

  it("names a film's unit by its level, and what a message refers to, in what it tells the agent", async () => {
    const root = mkdtempSync(join(tmpdir(), "claude-manager-library-"));
    try {
      createFilm(root, { slug: "tide", title: "Tide", logline: "The sea comes in.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
      createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
      createShot(root, { film: "tide", slug: "020-close", scene: "010-shore", title: "Close", source: "generated" });
      const query = fakeQuery();
      manager = new ClaudeSessionManager({ libraryRoot: root, bus: new EventBus(), repoRoot: "/repo", queryFn: query.fn, env: { PATH: "/usr/bin" } });
      manager.start();
      const shot = await manager.session("tide/010-shore/020-close");
      await shot.request("pva_steer", { guidance: "Hold it longer.", references: [{ path: "artifacts/cut.json" }, { unit: "tide/010-shore/_" }, { unit: "tide/_/_" }] });
      await (await manager.session("tide/_/_")).request("pva_follow_up", { response: "Yes." });
      await tick();
      expect(query.runs[0]!.received[0]).toBe(
        "Operator guidance for shot tide/010-shore/020-close:\n\nHold it longer.\n\n" +
        "It refers to:\n- artifacts/cut.json (tide/scenes/010-shore/shots/020-close/artifacts/cut.json in the library)\n- scene tide/010-shore\n- film tide",
      );
      expect(query.runs[1]!.received[0]).toBe("The operator answered, about film tide:\n\nYes.");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * A query() whose results carry the SDK's running total, `totals[n]` for the
 * nth turn of every run, as the SDK documents total_cost_usd: cumulative over
 * the query() call.
 */
type Costed = number | { total: number; error?: boolean; startupFailure?: string };

function costedQuery(totals: Costed[]) {
  const runs: Array<{ options: Record<string, unknown> }> = [];
  const fn: QueryFn = ({ prompt, options }) => {
    runs.push({ options: options as Record<string, unknown> });
    const n = runs.length;
    async function* messages(): AsyncGenerator<SDKMessage> {
      yield { type: "system", subtype: "init", session_id: `cs-${n}`, model: "claude-test", tools: [], mcp_servers: [] } as unknown as SDKMessage;
      let turn = 0;
      for await (const _message of prompt as AsyncIterable<SDKUserMessage>) {
        const next = totals[turn++]!;
        const { total, error = false, startupFailure } = typeof next === "number" ? { total: next } : next;
        yield (error
          ? { type: "result", subtype: "error_during_execution", is_error: true, errors: ["failed"], num_turns: 0, total_cost_usd: total, ...(startupFailure ? { startup_failure_reason: startupFailure } : {}) }
          : { type: "result", subtype: "success", is_error: false, result: "done", num_turns: 1, total_cost_usd: total }) as unknown as SDKMessage;
      }
    }
    return Object.assign(messages(), { interrupt: vi.fn(async () => undefined) });
  };
  return { fn, runs };
}

describe("what a turn cost, beside what the session has cost (#214)", () => {
  /** The cost each turn's end says, in the order the turns ended. */
  async function costs(totals: Costed[], turns: number, between?: (manager: ClaudeSessionManager) => Promise<void>) {
    const bus = new EventBus();
    const events = collect(bus);
    const query = costedQuery(totals);
    manager = new ClaudeSessionManager({ libraryRoot: "/lib", bus, repoRoot: "/repo", queryFn: query.fn, env: { PATH: "/usr/bin" } });
    manager.start();
    for (let i = 0; i < turns; i++) {
      if (i > 0 && between) await between(manager);
      const ends = events.filter((e) => e.type === "agent_end").length;
      await (await manager.session(SLUG)).request("pva_steer", { guidance: `Turn ${i + 1}` });
      await settle(() => events.filter((e) => e.type === "agent_end").length > ends);
    }
    return {
      ends: events.filter((e) => e.type === "agent_end").map((e) => ({ costUsd: e.data.costUsd, turnCostUsd: e.data.turnCostUsd })),
      runs: query.runs,
    };
  }

  it("says the session's running total, as the SDK gives it, and the turn's own: its difference from the total before it, to the billionth of a dollar", async () => {
    const { ends } = await costs([0.1, 0.25, 0.25], 3);
    expect(ends.map((end) => end.costUsd)).toEqual([0.1, 0.25, 0.25]);
    expect(ends.map((end) => end.turnCostUsd)).toEqual([0.1, 0.15, 0]);
  });

  it("says a turn's cost without a float's noise: 0.3 after 0.1 is 0.2, not 0.19999999999999998", async () => {
    const { ends } = await costs([0.1, 0.3, 0.45], 3);
    expect(ends.map((end) => end.turnCostUsd)).toEqual([0.1, 0.2, 0.15]);
  });

  it("says no turn's cost for an error whose total is zero, nor for the turn after it: the SDK may zero a failed result's total", async () => {
    const { ends } = await costs([{ total: 0, error: true }, 0.1, 0.15], 3);
    expect(ends).toEqual([
      { costUsd: 0, turnCostUsd: undefined },
      { costUsd: 0.1, turnCostUsd: undefined },
      { costUsd: 0.15, turnCostUsd: 0.05 },
    ]);
  });

  it("says no turn's cost when the total went down: it was reset or zeroed, and the turn's own is not known", async () => {
    const { ends } = await costs([0.3, 0, 0.05], 3);
    expect(ends).toEqual([
      { costUsd: 0.3, turnCostUsd: 0.3 },
      { costUsd: 0, turnCostUsd: undefined },
      { costUsd: 0.05, turnCostUsd: undefined },
    ]);
  });

  it("says no cost for the first turn of a resumed session: its total may carry the turns before the resume", async () => {
    const { ends, runs } = await costs([0.2, 0.3], 2, async (manager) => {
      await manager.shutdownSession(SLUG);
    });
    expect(runs).toHaveLength(2);
    expect(runs[1]!.options.resume).toBe("cs-1");
    // Each run's own totals: the resumed one starts its own list again.
    expect(ends).toEqual([
      { costUsd: 0.2, turnCostUsd: 0.2 },
      { costUsd: 0.2, turnCostUsd: undefined },
    ]);
  });
});

describe("a turn's cost from the SDK's running total (#214)", () => {
  const ok = (total: unknown) => ({ total, isError: false, startupFailure: false });

  it("is the total less the one before, when both are known and the total did not go down", () => {
    expect(turnCostOf(0, ok(0.1))).toEqual({ last: 0.1, turnCostUsd: 0.1 });
    expect(turnCostOf(0.1, ok(0.25))).toEqual({ last: 0.25, turnCostUsd: 0.15 });
    expect(turnCostOf(0.25, ok(0.25))).toEqual({ last: 0.25, turnCostUsd: 0 });
    // A successful turn that made no call costs nothing, on a new session's first turn too.
    expect(turnCostOf(0, ok(0))).toEqual({ last: 0, turnCostUsd: 0 });
  });

  it("is not said, nor is the next one, when the total is missing, not a number or below zero", () => {
    for (const total of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -0.1, "0.3"]) {
      expect(turnCostOf(0.2, ok(total)), String(total)).toEqual({ last: null });
    }
    // The total after a missing one is kept, but its difference would span two turns.
    expect(turnCostOf(null, ok(0.4))).toEqual({ last: 0.4 });
    expect(turnCostOf(0.4, ok(0.5))).toEqual({ last: 0.5, turnCostUsd: 0.1 });
  });

  it("is not said, nor is the next one, for a startup failure or an error with a zero total, and after a total that went down", () => {
    expect(turnCostOf(0, { total: 0, isError: true, startupFailure: false })).toEqual({ last: null });
    expect(turnCostOf(0.2, { total: 0.2, isError: true, startupFailure: true })).toEqual({ last: null });
    expect(turnCostOf(0.3, ok(0.05))).toEqual({ last: null });
    // An error that spent keeps its cost: only a zero is taken for a zeroed total.
    expect(turnCostOf(0.1, { total: 0.12, isError: true, startupFailure: false })).toEqual({ last: 0.12, turnCostUsd: 0.02 });
  });
});

describe("what the agent runs with", () => {
  it("serves the studio's MCP tools to a headless agent on the gateway's library", () => {
    const { manager } = make(new EventBus(), {
      PATH: "/usr/bin",
      AVG_OPERATOR_KEY_FILE: "/secret/operator.key",
      AVG_CLAUDE_MODEL: "claude-opus-5-5",
      CLAUDE_CODE_SESSION_ID: "parent-session",
    });
    const options = manager.sdkOptions(SLUG, "/tmp/state");
    expect(options.cwd).toBe("/lib");
    expect(options.settingSources).toEqual([]);
    expect(options.plugins).toEqual([{ type: "local", path: "/repo/plugin" }]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.permissionMode).toBe("dontAsk");
    expect(options.allowedTools).toEqual(DEFAULT_ALLOWED_TOOLS);
    // A person at the window has no other way to have the web searched, or a page read (ADR-0095).
    expect(options.allowedTools).toEqual(expect.arrayContaining(["WebSearch", "WebFetch"]));
    expect(options.model).toBe("claude-opus-5-5");
    const pva = options.mcpServers!.pva as { command: string; args: string[]; env: Record<string, string> };
    expect(pva.args).toEqual(["/repo/bin/sergio", "mcp"]);
    for (const env of [options.env as Record<string, string>, pva.env]) {
      expect(env.AVG_LIBRARY_ROOT).toBe("/lib");
      expect(env.AVG_CLAUDE_STATE_DIR).toBe("/tmp/state");
      expect(env.AVG_HEADLESS).toBe("1");
      expect(env.AVG_OPERATOR_KEY_FILE).toBeUndefined();
      expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined();
      expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    }
  });

  it("names the checkout's .env for the keys, since the agent works in the library", () => {
    const repo = mkdtempSync(join(tmpdir(), "sergio-repo-"));
    try {
      const make = (env: NodeJS.ProcessEnv) => new ClaudeSessionManager({ libraryRoot: "/lib", bus: new EventBus(), repoRoot: repo, queryFn: fakeQuery().fn, env });
      const envOf = (m: ClaudeSessionManager) => (m.sdkOptions(SLUG, "/tmp/state").mcpServers!.pva as { env: Record<string, string> }).env;
      expect(envOf(make({ PATH: "/usr/bin" })).SERGIO_ENV_FILE).toBeUndefined();
      writeFileSync(join(repo, ".env"), "FAL_KEY=x\n");
      expect(envOf(make({ PATH: "/usr/bin" })).SERGIO_ENV_FILE).toBe(join(repo, ".env"));
      expect(envOf(make({ PATH: "/usr/bin", SERGIO_ENV_FILE: "/keys/mine.env" })).SERGIO_ENV_FILE).toBe("/keys/mine.env");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("denies the agent edits to Sergio's code, to research's records, to what the engine keeps of cuts and renders, to its locks, to a unit's journal and to who decides, which no settings file does for it", () => {
    // settingSources is empty, so the deny rules a studio folder's settings carry are not read here.
    const { manager } = make();
    const options = manager.sdkOptions(SLUG, "/tmp/state");
    const deny = (options.settings as { permissions: { deny: string[] } }).permissions.deny;
    const library = existsSync("/lib") ? realpathSync("/lib") : "/lib";
    expect(deny).toEqual(["Edit(//repo/**)", ...["references/*.reference.json", "research/sources/*.json", ".revisions/references/**", ".cut/**", ".cache/media/**", "artifacts/cut.json.lock", "artifacts/cut-record.json", ".cache/remotion/**", ".cache/remotion-sections/**", ".locks/**", "journal/events.jsonl", ".people/**"].map((record) => `Edit(/${library}/**/${record})`)]);
  });

  it("gives the agent and its pva server the gateway's address and token", () => {
    const manager = new ClaudeSessionManager({
      libraryRoot: "/lib", bus: new EventBus(), repoRoot: "/repo", queryFn: fakeQuery().fn,
      env: { PATH: "/usr/bin", AVG_GATEWAY_TOKEN: "stale" },
      gateway: { url: "http://127.0.0.1:5198", token: "live-token" },
    });
    const options = manager.sdkOptions(SLUG, "/tmp/state");
    const pva = options.mcpServers!.pva as { env: Record<string, string> };
    for (const env of [options.env as Record<string, string>, pva.env]) {
      expect(env.AVG_GATEWAY_TOKEN).toBe("live-token");
      expect(env.AVG_GATEWAY_URL).toBe("http://127.0.0.1:5198");
    }
  });

  it("takes the tool list and permission mode from the environment", () => {
    const { manager } = make(new EventBus(), {
      AVG_CLAUDE_ALLOWED_TOOLS: "mcp__pva, Read",
      AVG_CLAUDE_PERMISSION_MODE: "default",
    });
    const options = manager.sdkOptions(SLUG, "/tmp/state");
    expect(options.allowedTools).toEqual(["mcp__pva", "Read"]);
    expect(options.permissionMode).toBe("default");
  });
});

describe("turn wording", () => {
  it("has a turn for each request the intent router sends", () => {
    for (const method of ["pva_run_pipeline", "pva_steer", "pva_follow_up", "pva_plan_rerun", "pva_artifact_changed"]) {
      expect(turnFor(SLUG, method, {})).toBeTruthy();
    }
    expect(turnFor(SLUG, "pva_plan_rerun", { stageIds: ["a", "b"], mode: "from-stage" })).toMatch(/stages a, b.*run nothing until the operator confirms/);
  });

  it("names a unit in the domain's words: an episode, a film, a scene, a shot", () => {
    expect(unitWords("ch/series/ep", "episode")).toBe("episode ch/series/ep");
    expect(unitWords("tide/_/_", "film")).toBe("film tide");
    expect(unitWords("tide/010-shore/_", "scene")).toBe("scene tide/010-shore");
    expect(unitWords("tide/010-shore/020-close", "shot")).toBe("shot tide/010-shore/020-close");
    expect(turnFor("tide/010-shore/_", "pva_artifact_changed", { artifactPath: "scene.yaml" }, { level: () => "scene", folder: "tide/scenes/010-shore" }))
      .toBe("The operator edited scene.yaml in scene tide/010-shore, in the studio. Read it again before relying on an earlier version.");
  });

  it("ignores events that are not review activity", () => {
    expect(reviewTurn(createEvent("pipeline", "stage.completed", {}, SLUG))).toBeNull();
  });
});
