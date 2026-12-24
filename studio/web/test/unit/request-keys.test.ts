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
