// ---------------------------------------------------------------------------
// What an agent writes by itself in a turn is in the history (ADR-0090)
// ---------------------------------------------------------------------------
// A real gateway on a scratch library, and each backend's agent scripted: a
// query() for Claude, a process that speaks Pi's RPC, one that speaks Codex's
// app-server. Each does the same work on the unit's files with plain file
// operations, says nothing of it, and the same is asked of the journal.

import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import { takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { EventBus } from "../src/events/bus.js";
import { PERSON_WRITES } from "../src/journal/person-writes.js";
import type { AgentSessionManager } from "../src/rpc/agent-sessions.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";
import { CodexSessionManager } from "../src/rpc/codex-manager.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import type { TurnFiles } from "../src/rpc/turn-files.js";
import { createGateway } from "../src/server.js";
import { workOn, type FileWork } from "./support/file-work.mjs";

const EPISODE = { key: "lessons/physics/tides", dir: ["lessons", "series", "physics", "episodes", "tides"] };
const FILM = { key: "tide/_/_", dir: ["tide"] };
const SHOT = { key: "tide/010-shore/020-close", dir: ["tide", "scenes", "010-shore", "shots", "020-close"] };
type Unit = typeof EPISODE;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function scratch(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `turn-files-${name}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function library(): string {
  const root = scratch("library");
  const episode = join(root, ...EPISODE.dir);
  mkdirSync(join(episode, "journal"), { recursive: true });
  writeFileSync(join(episode, JOURNAL_RELATIVE_PATH), "");
  createFilm(root, { slug: "tide", title: "Tide", logline: "The sea comes in.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "Shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "020-close", title: "Close", source: "generated" });
  return root;
}

async function waitFor(ready: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 1000; i += 1) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${what} never came`);
}

// ── The scripted agents ─────────────────────────────────────────────────────

interface Agent {
  /** What each message has the agent do to files. */
  work(operations: FileWork[]): void;
  /** Hold every turn before its end. */
  hold(on: boolean): void;
  held(): boolean;
  release(): void;
  received(): number;
  /** The agent's process dies in the turn held. */
  die(): void;
  make(libraryRoot: string, bus: EventBus, turnFiles: TurnFiles): AgentSessionManager;
}

function claude(): Agent {
  let operations: FileWork[] = [];
  let holding = false;
  let received = 0;
  let wake: ((how: "released" | "interrupted" | "died") => void) | null = null;
  const queryFn = (({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: { abortController: AbortController } }) => {
    options.abortController.signal.addEventListener("abort", () => wake?.("interrupted"));
    async function* messages(): AsyncGenerator<SDKMessage> {
      yield { type: "system", subtype: "init", session_id: "cs", model: "claude-test", tools: ["Read"], mcp_servers: [] } as unknown as SDKMessage;
      for await (const _ of prompt) {
        received += 1;
        workOn(operations);
        yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "On it." }] } } as unknown as SDKMessage;
        const how = holding ? await new Promise<"released" | "interrupted" | "died">((resolve) => { wake = resolve; }) : "released";
        wake = null;
        if (how === "died") throw new Error("Claude Code exited");
        yield (how === "interrupted"
          ? { type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"], total_cost_usd: 0, num_turns: 1 }
          : { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0, num_turns: 1 }) as unknown as SDKMessage;
      }
    }
    return Object.assign(messages(), { interrupt: async () => { wake?.("interrupted"); } });
  }) as unknown as QueryFn;
  return {
    work: (next) => { operations = next; },
    hold: (on) => { holding = on; },
    held: () => wake !== null,
    release: () => wake?.("released"),
    received: () => received,
    die: () => wake?.("died"),
    make: (libraryRoot, bus, turnFiles) => new ClaudeSessionManager({ libraryRoot, bus, turnFiles, repoRoot: "/repo", queryFn, env: { PATH: "/usr/bin" } }),
  };
}

/** An agent that is a process, steered through files in a folder. */
function scripted(name: "pi" | "codex", make: (command: string, dir: string, ...rest: Parameters<Agent["make"]>) => AgentSessionManager): Agent {
  const dir = scratch(name);
  const command = join(dir, name);
  const script = join(dirname(fileURLToPath(import.meta.url)), "support", `scripted-${name}.mjs`);
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "${dir}" "$@"\n`, { mode: 0o755 });
  const file = (what: string) => join(dir, what);
  return {
    work: (operations) => writeFileSync(file("files"), JSON.stringify(operations)),
    hold: (on) => (on ? writeFileSync(file("hold"), "") : rmSync(file("hold"), { force: true })),
    held: () => existsSync(file("holding")),
    release: () => writeFileSync(file("release"), ""),
    received: () => (existsSync(file("received.jsonl")) ? readFileSync(file("received.jsonl"), "utf-8").trim().split("\n").length : 0),
    die: () => writeFileSync(file("die"), "out of memory"),
    make: (...rest) => make(command, dir, ...rest),
  };
}
const pi = () => scripted("pi", (piCommand, _dir, libraryRoot, bus, turnFiles) => new PiProcessManager({ libraryRoot, bus, turnFiles, piCommand, agentExtension: "" }));
const codex = () => scripted("codex", (codexCommand, dir, libraryRoot, bus, turnFiles) =>
  new CodexSessionManager({ libraryRoot, bus, turnFiles, codexCommand, repoRoot: "/repo", env: { PATH: process.env.PATH ?? "", HOME: dir } }));

// ── A gateway over the library ──────────────────────────────────────────────

async function gatewayOver(root: string, agent: Agent) {
  const keys = scratch("keys");
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, token, undefined, { agent: ({ libraryRoot, bus, turnFiles }) => agent.make(libraryRoot, bus, turnFiles) });
  const base = await gateway.start();
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await gateway.stop(); } };
  cleanups.push(stop);
  const ask = async (method: string, path: string, body?: unknown, credential = operator) => {
    const response = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${credential}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const route = (unit: Unit) => {
    const [channel, series, episode] = unit.key.split("/");
    return `/api/channels/${channel}/series/${series}/episodes/${episode}`;
  };
  return {
    gateway, ask, route, stop, token,
    message: async (unit: Unit, text = "Write it.") => {
      const answer = await ask("POST", `${route(unit)}/agent/messages`, { text }, token);
      expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    },
    /** The lines of file changes in the unit's journal page, each with its undo. */
    history: async (unit: Unit) => {
      const answer = await ask("GET", `${route(unit)}/journal?limit=200`);
      expect(validateJournalAnswer("UnitJournal", answer.body)).toEqual([]);
      const { events, undo } = answer.body as { events: JournalEvent[]; undo: Array<{ method: string; path: string; body: unknown } | null> };
      return events.map((event, i) => ({ event, data: event.data as Record<string, unknown>, undo: undo[i]! })).filter(({ event }) => event.type === "file-changed");
    },
  };
}
type Running = Awaited<ReturnType<typeof gatewayOver>>;

const open = (root: string, unit: Unit): string[] => {
  const dir = join(root, ...unit.dir, ".cache", "turns");
  return existsSync(dir) ? readdirSync(dir) : [];
};
const lines = (root: string, unit: Unit) => {
  const file = join(root, ...unit.dir, JOURNAL_RELATIVE_PATH);
  return (existsSync(file) ? parseJournal(readFileSync(file, "utf-8"), { strict: true }) : []).filter(({ type }) => type === "file-changed");
};
/** Waits until the unit's turn was begun and is recorded. */
const recorded = (root: string, unit: Unit, count: number) => waitFor(() => lines(root, unit).length >= count && open(root, unit).length === 0, `${count} lines`);

for (const [label, scriptedAgent] of [["Claude", claude], ["Pi", pi], ["Codex", codex]] as const) {
  describe(`what ${label} writes by itself in a turn`, () => {
    for (const [level, unit] of [["an episode", EPISODE], ["a film", FILM], ["a shot", SHOT]] as const) {
      it(`is one step in the history of ${level}, and each file is put back as it was`, async () => {
        const root = library();
        const at = (name: string) => join(root, ...unit.dir, name);
        workOn([["write", at("script.md"), "one"], ["write", at("prompts/a.md"), "prompt"], ["write", at("draft.md"), "draft"], ["write", at("clip.mp4"), "frames"], ["write", at("take.wav"), "sound"]]);
        const agent = scriptedAgent();
        agent.work([["write", at("script.md"), "two"], ["rm", at("prompts/a.md")], ["mv", at("draft.md"), at("story.md")], ["write", at("bible/world.md"), "new"], ["write", at("clip.mp4"), "other frames"], ["mv", at("take.wav"), at("sounds/take.wav")]]);
        const running = await gatewayOver(root, agent);
        await running.message(unit);
        await recorded(root, unit, 7);
        const history = await running.history(unit);
        expect(history.map(({ data, undo }) => [data.change, data.path, data.to, data.notKept, undo !== null])).toEqual([
          ["created", "bible/world.md", undefined, undefined, false],
          ["written", "clip.mp4", undefined, true, false],
          ["deleted", "draft.md", undefined, undefined, true],
          ["deleted", "prompts/a.md", undefined, undefined, true],
          ["written", "script.md", undefined, undefined, true],
          ["created", "story.md", undefined, undefined, false],
          ["moved", "take.wav", "sounds/take.wav", undefined, false],
        ]);
        expect(new Set(history.map(({ event }) => event.correlationId)).size).toBe(1);
        expect(history[0]!.event.correlationId).toMatch(/^turn_/);
        expect(history.every(({ data }) => data.origin === "agent")).toBe(true);
        for (const { undo } of history) if (undo) expect((await running.ask(undo.method, undo.path, undo.body)).status).toBe(200);
        expect(["script.md", "prompts/a.md", "draft.md"].map((name) => readFileSync(at(name), "utf-8"))).toEqual(["one", "prompt", "draft"]);
      });
    }

    it("is recorded when the turn is stopped, and when the agent dies in it", async () => {
      const root = library();
      const at = (name: string) => join(root, ...EPISODE.dir, name);
      writeFileSync(at("script.md"), "one");
      const agent = scriptedAgent();
      agent.hold(true);
      agent.work([["write", at("script.md"), "two"]]);
      const running = await gatewayOver(root, agent);
      await running.message(EPISODE);
      await waitFor(() => agent.held(), "a held turn");
      expect(open(root, EPISODE)).toHaveLength(1);
      expect((await running.ask("POST", `${running.route(EPISODE)}/agent/stop`, undefined, running.token)).status).toBeLessThan(300);
      await recorded(root, EPISODE, 1);

      agent.work([["write", at("script.md"), "three"]]);
      await running.message(EPISODE);
      await waitFor(() => agent.held(), "a second held turn");
      agent.die();
      await recorded(root, EPISODE, 2);
      expect(lines(root, EPISODE).map(({ data }) => (data as Record<string, unknown>).revision)).toEqual([revisionOf("two"), revisionOf("three")]);
    });

    it("is one step when several messages share a turn, and is recorded when the gateway stops in it", async () => {
      const root = library();
      const at = (name: string) => join(root, ...EPISODE.dir, name);
      writeFileSync(at("script.md"), "one");
      const agent = scriptedAgent();
      agent.hold(true);
      agent.work([["write", at("script.md"), "two"]]);
      const running = await gatewayOver(root, agent);
      await running.message(EPISODE, "First.");
      await waitFor(() => agent.held(), "a held turn");
      const [turn] = open(root, EPISODE);
      agent.work([["write", at("script.md"), "three"], ["write", at("notes.md"), "new"]]);
      await running.message(EPISODE, "Second.");
      agent.release();
      await waitFor(() => agent.received() === 2 && agent.held(), "the second message");
      expect(open(root, EPISODE)).toEqual([turn]);
      await running.stop();
      expect(lines(root, EPISODE).map((line) => [line.correlationId, (line.data as Record<string, unknown>).path, (line.data as Record<string, unknown>).change])).toEqual([[turn, "notes.md", "created"], [turn, "script.md", "written"]]);
      expect(open(root, EPISODE)).toEqual([]);
    });

    it("is told from a person's edit made in the turn: three lines in order, each undone to the right content", async () => {
      const root = library();
      const at = (name: string) => join(root, ...EPISODE.dir, name);
      writeFileSync(at("script.md"), "at the start");
      const agent = scriptedAgent();
      agent.hold(true);
      agent.work([["write", at("script.md"), "the agent's first"]]);
      const running = await gatewayOver(root, agent);
      await running.message(EPISODE);
      await waitFor(() => agent.held(), "a held turn");
      const saved = await running.ask("PUT", `${running.route(EPISODE)}/file/script.md`, { content: "the person's" });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      agent.work([["write", at("script.md"), "the agent's second"]]);
      await running.message(EPISODE, "Again.");
      agent.release();
      await waitFor(() => agent.received() === 2 && agent.held(), "the second message");
      agent.release();
      await recorded(root, EPISODE, 3);
      const history = await running.history(EPISODE);
      expect(history.map(({ data }) => [data.origin, data.revision])).toEqual([["agent", revisionOf("the agent's first")], ["human", revisionOf("the person's")], ["agent", revisionOf("the agent's second")]]);
      for (const [i, content] of [[2, "the person's"], [1, "the agent's first"], [0, "at the start"]] as const) {
        const { undo } = history[i]!;
        expect((await running.ask(undo!.method, undo!.path, undo!.body)).status).toBe(200);
        expect(readFileSync(at("script.md"), "utf-8")).toBe(content);
      }
    });
  });
}

describe("a turn the gateway did not end", () => {
  it("is recorded at its next start, and its baseline removed", async () => {
    const root = library();
    for (const [unit, id] of [[EPISODE, "turn_a"], [SHOT, "turn_b"]] as const) {
      const script = join(root, ...unit.dir, "script.md");
      writeFileSync(script, "one");
      const [channel, series, episode] = unit.key.split("/") as [string, string, string];
      await takeBaseline(root, { channel, series, episode }, id);
      writeFileSync(script, "two"); // and the gateway died
    }
    const running = await gatewayOver(root, claude());
    await recorded(root, EPISODE, 1);
    await recorded(root, SHOT, 1);
    const [line] = await running.history(EPISODE);
    expect([line!.event.correlationId, line!.data.path]).toEqual(["turn_a", "script.md"]);
    expect((await running.ask(line!.undo!.method, line!.undo!.path, line!.undo!.body)).status).toBe(200);
    expect(readFileSync(join(root, ...EPISODE.dir, "script.md"), "utf-8")).toBe("one");
  });
});

describe("the note of a unit's files, while the agent's turn is open", () => {
  it("is refused to every route that changes files, whoever asks, listed by none, and said by no event", async () => {
    const root = library();
    const agent = claude();
    agent.hold(true);
    agent.work([["write", join(root, ...EPISODE.dir, "script.md"), "one"]]);
    writeFileSync(join(root, ...EPISODE.dir, ".uiignore"), "!.cache/\n");
    const running = await gatewayOver(root, agent);
    const events: string[] = [];
    running.gateway.events.bus.subscribe({ send: (event) => events.push(JSON.stringify(event)), close: () => {}, isAlive: () => true });
    await running.message(EPISODE);
    await waitFor(() => agent.held(), "a held turn");
    const [turn] = open(root, EPISODE);
    const note = `.cache/turns/${turn}/files.jsonl`;
    const before = readFileSync(join(root, ...EPISODE.dir, note), "utf-8");
    const files = `${running.route(EPISODE)}/files`;
    for (const credential of [undefined, running.token]) {
      for (const [method, path, body] of [
        ["PUT", files, { path: note, content: "" }],
        ["PUT", `${running.route(EPISODE)}/file/${note}`, { content: "" }],
        ["POST", files, { path: ".cache/turns/turn_x/turn.json", content: "{}" }],
        ["DELETE", `${files}?path=${encodeURIComponent(note)}`, undefined],
        ["DELETE", `${files}?path=.cache&recursive=true`, undefined],
        ["POST", `${running.route(EPISODE)}/move`, { from: note, to: "taken.jsonl" }],
      ] as const) {
        const answer = await running.ask(method, path, body, credential);
        expect([answer.status, answer.body.error, answer.body.details?.record], `${method} ${path}`).toEqual([403, "ENGINE_RECORD", "turns"]);
      }
    }
    expect(readFileSync(join(root, ...EPISODE.dir, note), "utf-8")).toBe(before);
    const listing = await running.ask("GET", `${files}?recursive=true`);
    expect(listing.status).toBe(200);
    expect(JSON.stringify(listing.body)).toContain("script.md");
    expect(JSON.stringify(listing.body)).not.toContain("turns");
    agent.release();
    await recorded(root, EPISODE, 1);
    await waitFor(() => events.some((event) => event.includes('"file-changed"') && event.includes("script.md")), "the watcher's word of the script");
    expect(events.filter((event) => event.includes(".cache"))).toEqual([]);
  });
});

describe("what a person changes through the gateway's other routes, in a turn", () => {
  it("is not said to be the agent's, whose own changes of the same files are", async () => {
    const root = library();
    const film = (name: string) => join(root, ...FILM.dir, name);
    const agent = claude();
    agent.hold(true);
    agent.work([["write", film("pipeline.yaml"), "scenes: by-the-agent\n"]]);
    const running = await gatewayOver(root, agent);
    await running.message(FILM);
    await waitFor(() => agent.held(), "a held turn");
    // A review is a message to the agent, which has nothing more to write.
    agent.work([]);
    agent.hold(false);
    const unit = "/api/films/tide/units/_/_";
    for (const [method, path, body] of [
      ["PUT", `${unit}/control`, { shots: "by-a-person" }],
      ["PUT", `${unit}/manifest`, { set: { title: "High tide" } }],
      ["POST", "/api/films/tide/scenes", { slug: "020-cliff", title: "Cliff" }],
      ["POST", "/api/films/tide/scenes/020-cliff/shots", { slug: "010-wide", title: "Wide", source: "generated" }],
      ["POST", `${unit}/cut/assemble`, {}],
      ["POST", `${running.route(FILM)}/reviews`, { anchor: "script.md", body: "Shorter." }],
    ] as const) {
      const answer = await running.ask(method, path, body);
      expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body)}`).toBeLessThan(300);
    }
    expect(open(root, FILM)).toHaveLength(1);
    agent.release();
    await recorded(root, FILM, 1);
    expect(lines(root, FILM).map(({ data }) => [(data as Record<string, unknown>).path, (data as Record<string, unknown>).revision])).toEqual([["pipeline.yaml", revisionOf("scenes: by-the-agent\n")]]);
  });

  it("names only routes the gateway has", async () => {
    const running = await gatewayOver(library(), claude());
    const known = new Set(running.gateway.routes.map(({ method, url }) => `${method} ${url}`));
    expect(PERSON_WRITES.filter((route) => !known.has(route))).toEqual([]);
  });
});

describe("a stop asked before the agent has the words", () => {
  for (const [label, scriptedAgent] of [["Claude", claude], ["Pi", pi], ["Codex", codex]] as const) {
    it(`keeps them from ${label}, and leaves no turn open`, async () => {
      const root = library();
      const agent = scriptedAgent();
      let noted!: () => void;
      let begun = 0;
      let ended = 0;
      const waiting = new Promise<void>((resolve) => { noted = resolve; });
      const manager = agent.make(root, new EventBus(), { begin: () => { begun += 1; return waiting; }, end: () => { ended += 1; } });
      cleanups.push(() => manager.stop());
      const session = await manager.session(EPISODE.key);
      const sent = session.request("pva_steer", { guidance: "Write it." }).then(() => "taken", (error: Error) => error.message);
      await waitFor(() => begun > 0, "the baseline");
      expect(manager.peek(EPISODE.key)!.working).toBe(true);
      const stopping = session.request("pva_cancel");
      noted();
      expect(await stopping).toMatchObject({ stopped: true });
      expect(await sent).toMatch(label === "Claude" ? /^taken$/ : /^Not sent: the turn was stopped/);
      await waitFor(() => !manager.peek(EPISODE.key)!.working, "an idle session");
      expect(agent.received()).toBe(0);
      expect(ended).toBeGreaterThan(0);
    });
  }
});
