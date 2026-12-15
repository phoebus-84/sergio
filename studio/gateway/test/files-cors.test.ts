// A file read or written through the gateway says its revision, when it was
// last changed and, for a range, where the range sits, in headers (#230). A
// browser lets a page of another origin read only the headers the answer
// names in Access-Control-Expose-Headers, and the gateway named none: such a
// page got the body and could not tell which bytes of a medium it was given,
// how long the whole is, or a medium's time. These reads and writes are asked
// from the desktop application's origin, as #182 asked /events.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const ORIGIN = "tauri://localhost";
const EXPOSED = ["x-content-revision", "x-last-modified", "content-range", "accept-ranges"];

describe("a file's headers, read from another origin (#230)", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;
  const episode = "/api/channels/acme/series/s1/episodes/ep-01";

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-files-cors-"));
    keys = mkdtempSync(join(tmpdir(), "gw-files-cors-keys-"));
    const dir = join(root, "acme", "series", "s1", "episodes", "ep-01");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "treatment.md"), "# Treatment\n");
    writeFileSync(join(dir, "take.wav"), Buffer.alloc(64, 7));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    config.allowedOrigins = [ORIGIN];
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  const ask = (path: string, init: RequestInit = {}, origin = ORIGIN) =>
    fetch(base + path, { ...init, headers: { authorization: `Bearer ${token}`, origin, ...(init.headers ?? {}) } });

  /** The headers a page of another origin may read, by the answer's Access-Control-Expose-Headers. */
  const exposed = (response: Response) =>
    (response.headers.get("access-control-expose-headers") ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);

  it("names the revision and the time of a text read as readable", async () => {
    const res = await ask(`${episode}/file/treatment.md`);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(exposed(res)).toEqual(expect.arrayContaining(["x-content-revision", "x-last-modified"]));
    await res.body?.cancel();
  });

  it("names where a range sits, how long the whole is and the time of a medium read in ranges", async () => {
    const res = await ask(`${episode}/file/take.wav`, { headers: { range: "bytes=0-15" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-15/64");
    expect(exposed(res)).toEqual(expect.arrayContaining(["content-range", "accept-ranges", "x-last-modified"]));
    await res.body?.cancel();
    const past = await ask(`${episode}/file/take.wav`, { headers: { range: "bytes=99-" } });
    expect(past.status).toBe(416);
    expect(exposed(past)).toContain("content-range");
  });

  it("names the revision a write answers with, at every level", async () => {
    for (const level of ["/api/channels/acme", "/api/channels/acme/series/s1", episode]) {
      const res = await ask(`${level}/file/notes.md`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "x" }) });
      expect(res.status, level).toBe(200);
      expect(res.headers.get("x-content-revision"), level).toMatch(/^[0-9a-f]{16}$/);
      expect(exposed(res), level).toContain("x-content-revision");
    }
  });

  it("names exactly the headers the gateway's answers use, and nothing to an origin it does not allow", async () => {
    const res = await ask(`${episode}/file/treatment.md`);
    expect(exposed(res).sort()).toEqual([...EXPOSED].sort());
    await res.body?.cancel();
    const elsewhere = await ask(`${episode}/file/treatment.md`, {}, "http://elsewhere.example");
    expect(elsewhere.headers.get("access-control-allow-origin")).toBeNull();
    await elsewhere.body?.cancel();
  });
});
