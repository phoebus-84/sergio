// The MCP server of a Claude Code or a Codex the gateway starts does not listen to
// the gateway's events: the gateway wakes those agents itself. The server runs the
// extension Pi runs (`sergio mcp`), so once its link opened it heard every unit, and
// a comment on one was put to the agent of another, and twice to the agent of its own.
//
// The gateway, the session managers and the servers are the real ones; Claude Code
// is a scripted query, no Codex is started, and no model is asked.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { WebSocket } from "ws";
import { loadConfig } from "../src/config/index.js";
import { createEvent } from "../src/events/bus.js";
import { ClaudeSessionManager, resolveRepoRoot } from "../src/rpc/claude-manager.js";
import { codexSpawnEnv, pvaServer } from "../src/rpc/codex-manager.js";
import { createGateway, type GatewayInstance, type GatewayOptions } from "../src/server.js";

const A = "harbour/tides/first";
const B = "harbour/storms/first";
const TOKEN = "made-up-agent-token";
const LONG = 120_000;

let top: string;
let library: string;
let base: string;
let person: string;
let gateway: GatewayInstance | null;
let servers: Client[];

beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "mcp-events-"));
  library = join(top, "library");
  for (const unit of [A, B]) {
    const [channel, series, episode] = unit.split("/") as [string, string, string];
    mkdirSync(join(library, channel, "series", series, "episodes", episode), { recursive: true });
  }
  gateway = null;
  servers = [];
});
afterEach(async () => {
  for (const server of servers) await server.close();
  await gateway?.stop();
  rmSync(top, { recursive: true, force: true });
});

async function start(agent?: GatewayOptions["agent"]): Promise<void> {
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library] });
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.logging.level = "error";
  gateway = await createGateway(config, TOKEN, undefined, agent ? { agent } : {});
  base = await gateway.start();
  person = readFileSync(config.operatorKey.file, "utf-8").trim();
}

/** What a client was given: the lines of the inbox its hook reads, the events of its channel, and how its server says the link is. */
interface Told { inbox: () => string[]; channel: string[]; link: () => string | undefined; client: Client }

/** Starts the server as a client does, and waits until it has said how its link to the gateway is. */
async function serve(command: { command: string; args: string[] }, env: Record<string, string>, cwd: string, state: string): Promise<Told> {
  const client = new Client({ name: "test", version: "0" });
  const channel: string[] = [];
  client.fallbackNotificationHandler = async ({ method, params }) => {
    if (method === "notifications/claude/channel") channel.push(String(params?.content));
  };
  await client.connect(new StdioClientTransport({ ...command, env, cwd, stderr: "ignore" }));
  servers.push(client);
  const link = () => {
    const file = join(state, "status.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf-8")) as { items: Record<string, string> }).items["pva-rpc"] : undefined;
  };
  while ([undefined, "gateway: connecting"].includes(link())) await new Promise((resolve) => setTimeout(resolve, 10));
  const inbox = () => {
    const file = join(state, "inbox.jsonl");
    return existsSync(file) ? readFileSync(file, "utf-8").trim().split("\n").map((line) => (JSON.parse(line) as { text: string }).text) : [];
  };
  return { inbox, channel, link, client };
}

/** A person opens a thread on the unit and answers in it, and a stage of it ends; returns once whoever listens has read it all. */
async function happensOn(unit: string, credential = person): Promise<void> {
  const [channel, series, episode] = unit.split("/");
  const post = async (path: string, body: object) => {
    const answer = await fetch(`${base}/api/channels/${channel}/series/${series}/episodes/${episode}/reviews${path}`, {
      method: "POST", headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect(answer.status).toBe(201);
    return (await answer.json()) as { id: string };
  };
  const { id } = await post("", { anchor: `of-${unit}`, body: "Too long." });
  await post(`/${id}/messages`, { author: "operator", body: "Still." });
  gateway!.events.bus.publish(createEvent("pipeline", "stage.completed", { unit, stageId: `of-${unit}` }, episode));
  // A pong comes after all that was sent before its ping was read, and a server's answer after all it had said.
  await Promise.all([...links()].map((socket) => new Promise<void>((resolve) => { socket.once("pong", () => resolve()); socket.ping(); })));
  await Promise.all(servers.map((server) => server.ping()));
}
const links = () => (gateway!.app as unknown as { websocketServer: { clients: Set<WebSocket> } }).websocketServer.clients;
const none = { inbox: [], channel: [], links: 0 };
const told = (one: Told) => ({ inbox: one.inbox(), channel: one.channel, links: links().size });

describe.each([["the inbox", {}], ["a channel", { AVG_CLAUDE_CHANNEL: "1" }]])("with %s", (_where, asked) => {
  const env = () => ({ PATH: process.env.PATH!, HOME: top, ...asked }) as Record<string, string>;

  it("under Claude Code's sessions, tells neither unit's agent: the gateway gives the one its two turns", async () => {
    const turns: Record<string, string[]> = {};
    const started: Promise<Told>[] = [];
    let manager!: ClaudeSessionManager;
    await start((context) => (manager = new ClaudeSessionManager({
      ...context, env: env(),
      queryFn: ({ prompt, options }) => {
        const { command, args, env: given } = options!.mcpServers!.pva as { command: string; args: string[]; env: Record<string, string> };
        const received: string[] = (turns[started.length] = []);
        started.push(serve({ command, args }, given, options!.cwd!, given.AVG_CLAUDE_STATE_DIR!));
        async function* messages(): AsyncGenerator<SDKMessage> {
          yield { type: "system", subtype: "init", session_id: `s-${started.length}`, model: "scripted", tools: [], mcp_servers: [] } as unknown as SDKMessage;
          for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
            received.push(message.message.content as string);
            yield { type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, num_turns: 1 } as unknown as SDKMessage;
          }
        }
        return Object.assign(messages(), { interrupt: async () => undefined }) as never;
      },
    })));
    for (const unit of [A, B]) await manager.session(unit);
    const [ofA, ofB] = await Promise.all(started) as [Told, Told];
    await happensOn(B);
    while (turns[1]!.length < 2) await new Promise((resolve) => setImmediate(resolve));
    expect({ a: told(ofA), b: told(ofB) }).toEqual({ a: none, b: none });
    expect([turns[0]!.length, turns[1]!.length]).toEqual([0, 2]);
    expect(ofA.link()).toBe("gateway: the gateway wakes this agent");
  }, LONG);

  it("under Codex's environment, tells nothing", async () => {
    await start();
    const state = join(top, "state");
    const given = codexSpawnEnv(env(), { gateway: { url: base, token: TOKEN }, libraryRoot: library, repoRoot: resolveRepoRoot(), stateDir: state });
    const server = await serve(pvaServer(resolveRepoRoot()), given, library, state);
    await happensOn(B);
    expect(told(server)).toEqual(none);
  }, LONG);

  it("started by a person, hears every unit: all a person says, and of what the gateway's token writes the threads and not the replies", async () => {
    await start();
    const studio = join(top, "studio");
    mkdirSync(studio);
    const given = { ...env(), AVG_GATEWAY_URL: `${base}/ws`, AVG_GATEWAY_TOKEN: TOKEN, AVG_LIBRARY_ROOT: library };
    const server = await serve(pvaServer(resolveRepoRoot()), given, studio, join(studio, ".claude", "pva"));
    expect(server.link()).toBe("gateway: connected");
    // With the gateway's token, a reply is the agent's (ADR-0080) and calls nobody; the event of a thread does not say whose it is.
    await happensOn(A);
    await happensOn(B, TOKEN);
    const of = (unit: string) => [`New review thread on "of-${unit}"`, "New operator comment", `Stage "of-${unit}" completed`];
    const { inbox, channel } = told(server);
    const reviews = "AVG_CLAUDE_CHANNEL" in asked ? channel : inbox.filter((line) => !line.startsWith("Stage"));
    expect(inbox.length + channel.length).toBe(5);
    expect(reviews.map((line) => line.replace(/^New review activity just arrived: |( in review thread)?\. Please.*$/g, ""))).toEqual([...of(A).slice(0, 2), of(B)[0]]);
    expect(inbox.filter((line) => line.startsWith("Stage"))).toEqual([of(A)[2], of(B)[2]]);
  }, LONG);
});
