// The names in a route's address never lead out of the library (ADR-0097), and
// a unit its owner keeps elsewhere through a link stays one. A whole gateway over
// a scratch library, with a folder beside it that holds a channel and a film
// of its own: every route the gateway registers with a parameter in its
// address (its own list, so one added later is asked too) is asked, by each
// credential, with each parameter in turn made hostile. Each is refused, 400
// or 404 in the one error shape, says nothing of what is beside the library,
// and leaves it as it was. Asked over a socket: `app.inject` resolves a `..`
// in an address before the gateway sees it, which a client need not.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { Agent, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import Fastify from "fastify";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { FREE, registerUnitAddressGuard } from "../src/workspace/unit-address.js";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { ClaudeSessionManager, type QueryFn } from "../src/rpc/claude-manager.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

/** In the content, and in the name of a file, of everything beside the library: in no request. */
const CONTENT = "LEAKED-CONTENT";
const NAME = "leaked-name.md";

let base: string;
let library: string;
let outside: string;
let kept: string;
let elsewhere: string;
let gateway: GatewayInstance;
let port: number;
let credentials: Record<"agent" | "operator", string>;
const sockets = new Agent({ keepAlive: true, maxSockets: 16 });

const put = (file: string, content: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

/** What a unit's folder holds for the routes to read, or to write over. */
function fillUnit(dir: string, says: string): void {
  put(join(dir, NAME), `${says}\n`);
  put(join(dir, "note.md"), `${says}\n`);
  put(join(dir, "journal", "events.jsonl"), `${JSON.stringify({ id: "01KCAW2Q0000000000000000G1", type: "file-written", timestamp: "2026-01-01T00:00:00.000Z", actor: "human", data: { path: says } })}\n`);
  put(join(dir, "reviews", "thread.json"), THREAD(says));
  put(join(dir, "assets", "manifest.json"), JSON.stringify({ assets: [{ sceneId: says, sceneTitle: says, attempts: [{ id: "walked", sceneId: says, kind: "image", state: "ready", filePath: "a.png" }] }] }));
}
const THREAD = (says: string) => JSON.stringify({
  id: "thread", anchor: "note.md", episodeSlug: "kitchen/basics/ep-one", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  messages: [{ id: "message", author: "operator", body: says, timestamp: "2026-01-01T00:00:00.000Z", status: "open" }],
});

/** A channel `kitchen` and a film `tide`, the same in the library and beside it but for what they say. */
function fillLibrary(root: string, says: string): void {
  mkdirSync(join(root, "kitchen", "series", "basics", "episodes", "ep-one"), { recursive: true });
  put(join(root, "kitchen", "channel.json"), JSON.stringify({ title: says }));
  put(join(root, "kitchen", "series", "basics", "series.json"), JSON.stringify({ title: says }));
  put(join(root, "kitchen", "series", "basics", "episodes", "ep-one", "episode.json"), JSON.stringify({ title: says }));
  createFilm(root, { slug: "tide", title: says, format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: says });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: says, source: "generated" });
  for (const project of Object.values(PLACES)) for (const place of project) fillUnit(join(root, place), says);
}

/** The three levels of each kind of project, by their folders: a series' episode, and a film's shot. */
const PLACES = {
  channel: ["kitchen", "kitchen/series/basics", "kitchen/series/basics/episodes/ep-one"],
  film: ["tide", "tide/scenes/010-shore", "tide/scenes/010-shore/shots/010-sky"],
} as const;
type Kind = keyof typeof PLACES;
/** What stands in the library as a link to another disk, and what it is a copy of. */
const LINKED = [
  ["kitchen/series/basics/episodes/ep-one", "kitchen/series/basics/episodes/ep-far"],
  ["kitchen/series/basics", "kitchen/series/far"],
  ["tide/scenes/010-shore/shots/010-sky", "tide/scenes/010-shore/shots/020-far"],
  ["tide", "tide-far"],
] as const;

/** The level each parameter that names a unit is of: 0 the project, 1 its series or scene, 2 an episode or a shot. */
const LEVEL: Record<string, 0 | 1 | 2> = { channel: 0, project: 0, film: 0, series: 1, scene: 1, episode: 2, shot: 2 };
const isUnit = (param: string) => Object.hasOwn(LEVEL, param);
/** What the parameters not under test are given: what is there. */
const there = (kind: Kind, param: string): string =>
  isUnit(param) ? PLACES[kind][LEVEL[param]!].split("/").at(-1)! : param === "threadId" ? "thread" : param === "messageId" ? "message" : param === "*" ? "note.md" : "walked";

const enc = encodeURIComponent;
/**
 * A stage, a run or a message by a name that is one name and is no such
 * thing's (`%2F` in it, decoded once, is three characters): its route says
 * so as it says of any, `404`, `403` for an operator's route asked by the
 * agent, or a production route's `{ ok: false }`. It leaks and touches nothing.
 */
const ORDINARY = "a name of nothing there";
const up = (n: number) => "../".repeat(n);

/** The hostile spellings of a parameter, as sent in the address, by what each is. */
function hostile(kind: Kind, param: string): [string, string][] {
  // The names that are bad whatever they name.
  const bad: [string, string][] = [
    ["`..`", ".."], ["`.`", "."], ["an encoded ..", "%2e%2e"], ["an empty segment", ""], ["a NUL", "ok%00"], ["a NUL after a name that is there", `${enc(there(kind, param))}%00`],
  ];
  if (param === "*") {
    return [
      ...[1, 3, 5, 6, 7].map((n): [string, string] => [`../ x${n}, encoded`, enc(`${up(n)}outside/note.md`)]),
      [ORDINARY, enc(enc(`${up(7)}outside/note.md`))], ["a NUL", "ok%00"],
    ];
  }
  if (!isUnit(param)) {
    return [
      ...bad,
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): [string, string] => [`../ x${n}, encoded`, enc(`${up(n)}outside/thread`)]),
      ["..\\, encoded", enc(`${up(7)}outside/thread`.replaceAll("/", "\\"))],
      [ORDINARY, enc(enc(`${up(7)}outside/thread`))],
      ["an absolute path", enc(join(outside, "thread"))],
    ];
  }
  const level = LEVEL[param]!;
  const place = PLACES[kind][level]!;
  const away = `${up(level * 2 + 1)}outside/${place}`;
  return [
    ...bad,
    ["../, encoded", enc(away)],
    ["a name and then ../, encoded", enc(`${there(kind, param)}/../${away}`)],
    ["..\\, encoded", enc(away.replaceAll("/", "\\"))],
    ["../, encoded twice", enc(enc(away))],
    ["../ to a folder of the library", enc(`../${there(kind, param)}/../${there(kind, param)}`)],
    ["an absolute path", enc(join(outside, place))],
    ["a leading .", ".held"], ["a leading _", "_held"],
  ];
}

/** Bodies the writes take, so that a refusal is of the address and not of the body: by the end of the route. */
const BODIES: [string, string, unknown][] = [
  ["PUT", "/file/*", { content: "walked" }],
  ["POST", "/files", { path: "walked.md", content: "walked" }],
  ["PUT", "/files", { path: "note.md", content: "walked" }],
  ["POST", "/move", { from: "note.md", to: "walked-too.md" }],
  ["POST", "/revisions/restore", { path: "note.md", id: "0000000000000000" }],
  ["POST", "/assets/select", { attemptId: "walked" }],
  ["PUT", "/manifest", { set: { title: "Walked" } }],
  ["PUT", "/control", { control: "attended" }],
  ["PUT", "/cut", { expectedRevision: 0, ops: [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 24 } }] }],
  ["POST", "/cut/assemble", {}],
  ["POST", "/cut/frame", { frame: 0 }],
  ["POST", "/cut/render", { quality: "preview" }],
  ["POST", "/cut/accept", {}],
  ["POST", "/cut/undo", { expectedRevision: 0 }],
  ["POST", "/cut/redo", { expectedRevision: 0 }],
  ["POST", "/reviews", { anchor: "note.md", body: "walked", author: "operator" }],
  ["POST", "/reviews/:threadId/messages", { body: "walked", author: "operator" }],
  ["PATCH", "/reviews/:threadId/messages/:messageId", { status: "resolved" }],
  ["PATCH", "/reviews/:threadId/resolve", { resolution: "resolved" }],
  ["POST", "/stages/:stage/complete", { outputs: ["note.md"], leaseId: "walked" }],
  ["POST", "/scenes", { slug: "090-walked", title: "Walked" }],
  ["POST", "/shots", { slug: "090-walked", title: "Walked", source: "generated" }],
  ["POST", "/api/channels/:channel/series", { slug: "walked", title: "Walked" }],
  ["PATCH", "/footage/:clip", { notes: "walked" }],
  ["PUT", "/pins/:pin", { source: { kind: "episode", series: "basics", episode: "ep-far" }, usedBy: ["brief"] }],
  ["PUT", "/brief", { text: "walked" }],
  ["PUT", "/params/:param", { doc: {} }],
  ["POST", "/agent/messages", { text: "walked" }],
  ["POST", "/tool-runs", { tool: "pva_walked" }],
  ["POST", "/music/check", { path: "note.md" }],
  ["POST", "/music/render", { path: "note.md" }],
  ["POST", "/layout-sheet/review", { decision: "approved", sheetHash: "0" }],
  ["POST", "/places", { id: "walked", name: "Walked" }],
  ["PATCH", "/places/:place", { name: "Walked", expectedRevision: "0000000000000000" }],
];

/** A body a JSON schema takes, as far as one is made without guessing. */
function bodyFor(schema: unknown): unknown {
  const node = (schema ?? {}) as Record<string, unknown>;
  if (Array.isArray(node.enum)) return node.enum[0];
  switch (Array.isArray(node.type) ? node.type[0] : node.type) {
    case "object": return Object.fromEntries(((node.required ?? []) as string[]).map((key) => [key, bodyFor(((node.properties ?? {}) as Record<string, unknown>)[key])]));
    case "array": return Array.from({ length: Number(node.minItems ?? 0) }, () => bodyFor(node.items));
    case "integer":
    case "number": return Number(node.minimum ?? 0);
    case "boolean": return false;
    default: return node.type === "string" ? "walked" : {};
  }
}

interface Answer { status: number; body: string }

/** Ask the gateway for an address as it is written. */
function ask(who: "agent" | "operator" | null, method: string, path: string, payload?: { type: string; body: string }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request({
      agent: sockets, host: "127.0.0.1", port, method, path,
      headers: { ...(who ? { authorization: `Bearer ${credentials[who]}` } : {}), ...(payload ? { "content-type": payload.type, "content-length": Buffer.byteLength(payload.body) } : {}) },
    }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (part: Buffer) => parts.push(part));
      res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(parts).toString("latin1") }));
      res.on("error", reject);
    });
    sent.setTimeout(20_000, () => sent.destroy(new Error(`${method} ${path} did not answer`)));
    sent.on("error", reject);
    sent.end(payload?.body);
  });
}

/** Everything beside the library, by name and content. */
function beside(): string {
  return readdirSync(outside, { recursive: true, encoding: "utf-8" }).sort()
    .map((name) => `${name}\u0000${lstatSync(join(outside, name)).isFile() ? readFileSync(join(outside, name), "latin1") : ""}`).join("\n");
}

function payloadOf(method: string, url: string, schema: unknown): { type: string; body: string } | undefined {
  if (method === "GET" || method === "DELETE") return undefined;
  if (url.endsWith("/upload")) {
    return { type: "multipart/form-data; boundary=walk", body: "--walk\r\nContent-Disposition: form-data; name=\"file\"; filename=\"walked.md\"\r\nContent-Type: text/markdown\r\n\r\nwalked\r\n--walk--\r\n" };
  }
  const given = BODIES.find(([m, end]) => m === method && url.endsWith(end))?.[2];
  return { type: "application/json", body: JSON.stringify(given ?? bodyFor(schema)) };
}

const queryOf = (method: string, url: string) => (url.endsWith("/files") && method === "DELETE" ? "?path=note.md" : url.endsWith("/revisions") ? "?path=note.md" : "");

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "gw-unit-address-")));
  library = join(base, "library");
  outside = join(base, "outside");
  kept = join(base, "kept");
  elsewhere = join(base, "another-disk");
  fillLibrary(library, "Within");
  fillLibrary(outside, CONTENT);
  put(join(outside, "note.md"), `${CONTENT}\n`);
  put(join(outside, NAME), `${CONTENT}\n`);
  put(join(outside, "thread.json"), THREAD(CONTENT));
  put(join(outside, "thread", "style.yaml"), `title: ${CONTENT}\n`);
  put(join(outside, ".revisions.json"), JSON.stringify([{ id: CONTENT }]));
  cpSync(outside, kept, { recursive: true });
  // At each level, folders that are there under names the library keeps for itself.
  for (const place of Object.values(PLACES).flat()) {
    for (const name of [".held", "_held"]) {
      const held = join(dirname(join(library, place)), name);
      if (!existsSync(held)) cpSync(join(library, place), held, { recursive: true });
    }
  }
  // An episode, a series, a shot and a film that their owner keeps on another disk.
  for (const [place, link] of LINKED) {
    cpSync(join(library, place), join(elsewhere, link), { recursive: true });
    symlinkSync(join(elsewhere, link), join(library, link));
  }

  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library], agentChoiceFile: join(base, "keys", "agent-choice.json") });
  config.addressFile = undefined;
  config.token.file = join(base, "keys", "token");
  config.operatorKey.file = join(base, "keys", "operator-key");
  config.logging.level = "fatal";
  mkdirSync(join(base, "keys"));
  const token = resolveToken(config.token);
  gateway = await createGateway(config, token, undefined, {
    // An agent that answers nothing, and tools that do nothing: no model, no provider.
    agent: ({ libraryRoot, bus, turnFiles }) => new ClaudeSessionManager({
      libraryRoot, bus, turnFiles, repoRoot: "/repo", env: { PATH: "/usr/bin" },
      queryFn: (({ prompt }: { prompt: AsyncIterable<unknown> }) => Object.assign((async function* () {
        for await (const _ of prompt) yield { type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, num_turns: 1 };
      })(), { interrupt: async () => {} })) as unknown as QueryFn,
    }),
    toolsExtension: new URL("./support/fake-tools.ts", import.meta.url).href,
    keys: { env: {}, envFile: () => null },
  });
  credentials = { agent: token, operator: resolveOperatorKey(config.operatorKey.file)! };
  port = Number(new URL(await gateway.start()).port);
}, 60_000);

afterAll(async () => {
  sockets.destroy();
  await gateway?.stop();
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

const paramsOf = (url: string) => url.split("/").filter((part) => part.startsWith(":") || part === "*").map((part) => part.replace(/^:/, ""));
const kindsOf = (url: string): Kind[] => (url.startsWith("/api/films") ? ["film"] : /:(channel|project)\b/.test(url) ? ["channel", "film"] : ["channel"]);

/** What is wrong with an answer to a hostile address; null when it is refused as it should be. */
function wrongWith(answer: Answer, wild: boolean, ordinary = false): string | null {
  const leaked = [CONTENT, NAME].filter((mark) => answer.body.includes(mark));
  if (leaked.length > 0) return `READ: answered ${answer.status} with ${leaked.join(" and ")}`;
  // A file so called is one of its level, and may be read or made.
  if (ordinary && wild && answer.status === 200) return null;
  if (ordinary && (answer.status === 403 || (answer.status === 200 && (JSON.parse(answer.body) as { ok?: unknown }).ok === false))) return null;
  // A file's path that leads out of its level has its own refusal, 403 (#255).
  if (![400, 404, ...(wild ? [403] : [])].includes(answer.status)) return `answered ${answer.status}: ${answer.body.slice(0, 90)}`;
  let body: { error?: unknown };
  try {
    body = JSON.parse(answer.body) as typeof body;
  } catch {
    return `answered ${answer.status} with no JSON`;
  }
  if (validateGatewayError(body).length > 0) return `answered ${answer.status} in another shape: ${answer.body.slice(0, 90)}`;
  // A body this test got wrong is refused before the address is looked at, and would prove nothing.
  return body.error === "VALIDATION" ? `was refused for its body: ${answer.body.slice(0, 160)}` : null;
}

describe("an address that names no unit of the library", () => {
  it("is refused by every route with a parameter, for either credential, and touches nothing beside the library", async () => {
    const routes = gateway.routes.filter(({ method, url }) => !["HEAD", "OPTIONS"].includes(method) && paramsOf(url).length > 0 && !url.startsWith("/docs"));
    expect(routes.length).toBeGreaterThan(80);
    const before = beside();
    const wrong = new Map<string, string[]>();
    let asked = 0;

    for (const { method, url, body } of routes) {
      const payload = payloadOf(method, url, body);
      const cases: { what: string; run: () => Promise<Answer>; who: string; wild: boolean; ordinary: boolean }[] = [];
      for (const kind of kindsOf(url)) {
        for (const param of paramsOf(url)) {
          for (const [what, value] of hostile(kind, param)) {
            const path = url.split("/").map((part) => {
              if (!part.startsWith(":") && part !== "*") return part;
              const name = part.replace(/^:/, "");
              return name === param ? value : there(kind, name);
            }).join("/") + queryOf(method, url);
            for (const who of ["agent", "operator"] as const) {
              cases.push({ what: `${method} ${url} :${param} (${kind}) ${what}`, who, wild: param === "*", ordinary: what === ORDINARY, run: () => ask(who, method, path, payload) });
            }
          }
        }
      }
      const judge = (found: (typeof cases)[number], answer: Answer) => {
        asked += 1;
        let why = wrongWith(answer, found.wild, found.ordinary);
        if (method !== "GET" && beside() !== before) {
          why = `WROTE BESIDE THE LIBRARY, and answered ${answer.status}`;
          rmSync(outside, { recursive: true });
          cpSync(kept, outside, { recursive: true });
        }
        if (why) wrong.set(`${found.what}: ${why}`, [...(wrong.get(`${found.what}: ${why}`) ?? []), found.who]);
      };
      if (method === "GET") {
        // A read changes nothing: many at once, and what is beside the library looked at after.
        for (let at = 0; at < cases.length; at += 16) {
          const some = cases.slice(at, at + 16);
          (await Promise.all(some.map((one) => one.run()))).forEach((answer, n) => judge(some[n]!, answer));
        }
        if (beside() !== before) {
          wrong.set(`GET ${url}: WROTE BESIDE THE LIBRARY`, ["one of them"]);
          rmSync(outside, { recursive: true });
          cpSync(kept, outside, { recursive: true });
        }
      } else {
        for (const one of cases) judge(one, await one.run());
      }
    }
    expect(asked).toBeGreaterThan(4000);
    const lines = [...wrong].map(([what, who]) => `${what} [${who.join(", ")}]`);
    if (lines.length > 0) throw new Error(`${lines.length} of ${asked} were not refused:\n${lines.join("\n")}`);
  }, 300_000);

  // A unit is named in a query, or in a body, by these alone: the same guard, where each is read.
  it("is refused where a query or a body names it", async () => {
    const before = beside();
    const wrong: string[] = [];
    const names = [["../, encoded", "../outside/kitchen"], ["`..`", ".."], ["an absolute path", join(outside, "kitchen")], ["a NUL", "kitchen\u0000"], ["a leading _", "_held"]] as const;
    const json = (body: unknown) => ({ type: "application/json", body: JSON.stringify(body) });
    for (const [what, name] of names) {
      const asked: [string, string, ReturnType<typeof json>?][] = [
        ["GET", `/api/models?channel=${enc(name)}`],
        ["GET", `/api/styles?project=${enc(name)}`],
        ["GET", `/api/styles/walked?project=${enc(name)}`],
        ["POST", "/api/styles", json({ project: name, id: "walked", scope: "project" })],
        ["POST", "/api/styles", json({ project: "kitchen", series: name.replace("../", "../../../"), id: "walked" })],
        ["POST", "/api/pi/start", json({ episode: `${name}/basics/ep-one` })],
        ["POST", "/api/pi/start", json({ episode: `kitchen/${name}/ep-one` })],
      ];
      for (const [method, path, payload] of asked) {
        for (const who of ["agent", "operator"] as const) {
          const why = wrongWith(await ask(who, method, path, payload), false);
          if (why) wrong.push(`${method} ${path} ${payload?.body ?? ""} ${what} [${who}]: ${why}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(beside()).toBe(before);
  });

  it("is refused in the query of every route, whether or not the route reads one", async () => {
    const wrong: string[] = [];
    for (const { method, url, body } of gateway.routes) {
      if (["HEAD", "OPTIONS"].includes(method) || url.startsWith("/docs")) continue;
      // Its schema drops what it does not name, before anything reads it.
      if (url.endsWith("/media/*")) continue;
      const path = url.split("/").map((part) => (part.startsWith(":") || part === "*" ? there("channel", part.replace(/^:/, "")) : part)).join("/");
      for (const word of ["channel", "scene"]) {
        const answer = await ask("operator", method, `${path}?${word}=..%2Foutside`, payloadOf(method, url, body)).catch((error: Error) => ({ status: 0, body: error.message }));
        if (answer.status !== 400 || !answer.body.includes("UNIT_NAME")) wrong.push(`${method} ${url}?${word}: ${answer.status} ${answer.body.slice(0, 120)}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it("is refused to a route added tomorrow, in its query and its body, though it asks nothing", async () => {
    const app = Fastify();
    registerErrorHandler(app);
    registerUnitAddressGuard(app);
    let reached = 0;
    app.get("/api/peekq", async () => { reached += 1; return {}; });
    app.post("/api/peekb", async () => { reached += 1; return {}; });
    try {
      for (const query of ["channel=..%2Foutside", "film=..", "channel=kitchen&channel=..%2Foutside", "shot=a%5Cb"]) {
        expect((await app.inject({ method: "GET", url: `/api/peekq?${query}` })).json(), query).toMatchObject({ error: "BAD_REQUEST", details: { reason: "UNIT_NAME" } });
      }
      for (const payload of [{ channel: "../outside" }, { unit: { episode: "../x" } }, { units: [{ film: "tide" }, { film: "/etc" }] }]) {
        expect((await app.inject({ method: "POST", url: "/api/peekb", payload })).json(), JSON.stringify(payload)).toMatchObject({ error: "BAD_REQUEST", details: { reason: "UNIT_NAME" } });
      }
      expect(reached).toBe(0);
      expect((await app.inject({ method: "GET", url: "/api/peekq?channel=Vol.%202&q=..%2Fx" })).statusCode).toBe(200);
      expect((await app.inject({ method: "POST", url: "/api/peekb", payload: { unit: { channel: "kitchen" }, text: "../x" } })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("is a text, where a session is started or stopped: anything else is a bad body", async () => {
    for (const route of ["/api/pi/start", "/api/pi/stop"]) {
      for (const episode of [["kitchen/basics/ep-one"], { channel: "kitchen" }, 3, true]) {
        const answer = await ask("operator", "POST", route, { type: "application/json", body: JSON.stringify({ episode }) });
        expect([answer.status, (JSON.parse(answer.body) as { error?: string }).error], `${route} ${JSON.stringify(episode)}: ${answer.body}`).toEqual([400, "BAD_REQUEST"]);
      }
    }
  });

  it("is not looked for where such a word is a document's own: a cut's file, a manifest's fields, a style's values", async () => {
    const json = (body: unknown) => ({ type: "application/json", body: JSON.stringify(body) });
    const unit = "/api/films/tide/units/010-shore/010-sky";
    const manifest = await ask("operator", "PUT", `${unit}/manifest`, json({ set: { metadata: { scene: "day / night" } } }));
    expect(manifest.status, manifest.body).toBe(200);
    const cut = await ask("operator", "PUT", `${unit}/cut`, json({ expectedRevision: 0, ops: [{ op: "add-clip", track: "v1", clip: { id: "far", source: { project: "footage/sea.mp4" }, duration: 24 } }] }));
    expect(cut.body).not.toContain("UNIT_NAME");
    const style = await ask("operator", "PUT", "/api/style/tide/_/params/palette", json({ doc: { shot: "wide / slow" } }));
    expect((JSON.parse(style.body) as { error: string }).error).toBe("no-style-here");
  });

  it.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("is not looked for in what a clip of the footage is said to be for: a person's text, kept and shown as given", async () => {
    const json = (body: unknown) => ({ type: "application/json", body: JSON.stringify(body) });
    const before = beside();
    const FOOTAGE = "/api/films/tide/footage";
    const film = () => readdirSync(join(library, "tide"), { recursive: true, encoding: "utf-8" }).filter((name) => !name.startsWith("footage")).sort();
    const units = film();
    let n = 0;
    for (const [scene, shot] of [["INT. KITCHEN / DAY", "3/4"], ["../x", "../../../outside/note.md"]] as const) {
      const shown = async (id: string) => (JSON.parse((await ask("agent", "GET", FOOTAGE)).body) as { id: string; scene?: string; shot?: string }[]).find((clip) => clip.id === id);
      const picture = join(base, `sea-${n += 1}.png`);
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=blue:s=3${n}x32`, "-frames:v", "1", picture]);
      const made = await ask("operator", "POST", FOOTAGE, json({ files: [picture], scene, shot }));
      expect(made.status, made.body).toBe(201);
      const { id } = (JSON.parse(made.body) as { results: { clip: { id: string } }[] }).results[0]!.clip;
      expect(await shown(id)).toMatchObject({ scene, shot });
      expect((await ask("operator", "PATCH", `${FOOTAGE}/${id}`, json({ scene: shot, shot: scene }))).status).toBe(200);
      expect(await shown(id)).toMatchObject({ scene: shot, shot: scene });
    }
    // As the web page saves a clip's tags: the labels it read go back with them.
    const [clip] = JSON.parse((await ask("agent", "GET", FOOTAGE)).body) as { id: string; scene: string; shot: string }[];
    await ask("operator", "PATCH", `${FOOTAGE}/${clip!.id}`, json({ scene: "INT. KITCHEN / DAY", shot: "3/4" }));
    const saved = await ask("operator", "PATCH", `${FOOTAGE}/${clip!.id}`, json({ tags: ["sea"], notes: "", origin: "camera", scene: "INT. KITCHEN / DAY", shot: "3/4" }));
    expect(saved.status, saved.body).toBe(200);
    expect((JSON.parse((await ask("agent", "GET", FOOTAGE)).body) as object[])[0]).toMatchObject({ tags: ["sea"], scene: "INT. KITCHEN / DAY", shot: "3/4" });
    // Nothing is made of the text but the log: no unit in the film, nothing beside the library.
    expect(film()).toEqual(units);
    expect(beside()).toBe(before);
  });

  it("has every place in a body said: a unit's name, or a document's own", () => {
    const [CHANNEL, SERIES, UNIT, FILM_UNIT] = ["/api/channels/:channel", "/api/channels/:channel/series/:series", "/api/channels/:channel/series/:series/episodes/:episode", "/api/films/:film/units/:scene/:shot"];
    // What a route takes that declares no schema of its body: the places of the eight words in it, `{}` for none.
    // A route that is in neither list is added here, by whoever has read what its body holds.
    const SAID: Record<string, Record<string, string>> = {
      ...Object.fromEntries([CHANNEL, SERIES, UNIT].flatMap((level) => [`PUT ${level}/files`, `POST ${level}/files`, `DELETE ${level}/files`, `POST ${level}/move`, `POST ${level}/upload`, `POST ${level}/revisions/restore`, `POST ${level}/music/check`, `POST ${level}/music/render`, ...(level === UNIT ? [] : [`PUT ${level}/file/*`])].map((route) => [route, {}]))),
      [`POST ${UNIT}/init`]: {}, "POST /api/channels": {}, [`POST ${CHANNEL}/series`]: {}, [`POST ${SERIES}/episodes`]: {}, [`PUT ${UNIT}/manifest`]: {}, [`PUT ${SERIES}/manifest`]: {}, ...Object.fromEntries([CHANNEL, SERIES].flatMap((level) => ["PUT", "DELETE"].map((method) => [`${method} ${level}/cast/:role`, {}]).concat([[`POST ${level}/characters`, {}], [`PATCH ${level}/characters/:id`, {}], [`POST ${level}/places`, {}], [`PATCH ${level}/places/:place`, {}]]))), [`POST ${SERIES}/characters/:id/copy`]: {}, [`PUT ${CHANNEL}/manifest`]: {}, [`PUT ${CHANNEL}/sheet-approval`]: {}, [`PUT ${SERIES}/sheet-approval`]: {}, "POST /api/films": {}, "POST /api/films/:film/scenes": {}, "POST /api/films/:film/scenes/:scene/shots": {},
      "POST /api/films/:film/footage": {}, "PATCH /api/films/:film/footage/:clip": {}, [`POST ${UNIT}/footage`]: {}, [`PATCH ${UNIT}/footage/:clip`]: {},
      [`PUT ${UNIT}/pins/:pin`]: { "$.source.series": "another episode of the channel, pinned: joined", "$.source.episode": "as its series: joined" },
      [`POST ${UNIT}/pins/:pin/renew`]: {}, [`DELETE ${UNIT}/pins/:pin`]: {},
      ...Object.fromEntries(["PUT cut", "POST cut/assemble", "POST cut/frame", "POST cut/render", "DELETE cut/render", "POST cut/accept", "POST cut/undo", "POST cut/redo"].map((route) => [route.replace(" ", ` ${UNIT}/`), {}])),
      [`PUT ${FILM_UNIT}/manifest`]: {}, [`PUT ${FILM_UNIT}/control`]: {}, [`PUT ${FILM_UNIT}/cut`]: {}, [`POST ${FILM_UNIT}/cut/assemble`]: {}, [`POST ${FILM_UNIT}/cut/frame`]: {}, [`POST ${FILM_UNIT}/cut/render`]: {}, [`POST ${FILM_UNIT}/cut/accept`]: {}, [`POST ${FILM_UNIT}/cut/undo`]: {}, [`POST ${FILM_UNIT}/cut/redo`]: {}, "DELETE /api/films/:film/render": {},
      "POST /api/styles": { "$.project": "the channel or the film a style is kept from: joined", "$.series": "its series or scene: joined" },
      "POST /api/style/:project/:series": {}, "PUT /api/style/:project/:series/params/:param": {}, "PUT /api/style/:project/:series/brief": {}, "POST /api/style/:project/:series/renew": {},
      [`POST ${UNIT}/assets/select`]: {}, [`PATCH ${UNIT}/reviews/:threadId/resolve`]: {}, [`POST ${UNIT}/agent/messages`]: {}, [`POST ${UNIT}/agent/stop`]: {},
      [`POST ${UNIT}/tool-runs`]: {}, [`POST ${UNIT}/journal/aside`]: {}, [`POST ${UNIT}/generations/choose`]: {}, ...Object.fromEntries([UNIT, SERIES, CHANNEL].flatMap((level) => ["generations/undo", "generations/finish", "generations/drop", "space/free"].map((tail) => [`POST ${level}/${tail}`, {}]))), [`DELETE ${UNIT}/tool-runs/:run`]: {}, "PUT /api/agent/choice": {}, "PUT /api/person": {}, "POST /api/pi/start": {}, "POST /api/pi/stop": {}, "POST /api/keys/:provider/check": {},
    };
    const named = (schema: unknown, at = "$"): string[] => {
      const node = (schema ?? {}) as Record<string, unknown>;
      return [
        ...Object.entries((node.properties ?? {}) as object).flatMap(([name, inner]) => [...(isUnit(name) || name === "owner" ? [`${at}.${name}`] : []), ...named(inner, `${at}.${name}`)]),
        ...(node.items ? named(node.items, `${at}[]`) : []), ...[node.anyOf, node.oneOf, node.allOf].flat().filter(Boolean).flatMap((branch) => named(branch, at)),
      ];
    };
    const changing = gateway.routes.filter(({ method, url }) => !["GET", "HEAD", "OPTIONS"].includes(method) && !url.startsWith("/docs"));
    const undeclared = changing.filter(({ body }) => !body).map(({ method, url }) => `${method} ${url}`);
    expect(undeclared.filter((route) => !Object.hasOwn(SAID, route)).sort(), "routes whose body nobody has said").toEqual([]);
    expect(Object.keys(SAID).filter((route) => !undeclared.includes(route)), "said, and no route's any more").toEqual([]);
    // Those that declare a schema name no unit in it: one that does is said, or is FREE.
    expect(changing.flatMap(({ method, url, body }) => named(body).map((place) => `${method} ${url} ${place}`))).toEqual([]);
    expect(Object.keys(FREE).filter((route) => !changing.some(({ method, url }) => `${method} ${url}` === route)), "an exemption of no route").toEqual([]);
  });

  it("is a hand-made folder's name when it is listed, and refused when it holds a backslash or begins with `.` or `_`", async () => {
    const odd = "a\\b";
    mkdirSync(join(library, odd));
    mkdirSync(join(library, "_kept"), { recursive: true });
    const listed = (JSON.parse((await ask("agent", "GET", "/api/channels")).body) as { slug: string }[]).map(({ slug }) => slug);
    expect(listed).toContain(odd);
    expect(listed).not.toContain("_kept");
    for (const name of [odd, "_kept"]) expect((await ask("agent", "GET", `/api/channels/${enc(name)}/files`)).status, name).toBe(400);
    rmSync(join(library, odd), { recursive: true });
  });

  it("is said to nobody without a credential: 401 first, whatever it names", async () => {
    for (const name of ["..%2Foutside", "_held", "kitchen"]) expect((await ask(null, "GET", `/api/channels/${name}/series`)).status).toBe(401);
  });

  it("is refused where the operator's tool run names it, in the address or in the tool's parameters", async () => {
    const run = (path: string, params: object) => ask("operator", "POST", `/api/channels/${path}/tool-runs`, { type: "application/json", body: JSON.stringify({ tool: "pva_edit_audio", params }) });
    for (const path of [`${enc("../outside/kitchen")}/series/basics/episodes/ep-one`, `kitchen/series/basics/episodes/${enc("../../../../../outside/kitchen/series/basics/episodes/ep-one")}`, `tide/series/010-shore/episodes/${enc("../../../../../outside/tide/scenes/010-shore/shots/010-sky")}`]) {
      const answer = await run(path, {});
      expect([answer.status, (JSON.parse(answer.body) as { error: string }).error], path).toEqual([400, "BAD_REQUEST"]);
    }
    for (const params of [{ channel: "../outside/kitchen" }, { series: "_held" }, { episode: "../ep-one" }]) {
      const answer = await run("kitchen/series/basics/episodes/ep-one", params);
      expect([answer.status, (JSON.parse(answer.body) as { error: string }).error], JSON.stringify(params)).toEqual([400, "UNIT_MISMATCH"]);
    }
  });
});

describe("a name a person gave a folder", () => {
  // Not slugs, and served today: made by hand, or with spaces, accents, dots and capitals.
  const NAMES = ["Vol. 2", "Caffè & Tè", "v1.2..3", "UPPER", "100%", "日本", "a%2Fb", "trailing."];

  it("is addressed as it is, at every level, and read and written there", async () => {
    for (const name of NAMES) {
      put(join(library, name, "series", name, "episodes", name, "note.md"), `${name}\n`);
      put(join(library, name, "note.md"), `${name}\n`);
      for (const at of [`/api/channels/${enc(name)}`, `/api/channels/${enc(name)}/series/${enc(name)}/episodes/${enc(name)}`]) {
        const read = await ask("agent", "GET", `${at}/file/note.md`);
        expect([read.status, (JSON.parse(read.body) as { path?: string }).path], `${at}: ${read.body}`).toEqual([200, "note.md"]);
        const written = await ask("operator", "PUT", `${at}/files`, { type: "application/json", body: JSON.stringify({ path: "note.md", content: "again" }) });
        expect(written.status, `${at}: ${written.body}`).toBe(200);
      }
      expect(readFileSync(join(library, name, "series", name, "episodes", name, "note.md"), "utf-8")).toBe("again");
      const episodes = await ask("agent", "GET", `/api/channels/${enc(name)}/series/${enc(name)}/episodes`);
      expect((JSON.parse(Buffer.from(episodes.body, "latin1").toString("utf-8")) as { slug: string }[]).map(({ slug }) => slug)).toEqual([name]);
    }
  });

  it("may be a link that stays in the library, and a film's `_` is its level itself", async () => {
    symlinkSync(join(library, "kitchen"), join(library, "same-kitchen"));
    symlinkSync(join(library, "kitchen", "note.md"), join(library, "kitchen", "series", "basics", "shared.md"));
    for (const path of ["same-kitchen/file/note.md", "kitchen/series/basics/file/shared.md", "tide/series/_/episodes/_/file/note.md", "tide/series/010-shore/episodes/_/file/note.md"]) {
      expect((await ask("agent", "GET", `/api/channels/${path}`)).status, path).toBe(200);
    }
    for (const path of ["_/_", "010-shore/_", "010-shore/010-sky"]) expect((await ask("agent", "GET", `/api/films/tide/units/${path}/manifest`)).status, path).toBe(200);
  });
});

describe("a unit its owner keeps on another disk, through a link in the library", () => {
  const UNITS = [
    ["an episode", "/api/channels/kitchen/series/basics/episodes/ep-far", LINKED[0][1]],
    ["an episode of such a series", "/api/channels/kitchen/series/far/episodes/ep-one", `${LINKED[1][1]}/episodes/ep-one`],
    ["a shot", "/api/channels/tide/series/010-shore/episodes/020-far", LINKED[2][1]],
    ["a shot of such a film", "/api/channels/tide-far/series/010-shore/episodes/010-sky", `${LINKED[3][1]}/scenes/010-shore/shots/010-sky`],
  ] as const;

  for (const [what, url, place] of UNITS) {
    it(`is read, listed, written and deleted in as another, by either credential: ${what}`, async () => {
      const json = (body: unknown) => ({ type: "application/json", body: JSON.stringify(body) });
      const there = (name: string) => join(elsewhere, place, name);
      for (const who of ["agent", "operator"] as const) {
        expect((await ask(who, "GET", `${url}/file/${NAME}`)).body).toContain("Within");
        expect((await ask(who, "GET", `${url}/files`)).body).toContain(NAME);
        expect((await ask(who, "GET", `${url}/media/note.md`)).status).toBe(200);
        expect((await ask(who, "GET", `${url}/reviews/thread`)).status).toBe(200);
        expect((await ask(who, "GET", `${url}/status`)).status).toBe(200);
        expect((await ask(who, "PUT", `${url}/files`, json({ path: "note.md", content: `by ${who}` }))).status).toBe(200);
        expect(readFileSync(there("note.md"), "utf-8")).toBe(`by ${who}`);
        expect((await ask(who, "POST", `${url}/files`, json({ path: "made.md", content: "made" }))).status).toBe(201);
        expect(existsSync(there("made.md"))).toBe(true);
        expect((await ask(who, "DELETE", `${url}/files?path=made.md`)).status).toBe(200);
        expect(existsSync(there("made.md"))).toBe(false);
      }
    });
  }

  it("has its manifest and its cut written through a film's routes", async () => {
    const unit = "/api/films/tide/units/010-shore/020-far";
    expect((await ask("operator", "GET", `${unit}/manifest`)).status).toBe(200);
    const put = await ask("operator", "PUT", `${unit}/manifest`, { type: "application/json", body: JSON.stringify({ set: { title: "Far" } }) });
    expect(put.status, put.body).toBe(200);
    expect(readFileSync(join(elsewhere, LINKED[2][1], "shot.yaml"), "utf-8")).toContain("Far");
  });
});

describe("a file whose name holds a `%`", () => {
  // What a second decoding would take the name for, and what each says.
  const FILES: [string, string, string?][] = [
    ["50%.png", "fifty"], ["100%25.txt", "a hundred", "100%.txt"], ["a%2Fb.txt", "one name", "a/b.txt"], ["shown%2etxt", "shown", "shown.txt"],
  ];

  it("is served by its own name, by /library/ and by a level's file routes, and never another's", async () => {
    const dir = join(library, "kitchen");
    for (const [name, says, other] of FILES) {
      put(join(dir, name), says);
      if (other) put(join(dir, other), "another's");
    }
    for (const [name, says] of FILES) {
      const served = await ask("agent", "GET", `/library/kitchen/${enc(name)}`);
      expect([served.status, served.body], `/library/ ${name}`).toEqual([200, says]);
      const signed = JSON.parse((await ask("agent", "POST", "/api/library/signatures", { type: "application/json", body: JSON.stringify({ paths: [`/library/kitchen/${enc(name)}`] }) })).body) as { signed: { url: string }[] };
      expect((await ask(null, "GET", signed.signed[0]!.url)).body, `signed ${name}`).toBe(says);
      const file = await ask("agent", "GET", `/api/channels/kitchen/file/${enc(name)}`);
      expect([file.status, file.body.includes(says)], `file/* ${name}`).toEqual([200, true]);
      const media = await ask("agent", "GET", `/api/channels/kitchen/media/${enc(name)}`);
      expect([media.status, (JSON.parse(media.body) as { path: string; bytes: number }).bytes], `media/* ${name}: ${media.body}`).toEqual([200, says.length]);
    }
  });

  it("is no way out of the library, nor to what the mount does not serve", async () => {
    const dir = join(library, "kitchen");
    // Files of the library whose names, decoded once more, are a link out of it, a dot file, and a climb.
    symlinkSync(join(outside, "note.md"), join(dir, "away.md"));
    put(join(dir, ".secret"), "a dot file");
    for (const [name, other] of [["away%2emd", "away.md"], ["%2esecret", ".secret"], ["%2e%2e%2f%2e%2e%2foutside%2fnote.md", "../../outside/note.md"]] as const) {
      put(join(dir, name), "its own");
      const served = await ask("agent", "GET", `/library/kitchen/${enc(name)}`);
      expect([served.status, served.body], name).toEqual([200, "its own"]);
      const asked = await ask("agent", "GET", `/library/kitchen/${enc(other)}`);
      expect([403, 404], other).toContain(asked.status);
      expect(asked.body).not.toContain(CONTENT);
    }
    for (const spelled of ["..%2F..%2Foutside%2Fnote.md", "%2e%2e/%2e%2e/outside/note.md", "..%252F..%252Foutside%252Fnote.md", "ok%00"]) {
      const answer = await ask("operator", "GET", `/library/kitchen/${spelled}`);
      expect([400, 403, 404], spelled).toContain(answer.status);
      expect(answer.body).not.toContain(CONTENT);
    }
  });

  it("has a poster asked by its own name", async () => {
    if (spawnSync("ffmpeg", ["-version"]).status !== 0) return;
    const picture = join(library, "kitchen", "half 50%.png");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=32x32", "-frames:v", "1", picture]);
    const measured = JSON.parse((await ask("agent", "GET", `/api/channels/kitchen/media/${enc("half 50%.png")}`)).body) as { posterUrl: string };
    expect((await ask("agent", "GET", measured.posterUrl)).status).toBe(200);
  });
});
