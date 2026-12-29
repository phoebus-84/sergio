// What keeps a render honest when more than one process renders a film, when
// its cut is edited meanwhile, and when its journal cannot be written.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  FilmError, createFilm, createScene, createShot, editCut, readCut, readPointer, readRenderLease, renderUnit, resolveCut,
  settleRenderJournal, shotUnit, unitDir, withRenderLease,
} from "../src/index.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

describe("rendering a film safely", () => {
  let root: string;
  const sky = shotUnit("tide", "010-shore", "010-sky");
  const sea = shotUnit("tide", "010-shore", "020-sea");
  const lease = () => join(root, "tide", ".cut", "render.lease.json");

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "film-render-safety-"));
    mkdirSync(join(root, "lessons", "series"), { recursive: true });
    createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    for (const [slug, color] of [["010-sky", "#203050"], ["020-sea", "#104030"]] as const) {
      createShot(root, { film: "tide", scene: "010-shore", slug, title: slug, source: "generated" });
      editCut(root, shotUnit("tide", "010-shore", slug), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color }, duration: 12 } }], { expectedRevision: 0 });
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lets one render of a film run at a time, and says what is being rendered", async () => {
    let release!: () => void;
    const first = withRenderLease(root, sky, "final", () => new Promise<string>((done) => (release = () => done("rendered"))));
    expect(readRenderLease(root, "tide")).toMatchObject({ unit: "tide/010-shore/010-sky", quality: "final", pid: process.pid });

    const second = withRenderLease(root, sea, "preview", async () => "should not run");
    await expect(second).rejects.toThrow(FilmError);
    await expect(second).rejects.toThrow(/tide\/010-shore\/010-sky is being rendered \(final\).*020-sea is not rendered beside it/);
    await expect(second).rejects.toMatchObject({ code: "render-in-progress" });

    release();
    expect(await first).toBe("rendered");
    expect(readRenderLease(root, "tide")).toBeNull();
    expect(existsSync(lease())).toBe(false);
    expect(await withRenderLease(root, sea, "preview", async () => "runs now")).toBe("runs now");
  });

  it("gives the lease back when the render fails", async () => {
    await expect(withRenderLease(root, sky, "final", async () => { throw new Error("ffmpeg fell over"); })).rejects.toThrow("ffmpeg fell over");
    expect(readRenderLease(root, "tide")).toBeNull();
  });

  it("says of a lease another process is taking, and has not yet written, that it does not know what it renders (#201)", async () => {
    mkdirSync(join(root, "tide", ".cut"), { recursive: true });
    // Half a lease: its writer has created the file and not yet filled it.
    writeFileSync(lease(), "");
    try {
      expect(readRenderLease(root, "tide")).toEqual({ unit: null, quality: null, startedAt: null, pid: null, host: null });
      const refused = withRenderLease(root, sea, "final", async () => "should not run");
      await expect(refused).rejects.toMatchObject({ code: "render-in-progress" });
      await expect(refused).rejects.toThrow(/^A render of the film is being started by another process: tide\/010-shore\/020-sea is not rendered beside it\. Wait for it, or stop it$/);
    } finally {
      rmSync(lease(), { force: true });
    }
  });

  it("says nothing it cannot vouch for of a lease written by hand, held and live but missing its quality or its start, or naming no unit's key (#201)", async () => {
    mkdirSync(join(root, "tide", ".cut"), { recursive: true });
    const whole = { token: "by-hand", unit: "tide/010-shore/010-sky", quality: "preview", startedAt: new Date().toISOString(), pid: process.pid, host: hostname() };
    const unknown = { unit: null, quality: null, startedAt: null, pid: null, host: null };
    try {
      writeFileSync(lease(), JSON.stringify(whole));
      expect(readRenderLease(root, "tide")).toEqual({ unit: whole.unit, quality: "preview", startedAt: whole.startedAt, pid: process.pid, host: hostname() });
      for (const partial of [
        { ...whole, quality: undefined }, { ...whole, startedAt: undefined }, { ...whole, quality: "draft" },
        { ...whole, startedAt: "this morning" }, { ...whole, startedAt: "" }, { ...whole, unit: "?" }, { ...whole, host: undefined },
      ]) {
        writeFileSync(lease(), JSON.stringify(partial));
        expect(readRenderLease(root, "tide"), JSON.stringify(partial)).toEqual(unknown);
      }
      // Held all the same: a render beside it is refused.
      await expect(withRenderLease(root, sea, "final", async () => "should not run")).rejects.toMatchObject({ code: "render-in-progress" });
      // A field the lease does not have is not passed on.
      writeFileSync(lease(), JSON.stringify({ ...whole, note: "mine" }));
      expect(readRenderLease(root, "tide")).not.toHaveProperty("note");
    } finally {
      rmSync(lease(), { force: true });
    }
  });

  it("takes over a lease its holder left behind", async () => {
    mkdirSync(join(root, "tide", ".cut"), { recursive: true });
    const left = { token: "gone", unit: "tide/010-shore/010-sky", quality: "final", startedAt: new Date().toISOString(), host: hostname() };

    // Its process is gone.
    writeFileSync(lease(), JSON.stringify({ ...left, pid: 2 ** 22 + 12345 }));
    expect(readRenderLease(root, "tide")).toBeNull();
    expect(await withRenderLease(root, sea, "final", async () => "taken over")).toBe("taken over");

    // Its process is there (this one), but it stopped touching the lease long ago.
    writeFileSync(lease(), JSON.stringify({ ...left, pid: process.pid }));
    expect(readRenderLease(root, "tide")).not.toBeNull();
    const old = new Date(Date.now() - 120_000);
    utimesSync(lease(), old, old);
    expect(readRenderLease(root, "tide")).toBeNull();
    expect(await withRenderLease(root, sea, "final", async () => "taken over")).toBe("taken over");

    // Nor does a holder touch it at a time yet to come.
    writeFileSync(lease(), JSON.stringify({ ...left, pid: process.pid }));
    const later = new Date(Date.now() + 120_000);
    utimesSync(lease(), later, later);
    expect(readRenderLease(root, "tide")).toBeNull();
    expect(await withRenderLease(root, sea, "final", async () => "taken over")).toBe("taken over");
  });

  describe("where a link leads out of the film", () => {
    let outside: string;
    const theirs = () => join(outside, "render.lease.json");
    /** A folder of someone else's, with a file of the lease's name that says a render is at work; and what it is like. */
    const fill = (doc: object = {}) => {
      rmSync(join(root, "tide", ".cut"), { recursive: true, force: true });
      outside = mkdtempSync(join(tmpdir(), "film-lease-outside-"));
      writeFileSync(theirs(), JSON.stringify({ token: "t", unit: "tide/010-shore/010-sky", quality: "final", startedAt: new Date().toISOString(), pid: process.pid, host: hostname(), ...doc }));
    };
    const asItIs = () => [readdirSync(outside), readFileSync(theirs(), "utf-8"), statSync(theirs()).mtimeMs];
    const clear = () => { rmSync(join(root, "tide", ".cut"), { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); };

    it("refuses a render whose .cut is a link, and reads, writes and removes nothing through it", async () => {
      const work = vi.fn(async () => "should not run");
      for (const pid of [process.pid, 2 ** 22 + 12345]) { // one at work, and one left by a crash
        fill({ pid });
        symlinkSync(outside, join(root, "tide", ".cut"));
        const before = asItIs();
        await expect(withRenderLease(root, sky, "final", work)).rejects.toMatchObject({ code: "ENGINE_FOLDER" });
        expect(readRenderLease(root, "tide")).toBeNull();
        expect(asItIs()).toEqual(before);
        clear();
      }
      expect(work).not.toHaveBeenCalled();
    });

    it("neither touches nor removes what is there when .cut, or the lease, becomes a link while it renders", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      try {
        for (const swapped of [".cut", ".cut/render.lease.json"]) {
          fill();
          await withRenderLease(root, sky, "final", async () => {
            writeFileSync(theirs(), readFileSync(lease())); // even one that says it is this render's
            const old = new Date(Date.now() - 5_000);
            utimesSync(theirs(), old, old);
            const at = join(root, "tide", swapped);
            rmSync(at, { recursive: true });
            symlinkSync(swapped === ".cut" ? outside : theirs(), at);
          }).catch(() => undefined);
          expect(readdirSync(outside), swapped).toEqual(["render.lease.json"]);
          clear();

          fill();
          let before: unknown;
          await withRenderLease(root, sky, "final", async () => {
            const at = join(root, "tide", swapped);
            const old = new Date(Date.now() - 5_000);
            utimesSync(theirs(), old, old);
            before = asItIs();
            rmSync(at, { recursive: true });
            symlinkSync(swapped === ".cut" ? outside : theirs(), at);
            vi.advanceTimersByTime(10_000);
          });
          expect(asItIs(), swapped).toEqual(before);
          clear();
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it("takes a lease that is a link for none: the link goes, and what it leads to stays", async () => {
      fill();
      mkdirSync(join(root, "tide", ".cut"));
      symlinkSync(theirs(), lease());
      const before = asItIs();
      expect(readRenderLease(root, "tide")).toBeNull();
      expect(await withRenderLease(root, sky, "final", async () => "rendered")).toBe("rendered");
      expect(asItIs()).toEqual(before);
      expect(existsSync(lease())).toBe(false);
      clear();
    });
  });

  it.skipIf(!hasFfmpeg)("does not let a render of the cut as it was take the place of one that is current", async () => {
    const output = join(unitDir(root, sky), "output");
    let edited = false;
    const render = await renderUnit(root, sky, {
      onProgress: () => {
        if (edited) return;
        edited = true;
        // While this renders, a person edits the cut and it is rendered again elsewhere.
        const cut = editCut(root, sky, [{ op: "set-clip", clip: "c", set: { opacity: 0.5 } }], { editor: "person" }).cut;
        mkdirSync(output, { recursive: true });
        writeFileSync(join(output, "final-newer.mp4"), "the render of the cut as it now is");
        writeFileSync(join(output, "current.json"), JSON.stringify({
          renderId: "final-newer", path: "final-newer.mp4", quality: "final", fingerprint: resolveCut(root, sky, cut, { quality: "final" }).fingerprint,
          frames: 12, durationSeconds: 0.5, createdAt: new Date().toISOString(),
        }));
      },
    });

    expect(edited).toBe(true);
    expect(render.current).toBe(false);
    expect(existsSync(join(root, render.path)), "the render is kept").toBe(true);
    expect(render.warnings.map((w) => w.code)).toContain("render-superseded");
    expect(readPointer(root, sky, "final")!.renderId).toBe("final-newer");
  });

  it.skipIf(!hasFfmpeg)("still points a unit at a render of an edited cut when nothing current stands in its place", async () => {
    let edited = false;
    const render = await renderUnit(root, sea, {
      onProgress: () => {
        if (edited) return;
        edited = true;
        editCut(root, sea, [{ op: "set-clip", clip: "c", set: { opacity: 0.5 } }], { editor: "person" });
      },
    });
    expect(render.current).toBe(true);
    expect(readPointer(root, sea, "final")!.renderId).toBe(render.renderId);
    expect(render.warnings.map((w) => w.code)).not.toContain("render-superseded");
  });

  it("makes a render's pieces, and lays it out, through no link: it is refused before anything is drawn", async () => {
    const dir = unitDir(root, sea);
    const outside = mkdtempSync(join(tmpdir(), "film-pieces-outside-"));
    try {
      for (const at of [".cut/scratch", ".cache/media/cut-pieces", ".cache/media", ".cache"]) {
        const [own, aside] = [join(dir, at), join(dir, "aside")];
        mkdirSync(own, { recursive: true });
        renameSync(own, aside);
        symlinkSync(outside, own);
        await expect(renderUnit(root, sea, { force: true }), at).rejects.toMatchObject({ code: "ENGINE_FOLDER" });
        expect(readdirSync(outside), at).toEqual([]);
        rmSync(own);
        renameSync(aside, own);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasFfmpeg).each([
    ["", "EPERM", ".cut/pieces could not be removed, EPERM"],
    // The system's own word for a file it may not remove: it says nothing of why.
    ["/a.mp4", "ENOTDIR", ".cut/pieces/a.mp4 could not be removed"],
  ])("goes on when the folder of an earlier version's pieces cannot be taken away, and its report says so and why (%s %s)", async (below, code, why) => {
    const earlier = join(unitDir(root, sea), ".cut", "pieces");
    mkdirSync(earlier, { recursive: true });
    const { rm: real } = fsp;
    const asked: unknown[] = [];
    fsp.rm = (async (at: string, ...rest: []) => {
      if (at !== earlier) return real(at, ...rest);
      asked.push(at);
      throw Object.assign(new Error(`${code}: ${at}`), { code, path: `${at}${below}` });
    }) as typeof fsp.rm;
    syncBuiltinESMExports();
    try {
      const render = await renderUnit(root, sea, { force: true });
      expect([render.current, asked]).toEqual([true, [earlier]]);
      const said = expect.objectContaining({ code: "earlier-pieces-left", severity: "warning", message: `the folder of an earlier version's pieces, .cut/pieces, could not be taken away (${why}): nothing is read from it, and it can be removed on the disk` });
      expect(render.warnings).toContainEqual(said);
      expect(JSON.parse(readFileSync(join(root, render.reportPath), "utf-8")).result.warnings).toContainEqual(said);
    } finally {
      fsp.rm = real;
      syncBuiltinESMExports();
    }
    const next = await renderUnit(root, sea, { force: true });
    expect([existsSync(earlier), next.warnings.map(({ code }) => code)]).toEqual([false, []]);
  });


  it.skipIf(!hasFfmpeg)("keeps the journal's line of a render it could not write, and writes it later", async () => {
    const dir = unitDir(root, sea);
    const journal = join(dir, "journal");
    const lines = () => readFileSync(join(journal, "events.jsonl"), "utf-8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; data: { renderId?: string } });

    // The journal cannot be written: a file stands where its folder was.
    renameSync(journal, join(dir, "journal.aside"));
    writeFileSync(journal, "not a folder");
    const render = await renderUnit(root, sea, { force: true });
    expect(render.current).toBe(true);
    expect(render.warnings.map((w) => w.code)).toContain("journal-not-written");
    const pending = join(dir, ".cache/media/cut-journal", `${render.renderId}.json`);
    expect(existsSync(pending)).toBe(true);
    expect(await settleRenderJournal(dir), "still not possible: kept").toEqual([]);
    expect(existsSync(pending)).toBe(true);

    rmSync(journal);
    renameSync(join(dir, "journal.aside"), journal);
    expect(await settleRenderJournal(dir)).toEqual([render.renderId]);
    expect(existsSync(pending)).toBe(false);
    expect(lines().filter((e) => e.type === "deliverable-current-changed" && e.data.renderId === render.renderId)).toHaveLength(1);
    expect(await settleRenderJournal(dir)).toEqual([]);
  });

  it("makes a waiting line itself, of the unit and of its one type, from what a render keeps; and drops what says anything else, in words to the log", async () => {
    const dir = unitDir(root, sea);
    const said = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const waiting = join(dir, ".cache/media/cut-journal");
    mkdirSync(waiting, { recursive: true });
    const before = readFileSync(join(dir, "journal/events.jsonl"), "utf-8");
    const whole = { renderId: "final-7-0a1b2c3d", frames: 12, cutRevision: 3, actor: "human", correlationId: "step-7" };
    const put = (name: string, doc: unknown) => writeFileSync(join(waiting, name), typeof doc === "string" ? doc : JSON.stringify(doc));
    // What else a line could say is not looked at: another's unit, another type, a cost.
    put("final-7-0a1b2c3d.json", { ...whole, type: "spend-settled", episode: sky, data: { reserveId: "r", cost: { currency: "USD", micros: 0 } } });
    const wrong: [string, unknown][] = [
      ["final-8-0a1b2c3d.json", whole], ["preview-8-0a1b2c3d.json", { ...whole, renderId: "preview-8-0a1b2c3d" }], ["final-9-0a1b2c3d.json", "{"], ["final-10-0a1b2c3d.json", "null"],
      ["final-11-0a1b2c3d.json", { ...whole, renderId: "final-11-0a1b2c3d", actor: "nobody" }], ["final-12-0a1b2c3d.json", { ...whole, renderId: "final-12-0a1b2c3d", frames: "all" }],
      ["x.json", { type: "spend-settled", actor: "human", episode: sea, data: { reserveId: "r", cost: { currency: "USD", micros: 0 }, basis: "provider" } }],
    ];
    for (const [name, doc] of wrong) put(name, doc);
    expect(await settleRenderJournal(dir)).toEqual(["final-7-0a1b2c3d"]);
    const lines = readFileSync(join(dir, "journal/events.jsonl"), "utf-8").slice(before.length).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(lines).toEqual([expect.objectContaining({
      type: "deliverable-current-changed", actor: "human", episodeRef: sea, correlationId: "step-7",
      data: { renderId: "final-7-0a1b2c3d", path: "output/final-7-0a1b2c3d.mp4", quality: "final", frames: 12, cutRevision: 3 },
    })]);
    expect(readdirSync(waiting)).toEqual([]);
    const words = said.mock.calls.flat().join("\n");
    for (const [name] of wrong) expect(words).toContain(`.cache/media/cut-journal/${name} is no line of a render, and was dropped`);
    said.mockRestore();
  });
});
