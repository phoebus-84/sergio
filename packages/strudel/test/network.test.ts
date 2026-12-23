import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StrudelRenderer } from "../src/index.js";
import { fetchForPiece, MAX_SAMPLE_BYTES } from "../src/network.js";
import { chrome } from "./helpers.js";

const refused = { name: "PublicFetchError", code: "host-refused" };
const piece = (url: string) => ({ url, method: "GET", headers: { accept: "*/*", cookie: "c=1", origin: "https://strudel.local", "sec-fetch-mode": "cors" } });

describe("what a piece asks of the network", () => {
  it("comes from a public address over https, by whatever redirect", async () => {
    for (const url of ["http://samples.example/kick.wav", "https://127.0.0.1/kick.wav", "https://localhost/kick.wav"]) await expect(fetchForPiece(piece(url)), url).rejects.toMatchObject(refused);
    const asked: [string, unknown][] = [];
    const from = (location: string) => fetchForPiece(piece("https://samples.example/kick.wav"), { fetch: (async (url: string, init: RequestInit) => {
      asked.push([url, init.headers]);
      return url === "https://samples.example/kick.wav" ? new Response(null, { status: 302, headers: { location } }) : new Response("a kick", { headers: { "content-encoding": "gzip", "access-control-allow-origin": "*" } });
    }) as typeof fetch });
    expect(await from("https://cdn.example/kick.wav")).toMatchObject({ ok: true, status: 200, body: Buffer.from("a kick"), headers: { "access-control-allow-origin": "*" } });
    // The bytes are already decoded, and the page's cookies are nobody's.
    expect((await from("https://cdn.example/kick.wav")).headers["content-encoding"]).toBeUndefined();
    expect(asked[1]).toEqual(["https://cdn.example/kick.wav", { accept: "*/*", origin: "https://strudel.local" }]);
    for (const location of ["http://cdn.example/kick.wav", "https://10.0.0.1/kick.wav"]) await expect(from(location), location).rejects.toMatchObject(refused);
  });

  it("is read up to a size", async () => {
    const fetch = (async () => new Response("x", { headers: { "content-length": String(MAX_SAMPLE_BYTES + 1) } })) as unknown as typeof globalThis.fetch;
    await expect(fetchForPiece(piece("https://samples.example/kick.wav"), { fetch })).rejects.toMatchObject({ code: "too-large" });
  });
});

describe.skipIf(!chrome)("in the page", () => {
  let server: Server;
  let asked = 0;
  beforeAll(async () => {
    server = createServer((_, res) => { asked++; res.writeHead(200, { "access-control-allow-origin": "*" }); res.end("{}"); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  });
  afterAll(() => new Promise((done) => server.close(done)));

  it("what may not be asked is a refusal with its reason, though the network is allowed", async () => {
    const renderer = await StrudelRenderer.launch();
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/strudel.json`;
      const seen = await renderer.inspect(`samples('${url}')\n$: s("bd")`, { network: true });
      expect(seen.requests).toEqual([{ url, outcome: "refused", reason: expect.stringContaining("127.0.0.1 is not asked over https") }]);
      expect(seen.problems.map(({ code }) => code)).toContain("refused-request");
      expect(asked).toBe(0);
    } finally {
      await renderer.close();
    }
  });
});
