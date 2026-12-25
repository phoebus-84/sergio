// What a cut's document holds for an editor (ADR-0113): a clip turned off, a
// link between clips that belong together, and a track moved among the
// tracks in one operation. The store keeps each; the render leaves a clip
// turned off out, and the agent is held to a person's locks as for any edit.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilmError, applyCutOps, checkUnitCut, createFilm, createScene, createShot, cutOrEmpty, cutPath, cutStatus, editCut, readCut, renderUnit, renderUnitFrame, resolveCut, sceneUnit, undoCut, unitDir, writeCut, type CutOp, type CutTimeline } from "../src/index.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const scene = sceneUnit("tide", "010");
let root: string;

const colour = (id: string, color: string, at: number, more: Record<string, unknown> = {}): CutOp =>
  ({ op: "add-clip", track: "v1", clip: { id, source: { color }, duration: 24, at, ...more } });
const order = (cut: CutTimeline): string[] => cut.tracks.map((track) => track.id);
const refusal = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof FilmError) return `${error.code}: ${error.message}`;
    throw error;
  }
  return "written";
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "film-cut-editor-"));
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010", title: "Shore" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a cut for an editor", () => {
  it("keeps a clip turned off in its place, held to the cut's rules as any clip, and turns it on again", () => {
    editCut(root, scene, [colour("a", "#000000", 0), colour("b", "#ffffff", 24, { enabled: false })]);
    expect(readCut(root, scene).cut!.tracks[0]!.clips.map((clip) => [clip.id, clip.at, clip.enabled])).toEqual([["a", 0, undefined], ["b", 24, false]]);
    expect(readCut(root, scene).problems).toEqual([]);
    // Turned off, it still takes its place: nothing is laid over it.
    expect(refusal(() => editCut(root, scene, [colour("c", "#808080", 30)]))).toMatch(/^invalid-cut: .*overlaps/);
    // A ripple moves it with the others.
    editCut(root, scene, [{ op: "remove-clip", clip: "a", ripple: true }]);
    expect(readCut(root, scene).cut!.tracks[0]!.clips[0]).toMatchObject({ id: "b", at: 0, enabled: false });
    editCut(root, scene, [{ op: "set-clip", clip: "b", set: { enabled: null } }]);
    expect(readCut(root, scene).cut!.tracks[0]!.clips[0]!.enabled).toBeUndefined();
    expect(refusal(() => editCut(root, scene, [{ op: "set-clip", clip: "b", set: { enabled: "no" as never } }]))).toMatch(/^invalid-cut: /);
    // The agent turns off no clip a person locked.
    editCut(root, scene, [{ op: "set-clip", clip: "b", set: { locked: true } }]);
    expect(refusal(() => editCut(root, scene, [{ op: "set-clip", clip: "b", set: { enabled: false } }], { editor: "agent" }))).toMatch(/^bad-edit: .*locked by a person/);
  });

  it.skipIf(!hasFfmpeg)("draws no clip that is turned off: what is under it shows", async () => {
    editCut(root, scene, [
      colour("ground", "#000000", 0), { op: "add-track", track: { id: "v2", kind: "video" } },
      { op: "add-clip", track: "v2", clip: { id: "over", source: { color: "#ffffff" }, duration: 24, at: 0 } },
    ]);
    const luma = async () => {
      const shown = await renderUnitFrame(root, scene, 6);
      const out = spawnSync("ffmpeg", ["-hide_banner", "-i", join(root, shown.path), "-vf", "signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-frames:v", "1", "-f", "null", "-"]).stderr.toString();
      return Number(/YAVG=([0-9.]+)/.exec(out)?.[1]);
    };
    expect(await luma()).toBeGreaterThan(200);
    editCut(root, scene, [{ op: "set-clip", clip: "over", set: { enabled: false } }]);
    expect(await luma()).toBeLessThan(30);
  }, 120_000);

  it("keeps a link, a word clips share, and gives it to both halves of a clip cut in two", () => {
    editCut(root, scene, [
      colour("picture", "#203050", 0, { link: "take-3" }), { op: "add-track", track: { id: "v2", kind: "video" } },
      { op: "add-clip", track: "v2", clip: { id: "with-it", source: { color: "#305020" }, duration: 24, at: 0, link: "take-3" } },
      colour("alone", "#502030", 24),
    ]);
    const links = () => Object.fromEntries(readCut(root, scene).cut!.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip.link])));
    expect(links()).toEqual({ picture: "take-3", "with-it": "take-3", alone: undefined });
    // Cut in two at the same frame, each half is still of the take: the engine pairs nothing further.
    editCut(root, scene, [{ op: "split-clip", clip: "picture", at: 12, newId: "picture-b" }, { op: "split-clip", clip: "with-it", at: 12, newId: "with-it-b" }]);
    expect(links()).toEqual({ picture: "take-3", "picture-b": "take-3", "with-it": "take-3", "with-it-b": "take-3", alone: undefined });
    // Moved alone: the engine moves no clip for another's link.
    editCut(root, scene, [{ op: "move-clip", clip: "picture-b", at: 100 }]);
    expect(readCut(root, scene).cut!.tracks.find((track) => track.id === "v2")!.clips.map((clip) => clip.at)).toEqual([0, 12]);
    editCut(root, scene, [{ op: "set-clip", clip: "picture", set: { link: null } }]);
    expect(links().picture).toBeUndefined();
    expect(refusal(() => editCut(root, scene, [{ op: "set-clip", clip: "alone", set: { link: "take 3 / sound" } }]))).toMatch(/^invalid-cut: /);
  });

  it("names no file of the engine's own folders as a clip's source: a proxy is played in a file's place, never cut in", () => {
    editCut(root, scene, [colour("a", "#000000", 0)]);
    const proxy = `.cache/media/${"ab".repeat(32)}/proxy.mp4`;
    for (const source of [{ project: proxy }, { path: proxy }, { path: ".revisions/take.mp4/0000000000000000" }, { path: "assets/.hidden/take.mp4" }]) {
      const refused = refusal(() => editCut(root, scene, [{ op: "add-clip", track: "v1", clip: { id: "p", source, duration: 24, at: 24 } }]));
      expect(refused, JSON.stringify(source)).toMatch(/^bad-edit: .*is in one of the engine's own folders, not a file of the work/);
    }
    // A whole cut written, and the agent's: the same.
    const cut = cutOrEmpty(root, scene);
    cut.tracks[0]!.clips.push({ id: "p", source: { project: proxy }, at: 24, duration: 24 });
    expect(refusal(() => writeCut(root, scene, cut, { by: "agent" }))).toMatch(/^bad-edit: /);
    expect(readCut(root, scene).cut!.tracks[0]!.clips.map((clip) => clip.id)).toEqual(["a"]);
    // A file of the work is named as ever.
    editCut(root, scene, [{ op: "add-clip", track: "v1", clip: { id: "take", source: { path: "assets/video/take.mp4" }, duration: 24, at: 24 } }]);
  });

  it("moves a track among the tracks in one operation, with its clips, and leaves what a duck names alone", () => {
    editCut(root, scene, [
      colour("a", "#000000", 0),
      { op: "add-track", track: { id: "v2", kind: "video", name: "Titles" } },
      { op: "add-clip", track: "v2", clip: { id: "t", source: { color: "#ffffff" }, duration: 12, at: 0 } },
      { op: "add-track", track: { id: "voice", kind: "audio", role: "dialogue" } },
      { op: "add-track", track: { id: "bed", kind: "audio", role: "music", duck: { under: ["voice"], gain: -9 } } },
    ]);
    const before = readCut(root, scene).cut!;
    const start = order(before);
    expect(start.slice(-3)).toEqual(["v2", "voice", "bed"]);
    const moved = editCut(root, scene, [{ op: "move-track", track: "bed", index: 0 }]).cut;
    expect(order(moved)).toEqual(["bed", ...start.filter((id) => id !== "bed")]);
    // The track is as it was: its clips, its duck.
    const track = (cut: CutTimeline, id: string) => cut.tracks.find((candidate) => candidate.id === id)!;
    for (const id of start) expect(track(moved, id)).toEqual(track(before, id));
    // To the end, and to where it is.
    expect(order(editCut(root, scene, [{ op: "move-track", track: "bed", index: start.length - 1 }]).cut)).toEqual(start);
    expect(order(editCut(root, scene, [{ op: "move-track", track: "v2", index: start.indexOf("v2") }]).cut)).toEqual(start);
    // Taken back as one step.
    editCut(root, scene, [{ op: "move-track", track: "v2", index: 0 }]);
    expect(undoCut(root, scene).step.change.tracks).toMatchObject({ moved: expect.any(Number), added: 0, removed: 0, changed: 0 });
    expect(order(readCut(root, scene).cut!)).toEqual(start);

    for (const index of [-1, start.length, 1.5, "0" as never]) {
      expect(refusal(() => editCut(root, scene, [{ op: "move-track", track: "v2", index }])), String(index)).toMatch(/^bad-edit: operation 1 \(move-track\): index .* is no place among/);
    }
    expect(refusal(() => editCut(root, scene, [{ op: "move-track", track: "nowhere", index: 0 }]))).toMatch(/there is no track "nowhere"/);
    expect(order(readCut(root, scene).cut!)).toEqual(start);
    // A person's locked track keeps its place against every other, whichever of the two is moved; those beside it are the agent's to move.
    editCut(root, scene, [{ op: "set-track", track: "v2", set: { locked: true } }]);
    const cut = cutOrEmpty(root, scene);
    expect(refusal(() => applyCutOps(cut, [{ op: "move-track", track: "v2", index: 0 }], "agent"))).toMatch(/track "v2" is locked by a person/);
    expect(refusal(() => applyCutOps(cut, [{ op: "move-track", track: "bed", index: 0 }], "agent"))).toMatch(/^bad-edit: .*the place of track "v2" is locked by a person/);
    const beside = [...start.filter((id) => id !== "bed" && id !== "voice"), "bed", "voice"];
    expect(order(applyCutOps(cut, [{ op: "move-track", track: "bed", index: start.indexOf("voice") }], "agent"))).toEqual(beside);
    // A person moves what they like.
    expect(order(applyCutOps(cut, [{ op: "move-track", track: "bed", index: 0 }], "person"))[0]).toBe("bed");
  });

  it("keeps the place of a locked track, and of one with a locked clip, in the agent's whole cut and in a cut changed on disk", () => {
    editCut(root, scene, [
      colour("a", "#000000", 0),
      { op: "add-track", track: { id: "v2", kind: "video" } }, { op: "add-clip", track: "v2", clip: { id: "t", source: { color: "#ffffff" }, duration: 12, at: 0 } },
      { op: "add-track", track: { id: "v3", kind: "video" } },
    ]);
    const start = order(readCut(root, scene).cut!);
    const swapped = (cut: CutTimeline, one: string, other: string): CutTimeline =>
      ({ ...cut, tracks: cut.tracks.map((track) => cut.tracks.find(({ id }) => id === (track.id === one ? other : track.id === other ? one : track.id))!) });
    for (const [what, lock, unlock] of [
      ["a locked track", { op: "set-track", track: "v2", set: { locked: true } }, { op: "set-track", track: "v2", set: { locked: null } }],
      ["a track with a locked clip", { op: "set-clip", clip: "t", set: { locked: true } }, { op: "set-clip", clip: "t", set: { locked: null } }],
    ] as [string, CutOp, CutOp][]) {
      const cut = editCut(root, scene, [lock]).cut;
      for (const [one, other] of [["v2", "v3"], ["v1", "v2"], ["v1", "v3"]] as const) {
        expect(refusal(() => writeCut(root, scene, swapped(cut, one, other), { by: "agent" })), `${what}: ${one} and ${other}`).toMatch(/^bad-edit: .*the place of track "v2" is locked by a person/);
      }
      // Added and taken away around it, it has the place it had against the rest.
      expect(refusal(() => applyCutOps(cut, [{ op: "add-track", track: { id: "v9", kind: "video" }, index: 0 }, { op: "remove-track", track: "v3" }], "agent"))).toBe("written");
      // Found on disk so, it is held as any change against a lock.
      const file = cutPath(root, scene);
      const text = readFileSync(file, "utf-8");
      writeFileSync(file, JSON.stringify(swapped(cut, "v2", "v3")));
      expect(readCut(root, scene).outside, what).toMatchObject({ held: true, touched: ['the place of track "v2"'] });
      writeFileSync(file, text);
      expect(order(writeCut(root, scene, swapped(cut, "v2", "v3"), { by: "person" }))).not.toEqual(start);
      expect(order(undoCut(root, scene).cut)).toEqual(start);
      editCut(root, scene, [unlock]);
    }
  });

  it("reads, edits and takes steps in a cut that names a file by a dot name already: only a new one is refused", () => {
    editCut(root, scene, [colour("a", "#000000", 0)]);
    const old = cutOrEmpty(root, scene);
    old.tracks[0]!.clips.push({ id: "old", source: { path: "assets/.proxies/take.mp4" }, at: 24, duration: 24 });
    writeFileSync(cutPath(root, scene), JSON.stringify(old));
    expect(readCut(root, scene).problems).toEqual([]);
    editCut(root, scene, [{ op: "set-clip", clip: "old", set: { duration: 12 } }], { editor: "agent" });
    editCut(root, scene, [{ op: "remove-clip", clip: "old" }]);
    // Taken back, it is named again: the step is the cut's own past.
    undoCut(root, scene);
    expect(readCut(root, scene).cut!.tracks[0]!.clips.map((clip) => clip.id)).toEqual(["a", "old"]);
    expect(refusal(() => editCut(root, scene, [{ op: "add-clip", track: "v1", clip: { id: "new", source: { path: "assets/.proxies/other.mp4" }, duration: 12, at: 48 } }]))).toMatch(/^bad-edit: /);
  });

  it.skipIf(!hasFfmpeg)("renders a cut that names a file by a dot name already", async () => {
    editCut(root, scene, [colour("a", "#000000", 0)]);
    const dir = join(unitDir(root, scene), "assets", ".proxies");
    mkdirSync(dir, { recursive: true });
    expect(spawnSync("ffmpeg", ["-hide_banner", "-y", "-f", "lavfi", "-i", "color=white:size=160x90:rate=24:duration=1", "-pix_fmt", "yuv420p", join(dir, "take.mp4")]).status).toBe(0);
    const old = cutOrEmpty(root, scene);
    old.tracks[0]!.clips = [{ id: "old", source: { path: "assets/.proxies/take.mp4" }, at: 0, duration: 12 }];
    writeFileSync(cutPath(root, scene), JSON.stringify(old));
    expect((await checkUnitCut(root, scene)).filter((problem) => problem.severity === "error")).toEqual([]);
    expect(await renderUnit(root, scene, { quality: "preview" })).toMatchObject({ frames: 12 });
  }, 120_000);

  it.skipIf(!hasFfmpeg)("renders a cut whose clips turned off name what is not there, or is not rendered yet; turned on, they stop it", async () => {
    createShot(root, { film: "tide", scene: "010", slug: "010-sky", title: "Sky", source: "generated" });
    const off = { enabled: false };
    editCut(root, scene, [
      colour("a", "#000000", 0),
      { op: "add-clip", track: "v1", clip: { id: "file", source: { path: "assets/video/later.mp4" }, duration: 12, at: 24, ...off } },
      { op: "add-clip", track: "v1", clip: { id: "unit", source: { unit: "010-sky" }, duration: 12, at: 36, ...off } },
      { op: "add-clip", track: "v1", clip: { id: "nowhere", source: { unit: "020-sea" }, duration: 12, at: 48, ...off } },
      { op: "add-clip", track: "a1", clip: { id: "sound", source: { project: "music/later.wav" }, duration: 12, at: 0, ...off } },
    ]);
    expect(cutStatus(root, scene)).toMatchObject({ state: "not-rendered", problems: [], children: [], cut: { frames: 60 } });
    expect(await checkUnitCut(root, scene)).toEqual([]);
    const made = await renderUnit(root, scene, { quality: "preview" });
    // As long as the cut, and nothing below was rendered for it.
    expect(made).toMatchObject({ frames: 60, cascaded: [] });
    for (const [clip, code] of [["file", "missing-file"], ["unit", "unit-not-rendered"], ["nowhere", "unit-missing"], ["sound", "missing-file"]] as const) {
      editCut(root, scene, [{ op: "set-clip", clip, set: { enabled: null } }]);
      expect((await checkUnitCut(root, scene)).map((problem) => problem.code), clip).toEqual([code]);
      expect(cutStatus(root, scene).state, clip).not.toBe("not-rendered");
      undoCut(root, scene);
    }
  }, 120_000);

  it("says a link that one clip alone has, which stops nothing, and hands the renderer no link", () => {
    editCut(root, scene, [colour("picture", "#203050", 0, { link: "take-3" })]);
    expect(readCut(root, scene).problems).toEqual([{ code: "link-alone", path: "$.tracks[0].clips[0].link", severity: "warning", message: 'clip "picture" is linked by "take-3", and no other clip is: it belongs with nothing' }]);
    expect(cutStatus(root, scene).state).toBe("not-rendered");
    const { cut, fingerprint } = resolveCut(root, scene, readCut(root, scene).cut!, { quality: "final" });
    expect(cut.tracks[0]!.clips).toEqual([{ id: "picture", at: 0, duration: 24, media: { color: "#203050" } }]);
    // So a link made or taken away leaves the render what it was.
    editCut(root, scene, [colour("with-it", "#305020", 24, { link: "take-3" })]);
    expect(readCut(root, scene).problems).toEqual([]);
    editCut(root, scene, [{ op: "remove-clip", clip: "with-it" }, { op: "set-clip", clip: "picture", set: { link: null } }]);
    expect(resolveCut(root, scene, readCut(root, scene).cut!, { quality: "final" }).fingerprint).toBe(fingerprint);
  });
});
