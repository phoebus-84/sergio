// A tool that holds its process, run by the operator (ADR-0093): a gateway
// that listens on a port goes on answering while it works, stops it, and
// leaves none behind. The tools are the agent's fakes, which say they hold
// their process, behind the real host; the studio's own three are run in
// tool-runs-studio.test.ts.

import { monitorEventLoopDelay } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER } from "@studio/contracts/src/request-key.mjs";
import type { ToolRun } from "../src/contracts/types.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createEvent } from "../src/events/bus.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const FAKES = new URL("../../agent/tests/fixtures/apart-tools.ts", import.meta.url).href;
const SOUND = "pva_synthesize_sound";
const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const SHOT = "/api/channels/tide/series/010-shore/episodes/010-sky";
const AT: Record<string, string> = { [EPISODE]: "kitchen/series/basics/episodes/ep-one", [SHOT]: "tide/scenes/010-shore/shots/010-sky" };

let dir: string;
let library: string;
let gateway: GatewayInstance;
let base: string;
let operator: Record<string, string>;

async function start(): Promise<void> {
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token), undefined, { toolsExtension: FAKES });
  base = await gateway.start();
  operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-apart-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(library, AT[EPISODE]!), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  await start();
  // The tools are loaded here once, before any is to start late.
  await ask("GET", "/api/tools");
  // To see that nothing here counts on a quick start: APART_TOOLS_LATE_MS=5000 has every tool's process start 5 s late.
  if (process.env.APART_TOOLS_LATE_MS) await writeFile(join(dir, "late"), process.env.APART_TOOLS_LATE_MS);
});
afterEach(async () => {
  // A test that failed may have left its run at work, and the next would be refused its own: ended here, whatever became of the test.
  for (const unit of [EPISODE, SHOT]) {
    for (const { id, state } of (await ask("GET", `${unit}/tool-runs`)).body.runs as ToolRun[]) {
      if (state !== "running") continue;
      await ask("DELETE", `${unit}/tool-runs/${id}`);
      await ended(unit, id);
    }
  }
  rmSync(join(dir, "said"), { recursive: true, force: true });
});
afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const ask = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { ...operator, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as any };
};
const run = (unit: string, does: string, params: Record<string, unknown> = {}, tool = SOUND) => ask("POST", `${unit}/tool-runs`, { tool, params: { does, ...params } });
const until = (what: () => unknown) => vi.waitFor(() => expect(what()).toBe(true), { timeout: 15_000, interval: 10 });
const ended = async (unit: string, id: string): Promise<ToolRun> => {
  for (;;) {
    const { body } = await ask("GET", `${unit}/tool-runs/${id}`);
    if (body.state !== "running") return body;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const said = (file: string): string[] => { try { return readFileSync(join(dir, "said", file), "utf8").trim().split("\n"); } catch { return []; } };
const isRunning = (pid: string) => {
  try { process.kill(Number(pid), 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return true; }
};
const journal = (unit: string): JournalEvent[] => {
  const file = join(library, AT[unit]!, JOURNAL_RELATIVE_PATH);
  return existsSync(file) ? parseJournal(readFileSync(file, "utf-8")) as JournalEvent[] : [];
};
const lineOf = (unit: string, id: string) => journal(unit).find((line) => line.type === "tool-run" && line.correlationId === id)!;

/** A client of the event stream: `heard(id)` resolves once the event has come. */
async function listen() {
  const stop = new AbortController();
  const response = await fetch(`${base}/events`, { headers: operator, signal: stop.signal });
  const waiting = new Map<string, () => void>();
  let text = "";
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      text += decoder.decode(chunk as Uint8Array, { stream: true });
      for (const [id, heard] of waiting) if (text.includes(id)) { waiting.delete(id); heard(); }
      text = text.slice(-4_096);
    }
  })().catch(() => undefined);
  return { heard: (id: string) => new Promise<void>((resolve) => { waiting.set(id, resolve); }), close: () => stop.abort() };
}

describe("while a tool holds a processor", () => {
  it.each([["an episode", EPISODE], ["a film's shot", SHOT]])("the gateway answers its health and says its events as when nothing runs: %s", async (_what, unit) => {
    // Loaded before the measure: that is paid once, whatever runs.
    expect((await ask("GET", "/api/tools")).body.tools.map((tool: { name: string }) => tool.name)).toContain(SOUND);
    const stream = await listen();
    let n = 0;
    const median = async (times: number, what: () => Promise<void>) => {
      const took: number[] = [];
      for (let i = 0; i < times; i++) {
        const from = performance.now();
        await what();
        took.push(performance.now() - from);
      }
      return took.sort((a, b) => a - b)[times >> 1]!;
    };
    /** What a health answer takes, and an event from its saying to a client: few of the first, which asks the runtime in a process of its own. */
    const measure = async () => ({
      health: await median(9, async () => { expect((await fetch(`${base}/health`)).status).toBe(200); }),
      event: await median(100, async () => {
        const id = `mark-${(n += 1)}-end`;
        const heard = stream.heard(id);
        gateway.events.bus.publish(createEvent("pipeline", "tool-run.progress", { unit: "kitchen/basics/ep-one", run: id, tool: SOUND, text: null }, "kitchen/basics/ep-one"));
        await heard;
      }),
    });
    const quiet = await measure();
    const { status, body } = await run(unit, "burns");
    expect(status).toBe(202);
    await until(() => said("burning").length === 1);
    const busy = await measure();
    // It worked all the while, in another process than this one.
    expect((await ask("GET", `${unit}/tool-runs/${body.id}`)).body.state).toBe("running");
    expect(said("burning")).not.toEqual([String(process.pid)]);
    writeFileSync(join(dir, "said", "enough"), "");
    expect((await ended(unit, body.id)).state).toBe("completed");
    stream.close();
    // A ratio to the quiet measure of this same run, never a time. On four processors: 0.9 to 1.1 with nothing else at
    // work, and with eight more programs each holding one, 1.7 to 1.9 for health and 1.0 to 3.2 for an event (of a third
    // of a millisecond). Ten is three times the worst of these. A median does not see the gateway held once:
    // the next test does. If either fails, what holds the gateway is to be found, not the ten raised.
    expect(busy.health / quiet.health).toBeLessThan(10);
    expect(busy.event / quiet.event).toBeLessThan(10);
  }, 60_000);

  it.each([["holds a processor", "burns"], ["says and answers a hundred megabytes", "floods"]])("the gateway is held for no longer than when nothing runs, from before the run to its end: one that %s", async (_what, does) => {
    await ask("GET", "/api/tools");
    const list = `${EPISODE}/tool-runs`;
    /** The longest this process is held at once while a client reads on for 3 s and until `over`. (Not /health, which holds the gateway itself to ask after the runtime.) */
    const longestHold = async (begin: () => Promise<() => Promise<boolean>>): Promise<number> => {
      const held = monitorEventLoopDelay({ resolution: 1 });
      held.enable();
      const from = Date.now();
      const over = await begin();
      for (;;) {
        await ask("GET", list);
        if (Date.now() - from > 3_000 && await over()) break;
      }
      held.disable();
      return held.max / 1e6;
    };
    // A program is started in the quiet measure too, as one is for the run: that holds a process for as long as the system takes.
    const quiet = await longestHold(async () => {
      const started = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
      return async () => started.exitCode !== null;
    });
    const busy = await longestHold(async () => {
      const { status, body } = await run(EPISODE, does, {}, "pva_stitch_video_clips");
      expect(status, JSON.stringify(body)).toBe(202);
      return async () => {
        if (does === "burns") {
          // Told only once it has started, however long that takes: it makes the folder it is told in.
          if (said("burning").length === 0) return false;
          writeFileSync(join(dir, "said", "enough"), "");
        }
        const { state } = (await ask("GET", `${list}/${body.id}`)).body;
        expect(state).not.toBe("failed");
        return state === "completed";
      };
    });
    // 0.5 to 3.0 with nothing else at work on four processors, 0.6 to 1.8 with eight more programs each holding one. Held
    // once for 1 s, once for 5 s, or for 300 ms twice a second, this process gives 39 and more.
    expect(busy / quiet).toBeLessThan(10);
  }, 60_000);
});

describe("a run apart", () => {
  it.each([["an episode", EPISODE], ["a film's shot", SHOT]])("has its updates, its answer and its line as any run: %s", async (_what, unit) => {
    const { body } = await run(unit, "makes");
    const done = await ended(unit, body.id);
    expect(done).toMatchObject({ state: "completed", error: null, updates: [{ text: "half", details: { done: 0.5 } }, { text: "nearly" }], result: { content: [{ text: "made two" }], details: { context: { origin: "human", actor: "human", correlationId: body.id } } } });
    expect(lineOf(unit, body.id).data).toEqual({ tool: SOUND, origin: "human", outcome: "completed", correlationId: body.id, params: { does: "makes" }, files: 2 });
    expect(journal(unit).filter((line) => line.type === "file-changed" && line.correlationId === body.id).map((line) => (line.data as { path: string }).path)).toEqual(["assets/a.txt", "assets/b.txt"]);
  }, 30_000);

  it("is not started for what the tool's schema refuses", async () => {
    await ask("GET", "/api/tools");
    const before = said("loaded").length;
    expect(await run(EPISODE, "makes", { micros: "many" })).toMatchObject({ status: 400, body: { error: "BAD_PARAMS" } });
    expect(await ask("POST", `${EPISODE}/tool-runs`, { tool: SOUND, params: {} })).toMatchObject({ status: 400, body: { error: "BAD_PARAMS" } });
    expect(said("loaded")).toHaveLength(before);
    expect((await ended(EPISODE, (await run(EPISODE, "refuses")).body.id)).state).toBe("failed");
    expect(said("loaded")).toHaveLength(before + 1);
  }, 30_000);

  it("is stopped by the route with all it started, and its line says what it had put in the unit", async () => {
    const { body } = await run(SHOT, "waits");
    await until(() => said("pids").length === 3);
    expect((await ask("DELETE", `${SHOT}/tool-runs/${body.id}`)).status).toBe(202);
    const done = await ended(SHOT, body.id);
    expect(done).toMatchObject({ state: "cancelled", error: expect.stringContaining("did not end by itself in time") });
    await until(() => !said("pids").some(isRunning));
    expect(lineOf(SHOT, body.id).data).toMatchObject({ outcome: "cancelled", cancelRequestedAt: done.cancelRequestedAt, files: 1, partial: ["assets/first.txt"] });
  }, 30_000);

  it("is the run it would be in this process, byte for byte: cut near the bound, garbled, or neither", async () => {
    // The gateway keeps a mebibyte of an answer, with the library's place on the machine taken out: so many lines of 2 characters fit.
    const fit = Math.floor((1024 * 1024 - 100) / 3);
    const cases: [string, Record<string, unknown>][] = [
      ["lists", { micros: 10 }], ["lists", { micros: fit }], ["lists", { micros: fit + 100 }],
      ["garbles", {}], ["garbles", { text: "fails" }], ["garbles", { text: "no list" }],
    ];
    for (const [does, params] of cases) {
      const kept = [];
      for (const tool of ["pva_edit_audio", SOUND]) {
        const { state, error, updates, cut, result } = await ended(EPISODE, (await run(EPISODE, does, params, tool)).body.id);
        kept.push(JSON.stringify({ state, error, cut, updates: updates.map(({ at: _at, ...update }) => update), result }));
      }
      const what = `${does} ${JSON.stringify(params)}`;
      expect(kept[1] === kept[0], `${what}: ${kept[0]!.length} and ${kept[1]!.length} characters: ${kept.map((each) => each.slice(0, 300)).join("\n")}`).toBe(true);
      expect(kept[0], what).not.toContain(library);
      if (does === "lists") expect(JSON.parse(kept[0]!).cut, what).toEqual(params.micros === 10 ? [] : params.micros === fit ? ["updates"] : ["updates", "content", "details"]);
      else if (params.text !== "no list") expect(JSON.parse(kept[0]!).result.content, what).toEqual([...["null", "a number", "null", "an object of no type"].map((odd) => ({ type: "text", text: `(a part of the answer was left out: it is ${odd})` })), { type: "text", text: "the rest" }]);
    }
  }, 60_000);

  it.each([["bunfig.toml", ""], [".env", "AVG_TTS_WORKER_URL=http://voice.example\n"]])("is a run that failed, with nothing started, made or spent, where the library holds a %s that is not to be there; and its key answers of that run", async (file, text) => {
    await writeFile(join(library, file), text);
    const loaded = said("loaded").length;
    const lines = journal(EPISODE).length;
    const press = async (key: string) => {
      const res = await fetch(`${base}${EPISODE}/tool-runs`, { method: "POST", headers: { ...operator, "content-type": "application/json", [REQUEST_KEY_HEADER]: key }, body: JSON.stringify({ tool: SOUND, params: { does: "makes" } }) });
      return { status: res.status, replayed: res.headers.get(REPLAYED_HEADER), body: await res.json() as ToolRun };
    };
    try {
      const first = await press(`made-up-key-${file}`);
      expect(first).toMatchObject({ status: 202, replayed: null });
      const done = await ended(EPISODE, first.body.id);
      expect(done).toMatchObject({ state: "failed", error: expect.stringMatching(new RegExp(`^${SOUND} was not started: library/${file.replace(".", "\\.")} is in the folder it starts in`)), updates: [], reserved: null, settled: null });
      expect(done.endedAt).not.toBeNull();
      expect(lineOf(EPISODE, done.id).data).toMatchObject({ outcome: "failed", files: 0, error: done.error });
      // its one line is all: no reservation, no spend, no file
      expect(journal(EPISODE)).toHaveLength(lines + 1);
      expect(said("loaded")).toHaveLength(loaded);
      // a second press starts nothing and names the same run, which says why it was not started
      expect(await press(`made-up-key-${file}`)).toMatchObject({ status: 202, replayed: "true", body: { id: done.id } });
      expect(journal(EPISODE)).toHaveLength(lines + 1);
      // once the file is away, another key has it done
      rmSync(join(library, file));
      expect((await ended(EPISODE, (await press(`made-up-key-${file}-again`)).body.id)).state).toBe("completed");
    } finally {
      rmSync(join(library, file), { force: true });
    }
  }, 30_000);

  it("whose process dies is a run that failed, and the gateway goes on", async () => {
    const { body } = await run(EPISODE, "dies");
    expect(await ended(EPISODE, body.id)).toMatchObject({ state: "failed", error: expect.stringContaining("ended by SIGKILL before it answered") });
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect(lineOf(EPISODE, body.id).data).toMatchObject({ outcome: "failed", files: 0 });
  }, 30_000);

  it("does not outlive a gateway that stops, whose journal says it was stopped", async () => {
    const { body } = await run(EPISODE, "waits");
    await until(() => said("pids").length === 3);
    await gateway.stop();
    expect(said("pids").some(isRunning)).toBe(false);
    expect(lineOf(EPISODE, body.id).data).toMatchObject({ outcome: "cancelled", partial: ["assets/first.txt"] });
    await start();
  }, 30_000);
});
