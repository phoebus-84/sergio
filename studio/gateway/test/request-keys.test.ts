// ---------------------------------------------------------------------------
// A request that starts paid or long work is made once (ADR-0103, #333)
// ---------------------------------------------------------------------------
// A whole gateway over a scratch library, on a real port, with a scripted
// agent, fake tools and a stand-in for the music's render: every route that
// takes a key is asked twice with one, and the work it started is counted.
// ---------------------------------------------------------------------------

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, REQUEST_KEY_ROUTES, newRequestKey } from "@studio/contracts/src/request-key.mjs";
import { createFilm, createScene, createShot, editCut, shotUnit } from "@studio/film";
import type { GatewayEvent } from "../src/events/bus.js";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";

const music = vi.hoisted(() => ({ made: 0, gate: null as Promise<void> | null, fails: null as { code: string; message: string } | null }));
vi.mock("@studio/episode", async (original) => {
  const real = await original<typeof import("@studio/episode")>();
  return {
    ...real,
    renderMusic: async () => {
      const n = (music.made += 1);
      await (music.gate ?? new Promise((resolve) => setTimeout(resolve, 20)));
      if (music.fails) throw new real.MusicError(music.fails.code as "bad-code", music.fails.message);
      return { recordPath: `assets/music/${n}.json`, record: { n } };
    },
  };
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FAKE = new URL("./support/fake-tools.ts", import.meta.url).href;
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
afterEach(() => { release(); Object.assign(music, { gate: null, fails: null }); refusing = null; });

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
const keysAt = (at: string) => (existsSync(join(at, ".requests")) ? readdirSync(join(at, ".requests")) : []);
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
  [`POST ${CHANNELS}/music/render`]: { url: "/api/channels/kitchen/music/render", body: () => ({ path: "music/a.strudel", cycles: 1 }), status: 200, done: () => music.made },
  [`POST ${CHANNELS}/series/:series/music/render`]: { url: "/api/channels/kitchen/series/basics/music/render", body: () => ({ path: "music/a.strudel", cycles: 1 }), status: 200, done: () => music.made },
  [`POST ${UNIT}/music/render`]: { url: `${EPISODE}/music/render`, body: () => ({ path: "music/a.strudel", cycles: 1 }), status: 200, done: () => music.made },
  "POST /api/films/:film/footage": { url: "/api/films/tide/footage", body: () => ({ files: [clip] }), status: 201, done: () => readdirSync(join(library, "tide", "footage", "media")).length, ffmpeg: true },
  [`POST ${UNIT}/footage`]: { url: `${EPISODE}/footage`, body: () => ({ files: [clip] }), status: 201, done: () => readdirSync(join(episode, "footage", "media")).length, ffmpeg: true },
};

describe("every route where a repeat is a second piece of work takes a key", () => {
  it("each is in the contract's list, and has its case here", () => {
    expect(Object.keys(WORK).sort()).toEqual([...REQUEST_KEY_ROUTES].sort());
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
      expect(second.headers.get("content-type")).toBe(first.headers.get("content-type"));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(count()).toBe(worked);
    });
  }
});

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

  it("a refusal that started nothing leaves the key free; a failure after the work began does not", async () => {
    const [key, bare] = [newRequestKey(), "/api/films/tide/units/010-shore/020-bare"];
    const folder = join(library, "tide/scenes/010-shore/shots/020-bare");
    expect((await post(`${bare}/cut/render`, { quality: "preview" }, { key })).json.error).toBe("no-cut");
    expect(keysAt(folder)).toEqual([]);
    editCut(library, shotUnit("tide", "010-shore", "020-bare"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }]);
    await vi.waitFor(() => expect(events.filter((event) => /^render\.(completed|failed)$/.test(event.type)).length).toBe(WORK["POST /api/films/:film/units/:scene/:shot/cut/render"]!.done()), { timeout: 30_000 });
    expect((await post(`${bare}/cut/render`, { quality: "preview" }, { key })).status).toBe(202);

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

  it("a tool that only reads is asked again, since it starts no work", async () => {
    const key = newRequestKey();
    const body = { tool: "pva_voices" };
    const answers = [await post(`${EPISODE}/tool-runs`, body, { key }), await post(`${EPISODE}/tool-runs`, body, { key })];
    expect(answers.map(({ status, replayed }) => [status, replayed])).toEqual([[200, null], [200, null]]);
    expect(answers[0]!.json.id).not.toBe(answers[1]!.json.id);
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
      // What a gateway started again after one was killed finds is this same record.
      const refused = await post(url, body, { key, to: two });
      expect([refused.status, refused.json.error, typeof refused.json.details.takenAt]).toEqual([409, "REQUEST_KEY_UNANSWERED", "string"]);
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
