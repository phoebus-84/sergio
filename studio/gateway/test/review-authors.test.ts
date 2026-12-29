// Whose a message of a review thread is, is the credential's that sent it: a
// person's with the operator's key, the agent's with the gateway's token,
// whatever the body says. The words of a message are changed by whoever
// wrote it alone; where it stands is anyone's to say.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateReviewThread } from "@studio/contracts/src/review-thread.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { reviewTurn } from "../src/rpc/claude-manager.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { NO_AGENT } from "./support/no-agent.js";
import type { GatewayEvent } from "../src/events/bus.js";

type Who = "person" | "agent";
interface Message { id: string; author: string; body: string; status?: string; agentStatus?: string }
interface Thread { id: string; anchor: string; messages: Message[] }

const WHO: Who[] = ["person", "agent"];
const AUTHOR = { person: "operator", agent: "pi" } as const;
const REVIEWS = "/api/channels/harbour/series/boats/episodes/one/reviews";
const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let root: string;
let keys: string;
const tokens = { person: "", agent: "" };
let heard: GatewayEvent[] = [];

const ask = async (who: Who | null, method: "GET" | "POST" | "PATCH", url: string, payload?: object) => {
  const res = await gateway.app.inject({ method, url, ...(who ? { headers: { authorization: `Bearer ${tokens[who]}` } } : {}), ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() };
};
const file = (id: string) => join(root, "harbour/series/boats/episodes/one/reviews", `${id}.json`);
const onDisk = (id: string) => JSON.parse(readFileSync(file(id), "utf-8")) as Thread;
/** A thread on disk with a message of each, however it was written. */
const kept = (id: string): Thread => {
  const at = "2026-01-01T00:00:00.000Z";
  const thread = {
    id, anchor: "script/scene-3", episodeSlug: "harbour/boats/one", createdAt: at, updatedAt: at,
    messages: [
      { id: "msg-person", author: "operator", body: "Too dark at 0:42.", timestamp: at, status: "open" },
      { id: "msg-agent", author: "pi", body: "Lifted the shadows.", timestamp: at, status: "open" },
    ],
  };
  writeFileSync(file(id), JSON.stringify(thread, null, 2));
  return thread;
};

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = mkdtempSync(join(tmpdir(), "gw-review-authors-"));
  keys = mkdtempSync(join(tmpdir(), "gw-review-authors-keys-"));
  mkdirSync(join(root, "harbour/series/boats/episodes/one/reviews"), { recursive: true });
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent, undefined, NO_AGENT);
  tokens.person = readFileSync(config.operatorKey.file, "utf-8").trim();
  gateway.events.bus.subscribe({ channels: ["review"], isAlive: () => true, send: (event) => { heard.push(event); }, close: () => {} });
  await gateway.app.ready();
}, 60_000);
beforeEach(() => { heard = []; });
afterAll(async () => {
  await gateway?.app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

describe.each(WHO)("sent with the credential of the %s", (who) => {
  const mine = AUTHOR[who];
  const claims = [{}, { author: "operator" }, { author: "pi" }, { author: "somebody" }, { author: 7 }, { author: null }, { author: { name: "operator" } }];

  it.each(claims)("a thread opened is theirs, with %j in the body", async (claim) => {
    const { status, body } = await ask(who, "POST", REVIEWS, { anchor: "script/scene-3", body: "Hold it.", ...claim });
    expect(status).toBe(201);
    expect(body.messages.map((m: Message) => [m.author, m.body, m.status])).toEqual([[mine, "Hold it.", "open"]]);
    expect(onDisk(body.id).messages[0]!.author).toBe(mine);
  });

  it.each([{ body: "Hold it." }, {}])("a thread opened with %j calls the agent when a person opened it, and never for its own", async (words) => {
    expect((await ask(who, "POST", REVIEWS, { anchor: "script/scene-3", ...words })).status).toBe(201);
    expect(heard.map((event) => event.type)).toEqual(["thread-created"]);
    // Said to every client as it was: whose it is, the thread says.
    expect(Object.keys(heard[0]!.data).sort()).toEqual(["anchor", "threadId"]);
    expect(reviewTurn(heard[0]!) !== null).toBe(who === "person");
  });

  it.each(claims)("an answer is theirs, with %j in the body", async (claim) => {
    const { id } = kept(`answered-${who}`);
    const { status, body } = await ask(who, "POST", `${REVIEWS}/${id}/messages`, { body: "Seen.", ...claim });
    expect(status).toBe(201);
    expect(validateReviewThread("ReviewMessageAdded", body)).toEqual([]);
    expect(body.message.author).toBe(mine);
    expect(onDisk(id).messages.map((m) => m.author)).toEqual(["operator", "pi", mine]);
    expect(heard.map((event) => [event.type, event.data.author])).toEqual([["message-added", mine]]);
    // The agent is called to answer a person, and never itself.
    expect(reviewTurn(heard[0]!) !== null).toBe(who === "person");
  });

  it("the words of a message change for whoever wrote it, and stay whole for the other", async () => {
    for (const [message, author] of [["msg-person", "operator"], ["msg-agent", "pi"]] as const) {
      const before = kept(`edited-${who}`);
      const { status, body } = await ask(who, "PATCH", `${REVIEWS}/${before.id}/messages/${message}`, { body: "Other words.", status: "resolved", agentStatus: "done" });
      if (author === mine) {
        expect(status).toBe(200);
        expect(onDisk(before.id).messages.find((m) => m.id === message)).toMatchObject({ author, body: "Other words.", status: "resolved", agentStatus: "done" });
      } else {
        expect(status).toBe(403);
        expect(body).toMatchObject({ error: "NOT_THE_AUTHOR", details: { threadId: before.id, messageId: message } });
        // Refused whole: not where it stands either.
        expect(onDisk(before.id)).toEqual(before);
        expect(heard.filter((event) => event.data.messageId === message)).toEqual([]);
      }
    }
  });

  it("nobody becomes a message's author by changing it", async () => {
    for (const message of ["msg-person", "msg-agent"]) {
      const { id } = kept(`claimed-${who}`);
      expect((await ask(who, "PATCH", `${REVIEWS}/${id}/messages/${message}`, { author: mine, status: "acknowledged" })).status).toBe(200);
      expect(onDisk(id).messages.map((m) => m.author)).toEqual(["operator", "pi"]);
    }
  });

  it("where any message stands, and where the agent does on it, can be said", async () => {
    for (const message of ["msg-person", "msg-agent"]) {
      const before = kept(`stands-${who}`);
      for (const change of [{ status: "acknowledged" }, { status: "wont-fix" }, { status: "resolved" }, { status: "open" }, { agentStatus: "executing" }]) {
        const { status, body } = await ask(who, "PATCH", `${REVIEWS}/${before.id}/messages/${message}`, change);
        expect(status).toBe(200);
        expect(body.messages.find((m: Message) => m.id === message)).toMatchObject(change);
      }
      expect(onDisk(before.id).messages.map((m) => [m.author, m.body])).toEqual(before.messages.map((m) => [m.author, m.body]));
    }
  });

  it("a thread is resolved, its messages whose they were", async () => {
    const before = kept(`resolved-${who}`);
    const { status, body } = await ask(who, "PATCH", `${REVIEWS}/${before.id}/resolve`);
    expect(status).toBe(200);
    expect(body.messages.map((m: Message) => [m.author, m.body, m.status])).toEqual(before.messages.map((m) => [m.author, m.body, "resolved"]));
  });

  it("threads are listed and read, those written before as they were written", async () => {
    const before = kept(`read-${who}`);
    const listed = await ask(who, "GET", REVIEWS);
    expect(listed.body.threads.find((t: Thread) => t.id === before.id)).toEqual(before);
    expect((await ask(who, "GET", `${REVIEWS}/${before.id}`)).body).toEqual(before);
    expect(onDisk(before.id)).toEqual(before);
  });
});

it("with no credential, nothing is read or written", async () => {
  const before = kept("unasked");
  for (const [method, path, payload] of [
    ["GET", "", undefined], ["GET", "/unasked", undefined], ["POST", "", { anchor: "a", body: "b" }], ["POST", "/unasked/messages", { author: "operator", body: "b" }],
    ["PATCH", "/unasked/messages/msg-person", { body: "b" }], ["PATCH", "/unasked/resolve", undefined],
  ] as const) expect((await ask(null, method, `${REVIEWS}${path}`, payload)).status, `${method} ${path}`).toBe(401);
  expect(onDisk("unasked")).toEqual(before);
});

it("a message that is not there is said so before whose it is", async () => {
  const { id } = kept("nowhere");
  expect((await ask("agent", "PATCH", `${REVIEWS}/${id}/messages/none`, { body: "b" })).body).toMatchObject({ error: "MESSAGE_NOT_FOUND" });
});

it("the desktop application's four writes are taken as it sends them", async () => {
  const opened = await ask("person", "POST", REVIEWS, { anchor: "cut/clip/shore", body: "Two beats longer." });
  expect(opened.status).toBe(201);
  const thread = `${REVIEWS}/${opened.body.id}`;
  const answered = await ask("person", "POST", `${thread}/messages`, { author: "operator", body: "Better.", status: "open" });
  expect(answered.status).toBe(201);
  expect(answered.body.message).toMatchObject({ author: "operator", body: "Better.", status: "open" });
  const resolved = await ask("person", "PATCH", `${thread}/resolve`);
  expect(resolved.body.messages.map((m: Message) => m.status)).toEqual(["resolved", "resolved"]);
  const reopened = await ask("person", "PATCH", `${thread}/messages/${answered.body.message.id}`, { status: "open" });
  expect(reopened.status).toBe(200);
  expect(reopened.body.messages.map((m: Message) => [m.author, m.status])).toEqual([["operator", "resolved"], ["operator", "open"]]);
  for (const body of [opened.body, resolved.body, reopened.body]) expect(validateReviewThread("ReviewThread", body)).toEqual([]);
});
