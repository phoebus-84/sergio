// The tools and the gateway say the same of a key that has two names, however
// each name is set: in the environment or in the .env, to a key, to nothing,
// or not at all (#238). GET /api/keys tells a person which key is used.
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEnv, studioEnvironment } from "../../agent/src/config.js";
import { listProviderKeys } from "../src/health/provider-keys.js";

const dir = mkdtempSync(join(tmpdir(), "keys-agree-"));
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Each pair, as the tools take the key. */
const PAIRS: [string, string, () => Promise<string | undefined>][] = [
  ["FAL_KEY", "FAL_API_KEY", async () => (await readEnv()).FAL_KEY],
  ["FREESOUND_API_KEY", "FREESOUND_API_TOKEN", async () => (await readEnv()).FREESOUND_API_KEY],
  // as @av/machines reads them
  ["Runpod_Api_Key", "RUNPOD_API_KEY", async () => { const env = await studioEnvironment(); return env.Runpod_Api_Key || env.RUNPOD_API_KEY; }],
];
const STATES = [undefined, "", "a key"];

it.each(PAIRS)("%s and %s: in all 81 ways they may be set, the tools have a key when the gateway says so, from where it says", async (first, second, taken) => {
  const disagree: unknown[] = [];
  let ways = 0;
  for (const env1 of STATES) for (const env2 of STATES) for (const file1 of STATES) for (const file2 of STATES) {
    ways += 1;
    const envFile = join(dir, "keys.env");
    writeFileSync(envFile, [[first, file1], [second, file2]].flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value && "env-file"}\n`])).join(""));
    vi.stubEnv("SERGIO_ENV_FILE", envFile);
    vi.stubEnv(first, env1 && "environment");
    vi.stubEnv(second, env2 && "environment");
    const said = listProviderKeys(process.env, envFile).keys.filter(({ name, set }) => set && (name === first || name === second)).map(({ source }) => source);
    const tools = (await taken()) || null;
    if (tools !== (said[0] ?? null)) disagree.push({ env1, env2, file1, file2, tools, said });
  }
  expect(ways).toBe(81);
  expect(disagree).toEqual([]);
});

