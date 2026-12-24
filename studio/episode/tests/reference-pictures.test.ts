// A picture kept as a reference only never becomes material of an episode
// (ADR-0095): not from the media the channel holds, not unsaid by the check of
// where files come from, not in the timeline its picture is rendered from.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArchive, licenceFromName, type ArchiveItem, type Provider } from "@av/archive-media";
import { referenceRecordPath, validateResearch } from "@studio/contracts/src/research.mjs";
import { fetchIntoWorkspace } from "../src/archive-media.js";
import { EDIT_TIMELINE_PATH } from "../src/edit-timeline-builder.js";
import { decideEditTimeline, renderEpisode, TimelineBuildError, writeEditTimeline } from "../src/episode-render.js";
import { findLocalMedia, findLocalMediaAsItReads, reuseLocalMedia } from "../src/local-media.js";
import { checkReferences } from "../src/reference-pictures.js";
import { sha256, specEpisode } from "../src/testing.js";

vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));

const REF = { channel: "sample", series: "poetry", episode: "morning" };
const SENTENCE = /is kept as a reference only: it is a frame of «A made-up film» \(1975\)\. It is there to be looked at, and never becomes part of a production/;
let root: string;
const channel = () => join(root, REF.channel);
const dir = (episode = REF.episode) => join(channel(), "series", REF.series, "episodes", episode);

/** Record a picture's bytes as a reference only, in a level of the channel. */
function keep(level: string, bytes: Buffer, provided = {}): void {
  mkdirSync(join(level, "references"), { recursive: true });
  writeFileSync(join(level, "references", "ferry.png"), bytes);
  writeFileSync(join(level, referenceRecordPath("ferry")), JSON.stringify({
    apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
    file: { path: "references/ferry.png", hash: sha256(bytes), bytes: bytes.length, mime: "image/png", width: 2, height: 2 },
    from: { kind: "film", title: "A made-up film", year: 1975 }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human", ...provided,
  }));
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "episode-references-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the media a channel holds", () => {
  const PNG = (() => { const b = Buffer.alloc(64); b.writeUInt32BE(0x89504e47, 0); b.write("IHDR", 12, "ascii"); b.writeUInt32BE(3000, 16); b.writeUInt32BE(2000, 20); return b; })();
  const ITEM: ArchiveItem = { provider: "museum", id: "1", mediaType: "image", title: "The Great Wave", landingUrl: "https://museum.example/1", fileUrl: "https://files.example/wave.png", licence: licenceFromName("pdm")!, attribution: "The Great Wave. Public domain", raw: { id: 1 } };
  const RECORD = "series/poetry/episodes/first/assets/images/wave.source.json";
  beforeEach(async () => {
    mkdirSync(dir("first"), { recursive: true });
    mkdirSync(dir("second"), { recursive: true });
    const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["image"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => [ITEM], item: async () => ITEM };
    const fetcher = (async () => new Response(PNG, { headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
    await fetchIntoWorkspace(dir("first"), { archive: createArchive({ userAgent: "test", registry: [provider], fetch: fetcher, minIntervalMs: 0 }), provider: "museum", id: "1", name: "wave" });
  });

  it("does not offer it, whatever record is beside it, and does not reuse it", async () => {
    expect(findLocalMedia(channel())).toHaveLength(1);
    keep(channel(), PNG);
    expect(findLocalMedia(channel())).toEqual([]);
    expect(await findLocalMediaAsItReads(channel())).toEqual([]);
    await expect(reuseLocalMedia(channel(), RECORD, dir("second"), "again")).rejects.toThrow(SENTENCE);
    expect(existsSync(join(dir("second"), "assets"))).toBe(false);
  });
});

it("a channel with no series yet holds and reuses none either", async () => {
  const young = join(root, "young");
  const source = join(young, "sources", "storm");
  mkdirSync(join(source, "assets", "images"), { recursive: true });
  const PNG = (() => { const b = Buffer.alloc(64); b.writeUInt32BE(0x89504e47, 0); b.write("IHDR", 12, "ascii"); b.writeUInt32BE(3000, 16); b.writeUInt32BE(2000, 20); return b; })();
  const item: ArchiveItem = { provider: "museum", id: "1", mediaType: "image", title: "Wave", landingUrl: "https://museum.example/1", fileUrl: "https://files.example/wave.png", licence: licenceFromName("pdm")!, attribution: "Wave. Public domain", raw: { id: 1 } };
  const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["image"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => [item], item: async () => item };
  const fetcher = (async () => new Response(PNG, { headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
  await fetchIntoWorkspace(source, { archive: createArchive({ userAgent: "test", registry: [provider], fetch: fetcher, minIntervalMs: 0 }), provider: "museum", id: "1", name: "wave" });
  keep(young, PNG);
  mkdirSync(join(young, "sources", "other"), { recursive: true });
  expect(findLocalMedia(young)).toEqual([]);
  await expect(reuseLocalMedia(young, "sources/storm/assets/images/wave.source.json", join(young, "sources", "other"), "again")).rejects.toThrow(SENTENCE);
});

describe("the check of where files come from", () => {
  it("says each copy of it among the assets, with a record or none, in an episode and in a channel's source", () => {
    const still = Buffer.from("a frame");
    keep(join(channel(), "series", REF.series), still);
    const source = join(channel(), "sources", "storm");
    for (const place of [dir(), source]) {
      mkdirSync(join(place, "assets", "images"), { recursive: true });
      writeFileSync(join(place, "assets", "images", "own.png"), "a photo");
      expect(checkReferences(place)).toEqual({ ok: true, problems: [] });
      writeFileSync(join(place, "assets", "images", "scene-1.png"), still);
      expect(checkReferences(place)).toEqual({ ok: false, problems: [{ path: "assets/images/scene-1.png", message: expect.stringMatching(SENTENCE) }] });
    }
  });
});

describe("an episode's timeline", () => {
  let scene: string;
  beforeEach(() => {
    specEpisode(dir(), REF);
    scene = join(dir(), "assets", "images", readdirSync(join(dir(), "assets", "images")).sort()[0]!);
    expect(statSync(scene).isFile()).toBe(true);
  });

  it("is not built from it, and the one that was there stays", () => {
    keep(channel(), readFileSync(scene));
    expect(() => writeEditTimeline(dir(), { episodeRef: REF })).toThrow(TimelineBuildError);
    expect(() => writeEditTimeline(dir(), { episodeRef: REF })).toThrow(SENTENCE);
    expect(existsSync(join(dir(), EDIT_TIMELINE_PATH))).toBe(false);
  });

  it("is not built from one film-grab gave, nor is a copy of it among the assets passed", () => {
    keep(dir(), readFileSync(scene), {
      useSetBy: "engine", terms: "the site does not own it",
      from: { kind: "film", title: "A made-up film", year: 1975, provider: "film-grab", itemId: "6-111750", pageUrl: "https://film-grab.com/a-made-up-film/" },
    });
    expect(validateResearch("ReferencePicture", JSON.parse(readFileSync(join(dir(), referenceRecordPath("ferry")), "utf-8")))).toEqual([]);
    expect(checkReferences(dir()).problems).toContainEqual({ path: scene.slice(dir().length + 1), message: expect.stringMatching(SENTENCE) });
    expect(() => writeEditTimeline(dir(), { episodeRef: REF })).toThrow(SENTENCE);
    expect(existsSync(join(dir(), EDIT_TIMELINE_PATH))).toBe(false);
  });

  it("is not checked as good, nor rendered, when an edit names it or its bytes take a picture's place after", async () => {
    const refused = async () => {
      expect(() => decideEditTimeline(dir(), { episodeRef: REF })).toThrow(SENTENCE);
      await expect(renderEpisode(dir(), { episodeRef: REF, render: async () => { throw new Error("it was rendered"); } })).rejects.toThrow(SENTENCE);
    };
    keep(dir(), Buffer.from("another frame"));
    writeEditTimeline(dir(), { episodeRef: REF });
    expect(decideEditTimeline(dir(), { episodeRef: REF }).rebuilt).toBeNull();
    const path = join(dir(), EDIT_TIMELINE_PATH);
    const built = readFileSync(path, "utf-8");
    writeFileSync(path, built.replace(`"path": "${scene.slice(dir().length + 1)}"`, '"path": "references/ferry.png"'));
    await refused();
    writeFileSync(path, built);
    copyFileSync(join(dir(), "references", "ferry.png"), scene);
    await refused();
  });
});
