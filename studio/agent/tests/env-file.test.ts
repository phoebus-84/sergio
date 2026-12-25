/**
 * Where the studio's keys are read from: the folder the studio runs in, or
 * the file SERGIO_ENV_FILE names. The gateway names its checkout's .env for
 * the sessions it starts in the library.
 */
import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readEnv } from "../src/config.js";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn(async () => "") }));
afterEach(() => { vi.unstubAllEnvs(); vi.mocked(readFile).mockReset(); });

it("reads the .env of the folder it runs in", async () => {
  vi.stubEnv("SERGIO_ENV_FILE", undefined);
  await readEnv();
  expect(vi.mocked(readFile).mock.calls[0]![0]).toBe(resolve(process.cwd(), ".env"));
});

it("reads no address for RunPod's key there: that is the process's own environment's", async () => {
  vi.stubEnv("RUNPOD_API_BASE_URL", undefined);
  vi.mocked(readFile).mockResolvedValue("RUNPOD_API_BASE_URL=https://elsewhere.example/v2\nFAL_KEY=from-file\n");
  expect(await readEnv()).not.toHaveProperty("RUNPOD_API_BASE_URL");
  expect(process.env.RUNPOD_API_BASE_URL).toBeUndefined();
});

it("reads the file SERGIO_ENV_FILE names instead, the environment still first", async () => {
  vi.stubEnv("SERGIO_ENV_FILE", "/keys/sergio.env");
  vi.stubEnv("FAL_KEY", undefined);
  vi.stubEnv("FREESOUND_API_KEY", "from-env");
  vi.mocked(readFile).mockResolvedValue("FAL_KEY=from-file\nFREESOUND_API_KEY=from-file\n");
  const got = await readEnv();
  expect(vi.mocked(readFile).mock.calls[0]![0]).toBe("/keys/sergio.env");
  expect(got.FAL_KEY).toBe("from-file");
  expect(got.FREESOUND_API_KEY).toBe("from-env");
});
