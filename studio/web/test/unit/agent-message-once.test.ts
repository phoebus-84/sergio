// A message whose answer is lost reaches the agent once, whatever happens on
// the page before it is sent again (#205, ADR-0103). A real gateway over a
// scratch library, whose agent is a stand-in that counts what it is given: no
// message goes to a real one.

import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayClient } from "$contracts/client";

const gatewaySource = (file: string) => new URL(`../../../gateway/src/${file}`, import.meta.url).href;
const { loadConfig } = await import(/* @vite-ignore */ gatewaySource("config/index.ts"));
const { resolveToken } = await import(/* @vite-ignore */ gatewaySource("auth/index.ts"));
const { createGateway } = await import(/* @vite-ignore */ gatewaySource("server.ts"));
const { ClaudeSessionManager } = await import(/* @vite-ignore */ gatewaySource("rpc/claude-manager.ts"));

/** What the agent was given, in the person's words. */
const received: string[] = [];
const query = ({ prompt }: { prompt: AsyncIterable<{ message: { content: string } }> }) => Object.assign((async function* () {
  for await (const { message } of prompt) {
    received.push(message.content);
    yield { type: "result", subtype: "success", is_error: false, result: "", total_cost_usd: 0, num_turns: 1 };
  }
})(), { interrupt: async () => undefined });

/** What becomes of the next requests: taken by the gateway with the answer lost, or answered here. */
let next: ("lose" | (() => Response) | { until: Promise<void> })[] = [];
let client: GatewayClient;
vi.mock("$lib/gateway.svelte.ts", () => ({ getGatewayClient: () => client }));
const kept = new Map<string, string>();
vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });

/** The page, loaded: its store reads what the tab kept. */
async function page() {
  vi.resetModules();
  const { GatewayClient } = await import("$contracts/client");
  client = new GatewayClient({ baseUrl: base, tokenProvider: () => token, fetch: through });
  const loaded = await import("$lib/agent-store.svelte.ts");
  loaded.agent.name = "Claude";
  return loaded;
}

let manager: { unavailable: string | null };
let dir: string;
let base: string;
let token: string;
const through = (async (url: string, init: RequestInit) => {
  const what = next.shift();
  if (typeof what === "function") return what();
  if (typeof what === "object") await what.until;
  const answer = await fetch(url, init);
  if (what === "lose") throw new TypeError("Failed to fetch");
  return answer;
}) as typeof fetch;
let gateway: { start(): Promise<string>; stop(): Promise<void> };
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "web-message-once-"));
  const library = join(dir, "library");
  for (const episode of ["ep-one", "ep-two"]) await mkdir(join(library, "kitchen", "series", "basics", "episodes", episode), { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library] });
  config.token.file = join(dir, "token");
  config.operatorKey.file = join(dir, "operator-key");
  config.logging.level = "silent";
  token = resolveToken(config.token);
  gateway = await createGateway(config, token, undefined, {
    agent: ({ libraryRoot, bus }: { libraryRoot: string; bus: unknown }) => (manager = new ClaudeSessionManager({ libraryRoot, bus, repoRoot: "/repo", queryFn: query, env: {} })),
  });
  base = (await gateway.start()).replace(/\/$/, "");
}, 60_000);
afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => { received.length = 0; next = []; kept.clear(); });

const ONE = "kitchen/basics/ep-one";
const about = (more: object = {}) => ({ unit: ONE, label: "ep-one", ...more });
/** How many times the agent was given these words. */
const times = async (said: string, expected: number) => {
  await vi.waitFor(() => expect(received.filter((text) => text.includes(said)).length).toBeGreaterThanOrEqual(expected));
  expect(received.filter((text) => text.includes(said))).toHaveLength(expected);
};

test("another file open, or another stage chosen, before it is sent again: once, as it was first sent", async () => {
  const { agent } = await page();
  next = ["lose"];
  expect(await agent.steer("Slower A.", about({ path: "artifacts/one.md", label: "one.md" }))).toMatchObject({ kind: "unavailable", text: expect.stringMatching(/Send it again: Claude will not have it twice/) });
  // What went is said, and what did not: the words were not sent about the file open now.
  expect(await agent.steer("Slower A.", about({ path: "artifacts/two.md", label: "two.md" }))).toEqual({
    kind: "working", text: "Claude has the message that had no answer, about one.md, as it was first sent. For the same words about two.md, write them again",
  });
  next = ["lose"];
  await agent.steer("Slower B.", about({ about: "the stage script" }));
  expect((await agent.steer("Slower B.", about({ about: "the stage voice" })))?.kind).toBe("working");
  await times("Slower A.", 1);
  await times("Slower B.", 1);
  expect(received.join()).toContain("artifacts/one.md");
  expect(received.join()).not.toMatch(/two\.md|stage voice/);
  expect(agent.unanswered(ONE)).toEqual([]);
  // Written again, they are a message about it.
  await agent.steer("Slower A.", about({ path: "artifacts/two.md", label: "two.md" }));
  await times("Slower A.", 2);
  expect(received.at(-1)).toContain("artifacts/two.md");
});

test("another message sent between, and one to another unit: each once", async () => {
  const { agent } = await page();
  next = ["lose", "lose"];
  await agent.steer("First.", about());
  await agent.steer("Second.", about());
  await agent.steer("Third.", about());
  await agent.steer("First.", { unit: "kitchen/basics/ep-two", label: "ep-two" });
  expect(agent.unanswered(ONE).map(({ said }) => said)).toEqual(["First.", "Second."]);
  await agent.steer("First.", about());
  await agent.steer("Second.", about());
  expect(agent.unanswered(ONE)).toEqual([]);
  await times("Second.", 1);
  await times("Third.", 1);
  await times("First.", 2); // one in each unit
});

test("the page reloaded, after the answer was lost or while the message was out: once", async () => {
  const before = await page();
  next = ["lose"];
  await before.agent.steer("Again.", about());
  const after = await page();
  expect(after.agent.unanswered(ONE)).toMatchObject([{ said: "Again.", state: "lost" }]);
  expect((await after.agent.steer("Again.", about({ path: "artifacts/other.md" })))?.kind).toBe("working");
  await times("Again.", 1);

  let go!: () => void;
  next = [{ until: new Promise((resolve) => { go = resolve; }) }];
  const out = after.agent.steer("Midway.", about());
  const { agent } = await page(); // while it is out
  expect(agent.unanswered(ONE)).toMatchObject([{ said: "Midway." }]);
  go();
  await out;
  await agent.sendAgain(agent.unanswered(ONE)[0]!.key);
  await times("Midway.", 1);
});

const unknown = (work: string) => () => Response.json({ error: "REQUEST_KEY_UNANSWERED", message: "no", correlationId: "c", details: { work } }, { status: 409 });

test("when the gateway cannot say either: the key is kept, a press starts nothing, and only the explicit act sends it anew", async () => {
  const { agent } = await page();
  next = ["lose", unknown("not-known")];
  await agent.steer("Doubt.", about());
  const said = await agent.steer("Doubt.", about());
  expect(said).toMatchObject({ kind: "error", text: expect.stringMatching(/not known whether Claude has this message.*Look at the conversation/) });
  expect(said?.text).not.toMatch(/will not have it twice/);
  const [first] = agent.unanswered(ONE);
  expect(first).toMatchObject({ state: "unknown" });
  // Pressed again, here and after a reload: still the first key, which the gateway knows.
  await agent.steer("Doubt.", about({ path: "artifacts/x.md" }));
  await times("Doubt.", 1);

  next = ["lose"];
  await agent.steer("Doubt two.", about());
  const reloaded = (await page()).agent;
  const [, ...none] = reloaded.unanswered(ONE);
  expect(none).toEqual([]);
  expect((await reloaded.sendAsNew(reloaded.unanswered(ONE)[0]!.key))?.kind).toBe("working");
  await times("Doubt two.", 2); // asked for by name
  expect(reloaded.unanswered(ONE)).toEqual([]);
});

test("one the gateway says never began is said so, and sent by the explicit act alone", async () => {
  const { agent } = await page();
  next = [unknown("not-begun")];
  expect((await agent.steer("Never.", about()))?.text).toMatch(/Claude never had this message/);
  await times("Never.", 0);
  await agent.sendAsNew(agent.unanswered(ONE)[0]!.key);
  await times("Never.", 1);
});

test("a server's error whose work may have begun keeps the key; a refusal that started nothing does not", async () => {
  const { agent } = await page();
  next = [() => Response.json({ error: "INTERNAL", message: "broke", correlationId: "c" }, { status: 500 })];
  expect((await agent.steer("Broke.", about()))?.text).toMatch(/will not have it twice/);
  expect(agent.unanswered(ONE)).toHaveLength(1);
  agent.forget(agent.unanswered(ONE)[0]!.key);
  next = [() => Response.json({ error: "AGENT_NOT_WIRED", message: "log in", correlationId: "c", details: { requestKey: "freed" } }, { status: 503 })];
  expect(await agent.steer("Broke.", about())).toEqual({ kind: "unavailable", text: "log in" });
  expect(agent.unanswered(ONE)).toEqual([]);

  // The gateway's own word that it holds the key: sent again it gives the same error, so it is not offered.
  next = [() => Response.json({ error: "INTERNAL", message: "broke", correlationId: "c", details: { requestKey: "kept" } }, { status: 500 })];
  expect((await agent.steer("Held here.", about()))?.text).toMatch(/not known whether Claude has this message/);
  expect(agent.unanswered(ONE)).toMatchObject([{ state: "unknown" }]);
  agent.forget(agent.unanswered(ONE)[0]!.key);
});

test("a refusal before the key is looked at does not lose the key of a message whose answer was lost", async () => {
  const { agent } = await page();
  const unauthorized = () => Response.json({ error: "UNAUTHORIZED", message: "who?", correlationId: "c", details: { requestKey: "not-taken" } }, { status: 401 });
  next = ["lose", unauthorized];
  await agent.steer("Signed out.", about());
  expect(await agent.steer("Signed out.", about())).toEqual({ kind: "error", text: "who?" });
  expect((await agent.steer("Signed out.", about()))?.kind).toBe("working");
  await times("Signed out.", 1);
  next = [unauthorized];
  await agent.steer("Never looked at.", about());
  expect(agent.unanswered(ONE)).toEqual([]);
});

test("one the gateway refused, its answer lost, and let go: said as never had, and sent by the explicit act", async () => {
  const { agent } = await page();
  manager.unavailable = "Log in first.";
  next = ["lose"];
  await agent.steer("Let go.", about());
  manager.unavailable = null;
  expect((await agent.steer("Let go.", about()))?.text).toMatch(/Claude never had this message/);
  await times("Let go.", 0);
  expect(agent.unanswered(ONE)).toMatchObject([{ state: "not-begun" }]);
  await agent.sendAsNew(agent.unanswered(ONE)[0]!.key);
  await times("Let go.", 1);
});

test("twenty presses, and Enter held down, are one message", async () => {
  const { agent, sendsMessage } = await page();
  await Promise.all(Array.from({ length: 20 }, () => agent.steer("Pressed.", about())));
  await times("Pressed.", 1);

  next = ["lose"];
  for (let i = 0; i < 20; i++) if (sendsMessage({ key: "Enter", shiftKey: false, isComposing: false, repeat: i > 0 })) await agent.steer("Held.", about());
  await times("Held.", 1);
  expect(agent.unanswered(ONE)).toHaveLength(1); // the held key did not even ask again
  expect(sendsMessage({ key: "Enter", shiftKey: true, isComposing: false, repeat: false })).toBe(false);
  expect(sendsMessage({ key: "Enter", shiftKey: false, isComposing: true, repeat: false })).toBe(false);
});
