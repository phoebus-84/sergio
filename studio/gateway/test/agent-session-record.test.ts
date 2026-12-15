// ---------------------------------------------------------------------------
// A unit's session with the agent, kept in the unit's folder (#188, ADR-0064)
// ---------------------------------------------------------------------------
// Nothing of a conversation with the agent was kept: the bus is a list of
// subscribers with no memory, and no file held what was said. The record is
// an append-only file in the unit's journal folder, fed from what the session
// managers publish; these hold its order, its pages, what it leaves out and
// what it survives, on a scratch library.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import Fastify from "fastify";
import { validateAgentSession } from "@studio/contracts/src/agent-session.mjs";
import { AGENT_SESSION_PATH } from "@studio/contracts/src/layout.mjs";
import { EventBus, createEvent, type GatewayEvent } from "../src/events/bus.js";
import { WorkspaceWatcher } from "../src/events/watcher.js";
import { SessionFeed, SessionRecord, type AgentEntry, type UnitRef } from "../src/agent/session-record.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerEditorRoutes } from "../src/routes/editor.js";

const EPISODE: UnitRef = { channel: "open-source-atlas", series: "runtime-guides", episode: "pipeline-runtime-tour" };
const KEY = "open-source-atlas/runtime-guides/pipeline-runtime-tour";

let root: string;
let warnings: string[];
let record: SessionRecord;

const episodeDir = () => join(root, "open-source-atlas", "series", "runtime-guides", "episodes", "pipeline-runtime-tour");
const recordFile = () => join(episodeDir(), AGENT_SESSION_PATH);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-session-record-"));
  mkdirSync(join(episodeDir(), "journal"), { recursive: true });
  writeFileSync(join(episodeDir(), "journal", "events.jsonl"), "");
  warnings = [];
  record = new SessionRecord({ root, warn: (message) => warnings.push(message) });
});

afterEach(async () => {
  await record.close();
  rmSync(root, { recursive: true, force: true });
});

/** `n` in sixteen Crockford base32 characters: the random half of a ULID, counting. */
function crockford(n: number): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let out = "";
  for (let i = 0; i < 16; i++, n = Math.floor(n / 32)) out = alphabet[n % 32] + out;
  return out;
}

const person = (text: string) => ({ kind: "person" as const, text, references: [] });

function expectEntries(entries: AgentEntry[]): void {
  for (const entry of entries) expect(validateAgentSession("AgentEntry", entry), JSON.stringify(entry)).toEqual([]);
  const ids = entries.map((entry) => entry.id);
  expect([...ids].sort()).toEqual(ids);
  expect(new Set(ids).size).toBe(ids.length);
}

describe("the record of a unit's session", () => {
  it("is the unit's journal/agent-session.jsonl, one entry a line, beside the runtime's journal", async () => {
    const entry = await record.append(EPISODE, person("Make the opening shorter."));
    expect(record.pathOf(EPISODE)).toBe(recordFile());
    const lines = readFileSync(recordFile(), "utf-8").split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual(entry);
    expect(readFileSync(join(episodeDir(), "journal", "events.jsonl"), "utf-8")).toBe("");
  });

  it("appends in the order asked, never interleaved, with ids that only increase", async () => {
    const asked = Array.from({ length: 60 }, (_, i) => record.append(EPISODE, person(`message ${i}`)));
    const written = await Promise.all(asked);
    const page = await record.read(EPISODE, { limit: 200 });
    expect(page.entries.map((entry) => (entry as { text: string }).text)).toEqual(written.map((_, i) => `message ${i}`));
    expect(page.entries).toEqual(written);
    expectEntries(page.entries);
    expect(readFileSync(recordFile(), "utf-8").trimEnd().split("\n")).toHaveLength(60);
  });

  it("keeps ordering ids after a restart, even when the clock says otherwise", async () => {
    const first = await record.append(EPISODE, person("before"));
    // A line from the future: the next id still follows it.
    const future = { ...first, id: "7ZZZZZZZZZ0000000000000000", text: "from a clock ahead" };
    appendFileSync(recordFile(), `${JSON.stringify(future)}\n`);
    const again = new SessionRecord({ root });
    const next = await again.append(EPISODE, person("after"));
    expect(next.id > future.id).toBe(true);
    await again.close();
  });

  it("serves pages: the latest by default, the one before an entry back to the start, and what came after one", async () => {
    const all: AgentEntry[] = [];
    for (let i = 0; i < 7; i++) all.push(await record.append(EPISODE, person(`m${i}`)));

    const latest = await record.read(EPISODE, { limit: 3 });
    expect(latest.entries).toEqual(all.slice(4));
    expect(latest.earlier).toBe(all[4]!.id);

    const middle = await record.read(EPISODE, { limit: 3, before: latest.earlier! });
    expect(middle.entries).toEqual(all.slice(1, 4));
    expect(middle.earlier).toBe(all[1]!.id);

    const start = await record.read(EPISODE, { limit: 3, before: middle.earlier! });
    expect(start.entries).toEqual(all.slice(0, 1));
    expect(start.earlier).toBeNull();

    const since = await record.read(EPISODE, { limit: 2, after: all[2]!.id });
    expect(since.entries).toEqual(all.slice(3, 5));
    expect(since.earlier).toBe(all[3]!.id);
    expect((await record.read(EPISODE, { limit: 50, after: all[6]!.id })).entries).toEqual([]);
    expect((await record.read(EPISODE, { limit: 50, after: "00000000000000000000000000" })).earlier).toBeNull();

    expect(await record.read(EPISODE, { limit: 50 })).toEqual({ entries: all, earlier: null, skipped: 0 });
  });

  it("answers an empty page for a unit that has said nothing", async () => {
    expect(await record.read(EPISODE, { limit: 50 })).toEqual({ entries: [], earlier: null, skipped: 0 });
    expect(existsSync(recordFile())).toBe(false);
  });

  it("leaves out a broken line and a truncated last one, says how many, and starts the next entry on a line of its own", async () => {
    const kept = await record.append(EPISODE, person("kept"));
    appendFileSync(recordFile(), "{ not json\n");
    appendFileSync(recordFile(), `${JSON.stringify({ id: "01M9FPAF800000000000000000", kind: "nothing we know" })}\n`);
    const second = await record.append(EPISODE, person("also kept"));
    appendFileSync(recordFile(), '{"id":"01M9FPAGPW0000000000000001","at":"2026-12-10T10:00:01.500Z","kind":"pers');

    const page = await record.read(EPISODE, { limit: 50 });
    expect(page.entries).toEqual([kept, second]);
    expect(page.skipped).toBe(3);
    expect(warnings).toEqual([expect.stringMatching(/agent-session\.jsonl: 3 line\(s\) of the agent's session could not be read/)]);

    const afterRestart = new SessionRecord({ root, warn: (message) => warnings.push(message) });
    const third = await afterRestart.append(EPISODE, person("after the cut"));
    expect((await afterRestart.read(EPISODE, { limit: 50 })).entries).toEqual([kept, second, third]);
    expect(third.id > second.id).toBe(true);
    await afterRestart.close();
  });

  it("sees what another process appended since: a cut line ends before the next entry, and a later id is followed", async () => {
    const first = await record.append(EPISODE, person("first"));
    appendFileSync(recordFile(), `${JSON.stringify({ ...first, id: "7ZZZZZZZZZ0000000000000000", text: "from another gateway" })}\n`);
    appendFileSync(recordFile(), '{"id":"7ZZZZZZZZZ0000000000000001","at":"2026-12-10T10:00:00.000Z","kind":"per');
    const next = await record.append(EPISODE, person("next"));
    const page = await record.read(EPISODE, { limit: 50 });
    expect(page.entries.map((entry) => entry.kind === "person" && entry.text)).toEqual(["first", "from another gateway", "next"]);
    expect(page.skipped).toBe(1);
    expect(next.id > "7ZZZZZZZZZ0000000000000000").toBe(true);
  });

  it("never makes a unit's folder: a unit that is not in the library gets nothing", async () => {
    const nowhere = { channel: "open-source-atlas", series: "runtime-guides", episode: "nowhere" };
    await expect(record.append(nowhere, person("hello"))).rejects.toThrow(/no unit open-source-atlas\/runtime-guides\/nowhere/);
    expect(existsSync(join(root, "open-source-atlas", "series", "runtime-guides", "episodes", "nowhere"))).toBe(false);
  });

  it("reads the latest page and appends one in little time with 10 000 entries", async () => {
    const lines: string[] = [];
    const base = Date.parse("2026-12-10T10:00:00.000Z");
    for (let i = 0; i < 10_000; i++) {
      const id = `01M9FPAF80${crockford(i)}`;
      lines.push(JSON.stringify({ id, at: new Date(base + i).toISOString(), kind: "agent", text: `line ${i} `.repeat(8), subagent: false }));
    }
    writeFileSync(recordFile(), `${lines.join("\n")}\n`);
    const fresh = new SessionRecord({ root });

    let started = performance.now();
    const page = await fresh.read(EPISODE, { limit: 50 });
    const readMs = performance.now() - started;
    expect(page.entries).toHaveLength(50);
    expect(page.skipped).toBe(0);

    started = performance.now();
    const appended = await fresh.append(EPISODE, person("one more"));
    const appendMs = performance.now() - started;
    started = performance.now();
    await fresh.append(EPISODE, person("and another"));
    const secondAppendMs = performance.now() - started;
    expect(appended.id > page.entries.at(-1)!.id).toBe(true);

    console.log(`10 000 entries: latest page of 50 read in ${readMs.toFixed(1)} ms; first append ${appendMs.toFixed(1)} ms (learns the last id), next ${secondAppendMs.toFixed(1)} ms`);
    expect(readMs).toBeLessThan(2_000);
    expect(appendMs).toBeLessThan(2_000);
    await fresh.close();
  });
});

describe("the record is fed from what the agent's sessions publish", () => {
  const publish = (bus: EventBus, type: string, data: Record<string, unknown>, key = KEY) =>
    bus.publish(createEvent("pi", type, { backend: "claude", episodeSlug: key, ...data }, key));

  it("keeps a turn's start, what the agent said, its tools and their ends, and the turn's end, and nothing of a tool's input or output", async () => {
    const bus = new EventBus();
    const feed = new SessionFeed(record).attach(bus);
    const said = await record.append(EPISODE, person("Read the script."));
    publish(bus, "session-created", { sessionId: "s1" });
    publish(bus, "agent_start", { origin: "pva_steer", answers: said.id });
    publish(bus, "session-ready", { claudeSessionId: "c1", tools: 3 });
    publish(bus, "message_end", { text: "Reading it.", subagent: false });
    publish(bus, "tool_execution_start", { toolName: "Read", toolUseId: "tu1", input: { file_path: "SECRET-MARKER" } });
    publish(bus, "tool_execution_end", { toolUseId: "tu1", isError: false, output: "SECRET-MARKER" });
    publish(bus, "tool_execution_start", { toolName: "mcp__pva__pva_journal", toolUseId: "tu2" });
    publish(bus, "tool_execution_end", { toolUseId: "tu2", isError: true });
    publish(bus, "message_stream_delta", { text: "frag" });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "done", costUsd: 0.02, turns: 3 });
    await record.flush(EPISODE);
    feed.detach(bus);

    const { entries } = await record.read(EPISODE, { limit: 50 });
    expectEntries(entries);
    expect(entries.map(({ id: _id, at: _at, ...rest }) => rest)).toEqual([
      { kind: "person", text: "Read the script.", references: [] },
      { kind: "turn-start", origin: "message", answers: said.id },
      { kind: "agent", text: "Reading it.", subagent: false },
      { kind: "tool", name: "Read", toolUseId: "tu1" },
      { kind: "tool-end", toolUseId: "tu1", failed: false },
      { kind: "tool", name: "mcp__pva__pva_journal", toolUseId: "tu2" },
      { kind: "tool-end", toolUseId: "tu2", failed: true },
      { kind: "turn-end", outcome: "done", costUsd: 0.02, turns: 3 },
    ]);
    expect(readFileSync(recordFile(), "utf-8")).not.toContain("SECRET-MARKER");
  });

  it("ends a turn once: a stop, then the stopped turn's own end, is one turn-end", async () => {
    const bus = new EventBus();
    new SessionFeed(record).attach(bus);
    publish(bus, "agent_start", { origin: "review" });
    publish(bus, "agent_cancelled", {});
    publish(bus, "agent_end", { isError: true, subtype: "error_during_execution", costUsd: 0, turns: 1 });
    publish(bus, "agent_error", { error: "after the turn" });
    await record.flush(EPISODE);
    const kinds = (await record.read(EPISODE, { limit: 50 })).entries.map((e) => (e.kind === "turn-end" ? `turn-end:${e.outcome}` : e.kind === "turn-start" ? `turn-start:${e.origin}` : e.kind));
    expect(kinds).toEqual(["turn-start:review", "turn-end:stopped"]);
  });

  it("keeps what a stopped turn cost, and leaves no turn open for sends the agent folded into one", async () => {
    const bus = new EventBus();
    new SessionFeed(record).attach(bus);
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_cancelled", { costUsd: 0.004, turns: 1, queued: 0 });
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "both", costUsd: 0.02, turns: 2, queued: 0 });
    publish(bus, "session-closed", { sessionId: "s1" });
    await record.flush(EPISODE);
    const entries = (await record.read(EPISODE, { limit: 50 })).entries.map(({ id: _id, at: _at, ...rest }) => rest);
    expect(entries).toEqual([
      { kind: "turn-start", origin: "request" },
      { kind: "turn-end", outcome: "stopped", costUsd: 0.004, turns: 1 },
      { kind: "turn-start", origin: "request" },
      { kind: "turn-start", origin: "request" },
      { kind: "turn-end", outcome: "done", costUsd: 0.02, turns: 2 },
    ]);
  });

  it("keeps the end of a turn whose send the agent had not counted when the turn before it ended: what the agent says opens it", async () => {
    const bus = new EventBus();
    new SessionFeed(record).attach(bus);
    publish(bus, "agent_start", { origin: "pva_steer" });
    // Sent while the turn before ends: the agent's count of waiting sends does not have it yet.
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "first", costUsd: 0.01, turns: 1, queued: 0 });
    publish(bus, "message_end", { text: "On the second.", subagent: false });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "second", costUsd: 0.02, turns: 1, queued: 0 });
    // An end with no turn open, and nothing said before it, is still a repeat.
    publish(bus, "agent_end", { isError: true, subtype: "error_during_execution", queued: 0 });
    await record.flush(EPISODE);
    const entries = (await record.read(EPISODE, { limit: 50 })).entries.map(({ id: _id, at: _at, ...rest }) => rest);
    expect(entries).toEqual([
      { kind: "turn-start", origin: "request" },
      { kind: "turn-start", origin: "request" },
      { kind: "turn-end", outcome: "done", costUsd: 0.01, turns: 1 },
      { kind: "agent", text: "On the second.", subagent: false },
      { kind: "turn-end", outcome: "done", costUsd: 0.02, turns: 1 },
    ]);
  });

  it("keeps a turn's own cost beside the session's running total, and neither when the backend said nothing (#214)", async () => {
    const bus = new EventBus();
    new SessionFeed(record).attach(bus);
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "first", costUsd: 0.1, turnCostUsd: 0.1, turns: 1, queued: 0 });
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "second", costUsd: 0.25, turnCostUsd: 0.15, turns: 2, queued: 0 });
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "third", turns: 1, queued: 0 });
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_cancelled", { costUsd: 0.4, turns: 1, queued: 0 });
    publish(bus, "agent_start", { origin: "pva_steer" });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "fifth", costUsd: 0.5, turnCostUsd: -0.1, turns: 1, queued: 0 });
    await record.flush(EPISODE);
    const ends = (await record.read(EPISODE, { limit: 50 })).entries.filter((e) => e.kind === "turn-end").map(({ id: _id, at: _at, ...rest }) => rest);
    expectEntries((await record.read(EPISODE, { limit: 50 })).entries);
    expect(ends).toEqual([
      { kind: "turn-end", outcome: "done", costUsd: 0.1, turnCostUsd: 0.1, turns: 1 },
      { kind: "turn-end", outcome: "done", costUsd: 0.25, turnCostUsd: 0.15, turns: 2 },
      { kind: "turn-end", outcome: "done", turns: 1 },
      { kind: "turn-end", outcome: "stopped", costUsd: 0.4, turns: 1 },
      { kind: "turn-end", outcome: "done", costUsd: 0.5, turns: 1 },
    ]);
  });

  it("ends a turn no send began, that the agent's tools show was open: an end and no start", async () => {
    const bus = new EventBus();
    new SessionFeed(record).attach(bus);
    publish(bus, "tool_execution_start", { toolName: "Read", toolUseId: "tu9" });
    publish(bus, "tool_execution_end", { toolUseId: "tu9", isError: false });
    publish(bus, "agent_end", { isError: false, subtype: "success", result: "done", queued: 0 });
    publish(bus, "tool_execution_end", { toolUseId: "tu10", isError: true });
    publish(bus, "session-closed", { sessionId: "s1" });
    await record.flush(EPISODE);
    const kinds = (await record.read(EPISODE, { limit: 50 })).entries.map((e) => (e.kind === "turn-end" ? `turn-end:${e.outcome}` : e.kind));
    expect(kinds).toEqual(["tool", "tool-end", "turn-end:done", "tool-end", "turn-end:failed"]);
  });

  it("ends as failed every turn a failing or closing session leaves open, with the reason", async () => {
    const bus = new EventBus();
    new SessionFeed(record).attach(bus);
    publish(bus, "agent_start", { origin: "pva_run_pipeline" });
    publish(bus, "agent_start", { origin: "pva_plan_rerun" });
    publish(bus, "agent_error", { error: "the process exited" });
    publish(bus, "agent_start", { origin: "review" });
    publish(bus, "session-closed", { sessionId: "s1" });
    publish(bus, "session-closed", { sessionId: "s1" });
    await record.flush(EPISODE);
    const ends = (await record.read(EPISODE, { limit: 50 })).entries.filter((e) => e.kind === "turn-end");
    expect(ends.map((e) => [e.kind === "turn-end" && e.outcome, e.kind === "turn-end" && e.error])).toEqual([
      ["failed", "the process exited"],
      ["failed", "the agent's session closed during the turn"],
    ]);
  });

  it("leaves out what it does not know, and a unit it cannot find, without breaking", async () => {
    const bus = new EventBus();
    const said: string[] = [];
    new SessionFeed(record, (m) => said.push(m)).attach(bus);
    publish(bus, "message_end", { text: 42 });
    publish(bus, "tool_execution_start", { toolName: "Read" });
    publish(bus, "something_new", { anything: true });
    publish(bus, "message_end", { text: "for a unit that is not there" }, "open-source-atlas/runtime-guides/nowhere");
    publish(bus, "message_end", { text: "for no unit at all" }, "../../etc");
    bus.publish(createEvent("review", "message_end", { text: "on another channel" }, KEY));
    publish(bus, "message_end", { text: "Still here." });
    await record.flush(EPISODE);
    await record.close();
    expect((await record.read(EPISODE, { limit: 50 })).entries.map((e) => e.kind === "agent" && e.text)).toEqual(["Still here."]);
    expect(said).toEqual([expect.stringMatching(/open-source-atlas\/runtime-guides\/nowhere could not be recorded/)]);
  });
});

describe("the record is not an artifact to edit", () => {
  it("is not listed among the unit's files, by either route that lists them", async () => {
    await record.append(EPISODE, person("hello"));
    writeFileSync(join(episodeDir(), "script.md"), "# Script\n");
    const app = Fastify();
    registerWorkspaceFileRoutes(app, { root, level: "episode", prefix: "/api/channels/:channel/series/:series/episodes/:episode" });
    registerWorkspaceFileRoutes(app, { root, level: "channel", prefix: "/api/channels/:channel" });
    registerEditorRoutes(app, { root });
    await app.ready();
    try {
      const unit = "/api/channels/open-source-atlas/series/runtime-guides/episodes/pipeline-runtime-tour";
      for (const url of [
        `${unit}/files?recursive=true&showIgnored=true`,
        `${unit}/files?path=journal`,
        "/api/channels/open-source-atlas/files?recursive=true&showIgnored=true",
      ]) {
        const listing = (await app.inject({ url })).json() as { entries: Array<{ path: string }> };
        const paths = listing.entries.map((entry) => entry.path);
        expect(paths.some((path) => path.endsWith("events.jsonl")), url).toBe(true);
        expect(paths.some((path) => path.endsWith("agent-session.jsonl")), url).toBe(false);
      }
      const editor = (await app.inject({ url: `${unit}/file/journal` })).json() as { entries: Array<{ name: string }> };
      expect(editor.entries.map((entry) => entry.name)).toEqual(["events.jsonl"]);
    } finally {
      await app.close();
    }
  });

  it("is not announced as a changed file by the workspace watcher, while the rest of journal/ is: session-entry announces it", async () => {
    await record.append(EPISODE, person("before the watcher"));
    const bus = new EventBus();
    const events: GatewayEvent[] = [];
    bus.subscribe({ send: (event) => events.push(event), close: () => undefined, isAlive: () => true });
    const watcher = new WorkspaceWatcher(bus, { root, debounceMs: 20 });
    await watcher.start();
    try {
      // The watcher may report writes made just before it started: let them pass first.
      await new Promise((done) => setTimeout(done, 200));
      events.length = 0;
      await record.append(EPISODE, person("said while watched"));
      appendFileSync(join(episodeDir(), "journal", "events.jsonl"), "{}\n");
      const journal = relative(root, join(episodeDir(), "journal", "events.jsonl"));
      const heard = () => events.some((e) => e.channel === "workspace" && e.data.path === journal);
      const deadline = Date.now() + 5000;
      while (!heard() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));
      expect(heard()).toBe(true);
      await new Promise((done) => setTimeout(done, 100));
      expect(events.filter((e) => e.channel === "workspace" && String(e.data.path).endsWith("agent-session.jsonl"))).toEqual([]);
    } finally {
      await watcher.stop();
    }
  });
});
