/** What the composer hands ffmpeg is a file: never an address, nor a list of others. */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { composeVideo } from "../src/composer.js";

let dir: string;
let server: Server;
let asked = 0;
beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), "composer-inputs-"));
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=1:r=10", join(dir, "a.mp4")]);
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64", "-frames:v", "1", join(dir, "a.png")]);
  spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=d=1", join(dir, "a.wav")]);
  server = createServer((_, res) => { asked++; res.writeHead(404); res.end(); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(async () => {
  await new Promise((done) => server.close(done));
  rmSync(dir, { recursive: true, force: true });
});

const small = () => ({ output: join(dir, "out.mp4"), width: 64, height: 64, fps: 10, preview: true });

it("composes files", async () => {
  await composeVideo([{ id: "v", videoPath: join(dir, "a.mp4"), durationSec: 1 }, { id: "i", imagePath: join(dir, "a.png"), durationSec: 1 }], { ...small(), audioPath: join(dir, "a.wav") });
  expect(existsSync(join(dir, "out.mp4"))).toBe(true);
});

it("opens no address and no list, for a picture, a video or a sound", async () => {
  const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const file = { id: "v", videoPath: join(dir, "a.mp4"), durationSec: 1 };
  await expect(composeVideo([{ id: "v", videoPath: `${web}/a.mp4`, durationSec: 1 }], small())).rejects.toThrow(/not on whitelist/);
  await expect(composeVideo([{ id: "i", imagePath: `${web}/a.png`, durationSec: 1 }], small())).rejects.toThrow(/not on whitelist/);
  await expect(composeVideo([file], { ...small(), audioPath: `${web}/a.wav` })).rejects.toThrow(/not on whitelist/);
  await expect(composeVideo([{ id: "v", videoPath: `concat:${join(dir, "a.mp4")}|${join(dir, "a.mp4")}`, durationSec: 1 }], small())).rejects.toThrow(/not on whitelist/);
  expect(asked).toBe(0);
});
