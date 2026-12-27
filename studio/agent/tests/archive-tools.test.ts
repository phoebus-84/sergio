import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArchive, DEFAULT_POLICY, licenceFromName, PROVIDERS, type ArchiveItem, type Provider } from "@av/archive-media";
import { createFilm } from "@studio/film";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { validateArchives } from "@studio/contracts/src/archives.mjs";
import { saysStopped } from "../src/stopped.js";
import { archiveSettings, registerArchiveTools } from "../src/archive-tools.js";

/** Pi's archive tools (avg-fe8.2), on a fake museum: the channel's policy decides what may be fetched. */

let root: string;
const EP = () => join(root, "sample", "series", "poetry", "episodes", "morning");
const previous = process.env.AVG_LIBRARY_ROOT;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "archive-tools-"));
  mkdirSync(EP(), { recursive: true });
  process.env.AVG_LIBRARY_ROOT = root;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});

function png(w: number, h: number) {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
const item = (id: string, licence: string): ArchiveItem => ({
  provider: "museum", id, mediaType: "image", title: `Storm ${id}`, landingUrl: `https://museum.example/${id}`, fileUrl: `https://files.example/${id}.png`,
  width: 3000, height: 2000, licence: licenceFromName(licence)!, attribution: `«Storm ${id}». ${licence}`, raw: { id },
});
const ITEMS = [item("pd", "pdm"), item("nc", "CC BY-NC 4.0")];
const SMALL = [{ ...item("small", "pdm"), width: 300, height: 200 }, { ...item("small-nc", "CC BY-NC 4.0"), width: 300, height: 200 }];

function tools(items = ITEMS, answer: (init: RequestInit) => Promise<Response> = async () => new Response(png(3000, 2000), { headers: { "content-type": "image/png" } })) {
  const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["image"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => items, item: async (id) => items.find((i) => i.id === id)! };
  const fake = ((_url: string, init: RequestInit) => answer(init)) as unknown as typeof fetch;
  const archive = createArchive({ userAgent: "test", registry: [provider], fetch: fake, sleep: async () => undefined });
  const registered = new Map<string, any>();
  registerArchiveTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never, { archive });
  return (name: string, params: Record<string, unknown>, signal?: AbortSignal) => registered.get(name)!.execute("call", params, signal);
}

describe("archive tools", () => {
  it("the check of where files come from names a copy of a picture kept as a reference only", async () => {
    const run = tools();
    const still = png(1920, 1080);
    mkdirSync(join(root, "sample", "references"), { recursive: true });
    writeFileSync(join(root, "sample", "references", "ferry.png"), still);
    writeFileSync(join(root, "sample", referenceRecordPath("ferry")), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "agent",
      file: { path: "references/ferry.png", hash: `sha256:${createHash("sha256").update(still).digest("hex")}`, bytes: still.length, mime: "image/png", width: 1920, height: 1080 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "agent",
    }));
    mkdirSync(join(EP(), "assets", "images"), { recursive: true });
    writeFileSync(join(EP(), "assets", "images", "scene-1.png"), still);
    const checked = await run("pva_check_provenance", { channel: "sample", series: "poetry", episode: "morning" });
    expect(checked).toMatchObject({ isError: true, details: { ok: false } });
    expect(checked.content[0].text).toMatch(/assets\/images\/scene-1\.png: scene-1\.png is kept as a reference only: it is a frame of «A made-up film»/);
  });

  it("brings a typeface into a film's own assets/fonts, with its record, as film-producer says to (#178)", async () => {
    createFilm(root, { slug: "tide", title: "Tide" });
    const family = { id: "nunito", family: "Nunito", category: "sans-serif", subsets: ["latin"], weights: [400, 700], styles: ["normal"], license: "OFL-1.1", type: "google" };
    const files = { woff2: "https://cdn.jsdelivr.net/fontsource/fonts/nunito@5/latin-700-normal.woff2" };
    const fake = (async (url: string) => {
      if (String(url) === "https://api.fontsource.org/v1/fonts") return Response.json([family]);
      if (String(url) === "https://api.fontsource.org/v1/fonts/nunito") return Response.json({ ...family, variants: Object.fromEntries([400, 700].map((weight) => [weight, { normal: { latin: { url: { woff2: files.woff2.replace("700", String(weight)) } } } }])) });
      if (String(url) === files.woff2) return new Response(Buffer.concat([Buffer.from("wOF2"), Buffer.alloc(60)]), { headers: { "content-type": "font/woff2" } });
      throw new Error(`not a request this test expects: ${url}`);
    }) as unknown as typeof fetch;
    const registry = PROVIDERS.filter((provider) => provider.id === "fontsource");
    const registered = new Map<string, any>();
    registerArchiveTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never, { archive: createArchive({ userAgent: "test", registry, fetch: fake, sleep: async () => undefined }) });
    const run = (name: string, params: Record<string, unknown>) => registered.get(name)!.execute("call", params);

    const found = await run("pva_search_media", { channel: "tide", query: "nunito", mediaType: "font", providers: ["fontsource"] });
    expect(found.content[0].text).toMatch(/fontsource "nunito".*provider:ofl-1\.1[^]*renditions .*700-normal/);
    const got = await run("pva_fetch_media", { channel: "tide", series: "_", episode: "_", provider: "fontsource", id: "nunito", name: "nunito-700", rendition: "700-normal" });
    expect(got.isError, got.content[0].text).toBeUndefined();
    expect(got.details.path).toBe("assets/fonts/nunito-700.woff2");
    expect(existsSync(join(root, "tide", "assets", "fonts", "nunito-700.woff2"))).toBe(true);
    expect(got.details.record.licence.id).toBe("provider:ofl-1.1");
    expect(readFileSync(join(root, "tide", "ATTRIBUTIONS.md"), "utf-8")).toContain("Nunito");
  });

  it("search shows what the policy allows, and says how many it left out", async () => {
    const run = tools();
    const result = await run("pva_search_media", { channel: "sample", query: "storm" });
    expect(result.content[0].text).toContain("1 candidates");
    expect(result.content[0].text).toContain('museum "pd"');
    expect(result.content[0].text).toContain("1 left out by the policy");
    expect(result.details.candidates[0].raw).toBeUndefined();
    const all = await run("pva_search_media", { channel: "sample", query: "storm", onlyAllowed: false });
    expect(all.content[0].text).toContain("refused: CC-BY-NC-4.0 is not allowed");
  });

  it("counts what it left out by why, in the answer's own field, and none when it leaves none out", async () => {
    const search = async (more = {}) => (await tools([...ITEMS, ...SMALL])("pva_search_media", { channel: "sample", query: "storm", ...more })).details;
    const found = await search();
    expect([found.candidates.length, found.leftOut]).toEqual([1, { licence: 2, size: 1 }]);
    expect(validateArchives("MediaSearch", found)).toEqual([]);
    const all = await search({ onlyAllowed: false });
    expect([all.candidates.length, all.leftOut]).toEqual([4, { licence: 0, size: 0 }]);
    writeFileSync(join(root, "sample", "settings.yaml"), "archiveMedia:\n  licences: [public-domain, CC-BY-NC]\n");
    expect((await search()).leftOut).toEqual({ licence: 0, size: 2 });
  });

  it("fetches into the episode with its record and attributions; refuses what the channel does not allow", async () => {
    const run = tools();
    const ok = await run("pva_fetch_media", { channel: "sample", series: "poetry", episode: "morning", provider: "museum", id: "pd", name: "storm" });
    expect(ok.isError).toBeUndefined();
    expect(existsSync(join(EP(), "assets/images/storm.png"))).toBe(true);
    expect(readFileSync(join(EP(), "ATTRIBUTIONS.md"), "utf-8")).toContain("«Storm pd»");
    const nc = await run("pva_fetch_media", { channel: "sample", series: "poetry", episode: "morning", provider: "museum", id: "nc", name: "storm2" });
    expect([nc.isError, nc.content[0].text]).toEqual([true, expect.stringContaining("licence-refused")]);
    const checked = await run("pva_check_provenance", { channel: "sample", series: "poetry", episode: "morning" });
    expect(checked.content[0].text).toContain("✅ 1 archive files");
  });

  it("a fetch told to stop ends, says so, and puts nothing in the episode", async () => {
    const stop = new AbortController();
    // The file never comes: what ends the fetch is that it was told to stop.
    const run = tools(ITEMS, (init) => new Promise((_resolve, reject) => { init.signal!.addEventListener("abort", () => reject(init.signal!.reason as Error)); stop.abort(); }));
    const stopped = await run("pva_fetch_media", { channel: "sample", series: "poetry", episode: "morning", provider: "museum", id: "pd", name: "storm" }, stop.signal);
    expect(saysStopped(stopped, stop.signal), stopped.content[0].text).toBe(true);
    expect(readdirSync(join(EP(), "assets", "images"))).toEqual([]);
  });

  it.each(["Apache-2.0", "OFL-1.1"])("brings in what is under a licence the default policy allows, %s, with its record", async (spdx) => {
    const id = `provider:${spdx.toLowerCase()}`;
    expect(DEFAULT_POLICY.allow).toContain(id);
    const free = { ...item("free", "pdm"), licence: { id, url: "https://licence.example/", attributionRequired: true, statement: spdx } };
    const got = await tools([free])("pva_fetch_media", { channel: "sample", series: "poetry", episode: "morning", provider: "museum", id: "free", name: "free" });
    expect(got.isError, got.content[0].text).toBeUndefined();
    expect(got.details.record.licence.id).toBe(id);
  });

  it("says why an SVG was not drawn, and which pictures of one that was are left out", async () => {
    const drawing = { ...item("svg", "pdm"), fileUrl: "https://files.example/svg.svg" };
    const fetched = (inside: string, name: string) => tools([drawing], async () => new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${inside}</svg>`, { headers: { "content-type": "image/svg+xml" } }))(
      "pva_fetch_media", { channel: "sample", series: "poetry", episode: "morning", provider: "museum", id: "svg", name });
    const refused = await fetched('<image href="/etc/x.png"/>', "one");
    expect([refused.isError, refused.content[0].text]).toEqual([true, expect.stringMatching(/its SVG was not drawn: a picture in it names a file/)]);
    const drawn = await fetched('<image href="https://museum.example/1.png"/>', "two");
    expect(drawn.isError).toBeUndefined();
    expect(drawn.content[0].text).toMatch(/⚠️ 1 picture in the SVG was left out: on the web, which is not asked/);
    expect(drawn.details.leftOut).toHaveLength(1);
  }, 60_000);

  it("follows the channel's settings, the series' over them", async () => {
    writeFileSync(join(root, "sample", "settings.yaml"), "archiveMedia:\n  licences: [public-domain, CC0, CC-BY, CC-BY-SA, CC-BY-NC]\n  minImageLongSide: 2400\n");
    mkdirSync(join(root, "sample", "series", "poetry"), { recursive: true });
    expect(archiveSettings(root, "sample")).toEqual({ policy: { allow: ["public-domain", "CC0", "CC-BY", "CC-BY-SA", "CC-BY-NC"] }, quality: { minImageLongSide: 2400 } });
    writeFileSync(join(root, "sample", "series", "poetry", "settings.yaml"), "archiveMedia:\n  licences: [public-domain]\n");
    expect(archiveSettings(root, "sample", "poetry").policy.allow).toEqual(["public-domain"]);
    const run = tools();
    const nc = await run("pva_fetch_media", { channel: "sample", series: "other", episode: "x", provider: "museum", id: "nc", name: "n" });
    expect(nc.content[0].text).toContain("there is no episode");
  });

  it("reads a settings file of only comments as no settings, and refuses settings it cannot follow", () => {
    mkdirSync(join(root, "sample", "series", "poetry"), { recursive: true });
    writeFileSync(join(root, "sample", "settings.yaml"), "# nothing yet\n");
    expect(archiveSettings(root, "sample", "poetry").policy.allow).toEqual([...DEFAULT_POLICY.allow]);
    writeFileSync(join(root, "sample", "series", "poetry", "settings.yaml"), "# Series settings, saved on Windows\r\n");
    expect(archiveSettings(root, "sample", "poetry").policy.allow).toEqual([...DEFAULT_POLICY.allow]);
    for (const bad of ["archiveMedia:\n  licences: CC0\n", "archiveMedia:\n  licences: [CC0, 3]\n", "archiveMedia:\n  minImageLongSide: 0\n", "archiveMedia:\n  licences: [CC0, CC-BY-WHATEVER]\n"]) {
      writeFileSync(join(root, "sample", "settings.yaml"), bad);
      expect(() => archiveSettings(root, "sample")).toThrow(/archiveMedia/);
    }
  });

  it("passes search filters to the archive and reports missing keyed providers", async () => {
    const run = tools();
    const filtered = await run("pva_search_media", { channel: "sample", query: "storm", orientation: "portrait", minWidth: 1080, diverse: true });
    expect(filtered.details.candidates).toEqual([]);
    const bad = await run("pva_search_media", { channel: "sample", query: "storm", providers: ["missing"] });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("provider-unknown");
  });

  it("fetches native stock into the canonical episode only after explicit platform policy opt-in", async () => {
    const photo = { id: 1, width: 3000, height: 2000, photographer: "Alice", src: { original: "https://images.pexels.com/1.png" } };
    const fake = (async (url: string) => url.startsWith("https://api.pexels.com/")
      ? new Response(JSON.stringify(photo), { headers: { "content-type": "application/json" } })
      : new Response(png(3000, 2000), { headers: { "content-type": "image/png" } })) as typeof fetch;
    const archive = createArchive({ userAgent: "test", env: { PEXELS_API_KEY: "offline-test-key" }, fetch: fake, minIntervalMs: 0 });
    const registered = new Map<string, any>();
    registerArchiveTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never, { archive });
    const params = { channel: "sample", series: "poetry", episode: "morning", provider: "pexels", id: "image/1", name: "stock" };
    const tool = registered.get("pva_fetch_media");
    expect((await tool.execute("blocked", params)).isError).toBe(true);
    writeFileSync(join(root, "sample", "settings.yaml"), "archiveMedia:\n  licences: [public-domain, CC0, CC-BY, CC-BY-SA, 'provider:pexels']\n");
    const result = await tool.execute("allowed", params);
    expect(result.isError).toBeUndefined();
    expect(existsSync(join(EP(), "assets/images/stock.png"))).toBe(true);
    const record = readFileSync(join(EP(), "assets/images/stock.source.json"), "utf-8");
    expect(record).toContain("provider:pexels");
    expect(record).not.toContain("offline-test-key");
    expect(readFileSync(join(EP(), "ATTRIBUTIONS.md"), "utf-8")).toContain("Alice");
    const checked = await registered.get("pva_check_provenance").execute("verify", { channel: "sample", series: "poetry", episode: "morning" });
    expect(checked.isError).toBeUndefined();
    expect(checked.content[0].text).toContain("✅ 1 archive files");
  });

  it("refuses names that are not slugs", async () => {
    const run = tools();
    const bad = await run("pva_fetch_media", { channel: "../x", series: "poetry", episode: "morning", provider: "museum", id: "pd", name: "s" });
    expect(bad.isError).toBe(true);
  });

  it("finds an asset already licensed in the channel and reuses it without another provider call", async () => {
    const run = tools();
    await run("pva_fetch_media", { channel: "sample", series: "poetry", episode: "morning", provider: "museum", id: "pd", name: "storm" });
    const found = await run("pva_search_local_media", { channel: "sample", query: "museum storm" });
    expect(found.content[0].text).toContain("storm.source.json");
    const rec = found.details.hits[0].recordPath as string;

    const second = join(root, "sample", "series", "poetry", "episodes", "evening");
    mkdirSync(second, { recursive: true });
    const reused = await run("pva_reuse_local_media", { channel: "sample", series: "poetry", episode: "evening", sourceRecordPath: rec, name: "storm" });
    expect(reused.isError).toBeUndefined();
    expect(existsSync(join(second, "assets/images/storm.png"))).toBe(true);
    expect(readFileSync(join(second, "assets/images/storm.source.json"), "utf-8")).toContain("assets/images/storm.png");
    const again = await run("pva_reuse_local_media", { channel: "sample", series: "poetry", episode: "evening", sourceRecordPath: rec, name: "storm" });
    expect(again.content[0].text).toContain("Already present");
  });

  it("rechecks the destination series policy when reusing another series media", async () => {
    const run = tools();
    await run("pva_fetch_media", { channel: "sample", series: "poetry", episode: "morning", provider: "museum", id: "pd", name: "storm" });
    const found = await run("pva_search_local_media", { channel: "sample", query: "storm" });
    const strict = join(root, "sample", "series", "strict"); mkdirSync(join(strict, "episodes", "one"), { recursive: true });
    writeFileSync(join(strict, "settings.yaml"), "archiveMedia:\n  licences: [CC0]\n");
    const got = await run("pva_reuse_local_media", { channel: "sample", series: "strict", episode: "one", sourceRecordPath: found.details.hits[0].recordPath, name: "storm" });
    expect(got.isError).toBe(true); expect(got.content[0].text).toContain("licence-refused");
    expect(existsSync(join(strict, "episodes", "one", "assets/images/storm.png"))).toBe(false);
  });

  it("reports a derivation it cannot perform as an error, never a silent no-op", async () => {
    const run = tools();
    const bad = await run("pva_derive_media", { channel: "sample", series: "poetry", episode: "morning", inputPath: "assets/video/missing.mp4", outputName: "x" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("does not exist");
  });
});
