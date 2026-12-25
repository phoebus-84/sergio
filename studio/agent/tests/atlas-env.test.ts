import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { atlasClientEnv, atlasEnv } from "../src/location-tools.js";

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

it("asks Atlas at the root the environment names, or at one of the .env that holds the key", async () => {
  const root = "https://file.example/api/v2";
  vi.stubEnv("SERGIO_ENV_FILE", "/keys/sergio.env");
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  vi.stubEnv("WLT_API_KEY", "wl_live_from_env");
  for (const text of [`WLT_API_BASE_URL=${root}\n`, `WLT_API_KEY=wl_live_another\nWLT_API_BASE_URL=${root}\n`]) {
    vi.mocked(readFile).mockResolvedValue(text);
    const refused = await atlasClientEnv().then(() => undefined, (e: Error) => e);
    expect(refused?.message).toContain("/keys/sergio.env");
    expect(refused?.message).toContain("WLT_API_BASE_URL");
    expect(refused?.message).not.toContain("wl_live");
  }
  // the root beside the key: both of the environment, or both of the file
  vi.stubEnv("WLT_API_BASE_URL", "https://env.example/api/v2");
  expect(await atlasClientEnv()).toEqual({ WLT_API_KEY: "wl_live_from_env", WLT_API_BASE_URL: "https://env.example/api/v2" });
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  vi.stubEnv("WLT_API_KEY", undefined);
  vi.mocked(readFile).mockResolvedValue(`WLT_API_KEY=wl_live_from_file\nWLT_API_BASE_URL=${root}\n`);
  expect(await atlasClientEnv()).toEqual({ WLT_API_KEY: "wl_live_from_file", WLT_API_BASE_URL: root });
  // none named: Atlas's own, wherever the key is
  vi.stubEnv("WLT_API_KEY", "wl_live_from_env");
  vi.mocked(readFile).mockResolvedValue("FAL_KEY=fal\n");
  expect(await atlasClientEnv()).toEqual({ WLT_API_KEY: "wl_live_from_env" });
});

it("has no key when neither the environment nor .env gives one", async () => {
  vi.stubEnv("WLT_API_KEY", undefined);
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  vi.mocked(readFile).mockRejectedValue(Object.assign(new Error("no .env"), { code: "ENOENT" }));
  expect(await atlasEnv()).toEqual({});
});
