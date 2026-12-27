// Pi's link says what it is not to be sent in the address it connects to, so that no
// moment is left between the connection and what it asks: said in a message once it
// was open, an agent that wrote just then was woken by its own words.
//
// The extension's own code against a real gateway, both in this process; no model.

import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket, { type WebSocket as Socket } from "ws";
import { registerRpcHardening } from "../../agent/src/rpc-hardening.js";
import { loadConfig } from "../src/config/index.js";
import { createEvent } from "../src/events/bus.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const TOKEN = "made-up-agent-token";
const OWN = "harbour/tides/first";
let top: string;
let gateway: GatewayInstance;
let stop = () => {};

afterEach(async () => {
  stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await gateway?.stop();
  rmSync(top, { recursive: true, force: true });
});

async function start(): Promise<{ base: string; write: (who: string, unit: string) => Promise<void> }> {
  top = mkdtempSync(join(tmpdir(), "pi-reconnects-"));
  for (const series of ["tides", "storms"]) mkdirSync(join(top, "library", "harbour", "series", series, "episodes", "first"), { recursive: true });
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [join(top, "library")] });
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.logging.level = "error";
  gateway = await createGateway(config, TOKEN);
  const base = await gateway.start();
  const person = readFileSync(config.operatorKey.file, "utf-8").trim();
  /** Opens a thread on the unit and answers in it, by the routes, as the agent (under a person's name) or a person. */
  const write = async (who: string, unit: string) => {
    const [channel, series, episode] = unit.split("/");
    const post = async (path: string, payload: object) => {
      const answer = await gateway.app.inject({
        method: "POST", url: `/api/channels/${channel}/series/${series}/episodes/${episode}/reviews${path}`,
        headers: { authorization: `Bearer ${who === "agent" ? TOKEN : person}` }, payload,
      });
      expect(answer.statusCode).toBe(201);
      return answer.json() as { id: string };
    };
    const { id } = await post("", { anchor: `${who}-${unit}`, body: "Look." });
    await post(`/${id}/messages`, { author: "operator", body: "And this." });
  };
  return { base, write };
}
const links = () => (gateway.app as unknown as { websocketServer: { clients: Set<Socket> } }).websocketServer.clients;

it("a client whose subscription is held back is sent none of the agent's words nor another unit's, before it or after", async () => {
  const { base, write } = await start();
  const socket = new WebSocket(`${base.replace("http", "ws")}/ws?token=${TOKEN}&unit=${encodeURIComponent(OWN)}&notByAgent=true`);
  const got: string[] = [];
  let onPong = () => {};
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw)) as { type: string; channel?: string; data?: { anchor?: string } };
    if (message.type === "pong") onPong();
    else if (message.channel === "review") got.push(message.data?.anchor ?? message.type);
  });
  await new Promise((resolve) => socket.on("open", resolve));
  const all = async () => {
    await write("agent", OWN);
    await write("person", "harbour/storms/first");
    await write("person", OWN);
    await new Promise<void>((resolve) => { onPong = resolve; socket.send(JSON.stringify({ type: "ping" })); });
    return got.splice(0);
  };
  const theirs = [`person-${OWN}`, "message-added"];
  expect(await all()).toEqual(theirs);
  socket.send(JSON.stringify({ type: "subscribe", channels: ["review"] }));
  expect(await all()).toEqual(theirs);
  socket.terminate();
}, 60_000);

it("twelve connections while the agent writes without a pause: none of its own words is a turn", async () => {
  const { base } = await start();
  for (const [name, value] of Object.entries({ AVG_GATEWAY_URL: base, AVG_GATEWAY_TOKEN: TOKEN, AVG_AGENT_UNIT: OWN, AVG_GATEWAY_EVENTS: undefined })) vi.stubEnv(name, value);
  // A thread and a reply under a person's name by the agent's token, as the routes say them.
  const { asAgents } = await import("../src/events/bus.js");
  let writing = true;
  let written = 0;
  const writes = (async () => {
    while (writing) {
      gateway.events.bus.publish(asAgents(createEvent("review", "thread-created", { threadId: `t-${written}`, anchor: "own" }, OWN)));
      gateway.events.bus.publish(asAgents(createEvent("review", "message-added", { threadId: `t-${written}`, messageId: "m", author: "operator" }, OWN)));
      written++;
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();

  const turns: string[] = [];
  const on = new Map<string, (event: unknown, context: unknown) => unknown>();
  let onStatus = (_said: string) => {};
  const ui = { notify: () => undefined, setStatus: (_key: string, said: string) => onStatus(said) };
  const status = (wanted: string) => new Promise<void>((resolve) => { onStatus = (said) => { if (said === wanted) resolve(); }; });
  registerRpcHardening({
    on: (name: string, does: (event: unknown, context: unknown) => unknown) => void on.set(name, does),
    sendUserMessage: (turn: string) => void turns.push(turn),
    sendMessage: () => undefined,
  } as never);
  stop = () => void on.get("session_shutdown")!({}, { ui });
  // The wait before each new try is passed over, not waited for.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let connected = status("gateway: connected");
  void on.get("session_start")!({}, { ui });
  try {
    for (let i = 0; i < 12; i++) {
      await connected;
      const before = written;
      while (written < before + 20) await new Promise((resolve) => setImmediate(resolve));
      if (i === 11) break;
      const lost = status("gateway: reconnecting");
      for (const link of links()) link.terminate();
      await lost;
      await new Promise((resolve) => setImmediate(resolve)); // the next try is set once it is said
      connected = status("gateway: connected");
      vi.runOnlyPendingTimers();
    }
  } finally {
    writing = false;
    await writes;
  }
  expect(turns).toEqual([]);

  // And it does hear: a person's thread is a turn.
  gateway.events.bus.publish(createEvent("review", "thread-created", { threadId: "p", anchor: "a person's" }, OWN));
  while (turns.length === 0) await new Promise((resolve) => setImmediate(resolve));
  expect(turns).toEqual([expect.stringContaining("a person's")]);
}, 60_000);
