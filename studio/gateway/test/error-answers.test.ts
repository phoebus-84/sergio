// What a whole gateway answers when the request, not the gateway, is wrong.
//
// The error handler used to know two kinds of error, a schema's and its own,
// and answered every other one 500 `INTERNAL` with an "Unhandled error" in
// the log, whatever status the error already carried (#243, #198).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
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

/**
 * The messages the requests' loggers write while watched. A request's logger
 * is a child of the gateway's, made for each request.
 */
function watchLog(): { messages: string[]; stop: () => void } {
  const messages: string[] = [];
  const root = gateway.app.log;
  const child = root.child.bind(root);
  const spy = vi.spyOn(root, "child").mockImplementation((...args: Parameters<typeof root.child>) => {
    const logger = child(...args);
    for (const level of ["info", "warn", "error"] as const) {
      const write = logger[level].bind(logger) as (...a: unknown[]) => void;
      (logger as unknown as Record<string, unknown>)[level] = (...a: unknown[]) => {
        const message = a.find((part) => typeof part === "string");
        if (typeof message === "string") messages.push(message);
        write(...a);
      };
    }
    return logger;
  });
  return { messages, stop: () => spy.mockRestore() };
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
    const res = await gateway.app.inject({ method: "GET", url: "/library/tide/output/render.mp4", headers: { ...auth, range: "bytes=5000-" } });
    expect(res.statusCode).toBe(416);
    expect(res.json().error).toBe("RANGE_NOT_SATISFIABLE");
  });

  for (const url of ["/library/../anything", "/library/%2e%2e/anything"]) {
    it(`${url} answers 403 FORBIDDEN, and is not logged as unhandled`, async () => {
      const logged = watchLog();
      try {
        const res = await rawGet(url);
        expect(res.status).toBe(403);
        expect(JSON.parse(res.body).error).toBe("FORBIDDEN");
      } finally {
        logged.stop();
      }
      // The refusal was seen by the log, and not as a fault.
      expect(logged.messages).toContain("Request refused");
      expect(logged.messages).not.toContain("Unhandled error");
    });
  }

  it("a body over 1 MiB on a route that is not a file's write answers 413 with that route's limit", async () => {
    // Only a file's text is taken up to 16 MiB; everything else keeps Fastify's 1 MiB,
    // since a body is read before the token is checked.
    const res = await gateway.app.inject({
      method: "PUT", url: "/api/films/tide/units/_/_/cut",
      headers: { ...auth, "content-type": "application/json" }, payload: JSON.stringify({ text: "x".repeat(1024 * 1024 + 1) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ error: "PAYLOAD_TOO_LARGE", details: { limit: 1048576 } });
  });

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
      expect(res.json().details).toEqual({ reason: "SHOT_OUTSIDE_SCENE" });
    });
  }
});

describe("a unit that does not exist (#219)", () => {
  // A film that is not in the library, and a scene the film does not hold.
  const missing = ["/api/channels/no-such-film/series/_/episodes/_", "/api/channels/tide/series/no-such-scene/episodes/_"];

  for (const unit of missing) {
    for (const read of ["status", "journal", "takes"]) {
      it(`${unit}/${read} answers 404 UNIT_NOT_FOUND`, async () => {
        const res = await gateway.app.inject({ method: "GET", url: `${unit}/${read}`, headers: auth });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ error: "UNIT_NOT_FOUND" });
      });
    }

    for (const write of [
      "stages/brief/claim", "stages/brief/execute", "stages/brief/approve", "stages/brief/reject", "execute",
      "stages/brief/complete", "stages/brief/select", "rerun-plan",
    ]) {
      it(`${unit}/${write} is refused and writes nothing`, async () => {
        const before = await listTree(library);
        // A body each route's schema takes, so that the unit is what is refused.
        const payload = { note: "no", attempt: 1, outputs: [], leaseId: "lease", mode: "retry-current" };
        const res = await gateway.app.inject({ method: "POST", url: `${unit}/${write}`, headers: auth, payload });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ error: "UNIT_NOT_FOUND" });
        expect(await listTree(library)).toEqual(before);
      });
    }
  }

  it("the film itself still answers its status, with its own pipeline", async () => {
    const res = await gateway.app.inject({ method: "GET", url: "/api/channels/tide/series/_/episodes/_/status", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, data: { pipeline: "film-project" } });
  });
});

async function listTree(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true });
  return entries.map(String).sort();
}
