// What a whole gateway answers when the request, not the gateway, is wrong.
//
// The error handler used to know two kinds of error, a schema's and its own,
// and answered every other one 500 `INTERNAL` with an "Unhandled error" in
// the log, whatever status the error already carried (#243, #198).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { createFilm } from "@studio/film";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

let dir: string;
let library: string;
let gateway: GatewayInstance;
let auth: Record<string, string>;
let base: URL;

/** A GET sent as written: `fetch` and `inject` both fold a `..` away before it leaves. */
function rawGet(path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: base.hostname, port: base.port, path, method: "GET" }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-error-answers-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(library, { recursive: true });
  createFilm(library, { slug: "tide", title: "Tide", logline: "A keeper counts the waves.", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  await mkdir(join(library, "tide", "output"), { recursive: true });
  await writeFile(join(library, "tide", "output", "render.mp4"), Buffer.alloc(1000));

  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  base = new URL(await gateway.start());
  auth = { authorization: `Bearer ${gateway.token}` };
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("an error that carries its own status (#243)", () => {
  it("a range past the end of a render answers 416 RANGE_NOT_SATISFIABLE", async () => {
    const res = await gateway.app.inject({ method: "GET", url: "/library/tide/output/render.mp4", headers: { range: "bytes=5000-" } });
    expect(res.statusCode).toBe(416);
    expect(res.json().error).toBe("RANGE_NOT_SATISFIABLE");
  });

  for (const url of ["/library/../anything", "/library/%2e%2e/anything"]) {
    it(`${url} answers 403 FORBIDDEN`, async () => {
      const res = await rawGet(url);
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body).error).toBe("FORBIDDEN");
    });
  }

  it("a body that is not JSON answers 400 BAD_REQUEST (#198)", async () => {
    const res = await gateway.app.inject({
      method: "PUT", url: "/api/films/tide/units/_/_/cut",
      headers: { ...auth, "content-type": "application/json" }, payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "BAD_REQUEST" });
    expect(res.json().correlationId).toBeTruthy();
  });
});

describe("a film's shot named without its scene (#233)", () => {
  // `_` for the scene and a shot's name: the layout refuses to guess the scene.
  const unit = "/api/channels/tide/series/_/episodes/010-wave";

  for (const [what, url] of [
    ["a file's read", `${unit}/file/notes.md`],
    ["the files' listing", `${unit}/files`],
    ["the pipeline's status", `${unit}/status`],
  ] as const) {
    it(`${what} answers 400 BAD_REQUEST`, async () => {
      const res = await gateway.app.inject({ method: "GET", url, headers: auth });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "BAD_REQUEST" });
      expect(res.json().message).toMatch(/inside a scene/);
    });
  }
});
