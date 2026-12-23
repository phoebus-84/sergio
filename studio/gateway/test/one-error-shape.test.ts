// Every error the gateway serves over HTTP is one shape, gateway-error.schema.json's
// GatewayError (ADR-0079, #186), and none says where the library is on the
// machine (#255). A whole gateway over a scratch library: every route it
// registers is asked, once with names that are in no library and once, for
// a read, with names that are, and every answer of 400 or more is held to
// the schema. A route added in a fourth shape fails here.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { createFilm, createScene, createShot } from "@studio/film";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

let dir: string;
let library: string;
let gateway: GatewayInstance;
let auth: Record<string, string>;

/** What a route is asked with, by the name of its parameter, when it names what is there. */
const THERE: Record<string, string> = {
  channel: "kitchen", series: "basics", episode: "ep-one",
  film: "tide", scene: "010-shore", shot: "010-sky",
};

/** Routes whose answer never ends, or that ask something outside the gateway: not walked. */
const NOT_WALKED = new Set(["/events", "/health", "/api/events"]);

function urlOf(route: string, names: (param: string) => string): string {
  return route
    .split("/")
    .map((part) => (part.startsWith(":") ? encodeURIComponent(names(part.slice(1))) : part === "*" ? "nowhere.md" : part))
    .join("/");
}

/** The answer's body, held to the one shape and to what it must never say. */
function heldToTheShape(what: string, status: number, raw: string): void {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error(`${what} answered ${status} with a body that is not JSON: ${raw.slice(0, 200)}`);
  }
  expect(validateGatewayError(body), `${what} answered ${status}: ${raw.slice(0, 400)}`).toEqual([]);
  expect(raw, `${what} names the library's place on the machine`).not.toContain(library);
  expect(raw, `${what} carries a system error's text`).not.toMatch(/ENOENT|EISDIR|EACCES/);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-one-error-shape-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(library, "kitchen", "series", "basics", "episodes", "ep-one", "artifacts"), { recursive: true });
  await mkdir(join(library, "kitchen", "series", "empty", "episodes"), { recursive: true });
  await mkdir(join(library, "kitchen", "notes"), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  await mkdir(join(library, "kitchen", "series", "basics", "notes"), { recursive: true });
  createFilm(library, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(library, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(library, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });

  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  // The agent's choice is kept beside the keys: here, in the scratch folder, never beside a real key.
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  auth = { authorization: `Bearer ${gateway.token}` };
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** An id a client may send: the shape of the engine's own. */
const SENT = "00000000-0000-4000-8000-000000000007";

describe("every route's refusals are the gateway's one error (#186)", () => {
  it("knows the routes it serves", () => {
    expect(gateway.routes.length).toBeGreaterThan(80);
    expect(gateway.routes).toContainEqual({ method: "GET", url: "/api/channels/:channel/file/*" });
  });

  it("answers every route asked of what is in no library in it, and writes nothing", async () => {
    const before = await listTree(library);
    const asked: string[] = [];
    for (const { method, url } of gateway.routes) {
      if (method === "HEAD" || method === "OPTIONS" || NOT_WALKED.has(url) || url.startsWith("/docs")) continue;
      // A name of its own: some writes make the folders they write in.
      const target = urlOf(url, () => "walked-nowhere");
      const correlation = `00000000-0000-4000-8000-${String(asked.length).padStart(12, "0")}`;
      const res = await gateway.app.inject({
        method: method as "GET",
        url: target,
        headers: { ...auth, "x-correlation-id": correlation, ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }) },
        ...(method === "GET" || method === "DELETE" ? {} : { payload: "{}" }),
      });
      asked.push(`${method} ${url}`);
      if (res.statusCode >= 400) {
        heldToTheShape(`${method} ${target}`, res.statusCode, res.body);
        expect(res.json().correlationId, `${method} ${target} echoes the id it was sent`).toBe(correlation);
      }
    }
    expect(asked.length).toBeGreaterThan(80);
    expect(await listTree(library)).toEqual(before);
  }, 120_000);

  // With `{}`, a route whose body has required fields is refused by its
  // schema before it runs. Asked again with a body its schema takes, as far
  // as one can be made from the schema (a value that must match a pattern is
  // left out), its handler runs and its own refusals are held too.
  it("answers every write asked of what is in no library with a body it takes, in it, and makes none of it", async () => {
    let ranHandler = 0;
    for (const { method, url, body } of gateway.routes) {
      if (method === "GET" || method === "HEAD" || method === "OPTIONS" || NOT_WALKED.has(url) || url.startsWith("/docs")) continue;
      const given = BODIES.find(([m, suffix]) => m === method && url.endsWith(suffix))?.[2];
      if (!body && !given) continue;
      const target = urlOf(url, () => "walked-nowhere") + (method === "DELETE" ? "?path=walked.md" : "");
      const payload = given ?? bodyFor(body);
      const res = await gateway.app.inject({
        method: method as "POST", url: target, headers: { ...auth, ...(method === "DELETE" ? {} : { "content-type": "application/json" }) },
        ...(method === "DELETE" ? {} : { payload: JSON.stringify(payload) }),
      });
      if (res.statusCode >= 400) heldToTheShape(`${method} ${target} with a body`, res.statusCode, res.body);
      if (!(res.statusCode === 400 && ["VALIDATION", "BAD_REQUEST"].includes(res.json().error))) ranHandler += 1;
    }
    expect(ranHandler).toBeGreaterThan(10);
    expect((await listTree(library)).filter((path) => path.includes("walked-nowhere"))).toEqual([]);
  }, 120_000);

  it("answers every read asked of what is there, when it refuses, in it", async () => {
    for (const { method, url } of gateway.routes) {
      if (method !== "GET" || NOT_WALKED.has(url) || url.startsWith("/docs")) continue;
      // A film's routes name it as a film; the library's as a channel or a film.
      const names = url.startsWith("/api/films")
        ? (param: string) => THERE[param] ?? "nowhere"
        : (param: string) => THERE[param] ?? "nowhere";
      const target = urlOf(url, names);
      const res = await gateway.app.inject({ method: "GET", url: target, headers: auth });
      if (res.statusCode >= 400) heldToTheShape(`GET ${target}`, res.statusCode, res.body);
    }
  }, 120_000);

  it("builds no error body by hand: every route refuses through errors/index.ts", async () => {
    const src = new URL("../src/", import.meta.url).pathname;
    const files = (await readdir(src, { recursive: true })).map(String).filter((file) => file.endsWith(".ts"));
    const byHand: string[] = [];
    for (const file of files) byHand.push(...refusalsByHand(file, await readFile(join(src, file), "utf-8")));
    // Each answered on purpose, not as a refusal: said here, by what it sends.
    const answers = [
      // A message the agent did not take is an answer of its own, AgentMessageAnswer (ADR-0064).
      "routes/agent-session.ts: return reply.status(502).send(answer);",
      // registerIntentRoutes is registered by no server: /api/intent answers 404.
      "rpc/intent-router.ts: return reply.status(statusCode).send(result);",
    ];
    const lineOf = async (where: string) => {
      const [file, line] = where.split(":");
      return `${file}: ${(await readFile(join(src, file!), "utf-8")).split("\n")[Number(line) - 1]!.trim()}`;
    };
    const unexplained = [];
    for (const where of byHand) if (!answers.includes(await lineOf(where))) unexplained.push(where);
    expect(unexplained).toEqual([]);
  });

  it("sees a refusal built by hand however it is written", () => {
    const seen = (code: string) => refusalsByHand("routes/example.ts", code);
    expect(seen(`reply.status(404).send({\n  error: "Thread not found",\n  threadId,\n});`)).toHaveLength(1);
    expect(seen(`return reply.code(404).send({ message: "gone" });`)).toHaveLength(1);
    expect(seen(`reply\n  .status(409)\n  .header("x", "y")\n  .send(answer);`)).toHaveLength(1);
    expect(seen(`reply.status(status).send(body);`)).toHaveLength(1);
    expect(seen(`reply.send({ ok: false, message: "no" });`)).toHaveLength(1);
    expect(seen(`reply.status(400);\nreturn { error: "bad" };`)).toHaveLength(1);
    expect(seen(`return refuse(reply, 404, "NOT_FOUND", "gone");`)).toEqual([]);
    expect(seen(`return reply.status(error.statusCode).send(error.toJSON());`)).toEqual([]);
    expect(seen(`return reply.status(201).send(answer);`)).toEqual([]);
    expect(seen(`return reply.status(201).send({ thread, message });`)).toEqual([]);
  });

  // The id a request sends is the one its refusal says, whatever built the
  // refusal; an empty one is no id, and one is made (the schema's minLength).
  it("refuses an id that has not the shape of the engine's own, before the route is asked, and does not say it back", async () => {
    const upload = "/api/channels/kitchen/series/basics/episodes/ep-one/files";
    for (const id of ["../../../zz-escaped", "a b", "x".repeat(129), "run_../x", "RUN_01KCAW2Q0000000000000000G1", `${SENT}/..`]) {
      for (const [method, url] of [["POST", upload], ["GET", "/health"], ["GET", "/api/nowhere"]] as const) {
        const res = await gateway.app.inject({ method, url, headers: { ...auth, "x-correlation-id": id }, ...(method === "POST" ? { payload: { path: "sent.txt", kind: "file", content: "x" } } : {}) });
        expect(res.statusCode, `${id} ${url}: ${res.body}`).toBe(400);
        heldToTheShape(`${method} ${url} with the id ${id}`, 400, res.body);
        expect(res.json()).toMatchObject({ error: "BAD_REQUEST", correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/), details: { header: "x-correlation-id" } });
        expect(res.body).not.toContain("zz-escaped");
      }
    }
    for (const id of [SENT, "run_01KCAW2Q0000000000000000G1", "01KCAW2Q0000000000000000G1", `step_${SENT}`]) {
      expect((await gateway.app.inject({ method: "GET", url: "/api/nowhere", headers: { ...auth, "x-correlation-id": id } })).json().correlationId).toBe(id);
    }
  });

  it("echoes the correlation id a request sent, and makes one for an empty id", async () => {
    const asked: [string, string, string, unknown?][] = [
      ["a record only the engine writes", "POST", "/api/channels/kitchen/series/basics/episodes/ep-one/files", { path: "journal/events.jsonl", content: "" }],
      ["a route that is not there", "GET", "/api/nowhere"],
      ["a path out of the channel", "GET", "/api/channels/kitchen/file/..%2F..%2Fsecret"],
      ["a thread that is not there", "GET", "/api/channels/kitchen/series/basics/episodes/ep-one/reviews/nowhere"],
      ["a unit the production routes do not find", "GET", "/api/channels/kitchen/series/basics/episodes/nowhere/status"],
      ["a body that does not parse", "POST", "/api/channels/kitchen/series/basics/episodes/ep-one/reviews", "{"],
    ];
    for (const [what, method, url, payload] of asked) {
      const send = (id: string) => gateway.app.inject({
        method: method as "GET", url,
        headers: { ...auth, "x-correlation-id": id, ...(payload !== undefined ? { "content-type": "application/json" } : {}) },
        ...(payload !== undefined ? { payload: typeof payload === "string" ? payload : JSON.stringify(payload) } : {}),
      });
      const echoed = await send(SENT);
      expect(echoed.statusCode, `${what}: ${echoed.body}`).toBeGreaterThanOrEqual(400);
      expect(echoed.json().correlationId, what).toBe(SENT);
      const empty = await send("");
      heldToTheShape(`${what}, with an empty correlation id`, empty.statusCode, empty.body);
      expect(empty.json().correlationId, what).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it("answers /ws asked without an upgrade in it", async () => {
    const res = await gateway.app.inject({ method: "GET", url: "/ws" });
    expect(res.statusCode).toBe(404);
    heldToTheShape("/ws without an upgrade", 404, res.body);
  });

  // The agent's choice of model and effort is the operator's (ADR-0078).
  it("answers the agent's choice in it: the gateway's token, and the operator's key with a bad body, and keeps no choice", async () => {
    const operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
    const asked: [string, Record<string, string>, unknown, number, string][] = [
      ["the gateway's token", auth, { model: "opus", effort: null }, 403, "OPERATOR_REQUIRED"],
      ["the operator's key, a bad body", operator, { model: 3 }, 400, "BAD_REQUEST"],
    ];
    for (const [who, headers, body, status, code] of asked) {
      const res = await gateway.app.inject({ method: "PUT", url: "/api/agent/choice", headers: { ...headers, "x-correlation-id": SENT }, payload: body as object });
      expect(res.statusCode, `${who}: ${res.body}`).toBe(status);
      heldToTheShape(`the agent's choice with ${who}`, status, res.body);
      expect(res.json()).toMatchObject({ error: code, correlationId: SENT });
      expect(res.json()).not.toHaveProperty("retryable");
    }
    expect(await readdir(join(dir, "keys"))).not.toContain("agent-choice.json");
  });

  it("refuses without a credential in it", async () => {
    const res = await gateway.app.inject({ method: "GET", url: "/api/channels" });
    expect(res.statusCode).toBe(401);
    heldToTheShape("GET /api/channels with no credential", 401, res.body);
  });

  it("says a film route's problems in details, not beside the code", async () => {
    const res = await gateway.app.inject({
      method: "POST", url: "/api/films/tide/units/010-shore/010-sky/cut/assemble", headers: auth, payload: { seconds: "three" },
    });
    expect(res.statusCode).toBe(400);
    heldToTheShape("an assemble's body it does not take", 400, res.body);
    const body = res.json();
    expect(body.error).toBe("bad-input");
    expect(body).not.toHaveProperty("problems");
    expect(body.details.problems[0]).toMatchObject({ path: "$.seconds" });
    expect(validateFilmUnits("FilmRefusal", body)).toEqual([]);
  });

  it("answers a review thread that is not there with a code and a message", async () => {
    const res = await gateway.app.inject({ method: "GET", url: "/api/channels/kitchen/series/basics/episodes/ep-one/reviews/nowhere", headers: auth });
    expect(res.statusCode).toBe(404);
    heldToTheShape("a thread that is not there", 404, res.body);
  });

  it("refuses a sheet's review by the agent with a correlation id", async () => {
    const res = await gateway.app.inject({
      method: "POST", url: "/api/channels/kitchen/series/basics/episodes/ep-one/layout-sheet/review", headers: auth, payload: { decision: "approved", sheetHash: "0" },
    });
    expect(res.statusCode).toBe(403);
    heldToTheShape("a sheet's review by the agent", 403, res.body);
    expect(res.json().error).toBe("operator-only");
  });
});

describe("a channel's and a series' file/* (#255)", () => {
  for (const [level, base] of [
    ["channel", "/api/channels/kitchen"],
    ["series", "/api/channels/kitchen/series/basics"],
    ["episode", "/api/channels/kitchen/series/basics/episodes/ep-one"],
  ] as const) {
    it(`answers a ${level}'s file that is not there 404 NOT_FOUND, with the path as it was asked`, async () => {
      const res = await gateway.app.inject({ method: "GET", url: `${base}/file/notes/missing.md`, headers: auth });
      expect(res.statusCode).toBe(404);
      heldToTheShape(`a ${level}'s missing file`, 404, res.body);
      expect(res.json()).toMatchObject({ error: "NOT_FOUND", details: { path: "notes/missing.md" } });
    });
  }

  for (const [level, base] of [["channel", "/api/channels/kitchen"], ["series", "/api/channels/kitchen/series/basics"]] as const) {
    it(`answers a ${level}'s folder asked as a file 400 BAD_REQUEST, not 500`, async () => {
      const res = await gateway.app.inject({ method: "GET", url: `${base}/file/notes`, headers: auth });
      expect(res.statusCode).toBe(400);
      heldToTheShape(`a ${level}'s folder`, 400, res.body);
      expect(res.json()).toMatchObject({ error: "BAD_REQUEST", details: { path: "notes" } });
    });
  }

  it("answers a path that leads out of a channel FORBIDDEN, in the one shape", async () => {
    const res = await gateway.app.inject({ method: "GET", url: "/api/channels/kitchen/file/..%2F..%2Fsecret", headers: auth });
    expect(res.statusCode).toBe(403);
    heldToTheShape("a path out of the channel", 403, res.body);
  });
});

describe("what is not in the library is 404, what is there and empty is [] (#200)", () => {
  const cases: [string, string, string, Record<string, string>][] = [
    ["a channel's series, of no channel", "/api/channels/nowhere/series", "CHANNEL_NOT_FOUND", { level: "channel", unit: "nowhere" }],
    ["a series' episodes, of no channel", "/api/channels/nowhere/series/nowhere/episodes", "CHANNEL_NOT_FOUND", { level: "channel", unit: "nowhere" }],
    ["a series' episodes, of no series", "/api/channels/kitchen/series/nowhere/episodes", "SERIES_NOT_FOUND", { level: "series", unit: "kitchen/nowhere" }],
    ["a scene's shots, of no scene", "/api/channels/tide/series/099-nowhere/episodes", "SCENE_NOT_FOUND", { level: "scene", unit: "tide/099-nowhere" }],
    ["a scene's detail, of no scene", "/api/channels/tide/series/099-nowhere/episodes/_", "SCENE_NOT_FOUND", { level: "scene", unit: "tide/099-nowhere" }],
    ["a shot's detail, of no shot", "/api/channels/tide/series/010-shore/episodes/090-gone", "SHOT_NOT_FOUND", { level: "shot", unit: "tide/010-shore/090-gone" }],
    ["an episode's detail, of no episode", "/api/channels/kitchen/series/basics/episodes/nowhere", "EPISODE_NOT_FOUND", { level: "episode", unit: "kitchen/basics/nowhere" }],
    ["an episode's detail, of no series", "/api/channels/kitchen/series/nowhere/episodes/ep-one", "SERIES_NOT_FOUND", { level: "series", unit: "kitchen/nowhere" }],
    ["an episode's detail, of no channel", "/api/channels/nowhere/series/basics/episodes/ep-one", "CHANNEL_NOT_FOUND", { level: "channel", unit: "nowhere" }],
  ];
  for (const [what, url, code, details] of cases) {
    it(`answers ${what} 404 ${code}`, async () => {
      const res = await gateway.app.inject({ method: "GET", url, headers: auth });
      expect(res.statusCode, res.body).toBe(404);
      heldToTheShape(what, 404, res.body);
      expect(res.json()).toMatchObject({ error: code, details });
    });
  }

  it("answers a series that is there with no episode, and a scene with no shot, []", async () => {
    await mkdir(join(library, "tide", "scenes", "020-empty"), { recursive: true });
    createScene(library, { film: "tide", slug: "030-bare", title: "Bare" });
    for (const url of ["/api/channels/kitchen/series/empty/episodes", "/api/channels/tide/series/030-bare/episodes"]) {
      const res = await gateway.app.inject({ method: "GET", url, headers: auth });
      expect([res.statusCode, res.json()], url).toEqual([200, []]);
    }
  });

  it("still answers what is there", async () => {
    const shots = await gateway.app.inject({ method: "GET", url: "/api/channels/tide/series/010-shore/episodes", headers: auth });
    expect(shots.json().map((s: { slug: string }) => s.slug)).toEqual(["010-sky"]);
    const scene = await gateway.app.inject({ method: "GET", url: "/api/channels/tide/series/010-shore/episodes/_", headers: auth });
    expect(scene.statusCode).toBe(200);
    expect(scene.json()).toMatchObject({ slug: "_" });
    const episode = await gateway.app.inject({ method: "GET", url: "/api/channels/kitchen/series/basics/episodes/ep-one", headers: auth });
    expect([episode.statusCode, episode.json().slug]).toEqual([200, "ep-one"]);
  });
});

describe("a cut asked of a unit that is not there is 404 no-unit, and nothing is written (#254)", () => {
  const units = ["/api/films/tide/units/999-nowhere/_", "/api/films/tide/units/010-shore/999-nowhere", "/api/films/tide/units/999-nowhere/010-sky"];
  const routes: [string, string, Record<string, unknown> | undefined][] = [
    ["GET", "/cut", undefined],
    ["PUT", "/cut", { expectedRevision: 0, ops: [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 24 } }] }],
    ["POST", "/cut/assemble", { replace: true }],
    ["GET", "/cut/check", undefined],
    ["POST", "/cut/render", { quality: "preview" }],
    ["POST", "/cut/frame", { frame: 0 }],
    ["POST", "/cut/accept", {}],
  ];
  for (const unit of units) {
    for (const [method, route, payload] of routes) {
      it(`${method} ${unit}${route}`, async () => {
        const before = await listTree(library);
        const res = await gateway.app.inject({ method: method as "GET", url: `${unit}${route}`, headers: auth, ...(payload ? { payload } : {}) });
        expect(res.statusCode, res.body).toBe(404);
        heldToTheShape(`${method} ${unit}${route}`, 404, res.body);
        expect(res.json().error).toBe("no-unit");
        expect(await listTree(library)).toEqual(before);
      });
    }
  }

  it("still answers a unit that is there with no cut as one, exists: false", async () => {
    const res = await gateway.app.inject({ method: "GET", url: "/api/films/tide/units/010-shore/010-sky/cut", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ exists: false, status: { state: "no-cut" } });
  });
});

describe("a production route asked of a unit that is not there writes nothing, and a runtime's refusal is not 'try again'", () => {
  // The snapshot made the folders of whatever it was asked, and a channel
  // asked of no library then showed in GET /api/channels; init the same.
  const units: [string, string, Record<string, string>][] = [
    ["/api/channels/ghost/series/gs/episodes/ge", "CHANNEL_NOT_FOUND", { level: "channel", unit: "ghost" }],
    ["/api/channels/kitchen/series/gs/episodes/ge", "SERIES_NOT_FOUND", { level: "series", unit: "kitchen/gs" }],
    ["/api/channels/kitchen/series/basics/episodes/ge", "EPISODE_NOT_FOUND", { level: "episode", unit: "kitchen/basics/ge" }],
    ["/api/channels/tide/series/099-gone/episodes/_", "SCENE_NOT_FOUND", { level: "scene", unit: "tide/099-gone" }],
  ];
  for (const [unit, code, details] of units) {
    it(`POST ${unit}/snapshot is 404 ${code}, and nothing is written`, async () => {
      const before = await listTree(library);
      const res = await gateway.app.inject({ method: "POST", url: `${unit}/snapshot`, headers: auth, payload: {} });
      expect(res.statusCode, res.body).toBe(404);
      heldToTheShape(`a snapshot of ${unit}`, 404, res.body);
      expect(res.json()).toMatchObject({ error: code, details });
      expect(await listTree(library)).toEqual(before);
    });
  }

  for (const [unit, code] of units.slice(0, 2)) {
    it(`POST ${unit}/init is 404 ${code}: an episode is made in a series that is there, and nothing is written`, async () => {
      const before = await listTree(library);
      const res = await gateway.app.inject({ method: "POST", url: `${unit}/init`, headers: auth, payload: {} });
      expect(res.statusCode, res.body).toBe(404);
      heldToTheShape(`an init of ${unit}`, 404, res.body);
      expect(res.json().error).toBe(code);
      expect(await listTree(library)).toEqual(before);
    });
  }

  it("a channel asked of no library is not listed after", async () => {
    await gateway.app.inject({ method: "POST", url: "/api/channels/ghost/series/gs/episodes/ge/snapshot", headers: auth, payload: {} });
    const channels = await gateway.app.inject({ method: "GET", url: "/api/channels", headers: auth });
    expect(channels.json().map((c: { slug: string }) => c.slug)).not.toContain("ghost");
  });

  it("a snapshot of an episode whose pipeline is not there is 422 RUNTIME_REFUSED, not retryable", async () => {
    const episode = join(library, "kitchen", "series", "basics", "episodes", "ep-lost-pipe");
    await mkdir(episode, { recursive: true });
    await writeFile(join(episode, "pipeline.yaml"), "pipeline: no-such-pipeline\n");
    try {
      const res = await gateway.app.inject({ method: "POST", url: "/api/channels/kitchen/series/basics/episodes/ep-lost-pipe/snapshot", headers: auth, payload: {} });
      expect(res.statusCode, res.body).toBe(422);
      heldToTheShape("a snapshot of a pipeline that is not there", 422, res.body);
      expect(res.json().error).toBe("RUNTIME_REFUSED");
      expect(res.json()).not.toHaveProperty("retryable");
    } finally {
      await rm(episode, { recursive: true, force: true });
    }
  }, 60_000);
});

async function listTree(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true });
  return entries.map(String).sort();
}

/**
 * Where a file of the gateway answers a refusal it built itself, as
 * `file:line`. A refusal is answered by `refuse` (errors/index.ts) or as a
 * GatewayError's `toJSON()`; anything else that answers a status of 400 or
 * more, a status not written as a number, or a body with an `error` or a
 * `message`, is one built by hand.
 *
 * What it does not see: a refusal answered by `return`ing a body after a
 * status set elsewhere than the same statement, a `toJSON()` of something
 * that is not a GatewayError, a body built in a variable with an `error`
 * key and sent from it at a status under 400. The walker above asks the
 * routes themselves for those.
 */
function refusalsByHand(file: string, text: string): string[] {
  // The helpers that build the one shape, and the code that is not a route's.
  if (file.startsWith("errors/") || file.startsWith("errors\\")) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const at = (node: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const isStatusCall = (node: ts.Node): node is ts.CallExpression =>
    ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
    ["status", "code"].includes(node.expression.name.text) && node.arguments.length === 1;
  const refusing = (status: ts.Expression) => !ts.isNumericLiteral(status) || Number(status.text) >= 400;
  const keys = (body: ts.Expression | undefined) =>
    body !== undefined && ts.isObjectLiteralExpression(body)
      ? body.properties.flatMap((p) => (p.name !== undefined ? [p.name.getText().replace(/["']/g, "")] : []))
      : [];
  // An `error` is a refusal's whatever the status; a `message` is, unless
  // the status says the answer is not one (a review's message, 201).
  const saysAnError = (body: ts.Expression | undefined, statuses: ts.Expression[]) =>
    keys(body).includes("error") ||
    (keys(body).includes("message") && !statuses.some((s) => ts.isNumericLiteral(s) && Number(s.text) < 400));
  const isToJson = (body: ts.Expression | undefined) =>
    body !== undefined && ts.isCallExpression(body) && ts.isPropertyAccessExpression(body.expression) && body.expression.name.text === "toJSON";
  const sent = new Set<ts.Node>();
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "send") {
      const body = node.arguments[0];
      let statuses: ts.Expression[] = [];
      for (let e: ts.Expression = node.expression.expression; ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression); e = e.expression.expression) {
        if (isStatusCall(e)) { statuses.push(e.arguments[0]!); sent.add(e); }
      }
      if (saysAnError(body, statuses) || (statuses.some(refusing) && !isToJson(body))) found.push(at(node));
    } else if (isStatusCall(node) && !sent.has(node) && refusing(node.arguments[0]!) && isReplyStatement(node)) {
      // A status set on its own, the body returned after it.
      found.push(at(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** `reply.status(…)` as a statement of its own, not a link of a chain that sends. */
function isReplyStatement(node: ts.CallExpression): boolean {
  return ts.isExpressionStatement(node.parent);
}

/** Bodies of the writes that check theirs by hand, so declare no schema: what each takes. */
const BODIES: [string, string, unknown][] = [
  ["PUT", "/file/*", { content: "walked" }],
  ["POST", "/files", { path: "walked.md", content: "walked" }],
  ["PUT", "/files", { path: "walked.md", content: "walked" }],
  ["DELETE", "/files", undefined],
  ["POST", "/move", { from: "walked.md", to: "walked-too.md" }],
  ["POST", "/revisions/restore", { path: "walked.md", id: "0000000000000000" }],
  ["POST", "/assets/select", { attemptId: "walked" }],
  ["PUT", "/manifest", { set: {} }],
  ["PUT", "/cut", { expectedRevision: 0, ops: [] }],
  ["POST", "/cut/assemble", {}],
  ["POST", "/cut/frame", { frame: 0 }],
  ["POST", "/cut/render", { quality: "preview" }],
  ["POST", "/cut/accept", {}],
];

/** A body a JSON schema takes, as far as one is made without guessing: a pattern's value is not. */
function bodyFor(schema: unknown): unknown {
  const node = (schema ?? {}) as Record<string, unknown>;
  if ("const" in node) return node.const;
  if (Array.isArray(node.enum)) return node.enum[0];
  if ("default" in node) return node.default;
  const branches = (node.anyOf ?? node.oneOf) as unknown[] | undefined;
  if (Array.isArray(branches) && branches.length > 0) return bodyFor(branches[0]);
  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  switch (type) {
    case "object": {
      const properties = (node.properties ?? {}) as Record<string, unknown>;
      const required = (node.required ?? []) as string[];
      return Object.fromEntries(required.filter((key) => key in properties).map((key) => [key, bodyFor(properties[key])]));
    }
    case "array": return Array.from({ length: Number(node.minItems ?? 0) }, () => bodyFor(node.items));
    case "integer":
    case "number": return Number(node.minimum ?? 0);
    case "boolean": return false;
    case "null": return null;
    case "string": return "walked-body".padEnd(Number(node.minLength ?? 0), "x").slice(0, Number(node.maxLength ?? 64));
    default: return {};
  }
}
