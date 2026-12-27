// The agent bar's message goes to the unit's session with the agent
// (ADR-0064, #205): one request to the route the gateway serves, whose answer
// is what the bar says. The gateway here is a stand-in fetch: a message to an
// agent is paid work, and none is sent to one.

import { beforeEach, expect, test, vi } from "vitest";
import { AGENT_SESSION_ROUTES, validateAgentSession } from "@studio/contracts/src/agent-session.mjs";
import { REQUEST_KEY_ROUTES } from "@studio/contracts/src/request-key.mjs";
import { GatewayClient } from "$contracts/client";

const asked: { method: string; path: string; key: string | undefined; body: any }[] = [];
let answer: () => Response | Promise<Response>;

const client = new GatewayClient({
  baseUrl: "http://gateway.test",
  tokenProvider: () => "t",
  fetch: (async (url: string, init: RequestInit) => {
    asked.push({
      method: init.method ?? "GET", path: url.slice("http://gateway.test".length),
      key: (init.headers as Record<string, string>)["Idempotency-Key"], body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return answer();
  }) as typeof fetch,
});
vi.mock("$lib/gateway.svelte.ts", () => ({ getGatewayClient: () => client }));
const { agent } = await import("$lib/agent-store.svelte.ts");

const entry = { id: "01M9FPAF800000000000000000", at: "2026-12-10T10:00:00.000Z", kind: "person", text: "Slower.", references: [] };
const handedOver = () => Response.json({ entry, handedOver: true }, { status: 202 });
const EPISODE = { unit: "kitchen/basics/ep-one", label: "ep-one" };

beforeEach(() => {
  asked.length = 0;
  answer = handedOver;
  agent.name = "Claude";
});

test("a message is sent once to the route of the unit's session, in the shape it takes, with a key", async () => {
  expect(await agent.steer("  Slower. ", EPISODE)).toEqual({ kind: "working", text: "Handed to Claude · about ep-one" });
  expect(asked).toEqual([{
    method: "POST", path: "/api/channels/kitchen/series/basics/episodes/ep-one/agent/messages",
    key: expect.any(String), body: { text: "Slower." },
  }]);
  const route = asked[0]!.path.replace("kitchen", ":channel").replace("basics", ":series").replace("ep-one", ":episode");
  expect(Object.keys(AGENT_SESSION_ROUTES)).toContain(`POST ${route}`);
  expect(REQUEST_KEY_ROUTES).toContain(`POST ${route}`);
});

test("it says what it is about: the open file as a reference, a stage or the cut in words; a film's levels are units", async () => {
  await agent.steer("Tighten this", { ...EPISODE, path: "artifacts/script.md", label: "artifacts/script.md" });
  await agent.steer("Why did this stop?", { ...EPISODE, about: "the stage script", label: "ep-one · script" });
  await agent.steer("Smooth it", { unit: "tide/_/_", about: "the cut", label: "film · tide · cut" });
  expect(asked.map(({ body }) => body)).toEqual([
    { text: "Tighten this", references: [{ path: "artifacts/script.md" }] },
    { text: "Why did this stop?\n\n(About the stage script.)" },
    { text: "Smooth it\n\n(About the cut.)" },
  ]);
  for (const { body } of asked) expect(validateAgentSession("AgentMessage", body)).toEqual([]);
  expect(asked[2]!.path).toBe("/api/channels/tide/series/_/episodes/_/agent/messages");
});

test("a second press while the first is being sent sends nothing", async () => {
  let done!: (response: Response) => void;
  answer = () => new Promise((resolve) => { done = resolve; });
  const first = agent.steer("Slower.", EPISODE);
  expect(agent.sending).toBe(true);
  expect(await agent.steer("Slower.", EPISODE)).toBeNull();
  done(handedOver());
  expect((await first)?.kind).toBe("working");
  expect(asked).toHaveLength(1);
  expect(agent.sending).toBe(false);
});

test("nothing is sent for a blank text, or where there is no unit", async () => {
  expect((await agent.steer("  ", EPISODE))?.kind).toBe("idle");
  expect(await agent.steer("Hello", { unit: null, label: "series · kitchen/basics" })).toMatchObject({ kind: "unavailable", text: expect.stringMatching(/open an episode, a film, a scene or a shot/) });
  expect(asked).toEqual([]);
});

test("an agent that takes no message is said in the gateway's own sentence", async () => {
  const message = "Codex is not logged in, so it cannot take a message. Run `codex login`.";
  answer = () => Response.json({ error: "AGENT_NOT_WIRED", message, correlationId: "c" }, { status: 503 });
  expect(await agent.steer("Slower.", EPISODE)).toEqual({ kind: "unavailable", text: message });
});

test("a message the agent did not take is said with why, and as kept", async () => {
  const failure = { id: "01M9FPAF800000000000000001", at: entry.at, kind: "turn-end", outcome: "failed", answers: entry.id, error: "Claude did not take the message: no Claude Code" };
  const body = { entry, handedOver: false, failure };
  expect(validateAgentSession("AgentMessageAnswer", body)).toEqual([]);
  answer = () => Response.json(body, { status: 502 });
  expect(await agent.steer("Slower.", EPISODE)).toEqual({ kind: "error", text: "Claude did not take the message: no Claude Code" });
});

test("a message whose answer was lost is sent again with the same key, so that it is not taken twice; any other has its own", async () => {
  answer = () => { throw new TypeError("Failed to fetch"); };
  expect(await agent.steer("Slower.", EPISODE)).toMatchObject({ kind: "unavailable", text: expect.stringMatching(/^The gateway did not answer.*Send it again/) });
  answer = handedOver;
  await agent.steer("Slower.", EPISODE);
  await agent.steer("Slower.", EPISODE);
  const [lost, again, anew] = asked.map(({ key }) => key);
  expect(again).toBe(lost);
  expect(anew).not.toBe(lost);
});
