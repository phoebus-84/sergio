// A ranged read of a text over the limit reads from disk only its range
// (#234). The size decides, from the stat already in hand: the read that is
// bounded by the limit is only the guard of a file that grows between the
// stat and the read. It used to run first, so a client paging a large log in
// small ranges made the gateway read the whole limit for each of them, and
// every 413 too. The file's reads are counted through the two functions that
// open it: fs/promises' open (a text read whole) and fs' createReadStream
// (bytes streamed, with the range it was asked for).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const opened = vi.hoisted(() => ({ whole: [] as string[], streams: [] as Array<{ path: string; start?: number; end?: number }> }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open = (async (file: string, ...rest: unknown[]) => {
    opened.whole.push(String(file));
    return (actual.open as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof actual.open;
  return { ...actual, default: { ...actual, open }, open };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const createReadStream = ((file: string, options?: { start?: number; end?: number }) => {
    opened.streams.push({ path: String(file), start: options?.start, end: options?.end });
    return actual.createReadStream(file, options);
  }) as typeof actual.createReadStream;
  return { ...actual, default: { ...actual, createReadStream }, createReadStream };
});

const { registerEditorRoutes } = await import("../src/routes/editor.js");

const LIMIT = 256;

describe("a ranged read of a large text (#234)", () => {
  let app: FastifyInstance;
  let root: string;
  const url = "/api/channels/acme/series/s1/episodes/ep-01/file/log.jsonl";

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gw-text-ranges-"));
    const dir = join(root, "acme", "series", "s1", "episodes", "ep-01");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "log.jsonl"), "x".repeat(LIMIT * 4));
    writeFileSync(join(dir, "small.jsonl"), "y".repeat(LIMIT));
    app = Fastify();
    registerEditorRoutes(app, { root, textReadLimit: LIMIT });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    opened.whole.length = 0;
    opened.streams.length = 0;
  });

  const logReads = () => ({
    whole: opened.whole.filter((file) => file.endsWith("log.jsonl")),
    streams: opened.streams.filter((stream) => stream.path.endsWith("log.jsonl")),
  });

  it("reads only the range it sends", async () => {
    const res = await app.inject({ url, headers: { range: "bytes=512-575" } });
    expect(res.statusCode).toBe(206);
    expect(res.body).toBe("x".repeat(64));
    expect(logReads()).toEqual({ whole: [], streams: [{ path: expect.stringMatching(/log\.jsonl$/), start: 512, end: 575 }] });
  });

  it("refuses 413 without reading the file", async () => {
    const res = await app.inject({ url });
    expect(res.statusCode).toBe(413);
    expect(logReads()).toEqual({ whole: [], streams: [] });
  });

  it("still reads whole a text the limit holds", async () => {
    const res = await app.inject({ url: url.replace("log.jsonl", "small.jsonl") });
    expect(res.statusCode).toBe(200);
    expect(opened.whole.filter((file) => file.endsWith("small.jsonl"))).toHaveLength(1);
  });
});
