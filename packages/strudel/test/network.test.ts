import { createSocket } from "node:dgram";
import { createServer, type Server } from "node:http";
import { createServer as listen } from "node:net";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StrudelRenderer } from "../src/index.js";
import { fetchForPiece, MAX_SAMPLE_BYTES, NO_NETWORK } from "../src/network.js";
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
    const plain = { accept: "*/*", origin: "https://strudel.local" };
    expect(asked.slice(0, 2)).toEqual([["https://samples.example/kick.wav", plain], ["https://cdn.example/kick.wav", plain]]);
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

  it("the browser itself sends nothing, whatever its page has: neither a connection nor a packet", async () => {
    let connections = 0, packets = 0;
    const tcp = listen((socket) => { connections++; socket.on("error", () => undefined).destroy(); });
    const udp = createSocket("udp4").on("message", () => { packets++; });
    await Promise.all([new Promise<void>((done) => tcp.listen(0, "127.0.0.1", done)), new Promise<void>((done) => udp.bind(0, "127.0.0.1", done))]);
    const at = { tcp: (tcp.address() as AddressInfo).port, udp: udp.address().port };
    const reached = async (args: readonly string[]) => {
      connections = packets = 0;
      const browser = await chromium.launch({ executablePath: chrome!, headless: true, args: [...args] });
      try {
        const page = await browser.newPage();
        await page.evaluate(`(() => {
          new Worker(URL.createObjectURL(new Blob(["new WebSocket('ws://127.0.0.1:${at.tcp}')"])));
          for (const host of ["127.0.0.1", "localhost"]) {
            new WebSocket("wss://" + host + ":${at.tcp}");
            const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:" + host + ":${at.udp}" }, { urls: "turn:" + host + ":${at.tcp}?transport=tcp", username: "a", credential: "b" }] });
            peer.createDataChannel("x");
            peer.createOffer().then((offer) => peer.setLocalDescription(offer));
          }
        })()`);
        await new Promise((done) => setTimeout(done, 1500));
      } finally {
        await browser.close();
      }
      return { connections: connections > 0, packets: packets > 0 };
    };
    try {
      // Without what holds it, both arrive: the listeners would know.
      expect(await reached([])).toEqual({ connections: true, packets: true });
      expect(await reached(NO_NETWORK)).toEqual({ connections: false, packets: false });
    } finally {
      tcp.close();
      udp.close();
    }
  });

  it("nothing but its files is asked for, by any way a page has, with the network off or allowed", async () => {
    let connections = 0, packets = 0;
    const tcp = listen((socket) => { connections++; socket.on("error", () => undefined).destroy(); });
    const udp = createSocket("udp4").on("message", () => { packets++; });
    await Promise.all([new Promise<void>((done) => tcp.listen(0, "127.0.0.1", done)), new Promise<void>((done) => udp.bind(0, "127.0.0.1", done))]);
    const at = `127.0.0.1:${(tcp.address() as AddressInfo).port}`;
    const packetsAt = `127.0.0.1:${udp.address().port}`;
    const peer = (server: string) => `const p = new RTCPeerConnection({ iceServers: [{ urls: '${server}', username: 'a', credential: 'b' }] }); p.createDataChannel('x'); p.createOffer().then((o) => p.setLocalDescription(o))`;
    // In single quotes: double ones and backticks make a pattern.
    const worker = (code: string) => `new Worker(URL.createObjectURL(new Blob(['${code.replaceAll("'", "\\'")}'])))`;
    // Each by itself, and what the piece's requests say of it; a worker's WebSocket is not seen, and the README says so.
    const ways: [string, string | null][] = [
      [`new WebSocket('ws://${at}/')`, `ws://${at}/`], [`new WebSocket('wss://${at}/')`, `wss://${at}/`], [`new WebSocket('ws://localhost:${at.split(":")[1]}/')`, `ws://localhost:${at.split(":")[1]}/`],
      [peer(`stun:${packetsAt}`), "RTCPeerConnection"], [peer(`turn:${at}?transport=tcp`), "RTCPeerConnection"], [`new WebTransport('https://${packetsAt}/')`, "WebTransport"],
      [`new EventSource('https://${at}/')`, `https://${at}/`], [`new Image().src = 'https://${at}/'`, `https://${at}/`], [`navigator.sendBeacon('https://${at}/', 'x')`, `https://${at}/`], [`open('https://${at}/')`, null],
      [worker(`new WebSocket('ws://${at}/')`), null], [worker(`fetch('https://${at}/')`), `https://${at}/`],
    ];
    const renderer = await StrudelRenderer.launch();
    try {
      for (const network of [false, true]) {
        await Promise.all(ways.map(async ([code, said]) => {
          // The piece stays a while, for what is asked in its own time.
          const seen = await renderer.inspect(`${code};\nawait new Promise((done) => setTimeout(done, 700));\n$: s('bd')`, { network });
          if (said === null) return expect(seen.problems.map((problem) => problem.code), code).not.toContain("eval"); // it ran
          expect(seen.requests, code).toContainEqual(expect.objectContaining({ url: said, outcome: network ? "refused" : "blocked" }));
          expect(seen.problems.map((problem) => problem.code), code).toContain(network ? "refused-request" : "blocked-request");
        }));
      }
      expect({ connections, packets }).toEqual({ connections: 0, packets: 0 });
    } finally {
      await renderer.close();
      tcp.close();
      udp.close();
    }
  });
});
