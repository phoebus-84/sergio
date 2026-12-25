// A cut's own history (ADR-0112): every cut the store writes keeps the one
// it replaced, whoever wrote it, and the last step can be taken back and
// done again, by a person or by the agent, as a new revision. Held together
// by the cut's lock, bounded, and refused to the agent where the step back
// would change what a person locked.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CUT_HISTORY_KEPT, FilmError, acceptOutsideCut, countChange, createFilm, createScene, cutHistory, cutPath, editCut, noteCutWritten, readCut, redoCut, sceneUnit, undoCut,
  unitDir, writeCut, type CutOp, type CutTimeline,
} from "../src/index.js";

const worker = fileURLToPath(new URL("./cut-stepper.worker.ts", import.meta.url));
const scene = sceneUnit("tide", "010");
let root: string;

const clip = (id: string, at?: number): CutOp => ({ op: "add-clip", track: "v1", clip: { id, source: { color: "#101010" }, duration: 24, ...(at === undefined ? {} : { at }) } });
const ids = (cut: CutTimeline | null | undefined): string[] => (cut?.tracks ?? []).flatMap((track) => track.clips.map((c) => `${c.id}@${c.at}`));
const now = (): CutTimeline => readCut(root, scene).cut!;
const refusal = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof FilmError) return error.code;
    throw error;
  }
  return "written";
};
const historyDir = () => join(unitDir(root, scene), ".cut", "history");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "film-cut-history-"));
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010", title: "Shore" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a cut's history", () => {
  it("takes back a person's edit and the agent's in turn, each as a new revision, and does them again", () => {
    editCut(root, scene, [clip("a")], { editor: "person" }); // revision 1: the first cut, nothing before it
    editCut(root, scene, [clip("b")], { editor: "person" }); // 2
    editCut(root, scene, [{ op: "move-clip", clip: "a", at: 100 }, clip("c", 48)], { editor: "agent" }); // 3
    expect(ids(now())).toEqual(["b@24", "c@48", "a@100"]);
    const offered = cutHistory(root, scene);
    expect(offered.undo.map((step) => [step.revision, step.by])).toEqual([[3, "agent"], [2, "person"]]);
    expect(offered.undo[0]!.change).toEqual({
      clips: { added: 1, removed: 0, moved: 1, changed: 0 }, tracks: { added: 0, removed: 0, moved: 0, changed: 0 }, markers: { added: 0, removed: 0, changed: 0 }, other: false,
    });
    expect(offered.redo).toEqual([]);

    // A person takes back the agent's edit: the cut before it, at a revision that never was.
    const first = undoCut(root, scene, { by: "person", expectedRevision: 3 });
    expect(first.step).toMatchObject({ revision: 3, by: "agent" });
    expect(first.cut.revision).toBe(4);
    expect(ids(now())).toEqual(["a@0", "b@24"]);
    // Then their own.
    const second = undoCut(root, scene, { by: "person", expectedRevision: 4 });
    expect(second.step).toMatchObject({ revision: 2, by: "person" });
    expect(second.cut.revision).toBe(5);
    expect(ids(now())).toEqual(["a@0"]);
    expect(cutHistory(root, scene).undo).toEqual([]);
    expect(cutHistory(root, scene).redo.map((step) => [step.revision, step.by])).toEqual([[2, "person"], [3, "agent"]]);
    // Nothing is before the first cut.
    expect(refusal(() => undoCut(root, scene))).toBe("nothing-to-undo");
    expect(now().revision).toBe(5);

    // Done again, in the order they were made.
    expect(redoCut(root, scene, { expectedRevision: 5 }).cut.revision).toBe(6);
    expect(ids(now())).toEqual(["a@0", "b@24"]);
    expect(redoCut(root, scene, { by: "agent", expectedRevision: 6 }).step).toMatchObject({ revision: 3, by: "agent" });
    expect(now().revision).toBe(7);
    expect(ids(now())).toEqual(["b@24", "c@48", "a@100"]);
    expect(refusal(() => redoCut(root, scene))).toBe("nothing-to-redo");
    expect(cutHistory(root, scene).undo.map((step) => step.revision)).toEqual([3, 2]);
    // The record is of the cut as it is: no change is seen outside the tools.
    expect(readCut(root, scene).outside).toBeNull();
  });

  it("forgets what can be done again at any other write", () => {
    editCut(root, scene, [clip("a")]);
    editCut(root, scene, [clip("b")]);
    undoCut(root, scene);
    expect(cutHistory(root, scene).redo).toHaveLength(1);
    editCut(root, scene, [clip("c")], { editor: "agent" });
    expect(cutHistory(root, scene).redo).toEqual([]);
    expect(refusal(() => redoCut(root, scene))).toBe("nothing-to-redo");
    expect(ids(now())).toEqual(["a@0", "c@24"]);
    // The edit made after the step back is the one taken back next.
    undoCut(root, scene);
    expect(ids(now())).toEqual(["a@0"]);
  });

  it("leaves the cut as it is when it moved on since it was read", () => {
    editCut(root, scene, [clip("a")]);
    editCut(root, scene, [clip("b")]);
    expect(refusal(() => undoCut(root, scene, { expectedRevision: 1 }))).toBe("revision-conflict");
    undoCut(root, scene, { expectedRevision: 2 });
    expect(refusal(() => redoCut(root, scene, { expectedRevision: 2 }))).toBe("revision-conflict");
    expect(now().revision).toBe(3);
    expect(ids(now())).toEqual(["a@0"]);
  });

  it("refuses the agent a step that would change what a person locked, and lets a person take it", () => {
    editCut(root, scene, [clip("a")]);
    editCut(root, scene, [{ op: "set-clip", clip: "a", set: { duration: 48 } }], { editor: "agent" }); // 2
    editCut(root, scene, [{ op: "set-clip", clip: "a", set: { locked: true } }], { editor: "person" }); // 3: a person's lock
    // Back over the lock: only a person unlocks.
    expect(refusal(() => undoCut(root, scene, { by: "agent" }))).toBe("bad-edit");
    expect(now()).toMatchObject({ revision: 3 });
    expect(cutHistory(root, scene).undo).toHaveLength(2);
    editCut(root, scene, [clip("b")], { editor: "agent" }); // 4: beside the locked clip
    expect(undoCut(root, scene, { by: "agent" }).cut.revision).toBe(5); // its own, which touches nothing locked
    undoCut(root, scene, { by: "person" }); // the lock, a person's to take back
    expect(now().tracks[0]!.clips[0]!.locked).toBeUndefined();
    // Done again, the lock is the person's again: the agent's redo of it is refused too.
    expect(refusal(() => redoCut(root, scene, { by: "agent" }))).toBe("bad-edit");
    redoCut(root, scene, { by: "person" });
    expect(now().tracks[0]!.clips[0]!.locked).toBe(true);
    // And a step back that would shorten the locked clip is the agent's no more.
    undoCut(root, scene, { by: "person" });
    undoCut(root, scene, { by: "person" });
    expect(now().tracks[0]!.clips[0]).toMatchObject({ duration: 24 });
  });

  it("takes a whole cut written, and a change kept from outside the tools, as steps like another; a cut held waits for a person", () => {
    editCut(root, scene, [clip("a")]);
    writeCut(root, scene, { ...now(), markers: [{ id: "m", at: 3 }] }, { by: "person" }); // 2
    expect(cutHistory(root, scene).undo[0]).toMatchObject({ revision: 2, by: "person", change: { markers: { added: 1, removed: 0, changed: 0 } } });

    // Written by hand, against nothing locked: accepted as it is found, and the step taken back is that one.
    const byHand = { ...now(), markers: [{ id: "m", at: 3 }, { id: "n", at: 9 }] };
    writeFileSync(cutPath(root, scene), JSON.stringify(byHand));
    expect(readCut(root, scene).outside).toMatchObject({ held: false });
    undoCut(root, scene, { by: "agent" });
    expect(now().markers).toEqual([{ id: "m", at: 3 }]);
    expect(cutHistory(root, scene).redo[0]).toMatchObject({ by: "outside", change: { markers: { added: 1 } } });
    expect(readCut(root, scene).outside).toBeNull();

    // A file route's write is whose credential asked.
    writeFileSync(cutPath(root, scene), JSON.stringify({ ...now(), markers: [] }));
    noteCutWritten(root, scene, "person");
    expect(cutHistory(root, scene).undo[0]).toMatchObject({ by: "person", change: { markers: { removed: 1 } } });

    // Against a person's lock, in guarded mode: held, and no step is taken until a person keeps it.
    editCut(root, scene, [{ op: "set-clip", clip: "a", set: { locked: true } }]);
    const locked = now();
    writeFileSync(cutPath(root, scene), JSON.stringify({ ...locked, tracks: locked.tracks.map((track) => ({ ...track, clips: track.clips.map((c) => ({ ...c, duration: 12 })) })) }));
    expect(readCut(root, scene).outside).toMatchObject({ held: true });
    for (const by of ["agent", "person"] as const) expect(refusal(() => undoCut(root, scene, { by }))).toBe("outside-change");
    acceptOutsideCut(root, scene, "person");
    expect(cutHistory(root, scene).undo[0]).toMatchObject({ by: "outside", change: { clips: { changed: 1 } } });
    undoCut(root, scene, { by: "person" });
    expect(now().tracks[0]!.clips[0]).toMatchObject({ duration: 24, locked: true });
  });

  it(`keeps the last ${CUT_HISTORY_KEPT} steps and no cut past them`, () => {
    editCut(root, scene, [clip("a")]);
    const made = CUT_HISTORY_KEPT + 5;
    for (let i = 0; i < made; i += 1) editCut(root, scene, [{ op: "set-marker", marker: { id: `m${i}`, at: i } }]);
    const kept = JSON.parse(readFileSync(join(historyDir(), "index.json"), "utf-8"));
    expect(kept.undo).toHaveLength(CUT_HISTORY_KEPT);
    expect(kept.undo[0].revision).toBe(made + 1 - CUT_HISTORY_KEPT + 1);
    // One state for each end of a step, and nothing else.
    expect(readdirSync(historyDir()).filter((name) => name !== "index.json")).toHaveLength(CUT_HISTORY_KEPT + 1);
    // An answer gives the nearest twenty.
    expect(cutHistory(root, scene).undo).toHaveLength(20);
    expect(cutHistory(root, scene).undo[0]!.revision).toBe(made + 1);
    // Every kept step can be taken back, and none past them.
    for (let i = 0; i < CUT_HISTORY_KEPT; i += 1) undoCut(root, scene);
    expect(now().markers).toHaveLength(5);
    expect(refusal(() => undoCut(root, scene))).toBe("nothing-to-undo");
    expect(now().revision).toBe(made + 1 + CUT_HISTORY_KEPT);
  }, 120_000);

  it("writes nothing through a link where its folder goes: the edit stands, with no step back", () => {
    const outside = mkdtempSync(join(tmpdir(), "film-cut-history-out-"));
    try {
      editCut(root, scene, [clip("a")]);
      rmSync(join(unitDir(root, scene), ".cut"), { recursive: true, force: true });
      symlinkSync(outside, join(unitDir(root, scene), ".cut"));
      expect(editCut(root, scene, [clip("b")]).cut.revision).toBe(2);
      expect(readdirSync(outside)).toEqual([]);
      expect(cutHistory(root, scene)).toEqual({ undo: [], redo: [] });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("counts what a step changed", () => {
    editCut(root, scene, [clip("a"), clip("b"), { op: "set-marker", marker: { id: "m", at: 1 } }]);
    const before = now();
    const after = editCut(root, scene, [
      { op: "remove-clip", clip: "a" }, { op: "set-clip", clip: "b", set: { opacity: 0.5 } }, clip("c", 200),
      { op: "add-track", track: { id: "a9", kind: "audio" } }, { op: "set-track", track: "v1", set: { name: "Plates" } },
      { op: "set-marker", marker: { id: "m", at: 2 } }, { op: "set-marker", marker: { id: "n", at: 5 } }, { op: "set-master", set: { loudness: { integrated: -16, truePeak: -1 } } },
    ]).cut;
    expect(countChange(before, after)).toEqual({
      clips: { added: 1, removed: 1, moved: 0, changed: 1 }, tracks: { added: 1, removed: 0, moved: 0, changed: 1 }, markers: { added: 1, removed: 0, changed: 1 }, other: true,
    });
    expect(countChange(after, after)).toEqual({
      clips: { added: 0, removed: 0, moved: 0, changed: 0 }, tracks: { added: 0, removed: 0, moved: 0, changed: 0 }, markers: { added: 0, removed: 0, changed: 0 }, other: false,
    });
  });

  it("holds two that ask at once to one step each: the same step is never taken back twice", async () => {
    editCut(root, scene, [clip("a")]);
    const steps = 60;
    for (let i = 0; i < steps; i += 1) editCut(root, scene, [{ op: "set-marker", marker: { id: `m${i}`, at: i } }]); // revision steps + 1
    const run = (name: string, count: number) => new Promise<{ name: string; taken: number[]; refused: string[] }>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", worker, root, "tide", "010", name, String(count)], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.stderr.on("data", (chunk) => { err += chunk; });
      child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
    });
    const asked = [run("one", 40), run("two", 40), run("three", 40)];
    writeFileSync(join(root, "go"), "");
    const answers = await Promise.all(asked);
    const taken = answers.flatMap((answer) => answer.taken).sort((a, b) => a - b);
    // As many steps as there were are taken, each once, and every ask past them is told there is none.
    expect(taken).toEqual(Array.from({ length: steps }, (_, i) => i + 2));
    expect(answers.flatMap((answer) => answer.refused)).toEqual(Array.from({ length: 120 - steps }, () => "nothing-to-undo"));
    expect(now().revision).toBe(2 * steps + 1);
    expect(now().markers).toBeUndefined();
    expect(existsSync(join(historyDir(), "index.json"))).toBe(true);
  }, 120_000);
});
