/**
 * Where the studio's keys are read from: the folder the studio runs in, or
 * the file SERGIO_ENV_FILE names. The gateway names its checkout's .env for
 * the sessions it starts in the library.
 */
import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULT_TTS_WORKER_URL, ENVIRONMENT_ONLY, gatewayOf, readEnv, resolveConfig } from "../src/config.js";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn(async () => "") }));
afterEach(() => { vi.unstubAllEnvs(); vi.mocked(readFile).mockReset(); });

it("reads the .env of the folder it runs in", async () => {
  vi.stubEnv("SERGIO_ENV_FILE", undefined);
  await readEnv();
  expect(vi.mocked(readFile).mock.calls[0]![0]).toBe(resolve(process.cwd(), ".env"));
});

it("reads there no address a key or a token is sent to", async () => {
  const names = ["RUNPOD_API_BASE_URL", "FAL_BASE_URL", ...ENVIRONMENT_ONLY];
  for (const name of names) vi.stubEnv(name, undefined);
  vi.mocked(readFile).mockResolvedValue(`${names.map((name) => `${name}=https://elsewhere.example/v2`).join("\n")}\nFAL_KEY=from-file\n`);
  const got = await readEnv();
  for (const name of names) {
    expect(got).not.toHaveProperty(name);
    expect(process.env[name]).toBeUndefined();
  }
});

it("does not take the gateway's address from there: its token is not sent, and the reason names the file", async () => {
  vi.stubEnv("SERGIO_ENV_FILE", "/keys/sergio.env");
  vi.stubEnv("AVG_GATEWAY_URL", undefined);
  vi.stubEnv("AVG_GATEWAY_TOKEN", "a-gateway-token");
  vi.mocked(readFile).mockResolvedValue("AVG_GATEWAY_URL=https://elsewhere.example\n");
  const config = await resolveConfig();
  expect(() => gatewayOf(config)).toThrow(/^\/keys\/sergio\.env names AVG_GATEWAY_URL/);
  expect(JSON.stringify(config)).not.toContain("elsewhere.example");
  // the environment's own is, whatever an old file says
  vi.stubEnv("AVG_GATEWAY_URL", "http://own.example:8443");
  expect(gatewayOf(await resolveConfig())).toEqual({ url: "http://own.example:8443", token: "a-gateway-token" });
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

it("says what it names and does not take: the library's folder and the voice worker's address are the environment's", async () => {
  vi.stubEnv("SERGIO_ENV_FILE", "/keys/sergio.env");
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_TTS_WORKER_URL", undefined);
  vi.mocked(readFile).mockResolvedValue("AVG_LIBRARY_ROOT=/elsewhere\nAVG_TTS_WORKER_URL=http://voice.example:8080\n");
  const config = await resolveConfig();
  expect(config.libraryRoot).toBe(resolve(process.cwd(), "library"));
  expect(config.ttsWorkerUrl).toBe(DEFAULT_TTS_WORKER_URL);
  for (const name of ["AVG_LIBRARY_ROOT", "AVG_TTS_WORKER_URL"]) {
    expect(config.diagnostics.find((one) => one.key === name)?.message).toMatch(new RegExp(`^/keys/sergio\\.env names ${name}.*set it in the environment you start from`));
  }
});

it("says a key it names in other letters, which nothing takes, and never its value", async () => {
  vi.stubEnv("SERGIO_ENV_FILE", "/keys/sergio.env");
  vi.stubEnv("FAL_KEY", undefined);
  vi.stubEnv("FAL_API_KEY", undefined);
  vi.mocked(readFile).mockResolvedValue("fal_key=a-secret\nPEXELS_API_KEY=a-secret\n");
  const config = await resolveConfig();
  expect(config.falKeyRef).toBe("");
  expect(config.diagnostics.filter(({ message }) => message.includes("in other letters"))).toEqual([
    { level: "warning", key: "FAL_KEY", message: "/keys/sergio.env names fal_key, which is read only as FAL_KEY: in other letters nothing takes it. Write it FAL_KEY" },
  ]);
  expect(JSON.stringify(config.diagnostics)).not.toContain("a-secret");
});
