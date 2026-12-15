// pva_health's answer: the services, and the providers' keys by name (#238).
//
// The keys come from the gateway's GET /api/keys: which are set, never a
// value, and never a claim that a provider takes one. /health no longer asks
// fal, and pva_health does not either. Nothing here reaches a network: fetch
// is a stand-in.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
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

beforeEach(async () => {
  library = await mkdtemp(join(tmpdir(), "agent-service-health-"));
  config = {
    libraryRoot: library, gatewayUrl: GATEWAY, gatewayToken: "a-gateway-token", falKeyRef: "",
    ttsWorkerUrl: "http://127.0.0.1:5197", graphicsRendererPath: "", ffmpegComposerPath: "", resolved: true, diagnostics: [],
  };
  asked.length = 0;
  keysAnswer = () => Response.json(KEYS);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization");
    asked.push({ url: String(url), auth });
    if (url === `${GATEWAY}/health`) return Response.json({ status: "ready" });
    if (url === `${GATEWAY}/`) return Response.json({ libraryRoots: [library] });
    if (url === `${GATEWAY}/api/keys`) return keysAnswer();
    if (url.startsWith("http://127.0.0.1:5197")) return Response.json({ model: "none" });
    throw new Error(`not a request this test expects: ${url}`);
  }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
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
