/** What Atlas's answer names is asked only where it may be (ADR-0101): the key at Atlas, a file at a public address over https. */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PublicFetchError } from "@av/public-fetch";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { AtlasClient, AUTH_HEADER, fetchBytes, NoopSleeper, PublicTransport } from "../src/index.js";

const KEY = "wl_live_test_key_0000";
let server: Server;
let base: string;
let asked: { method: string; path: string; key: boolean }[] = [];
let uploadUrl = "";
let readUrl = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push({ method: req.method!, path: req.url!, key: Object.values(req.headers).includes(KEY) });
    req.resume();
    const json = (body: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url!.endsWith(":createUploadUrl")) return json({ uploadUrl, method: "PUT", headers: {} });
    if (req.url!.endsWith(":createReadUrl")) return json({ readUrl });
    if (req.url === "/api/operations/moved") { res.writeHead(307, { location: `http://localhost:${(server.address() as AddressInfo).port}/elsewhere` }); return res.end(); }
    return json({ id: "asset_1", state: "READY" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((done) => server.close(done)));
beforeEach(() => { asked = []; });

const client = () => new AtlasClient({ config: { apiKey: KEY, baseUrl: `${base}/api`, maxRetries: 0 }, sleeper: new NoopSleeper() });
const refused = { code: "ATLAS_HOST_REFUSED", retryable: false };
const NOT_PUBLIC = () => [`${base}/store`, "https://127.0.0.1/store", "https://169.254.169.254/store", "https://localhost/store", "http://store.example/x"];

it("a person's file is sent to no address that is not public and over https", async () => {
  for (uploadUrl of NOT_PUBLIC()) {
    asked = [];
    await expect(client().uploadFile({ bytes: new Uint8Array([1]), fileName: "p.png", contentType: "image/png" }), uploadUrl).rejects.toMatchObject(refused);
    expect(asked.map(({ method }) => method)).toEqual(["POST", "POST"]);
  }
});

it("a person's file is not sent on to where a storage host redirects", async () => {
  const urls: string[] = [];
  const transport = new PublicTransport({ fetch: (async (url: string) => { urls.push(url); return new Response(null, { status: 307, headers: { location: "https://elsewhere.example/put" } }); }) as typeof fetch });
  await expect(transport.request({ method: "PUT", url: "https://store.example/put", headers: {}, body: new Uint8Array([1]) })).rejects.toMatchObject(refused);
  expect(urls).toEqual(["https://store.example/put"]);
});

it("a file Atlas made is asked only over https and at a public address, by whatever redirect", async () => {
  for (readUrl of NOT_PUBLIC()) {
    asked = [];
    await expect(client().download({ assetId: "asset_1", url: undefined as never }), readUrl).rejects.toMatchObject(refused);
    expect(asked).toEqual([{ method: "POST", path: "/api/assets/asset_1:createReadUrl", key: true }]);
  }
  const from = (first: Response) => fetchBytes("https://store.example/a.spz", undefined, { fetch: (async (url: string) => (url === "https://store.example/a.spz" ? first : new Response("a splat"))) as typeof fetch });
  const to = (location: string) => new Response(null, { status: 302, headers: { location } });
  expect(Buffer.from(await from(to("https://cdn.example/a.spz"))).toString()).toBe("a splat");
  for (const location of ["http://cdn.example/a.spz", "https://10.0.0.1/a.spz"]) await expect(from(to(location)), location).rejects.toMatchObject(refused);
  await expect(from(new Response("x", { headers: { "content-length": String(2 * 1024 ** 3 + 1) } }))).rejects.toMatchObject({ ...refused, message: expect.stringContaining("more than 2147483648 bytes") });
});

it("a name that does not resolve is the network's failure, not a refusal", async () => {
  const fetch = (async () => { throw new PublicFetchError("unresolved", "store.example: its name did not resolve here"); }) as unknown as typeof globalThis.fetch;
  const failed = { name: "AtlasNetworkError", message: expect.stringContaining("store.example: its name did not resolve here") };
  await expect(fetchBytes("https://store.example/a.spz", undefined, { fetch })).rejects.toMatchObject(failed);
  await expect(new PublicTransport({ fetch }).request({ method: "PUT", url: "https://store.example/put", headers: {} })).rejects.toMatchObject(failed);
});

it("the key does not follow a redirect", async () => {
  await expect(client().getOperation("moved")).rejects.toMatchObject({ code: "ATLAS_HTTP", status: 307 });
  expect(asked.map(({ path }) => path)).toEqual(["/api/operations/moved"]);
});
