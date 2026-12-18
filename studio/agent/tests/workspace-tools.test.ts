import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerWorkspaceTools } from "../src/workspace-tools.js";

/**
 * The workspace tools read the library through the gateway. A refusal of the
 * gateway is said to the producer with its code and its message (ADR-0079):
 * it was "Gateway 404: Not Found", which says nothing of what is missing.
 */
describe("workspace tools: a refusal of the gateway", () => {
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "workspace-tools-"));
    vi.stubEnv("SERGIO_ENV_FILE", join(scratch, "no.env"));
    vi.stubEnv("AVG_LIBRARY_ROOT", scratch);
    vi.stubEnv("AVG_GATEWAY_URL", "http://gateway.test");
    vi.stubEnv("AVG_GATEWAY_TOKEN", "test-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("names its code and says the gateway's message", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({
        error: "SERIES_NOT_FOUND",
        message: "There is no series gone in the channel kitchen.",
        correlationId: "c-1",
        details: { level: "series", unit: "kitchen/gone" },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const registerTool = vi.fn();
    registerWorkspaceTools({ registerTool } as never);
    const tool = registerTool.mock.calls.map((call: any) => call[0]).find((t: any) => t.name === "pva_episodes");

    const result = await tool.execute("call-1", { channel: "kitchen", series: "gone" }, undefined, vi.fn(), undefined);

    expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe("/api/channels/kitchen/series/gone/episodes");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Failed to list episodes: Gateway 404 SERIES_NOT_FOUND: There is no series gone in the channel kitchen.");
  });
});
