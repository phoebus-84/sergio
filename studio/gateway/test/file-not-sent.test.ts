// A file that cannot be read once its route has begun to answer: whoever asked is
// told why, in an answer that says nothing of the file. Each route that sends the
// bytes of a file, by a disk that fails as it is opened, as it is first read, and midway.

import Fastify from "fastify";
import { Readable } from "node:stream";
import { chmodSync, existsSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { GatewayApart, LEVELS, type Who } from "./support/gateway-apart.js";

describe("the answer in place of a file", () => {
  const failed = (error: object): Readable => new Readable({ read() { this.destroy(Object.assign(new Error("/a/place/of/the/machine"), error)); } });

  it.each([
    [{ code: "EACCES", syscall: "open" }, 500, "INTERNAL", "The file could not be read: it may not be read."],
    [{ code: "EIO", syscall: "read" }, 500, "INTERNAL", "The file could not be read: EIO."],
    [{ code: "ENOENT", syscall: "open" }, 404, "NOT_FOUND", "The file is not there any more."],
    [{ code: "ERR_ANY" }, 500, "INTERNAL", "An unexpected internal error occurred."],
  ])("says %j, and nothing that is true of the file alone", async (error, status, code, message) => {
    const app = Fastify();
    registerErrorHandler(app);
    app.get("/picture", (_request, reply) => reply.code(206).headers({
      "content-type": "image/png", "content-length": 9, "content-range": "bytes 0-8/90", "accept-ranges": "bytes", "content-disposition": "attachment", "content-encoding": "br",
      etag: '"a"', "last-modified": "now", "x-last-modified": "now", "cache-control": "public, max-age=3600",
    }).send(failed(error)));
    const answer = await app.inject("/picture");
    expect([answer.statusCode, answer.json()]).toEqual([status, { error: code, message, correlationId: expect.any(String) }]);
    expect(answer.headers["content-type"]).toMatch(/^application\/json/);
    expect(Object.keys(answer.headers).sort()).toEqual(["connection", "content-length", "content-type", "date"]);
    await app.close();
  });
});

/** Longer than what is read at once. */
const LONG = "x".repeat(300_000);
const VERSION = "2026-01-02T03-04-05-678Z__0123456789abcdef";
const HASH = "a".repeat(64);
const PICTURE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** What is said of no file but the one that was to be sent. */
const OF_THE_FILE = ["content-range", "content-disposition", "content-encoding", "accept-ranges", "etag", "last-modified", "x-last-modified", "cache-control"];
type Fault = { at: "open" | "first"; code: string };
const FAULTS: Fault[] = [
  ...["EACCES", "ENXIO", "ELOOP", "ENOENT", "EMFILE", "EIO"].map((code) => ({ at: "open" as const, code })),
  ...["EISDIR", "EIO"].map((code) => ({ at: "first" as const, code })),
];

describe.skipIf(process.platform !== "linux").each(Object.entries(LEVELS))("%s", (_level, { at, files }) => {
  const gateway = new GatewayApart("disk-that-fails.cjs");
  const signed = async (address: string): Promise<string> => {
    const { body } = await gateway.answered("a signature", gateway.ask("person", { method: "POST", url: "/api/library/signatures", body: { paths: [address] } })) as { body: { signed: { url: string }[] } };
    return body.signed[0]!.url;
  };
  const project = at.split("/")[0]!;
  /** The address of each, and the file of the library whose bytes it sends. */
  const ROUTES: Record<string, { url: () => string | Promise<string>; file: string; isSigned?: true; isOpenedFirst?: true; isMade?: true; isReadWhole?: true }> = {
    "its file": { url: () => `${files}/file/clip.any`, file: `${at}/clip.any` },
    "its file, a text": { url: () => `${files}/file/clip.md`, file: `${at}/clip.md`, isReadWhole: true },
    "the library": { url: () => `/library/${at}/clip.any`, file: `${at}/clip.any` },
    "a text of the library": { url: () => `/library/${at}/clip.md`, file: `${at}/clip.md` },
    "a signed address": { url: () => signed(`/library/${at}/clip.any`), file: `${at}/clip.any`, isSigned: true },
    "a version kept of it": { url: () => `${files}/revisions?path=clip.any&id=${VERSION}`, file: `${at}/.revisions/clip.any/${VERSION}` },
    "a version kept, of the library": { url: () => `/library/${at}/.revisions/clip.any/${VERSION}`, file: `${at}/.revisions/clip.any/${VERSION}` },
    // Of the engine's own store: one that cannot be opened is none, and is made again.
    "a proxy": { url: () => `/library/${project}/.cache/media/${HASH}/proxy.mp4`, file: `${project}/.cache/media/${HASH}/proxy.mp4`, isOpenedFirst: true },
    "a picture's poster": { url: () => `${files}/media/a.png?part=poster`, file: "/poster.jpg", isMade: true },
  };
  beforeAll(() => gateway.start());
  beforeEach(async () => {
    // Each test has one that answers.
    if (await gateway.ask("person", { method: "GET", url: "/health" }) === "no answer") {
      gateway.end();
      await gateway.start();
    }
    gateway.fails(null);
    gateway.library();
    gateway.put(`${at}/a.png`, PICTURE);
    for (const { file } of Object.values(ROUTES)) if (!file.startsWith("/")) gateway.put(file, LONG);
  });
  afterAll(() => gateway.close());

  /** The address, once it is answered with the bytes. */
  const sent = async (route: string): Promise<{ url: string; name: string; who: (Who | null)[] }> => {
    const { url, file, isSigned } = ROUTES[route]!;
    const address = await url();
    const who = isSigned ? [null] : ["agent", "person"] as const;
    if (file.startsWith("/")) {
      // Kept by the first ask, and made long here.
      expect(await gateway.bytes("person", address)).toMatchObject({ status: 200 });
      const kept = `${project}/.cache/media`;
      for (const hash of readdirSync(gateway.at(kept)).filter((name) => existsSync(gateway.at(kept, name, "poster.jpg")))) writeFileSync(gateway.at(kept, hash, "poster.jpg"), LONG);
    }
    for (const one of who) expect(await gateway.bytes(one, address)).toMatchObject({ status: 200, text: expect.stringContaining(LONG), cut: false });
    return { url: address, name: file, who: [...who] };
  };

  it.each(Object.keys(ROUTES))("%s, when it cannot be opened or read: an error says why", async (route) => {
    const { url, name, who } = await sent(route);
    // One that is made by the ask, once it cannot be opened, is not by a disk that fails.
    for (const fault of FAULTS.filter((one) => one.at === "first" || !ROUTES[route]!.isMade)) for (const one of who) for (const headers of [{}, { range: "bytes=10-99" }] as Record<string, string>[]) {
      gateway.fails({ name, ...fault });
      const answer = await gateway.bytes(one, url, headers);
      // Of a range that does not begin at the start, the first reading is where it does.
      if (headers.range && fault.at === "first") continue;
      const what = `${fault.code}, ${fault.at}, ${one}, ${headers.range}`;
      if (answer === "no answer") throw new Error(`no answer: ${what}`);
      const body = JSON.parse(answer.text) as { error: string; message: string };
      expect([what, answer.status, body.error], what).toEqual([what, ...(fault.code === "ENOENT" || (fault.at === "open" && ROUTES[route]!.isOpenedFirst) ? [404, "NOT_FOUND"] : [500, "INTERNAL"])]);
      if (answer.status === 500) expect(body.message, what).toMatch(/could not be read: \S/);
      expect(body.message, what).not.toContain("/library/");
      expect(answer.headers.get("content-type"), what).toMatch(/^application\/json/);
      expect(OF_THE_FILE.filter((header) => answer.headers.has(header)), what).toEqual([]);
      gateway.fails(null);
      expect(await gateway.bytes(one, url), what).toMatchObject({ status: 200, text: expect.stringContaining(LONG) });
      expect(await gateway.ask("person", { method: "GET", url: "/health" }), what).toMatchObject({ status: 200 });
    }
  });

  it.each(Object.keys(ROUTES))("%s, when it cannot be read to its end: what was sent is cut", async (route) => {
    const { url, name, who } = await sent(route);
    for (const one of who) {
      gateway.fails({ name, at: "midway", code: "EIO" });
      const answer = await gateway.bytes(one, url);
      // A text is read before any of it is sent.
      expect(answer).toMatchObject(ROUTES[route]!.isReadWhole ? { status: 500, cut: false } : { status: 200, cut: true });
      gateway.fails(null);
      expect(await gateway.bytes(one, url)).toMatchObject({ status: 200, text: expect.stringContaining(LONG) });
      expect(await gateway.ask("person", { method: "GET", url: "/health" })).toMatchObject({ status: 200 });
    }
  });
});

describe.skipIf(process.platform !== "linux").each(Object.entries(LEVELS))("%s, by the machine's own disk", (_level, { at, files }) => {
  const gateway = new GatewayApart();
  beforeAll(() => gateway.start());
  beforeEach(() => gateway.library());
  afterAll(() => gateway.close());

  const mayNot = (file: string): void => {
    writeFileSync(file, "x");
    chmodSync(file, 0);
  };
  it("a file that fails as it is read", async () => {
    for (const who of ["agent", "person"] as const) {
      gateway.stand(`${at}/a.png`, (file) => symlinkSync("/proc/self/mem", file));
      const { status, body } = await gateway.answered("it", gateway.ask(who, { method: "GET", url: `${files}/file/a.png` }));
      expect([status, body]).toEqual([500, { error: "INTERNAL", message: "The file could not be read: EIO.", correlationId: expect.any(String) }]);
    }
  });

  // Whoever may read everything is refused nothing.
  it.skipIf(process.getuid?.() === 0)("a file that may not be read", async () => {
    for (const url of [`${files}/file`, `/library/${at}`, `${files}/media`]) for (const name of ["a.png", "a.any", "a.md"]) for (const who of ["agent", "person"] as const) {
      gateway.stand(`${at}/${name}`, mayNot);
      const { status, body } = await gateway.answered(`${url}/${name}`, gateway.ask(who, { method: "GET", url: `${url}/${name}` }));
      expect([status, body.error]).toEqual([500, "INTERNAL"]);
    }
  });
});
