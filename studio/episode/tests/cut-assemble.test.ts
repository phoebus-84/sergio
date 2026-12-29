// ---------------------------------------------------------------------------
// An episode's cut laid from its sections and its sounds
// ---------------------------------------------------------------------------
// A real episode, compiled, its sections rendered (the frames are FFmpeg's), a
// music and an effect put in its timeline by hand as a release's compiler would.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MOST_CUT_SOURCES, acceptOutsideCut, checkUnitCut, cutHistory, cutPath, cutStatus, editCut, hashHeld, holdingCut, readCut, renderUnit, undoCut, writeCut, type CutOp, type CutTimeline } from "@studio/film";
import { assembleEpisodeCut, type EpisodeAssembleOptions } from "../src/cut-assemble.js";
import { cutId } from "../src/cut-sounds.js";
import { writeEditTimeline } from "../src/episode-render.js";
import { readSections, renderSections } from "../src/sections.js";
import { editSpec, sha256 } from "../src/testing.js";
import { fakeSegments, filesBelow } from "./fake-segments.js";
import { dirOf, REF, sectioned } from "./sectioned.js";

vi.setConfig({ testTimeout: 60_000 });
/** Told where an assembly comes to wait for the cut's lock. */
let atTheLock: () => void = () => undefined;
vi.mock("@studio/film", async (importOriginal) => {
  const film = await importOriginal<typeof import("@studio/film")>();
  return { ...film, whenCutIsFree: ((...asked: Parameters<typeof film.whenCutIsFree>) => { atTheLock(); return film.whenCutIsFree(...asked); }) as typeof film.whenCutIsFree };
});
/** Said by a spec's compiler as it fails, when it is to. */
let failing: string | null = null;
vi.mock("../src/series-compile.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/series-compile.js")>();
  return { ...actual, compileEpisode: (...asked: Parameters<typeof actual.compileEpisode>) => (failing === null ? actual.compileEpisode(...asked) : { ok: false as const, problems: [{ code: "compiler-error", message: failing, path: `${failing}#$` }] }) };
});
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
  atTheLock = () => undefined;
  failing = null;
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
    expect(notLaid.filter(({ code }) => code === "level-limited").map(({ items }) => items)).toEqual([["music", "bell-1"], ["bell-2"], ["bed"]]);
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
    // And so is one that is the file that was rendered, of what the section no longer is.
    editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
    expect((await refused("sections-not-current")).problems.map(({ code, path }) => [code, path])).toEqual([["stale", "output/sections/cup.mp4"], ["stale", "output/sections/cat.mp4"]]);
    unlinkSync(at("output/sections/cup.mp4"));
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
    expect(() => keepSources(REF, cut, { path: Object.fromEntries(names.map((name) => [name, { hash, bytes: 1 }])), project: {} })).toThrow(expect.objectContaining({ code: "too-many-sources" }));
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
    expect((cut.metadata as any).assembled.sources.project).toEqual({ "themes/room/1.0.0/media/theme.wav": { hash: expect.stringMatching(/^sha256:/), bytes: expect.any(Number) } });
    editCut(root, REF, [{ op: "add-track", track: { id: "mine", kind: "audio", clips: [{ id: "again", source: { path: "assets/fx/bell.wav" }, at: 0, duration: 10 }] } }] as CutOp[]);
    edit((doc) => { doc.tracks = doc.tracks.filter((one: any) => one.id !== "bells"); });
    const next = (await lay({ replace: true })).cut;
    expect((next.metadata as any).assembled.sources.path["assets/fx/bell.wav"].hash).toMatch(/^sha256:/);
    for (const assembled of [null, 1, { sources: [] }, { sources: { path: { "output/sections/cat.mp4": "no hash" } } }, { sources: { path: { "output/sections/cat.mp4": { hash: "none", bytes: 1 } } } }, ...["9", -1, 1.5, null].map((bytes) => ({ sources: { path: { "output/sections/cat.mp4": { hash: `sha256:${"0".repeat(64)}`, bytes } } } }))]) {
      writeCut(root, REF, { ...readCut(root, REF).cut!, metadata: { assembled } });
      expect(await codes()).toEqual([]);
    }
  });
});

describe("a file too large, or no file, is refused at once and not read", () => {
  const GIB = 1024 ** 3;
  const sparse = (file: string, bytes = 60 * GIB) => { rmSync(file, { recursive: true, force: true }); writeFileSync(file, ""); truncateSync(file, bytes); };
  const theme = () => join(root, "sample/themes/room/1.0.0/media/theme.wav");
  const at_once = async <T>(work: () => Promise<T>): Promise<T> => {
    const began = Date.now();
    const answer = await Promise.race([work(), new Promise<never>((_, late) => { setTimeout(() => late(new Error("it was not answered in 10 seconds")), 10_000).unref(); })]);
    expect(Date.now() - began).toBeLessThan(10_000);
    return answer;
  };
  /** `refused`, by the state of the disk and not by its bytes: one of these files is 60 GiB. */
  const not = (options?: EpisodeAssembleOptions) => at_once(() => lay(options).then(() => { throw new Error("it was laid"); }, (error) => error)) as Promise<{ code: string; message: string; problems: { code: string; path: string; message: string }[] }>;

  it("at a sound and at the channel's theme, with the most that is read", async () => {
    sparse(at("assets/fx/bell.wav"));
    sparse(theme());
    const { code, problems } = await not();
    expect([code, problems.map(({ code: state, path }) => [state, path])]).toEqual(["sounds-not-current", [["too-large", "themes/room/1.0.0/media/theme.wav"], ["too-large", "assets/fx/bell.wav"]]]);
    for (const { message } of problems) expect(message).toMatch(/is 60\.0 GiB, over the 2 GiB that are read of a sound/);
    expect(existsSync(cutPath(root, REF))).toBe(false);
  });

  it("at a take of the narration, by whoever compiles the timeline from it", async () => {
    sparse(at(JSON.parse(readFileSync(at("artifacts/narration/takes.json"), "utf-8")).takes[0].audio.path));
    expect((await not()).code).toBe("no-sections");
    expect(existsSync(cutPath(root, REF))).toBe(false);
  });

  it("but a section that the engine made as long is read, and is the one that was laid", async () => {
    await lay();
    const bytes = 2 * GIB + 1;
    sparse(at("output/sections/cat.mp4"), bytes);
    const { hash } = await hashHeld(at("output/sections/cat.mp4"));
    const cut = readCut(root, REF).cut!;
    (cut.metadata as any).assembled.sources.path["output/sections/cat.mp4"] = { hash, bytes };
    writeCut(root, REF, cut);
    const said = async () => (await checkUnitCut(root, REF)).filter(({ code }) => code === "source-changed").length;
    expect(await said()).toBe(1); // no record says that it made one
    writeFileSync(at(".cut/sections/cat~0123456789abcdef.json"), JSON.stringify({ kind: "SectionRender", section: "cat", file: { bytes } }));
    expect(await said()).toBe(0);
    // A record that cannot be read says nothing, and hides none.
    writeFileSync(at(".cut/sections/cat~0000000000000000.json"), "{ half");
    mkdirSync(at(".cut/sections/cat~0000000000000001.json"));
    expect(await said()).toBe(0);
  });

  it("at a picture that the timeline names", async () => {
    sparse(at("assets/mine.png"));
    edit((doc) => {
      doc.assets.mine = { path: "assets/mine.png", hash: `sha256:${"0".repeat(64)}`, kind: "image" };
      doc.tracks.push({ id: "mine", type: "visual", z: 30, items: [{ id: "mine", from: 210, duration: 10, kit: { name: "still", version: "1.0.0" }, props: { src: { $asset: "mine" } } }] });
    });
    expect((await not()).problems.map(({ code, path }) => [code, path])).toEqual([["stale", "output/sections/cat.mp4"]]);
  });

  it("at a section: by its size, which is not that of the one rendered; and by the route that reads them", async () => {
    sparse(at("output/sections/cup.mp4"));
    const { code, problems } = await not();
    expect([code, problems.map(({ code: state, path }) => [state, path])]).toEqual(["sections-not-current", [["stale", "output/sections/cup.mp4"]]]);
    expect(problems[0]!.message).toMatch(/not the one that was rendered/);
    expect(existsSync(cutPath(root, REF))).toBe(false);
    const cup = (await at_once(() => readSections(dir(), { episodeRef: REF }))).sections[1]!;
    expect(cup).toMatchObject({ id: "cup", state: "stale", file: null, reasons: [{ code: "file", message: expect.stringMatching(/60\.0 GiB, over the 2 GiB/) }] });
  });

  it("a section of another size is not read by an assembly, and is answered with its hash by the route, as before", async () => {
    const other = readFileSync(at("output/sections/cat.mp4"));
    writeFileSync(at("output/sections/cup.mp4"), other);
    const cup = (await readSections(dir(), { episodeRef: REF })).sections[1]!;
    expect(cup).toMatchObject({ state: "stale", file: { bytes: other.length, hash: sha256(other), madeAt: null }, reasons: [{ code: "file", message: "its file is not the one that was rendered: it was changed since" }] });
    expect((await not()).problems[0]!.message).toBe("cup is stale: its file is not the one that was rendered: it was changed since");
  });

  it("a pipe, at a sound, the theme and a section", async () => {
    const pipe = (path: string) => { rmSync(path, { force: true }); execFileSync("mkfifo", [path]); };
    pipe(at("assets/fx/bell.wav"));
    pipe(theme());
    expect((await not()).problems.map(({ code, message }) => [code, /is a folder, a pipe or a device/.test(message)])).toEqual([["missing", true], ["missing", true]]);
    pipe(at("output/sections/cat.mp4"));
    expect((await not()).problems.map(({ code, path }) => [code, path])).toEqual([["stale", "output/sections/cat.mp4"]]);
    expect(existsSync(cutPath(root, REF))).toBe(false);
  });

  it("and the check of a cut reads no file of another size than the one that was laid", async () => {
    await lay();
    sparse(theme());
    // However long the cut says that its file was: it is a document that anyone writes.
    const cut = readCut(root, REF).cut!;
    (cut.metadata as any).assembled.sources.project["themes/room/1.0.0/media/theme.wav"].bytes = 60 * GIB;
    writeCut(root, REF, cut);
    const changed = (await at_once(() => checkUnitCut(root, REF))).filter(({ code }) => code === "source-changed" || code === "media");
    expect(changed.length).toBeGreaterThan(0);
  });
});

describe("what was edited meanwhile, and what is put back, is not lost in silence", () => {
  const lock = (track_: string) => ({ op: "set-track", track: track_, set: { locked: true } }) as unknown as CutOp;

  it("a lock put while the assembly waits for its turn is kept: the write is refused", async () => {
    await lay();
    let go!: () => void;
    const gate = new Promise<void>((resolve) => { go = resolve; });
    let held!: () => void;
    const taken = new Promise<void>((resolve) => { held = resolve; });
    const holding = holdingCut(cutPath(root, REF), "the test", async () => { held(); await gate; editCut(root, REF, [lock("music")], { editor: "person" }); });
    await taken;
    const waits = new Promise<void>((resolve) => { atTheLock = resolve; });
    const laid = lay({ replace: true }).then(() => "laid", (error) => error.code);
    await waits;
    go();
    await holding;
    expect(await laid).toBe("revision-conflict");
    expect(track(readCut(root, REF).cut!, "music").locked).toBe(true);
  });

  it("a track's being muted, and what it goes down under, are put back as the timeline has them, and said", async () => {
    await lay();
    editCut(root, REF, [{ op: "set-track", track: "music", set: { muted: true, duck: null } }, { op: "set-track", track: "bells", set: { muted: null } }, { op: "set-track", track: "voice", set: { duck: { under: ["bells"], gain: -9 } } }] as unknown as CutOp[]);
    const { cut, notes } = await lay({ replace: true });
    expect(cut.tracks.map(({ id, muted, duck }) => [id, muted ?? false, duck?.under ?? null])).toEqual([["v1", false, null], ["voice", false, null], ["music", false, ["voice"]], ["bells", true, null]]);
    expect(notes.filter((note) => note.includes("put back"))).toEqual([
      "voice: put back as the timeline has it: it goes down under no track",
      "music: put back as the timeline has it: not muted, and it goes down under voice",
      "bells: put back as the timeline has it: muted",
    ]);
    expect((await lay({ replace: true })).notes.filter((note) => note.includes("put back"))).toEqual([]);
  });

  it("the master's loudness, a person's, stays; and one that is set is said once, by one note", async () => {
    editCut(root, REF, [{ op: "set-master", set: { loudness: { integrated: -23, truePeak: -3 } } }] as CutOp[]);
    const kept = await lay();
    expect(kept.cut.master).toEqual({ loudness: { integrated: -23, truePeak: -3 } });
    expect(kept.notes.filter((note) => note.includes("master"))).toEqual([expect.stringMatching(/^the master is as it was, at -23 LUFS and -3 dBTP, not the timeline's/)]);
    unlinkSync(TIMELINE());
    editCut(root, REF, [{ op: "set-master", set: { loudness: null, audio: [] } }] as unknown as CutOp[]);
    const set = await lay({ replace: true });
    expect(set.cut.master).toMatchObject({ audio: [], loudness: { integrated: expect.any(Number) } });
    expect(set.notes.filter((note) => note.includes("master"))).toEqual([expect.stringMatching(/^the master's loudness is set to the timeline's.*the rest of the master is as it was$/)]);
  });

  it("the sections go on the track that has them, wherever it is, and a person's own picture track is left and called one", async () => {
    await lay();
    editCut(root, REF, [{ op: "add-track", index: 0, track: { id: "mine", kind: "video", role: "picture", clips: [{ id: "card", source: { color: "#203050" }, at: 0, duration: 20 }] } }] as CutOp[]);
    const { cut, notes } = await lay({ replace: true });
    expect(cut.tracks.map(({ id, clips }) => [id, clips[0]?.id])).toEqual([["mine", "card"], ["v1", "opening"], ["voice", expect.any(String)], ["music", "bed"], ["bells", "bell-1"]]);
    const said = notes.filter((note) => note.startsWith("mine"));
    expect(said).toEqual([expect.stringMatching(/^mine: a picture track that shows no section, left as it was/)]);
    expect(said.join()).not.toMatch(/voice|music|heard/);
  });

  /** A copy of a section, or a card of a person's own. */
  const copy = (id: string, more: object = {}) => ({ id, source: { path: "output/sections/cup.mp4" }, at: 0, duration: 20, ...more });
  const card = (id: string, from: number) => ({ id, source: { color: "#203050" }, at: from, duration: 20 });
  const own = (id: string, clips: object[], more: object = {}): CutOp => ({ op: "add-track", index: 0, track: { id, kind: "video", ...more, clips } }) as unknown as CutOp;
  const layout = (cut: CutTimeline) => cut.tracks.filter(({ kind }) => kind === "video").map(({ id, clips }) => [id, clips.map((clip) => clip.id)]);

  it("a copy of a section on a person's overlay is the person's: the track of the sections is laid, and refused where it is locked", async () => {
    await lay();
    editCut(root, REF, [own("mine", [copy("copy"), card("card", 20)], { role: "overlay" })]);
    const { cut, notes } = await lay({ replace: true, askedBy: "agent" });
    expect(layout(cut)).toEqual([["mine", ["copy", "card"]], ["v1", ["opening", "cup", "cat"]]]);
    expect(notes).toContainEqual(expect.stringMatching(/^picture: 3 sections, .* on v1$/));
    expect(notes.filter((note) => note.startsWith("mine"))).toEqual([expect.stringMatching(/^mine: an overlay that shows sections too, left as it was/)]);
    editCut(root, REF, [lock("v1")], { editor: "person" });
    for (const askedBy of ["agent", "person"] as const) await refused("locked", { replace: true, askedBy });
  });

  it("a cut that was never laid keeps the overlay that has a section on it, and a track is made where there are overlays alone", async () => {
    editCut(root, REF, [{ op: "add-clip", track: "v1", clip: card("card", 0) } as CutOp, { op: "add-track", track: { id: "over", kind: "video", role: "overlay", clips: [copy("copy")] } } as CutOp]);
    expect(layout((await lay({ replace: true })).cut)).toEqual([["v1", ["opening", "cup", "cat"]], ["over", ["copy"]]]);
    editCut(root, REF, [{ op: "remove-track", track: "v1" }] as CutOp[]);
    const { cut } = await lay({ replace: true });
    expect(layout(cut)).toEqual([["v1", ["opening", "cup", "cat"]], ["over", ["copy"]]]);
    expect(track(cut, "v1")).toMatchObject({ kind: "video", role: "picture" });
  });

  it("a picture track that is made has a name no track has, and the same at a second assembly", async () => {
    edit((doc) => { doc.tracks.find((one: any) => one.id === "music").id = "v1"; });
    editCut(root, REF, [{ op: "add-track", track: { id: "over", kind: "video", role: "overlay", clips: [card("card", 0)] } }, { op: "remove-track", track: "v1" }, { op: "add-track", track: { id: "v1", kind: "audio", clips: [] } }] as unknown as CutOp[]);
    const kinds = (cut: CutTimeline) => cut.tracks.filter(({ clips }) => clips.length > 0).map(({ id, kind, clips }) => [id, kind, clips.length]);
    const first = kinds((await lay()).cut);
    expect(first).toEqual([["v1-2", "video", 3], ["over", "video", 1], ["v1", "audio", 1], ["voice", "audio", expect.any(Number)], ["bells", "audio", 2]]);
    expect(kinds((await lay({ replace: true })).cut)).toEqual(first);
  });

  it("of two picture tracks with sections, the one with the most, and the first of two with as many; neither where one is locked", async () => {
    await lay();
    editCut(root, REF, [own("mine", [copy("copy")], { role: "picture" })]);
    const { cut, notes } = await lay({ replace: true });
    expect(layout(cut)).toEqual([["mine", ["copy"]], ["v1", ["opening", "cup", "cat"]]]);
    expect(notes).toContainEqual(expect.stringMatching(/^mine: a picture track that shows sections too/));
    editCut(root, REF, [lock("mine")], { editor: "person" });
    const { message } = await refused("locked", { replace: true });
    expect(message).toMatch(/the track mine has sections too, and is locked by a person: which of them is the cut's is theirs to say\. Unlock it, or make it an overlay/);
    expect(message).not.toMatch(/would be replaced/);
    // Both locked: each is told for what it is.
    editCut(root, REF, [lock("v1")], { editor: "person" });
    expect((await refused("locked", { replace: true })).message).toMatch(/the track v1 is locked by a person, and would be replaced; the track mine has sections too/);
    editCut(root, REF, [{ op: "set-track", track: "v1", set: { locked: null } }] as unknown as CutOp[], { editor: "person" });
    editCut(root, REF, [{ op: "set-track", track: "mine", set: { locked: null } }, { op: "remove-clip", clip: "opening" }, { op: "remove-clip", clip: "cat" }] as unknown as CutOp[], { editor: "person" });
    expect(layout((await lay({ replace: true })).cut).map(([id, clips]) => [id, clips!.length])).toEqual([["mine", 3], ["v1", 1]]);
  });

  it("on the first picture track where none has them", async () => {
    editCut(root, REF, [{ op: "add-track", index: 0, track: { id: "mine", kind: "video", clips: [] } }] as CutOp[]);
    expect((await lay()).cut.tracks.map(({ id, clips }) => [id, clips.length]).slice(0, 2)).toEqual([["mine", 3], ["v1", 0]]);
  });

  it("a step whose history could not be kept is said to who asked", async () => {
    await lay();
    const said: string[] = [];
    rmSync(at(".cut/history"), { recursive: true });
    writeFileSync(at(".cut/history"), "no folder");
    await lay({ replace: true, historyNotKept: (why) => said.push(why) });
    expect(said).toHaveLength(1);
  });

  it("the new hash is the one kept when a file is laid again as it is now", async () => {
    await lay();
    editSpec(dir(), (spec) => { spec.data.holdSeconds += 1; });
    await renderSections(dir(), { episodeRef: REF, env: {}, open: fakeSegments().open });
    const changed = async () => (await checkUnitCut(root, REF)).filter(({ code }) => code === "source-changed").length;
    expect(await changed()).toBeGreaterThan(0);
    await lay({ replace: true });
    expect(await changed()).toBe(0);
  });
});

describe("what is said, and what is not", () => {
  it("no place of this machine, however a compiler wrote it", async () => {
    unlinkSync(TIMELINE());
    for (const [message, left] of [
      ["cannot open /home/someone/kits/thing.json now", "cannot open a file outside the episode now"],
      ["ENOENT:/srv/x/y.ts:12", "ENOENT:a file outside the episode:12"],
      ["at file:///home/someone/a.ts", "at a file outside the episode"],
      ["cannot open C:\\Users\\someone\\thing.json now", "cannot open a file outside the episode now"],
      ["cannot open D:/work/thing.json", "cannot open a file outside the episode"],
      ["cannot open \\\\server\\share\\thing.json", "cannot open a file outside the episode"],
      ["open '/home/some one/a b.json'", "open a file outside the episode"],
      ["assets/images/a.png is 16/9 and/or ../../themes/x.json", "assets/images/a.png is 16/9 and/or ../../themes/x.json"],
    ] as const) {
      failing = message;
      const { message: said, problems } = await refused("no-sections");
      expect(said, message).toContain(`${left}. Nothing was written`);
      expect(problems[0]!.message).toBe(left);
      expect(JSON.stringify(problems)).not.toMatch(/someone|some one|server|srv/);
    }
  });

  it("where in the timeline a field is wrong: an address there is no place of this machine", async () => {
    edit((doc) => { doc.tracks[1].colour = "red"; });
    const { message, problems } = await refused("no-sections");
    expect(problems).toMatchObject([{ code: "schema", message: expect.stringMatching(/^\/tracks\/1 must NOT have additional properties/) }]);
    expect(message).toContain("/tracks/1 must NOT have additional properties");
    unlinkSync(TIMELINE());
    failing = "24 /25 of 1 /2, </b> and /srv/a.json";
    expect((await refused("no-sections")).problems[0]!.message).toBe("24 /25 of 1 /2, </b> and a file outside the episode");
  });

  it("that the cut waits for a person, before any section is looked at", async () => {
    await lay();
    editCut(root, REF, [{ op: "set-clip", clip: "cup", set: { locked: true } }] as CutOp[]);
    const cut = readCut(root, REF).cut!;
    delete track(cut, "v1").clips[1]!.locked;
    writeFileSync(cutPath(root, REF), JSON.stringify(cut));
    unlinkSync(at("output/sections/cat.mp4"));
    await refused("outside-change", { replace: true });
  });

  it("the locks, the clips and the format of the cut before any section is looked at", async () => {
    await lay();
    unlinkSync(at("output/sections/cup.mp4"));
    await refused("cut-exists");
    editCut(root, REF, [{ op: "set-track", track: "v1", set: { locked: true } }] as unknown as CutOp[]);
    await refused("locked", { replace: true });
    const cut = readCut(root, REF).cut!;
    delete track(cut, "v1").locked;
    writeCut(root, REF, { ...cut, format: { ...cut.format, fps: 24 } });
    await refused("format-differs", { replace: true });
  });

  it("a curve of a track that has one, and is heard; and a level of nothing as silence", async () => {
    edit((doc) => {
      const [music, bells] = doc.tracks.slice(-2);
      music.duck = { under: ["voice"], gain: 0.5 };
      music.items[0].fadeOut = 90;
      Object.assign(bells, { duck: { under: ["voice"], gain: 0.5, attack: 5 } });
      bells.items[0].fadeIn = 3;
      bells.items[1].gain = 0;
    });
    const { cut, notLaid } = await lay();
    // Written, though it is nothing: a cut that says none has ramps of its own.
    expect(track(cut, "music").duck).toEqual({ under: ["voice"], gain: -6.0206, attack: 0, release: 0 });
    expect(track(cut, "music").clips[0]).toMatchObject({ fadeIn: 30, fadeOut: 90 });
    expect(notLaid.map(({ code, items }) => [code, items])).toEqual([["loudness-range", undefined], ["in-picture", undefined], ["fade-curve", ["bed"]], ["level-limited", ["bell-1"]]]);
    expect(notLaid.at(-1)!.message).toMatch(/silence/);
    expect(notLaid.at(-1)!.message).not.toMatch(/more than a cut holds/);
  });

  it("refuses to keep more bytes of its files' names than a cut has room for", async () => {
    const { keepSources } = await import("@studio/film");
    const names = Array.from({ length: 1200 }, (_, i) => `${"a".repeat(900)}/${i}.wav`);
    const cut = { tracks: [{ id: "a", kind: "audio", clips: names.map((path, i) => ({ id: `${i}`, source: { path }, at: i, duration: 1 })) }] } as unknown as CutTimeline;
    const laid = Object.fromEntries(names.map((name) => [name, { hash: `sha256:${"0".repeat(64)}`, bytes: 1 }]));
    expect(() => keepSources(REF, cut, { path: laid, project: {} })).toThrow(expect.objectContaining({ code: "too-many-sources" }));
  });
});
