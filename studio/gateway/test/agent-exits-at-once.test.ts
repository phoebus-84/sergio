// An agent that ends as soon as it is started: the gateway goes on, and what
// is said is what the agent said last, not that a pipe was closed. The agents
// are scripts of this test's; an error nobody hears fails the run by itself.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";
import { EventBus } from "../src/events/bus.js";
import { AgentChooser } from "../src/rpc/agent-choice.js";
import { ClaudeSessionManager } from "../src/rpc/claude-manager.js";
import { CodexSessionManager } from "../src/rpc/codex-manager.js";
import { eachLine, hearPipes } from "../src/lib/pipes.js";
import { PiRpcClient } from "../src/rpc/client.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";

const TIMES = 20;
const SAID = "no licence for this machine";
const unheard: unknown[] = [];
const hear = (error: unknown) => { unheard.push(error); };
let dir: string;
let library: string;
beforeAll(() => {
  process.on("uncaughtException", hear);
  process.on("unhandledRejection", hear);
  dir = mkdtempSync(join(tmpdir(), "exits-at-once-"));
  library = join(dir, "library");
  mkdirSync(join(library, "kitchen", "series", "basics", "episodes", "ep-one"), { recursive: true });
  for (const [name, version] of [["pi", "0.84.2"], ["codex", "codex-cli 0.179.0"]] as const) {
    writeFileSync(join(dir, name), `#!/bin/sh\ncase "$*" in *--version*) echo ${version};; *) echo "${SAID}" >&2; exit 1;; esac\n`, { mode: 0o755 });
  }
  // One that closes what it reads from, and is gone a little later.
  writeFileSync(join(dir, "deaf-pi"), `#!/bin/sh\nexec 0<&-\necho "${SAID}" >&2\nsleep 0.05\nexit 1\n`, { mode: 0o755 });
});
afterAll(() => {
  process.off("uncaughtException", hear);
  process.off("unhandledRejection", hear);
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => { unheard.length = 0; });

const agents = {
  Pi: (libraryRoot: string, bus: EventBus) => new PiProcessManager({ libraryRoot, bus, piCommand: join(dir, "pi"), agentExtension: "" }),
  Codex: (libraryRoot: string, bus: EventBus) => new CodexSessionManager({ libraryRoot, bus, codexCommand: join(dir, "codex"), repoRoot: "/repo", env: { PATH: process.env.PATH ?? "", HOME: dir } }),
};

describe.each(["Pi", "Codex"] as const)("%s", (agent) => {
  it(`ends nothing of the gateway's as it starts or at a message, and its last words are said, ${TIMES} times`, async () => {
    for (let i = 0; i < TIMES; i++) {
      const config = loadConfig();
      Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library] });
      config.token.file = join(dir, "token");
      config.operatorKey.file = join(dir, "operator-key");
      config.logging.level = "silent" as "error";
      const token = resolveToken(config.token);
      const gateway = await createGateway(config, token, undefined, { agent: ({ libraryRoot, bus }) => agents[agent](libraryRoot, bus) });
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const base = await gateway.start();
      try {
        const listed = await (await fetch(`${base}/api/agent/models`, { headers })).json() as { known: boolean; reason: string };
        expect(listed, `time ${i}`).toMatchObject({ known: false, reason: expect.stringContaining(SAID) });
        const sent = await (await fetch(`${base}/api/channels/kitchen/series/basics/episodes/ep-one/agent/messages`, { method: "POST", headers, body: JSON.stringify({ text: "Hello." }) })).text();
        expect(sent, `time ${i}`).toContain(SAID);
        expect(listed.reason + sent, `time ${i}`).not.toMatch(/EPIPE|not writable|Failed to write/);
        expect((await fetch(`${base}/health`)).status).toBe(200);
      } finally {
        await gateway.stop();
      }
    }
    expect(unheard).toEqual([]);
  }, 60_000);
});

it.each(["pi", "deaf-pi"])("the client says %s's last words whenever it is asked: at once, a little later, and once it is gone", async (command) => {
  for (let i = 0; i < TIMES; i++) {
    const client = new PiRpcClient({ piCommand: join(dir, command), cwd: library });
    await client.connect();
    const gone = new Promise((resolve) => client.on("exit", resolve));
    const asks = [client.request({ type: "get_state" })];
    asks.push(new Promise((resolve) => { setImmediate(resolve); }).then(() => client.request({ type: "get_state" })));
    asks.push(gone.then(() => client.request({ type: "get_state" })));
    for (const said of await Promise.allSettled(asks)) expect(said, `time ${i}`).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining(SAID) }) });
    await client.shutdown();
  }
  expect(unheard).toEqual([]);
});

it("a Claude Code that does not answer is given up after a minute, not before", async () => {
  vi.useFakeTimers();
  try {
    const manager = new ClaudeSessionManager({ libraryRoot: library, bus: new EventBus(), repoRoot: "/repo", env: {}, queryFn: () => Object.assign((async function* () { await new Promise(() => {}); })() as never, { interrupt: async () => undefined, initializationResult: () => new Promise(() => {}) }) });
    let said: string | null = null;
    const asked = manager.session("kitchen/basics/ep-one").then(() => { said = "started"; }, (error: Error) => { said = error.message; });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(said).toBeNull();
    await vi.advanceTimersByTimeAsync(1_001);
    await asked;
    expect(said).toMatch(/^Claude Code did not start: it did not answer in time/);
    expect(manager.health().status).toBe("down");
    expect(manager.activeSessions).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

describe("a session whose own temporary folder cannot be removed", () => {
  let box: string;
  const closed = (bus: EventBus): { closed: number; said: string[] } => {
    const seen = { closed: 0, said: [] as string[] };
    bus.subscribe({ isAlive: () => true, close: () => {}, send: (event) => {
      if (event.type === "session-closed") seen.closed += 1;
      if (event.type === "pi-stderr") seen.said.push(String((event.data as { line?: unknown }).line));
    } });
    return seen;
  };
  /** A file where the folder is: nothing in it can be removed. */
  const spoil = (): void => {
    rmSync(box, { recursive: true, force: true });
    writeFileSync(box, "");
  };
  beforeEach(() => {
    box = mkdtempSync(join(dir, "box-"));
    vi.stubEnv("TMPDIR", box);
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(["by itself", "asked to"])("Claude Code's ends all the same, %s, and it is said", async (how) => {
    const bus = new EventBus();
    const seen = closed(bus);
    let end!: () => void;
    const over = new Promise<void>((resolve) => { end = resolve; });
    const manager = new ClaudeSessionManager({ libraryRoot: library, bus, repoRoot: "/repo", env: {}, queryFn: () => Object.assign((async function* () { await over; })() as never, { interrupt: async () => undefined, initializationResult: async () => ({}) }) });
    await manager.session("kitchen/basics/ep-one");
    spoil();
    if (how === "asked to") await manager.shutdownSession("kitchen/basics/ep-one");
    end();
    await vi.waitFor(() => expect(seen.closed).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([seen.said, manager.activeSessions, unheard]).toEqual([[expect.stringMatching(/could not be removed, and stays: ENOTDIR/)], 0, []]);
  });

  it("Codex's ends all the same, and it is said", async () => {
    const bus = new EventBus();
    const seen = closed(bus);
    // Of a session's alone: one is started before it to be asked whether it is logged in, and has no folder.
    writeFileSync(join(dir, "spoiling-codex"), `#!/bin/sh\ncase "$*" in *--version*) echo codex-cli 0.179.0;; *) if [ -n "$AVG_CLAUDE_STATE_DIR" ]; then rm -rf "${box}"; : > "${box}"; fi; echo "${SAID}" >&2; exit 1;; esac\n`, { mode: 0o755 });
    const manager = new CodexSessionManager({ libraryRoot: library, bus, codexCommand: join(dir, "spoiling-codex"), repoRoot: "/repo", env: { PATH: process.env.PATH ?? "", HOME: dir } });
    await expect(manager.session("kitchen/basics/ep-one")).rejects.toThrow(SAID);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.said.filter((line) => line.includes("could not be removed"))).toEqual([expect.stringMatching(/, and stays: ENOTDIR/)]);
    expect([manager.activeSessions, unheard]).toEqual([0, []]);
  });
});

it("what reads the lines of a child's pipe hears that it broke", async () => {
  const pipe = new PassThrough();
  const lines: string[] = [];
  hearPipes({ stdin: null, stdout: pipe, stderr: null });
  eachLine(pipe, (line) => { lines.push(line); });
  pipe.write("one\n");
  await new Promise((resolve) => setTimeout(resolve, 5));
  pipe.destroy(new Error("broken"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect([lines, unheard]).toEqual([["one"], []]);
});

it("a choice of binary that fails is told to whoever waits for it, and read by who does not as none", async () => {
  const chooser = new AgentChooser(async () => { throw new Error("no memory"); });
  expect(chooser.last).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(unheard).toEqual([]);
  await expect(chooser.choose()).rejects.toThrow("no memory");
});
