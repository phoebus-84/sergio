/**
 * The tools that write in the unit past its history (`WRITES_UNJOURNALED`),
 * run while the agent's turn is open on it (ADR-0090): for a person, what they
 * write is not the agent's at the turn's end; for the agent, it is. Against
 * faked services, with no network.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMapillary, type MapillaryImage } from "@av/archive-media";
import { parseJournal } from "@studio/contracts/src/journal.mjs";
import { reconcileTurn, requestLedger, takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { withLedger } from "@studio/contracts/src/write-ledger.mjs";
import { registerBlenderTools } from "../src/blender-tools.js";
import { registerMapillaryTools } from "../src/mapillary-tools.js";

// Which tool answers a capability is written by `npm run compose`, which a test does not wait for.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = ((...args: Parameters<typeof actual.readFile>) => String(args[0]).endsWith("/composed.json")
    ? Promise.resolve(JSON.stringify({ capabilities: { "scene.create": { provider: "blender" } } }))
    : actual.readFile(...args)) as typeof actual.readFile;
  return { ...actual, readFile };
});

const UNIT = { channel: "sample", series: "poetry", episode: "morning" };
const IMAGES = Array.from({ length: 3 }, (_, k): MapillaryImage => ({
  id: String(100 + k), sequence: "s2", captured_at: Date.UTC(2020, 0, 1) + k * 1000,
  computed_geometry: { coordinates: [12.5, 41.9 + k * 0.00009] }, computed_compass_angle: 0, is_pano: false, creator: { username: "ana" },
  width: 2048, height: 1536, quality_score: 0.8, thumb_2048_url: `https://scontent.xx.fbcdn.net/f${k}.jpg`,
}));

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
/** Both services, and nothing else: any other address is refused. */
const network: typeof fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === "api.polyhaven.com") return json({ hdri: { "1k": { hdr: { url: "https://dl.polyhaven.org/sky_1k.hdr", size: 9 } } } });
  if (url.hostname === "dl.polyhaven.org") return new Response("radiance!");
  if (url.hostname === "graph.mapillary.com") return json({ data: url.pathname.includes("images") ? IMAGES : [] });
  throw new Error(`no network in a test: ${url.href}`);
};

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "reported-"));
  dir = join(root, "sample", "series", "poetry", "episodes", "morning");
  mkdirSync(dir, { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function tool(name: string) {
  const registered = new Map<string, { execute(id: string, params: unknown): Promise<{ isError?: boolean }> }>();
  const pi = { registerTool: (each: { name: string }) => registered.set(each.name, each as never) } as never;
  registerBlenderTools(pi);
  registerMapillaryTools(pi, { mapillary: createMapillary({ userAgent: "test", env: {}, token: "MLY|test", fetch: network, minIntervalMs: 0 }) });
  return registered.get(name)!;
}

/** The unit's files that are its material. */
const files = () => (readdirSync(dir, { recursive: true }) as string[])
  .filter((name) => !/^(\.|journal)/.test(name) && statSync(join(dir, name)).isFile()).sort();

describe.each([
  { name: "pva_poly_haven", params: { action: "download", assetId: "sky", fileKey: "hdri.1k.hdr" }, writes: [/^assets\/blender\/downloads\/[^/]+\/asset\.json$/, /^assets\/blender\/downloads\/[^/]+\/sky-[0-9a-f]{16}\.hdr$/] },
  { name: "pva_mapillary", params: { action: "sequence", seq: "s2", geojson: true }, writes: [/^artifacts\/mapillary-s2-path\.geojson$/] },
])("$name in the agent's turn", ({ name, params, writes }) => {
  async function turn(run: (work: () => Promise<void>) => Promise<void>) {
    const taken = (await takeBaseline(root, UNIT, "turn_1"))!;
    try {
      await run(async () => { expect((await tool(name).execute("call", { ...UNIT, ...params })).isError).toBeUndefined(); });
      const made = files();
      expect(made).toHaveLength(writes.length);
      for (const [index, pattern] of writes.entries()) expect(made[index]).toMatch(pattern);
      // The agent's own, beside them: the turn does tell what is its.
      writeFileSync(join(dir, "notes.md"), "mine");
      expect((await reconcileTurn(root, UNIT, "turn_1")).outcome).toBe("closed");
      const said = parseJournal(readFileSync(join(dir, "journal", "events.jsonl"), "utf-8"), { strict: true })
        .map(({ type, data }) => ({ type, path: (data as { path?: string }).path, origin: (data as { origin?: string }).origin }));
      return { made, said };
    } finally {
      taken.lease.letGo();
    }
  }
  const line = (path: string) => ({ type: "file-changed", path, origin: "agent" });

  it("for a person: what it writes is not said as the agent's", async () => {
    const { said } = await turn((work) => withLedger(requestLedger(root, { origin: "human" }), work));
    expect(said).toEqual([line("notes.md")]);
  });

  it("for the agent: what it writes is said as the agent's", async () => {
    const { made, said } = await turn((work) => work());
    expect(said.sort((a, b) => (a.path! < b.path! ? -1 : 1))).toEqual([...made, "notes.md"].sort().map(line));
  });
});
