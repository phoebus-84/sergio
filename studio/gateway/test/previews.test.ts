// What the engine keeps of the previews it fetched: outside every library, up
// to a size and an age that are held, whoever filled the folder (ADR-0109).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PREVIEW_PREFIX } from "@studio/contracts/src/archives.mjs";
import { MAX_NAMED, Previews, type PreviewsOptions } from "../src/previews/previews.js";
import { MAX_ENDED_READS } from "../src/tools/tool-runs.js";

let dir: string;
let time: number;
let fetched: string[];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gw-previews-")); time = Date.now(); fetched = []; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const DAY = 24 * 3600 * 1000;
const previews = (more: Partial<PreviewsOptions> = {}) => new Previews({
  dir: join(dir, "kept"), now: () => time, shown: async () => new Set(["museum"]), warn: () => {}, maxBytes: 1000, maxAgeMs: 7 * DAY,
  fetch: async ({ url }, { file }) => {
    fetched.push(url);
    writeFileSync(file, Buffer.alloc(300));
    utimesSync(file, time / 1000, time / 1000);
    return { mime: "image/png", width: 1, height: 1, bytes: 300 };
  }, ...more,
});
/** Names pictures `1`, `2`… and answers their ids. */
const named = async (own: Previews, ...urls: string[]): Promise<string[]> => {
  const details = await own.name("pva_search_media", { candidates: urls.map((url) => ({ provider: "museum", previewUrl: url })) }) as { candidates: { preview: string }[] };
  return details.candidates.map(({ preview }) => preview.slice(PREVIEW_PREFIX.length));
};
const size = () => readdirSync(join(dir, "kept")).reduce((sum, name) => sum + statSync(join(dir, "kept", name)).size, 0);

describe("the previews kept", () => {
  it("never take more than their bound: the oldest go first, and are fetched again when asked for", async () => {
    const own = previews();
    const ids = await named(own, "1", "2", "3", "4", "5");
    for (const id of ids) {
      time += 1000;
      await own.read(id);
      expect(size()).toBeLessThanOrEqual(1000);
    }
    await own.read(ids[4]!);
    expect(fetched).toEqual(["1", "2", "3", "4", "5"]);
    await own.read(ids[0]!);
    expect(fetched).toHaveLength(6);
    expect(size()).toBeLessThanOrEqual(1000);
  });

  it("are held to the bound at the start too, with what another process left, and nothing that is not theirs is touched", async () => {
    const first = previews({ maxBytes: 100_000 });
    for (const id of await named(first, "1", "2", "3", "4", "5", "6")) await first.read(id);
    writeFileSync(join(dir, "kept", "notes.txt"), "somebody's");
    const left = join(dir, "kept", `${"A".repeat(43)}.0f.part`);
    writeFileSync(left, "half of one");
    utimesSync(left, (time - 2 * 3600_000) / 1000, (time - 2 * 3600_000) / 1000);
    await previews().sweep();
    expect(readdirSync(join(dir, "kept"))).toContain("notes.txt");
    expect(readdirSync(join(dir, "kept")).some((name) => name.endsWith(".part"))).toBe(false);
    expect(size()).toBeLessThanOrEqual(1000);
  });

  it("are let go past their age: one is fetched again, and the rest go though nobody asks for them", async () => {
    const own = previews();
    const [one, two] = await named(own, "1", "2");
    await own.read(one!);
    await own.read(two!);
    time += 8 * DAY;
    await own.read(one!);
    expect(fetched).toEqual(["1", "2", "1"]);
    expect(readdirSync(join(dir, "kept"))).toHaveLength(1);
  });

  it("are known by name up to a number: past it, those named longest ago are not", async () => {
    const own = previews({ maxNamed: 2 });
    const [one, two] = await named(own, "1", "2");
    await named(own, "1");
    const [three] = await named(own, "3");
    await expect(own.read(two!)).rejects.toMatchObject({ code: "PREVIEW_NOT_KNOWN" });
    for (const id of [one!, three!]) await expect(own.read(id)).resolves.toMatchObject({ mime: "image/png" });
  });

  it("are all known of every search whose run the gateway keeps, were each as large as one can be", async () => {
    const { listArchives } = await import("@studio/agent/mcp/archives.mjs");
    // pva_search_media gives 30 of each archive at most, and pva_search_reference_pictures 50.
    const largest = Math.max(30 * (await listArchives()).archives.filter((one) => one.use === "material").length, 50);
    expect(MAX_NAMED).toBeGreaterThanOrEqual(MAX_ENDED_READS * largest);
  });

  it.skipIf(process.platform === "win32")("are in a folder that only the person it is of opens", async () => {
    const own = previews();
    const [one] = await named(own, "1");
    await own.read(one!);
    expect((statSync(join(dir, "kept")).mode & 0o777).toString(8)).toBe("700");
  });

  it("need no folder to be there, and say nothing of where it is when it cannot be made", async () => {
    await expect(previews().sweep()).resolves.toBeUndefined();
    writeFileSync(join(dir, "kept"), "a file where the folder would be");
    const own = previews();
    const [one] = await named(own, "1");
    await expect(own.read(one!)).rejects.toMatchObject({ code: "PREVIEW_UNAVAILABLE", message: expect.not.stringContaining(dir) });
  });
});

describe("a preview that is an SVG and was not drawn", () => {
  const refusing = (why: string, reason: string, retryable: boolean, said: string[] = []) =>
    previews({ warn: (message) => { said.push(message); }, fetch: async () => { throw Object.assign(new Error("why, at length"), { why, reason, retryable }); } });

  it("tells later from never, and our own fault from the picture's, with the reason as a code", async () => {
    for (const [why, reason, retryable, code] of [["unavailable", "too-slow", true, "PREVIEW_UNAVAILABLE"], ["unavailable", "too-busy", true, "PREVIEW_UNAVAILABLE"], ["not-started", "not-started", false, "PREVIEW_DRAWING_UNAVAILABLE"],
      ["not-started", "no-bound", false, "PREVIEW_DRAWING_UNAVAILABLE"], ["not-a-picture", "too-deep", false, "PREVIEW_NOT_A_PICTURE"]] as const) {
      const own = refusing(why, reason, retryable);
      const [one] = await named(own, "1");
      await expect(own.read(one!), reason).rejects.toMatchObject({ status: 502, code, reason, retryable });
    }
  });

  it("is said to the log once when it is this installation's fault, and each time when it is not", async () => {
    for (const [why, reason, times] of [["not-started", "not-started", 1], ["not-a-picture", "too-deep", 3]] as const) {
      const said: string[] = [];
      const own = refusing(why, reason, false, said);
      for (const id of await named(own, "1", "2", "3")) await own.read(id).catch(() => undefined);
      expect(said, reason).toHaveLength(times);
    }
  });
});

describe("what a tool answered", () => {
  it("is as it was but for the previews: another tool's, and what is no list of results, are not touched", async () => {
    const own = previews();
    const same = { candidates: [{ provider: "museum", previewUrl: "1" }] };
    expect(await own.name("pva_sources", same)).toBe(same);
    for (const odd of [null, "text", { candidates: "none" }, { candidates: [null, 3] }]) expect(await own.name("pva_search_media", odd)).toEqual(odd);
    expect(await own.name("pva_search_media", { candidates: [{ provider: "museum", title: "T" }, { provider: "other", previewUrl: "1", title: "U" }], errors: [] }))
      .toEqual({ candidates: [{ provider: "museum", title: "T", preview: null }, { provider: "other", previewUrl: "1", title: "U", preview: null }], errors: [] });
  });

  it("waits for nothing when the gateway stops: what is being fetched is told to stop", async () => {
    let told = false;
    let begin!: () => void;
    const begun = new Promise<void>((resolve) => { begin = resolve; });
    const own = previews({ fetch: (_preview, { signal }) => new Promise((_resolve, reject) => { begin(); signal!.addEventListener("abort", () => { told = true; reject(new Error("stopped")); }); }) });
    const [one] = await named(own, "1");
    const asked = own.read(one!);
    const refused = expect(asked).rejects.toMatchObject({ code: "PREVIEW_UNAVAILABLE" });
    await begun;
    await own.close();
    await refused;
    expect(told).toBe(true);
  });
});
