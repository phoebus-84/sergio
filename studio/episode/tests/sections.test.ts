import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NoBrowserError } from "@av/remotion-composer";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { putFile, putMade, takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { validateEpisodeSections } from "@studio/contracts/src/episode-sections.mjs";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { NoSuchSection, readSections, renderSections, SectionsBusy, type SectionStatus } from "../src/sections.js";
import { approveSheet, decideSpec, editSpec, sha256 } from "../src/testing.js";
import { fakeSegments, filesBelow, put } from "./fake-segments.js";
import { dirOf, REF, restyled, sectioned } from "./sectioned.js";

/**
 * What the engine says of each section's file, and what a render of one does
 * (ADR-0117). The frames are FFmpeg's (fake-segments.ts).
 */

// Each test starts tens of FFmpeg processes, one after another: none waits for a time to pass.
vi.setConfig({ testTimeout: 60_000 });

let sheet: Error | null = null;
// The sheet-review gate has its own tests (sheet-review.test.ts).
vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => { if (sheet) throw sheet; } }));

/** Done where a file is about to be given its name. */
let placing: () => void = () => undefined;
vi.mock("@studio/contracts/src/unit-outputs.mjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@studio/contracts/src/unit-outputs.mjs")>();
  return { ...actual, placeOutputs: async (...args: Parameters<typeof actual.placeOutputs>) => { placing(); return actual.placeOutputs(...args); } };
});

let engine: string | null = null;
let kitCode: string | null = null;
vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await (await import("./fake-sheet.js")).withFakeSheet(importOriginal) as unknown as typeof import("@av/remotion-composer");
  return {
    ...actual,
    drawingCodeHash: () => engine ?? actual.drawingCodeHash(),
    kitLockHash: (name: string, version: string) => (kitCode !== null && name === "captions" ? kitCode : actual.kitLockHash(name, version)),
  };
});

/** The episode made once, with its sections rendered, and copied for each test. */
let made: string;
let root: string;
const dir = () => dirOf(root);
const at = (...names: string[]) => join(dir(), ...names);
const file = (id: string) => at("output", "sections", `${id}.mp4`);
/** The record of the file that is there; or of one that was. */
const record = (id: string, hash = sha256(readFileSync(file(id)))) => at(".cut", "sections", `${id}~${hash.slice(7, 23)}.json`);
const attempt = (id: string) => at(".cut", "sections", `${id}~attempt.json`);
/** Every section's file and every record, with their bytes. */
const all = () => ({ ...filesBelow(at("output")), ...filesBelow(at(".cut")) });
const opts = { episodeRef: REF };
const read = async () => (await readSections(dir(), opts)).sections;
const states = async () => Object.fromEntries((await read()).map(({ id, state }) => [id, state]));
const codes = (section: SectionStatus | undefined) => section?.reasons.map(({ code }) => code);
const one = async (id: string) => (await read()).find((section) => section.id === id)!;
const render = (more: object = {}, fake = fakeSegments()) => renderSections(dir(), { ...opts, env: {}, open: fake.open, ...more });
const CURRENT = { opening: "current", cup: "current", cat: "current" };

beforeAll(async () => {
  made = await sectioned();
  const { rendered, failed } = await renderSections(dirOf(made), { ...opts, env: {}, open: fakeSegments().open });
  expect(failed).toEqual([]);
  expect(rendered.map(({ id }) => id)).toEqual(["opening", "cup", "cat"]);
}, 60_000);
let copies = 0;
beforeEach(() => {
  sheet = null;
  placing = () => undefined;
  engine = null;
  kitCode = null;
  root = join(made, "..", `${made.split(/[\\/]/).at(-1)}-${copies += 1}`);
  cpSync(made, root, { recursive: true, preserveTimestamps: true });
  const here = root;
  return () => rmSync(here, { recursive: true, force: true });
});
afterAll(() => made && rmSync(made, { recursive: true, force: true }));

describe("a section rendered", () => {
  it("is a file and a record, at the section's name, and current", async () => {
    const answer = await readSections(dir(), opts);
    expect(answer).toMatchObject({ unit: "sample/poetry/morning", fps: 30, width: 64, height: 36, durationInFrames: 324, leftOver: [], problems: [] });
    expect(answer.sections.map(({ id, title, from, duration, state, reasons, rendering }) => ({ id, title, from, duration, state, reasons, rendering }))).toEqual([
      { id: "opening", title: "The room", from: 0, duration: 97, state: "current", reasons: [], rendering: false },
      { id: "cup", title: null, from: 97, duration: 108, state: "current", reasons: [], rendering: false },
      { id: "cat", title: null, from: 205, duration: 119, state: "current", reasons: [], rendering: false },
    ]);
    for (const { id, file: said } of answer.sections) {
      expect(said).toEqual({ path: `output/sections/${id}.mp4`, bytes: statSync(file(id)).size, hash: sha256(readFileSync(file(id))), frames: expect.any(Number), madeAt: expect.any(String), by: "agent" });
    }
    expect(Object.keys(filesBelow(at("output"))).sort()).toEqual(["cat", "cup", "opening"].map((id) => `sections/${id}.mp4`));
    expect(Object.keys(filesBelow(at(".cut"))).sort()).toEqual(["cat", "cup", "opening"].map((id) => record(id).slice(at(".cut").length + 1).split("\\").join("/")).sort());
    expect(existsSync(at(".making"))).toBe(false);
    // The episode's own render is not made by it, nor its timeline written.
    expect(existsSync(at("artifacts", "edit-timeline.json"))).toBe(false);
    expect(existsSync(at("output", "current.json"))).toBe(false);
  });

  it("says who asked", async () => {
    editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
    await render({ sections: ["cat"], by: { origin: "human", writer: "gateway", correlationId: "run-1" } });
    expect((await one("cat")).file!.by).toBe("human");
    expect(JSON.parse(readFileSync(record("cat"), "utf-8")).by).toEqual({ origin: "human", run: "run-1" });
    // The file is in the episode's history, as what any tool makes is: who asked for it, and what it replaced, kept.
    const lines = readFileSync(at("journal", "events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line)).filter((line) => line.correlationId === "run-1");
    expect(lines).toMatchObject([{ type: "file-changed", actor: "human", data: { path: "output/sections/cat.mp4", origin: "human", previous: expect.any(String) } }]);
  });

  it("takes the place of the one before in one go: who reads meanwhile has the whole of either, and its record says how long each is", async () => {
    editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
    const old = readFileSync(file("cat"));
    const said = await one("cat");
    // Opened before it is made, and read once it is in place.
    const reader = openSync(file("cat"), "r");
    const seen = new Set<string>();
    await render({ sections: ["cat"], onProgress: () => seen.add(sha256(readFileSync(file("cat")))) }, fakeSegments(() => { seen.add(sha256(readFileSync(file("cat")))); }));
    const now = await one("cat");
    expect(readFileSync(reader).equals(old)).toBe(true);
    closeSync(reader);
    expect([...seen].filter((hash) => hash !== said.file!.hash && hash !== now.file!.hash)).toEqual([]);
    expect(seen.has(said.file!.hash)).toBe(true);
    // A cut that cites the name was trimmed to the one before: both lengths are said.
    expect([said.file!.frames, said.duration, now.file!.frames, now.duration]).toEqual([119, 149, 149, 149]);
    expect(JSON.parse(readFileSync(record("cat"), "utf-8"))).toMatchObject({ file: { hash: now.file!.hash }, place: { duration: 149 }, replaces: { hash: said.file!.hash, frames: 119 } });
    expect(JSON.parse(readFileSync(record("cup"), "utf-8")).replaces).toBeNull();
  });

  it("freed, is missing, and said to have been freed; and can be made again", async () => {
    unlinkSync(file("cat"));
    expect(await one("cat")).toMatchObject({ state: "missing", file: null, reasons: [{ code: "not-rendered", message: "its file was freed, or taken away: it can be rendered again, for no money" }] });
    expect(await render()).toMatchObject({ rendered: [{ id: "cat" }], kept: ["opening", "cup"] });
    expect(await states()).toEqual(CURRENT);
  });

  it("is not made again while it is current; asked twice, it is one render", async () => {
    const before = all();
    const fake = fakeSegments();
    expect(await render({}, fake)).toMatchObject({ rendered: [], kept: ["opening", "cup", "cat"], failed: [] });
    expect(await render({ sections: ["cup"] }, fake)).toMatchObject({ rendered: [], kept: ["cup"] });
    expect(fake.drawn).toEqual([]);
    expect(all()).toEqual(before);
  });

  it("is refused by a name the episode does not have, with nothing begun", async () => {
    const before = filesBelow(dir());
    for (const id of ["cups", "../../x", "whole"]) await expect(render({ sections: ["cup", id] })).rejects.toBeInstanceOf(NoSuchSection);
    expect(filesBelow(dir())).toEqual(before);
  });
});

/** An hour from now: a file is then no longer one that was just written, and what it holds is remembered. */
const anHourOn = () => { const now = Date.now.bind(Date); vi.spyOn(Date, "now").mockImplementation(() => now() + 3_600_000); };
afterEach(() => { vi.restoreAllMocks(); });

describe("a section whose inputs changed is not current, and says why", () => {
  it("the spec, of that section alone", async () => {
    // Another picture for the cup: the cat's section, and the opening but for its last frames under the crossfade, are as they were.
    copyPicture("cat", "saucer");
    editSpec(dir(), (spec) => { spec.data.panels[2].assetId = "saucer"; });
    const [opening, cup, cat] = await read();
    expect(opening!.state).toBe("current");
    // The two panels cross over the join: both sections show the new one.
    expect([cup!.state, cat!.state]).toEqual(["stale", "stale"]);
    expect(codes(cat)).toEqual(["picture"]);
    expect(cat!.reasons[0]!.message).toBe("another picture or clip is under it: assets/images/saucer.png");
    const fake = fakeSegments();
    expect(await render({}, fake)).toMatchObject({ rendered: [{ id: "cup" }, { id: "cat" }], kept: ["opening"] });
    expect(await states()).toEqual(CURRENT);
  });

  it("the spec, by one more second at the end: what it does not reach stays", async () => {
    editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
    const [opening, cup, cat] = await read();
    expect(opening!.state).toBe("current");
    // The last picture comes in over the end of the cup's section, and may draw by how long it stays: a kit can.
    expect([cup!.state, codes(cup), cup!.duration]).toEqual(["stale", ["spec"], 108]);
    expect(cat).toMatchObject({ state: "stale", duration: 149, reasons: [{ code: "spec", message: "what is shown in this section changed: it lasts 149 frames now, not 119" }] });
  });

  it("the spec's words that reach no frame leave every section current", async () => {
    editSpec(dir(), (spec) => { spec.data.title = "Another morning"; spec.revision += 1; });
    expect(await states()).toEqual(CURRENT);
  });

  it("a picture replaced by another of the same name, size and date", async () => {
    const picture = at("assets", "images", "teacup.png");
    // Read and remembered first, as in a gateway that has been up for a day.
    const old = new Date(Date.now() - 86_400_000);
    utimesSync(picture, old, old);
    const { size, mtimeMs } = statSync(picture);
    anHourOn();
    expect(await states()).toEqual(CURRENT);
    writeFileSync(`${picture}.new`, "x".repeat(size));
    utimesSync(`${picture}.new`, old, old);
    renameSync(`${picture}.new`, picture);
    expect(statSync(picture)).toMatchObject({ size, mtimeMs });
    const [opening, cup, cat] = await read();
    expect([codes(opening), codes(cup), codes(cat)]).toEqual([["picture"], ["picture"], ["picture"]]);
    expect(cup!.reasons[0]!.message).toBe("another picture or clip is under it: assets/images/teacup.png");
  });

  it("a picture written over in its place, its date put back", async () => {
    const picture = at("assets", "images", "cat.png");
    // A whole second: a date put back by its milliseconds would be another.
    utimesSync(picture, 1_700_000_000, 1_700_000_000);
    const identity = () => { const { size, mtimeNs, ino } = statSync(picture, { bigint: true }); return [size, mtimeNs, ino]; };
    const before = identity();
    anHourOn();
    expect(await states()).toEqual(CURRENT);
    writeFileSync(picture, "y".repeat(Number(before[0])));
    utimesSync(picture, 1_700_000_000, 1_700_000_000);
    expect(identity()).toEqual(before);
    expect(await states()).toEqual({ opening: "current", cup: "stale", cat: "stale" });
  });

  it("a take of the narration made again, its words where they were", async () => {
    retake("light");
    const [opening, cup, cat] = await read();
    expect(opening).toMatchObject({ state: "stale", reasons: [{ code: "narration", message: "the narration under it was made again: assets/takes/light.wav" }] });
    expect([cup!.state, cat!.state]).toEqual(["current", "current"]);
  });

  it("the code of a kit", async () => {
    kitCode = `sha256:${"0".repeat(64)}`;
    for (const section of await read()) expect(section).toMatchObject({ state: "stale", reasons: [{ code: "kit", message: "the code of captions@1.1.0 changed" }] });
  });

  it("the code that draws", async () => {
    engine = `sha256:${"1".repeat(64)}`;
    for (const section of await read()) expect([section.state, codes(section)]).toEqual(["stale", ["engine"]]);
  });

  it("the series' style, by a new release of its template; and not by one that draws the same", async () => {
    await restyled(root, "cover");
    expect(await states()).toEqual(CURRENT);
    rmSync(join(dir(), "..", "..", "templates", "poetry-short", "1.1.0"), { recursive: true });
    await restyled(root, "contain");
    for (const section of await read()) {
      expect(codes(section)).toContain("style");
      expect(section.reasons[0]!.message).toBe("the series' style is poetry-short@1.1.0 now, not poetry-short@1.0.0, and draws this section otherwise");
    }
  });

  it("an episode that no longer compiles: nothing is said to be current, and what is there is said", async () => {
    unlinkSync(at("assets", "images", "cat.png"));
    const answer = await readSections(dir(), opts);
    expect(answer.problems).toMatchObject([{ code: "missing-asset" }]);
    expect(answer.sections.map(({ id, state, reasons }) => [id, state, reasons.map(({ code }) => code)])).toEqual([["opening", "stale", ["timeline"]], ["cup", "stale", ["timeline"]], ["cat", "stale", ["timeline"]]]);
    await expect(render()).rejects.toThrow(/cat/);
  });

  it("a person's edit of the timeline is what is drawn", async () => {
    const { writeEditTimeline } = await import("../src/episode-render.js");
    writeEditTimeline(dir(), opts);
    expect(await states()).toEqual(CURRENT);
    const path = at("artifacts", "edit-timeline.json");
    const doc = JSON.parse(readFileSync(path, "utf-8"));
    doc.tracks.find((track: any) => track.id === "captions").items[0].props.text = "by hand";
    writeFileSync(path, JSON.stringify(doc));
    expect((await read()).map(({ state }) => state)).toEqual(["stale", "current", "current"]);
  });

  it("a file a person put in the timeline by hand, which the spec names nowhere: a picture, a sound, or one kept outside the library", async () => {
    const { writeEditTimeline } = await import("../src/episode-render.js");
    writeEditTimeline(dir(), opts);
    const path = at("artifacts", "edit-timeline.json");
    const doc = JSON.parse(readFileSync(path, "utf-8"));
    const [picture, sound] = [at("assets", "mine.png"), at("assets", "mine.wav")];
    writeFileSync(picture, "a picture");
    writeFileSync(sound, "a sound");
    doc.assets.mine = { path: "assets/mine.png", hash: sha256(readFileSync(picture)), kind: "image" };
    doc.assets["mine-heard"] = { path: "assets/mine.wav", hash: sha256(readFileSync(sound)), kind: "audio" };
    doc.tracks.push({ id: "mine", type: "visual", z: 30, items: [{ id: "mine", from: 210, duration: 10, kit: { name: "still", version: "1.0.0" }, props: { src: { $asset: "mine" } } }] });
    doc.tracks.push({ id: "mine-heard", type: "audio", items: [{ id: "mine-heard", from: 110, duration: 10, asset: "mine-heard" }] });
    writeFileSync(path, JSON.stringify(doc));
    expect((await render()).rendered.map(({ id }) => id)).toEqual(["cup", "cat"]);
    expect(await states()).toEqual(CURRENT);
    writeFileSync(picture, "another picture");
    writeFileSync(sound, "another sound");
    expect((await read()).map(codes)).toEqual([[], ["narration"], ["picture"]]);
    writeFileSync(picture, "a picture");
    writeFileSync(sound, "a sound");
    expect(await states()).toEqual(CURRENT);
    // The same bytes, through a link that leads out: a render would not read them.
    const outside = `${root}-outside.png`;
    renameSync(picture, outside);
    symlinkSync(outside, picture);
    try {
      expect(codes(await one("cat"))).toEqual(["picture"]);
    } finally {
      rmSync(outside);
    }
  });
});

describe("a section's record is the engine's, and its name is of a file of its own", () => {
  it("no tool of the agent's, and no person's route, writes, links, moves or takes away in the folder", async () => {
    const before = all();
    const aside = at("aside.json");
    for (const by of ["agent", "human"] as const) {
      put(aside, "{}");
      for (const name of [record("cat"), attempt("cat"), at(".cut", "sections", "new.json")]) {
        for (const write of [() => putFile(name, "{}"), () => putMade(aside, name), () => takeAway(name)]) {
          await expect(askedThrough({ by, entry: "a tool" }, () => atTheDoors(root, write))).rejects.toMatchObject({ code: "ENGINE_RECORD" });
        }
      }
    }
    expect(all()).toEqual(before);
  });

  it("a name that is a link, a folder or a pipe is no section's file, wherever it leads", async () => {
    const outside = join(root, "..", `${root.split(/[\\/]/).at(-1)}-outside.mp4`);
    cpSync(file("cat"), outside);
    try {
      unlinkSync(file("cat"));
      symlinkSync(outside, file("cat"));
      expect(await one("cat")).toMatchObject({ state: "stale", file: null, reasons: [{ code: "file" }] });
      unlinkSync(file("cat"));
      mkdirSync(file("cat"));
      expect(await one("cat")).toMatchObject({ state: "stale", file: null, reasons: [{ code: "file" }] });
      rmSync(file("cat"), { recursive: true });
      // A render writes nothing through a link, be it one that leads out or to another file of the episode, and says so.
      const own = at("output", "render-1.mp4");
      writeFileSync(own, "the episode's render");
      for (const target of [outside, own]) {
        symlinkSync(target, file("cat"));
        const before = sha256(readFileSync(target));
        const { failed } = await render({ sections: ["cat"] });
        expect(failed[0]!.message).toMatch(/what is at output\/sections\/cat\.mp4 is a link, a folder or a device: nothing is written there/);
        expect(sha256(readFileSync(target))).toBe(before);
        expect((await one("cat")).state).toBe("failed");
        unlinkSync(file("cat"));
      }
      expect(await render({ sections: ["cat"] })).toMatchObject({ rendered: [{ id: "cat" }] });
      expect(await states()).toEqual(CURRENT);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it.each([["output", "sections"], [".cut", "sections"]])("the folder %s/%s itself a link: nothing is read or written through it", async (...names) => {
    const outside = `${root}-outside`;
    try {
      renameSync(at(...names), outside);
      symlinkSync(outside, at(...names), "junction");
      const before = filesBelow(outside);
      for (const section of await read()) expect(section).toMatchObject({ state: "stale", file: null, reasons: [{ code: "file" }] });
      await expect(render({ force: true })).rejects.toMatchObject({ code: "ENGINE_FOLDER" });
      expect(filesBelow(outside)).toEqual(before);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("another's record, another's file, or a record that is a link says nothing for it", async () => {
    // Asked of a section that is current: each of these alone is why it no longer is.
    expect(await one("cat")).toMatchObject({ state: "current" });
    const mine = readFileSync(record("cat"));
    const place = record("cat");
    const doc = JSON.parse(mine.toString());
    for (const [what, change] of Object.entries({
      "the opening's record": () => cpSync(record("opening"), place),
      "the opening's file": () => cpSync(file("opening"), file("cat")),
      "the opening's file and record, by its name": () => { cpSync(file("opening"), file("cat")); cpSync(record("opening"), record("cat")); },
      "half a record": () => writeFileSync(place, mine.subarray(0, 200)),
      "no record": () => unlinkSync(place),
      "a record that is a link": () => { renameSync(place, at("record.json")); symlinkSync(at("record.json"), place); },
      "a record of nothing": () => writeFileSync(place, JSON.stringify({ ...doc, madeFrom: {} })),
      "a record of other bytes": () => writeFileSync(place, JSON.stringify({ ...doc, file: { ...doc.file, hash: `sha256:${"0".repeat(64)}` } })),
      "a record of another section, of these bytes": () => writeFileSync(place, JSON.stringify({ ...doc, section: "opening" })),
      "a second name of another file": () => { unlinkSync(file("cat")); linkSync(file("opening"), file("cat")); },
    })) {
      cpSync(join(dirOf(made), "output"), at("output"), { recursive: true, force: true });
      rmSync(at(".cut"), { recursive: true });
      cpSync(join(dirOf(made), ".cut"), at(".cut"), { recursive: true });
      change();
      expect((await one("cat")).state, what).toBe("stale");
      rmSync(file("cat"), { force: true });
    }
  });

  it("a file changed where it is is not the one that was rendered", async () => {
    const bytes = readFileSync(file("cup"));
    const { atime, mtime } = statSync(file("cup"));
    bytes[bytes.length - 1]! ^= 1;
    writeFileSync(file("cup"), bytes);
    utimesSync(file("cup"), atime, mtime);
    expect(await one("cup")).toMatchObject({ state: "stale", reasons: [{ code: "file", message: "its file is not the one that was rendered: it was changed since" }] });
  });
});

describe("a render that does not end well", () => {
  const stale = () => { copyPicture("cat", "saucer"); editSpec(dir(), (spec) => { spec.data.panels[2].assetId = "saucer"; }); };
  const kept = () => [file("cat"), record("cat")].map((each) => sha256(readFileSync(each)));

  it("leaves the old file and record whole, and says why it failed; the others are made", async () => {
    stale();
    const before = kept();
    const fake = fakeSegments(({ from, segmentFrames }) => { if (segmentFrames === 30 && from >= 210) throw new Error("the browser is gone"); });
    expect(await render({}, fake)).toMatchObject({ rendered: [{ id: "cup" }], kept: ["opening"], failed: [{ id: "cat", message: "the browser is gone" }] });
    expect(kept()).toEqual(before);
    expect(await one("cat")).toMatchObject({ state: "failed", rendering: false, file: { hash: before[0] }, reasons: [{ code: "error", message: "its last render failed: the browser is gone" }, { code: "picture" }] });
    // What is to be made is another thing now: the failure is not of it.
    editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
    expect((await one("cat")).state).toBe("stale");
    expect(await render()).toMatchObject({ failed: [], rendered: [{ id: "cup" }, { id: "cat" }] });
    expect(await states()).toEqual(CURRENT);
    expect(Object.keys(all()).filter((name) => name.includes("attempt"))).toEqual([]);
  });

  it("a file with other frames than the section's is not put in place", async () => {
    stale();
    const before = kept();
    const short = fakeSegments();
    const open = (async (options: any) => {
      const drawer = await short.open(options);
      return { ...drawer, draw: async (chunk: any) => {
        const drawn = await drawer.draw(chunk);
        cpSync(file("opening"), drawn.segments.at(-1)!.file);
        return drawn;
      } };
    }) as never;
    expect((await render({ sections: ["cat"], open })).failed).toMatchObject([{ id: "cat", message: expect.stringMatching(/has 30 frames|frames, not/) }]);
    // Nor when it is one piece, which joins no other.
    expect((await render({ sections: ["cat"], open, env: { AVG_RENDER_SEGMENT_FRAMES: "1000" } })).failed).toMatchObject([{ id: "cat", message: expect.stringMatching(/what was drawn is not the section: .*97 frames, not 119/) }]);
    expect(kept()).toEqual(before);
    expect((await one("cat")).state).toBe("failed");
  });

  it("stopped by who asked, it leaves everything as it was, and did not fail", async () => {
    stale();
    const before = all();
    const stop = new AbortController();
    const fake = fakeSegments(() => stop.abort(new Error("stopped by the operator")));
    await expect(render({ sections: ["cat"], signal: stop.signal }, fake)).rejects.toThrow("stopped by the operator");
    expect(all()).toEqual(before);
    expect((await one("cat")).state).toBe("stale");
    expect(existsSync(at(".making"))).toBe(false);
  });

  it("a picture changed while it is drawn: what was drawn is not put in place", async () => {
    stale();
    const before = kept();
    const fake = fakeSegments(() => { writeFileSync(at("assets", "images", "saucer.png"), "changed meanwhile"); });
    const { failed } = await render({ sections: ["cat"] }, fake);
    expect(failed[0]!.message).toMatch(/the episode changed while it was drawn: the picture or clip assets\/images\/saucer\.png is not the file/);
    expect(kept()).toEqual(before);
    expect((await one("cat")).state).toBe("stale");
  });

  it("that has no browser to be drawn with says it by the code, and what to do", async () => {
    const open = async () => { throw new NoBrowserError("not-fetched", `could not be fetched into ${dir()}`); };
    const { failed } = await render({ sections: ["cat"], force: true, open });
    expect(failed).toEqual([{ id: "cat", message: expect.stringMatching(/^the headless Chrome .+ connect the machine to the internet/), refusal: { code: "no-browser", why: "not-fetched" } }]);
  });

  it("stopped as the file is given its name, its record is there already, and the old file keeps its own", async () => {
    stale();
    const before = [readFileSync(file("cat")), readFileSync(record("cat"))];
    const recordsOfCat = () => Object.keys(filesBelow(at(".cut", "sections"))).filter((name) => name.startsWith("cat~") && !name.endsWith("~attempt.json"));
    let there: string[] = [];
    placing = () => { there = recordsOfCat(); throw new Error("stopped here"); };
    expect((await render({ sections: ["cat"] })).failed).toEqual([{ id: "cat", message: "stopped here" }]);
    expect(there).toHaveLength(2);
    expect([readFileSync(file("cat")), readFileSync(record("cat"))]).toEqual(before);
    expect(await one("cat")).toMatchObject({ state: "failed", reasons: [{ code: "error" }, { code: "picture" }] });
  });

  it("whichever file is there is told by its own record: stopped between the record and the file, or put back after", async () => {
    stale();
    await render({ sections: ["cat"] });
    expect(await one("cat")).toMatchObject({ state: "current", reasons: [] });
    const drawn = readFileSync(file("cat"));
    // The record is there and the file is not yet; or the file before was put back from the history: the old one, by its own.
    cpSync(join(dirOf(made), "output", "sections", "cat.mp4"), file("cat"));
    expect(await one("cat")).toMatchObject({ state: "stale", reasons: [{ code: "picture" }] });
    // What it was made from comes back too: it is what would be drawn.
    editSpec(dir(), (spec) => { spec.data.panels[2].assetId = "cat"; });
    expect((await one("cat")).state).toBe("current");
    writeFileSync(file("cat"), drawn);
    expect((await one("cat")).state).toBe("stale");
  });
});

describe("a section no file can be named after", () => {
  /** The episode with the sections `edit` makes of its own, as a person writes them in its timeline. */
  const withSections = async (edit: (sections: { id: string; from: number; duration: number }[]) => void) => {
    const { writeEditTimeline } = await import("../src/episode-render.js");
    writeEditTimeline(dir(), opts);
    const path = at("artifacts", "edit-timeline.json");
    const doc = JSON.parse(readFileSync(path, "utf-8"));
    edit(doc.sections);
    writeFileSync(path, JSON.stringify(doc));
  };

  it("for its length is refused in words, and the others are answered and rendered", async () => {
    const long = "x".repeat(260);
    await withSections((sections) => { sections[1]!.id = long; sections[2]!.duration -= 5; });
    const answer = await readSections(dir(), opts);
    expect(validateEpisodeSections("EpisodeSections", answer)).toEqual([]);
    expect(answer.sections).toMatchObject([
      { id: "opening", state: "current" },
      { id: long, state: "missing", file: null, reasons: [{ code: "name", message: "its name has 260 characters, and a file's here has 128 at most: give the section a shorter id" }] },
      { id: "cat", state: "stale" }, { id: "after-cat", state: "missing", reasons: [{ code: "not-rendered" }] },
    ]);
    const made = await render();
    expect(made).toMatchObject({ rendered: [{ id: "cat" }, { id: "after-cat" }], kept: ["opening"], failed: [{ id: long, message: expect.stringMatching(/^its name has 260 characters/) }] });
    expect(JSON.stringify([answer, made])).not.toContain(root);
  });

  it("the longest that is taken is rendered, replaced and kept", async () => {
    const longest = "y".repeat(128);
    await withSections((sections) => { sections[1]!.id = longest; });
    expect(await render({ sections: [longest] })).toMatchObject({ rendered: [{ id: longest }], failed: [] });
    expect(await render({ sections: [longest], force: true })).toMatchObject({ rendered: [{ id: longest }], failed: [] });
    expect((await one(longest)).state).toBe("current");
  });

  it("because it is another's is refused with what the two are, and the others are answered and rendered", async () => {
    await withSections((sections) => { sections[0]!.id = "before-cat"; sections[1]!.duration -= 10; });
    const [real, cup, gap, cat] = await read();
    expect([real!.id, gap!.id, cup!.state, cat!.state]).toEqual(["before-cat", "before-cat", "stale", "current"]);
    expect(real!.reasons).toEqual([{ code: "name", message: 'the section "before-cat" and the frames before the section "cat" would have one file, "before-cat.mp4", on a disk that does not tell capitals apart: give one of the sections another id' }]);
    expect(gap!.reasons[0]!.message).toMatch(/^the frames before the section "cat" and the section "before-cat" would have one file/);
    expect(await render()).toMatchObject({ rendered: [{ id: "cup" }], kept: ["cat"], failed: [{ id: "before-cat" }, { id: "before-cat" }] });
  });

  it("because it became another's, says the file that is there from before", async () => {
    await withSections((sections) => { sections[0]!.id = "Cat"; });
    expect(await render({ sections: ["opening"] }).then(() => null, (error: Error) => error)).toBeInstanceOf(NoSuchSection);
    const [upper, , lower] = await read();
    // The cat's file is there, and is said; none was rendered as "Cat", but where a disk takes the two for one.
    const folds = existsSync(file("CAT"));
    expect(upper).toMatchObject({ id: "Cat", state: folds ? "stale" : "missing", reasons: [{ code: "name" }] });
    expect(lower).toMatchObject({ id: "cat", state: "stale", reasons: [{ code: "name" }], file: { path: "output/sections/cat.mp4", bytes: statSync(file("cat")).size, by: "agent" } });
    const { leftOver } = await readSections(dir(), opts);
    expect(leftOver).toEqual([{ path: "output/sections/opening.mp4", bytes: statSync(file("opening")).size, citedByCut: false }]);
  });
});

it("draws nothing into a cache that is a link, wherever it leads", async () => {
  const outside = `${root}-outside`;
  try {
    for (const names of [[".cache"], [".cache", "remotion-sections"], [".cache", "remotion-sections", "segments"], [".cache", "remotion-sections", "video"]]) {
      rmSync(at(".cache"), { recursive: true, force: true });
      mkdirSync(join(outside, "segments"), { recursive: true });
      mkdirSync(at(...names.slice(0, -1)), { recursive: true });
      symlinkSync(outside, at(...names), "junction");
      const before = all();
      const refused = await render({ sections: ["cat"], force: true }).then(() => null, (error: Error & { code?: string }) => error);
      expect([refused?.code, refused?.message], names.join("/")).toEqual(["ENGINE_FOLDER", expect.stringMatching(new RegExp(`^${names.join("/")} is not a folder of its own`))]);
      expect(filesBelow(outside)).toEqual({});
      expect(all()).toEqual(before);
    }
    // The render's own is only read: one that is a link is not, and what is needed is drawn.
    rmSync(at(".cache"), { recursive: true, force: true });
    mkdirSync(at(".cache"));
    put(join(outside, "segments", `${"a".repeat(64)}.mp4`), "someone's");
    symlinkSync(outside, at(".cache", "remotion"), "junction");
    expect(await render({ sections: ["cat"], force: true })).toMatchObject({ rendered: [{ id: "cat" }] });
    expect(filesBelow(at(".cache", "remotion-sections"))).toEqual({});
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

it("puts no section in place when a folder of either cache became a link while it was drawn, and says which", async () => {
  editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
  mkdirSync(at(".cache", "remotion"), { recursive: true });
  mkdirSync(at("elsewhere"));
  const before = [readFileSync(file("cat")), readFileSync(record("cat"))];
  for (const place of [".cache/remotion-sections/segments", ".cache/remotion/segments"]) {
    const fake = fakeSegments(() => { rmSync(at(place), { recursive: true, force: true }); symlinkSync(at("elsewhere"), at(place), "junction"); });
    expect((await render({ sections: ["cat"] }, fake)).failed).toEqual([{ id: "cat", message: expect.stringMatching(new RegExp(`^${place} became a link, or a file, while it was drawn`)) }]);
    rmSync(at(place));
    expect([readFileSync(file("cat")), readFileSync(record("cat"))]).toEqual(before);
    expect(await one("cat")).toMatchObject({ state: "failed" });
  }
  expect(await render({ sections: ["cat"] })).toMatchObject({ rendered: [{ id: "cat" }], failed: [] });
});

it("keeps what it draws in a cache of the sections' own, and nothing in the render's", async () => {
  put(at(".cache", "remotion", "segments", `${"a".repeat(64)}.mp4`), "the render's");
  const before = filesBelow(at(".cache", "remotion"));
  const fake = fakeSegments();
  await render({ force: true }, fake);
  // Whole segments and ends alike.
  expect(fake.drawn.length).toBeGreaterThan(6);
  expect([...new Set(fake.drawn.map(({ cacheDir }) => cacheDir))]).toEqual([at(".cache", "remotion-sections")]);
  expect(filesBelow(at(".cache", "remotion"))).toEqual(before);
});

describe("what holds a render of the episode holds this one", () => {
  it("a spec sent back", async () => {
    decideSpec(dir(), REF, "rejected", "another ending");
    await expect(render({ force: true })).rejects.toThrow(/another ending/);
  });
  it("a layout sheet nobody approved", async () => {
    sheet = new Error("nobody has approved the current layout sheet");
    await expect(render({ force: true })).rejects.toBe(sheet);
    // What is current already is answered all the same: nothing is drawn.
    expect(await render()).toMatchObject({ rendered: [], kept: ["opening", "cup", "cat"] });
  });
  it("and another process at work on its sections", async () => {
    const before = all();
    const { realpathSync } = await import("node:fs");
    await withNameHeld(root, `sections of ${realpathSync(dir())}`, async () => {
      await expect(render({ force: true })).rejects.toBeInstanceOf(SectionsBusy);
    }, () => new Error("held"));
    expect(all()).toEqual(before);
  });
  it("two asked at once: one draws, the other is told", async () => {
    const both = await Promise.allSettled([render({ sections: ["cup"], force: true }), render({ sections: ["cup"], force: true })]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((both.find(({ status }) => status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(SectionsBusy);
  });
});

it("says which is being made, and of what is there where it stands", async () => {
  editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
  const seen: SectionStatus[] = [];
  const fake = fakeSegments(async () => { if (seen.length === 0) seen.push(await one("cat")); });
  await render({ sections: ["cat"] }, fake);
  expect(seen).toMatchObject([{ state: "stale", rendering: true, reasons: [{ code: "spec" }] }]);
  expect(await one("cat")).toMatchObject({ state: "current", rendering: false });
});

it("says which files the episode's cut cites, there or not; and that it is not known of a cut that cannot be read", async () => {
  const said = async () => Object.fromEntries((await read()).map(({ id, citedByCut }) => [id, citedByCut]));
  expect(await said()).toEqual({ opening: false, cup: false, cat: false });
  const cut = (text: string) => { mkdirSync(at("artifacts"), { recursive: true }); writeFileSync(at("artifacts", "cut.json"), text); };
  cut(JSON.stringify({ tracks: [{ clips: [{ source: { path: "output/sections/cup.mp4" } }, { enabled: false, source: { path: "output/sections/cat.mp4" } }, { source: { path: "output/sections/more.mp4" } }] }] }));
  expect(await said()).toEqual({ opening: false, cup: true, cat: true });
  // Gone, as one freed is, its clip cites it still: by its path, however that is written.
  for (const id of ["cup", "cat"]) rmSync(file(id), { force: true });
  cut(JSON.stringify({ tracks: [{ clips: [{ source: { path: "output/sections/cup.mp4" } }, { source: { path: "./output//sections/cat.mp4" } }, { source: { path: "output/sections/more.mp4" } }] }] }));
  expect(await said()).toEqual({ opening: false, cup: true, cat: true });
  mkdirSync(at("output", "sections"), { recursive: true });
  for (const id of ["more", "other"]) writeFileSync(at("output", "sections", `${id}.mp4`), "x");
  expect((await readSections(dir(), opts)).leftOver.map(({ path, citedByCut }) => [path, citedByCut])).toEqual([["output/sections/more.mp4", true], ["output/sections/other.mp4", false]]);
  cut("{");
  expect(await said()).toEqual({ opening: null, cup: null, cat: null });
});

it("names the files of sections the episode has no more", async () => {
  editSpec(dir(), (spec) => { spec.data.panels.pop(); });
  const answer = await readSections(dir(), opts);
  expect(answer.sections.map(({ id }) => id)).toEqual(["opening", "cup"]);
  expect(answer.leftOver).toEqual([{ path: "output/sections/cat.mp4", bytes: statSync(file("cat")).size, citedByCut: false }]);
});

function copyPicture(from: string, to: string): void {
  writeFileSync(at("assets", "images", `${to}.png`), `another ${from}`);
}

/** The same words at the same times, in another reading. */
function retake(id: string): void {
  const takes = JSON.parse(readFileSync(at("artifacts", "narration", "takes.json"), "utf-8"));
  const take = takes.takes.find((each: any) => each.id === id);
  writeFileSync(at(take.audio.path), `another reading of ${id}`);
  take.audio.hash = sha256(readFileSync(at(take.audio.path)));
  const timing = JSON.parse(readFileSync(at(take.timing.path), "utf-8"));
  timing.audio.hash = take.audio.hash;
  writeFileSync(at(take.timing.path), JSON.stringify(timing));
  take.timing.hash = sha256(readFileSync(at(take.timing.path)));
  writeFileSync(at("artifacts", "narration", "takes.json"), JSON.stringify(takes));
}

describe("a program that is killed, or cannot write", () => {
  it("leaves the old file and record whole, is said to have failed as soon as it is gone, and the next render ends it", async () => {
    const { spawn } = await import("node:child_process");
    const { makeLayoutSheet } = await import("../src/layout-sheet.js");
    // The worker is a program as any: held by the sheet, which a person approved.
    await makeLayoutSheet(dir(), opts);
    approveSheet(dir(), REF);
    const before = all();
    const worker = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "sections.worker.ts"), dir(), "2"], { cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "inherit"] });
    const gone = new Promise((ended) => worker.on("exit", ended));
    await new Promise<void>((begun, never) => {
      worker.stdout.once("data", () => begun());
      worker.once("exit", () => never(new Error("the worker ended before it drew")));
    });
    // It was current, and is while another is made.
    expect(await one("cat")).toMatchObject({ state: "current", rendering: true });
    copyPicture("cat", "saucer");
    worker.kill("SIGKILL");
    await gone;
    const { "sections/cat~attempt.json": tried, ...left } = all();
    expect(tried).toBeDefined();
    expect(left).toEqual(before);
    // Where the system does not tell that it is gone, it is so once its lease has run out, and a render is refused until then.
    if (process.platform !== "linux") {
      expect(await one("cat")).toMatchObject({ rendering: true });
      await expect(render({ sections: ["cat"], force: true })).rejects.toBeInstanceOf(SectionsBusy);
      return;
    }
    expect(await one("cat")).toMatchObject({ state: "current", rendering: false });
    // One that was not current is said to have failed.
    unlinkSync(record("cat"));
    expect(await one("cat")).toMatchObject({ state: "failed", rendering: false, file: { bytes: statSync(file("cat")).size }, reasons: [{ code: "interrupted" }, { code: "record" }] });
    // Nobody holds the episode's sections any more: the next render begins at once.
    expect(await render({ sections: ["cat"] })).toMatchObject({ rendered: [{ id: "cat" }], failed: [] });
    expect(await states()).toEqual(CURRENT);
  });

  it("a disk with no room for the new file: the old one stays, and why is said", async () => {
    copyPicture("cat", "saucer");
    editSpec(dir(), (spec) => { spec.data.panels[2].assetId = "saucer"; });
    const before = [file("cat"), record("cat")].map((each) => sha256(readFileSync(each)));
    const fake = fakeSegments(() => { throw new Error(`Command failed: ffmpeg -y ${at(".making", "a", "x.mp4")}\n${at(".making", "a", "x.mp4")}: No space left on device`); });
    expect((await render({ sections: ["cat"] }, fake)).failed).toEqual([{ id: "cat", message: expect.stringMatching(/^\.making.a.x\.mp4: No space left on device$/) }]);
    expect([file("cat"), record("cat")].map((each) => sha256(readFileSync(each)))).toEqual(before);
    expect(await one("cat")).toMatchObject({ state: "failed", reasons: [{ code: "error", message: expect.stringMatching(/No space left on device/) }, { code: "picture" }] });
  });
});
