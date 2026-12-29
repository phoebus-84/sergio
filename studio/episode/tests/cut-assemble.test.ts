// ---------------------------------------------------------------------------
// An episode's cut laid from its sections and its sounds
// ---------------------------------------------------------------------------
// A real episode, compiled, its sections rendered (the frames are FFmpeg's), a
// music and an effect put in its timeline by hand as a release's compiler would.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MOST_CUT_SOURCES, acceptOutsideCut, checkUnitCut, cutHistory, cutPath, cutStatus, editCut, readCut, renderUnit, undoCut, type CutOp, type CutTimeline } from "@studio/film";
import { assembleEpisodeCut, type EpisodeAssembleOptions } from "../src/cut-assemble.js";
import { cutId } from "../src/cut-sounds.js";
import { writeEditTimeline } from "../src/episode-render.js";
import { renderSections } from "../src/sections.js";
import { editSpec, sha256 } from "../src/testing.js";
import { fakeSegments, filesBelow } from "./fake-segments.js";
import { dirOf, REF, sectioned } from "./sectioned.js";

vi.setConfig({ testTimeout: 60_000 });
vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));

const sine = (file: string, seconds: number, hertz = 440) => {
  mkdirSync(dirname(file), { recursive: true });
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=${hertz}:r=48000:d=${seconds}`, file]);
};

let made: string;
let root: string;
const dir = () => dirOf(root);
const at = (...names: string[]) => join(dir(), ...names);
const TIMELINE = () => at("artifacts", "edit-timeline.json");
const lay = (options: EpisodeAssembleOptions = {}) => assembleEpisodeCut(root, REF, options);
const track = (cut: CutTimeline, id: string) => cut.tracks.find((one) => one.id === id)!;
/** Change the stored timeline, as a person's edit does. */
const edit = (change: (doc: any) => void) => {
  const doc = JSON.parse(readFileSync(TIMELINE(), "utf-8"));
  change(doc);
  writeFileSync(TIMELINE(), JSON.stringify(doc));
};
/** What an assembly refuses, with nothing of the episode written. */
const refused = async (code: string, options: EpisodeAssembleOptions = {}) => {
  const before = filesBelow(dir());
  const error = await lay(options).then(() => { throw new Error("it was laid"); }, (one) => one);
  expect(error.code, error.message).toBe(code);
  expect(filesBelow(dir())).toEqual(before);
  expect(JSON.stringify([error.message, error.problems])).not.toContain(root);
  return error as { message: string; problems: { code: string; path: string; message: string; severity: string }[] };
};

beforeAll(async () => {
  made = await sectioned({ audio: (path, _take, seconds) => sine(path, seconds) });
  const home = dirOf(made);
  const { rendered, failed } = await renderSections(home, { episodeRef: REF, env: {}, open: fakeSegments().open });
  expect([rendered.length, failed]).toEqual([3, []]);
  // The channel's theme music, and an effect of the episode's.
  sine(join(made, "sample/themes/room/1.0.0/media/theme.wav"), 12, 220);
  sine(join(home, "assets/fx/bell.wav"), 1, 880);
  writeEditTimeline(home, { episodeRef: REF });
  const file = join(home, "artifacts/edit-timeline.json");
  const doc = JSON.parse(readFileSync(file, "utf-8"));
  const asset = (path: string) => ({ path, hash: sha256(readFileSync(join(home, path))), kind: "audio" });
  doc.assets["theme-music"] = asset("../../../../themes/room/1.0.0/media/theme.wav");
  doc.assets["sound-bell"] = asset("assets/fx/bell.wav");
  doc.tracks.push(
    { id: "music", name: "The theme", type: "audio", duck: { under: ["voice"], gain: 0.5, attack: 6, release: 15 }, items: [{ id: "bed", from: 0, duration: 300, asset: "theme-music", gain: 0.25, trimStart: 45, fadeIn: 30, transitionOut: { type: "fade", duration: 60 } }] },
    { id: "bells", type: "audio", muted: true, items: [{ id: "bell-2", from: 200, duration: 20, asset: "sound-bell" }, { id: "bell-1", from: 10, duration: 20, asset: "sound-bell", gain: 2 }] },
  );
  writeFileSync(file, JSON.stringify(doc));
}, 60_000);
let copies = 0;
beforeEach(() => {
  root = join(made, "..", `${made.split(/[\\/]/).at(-1)}-${copies += 1}`);
  cpSync(made, root, { recursive: true, preserveTimestamps: true });
  const here = root;
  return () => rmSync(here, { recursive: true, force: true });
});
afterAll(() => made && rmSync(made, { recursive: true, force: true }));

describe("an episode's cut is laid", () => {
  it("from its sections end to end, its takes and its music where the timeline plays them, as loud and as long", async () => {
    const { cut, notes, frames, notLaid } = await lay({ askedBy: "person" });
    const doc = JSON.parse(readFileSync(TIMELINE(), "utf-8"));
    expect(frames).toBe(doc.durationInFrames);
    expect(cut).toMatchObject({ unit: REF, revision: 1, format: { width: 64, height: 36, fps: 30 } });
    expect(cut.tracks.map(({ id, kind }) => [id, kind])).toEqual([["v1", "video"], ["voice", "audio"], ["music", "audio"], ["bells", "audio"]]);
    expect(track(cut, "v1").clips).toEqual([
      { id: "opening", label: "The room", source: { path: "output/sections/opening.mp4" }, at: 0, duration: 97 },
      { id: "cup", source: { path: "output/sections/cup.mp4" }, at: 97, duration: 108 },
      { id: "cat", source: { path: "output/sections/cat.mp4" }, at: 205, duration: 119 },
    ]);
    const voice = doc.tracks.find((one: any) => one.id === "voice").items;
    expect(voice.length).toBeGreaterThan(1);
    expect(track(cut, "voice").clips.map(({ id, at: from, duration, source }) => [id, from, duration, source.path])).toEqual(voice.map((item: any) => [item.id, item.from, item.duration, doc.assets[item.asset].path]));
    expect(track(cut, "music")).toEqual({
      id: "music", name: "The theme", kind: "audio", duck: { under: ["voice"], gain: -6.0206, attack: 0.2, release: 0.5 },
      clips: [{ id: "bed", source: { project: "themes/room/1.0.0/media/theme.wav" }, at: 0, duration: 300, in: 1.5, gain: -12.0412, fadeIn: 30, fadeOut: 60 }],
    });
    expect(track(cut, "bells")).toMatchObject({ muted: true, clips: [{ id: "bell-1", at: 10, gain: 6.0206 }, { id: "bell-2", at: 200 }] });
    expect(notes).toEqual(["picture: 3 sections, 10.80 s, on v1", `sound: voice, ${voice.length} clips`, "sound: music, 1 clip", "sound: bells, 2 clips, muted"]);
    expect(notLaid.map(({ code, items }) => [code, items])).toEqual([["loudness-range", undefined], ["in-picture", undefined], ["fade-curve", ["bed"]], ["duck-curve", ["music"]]]);
    // It is a cut that a render takes, and nothing of it is another file.
    expect(await checkUnitCut(root, REF)).toEqual([]);
    expect(cutStatus(root, REF).state).toBe("not-rendered");
  });

  it("is heard: its render has the narration in it", async () => {
    await lay();
    const render = await renderUnit(root, REF, { quality: "preview" });
    expect(render.frames).toBe(324);
    expect(render.result!.loudness!.before!.integrated).toBeGreaterThan(-50);
  });

  it("in one step of its history, by who asked, that undo takes back whole", async () => {
    await lay({ askedBy: "agent" });
    expect(cutHistory(root, REF).undo).toEqual([]); // the first: nothing was before it
    const first = readCut(root, REF).cut!;
    editCut(root, REF, [{ op: "remove-clip", clip: "bed" }, { op: "set-clip", clip: "cat", set: { duration: 40 } }] as CutOp[]);
    const second = readCut(root, REF).cut!;
    await lay({ replace: true, askedBy: "person", expectedRevision: 2 });
    expect(readCut(root, REF).cut!.tracks).toEqual(first.tracks);
    expect(cutHistory(root, REF).undo[0]).toMatchObject({ revision: 3, by: "assemble", askedBy: "person" });
    expect(undoCut(root, REF).cut).toEqual({ ...second, revision: 4 });
  });

  it("with an id a cut can have for one it cannot, the same each time, and two that begin alike stay two", async () => {
    const long = (end: string) => `${"m".repeat(90)}${end}`;
    edit((doc) => {
      doc.tracks.at(-1).id = long("a");
      doc.tracks.at(-2).id = long("b");
      doc.tracks.at(-1).items[0].id = "cup"; // a section's name too
    });
    const { cut } = await lay();
    const ids = cut.tracks.map(({ id }) => id);
    expect(ids.slice(2)).toEqual([cutId(long("b")), cutId(long("a"))]);
    expect(new Set(ids.map((id) => id.length <= 80))).toEqual(new Set([true]));
    expect(cut.tracks.flatMap(({ clips }) => clips.map(({ id }) => id))).toEqual(expect.arrayContaining(["cup", "cup-2"]));
    const again = await lay({ replace: true });
    expect(again.cut.tracks).toEqual(cut.tracks);
  });

  it("whole, where the timeline has no sections: one part", async () => {
    edit((doc) => { delete doc.sections; });
    await renderSections(dir(), { episodeRef: REF, env: {}, open: fakeSegments().open });
    expect(track((await lay()).cut, "v1").clips).toEqual([{ id: "whole", source: { path: "output/sections/whole.mp4" }, at: 0, duration: 324 }]);
  });

  it("with the frames that are in no section, by the parts they are", async () => {
    edit((doc) => { doc.sections = [{ id: "cup", from: 97, duration: 108 }]; });
    await renderSections(dir(), { episodeRef: REF, env: {}, open: fakeSegments().open });
    expect(track((await lay()).cut, "v1").clips.map(({ id, at: from, duration }) => [id, from, duration])).toEqual([["before-cup", 0, 97], ["cup", 97, 108], ["after-cup", 205, 119]]);
  });

  it("in the timeline a render would use, and its loudness, where none is stored", async () => {
    unlinkSync(TIMELINE());
    const { cut, notes } = await lay();
    const { loudness } = JSON.parse(readFileSync(join(dirOf(made), "artifacts/edit-timeline.json"), "utf-8")).profile;
    expect(cut.format).toMatchObject({ width: 64, height: 36, fps: 30 });
    expect(cut.master).toEqual({ loudness: { integrated: loudness.integrated, truePeak: loudness.truePeak } });
    expect(notes).toEqual(expect.arrayContaining([expect.stringMatching(/^laid from the timeline a render would build now.*no timeline yet/), expect.stringMatching(/^the master's loudness is set to the timeline's/)]));
    expect(existsSync(TIMELINE())).toBe(false);
  });
});

it("says when the stored timeline is no longer the episode's, and what was put in it by hand is not laid", async () => {
  mkdirSync(at("assets/sounds"), { recursive: true });
  sine(at("assets/sounds/new.wav"), 1);
  const { cut, notes } = await lay();
  expect(cut.tracks.map(({ id }) => id)).toEqual(["v1", "voice"]);
  expect(notes).toContainEqual(expect.stringMatching(/^laid from the timeline a render would build now, not from a stored one: assets\/sounds\/new\.wav added$/));
});

describe("what the timeline says and a cut cannot is named", () => {
  it("each with what it is of: a level beyond a cut's, fades that cross, an episode that loops", async () => {
    edit((doc) => {
      doc.loop = true;
      const [music, bells] = doc.tracks.slice(-2);
      music.duck = { under: ["voice"], gain: 0, attack: 900 };
      Object.assign(music.items[0], { fadeIn: 200, transitionOut: undefined, fadeOut: 200 });
      bells.items[0].gain = 0;
      bells.items[1].gain = 100;
    });
    const { cut, notLaid } = await lay();
    const [bed] = track(cut, "music").clips;
    expect([bed!.fadeIn, bed!.fadeOut]).toEqual([150, 150]);
    expect(track(cut, "music").duck).toEqual({ under: ["voice"], gain: -60, attack: 10, release: 0 });
    expect(track(cut, "bells").clips.map(({ gain }) => gain)).toEqual([24, -96]);
    expect(notLaid.filter(({ code }) => code === "level-limited").map(({ items }) => items)).toEqual([["music", "bell-2", "bell-1"], ["bed"]]);
    expect(notLaid.map(({ code }) => code)).toContain("loop");
  });

  it("and nothing is, when there is nothing", async () => {
    edit((doc) => {
      doc.tracks = doc.tracks.filter((one: any) => one.type === "visual" && one.id === "panels");
      for (const item of doc.tracks[0].items) { delete item.transitionIn; delete item.transitionOut; }
      doc.tracks[0].items = doc.tracks[0].items.map((item: any, i: number, all: any[]) => ({ ...item, duration: Math.min(item.duration, (all[i + 1]?.from ?? Infinity) - item.from) }));
    });
    await renderSections(dir(), { episodeRef: REF, env: {}, open: fakeSegments().open });
    const { cut, notes, notLaid } = await lay();
    expect(notLaid).toEqual([]);
    expect(cut.tracks.map(({ id }) => id)).toEqual(["v1"]);
    expect(notes.at(-1)).toMatch(/no sound track: the cut is silent/);
  });
});

describe("an assembly that cannot lay the whole lays nothing", () => {
  it("names each section with no file, or a file that is not what would be drawn, and why; and renders none", async () => {
    // One that is there, and is not the one that was rendered, is enough.
    const cat = readFileSync(at("output/sections/cat.mp4"));
    writeFileSync(at("output/sections/cat.mp4"), readFileSync(at("output/sections/cup.mp4")));
    expect((await refused("sections-not-current")).problems.map(({ code, path }) => [code, path])).toEqual([["stale", "output/sections/cat.mp4"]]);
    writeFileSync(at("output/sections/cat.mp4"), cat);
    unlinkSync(at("output/sections/cup.mp4"));
    editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
    const { message, problems } = await refused("sections-not-current");
    expect(message).toMatch(/pva_render_sections/);
    expect(problems.map(({ code, path }) => [code, path])).toEqual([["missing", "output/sections/cup.mp4"], ["stale", "output/sections/cat.mp4"]]);
    expect(problems[1]!.message).toMatch(/^cat is stale: .*it lasts 149 frames now, not 119/);
  });

  it("names each sound that is not there, is another, or is not the episode's to use", async () => {
    sine(join(root, "sample/themes/room/1.0.0/media/theme.wav"), 3);
    unlinkSync(at("assets/fx/bell.wav"));
    let { problems } = await refused("sounds-not-current");
    expect(problems.map(({ code, path }) => [code, path])).toEqual([["changed", "themes/room/1.0.0/media/theme.wav"], ["missing", "assets/fx/bell.wav"]]);
    const elsewhere = join(root, "outside.wav");
    sine(elsewhere, 1);
    symlinkSync(elsewhere, at("assets/fx/bell.wav"));
    mkdirSync(join(root, "sample/series/other/episodes/e"), { recursive: true });
    cpSync(elsewhere, join(root, "sample/series/other/episodes/e/a.wav"));
    edit((doc) => { doc.assets["theme-music"].path = "../../../other/episodes/e/a.wav"; });
    ({ problems } = await refused("sounds-not-current"));
    expect(problems.map(({ code, path }) => [code, path])).toEqual([["outside", "series/other/episodes/e/a.wav"], ["outside", "assets/fx/bell.wav"]]);
    edit((doc) => { doc.assets["theme-music"].path = "../../../../../elsewhere.wav"; });
    ({ problems } = await refused("sounds-not-current"));
    expect(problems[0]).toMatchObject({ code: "outside", path: "$.assets.theme-music" });
  });

  it("says that there is no timeline, or that it cannot be compiled", async () => {
    unlinkSync(at("assets/images/cat.png"));
    expect((await refused("no-sections")).message).toMatch(/cannot be compiled as it is/);
    unlinkSync(TIMELINE());
    rmSync(at("episode-spec.json"));
    rmSync(at("assets/images"), { recursive: true });
    expect((await refused("no-sections")).message).toMatch(/has no timeline .* none can be built yet/);
  });

  it("answers at once of a pipe, a folder or a link out where its timeline is, or what it is told by", async () => {
    const pipe = (path: string) => { rmSync(path, { recursive: true, force: true }); execFileSync("mkfifo", [path]); };
    const outside = join(root, "outside.json");
    renameSync(TIMELINE(), outside);
    symlinkSync(outside, TIMELINE());
    const said = async (options?: EpisodeAssembleOptions) => (await lay(options).then(() => null, (error) => error)) as { code: string; message: string };
    expect(await said()).toMatchObject({ code: "no-sections", message: expect.stringMatching(/edit-timeline\.json is a link that leads out/) });
    unlinkSync(TIMELINE());
    mkdirSync(TIMELINE());
    expect(await said()).toMatchObject({ code: "no-sections", message: expect.stringMatching(/no file/) });
    for (const name of ["artifacts/edit-timeline.json", "source/pins/a.json", "artifacts/timing.json", "episode-spec.json"]) {
      mkdirSync(dirname(at(name)), { recursive: true });
      pipe(at(name));
      expect(await said(), name).toMatchObject({ code: "no-sections", message: expect.stringContaining(`${name} is a `) });
      rmSync(at(name));
    }
    mkdirSync(at("artifacts/narration"), { recursive: true });
    writeFileSync(at("artifacts/narration/narration-manifest.json"), JSON.stringify({ finalWav: { path: "assets/takes/all.wav" } }));
    pipe(at("assets/takes/all.wav"));
    expect(await said()).toMatchObject({ code: "no-sections", message: expect.stringContaining("assets/takes/all.wav is a pipe") });
    expect(existsSync(cutPath(root, REF))).toBe(false);
  });

  it("refuses what only a film's takes, by name", async () => {
    const { problems } = await refused("bad-input", { media: "a.mp4", in: 1, seconds: 0, transition: { type: "dissolve", duration: 6 } });
    expect(problems.map(({ path }) => path)).toEqual(["$.transition", "$.media", "$.in", "$.seconds"]);
  });

  it("refuses to keep more of its files than a cut has room for", async () => {
    const { keepSources } = await import("@studio/film");
    const names = Array.from({ length: MOST_CUT_SOURCES + 1 }, (_, i) => `a/${i}.wav`);
    const cut = { tracks: [{ id: "a", kind: "audio", clips: names.map((path, i) => ({ id: `${i}`, source: { path }, at: i, duration: 1 })) }] } as unknown as CutTimeline;
    const hash = `sha256:${"0".repeat(64)}`;
    expect(() => keepSources(REF, cut, { path: Object.fromEntries(names.map((name) => [name, hash])), project: {} })).toThrow(expect.objectContaining({ code: "too-many-sources" }));
  });
});

describe("over a cut that is there", () => {
  const add = (to: string, id: string, more: object = {}): CutOp => ({ op: "add-clip", track: to, clip: { id, source: { path: "assets/fx/bell.wav" }, at: 0, duration: 10, ...more } }) as CutOp;

  it("is refused without replace, and leaves with it what the timeline does not have, and says so", async () => {
    editCut(root, REF, [add("a1", "by-hand"), { op: "set-marker", marker: { id: "m", at: 3 } }, { op: "set-master", set: { audio: [] } }] as CutOp[]);
    // On a track that is not laid: nothing is replaced, so nothing is asked.
    const first = await lay();
    expect(first.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^a1: not of the timeline, left as it was\. A voice or a music laid there by hand is now heard twice/), "1 marker: left where they were"]));
    expect(track(first.cut, "a1").clips.map(({ id }) => id)).toEqual(["by-hand"]);
    expect(first.cut.markers).toEqual([{ id: "m", at: 3 }]);

    editCut(root, REF, [{ op: "set-track", track: "music", set: { gain: -3, muted: true } }, add("music", "mine", { at: 310 })] as CutOp[]);
    await refused("cut-exists");
    await refused("cut-exists", { replace: false });
    const again = await lay({ replace: true });
    expect(again.cut.tracks.filter(({ kind }) => kind === "audio").map(({ id }) => id)).toEqual(["a1", "voice", "music", "bells"]);
    expect(track(again.cut, "music")).toMatchObject({ gain: -3, clips: [{ id: "bed" }] });
    expect(track(again.cut, "music").muted).toBeUndefined();
    expect(again.notes).toContain("music: the level and the effects the track had in the cut stay, and are not the timeline's");
  });

  it("is refused where a person locked a track that is laid, or a clip of one, whoever asks; and not for another track", async () => {
    await lay();
    const lock = (locked: boolean | null, op: "clip" | "track", id: string) => editCut(root, REF, [{ op: `set-${op}`, [op]: id, set: { locked } } as unknown as CutOp], { editor: "person" });
    for (const [what, id] of [["track", "v1"], ["clip", "cup"], ["track", "music"], ["clip", "bed"]] as const) {
      lock(true, what, id);
      for (const askedBy of ["person", "agent"] as const) for (const replace of [true, false]) await refused("locked", { replace, askedBy });
      lock(null, what, id);
    }
    editCut(root, REF, [{ op: "add-track", track: { id: "mine", kind: "audio", locked: true, clips: [{ id: "kept", source: { path: "assets/fx/bell.wav" }, at: 0, duration: 10, locked: true }] } }] as CutOp[]);
    expect(track((await lay({ replace: true, askedBy: "agent" })).cut, "mine").clips).toMatchObject([{ id: "kept", locked: true }]);
  });

  it("is guarded by the revision read, and waits for a person where the cut is held", async () => {
    await lay({ expectedRevision: 0 });
    await refused("revision-conflict", { expectedRevision: 0, replace: true });
    await refused("revision-conflict", { expectedRevision: 2, replace: true });
    editCut(root, REF, [{ op: "set-clip", clip: "cup", set: { locked: true } }] as CutOp[]);
    const cut = readCut(root, REF).cut!;
    delete track(cut, "v1").clips[1]!.locked;
    writeFileSync(cutPath(root, REF), JSON.stringify(cut));
    await refused("outside-change", { replace: true });
    acceptOutsideCut(root, REF, "person");
    expect((await lay({ replace: true })).cut.revision).toBe(3);
  });

  it("is refused at another frame rate, and laid at another size, which is said", async () => {
    await lay();
    const cut = readCut(root, REF).cut!;
    const { writeCut } = await import("@studio/film");
    writeCut(root, REF, { ...cut, format: { width: 128, height: 72, fps: 30 } });
    expect((await lay({ replace: true })).notes).toContain("the cut is 128×72, as it was, and the sections 64×36: they are fitted to it");
    writeCut(root, REF, { ...cut, format: { ...cut.format, fps: 24 } });
    expect((await refused("format-differs", { replace: true })).message).toMatch(/24 frames a second .* timeline 30/);
  });
});

describe("a file made again after the cut was laid", () => {
  const codes = async () => (await checkUnitCut(root, REF)).filter(({ code }) => code === "source-changed").map(({ message, severity }) => [severity, message.split(" is not ")[0]]);

  it("is said by the check, by its name, whatever became of its clip; and by none taken back or turned off", async () => {
    const { cut } = await lay();
    const take = track(cut, "voice").clips[0]!;
    editCut(root, REF, [{ op: "split-clip", clip: take.id, at: take.at + 5, newId: "half" }, { op: "remove-clip", clip: take.id }] as CutOp[]);
    expect(await codes()).toEqual([]);
    sine(at(take.source.path!), 9, 300);
    sine(join(root, "sample/themes/room/1.0.0/media/theme.wav"), 12, 330);
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x36:r=30:d=5", at("output/sections/cat.mp4")]);
    expect((await codes()).sort()).toEqual([["warning", "output/sections/cat.mp4"], ["warning", take.source.path], ["warning", "the channel's themes/room/1.0.0/media/theme.wav"]].sort());
    editCut(root, REF, [{ op: "set-clip", clip: "bed", set: { enabled: false } }] as CutOp[]);
    expect(await codes()).toHaveLength(2);
    // It stops no render.
    expect(cutStatus(root, REF).state).toBe("not-rendered");
  });

  it("says nothing of what is no hash there, and keeps that of a clip left on another track", async () => {
    const { cut } = await lay();
    expect((cut.metadata as any).assembled.sources.project).toEqual({ "themes/room/1.0.0/media/theme.wav": expect.stringMatching(/^sha256:/) });
    editCut(root, REF, [{ op: "add-track", track: { id: "mine", kind: "audio", clips: [{ id: "again", source: { path: "assets/fx/bell.wav" }, at: 0, duration: 10 }] } }] as CutOp[]);
    edit((doc) => { doc.tracks = doc.tracks.filter((one: any) => one.id !== "bells"); });
    const next = (await lay({ replace: true })).cut;
    expect((next.metadata as any).assembled.sources.path["assets/fx/bell.wav"]).toMatch(/^sha256:/);
    const { writeCut } = await import("@studio/film");
    for (const assembled of [null, 1, { sources: [] }, { sources: { path: { "output/sections/cat.mp4": "no hash" } } }]) {
      writeCut(root, REF, { ...readCut(root, REF).cut!, metadata: { assembled } });
      expect(await codes()).toEqual([]);
    }
  });
});
