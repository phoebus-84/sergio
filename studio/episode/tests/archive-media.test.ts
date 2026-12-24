import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArchive, licenceFromName, PROVIDERS, unknownLicence, type ArchiveItem, type Provider } from "@av/archive-media";
import { reconcileTurn, requestLedger, takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { withLedger } from "@studio/contracts/src/write-ledger.mjs";
import { producedRecord, publishMedia } from "../src/media-output.js";
import { checkProvenance, fetchIntoWorkspace, readProvenance } from "../src/archive-media.js";

/**
 * Archive media in a workspace (avg-fe8.2): the file, its record beside it,
 * the provider's response kept as evidence, ATTRIBUTIONS.md made again.
 */

let ws: string;
beforeEach(() => { ws = mkdtempSync(join(tmpdir(), "archive-ws-")); });
afterEach(() => rmSync(ws, { recursive: true, force: true }));

function png(w: number, h: number, salt = 0) {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[40] = salt;
  return b;
}

function gif(w: number, h: number) {
  const b = Buffer.alloc(16);
  b.write("GIF89a", 0, "ascii"); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8);
  return b;
}

const ITEM: ArchiveItem = {
  provider: "museum", id: "24645", mediaType: "image", title: "The Great Wave", creator: "Hokusai", date: "1830/33", institution: "A Museum",
  landingUrl: "https://museum.example/artworks/24645", fileUrl: "https://files.example/wave.png",
  licence: { ...licenceFromName("pdm")! }, attribution: "«The Great Wave» by Hokusai (1830/33), A Museum. Public domain",
  raw: { id: 24645, is_public_domain: true },
};

function archiveWith(item: ArchiveItem, body: Buffer) {
  const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["image"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => [item], item: async () => item };
  const fake = (async () => new Response(body, { headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
  return createArchive({ userAgent: "test", registry: [provider], fetch: fake, sleep: async () => undefined });
}

describe("fetchIntoWorkspace", () => {
  it("puts the file, its record and the evidence in place, and makes ATTRIBUTIONS.md", async () => {
    const got = await fetchIntoWorkspace(ws, { archive: archiveWith(ITEM, png(3000, 2000)), provider: "museum", id: "24645", name: "wave" });
    expect(got.path).toBe("assets/images/wave.png");
    expect(got.recordPath).toBe("assets/images/wave.source.json");
    expect(got.record).toMatchObject({
      kind: "MediaProvenance", file: { path: "assets/images/wave.png", width: 3000, height: 2000, mime: "image/png" },
      provider: { id: "museum", label: "A Museum" }, item: { id: "24645", landingUrl: "https://museum.example/artworks/24645" },
      licence: { id: "public-domain", basis: "PDM-1.0" },
    });
    expect(JSON.parse(readFileSync(join(ws, got.record.evidence.path), "utf-8"))).toEqual({ id: 24645, is_public_domain: true });
    expect(readFileSync(join(ws, "ATTRIBUTIONS.md"), "utf-8")).toContain("«The Great Wave» by Hokusai");
    expect(readdirSync(join(ws, "assets/images")).sort()).toEqual(["wave.png", "wave.source.json"]);
    expect(checkProvenance(ws)).toEqual({ ok: true, files: 1, problems: [] });
  });

  it("says what it writes while a person's request is served, so that none of it is the agent's (ADR-0090)", async () => {
    const root = mkdtempSync(join(tmpdir(), "archive-turn-"));
    try {
      const unit = { channel: "c", series: "s", episode: "e" };
      const dir = join(root, "c/series/s/episodes/e");
      mkdirSync(dir, { recursive: true });
      await fetchIntoWorkspace(dir, { archive: archiveWith(ITEM, png(3000, 2000)), provider: "museum", id: "24645", name: "wave" });
      const taken = (await takeBaseline(root, unit, "turn_1"))!;
      const ledger = requestLedger(root);
      await withLedger(ledger, async () => {
        await fetchIntoWorkspace(dir, { archive: archiveWith(ITEM, png(3200, 2000, 7)), provider: "museum", id: "24645", name: "wave", replace: true });
        await publishMedia(dir, "assets/images", "made", ".png", {}, async (file) => {
          writeFileSync(file, png(3000, 2000, 9));
          const evidenceText = "{}\n";
          const { file: _file, evidence: _evidence, retrievedAt: _at, ...source } = JSON.parse(readFileSync(join(dir, "assets/images/wave.source.json"), "utf-8"));
          return { record: producedRecord(file, "assets/images/made.png", source, evidenceText, { mime: "image/png", width: 3000, height: 2000 }), evidenceText };
        });
      });
      writeFileSync(join(dir, "beside.md"), "the agent's");
      await ledger.settled(5_000);
      await reconcileTurn(root, unit, "turn_1");
      taken.lease.letGo();
      const said = readFileSync(join(dir, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line).data);
      expect(said.map((data) => data.path ?? data.reason)).toEqual(["beside.md"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses a rendition's medium to choose its workspace folder", async () => {
    const animation: ArchiveItem = {
      ...ITEM, mediaType: "video", fileUrl: "https://files.example/wave.mp4",
      renditions: [{ id: "gif", fileUrl: "https://files.example/wave.gif", mediaType: "image", width: 2000, height: 2000 }],
    };
    const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["video"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => [animation], item: async () => animation };
    const fake = (async () => new Response(gif(2000, 2000), { headers: { "content-type": "image/gif" } })) as unknown as typeof fetch;
    const archive = createArchive({ userAgent: "test", registry: [provider], fetch: fake, sleep: async () => undefined });
    const got = await fetchIntoWorkspace(ws, { archive, provider: "museum", id: "24645", name: "wave", rendition: "gif" });
    expect(got.path).toBe("assets/images/wave.gif");
    expect(got.record.file.mime).toBe("image/gif");
  });

  it("does not advertise an unversioned iNaturalist CC licence as importable; CC0 imports end-to-end", async () => {
    let code = "cc-by";
    const fetcher = (async (input: string) => input.startsWith("https://api.inaturalist.org/")
      ? new Response(JSON.stringify({ results: [{ id: 1, photos: [{ id: 2, license_code: code, url: "https://static.inaturalist.org/photos/2/square.png", attribution: "Ann" }] }] }))
      : new Response(png(3000, 2000), { headers: { "content-type": "image/png" } })) as typeof fetch;
    const archive = createArchive({ userAgent: "test", registry: [PROVIDERS.find((p) => p.id === "inaturalist")!], fetch: fetcher, minIntervalMs: 0 });
    const found = await archive.search("bird"); expect(found.candidates[0]!.allowed).toBe(false);
    await expect(fetchIntoWorkspace(ws, { archive, provider: "inaturalist", id: "1.2", name: "bird" })).rejects.toMatchObject({ code: "licence-refused" });
    code = "cc0";
    const got = await fetchIntoWorkspace(ws, { archive, provider: "inaturalist", id: "1.2", name: "bird" });
    expect(got.record.licence.id).toBe("CC0-1.0"); expect(checkProvenance(ws).ok).toBe(true);
  });

  it("leaves the workspace as it was on a refusal", async () => {
    const nd = { ...ITEM, licence: licenceFromName("CC BY-ND 4.0")! };
    await expect(fetchIntoWorkspace(ws, { archive: archiveWith(nd, png(3000, 2000)), provider: "museum", id: "24645", name: "wave" })).rejects.toMatchObject({ code: "licence-refused" });
    await expect(fetchIntoWorkspace(ws, { archive: archiveWith({ ...ITEM, licence: unknownLicence("none") }, png(3000, 2000)), provider: "museum", id: "24645", name: "wave" })).rejects.toMatchObject({ code: "licence-refused" });
    await expect(fetchIntoWorkspace(ws, { archive: archiveWith(ITEM, png(600, 400)), provider: "museum", id: "24645", name: "wave" })).rejects.toMatchObject({ code: "too-small" });
    expect(existsSync(join(ws, "ATTRIBUTIONS.md"))).toBe(false);
    expect(existsSync(join(ws, "assets/images")) ? readdirSync(join(ws, "assets/images")) : []).toEqual([]);
  });

  it("never takes a name already used, unless told to replace it", async () => {
    writeFileSync(join(ws, "x"), "");
    const archive = archiveWith(ITEM, png(3000, 2000));
    await fetchIntoWorkspace(ws, { archive, provider: "museum", id: "24645", name: "wave" });
    await expect(fetchIntoWorkspace(ws, { archive, provider: "museum", id: "24645", name: "Wave" })).rejects.toThrow(/already has wave\.png/);
    await expect(fetchIntoWorkspace(ws, { archive, provider: "museum", id: "24645", name: "../wave" })).rejects.toThrow(/not an asset id/);
    const again = await fetchIntoWorkspace(ws, { archive: archiveWith(ITEM, png(3200, 2000, 7)), provider: "museum", id: "24645", name: "wave", replace: true });
    expect(again.record.file.width).toBe(3200);
    expect(readProvenance(ws).records).toHaveLength(1);
  });
});

describe("review fixes", () => {
  it("never replaces a file that did not come from the archive", async () => {
    const archive = archiveWith(ITEM, png(3000, 2000));
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(ws, "assets/images"), { recursive: true });
    writeFileSync(join(ws, "assets/images/hero.png"), "my own picture");
    await expect(fetchIntoWorkspace(ws, { archive, provider: "museum", id: "24645", name: "hero", replace: true })).rejects.toThrow(/not from the archive/);
    expect(readFileSync(join(ws, "assets/images/hero.png"), "utf-8")).toBe("my own picture");
  });

  it("keeps a credit on one line whatever the title holds", async () => {
    const odd = { ...ITEM, title: "Storm\n<script>x</script> & sea", attribution: "«Storm\n<script>x</script> & sea». Public domain" };
    await fetchIntoWorkspace(ws, { archive: archiveWith(odd, png(3000, 2000)), provider: "museum", id: "24645", name: "odd" });
    const text = readFileSync(join(ws, "ATTRIBUTIONS.md"), "utf-8");
    expect(text).toContain("«Storm &lt;script&gt;x&lt;/script&gt; &amp; sea». Public domain");
    expect(text.split("\n").filter((l) => l.startsWith("- **")).length).toBe(1);
  });
});

describe("checkProvenance", () => {
  it("finds a file replaced by hand, evidence gone, a record broken, and stale attributions", async () => {
    const got = await fetchIntoWorkspace(ws, { archive: archiveWith(ITEM, png(3000, 2000)), provider: "museum", id: "24645", name: "wave" });
    writeFileSync(join(ws, got.path), png(3000, 2000, 9));
    rmSync(join(ws, got.record.evidence.path));
    writeFileSync(join(ws, "ATTRIBUTIONS.md"), "edited by hand\n");
    writeFileSync(join(ws, "assets/images/other.source.json"), "{ nope");
    const checked = checkProvenance(ws);
    expect(checked.ok).toBe(false);
    expect(checked.problems.map((p) => p.path)).toEqual(["assets/images/other.source.json", "assets/images/wave.png", got.record.evidence.path, "ATTRIBUTIONS.md"]);
  });
});
