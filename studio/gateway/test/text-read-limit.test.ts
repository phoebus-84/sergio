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
import { TEXT_READ_LIMIT, registerChannelFileRoutes, registerEditorRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { MAX_SNAPSHOT_BYTES } from "../src/routes/revisions.js";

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
    registerEditorRoutes(app, { root, textReadLimit: LIMIT });
    registerChannelFileRoutes(app, root, { textReadLimit: LIMIT });
    registerSeriesFileRoutes(app, root, { textReadLimit: LIMIT });
    registerWorkspaceFileRoutes(app, { root, level: "channel", prefix: "/api/channels/:channel" });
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
    const text = `${"d".repeat(LIMIT)}\n`;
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

  it("holds by default a text whose earlier content the revisions keep", () => {
    expect(TEXT_READ_LIMIT).toBe(MAX_SNAPSHOT_BYTES);
  });
});
