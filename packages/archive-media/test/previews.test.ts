// A candidate's small picture, fetched for whoever shows it: from where its provider says, up to a size, and only what draws and nothing else.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArchive, PREVIEW_WITHIN_MS } from "../src/archive.js";
import { drawSvg } from "../src/drawn.js";
import { sizeOf } from "../src/image-size.js";
import { licenceFromName } from "../src/licence.js";
import type { ArchiveItem, Provider } from "../src/types.js";
import { fakePng } from "./support/pictures.js";

// Some start the process that draws.
vi.setConfig({ testTimeout: 60_000 });

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "archive-previews-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const svg = (inside: string, size = 'width="10" height="10"') => `<svg xmlns="http://www.w3.org/2000/svg" ${size}>${inside}</svg>`;
const RED = await drawSvg(Buffer.from(svg('<rect width="10" height="10" fill="red"/>')), { width: 10 }).then(({ png }) => png);
const SMALL = "https://small.example/1.png";
const provider = (over: Partial<Provider> = {}): Provider => ({
  id: "museum", label: "A Museum", mediaTypes: ["image"], keyEnv: "MUSEUM_KEY", hosts: ["api.example"], downloadHosts: ["files.example"], previewHosts: ["small.example"],
  site: "https://museum.example", searchedBy: "words", licences: ["CC0"], licencePerItem: false,
  search: async () => [], item: async () => { throw new Error("not asked"); }, ...over,
});
/** An archive whose web answers by address, and what that was asked. */
function shown(answer: (url: string) => Response, over: Partial<Provider> = {}) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const fetch = (async (url: string, init: RequestInit) => { asked.push({ url, headers: init.headers as Record<string, string> }); return answer(url); }) as typeof globalThis.fetch;
  const archive = createArchive({ userAgent: "test", registry: [provider(over)], env: {}, minIntervalMs: 0, sleep: async () => undefined, fetch });
  return { asked, ask: (url = SMALL, more: { maxBytes?: number } = {}) => archive.preview("museum", url, { file: join(dir, "p"), drawWithinMs: 60_000, ...more }) };
}
const picture = (body: Buffer | string, type = "image/png") => () => new Response(body, { headers: { "content-type": type } });
const to = (location: string) => new Response(null, { status: 302, headers: { location } });
const nothingLeft = () => expect(readdirSync(dir)).toEqual([]);

describe("a preview", () => {
  it("is the picture the provider shows, typed by its bytes and not by what was said of it, with no key needed", async () => {
    const { ask, asked } = shown(picture(RED, "text/html"));
    await expect(ask()).resolves.toEqual({ mime: "image/png", width: 10, height: 10, bytes: RED.length });
    expect(readFileSync(join(dir, "p")).equals(RED)).toBe(true);
    expect(asked).toEqual([{ url: SMALL, headers: { "User-Agent": "test" } }]);
  });

  it("is asked only where the provider says its previews are, at the first address and at every redirect", async () => {
    for (const url of ["https://files.example/1.png", "https://api.example/1.png", "https://127.0.0.1/1.png", "http://small.example/1.png", "file:///etc/hostname", "not an address"]) {
      const { ask, asked } = shown(picture(RED));
      await expect(ask(url), url).rejects.toMatchObject({ code: "host-refused" });
      expect(asked).toEqual([]);
    }
    for (const location of ["https://elsewhere.example/1.png", "http://small.example/2.png", "https://169.254.169.254/x"]) {
      const { ask, asked } = shown(() => to(location));
      await expect(ask(), location).rejects.toMatchObject({ code: "host-refused" });
      expect(asked).toHaveLength(1);
    }
    const within = shown((url) => (url === SMALL ? to("/2.png") : picture(RED)()));
    await expect(within.ask()).resolves.toMatchObject({ mime: "image/png" });
  });

  it("is not asked of a provider that gives none, nor of one there is not", async () => {
    const { ask, asked } = shown(picture(RED), { previewHosts: [] });
    await expect(ask()).rejects.toMatchObject({ code: "no-file" });
    expect(asked).toEqual([]);
    await expect(createArchive({ userAgent: "test", registry: [] }).preview("museum", SMALL, { file: join(dir, "p") })).rejects.toMatchObject({ code: "provider-unknown" });
  });

  it("is read up to a size, whatever its length was said to be", async () => {
    const long = Buffer.concat([RED, Buffer.alloc(5000)]);
    await expect(shown(picture(long)).ask(SMALL, { maxBytes: 1000 })).rejects.toMatchObject({ code: "too-large" });
    nothingLeft();
  });

  it("is a picture a page draws, or nothing: no page, sound, or picture of a kind that is not drawn", async () => {
    const tiff = Buffer.from("49492a000800000002000001030001000000640000000101030001000000640000000000000000", "hex");
    expect(sizeOf(tiff)?.mime).toBe("image/tiff");
    for (const body of ["<!doctype html><title>sign in</title>", "ID3\u0000\u0000", "", "GIF", tiff, `<html>${svg("")}</html>`]) {
      await expect(shown(picture(body, "image/png")).ask(), String(body).slice(0, 20)).rejects.toMatchObject({ code: "wrong-type" });
      nothingLeft();
    }
  });

  it("that the site does not give is said at once, without asking again", async () => {
    for (const [answer, code] of [[() => new Response("no", { status: 503 }), "http"], [() => new Response("no", { status: 404 }), "not-found"], [() => { throw new TypeError("down"); }, "http"]] as const) {
      const { ask, asked } = shown(answer);
      await expect(ask()).rejects.toMatchObject({ code });
      expect(asked).toHaveLength(1);
    }
    nothingLeft();
  });

  it("that is an SVG is drawn here: what is given is a PNG", async () => {
    for (const text of [svg('<rect width="10" height="10" fill="red"/>'), `\uFEFF<?xml version="1.0"?>\n<!-- made by hand -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n${svg('<script>alert(1)</script><a href="https://museum.example"><rect width="10" height="10" fill="red"/></a>')}`]) {
      const got = await shown(picture(text, "image/svg+xml")).ask();
      expect(got).toMatchObject({ mime: "image/png", width: 512, height: 512 });
      expect(sizeOf(readFileSync(join(dir, "p")))).toEqual({ mime: "image/png", width: 512, height: 512 });
    }
  });

  it("that is a tall SVG is drawn within the same square, and one with no width left there is not", async () => {
    const tall = (height: number) => shown(picture(svg('<rect width="100" height="9"/>', `width="100" height="${height}"`), "image/svg+xml")).ask();
    await expect(tall(10_000)).resolves.toMatchObject({ width: 5, height: 512 });
    await expect(tall(10_000_000)).rejects.toMatchObject({ code: "wrong-type" });
  });

  it("that is an SVG naming a file is not drawn", async () => {
    const file = join(dir, "own.png");
    writeFileSync(file, RED);
    for (const text of [
      svg(`<image width="10" height="10" href="${file}"/>`), svg(`<image width="10" height="10" href=" ${file.replace("/", "&#47;")}"/>`),
      `<!DOCTYPE svg [<!ENTITY a '<image width="10" height="10" href="${file}"/>'>]>${svg("&a;")}`,
    ]) await expect(shown(picture(text, "image/svg+xml")).ask(), text).rejects.toMatchObject({ code: "wrong-type" });
    expect(readdirSync(dir)).toEqual(["own.png"]);
  });
});

describe("a preview's time", () => {
  let server: Server | undefined;
  afterEach(() => { server?.closeAllConnections(); server?.close(); server = undefined; });

  it("is one for the whole of it: a site that never stops sending a little is not waited for", async () => {
    // A byte at a time, for ever: neither silence nor the size ends it.
    const sending = new Set<NodeJS.Timeout>();
    let reached!: () => void;
    let asked = new Promise<void>((resolve) => { reached = resolve; });
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "image/png" });
      const each = setInterval(() => response.write("x"), 5);
      sending.add(each);
      response.on("close", () => clearInterval(each));
      reached();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const archive = createArchive({ userAgent: "test", registry: [provider()], env: {}, minIntervalMs: 0, fetch: ((_url: string, init: RequestInit) => fetch(`http://127.0.0.1:${port}/`, init)) as typeof fetch });
    const limits = vi.spyOn(AbortSignal, "timeout");
    try {
      await expect(archive.preview("museum", SMALL, { file: join(dir, "p"), withinMs: 200 })).rejects.toMatchObject({ code: "http" });
      expect(limits.mock.calls).toEqual([[200]]);
      const stopped = new AbortController();
      asked = new Promise<void>((resolve) => { reached = resolve; });
      const refused = expect(archive.preview("museum", SMALL, { file: join(dir, "p"), signal: stopped.signal })).rejects.toBeTruthy();
      await asked;
      stopped.abort();
      await refused;
      // Left out, it is this package's own.
      expect([limits.mock.calls.at(-1), PREVIEW_WITHIN_MS]).toEqual([[15_000], 15_000]);
    } finally {
      limits.mockRestore();
      for (const each of sending) clearInterval(each);
    }
    nothingLeft();
  });
});

describe("an SVG that is fetched", () => {
  const drawing = (body: string) => {
    const item: ArchiveItem = { provider: "museum", id: "1", mediaType: "image", title: "T", landingUrl: "https://museum.example/1", fileUrl: "https://files.example/1.svg", licence: licenceFromName("CC0")!, attribution: "T", raw: {} };
    const fetch = (async () => new Response(body, { headers: { "content-type": "image/svg+xml" } })) as unknown as typeof globalThis.fetch;
    return createArchive({ userAgent: "test", registry: [provider({ item: async () => item })], env: { MUSEUM_KEY: "k" }, fetch });
  };

  it("is drawn as a drawing program writes it", async () => {
    const body = `<!DOCTYPE svg [<!ENTITY ns_svg "http://www.w3.org/2000/svg">]><svg xmlns="&ns_svg;" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10"><a xlink:href="/wiki/Foo"><rect width="10" height="10" fill="red"/></a></svg>`;
    await expect(drawing(body).fetch("museum", "1", { dir, name: "drawn" })).resolves.toMatchObject({ mime: "image/png", width: 2048, height: 2048 });
  });

  it("that is not drawn says why, each reason in its own words", async () => {
    const wrap = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${inside}</svg>`;
    const huge = (side: number) => `data:image/png;base64,${fakePng(side).toString("base64")}`;
    const said = new Set<string>();
    for (const [body, words] of [
      [wrap('<image href="/etc/x.png"/>'), /names a file/], [wrap(`<image href="${huge(9000)}"/>`), /64 million pixels/], [wrap("<g>".repeat(300) + "</g>".repeat(300)), /256 deep/],
      [wrap("<g>"), /not well-formed XML/], ['<svg xmlns="http://www.w3.org/2000/svg" width="1" height="100000"/>', /larger than 64 million/], [wrap(`<desc>${"x".repeat(33 * 1024 * 1024)}</desc>`), /over 32 MiB/],
    ] as const) {
      const error = await drawing(body).fetch("museum", "1", { dir, name: "drawn" }).catch((one: Error) => one) as Error;
      expect(error.message).toMatch(words);
      expect(error.message).not.toContain("/etc");
      said.add(error.message);
      nothingLeft();
    }
    expect(said.size).toBe(6);
  });

  it("says which of the pictures in it were left out, and why", async () => {
    const got = await drawing('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="https://museum.example/1.png"/><image href="data:image/avif;base64,AAAA"/></svg>').fetch("museum", "1", { dir, name: "drawn" });
    expect(got.leftOut).toEqual([expect.stringMatching(/^1 picture .*web/), expect.stringMatching(/^1 picture .*kind/)]);
    expect((await drawing('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>').fetch("museum", "1", { dir, name: "whole" })).leftOut).toBeUndefined();
  });

  it("stops being drawn when the fetch is told to stop, which is what is said, and nothing is left", async () => {
    const endless = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><filter id="f"><feTurbulence baseFrequency="0.9" numOctaves="9"/><feGaussianBlur stdDeviation="40"/></filter>${'<rect width="512" height="512" filter="url(#f)"/>'.repeat(100)}</svg>`;
    const stop = new AbortController();
    const refused = expect(drawing(endless).fetch("museum", "1", { dir, name: "drawn", signal: stop.signal })).rejects.toBe("told to stop");
    // The file is there: what is left to do is to draw it.
    await vi.waitFor(() => expect(readdirSync(dir).some((name) => name.endsWith(".download"))).toBe(true), { timeout: 30_000, interval: 5 });
    stop.abort("told to stop");
    await refused;
    nothingLeft();
  });

  it("is not drawn with a file of this machine in it", async () => {
    const file = join(dir, "own.png");
    writeFileSync(file, RED);
    const item: ArchiveItem = { provider: "museum", id: "1", mediaType: "image", title: "T", landingUrl: "https://museum.example/1", fileUrl: "https://files.example/1.svg", licence: licenceFromName("CC0")!, attribution: "T", raw: {} };
    const fetch = (async () => new Response(svg(`<image width="10" height="10" href="${file}"/>`), { headers: { "content-type": "image/svg+xml" } })) as unknown as typeof globalThis.fetch;
    const archive = createArchive({ userAgent: "test", registry: [provider({ item: async () => item })], env: { MUSEUM_KEY: "k" }, fetch });
    await expect(archive.fetch("museum", "1", { dir, name: "drawn" })).rejects.toMatchObject({ code: "wrong-type" });
    expect(readdirSync(dir)).toEqual(["own.png"]);
  });
});

describe("the order requests leave in", () => {
  it("puts a search before the previews that wait for the same host", async () => {
    const asked: string[] = [];
    const one = provider({ hosts: ["one.example"], previewHosts: ["one.example"], search: async (_q, _o, http) => { await http.json("https://one.example/search"); return []; } });
    const archive = createArchive({ userAgent: "test", registry: [one], env: { MUSEUM_KEY: "k" }, now: () => 0, sleep: () => new Promise((resolve) => setImmediate(resolve)),
      fetch: (async (url: string) => { asked.push(url.split("/").at(-1)!); return url.endsWith("search") ? Response.json([]) : picture(RED)(); }) as typeof fetch });
    const previews = Array.from({ length: 30 }, (_, i) => archive.preview("museum", `https://one.example/${i}`, { file: join(dir, String(i)) }));
    await archive.search("storm");
    expect(asked.indexOf("search")).toBeLessThanOrEqual(2);
    await Promise.all(previews);
    expect(asked).toHaveLength(31);
  });
});

it("is asked with the headers its server documents, where a provider says them", async () => {
  const { ask, asked } = shown(picture(RED), { previewHeaders: (userAgent) => ({ "AIC-User-Agent": userAgent }) });
  await ask();
  expect(asked[0]!.headers).toEqual({ "User-Agent": "test", "AIC-User-Agent": "test" });
});
