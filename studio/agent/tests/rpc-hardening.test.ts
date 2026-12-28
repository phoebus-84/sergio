import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { DEFAULT_GATEWAY_URL } from "../src/config.js";
import { eventsAddress, processGatewayEvent, registerRpcHardening, reviewWords } from "../src/rpc-hardening.js";

interface Update {
  type: string;
  message: string;
  author?: string;
}

function run(event: {
  channel: string;
  type: string;
  data: Record<string, unknown>;
}): Update[] {
  const updates: Update[] = [];
  processGatewayEvent(event, (update) => updates.push(update));
  return updates;
}

describe("the words a review is told to the agent with", () => {
  it("a thread, whose opener the event does not say, is not called the operator's; an answer of theirs is", () => {
    const opened = reviewWords({ type: "review-new", message: "New review thread on \"scene-2\"" });
    expect(opened).toContain("scene-2");
    expect(opened).toMatch(/if you opened it yourself, there is nothing to answer/);
    expect(opened).not.toMatch(/operator's feedback/);
    expect(reviewWords({ type: "review-reply", message: "New operator comment in review thread", author: "operator" })).toMatch(/respond to the operator's feedback/);
    expect(reviewWords({ type: "review-reply", message: "New pi comment in review thread", author: "pi" })).toBeNull();
    expect(reviewWords({ type: "file-change", message: "x" })).toBeNull();
  });
});

describe("review event notification gating", () => {
  it("notifies on thread creation", () => {
    const updates = run({
      channel: "review",
      type: "thread-created",
      data: { anchor: "render/render-002.mp4" },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.type).toBe("review-new");
  });

  it("notifies on operator comments", () => {
    const updates = run({
      channel: "review",
      type: "message-added",
      data: { threadId: "t1", messageId: "m1", author: "operator" },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.type).toBe("review-reply");
    expect(updates[0]!.author).toBe("operator");
  });

  it("emits but flags non-operator (pi) comments so the notify layer can suppress the turn", () => {
    const updates = run({
      channel: "review",
      type: "message-added",
      data: { threadId: "t1", messageId: "m1", author: "pi" },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.type).toBe("review-reply");
    expect(updates[0]!.author).toBe("pi");
  });

  it("tolerates a missing author", () => {
    const updates = run({
      channel: "review",
      type: "message-added",
      data: { threadId: "t1", messageId: "m1" },
    });
    expect(updates[0]!.author).toBe("unknown");
  });
});

describe("the address of the gateway's events", () => {
  // The default's port, from the one place that says it: no test file writes it (own-services.test.ts).
  const PORT = new URL(DEFAULT_GATEWAY_URL).port;
  it.each([
    [`http://127.0.0.1:${PORT}`, `ws://127.0.0.1:${PORT}/ws`],
    [`http://127.0.0.1:${PORT}/`, `ws://127.0.0.1:${PORT}/ws`],
    [`http://127.0.0.1:${PORT}/ws`, `ws://127.0.0.1:${PORT}/ws`],
    [`ws://127.0.0.1:${PORT}/ws`, `ws://127.0.0.1:${PORT}/ws`],
    [`ws://127.0.0.1:${PORT}/ws/`, `ws://127.0.0.1:${PORT}/ws`],
    ["wss://studio.example/ws", "wss://studio.example/ws"],
    ["https://studio.example", "wss://studio.example/ws"],
    ["http://studio.example/behind/a-proxy/", "ws://studio.example/behind/a-proxy/ws"],
    ["http://studio.example/news", "ws://studio.example/news/ws"],
    [`http://127.0.0.1:${PORT}?a=1`, `ws://127.0.0.1:${PORT}/ws?a=1`],
    [`http://127.0.0.1:${PORT}/ws?a=1#part`, `ws://127.0.0.1:${PORT}/ws?a=1`],
    [`http://[::1]:${PORT}`, `ws://[::1]:${PORT}/ws`],
    [`http://localhost:${PORT}`, `ws://localhost:${PORT}/ws`],
  ])("%s is heard at %s", (gateway, events) => {
    expect(eventsAddress(gateway).href).toBe(events);
  });

  it.each([`127.0.0.1:${PORT}`, `localhost:${PORT}`, "ftp://127.0.0.1/ws", "file:///ws", "//user:made-up-password@", ""])("%j is refused, and not repeated", (gateway) => {
    let said = "";
    try { eventsAddress(gateway); } catch (error) { said = (error as Error).message; }
    expect(said).toBe(`AVG_GATEWAY_URL is not the address of a gateway, such as ${DEFAULT_GATEWAY_URL}`);
  });
});

describe("the link to the gateway", () => {
  const TOKEN = "made-up/token+of=this&test";
  /** What the process keeps of its start folder: set here as a folder's files would have. */
  const start = (globalThis as unknown as Record<symbol, { foreign: { name: string; file: string } | null }>)[Symbol.for("@av/start-environment")]!;
  let server: Server;
  let sockets: WebSocketServer;
  let port: number;
  /** What was asked of the server, in order. */
  let asked: string[];
  /** What is answered to a connection anywhere but `/ws`. */
  let refusal: string;
  /** Everything a person could read, each with where. */
  let shown: string[];
  let stop: () => void;
  /** What the extension did: each turn it asked for, and each thing it told the agent. */
  let acted: string[];
  let onActed: (what: string) => void;

  beforeEach(async () => {
    asked = [];
    shown = [];
    acted = [];
    onActed = () => undefined;
    refusal = "401 Unauthorized";
    stop = () => undefined;
    server = createServer();
    sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
      asked.push(request.url!);
      if (new URL(request.url!, "http://x").pathname === "/ws") sockets.handleUpgrade(request, socket, head, () => undefined);
      else socket.end(`HTTP/1.1 ${refusal}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
    vi.stubEnv("AVG_GATEWAY_TOKEN", TOKEN);
    for (const how of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, how).mockImplementation((...said) => void shown.push(`console: ${said.join(" ")}`));
    for (const out of [process.stdout, process.stderr]) vi.spyOn(out, "write").mockImplementation((said) => (shown.push(`output: ${String(said)}`), true));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    stop();
    start.foreign = null;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    for (const client of sockets.clients) client.terminate();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  /** Starts a session with this address, and gives the first state of the link after "connecting". */
  async function link(address: string): Promise<string> {
    vi.stubEnv("AVG_GATEWAY_URL", address);
    const on = new Map<string, (event: unknown, context: unknown) => unknown>();
    const act = (what: string) => { acted.push(what); onActed(what); };
    registerRpcHardening({
      on: (name: string, does: (event: unknown, context: unknown) => unknown) => void on.set(name, does),
      sendUserMessage: act,
      sendMessage: ({ content }: { content: string }) => act(content),
    } as never);
    // Only the wait before another try is a timer of the extension's: counted, and never run.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    return new Promise((settled) => {
      const ui = {
        notify: (said: string) => void shown.push(`notice: ${said}`),
        setStatus: (_key: string, said: string) => {
          shown.push(`status: ${said}`);
          // what is said with it, after it, is said by then
          if (!["", "gateway: connecting"].includes(said)) setImmediate(() => settled(said));
        },
      };
      stop = () => void on.get("session_shutdown")!({}, { ui });
      void on.get("session_start")!({}, { ui });
    });
  }
  const notices = () => shown.filter((line) => line.startsWith("notice: "));

  it.each(["", "/", "/ws", "/ws/", "?a=1", "?token=another"])("opens, with the token, when the address ends in %j", async (end) => {
    expect(await link(`http://127.0.0.1:${port}${end}`)).toBe("gateway: connected");
    expect(asked).toHaveLength(1);
    const { pathname, searchParams } = new URL(asked[0]!, "http://x");
    expect(pathname).toBe("/ws");
    expect(searchParams.getAll("token")).toEqual([TOKEN]);
    expect(notices()).toEqual([]);
  });

  it.each(["401 Unauthorized", "403 Forbidden", "404 Not Found", "302 Found"])("refused with %s, says so once, and why, and does not ask again", async (answer) => {
    refusal = answer;
    expect(await link(`http://127.0.0.1:${port}/elsewhere?key=made-up-key`)).toBe("gateway: offline");
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toContain(`events cannot be heard: 127.0.0.1:${port}/elsewhere/ws refused the connection (HTTP ${answer.slice(0, 3)})`);
    expect(asked).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    const all = shown.join("\n");
    for (const secret of [TOKEN, encodeURIComponent(TOKEN), "made-up"]) expect(all).not.toContain(secret);
  });

  it("answered that the gateway is not up yet, tries again and says nothing", async () => {
    refusal = "503 Service Unavailable";
    expect(await link(`http://127.0.0.1:${port}/elsewhere`)).toBe("gateway: reconnecting");
    expect(vi.getTimerCount()).toBe(1);
    expect(notices()).toEqual([]);
  });

  describe("whose events it acts on", () => {
    const OWN = "harbour/tides/first";
    const review = (unit: string | undefined, type = "thread-created", data: object = { anchor: "a" }) => ({ channel: "review", type, data, ...(unit ? { episodeSlug: unit } : {}) });
    const stage = (unit: string | undefined, type: string) => ({ channel: "pipeline", type, data: { stageId: "s", ...(unit ? { unit } : {}) }, episodeSlug: "first" });
    /** What a connection asks to be sent: of which unit, and whether not what the agent wrote. */
    const narrowed = (address: string) => ["unit", "notByAgent"].map((name) => new URL(address, "http://x").searchParams.get(name));
    /** All that the extension acts on, of a unit or of none. */
    const all = (unit: string | undefined) => [review(unit), review(unit, "message-added", { author: "operator" }), stage(unit, "stage.completed"), stage(unit, "stage.failed")];

    /** What is done on these events, sent whatever was subscribed to: they are all read once the last, of a unit the Pi acts on, is. */
    async function doneOn(events: object[]): Promise<number> {
      acted = [];
      const read = new Promise<void>((done) => { onActed = (what) => { if (what.includes("the-last")) done(); }; });
      await link(`ws://127.0.0.1:${port}/ws`);
      const client = [...sockets.clients].at(-1);
      for (const event of [...events, { channel: "pipeline", type: "stage.completed", data: { unit: OWN, stageId: "the-last" } }]) client!.send(JSON.stringify(event));
      await read;
      return acted.length - 1;
    }

    it("a Pi the gateway started: its own unit's alone, and none that names no unit", async () => {
      vi.stubEnv("AVG_AGENT_UNIT", OWN);
      expect(await doneOn(all(OWN))).toBe(4);
      stop();
      expect(await doneOn([...all("harbour/storms/first"), ...all("Harbour/Tides/First"), ...all("first"), ...all(undefined)])).toBe(0);
      expect(asked.map(narrowed)).toEqual([[OWN, "true"], [OWN, "true"]]);
    });

    it("a Pi a person started: every unit's", async () => {
      vi.stubEnv("AVG_AGENT_UNIT", undefined);
      expect(await doneOn([...all(OWN), ...all("harbour/storms/first")])).toBe(8);
      expect(asked.map(narrowed)).toEqual([[null, null]]);
    });
  });

  it("a session that ends while the connection is being made ends quietly", async () => {
    const uncaught: unknown[] = [];
    const seen = (error: unknown) => void uncaught.push(error);
    process.on("uncaughtException", seen);
    try {
      let left!: Promise<void>;
      const reached = new Promise<void>((resolve) => {
        server.removeAllListeners("upgrade");
        server.on("upgrade", (_request, socket) => { // never answered
          left = new Promise((gone) => socket.on("close", () => gone()));
          for (const over of ["error", "end"]) socket.on(over, () => socket.destroy());
          socket.resume();
          resolve();
        });
      });
      void link(`http://127.0.0.1:${port}`);
      await reached;
      stop();
      await left;
      await new Promise((resolve) => setImmediate(resolve));
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", seen);
    }
  });

  it("asks nobody, and says nothing to a person, when the gateway wakes the agent itself", async () => {
    vi.stubEnv("AVG_GATEWAY_EVENTS", "off");
    expect(await link(`http://127.0.0.1:${port}`)).toBe("gateway: the gateway wakes this agent");
    expect(asked).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(notices()).toEqual([]);
  });

  it.each(["OFF", "0", "false", "", undefined])("listens, as a Pi or a server a person starts does, when AVG_GATEWAY_EVENTS is %j: only the exact `off` is the gateway's word", async (value) => {
    vi.stubEnv("AVG_AGENT_UNIT", undefined);
    vi.stubEnv("AVG_GATEWAY_EVENTS", value);
    expect(await link(`http://127.0.0.1:${port}`)).toBe("gateway: connected");
    expect(asked).toHaveLength(1);
  });

  it("asks nobody when the address is not the person's, or is none, and says why once", async () => {
    start.foreign = { name: "AVG_GATEWAY_URL", file: "/start/.env" };
    expect(await link(`http://127.0.0.1:${port}`)).toBe("gateway: offline");
    expect(notices()).toEqual([expect.stringContaining("The event stream is disabled: /start/.env names AVG_GATEWAY_URL")]);
    stop();
    start.foreign = null;
    shown = [];
    expect(await link(`127.0.0.1:${port}`)).toBe("gateway: offline");
    expect(notices()).toEqual([expect.stringContaining("The event stream is disabled: AVG_GATEWAY_URL is not the address of a gateway")]);
    expect(asked).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
