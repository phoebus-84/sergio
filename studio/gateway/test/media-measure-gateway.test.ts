// A file of a level, measured to be drawn small (#220), asked of a whole
// gateway over a scratch library: what a bare Fastify cannot show, the
// gateway's own hooks and its stop, answer a measure and its parts as the
// media route says they do.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

const EPISODE = "/api/channels/acme/series/s1/episodes/ep-01";
let dir: string;
let library: string;
let gateway: GatewayInstance;
let auth: Record<string, string>;
const unit = () => join(library, "acme", "series", "s1", "episodes", "ep-01");

const get = (url: string, headers: Record<string, string> = {}) => gateway.app.inject({ method: "GET", url, headers: { ...auth, ...headers } });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-media-gateway-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(unit(), "assets"), { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  auth = { authorization: `Bearer ${gateway.token}` };
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe.skipIf(!hasFfmpeg)("a file measured by a whole gateway", () => {
  it("gives a large JPEG's poster, makes it again when it was cleaned by hand, and refuses a part it has not in the one shape", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=4000x3000", "-frames:v", "1", join(unit(), "assets", "plate.jpg"));
    const res = await get(`${EPISODE}/media/assets/plate.jpg`);
    expect(res.statusCode, res.body).toBe(200);
    const plate = res.json();
    expect(validateLevelFiles("MediaMeasure", plate)).toEqual([]);
    expect(plate).toMatchObject({ kind: "picture", width: 4000, height: 3000 });
    expect(plate.posterUrl).toBe(`${EPISODE}/media/assets/plate.jpg?part=poster`);

    const poster = await get(plate.posterUrl);
    expect(poster.statusCode, poster.body).toBe(200);
    expect(poster.headers["content-type"]).toBe("image/jpeg");
    expect(poster.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));

    await rm(join(library, "acme", ".cache", "media", plate.hash.slice(7), "poster.jpg"));
    const again = await get(plate.posterUrl);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));

    const peaks = await get(`${EPISODE}/media/assets/plate.jpg?part=peaks`);
    expect(peaks.statusCode).toBe(404);
    expect(validateGatewayError(peaks.json())).toEqual([]);
    expect(peaks.body).not.toContain(library);
  }, 60_000);

  it("lets a client keep a measure and its poster, and asks it whether they still hold", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=64x36", "-frames:v", "1", join(unit(), "assets", "small.png"));
    const res = await get(`${EPISODE}/media/assets/small.png`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-cache");
    const again = await get(`${EPISODE}/media/assets/small.png`, { "if-none-match": res.headers.etag as string });
    expect(again.statusCode).toBe(304);
    expect(again.headers["cache-control"]).toBe("private, no-cache");
    const poster = await get(`${EPISODE}/media/assets/small.png?part=poster`);
    expect(poster.headers["cache-control"]).toBe("private, no-cache");
    expect((await get(`${EPISODE}/media/assets/small.png?part=poster`, { "if-none-match": poster.headers.etag as string })).statusCode).toBe(304);
  }, 60_000);
});
