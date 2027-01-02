// ---------------------------------------------------------------------------
// A request that starts paid or long work is made once (ADR-0103, #333)
// ---------------------------------------------------------------------------
// A whole gateway over a scratch library, on a real port, with a scripted
// agent, fake tools and a stand-in for the music's render: every route that
// takes a key is asked twice with one, and the work it started is counted.
// ---------------------------------------------------------------------------

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, buildJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, REQUEST_KEY_ROUTES, UNIT_MAKING_ROUTES, newRequestKey } from "@studio/contracts/src/request-key.mjs";
import { createFilm, createScene, createShot, editCut, shotUnit } from "@studio/film";
import { journalChange } from "@studio/contracts/src/file-history.mjs";
import { placeOutputs, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import type { Generations } from "@studio/contracts/bindings/ts/generations.ts";
import type { GatewayEvent } from "../src/events/bus.js";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";

const music = vi.hoisted(() => ({ made: 0, puts: false, gate: null as Promise<void> | null, fails: null as { code: string; message: string } | null }));
vi.mock("@studio/episode", async (original) => {
  const real = await original<typeof import("@studio/episode")>();
  return {
    ...real,
    renderMusic: async (dir: string, _request: unknown, { by }: { by: ChangeBy }) => {
      const n = (music.made += 1);
      if (music.puts) await placeOutputs(dir, [{ path: `assets/music/${n}.json`, content: "{}" }], by);
      await (music.gate ?? new Promise((resolve) => setTimeout(resolve, 20)));
      if (music.fails) throw new real.MusicError(music.fails.code as "bad-code", music.fails.message);
      return { recordPath: `assets/music/${n}.json`, record: { n } };
    },
  };
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FAKE = new URL("./support/keyed-tools.ts", import.meta.url).href;
const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const OTHER = "/api/channels/kitchen/series/basics/episodes/ep-two";
const SKY = "/api/films/tide/units/010-shore/010-sky";
const REF = { channel: "kitchen", series: "basics", episode: "ep-one" };

let dir: string;
let library: string;
let episode: string;
let clip: string;
let received: string[];
let events: GatewayEvent[];
let one: Running;

interface Running { gateway: GatewayInstance; base: string; operator: string; token: string }

/** An agent that takes each message, answers and ends its turn: nothing real is started. */
const query: QueryFn = ({ prompt }) => {
  async function* messages(): AsyncGenerator<SDKMessage> {
    yield { type: "system", subtype: "init", session_id: "cs-1", model: "claude-test", tools: [], mcp_servers: [{ name: "pva", status: "connected" }] } as unknown as SDKMessage;
    for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
      received.push(message.message.content as string);
      yield { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01, num_turns: 1 } as unknown as SDKMessage;
    }
  }
  return Object.assign(messages(), { interrupt: async () => {} });
};
let refusing: string | null = null;
class Agent extends ClaudeSessionManager {
  override async session(slug: string) {
    if (refusing) throw new Error(refusing);
    return super.session(slug);
  }
}

async function open(): Promise<Running> {
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library], allowedOrigins: ["tauri://localhost"] });
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.logging.level = "silent" as "error";
  const token = resolveToken(config.token);
  const gateway = await createGateway(config, token, undefined, {
    toolsExtension: FAKE,
    agent: ({ libraryRoot, bus, turnFiles }) => new Agent({ libraryRoot, bus, turnFiles, repoRoot: "/repo", queryFn: query, env: { PATH: "/usr/bin" } }),
  });
  const base = await gateway.start();
  gateway.events.bus.subscribe({ send: (event) => { events.push(event); }, close: () => {}, isAlive: () => true });
  return { gateway, base, token, operator: resolveOperatorKey(config.operatorKey.file) };
}

beforeAll(async () => {
  received = [];
  events = [];
  dir = mkdtempSync(join(tmpdir(), "gw-request-keys-"));
  library = join(dir, "library");
  mkdirSync(join(dir, "keys"));
  for (const name of ["ep-one", "ep-two"]) mkdirSync(join(library, "kitchen", "series", "basics", "episodes", name, "assets", "images"), { recursive: true });
  episode = join(library, "kitchen", "series", "basics", "episodes", "ep-one");
  writeFileSync(join(episode, "assets", "images", "s1.png"), "bytes");
  for (const [n, stageId] of ["brief", "script", "art-direction"].entries()) {
    const lease = { stageId, leaseId: `seeded-${n}`, attemptNumber: 1 };
    const common = { episode: REF, actor: "runtime" as const };
    await appendJournalEvent(episode, { type: "stage-leased", ...common, data: { ...lease, ttlMs: 600_000, expiresAt: new Date(Date.now() + 600_000).toISOString(), holder: "seed" } });
    await appendJournalEvent(episode, { type: "stage-started", ...common, data: lease });
    await appendJournalEvent(episode, { type: "stage-completed", ...common, data: { ...lease, outputs: [] } });
  }
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "020-bare", title: "Bare", source: "generated" });
  editCut(library, shotUnit("tide", "010-shore", "010-sky"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }]);
  editCut(library, REF, [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }]);
  clip = join(dir, "Dawn take.mp4");
  if (hasFfmpeg) spawnSync("ffmpeg", ["-f", "lavfi", "-i", "testsrc=size=160x90:rate=24:duration=1", "-pix_fmt", "yuv420p", clip]);
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  one = await open();
}, 60_000);

afterAll(async () => {
  await one?.gateway.stop();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** Hold every music render until what this answers is called; the test's end calls it too. */
let release = () => {};
function held(): () => void {
  music.gate = new Promise((resolve) => { release = resolve; });
  return release;
}
afterEach(() => { release(); Object.assign(music, { puts: false, gate: null, fails: null }); refusing = null; });

interface Asked { key?: string; as?: "operator" | "agent"; to?: Running; headers?: Record<string, string> }
async function post(url: string, body: unknown, { key, as = "operator", to = one, headers = {} }: Asked = {}) {
  const response = await fetch(to.base + url, {
    method: "POST",
    headers: { authorization: `Bearer ${as === "operator" ? to.operator : to.token}`, "content-type": "application/json", ...(key === undefined ? {} : { [REQUEST_KEY_HEADER]: key }), ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status >= 400 && "error" in JSON.parse(text)) expect(validateGatewayError(JSON.parse(text)), text).toEqual([]);
  expect(text).not.toContain(library);
  if (key) expect(text).not.toContain(key);
  return { status: response.status, text, json: JSON.parse(text), replayed: response.headers.get(REPLAYED_HEADER), headers: response.headers };
}

const journal = (type: string) => (parseJournal(readFileSync(join(episode, JOURNAL_RELATIVE_PATH), "utf-8")) as { type: string }[]).filter((event) => event.type === type).length;
const threads = () => (existsSync(join(episode, "reviews")) ? readdirSync(join(episode, "reviews")) : []);
const keysAt = (at: string) => (existsSync(join(at, ".requests")) ? readdirSync(join(at, ".requests")).filter((name) => !name.startsWith(".")) : []);
const refusal = (body: unknown) => expect(validateGatewayError(body, "RequestKeyRefusal"), JSON.stringify(body)).toEqual([]);

const CHANNELS = "/api/channels/:channel";
const UNIT = `${CHANNELS}/series/:series/episodes/:episode`;
/** How each route is asked so that it does its work, and what says how much of it was done. */
const WORK: Record<string, { url: string; body: () => unknown; status: number; done: () => number; ffmpeg?: true }> = {
  [`POST ${UNIT}/agent/messages`]: { url: `${EPISODE}/agent/messages`, body: () => ({ text: "Shorten the opening." }), status: 202, done: () => received.length },
  [`POST ${UNIT}/reviews`]: { url: `${EPISODE}/reviews`, body: () => ({ anchor: "script/scene-1", body: "Slower here." }), status: 201, done: () => threads().length },
  [`POST ${UNIT}/reviews/:threadId/messages`]: {
    url: `${EPISODE}/reviews/kept-thread/messages`, body: () => ({ author: "operator", body: "And here." }), status: 201,
    done: () => 0, // counted in the thread the case opens
  },
  [`POST ${UNIT}/stages/:stage/execute`]: { url: `${EPISODE}/stages/illustrations/execute`, body: () => ({ rerun: true }), status: 200, done: () => journal("stage-leased") },
  [`POST ${UNIT}/execute`]: { url: `${EPISODE}/execute`, body: () => ({}), status: 200, done: () => journal("stage-leased") },
  [`POST ${UNIT}/tool-runs`]: { url: `${EPISODE}/tool-runs`, body: () => ({ tool: "pva_generate_image", params: { prompt: "a boat" } }), status: 202, done: () => events.filter((event) => event.type === "tool-run.started").length },
  "POST /api/films/:film/units/:scene/:shot/cut/render": { url: `${SKY}/cut/render`, body: () => ({ quality: "preview", force: true }), status: 202, done: () => events.filter((event) => event.type === "render.started").length },
  [`POST ${UNIT}/cut/render`]: { url: `${EPISODE}/cut/render`, body: () => ({ quality: "preview", force: true }), status: 202, done: () => events.filter((event) => event.type === "render.started").length },
  [`POST ${CHANNELS}/music/render`]: { url: "/api/channels/kitchen/music/render", body: () => ({ path: "music/a.strudel", cycles: 1 }), status: 200, done: () => music.made },
  [`POST ${CHANNELS}/series/:series/music/render`]: { url: "/api/channels/kitchen/series/basics/music/render", body: () => ({ path: "music/a.strudel", cycles: 1 }), status: 200, done: () => music.made },
  [`POST ${UNIT}/music/render`]: { url: `${EPISODE}/music/render`, body: () => ({ path: "music/a.strudel", cycles: 1 }), status: 200, done: () => music.made },
  "POST /api/films/:film/footage": { url: "/api/films/tide/footage", body: () => ({ files: [clip] }), status: 201, done: () => readdirSync(join(library, "tide", "footage", "media")).length, ffmpeg: true },
  [`POST ${UNIT}/footage`]: { url: `${EPISODE}/footage`, body: () => ({ files: [clip] }), status: 201, done: () => readdirSync(join(episode, "footage", "media")).length, ffmpeg: true },
};

describe("every route where a repeat is a second piece of work takes a key", () => {
  it("each is in the contract's list, and has its case here", () => {
    // Those that make a unit have theirs in unit-making-keys.test.ts.
    expect([...Object.keys(WORK), ...UNIT_MAKING_ROUTES].sort()).toEqual([...REQUEST_KEY_ROUTES].sort());
    const served = one.gateway.routes.map(({ method, url }) => `${method} ${url}`);
    for (const route of REQUEST_KEY_ROUTES) expect(served).toContain(route);
  });

  it("every other route that is posted to is left out by name, with why", async () => {
    const { LEFT_OUT } = await import("../src/requests/keys.js");
    const posts = one.gateway.routes.filter(({ method }) => method === "POST").map(({ method, url }) => `${method} ${url}`);
    expect([...REQUEST_KEY_ROUTES, ...Object.keys(LEFT_OUT)].sort()).toEqual([...new Set(posts)].sort());
    for (const why of Object.values(LEFT_OUT)) expect(why.length).toBeGreaterThan(10);
  });

  for (const [route, { url, body, status, done, ffmpeg }] of Object.entries(WORK)) {
    it.skipIf(ffmpeg && !hasFfmpeg)(`${route}: the second request gets the first's answer and starts nothing`, { timeout: 60_000 }, async () => {
      const thread = route.includes(":threadId") ? `${(await post(`${EPISODE}/reviews`, { anchor: "kept-thread", body: "Here." })).json.id}.json` : "";
      const at = url.replace("kept-thread", thread.replace(/\.json$/, ""));
      const count = route.includes(":threadId") ? () => JSON.parse(readFileSync(join(episode, "reviews", thread), "utf-8")).messages.length as number : done;
      const key = newRequestKey();
      const first = await post(at, body(), { key });
      expect([first.status, first.replayed], first.text).toEqual([status, null]);
      // A turn reaches the scripted agent after the answer.
      const worked = await vi.waitFor(() => {
        const now = count();
        expect(now).toBeGreaterThan(0);
        return now;
      });
      const second = await post(at, body(), { key });
      expect([second.status, second.text, second.replayed]).toEqual([status, first.text, "true"]);
      // What it was to start was noted before it did: a failure that comes after keeps the key.
      const dir = join(library, url.startsWith("/api/films/tide/units") ? "tide/scenes/010-shore/shots/010-sky" : url.startsWith("/api/films") ? "tide" : url.startsWith(EPISODE) ? "kitchen/series/basics/episodes/ep-one" : url.includes("/series/") ? "kitchen/series/basics" : "kitchen");
      expect(keysAt(dir).map((name) => JSON.parse(readFileSync(join(dir, ".requests", name), "utf-8"))).filter((kept) => kept.route === route).every((kept) => kept.begins === true)).toBe(true);
      expect(second.headers.get("content-type")).toBe(first.headers.get("content-type"));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(count()).toBe(worked);
    });
  }
});

/** Once the gateway has said that a run ended: by its event, however long the machine takes. */
const ended = (id: string) => vi.waitFor(() => expect(events.some((event) => /^tool-run\.(completed|failed)$/.test(event.type) && event.data.run === id)).toBe(true), { timeout: 50_000 });
/** Ask a run to stop, and wait for its end. */
async function stop(url: string, id: string): Promise<void> {
  await fetch(`${one.base}${url}/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${one.operator}` } });
  await ended(id);
}

describe("one key, one piece of work", () => {
  const render = `${EPISODE}/music/render`;
  const piece = (cycles = 1) => ({ path: "music/a.strudel", cycles });

  it("requests at once start one, and each gets its answer", async () => {
    const [key, before] = [newRequestKey(), received.length];
    const sent = await Promise.all(Array.from({ length: 8 }, () => post(`${EPISODE}/agent/messages`, { text: "Once." }, { key })));
    expect(new Set(sent.map(({ status, text }) => `${status} ${text}`)).size).toBe(1);
    expect(sent[0]!.status).toBe(202);
    expect(sent.filter(({ replayed }) => replayed === "true")).toHaveLength(7);
    await vi.waitFor(() => expect(received.length).toBe(before + 1));

    const [other, made] = [newRequestKey(), music.made];
    const rendered = await Promise.all(Array.from({ length: 8 }, () => post(render, piece(), { key: other })));
    expect(rendered.map(({ status }) => status)).toEqual(Array(8).fill(200));
    expect(new Set(rendered.map(({ text }) => text)).size).toBe(1);
    expect(music.made).toBe(made + 1);
  });

  it("a request whose connection is cut before its answer, sent again: the work is done once, and its answer given", async () => {
    const letGo = held();
    const [key, before] = [newRequestKey(), music.made];
    const { hostname, port } = new URL(one.base);
    const body = JSON.stringify(piece());
    const socket = connect(Number(port), hostname);
    socket.write(`POST ${render} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nAuthorization: Bearer ${one.operator}\r\nContent-Type: application/json\r\n${REQUEST_KEY_HEADER}: ${key}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    await vi.waitFor(() => expect(music.made).toBe(before + 1));
    socket.destroy();
    const again = post(render, piece(), { key });
    await new Promise((resolve) => setTimeout(resolve, 50));
    letGo();
    const answered = await again;
    expect([answered.status, answered.json.record.n, answered.replayed]).toEqual([200, before + 1, "true"]);
    expect(music.made).toBe(before + 1);
    // And once more, long after.
    expect((await post(render, piece(), { key })).text).toBe(answered.text);
    expect(music.made).toBe(before + 1);
  });

  it("a request without a key is not told from another, and nothing is kept of it", async () => {
    const before = music.made;
    const kept = keysAt(episode).length;
    const answers = [await post(render, piece()), await post(render, piece())];
    expect(answers.map(({ status, replayed }) => [status, replayed])).toEqual([[200, null], [200, null]]);
    expect(music.made).toBe(before + 2);
    expect(keysAt(episode)).toHaveLength(kept);
    await post("/api/channels/kitchen/series/basics/episodes/ep-two/reviews", { anchor: "a", body: "b" });
    expect(existsSync(join(library, "kitchen/series/basics/episodes/ep-two/.requests"))).toBe(false);
  });

  it("a key sent with another body, unit or route is refused, and starts nothing", async () => {
    const [key, before] = [newRequestKey(), music.made];
    expect((await post(render, piece(), { key })).status).toBe(200);
    // The same body, its fields in another order, is the same body.
    expect((await post(render, { cycles: 1, path: "music/a.strudel" }, { key })).replayed).toBe("true");
    for (const [url, body] of [[render, piece(2)], [`${EPISODE}/agent/messages`, piece()]] as const) {
      const refused = await post(url, body, { key });
      expect([refused.status, refused.json.error, refused.replayed], url).toEqual([422, "REQUEST_KEY_REUSED", null]);
      refusal(refused.json);
    }
    expect(music.made).toBe(before + 1);
    // Another unit keeps its own.
    expect((await post(`${OTHER}/music/render`, piece(), { key })).replayed).toBeNull();
    // While the first is at work, too.
    const letGo = held();
    const slow = newRequestKey();
    const first = post(render, piece(), { key: slow });
    await vi.waitFor(() => expect(music.made).toBe(before + 3));
    expect((await post(render, piece(3), { key: slow })).json.error).toBe("REQUEST_KEY_REUSED");
    letGo();
    expect((await first).status).toBe(200);
  });

  it("a key is its credential's: the agent's token is not answered with what the operator was", async () => {
    const key = newRequestKey();
    const body = { tool: "pva_generate_image", params: { prompt: "a pier" } };
    expect((await post(`${EPISODE}/tool-runs`, body, { key })).status).toBe(202);
    const asked = await post(`${EPISODE}/tool-runs`, body, { key, as: "agent" });
    expect([asked.status, asked.json.error, asked.replayed]).toEqual([403, "OPERATOR_REQUIRED", null]);
  });

  it("a refusal that started nothing lets the key go, and a new one does the work; a failure after the work began keeps it", async () => {
    const [key, bare] = [newRequestKey(), "/api/films/tide/units/010-shore/020-bare"];
    const folder = join(library, "tide/scenes/010-shore/shots/020-bare");
    expect((await post(`${bare}/cut/render`, { quality: "preview" }, { key })).json).toMatchObject({ error: "no-cut", details: { requestKey: "freed" } });
    expect(keysAt(folder)).toHaveLength(1); // that it was let go
    editCut(library, shotUnit("tide", "010-shore", "020-bare"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }]);
    await vi.waitFor(() => expect(events.filter((event) => /^render\.(completed|failed)$/.test(event.type)).length).toBe(WORK["POST /api/films/:film/units/:scene/:shot/cut/render"]!.done()), { timeout: 30_000 });
    expect((await post(`${bare}/cut/render`, { quality: "preview" }, { key })).json.error).toBe("REQUEST_KEY_LET_GO");
    expect((await post(`${bare}/cut/render`, { quality: "preview" }, { key: newRequestKey() })).status).toBe(202);

    music.fails = { code: "render-failed", message: "the browser closed" };
    const [broken, before] = [newRequestKey(), music.made];
    const failed = await post(render, piece(), { key: broken });
    expect([failed.status, failed.json.error]).toEqual([500, "render-failed"]);
    music.fails = null;
    const again = await post(render, piece(), { key: broken });
    // The same body to the letter: its correlation id is the one the log has the failure under.
    expect([again.status, again.text, again.replayed]).toEqual([500, failed.text, "true"]);
    expect(music.made).toBe(before + 1);
  });

  it("a message the agent did not take is in the conversation once, however often it is sent", async () => {
    refusing = "no room";
    const [key, text] = [newRequestKey(), "Not taken."];
    const first = await post(`${EPISODE}/agent/messages`, { text }, { key });
    refusing = null;
    const second = await post(`${EPISODE}/agent/messages`, { text }, { key });
    expect([first.status, second.status, second.text]).toEqual([502, 502, first.text]);
    expect(readFileSync(join(episode, "journal", "agent-session.jsonl"), "utf-8").split(text)).toHaveLength(2);
  });

  it("footage that came in part is not brought again", { skip: !hasFfmpeg, timeout: 30_000 }, async () => {
    const key = newRequestKey();
    const body = { files: [clip, join(dir, "gone.mp4")] };
    const url = `${OTHER}/footage`;
    const first = await post(url, body, { key });
    expect([first.status, first.json.error]).toEqual([404, "missing-file"]);
    expect((await post(url, body, { key })).replayed).toBe("true");
  });

  it("a failure before anything was started lets the key go: mended, the same request works with a new one", async () => {
    const thread = (await post(`${EPISODE}/reviews`, { anchor: "torn", body: "Here." })).json.id as string;
    const file = join(episode, "reviews", `${thread}.json`);
    const whole = readFileSync(file, "utf-8");
    writeFileSync(file, "{torn");
    const [key, url, body] = [newRequestKey(), `${EPISODE}/reviews/${thread}/messages`, { author: "operator", body: "And here." }];
    expect((await post(url, body, { key })).status).toBe(500);
    writeFileSync(file, whole);
    expect((await post(url, body, { key })).json.error).toBe("REQUEST_KEY_LET_GO");
    const next = newRequestKey();
    const mended = await post(url, body, { key: next });
    expect([mended.status, mended.replayed]).toEqual([201, null]);
    expect((await post(url, body, { key: next })).replayed).toBe("true");
    expect(JSON.parse(readFileSync(file, "utf-8")).messages).toHaveLength(2);
  });

  it("an answer too large to keep: the key keeps that the work was done and where to read it, and starts nothing", async () => {
    const [key, body, before] = [newRequestKey(), { anchor: "long", body: "x".repeat(900_000) }, threads().length];
    const first = await post(`${EPISODE}/reviews`, body, { key });
    expect(first.status).toBe(201);
    expect(threads()).toHaveLength(before + 1);
    const again = await post(`${EPISODE}/reviews`, body, { key });
    expect([again.status, again.json.error]).toEqual([409, "REQUEST_KEY_ANSWER_NOT_KEPT"]);
    expect(again.json.details).toMatchObject({ status: 201, read: `${EPISODE}/reviews` });
    refusal(again.json);
    expect(threads()).toHaveLength(before + 1);
    for (const name of keysAt(episode)) expect(statSync(join(episode, ".requests", name)).size).toBeLessThan(300 * 1024);
  });

  it("a level's kept answers have a bound together: the oldest lose their body, never their key", { timeout: 60_000 }, async () => {
    const unit = join(library, "kitchen/series/heavy/episodes/ep");
    mkdirSync(unit, { recursive: true });
    const url = "/api/channels/kitchen/series/heavy/episodes/ep/reviews";
    const body = (i: number) => ({ anchor: `n${i}`, body: "x".repeat(200_000) });
    const keys = Array.from({ length: 100 }, () => newRequestKey());
    const made = [];
    for (const [i, key] of keys.entries()) made.push(await post(url, body(i), { key }));
    const total = () => keysAt(unit).reduce((sum, name) => sum + statSync(join(unit, ".requests", name)).size, 0);
    await vi.waitFor(() => expect(total()).toBeLessThanOrEqual(16 * 1024 * 1024));
    expect(keysAt(unit).filter((name) => name.endsWith(".json") && !name.startsWith("."))).toHaveLength(100);
    expect(await post(url, body(0), { key: keys[0]! })).toMatchObject({ status: 409, json: { error: "REQUEST_KEY_ANSWER_NOT_KEPT", details: { status: 201, requestKey: "kept" } } });
    expect(await post(url, body(99), { key: keys[99]! })).toMatchObject({ status: 201, text: made[99]!.text, replayed: "true" });
    expect(readdirSync(join(unit, "reviews"))).toHaveLength(100);
  });

  it("a run that generates an asset: requests at once are one run, one start and one end in the journal, one generation and one spend", async () => {
    const [key, body] = [newRequestKey(), { tool: "pva_generate_image", params: { prompt: "a gull", sceneId: "gull" } }];
    const lines = (type: string) => (parseJournal(readFileSync(join(episode, JOURNAL_RELATIVE_PATH), "utf-8")) as unknown as { type: string; data: Record<string, unknown> }[]).filter((event) => event.type === type);
    const spent = () => lines("spend-reserved").length;
    const before = [lines("tool-run-started").length, lines("tool-run").length, spent()];
    const sent = await Promise.all(Array.from({ length: 8 }, () => post(`${EPISODE}/tool-runs`, body, { key })));
    expect(sent.map(({ status }) => status)).toEqual(Array(8).fill(202));
    expect(new Set(sent.map(({ text }) => text)).size).toBe(1);
    const id = sent[0]!.json.id as string;
    await ended(id);
    // Long after it ended, too.
    expect((await post(`${EPISODE}/tool-runs`, body, { key })).text).toBe(sent[0]!.text);
    expect([lines("tool-run-started").length, lines("tool-run").length, spent()]).toEqual(before.map((count) => count + 1));
    const listed = await (await fetch(`${one.base}${EPISODE}/generations`, { headers: { authorization: `Bearer ${one.operator}` } })).json() as { generations: { run: string | null }[] };
    expect(listed.generations.filter(({ run }) => run === id)).toHaveLength(1);
  });

  it("a run refused beside another lets its key go, and its request starts one with a new key once the other has ended", async () => {
    const [url, body] = ["/api/channels/tide/series/010-shore/episodes/010-sky/tool-runs", { tool: "pva_render_cut", params: { deaf: true } }];
    const [first, second] = [await post(url, body, { key: newRequestKey() }), newRequestKey()];
    expect(first.status).toBe(202);
    const refused = await post(url, body, { key: second });
    expect([refused.status, refused.json.error, refused.json.retryable, refused.json.details.requestKey]).toEqual([409, "TOOL_RUNNING", true, "freed"]);
    await stop(url, first.json.id);
    expect((await post(url, body, { key: second })).json.error).toBe("REQUEST_KEY_LET_GO");
    const third = newRequestKey();
    const started = await post(url, body, { key: third });
    expect([started.status, started.replayed]).toEqual([202, null]);
    await stop(url, started.json.id);
    expect((await post(url, body, { key: third })).text).toBe(started.text);
  });

  it("a run refused because as many are at work as may be lets its key go, and a new key starts it later, once", { timeout: 60_000 }, async () => {
    const url = `${EPISODE}/tool-runs`;
    const picture = (sceneId: string) => ({ tool: "pva_generate_image", params: { prompt: "a buoy", sceneId, holds: true } });
    const held: string[] = [];
    for (const scene of ["b1", "b2", "b3", "b4"]) {
      const begun = await post(url, picture(scene), { key: newRequestKey() });
      expect(begun.status, begun.text).toBe(202);
      held.push(begun.json.id);
    }
    const [full, key, before] = [newRequestKey(), newRequestKey(), journal("tool-run-started")];
    const refused = await post(url, picture("b5"), { key: full });
    expect([refused.status, refused.json.error, refused.json.retryable, refused.json.details.requestKey, refused.replayed]).toEqual([409, "TOO_MANY_RUNS", true, "freed", null]);
    expect(journal("tool-run-started")).toBe(before);
    await stop(url, held.shift()!);
    expect((await post(url, picture("b5"), { key: full })).json.error).toBe("REQUEST_KEY_LET_GO");
    const later = await Promise.all(Array.from({ length: 4 }, () => post(url, picture("b5"), { key })));
    expect(later.map(({ status }) => status)).toEqual([202, 202, 202, 202]);
    expect(new Set(later.map(({ text }) => text)).size).toBe(1);
    for (const id of [...held, later[0]!.json.id as string]) await stop(url, id);
    expect((await post(url, picture("b5"), { key })).text).toBe(later[0]!.text);
    expect(journal("tool-run-started")).toBe(before + 1);
  });

  it("pva_probe_media run by a person with a key: one run, one line in the journal, and the same answer again", async () => {
    const [key, before, body] = [newRequestKey(), journal("tool-run"), { tool: "pva_probe_media", params: { assetPath: "assets/images/s1.png" } }];
    const first = await post(`${EPISODE}/tool-runs`, body, { key });
    expect([first.status, first.json.state, first.replayed], first.text).toEqual([200, "completed", null]);
    await ended(first.json.id);
    const second = await post(`${EPISODE}/tool-runs`, body, { key });
    expect([second.status, second.text, second.replayed]).toEqual([200, first.text, "true"]);
    expect(journal("tool-run")).toBe(before + 1);
  });

  it("a tool that only reads is run once too, and has one line in the journal", async () => {
    const [key, before] = [newRequestKey(), journal("tool-run")];
    const [first, second] = [await post(`${EPISODE}/tool-runs`, { tool: "pva_voices" }, { key }), await post(`${EPISODE}/tool-runs`, { tool: "pva_voices" }, { key })];
    expect([first.status, second.status, second.text, second.replayed]).toEqual([200, 200, first.text, "true"]);
    expect(journal("tool-run")).toBe(before + 1);
  });

  it("a page of another origin may send the key and read that an answer is a repeat", async () => {
    const origin = "tauri://localhost";
    const asked = await fetch(one.base + render, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "idempotency-key" } });
    expect(asked.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("idempotency-key");
    const key = newRequestKey();
    await post(render, piece(), { key, headers: { origin } });
    const again = await post(render, piece(), { key, headers: { origin } });
    expect(again.headers.get("access-control-expose-headers")).toContain(REPLAYED_HEADER);
    expect(again.headers.get("access-control-expose-headers")).toContain("X-Content-Revision");
  });
});

describe("the key is a client's text", () => {
  it("one that is not of its shape is refused, said nowhere, and starts nothing", async () => {
    const before = music.made;
    for (const key of ["short", "k".repeat(129), "../../../../../etc/passwd", "a key with spaces in it", "\"2f0f3c1e-8a4b-4f0e-9d62\"", ""]) {
      const refused = await post(`${EPISODE}/music/render`, { path: "music/a.strudel", cycles: 1 }, { key });
      expect([refused.status, refused.json.error], key).toEqual([400, "REQUEST_KEY_MALFORMED"]);
      refusal(refused.json);
    }
    expect(music.made).toBe(before);
  });

  it("is on the disk only as its hash", async () => {
    const key = newRequestKey();
    await post(`${EPISODE}/music/render`, { path: "music/a.strudel", cycles: 1 }, { key });
    for (const name of keysAt(episode)) {
      expect(name).toMatch(/^[0-9a-f]{64}\.json$/);
      expect(readFileSync(join(episode, ".requests", name), "utf-8")).not.toContain(key);
    }
  });
});

describe("where the keys are kept", () => {
  it("they are the engine's: no route of the level's files lists or changes them", async () => {
    await post(`${EPISODE}/music/render`, { path: "music/a.strudel", cycles: 1 }, { key: newRequestKey() });
    const listed = await fetch(`${one.base}${EPISODE}/files?recursive=true`, { headers: { authorization: `Bearer ${one.operator}` } });
    expect(await listed.text()).not.toContain(".requests");
    const written = await post(`${EPISODE}/files`, { path: `.requests/${"0".repeat(64)}.json`, content: "{}" });
    expect([written.status, written.json.error, written.json.details.record]).toEqual([403, "ENGINE_RECORD", "requests"]);
  });

  it("no route that reads reaches them, with either credential, by their place or through a link", async () => {
    const key = newRequestKey();
    await post(`${EPISODE}/tool-runs`, { tool: "pva_voices" }, { key });
    const name = keysAt(episode).find((each) => each.endsWith(".json"))!;
    symlinkSync(join(episode, ".requests"), join(episode, "notes-link"));
    symlinkSync(join(episode, ".requests", name), join(episode, "note.json"));
    try {
      const places = [`.requests/${name}`, ".requests", `./assets/../.requests/${name}`, `.Requests/${name}`, "notes-link", `notes-link/${name}`, "note.json"];
      const levels = [[EPISODE, ""], ["/api/channels/kitchen/series/basics", "episodes/ep-one/"], ["/api/channels/kitchen", "series/basics/episodes/ep-one/"]] as const;
      // Every route served that takes a path, whether in its address or its query, so that one added is asked too.
      const wild = one.gateway.routes.filter(({ method, url }) => method === "GET" && url.endsWith("/*"));
      const asked: string[] = [];
      for (const place of places) {
        const encoded = place.split("/").map(encodeURIComponent).join("/");
        for (const [level, below] of levels) {
          const depth = level.split("/").length;
          for (const { url } of wild.filter(({ url }) => url.startsWith("/api/") && url.split("/").length === depth + 2)) asked.push(`${level}/${url.split("/").at(-2)}/${below}${encoded}`);
          asked.push(`${level}/files?path=${encodeURIComponent(below + place)}`, `${level}/files?recursive=true&showIgnored=true&path=${encodeURIComponent(below + place)}`);
          asked.push(`${level}/revisions?path=${encodeURIComponent(below + place)}`, `${level}/music?within=${encodeURIComponent(below + place)}`);
        }
        asked.push(`/library/kitchen/series/basics/episodes/ep-one/${encoded}`);
      }
      expect(asked.length).toBeGreaterThan(100);
      for (const url of asked) for (const credential of [one.operator, one.token]) {
        const answer = await fetch(one.base + url, { headers: { authorization: `Bearer ${credential}` } });
        const text = await answer.text();
        // On a disk that tells case apart, `.Requests` is another folder, and is not there.
        expect(answer.status, `${url}: ${text}`).toBeGreaterThanOrEqual(400);
        expect(text, url).not.toMatch(/takenAt|"answer"/);
      }
      const listed = await (await fetch(`${one.base}${EPISODE}/files?recursive=true&showIgnored=true`, { headers: { authorization: `Bearer ${one.operator}` } })).text();
      expect(listed).not.toContain(name.slice(0, 64) + ".json");
      for (const [from, to] of [[".requests", "kept"], [`.requests/${name}`, "kept.json"]]) {
        expect((await post(`${EPISODE}/move`, { from, to })).status).toBe(403);
      }
    } finally {
      rmSync(join(episode, "notes-link"));
      rmSync(join(episode, "note.json"));
    }
  });

  it("the listing of a unit's generations shows and reads nothing of them, named in a prompt's path or through a link", async () => {
    const said = async (folder: string) => {
      const ref = { channel: "kitchen", series: "listed", episode: folder.replace(".", "") };
      const unit = join(library, "kitchen/series/listed/episodes", ref.episode);
      mkdirSync(join(unit, folder), { recursive: true });
      const kept = JSON.stringify({ scenes: [{ sceneId: "s1", prompt: "KEPT-ANSWER" }], answer: "KEPT-ANSWER" });
      const file = `${folder}/${"0".repeat(64)}.json`;
      writeFileSync(join(unit, file), kept);
      writeFileSync(join(unit, folder, "shown.mp4"), "KEPT-ANSWER");
      for (const [link, to] of [["prompts/assets/images/s1.txt", file], ["artifacts/art-direction.json", file], ["assets/clips", folder]]) {
        mkdirSync(join(unit, link!, ".."), { recursive: true });
        symlinkSync(join(unit, to!), join(unit, link!));
      }
      const sha256 = createHash("sha256").update(kept).digest("hex");
      for (const [n, path] of [file, "prompts/assets/images/s1.txt"].entries()) {
        const written = await journalChange(library, ref, {
          type: "tool-run",
          data: {
            tool: "pva_generate_image", origin: "agent", outcome: "completed", correlationId: `run_01KCAW2Q000000000000000${n}G1`, params: { sceneId: "s1" },
            left: [{ at: "$.prompt", bytes: kept.length, sha256, path }], assets: [{ asset: "assets/images/s1", kind: "image", prompt: { path, revision: sha256.slice(0, 16), written: false } }],
          },
        } as Parameters<typeof journalChange>[2], { correlationId: `run_01KCAW2Q000000000000000${n}G1` });
        expect(written).toBe(true);
      }
      const ask = async (query: string) => {
        const answer = await fetch(`${one.base}/api/channels/kitchen/series/listed/episodes/${ref.episode}/generations${query}`, { headers: { authorization: `Bearer ${one.operator}` } });
        expect(answer.status).toBe(200);
        return await answer.json() as Generations;
      };
      return { all: await ask(""), clips: await ask(`?asset=${encodeURIComponent("assets/clips/shown")}`) };
    };
    // The same unit with the same links into a folder of its own: there each is read, so the test would see it.
    const open = await said("notes");
    expect(open.all.generations).toHaveLength(2);
    for (const { prompt, paramsLeftOut } of open.all.generations) expect([prompt!.text, paramsLeftOut[0]!.available]).toEqual([expect.stringContaining("KEPT-ANSWER"), true]);
    expect(open.all.assets[0]!.prompt!.text).toContain("KEPT-ANSWER");
    expect(open.all.assets[0]!.plan).toMatchObject({ path: "artifacts/art-direction.json", text: "KEPT-ANSWER" });
    expect(open.clips.assets[0]!.files).toEqual(["assets/clips/shown.mp4"]);

    const shut = await said(".requests");
    expect(shut.all.generations).toHaveLength(2);
    for (const { prompt, paramsLeftOut } of shut.all.generations) expect([prompt!.text, prompt!.available, paramsLeftOut[0]!.available]).toEqual([null, false, false]);
    expect(shut.all.assets[0]).toMatchObject({ prompt: null, plan: null });
    expect(shut.clips.assets[0]!.files).toEqual([]);
    expect(JSON.stringify(shut)).not.toContain("KEPT-ANSWER");
  });

  it("a link there is refused, and nothing is started, written or read through it", async () => {
    const outside = mkdtempSync(join(dir, "outside-"));
    writeFileSync(join(outside, "theirs.txt"), "theirs");
    const folder = join(library, "kitchen/series/linked/episodes/ep");
    mkdirSync(folder, { recursive: true });
    const url = "/api/channels/kitchen/series/linked/episodes/ep/music/render";
    const [key, before] = [newRequestKey(), music.made];
    symlinkSync(outside, join(folder, ".requests"));
    const refused = await post(url, { path: "a", cycles: 1 }, { key });
    expect([refused.status, refused.json.error]).toEqual([409, "ENGINE_FOLDER"]);
    expect(readdirSync(outside)).toEqual(["theirs.txt"]);
    expect(music.made).toBe(before);
    // A key's own file that is a link, too.
    rmSync(join(folder, ".requests"));
    expect((await post(url, { path: "a", cycles: 1 }, { key })).status).toBe(200);
    const file = join(folder, ".requests", keysAt(folder)[0]!);
    writeFileSync(join(outside, "answer.json"), readFileSync(file, "utf-8").replace("assets/music", "elsewhere"));
    rmSync(file);
    symlinkSync(join(outside, "answer.json"), file);
    const linked = await post(url, { path: "a", cycles: 1 }, { key });
    expect([linked.status, linked.json.error]).toEqual([409, "ENGINE_FOLDER"]);
    expect(music.made).toBe(before + 1);
  });

  it("a record that cannot be read answers for no request, and lets none start again", async () => {
    const [key, before] = [newRequestKey(), music.made];
    const folder = join(library, "kitchen/series/torn/episodes/ep");
    mkdirSync(folder, { recursive: true });
    const url = "/api/channels/kitchen/series/torn/episodes/ep/music/render";
    await post(url, { path: "a", cycles: 1 }, { key });
    for (const text of ["", "{\"requ", "null", "{\"request\":1}"]) {
      writeFileSync(join(folder, ".requests", keysAt(folder)[0]!), text);
      const refused = await post(url, { path: "a", cycles: 1 }, { key });
      expect([refused.status, refused.json.error], text).toEqual([409, "REQUEST_KEY_UNANSWERED"]);
      refusal(refused.json);
    }
    expect(music.made).toBe(before + 1);
  });

  it("another gateway on the library starts nothing with a key at work, says so, and gives the answer once there is one", { timeout: 60_000 }, async () => {
    const two = await open();
    try {
      const letGo = held();
      const [key, before] = [newRequestKey(), music.made];
      const url = `${EPISODE}/music/render`;
      const body = { path: "music/b.strudel", cycles: 1 };
      const first = post(url, body, { key });
      await vi.waitFor(() => expect(music.made).toBe(before + 1));
      const refused = await post(url, body, { key, to: two });
      // Its owner is alive: told to wait, never to send a new key.
      expect([refused.status, refused.json.error, refused.json.retryable, typeof refused.json.details.takenAt]).toEqual([409, "REQUEST_KEY_AT_WORK", true, "string"]);
      expect(refused.json.details.requestKey).toBe("kept");
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(refused.json.message).not.toMatch(/new key/);
      refusal(refused.json);
      letGo();
      const answer = await first;
      const again = await post(url, body, { key, to: two });
      expect([again.status, again.text, again.replayed]).toEqual([200, answer.text, "true"]);
      expect(music.made).toBe(before + 1);
    } finally {
      await two.gateway.stop();
    }
  });

  it("a gateway killed at work: started again, it says what each key had started, and starts neither", { timeout: 60_000 }, async () => {
    const at = mkdtempSync(join(dir, "killed-"));
    const unit = join(at, "library", "kitchen", "series", "basics", "episodes", "ep-one");
    mkdirSync(unit, { recursive: true });
    mkdirSync(join(at, "keys"));
    const start = async () => {
      const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./support/hanging-gateway.ts", import.meta.url)), at], { stdio: ["ignore", "pipe", "inherit"], env: { PATH: process.env.PATH, HOME: at } });
      let said = "";
      child.stdout.on("data", (text) => { said += String(text); });
      const base = await vi.waitFor(() => /gateway at (\S+)/.exec(said)![1]!, { timeout: 40_000 });
      const operator = readFileSync(join(at, "keys", "operator-key"), "utf-8").trim();
      return { child, to: { base, operator } as Running };
    };
    const kill = (child: ChildProcess) => new Promise((resolve) => { child.once("exit", resolve); child.kill("SIGKILL"); });
    const [message, run] = [newRequestKey(), newRequestKey()];
    const send = (to: Running) => [
      post(`${EPISODE}/agent/messages`, { text: "In flight." }, { key: message, to }),
      post(`${EPISODE}/tool-runs`, { tool: "pva_voices" }, { key: run, to }),
    ] as const;

    const first = await start();
    const cut = Promise.allSettled(send(first.to));
    // Each has noted what it started.
    await vi.waitFor(() => expect(keysAt(unit).filter((name) => name.endsWith(".json") && !name.startsWith(".")).map((name) => JSON.parse(readFileSync(join(unit, ".requests", name), "utf-8")).started.length)).toEqual([1, 1]), { timeout: 20_000 });
    // Each was noted before its work began, so no moment is left in which it began unnoted.
    await vi.waitFor(() => expect(readFileSync(join(at, "began.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).map(({ who, noted }) => noted.includes(who === "tool" ? "run" : "message"))).toEqual([true, true]), { timeout: 20_000 });
    await kill(first.child);
    expect((await cut).map(({ status }) => status)).toEqual(["rejected", "rejected"]);

    const second = await start();
    try {
      const [said, ran] = await Promise.all(send(second.to));
      for (const { status, json } of [said, ran]) {
        expect([status, json.error]).toEqual([409, "REQUEST_KEY_UNANSWERED"]);
        refusal(json);
        // It may have paid: no word of a new key without saying so.
        expect([json.details.work, json.details.requestKey]).toEqual(["not-known", "kept"]);
        expect(json.message).toMatch(/new key.*(twice|again)/);
        expect(json.message).toMatch(/pay/);
      }
      const entries = readFileSync(join(unit, "journal", "agent-session.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line));
      expect(entries.map(({ kind }) => kind)).toEqual(["person"]);
      expect(said.json.details.started).toEqual([{ what: "message", id: entries[0].id, state: "not-known" }]);
      expect(ran.json.details.started).toEqual([{ what: "run", id: expect.stringMatching(/^run_/), state: "not-known" }]);
      const runs = await fetch(`${second.to.base}${EPISODE}/tool-runs`, { headers: { authorization: `Bearer ${second.to.operator}` } });
      expect(await runs.json()).toEqual({ runs: [] });
    } finally {
      await kill(second.child);
    }
  });

  it("what a request with no answer had started is said as the unit's records have it", async () => {
    /** Take away the answer of a key, as a gateway killed before it wrote one leaves it. */
    const unanswered = async (url: string, body: unknown) => {
      const [key, before] = [newRequestKey(), new Set(keysAt(episode))];
      const first = await post(url, body, { key });
      const file = join(episode, ".requests", keysAt(episode).find((name) => !before.has(name))!);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), answer: null, by: { host: hostname(), pid: process.pid, id: "gone" } }));
      return { first, file, ask: async () => (await post(url, body, { key })).json.details.started };
    };
    const attempts = journal("stage-leased");
    const stage = await unanswered(`${EPISODE}/stages/illustrations/execute`, { rerun: true });
    expect(journal("stage-leased")).toBe(attempts + 1);
    expect(await stage.ask()).toEqual([{ what: "stage", id: "illustrations", attempt: expect.any(String), state: "completed" }]);
    const run = await unanswered(`${EPISODE}/tool-runs`, { tool: "pva_edit_audio" });
    await vi.waitFor(async () => expect(await run.ask()).toEqual([{ what: "run", id: run.first.json.id, state: "failed" }]));
    const message = await unanswered(`${EPISODE}/agent/messages`, { text: "Ended." });
    await vi.waitFor(async () => expect(await message.ask()).toEqual([{ what: "message", id: message.first.json.entry.id, state: "completed" }]));
    refusing = "no room";
    const refused = await unanswered(`${EPISODE}/agent/messages`, { text: "Refused." });
    expect(await refused.ask()).toEqual([{ what: "message", id: refused.first.json.entry.id, state: "failed" }]);
    expect(journal("stage-leased")).toBe(attempts + 1);
  });

  it("sent again once the unit's journal was set aside, a request starts nothing and spends nothing: it is given its answer, or told that what became of it is not known here", { timeout: 60_000 }, async () => {
    const unit = join(library, "kitchen/series/basics/episodes/ep-aside"), ref = { ...REF, episode: "ep-aside" };
    mkdirSync(join(unit, "journal"), { recursive: true });
    const url = "/api/channels/kitchen/series/basics/episodes/ep-aside/tool-runs", body = { tool: "pva_generate_image", params: { prompt: "a tern", sceneId: "tern" } };
    const journals = () => readdirSync(join(unit, "journal")).filter((name) => /^events.*\.jsonl$/.test(name)).map((name) => parseJournal(readFileSync(join(unit, "journal", name), "utf-8")));
    /** Of one kind, in the journal in use and in those set aside. */
    const all = (type: string) => new Set(journals().flat().filter((event) => event.type === type).map(({ id }) => id)).size;
    const [answered, cut] = [newRequestKey(), newRequestKey()], ids: string[] = [], texts: string[] = [];
    for (const key of [answered, cut]) {
      const before = new Set(keysAt(unit));
      const first = await post(url, body, { key });
      expect(first.status, first.text).toBe(202);
      await ended(first.json.id);
      ids.push(first.json.id);
      texts.push(first.text);
      if (key === answered) continue;
      const file = join(unit, ".requests", keysAt(unit).find((name) => !before.has(name))!);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), answer: null, by: { host: hostname(), pid: process.pid, id: "gone" } }));
    }
    // A stage's request, cut short before it was answered: no line in force says what it had begun.
    const [staged, earlier] = [newRequestKey(), new Set(keysAt(unit))], stageUrl = url.replace("tool-runs", "stages/brief/execute");
    await post(stageUrl, {}, { key: staged });
    const stageFile = join(unit, ".requests", keysAt(unit).find((name) => !earlier.has(name))!);
    writeFileSync(stageFile, JSON.stringify({ ...JSON.parse(readFileSync(stageFile, "utf-8")), answer: null, done: null, started: [{ what: "stage", id: "brief" }], by: { host: hostname(), pid: process.pid, id: "gone" } }));
    const at = join(unit, JOURNAL_RELATIVE_PATH);
    while (statSync(at).size <= 31 * 2 ** 20) appendFileSync(at, Array.from({ length: 240 }, () => `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: ref, data: { change: "written", path: "x".repeat(4_000), kind: "file", previous: null, origin: "human" } }))}\n`).join(""));
    const counts = () => ["tool-run-started", "tool-run", "spend-reserved", "spend-settled"].map(all);
    const before = counts();
    expect(before[2]).toBe(2);
    expect((await post(url.replace("tool-runs", "journal/aside"), {})).status).toBe(200);
    // What was spent is in the one in use; the runs, which are over, in the one that is kept.
    expect(journals().length).toBe(2);
    const again = await post(url, body, { key: answered });
    expect([again.status, again.text, again.replayed]).toEqual([202, texts[0], "true"]);
    const { status, json } = await post(url, body, { key: cut });
    expect([status, json.error, json.details.work, json.details.requestKey, json.details.started]).toEqual([409, "REQUEST_KEY_UNANSWERED", "not-known", "kept", [{ what: "run", id: ids[1], state: "not-known" }]]);
    refusal(json);
    const stage = await post(stageUrl, {}, { key: staged });
    expect([stage.status, stage.json.details.work, stage.json.details.requestKey, stage.json.details.started[0].state]).toEqual([409, "not-known", "kept", "not-known"]);
    expect(counts()).toEqual(before);
  });

  it("where the work is known never to have begun, it is said, and a new key is safe", async () => {
    const [key, before] = [newRequestKey(), new Set(keysAt(episode))];
    const body = { text: "Never written." };
    await post(`${EPISODE}/agent/messages`, body, { key });
    const file = join(episode, ".requests", keysAt(episode).find((name) => !before.has(name))!);
    const kept = { ...JSON.parse(readFileSync(file, "utf-8")), answer: null, by: { host: hostname(), pid: process.pid, id: "gone" } };
    for (const [state, started] of [
      [{ begins: false, started: [] }, []],
      [{ begins: true, started: [{ what: "message", id: "01KCAW2Q0000000000000000G1" }] }, [{ what: "message", id: "01KCAW2Q0000000000000000G1", state: "not-started" }]],
    ]) {
      writeFileSync(file, JSON.stringify({ ...kept, ...state }));
      const { status, json } = await post(`${EPISODE}/agent/messages`, body, { key });
      expect([status, json.error, json.details.work, json.details.requestKey, json.details.started]).toEqual([409, "REQUEST_KEY_UNANSWERED", "not-begun", "freed", started]);
      expect(json.message).not.toMatch(/twice/);
      refusal(json);
    }
  });

  it("a record that cannot be read, or not whole, proves nothing: the work may have been done", async () => {
    const unit = join(library, "kitchen/series/unreadable/episodes/ep");
    mkdirSync(join(unit, "journal"), { recursive: true });
    const base = "/api/channels/kitchen/series/unreadable/episodes/ep";
    const [stage, message] = [newRequestKey(), newRequestKey()];
    const asks = [
      { key: stage, url: `${base}/stages/brief/execute`, body: {}, noted: { what: "stage", id: "brief" }, record: "events.jsonl" },
      { key: message, url: `${base}/agent/messages`, body: { text: "Seen?" }, noted: { what: "message", id: "01KCAW2Q0000000000000000G1" }, record: "agent-session.jsonl" },
    ];
    for (const { key, url, body, noted, record } of asks) {
      const before = new Set(keysAt(unit));
      await post(url, body, { key });
      const file = join(unit, ".requests", keysAt(unit).find((name) => !before.has(name))!);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), answer: null, done: null, started: [noted], by: { host: hostname(), pid: process.pid, id: "gone" } }));
      const at = join(unit, "journal", record);
      for (const [what, spoil, work] of [
        ["a folder", () => mkdirSync(at), "not-known"],
        ["a line cut short", () => writeFileSync(at, "{\"type\":\"stage-leas"), "not-known"],
        ["not there", () => {}, "not-begun"],
      ] as const) {
        rmSync(at, { recursive: true, force: true });
        spoil();
        const { json } = await post(url, body, { key });
        expect([json.error, json.details.work, json.details.started[0].state], `${record}: ${what}`).toEqual(["REQUEST_KEY_UNANSWERED", work, work === "not-begun" ? "not-started" : "not-known"]);
        refusal(json);
      }
    }
  });

  // One that opened it would wait for its other end: the bound is what says so.
  it("asked at a channel or a series, whose journal says no run, is answered without it: a pipe in its place is not opened", { timeout: 60_000 }, async () => {
    for (const at of ["kitchen", "kitchen/series/pipes"]) {
      const folder = join(library, at);
      mkdirSync(join(folder, "journal"), { recursive: true });
      rmSync(join(folder, JOURNAL_RELATIVE_PATH), { force: true });
      spawnSync("mkfifo", [join(folder, JOURNAL_RELATIVE_PATH)]);
      const [url, key, before] = [`/api/channels/${at}/music/render`, newRequestKey(), new Set(keysAt(folder))];
      expect((await post(url, { path: "a", cycles: 1 }, { key })).status).toBe(200);
      const file = join(folder, ".requests", keysAt(folder).find((name) => !before.has(name))!);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), answer: null, done: null, begins: true, by: { host: hostname(), pid: process.pid, id: "gone" } }));
      const { status, json } = await post(url, { path: "a", cycles: 1 }, { key });
      expect([status, json.error, json.details.work], at).toEqual([409, "REQUEST_KEY_UNANSWERED", "not-known"]);
      refusal(json);
      rmSync(join(folder, "journal"), { recursive: true });
    }
  });

  it("a piece rendered in a folder of a series is in the series' history, and in a film's it is said as it was", async () => {
    music.puts = true;
    for (const at of ["kitchen/series/pipes", "tide"]) mkdirSync(join(library, at, "music/themes"), { recursive: true });
    const before = readFileSync(join(library, "tide", JOURNAL_RELATIVE_PATH), "utf-8");
    expect((await post("/api/channels/kitchen/series/pipes/music/render", { path: "a", cycles: 1, within: "music/themes" }, { key: newRequestKey() })).status).toBe(200);
    const lines = parseJournal(readFileSync(join(library, "kitchen/series/pipes", JOURNAL_RELATIVE_PATH), "utf-8")) as { actor: string; data: { path: string; origin: string } }[];
    expect(lines.map(({ actor, data }) => [actor, data.origin, data.path])).toEqual([["human", "human", `music/themes/assets/music/${music.made}.json`]]);
    expect((await post("/api/channels/tide/series/_/episodes/_/music/render", { path: "a", cycles: 1, within: "music/themes" }, { key: newRequestKey() })).status).toBe(200);
    expect(readFileSync(join(library, "tide", JOURNAL_RELATIVE_PATH), "utf-8")).toBe(before);
  });

  it("an answer that could not be written: the gateway that is still there does not say it is at work", async () => {
    const unit = join(library, "kitchen/series/unwritten/episodes/ep");
    mkdirSync(unit, { recursive: true });
    const url = "/api/channels/kitchen/series/unwritten/episodes/ep/music/render";
    const [key, before, letGo] = [newRequestKey(), music.made, held()];
    const first = post(url, { path: "a", cycles: 1 }, { key });
    await vi.waitFor(() => expect(music.made).toBe(before + 1));
    renameSync(join(unit, ".requests"), join(unit, "aside"));
    letGo();
    expect((await first).status).toBe(200);
    renameSync(join(unit, "aside"), join(unit, ".requests"));
    const again = await post(url, { path: "a", cycles: 1 }, { key });
    expect([again.status, again.json.error, again.json.details.work]).toEqual([409, "REQUEST_KEY_UNANSWERED", "not-known"]);
    expect(music.made).toBe(before + 1);
  });

  it("the oldest keys go: those past thirty days, but for the level's latest thousand", async () => {
    const unit = join(library, "kitchen/series/old/episodes/ep");
    const folder = join(unit, ".requests");
    mkdirSync(folder, { recursive: true });
    const name = (n: number) => `${n.toString(16).padStart(64, "0")}.json`;
    const old = Date.now() / 1000 - 31 * 24 * 60 * 60;
    // 1100 old ones, a second apart, and 20 of today.
    for (let i = 0; i < 1120; i++) {
      writeFileSync(join(folder, name(i)), "{}");
      if (i < 1100) utimesSync(join(folder, name(i)), old + i, old + i);
    }
    // What another gateway is writing at that moment is no key, and takes no key's place.
    const writing = join(folder, `.${name(1119)}.1.1.sergio-write`);
    writeFileSync(writing, "{}");
    const url = "/api/channels/kitchen/series/old/episodes/ep/music/render";
    // The last it looks at is what a gateway killed in a write left: once that is gone, all that goes has.
    const looked = (at: string) => {
      const left = join(at, ".requests", `.${name(1120)}.1.1.sergio-write`);
      writeFileSync(left, "{}");
      utimesSync(left, old, old);
      return async () => { while (existsSync(left)) await new Promise((resolve) => setTimeout(resolve, 20)); };
    };
    const over = looked(unit);
    expect((await post(url, { path: "a", cycles: 1 }, { key: newRequestKey() })).status).toBe(200);
    await over();
    // The key just taken is one of the thousand, with today's 20 and the latest 979 old ones.
    expect(keysAt(unit)).toHaveLength(1000);
    const left = new Set(keysAt(unit));
    expect([left.has(name(120)), left.has(name(121)), left.has(name(1119))]).toEqual([false, true, true]);
    expect(existsSync(writing)).toBe(true);

    // However many there are, none of the last thirty days goes.
    const young = join(library, "kitchen/series/young/episodes/ep");
    mkdirSync(join(young, ".requests"), { recursive: true });
    for (let i = 0; i < 1200; i++) writeFileSync(join(young, ".requests", name(i)), "{}");
    const overAgain = looked(young);
    await post("/api/channels/kitchen/series/young/episodes/ep/music/render", { path: "a", cycles: 1 }, { key: newRequestKey() });
    await overAgain();
    expect(keysAt(young)).toHaveLength(1201);
  });

  it("they go with a unit renamed, and what is asked of the space it takes does not count them, and says so", async () => {
    const [from, to] = [join(library, "kitchen/series/basics/episodes/named"), join(library, "kitchen/series/basics/episodes/renamed")];
    mkdirSync(from, { recursive: true });
    const [key, before] = [newRequestKey(), music.made];
    const url = (name: string) => `/api/channels/kitchen/series/basics/episodes/${name}/music/render`;
    await post(url("named"), { path: "a", cycles: 1 }, { key });
    const [kept] = keysAt(from);
    expect((await post("/api/channels/kitchen/series/basics/move", { from: "episodes/named", to: "episodes/renamed" })).status).toBeLessThan(300);
    expect(keysAt(to)).toEqual([kept]);
    // Asked of the new name it is another request: refused, and not done again.
    expect((await post(url("renamed"), { path: "a", cycles: 1 }, { key })).json.error).toBe("REQUEST_KEY_REUSED");
    expect(music.made).toBe(before + 1);
    const space = "/api/channels/kitchen/series/basics/episodes/renamed/space";
    const measured = await (await fetch(one.base + space, { headers: { authorization: `Bearer ${one.operator}` } })).json() as { notMeasured: { why: string }[] };
    expect(measured.notMeasured.some(({ why }) => why.includes(".requests/"))).toBe(true);
    await post(`${space}/free`, { dryRun: false, olderThanDays: 0, keepLast: 0 });
    expect(keysAt(to)).toEqual([kept]);
  });

  it("a key is known after the gateway starts again", { timeout: 60_000 }, async () => {
    const [message, run] = [newRequestKey(), newRequestKey()];
    const said = await post(`${EPISODE}/agent/messages`, { text: "Before the restart." }, { key: message });
    const ran = await post(`${EPISODE}/tool-runs`, { tool: "pva_generate_image", params: { prompt: "a net" } }, { key: run });
    await vi.waitFor(() => expect(events.some((event) => event.type === "tool-run.completed" && event.data.run === ran.json.id)).toBe(true));
    await one.gateway.stop();
    const [turns, started] = [received.length, events.filter((event) => event.type === "tool-run.started").length];
    one = await open();
    expect(await post(`${EPISODE}/agent/messages`, { text: "Before the restart." }, { key: message })).toMatchObject({ status: 202, text: said.text, replayed: "true" });
    expect(await post(`${EPISODE}/tool-runs`, { tool: "pva_generate_image", params: { prompt: "a net" } }, { key: run })).toMatchObject({ status: 202, text: ran.text, replayed: "true" });
    expect([received.length, events.filter((event) => event.type === "tool-run.started").length]).toEqual([turns, started]);
  });

  it("a key among thousands is found as fast as one among few", { timeout: 60_000 }, async () => {
    const at = (name: string) => join(library, "kitchen/series", name, "episodes/ep/.requests");
    const COUNT = 5_000;
    for (const [name, count] of [["few", 1], ["many", COUNT]] as const) {
      mkdirSync(at(name), { recursive: true });
      for (let i = 0; i < count; i++) writeFileSync(join(at(name), `${i.toString(16).padStart(64, "0")}.json`), "{}");
    }
    music.gate = Promise.resolve();
    const took: Record<string, number[]> = { few: [], many: [], none: [] };
    // Each a new key and its repeat, in turn, so that what else the machine does falls on all alike.
    for (let i = 0; i < 60; i++) {
      for (const name of ["none", "few", "many"]) {
        const key = name === "none" ? undefined : newRequestKey();
        const url = `/api/channels/kitchen/series/${name === "none" ? "few" : name}/episodes/ep/music/render`;
        const from = performance.now();
        for (let twice = 0; twice < 2; twice++) expect((await post(url, { path: "a", cycles: 1 }, key ? { key } : {})).status).toBe(200);
        took[name]!.push(performance.now() - from);
      }
    }
    const median = (all: number[]) => all.slice(10).sort((a, b) => a - b)[25]!;
    const [none, few, many] = [median(took.none!), median(took.few!), median(took.many!)];
    console.info(`request keys: with a key ${(few / none).toFixed(2)} times a request without; among ${COUNT} keys ${(many / few).toFixed(2)} times among few; ${statSync(join(at("many"), keysAt(join(at("many"), "..")).find((name) => !name.startsWith("000"))!)).size} bytes a key`);
    expect(many / few).toBeLessThan(3);
  });
});
