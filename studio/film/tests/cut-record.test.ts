// A cut changed without going through the store is noticed, and what happens
// next is the operator's choice of mode.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CUT_RECORD_PATH, FilmError, acceptOutsideCut, assembleCut, describeDrift, checkUnitCut, createFilm, createScene, createShot, cutPath, cutStatus, editCut,
  lockedTouched, readCut, readCutRecord, renderUnit, sceneUnit, shotUnit, unitDir, writeCut, type CutTimeline,
} from "../src/index.js";

let root: string;
const scene = sceneUnit("tide", "010-shore");
const shot = (slug: string) => shotUnit("tide", "010-shore", slug);

/** Rewrite the scene's cut.json directly, as an agent with a shell or a person with an editor would. */
const outside = (change: (cut: CutTimeline) => void): void => {
  const cut = JSON.parse(readFileSync(cutPath(root, scene), "utf-8")) as CutTimeline;
  change(cut);
  writeFileSync(cutPath(root, scene), JSON.stringify(cut));
};
const clipOf = (cut: CutTimeline, id: string) => cut.tracks.flatMap((track) => track.clips).find((clip) => clip.id === id)!;
const free = (): void => writeFileSync(join(root, "tide", "settings.yaml"), "agent:\n  mode: free\n");

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "film-cut-record-"));
  mkdirSync(join(root, "lessons", "series"), { recursive: true });
  createFilm(root, { slug: "tide", title: "Tide", format: "scope-24" });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  for (const slug of ["010-sky", "020-sea"]) {
    createShot(root, { film: "tide", scene: "010-shore", slug, title: slug, source: "generated" });
    editCut(root, shot(slug), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#203050" }, duration: 24 } }], { expectedRevision: 0 });
  }
  await assembleCut(root, scene);
  // A person locks the sea.
  editCut(root, scene, [{ op: "set-clip", clip: "020-sea", set: { locked: true } }], { editor: "person" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("lockedTouched", () => {
  const cut = (): CutTimeline => structuredClone(readCut(root, scene).cut!);
  it("is empty when what was locked is as it was, whatever else changed", () => {
    const after = cut();
    clipOf(after, "010-sky").duration = 12;
    expect(lockedTouched(cut(), after)).toEqual([]);
  });
  it("names a locked clip that changed, was unlocked or is gone", () => {
    const changed = cut(); clipOf(changed, "020-sea").duration = 12;
    const unlocked = cut(); delete clipOf(unlocked, "020-sea").locked;
    const gone = cut(); gone.tracks[0]!.clips = gone.tracks[0]!.clips.filter((clip) => clip.id !== "020-sea");
    for (const after of [changed, unlocked, gone]) expect(lockedTouched(cut(), after)).toEqual(['clip "020-sea"']);
  });
  it("does not mind the order of a clip's keys", () => {
    const after = cut();
    const sea = clipOf(after, "020-sea");
    const reordered = Object.fromEntries(Object.entries(sea).reverse());
    after.tracks[0]!.clips = after.tracks[0]!.clips.map((clip) => (clip.id === "020-sea" ? (reordered as typeof clip) : clip));
    expect(lockedTouched(cut(), after)).toEqual([]);
  });
  it("names a lock that was set outside", () => {
    const after = cut(); clipOf(after, "010-sky").locked = true;
    expect(lockedTouched(cut(), after)).toEqual(['the lock on clip "010-sky"']);
  });
  it("names everything locked when the cut cannot be read", () => {
    expect(lockedTouched(cut(), null)).toEqual(['clip "020-sea"']);
  });
});

describe("a write through the store", () => {
  it("leaves a record of what was stored and by whom", () => {
    const record = readCutRecord(root, scene)!;
    const stored = readCut(root, scene);
    expect(record.hash).toBe(stored.hash);
    expect(record.revision).toBe(stored.cut!.revision);
    expect(record.by).toBe("person");
    expect(record.cut).toEqual(stored.cut);
    expect(stored.outside).toBeNull();
    editCut(root, scene, [{ op: "set-clip", clip: "010-sky", set: { note: "wider" } }], { editor: "agent" });
    expect(readCutRecord(root, scene)!.by).toBe("agent");
    expect(readCut(root, scene).outside).toBeNull();
  });
});

describe("the agent's whole cut, in either mode", () => {
  const cut = (): CutTimeline => structuredClone(readCut(root, scene).cut!);
  const whole = (change: (cut: CutTimeline) => void): CutTimeline => { const next = cut(); change(next); return next; };
  for (const mode of ["guarded", "free"] as const) {
    it(`${mode}: is refused what the agent's operations are refused, as they are`, () => {
      if (mode === "free") free();
      const refusals: [string, CutTimeline][] = [
        ["changes a locked clip", whole((c) => { clipOf(c, "020-sea").duration = 12; })],
        ["moves it", whole((c) => { clipOf(c, "020-sea").at += 4; })],
        ["removes it", whole((c) => { c.tracks[0]!.clips = c.tracks[0]!.clips.filter((clip) => clip.id !== "020-sea"); })],
        ["unlocks it", whole((c) => { delete clipOf(c, "020-sea").locked; })],
        ["locks another", whole((c) => { clipOf(c, "010-sky").locked = true; })],
        ["removes the track that holds it", whole((c) => { c.tracks[0]!.id = "v2"; })],
      ];
      const before = readCut(root, scene).hash;
      for (const [what, next] of refusals) {
        let refused: unknown;
        try { writeCut(root, scene, next, { by: "agent" }); } catch (error) { refused = error; }
        expect(refused, what).toBeInstanceOf(FilmError);
        expect((refused as FilmError).code, what).toBe("bad-edit");
        expect((refused as Error).message, what).toMatch(/locked by a person|only a person locks or unlocks/);
      }
      expect(readCut(root, scene).hash).toBe(before);
      // What a person locked is left alone: the rest is the agent's to change, and a person's all of it.
      expect(writeCut(root, scene, whole((c) => { clipOf(c, "010-sky").duration = 12; }), { by: "agent" }).revision).toBe(3);
      expect(writeCut(root, scene, whole((c) => { clipOf(c, "020-sea").duration = 12; }), { by: "person" }).revision).toBe(4);
    });
  }
});

describe("a cut changed outside the tools, guarded (the default)", () => {
  it("is noticed, and accepted when nothing locked was touched", () => {
    outside((cut) => { clipOf(cut, "010-sky").note = "by hand"; });
    const drift = readCut(root, scene).outside!;
    expect(drift.touched).toEqual([]);
    expect(drift.held).toBe(false);
    expect(cutStatus(root, scene).reason).not.toMatch(/outside the studio/);

    const result = editCut(root, scene, [{ op: "set-clip", clip: "010-sky", set: { opacity: 0.5 } }], { editor: "agent" });
    expect(clipOf(result.cut, "010-sky").note).toBe("by hand");
    const record = readCutRecord(root, scene)!;
    expect(record.outside).toHaveLength(1);
    expect(record.outside![0]).toMatchObject({ touched: [], accepted: "nothing-locked" });
    expect(readCut(root, scene).outside).toBeNull();
  });

  it("holds the cut when a locked clip was changed: no edit by the agent, no assembly, no render", async () => {
    outside((cut) => { clipOf(cut, "020-sea").duration = 12; });
    const drift = readCut(root, scene).outside!;
    expect(drift.touched).toEqual(['clip "020-sea"']);
    expect(drift.held).toBe(true);

    expect(() => editCut(root, scene, [{ op: "set-clip", clip: "010-sky", set: { opacity: 0.5 } }], { editor: "agent" }))
      .toThrow(/changed outside the studio's tools.*clip "020-sea"/);
    await expect(assembleCut(root, scene)).rejects.toThrow(/changed outside the studio's tools/);
    await expect(renderUnit(root, scene, { quality: "preview" })).rejects.toThrow(/changed outside the studio's tools/);

    const status = cutStatus(root, scene);
    expect(status.state).toBe("blocked");
    expect(status.reason).toMatch(/until a person keeps it/);
    const problems = await checkUnitCut(root, scene);
    expect(problems.find((p) => p.code === "outside-change")?.severity).toBe("error");
  });

  it("holds the cut when a clip was unlocked outside, which the agent's own tool refuses", () => {
    expect(() => editCut(root, scene, [{ op: "set-clip", clip: "020-sea", set: { locked: null } }], { editor: "agent" })).toThrow(/locked by a person/);
    outside((cut) => { delete clipOf(cut, "020-sea").locked; });
    expect(() => editCut(root, scene, [{ op: "set-clip", clip: "020-sea", set: { duration: 6 } }], { editor: "agent" }))
      .toThrow(/changed outside the studio's tools/);
  });

  it("is not held when it cannot be read: it is a cut that cannot be used, not a breach of a lock", () => {
    for (const text of ["{ not json", JSON.stringify({ tracks: "none" })]) {
      writeFileSync(cutPath(root, scene), text);
      const drift = readCut(root, scene).outside!;
      // What was locked is not in it, and says so; nothing is held for it.
      expect(drift.touched).toEqual(['clip "020-sea"']);
      expect(drift.held).toBe(false);
      expect(drift.mode).toBe("guarded");
      const status = cutStatus(root, scene);
      expect(status.state).toBe("invalid-cut");
      expect(describeDrift("the scene", drift)).toMatch(/cannot be read/);
      expect(describeDrift("the scene", drift)).not.toMatch(/agent\.mode: free/);
    }
  });

  it("is released when what was locked is put back", () => {
    const before = readFileSync(cutPath(root, scene), "utf-8");
    outside((cut) => { clipOf(cut, "020-sea").duration = 12; });
    expect(readCut(root, scene).outside!.held).toBe(true);
    writeFileSync(cutPath(root, scene), before);
    expect(readCut(root, scene).outside).toBeNull();
  });

  it("is released when a person saves it, and the record says a person kept it", () => {
    outside((cut) => { clipOf(cut, "020-sea").duration = 12; });
    const kept = editCut(root, scene, [{ op: "set-marker", marker: { id: "m", at: 0 } }], { editor: "person" });
    expect(clipOf(kept.cut, "020-sea").duration).toBe(12);
    expect(readCut(root, scene).outside).toBeNull();
    expect(readCutRecord(root, scene)!.outside!.at(-1)).toMatchObject({ touched: ['clip "020-sea"'], accepted: "person" });
    editCut(root, scene, [{ op: "set-clip", clip: "010-sky", set: { opacity: 0.5 } }], { editor: "agent" });
  });

  it("is released when a person keeps it as it is, without editing", () => {
    outside((cut) => { clipOf(cut, "020-sea").duration = 12; });
    expect(() => acceptOutsideCut(root, scene, "render")).toThrow(/changed outside the studio's tools/);
    const drift = acceptOutsideCut(root, scene, "person")!;
    expect(drift.touched).toEqual(['clip "020-sea"']);
    expect(readCut(root, scene).outside).toBeNull();
    const record = readCutRecord(root, scene)!;
    expect(record.by).toBe("outside");
    expect(record.outside!.at(-1)!.accepted).toBe("person");
    expect(acceptOutsideCut(root, scene, "person")).toBeNull();
  });
});

describe("a cut changed outside the tools, free", () => {
  it("is recorded with what it touched and never held", async () => {
    free();
    outside((cut) => { clipOf(cut, "020-sea").duration = 12; });
    const drift = readCut(root, scene).outside!;
    expect(drift).toMatchObject({ touched: ['clip "020-sea"'], held: false, mode: "free" });
    expect(cutStatus(root, scene).reason).not.toMatch(/outside the studio/);
    const problems = await checkUnitCut(root, scene);
    expect(problems.find((p) => p.code === "outside-change")?.severity).toBe("warning");

    editCut(root, scene, [{ op: "set-clip", clip: "010-sky", set: { opacity: 0.5 } }], { editor: "agent" });
    expect(readCutRecord(root, scene)!.outside!.at(-1)).toMatchObject({ touched: ['clip "020-sea"'], accepted: "free" });
  });

  it("still refuses the agent's own operation on a locked clip: the mode is about work done outside the tools", () => {
    free();
    expect(() => editCut(root, scene, [{ op: "set-clip", clip: "020-sea", set: { duration: 6 } }], { editor: "agent" })).toThrow(/locked by a person/);
  });
});

describe("a cut older than the record", () => {
  it("is not held, and gets its first record when it is next built on", () => {
    rmSync(join(unitDir(root, scene), CUT_RECORD_PATH));
    outside((cut) => { clipOf(cut, "020-sea").duration = 12; });
    expect(readCut(root, scene).outside).toBeNull();
    expect(acceptOutsideCut(root, scene, "render")).toBeNull();
    expect(existsSync(join(unitDir(root, scene), CUT_RECORD_PATH))).toBe(true);
    expect(readCutRecord(root, scene)!.by).toBe("unknown");
  });
});
