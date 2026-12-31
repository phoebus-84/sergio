// ---------------------------------------------------------------------------
// What an agent writes by itself in a turn is in the history (ADR-0090)
// ---------------------------------------------------------------------------
// A real gateway on a scratch library, and each backend's agent scripted: a
// query() for Claude, a process that speaks Pi's RPC, one that speaks Codex's
// app-server. Each does the same work on the unit's files with plain file
// operations, says nothing of it, and the same is asked of the journal.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import { takeLock } from "@studio/contracts/src/lock-file.mjs";
import { entryLockIn } from "@studio/contracts/src/file-place.mjs";
import { withLibraryLocks } from "@studio/contracts/src/file-locks.mjs";
import { validateGatewayEvent } from "@studio/contracts/src/gateway-events.mjs";
import { takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import type { AgentSessionManager } from "../src/rpc/agent-sessions.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";
import { CodexSessionManager } from "../src/rpc/codex-manager.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { TurnKeeper, type TurnFiles, type TurnKeeperOptions, type TurnWait } from "../src/rpc/turn-files.js";
import { createGateway } from "../src/server.js";
import { workOn, type FileWork } from "./support/file-work.mjs";
import { writeWhole } from "./support/whole-file.js";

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
    die: () => writeWhole(file("die"), "out of memory"),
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
  // A hidden one is being made, or removed.
  return existsSync(dir) ? readdirSync(dir).filter((name) => !name.startsWith(".")) : [];
};
const lines = (root: string, unit: Unit) => {
  const file = join(root, ...unit.dir, JOURNAL_RELATIVE_PATH);
  return (existsSync(file) ? parseJournal(readFileSync(file, "utf-8"), { strict: true }) : []).filter(({ type }) => type === "file-changed");
};
/** Where the library marks an open turn. */
const markIn = (root: string, id: string) => join(root, ".locks", "turns", `${id}.lock`);
const unrecorded = (root: string, unit: Unit) => parseJournal(readFileSync(join(root, ...unit.dir, JOURNAL_RELATIVE_PATH), "utf-8"), { type: "turn-unrecorded" });
const ref = { channel: "lessons", series: "physics", episode: "tides" };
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
      (await takeBaseline(root, { channel, series, episode }, id))!.lease.letGo();
      rmSync(markIn(root, id)); // its lease has run out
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
    const note = `.cache/turns/${turn}/turn.json`;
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
      ["PUT", `${unit}/control`, { shots: "film-shot-directed" }],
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
      const manager = agent.make(root, new EventBus(), { session: () => ({ begin: () => { begun += 1; return waiting; }, end: () => { ended += 1; }, close: () => {} }) });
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

describe("a session that is over", () => {
  /** Claude, whose query still says a result a while after it was aborted. */
  const lateClaude = (): Agent => {
    const agent = claude();
    const queryFn = (({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: { abortController: AbortController } }) => {
      async function* messages(): AsyncGenerator<SDKMessage> {
        for await (const _ of prompt) {
          yield { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "On it." }] } } as unknown as SDKMessage;
          await new Promise<void>((resolve) => { options.abortController.signal.addEventListener("abort", () => setTimeout(resolve, 60)); });
          yield { type: "result", subtype: "success", is_error: false, result: "late", total_cost_usd: 0, num_turns: 1 } as unknown as SDKMessage;
        }
      }
      return Object.assign(messages(), { interrupt: async () => {} });
    }) as unknown as QueryFn;
    return { ...agent, make: (libraryRoot, bus, turnFiles) => new ClaudeSessionManager({ libraryRoot, bus, turnFiles, repoRoot: "/repo", queryFn, env: { PATH: "/usr/bin" } }) };
  };

  for (const [label, scriptedAgent] of [["Claude", lateClaude], ["Pi", pi], ["Codex", codex]] as const) {
    it(`of ${label} ends no turn of the session after it, whatever it still says`, async () => {
      const root = library();
      const script = join(root, ...EPISODE.dir, "script.md");
      writeFileSync(script, "one");
      const agent = scriptedAgent();
      agent.hold(true);
      const keeper = new TurnKeeper({ root });
      const manager = agent.make(root, new EventBus(), keeper);
      cleanups.push(async () => { await manager.stop(); await keeper.close(); });
      await (await manager.session(EPISODE.key)).request("pva_steer", { guidance: "First." });
      await waitFor(() => open(root, EPISODE).length === 1, "the first turn");
      const first = open(root, EPISODE);
      await manager.shutdownSession(EPISODE.key);
      await (await manager.session(EPISODE.key)).request("pva_steer", { guidance: "Second." });
      await waitFor(() => open(root, EPISODE).length === 1 && open(root, EPISODE)[0] !== first[0], "the second turn");
      const second = open(root, EPISODE);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(open(root, EPISODE)).toEqual(second);
      writeFileSync(script, "two");
      await manager.shutdownSession(EPISODE.key);
      await recorded(root, EPISODE, 1);
      expect(lines(root, EPISODE).map((line) => [line.correlationId, (line.data as Record<string, unknown>).path])).toEqual([[second[0], "script.md"]]);
    });
  }

  it("begins and ends nothing any more, and no session ends another's", async () => {
    const root = library();
    const keeper = new TurnKeeper({ root });
    cleanups.push(() => keeper.close());
    const [old, now] = [keeper.session(EPISODE.key), keeper.session(EPISODE.key)];
    await old.begin();
    old.close();
    await now.begin();
    const turns = open(root, EPISODE);
    old.end();
    old.close();
    await old.begin();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(open(root, EPISODE)).toEqual(turns);
  });
});

describe("a turn whose baseline does not hold", () => {
  for (const [how, spoil] of [
    ["is gone", (dir: string) => rmSync(dir, { recursive: true })],
    ["lost a list", (dir: string) => rmSync(join(dir, "files", "0.jsonl"))],
    ["was emptied", (dir: string) => writeFileSync(join(dir, "files", "0.jsonl"), "")],
    ["cannot be read back", (dir: string) => { rmSync(join(dir, "notes"), { recursive: true }); writeFileSync(join(dir, "notes"), ""); }],
  ] as const) {
    it(`because it ${how} says so in the history, once, and the turns after it are recorded`, async () => {
      const root = library();
      const at = (name: string) => join(root, ...EPISODE.dir, name);
      writeFileSync(at("script.md"), "one");
      const agent = claude();
      agent.hold(true);
      agent.work([["write", at("script.md"), "two"]]);
      const running = await gatewayOver(root, agent);
      await running.message(EPISODE);
      await waitFor(() => agent.held(), "a held turn");
      const [turn] = open(root, EPISODE);
      spoil(join(root, ...EPISODE.dir, ".cache", "turns", turn!));
      agent.hold(false);
      agent.release();
      await waitFor(() => agent.received() === 1 && !agent.held(), "the end");
      for (const [i, text] of ["three", "four"].entries()) {
        agent.work([["write", at("script.md"), text]]);
        await running.message(EPISODE);
        await waitFor(() => lines(root, EPISODE).length === i + 1, `the turn that wrote ${text}`);
      }
      expect(lines(root, EPISODE).map(({ data }) => (data as Record<string, unknown>).revision)).toEqual([revisionOf("three"), revisionOf("four")]);
      expect(unrecorded(root, EPISODE).map((line) => [line.correlationId, (line.data as Record<string, unknown>).origin])).toEqual([[turn, "agent"]]);
      const page = await running.ask("GET", `${running.route(EPISODE)}/journal?limit=200`);
      expect(validateJournalAnswer("UnitJournal", page.body)).toEqual([]);
      expect((page.body as { events: JournalEvent[] }).events.map(({ type }) => type)).toContain("turn-unrecorded");
    });
  }

  it("because it could not be taken is said too, and holds no message", async () => {
    const root = library();
    mkdirSync(join(root, ...EPISODE.dir, ".cache"));
    writeFileSync(join(root, ...EPISODE.dir, ".cache", "turns"), "a file in the way");
    const keeper = new TurnKeeper({ root });
    await keeper.session(EPISODE.key).begin();
    await keeper.close();
    expect(unrecorded(root, EPISODE).map(({ data }) => (data as Record<string, unknown>).scope)).toEqual(["turn"]);
  });
});

describe("two gateways on one library", () => {
  const script = (root: string) => join(root, ...EPISODE.dir, "script.md");
  const briefly = (root: string) => lines(root, EPISODE).map(({ correlationId, data }) => [correlationId, (data as Record<string, unknown>).revision]);

  it("leave each other's turn: the one that starts records none that is open in the other", async () => {
    const root = library();
    writeFileSync(script(root), "one");
    const [first, second] = [new TurnKeeper({ root }), new TurnKeeper({ root })];
    cleanups.push(() => second.close());
    const turn = first.session(EPISODE.key);
    await turn.begin();
    const [id] = open(root, EPISODE);
    writeFileSync(script(root), "two");
    await second.recover([ref]);
    expect(open(root, EPISODE)).toEqual([id]);
    expect(lines(root, EPISODE)).toEqual([]);
    writeFileSync(script(root), "three");
    turn.end();
    await first.close();
    expect(briefly(root)).toEqual([[id, revisionOf("three")]]);
  });

  it("record the turn of one that died once its lease has run out, and only then, whatever turn runs meanwhile", async () => {
    const root = library();
    writeFileSync(script(root), "one");
    const clock = { ttlMs: 600 };
    const options = (): TurnKeeperOptions => ({ root, clock });
    const dead = (await takeBaseline(root, ref, "turn_dead", { clock }))!;
    writeFileSync(script(root), "two");
    dead.lease.letGo(); // died here
    const next = new TurnKeeper(options());
    cleanups.push(() => next.close());
    await next.recover([ref]);
    expect(lines(root, EPISODE)).toEqual([]); // it may live
    // A message meanwhile does not wait for it: what it had written is said in its name first.
    const turn = next.session(EPISODE.key);
    await turn.begin();
    expect(briefly(root)).toEqual([["turn_dead", revisionOf("two")]]);
    writeFileSync(script(root), "three");
    await waitFor(() => !open(root, EPISODE).includes("turn_dead"), "its end");
    expect(briefly(root)).toHaveLength(1);
    turn.end();
    await next.close();
    expect(briefly(root).map(([, revision]) => revision)).toEqual([revisionOf("two"), revisionOf("three")]);
    expect(briefly(root)[1]![0]).not.toBe("turn_dead");
  });

  it("record it with no message at all, a lease after the start", async () => {
    const root = library();
    writeFileSync(script(root), "one");
    const clock = { ttlMs: 600 };
    (await takeBaseline(root, ref, "turn_dead", { clock }))!.lease.letGo();
    writeFileSync(script(root), "two");
    const next = new TurnKeeper({ root, clock });
    cleanups.push(() => next.close());
    await next.recover([ref]);
    await waitFor(() => lines(root, EPISODE).length === 1, "its line");
    expect(briefly(root)).toEqual([["turn_dead", revisionOf("two")]]);
  });
});

describe("texts past what is copied as a turn begins", () => {
  it("are counted once in the gateway's log, and one the agent changes says its content was not kept", async () => {
    const root = library();
    const at = (name: string) => join(root, ...EPISODE.dir, name);
    for (const name of ["a.md", "b.md", "c.md"]) writeFileSync(at(name), "0123456789");
    const warned: string[] = [];
    const keeper = new TurnKeeper({ root, limits: { totalBytes: 10 }, warn: (message) => warned.push(message) });
    const turns = keeper.session(EPISODE.key);
    await turns.begin();
    for (const name of ["a.md", "b.md", "c.md"]) writeFileSync(at(name), `another ${name}`);
    turns.end();
    await keeper.close();
    expect(warned).toEqual([expect.stringContaining("2 texts of the unit were past what is copied")]);
    expect(lines(root, EPISODE).filter(({ data }) => (data as { notKept?: true }).notKept)).toHaveLength(2);
    expect(unrecorded(root, EPISODE)).toEqual([]);
  });
});

describe("the next message to the agent", () => {
  const COUNT = 1500;
  const drafts = (root: string, text: string) => workOn(Array.from({ length: COUNT }, (_, i) => ["write", join(root, ...EPISODE.dir, "drafts", `${i}.md`), text] as FileWork));
  /** A turn that rewrote them all, ended, and a message at once. */
  async function messageAfter(root: string, options: Partial<TurnKeeperOptions>) {
    drafts(root, "one");
    const keeper = new TurnKeeper({ root, ...options });
    cleanups.push(() => keeper.close());
    const turns = keeper.session(EPISODE.key);
    await turns.begin();
    drafts(root, "two");
    turns.end();
    await turns.begin();
  }

  it("waits while the turn before is being recorded, however long a part of it takes, and all of it is", async () => {
    const root = library();
    // Of the whole, a part; of a part, many times what it takes.
    await messageAfter(root, { nextMessageWaits: { idleMs: 400, mostMs: 60_000 } });
    expect(unrecorded(root, EPISODE)).toEqual([]);
    expect(lines(root, EPISODE)).toHaveLength(COUNT);
  });

  it("waits no longer than its bound, and what is not recorded by then is said, with how many and the first", async () => {
    const root = library();
    await messageAfter(root, { nextMessageWaits: { idleMs: 200, mostMs: 200 } });
    const files = lines(root, EPISODE).length;
    expect(files).toBeLessThan(COUNT);
    const [told, ...more] = unrecorded(root, EPISODE);
    expect(more).toEqual([]);
    expect(told!.data).toMatchObject({ scope: "part", count: COUNT - files, reason: expect.stringMatching(new RegExp(`^${COUNT - files} changed files were not recorded`)) });
    expect((told!.data as { paths: string[] }).paths).toHaveLength(20);
  });

  it("is said to wait for the turn before in the same gateway, and for its own to be prepared when that takes a while", async () => {
    const root = library();
    const script = join(root, ...EPISODE.dir, "script.md");
    writeFileSync(script, "one");
    const waits: TurnWait[] = [];
    const keeper = new TurnKeeper({ root, preparingIsSaidMs: 0, say: (_unit, wait) => waits.push(wait) });
    cleanups.push(() => keeper.close());
    const turns = keeper.session(EPISODE.key);
    drafts(root, "one");
    await turns.begin();
    const [first] = open(root, EPISODE);
    expect(waits.map(({ turn, phase, state }) => [turn, phase, state])).toEqual([[first, "preparing", "started"], [first, "preparing", "ended"]]);
    waits.length = 0;
    drafts(root, "two");
    turns.end();
    await new Promise((resolve) => setTimeout(resolve, 100)); // it is being recorded when the message comes
    const begun = turns.begin();
    expect(waits.map(({ turn, phase, state }) => [turn, phase, state])).toEqual([[first, "recording", "started"]]);
    await begun;
    const [second] = open(root, EPISODE);
    expect(waits.map(({ turn, phase, state }) => [turn, phase, state])).toEqual([
      [first, "recording", "started"], [first, "recording", "ended"], [second, "preparing", "started"], [second, "preparing", "ended"],
    ]);
    // One that comes when all is recorded waits for nothing, and nothing is said.
    turns.end();
    await waitFor(() => !existsSync(join(root, ...EPISODE.dir, ".cache", "turns")), "the end, its copies gone too");
    await new Promise((resolve) => setTimeout(resolve, 50));
    waits.length = 0;
    await turns.begin();
    expect(waits.filter(({ phase }) => phase === "recording")).toEqual([]);
  });

  it("waits no longer than its bound for a file held in this process", async () => {
    const root = library();
    const script = join(root, ...EPISODE.dir, "script.md");
    writeFileSync(script, "one");
    const keeper = new TurnKeeper({ root, nextMessageWaits: { idleMs: 60_000, mostMs: 300 } });
    cleanups.push(() => keeper.close());
    const turns = keeper.session(EPISODE.key);
    await turns.begin();
    writeFileSync(script, "two");
    let letGo!: () => void;
    const holding = withLibraryLocks(root, [await entryLockIn(root, script)], () => new Promise<void>((resolve) => { letGo = resolve; }));
    turns.end();
    const from = performance.now();
    await turns.begin();
    expect(performance.now() - from).toBeLessThan(3_000);
    letGo();
    await holding;
    expect(unrecorded(root, EPISODE).map(({ data }) => (data as { paths: string[] }).paths)).toEqual([["script.md"]]);
  });

  it("is said to wait, and to wait no more, by the conversation's events", async () => {
    const root = library();
    const script = join(root, ...EPISODE.dir, "script.md");
    writeFileSync(script, "one");
    await dead(root, "turn_dead");
    writeFileSync(script, "two");
    const running = await gatewayOver(root, claude());
    const agent: GatewayEvent[] = [];
    // The turn is left where the next message finds it: another's, whose lease still runs.
    await waitFor(() => open(root, EPISODE).length === 0, "the first look");
    running.gateway.events.bus.subscribe({ send: (event) => { if (event.type === "turn-recording") agent.push(event); }, close: () => {}, isAlive: () => true });
    (await takeBaseline(root, ref, "turn_other"))!.lease.letGo();
    writeFileSync(script, "three");
    await running.message(EPISODE);
    await waitFor(() => agent.length === 2, "both events");
    expect(agent.map((event) => event.data)).toEqual(["started", "ended"].map((state) => ({ unit: EPISODE.key, turn: "turn_other", phase: "recording", state })));
    for (const event of agent) expect(validateGatewayEvent(event)).toEqual([]);
    expect(lines(root, EPISODE).map(({ correlationId }) => correlationId)).toEqual(["turn_dead", "turn_other"]);
  });
});

/** A turn of a gateway that is gone, its lease run out. */
async function dead(root: string, id: string) {
  (await takeBaseline(root, ref, id))!.lease.letGo();
  rmSync(markIn(root, id));
}

describe("a turn is never closed in silence", () => {
  it("when files of it are locked by a gateway that was killed: a message at once has the others recorded, and these said", async () => {
    const root = library();
    const at = (i: number) => join(root, ...EPISODE.dir, "drafts", `${String(i).padStart(2, "0")}.md`);
    const files = Array.from({ length: 40 }, (_, i) => at(i));
    workOn(files.map((file) => ["write", file, "one"] as FileWork));
    await dead(root, "turn_dead");
    workOn(files.map((file) => ["write", file, "two"] as FileWork));
    // Killed while it recorded them: a batch of locks stays, not renewed, for the rest of its lease.
    mkdirSync(join(root, ".locks"), { recursive: true });
    for (const file of files.slice(0, 32)) {
      const key = await entryLockIn(root, file);
      await takeLock(join(root, ".locks", `${createHash("sha256").update(key).digest("hex")}.lock`), key);
    }
    // The wait is counted from when the others are recorded, however long a loaded machine takes to: until then no time passes.
    const now = performance.now.bind(performance);
    const start = now();
    let from: number | undefined;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => {
      if (from === undefined && lines(root, EPISODE).length >= files.length - 32) from = now();
      return from === undefined ? start : start + now() - from;
    });
    cleanups.push(async () => clock.mockRestore());
    const keeper = new TurnKeeper({ root, nextMessageWaits: { idleMs: 500, mostMs: 5_000 } });
    cleanups.push(() => keeper.close());
    await keeper.session(EPISODE.key).begin();
    expect(lines(root, EPISODE).map(({ data }) => (data as { path: string }).path)).toEqual(files.slice(32).map((file) => relative(join(root, ...EPISODE.dir), file)));
    expect(unrecorded(root, EPISODE).map(({ correlationId, data }) => [correlationId, (data as { count: number }).count, (data as { paths: string[] }).paths])).toEqual([
      ["turn_dead", 32, files.slice(0, 20).map((file) => relative(join(root, ...EPISODE.dir), file))],
    ]);
  });

  it("when its baseline is gone and its gateway too: said at the next start, and once", async () => {
    const root = library();
    await dead(root, "turn_dead");
    const lock = markIn(root, "turn_dead");
    await takeLock(lock, JSON.stringify({ unit: ref, stage: "open" }), () => Date.now() - 60_000);
    rmSync(join(root, ...EPISODE.dir, ".cache"), { recursive: true });
    for (let starts = 0; starts < 2; starts += 1) {
      const running = await gatewayOver(root, claude());
      await waitFor(() => unrecorded(root, EPISODE).length === 1 && !existsSync(lock), "its line");
      await running.stop();
    }
    expect(unrecorded(root, EPISODE).map(({ correlationId, data }) => [correlationId, (data as { scope: string }).scope])).toEqual([["turn_dead", "turn"]]);
  });

  it("when its baseline is gone and its gateway dies later: said at the next message", async () => {
    const root = library();
    const keeper = new TurnKeeper({ root });
    cleanups.push(() => keeper.close());
    await dead(root, "turn_dead");
    await takeLock(markIn(root, "turn_dead"), JSON.stringify({ unit: ref, stage: "open" }), () => Date.now() - 60_000);
    rmSync(join(root, ...EPISODE.dir, ".cache"), { recursive: true });
    await keeper.session(EPISODE.key).begin();
    expect(unrecorded(root, EPISODE).map(({ correlationId }) => correlationId)).toEqual(["turn_dead"]);
    expect(existsSync(markIn(root, "turn_dead"))).toBe(false);
  });
});

describe("the mark of a turn whose unit is gone", () => {
  it("is removed at the next start", async () => {
    const root = library();
    (await takeBaseline(root, ref, "turn_gone"))!.lease.letGo();
    rmSync(join(root, ...EPISODE.dir), { recursive: true });
    await gatewayOver(root, claude());
    await waitFor(() => !existsSync(markIn(root, "turn_gone")), "its removal");
  });
});

describe("the mark of an open turn", () => {
  it("is refused to every route that changes files, whoever asks, and is listed by none", async () => {
    const root = library();
    const agent = claude();
    agent.hold(true);
    const running = await gatewayOver(root, agent);
    const events: string[] = [];
    running.gateway.events.bus.subscribe({ send: (event) => events.push(JSON.stringify(event)), close: () => {}, isAlive: () => true });
    await running.message(EPISODE);
    await waitFor(() => agent.held(), "a held turn");
    const [turn] = open(root, EPISODE);
    const before = readFileSync(markIn(root, turn!), "utf-8");
    const mark = `turns/${turn}.lock`;
    for (const credential of [undefined, running.token]) {
      for (const level of ["/api/channels/.locks", "/api/channels/.locks/series/turns", "/api/channels/.locks/series/turns/episodes/_"]) {
        for (const [method, path, body] of [
          ["PUT", `${level}/files`, { path: mark, content: "" }],
          ["PUT", `${level}/file/${mark}`, { content: "" }],
          ["POST", `${level}/files`, { path: "turns/turn_x.lock", content: "{}" }],
          ["DELETE", `${level}/files?path=${encodeURIComponent(mark)}`, undefined],
          ["DELETE", `${level}/files?path=turns&recursive=true`, undefined],
          ["POST", `${level}/move`, { from: mark, to: "taken.md" }],
        ] as const) {
          const answer = await running.ask(method, path, body, credential);
          expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body)}`).toBeGreaterThanOrEqual(400);
          expect(answer.status, `${method} ${path}`).toBeLessThan(500);
        }
      }
    }
    expect(readdirSync(join(root, ".locks", "turns"))).toEqual([`${turn}.lock`]);
    expect(JSON.parse(readFileSync(markIn(root, turn!), "utf-8")).token).toBe(JSON.parse(before).token);
    expect(JSON.stringify((await running.ask("GET", "/api/channels")).body)).not.toContain(".locks");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(events.filter((event) => event.includes(".lock"))).toEqual([]);
    agent.release();
  });
});

describe("an entry of a file whose path goes through a link now", () => {
  it("offers no undo, which would write the link's file", async () => {
    const root = library();
    const at = (name: string) => join(root, ...EPISODE.dir, name);
    workOn([["write", at("n/x.md"), "n's"], ["write", at("m/other.md"), "m's"], ["write", at("a.md"), "a's"]]);
    const agent = claude();
    agent.work([["rm", at("n")], ["write", at("a.md"), "changed"]]);
    const running = await gatewayOver(root, agent);
    await running.message(EPISODE);
    await recorded(root, EPISODE, 2);
    expect((await running.history(EPISODE)).map(({ data, undo }) => [data.path, undo !== null])).toEqual([["a.md", true], ["n/x.md", true]]);
    symlinkSync("m", at("n"));
    renameSync(at("a.md"), at("b.md"));
    symlinkSync("b.md", at("a.md"));
    expect((await running.history(EPISODE)).map(({ data, undo }) => [data.path, undo !== null])).toEqual([["a.md", false], ["n/x.md", false]]);
    expect(readdirSync(at("m"))).toEqual(["other.md"]);
  });
});
