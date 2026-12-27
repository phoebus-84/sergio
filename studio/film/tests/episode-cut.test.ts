// ---------------------------------------------------------------------------
// The cut of a series' episode (ADR-0116)
// ---------------------------------------------------------------------------
// By the code a film's cut has: the same document, locks, record, history,
// checks and render, in the episode's folder. What is its own: the format and
// the loudness its series gives it, the files of its channel it may be cut
// from, its render lease, and where its renders go.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import {
  FilmError, acceptOutsideCut, assembleCut, checkUnitCut, createFilm, cutHistory, cutLevelOf, cutOrEmpty, cutPath, cutStatus, editCut, filmUnit, readCut, readCutRecord, readRenderLease,
  recordPath, redoCut, renderUnit, renderUnitFrame, resolveCut, settleRenderJournal, undoCut, withRenderLease, writeCut, type CutOp, type UnitRef,
} from "../src/index.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ref: UnitRef = { channel: "lessons", series: "physics", episode: "tides" };
const other: UnitRef = { ...ref, episode: "waves" };

let root: string;
const at = (...names: string[]): string => join(root, ...names);
const dir = (unit = ref): string => at(unit.channel, "series", unit.series, "episodes", unit.episode);
const put = (file: string, content: string | Buffer = "x"): string => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
};
const timeline = (more: object = {}): string => put(join(dir(), "artifacts/edit-timeline.json"), JSON.stringify({
  kind: "EditTimeline", fps: 24, resolution: { width: 160, height: 90 },
  profile: { id: "small-160x90", width: 160, height: 90, loudness: { integrated: -20, truePeak: -2, range: 11 } }, ...more,
}));
const clip = (id: string, source: object = { color: "#203050" }, more: object = {}): CutOp => ({ op: "add-clip", track: "v1", clip: { id, source, duration: 24, ...more } }) as CutOp;
const codeOf = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return (error as FilmError).code;
  }
  return "none";
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "episode-cut-"));
  mkdirSync(dir(), { recursive: true });
  mkdirSync(dir(other), { recursive: true });
  timeline();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("an episode's cut is kept as a film's", () => {
  it("is written, recorded and taken back in the episode's folder, by whom each step was", () => {
    expect(cutLevelOf(root, ref)).toBe("episode");
    expect(readCut(root, ref)).toMatchObject({ exists: false, cut: null });
    editCut(root, ref, [clip("a")], { expectedRevision: 0 });
    editCut(root, ref, [clip("b")], { editor: "agent", expectedRevision: 1 });
    expect(cutPath(root, ref)).toBe(join(dir(), "artifacts/cut.json"));
    expect(readCut(root, ref).cut).toMatchObject({ unit: ref, revision: 2 });
    expect(readCutRecord(root, ref)).toMatchObject({ revision: 2, by: "agent" });
    expect(existsSync(join(dir(), ".cut/history/index.json"))).toBe(true);
    expect(cutHistory(root, ref).undo).toMatchObject([{ revision: 2, by: "agent", change: { clips: { added: 1 } } }]);

    expect(undoCut(root, ref, { expectedRevision: 2 }).cut.revision).toBe(3);
    expect(cutHistory(root, ref).redo).toMatchObject([{ revision: 2, by: "agent", takenBackBy: "person" }]);
    expect(codeOf(() => redoCut(root, ref, { by: "agent" }))).toBe("operator");
    expect(redoCut(root, ref).cut.tracks[0]!.clips.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(codeOf(() => editCut(root, ref, [clip("c")], { expectedRevision: 1 }))).toBe("revision-conflict");
    // The other episode has none of it.
    expect(readCut(root, other).exists).toBe(false);
  });

  it("keeps what a person locked from the agent's operations, whole cut and step back, and holds a change made outside the tools", () => {
    editCut(root, ref, [clip("held", undefined, { locked: true }), clip("free")]);
    for (const ops of [[{ op: "set-clip", clip: "held", set: { duration: 12 } }], [{ op: "remove-clip", clip: "held" }], [{ op: "set-clip", clip: "free", set: { locked: true } }]] as CutOp[][]) {
      expect(codeOf(() => editCut(root, ref, ops, { editor: "agent" }))).toBe("bad-edit");
    }
    const cut = structuredClone(readCut(root, ref).cut!);
    cut.tracks[0]!.clips[0]!.duration = 12;
    expect(codeOf(() => writeCut(root, ref, cut, { by: "agent" }))).toBe("bad-edit");

    writeFileSync(cutPath(root, ref), JSON.stringify(cut));
    expect(cutStatus(root, ref)).toMatchObject({ state: "blocked", outside: { held: true, mode: "guarded" } });
    expect(codeOf(() => editCut(root, ref, [clip("c")], { editor: "agent" }))).toBe("outside-change");
    expect(codeOf(() => undoCut(root, ref))).toBe("outside-change");
    expect(acceptOutsideCut(root, ref, "person")).toMatchObject({ held: true });
    expect(cutStatus(root, ref).outside).toBeUndefined();
  });

  it("is held in the mode its series says, else its channel, and never by its own settings", () => {
    editCut(root, ref, [clip("held", undefined, { locked: true })]);
    const cut = structuredClone(readCut(root, ref).cut!);
    cut.tracks[0]!.clips[0]!.duration = 12;
    writeFileSync(cutPath(root, ref), JSON.stringify(cut));
    const mode = () => readCut(root, ref).outside!.mode;
    put(join(dir(), "settings.yaml"), "agent:\n  mode: free\n");
    expect(mode()).toBe("guarded");
    put(at("lessons/settings.yaml"), "agent:\n  mode: free\n");
    expect(mode()).toBe("free");
    put(at("lessons/series/physics/settings.yaml"), "agent:\n  mode: guarded\n");
    expect(mode()).toBe("guarded");
  });

  it("is refused where a link leads it, its record or its history out of the episode, and writes nothing there", () => {
    const out = at("elsewhere");
    mkdirSync(out);
    symlinkSync(out, join(dir(other), "artifacts"));
    expect(codeOf(() => editCut(root, other, [clip("a")]))).toBe("bad-input");
    rmSync(join(dir(other), "artifacts"));
    editCut(root, ref, [clip("a")]);
    rmSync(recordPath(root, ref));
    symlinkSync(join(out, "record.json"), recordPath(root, ref));
    expect(codeOf(() => editCut(root, ref, [clip("b")]))).toBe("bad-input");
    rmSync(recordPath(root, ref));
    rmSync(join(dir(), ".cut"), { recursive: true });
    symlinkSync(out, join(dir(), ".cut"));
    const said: string[] = [];
    editCut(root, ref, [clip("b")], { historyNotKept: (why) => said.push(why) });
    expect(said).toHaveLength(1);
    expect(readdirSync(out)).toEqual([]);
  });

  it("is of an episode that is there: none is made by a write, and a film's level is no episode", () => {
    const nowhere = { ...ref, episode: "nowhere" };
    for (const work of [() => editCut(root, nowhere, [clip("a")]), () => writeCut(root, nowhere, cutOrEmpty(root, ref)), () => undoCut(root, nowhere)]) expect(codeOf(work)).toBe("no-unit");
    expect(existsSync(dir(nowhere))).toBe(false);
    expect(codeOf(() => readCut(root, filmUnit("lessons")))).toBe("not-a-film");
    expect(codeOf(() => readCut(root, { ...ref, episode: "_" }))).toBe("not-a-film");
  });

  it.skipIf(process.platform === "win32")("is read as a regular file alone: a pipe in the place of the cut, its record, its history or its render's pointer holds nobody", () => {
    editCut(root, ref, [clip("a")]);
    editCut(root, ref, [clip("b")]);
    const pipe = (file: string) => {
      rmSync(file, { force: true });
      mkdirSync(dirname(file), { recursive: true });
      execFileSync("mkfifo", [file]);
    };
    pipe(join(dir(), "output/cut/current.json"));
    pipe(join(dir(), ".cut/history/index.json"));
    expect(cutStatus(root, ref).final).toBeNull();
    expect(cutHistory(root, ref)).toMatchObject({ undo: [], damaged: expect.stringMatching(/cannot be read/) });
    pipe(recordPath(root, ref));
    expect(readCutRecord(root, ref)).toBeNull();
    pipe(cutPath(root, ref));
    expect(cutStatus(root, ref)).toMatchObject({ state: "invalid-cut", cut: { exists: true, revision: null } });
    expect(codeOf(() => editCut(root, ref, [clip("c")]))).toBe("invalid-cut");
    expect(codeOf(() => writeCut(root, ref, cutOrEmpty(root, other)))).not.toBe("none");
  });
});

describe("what an episode's cut takes from its series", () => {
  it("is made in its compiled timeline's format; refused when its spec is not compiled, or its timeline is none a cut can be in; and in the default one with neither", () => {
    expect(cutOrEmpty(root, ref).format).toEqual({ id: "small-160x90", width: 160, height: 90, fps: 24 });
    timeline({ fps: 23.976 });
    expect(codeOf(() => editCut(root, ref, [clip("a")]))).toBe("no-format");
    writeFileSync(join(dir(), "artifacts/edit-timeline.json"), "{ half");
    expect(codeOf(() => editCut(root, ref, [clip("a")]))).toBe("no-format");
    expect(existsSync(cutPath(root, ref))).toBe(false);
    expect(cutOrEmpty(root, other).format).toEqual({ id: "youtube-1920x1080", width: 1920, height: 1080, fps: 30 });
    put(join(dir(other), "episode-spec.json"), "{}");
    expect(() => cutOrEmpty(root, other)).toThrow(/not compiled yet/);
  });

  it("keeps its format once made, and is brought to its series' loudness, or its own", () => {
    editCut(root, ref, [clip("a")]);
    const loudness = () => resolveCut(root, ref, readCut(root, ref).cut!, { quality: "final" }).cut.master?.loudness;
    expect(loudness()).toEqual({ integrated: -20, truePeak: -2 });
    editCut(root, ref, [{ op: "set-master", set: { loudness: { integrated: -16, truePeak: -1 } } }]);
    expect(loudness()).toEqual({ integrated: -16, truePeak: -1 });
    timeline({ resolution: { width: 90, height: 160 } });
    expect(editCut(root, ref, [clip("b")]).cut.format.width).toBe(160);
  });

  it("is refused a picture any level of its channel keeps as a reference only, as any clip's file", () => {
    const bytes = Buffer.from("a frame of somebody's film");
    put(at("lessons/references/ferry.png"), bytes);
    put(at("lessons", referenceRecordPath("ferry")), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
      file: { path: "references/ferry.png", hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, bytes: bytes.length, mime: "image/png", width: 2, height: 2 },
      from: { kind: "film", title: "A made-up film", director: "D. Rector", year: 1975 }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
    }));
    put(join(dir(), "assets/copy.png"), bytes);
    for (const source of [{ path: "assets/copy.png" }, { project: "references/ferry.png" }]) expect(codeOf(() => editCut(root, ref, [clip("a", source)]))).toBe("reference-only");
  });
});

describe("what an episode's cut may be cut from", () => {
  const problems = (source: object) => resolveCut(root, ref, { ...cutOrEmpty(root, ref), tracks: [{ id: "v1", kind: "video", clips: [{ id: "a", source, at: 0, duration: 24 }] }] } as never, { quality: "final" }).problems.map(({ code }) => code);

  /** A pin of the episode, of files by their hashes. */
  const pin = (id: string, source: object, files: Record<string, string>) => put(join(dir(), `source/pins/${id}.json`), JSON.stringify({
    apiVersion: "studio.video/v1alpha1", kind: "SourcePin", id, source, usedBy: ["edit"], pinnedAt: "2026-12-26T10:00:00Z",
    files: Object.fromEntries(Object.entries(files).map(([file, hash]) => [file, { hash: `sha256:${hash}`, size: 1, mtimeMs: 1 }])),
  }));

  it("is its own files, its channel's shared ones and its series', and nothing else of another", () => {
    put(join(dir(), "assets/a.png"));
    put(at("lessons/brand/logo.png"));
    put(at("lessons/series/physics/visual-bible/paper.png"));
    put(at("lessons/series/chemistry/visual-bible/paper.png"));
    put(join(dir(other), "assets/a.png"));
    put(at("lessons/sources/recital/voice.wav"));
    put(at("tide/footage/sea.mp4"));
    for (const source of [{ path: "assets/a.png" }, { project: "brand/logo.png" }, { project: "series/physics/visual-bible/paper.png" }]) expect(problems(source), JSON.stringify(source)).toEqual([]);
    for (const project of [
      "series/chemistry/visual-bible/paper.png", "series/physics/episodes/waves/assets/a.png", "series/physics/episodes/tides/assets/a.png", "sources/recital/voice.wav",
      "Series/chemistry/visual-bible/paper.png", "series/physics/EPISODES/waves/assets/a.png", "../tide/footage/sea.mp4", "brand/../series/chemistry/visual-bible/paper.png",
    ]) expect(problems({ project }), project).toEqual(["outside"]);
    expect(problems({ path: "../waves/assets/a.png" })).toEqual(["outside"]);
    expect(problems({ path: "assets/none.png" })).toEqual(["missing-file"]);
    expect(problems({ unit: "intro" })).toEqual(["clip-source"]);
  });

  it("is not another's file through a link, of the episode, its series or its channel", () => {
    const theirs = put(join(dir(other), "assets/a.png"));
    const away = put(at("tide/footage/sea.png"));
    for (const [link, to] of [[join(dir(), "assets/a.png"), theirs], [at("lessons/brand/a.png"), theirs], [at("lessons/series/physics/skills/a.png"), theirs], [at("lessons/brand/sea.png"), away]] as const) {
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(to, link);
    }
    for (const source of [{ path: "assets/a.png" }, { project: "brand/a.png" }, { project: "series/physics/skills/a.png" }, { project: "brand/sea.png" }]) expect(problems(source), JSON.stringify(source)).toEqual(["outside"]);
  });

  it("is a file of a channel's source or of another episode when the episode pins it and the pin lists it", () => {
    put(at("lessons/sources/recital/voice.wav"));
    put(at("lessons/sources/recital/later.wav"));
    put(join(dir(other), "assets/a.png"));
    pin("recital", { kind: "channel-source", name: "recital" }, { "voice.wav": "0".repeat(64) });
    pin("waves", { kind: "episode", series: "physics", episode: "waves" }, { "assets/a.png": "0".repeat(64) });
    expect(problems({ project: "sources/recital/voice.wav" })).toEqual([]);
    expect(problems({ project: "series/physics/episodes/waves/assets/a.png" })).toEqual([]);
    expect(problems({ project: "sources/recital/later.wav" })).toEqual(["outside"]);
    // A source that is a link is not one that can be used.
    renameSync(at("lessons/sources/recital"), at("lessons/kept"));
    symlinkSync(at("lessons/kept"), at("lessons/sources/recital"));
    expect(problems({ project: "sources/recital/voice.wav" })).toEqual(["outside"]);
  });

  it("is not a pinned file that is a link, nor one in a folder of the engine's, by whatever link leads there", () => {
    put(at("lessons/sources/recital/voice.wav"));
    symlinkSync("voice.wav", at("lessons/sources/recital/other.wav"));
    pin("recital", { kind: "channel-source", name: "recital" }, { "voice.wav": "0".repeat(64), "other.wav": "0".repeat(64) });
    expect([problems({ project: "sources/recital/voice.wav" }), problems({ project: "sources/recital/other.wav" })]).toEqual([[], ["outside"]]);
    // By a link in the channel, and by one of the episode's own.
    put(at("lessons/.revisions/a.png"));
    mkdirSync(at("lessons/brand"), { recursive: true });
    symlinkSync("../.revisions", at("lessons/brand/kept"));
    expect(problems({ project: "brand/kept/a.png" })).toEqual(["outside"]);
    put(join(dir(), ".cut/pieces/a.mp4"));
    put(join(dir(), "assets/a.mp4"));
    symlinkSync("../.cut/pieces", join(dir(), "assets/made"));
    symlinkSync("a.mp4", join(dir(), "assets/b.mp4"));
    expect([problems({ path: "assets/made/a.mp4" }), problems({ path: "assets/b.mp4" })]).toEqual([["outside"], []]);
  });

  it("is what a pin says it is: one that says no hash lists nothing, and the check names a file that is not as it was pinned", async () => {
    const file = put(at("lessons/sources/recital/voice.png"));
    const project = "sources/recital/voice.png";
    for (const hash of ["", "x", "0".repeat(63), null]) {
      pin("recital", { kind: "channel-source", name: "recital" }, { "voice.png": hash as string });
      expect(problems({ project }), String(hash)).toEqual(["outside"]);
    }
    put(join(dir(), "source/pins/recital.json"), JSON.stringify({ kind: "SourcePin", source: { kind: "channel-source", name: "recital" }, files: { "voice.png": {} } }));
    expect(problems({ project })).toEqual(["outside"]);

    pin("recital", { kind: "channel-source", name: "recital" }, { "voice.png": createHash("sha256").update(readFileSync(file)).digest("hex") });
    editCut(root, ref, [clip("a", { project })]);
    const changed = async () => (await checkUnitCut(root, ref)).filter(({ code }) => code === "pin-changed");
    expect(await changed()).toEqual([]);
    put(file, "another");
    expect(await changed()).toEqual([{ code: "pin-changed", path: "$.tracks[0].clips[0].source", severity: "warning", message: `the channel's ${project} is not the file that was pinned: it changed since, or the pin was not made from it. Pin it again, or put the file back` }]);
  });

  it("is answered for alike whether or not there is one, when it is not the episode's to name, a look's file too", async () => {
    const there = put(join(root, "..", `beside-${process.pid}.cube`));
    try {
      const up = "../".repeat(6);
      const look = async (file: string) => {
        editCut(root, ref, [{ op: "add-track", track: { id: "v9", kind: "video" } }, { op: "remove-track", track: "v1" }, { op: "add-track", track: { id: "v1", kind: "video" } }, { op: "remove-track", track: "v9" }, clip("a", undefined, { effects: [{ type: "lut", params: { file } }] })] as CutOp[]);
        return (await checkUnitCut(root, ref)).map(({ code, message }) => [code, message.replaceAll(file, "it")]);
      };
      const [yes, no] = [await look(`${up}beside-${process.pid}.cube`), await look(`${up}beside-none.cube`)];
      expect([yes, yes[0]![0]]).toEqual([no, "outside"]);
      symlinkSync(join(root, ".."), join(dir(), "away"));
      const [through, none] = [await look(`away/beside-${process.pid}.cube`), await look("away/beside-none.cube")];
      expect([through, through[0]![0]]).toEqual([none, "outside"]);
    } finally {
      rmSync(there);
    }
  });

  it.skipIf(!hasFfmpeg)("is named by its own path when it cannot be read, in a check and in a render's refusal: none of the machine's", async () => {
    put(join(dir(), "assets/a.mp4"), "no media");
    put(at("lessons/brand/b.mp4"), "nor this");
    editCut(root, ref, [clip("a", { path: "assets/a.mp4" }), clip("b", { project: "brand/b.mp4" })]);
    const found = await checkUnitCut(root, ref);
    expect(found.map(({ code }) => code)).toEqual(["unreadable-media", "unreadable-media"]);
    expect(found.map(({ message }) => message.split(" ")[0])).toEqual(["assets/a.mp4", "brand/b.mp4"]);
    const refused = await renderUnit(root, ref).catch((error: FilmError) => error) as FilmError;
    for (const said of [JSON.stringify(found), refused.message, JSON.stringify(refused.problems)]) expect(said).not.toContain(root);
  });

  it.skipIf(process.platform === "win32")("is a regular file: a pipe and a folder are missing, and a LUT is held as a clip is", async () => {
    mkdirSync(join(dir(), "assets"), { recursive: true });
    execFileSync("mkfifo", [join(dir(), "assets/pipe.mp4")]);
    expect(problems({ path: "assets/pipe.mp4" })).toEqual(["missing-file"]);
    expect(problems({ path: "assets" })).toEqual(["missing-file"]);
    put(join(dir(other), "look.cube"));
    editCut(root, ref, [clip("a", undefined, { effects: [{ type: "lut", params: { file: "series/physics/episodes/waves/look.cube" } }] })]);
    expect((await checkUnitCut(root, ref)).map(({ code }) => code)).toEqual(["outside"]);
  });
});

describe("the renders of an episode's cut", () => {
  it("go one at a time for an episode, and beside another's", async () => {
    await withRenderLease(root, ref, "final", async () => {
      expect(readRenderLease(root, ref)).toMatchObject({ unit: "lessons/physics/tides", quality: "final" });
      expect(readRenderLease(root, other)).toBeNull();
      await expect(withRenderLease(root, ref, "preview", async () => undefined)).rejects.toMatchObject({ code: "render-in-progress" });
      await withRenderLease(root, other, "final", async () => expect(readRenderLease(root, other)).not.toBeNull());
    });
    expect(readRenderLease(root, ref)).toBeNull();
    expect(existsSync(at("lessons/.cut"))).toBe(false);
  });

  it("leave no line to wait for the journal: one in its place is dropped, and said to the log", async () => {
    const said = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const line = put(join(dir(), ".cache/media/cut-journal/final-1-0a1b2c3d.json"), JSON.stringify({ renderId: "final-1-0a1b2c3d", frames: 12, cutRevision: 1, actor: "pi", correlationId: "step" }));
    expect(await settleRenderJournal(dir())).toEqual([]);
    expect([existsSync(line), existsSync(join(dir(), "journal/events.jsonl"))]).toEqual([false, false]);
    expect(said.mock.calls.flat().join("\n")).toMatch(/final-1-0a1b2c3d\.json is no line of a render, and was dropped/);
    said.mockRestore();
  });

  it.skipIf(!hasFfmpeg)("go in output/cut/, at the series' loudness, and leave the episode's deliverable and what is journaled of it as they were", async () => {
    const deliverable = put(join(dir(), "output/current.json"), JSON.stringify({ renderId: "render-1", path: "render-1.mp4" }));
    const before = readFileSync(deliverable, "utf-8");
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300:duration=2", put(join(dir(), "assets/tone.wav"))].concat("-y"));
    editCut(root, ref, [clip("a", undefined, { duration: 48 }), { op: "add-clip", track: "a1", clip: { id: "tone", source: { path: "assets/tone.wav" }, duration: 48 } }]);
    const render = await renderUnit(root, ref, { quality: "final" });
    expect(render).toMatchObject({ current: true, frames: 48, width: 160, height: 90, path: `lessons/series/physics/episodes/tides/output/cut/${render.renderId}.mp4` });
    expect(render.result!.loudness?.target).toMatchObject({ integrated: -20, truePeak: -2 });
    expect(existsSync(join(root, render.path)) && existsSync(join(root, render.reportPath))).toBe(true);
    expect(cutStatus(root, ref)).toMatchObject({ state: "current", final: { path: `cut/${render.renderId}.mp4`, fresh: true } });
    expect(readFileSync(deliverable, "utf-8")).toBe(before);
    expect(readdirSync(join(dir(), "output")).filter((name) => name.endsWith(".mp4"))).toEqual([]);
    expect(readFileSync(join(dir(), "journal/events.jsonl"), "utf-8")).not.toContain("deliverable-current-changed");
    // Kept while nothing it read changed, and stale once the cut has.
    expect((await renderUnit(root, ref)).reused).toBe(true);
    editCut(root, ref, [{ op: "set-clip", clip: "a", set: { duration: 40 } }]);
    expect(cutStatus(root, ref).state).toBe("stale");
    expect((await renderUnitFrame(root, ref, 3, { preview: true })).path).toBe("lessons/series/physics/episodes/tides/.cache/previews/frame-000003-r2.jpg");
  }, 60_000);

  it.skipIf(!hasFfmpeg)("read a section's file under output/sections/, by its path, as any file of the episode: checked, shown, rendered, and stale once it is made again", async () => {
    const section = "output/sections/intro.mp4";
    const make = (color: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=${color}:size=160x90:rate=24:duration=1`, "-pix_fmt", "yuv420p", join(dir(), section)]);
    mkdirSync(join(dir(), "output/sections"), { recursive: true });
    make("red");
    editCut(root, ref, [clip("intro", { path: section })], { editor: "agent" });
    expect(await checkUnitCut(root, ref)).toEqual([]);
    expect(existsSync(join(root, (await renderUnitFrame(root, ref, 3, { preview: true })).path))).toBe(true);
    const render = await renderUnit(root, ref);
    expect(cutStatus(root, ref).state).toBe("current");
    make("blue");
    expect(cutStatus(root, ref).state).toBe("stale");
    // A render of the cut's own is a file of output/ too, as a film's unit's is; the engine's folders are not the work's.
    editCut(root, ref, [clip("again", { path: `output/cut/${render.renderId}.mp4` })]);
    for (const path of [".cut/pieces/a.mp4", "output/.sections/a.mp4", ".cache/previews/a.jpg"]) expect(codeOf(() => editCut(root, ref, [clip("own", { path })]))).toBe("bad-edit");
  }, 60_000);

  it.skipIf(!hasFfmpeg)("leave what else the engine keeps in the episode's .cut/ as it was: renders, a frame, edits, steps back", async () => {
    const kept = [".cut/sections/intro~0123456789abcdef.json", ".cut/sections/intro~attempt.json"].map((name) => put(join(dir(), name), `{"of":"${name}"}`));
    const before = kept.map((file) => readFileSync(file, "utf-8"));
    editCut(root, ref, [clip("a")]);
    editCut(root, ref, [clip("b")]);
    await renderUnit(root, ref, { quality: "preview" });
    await renderUnit(root, ref, { quality: "final" });
    await renderUnitFrame(root, ref, 1, { preview: true });
    undoCut(root, ref);
    redoCut(root, ref);
    await renderUnit(root, ref, { force: true });
    expect(cutHistory(root, ref).damaged).toBeUndefined();
    expect(kept.map((file) => readFileSync(file, "utf-8"))).toEqual(before);
    expect(readdirSync(join(dir(), ".cut/sections")).sort()).toEqual(["intro~0123456789abcdef.json", "intro~attempt.json"]);
  }, 60_000);

  it.skipIf(!hasFfmpeg)("read a clip of the episode's own footage that a person had linked, as its log says", () => {
    const original = put(at("away/shot.mp4"), "12345");
    mkdirSync(join(dir(), "footage/media"), { recursive: true });
    symlinkSync(original, join(dir(), "footage/media/shot.mp4"));
    const log = (linked: boolean) => put(join(dir(), "footage/catalog.json"), JSON.stringify({ clips: [{ id: "shot", path: "footage/media/shot.mp4", bytes: 5, linked }] }));
    const codes = () => resolveCut(root, ref, { ...cutOrEmpty(root, ref), tracks: [{ id: "v1", kind: "video", clips: [{ id: "a", source: { path: "footage/media/shot.mp4" }, at: 0, duration: 24 }] }] } as never, { quality: "final" }).problems.map(({ code }) => code);
    log(true);
    expect(codes()).toEqual([]);
    log(false);
    expect(codes()).toEqual(["outside"]);
  });
});

it("is not assembled yet: refused in words that say why, with no cut made and one that is there left as it is", async () => {
  await expect(assembleCut(root, ref)).rejects.toMatchObject({ code: "no-sections", message: expect.stringMatching(/laid from its sections.*does not do that yet\. Nothing was written.*output\/sections/) });
  expect(existsSync(cutPath(root, ref))).toBe(false);
  editCut(root, ref, [clip("a")]);
  const before = readFileSync(cutPath(root, ref), "utf-8");
  await expect(assembleCut(root, ref, { replace: true })).rejects.toMatchObject({ code: "no-sections" });
  expect(readFileSync(cutPath(root, ref), "utf-8")).toBe(before);
  await expect(assembleCut(root, { ...ref, episode: "nowhere" })).rejects.toMatchObject({ code: "no-unit" });
});

it("a film beside the channel keeps its levels, and its lease by its name", () => {
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  expect(cutLevelOf(root, filmUnit("tide"))).toBe("film");
  editCut(root, filmUnit("tide"), [clip("a")]);
  // Any file of a film may be cut from, and a film's render moves its deliverable: held by its own tests.
  expect(readRenderLease(root, "tide")).toBeNull();
  expect(cutStatus(root, filmUnit("tide")).state).toBe("not-rendered");
});
