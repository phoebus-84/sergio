import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { whyNotKept } from "../../src/lib/kept-version.ts";

describe("why a saved version is not there", () => {
  it("says that its space was freed, and when", () => {
    const droppedAt = "2026-12-23T12:00:00.000Z";
    expect(whyNotKept({ revision: "0123456789abcdef", droppedAt })).toBe(`No longer kept: dropped to free space on ${new Date(droppedAt).toLocaleDateString()}.`);
    expect(whyNotKept({ revision: "0123456789abcdef", droppedAt: "never" })).toBe("No longer kept: dropped to free space.");
  });

  it("says too large only of one that was, and of another that its copy is gone", () => {
    expect(whyNotKept({ revision: "size-9000000" })).toMatch(/^Too large/);
    expect(whyNotKept({ revision: "0123456789abcdef" })).toBe("No longer kept: its copy is gone.");
  });

  it("is what both lists of versions show, and neither says a reason of its own", () => {
    for (const file of ["inspector/VersionsPanel.svelte", "workspace/FileViewer.svelte"]) {
      const source = readFileSync(new URL(`../../src/components/${file}`, import.meta.url), "utf-8");
      expect(source, file).toContain("whyNotKept(rev)");
      expect(source, file).not.toMatch(/too large/i);
    }
  });
});
