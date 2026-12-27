import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStretchDrawer, piecesOf, SHORTEST_PIECE, wrongPicture, type Stretch } from "../src/section-draw.js";
import { madeFrom, partsOf, whyStale } from "../src/section-parts.js";
import { fakeSegments, filesBelow, levelAt, levelsOf, put, timesOf } from "./fake-segments.js";

/**
 * The parts of an episode laid end to end are the episode, frame for frame
 * (ADR-0117): each frame once, the one the episode has there, at its time. The
 * frames are FFmpeg's here (fake-segments.ts); sections.e2e.test.ts draws with
 * the browser.
 */

// Each test starts tens of FFmpeg processes, one after another: none waits for a time to pass.
vi.setConfig({ testTimeout: 60_000 });

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "section-draw-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const still = (id: string, from: number, duration: number, more = {}) => ({ id, from, duration, kit: { name: "still", version: "1.0.0" }, props: { src: id }, ...more });
/** 171 frames; an item over every join but the first, a crossfade over the second, and one part of two frames. */
const timeline: any = {
  apiVersion: "studio.video/v1alpha2", kind: "EditTimeline", episodeRef: { channel: "c", series: "s", episode: "e" }, revision: 1, fps: 30, durationInFrames: 171,
  resolution: { width: 64, height: 36 },
  profile: { id: "tiny", width: 64, height: 36, safeZone: { top: 0, right: 0, bottom: 0, left: 0 }, loudness: { integrated: -15, truePeak: -1, range: 11 } },
  assets: { voice: { path: "voice.wav", hash: `sha256:${"a".repeat(64)}`, kind: "audio" } },
  tracks: [
    { id: "main", type: "visual", z: 0, items: [still("a", 0, 53), still("b", 41, 95, { transitionIn: { type: "crossfade", duration: 12 } }), still("c", 136, 35)] },
    { id: "over", type: "visual", z: 1, items: [still("d", 110, 20), still("e", 149, 6)] },
    { id: "voice", type: "audio", items: [{ id: "v", from: 0, duration: 171, asset: "voice" }] },
  ],
  sections: [{ id: "one", from: 0, duration: 47 }, { id: "two", from: 47, duration: 75 }, { id: "three", from: 124, duration: 27 }, { id: "four", from: 151, duration: 20 }],
};

async function drawAll(name: string, options: { step?: number; browsers?: number } = {}, of = timeline) {
  const fake = fakeSegments();
  const drawer = openStretchDrawer({
    timeline: of, assetRoot: dir, sharedRoots: [], kits: [], renderCache: join(dir, `${name}-render`), cacheDir: join(dir, `${name}-cache`), step: options.step ?? 30, concurrency: 2, browsers: options.browsers ?? 1, open: fake.open,
  });
  const parts = partsOf(of);
  const files = parts.map((part) => join(dir, `${name}-${part.id}.mp4`));
  for (const [i, part] of parts.entries()) await drawer.draw(part, files[i]!, join(dir, name, part.id));
  await drawer.close();
  return { fake, parts, files };
}

describe("where a stretch is cut", () => {
  const cutsOf = (stretch: Stretch, step: number) => piecesOf(stretch, step).map(({ from, duration }) => [from, duration]);

  it("is at each segment of the episode's render", () => {
    expect(cutsOf({ from: 0, duration: 90 }, 30)).toEqual([[0, 30], [30, 30], [60, 30]]);
    expect(cutsOf({ from: 47, duration: 80 }, 30)).toEqual([[47, 13], [60, 30], [90, 30], [120, 7]]);
    expect(cutsOf({ from: 61, duration: 20 }, 30)).toEqual([[61, 20]]);
  });

  it("leaves no piece too short to join, and every frame in one piece", () => {
    for (let from = 0; from < 34; from += 1) for (let duration = 1; duration < 70; duration += 1) {
      const pieces = piecesOf({ from, duration }, 30);
      expect(pieces[0]!.from).toBe(from);
      expect(pieces.at(-1)!.from + pieces.at(-1)!.duration).toBe(from + duration);
      pieces.slice(1).forEach((piece, i) => expect(piece.from).toBe(pieces[i]!.from + pieces[i]!.duration));
      if (pieces.length > 1) expect(Math.min(...pieces.map((piece) => piece.duration))).toBeGreaterThanOrEqual(SHORTEST_PIECE);
    }
  });
});

describe("the parts of an episode, laid end to end", () => {
  it.each([["its render's segments", {}], ["two browsers", { browsers: 2 }], ["half-second segments", { step: 15 }], ["segments too short to join", { step: 3 }]] as const)(
    "are its frames, each once, the one that is there and at its time: %s", async (name, options) => {
      const { parts, files, fake } = await drawAll(name.replaceAll(" ", "-").replace("'", ""), options);
      expect(parts.map(({ id, duration }) => [id, duration])).toEqual([["one", 47], ["two", 75], ["before-three", 2], ["three", 27], ["four", 20]]);
      expect(parts.reduce((sum, part) => sum + part.duration, 0)).toBe(timeline.durationInFrames);
      const wanted = Array.from({ length: timeline.durationInFrames }, (_, frame) => levelAt(timeline, frame));
      const shown = levelsOf(...files);
      expect(shown).toHaveLength(171);
      const wrong = shown.flatMap((level, frame) => (Math.abs(level - wanted[frame]!) > 1 ? [{ frame, level, wanted: wanted[frame] }] : []));
      expect(wrong).toEqual([]);
      for (const [i, part] of parts.entries()) {
        expect(timesOf(files[i]!, 30)).toEqual(Array.from({ length: part.duration }, (_, frame) => frame));
        expect(await wrongPicture(files[i]!, timeline, part)).toBeNull();
      }
      expect(fake.opened()).toBe(0);
    });

  it("an item over the whole episode is in each part where it is in the episode, and starts again in none", async () => {
    const barred = { ...timeline, tracks: [...timeline.tracks, { id: "bar", type: "visual", z: 2, items: [still("bar", 0, 171)] }] };
    const { files } = await drawAll("barred", {}, barred);
    const shown = levelsOf(...files);
    expect(shown).toHaveLength(171);
    expect(shown.filter((level, frame) => Math.abs(level - levelAt(barred, frame)) > 1)).toEqual([]);
  });

  it("an item that is there from a piece's last frame, and one that ends before a piece, are where they are", async () => {
    // The first part is drawn as 0 to 30 and 30 to 47, the second from 47 to 60 and on.
    const flashing = { ...timeline, tracks: [...timeline.tracks, { id: "flash", type: "visual", z: 3, items: [still("at-the-end", 46, 1), still("from-the-last", 59, 9), still("to-the-first", 24, 7)] }] };
    const { files } = await drawAll("flashing", {}, flashing);
    expect(levelsOf(...files).flatMap((level, frame) => (Math.abs(level - levelAt(flashing, frame)) > 1 ? [frame] : []))).toEqual([]);
  });

  it("at two frames a second, whose segments are too short to join", async () => {
    const slow = { ...timeline, fps: 2, durationInFrames: 29, tracks: [{ id: "main", type: "visual", z: 0, items: [still("a", 0, 11), still("b", 11, 18)] }], sections: [{ id: "one", from: 0, duration: 13 }, { id: "two", from: 13, duration: 15 }] };
    const { files, parts } = await drawAll("slow", { step: 2 }, slow);
    expect(parts.map(({ id, duration }) => [id, duration])).toEqual([["one", 13], ["two", 15], ["after-two", 1]]);
    expect(levelsOf(...files).flatMap((level, frame) => (Math.abs(level - levelAt(slow, frame)) > 1 ? [frame] : []))).toEqual([]);
    for (const [i, part] of parts.entries()) expect(await wrongPicture(files[i]!, slow, part)).toBeNull();
  });

  it("a file with a frame too many, or too few, is not the part", async () => {
    const { files, parts } = await drawAll("counted");
    expect(await wrongPicture(files[0]!, timeline, { from: 0, duration: 46 })).toBe("the file has 47 frames, not 46");
    expect(await wrongPicture(files[0]!, timeline, { from: 0, duration: 48 })).toBe("the file has 47 frames, not 48");
    expect(await wrongPicture(files[1]!, { ...timeline, resolution: { width: 128, height: 72 } }, parts[1]!)).toMatch(/64×36/);
  });
});

it("takes the segments the episode's render kept, and leaves its cache as it was", async () => {
  const [entry, half, other] = ["a", "b", "c"].map((c) => c.repeat(64));
  const cache = join(dir, "kept-render");
  put(join(cache, "segments", `${entry}.mp4`), "a segment");
  put(join(cache, "segments", `${entry}.json`), "{}");
  put(join(cache, "segments", `${half}.mp4`), "its record is not there yet");
  put(join(cache, "segments", `.${other}.part`), "being written");
  const before = filesBelow(cache);
  await drawAll("kept");
  expect(filesBelow(cache)).toEqual(before);
  expect(Object.keys(filesBelow(join(dir, "kept-cache"))).sort()).toEqual([`segments/${entry}.json`, `segments/${entry}.mp4`, `segments/${half}.mp4`]);
});

describe("the parts of a timeline", () => {
  it("one, whole, with no sections", () => {
    expect(partsOf({ durationInFrames: 90 })).toEqual([{ id: "whole", title: null, from: 0, duration: 90 }]);
  });
  it("and the frames that are in no section", () => {
    expect(partsOf({ durationInFrames: 90, sections: [{ id: "a", from: 10, duration: 20 }, { id: "b", from: 40, duration: 40 }] }).map(({ id, from, duration }) => [id, from, duration]))
      .toEqual([["before-a", 0, 10], ["a", 10, 20], ["before-b", 30, 10], ["b", 40, 40], ["after-b", 80, 10]]);
  });
  it("be it one frame", () => {
    expect(partsOf({ durationInFrames: 30, sections: [{ id: "a", from: 1, duration: 9 }, { id: "b", from: 11, duration: 18 }] }).map(({ id, from, duration }) => [id, from, duration]))
      .toEqual([["before-a", 0, 1], ["a", 1, 9], ["before-b", 10, 1], ["b", 11, 18], ["after-b", 29, 1]]);
  });
  it("two that would be one file are both refused, and no other is", () => {
    const refused = (sections: { id: string; from: number; duration: number }[]) => partsOf({ durationInFrames: 30, sections }).filter((part) => part.refused).map(({ id }) => id);
    expect(refused([{ id: "Cup", from: 0, duration: 10 }, { id: "cup", from: 10, duration: 10 }, { id: "cat", from: 20, duration: 10 }])).toEqual(["Cup", "cup"]);
    expect(refused([{ id: "before-b", from: 0, duration: 5 }, { id: "b", from: 10, duration: 20 }])).toEqual(["before-b", "before-b"]);
  });
});

describe("what a part is made from", () => {
  const inputs = { kits: [], kitHashes: new Map<string, string>(), engine: "sha256:e" };
  const under = { spec: null, template: null };
  const of = (doc: any, id: string) => madeFrom(doc, partsOf(doc).find((part) => part.id === id)!, inputs);

  it("is the same wherever it comes to be in the episode, and by whatever names", () => {
    // Ten frames more at the start: all that follows is as it was, later, and numbered otherwise.
    const longer = structuredClone(timeline);
    longer.durationInFrames += 10;
    longer.sections = longer.sections.map((section: any, i: number) => (i === 0 ? { ...section, duration: section.duration + 10 } : { ...section, from: section.from + 10 }));
    longer.tracks[0].items = longer.tracks[0].items.map((item: any, i: number) => (i === 0 ? { ...item, duration: item.duration + 10 } : { ...item, id: `${item.id}-2`, from: item.from + 10 }));
    longer.tracks[1].items = longer.tracks[1].items.map((item: any) => ({ ...item, from: item.from + 10 }));
    longer.tracks[2].items = [];
    const silent = { ...timeline, tracks: [timeline.tracks[0], timeline.tracks[1], { ...timeline.tracks[2], items: [] }] };
    expect(whyStale(of(silent, "one"), of(longer, "one"), under, under).map(({ code }) => code)).toEqual(["spec"]);
    // The first picture ends in the second section, and may draw by how long it stays.
    expect(whyStale(of(silent, "two"), of(longer, "two"), under, under).map(({ code }) => code)).toEqual(["spec"]);
    for (const id of ["before-three", "three", "four"]) expect(whyStale(of(silent, id), of(longer, id), under, under), id).toEqual([]);
  });

  it("is each thing by which it would be drawn otherwise", () => {
    const changed = (edit: (doc: any) => void, id = "two") => {
      const other = structuredClone(timeline);
      edit(other);
      return whyStale(of(timeline, id), of(other, id), under, under).map(({ code }) => code);
    };
    const [main, over] = [0, 1];
    expect(changed(() => undefined)).toEqual([]);
    for (const [what, edit] of Object.entries<(doc: any) => void>({
      "its width": (doc) => { doc.resolution.width = 128; }, "its height": (doc) => { doc.resolution.height = 72; }, "its frame rate": (doc) => { doc.fps = 25; },
      "its safe zone": (doc) => { doc.profile.safeZone.top = 4; }, "its profile": (doc) => { doc.profile.id = "another"; },
    })) expect(changed(edit), what).toEqual(["format"]);
    for (const [what, edit] of Object.entries<(doc: any) => void>({
      "an item one frame later": (doc) => { doc.tracks[over].items[0].from += 1; },
      "an item one frame longer": (doc) => { doc.tracks[over].items[0].duration += 1; },
      "a transition in": (doc) => { doc.tracks[main].items[1].transitionIn.duration = 6; }, "no transition in": (doc) => { delete doc.tracks[main].items[1].transitionIn; },
      "a transition out": (doc) => { doc.tracks[main].items[1].transitionOut = { type: "crossfade", duration: 6 }; },
      "another kit": (doc) => { doc.tracks[over].items[0].kit = { name: "clip", version: "1.0.0" }; }, "other props": (doc) => { doc.tracks[over].items[0].props.fit = "contain"; },
      "what is over what": (doc) => { doc.tracks[over].z = -1; }, "an item less": (doc) => { doc.tracks[over].items.shift(); },
    })) expect(changed(edit), what).toEqual(["spec"]);
  });

  it("is of what is under it alone, to the frame", () => {
    // The part is frames 47 to 121.
    const beside = (from: number, duration: number) => {
      const doc = structuredClone(timeline);
      doc.tracks[0].items = [];
      doc.tracks[1].items = [still("near", from, duration)];
      doc.tracks[2].items = [{ id: "v", from, duration, asset: "voice" }];
      const { items, narration } = of(doc, "two");
      return [items.length, narration.length];
    };
    expect([beside(40, 7), beside(40, 8), beside(121, 5), beside(122, 5)]).toEqual([[0, 0], [1, 1], [1, 1], [0, 0]]);
  });

  it("is what a kit says a stretch of it reads, and not the rest of an item that is under every part", () => {
    const kit: any = { name: "score", version: "1.0.0", description: "", props: { safeParse: () => ({ success: true }) }, examples: [], component: () => null,
      segmentProps: ({ lines }: any, { from, to }: any) => lines.filter((line: any) => line.at <= to && line.at >= from) };
    const scored = (third: string) => ({ ...timeline, tracks: [{ id: "score", type: "visual", z: 0, items: [{ id: "score", from: 0, duration: 171, kit: { name: "score", version: "1.0.0" }, props: { lines: [{ at: 10, text: "a" }, { at: 130, text: third }] } }] }] });
    const parts = partsOf(timeline);
    const withKit = { ...inputs, kits: [kit], kitHashes: new Map([["score@1.0.0", "sha256:k"]]) };
    const changed = parts.filter((part) => whyStale(madeFrom(scored("b"), part, withKit), madeFrom(scored("c"), part, withKit), under, under).length > 0);
    expect(changed.map(({ id }) => id)).toEqual(["three"]);
    expect(madeFrom(scored("b"), parts[0]!, withKit).kits).toEqual({ "score@1.0.0": "sha256:k" });
  });

  it("is not the sounds that are no narration", () => {
    const sounding = (asset: string) => ({ ...timeline, assets: { [asset]: timeline.assets.voice }, tracks: [timeline.tracks[0], { id: "sound", type: "audio", items: [{ id: "s", from: 0, duration: 171, asset }] }] });
    for (const asset of ["sound-rain", "theme-jingle", "source-poem-sound-bell"]) expect(of(sounding(asset), "one").narration, asset).toEqual([]);
    for (const asset of ["narration", "narration-light", "source-poem-narration-light", "by-hand"]) expect(of(sounding(asset), "one").narration, asset).toHaveLength(1);
  });
});
