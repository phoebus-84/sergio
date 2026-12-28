// What is asked of one review thread at the same moment (#424): each request
// changes the thread the one before it left, so nothing that was answered as
// done is lost, and an event says only what the thread holds.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import type { GatewayEvent } from "../src/events/bus.js";
import { movesBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { newRequestKey, REQUEST_KEY_HEADER } from "@studio/contracts/src/request-key.mjs";

interface Message { id: string; author: string; body: string; status?: string }
interface Thread { id: string; messages: Message[]; updatedAt: string }

/** The levels that have threads: each unit's folder, and its address. */
const UNITS = [
  ["an episode", "harbour/series/boats/episodes/one", "harbour/series/boats/episodes/one"],
  ["a shot", "tide/scenes/shore/shots/close", "tide/series/shore/episodes/close"],
  ["a scene", "tide/scenes/shore", "tide/series/shore/episodes/_"],
  ["a film", "tide", "tide/series/_/episodes/_"],
] as const;
const REPLIES = 60;

const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let root: string;
let keys: string;
let person = "";
let heard: GatewayEvent[] = [];

const ask = async (method: "POST" | "PATCH", url: string, payload?: object, key?: string) => {
  const headers = { authorization: `Bearer ${person}`, ...(key ? { [REQUEST_KEY_HEADER]: key } : {}) };
  const res = await gateway.app.inject({ method, url: `/api/channels/${url}`, headers, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() };
};
const fileOf = (dir: string, id: string) => join(root, dir, "reviews", `${id}.json`);
const onDisk = (dir: string, id: string) => JSON.parse(readFileSync(fileOf(dir, id), "utf-8")) as Thread;
/** A thread on disk with one message of the person's. */
const kept = (dir: string, id: string) => {
  const at = "2026-01-01T00:00:00.000Z";
  mkdirSync(join(root, dir, "reviews"), { recursive: true });
  writeFileSync(fileOf(dir, id), JSON.stringify({
    id, anchor: "script/scene-3", episodeSlug: "a/b/c", createdAt: at, updatedAt: at,
    messages: [{ id: "msg-first", author: "operator", body: "Too dark.", timestamp: at, status: "open" }],
  }));
};
const numbers = Array.from({ length: REPLIES }, (_, i) => i);

// Each look at the library asks the disk its questions in order, and is taken
// between what a route checks first and its turn. So what goes away at the
// n-th question, for each n until there are no more, goes at every point of
// it, however fast the machine is.
const beside = movesBeside(() => root);
/** Do `work(n)` once for each question asked meanwhile, `gone(n)` done at the n-th; how many there were. */
async function atEachQuestion(gone: (n: number) => void, work: (n: number) => Promise<void>): Promise<number> {
  for (let n = 1; ; n += 1) {
    let asked = 0;
    beside.left = 1;
    beside.when = () => {
      asked += 1;
      if (asked === n) gone(n);
      return false;
    };
    try {
      await work(n);
    } finally {
      beside.left = 0;
    }
    if (asked < n) return n - 1;
  }
}

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = mkdtempSync(join(tmpdir(), "gw-review-at-once-"));
  keys = mkdtempSync(join(tmpdir(), "gw-review-at-once-keys-"));
  for (const [, dir] of UNITS) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "tide/film.yaml"), "title: Tide\n");
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  gateway = await createGateway(config, resolveToken(config.token));
  person = readFileSync(config.operatorKey.file, "utf-8").trim();
  gateway.events.bus.subscribe({ channels: ["review"], isAlive: () => true, send: (event) => { heard.push(event); }, close: () => {} });
  await gateway.app.ready();
}, 60_000);
beforeEach(() => { heard = []; });
afterAll(async () => {
  beside.end();
  await gateway?.app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

describe.each(UNITS)("a thread of %s", (_what, dir, unit) => {
  it("holds every reply sent at once that was answered 201, each once, in the order the answers have", async () => {
    kept(dir, "many");
    const answers = await Promise.all(numbers.map((n) => ask("POST", `${unit}/reviews/many/messages`, { body: `reply ${n}` })));
    expect(answers.map(({ status }) => status)).toEqual(numbers.map(() => 201));
    const thread = onDisk(dir, "many");
    const ids = thread.messages.map(({ id }) => id);
    expect(ids).toHaveLength(REPLIES + 1);
    expect(new Set(ids).size).toBe(ids.length);
    expect(thread.messages.slice(1).map(({ body }) => body).sort()).toEqual(numbers.map((n) => `reply ${n}`).sort());
    // Each answer is the thread as it was with that reply its last.
    for (const { body } of answers) {
      const said = (body.thread as Thread).messages.map(({ id }) => id);
      expect(said.at(-1)).toBe(body.message.id);
      expect(said).toEqual(ids.slice(0, said.length));
    }
    expect(heard.map(({ type }) => type)).toEqual(numbers.map(() => "message-added"));
    expect(heard.map(({ data }) => data.messageId).sort()).toEqual(ids.slice(1).sort());
  });
});

const [, DIR, UNIT] = UNITS[0];

it("an edit, a status and a resolving that arrive among replies lose nothing, and nothing of theirs is lost", async () => {
  kept(DIR, "mixed");
  const thread = `${UNIT}/reviews/mixed`;
  const second = (await ask("POST", `${thread}/messages`, { body: "second" })).body.message.id as string;
  const answers = await Promise.all(numbers.flatMap((n) => [
    ask("POST", `${thread}/messages`, { body: `reply ${n}`, status: "open" }),
    ...(n === 10 ? [ask("PATCH", `${thread}/messages/msg-first`, { body: "Too dark at 0:42." })] : []),
    ...(n === 20 ? [ask("PATCH", `${thread}/messages/${second}`, { agentStatus: "done" })] : []),
    ...(n === 30 ? [ask("PATCH", `${thread}/resolve`)] : []),
  ]));
  expect(answers.map(({ status }) => status).filter((status) => status !== 201)).toEqual([200, 200, 200]);
  const { messages } = onDisk(DIR, "mixed");
  expect(messages).toHaveLength(REPLIES + 2);
  expect(messages[0]).toMatchObject({ id: "msg-first", body: "Too dark at 0:42.", status: "resolved" });
  expect(messages[1]).toMatchObject({ id: second, agentStatus: "done", status: "resolved" });
  // Resolved are those that were there then: as many as its answer has.
  const resolving = answers.find(({ status, body }) => status === 200 && (body.messages as Message[]).every((m) => m.status === "resolved"))!;
  expect(messages.map(({ status }) => status)).toEqual(messages.map((_, i) => (i < (resolving.body.messages as Message[]).length ? "resolved" : "open")));
});

it("a request key sent twice at once, among other replies, makes one reply", async () => {
  kept(DIR, "keyed");
  const url = `${UNIT}/reviews/keyed/messages`;
  const key = newRequestKey();
  const [first, again] = await Promise.all([ask("POST", url, { body: "once" }, key), ask("POST", url, { body: "once" }, key), ...numbers.map((n) => ask("POST", url, { body: `reply ${n}` }))]);
  expect([first!.status, again!.status]).toEqual([201, 201]);
  expect(again!.body.message.id).toBe(first!.body.message.id);
  const { messages } = onDisk(DIR, "keyed");
  expect(messages.filter(({ body }) => body === "once")).toHaveLength(1);
  expect(messages).toHaveLength(REPLIES + 2);
});

it("a thread removed among the replies: those answered after it 404, it is not made again, and no event is sent for them", async () => {
  const answered = new Set<number>();
  const id = (n: number) => `gone-${n}`;
  const asked = await atEachQuestion((n) => { rmSync(fileOf(DIR, id(n))); }, async (n) => {
    kept(DIR, id(n));
    heard = [];
    const statuses = (await Promise.all([0, 1, 2].map((i) => ask("POST", `${UNIT}/reviews/${id(n)}/messages`, { body: `reply ${i}` })))).map(({ status }) => status);
    statuses.forEach((status) => answered.add(status));
    const done = statuses.filter((status) => status === 201).length;
    expect(heard, `at question ${n}, answered ${statuses}`).toHaveLength(done);
    // There still only when no question was left to remove it at, or whole.
    if (existsSync(fileOf(DIR, id(n)))) expect(onDisk(DIR, id(n)).messages, `at question ${n}, answered ${statuses}`).toHaveLength(4);
  });
  expect(asked).toBeGreaterThan(0);
  expect([...answered].sort()).toEqual([201, 404]);
  for (let n = 1; n <= asked; n += 1) expect(existsSync(fileOf(DIR, id(n))), `removed at question ${n}`).toBe(false);
  for (const [method, tail, body] of [["POST", "/messages", { body: "b" }], ["PATCH", "/messages/msg-first", { status: "open" }], ["PATCH", "/resolve", undefined]] as const) {
    expect((await ask(method, `${UNIT}/reviews/${id(1)}${tail}`, body)).body).toMatchObject({ error: "THREAD_NOT_FOUND" });
  }
});

it("each change moves when the thread was changed, and one refused changes and says nothing", async () => {
  kept(DIR, "stamped");
  const thread = `${UNIT}/reviews/stamped`;
  for (const [method, tail, body] of [["POST", "/messages", { body: "b" }], ["PATCH", "/messages/msg-first", { status: "acknowledged" }], ["PATCH", "/resolve", undefined]] as const) {
    // As it was long ago.
    writeFileSync(fileOf(DIR, "stamped"), JSON.stringify({ ...onDisk(DIR, "stamped"), updatedAt: "2026-01-01T00:00:00.000Z" }));
    const { body: answer } = await ask(method, `${thread}${tail}`, body);
    const { updatedAt } = onDisk(DIR, "stamped");
    expect(updatedAt > "2026-01-01T00:00:00.000Z", `${method} ${tail}`).toBe(true);
    expect((answer.thread ?? answer).updatedAt).toBe(updatedAt);
  }
  const theirs = onDisk(DIR, "stamped");
  writeFileSync(fileOf(DIR, "stamped"), JSON.stringify({ ...theirs, messages: [{ ...theirs.messages[0], author: "pi" }] }));
  const before = readFileSync(fileOf(DIR, "stamped"), "utf-8");
  heard = [];
  expect((await ask("PATCH", `${thread}/messages/msg-first`, { body: "Other words.", status: "open" })).status).toBe(403);
  expect((await ask("PATCH", `${thread}/messages/none`, { status: "open" })).status).toBe(404);
  expect((await ask("PATCH", `${UNIT}/reviews/none/resolve`)).status).toBe(404);
  expect((await ask("PATCH", `${UNIT}/reviews/none/messages/msg-first`, { status: "open" })).status).toBe(404);
  expect(readFileSync(fileOf(DIR, "stamped"), "utf-8")).toBe(before);
  expect(heard).toEqual([]);
});

it("a thread opened on a unit removed meanwhile is refused 404, and the unit is not made again", async () => {
  const unit = (n: number) => join(root, "harbour/series/boats/episodes", `leaving-${n}`);
  const answers: { status: number; body: { error?: string } }[] = [];
  const asked = await atEachQuestion((n) => { rmSync(unit(n), { recursive: true }); }, async (n) => {
    mkdirSync(unit(n));
    heard = [];
    const answer = await ask("POST", `harbour/series/boats/episodes/leaving-${n}/reviews`, { anchor: "script", body: "Slower." });
    answers.push(answer);
    expect(heard, `at question ${n}`).toHaveLength(answer.status === 201 ? 1 : 0);
  });
  expect(asked).toBeGreaterThan(0);
  expect(answers.slice(0, asked).map(({ status, body }) => [status, body.error])).toEqual(Array.from({ length: asked }, () => [404, "EPISODE_NOT_FOUND"]));
  expect(answers.at(-1)!.status).toBe(201);
  for (let n = 1; n <= asked; n += 1) expect(existsSync(unit(n)), `removed at question ${n}`).toBe(false);
});

it.each([["a series", "harbour/series/boats/episodes/_"], ["a channel", "harbour/series/_/episodes/_"]])("%s has no threads of its own: one is refused, and nothing is made", async (_what, unit) => {
  const before = readdirSync(root, { recursive: true }).length;
  const opened = await ask("POST", `${unit}/reviews`, { anchor: "a", body: "b" });
  expect(opened.status).toBeGreaterThanOrEqual(400);
  expect(opened.status).toBeLessThan(500);
  expect((await ask("POST", `${unit}/reviews/none/messages`, { body: "b" })).status).toBe(opened.status);
  expect(readdirSync(root, { recursive: true })).toHaveLength(before);
});
