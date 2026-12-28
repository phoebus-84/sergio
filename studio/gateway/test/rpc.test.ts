// ---------------------------------------------------------------------------
// Pi RPC client tests
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { PiRpcClient, PiCommandError, RpcTimeoutError, RpcDisconnectedError, uuid, piSpawnEnv, agentGatewayUrl, MAX_PI_LINE_BYTES } from "../src/rpc/client.js";
import { PassThrough } from "node:stream";

// ── Mock setup ──────────────────────────────────────────────────────────────

let latestMock: any = null;

vi.mock("node:child_process", () => {
  const { PassThrough } = require("node:stream") as typeof import("node:stream");
  const { EventEmitter } = require("node:events") as typeof import("node:events");

  return {
    spawn: vi.fn(() => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const proc = Object.assign(new EventEmitter(), {
        stdin, stdout, stderr,
        pid: 12345, killed: false,
        kill: vi.fn((signal?: string) => {
          proc.killed = true;
          proc.emit("exit", 0, signal ?? "SIGTERM");
          proc.emit("close", 0, signal ?? "SIGTERM");
          return true;
        }),
      });
      latestMock = proc;
      return proc;
    }),
  };
});

// ── Helpers ─────────────────────────────────────────────────────────────────

function getStdout(): PassThrough { return latestMock?.stdout as PassThrough; }
function getStderr(): PassThrough { return latestMock?.stderr as PassThrough; }
function getStdin(): PassThrough { return latestMock?.stdin as PassThrough; }

async function readStdinWritten(): Promise<string> {
  await new Promise((r) => setTimeout(r, 10));
  return (getStdin()?.read()?.toString() ?? "");
}

/** The lines written to Pi's stdin since the last read, parsed. */
async function commandsWritten(): Promise<Array<Record<string, unknown>>> {
  return (await readStdinWritten()).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function extractId(written: string): string | null {
  const m = written.match(/"id":"(rpc-[^"]+)"/);
  return m ? m[1]! : null;
}

const tick = () => new Promise((r) => setTimeout(r, 10));

// ── Tests ───────────────────────────────────────────────────────────────────

describe("PiRpcClient", () => {
  afterEach(() => { latestMock = null; vi.clearAllMocks(); });

  describe("connection lifecycle", () => {
    it("starts disconnected", () => {
      const c = new PiRpcClient();
      expect(c.currentState).toBe("disconnected");
      expect(c.processPid).toBeNull();
    });

    it("connects and transitions state", async () => {
      const c = new PiRpcClient();
      const states: string[] = [];
      c.on("state", (s) => states.push(s));
      await c.connect();
      expect(c.currentState).toBe("connected");
      expect(states).toContain("starting");
      expect(states).toContain("connected");
    });

    it("shuts down gracefully", async () => {
      const c = new PiRpcClient();
      await c.connect();
      await c.shutdown();
      expect(c.currentState).toBe("disconnected");
    });

    it("rejects requests when disconnected", async () => {
      const c = new PiRpcClient();
      await expect(c.request({ type: "get_state" })).rejects.toThrow(RpcDisconnectedError);
    });
  });

  // ── Pi's environment (avg-qr4.3) ─────────────────────────────────────────
  // Pi must never be given, pointed at, or able to discover through its
  // config the operator key file. An operator who exports
  // AVG_OPERATOR_KEY_FILE for the gateway or the CLI must not thereby hand
  // that pointer to every Pi session `spawn` starts.
  describe("Pi's environment", () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    it("piSpawnEnv drops AVG_OPERATOR_KEY_FILE and keeps everything else", () => {
      const env = piSpawnEnv({ AVG_OPERATOR_KEY_FILE: "/secret/.operator-key", PATH: "/usr/bin" });
      expect(env).not.toHaveProperty("AVG_OPERATOR_KEY_FILE");
      expect(env.PATH).toBe("/usr/bin");
    });

    // avg-qr4.3 final review, I4: Pi's bash tool runs `vpr` as the
    // operator's user, and the CLI's default key path made it the operator.
    it("piSpawnEnv hands the agent the gateway's own address and token, over a stale one", () => {
      // An agent started in an episode's folder or in the library finds no .gateway-token there,
      // and a .env may hold an old token: the gateway that starts it knows the right one.
      const gateway = { url: "http://127.0.0.1:5198", token: "live-token" };
      const env = piSpawnEnv({ PATH: "/usr/bin", AVG_GATEWAY_TOKEN: "stale", AVG_GATEWAY_URL: "http://old:1" }, gateway);
      expect(env.AVG_GATEWAY_TOKEN).toBe("live-token");
      expect(env.AVG_GATEWAY_URL).toBe("http://127.0.0.1:5198");
      expect(piSpawnEnv({ PATH: "/usr/bin" }).AVG_GATEWAY_TOKEN).toBeUndefined();
    });

    it("piSpawnEnv gives the agent the unit it works on, and never one this process was given; without one, it does not listen", () => {
      const inherited = { AVG_AGENT_UNIT: "another/unit/entirely", AVG_GATEWAY_EVENTS: "off" };
      expect(piSpawnEnv(inherited, undefined, "film/scene/shot")).not.toHaveProperty("AVG_GATEWAY_EVENTS");
      expect(piSpawnEnv({}).AVG_GATEWAY_EVENTS).toBe("off");
      expect(piSpawnEnv(inherited, undefined, "film/scene/shot").AVG_AGENT_UNIT).toBe("film/scene/shot");
      expect(piSpawnEnv(inherited)).not.toHaveProperty("AVG_AGENT_UNIT");
    });

    it("agentGatewayUrl is where an agent on this machine reaches the gateway", () => {
      expect(agentGatewayUrl("127.0.0.1", 5198)).toBe("http://127.0.0.1:5198");
      expect(agentGatewayUrl("0.0.0.0", 5198)).toBe("http://127.0.0.1:5198");
      expect(agentGatewayUrl("::", 7000)).toBe("http://127.0.0.1:7000");
      expect(agentGatewayUrl("::1", 5198)).toBe("http://[::1]:5198");
      expect(agentGatewayUrl("localhost", 5198)).toBe("http://localhost:5198");
    });

    it("piSpawnEnv marks Pi headless, overriding whatever the gateway had", () => {
      expect(piSpawnEnv({ PATH: "/usr/bin" }).AVG_HEADLESS).toBe("1");
      expect(piSpawnEnv({ AVG_HEADLESS: "0" }).AVG_HEADLESS).toBe("1");
    });

    it("connect() spawns Pi without AVG_OPERATOR_KEY_FILE, even when the gateway process has it set", async () => {
      vi.stubEnv("AVG_OPERATOR_KEY_FILE", "/Users/operator/studio-video/studio/gateway/.operator-key");
      const c = new PiRpcClient();
      await c.connect();

      const lastCall = vi.mocked(spawn).mock.calls.at(-1)!;
      const options = lastCall[2] as { env?: NodeJS.ProcessEnv };
      expect(options.env).not.toHaveProperty("AVG_OPERATOR_KEY_FILE");
    });
  });

  // Pi's RPC (docs/rpc.md of @earendil-works/pi-coding-agent): a command is
  // `{id, type, ...fields}`; its answer is `{id, type: "response", command,
  // success, data?, error?}` with `error` as text; an event is a flat object
  // with its `type`. The client spoke `{id, method, params}` and read
  // `result` and `error: {code, message}`, which Pi does not (#206).
  describe("commands and Pi's answers", () => {
    it("writes a command as Pi reads it, and resolves with the answer's data", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const promise = c.request({ type: "get_state" });
      const [written] = await commandsWritten();
      expect(written).toEqual({ id: expect.stringMatching(/^rpc-/), type: "get_state" });
      expect(written).not.toHaveProperty("method");
      expect(written).not.toHaveProperty("params");

      getStdout()?.write(JSON.stringify({ id: written!.id, type: "response", command: "get_state", success: true, data: { isStreaming: false } }) + "\n");
      expect(await promise).toEqual({ isStreaming: false });
    });

    it("writes a prompt with its words and how it is queued while a turn runs", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const promise = c.request({ type: "prompt", message: "Operator guidance", streamingBehavior: "steer" });
      const [written] = await commandsWritten();
      expect(written).toEqual({ id: expect.any(String), type: "prompt", message: "Operator guidance", streamingBehavior: "steer" });
      getStdout()?.write(JSON.stringify({ id: written!.id, type: "response", command: "prompt", success: true }) + "\n");
      expect(await promise).toBeUndefined();
    });

    it("rejects with Pi's own words when Pi refuses a command", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const promise = c.request({ type: "prompt", message: "Hello" });
      const [written] = await commandsWritten();
      getStdout()?.write(JSON.stringify({ id: written!.id, type: "response", command: "prompt", success: false, error: "No API key found for the selected model." }) + "\n");
      const error = await promise.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PiCommandError);
      expect((error as PiCommandError).message).toBe("No API key found for the selected model.");
      expect((error as PiCommandError).command).toBe("prompt");
    });

    it("says what was refused when Pi gives no reason", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const promise = c.request({ type: "abort" });
      const [written] = await commandsWritten();
      getStdout()?.write(JSON.stringify({ id: written!.id, type: "response", command: "abort", success: false }) + "\n");
      await expect(promise).rejects.toThrow(/Pi refused "abort"/);
    });

    it("takes answers in any order, by id", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const first = c.request({ type: "abort" });
      const second = c.request({ type: "get_state" });
      const [a, b] = await commandsWritten();
      getStdout()?.write(JSON.stringify({ id: b!.id, type: "response", command: "get_state", success: true, data: 2 }) + "\n");
      getStdout()?.write(JSON.stringify({ id: a!.id, type: "response", command: "abort", success: true }) + "\n");
      expect(await second).toBe(2);
      expect(await first).toBeUndefined();
    });

    it("says on stderr a refusal of a line it cannot tie to a command, and keeps going", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const lines: string[] = [];
      c.on("stderr", (l) => lines.push(l));
      getStdout()?.write(JSON.stringify({ type: "response", command: "parse", success: false, error: "Failed to parse command" }) + "\n");
      await tick();
      expect(lines).toEqual([expect.stringMatching(/Failed to parse command/)]);
      const promise = c.request({ type: "get_state" });
      const [written] = await commandsWritten();
      getStdout()?.write(JSON.stringify({ id: written!.id, type: "response", command: "get_state", success: true, data: {} }) + "\n");
      expect(await promise).toEqual({});
    });

    it("hands the answer over before any line Pi wrote after it, in the same breath", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const order: string[] = [];
      c.on("event", (e) => order.push(e.type));
      const promise = c.request({ type: "prompt", message: "Go" }, undefined, (r) => order.push(`answer:${r.success}`));
      const [written] = await commandsWritten();
      getStdout()?.write(`${JSON.stringify({ id: written!.id, type: "response", command: "prompt", success: true })}\n${JSON.stringify({ type: "agent_start" })}\n`);
      await promise;
      expect(order).toEqual(["answer:true", "agent_start"]);
    });

    it("is gone a second after Pi exits, when its output is never closed", async () => {
      const c = new PiRpcClient();
      await c.connect();
      latestMock.emit("exit", 0, null);
      expect(c.currentState).toBe("connected");
      await new Promise((r) => setTimeout(r, 1100));
      expect(c.currentState).toBe("reconnecting");
    });

    it("times out", async () => {
      const c = new PiRpcClient({ defaultTimeoutMs: 100 });
      await c.connect();
      await expect(c.request({ type: "get_state" }, 50)).rejects.toThrow(RpcTimeoutError);
    });

    it("rejects what is waiting when Pi exits, with what Pi last said on stderr", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const promise = c.request({ type: "get_state" });
      await readStdinWritten();
      getStderr()?.write("No models available.\n");
      await tick();
      latestMock.emit("exit", 1, null);
      latestMock.emit("close", 1, null);
      const error = await promise.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RpcDisconnectedError);
      expect((error as Error).message).toMatch(/exited \(code=1.*No models available\./);
    });
  });

  describe("events", () => {
    it("emits Pi's events, whose fields stand beside their type", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const events: any[] = [];
      c.on("event", (e) => events.push(e));

      getStdout()?.write(JSON.stringify({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: { command: "ls" } }) + "\n");
      await tick();
      expect(events).toEqual([{ type: "tool_execution_start", data: { toolCallId: "call_1", toolName: "bash", args: { command: "ls" } } }]);
    });
  });

  // An extension's dialog blocks Pi until it is answered (docs/rpc.md,
  // "Extension UI Protocol"); nobody is there to answer it, so it is refused.
  describe("an extension's requests to a person", () => {
    for (const method of ["select", "confirm", "input", "editor"]) {
      it(`refuses a ${method} dialog at once, by its id, and says so`, async () => {
        const c = new PiRpcClient();
        await c.connect();
        const asked: any[] = [];
        const events: any[] = [];
        c.on("ui-request", (r) => asked.push(r));
        c.on("event", (e) => events.push(e));
        getStdout()?.write(JSON.stringify({ type: "extension_ui_request", id: "ui-1", method, title: "Allow?", options: ["Yes", "No"] }) + "\n");
        expect(await commandsWritten()).toEqual([{ type: "extension_ui_response", id: "ui-1", cancelled: true }]);
        expect(asked).toEqual([{ id: "ui-1", method, title: "Allow?", dialog: true }]);
        expect(events).toEqual([]);
      });
    }

    it("answers nothing to what needs no answer (a status, a notice), and is not taken for a command's answer", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const asked: any[] = [];
      c.on("ui-request", (r) => asked.push(r));
      const promise = c.request({ type: "get_state" });
      const [written] = await commandsWritten();
      getStdout()?.write(JSON.stringify({ type: "extension_ui_request", id: written!.id, method: "notify", message: "No gateway token found", notifyType: "warning" }) + "\n");
      getStdout()?.write(JSON.stringify({ type: "extension_ui_request", id: "ui-2", method: "setStatus", statusKey: "pva", statusText: "ready" }) + "\n");
      expect(await commandsWritten()).toEqual([]);
      expect(asked.map((r) => [r.method, r.dialog])).toEqual([["notify", false], ["setStatus", false]]);
      expect(asked[0]).toMatchObject({ message: "No gateway token found", notifyType: "warning" });
      expect(c.pendingCount).toBe(1);
      getStdout()?.write(JSON.stringify({ id: written!.id, type: "response", command: "get_state", success: true, data: 1 }) + "\n");
      expect(await promise).toBe(1);
    });
  });

  describe("stderr capture", () => {
    it("captures stderr without interfering with framing", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const lines: string[] = [];
      c.on("stderr", (l) => lines.push(l));
      getStderr()?.write("warning: disk low\ninfo: retry\n");
      await new Promise((r) => setTimeout(r, 10));
      expect(lines).toContain("warning: disk low");
      expect(lines).toContain("info: retry");
      expect(c.lastStderr).toBe("info: retry");
    });

    it("recentStderr returns and clears", async () => {
      const c = new PiRpcClient();
      await c.connect();
      getStderr()?.write("line one\nline two\n");
      await new Promise((r) => setTimeout(r, 10));
      expect(c.recentStderr).toEqual(["line one", "line two"]);
      expect(c.recentStderr).toEqual([]);
    });
  });

  describe("JSONL framing", () => {
    it("handles CRLF line endings", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const promise = c.request({ type: "get_state" });
      const written = await readStdinWritten();
      const id = extractId(written);

      getStdout()?.write(JSON.stringify({ id, type: "response", command: "get_state", success: true, data: "ok" }) + "\r\n");
      expect(await promise).toBe("ok");
    });

    it("preserves U+2028/U+2029 within JSON strings", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const events: any[] = [];
      c.on("event", (e) => events.push(e));

      const text = "Line one\u2028Line two\u2029Paragraph end";
      getStdout()?.write(JSON.stringify({ type: "content", text }) + "\n");
      await new Promise((r) => setTimeout(r, 10));
      expect(events.length).toBe(1);
      expect(events[0].type).toBe("content");
      expect(events[0].data.text).toBe(text);
    });

    it("splits multiple lines in one chunk", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const events: any[] = [];
      c.on("event", (e) => events.push(e));

      getStdout()?.write('{"type":"e1","n":1}\n{"type":"e2","n":2}\n{"type":"e3","n":3}\n');
      await new Promise((r) => setTimeout(r, 10));
      expect(events.length).toBe(3);
      expect(events.map((e) => e.data.n)).toEqual([1, 2, 3]);
    });

    it("reads a line as long as a picture's result: its bound is 16 MiB", async () => {
      expect(MAX_PI_LINE_BYTES).toBe(16 * 1024 * 1024);
      const c = new PiRpcClient();
      await c.connect();
      const events: any[] = [];
      c.on("event", (e) => events.push(e));
      const data = "A".repeat(4 * 1024 * 1024);
      const line = JSON.stringify({ type: "tool_execution_end", toolCallId: "c1", result: { content: [{ type: "image", data, mimeType: "image/png" }] }, isError: false }) + "\n";
      const stdout = getStdout()!;
      for (let i = 0; i < line.length; i += 65_536) stdout.write(line.slice(i, i + 65_536));
      await new Promise((r) => setTimeout(r, 10));
      expect(events).toHaveLength(1);
      expect(events[0].data.result.content[0].data).toHaveLength(data.length);
    });

    it("says a line over its bound, by its size in bytes, and reads the next", async () => {
      const c = new PiRpcClient({ maxLineBytes: 100 });
      await c.connect();
      const events: any[] = [];
      const dropped: number[] = [];
      c.on("event", (e) => events.push(e));
      c.on("dropped", (bytes) => dropped.push(bytes));
      const long = JSON.stringify({ type: "tool_execution_end", text: "é".repeat(60) });
      getStdout()!.write(long.slice(0, 40));
      getStdout()!.write(long.slice(40) + "\n" + '{"type":"after"}\n');
      await new Promise((r) => setTimeout(r, 10));
      expect(dropped).toEqual([Buffer.byteLength(long)]);
      expect(events.map((e) => e.type)).toEqual(["after"]);
    });

    it("skips empty and whitespace-only lines", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const events: any[] = [];
      c.on("event", (e) => events.push(e));

      getStdout()?.write('\n  \n{"type":"e1"}\n\n{"type":"e2"}\n');
      await new Promise((r) => setTimeout(r, 10));
      expect(events.length).toBe(2);
    });
  });

  describe("reconnection", () => {
    it("transitions to reconnecting on process exit", async () => {
      const c = new PiRpcClient();
      await c.connect();
      const states: string[] = [];
      c.on("state", (s) => states.push(s));

      latestMock.emit("exit", 1, null);
      latestMock.emit("close", 1, null);
      await new Promise((r) => setTimeout(r, 10));
      expect(states).toContain("reconnecting");
      expect(c.currentState).toBe("reconnecting");
    });
  });

  describe("helpers", () => {
    it("uuid generates unique values", () => {
      const ids = new Set<string>();
      for (let i = 0; i < 100; i++) ids.add(uuid());
      expect(ids.size).toBe(100);
    });
  });
});
