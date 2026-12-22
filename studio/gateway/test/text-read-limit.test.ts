// A text asked through `file/*` was read whole into memory and sent whole in
// one JSON answer, whatever its size (#234): a 20 MB log cost the gateway
// several times its size, and a client had to look at the listing's size to
// protect itself. A text is now sent whole up to a limit; above it, the read
// is refused 413 with the size and the limit, and the bytes can be asked in
// ranges. The limit is given small here, so that a test crosses it with a
// kilobyte, not with megabytes.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { TEXT_READ_LIMIT, registerChannelFileRoutes, registerEditorRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { FILE_BODY_LIMIT, registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { MAX_SNAPSHOT_BYTES } from "@studio/contracts/src/file-revisions.mjs";
import { TEXT_LIMIT } from "../src/lib/text-limit.js";

const LIMIT = 1024;

describe("a text read through file/* (#234)", () => {
  let app: FastifyInstance;
  let root: string;
  const LEVELS = {
    channel: { url: "/api/channels/acme/file", dir: ["acme"] },
    series: { url: "/api/channels/acme/series/s1/file", dir: ["acme", "series", "s1"] },
    episode: { url: "/api/channels/acme/series/s1/episodes/ep-01/file", dir: ["acme", "series", "s1", "episodes", "ep-01"] },
  } as const;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gw-text-read-"));
    for (const { dir } of Object.values(LEVELS)) {
      mkdirSync(join(root, ...dir), { recursive: true });
      writeFileSync(join(root, ...dir, "at-limit.jsonl"), "a".repeat(LIMIT));
      writeFileSync(join(root, ...dir, "over-limit.jsonl"), `${"b".repeat(LIMIT)}c`);
    }
    app = Fastify();
    registerEditorRoutes(app, { root, textLimit: LIMIT });
    registerChannelFileRoutes(app, root, { textLimit: LIMIT });
    registerSeriesFileRoutes(app, root, { textLimit: LIMIT });
    registerWorkspaceFileRoutes(app, { root, level: "channel", prefix: "/api/channels/:channel", textLimit: LIMIT });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("sends whole the text of a size the limit holds, as before", async () => {
    for (const { url } of Object.values(LEVELS)) {
      const res = await app.inject({ url: `${url}/at-limit.jsonl` });
      expect(res.statusCode, url).toBe(200);
      expect(res.json()).toMatchObject({ path: "at-limit.jsonl", size: LIMIT, content: "a".repeat(LIMIT) });
    }
  });

  it("refuses a text over the limit 413, saying its size and the limit, and that it can be read in ranges", async () => {
    for (const { url } of Object.values(LEVELS)) {
      const res = await app.inject({ url: `${url}/over-limit.jsonl` });
      expect(res.statusCode, url).toBe(413);
      const body = res.json();
      expect(Object.keys(body).sort()).toEqual(["correlationId", "details", "error", "message"]);
      expect(body).toMatchObject({ error: "PAYLOAD_TOO_LARGE", details: { size: LIMIT + 1, limit: LIMIT } });
      expect(body.message).toMatch(/Range/);
      expect(res.headers["accept-ranges"]).toBe("bytes");
      expect(res.headers["x-last-modified"]).toBeTruthy();
    }
  });

  it("sends the bytes of a range of a text over the limit, as it does a medium's", async () => {
    for (const { url } of Object.values(LEVELS)) {
      const res = await app.inject({ url: `${url}/over-limit.jsonl`, headers: { range: `bytes=${LIMIT - 1}-` } });
      expect(res.statusCode, url).toBe(206);
      expect(res.headers["content-range"]).toBe(`bytes ${LIMIT - 1}-${LIMIT}/${LIMIT + 1}`);
      expect(res.headers["content-type"]).toBe("application/jsonl");
      expect(res.body).toBe("bc");
      const past = await app.inject({ url: `${url}/over-limit.jsonl`, headers: { range: `bytes=${LIMIT + 5}-` } });
      expect(past.statusCode).toBe(416);
      expect(past.headers["content-range"]).toBe(`bytes */${LIMIT + 1}`);
    }
  });

  it("streams a revision read by its id, saying its length and type", async () => {
    const text = `${"d".repeat(LIMIT - 1)}\n`;
    for (const content of [text, "short"]) {
      await app.inject({ method: "PUT", url: "/api/channels/acme/files", payload: { path: "log.md", content } });
    }
    const [kept] = (await app.inject({ url: "/api/channels/acme/revisions?path=log.md" })).json().revisions;
    const res = await app.inject({ url: `/api/channels/acme/revisions?path=log.md&id=${encodeURIComponent(kept.id)}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/markdown");
    expect(res.headers["content-length"]).toBe(String(text.length));
    expect(res.body).toBe(text);
    const unknown = await app.inject({ url: "/api/channels/acme/revisions?path=log.md&id=nope" });
    expect(unknown.statusCode).toBe(404);
  });

  it("has one limit for a text, 8 MiB, read, kept and written, and a body that holds it escaped", () => {
    expect(TEXT_LIMIT).toBe(8 * 1024 * 1024);
    expect(TEXT_READ_LIMIT).toBe(TEXT_LIMIT);
    expect(MAX_SNAPSHOT_BYTES).toBe(TEXT_LIMIT);
    expect(FILE_BODY_LIMIT).toBe(2 * TEXT_LIMIT);
  });

  const WRITES = {
    "PUT /api/channels/:channel/files": (content: string) => ({ method: "PUT" as const, url: "/api/channels/acme/files", payload: { path: "big.md", content } }),
    "POST /api/channels/:channel/files": (content: string) => ({ method: "POST" as const, url: "/api/channels/acme/files", payload: { path: "big.md", content } }),
    "PUT /api/channels/:channel/file/*": (content: string) => ({ method: "PUT" as const, url: "/api/channels/acme/file/big.md", payload: { content } }),
    "PUT …/series/:series/file/*": (content: string) => ({ method: "PUT" as const, url: "/api/channels/acme/series/s1/file/big.md", payload: { content } }),
    "PUT …/episodes/:episode/file/*": (content: string) => ({ method: "PUT" as const, url: "/api/channels/acme/series/s1/episodes/ep-01/file/big.md", payload: { content } }),
  };

  for (const [route, ask] of Object.entries(WRITES)) {
    it(`${route} refuses a text over the limit 413 with its size and the limit, and writes nothing`, async () => {
      const over = await app.inject(ask("é".repeat(LIMIT / 2 + 1)));
      expect(over.statusCode).toBe(413);
      expect(over.json()).toMatchObject({ error: "PAYLOAD_TOO_LARGE", details: { size: LIMIT + 2, limit: LIMIT } });
      for (const { dir } of Object.values(LEVELS)) expect(existsSync(join(root, ...dir, "big.md"))).toBe(false);
      const at = await app.inject(ask("é".repeat(LIMIT / 2)));
      expect(at.statusCode).toBeLessThan(300);
      for (const { dir } of Object.values(LEVELS)) rmSync(join(root, ...dir, "big.md"), { force: true });
    });
  }

  it("takes through every file/* a body over the gateway's default, as {level}/files does", async () => {
    const big = Fastify();
    registerEditorRoutes(big, { root });
    registerChannelFileRoutes(big, root);
    registerSeriesFileRoutes(big, root);
    await big.ready();
    const content = "z".repeat(1536 * 1024);
    for (const url of ["/api/channels/acme/file/wide.md", "/api/channels/acme/series/s1/file/wide.md", "/api/channels/acme/series/s1/episodes/ep-01/file/wide.md"]) {
      expect((await big.inject({ method: "PUT", url, payload: { content } })).statusCode, url).toBe(200);
    }
    await big.close();
  });
});
