// A series' file that others change each time it is read (ADR-0082): the change
// is given up, and said to be one to ask again.

import { expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ times: 0 }));
vi.mock("@studio/contracts/src/file-history.mjs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeFiles: async () => { asked.times += 1; return { outcome: "stale", path: "series.json", stale: { message: "moved on", currentRevision: null } }; },
}));

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeSeriesManifest } from "../src/index.js";

it("is asked twenty times, then refused as busy, and nothing is written", async () => {
  const root = mkdtempSync(join(tmpdir(), "series-busy-"));
  try {
    const file = join(root, "c", "series", "s", "series.json");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{}\n");
    await expect(changeSeriesManifest({ root, origin: "human" }, { channel: "c", series: "s" }, { approach: { direction: "Slow." } }))
      .rejects.toMatchObject({ code: "not-written", refusal: { outcome: "busy", path: "series.json" } });
    expect(asked.times).toBe(20);
    expect(readFileSync(file, "utf-8")).toBe("{}\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
