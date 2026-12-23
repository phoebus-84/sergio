/** A file a provider made is fetched only over https and at a public address, up to a size (ADR-0101). */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { fetchOwed, MOST_OWED_BYTES } from "../src/paid-work.js";

let server: Server;
let asked = 0;
beforeAll(async () => {
  server = createServer((_, res) => { asked++; res.end("private"); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => new Promise((done) => server.close(done)));
afterEach(() => vi.unstubAllGlobals());

const refused = { name: "PublicFetchError", code: "host-refused" };
/** Whoever answers `https://cdn.example/clip.mp4`, and any other address with a clip. */
const answering = (first: Response) => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => { urls.push(url); return urls.length === 1 ? first : new Response("a clip"); });
  return urls;
};

it("is not fetched from this machine, from its network, or over http", async () => {
  const { port } = server.address() as AddressInfo;
  // `localhost` is a name: it is held where it is connected to.
  for (const address of [`http://127.0.0.1:${port}/a.mp4`, `https://127.0.0.1:${port}/a.mp4`, `https://localhost:${port}/a.mp4`, "https://169.254.169.254/latest", "https://[::1]/a.mp4", "http://cdn.example/a.mp4"]) {
    await expect(fetchOwed(address), address).rejects.toMatchObject(refused);
  }
  expect(asked).toBe(0);
});

it("follows a redirect to another public host, and to nothing else", async () => {
  const to = (location: string) => new Response(null, { status: 302, headers: { location } });
  const urls = answering(to("https://files.example/clip.mp4"));
  expect((await fetchOwed("https://cdn.example/clip.mp4")).toString()).toBe("a clip");
  expect(urls).toEqual(["https://cdn.example/clip.mp4", "https://files.example/clip.mp4"]);
  for (const location of ["http://files.example/clip.mp4", "https://10.0.0.1/clip.mp4"]) {
    const held = answering(to(location));
    await expect(fetchOwed("https://cdn.example/clip.mp4"), location).rejects.toMatchObject(refused);
    expect(held).toHaveLength(1);
  }
});

it("is refused when it is larger than one may be, without what signs its address", async () => {
  answering(new Response("x", { headers: { "content-length": String(MOST_OWED_BYTES + 1) } }));
  const error = await fetchOwed("https://cdn.example/clip.mp4?sig=secret").then(() => undefined, (e: Error) => e);
  expect(error).toMatchObject({ code: "too-large", message: expect.stringContaining("https://cdn.example/clip.mp4 answered more than 2147483648 bytes") });
  expect(error!.message).not.toContain("secret");
});

it("says why nothing answered", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND cdn.example"), { code: "ENOTFOUND" }) }); });
  await expect(fetchOwed("https://cdn.example/clip.mp4")).rejects.toThrow("fetch failed: getaddrinfo ENOTFOUND cdn.example");
});
