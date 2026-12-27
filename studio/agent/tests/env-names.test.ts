/**
 * What a .env may hold is what the studio reads there (ADR-0114): each name of
 * @av/start-environment's list, set in the file alone, is with the code that
 * uses it, on any runtime. The harness's own keys are the two exceptions, and
 * the list says so.
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { FILE_NAMES, HARNESS_NAMES } from "@av/start-environment";
import { ENV_FILE_KEY_NAMES } from "@studio/contracts/src/provider-keys.mjs";
import { ENVIRONMENT_ONLY, readEnv, resolveConfig, studioEnvironment } from "../src/config.js";
import { atlasEnv } from "../src/location-tools.js";
import { setMachineDeps } from "../src/machines.js";
import { listRented } from "../src/rented-admin.js";
import { environmentFor } from "../mcp/apart.js";
import { createModelRegistry } from "../mcp/credentials.js";
import { createPvaServer } from "../mcp/server.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "env-names-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { vi.unstubAllEnvs(); setMachineDeps(); });

const TAKEN = FILE_NAMES.map(([name]) => name).filter((name) => !HARNESS_NAMES.includes(name));
const library = join(root, "library");
mkdirSync(join(library, ".render"), { recursive: true });
writeFileSync(join(library, ".render", "machines.json"), JSON.stringify({ version: 1, machines: { cloud: {
  roles: { blender: {} }, provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1, graphics: true },
} } }));

/** A .env holding `lines`, the one the studio reads, with none of the names in the environment. */
function onlyIn(...lines: string[]): string {
  const file = join(mkdtempSync(join(root, "file-")), ".env");
  writeFileSync(file, `${lines.join("\n")}\n`);
  for (const [name] of FILE_NAMES) vi.stubEnv(name, undefined);
  vi.stubEnv("SERGIO_ENV_FILE", file);
  vi.stubEnv("AVG_LIBRARY_ROOT", library);
  return file;
}

/** The key RunPod is asked with. */
async function runpodAskedWith(): Promise<string | undefined> {
  const asked: string[] = [];
  const fetcher = async (_url: unknown, init?: RequestInit) => {
    asked.push(new Headers(init?.headers).get("authorization") ?? "none");
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  };
  setMachineDeps({ rent: { deps: { fetch: fetcher as never } } });
  await listRented(library);
  return asked[0]?.replace(/^Bearer /, "");
}

/** Where each name is used, asked with the file alone: what the code there has of it. */
const settings = async () => studioEnvironment();
const USED: Record<string, (value: string) => Promise<unknown>> = {
  FAL_KEY: async () => (await resolveConfig()).falKeyRef,
  FAL_API_KEY: async () => (await resolveConfig()).falKeyRef,
  AVG_CODEX_TOKEN: async () => createModelRegistry({ piRegistry: async () => null, codexCli: () => undefined }).getApiKeyForProvider("openai-codex"),
  WLT_API_KEY: async () => (await atlasEnv()).WLT_API_KEY,
  RUNPOD_API_KEY: runpodAskedWith,
  Runpod_Api_Key: runpodAskedWith,
  FREESOUND_API_TOKEN: async () => (await readEnv()).FREESOUND_API_KEY,
  AVG_GATEWAY_TOKEN: async () => (await resolveConfig()).gatewayToken,
  AVG_RENDER_CONCURRENCY: async () => (await settings()).AVG_RENDER_CONCURRENCY,
  AVG_RENDER_BROWSERS: async () => (await settings()).AVG_RENDER_BROWSERS,
  AVG_RENDER_SEGMENT_SECONDS: async () => (await settings()).AVG_RENDER_SEGMENT_SECONDS,
  AVG_RENDER_SEGMENT_FRAMES: async () => (await settings()).AVG_RENDER_SEGMENT_FRAMES,
  AVG_CLAUDE_CHANNEL: async (value) => {
    const server = await createPvaServer({ cwd: library, extension: "data:text/javascript,export default () => {}", log: () => {} });
    return server.channel ? value : null;
  },
};

describe("a name a .env may hold, set there alone", () => {
  for (const name of TAKEN) {
    it(`${name} is with the code that uses it`, async () => {
      const value = name === "AVG_CLAUDE_CHANNEL" ? "1" : `from-the-file-${name}`;
      onlyIn(`${name}=${value}`);
      expect(await (USED[name] ?? (async () => ((await readEnv()) as Record<string, string | undefined>)[name]))(value)).toBe(value);
    });
  }

  it("the harness's keys are its own: nothing of the studio is given them from there", async () => {
    onlyIn(...HARNESS_NAMES.map((name) => `${name}=x`));
    const got = await studioEnvironment();
    for (const name of HARNESS_NAMES) expect(got[name], name).toBeUndefined();
  });

  it("an address there is still not taken, nor any other name, and the process's environment is left as it is", async () => {
    const others = ["RUNPOD_API_BASE_URL", "FAL_BASE_URL", ...ENVIRONMENT_ONLY, "PATHS", "AVG_CLAIM_TTL_MS"];
    onlyIn("FAL_KEY=a", ...others.map((name) => `${name}=https://elsewhere.example`));
    for (const name of others) vi.stubEnv(name, undefined);
    const got = await studioEnvironment();
    for (const name of others) expect(got[name], name).toBeUndefined();
    expect(got.FAL_KEY).toBe("a");
    expect(process.env.FAL_KEY).toBeUndefined();
  });

  it("the environment is first, under either of a key's names, and set to nothing too", async () => {
    onlyIn("FAL_KEY=file", "Runpod_Api_Key=file", "FREESOUND_API_KEY=file", "ELEVENLABS_API_KEY=file");
    vi.stubEnv("FAL_API_KEY", "person");
    vi.stubEnv("RUNPOD_API_KEY", "person");
    vi.stubEnv("FREESOUND_API_TOKEN", "person");
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    expect((await resolveConfig()).falKeyRef).toBe("person");
    expect(await runpodAskedWith()).toBe("person");
    expect((await readEnv()).FREESOUND_API_KEY).toBe("person");
    expect((await studioEnvironment()).ELEVENLABS_API_KEY).toBe("");
  });

  it("a tool run apart is given the key its other name holds, when its own is set to nothing", async () => {
    onlyIn("PEXELS_API_KEY=file");
    vi.stubEnv("FAL_KEY", "");
    vi.stubEnv("FAL_API_KEY", "person");
    expect(await environmentFor({ why: "a test", keys: ["FAL_KEY", "PEXELS_API_KEY"] })).toMatchObject({ FAL_KEY: "person", PEXELS_API_KEY: "file" });
  });
});

it("the gateway tells of the same keys from that file as the studio reads there", () => {
  expect([...ENV_FILE_KEY_NAMES].sort()).toEqual(TAKEN.filter((name) => !name.startsWith("AVG_") || name === "AVG_CODEX_TOKEN").sort());
});

it("nothing of the studio reads one of these names from the process's environment by itself", () => {
  const names = [...TAKEN, "ELEVENLABS_KEY_NAME"].join("|");
  const direct = new RegExp(`process\\.env(?:\\.(?:${names})\\b|\\[["'\`]?(?:${names})\\b)`);
  const code = ["src", "mcp", "cli", "extensions"].flatMap((dir) => readdirSync(join(here, "..", dir)).filter((file) => /\.(ts|mjs)$/.test(file)).map((file) => join(here, "..", dir, file)));
  expect(code.filter((file) => direct.test(readFileSync(file, "utf-8")))).toEqual([]);
  // A render's settings are handed to it, by each tool that starts one.
  const renders = code.flatMap((file) => [...readFileSync(file, "utf-8").matchAll(/\brenderEpisode\((?!options|episodeDir)[^{]*\{[^{}]*/g)].map((m) => m[0]));
  expect(renders.length).toBeGreaterThan(1);
  for (const one of renders) expect(one).toMatch(/\benv\b/);
});

const found = await promisify(execFile)(process.env.AV_TEST_BUN ?? "bun", ["-e", "console.log(process.execPath)"], { cwd: tmpdir() }).then((r) => r.stdout.trim(), () => null);
it.each(["node", "bun"])("%s: a library's .env gives a program of the engine's every one of them", async (runtime) => {
  if (runtime === "bun" && !found) return;
  const { ownRuntime } = await import("@av/start-environment/runtime");
  const cwd = mkdtempSync(join(root, `${runtime}-`));
  writeFileSync(join(cwd, ".env"), FILE_NAMES.map(([name]) => `${name}=made-up\n`).join(""));
  const program = join(cwd, "..", `${runtime}-asks.mjs`);
  writeFileSync(program, `
    if (!process.versions.bun) (await import(${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href)})).register({ tsconfig: false });
    const { studioEnvironment } = await import(${JSON.stringify(new URL("../src/config.ts", import.meta.url).href)});
    const got = await studioEnvironment();
    console.log(JSON.stringify(${JSON.stringify(TAKEN)}.filter((name) => got[name] === "made-up")));`);
  const { command, args } = ownRuntime([program], runtime === "bun" ? { command: found!, isBun: true } : { command: process.execPath, isBun: false });
  const { stdout } = await promisify(execFile)(command, args, { cwd, env: { PATH: process.env.PATH, HOME: cwd } });
  expect(JSON.parse(stdout)).toEqual(TAKEN);
}, 60_000);
