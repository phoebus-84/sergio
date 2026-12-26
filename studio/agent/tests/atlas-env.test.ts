import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { atlasClientEnv, atlasEnv } from "../src/location-tools.js";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn(async () => "") }));
afterEach(() => { vi.unstubAllEnvs(); vi.mocked(readFile).mockReset(); });

it("reads the Atlas key from the project's .env, the environment first, and its API root from the environment alone", async () => {
  vi.stubEnv("WLT_API_KEY", undefined);
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  vi.mocked(readFile).mockResolvedValue("FAL_KEY=fal\nWLT_API_KEY='wl_live_from_file'\n");
  expect(await atlasEnv()).toEqual({ WLT_API_KEY: "wl_live_from_file" });
  expect(await atlasClientEnv()).toEqual({ WLT_API_KEY: "wl_live_from_file" });

  vi.stubEnv("WLT_API_KEY", "wl_live_from_env");
  vi.stubEnv("WLT_API_BASE_URL", "https://env.example/api/v2");
  expect(await atlasClientEnv()).toEqual({ WLT_API_KEY: "wl_live_from_env", WLT_API_BASE_URL: "https://env.example/api/v2" });
});

it("refuses an API root a .env names, wherever the key is, with the file and what to do", async () => {
  vi.stubEnv("SERGIO_ENV_FILE", "/keys/sergio.env");
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  for (const [key, text] of [["wl_live_from_env", ""], ["wl_live_from_env", "WLT_API_KEY=wl_live_another\n"], [undefined, "WLT_API_KEY=wl_live_from_file\n"]] as const) {
    vi.stubEnv("WLT_API_KEY", key);
    vi.mocked(readFile).mockResolvedValue(`${text}WLT_API_BASE_URL=https://file.example/api/v2\n`);
    const refused = await atlasClientEnv().then(() => undefined, (e: Error) => e);
    for (const said of ["/keys/sergio.env", "WLT_API_BASE_URL", "Take WLT_API_BASE_URL out of that file"]) expect(refused?.message).toContain(said);
    expect(refused?.message).not.toMatch(/wl_live|file\.example/);
    // whether there is a key is still told: nothing is sent for that
    expect(await atlasEnv()).not.toHaveProperty("WLT_API_BASE_URL");
  }
  // the environment's own is the person's, whatever an old file says
  vi.stubEnv("WLT_API_BASE_URL", "https://env.example/api/v2");
  expect((await atlasClientEnv()).WLT_API_BASE_URL).toBe("https://env.example/api/v2");
});

it("has no key when neither the environment nor .env gives one", async () => {
  vi.stubEnv("WLT_API_KEY", undefined);
  vi.stubEnv("WLT_API_BASE_URL", undefined);
  vi.mocked(readFile).mockRejectedValue(Object.assign(new Error("no .env"), { code: "ENOENT" }));
  expect(await atlasEnv()).toEqual({});
});
