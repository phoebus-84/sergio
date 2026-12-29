// A film made through the agent's tools: created, cut from generated colour,
// rendered, changed. And the studio's other tools reaching a film's units.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AMBIENCE_SOURCES, EFFECTS_SOURCES, MUSIC_SOURCES, PICTURE_SOURCES, VOICE_SOURCES } from "@studio/contracts/src/film.mjs";
import { narratedEpisode } from "@studio/episode/testing";
import { editCut, filmUnit, readCut, sceneUnit, undoCut, writeCut } from "@studio/film";
import { parseJournal } from "@studio/contracts/src/journal.mjs";
import { describeRender, registerFilmTools } from "../src/film-tools.js";
import { sanitizeSlug } from "../src/trust-guards.js";
import { workspaceOf } from "../src/workspace-target.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

let root: string;
const previous = process.env.AVG_LIBRARY_ROOT;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "film-tools-"));
  process.env.AVG_LIBRARY_ROOT = root;
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});

function tools() {
  const registered = new Map<string, any>();
  registerFilmTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never);
  return Object.assign(
    async (name: string, params: Record<string, unknown>) => {
      const result = await registered.get(name)!.execute("call", params);
      return { ...result, text: result.content[0].text as string };
    },
    { names: () => [...registered.keys()].sort() },
  );
}

describe("film tools", () => {
  const run = tools();

  it("registers the film's tools, each saying what it does", () => {
    expect(run.names()).toEqual([
      "pva_assemble_cut", "pva_check_cut", "pva_create_film", "pva_create_scene", "pva_create_shot", "pva_cut_effects", "pva_cut_frame",
      "pva_edit_cut", "pva_film", "pva_footage", "pva_ingest_footage", "pva_inspect_media", "pva_render_cut", "pva_update_unit",
    ]);
  });

  it("makes a film, its scenes and shots, and gives each unit's address for the other tools", async () => {
    expect((await run("pva_film", {})).text).toMatch(/no film yet/);
    const film = await run("pva_create_film", { slug: "tide", title: "Tide", logline: "A keeper counts the waves.", format: "hd-24" });
    expect(film.isError).toBeUndefined();
    expect(film.text).toContain("channel: tide, series: _, episode: _");
    const scene = await run("pva_create_scene", { film: "tide", slug: "010-shore", title: "The shore", heading: "EXT. SHORE - DUSK", sequence: "night", sequenceTitle: "Night" });
    expect(scene.text).toContain("channel: tide, series: 010-shore, episode: _");
    const shot = await run("pva_create_shot", { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated", size: "wide", durationSeconds: 1 });
    expect(shot.text).toContain("channel: tide, series: 010-shore, episode: 010-sky");
    await run("pva_create_shot", { film: "tide", scene: "010-shore", slug: "020-sea", title: "The sea", source: "stock", durationSeconds: 0.5 });
    expect((await run("pva_film", {})).text).toBe("Films: tide");
    expect((await run("pva_create_film", { slug: "tide", title: "Again" })).text).toMatch(/already there/);
    expect((await run("pva_create_shot", { film: "tide", scene: "nowhere", slug: "a", title: "A", source: "stock" })).isError).toBe(true);
  });

  it("wait for another writer of the cut without holding their process: an edit, and a step back", async () => {
    await run("pva_create_film", { slug: "ebb", title: "Ebb" });
    const lock = join(root, "ebb/artifacts/cut.json.lock");
    const mark = { film: "ebb", latest: true, ops: [{ op: "set-marker", marker: { id: "m", at: 0 } }] };
    expect((await run("pva_edit_cut", mark)).isError).toBeUndefined();
    for (const params of [{ ...mark, ops: [{ op: "set-marker", marker: { id: "n", at: 1 } }] }, { film: "ebb", latest: true, step: "undo" }]) {
      const before = readCut(root, filmUnit("ebb")).cut!.revision;
      writeFileSync(lock, JSON.stringify({ token: "another's", pid: process.pid, expiresAt: Date.now() + 14_000 }));
      const edited = run("pva_edit_cut", params);
      // It asked, and waits; this goes on, and lets it through.
      let turns = 0;
      while (turns < 200) { await new Promise((done) => setImmediate(done)); turns += 1; }
      expect(readCut(root, filmUnit("ebb")).cut!.revision).toBe(before);
      rmSync(lock);
      const done = await edited;
      expect(done.isError, done.text).toBeUndefined();
      expect(readCut(root, filmUnit("ebb")).cut!.revision).toBe(before + 1);
    }
  });

  it("lets the studio's other tools name a film's units", () => {
    expect(workspaceOf(root, { channel: "tide", series: "010-shore", episode: "010-sky" })).toMatchObject({ kind: "episode", dir: join(root, "tide/scenes/010-shore/shots/010-sky") });
    expect(workspaceOf(root, { channel: "tide", series: "010-shore", episode: "_" })).toMatchObject({ dir: join(root, "tide/scenes/010-shore") });
    expect(workspaceOf(root, { channel: "tide", series: "_", episode: "_" })).toMatchObject({ dir: join(root, "tide") });
    expect(() => workspaceOf(root, { channel: "_", series: "_", episode: "_" })).toThrow(/not a slug/);
    expect(sanitizeSlug("tide/010-shore/_").allowed).toBe(true);
    expect(sanitizeSlug("tide/_/_").allowed).toBe(true);
    expect(sanitizeSlug("_/a/b").allowed).toBe(false);
    expect(sanitizeSlug("tide/../x").allowed).toBe(false);
  });

  it("changes a manifest and an order, refusing what does not hold", async () => {
    const set = await run("pva_update_unit", { film: "tide", scene: "010-shore", set: { timeOfDay: "dusk", heading: null }, order: ["020-sea", "010-sky"] });
    expect(set.text).toBe("✅ tide/010-shore: set timeOfDay, heading; order: 020-sea → 010-sky");
    const yaml = readFileSync(join(root, "tide/scenes/010-shore/scene.yaml"), "utf-8");
    expect(yaml).toContain("timeOfDay: dusk");
    expect(yaml).not.toContain("heading");
    expect((await run("pva_update_unit", { film: "tide", set: { slug: "other" } })).text).toMatch(/is what the unit is/);
    expect((await run("pva_update_unit", { film: "tide", scene: "010-shore", shot: "010-sky", set: { size: "enormous" } })).isError).toBe(true);
    await run("pva_update_unit", { film: "tide", scene: "010-shore", order: ["010-sky", "020-sea"] });
  });

  it("writes the fields and the order in one write: an order refused leaves the fields as they were", async () => {
    const file = join(root, "tide/scenes/010-shore/scene.yaml");
    const before = readFileSync(file, "utf-8");
    const refused = await run("pva_update_unit", { film: "tide", scene: "010-shore", set: { timeOfDay: "night" }, order: ["010-sky", "010-sky"] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/twice/);
    expect(readFileSync(file, "utf-8")).toBe(before);
  });

  it("lists the effects a cut can use", async () => {
    const all = await run("pva_cut_effects", {});
    expect(all.text).toMatch(/^Picture · Light\n {2}exposure — Brighter or darker, in stops\. stops -3…3 EV \(default 0\)/);
    expect(all.text).toContain("Sound · Dynamics");
    expect((await run("pva_cut_effects", { domain: "audio" })).text).not.toContain("Picture");
  });

  it("says of what a render's loudness is: the file's, or the mix's where the cut has none to reach", () => {
    const render = (target: object | null) => ({
      unit: { channel: "tide" }, path: "tide/output/x.mp4", quality: "final", durationSeconds: 2, reused: false, warnings: [], cascaded: [],
      result: { size: 1024 * 1024, work: { pictureChunks: 1, pictureReused: 0 }, loudness: { target, after: { integrated: -18.04 } } },
    }) as never;
    expect(describeRender(render({ integrated: -18, truePeak: -1 }))[0]).toMatch(/ · -18\.0 LUFS$/);
    expect(describeRender(render(null))[0]).toMatch(/ · -18\.0 LUFS in the mix, before it is encoded \(this cut has no loudness to reach\)$/);
  });

  it("edits a cut by operations, as the agent: a person's lock holds", async () => {
    const unread = await run("pva_edit_cut", { film: "tide", scene: "010-shore", shot: "010-sky", ops: [{ op: "set-marker", marker: { id: "m", at: 0 } }] });
    expect(unread.isError).toBe(true);
    expect(unread.text).toMatch(/revision-required: pva_edit_cut needs the revision of the cut you read/);
    const edited = await run("pva_edit_cut", { film: "tide", scene: "010-shore", shot: "010-sky", expectedRevision: 0, ops: [
      { op: "add-clip", track: "v1", clip: { id: "sky", source: { color: "#203050" }, duration: 24, effects: [{ type: "vignette" }] } },
    ] });
    expect(edited.isError).toBeUndefined();
    expect(edited.text).toContain("00:00:00:00 +24f  sky ← #203050 [vignette]");
    await run("pva_edit_cut", { film: "tide", scene: "010-shore", shot: "020-sea", expectedRevision: 0, ops: [{ op: "add-clip", track: "v1", clip: { id: "sea", source: { color: "#104030" }, duration: 12 } }] });
    const bad = await run("pva_edit_cut", { film: "tide", scene: "010-shore", shot: "010-sky", expectedRevision: 1, ops: [{ op: "set-clip", clip: "sky", set: { effects: [{ type: "sparkle" }] } }, { op: "remove-clip", clip: "nobody" }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/operation 2 \(remove-clip\)/);
    expect((await run("pva_edit_cut", { film: "tide", scene: "010-shore", shot: "010-sky", expectedRevision: 1, ops: [{ op: "set-clip", clip: "sky", set: { locked: true } }] })).text).toMatch(/only a person locks/);
    expect((await run("pva_edit_cut", { film: "tide", scene: "010-shore", shot: "010-sky", expectedRevision: 7, ops: [{ op: "set-clip", clip: "sky", set: { opacity: 1 } }] })).text).toMatch(/revision-conflict/);
  });

  it.skipIf(!hasFfmpeg)("assembles, checks, renders the film through its levels, and renders only what changed", async () => {
    expect((await run("pva_assemble_cut", { film: "tide", scene: "010-shore", transition: { type: "dissolve", duration: 6 } })).text).toMatch(/cut revision 1, 1\.3s \(30 frames\)/);
    expect((await run("pva_assemble_cut", { film: "tide" })).text).toContain("010-shore: added, 30 frames (its cut)");
    // An assembly is a step of the cut, and a line of its unit's journal as the gateway writes one (ADR-0112).
    expect(parseJournal(readFileSync(join(root, "tide", "scenes", "010-shore", "journal", "events.jsonl"), "utf-8"), { type: "cut-changed" }).at(-1))
      .toMatchObject({ actor: "pi", data: { change: "assemble", revision: 1, previousRevision: 0, origin: "agent" } });
    const before = await run("pva_film", { film: "tide" });
    expect(before.text).toContain("⏸ tide — Tide");
    expect(before.text).toContain("▸ Night");
    expect(before.text).toContain("      ○ 010-sky — The sky · 1s · not-rendered: the cut is ready to render");
    expect(before.text).toContain("Next, in order:\n  tide/010-shore/010-sky — the cut is ready to render");
    const checked = await run("pva_check_cut", { film: "tide", scene: "010-shore" });
    expect(checked.isError).toBe(true);
    expect(checked.text).toContain("✗ unit-not-rendered");

    const updates: string[] = [];
    const registered = new Map<string, any>();
    registerFilmTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never);
    const rendered = await registered.get("pva_render_cut")!.execute("call", { film: "tide" }, undefined, (u: { content: { text: string }[] }) => updates.push(u.content[0]!.text));
    expect(rendered.isError).toBeUndefined();
    const text = rendered.content[0].text as string;
    expect(text.split("\n").map((line: string) => line.trim().split(" → ")[0])).toEqual([
      "✅ rendered tide/010-shore/010-sky", "✅ rendered tide/010-shore/020-sea", "✅ rendered tide/010-shore", "✅ rendered tide",
    ]);
    expect(updates.some((line) => line.startsWith("tide/010-shore/010-sky: picture"))).toBe(true);
    const path = rendered.details.render.path as string;
    expect(Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", join(root, path)]).toString().trim())).toBe(30);

    const after = await run("pva_film", { film: "tide" });
    expect(after.text).toContain("● tide — Tide · 1.3s · current");
    expect(after.text).toContain(`The film is rendered: ${path}`);

    expect((await run("pva_edit_cut", { film: "tide", scene: "010-shore", shot: "020-sea", latest: true, ops: [{ op: "set-clip", clip: "sea", set: { effects: [{ type: "monochrome" }] } }] })).isError).toBeUndefined();
    expect((await run("pva_film", { film: "tide", scene: "010-shore" })).text).toContain("↻ 020-sea");
    const again = await run("pva_render_cut", { film: "tide" });
    expect(again.text.split("\n").map((line: string) => line.trim().split(" → ")[0])).toEqual(["✅ rendered tide/010-shore/020-sea", "✅ rendered tide/010-shore", "✅ rendered tide"]);
    expect((await run("pva_render_cut", { film: "tide" })).text).toMatch(/^● kept tide →/);

    const part = await run("pva_render_cut", { film: "tide", quality: "preview", from: 0, to: 0.5 });
    expect(part.text).toContain("A part of the cut");
    const frame = await run("pva_cut_frame", { film: "tide", scene: "010-shore", seconds: 0.5, width: 320 });
    expect(frame.text).toMatch(/frame 12 \(00:00:00:12\) of tide\/010-shore → tide\/scenes\/010-shore\/artifacts\/frames\/frame-000012-r1\.jpg/);
    expect(existsSync(join(root, frame.details.path as string))).toBe(true);
  }, 240_000);

  it.skipIf(!hasFfmpeg)("brings footage in, finds it, and reads a file of a shot", async () => {
    const camera = mkdtempSync(join(tmpdir(), "film-tools-camera-"));
    try {
      execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(camera, "B002.mp4")]);
      const brought = await run("pva_ingest_footage", { film: "tide", files: [join(camera, "B002.mp4")], tags: ["sea"], scene: "010-shore" });
      expect(brought.text).toMatch(/^✅ b002-[a-f0-9]{8} — 320×180 at 24 fps, 2s, silent\n {3}project: footage\/media\/b002-[a-f0-9]{8}\.mp4\n {3}sheet: tide\/footage\/sheets\//);
      expect((await run("pva_ingest_footage", { film: "tide", files: [join(camera, "B002.mp4")] })).text).toMatch(/^● b002-/);
      const id = brought.details.clips[0].id as string;
      expect((await run("pva_footage", { film: "tide", annotate: { id, notes: "the good one" } })).text).toBe(`✅ ${id}: notes updated`);
      // What the ingest found is not said of a clip: refused, and the log as it was.
      const other = await run("pva_footage", { film: "tide", annotate: { id, notes: "x", path: "footage/other.mp4" } });
      expect([other.isError, other.text]).toEqual([true, expect.stringContaining("path is not said of a clip")]);
      expect((await run("pva_footage", { film: "tide", query: "good sea" })).text).toContain(`${id} — video, 2s, camera, for 010-shore [sea] — the good one`);
      expect((await run("pva_footage", { film: "tide", query: "nothing-like-it" })).text).toBe("No footage matches.");
      const cut = await run("pva_assemble_cut", { film: "tide", scene: "010-shore", shot: "020-sea", media: `project:footage/media/${id}.mp4`, in: 0.5, seconds: 1, replace: true });
      expect(cut.text).toContain(`cut from the film's footage/media/${id}.mp4: 1.00 s from 0.5 s`);
      const seen = await run("pva_inspect_media", { film: "tide", scene: "010-shore", shot: "020-sea", path: `project:footage/media/${id}.mp4`, segments: true });
      expect(seen.text).toMatch(/video, 320×180 at 24 fps, 2\.00 s, h264, no sound\nsheet: tide\/scenes\/010-shore\/shots\/020-sea\/artifacts\/inspect\//);
    } finally {
      rmSync(camera, { recursive: true, force: true });
    }
  }, 120_000);

  it("takes back the last write of a cut and does it again, as new revisions, and is refused a person's step", async () => {
    const library = root;
    {
      const at = { film: "undo", scene: "010-shore" };
      await run("pva_create_film", { slug: "undo", title: "Undo", format: "hd-24" });
      await run("pva_create_scene", { film: "undo", slug: "010-shore", title: "The shore" });
      const clip = (id: string) => ({ op: "add-clip", track: "v1", clip: { id, source: { color: "#203050" }, duration: 24 } });
      await run("pva_edit_cut", { ...at, expectedRevision: 0, ops: [clip("a")] });
      await run("pva_edit_cut", { ...at, expectedRevision: 1, ops: [clip("b")] });
      const ref = sceneUnit("undo", "010-shore");
      const ids = () => readCut(library, ref).cut!.tracks.flatMap((track) => track.clips.map((c) => c.id));

      expect((await run("pva_edit_cut", { ...at, expectedRevision: 2 })).text).toMatch(/bad-input: pva_edit_cut takes ops, the operations of an edit, or step/);
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 2, step: "undo", ops: [clip("c")] })).text).toMatch(/one of the two/);
      expect((await run("pva_edit_cut", { ...at, step: "undo" })).text).toMatch(/revision-required/);
      const back = await run("pva_edit_cut", { ...at, expectedRevision: 2, step: "undo" });
      expect(back.text).toMatch(/took back the write that made revision 2, your own \(1 clip\(s\) added\)/);
      expect(back.text).toMatch(/cut revision 3/);
      expect(ids()).toEqual(["a"]);
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 3, step: "undo" })).text).toMatch(/nothing-to-undo/);
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 2, step: "redo" })).text).toMatch(/revision-conflict/);
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 3, step: "redo" })).text).toMatch(/did again the write that made revision 2/);
      expect(ids()).toEqual(["a", "b"]);
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 4, step: "redo" })).text).toMatch(/nothing-to-redo/);

      // Each step is a line of the unit's journal, as the gateway writes a person's: one history of the cut (ADR-0112).
      const lines = () => parseJournal(readFileSync(join(library, "undo", "scenes", "010-shore", "journal", "events.jsonl"), "utf-8"), { type: "cut-changed" });
      expect(lines().map((line) => [line.data.change, line.data.revision, line.data.previousRevision, line.data.origin, line.actor, line.data.step ?? null])).toEqual([
        ["edit", 1, 0, "agent", "pi", null],
        ["edit", 2, 1, "agent", "pi", null],
        ["undo", 3, 2, "agent", "pi", { revision: 2, by: "agent" }],
        ["redo", 4, 3, "agent", "pi", { revision: 2, by: "agent" }],
      ]);
      // A step refused writes none; a write of another kind takes the cut on by one.
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 4, step: "redo" })).text).toMatch(/nothing-to-redo/);
      await run("pva_edit_cut", { ...at, expectedRevision: 4, ops: [{ op: "set-marker", marker: { id: "m", at: 0 } }] });
      expect(lines()).toHaveLength(5);

      // A person's step, a lock here, is not the agent's to take back.
      editCut(library, ref, [{ op: "set-clip", clip: "a", set: { locked: true } }], { editor: "person" });
      const refused = await run("pva_edit_cut", { ...at, expectedRevision: 6, step: "undo" });
      expect(refused.text).toMatch(/operator: the step that made revision 6 of the cut of undo\/010-shore is a person's: the agent takes back only its own/);
      expect(readCut(library, ref).cut).toMatchObject({ revision: 6 });
      expect(lines()).toHaveLength(5);

      // The assembly it asks for is its own.
      await run("pva_create_shot", { film: "undo", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
      expect((await run("pva_assemble_cut", at)).text).toMatch(/cut revision 7/);
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 7, step: "undo" })).text).toMatch(/took back the write that made revision 7, your own/);

      // One of its own that a person takes back is the person's to do again.
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 8, step: "redo" })).text).toMatch(/did again/);
      undoCut(library, ref, { by: "person" });
      expect((await run("pva_edit_cut", { ...at, expectedRevision: 10, step: "redo" })).text).toMatch(/operator: .*was taken back by a person: it is a person's to do again/);

      // A step that cannot be kept is said with the edit, which stands.
      const kept = join(library, "undo", "scenes", "010-shore", ".cut", "history");
      rmSync(kept, { recursive: true });
      writeFileSync(kept, "");
      const unkept = await run("pva_edit_cut", { ...at, expectedRevision: 10, ops: [{ op: "set-marker", marker: { id: "n", at: 1 } }] });
      expect(unkept.text).toMatch(/cut revision 11/);
      expect(unkept.text).toMatch(/⚠️ the cut stands as it was written, but its history could not be: this step cannot be taken back by itself/);
    }
  });
});

describe("how a film is meant to be made, through the agent's tools (#300)", () => {
  const run = tools();
  const approach = {
    picture: { sources: ["footage", "graphics"], mostly: "footage" },
    sound: { voice: "recorded", music: "code" },
    direction: "The camera waits.",
  };

  it("takes an approach on a film's and a scene's creation, in the contracts' words", () => {
    const registered = new Map<string, any>();
    registerFilmTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never);
    for (const name of ["pva_create_film", "pva_create_scene"]) {
      const shape = registered.get(name).parameters.properties.approach;
      expect(shape, name).toBeDefined();
      expect(shape.properties.picture.properties.mostly.enum).toEqual([...PICTURE_SOURCES]);
      expect(shape.properties.sound.properties.voice.enum).toEqual([...VOICE_SOURCES]);
      expect(shape.properties.sound.properties.music.enum).toEqual([...MUSIC_SOURCES]);
      expect(shape.properties.sound.properties.effects.enum).toEqual([...EFFECTS_SOURCES]);
      expect(shape.properties.sound.properties.ambience.enum).toEqual([...AMBIENCE_SOURCES]);
      expect(registered.get(name).parameters.required ?? []).not.toContain("approach");
    }
  });

  it("keeps it, says it in the film's status, and a scene's own part beside the film's", async () => {
    expect((await run("pva_create_film", { slug: "dune", title: "Dune", approach })).isError).toBeUndefined();
    expect((await run("pva_create_scene", { film: "dune", slug: "010-sand", title: "Sand", approach: { sound: { voice: "synthetic", ambience: "stock" } } })).isError).toBeUndefined();
    await run("pva_create_scene", { film: "dune", slug: "020-wind", title: "Wind" });
    expect(readFileSync(join(root, "dune/film.yaml"), "utf-8")).toContain("mostly: footage");
    const status = (await run("pva_film", { film: "dune" })).text;
    expect(status).toContain("Approach: pictures mostly footage (footage, graphics) · voice recorded, music code · direction: The camera waits.");
    // The scene says its voice and its ambience: only those are its own; the film's music stays in force beside them.
    expect(status).toContain("its own approach: voice synthetic, ambience stock");
    expect(status.match(/its own approach/g)).toHaveLength(1);
  });

  it("says in pva_update_unit's description that the approach is merged while every other key is replaced whole", () => {
    const registered = new Map<string, any>();
    registerFilmTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never);
    const update = registered.get("pva_update_unit");
    const said = `${update.description} ${update.parameters.properties.set.description}`;
    expect(said).toMatch(/every other key is replaced whole/);
    expect(said).toMatch(/`approach` is merged part by part/);
    expect(said).toMatch(/sound field by field/);
    expect(said).toMatch(/null removes/);
  });

  it("changes the film's sound field by field through pva_update_unit, a field null removing it", async () => {
    expect((await run("pva_update_unit", { film: "dune", set: { approach: { sound: { effects: "code" } } } })).isError).toBeUndefined();
    expect((await run("pva_update_unit", { film: "dune", set: { approach: { sound: { music: null }, picture: { mostly: null } } } })).isError).toBeUndefined();
    const film = readFileSync(join(root, "dune/film.yaml"), "utf-8");
    expect(film).toContain("voice: recorded");
    expect(film).toContain("effects: code");
    expect(film).not.toContain("music:");
    expect(film).not.toContain("mostly:");
  });

  it("refuses a bad approach, saying where", async () => {
    const refused = await run("pva_create_scene", { film: "dune", slug: "030-storm", title: "Storm", approach: { picture: { sources: ["stock"], mostly: "screen" } } });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("mostly-not-a-source at $.approach.picture.mostly");
    expect(existsSync(join(root, "dune/scenes/030-storm"))).toBe(false);
  });
});

describe("the cut of a series' episode, by the same tools (ADR-0116)", () => {
  const run = tools();
  const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
  const dir = () => join(root, "lessons/series/physics/episodes/tides");
  const add = (id: string, more: object = {}) => ({ op: "add-clip", track: "v1", clip: { id, source: { color: "#101820" }, duration: 12, ...more } });

  it.skipIf(!hasFfmpeg)("is laid from its section and its take, and says in words what is not as in the pipeline's render", async () => {
    const REFERENCE = { channel: "lessons", series: "physics", episode: "narrated" };
    const place = join(root, "lessons/series/physics/episodes/narrated");
    await narratedEpisode(place, REFERENCE);
    const laid = await run("pva_assemble_cut", { ...REFERENCE, expectedRevision: 0 });
    expect(laid.isError, laid.text).toBeFalsy();
    expect(laid.text).toMatch(/^✅ lessons\/physics\/narrated: cut revision 1, .* \(30 frames\)\n  picture: 1 section, 1\.00 s, on v1\n  sound: voice, 1 clip\n  not as in the pipeline's render \(loudness-range\): /);
    expect(laid.details.notLaid).toMatchObject([{ code: "loudness-range" }]);
    expect((await run("pva_assemble_cut", REFERENCE)).details.code).toBe("cut-exists");
    expect((await run("pva_assemble_cut", { ...REFERENCE, replace: true, expectedRevision: 0 })).details.code).toBe("revision-conflict");
    const line = readFileSync(join(place, "journal/events.jsonl"), "utf-8").trim().split("\n").map((one) => JSON.parse(one)).filter(({ type }) => type === "cut-changed");
    expect(line).toMatchObject([{ actor: "pi", data: { change: "assemble", revision: 1, origin: "agent" } }]);
    // Each refusal by its own word, and with what it names.
    const { cut } = readCut(root, REFERENCE);
    const many = Array.from({ length: 4001 }, (_, i) => `assets/fx/${i}.wav`);
    const files = Object.fromEntries(many.map((name) => [name, { hash: `sha256:${"0".repeat(64)}`, bytes: 1 }]));
    writeCut(root, REFERENCE, { ...cut!, tracks: [...cut!.tracks, { id: "mine", kind: "audio", clips: many.map((path, i) => ({ id: `m${i}`, source: { path }, at: i, duration: 1 })) }], metadata: { assembled: { sources: { path: files, project: {} } } } });
    expect((await run("pva_assemble_cut", { ...REFERENCE, replace: true })).details.code).toBe("too-many-sources");
    writeCut(root, REFERENCE, { ...cut!, format: { ...cut!.format, fps: 24 } });
    expect((await run("pva_assemble_cut", { ...REFERENCE, replace: true })).details.code).toBe("format-differs");
    writeCut(root, REFERENCE, cut!);
    const file = join(place, "artifacts/edit-timeline.json");
    const stored = readFileSync(file, "utf-8");
    const doc = JSON.parse(stored);
    doc.assets["sound-gone"] = { path: "assets/fx/gone.wav", hash: `sha256:${"0".repeat(64)}`, kind: "audio" };
    doc.tracks.push({ id: "fx", type: "audio", items: [{ id: "gone", from: 0, duration: 5, asset: "sound-gone" }] });
    writeFileSync(file, JSON.stringify(doc));
    const gone = await run("pva_assemble_cut", { ...REFERENCE, replace: true });
    expect([gone.details.code, gone.text]).toEqual(["sounds-not-current", expect.stringContaining("missing at assets/fx/gone.wav")]);
    writeFileSync(file, stored);
    rmSync(join(place, "output/sections/whole.mp4"));
    const refused = await run("pva_assemble_cut", { ...REFERENCE, replace: true });
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/sections-not-current: .*whole: missing.*pva_render_sections[\s\S]*missing at output\/sections\/whole\.mp4/)]);
    expect(existsSync(join(place, "output/sections/whole.mp4"))).toBe(false);
  });

  it("is edited, read, taken back and journaled as the agent's; and not laid where nothing can be", async () => {
    mkdirSync(join(dir(), "artifacts"), { recursive: true });
    writeFileSync(join(dir(), "artifacts/edit-timeline.json"), JSON.stringify({ fps: 24, resolution: { width: 160, height: 90 } }));
    expect((await run("pva_check_cut", EPISODE)).text).toContain("lessons/physics/tides has no cut yet");
    const refused = await run("pva_assemble_cut", EPISODE);
    expect([refused.isError, refused.details.code]).toEqual([true, "no-sections"]);
    expect(existsSync(join(dir(), "artifacts/cut.json"))).toBe(false);
    expect((await run("pva_edit_cut", { ...EPISODE, ops: [add("a")] })).text).toMatch(/revision-required/);
    const edited = await run("pva_edit_cut", { ...EPISODE, expectedRevision: 0, ops: [add("a"), add("b", { source: { project: "brand/logo.png" } })] });
    expect(edited.text).toMatch(/^✅ lessons\/physics\/tides: 2 operation\(s\) applied\ncut revision 1 · 160×90 at 24 fps/);
    expect(edited.text).toContain("b ← channel:brand/logo.png");
    const check = await run("pva_check_cut", EPISODE);
    expect(check.text).toContain("the channel's brand/logo.png is not there");
    await run("pva_edit_cut", { ...EPISODE, expectedRevision: 1, ops: [{ op: "remove-clip", clip: "b" }] });
    expect((await run("pva_edit_cut", { ...EPISODE, expectedRevision: 2, step: "undo" })).text).toContain("took back the write that made revision 2, your own");
    // A person's step, and what a person locked, are not its own.
    editCut(root, EPISODE, [{ op: "set-clip", clip: "a", set: { locked: true } }]);
    expect((await run("pva_edit_cut", { ...EPISODE, expectedRevision: 4, step: "undo" })).details.code).toBe("operator");
    expect((await run("pva_edit_cut", { ...EPISODE, expectedRevision: 4, ops: [{ op: "set-clip", clip: "a", set: { duration: 6 } }] })).details.code).toBe("bad-edit");
    const lines = parseJournal(readFileSync(join(dir(), "journal/events.jsonl"), "utf-8")) as { type: string; data: Record<string, unknown> }[];
    expect(lines.map(({ type, data }) => [type, data.change, data.origin])).toEqual([["cut-changed", "edit", "agent"], ["cut-changed", "edit", "agent"], ["cut-changed", "undo", "agent"]]);
  });

  it("is named one way: a film's by film, an episode by all three", async () => {
    for (const [params, code] of [
      [{ film: "tide", ...EPISODE }, "bad-unit"], [{}, "bad-unit"], [{ channel: "lessons", series: "physics" }, "bad-unit"], [{ scene: "010-shore" }, "bad-unit"],
      [{ channel: "tide", series: "010-shore", episode: "010-sky" }, "not-an-episode"], [{ film: "lessons", scene: "physics", shot: "tides" }, "not-a-film"],
    ] as const) {
      for (const [tool, more] of [["pva_check_cut", {}], ["pva_edit_cut", { latest: true, ops: [add("z")] }], ["pva_assemble_cut", {}], ["pva_render_cut", {}], ["pva_cut_frame", {}]] as const) {
        const refused = await run(tool, { ...params, ...more });
        expect([refused.isError, refused.details.code], `${tool} ${JSON.stringify(params)}`).toEqual([true, code]);
      }
    }
  });

  it.skipIf(!hasFfmpeg)("is rendered to output/cut/ and shown at a frame, and its deliverable stays", async () => {
    editCut(root, EPISODE, [{ op: "remove-clip", clip: "b" }]);
    const rendered = await run("pva_render_cut", { ...EPISODE, quality: "preview" });
    expect(rendered.text).toMatch(/✅ rendered lessons\/physics\/tides → lessons\/series\/physics\/episodes\/tides\/output\/cut\/preview-/);
    expect(existsSync(join(dir(), "output/current.json"))).toBe(false);
    expect((await run("pva_cut_frame", { ...EPISODE, frame: 1, width: 160 })).text).toContain("episodes/tides/artifacts/frames/frame-000001-");
  }, 60_000);
});
