// A cut's own history (ADR-0112): every cut the store writes keeps the one
// it replaced, whoever wrote it, and the last step can be taken back and
// done again, as a new revision: anyone's by a person, its own by the agent.
// Held together by the cut's lock, bounded, held to the bytes that were kept,
// and said when it could not be written.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import {
  CUT_HISTORY_KEPT, FilmError, acceptOutsideCut, assembleCut, countChange, createFilm, createScene, createShot, cutHistory, cutPath, editCut, putCutWithRecord, readCut, readCutRecord, redoCut, sceneUnit, undoCut,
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
/** What is in the cut's file now, put there as a file route puts it, by whose credential asked. */
const byRoute = (by: "person" | "agent"): (() => void) => {
  const text = readFileSync(cutPath(root, scene), "utf-8");
  return putCutWithRecord(root, scene, by, text, { named: "artifacts/cut.json", put: () => writeFileSync(cutPath(root, scene), text), back: () => undefined });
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
    expect(redoCut(root, scene, { by: "person", expectedRevision: 6 }).step).toMatchObject({ revision: 3, by: "agent" });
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
    // Back over the lock: the step is a person's.
    expect(refusal(() => undoCut(root, scene, { by: "agent" }))).toBe("operator");
    expect(now()).toMatchObject({ revision: 3 });
    expect(cutHistory(root, scene).undo).toHaveLength(2);
    editCut(root, scene, [clip("b")], { editor: "agent" }); // 4: beside the locked clip
    expect(undoCut(root, scene, { by: "agent" }).cut.revision).toBe(5); // its own, which touches nothing locked
    undoCut(root, scene, { by: "person" }); // the lock, a person's to take back
    expect(now().tracks[0]!.clips[0]!.locked).toBeUndefined();
    // Done again, the lock is the person's again: the agent's redo of it is refused too.
    expect(refusal(() => redoCut(root, scene, { by: "agent" }))).toBe("operator");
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
    // Whose hand it was nobody can tell, so it is not the agent's own.
    expect(refusal(() => undoCut(root, scene, { by: "agent" }))).toBe("operator");
    undoCut(root, scene, { by: "person" });
    expect(now().markers).toEqual([{ id: "m", at: 3 }]);
    expect(cutHistory(root, scene).redo[0]).toMatchObject({ by: "outside", change: { markers: { added: 1 } } });
    expect(readCut(root, scene).outside).toBeNull();

    // A file route's write is whose credential asked.
    writeFileSync(cutPath(root, scene), JSON.stringify({ ...now(), markers: [] }));
    byRoute("person");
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
      const said: string[] = [];
      expect(editCut(root, scene, [clip("b")], { historyNotKept: (why) => said.push(why) }).cut.revision).toBe(2);
      expect(said).toEqual([expect.stringMatching(/^the cut stands as it was written, but its history could not be: .*a link, or a file, stands where its folder goes/)]);
      expect(readdirSync(outside)).toEqual([]);
      expect(cutHistory(root, scene)).toEqual({ undo: [], redo: [] });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("has the agent take back and do again its own steps, an assembly it asked for among them, and no person's", async () => {
    editCut(root, scene, [clip("a"), clip("b")], { editor: "person" });
    editCut(root, scene, [{ op: "remove-clip", clip: "b" }], { editor: "person" }); // 2: a person takes a clip out
    const before = readFileSync(cutPath(root, scene), "utf-8");
    let said = "";
    try {
      undoCut(root, scene, { by: "agent", expectedRevision: 2 });
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toBe("the step that made revision 2 of the cut of tide/010 is a person's: the agent takes back only its own. Edit the cut as it is, or ask the person to take it back");
    expect(readFileSync(cutPath(root, scene), "utf-8")).toBe(before);
    // Taken back by the person, it is not the agent's to do again either.
    undoCut(root, scene, { by: "person" });
    expect(refusal(() => redoCut(root, scene, { by: "agent" }))).toBe("operator");
    expect(ids(now())).toEqual(["a@0", "b@24"]);

    editCut(root, scene, [clip("c")], { editor: "agent" });
    expect(undoCut(root, scene, { by: "agent" }).step.by).toBe("agent");
    expect(redoCut(root, scene, { by: "agent" }).step.by).toBe("agent");

    const assemble = (askedBy?: "person" | "agent") => writeCut(root, scene, { ...now(), markers: [{ id: `by-${askedBy ?? "nobody"}`, at: 1 }] }, { by: "assemble", ...(askedBy ? { askedBy } : {}) });
    assemble("agent");
    expect(cutHistory(root, scene).undo[0]).toMatchObject({ by: "assemble", askedBy: "agent" });
    expect(undoCut(root, scene, { by: "agent" }).step).toMatchObject({ by: "assemble", askedBy: "agent" });
    for (const asked of ["person", undefined] as const) {
      assemble(asked);
      expect(refusal(() => undoCut(root, scene, { by: "agent" })), String(asked)).toBe("operator");
      undoCut(root, scene, { by: "person" });
    }
    // An assembly made through the assembler keeps who asked.
    createShot(root, { film: "tide", scene: "010", slug: "010-sky", title: "Sky", source: "generated" });
    await assembleCut(root, scene, { askedBy: "agent" });
    expect(cutHistory(root, scene).undo[0]).toMatchObject({ by: "assemble", askedBy: "agent" });
  });

  it("leaves to a person what a person took back, the agent's own step too", () => {
    editCut(root, scene, [clip("a")], { editor: "person" });
    editCut(root, scene, [clip("b")], { editor: "agent" }); // 2
    undoCut(root, scene, { by: "person" });
    const before = readFileSync(cutPath(root, scene), "utf-8");
    expect(refusal(() => redoCut(root, scene, { by: "agent" }))).toBe("operator");
    expect(() => redoCut(root, scene, { by: "agent" })).toThrow(/was taken back by a person: it is a person's to do again/);
    expect(readFileSync(cutPath(root, scene), "utf-8")).toBe(before);
    // Done again by the person, it is the agent's own as before: to take back, and then to do again.
    redoCut(root, scene, { by: "person" });
    undoCut(root, scene, { by: "agent" });
    expect(redoCut(root, scene, { by: "agent" }).step).toMatchObject({ revision: 2, by: "agent" });
    // An answer says who took it back, and offers to each what each may do.
    expect(cutHistory(root, scene, 20, "agent")).toEqual({ undo: [expect.objectContaining({ revision: 2 })], redo: [] });
    undoCut(root, scene, { by: "agent" });
    expect(cutHistory(root, scene, 20, "agent").redo).toEqual([expect.objectContaining({ revision: 2, takenBackBy: "agent" })]);
    redoCut(root, scene, { by: "agent" });
    expect(cutHistory(root, scene).undo[0]).not.toHaveProperty("takenBackBy");
    undoCut(root, scene, { by: "person" });
    expect(cutHistory(root, scene).redo).toEqual([expect.objectContaining({ revision: 2, takenBackBy: "person" })]);
    expect(cutHistory(root, scene, 20, "agent").redo).toEqual([]);
    // The agent's lists end at the first step that is not its own, though one of its own is past it.
    redoCut(root, scene, { by: "person" });
    editCut(root, scene, [clip("c")], { editor: "person" });
    expect(cutHistory(root, scene, 20, "agent").undo).toEqual([]);
    expect(cutHistory(root, scene).undo).toHaveLength(2);
  });

  it("a write of the file that is itself put back leaves the record and the history as they were, and what was undone can be done again", () => {
    for (let n = 0; n < 3; n += 1) editCut(root, scene, [clip(`c${n}`)], { editor: "person" });
    undoCut(root, scene, { by: "person" });
    const all = () => Object.fromEntries(readdirSync(historyDir()).sort().map((name) => [name, readFileSync(join(historyDir(), name), "utf-8")]));
    const [text, record, history, before] = [readFileSync(cutPath(root, scene), "utf-8"), readCutRecord(root, scene), cutHistory(root, scene), all()];
    expect(history.redo).toHaveLength(1);
    writeFileSync(cutPath(root, scene), JSON.stringify({ ...now(), markers: [{ id: "m", at: 1 }] }));
    const back = byRoute("person");
    expect(cutHistory(root, scene)).toMatchObject({ undo: [{ by: "person" }, {}], redo: [] });
    back();
    writeFileSync(cutPath(root, scene), text);
    expect([readCutRecord(root, scene), cutHistory(root, scene), all()]).toEqual([record, history, before]);
    expect(ids(redoCut(root, scene, { by: "person" }).cut)).toHaveLength(3);
  });

  it("has no step of the agent's in a file it wrote whole: what was in it before is not known to be the agent's", () => {
    const byHand = (id: string): void => {
      const cut = now();
      cut.tracks[0]!.clips.push({ id, source: { color: "#ffffff" }, at: 24, duration: 24 });
      writeFileSync(cutPath(root, scene), JSON.stringify(cut));
    };
    editCut(root, scene, [clip("a")], { editor: "person" });
    byHand("hand");
    const written = now();
    written.tracks[0]!.clips[0]!.note = "darker";
    writeFileSync(cutPath(root, scene), JSON.stringify(written));
    byRoute("agent");
    // The record says whose write it was; the history, that the step is nobody's own.
    expect(readCutRecord(root, scene)).toMatchObject({ by: "agent" });
    expect(cutHistory(root, scene).undo).toEqual([expect.objectContaining({ by: "outside", change: expect.objectContaining({ clips: { added: 1, removed: 0, moved: 0, changed: 1 } }) })]);
    expect(refusal(() => undoCut(root, scene, { by: "agent" }))).toBe("operator");
    expect(ids(now())).toEqual(["a@0", "hand@24"]);
    undoCut(root, scene, { by: "person" });
    expect(ids(now())).toEqual(["a@0"]);
  });

  it("keeps a hand's change apart from the agent's operation or whole cut made on it: a step each", () => {
    const works: [string, () => unknown][] = [
      ["an operation", () => editCut(root, scene, [{ op: "set-clip", clip: "a", set: { note: "darker" } }], { editor: "agent" })],
      ["a whole cut", () => { const cut = now(); cut.tracks[0]!.clips[0]!.note = "darker"; writeCut(root, scene, cut, { by: "agent" }); }],
      ["an assembly", () => writeCut(root, scene, { ...now(), markers: [{ id: "m", at: 1 }] }, { by: "assemble", askedBy: "agent" })],
    ];
    editCut(root, scene, [clip("a")], { editor: "person" });
    for (const [what, work] of works) {
      const cut = now();
      cut.tracks[0]!.clips.push({ id: "hand", source: { color: "#ffffff" }, at: 24, duration: 24 });
      writeFileSync(cutPath(root, scene), JSON.stringify(cut));
      work();
      expect(cutHistory(root, scene).undo.slice(0, 2).map((step) => [step.askedBy ?? step.by, step.change.clips.added]), what).toEqual([["agent", 0], ["outside", 1]]);
      undoCut(root, scene, { by: "agent" });
      expect(ids(now()), what).toEqual(["a@0", "hand@24"]);
      expect(refusal(() => undoCut(root, scene, { by: "agent" })), what).toBe("operator");
      undoCut(root, scene, { by: "person" });
      expect(ids(now()), what).toEqual(["a@0"]);
    }
  });

  it("writes no cut that is not the one that was kept: the step is refused, said, and no longer offered", () => {
    editCut(root, scene, [clip("a")]);
    editCut(root, scene, [clip("b")]); // 2
    editCut(root, scene, [clip("c")]); // 3
    const index = () => JSON.parse(readFileSync(join(historyDir(), "index.json"), "utf-8"));
    const state = join(historyDir(), `${index().undo[0].before.state}.json`);
    const kept = JSON.parse(readFileSync(state, "utf-8"));
    writeFileSync(state, JSON.stringify({ ...kept, tracks: kept.tracks.map((track: object) => ({ ...track, clips: [] })) }));
    // The last step is whole: offered, and what is past it is not.
    const offered = cutHistory(root, scene);
    expect(offered.undo.map((step) => step.revision)).toEqual([3]);
    expect(offered.damaged).toBe("the step that made revision 2 cannot be taken back, nor any before it: the cut it leads to is not there any more as it was kept");
    undoCut(root, scene, { by: "person" });
    const before = [readFileSync(cutPath(root, scene), "utf-8"), readFileSync(join(historyDir(), "index.json"), "utf-8")];
    expect(refusal(() => undoCut(root, scene, { by: "person" }))).toBe("history-damaged");
    expect(() => undoCut(root, scene, { by: "person" })).toThrow(/^no step of the cut of tide\/010 was taken back, and nothing was written: the step that made revision 2 cannot be taken back: the cut it leads to is not there any more as it was kept/);
    expect([readFileSync(cutPath(root, scene), "utf-8"), readFileSync(join(historyDir(), "index.json"), "utf-8")]).toEqual(before);
    // Gone altogether is the same.
    rmSync(state);
    expect(cutHistory(root, scene)).toMatchObject({ undo: [], redo: [{ revision: 3 }], damaged: expect.any(String) });
    // The next edit has its step, though the state of the cut it replaced was the one lost.
    redoCut(root, scene);
    rmSync(join(historyDir(), `${index().head.state}.json`));
    editCut(root, scene, [clip("d")]);
    expect(cutHistory(root, scene).undo.map((step) => step.revision)).toEqual([6, 3]);
    undoCut(root, scene);
    expect(ids(now())).toEqual(["a@0", "b@24", "c@48"]);
  });

  it("offers no step to a cut that does not hold, made outside the tools", () => {
    editCut(root, scene, [clip("a")]);
    const broken = { ...now(), tracks: now().tracks.map((track) => ({ ...track, clips: [...track.clips, ...track.clips] })) };
    writeFileSync(cutPath(root, scene), JSON.stringify(broken));
    acceptOutsideCut(root, scene, "person");
    writeCut(root, scene, { ...broken, tracks: broken.tracks.map((track) => ({ ...track, clips: track.clips.slice(0, 1) })) });
    expect(cutHistory(root, scene)).toEqual({ undo: [], redo: [], damaged: expect.stringMatching(/does not hold as a cut$/) });
    expect(refusal(() => undoCut(root, scene))).toBe("history-damaged");
  });

  it("goes on past a damaged list of steps, gives only whole ones, and says what was lost", () => {
    editCut(root, scene, [clip("a")]);
    for (const id of ["b", "c", "d"]) editCut(root, scene, [clip(id)]); // 2, 3, 4
    const file = join(historyDir(), "index.json");
    const whole = JSON.parse(readFileSync(file, "utf-8"));
    const bad: Record<string, (step: any) => void> = {
      "no change": (step) => { delete step.change; }, "a change with a word": (step) => { step.change.clips.added = "one"; }, "nobody": (step) => { step.by = "sergio"; },
      "no tracks": (step) => { delete step.change.tracks; }, "no markers": (step) => { delete step.change.markers; }, "no other": (step) => { step.change.other = 1; },
      "no revision": (step) => { step.revision = -1; }, "no instant": (step) => { step.at = "yesterday"; }, "no state": (step) => { step.before = 3; }, "one count too many": (step) => { step.change.tracks.lost = 1; },
    };
    for (const [what, spoil] of Object.entries(bad)) {
      const doc = structuredClone(whole);
      spoil(doc.undo[1]); // the step that made revision 3
      writeFileSync(file, JSON.stringify(doc));
      const history = cutHistory(root, scene);
      expect(history.undo.map((step) => step.revision), what).toEqual([4]);
      expect(history.damaged, what).toBe("the list of its steps is damaged: 2 of them cannot be taken");
    }
    // Not a list at all: nothing is offered, an ask writes nothing, and the next edit starts it again and says so.
    writeFileSync(file, "{ half");
    expect(cutHistory(root, scene)).toEqual({ undo: [], redo: [], damaged: "the list of its steps cannot be read, so none of those made until now can be taken" });
    expect(refusal(() => undoCut(root, scene))).toBe("history-damaged");
    expect(readFileSync(file, "utf-8")).toBe("{ half");
    const said: string[] = [];
    editCut(root, scene, [clip("e")], { historyNotKept: (why) => said.push(why) });
    expect(said).toEqual(["the cut's history was damaged, and goes on from here: the list of its steps cannot be read, so none of those made until now can be taken"]);
    expect(cutHistory(root, scene)).toEqual({ undo: [expect.objectContaining({ revision: 5 })], redo: [] });
    undoCut(root, scene);
    expect(ids(now())).toEqual(["a@0", "b@24", "c@48", "d@72"]);
  });

  it("keeps the agent's step when the agent's own process writes the cut, and no other writer's hand gets in its folder", async () => {
    editCut(root, scene, [clip("a")]); // 1
    editCut(root, scene, [clip("z")]); // 2
    undoCut(root, scene); // 3: what the agent writes next drops the cut that could be done again
    const said: string[] = [];
    await askedThrough({ by: "agent", entry: "pva_edit_cut" }, () => atTheDoors(root, () => {
      editCut(root, scene, [clip("b")], { editor: "agent", historyNotKept: (why) => said.push(why) });
      for (let i = 0; i < 3; i += 1) editCut(root, scene, [{ op: "set-marker", marker: { id: `m${i}`, at: i } }], { editor: "agent", historyNotKept: (why) => said.push(why) });
    }));
    expect(said).toEqual([]);
    expect(cutHistory(root, scene).undo.map((step) => [step.revision, step.by])).toEqual([[7, "agent"], [6, "agent"], [5, "agent"], [4, "agent"]]);
    expect(readdirSync(historyDir()).sort()).toEqual(["1.json", "3.json", "4.json", "5.json", "6.json", "index.json"]);
    for (const by of ["agent", "human"] as const) {
      await expect(askedThrough({ by, entry: "a tool" }, () => atTheDoors(root, () => putFile(join(historyDir(), "1.json"), "{}"))), by).rejects.toMatchObject({ code: "ENGINE_RECORD", details: { record: "cut-history" } });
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
