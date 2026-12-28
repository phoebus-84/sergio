// The studio's requests that start paid or long work carry a key (ADR-0103):
// a browser may send one again by itself, and the gateway tells it by that.

import { afterEach, expect, test, vi } from "vitest";
import { isRequestKey } from "@studio/contracts/src/request-key.mjs";
import { GatewayClient } from "$contracts/client";

vi.mock("$lib/gateway.svelte.ts", () => ({
  getGatewayClient: () => ({ baseUrl: "http://gateway.test", token: null }),
}));
const { filmApi } = await import("$lib/film-api");

afterEach(() => {
  vi.unstubAllGlobals();
});

const UNIT = "/api/channels/kitchen/series/basics/episodes/ep-one";

/** What the key was in each request made by `ask`. */
async function keysOf(ask: (fetcher: typeof fetch) => Promise<unknown>): Promise<(string | undefined)[]> {
  const keys: (string | undefined)[] = [];
  const fetcher = (async (_url, init) => {
    keys.push((init?.headers as Record<string, string>)["Idempotency-Key"]);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  vi.stubGlobal("fetch", fetcher);
  await ask(fetcher);
  return keys;
}

const client = (fetcher: typeof fetch) => new GatewayClient({ baseUrl: "http://gateway.test", tokenProvider: () => "t", fetch: fetcher });

test("each request the studio makes to a route that starts work has a key of its own", async () => {
  const keys = await keysOf(async (fetcher) => {
    for (const path of [`${UNIT}/stages/script/execute`, `${UNIT}/stages/script/execute`, `${UNIT}/music/render`, `${UNIT}/reviews`]) {
      await client(fetcher).fetchJSON(path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    }
    await filmApi("/api/films/tide/units/010-shore/_/cut/render", { method: "POST", body: { quality: "preview" } });
    await filmApi("/api/films/tide/footage", { method: "POST", body: { files: ["/a"] } });
  });
  expect(keys.every(isRequestKey)).toBe(true);
  expect(new Set(keys).size).toBe(6);
});

test("a request that starts none has no key", async () => {
  const keys = await keysOf(async (fetcher) => {
    await client(fetcher).fetchJSON(`${UNIT}/stages/script/approve`, { method: "POST", body: "{}" });
    await client(fetcher).fetchJSON(`${UNIT}/reviews`);
    await filmApi("/api/films/tide/footage");
    await filmApi("/api/films/tide/units/_/_/cut/frame", { method: "POST", body: { frame: 1 } });
  });
  expect(keys).toEqual([undefined, undefined, undefined, undefined]);
});

/** The gateway's answers to come, in order; `null` is a connection lost. */
async function making(answers: (Response | null)[], ask: () => Promise<unknown>): Promise<(string | undefined)[]> {
  const keys: (string | undefined)[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    keys.push((init.headers as Record<string, string>)["Idempotency-Key"]);
    const answer = answers.shift();
    if (!answer) throw new TypeError("Failed to fetch");
    return answer;
  });
  await ask();
  return keys;
}
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const film = (title: string) => filmApi("/api/films", { method: "POST", body: { slug: "tide", title } }).catch((error: unknown) => error);

test("a unit asked for again before there was an answer is asked for with the same key, and after one with another", async () => {
  const waiting = { error: "REQUEST_KEY_AT_WORK", message: "wait", correlationId: "c", retryable: true };
  const keys = await making([null, new Response("<html>bad gateway</html>", { status: 502 }), answer(409, waiting), answer(201, {}), answer(409, { error: "name-taken", message: "m", correlationId: "c" }), answer(201, {})], async () => {
    for (let n = 0; n < 6; n += 1) await film("Tide");
  });
  expect(new Set(keys.slice(0, 4)).size).toBe(1);
  expect(new Set(keys).size).toBe(3);
});

test("a form that was changed is another request, with a key of its own", async () => {
  const keys = await making([null, null, answer(201, {})], async () => {
    await film("Tide one");
    await film("Tide two");
    await film("Tide one");
  });
  expect(keys[0]).not.toBe(keys[1]);
  expect(keys[2]).toBe(keys[0]);
});

test("work that is not a making has a new key each time, its answer lost or not", async () => {
  const keys = await making([null, null], async () => {
    for (let n = 0; n < 2; n += 1) await filmApi("/api/films/tide/footage", { method: "POST", body: { files: ["/a"] } }).catch(() => undefined);
  });
  expect(new Set(keys).size).toBe(2);
});
