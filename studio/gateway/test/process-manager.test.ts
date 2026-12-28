// ---------------------------------------------------------------------------
// Pi process manager tests
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, afterEach } from "vitest";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";

vi.mock("../src/rpc/client.js", () => ({
  PiRpcClient: vi.fn().mockImplementation((opts: any) => {
    const listeners: Record<string, Function[]> = {};
    let state = "disconnected";
    let connected = false;
    let prompted = false;

    return {
      options: opts,
      connect: vi.fn().mockImplementation(async () => {
        state = "connected";
        connected = true;
        (listeners["state"] ?? []).forEach((fn) => fn("connected"));
      }),
      shutdown: vi.fn().mockImplementation(async () => {
        state = "disconnected";
        connected = false;
        (listeners["state"] ?? []).forEach((fn) => fn("disconnected"));
      }),
      // Pi streams once it has taken a prompt: the tests settle it by its events.
      request: vi.fn().mockImplementation(async (command: any, _timeout?: number, onAnswer?: (r: any) => void) => {
        onAnswer?.({ type: "response", command: command.type, success: true });
        if (command.type === "prompt") prompted = true;
        return command.type === "get_state" ? { sessionId: "pi-own-id", isStreaming: prompted } : undefined;
      }),
      on: vi.fn((event: string, fn: Function) => {
        if (!listeners[event]) listeners[event] = [];
        listeners[event]!.push(fn);
        return { on: vi.fn() };
      }),
      get currentState() { return state; },
      get processPid() { return connected ? 12345 : null; },
      _emit(event: string, data: any) {
        (listeners[event] ?? []).forEach((fn) => fn(data));
      },
    };
  }),
  MAX_PI_LINE_BYTES: 16 * 1024 * 1024,
  RpcTimeoutError: class extends Error {},
  RpcDisconnectedError: class extends Error {},
}));

import { PiRpcClient } from "../src/rpc/client.js";

/** Said without a Pi: these count the ones started, and what each is asked. */
const askModels = async () => ({ models: [{ id: "local/tiny", label: "Tiny", isDefault: true, takesEffort: false, efforts: [] }] });

// ── Tests ───────────────────────────────────────────────────────────────────

describe("PiProcessManager", () => {
  afterEach(() => { vi.clearAllMocks(); });

  function createManager() {
    const bus = new EventBus();
    return { bus, mgr: new PiProcessManager({
      libraryRoot: "/tmp/test-library",
      bus,
      idleTimeoutMs: 500,
      maxProcesses: 2,
      evictionScanMs: 200,
      askModels, versionOf: () => "0.84.2",
    }) };
  }

  it("hands each Pi session the gateway's address and token", async () => {
    const gateway = { url: "http://127.0.0.1:5198", token: "live-token" };
    const mgr = new PiProcessManager({ libraryRoot: "/tmp/test-library", bus: new EventBus(), gateway, askModels, versionOf: () => "0.84.2" });
    await mgr.session("ch1/series1/ep1");
    expect(vi.mocked(PiRpcClient).mock.calls[0]![0]).toMatchObject({ gateway });
  });

  it("starts with zero sessions", () => {
    const { mgr } = createManager();
    expect(mgr.activeSessions).toBe(0);
    expect(mgr.listSessions()).toEqual([]);
  });

  it("spawns a Pi process for a new episode", async () => {
    const { mgr } = createManager();
    const h = await mgr.session("ch1/series1/ep1");
    expect(h.isAlive()).toBe(true);
    expect(mgr.activeSessions).toBe(1);
    expect(h.identity.episodeSlug).toBe("ch1/series1/ep1");
    expect(h.identity.sessionId).toMatch(/^pi-/);
    expect(PiRpcClient).toHaveBeenCalledTimes(1);
  });

  it("reuses existing session", async () => {
    const { mgr } = createManager();
    await mgr.session("ch1/series1/ep1");
    await mgr.session("ch1/series1/ep1");
    expect(PiRpcClient).toHaveBeenCalledTimes(1);
    expect(mgr.activeSessions).toBe(1);
  });

  it("creates distinct sessions for different episodes", async () => {
    const { mgr } = createManager();
    await mgr.session("ch1/series1/ep1");
    await mgr.session("ch1/series1/ep2");
    expect(mgr.activeSessions).toBe(2);
    expect(PiRpcClient).toHaveBeenCalledTimes(2);
  });

  it("shuts down a specific session", async () => {
    const { mgr } = createManager();
    const h = await mgr.session("ch1/series1/ep1");
    expect(mgr.activeSessions).toBe(1);
    await mgr.shutdownSession("ch1/series1/ep1");
    expect(mgr.activeSessions).toBe(0);
    expect(h.isAlive()).toBe(false);
  });

  it("get returns existing session", async () => {
    const { mgr } = createManager();
    await mgr.session("ch1/series1/ep1");
    const h = mgr.get("ch1/series1/ep1");
    expect(h).not.toBeNull();
    expect(h!.identity.episodeSlug).toBe("ch1/series1/ep1");
  });

  it("get returns null for missing", () => {
    const { mgr } = createManager();
    expect(mgr.get("nonexistent")).toBeNull();
  });

  it("respects max process limit", async () => {
    const { mgr } = createManager();
    const h1 = await mgr.session("ch1/series1/ep1");
    const h2 = await mgr.session("ch1/series1/ep2");
    expect(mgr.activeSessions).toBe(2);

    const h3 = await mgr.session("ch1/series1/ep3");
    expect(mgr.activeSessions).toBe(2);
    expect(h1.isAlive()).toBe(false);
    expect(h2.isAlive()).toBe(true);
    expect(h3.isAlive()).toBe(true);
  });

  it("evicts idle sessions", async () => {
    const { mgr } = createManager();
    mgr.start();
    await mgr.session("ch1/series1/ep1");
    expect(mgr.activeSessions).toBe(1);
    await new Promise((r) => setTimeout(r, 800));
    expect(mgr.activeSessions).toBe(0);
    mgr.stop();
  });

  it("listSessions returns active identities", async () => {
    const { mgr } = createManager();
    await mgr.session("ch1/series1/ep1");
    await mgr.session("ch1/series1/ep2");
    const sessions = mgr.listSessions();
    expect(sessions.length).toBe(2);
    expect(sessions.every((s) => s.pid !== null)).toBe(true);
  });

  // ── Pi's events, read for the agent's channel (#206) ─────────────────────

  /** A session whose client is the mock, with what the manager published on the agent's channel. */
  async function live() {
    const bus = new EventBus();
    const published: GatewayEvent[] = [];
    bus.subscribe({ send: (e) => { if (e.channel === "pi" && !["state-changed", "session-created"].includes(e.type)) published.push(e); }, close: () => {}, isAlive: () => true });
    const mgr = new PiProcessManager({ libraryRoot: "/tmp/test-library", bus, askModels, versionOf: () => "0.84.2" });
    const handle = await mgr.session("ch1/series1/ep1");
    const client = vi.mocked(PiRpcClient).mock.results.at(-1)!.value;
    const pi = (event: Record<string, unknown>) => {
      const { type, ...data } = event;
      client._emit("event", { type, data });
    };
    const said = () => published.map((e) => [e.type, e.data]);
    return { mgr, handle, client, pi, said, published };
  }

  it("asks Pi its state when it starts, and gives up a Pi that does not answer", async () => {
    const { client } = await live();
    expect(client.request.mock.calls[0][0]).toEqual({ type: "get_state" });

    vi.mocked(PiRpcClient).mockImplementationOnce((() => ({
      on: vi.fn(), connect: vi.fn(async () => {}), shutdown: vi.fn(async () => {}),
      request: vi.fn(async () => { throw new Error("Pi process exited (code=1, signal=null): No models available."); }),
      currentState: "connected", processPid: 1,
    })) as any);
    const mgr = new PiProcessManager({ libraryRoot: "/tmp/test-library", bus: new EventBus(), askModels, versionOf: () => "0.84.2" });
    await expect(mgr.session("ch1/series1/ep2")).rejects.toThrow(/^Pi did not start: .*No models available\./);
    expect(mgr.activeSessions).toBe(0);

    // A Pi that never answers is given up on the time-out, with what it said on stderr.
    vi.mocked(PiRpcClient).mockImplementationOnce((() => ({
      on: vi.fn(), connect: vi.fn(async () => {}), shutdown: vi.fn(async () => {}),
      request: vi.fn(async () => { throw new Error("RPC request rpc-1 timed out after 30000ms"); }),
      currentState: "connected", processPid: 1, lastStderr: "Loading extension: waiting for a confirmation",
    })) as any);
    const silent = new PiProcessManager({ libraryRoot: "/tmp/test-library", bus: new EventBus(), askModels, versionOf: () => "0.84.2" });
    await expect(silent.session("ch1/series1/ep3")).rejects.toThrow("Pi did not start: RPC request rpc-1 timed out after 30000ms; Pi said last on stderr: Loading extension: waiting for a confirmation");
  });

  it("says a message's turn, what the agent said and did, and its end with its cost, in the agent's words", async () => {
    const { mgr, handle, client, pi, said } = await live();
    const result = await handle.request("pva_steer", { guidance: "Shorter.", answers: "01M9FPAF800000000000000000" });
    expect(result).toMatchObject({ accepted: true, piSessionId: "pi-own-id" });
    expect(client.request.mock.calls.map((call: any[]) => call[0].type)).toEqual(["get_state", "prompt", "get_state"]);
    expect(client.request.mock.calls[1][0]).toEqual({ type: "prompt", message: expect.stringMatching(/^Operator guidance for episode ch1\/series1\/ep1:\n\nShorter\.$/), streamingBehavior: "steer" });
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(true);

    pi({ type: "agent_start" });
    pi({ type: "turn_start" });
    pi({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "Shorter." }] } });
    pi({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "On" } });
    pi({ type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "On it." }, { type: "toolCall", id: "c1", name: "bash", arguments: { command: "cat .env" } }], usage: { cost: { total: 0.25 } }, stopReason: "toolUse" } });
    pi({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "cat .env" } });
    pi({ type: "tool_execution_update", toolCallId: "c1", toolName: "bash", partialResult: { content: [{ type: "text", text: "SECRET=1" }] } });
    pi({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", result: { content: [{ type: "text", text: "SECRET=1" }] }, isError: false });
    pi({ type: "message_end", message: { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "SECRET=1" }], usage: { cost: { total: 0.125 } } } });
    pi({ type: "turn_end" });
    pi({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done." }], usage: { cost: { total: 0.125 } }, stopReason: "stop" } });
    pi({ type: "turn_end" });
    pi({ type: "agent_end", messages: [], willRetry: false });
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(true);
    pi({ type: "agent_settled" });
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(false);

    const base = { backend: "pi", episodeSlug: "ch1/series1/ep1" };
    expect(said()).toEqual([
      ["agent_start", { ...base, origin: "pva_steer", answers: "01M9FPAF800000000000000000" }],
      ["message_end", { ...base, text: "On it.", subagent: false }],
      ["tool_execution_start", { ...base, toolName: "bash", toolUseId: "c1" }],
      ["tool_execution_end", { ...base, toolUseId: "c1", isError: false }],
      ["message_end", { ...base, text: "Done.", subagent: false }],
      ["agent_end", { ...base, isError: false, subtype: "success", costUsd: 0.5, turnCostUsd: 0.5, turns: 2, queued: 0 }],
    ]);
    expect(JSON.stringify(said())).not.toMatch(/SECRET|cat \.env/);

    // The next turn's cost is its own; the session's runs on.
    await handle.request("pva_steer", { guidance: "Again." });
    pi({ type: "agent_start" });
    pi({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Again." }], usage: { cost: { total: 0.25 } }, stopReason: "stop" } });
    pi({ type: "turn_end" });
    pi({ type: "agent_settled" });
    expect(said().at(-1)).toEqual(["agent_end", { ...base, isError: false, subtype: "success", costUsd: 0.75, turnCostUsd: 0.25, turns: 1, queued: 0 }]);
  });

  it("counts nothing, and says no turn, for a prompt Pi refuses", async () => {
    const { mgr, handle, client, said } = await live();
    client.request.mockImplementationOnce(async (command: any, _t: unknown, onAnswer?: (r: any) => void) => {
      onAnswer?.({ type: "response", command: command.type, success: false, error: "No API key found." });
      throw new Error("No API key found.");
    });
    await expect(handle.request("pva_steer", { guidance: "Hello" })).rejects.toThrow("No API key found.");
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(false);
    expect(said()).toEqual([]);
  });

  it("ends a turn on the model's error with the error's words, and a retried one by its last run", async () => {
    const { handle, pi, said } = await live();
    await handle.request("pva_steer", { guidance: "Go." });
    pi({ type: "agent_start" });
    pi({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "529 overloaded" } });
    pi({ type: "agent_end", messages: [], willRetry: true });
    pi({ type: "agent_start" });
    pi({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "401 invalid x-api-key" } });
    pi({ type: "agent_end", messages: [], willRetry: false });
    pi({ type: "agent_settled" });
    expect(said().at(-1)).toEqual(["agent_end", expect.objectContaining({ isError: true, subtype: "error", error: "401 invalid x-api-key" })]);
  });

  it("ends a stopped turn as cancelled, and a stop with nothing running cancels no later turn", async () => {
    const { mgr, handle, client, pi, said } = await live();
    expect(await handle.request("pva_cancel", {})).toMatchObject({ cancelled: true, stopped: false });
    expect(client.request.mock.calls.at(-1)[0]).toEqual({ type: "abort" });

    await handle.request("pva_steer", { guidance: "Go." });
    pi({ type: "agent_start" });
    const stopping = handle.request("pva_cancel", {});
    pi({ type: "message_end", message: { role: "assistant", content: [], stopReason: "aborted", errorMessage: "Request was aborted" } });
    pi({ type: "agent_end", messages: [], willRetry: false });
    pi({ type: "agent_settled" });
    expect(await stopping).toMatchObject({ stopped: true });
    expect(said().at(-1)![0]).toBe("agent_cancelled");

    await handle.request("pva_steer", { guidance: "Once more." });
    pi({ type: "agent_start" });
    pi({ type: "agent_settled" });
    expect(said().at(-1)![0]).toBe("agent_end");
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(false);
  });

  it("clears a turn on a stop once Pi has answered the abort, though Pi never said it ran", async () => {
    const { mgr, handle, said } = await live();
    await handle.request("pva_steer", { guidance: "Go." });
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(true);
    expect(await handle.request("pva_cancel", {})).toMatchObject({ stopped: true });
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(false);
    expect(said().map(([type]) => type)).toEqual(["agent_start", "agent_cancelled"]);
  });

  it("says an extension's notices and errors where Pi's diagnostics go, never drops them", async () => {
    const bus = new EventBus();
    const lines: string[] = [];
    bus.subscribe({ send: (e) => { if (e.type === "pi-stderr") lines.push(String(e.data.line)); }, close: () => {}, isAlive: () => true });
    const mgr = new PiProcessManager({ libraryRoot: "/tmp/test-library", bus, askModels, versionOf: () => "0.84.2" });
    await mgr.session("ch1/series1/ep1");
    const client = vi.mocked(PiRpcClient).mock.results.at(-1)!.value;
    client._emit("ui-request", { id: "n1", method: "notify", message: "No gateway token found", notifyType: "warning", dialog: false });
    client._emit("ui-request", { id: "n2", method: "notify", message: "Ready.", dialog: false });
    client._emit("ui-request", { id: "s1", method: "setStatus", dialog: false });
    client._emit("event", { type: "extension_error", data: { extensionPath: "/ext/index.ts", event: "session_start", error: "Cannot find module 'x'" } });
    expect(lines).toEqual([
      "An extension says (warning): No gateway token found",
      "An extension says (info): Ready.",
      "An extension failed (/ext/index.ts, on session_start): Cannot find module 'x'",
    ]);
  });

  it("leaves the turn open, and the stop failed, when Pi does not answer the abort", async () => {
    const { mgr, handle, client, said } = await live();
    await handle.request("pva_steer", { guidance: "Go." });
    client.request.mockImplementationOnce(async () => { throw new Error("RPC request rpc-9 timed out after 60000ms"); });
    await expect(handle.request("pva_cancel", {})).rejects.toThrow(/timed out/);
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(true);
    expect(said().map(([type]) => type)).toEqual(["agent_start"]);
  });

  it("drops, as not sent, the prompts a stop finds waiting behind one Pi has not answered", async () => {
    const { handle, client } = await live();
    let answer!: () => void;
    client.request.mockImplementationOnce((command: any, _t: unknown, onAnswer?: (r: any) => void) => new Promise((resolve) => {
      answer = () => { onAnswer?.({ type: "response", command: command.type, success: true }); resolve(undefined); };
    }));
    const first = handle.request("pva_steer", { guidance: "First." });
    const second = handle.request("pva_steer", { guidance: "Second." });
    const secondSettled = second.then(() => "sent", (error: Error) => error.message);
    await new Promise((resolve) => setImmediate(resolve));
    await handle.request("pva_cancel", {});
    answer();
    await first;
    expect(await secondSettled).toMatch(/^Not sent: the turn was stopped/);
    const prompts = client.request.mock.calls.map((call: any[]) => call[0]).filter((command: any) => command.type === "prompt");
    expect(prompts.map((command: any) => command.message)).toEqual([expect.stringMatching(/First\.$/)]);
  });

  it("takes what Pi does on its own (an extension's turn) as a turn, with no start of the gateway's, and leaves review activity to it", async () => {
    const { mgr, handle, client, pi, said } = await live();
    const asked = client.request.mock.calls.length;
    handle.notify("pva_review_added", { threadId: "t1" });
    expect(client.request.mock.calls.length).toBe(asked);

    pi({ type: "agent_start" });
    expect(mgr.peek("ch1/series1/ep1")!.working).toBe(true);
    pi({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Reading the reviews." }], stopReason: "stop" } });
    pi({ type: "agent_settled" });
    expect(said().map(([type]) => type)).toEqual(["message_end", "agent_end"]);
    // A settle with nothing done says nothing.
    pi({ type: "agent_settled" });
    expect(said()).toHaveLength(2);
  });

  it("ends the turn in progress with why, and the session, when Pi exits", async () => {
    const { mgr, handle, client, pi, published } = await live();
    await handle.request("pva_steer", { guidance: "Go." });
    pi({ type: "agent_start" });
    client._emit("exit", { code: 1, signal: null, said: "out of memory" });
    expect(published.map((e) => [e.type, e.data.error ?? null])).toEqual([
      ["agent_start", null],
      ["agent_error", "Pi exited during the turn (code 1): out of memory"],
      ["session-closed", null],
    ]);
    expect(mgr.peek("ch1/series1/ep1")).toBeNull();
  });
});

