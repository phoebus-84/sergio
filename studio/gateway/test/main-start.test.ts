// What the gateway's own start does beside starting it: a test's gateway does none of it.

import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const done: string[] = [];
vi.mock("../src/server.js", () => ({
  createGateway: async () => ({ start: async () => { done.push("started"); return "http://127.0.0.1:1"; }, previews: { sweep: async () => { done.push("swept"); } } }),
}));
const { main } = await import("../src/main.js");

const dir = mkdtempSync(join(tmpdir(), "gw-main-"));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("holds the previews an engine kept before to their bounds, once it has started", async () => {
  const listening = (["SIGINT", "SIGTERM"] as const).map((signal) => [signal, process.listeners(signal)] as const);
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const config = join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ libraryRoots: [dir], token: { preShared: "a-token-for-tests-of-some-length" } }));
    await main(config, { relativeTo: dir });
    expect(done).toEqual(["started", "swept"]);
  } finally {
    said.mockRestore();
    for (const [signal, before] of listening) for (const one of process.listeners(signal)) if (!before.includes(one)) process.removeListener(signal, one);
  }
});
