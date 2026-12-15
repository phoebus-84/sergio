// pva_gather_context's staleness comes from the unit's status (#212). It
// asked a staleness route that always answered that nothing was stale, so
// the summary said "No stale artifacts" whatever the stages were. That route
// is gone; the stages status reports stale are counted, and named.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatherContext } from "../src/context.js";

const GATEWAY = "http://127.0.0.1:5198";
let library: string;
let asked: string[];

beforeEach(() => {
  library = mkdtempSync(join(tmpdir(), "context-staleness-"));
  vi.stubEnv("AVG_LIBRARY_ROOT", library);
  vi.stubEnv("AVG_GATEWAY_URL", GATEWAY);
  vi.stubEnv("AVG_GATEWAY_TOKEN", "a-gateway-token");
  asked = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    asked.push(String(url));
    if (String(url).endsWith("/status")) {
      return Response.json({ ok: true, data: { pipeline: "narrated", source: "journal", stages: [
        { stageId: "script", name: "Script", status: "completed", state: "completed", dependsOn: [] },
        { stageId: "narration", name: "Narration", status: "completed", state: "stale", stateReason: "script re-ran", dependsOn: ["script"] },
      ] } });
    }
    return Response.json({ error: "NOT_FOUND" }, { status: 404 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(library, { recursive: true, force: true });
});

describe("gatherContext's staleness (#212)", () => {
  it("counts and names the stages the unit's status says are stale", async () => {
    const context = await gatherContext("chan", "ser", "ep1");
    expect(context.data.staleness).toEqual({ staleCount: 1, stale: ["narration"] });
    expect(context.summary).toContain("⚠️ 1 stale stage(s): narration");
    expect(asked.some((url) => url.endsWith("/staleness"))).toBe(false);
    expect(asked).toContain(`${GATEWAY}/api/channels/chan/series/ser/episodes/ep1/status`);
  });
});
