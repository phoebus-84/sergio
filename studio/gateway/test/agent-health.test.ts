// What GET /health says of the agent the gateway runs (#308): which one it
// is, whether it can converse as far as is known without a turn, and no place
// of the machine. Real gateways over scratch libraries, with agents that are
// stand-ins: a query() of the test's for Claude, scripted-pi.mjs for Pi. No
// agent is started, no message is sent to one, and nobody's login is read.

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateGatewayInfo } from "@studio/contracts/src/gateway-info.mjs";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { withoutMachinePlaces } from "../src/health/shown.js";
import type { AgentSessionManager } from "../src/rpc/agent-sessions.js";
import { ClaudeSessionManager, claudeCodeHere, resolveRepoRoot, type QueryFn } from "../src/rpc/claude-manager.js";
import { CodexSessionManager } from "../src/rpc/codex-manager.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import type { EventBus } from "../src/events/bus.js";

const UNIT = "kitchen/basics/ep-one";
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

const opened: { gateway: GatewayInstance; dir: string }[] = [];
afterEach(async () => {
  for (const { gateway, dir } of opened.splice(0)) {
    await gateway.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function gatewayWith(make: (libraryRoot: string, bus: EventBus, dir: string) => AgentSessionManager) {
  const dir = mkdtempSync(join(tmpdir(), "agent-health-"));
  const library = join(dir, "library");
  mkdirSync(join(library, "kitchen", "series", "basics", "episodes", "ep-one"), { recursive: true });
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "token");
  config.operatorKey.file = join(dir, "operator-key");
  config.libraryRoots = [library];
  config.logging.level = "error";
  const token = resolveToken(config.token);
  let manager!: AgentSessionManager;
  const gateway = await createGateway(config, token, undefined, { agent: ({ libraryRoot, bus }) => (manager = make(libraryRoot, bus, dir)) });
  opened.push({ gateway, dir });
  const base = await gateway.start();
  /** The report, held to its schema and to what it may never say. */
  const health = async () => {
    const report = await (await fetch(`${base}/health`)).json() as any;
    expect(validateGatewayInfo("HealthReport", report)).toEqual([]);
    for (const place of [dir, homedir(), resolveRepoRoot()]) expect(JSON.stringify(report)).not.toContain(place);
    expect(report.pi.detail).not.toMatch(/(^|[\s(])\/(?!api\/)\w+\//);
    return report;
  };
  const known = async () => {
    for (let i = 0; i < 1000; i++) {
      const report = await health();
      if (report.pi.status !== "unknown") return report;
      await tick();
    }
    throw new Error("the agent's part stayed unknown");
  };
  const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = (path: string) => fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
  return { health, known, post, get, manager, dir };
}

describe("the agent's part of /health, under Claude", () => {
  /** A query() that says `replies`, one for each message, and never a real Claude Code. */
  const claude = (env: NodeJS.ProcessEnv, replies: { error?: string }[] = []): { fn: QueryFn; env: NodeJS.ProcessEnv } => ({
    env: { PATH: "/usr/bin", ...env },
    fn: ({ prompt }) => Object.assign((async function* () {
      for await (const _ of prompt as AsyncIterable<unknown>) {
        yield { type: "assistant", parent_tool_use_id: null, ...replies.shift(), message: { content: [{ type: "text", text: "Said." }] } } as unknown as SDKMessage;
        yield { type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, num_turns: 1 } as unknown as SDKMessage;
      }
    })(), { interrupt: async () => undefined }),
  });
  const over = ({ fn, env }: ReturnType<typeof claude>) => gatewayWith((libraryRoot, bus) => new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", queryFn: fn, env }));

  it("names Claude, and never speaks of Pi or of starting the gateway with Claude", async () => {
    const report = await (await over(claude({}))).health();
    expect(report.agent).toEqual({ backend: "claude", label: "Claude" });
    expect(report.pi).toMatchObject({ status: "unknown", detail: expect.stringMatching(/^Claude Code: 0 live sessions\. Whether it is logged in is known at its first turn\./) });
    expect(report.pi.detail).not.toMatch(/\bPi\b|AVG_AGENT_BACKEND/);
  });

  it("is ready when the environment holds what logs it in, naming the variable and never its value", async () => {
    const { pi } = await (await over(claude({ ANTHROPIC_API_KEY: "sk-made-up" }))).health();
    expect(pi).toMatchObject({ status: "ready", detail: "Claude Code: 0 live sessions; ANTHROPIC_API_KEY is set (not checked here)" });
  });

  it("says a login the last turn was refused for, with what to do, until a turn is taken", async () => {
    const running = await over(claude({ ANTHROPIC_API_KEY: "sk-made-up" }, [{ error: "authentication_failed" }, { error: "overloaded" }, {}]));
    const session = await running.manager.session(UNIT);
    const turn = async () => {
      await session.request("pva_steer", { guidance: "Hello." });
      while (running.manager.peek(UNIT)?.working) await tick();
      return (await running.health()).pi;
    };
    const refused = { status: "degraded", detail: expect.stringMatching(/refused for the account \(authentication_failed\): run `claude`.*\/login/) };
    expect(await turn()).toMatchObject(refused);
    // A provider that is busy says nothing of the login.
    expect(await turn()).toMatchObject(refused);
    expect(await turn()).toMatchObject({ status: "ready", detail: "Claude Code: 1 live session" });
  });

  it("says why the last session did not start, naming no place, until one does; and a stop names the agent stopped", async () => {
    let broken = true;
    const { fn, env } = claude({});
    const running = await gatewayWith((libraryRoot, bus, dir) => new ClaudeSessionManager({
      libraryRoot, bus, repoRoot: "/repo", env,
      queryFn: (params) => { if (broken) throw new Error(`cannot run ${dir}/bin/claude`); return fn(params); },
    }));
    expect((await running.post("/api/pi/start", { episode: UNIT })).status).toBe(500);
    expect((await running.health()).pi).toMatchObject({ status: "down", detail: "Claude did not start when it was asked to: the gateway's log says why." });
    broken = false;
    // A message starts a session too: the failed start is not said for ever.
    await running.manager.session(UNIT);
    expect((await running.health()).pi).toMatchObject({ status: "unknown", detail: expect.stringMatching(/^Claude Code: 1 live session\./) });
    expect((await running.post("/api/pi/stop", {})).status).toBe(200);
    expect((await running.health()).pi).toMatchObject({ status: "down", detail: expect.stringMatching(/^Claude was stopped by the operator/) });
  });

  it("finds the Claude Code the Agent SDK brings, and says none where there is no SDK", () => {
    const dir = mkdtempSync(join(tmpdir(), "no-sdk-"));
    expect(claudeCodeHere(join(dir, "gateway.mjs"))).toBe(false);
    const sdk = join(dir, "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(sdk, { recursive: true });
    writeFileSync(join(sdk, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", main: "sdk.js" }));
    writeFileSync(join(sdk, "sdk.js"), "");
    expect(claudeCodeHere(join(dir, "gateway.mjs"))).toBe(false);
    const system = `${sdk}-${process.platform}-${process.arch}`;
    mkdirSync(system);
    writeFileSync(join(system, "package.json"), JSON.stringify({ name: "system" }));
    writeFileSync(join(system, process.platform === "win32" ? "claude.exe" : "claude"), "");
    expect(claudeCodeHere(join(dir, "gateway.mjs"))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("the agent's part of /health, under Pi", () => {
  const SCRIPTED_PI = join(dirname(fileURLToPath(import.meta.url)), "support", "scripted-pi.mjs");
  const pi = (files: Record<string, string>) => gatewayWith((libraryRoot, bus, dir) => {
    const command = join(dir, "pi");
    writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${SCRIPTED_PI}" "${dir}" "$@"\n`, { mode: 0o755 });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return new PiProcessManager({ libraryRoot, bus, piCommand: command, agentExtension: "" });
  });

  it("is not ready when the Pi found has no model to converse with, and says what to do", async () => {
    const running = await pi({ models: "[]" });
    const report = await running.known();
    expect(report.agent).toEqual({ backend: "pi", label: "Pi" });
    expect(report.pi).toMatchObject({ status: "degraded", detail: expect.stringMatching(/^Pi 0\.84\.2 \(pi\) was found, but it had no model to converse with when asked at 20.*\/login/) });
    // Asked of a Pi started only for the question: no session, no prompt.
    const commands = readFileSync(join(running.dir, "commands.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line).type);
    expect(new Set(commands)).toEqual(new Set(["get_state", "get_available_models"]));
  });

  it("is ready when it has one, naming the Pi without its place", async () => {
    expect((await (await pi({})).known()).pi).toMatchObject({ status: "ready", detail: expect.stringMatching(/^Pi 0\.84\.2 \(pi\): 0 live sessions; 3 models it can run, asked at 20\S+Z$/) });
  });

  it("starts nothing when it is read, however old what is known is: a request with the token asks again", async () => {
    const running = await pi({ models: "[]" });
    await running.known();
    const starts = () => readFileSync(join(running.dir, "argv.jsonl"), "utf-8").trim().split("\n").length;
    expect(starts()).toBe(1);
    // The person logged in. An empty list is old after ten seconds, not after the ten minutes of one with models.
    rmSync(join(running.dir, "models"));
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
    try {
      for (let i = 0; i < 5; i++) expect((await running.health()).pi.status).toBe("degraded");
      expect(starts()).toBe(1);
      expect((await running.get("/api/agent/models")).status).toBe(200);
      expect(starts()).toBe(2);
      expect((await running.health()).pi.status).toBe("ready");
    } finally {
      later.mockRestore();
    }
  });

  it("says that its models could not be asked, never that it is ready", async () => {
    const running = await pi({ "fail-start": "no settings in /srv/somebody/pi/settings.json" });
    let { pi: part } = await running.health();
    while (!part.detail.includes("did not say")) { await tick(); part = (await running.health()).pi; }
    expect(part.status).toBe("unknown");
    expect(part.detail).toMatch(/which models it can run is not known yet: Pi was asked and did not say\. GET \/api\/agent\/models says why/);
    expect(part.detail).not.toContain("somebody");
  });
});

// An agent in the home folder and one in Sergio's own, each with something to say of where it is.
describe.each([["the home folder", () => join(homedir(), ".bun", "bin"), "~/.bun/bin/"], ["Sergio's folder", () => join(resolveRepoRoot(), "bin"), "Sergio's folder/bin/"]] as const)("an agent in %s", (_where, place, said) => {
  // Too old to be used, so none is started: the version is the test's own word.
  const old = { versionOf: () => "0.1.0" };
  it.each([
    ["Pi", (libraryRoot: string, bus: EventBus) => new PiProcessManager({ libraryRoot, bus, piCommand: `${place()}/agent`, ...old })],
    ["Codex", (libraryRoot: string, bus: EventBus) => new CodexSessionManager({ libraryRoot, bus, codexCommand: `${place()}/agent`, repoRoot: "/repo", env: {}, ...old })],
  ] as const)("%s is said without the machine's path, in the whole answer", async (label, make) => {
    const running = await gatewayWith(make);
    const report = await running.known();
    expect(report.agent.label).toBe(label);
    expect(report.pi).toMatchObject({ status: "down", detail: expect.stringContaining(`${said}agent`) });
  });
});

describe("under Codex and Claude, as under Pi, reading /health starts nothing", () => {
  const later = () => vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);

  it("Codex: a login made since is told once the models route is asked, and the time says which answer is the newer", async () => {
    const running = await gatewayWith((libraryRoot, bus, dir) => {
      const command = join(dir, "codex");
      writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${join(dirname(fileURLToPath(import.meta.url)), "support", "scripted-codex.mjs")}" "${dir}" "$@"\n`, { mode: 0o755 });
      writeFileSync(join(dir, "logged-out"), "");
      return new CodexSessionManager({ libraryRoot, bus, codexCommand: command, repoRoot: "/repo", env: { PATH: process.env.PATH ?? "", HOME: dir } });
    });
    const starts = () => readFileSync(join(running.dir, "starts.jsonl"), "utf-8").trim().split("\n").length;
    const before = await running.known();
    expect(before.pi).toMatchObject({ status: "down", detail: expect.stringMatching(/^Codex is not logged in/) });
    const asked = starts();
    rmSync(join(running.dir, "logged-out"));
    const clock = later();
    try {
      for (let i = 0; i < 5; i++) expect(await running.health()).toMatchObject({ pi: { status: "down", askedAt: before.pi.askedAt } });
      expect(starts()).toBe(asked);
      expect((await running.get("/api/agent/models")).status).toBe(200);
      const after = await running.health();
      expect(after.pi.status).toBe("ready");
      expect(Date.parse(after.pi.askedAt)).toBeGreaterThan(Date.parse(before.pi.askedAt));
    } finally {
      clock.mockRestore();
    }
  });

  it.each(["Pi", "Codex"])("%s: one that was not found is not looked for", async (label) => {
    let looked = 0;
    const found = { versionOf: () => { looked += 1; return "0.1.0"; } };
    const running = await gatewayWith((libraryRoot, bus) => label === "Pi"
      ? new PiProcessManager({ libraryRoot, bus, piCommand: "/opt/agent", ...found })
      : new CodexSessionManager({ libraryRoot, bus, codexCommand: "/opt/agent", repoRoot: "/repo", env: {}, ...found }));
    await running.known();
    const clock = later();
    try {
      for (let i = 0; i < 5; i++) expect((await running.health()).pi.status).toBe("down");
      expect(looked).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("Claude: no query is started", async () => {
    let started = 0;
    const running = await gatewayWith((libraryRoot, bus) => new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", env: {}, queryFn: () => { started += 1; throw new Error("started"); } }));
    for (let i = 0; i < 5; i++) await running.health();
    expect(started).toBe(0);
  });
});

describe("what an agent printed", () => {
  const PRINTED = "error for ana@example.com (account acct_0123456789): key sk-made-up-0123456789 refused";
  const nothingOf = (report: unknown) => { for (const word of ["ana@", "acct_", "sk-made", "refused"]) expect(JSON.stringify(report)).not.toContain(word); };

  it("Pi: is not in /health when a session did not start, nor when its models could not be asked; the message's answer has it", async () => {
    const running = await gatewayWith((libraryRoot, bus, dir) => {
      const command = join(dir, "pi");
      writeFileSync(command, `#!/bin/sh\ncase "$*" in *--version*) echo 0.84.2;; *) echo "${PRINTED}" >&2; exit 1;; esac\n`, { mode: 0o755 });
      return new PiProcessManager({ libraryRoot, bus, piCommand: command, agentExtension: "" });
    });
    let report = await running.health();
    while (!report.pi.detail.includes("did not say")) { await tick(); report = await running.health(); }
    nothingOf(report);
    const sent = await running.post("/api/channels/kitchen/series/basics/episodes/ep-one/agent/messages", { text: "Hello." });
    expect(sent.status).toBe(502);
    expect(await sent.text()).toContain("ana@example.com");
    report = await running.health();
    expect(report.pi).toMatchObject({ status: "down", detail: "The last Pi session did not start: the unit's session says why." });
    nothingOf(report);
  });

  it("Codex: is not in /health when it did not say whether it is logged in; the unit's page has it", async () => {
    const running = await gatewayWith((libraryRoot, bus, dir) => {
      const command = join(dir, "codex");
      writeFileSync(command, `#!/bin/sh\ncase "$*" in *--version*) echo codex-cli 0.179.0;; *) echo "${PRINTED}" >&2; exit 1;; esac\n`, { mode: 0o755 });
      return new CodexSessionManager({ libraryRoot, bus, codexCommand: command, repoRoot: "/repo", env: { PATH: process.env.PATH ?? "", HOME: dir } });
    });
    const report = await running.known();
    expect(report.pi).toMatchObject({ status: "down", detail: expect.stringMatching(/did not say whether it is logged in/) });
    nothingOf(report);
    expect(await (await running.get("/api/channels/kitchen/series/basics/episodes/ep-one/agent/session")).text()).toContain("ana@example.com");
  });
});

describe("a Claude Code that cannot run", () => {
  // As the SDK says it: query() returns, and its messages and its first answer fail.
  const cannot = (withAnswer: boolean): QueryFn => () => {
    const why = new Error("spawn claude EACCES");
    return Object.assign((async function* (): AsyncGenerator<SDKMessage> { throw why; })(), {
      interrupt: async () => undefined,
      ...(withAnswer ? { initializationResult: () => Promise.reject(why) } : {}),
    });
  };
  it.each([["whose first answer fails", true], ["whose messages fail", false]] as const)("%s: is down, starts nothing and takes no message, until one starts", async (_what, withAnswer) => {
    let broken = true;
    const works: QueryFn = ({ prompt }) => Object.assign((async function* (): AsyncGenerator<SDKMessage> { for await (const _ of prompt) { /* said nothing */ } })(), { interrupt: async () => undefined, initializationResult: async () => ({}) });
    const running = await gatewayWith((libraryRoot, bus) => new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", env: {}, queryFn: (params) => (broken ? cannot(withAnswer) : works)(params) }));
    expect((await running.post("/api/pi/start", { episode: UNIT })).status).toBe(500);
    expect((await running.health()).pi.status).toBe("down");
    const sent = await running.post("/api/channels/kitchen/series/basics/episodes/ep-one/agent/messages", { text: "Hello." });
    expect(sent.status).toBe(502);
    expect(await sent.text()).toContain("Claude Code did not start: spawn claude EACCES");
    expect(running.manager.activeSessions).toBe(0);
    expect((await running.health()).pi).toMatchObject({ status: "down", detail: expect.not.stringContaining("EACCES") });
    broken = false;
    await running.manager.session(UNIT);
    expect((await running.health()).pi.status).toBe("unknown");
  });

  it("is not handed out while it is being started", async () => {
    let fail!: (error: Error) => void;
    const running = await gatewayWith((libraryRoot, bus) => new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", env: {}, queryFn: () => Object.assign((async function* (): AsyncGenerator<SDKMessage> { await new Promise(() => {}); })(), { interrupt: async () => undefined, initializationResult: () => new Promise((_, reject) => { fail = reject; }) }) }));
    const both = [running.manager.session(UNIT), running.manager.session(UNIT)].map((one) => one.then(() => "handed", (error: Error) => error.message));
    while (!fail) await tick();
    fail(new Error("no"));
    expect(await Promise.all(both)).toEqual(["Claude Code did not start: no", "Claude Code did not start: no"]);
  });
});

it("a cloud switch that is off does not say that Claude is logged in", async () => {
  for (const [value, status] of [["0", "unknown"], ["false", "unknown"], ["", "unknown"], ["1", "ready"]] as const) {
    const running = await gatewayWith((libraryRoot, bus) => new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", env: { CLAUDE_CODE_USE_BEDROCK: value }, queryFn: () => { throw new Error("started"); } }));
    expect((await running.health()).pi.status, value).toBe(status);
  }
});

it("one unit's session stopped is not the agent stopped", async () => {
  const running = await gatewayWith((libraryRoot, bus) => new PiProcessManager({ libraryRoot, bus, piCommand: "/opt/pi", versionOf: () => "0.84.2", askModels: async () => ({ models: [{ id: "a/b", label: "B", isDefault: true, takesEffort: false, efforts: [] }] }) }));
  await running.known();
  expect((await running.post("/api/pi/stop", { episode: UNIT })).status).toBe(200);
  expect((await running.health()).pi.status).toBe("ready");
  expect((await running.post("/api/pi/stop", {})).status).toBe(200);
  expect((await running.health()).pi.status).toBe("down");
});

it("a Pi that is named and is not there is down", async () => {
  const running = await gatewayWith((libraryRoot, bus, dir) => new PiProcessManager({ libraryRoot, bus, piCommand: join(dir, "nothing"), agentExtension: "" }));
  expect((await running.known()).pi).toMatchObject({ status: "down", detail: expect.stringMatching(/^The Pi found is nothing \(not there, or not to be run\)/) });
});

describe("withoutMachinePlaces", () => {
  const places = { libraryRoot: "/home/ana/My films/library", engineRoot: "/home/ana/sergio", home: "/home/ana", env: { AVG_PI_COMMAND: "/mnt/big disk/pi", AVG_CODEX_COMMAND: "codex" } };
  it.each([
    ["Pi 1.0.0 (/home/ana/.bun/bin/pi): 0 live sessions", "Pi 1.0.0 (~/.bun/bin/pi): 0 live sessions"],
    ["Pi 1.0.0 (/mnt/big disk/pi)", "Pi 1.0.0 (the one AVG_PI_COMMAND names)"],
    ["/home/ana/My films/library/tide/.env names it", "tide/.env names it"],
    ["not in /home/ana/My films/library", "not in the library"],
    ["see /home/ana/sergio/studio/x.mjs", "see Sergio's folder/studio/x.mjs"],
    ["exec '/opt/homebrew/bin/codex' failed; C:\\Users\\ana\\pi.exe too", "exec 'codex' failed; pi.exe too"],
  ])("%s", (text, said) => {
    expect(withoutMachinePlaces(text, places)).toBe(said);
  });
  it.each([
    ["PATH=/home/ana/bin:/usr/local/secret/bin:/opt/x/y", "PATH=~/bin:bin:y"],
    ["at file:///home/ana/x.mjs:3 and file:///srv/secret/y.mjs", "at ~/x.mjs:3 and y.mjs"],
    ["@/srv/secret/args.txt and -I/srv/secret/include, -L/home/ana/lib", "@args.txt and -Iinclude, -L~/lib"],
    ["cannot run /Volumes/My Disk/Secret Things/pi: gone", "cannot run pi: gone"],
    ["open '/Volumes/My Disk/the pi' failed", "open 'the pi' failed"],
    ["\\\\server\\share\\ana\\pi.exe and D:\\pi.exe", "pi.exe and pi.exe"],
    ["/home/analgisa/secret/x and /mnt/home/ana/secret/y", "x and y"],
    ["in /home/ana.", "in ~."],
    ["the pair /srv/a/b and see c/d", "the pair d"],
  ])("%s", (text, said) => {
    expect(withoutMachinePlaces(text, places)).toBe(said);
    expect(withoutMachinePlaces(said, places)).toBe(said);
  });
  it.each(["fal: unknown (not checked here: POST /api/keys/fal/check)", "tts at http://127.0.0.1:5197/v1/health", "the image/video keys, 1/2 done", "log in with /login"])("leaves alone: %s", (text) => {
    expect(withoutMachinePlaces(text, places)).toBe(text);
  });
});
