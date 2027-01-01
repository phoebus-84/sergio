// ---------------------------------------------------------------------------
// A folder that cannot be looked in may hold a unit under way (ADR-0141)
// ---------------------------------------------------------------------------
// The disk's refusal is a stand-in's: whoever runs the tests may be let in anywhere.
// ---------------------------------------------------------------------------

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const readdirSync = ((at: string, ...rest: []) => {
    if (String(at).endsWith("locked")) throw Object.assign(new Error("not let in"), { code: "EACCES" });
    return fs.readdirSync(at, ...rest);
  }) as typeof fs.readdirSync;
  return { ...fs, readdirSync, default: { ...fs, readdirSync } };
});

it("is not the agent's to move, nor what it is in", async () => {
  const { whoIsAskedLess } = await import("../../../src/pipeline/who-decides.js");
  const root = mkdtempSync(join(tmpdir(), "who-locked-"));
  try {
    for (const folder of ["a-channel/drafts/locked", "a-channel/notes/open"]) mkdirSync(join(root, folder), { recursive: true });
    const moved = (from: string) => whoIsAskedLess(root, (file) => file, { op: { taken: join(root, from), put: null } });
    for (const from of ["a-channel/drafts/locked", "a-channel/drafts"]) expect(moved(from), from).toMatchObject({ unit: "a-channel/drafts/locked", held: { record: false, unread: true } });
    expect(moved("a-channel/notes")).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
