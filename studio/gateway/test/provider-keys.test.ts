// The providers' keys: /health sends none anywhere, a route lists the names
// the engine reads, and a route of its own asks a provider whether it
// accepts its key, keeping the answer for a while (#238).
//
// /health is public, and asked fal with FAL_KEY at every call: anything that
// reached the port made the gateway send the key, as often as it asked. No
// route said which keys the engine reads. No provider is called here: fal is
// a function the gateway is given.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { PROVIDER_KEY_NAMES } from "@studio/contracts/src/provider-keys.mjs";
import { validateGatewayInfo } from "@studio/contracts/src/gateway-info.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { KEY_CHECK_KEPT_MS, createKeyChecker, withoutKey } from "../src/health/provider-keys.js";

const FAL_VALUE = "fal-test-key-0123456789";

let dir: string;
let gateway: GatewayInstance;
let auth: Record<string, string>;
let clock = Date.parse("2026-12-15T10:00:00.000Z");
/** What fal is asked, and how it answers. */
const asked: { url: string; init: RequestInit | undefined }[] = [];
let answer: () => Promise<Response> = async () => new Response("{}", { status: 422 });
/** The .env the agent reads keys from (SERGIO_ENV_FILE): none unless a test writes it. */
let envFile: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-provider-keys-"));
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(dir, "library"), { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.libraryRoots = [join(dir, "library")];
  gateway = await createGateway(config, resolveToken(config.token), undefined, {
    keys: {
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        asked.push({ url: String(url), init });
        return answer();
      }) as typeof fetch,
      now: () => clock,
      envFile: () => envFile,
    },
  });
  auth = { authorization: `Bearer ${gateway.token}` };
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  envFile = join(dir, "no.env");
  asked.length = 0;
  answer = async () => new Response("{}", { status: 422 });
  vi.stubEnv("FAL_KEY", FAL_VALUE);
  vi.stubEnv("FAL_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubEnv("FAL_KEY", "");
});

const check = (provider: string, headers = auth) => gateway.app.inject({ method: "POST", url: `/api/keys/${provider}/check`, headers });

describe("GET /health (#238)", () => {
  it("sends the key nowhere, however often it is asked", async () => {
    const sent = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("fal")) return new Response("{}", { status: 422 });
      throw new Error("connect ECONNREFUSED");
    });
    vi.stubGlobal("fetch", sent);
    for (let i = 0; i < 3; i++) expect((await gateway.app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    const toFal = [...sent.mock.calls, ...asked.map((a) => [a.url])].filter(([url]) => String(url).includes("fal"));
    expect(toFal).toEqual([]);
  });

  it("says the key is set, not that fal accepts it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("connect ECONNREFUSED"); }));
    // A read with the token has it asked, behind the answer.
    const read = async () => (await gateway.app.inject({ method: "GET", url: "/health", headers: auth })).json();
    let health = await read();
    while (health.adapter.askedAt === null) { await new Promise((resolve) => setTimeout(resolve, 10)); health = await read(); }
    expect(validateGatewayInfo("HealthReport", health)).toEqual([]);
    expect(health.adapter.detail).toContain("fal: unknown (FAL_KEY set; not checked here: POST /api/keys/fal/check)");
    expect(JSON.stringify(health)).not.toContain(FAL_VALUE);
  });
});

describe("GET /api/keys (#238)", () => {
  it("lists every key the engine reads, by name, with whether it is set, as its schema says", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    const res = await gateway.app.inject({ method: "GET", url: "/api/keys", headers: auth });
    expect(res.statusCode).toBe(200);
    const listed = res.json();
    expect(validateGatewayInfo("ProviderKeys", listed)).toEqual([]);
    expect(listed.keys.map((k: { name: string }) => k.name)).toEqual([...PROVIDER_KEY_NAMES]);
    const byName = Object.fromEntries(listed.keys.map((k: { name: string }) => [k.name, k]));
    expect(byName.FAL_KEY).toMatchObject({ provider: "fal", set: true, checkable: true });
    expect(byName.ELEVENLABS_API_KEY).toMatchObject({ provider: "elevenlabs", set: false, checkable: false });
  });

  it("never says a value, a part or a length of one", async () => {
    const text = (await gateway.app.inject({ method: "GET", url: "/api/keys", headers: auth })).body;
    expect(text).not.toContain(FAL_VALUE);
    expect(text).not.toContain(FAL_VALUE.slice(0, 6));
    expect(text).not.toContain(FAL_VALUE.slice(-4));
    expect(text).not.toMatch(new RegExp(`\\b${FAL_VALUE.length}\\b`));
  });

  it("needs the token", async () => {
    expect((await gateway.app.inject({ method: "GET", url: "/api/keys" })).statusCode).toBe(401);
  });
});

describe("POST /api/keys/:provider/check (#238)", () => {
  it("does not follow a redirect with the key, which then says nothing of it", async () => {
    answer = async () => new Response(null, { status: 307, headers: { location: "https://elsewhere.example/" } });
    expect((await check("fal")).json()).toMatchObject({ result: "unreachable", detail: expect.stringContaining("307") });
    expect(asked.map(({ init }) => init?.redirect)).toEqual(["manual"]);
  });

  it("asks fal with an empty input, so nothing is generated, and says it accepts the key", async () => {
    const res = await check("fal");
    expect(res.statusCode).toBe(200);
    const result = res.json();
    expect(validateGatewayInfo("ProviderKeyCheck", result)).toEqual([]);
    expect(result).toMatchObject({ provider: "fal", key: "FAL_KEY", result: "accepted", checkedAt: "2026-12-15T10:00:00.000Z" });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe("https://fal.run/fal-ai/flux/dev");
    expect(asked[0]!.init?.body).toBe("{}");
    expect(res.body).not.toContain(FAL_VALUE);
  });

  it("keeps a result for a while, and answers it again without asking", async () => {
    clock += KEY_CHECK_KEPT_MS * 2;
    const first = (await check("fal")).json();
    expect(asked).toHaveLength(1);
    expect(first.keptUntil).toBe(new Date(clock + KEY_CHECK_KEPT_MS).toISOString());
    clock += KEY_CHECK_KEPT_MS - 1000;
    const again = (await check("fal")).json();
    expect(asked).toHaveLength(1);
    expect(again).toEqual(first);
    clock += 2000;
    await check("fal");
    expect(asked).toHaveLength(2);
  });

  it("does not answer a changed key from the old key's result", async () => {
    clock += KEY_CHECK_KEPT_MS * 2;
    await check("fal");
    expect(asked).toHaveLength(1);
    vi.stubEnv("FAL_KEY", "fal-another-key");
    answer = async () => new Response("{}", { status: 401 });
    const result = (await check("fal")).json();
    expect(asked).toHaveLength(2);
    expect(result.result).toBe("refused");
  });

  it.each([
    [401, {}, "refused", "fal does not know the key"],
    [403, { detail: "User is locked. Reason: TOP_UP." }, "account", "User is locked. Reason: TOP_UP."],
    [402, {}, "account", "fal knows the key, but its account is locked or has no balance"],
  ])("fal answering %i reads as %s", async (status, body, expected, detail) => {
    clock += KEY_CHECK_KEPT_MS * 2;
    answer = async () => new Response(JSON.stringify(body), { status });
    const result = (await check("fal")).json();
    expect(validateGatewayInfo("ProviderKeyCheck", result)).toEqual([]);
    expect(result).toMatchObject({ result: expected, detail });
  });

  it("an answer that says nothing of the key, or none, is not kept", async () => {
    clock += KEY_CHECK_KEPT_MS * 2;
    answer = async () => new Response("{}", { status: 500 });
    expect((await check("fal")).json()).toMatchObject({ result: "unreachable", keptUntil: null });
    answer = async () => { throw new Error("connect ETIMEDOUT"); };
    expect((await check("fal")).json()).toMatchObject({ result: "unreachable", detail: "fal did not answer: connect ETIMEDOUT", keptUntil: null });
    expect(asked).toHaveLength(2);
  });

  it("with no key, asks nothing", async () => {
    vi.stubEnv("FAL_KEY", "");
    const result = (await check("fal")).json();
    expect(result).toMatchObject({ key: null, result: "unset", checkedAt: null, keptUntil: null });
    expect(asked).toEqual([]);
  });

  it("checks FAL_API_KEY when FAL_KEY is not set, as the fal client reads it", async () => {
    clock += KEY_CHECK_KEPT_MS * 2;
    vi.stubEnv("FAL_KEY", "");
    vi.stubEnv("FAL_API_KEY", "fal-other-name");
    expect((await check("fal")).json()).toMatchObject({ key: "FAL_API_KEY", result: "accepted" });
  });

  it("a provider with no request that checks a key without work is said uncheckable, and nothing is sent", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", "an-elevenlabs-key");
    const result = (await check("elevenlabs")).json();
    expect(validateGatewayInfo("ProviderKeyCheck", result)).toEqual([]);
    expect(result).toMatchObject({ provider: "elevenlabs", key: null, result: "uncheckable", checkedAt: null });
    expect(asked).toEqual([]);
  });

  it("a provider of no key the engine reads is 404, and the route needs the token", async () => {
    expect((await check("nobody")).statusCode).toBe(404);
    expect((await check("fal", {})).statusCode).toBe(401);
    expect(asked).toEqual([]);
  });
});

describe("the keys the agent reads from its .env (#238)", () => {
  // The agent reads every key but the harness's from the .env
  // SERGIO_ENV_FILE names (the checkout's), not only from its environment:
  // a key set only there was listed "not set" though the agent had it.
  const FILE_FAL = "fal-from-the-file-9876";
  async function writeEnvFile(text: string) {
    envFile = join(dir, "agent.env");
    await writeFile(envFile, text);
  }

  it("lists a key set only in that file as set, from the file, as the agent reads it", async () => {
    vi.stubEnv("FAL_KEY", undefined);
    vi.stubEnv("MAPILLARY_TOKEN", undefined);
    vi.stubEnv("ELEVENLABS_API_KEY", undefined);
    vi.stubEnv("OPENAI_API_KEY", undefined);
    await writeEnvFile(`# keys\nexport FAL_KEY="${FILE_FAL}"\nMAPILLARY_TOKEN='m-123'\nELEVENLABS_API_KEY=e-456\nOPENAI_API_KEY=o-789\n`);
    const res = await gateway.app.inject({ method: "GET", url: "/api/keys", headers: auth });
    const listed = res.json();
    expect(validateGatewayInfo("ProviderKeys", listed)).toEqual([]);
    const byName = Object.fromEntries(listed.keys.map((k: { name: string }) => [k.name, k]));
    expect(byName.FAL_KEY).toMatchObject({ set: true, source: "env-file" });
    expect(byName.MAPILLARY_TOKEN).toMatchObject({ set: true, source: "env-file" });
    expect(byName.ELEVENLABS_API_KEY).toMatchObject({ set: true, source: "env-file" });
    // The harness's keys are its own: the agent's tools take none from that file.
    expect(byName.OPENAI_API_KEY).toMatchObject({ set: false, source: null });
    for (const part of [FILE_FAL, "m-123", "e-456", "o-789", String(FILE_FAL.length)]) expect(res.body).not.toContain(part);
  });

  it("a key set in the environment is the environment's, as the agent reads it first; set empty there, the agent has none", async () => {
    await writeEnvFile(`FAL_KEY=${FILE_FAL}\n`);
    const fal = async () => (await gateway.app.inject({ method: "GET", url: "/api/keys", headers: auth })).json().keys.find((k: { name: string }) => k.name === "FAL_KEY");
    expect(await fal()).toMatchObject({ set: true, source: "environment" });
    vi.stubEnv("FAL_KEY", "");
    expect(await fal()).toMatchObject({ set: false, source: null });
  });

  it("checks the key the agent will use: the file's, when the environment has none", async () => {
    clock += KEY_CHECK_KEPT_MS * 2;
    vi.stubEnv("FAL_KEY", undefined);
    await writeEnvFile(`FAL_KEY="${FILE_FAL}"\n`);
    const res = await check("fal");
    expect(res.json()).toMatchObject({ key: "FAL_KEY", result: "accepted" });
    expect(new Headers(asked[0]!.init?.headers).get("authorization")).toBe(`Key ${FILE_FAL}`);
    expect(res.body).not.toContain(FILE_FAL);
  });
});

describe("the list of keys cannot go stale (#238)", () => {
  // The engine's code, where a key is read: every name of a key, a token or
  // a secret that the code names is one PROVIDER_KEYS lists, or one of the
  // engine's own credentials.
  const ROOT = resolve(__dirname, "../../..");
  const SOURCES = ["studio", "packages"];
  // The engine's own credentials: the gateway's token, under the name the
  // web studio's dev server reads it.
  const OWN = new Set(["AVG_GATEWAY_TOKEN", "VITE_GATEWAY_TOKEN"]);
  // Names of the shape that are no variable read: the jobs package's
  // pattern of a variable's name, and the YAML parser's code for a key of a
  // mapping said twice.
  const NOT_READ = new Set(["ENV_KEY", "DUPLICATE_KEY"]);
  const NAME = /\b([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*_(?:KEY|TOKEN|SECRET|CLIENT_ID))\b/gi;

  async function sources(dirPath: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dirPath, { withFileTypes: true })) {
      if (["node_modules", "dist", "test", "tests", "fixtures", "bindings", ".test-tmp", "e2e"].includes(entry.name) || entry.name.startsWith(".")) continue;
      const full = join(dirPath, entry.name);
      if (entry.isDirectory()) out.push(...(await sources(full)));
      else if (/\.(ts|mts|mjs|js|py)$/.test(entry.name) && !/\.(test|spec|d)\.[mc]?[jt]s$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  it("every key the engine's code reads is in the list", async () => {
    const read = new Map<string, string>();
    for (const top of SOURCES) {
      for (const file of await sources(join(ROOT, top))) {
        if ((await stat(file)).size > 2_000_000) continue;
        const text = await readFile(file, "utf-8");
        // Only where the environment is read, or a name is given as one to read.
        for (const line of text.split("\n")) {
          if (!/process\.env|env\[|env\.|getenv|environ|KEY_NAMES|_ENV_KEYS|"[A-Za-z_]+_(?:KEY|TOKEN|SECRET|CLIENT_ID)"/i.test(line)) continue;
          for (const [, name] of line.matchAll(NAME)) {
            if (!/^[A-Z]/.test(name!) || /_ENV_KEYS$|^[A-Z]+_KEY_NAME$/.test(name!)) continue;
            if (!read.has(name!)) read.set(name!, relative(ROOT, file));
          }
        }
      }
    }
    const missing = [...read].filter(([name]) => !PROVIDER_KEY_NAMES.includes(name) && !OWN.has(name) && !NOT_READ.has(name));
    expect(missing).toEqual([]);
    // The scan sees what it should: the names read in the agent and the packages.
    for (const name of ["FAL_KEY", "FAL_API_KEY", "ELEVENLABS_API_KEY", "MAPILLARY_TOKEN", "RUNPOD_API_KEY", "Runpod_Api_Key", "AVG_CODEX_TOKEN"]) {
      expect(read.has(name), name).toBe(true);
    }
  });
});

it("says a key cannot be sent, and nothing of it", async () => {
  const key = "a-key-of\nsomebody";
  const asked: unknown[] = [];
  const check = createKeyChecker({ env: { FAL_KEY: key }, fetch: (async (url: string, init: RequestInit) => { asked.push(url); new Headers(init.headers); return new Response("{}"); }) as typeof fetch });
  const answer = await check("fal");
  expect(answer).toMatchObject({ provider: "fal", key: "FAL_KEY", result: "unreachable", keptUntil: null });
  expect(JSON.stringify(answer)).not.toMatch(/a-key-of|somebody/);
  expect(asked).toEqual([]);
});

it("says nothing of the key, whatever the provider or the request says of it, now or kept", async () => {
  const key = "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9:00112233445566778899aabbccddeeff";
  const forms = [key, key.slice(0, 20), key.slice(-14), key.split(":")[1]!, encodeURIComponent(key), key.toUpperCase(), Buffer.from(key).toString("base64"), Buffer.from(`Key ${key}`).toString("base64")];
  for (const form of forms) {
    for (const answer of [
      async () => new Response(JSON.stringify({ detail: `User of ${form} is locked. Exhausted balance.` }), { status: 403 }),
      async () => new Response(JSON.stringify({ detail: `${"x ".repeat(140)}${form}` }), { status: 402 }),
      async () => { throw new Error(`connect failed for "${form}"`); },
    ]) {
      const check = createKeyChecker({ env: { FAL_KEY: key }, fetch: answer as typeof fetch });
      for (const said of [await check("fal"), await check("fal")]) {
        for (let i = 0; i + 8 <= form.length; i++) expect(said.detail, form).not.toContain(form.slice(i, i + 8));
      }
    }
  }
  expect(withoutKey("User is locked. Exhausted balance.", key)).toBe("User is locked. Exhausted balance.");
  // Letters that are two in lower case, before the key and in it.
  expect(withoutKey(`${"İ".repeat(12)} ${key} is locked`, key)).toBe(`${"İ".repeat(12)} [REDACTED] is locked`);
  expect(withoutKey("the key abc is not known", "abc")).toBe("the key [REDACTED] is not known");
});
