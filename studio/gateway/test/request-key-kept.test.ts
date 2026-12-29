// ---------------------------------------------------------------------------
// An error says whether its request's key is still held (ADR-0124, #399)
// ---------------------------------------------------------------------------
// A whole gateway over a scratch library, on a real port. Nothing real is
// started: the agent is scripted, the tools are fake, the music's render is a
// stand-in. A request is made to fail at one of two named points, before its
// route says what it is about to start (`workStarts`) and after, and can be
// held at either: the races are stepped, never slept.
// ---------------------------------------------------------------------------

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { validateAgentSession } from "@studio/contracts/src/agent-session.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, REQUEST_KEY_ROUTES, UNIT_MAKING_ROUTES, newRequestKey } from "@studio/contracts/src/request-key.mjs";
import { createFilm, createScene, createShot, editCut, shotUnit } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { ErrorCode, GatewayError } from "../src/errors/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";

/** What happens at a point of a request: who came to it, what it waits for there, and what it fails with. */
interface Point { came: number; gate: Promise<void> | null; fails: (() => Error) | null }
const points = vi.hoisted(() => ({
  before: { came: 0, gate: null, fails: null } as Point,
  after: { came: 0, gate: null, fails: null } as Point,
  music: { made: 0 },
}));
/** What a test does at the disk where the keys are: after a key's file was read, with what it said still to be used, and before one is written. */
const disk = vi.hoisted(() => ({ read: null as ((file: string) => unknown) | null, write: null as ((file: string) => void) | null, beat: null as (() => unknown) | null }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const keys = (file: unknown): file is string => typeof file === "string" && file.includes("/.requests/");
  return {
    ...real,
    readFile: async (...given: Parameters<typeof real.readFile>) => {
      const said = await real.readFile(...given);
      if (keys(given[0])) await disk.read?.(given[0]);
      return said;
    },
    writeFile: async (...given: Parameters<typeof real.writeFile>) => {
      if (keys(given[0])) disk.write?.(given[0]);
      return real.writeFile(...given);
    },
    utimes: async (...given: Parameters<typeof real.utimes>) => {
      if (keys(given[0])) await disk.beat?.();
      return real.utimes(...given);
    },
  };
});
const reach = async (point: Point) => {
  point.came += 1;
  await point.gate;
  if (point.fails) throw point.fails();
};

vi.mock("../src/requests/keys.js", async (original) => {
  const real = await original<typeof import("../src/requests/keys.js")>();
  return {
    ...real,
    workStarts: async (...said: Parameters<typeof real.workStarts>) => { await real.workStarts(...said); await reach(points.after); },
    workBegins: async (...said: Parameters<typeof real.workBegins>) => { await real.workBegins(...said); await reach(points.after); },
    workStarted: async (...said: Parameters<typeof real.workStarted>) => { await real.workStarted(...said); await reach(points.after); },
  };
});
// The hook that comes next after the key's: the key is taken by then, and the route not asked.
vi.mock("../src/journal/person-writes.js", async (original) => {
  const real = await original<typeof import("../src/journal/person-writes.js")>();
  return {
    ...real,
    registerPersonWrites: (...given: Parameters<typeof real.registerPersonWrites>) => {
      given[0].addHook("preHandler", async (request) => { if (request.headers["idempotency-key"] !== undefined) await reach(points.before); });
      real.registerPersonWrites(...given);
    },
  };
});
vi.mock("@studio/episode", async (original) => ({
  ...await original<typeof import("@studio/episode")>(),
  renderMusic: async () => ({ recordPath: "assets/music/a.json", record: { n: (points.music.made += 1) } }),
}));

const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const SHOT = "/api/channels/tide/series/010-shore/episodes/010-sky";

let dir: string;
let library: string;
let one: Running;
interface Running { gateway: GatewayInstance; base: string; operator: string }

const query: QueryFn = () => Object.assign((async function* () { /* never asked */ })(), { interrupt: async () => {} }) as never;
class Agent extends ClaudeSessionManager {
  override async session(): Promise<never> { throw new Error("no room"); }
}

async function open(): Promise<Running> {
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library] });
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.logging.level = "silent" as "error";
  const gateway = await createGateway(config, resolveToken(config.token), undefined, {
    toolsExtension: new URL("./support/keyed-tools.ts", import.meta.url).href,
    agent: ({ libraryRoot, bus, turnFiles }) => new Agent({ libraryRoot, bus, turnFiles, repoRoot: "/repo", queryFn: query, env: { PATH: "/usr/bin" } }),
  });
  return { gateway, base: await gateway.start(), operator: resolveOperatorKey(config.operatorKey.file) };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "gw-key-kept-"));
  library = join(dir, "library");
  mkdirSync(join(dir, "keys"));
  mkdirSync(join(library, "kitchen/series/basics/episodes/ep-one"), { recursive: true });
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  // With a cut to render, so that a render that is not held back would start.
  editCut(library, shotUnit("tide", "010-shore", "010-sky"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }]);
  editCut(library, { channel: "kitchen", series: "basics", episode: "ep-one" }, [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 4 } }]);
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  one = await open();
}, 60_000);
afterAll(async () => {
  await one?.gateway.stop();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

let release = () => {};
/** Hold whoever comes to a point until what this answers is called; the test's end calls it too. */
function hold(point: Point): () => void {
  point.gate = new Promise((resolve) => { release = resolve; });
  return () => { point.gate = null; release(); };
}
afterEach(() => { release(); for (const point of [points.before, points.after]) Object.assign(point, { gate: null, fails: null }); Object.assign(disk, { read: null, write: null, beat: null }); vi.useRealTimers(); vi.restoreAllMocks(); });

const FAULT = () => new Error("the disk went away");
const refused = (code: "CONFLICT" | "GATEWAY_NOT_READY") => () => new GatewayError({ code: ErrorCode[code], message: "Not now." });

interface Asked { key?: string; to?: Running; headers?: Record<string, string>; raw?: string }
async function post(url: string, body: unknown, { key, to = one, headers = {}, raw }: Asked = {}) {
  const response = await fetch(to.base + url, {
    method: "POST",
    headers: { authorization: `Bearer ${to.operator}`, "content-type": "application/json", ...(key === undefined ? {} : { [REQUEST_KEY_HEADER]: key }), ...headers },
    body: raw ?? JSON.stringify(body),
  });
  return read(response.status, await response.text(), response.headers.get(REPLAYED_HEADER), key);
}
/** An answer; an error to a request with a key is held to its schema. */
function read(status: number, text: string, replayed: string | null, key?: string) {
  const json = JSON.parse(text);
  if (key !== undefined && status >= 400) {
    expect("error" in json ? validateGatewayError(json, "KeyedRefusal") : validateAgentSession("AgentMessageAnswer", json), text).toEqual([]);
    if (/^REQUEST_KEY_/.test(json.error)) expect(validateGatewayError(json, "RequestKeyRefusal"), text).toEqual([]);
  }
  return { status, text, json, replayed, said: json.details?.requestKey ?? json.requestKey };
}

/** A request on a connection of its own, of which `send` sends the rest when it is told to. */
function slowly(url: string, body: unknown, key: string): { socket: Socket; send: () => void; answer: Promise<ReturnType<typeof read>> } {
  const { hostname, port } = new URL(one.base);
  const text = JSON.stringify(body);
  const socket = connect(Number(port), hostname);
  socket.on("error", () => {});
  socket.write(`POST ${url} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nAuthorization: Bearer ${one.operator}\r\nContent-Type: application/json\r\n${REQUEST_KEY_HEADER}: ${key}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text.slice(0, 5)}`);
  const answer = new Promise<ReturnType<typeof read>>((resolve, reject) => {
    let came = "";
    socket.on("data", (part) => { came += String(part); });
    socket.on("end", () => {
      try {
        const [head, ...rest] = came.split("\r\n\r\n");
        resolve(read(Number(head!.split(" ")[1]), rest.join("\r\n\r\n"), /idempotency-replayed: (\S+)/i.exec(head!)?.[1] ?? null, key));
      } catch (error) { reject(error); }
    });
  });
  return { socket, send: () => { socket.write(text.slice(5)); }, answer };
}

/** Whether an address is of a route that makes a unit: its key is at the library's top (ADR-0125). */
const makes = (url: string) => UNIT_MAKING_ROUTES.some((route) => new RegExp(`^${route.replace("POST ", "").replace(/:[a-z]+/g, "[^/]+")}$`).test(url));
const folderOf = (url: string) => (makes(url) ? library : join(library, url.startsWith(EPISODE) ? "kitchen/series/basics/episodes/ep-one" : url.startsWith(SHOT) || url.includes("/units/") ? "tide/scenes/010-shore/shots/010-sky" : url.startsWith("/api/films") ? "tide" : url.includes("/series/") ? "kitchen/series/basics" : "kitchen"));
const keysAt = (at: string) => (existsSync(join(at, ".requests")) ? readdirSync(join(at, ".requests")).filter((name) => !name.startsWith(".")) : []);
const recordAt = (at: string, name: string) => JSON.parse(readFileSync(join(at, ".requests", name), "utf-8")) as { answer: unknown; freed: unknown };
/** What the stand-in provider was asked for, by the library's ledgers: a shot's spend is its film's. */
const spent = () => readdirSync(library, { recursive: true, encoding: "utf-8" }).filter((path) => path.endsWith(JOURNAL_RELATIVE_PATH))
  .flatMap((path) => parseJournal(readFileSync(join(library, path), "utf-8")) as { type: string }[]).filter(({ type }) => type === "spend-reserved").length;

const UNIT = "/api/channels/:channel/series/:series/episodes/:episode";
const BODIES: Record<string, unknown> = {
  "agent/messages": { text: "Shorten the opening." },
  reviews: { anchor: "script/scene-1", body: "Slower here." },
  "reviews/:threadId/messages": { author: "operator", body: "And here." },
  "stages/:stage/execute": { rerun: true },
  execute: {},
  "tool-runs": { tool: "pva_generate_image", params: { prompt: "a boat" } },
  "cut/render": { quality: "preview", force: true },
  "music/render": { path: "music/a.strudel", cycles: 1 },
  footage: { files: ["/nowhere/take.mp4"] },
  init: {},
  ...Object.fromEntries(["channels", "series", "episodes", "films", "scenes"].map((tail) => [tail, { slug: "never-made", title: "Never made" }])),
  shots: { slug: "never-made", title: "Never made", source: "generated" },
};
/** The one of a unit's that is an episode's alone: a film's unit has its cut at its film's address, and is refused here (ADR-0116). */
const OF_EPISODES = `POST ${UNIT}/cut/render`;
/** Every route that takes a key, each of a unit's for an episode and for a film's shot, but for that one. */
const CASES = REQUEST_KEY_ROUTES.flatMap((route) => {
  const path = route.replace("POST ", "");
  const body = BODIES[Object.keys(BODIES).find((tail) => path.endsWith(`/${tail}`) && (tail !== "execute" || !path.includes(":stage")))!];
  const named = path.replace(":film", "tide").replace(":scene", "010-shore").replace(":shot", "010-sky").replace(":stage", "script");
  return path.startsWith(UNIT)
    ? (route === OF_EPISODES ? [EPISODE] : [EPISODE, SHOT]).map((unit) => ({ url: named.replace(UNIT, unit), body }))
    : [{ url: named.replace(":channel", "kitchen").replace(":series", "basics"), body }];
});
/** The address asked, with a thread made for the route that answers in one. */
const addressOf = async (url: string) => (url.includes(":threadId") ? url.replace(":threadId", (await post(url.replace("/:threadId/messages", ""), { anchor: "kept", body: "Here." })).json.id as string) : url);

describe("every error to a request with a key says whether the key is held", () => {
  it("has a case for each route, a unit's twice but for the one of episodes alone, which refuses a shot", async () => {
    expect(REQUEST_KEY_ROUTES).toContain(OF_EPISODES);
    expect(CASES).toHaveLength(REQUEST_KEY_ROUTES.length + REQUEST_KEY_ROUTES.filter((route) => route.includes(UNIT) && route !== OF_EPISODES).length);
    const refusal = await post(`${SHOT}/cut/render`, BODIES["cut/render"], { key: newRequestKey() });
    expect([refusal.status, refusal.json.error, refusal.said], refusal.text).toEqual([404, "not-an-episode", "freed"]);
    for (const { url, body } of CASES) expect(body, url).toBeDefined();
  });

  for (const { url, body } of CASES) {
    it(`${url}: freed by a failure before the work, and never started again; kept by one after it`, { timeout: 60_000 }, async () => {
      const at = await addressOf(url);
      for (const [fails, status] of [[FAULT, 500], [refused("CONFLICT"), 409], [refused("GATEWAY_NOT_READY"), 503]] as const) {
        const key = newRequestKey();
        points.before.fails = fails;
        const first = await post(at, body, { key });
        expect([first.status, first.said, first.replayed], first.text).toEqual([status, "freed", null]);
        points.before.fails = null;
        const came = [points.before.came, points.after.came];
        // The cause is mended, and the key starts nothing all the same: whoever was told `freed` has asked with another.
        const again = await post(at, body, { key });
        expect([again.status, again.json.error, again.said, again.json.details.status]).toEqual([409, "REQUEST_KEY_LET_GO", "freed", status]);
        expect([points.before.came, points.after.came]).toEqual(came);
      }
      const key = newRequestKey();
      points.after.fails = FAULT;
      const first = await post(at, body, { key });
      // A unit is made whole or not at all: what fails before it has its name leaves nothing. The runtime makes an episode file by file.
      const whole = makes(at) && !at.endsWith("/init");
      expect([first.status, first.said, first.replayed], first.text).toEqual([500, whole ? "freed" : "kept", null]);
      points.after.fails = null;
      const came = points.after.came;
      const again = await post(at, body, { key });
      expect([again.status, again.said, again.replayed]).toEqual(whole ? [409, "freed", null] : [500, "kept", "true"]);
      if (!whole) expect(again.text).toBe(first.text);
      expect(points.after.came).toBe(came);
      // Not now, said by the route itself: nothing was done, unless it runs a stage or begins an episode, which do some of their work before they can refuse.
      // A thread's message answers whatever fails there as a fault of its own.
      const fault = url.endsWith("/:threadId/messages");
      const keeps = fault || /\/(execute|init)$/.test(url);
      for (const [fails, status] of [[refused("CONFLICT"), fault ? 500 : 409], [refused("GATEWAY_NOT_READY"), fault ? 500 : 503]] as const) {
        const later = newRequestKey();
        points.after.fails = fails;
        const answer = await post(at, body, { key: later });
        expect([answer.status, answer.said], answer.text).toEqual([status, keeps ? "kept" : "freed"]);
        points.after.fails = null;
        const passed = points.after.came;
        const repeat = await post(at, body, { key: later });
        expect([repeat.said, repeat.replayed]).toEqual(keeps ? ["kept", "true"] : ["freed", null]);
        expect(points.after.came).toBe(passed);
      }
      if (whole) for (const level of ["", "kitchen/series", "kitchen/series/basics/episodes", "tide/scenes", "tide/scenes/010-shore/shots"]) expect(existsSync(join(library, level, "never-made")), level).toBe(false);
    });

    it(`${url}: work that cannot be noted beside its key is not started`, { timeout: 60_000 }, async () => {
      const at = await addressOf(url);
      const folder = join(folderOf(at), ".requests");
      const [key, letGo, before, after] = [newRequestKey(), hold(points.before), points.before.came, points.after.came];
      const asked = post(at, body, { key });
      await vi.waitFor(() => expect(points.before.came).toBe(before + 1), { timeout: 30_000 });
      renameSync(folder, `${folder}-aside`);
      letGo();
      const answer = await asked;
      renameSync(`${folder}-aside`, folder);
      expect([answer.status, answer.said], answer.text).toEqual([500, "not-taken"]);
      expect(points.after.came).toBe(after);
      expect((await post(at, body, { key })).json).toMatchObject({ error: "REQUEST_KEY_UNANSWERED", details: { work: "not-begun", requestKey: "freed" } });
      expect(points.after.came).toBe(after);
    });

    it(`${url}: refused before the key is looked at, says so, and the key still works`, async () => {
      const at = await addressOf(url);
      const [key, before] = [newRequestKey(), keysAt(folderOf(at)).length];
      const answers = [
        await post(at, body, { key, headers: { authorization: "Bearer nobody" } }),
        await post(at, body, { key, raw: "{\"torn" }),
        await post(at, body, { key, raw: JSON.stringify({ long: "x".repeat(2 * 1024 * 1024) }) }),
        await post(at, body, { key, headers: { "x-correlation-id": "not an id" } }),
        await post(at, body, { key: "short" }),
      ];
      expect(answers.map(({ status, said }) => [status, said])).toEqual([[401, "not-taken"], [400, "not-taken"], [413, "not-taken"], [400, "not-taken"], [400, "not-taken"]]);
      expect(keysAt(folderOf(at))).toHaveLength(before);
      points.before.fails = FAULT;
      expect((await post(at, body, { key })).said).toBe("freed"); // it was there to be taken
    });
  }

  it("a level that is not there, and a path only the engine reads: the key is not taken", async () => {
    const key = newRequestKey();
    const missing = await post(`${EPISODE.replace("ep-one", "nowhere")}/music/render`, BODIES["music/render"], { key });
    expect([missing.status, missing.said]).toEqual([404, "not-taken"]);
    const guarded = await post(`${EPISODE}/music/render`, { path: ".requests/a.strudel", cycles: 1 }, { key });
    expect([guarded.status, guarded.json.error, guarded.said]).toEqual([403, "ENGINE_RECORD", "not-taken"]);
  });

  it("nothing is said to a request without a key, nor on a route that takes none", async () => {
    points.before.fails = null;
    const without = await post(`${EPISODE}/music/render`, {}, { headers: { authorization: "Bearer nobody" } });
    expect([without.status, without.said]).toEqual([401, undefined]);
    const response = await fetch(`${one.base}${EPISODE}/move`, { method: "POST", headers: { authorization: `Bearer ${one.operator}`, "content-type": "application/json", [REQUEST_KEY_HEADER]: newRequestKey() }, body: JSON.stringify({ from: "gone.md", to: "here.md" }) });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await response.text()).not.toContain("requestKey");
  });

  it("a message the agent did not take, an answer of another shape, says that its key is kept", async () => {
    const key = newRequestKey();
    const first = await post(`${EPISODE}/agent/messages`, { text: "Not taken." }, { key });
    expect([first.status, first.json.handedOver, first.json.requestKey]).toEqual([502, false, "kept"]);
    expect((await post(`${EPISODE}/agent/messages`, { text: "Not taken." }, { key })).text).toBe(first.text);
    expect((await post(`${EPISODE}/agent/messages`, { text: "Not taken." })).json).not.toHaveProperty("requestKey");
  });

  it("a key sent with another request says how the first left it", async () => {
    const [url, body] = [`${EPISODE}/music/render`, { path: "a", cycles: 1 }];
    const [done, let_go] = [newRequestKey(), newRequestKey()];
    expect((await post(url, body, { key: done })).status).toBe(200);
    points.before.fails = FAULT;
    await post(url, body, { key: let_go });
    points.before.fails = null;
    for (const [key, said] of [[done, "kept"], [let_go, "freed"]] as const) {
      const other = await post(url, { path: "b", cycles: 1 }, { key });
      expect([other.status, other.json.error, other.said]).toEqual([422, "REQUEST_KEY_REUSED", said]);
    }
  });
});

describe("a key let go starts nothing, however late its request comes", () => {
  it("two requests under one key, the first held back until the second has failed: the first starts nothing, and is told", async () => {
    for (const [url, body, done] of [
      [`${EPISODE}/tool-runs`, BODIES["tool-runs"], spent],
      [`${SHOT}/tool-runs`, BODIES["tool-runs"], spent],
      [`${EPISODE}/music/render`, BODIES["music/render"], () => points.music.made],
    ] as const) {
      const [key, before] = [newRequestKey(), done()];
      const first = slowly(url, body, key);
      points.before.fails = FAULT;
      const second = await post(url, body, { key });
      expect([second.status, second.said]).toEqual([500, "freed"]);
      points.before.fails = null;
      const came = [points.before.came, points.after.came];
      first.send();
      const late = await first.answer;
      expect([late.status, late.json.error, late.said, late.replayed]).toEqual([409, "REQUEST_KEY_LET_GO", "freed", null]);
      // Neither its route nor its provider was asked: it did not come past the key.
      expect([points.before.came, points.after.came]).toEqual(came);
      expect(done()).toBe(before);
      // And a new key has the work done, once.
      expect((await post(url, body, { key: newRequestKey() })).status).toBeLessThan(300);
      await vi.waitFor(() => expect(done()).toBe(before + 1), { timeout: 30_000 });
    }
  });

  it("another gateway on the library, and one started since, refuse it too", { timeout: 60_000 }, async () => {
    const [url, body, key, made] = [`${EPISODE}/music/render`, { path: "a", cycles: 1 }, newRequestKey(), points.music.made];
    points.before.fails = FAULT;
    expect((await post(url, body, { key })).said).toBe("freed");
    points.before.fails = null;
    const two = await open();
    try {
      const late = await post(url, body, { key, to: two });
      expect([late.status, late.json.error, late.said]).toEqual([409, "REQUEST_KEY_LET_GO", "freed"]);
    } finally {
      await two.gateway.stop();
    }
    expect(points.music.made).toBe(made);
  });

  it("where it cannot be written that the key is let go, `freed` is not said", async () => {
    const unit = join(library, "kitchen/series/basics/episodes/ep-aside");
    mkdirSync(unit);
    const [url, body, key] = [`${EPISODE.replace("ep-one", "ep-aside")}/music/render`, { path: "a", cycles: 1 }, newRequestKey()];
    const letGo = hold(points.before);
    points.before.fails = FAULT;
    const came = points.before.came;
    const first = post(url, body, { key });
    await vi.waitFor(() => expect(points.before.came).toBe(came + 1), { timeout: 30_000 });
    renameSync(join(unit, ".requests"), join(unit, "aside"));
    letGo();
    expect([(await first).status, (await first).said]).toEqual([500, "not-taken"]);
    // Its file as it was left: taken by a request that never began, which is known.
    points.before.fails = null;
    renameSync(join(unit, "aside"), join(unit, ".requests"));
    const again = await post(url, body, { key });
    expect([again.status, again.json.error, again.json.details.work, again.said]).toEqual([409, "REQUEST_KEY_UNANSWERED", "not-begun", "freed"]);
  });
});

describe("a key whose gateway is gone", () => {
  const [url, body] = [`${EPISODE}/music/render`, BODIES["music/render"]];
  const made = () => points.music.made;

  it("is judged by what its file says once the gateway is known to be gone, not by what it said before", { timeout: 60_000 }, async () => {
    const two = await open();
    const [key, before, work] = [newRequestKey(), made(), hold(points.before)];
    const came = points.before.came;
    const first = post(url, body, { key, to: two });
    await vi.waitFor(() => expect(points.before.came).toBe(came + 1), { timeout: 30_000 });
    // The other gateway has read that nothing was begun, and is held there while the work is begun, done and answered, and its gateway goes.
    let [read, goOn] = [() => {}, () => {}];
    const wasRead = new Promise<void>((resolve) => { read = resolve; });
    const held = new Promise<void>((resolve) => { goOn = resolve; });
    disk.read = () => { disk.read = null; read(); return held; };
    const second = post(url, body, { key });
    try {
      await wasRead;
      work();
      const done = await first;
      expect([done.status, made()]).toEqual([200, before + 1]);
      await two.gateway.stop();
      goOn();
      expect(await second).toMatchObject({ status: 200, text: done.text, replayed: "true" });
      expect(made()).toBe(before + 1);
    } finally {
      goOn();
      await two.gateway.stop();
    }
  });

  /** A key's file as a gateway that is gone left it, and what is asked with the key. */
  const left = async (state: object) => {
    const [key, had] = [newRequestKey(), new Set(keysAt(folderOf(url)))];
    expect((await post(url, body, { key })).status).toBe(200);
    const file = join(folderOf(url), ".requests", keysAt(folderOf(url)).find((name) => !had.has(name))!);
    const record = { ...JSON.parse(readFileSync(file, "utf-8")), begins: false, started: [], answer: null, by: { host: hostname(), pid: process.pid, id: "gone" }, ...state };
    writeFileSync(file, JSON.stringify(record));
    return { file, record, ask: () => post(url, body, { key }) };
  };

  it("is kept, where its work was begun as its file was read", async () => {
    const { file, record, ask } = await left({});
    disk.read = () => { disk.read = null; writeFileSync(file, JSON.stringify({ ...record, begins: true })); };
    expect((await ask()).json).toMatchObject({ error: "REQUEST_KEY_UNANSWERED", details: { work: "not-known", requestKey: "kept" } });
  });

  it("whose file goes on changing is somebody's at work: to be asked again with the same key", async () => {
    const { file, record, ask } = await left({});
    let reads = 0;
    disk.read = () => { reads += 1; writeFileSync(file, JSON.stringify({ ...record, takenAt: new Date(reads).toISOString() })); };
    const before = made();
    const answer = await ask();
    expect([answer.status, answer.json.error, answer.json.retryable, answer.said]).toEqual([409, "REQUEST_KEY_AT_WORK", true, "kept"]);
    expect(reads).toBeLessThan(20);
    expect(made()).toBe(before);
  });
});

describe("a gateway that was silent for as long as it takes to be thought gone", () => {
  const SILENT = 5 * 60 * 1000;
  /** Hold the clock: it goes on only when it is told to. */
  const clock = () => {
    const from = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: from });
    return (ms: number) => { vi.setSystemTime(Date.now() + ms); };
  };
  /** A request held once its key is taken, and the beats of its key, to be made when a test says. */
  const taken = async (url: string, body: unknown, key: string) => {
    const intervals = vi.spyOn(globalThis, "setInterval");
    const [letGo, came] = [hold(points.before), points.before.came];
    const answer = post(url, body, { key });
    await vi.waitFor(() => expect(points.before.came).toBe(came + 1), { timeout: 30_000 });
    const beats = intervals.mock.calls.filter(([beat, every]) => every === 10_000 && String(beat).includes("beatOf")).map(([beat]) => beat as () => unknown);
    expect(beats).toHaveLength(1);
    return { letGo, answer, beat: async () => { await beats[0]!(); } };
  };
  const refusedToBegin = (answer: Awaited<ReturnType<typeof post>>, status = 503) =>
    expect([answer.status, answer.json.error, answer.json.retryable, answer.said], answer.text).toEqual(status === 503 ? [503, "GATEWAY_NOT_READY", true, "freed"] : [500, "INTERNAL", undefined, "freed"]);

  for (const { url, body } of CASES) {
    it(`${url}: does not begin the work of a key it had taken`, { timeout: 60_000 }, async () => {
      const [at, key] = [await addressOf(url), newRequestKey()];
      const pass = clock();
      const { letGo, answer } = await taken(at, body, key);
      const after = points.after.came;
      pass(SILENT);
      letGo();
      refusedToBegin(await answer, url.endsWith("/:threadId/messages") ? 500 : 503);
      expect(points.after.came).toBe(after);
      expect((await post(at, body, { key })).json.error).toBe("REQUEST_KEY_LET_GO");
    });
  }

  const [url, body] = [`${EPISODE}/music/render`, BODIES["music/render"]];

  it("another gateway says the key is freed, a new key does the work, and the first one, awake, does none", { timeout: 60_000 }, async () => {
    const two = await open();
    try {
      const [key, made, had] = [newRequestKey(), points.music.made, new Set(keysAt(folderOf(url)))];
      const pass = clock();
      const { letGo, answer } = await taken(url, body, key);
      const file = join(folderOf(url), ".requests", keysAt(folderOf(url)).find((name) => !had.has(name))!);
      const record = JSON.parse(readFileSync(file, "utf-8"));
      writeFileSync(file, JSON.stringify({ ...record, by: { ...record.by, host: "elsewhere", id: "elsewhere" } })); // two gateways of one process know each other
      pass(SILENT + 60_000);
      expect((await post(url, body, { key, to: two })).json).toMatchObject({ error: "REQUEST_KEY_UNANSWERED", details: { work: "not-begun", requestKey: "freed" } });
      points.before.gate = null; // the first stays where it is
      expect((await post(url, body, { key: newRequestKey(), to: two })).status).toBe(200);
      letGo();
      refusedToBegin(await answer);
      expect(points.music.made).toBe(made + 1);
    } finally {
      await two.gateway.stop();
    }
  });

  it("a beat made as it wakes, before the request goes on, hides nothing", async () => {
    const [key, made, pass] = [newRequestKey(), points.music.made, clock()];
    const { letGo, answer, beat } = await taken(url, body, key);
    pass(SILENT);
    await beat();
    letGo();
    refusedToBegin(await answer);
    expect(points.music.made).toBe(made);
  });

  it("a beat that did not reach the disk is none", async () => {
    const [key, made, pass] = [newRequestKey(), points.music.made, clock()];
    const { letGo, answer, beat } = await taken(url, body, key);
    disk.beat = () => { throw Object.assign(new Error("the disk does not answer"), { code: "EIO" }); };
    for (let minute = 0; minute < 5; minute++) { pass(60_000); await beat(); }
    letGo();
    refusedToBegin(await answer);
    expect(points.music.made).toBe(made);
  });

  it("a beat that was under way for as long is a silence too, though it reached the disk", async () => {
    const [key, made, pass] = [newRequestKey(), points.music.made, clock()];
    const { letGo, answer, beat } = await taken(url, body, key);
    let land = () => {};
    disk.beat = () => new Promise<void>((resolve) => { land = resolve; });
    pass(SILENT - 60_000);
    const beaten = beat();
    pass(120_000);
    land();
    await beaten;
    letGo();
    refusedToBegin(await answer);
    expect(points.music.made).toBe(made);
  });

  it("silent while the note was written: another may have looked before it was there, and the work does not begin", async () => {
    const [key, made, pass] = [newRequestKey(), points.music.made, clock()];
    disk.write = () => { disk.write = null; pass(SILENT); };
    refusedToBegin(await post(url, body, { key }));
    expect(points.music.made).toBe(made);
  });

  it("one whose beats reached the disk begins, however long its request waited", async () => {
    const [key, made, pass] = [newRequestKey(), points.music.made, clock()];
    const { letGo, answer, beat } = await taken(url, body, key);
    for (let minute = 0; minute < 10; minute++) { pass(60_000); await beat(); }
    letGo();
    expect((await answer).status).toBe(200);
    expect(points.music.made).toBe(made + 1);
  });
});

describe("a disk that fails, or holds something else in a key's place", () => {
  const [url, body] = [`${EPISODE}/music/render`, BODIES["music/render"]];
  const full = () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); };

  it("full when the key is to be let go: `freed` is not said, and nothing starts with it after", async () => {
    const [key, made] = [newRequestKey(), points.music.made];
    points.before.fails = FAULT;
    disk.write = full;
    expect((await post(url, body, { key })).said).toBe("not-taken");
    points.before.fails = null;
    disk.write = null;
    expect((await post(url, body, { key })).json).toMatchObject({ error: "REQUEST_KEY_UNANSWERED", details: { work: "not-begun", requestKey: "freed" } });
    expect(points.music.made).toBe(made);
  });

  it("full when the work is to be noted: it does not start, and the key is let go once there is room", async () => {
    const [key, made] = [newRequestKey(), points.music.made];
    disk.write = () => { disk.write = null; full(); };
    const first = await post(url, body, { key });
    expect([first.status, first.said]).toEqual([500, "freed"]);
    expect((await post(url, body, { key })).json.error).toBe("REQUEST_KEY_LET_GO");
    expect(points.music.made).toBe(made);
  });

  // One that opened a pipe would wait for its other end: the bound is what says so.
  it("a pipe, a folder, a link, a file that is empty or torn: nothing is started, and never is a new key said to be safe", { timeout: 60_000 }, async () => {
    const outside = join(dir, "elsewhere.json");
    writeFileSync(outside, "{}");
    for (const [what, put] of [
      ["a pipe", (file: string) => { spawnSync("mkfifo", [file]); }],
      ["a folder", (file: string) => { mkdirSync(file); }],
      ["a link", (file: string) => { symlinkSync(outside, file); }],
      ["empty", (file: string) => { writeFileSync(file, ""); }],
      ["torn", (file: string) => { writeFileSync(file, "{\"requ"); }],
    ] as const) {
      const [key, had] = [newRequestKey(), new Set(keysAt(folderOf(url)))];
      expect((await post(url, body, { key })).status).toBe(200);
      const file = join(folderOf(url), ".requests", keysAt(folderOf(url)).find((name) => !had.has(name))!);
      rmSync(file);
      put(file);
      const made = points.music.made;
      const answer = await post(url, body, { key });
      expect([answer.status, answer.json.error, answer.said], what).toEqual(what === "a link" ? [409, "ENGINE_FOLDER", "not-taken"] : [409, "REQUEST_KEY_UNANSWERED", "kept"]);
      expect(points.music.made, what).toBe(made);
      rmSync(file, { recursive: true });
    }
    expect(readFileSync(outside, "utf-8")).toBe("{}");
  });

  it("what is kept of a key let go is read by no route, with either credential", async () => {
    const [key, had] = [newRequestKey(), new Set(keysAt(folderOf(url)))];
    points.before.fails = FAULT;
    expect((await post(url, body, { key })).said).toBe("freed");
    const name = keysAt(folderOf(url)).find((each) => !had.has(each))!;
    const token = readFileSync(join(dir, "keys", "token"), "utf-8").trim();
    const wild = one.gateway.routes.filter(({ method, url: route }) => method === "GET" && route.startsWith(`${UNIT}/`) && route.endsWith("/*"));
    expect(wild.length).toBeGreaterThan(0);
    const asked = [...wild.map(({ url: route }) => route.replace(UNIT, EPISODE).replace("*", `.requests/${name}`)), `${EPISODE}/files?path=.requests/${name}`, `${EPISODE}/files?path=.requests&showIgnored=true`, `/library/kitchen/series/basics/episodes/ep-one/.requests/${name}`];
    for (const at of asked) for (const credential of [one.operator, token]) {
      const answer = await fetch(one.base + at, { headers: { authorization: `Bearer ${credential}` } });
      expect(answer.status, at).toBeGreaterThanOrEqual(400);
      expect(answer.status, at).not.toBe(401);
      expect(await answer.text(), at).not.toMatch(/takenAt|"freed"/);
    }
  });
});

describe("a connection that drops with no answer: the same request with the same key never does the work twice", () => {
  const [url, body] = [`${EPISODE}/music/render`, { path: "a", cycles: 1 }];
  for (const [name, said, error] of [["before", "freed", "REQUEST_KEY_LET_GO"], ["after", "kept", "INTERNAL"]] as const) {
    it(`dropped, then failed ${name} the work was to start`, async () => {
      const point = points[name];
      for (const when of ["while the first is at work", "once it is over"]) {
        const had = new Set(keysAt(folderOf(url)));
        const [key, made, came, letGo] = [newRequestKey(), points.music.made, point.came, hold(point)];
        point.fails = FAULT;
        const first = slowly(url, body, key);
        first.send();
        await vi.waitFor(() => expect(point.came).toBe(came + 1), { timeout: 30_000 });
        first.socket.destroy();
        let again: Awaited<ReturnType<typeof post>>;
        if (when === "once it is over") {
          letGo();
          await vi.waitFor(() => expect(keysAt(folderOf(url)).filter((name) => !had.has(name)).map((name) => recordAt(folderOf(url), name)).map(({ answer, freed }) => answer !== null || Number.isInteger(freed))).toEqual([true]), { timeout: 30_000 });
          again = await post(url, body, { key });
          expect([again.json.error, again.replayed], when).toEqual([error, name === "after" ? "true" : null]);
        } else {
          const second = slowly(url, body, key);
          second.send();
          letGo();
          again = await second.answer;
          // It came while the first was at work, or just after: either way it is told.
          expect(["INTERNAL", error], when).toContain(again.json.error);
        }
        expect(again.said, when).toBe(said);
        expect([points.music.made, point.came], when).toEqual([made, came + 1]);
        point.fails = null;
      }
    });
  }

  it("dropped before the gateway had it whole: the same key does the work, once", async () => {
    const [key, made] = [newRequestKey(), points.music.made];
    slowly(url, body, key).socket.destroy();
    expect((await post(url, body, { key })).status).toBe(200);
    expect((await post(url, body, { key })).replayed).toBe("true");
    expect(points.music.made).toBe(made + 1);
  });
});

describe("what a key let go takes from the others", () => {
  it("none of the level's latest thousand, each still there after more refusals than that; and it goes after thirty days as they do", { timeout: 60_000 }, async () => {
    const unit = join(library, "kitchen/series/basics/episodes/ep-many");
    const folder = join(unit, ".requests");
    mkdirSync(folder, { recursive: true });
    const name = (n: number) => `${n.toString(16).padStart(64, "0")}.json`;
    const record = (freed: number | null) => JSON.stringify({ request: "r", route: "POST x", takenAt: "2026-01-01T00:00:00.000Z", by: { host: "h", pid: 1, id: "i" }, begins: freed === null, started: [], answer: null, done: freed === null ? 200 : null, freed });
    const now = Date.now() / 1000;
    const old = now - 31 * 24 * 60 * 60;
    const put = (n: number, freed: number | null, at: number) => { writeFileSync(join(folder, name(n)), record(freed)); utimesSync(join(folder, name(n)), at, at); };
    // A thousand hold paid work, all old, and one was let go as long ago; then 1200 refusals of today.
    for (let n = 0; n < 1000; n++) put(n, null, old + n);
    put(1000, 409, old + 1000);
    for (let n = 1001; n < 2201; n++) put(n, 409, now - 60 * 60);
    // The last looked at is what a gateway killed in a write left: once that has gone, the look is over.
    const left = join(folder, `.${name(5000)}.1.1.sergio-write`);
    writeFileSync(left, "{}");
    utimesSync(left, old, old);
    expect((await post(`${EPISODE.replace("ep-one", "ep-many")}/music/render`, { path: "a", cycles: 1 }, { key: newRequestKey() })).status).toBe(200);
    await vi.waitFor(() => expect(existsSync(left)).toBe(false), { timeout: 30_000 });
    // The key just taken is the latest of the thousand: the oldest that held something is past both bounds, and the other 999 are there.
    const there = new Set(keysAt(unit));
    expect(there.has(name(0))).toBe(false);
    expect(Array.from({ length: 999 }, (_, n) => name(n + 1)).filter((each) => !there.has(each))).toEqual([]);
    expect(there.has(name(1000))).toBe(false);
    expect(there.size).toBe(999 + 1200 + 1);
  });

  it("nor of the room their answers have together", { timeout: 60_000 }, async () => {
    const unit = join(library, "kitchen/series/basics/episodes/ep-room");
    const folder = join(unit, ".requests");
    mkdirSync(folder, { recursive: true });
    const [url, body, key] = [`${EPISODE.replace("ep-one", "ep-room")}/music/render`, { path: "a", cycles: 1 }, newRequestKey()];
    const first = await post(url, body, { key });
    // Seventeen megabytes of keys let go, made large so that few files do.
    const long = JSON.stringify({ request: "r", route: "x".repeat(1024 * 1024), takenAt: "2026-01-01T00:00:00.000Z", by: { host: "h", pid: 1, id: "i" }, begins: false, started: [], answer: null, done: null, freed: 409 });
    for (let n = 0; n < 17; n++) writeFileSync(join(folder, `${n.toString(16).padStart(64, "0")}.json`), long);
    expect(statSync(join(folder, `${"0".repeat(64)}.json`)).size).toBeGreaterThan(1024 * 1024);
    // A gateway that has not looked at the level yet measures it at its first answer there; the next request finds that done.
    const two = await open();
    try {
      for (let n = 0; n < 2; n++) expect((await post(url, body, { key: newRequestKey(), to: two })).status).toBe(200);
      await two.gateway.stop();
      expect(await post(url, body, { key })).toMatchObject({ status: 200, text: first.text, replayed: "true" });
    } finally {
      await two.gateway.stop();
    }
  });
});
