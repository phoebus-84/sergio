import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { atlasEnv } from "../src/location-tools.js";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn(async () => "") }));
afterEach(() => { vi.unstubAllEnvs(); vi.mocked(readFile).mockReset(); });

it("reads the Atlas key and API root from the project's .env, the environment first, and nothing else", async () => {
  vi.stubEnv("WLT_API_KEY", undefined);
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  vi.mocked(readFile).mockResolvedValue("FAL_KEY=fal\nWLT_API_KEY='wl_live_from_file'\nWLT_API_BASE_URL=https://file.example/api/v2\n");
  expect(await atlasEnv()).toEqual({ WLT_API_KEY: "wl_live_from_file", WLT_API_BASE_URL: "https://file.example/api/v2" });

  vi.stubEnv("WLT_API_KEY", "wl_live_from_env");
  expect((await atlasEnv()).WLT_API_KEY).toBe("wl_live_from_env");
});

it("has no key when neither the environment nor .env gives one", async () => {
  vi.stubEnv("WLT_API_KEY", undefined);
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  vi.mocked(readFile).mockRejectedValue(Object.assign(new Error("no .env"), { code: "ENOENT" }));
  expect(await atlasEnv()).toEqual({});
});
