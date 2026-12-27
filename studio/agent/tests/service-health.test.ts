// pva_health's answer: the services, and the providers' keys by name (#238).
//
// The keys come from the gateway's GET /api/keys: which are set, never a
// value, and never a claim that a provider takes one. /health no longer asks
// fal, and pva_health does not either. Nothing here reaches a network: fetch
// is a stand-in.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkServiceHealth, type StudioConfig } from "../src/config.js";

const GATEWAY = "http://127.0.0.1:5198";
const KEYS = {
  keys: [
    { name: "FAL_KEY", provider: "fal", purpose: "Images", set: true, source: "env-file", checkable: true },
    { name: "ELEVENLABS_API_KEY", provider: "elevenlabs", purpose: "Speech", set: false, source: null, checkable: false },
  ],
};

let library: string;
let config: StudioConfig;
const asked: { url: string; auth: string | null }[] = [];
let keysAnswer: () => Response;
let rootAnswer: () => Response;
let healthAnswer: () => Response;

beforeEach(async () => {
  library = await mkdtemp(join(tmpdir(), "agent-service-health-"));
  config = {
    libraryRoot: library, gatewayUrl: GATEWAY, gatewayToken: "a-gateway-token", falKeyRef: "",
    ttsWorkerUrl: "http://127.0.0.1:5197", graphicsRendererPath: "", ffmpegComposerPath: "", resolved: true, diagnostics: [],
  };
  asked.length = 0;
  keysAnswer = () => Response.json(KEYS);
  rootAnswer = () => Response.json({ libraryRoots: [library] });
  healthAnswer = () => Response.json({ status: "ready" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization");
    asked.push({ url: String(url), auth });
    if (url === `${GATEWAY}/health`) return healthAnswer();
    if (url === `${GATEWAY}/`) return rootAnswer();
    if (url === `${GATEWAY}/api/keys`) return keysAnswer();
    if (url.startsWith("http://127.0.0.1:5197")) return Response.json({ model: "none" });
    throw new Error(`not a request this test expects: ${url}`);
  }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(library, { recursive: true, force: true });
});

describe("pva_health's keys (#238)", () => {
  it("lists the keys the gateway reports, by name and whether each is set, asked with the token", async () => {
    const report = await checkServiceHealth(config);
    expect(report.keys).toEqual({
      listed: [
        { name: "FAL_KEY", provider: "fal", set: true, source: "env-file" },
        { name: "ELEVENLABS_API_KEY", provider: "elevenlabs", set: false, source: null },
      ],
      note: expect.stringContaining("not that the provider takes it"),
    });
    expect(asked.find((a) => a.url === `${GATEWAY}/api/keys`)?.auth).toBe("Bearer a-gateway-token");
  });

  it("an unset key does not make the studio unhealthy", async () => {
    const report = await checkServiceHealth(config);
    expect(report.healthy).toBe(true);
  });

  it("asks no provider, and never says a key works", async () => {
    const report = await checkServiceHealth(config);
    expect(asked.filter((a) => !a.url.startsWith(GATEWAY) && !a.url.startsWith("http://127.0.0.1:5197"))).toEqual([]);
    expect(asked.some((a) => a.url.includes("/check"))).toBe(false);
    expect(JSON.stringify(report)).not.toMatch(/accepted|works|valid/i);
  });

  it("a gateway that cannot list them says so, and stays healthy", async () => {
    keysAnswer = () => Response.json({ error: "UNAUTHORIZED" }, { status: 401 });
    const report = await checkServiceHealth(config);
    expect(report.keys).toEqual({ listed: [], note: "The gateway did not list the keys: HTTP 401" });
    expect(report.healthy).toBe(true);
  });
});

describe("whether the gateway serves this library (#118)", () => {
  const visibility = async () => (await checkServiceHealth(config)).health["library-visibility"];
  const refuses = (status: number) => () => Response.json({ error: "UNAUTHORIZED", message: "no" }, { status });

  beforeEach(() => {
    // The token's places, all this test's own: no .env or environment of the machine is read.
    vi.stubEnv("SERGIO_ENV_FILE", join(library, "keys.env"));
    vi.stubEnv("AVG_GATEWAY_TOKEN", undefined);
  });

  it.each([401, 403])("a refused token (%i) is said as refused, never as a gateway with no library", async (status) => {
    rootAnswer = refuses(status);
    const said = await visibility();
    expect(said?.available).toBe(false);
    expect(said?.message).toContain(`refused the agent's token (${status})`);
    expect(said?.message).not.toContain("no library roots");
    expect(said?.message).not.toContain("a-gateway-token");
  });

  it("a refused token is said with where it was read from, the environment first, and what to do", async () => {
    rootAnswer = refuses(401);
    expect((await visibility())?.message).toMatch(/token from \.gateway-token .*Put the gateway's token/);

    await writeFile(join(library, "keys.env"), "AVG_GATEWAY_TOKEN=a-gateway-token\n");
    expect((await visibility())?.message).toMatch(/AVG_GATEWAY_TOKEN from the file SERGIO_ENV_FILE names .*Put the gateway's token/);

    vi.stubEnv("AVG_GATEWAY_TOKEN", "a-gateway-token");
    expect((await visibility())?.message).toMatch(/AVG_GATEWAY_TOKEN from the environment .*Put the gateway's token/);
  });

  it("no token at all is said as such when the gateway asks for one", async () => {
    config.gatewayToken = "";
    rootAnswer = refuses(401);
    expect((await visibility())?.message).toMatch(/asks for a token and the agent has none \(401\).*AVG_GATEWAY_TOKEN/);
  });

  it("any other answer is said by its status", async () => {
    rootAnswer = refuses(500);
    const said = await visibility();
    expect(said?.message).toContain("HTTP 500");
    expect(said?.message).not.toContain("no library roots");
  });

  it("a gateway that serves no library says so, with what to do", async () => {
    rootAnswer = () => Response.json({ libraryRoots: [] });
    expect((await visibility())?.message).toMatch(/no library roots.*AVG_LIBRARY_ROOT/);
  });

  it("a gateway that does not answer is said unreachable, with what to do, and its library is not judged", async () => {
    healthAnswer = () => { throw new TypeError("fetch failed"); };
    const { health } = await checkServiceHealth(config);
    expect(health["gateway"]).toMatchObject({ available: false, message: expect.stringMatching(/^Unreachable at http:\/\/127\.0\.0\.1:5198: start the gateway/) });
    expect(health["library-visibility"]).toBeUndefined();
  });

  it("a gateway that stops answering between the two questions is not said to have no library", async () => {
    rootAnswer = () => { throw new TypeError("fetch failed"); };
    expect((await visibility())?.message).toMatch(/stopped answering/);
  });

  it("a name the gateway does not answer under is said as such, never as a refused token", async () => {
    const refused = () => Response.json({ error: "FORBIDDEN", message: "no", correlationId: "c", details: { reason: "UNKNOWN_HOST" } }, { status: 403 });
    rootAnswer = refused;
    expect((await visibility())?.message).toMatch(/does not answer under the name.*allowedHosts/);
    expect((await visibility())?.message).not.toMatch(/token/);
    healthAnswer = refused;
    expect((await checkServiceHealth(config)).health["gateway"]).toMatchObject({ available: false, message: expect.stringMatching(/does not answer under the name/) });
  });

  it("an address that carries a secret is said without it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    for (const address of ["http://127.0.0.1:5198/?token=a-secret", "http://127.0.0.1:5198#a-secret", "http://ana:a-secret@127.0.0.1:5198/?token=a-secret&x=y@z"]) {
      config.gatewayUrl = address;
      expect(JSON.stringify(await checkServiceHealth(config)), address).not.toMatch(/a-secret|ana/);
    }
  });
});
