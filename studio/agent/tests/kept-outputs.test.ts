/**
 * What a tool makes is in the history like a hand's edit (ADR-0088): every
 * making tool a person may run is run here, on a series' episode and on a
 * film's unit, against fakes, and the unit's folder is compared before and
 * after. A file that changed has its line in the unit's journal, all of one
 * run under its id; what it replaced is kept; and the lines undone, newest
 * first, leave the unit as it was.
 *
 * This is the inventory: a tool added to the list with no case here, or one
 * that writes otherwise, fails, unless WRITES_UNJOURNALED says why.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, sep } from "node:path";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { FAKE_API_ROOT } from "@av/worldlabs-atlas";
import { editSpec, specEpisode } from "@studio/episode/testing";
import { createFilm, createScene, createShot, editCut, unitOf } from "@studio/film";
import { createCharacter, readCharacter } from "@studio/cast";
import { undoStep } from "@studio/contracts/src/generation-results.mjs";
import { deleteFile, restoreFile } from "@studio/contracts/src/file-history.mjs";
import { UNIT_SPACE_TOOLS, validateUnitSpace } from "@studio/contracts/src/unit-space-answers.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import { engineRecordAt } from "@studio/contracts/src/engine-records.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { reconcileTurn, takeBaseline } from "@studio/contracts/src/turn-files.mjs";
import { promptPathOf } from "@studio/contracts/src/generation-assets.mjs";
import { assetsAsked } from "../mcp/made-assets.mjs";
import { filesOfTexts } from "../mcp/run-texts.mjs";
import { OPERATOR_TOOLS, WRITES_AROUND, WRITES_UNJOURNALED, openOperatorTools, type OperatorTools } from "../mcp/operator-tools.js";
import { COMFY, VOICES, fakeNetwork, motion, writePrograms, type FakeNetwork } from "./fixtures/fake-studio.js";
import { writeFace, writeTake } from "./fixtures/face-episode.js";
import { walkerGlb } from "./fixtures/walker.js";

// The two renderers that draw in a browser: their own tests render for real.
vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/remotion-composer")>();
  const hash = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
  return {
    ...actual,
    auditRender: async () => ({ passed: true, checks: ["decode"], findings: [] }),
    renderTimeline: async ({ outputPath, timeline, onProgress }: { outputPath: string; timeline: any; onProgress?: (p: number) => void }) => {
      writeFileSync(outputPath, `a render, take ${process.env.FAKE_TAKE}`);
      onProgress?.(0.5);
      return { path: outputPath, durationSeconds: timeline.durationInFrames / timeline.fps, sizeBytes: 8, hash: hash("a render"), kits: [], profile: timeline.profile.id, loudness: null };
    },
    // The segments of a section, drawn by FFmpeg: they are joined and counted as real ones are.
    openSegmentDrawer: async ({ timeline, segmentFrames, dir }: { timeline: any; segmentFrames: number; dir: string }) => ({
      cached: async () => [], close: async () => undefined,
      draw: async ({ segments }: { segments: number[] }) => {
        mkdirSync(dir, { recursive: true });
        return { segments: segments.map((index) => {
          const file = join(dir, `segment-${index}.mp4`);
          const frames = Math.min(segmentFrames, timeline.durationInFrames - index * segmentFrames);
          make("-f", "lavfi", "-i", `color=c=0x${String(20 + Number(process.env.FAKE_TAKE)).padStart(2, "0")}4060:s=64x36:r=${timeline.fps}`, "-frames:v", String(frames), "-pix_fmt", "yuv420p", file);
          return { index, file, hash: "", bytes: 0 };
        }), totalSegments: 0, cache: {} };
      },
    }),
    renderLayoutSheet: async ({ outDir, picks, timeline }: { outDir: string; picks: { frame: number; label: string }[]; timeline: any }) => {
      mkdirSync(join(outDir, "frames"), { recursive: true });
      const still = `still, take ${process.env.FAKE_TAKE}`;
      const frames = picks.map(({ frame, label }, index) => {
        const path = join(outDir, "frames", `${String(index).padStart(3, "0")}.jpg`);
        writeFileSync(path, still);
        return { index, frame, seconds: frame / timeline.fps, label, path, hash: hash(still) };
      });
      const path = join(outDir, "sheet.jpg");
      writeFileSync(path, still);
      return { frames, sheet: { path, hash: hash(still), columns: 8, rows: 3, width: 10, height: 10 }, kits: [] };
    },
  };
});
vi.mock("@av/strudel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/strudel")>();
  const renderer = {
    render: async (_code: string, options: { only?: string[] }) => {
      const sampleRate = 48_000;
      const wave = () => Float32Array.from({ length: sampleRate }, (_, i) => 0.3 * Math.sin((i / sampleRate) * 2 * Math.PI * (200 + 10 * Number(process.env.FAKE_TAKE))));
      return {
        channels: [wave(), wave()], sampleRate, seconds: 1, cps: 0.5, from: 0, to: 1, bodySeconds: 1, loop: false, events: 4,
        parts: ["drums", "bass"].map((name) => ({ name, muted: false, selected: !options.only || options.only.includes(name), solo: false })), problems: [], requests: [],
      };
    },
    close: async () => undefined,
  };
  return { ...actual, StrudelRenderer: { launch: async () => renderer } };
});

type On = "episode" | "shot" | "film";
interface Case {
  /** Where it works. A film's level itself is `film`. */
  on: On[];
  /** What must be in the unit before. */
  seed?(dir: string, root: string, ref: Ref): void;
  params: Record<string, unknown>;
  /** Run again, over what it made: its parameters when they differ, or null for a tool that never replaces a file it made. */
  again?: { params?: Record<string, unknown>; seed?(dir: string, ref: Ref): void } | null;
  /** It holds more than the unit's own lines: the units a render went through. */
  names?(ref: Ref): Record<string, unknown>;
}
interface Ref { channel: string; series: string; episode: string }

const ffmpeg = (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, "ffmpeg")).find((file) => existsSync(file)) ?? null;
const make = (...args: string[]) => execFileSync(ffmpeg!, ["-loglevel", "error", "-y", ...args]);

const put = (dir: string, name: string, body: string | Uint8Array) => {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), body);
};
let media: string;
const bring = (name: string, as: string) => (dir: string) => { mkdirSync(dirname(join(dir, as)), { recursive: true }); cpSync(join(media, name), join(dir, as)); };
const all = (...seeds: NonNullable<Case["seed"]>[]): NonNullable<Case["seed"]> => (dir, root, ref) => { for (const seed of seeds) seed(dir, root, ref); };
const rig = (dir: string) => put(dir, "assets/models/guide.glb", walkerGlb());

const VECTOR = { version: 1, name: "worm", width: 320, height: 320, fps: 24, durationInFrames: 3, background: "#000000", nodes: [{ id: "a", x: 1, y: 1, shape: { type: "ellipse", cx: 0, cy: 0, rx: 2, ry: 2, fill: "#ffffff" } }], tracks: [] };
const SET = { location: "yard", set: "a" };
const posed: NonNullable<Case["seed"]> = (dir) => {
  for (const name of ["gate", "wall", "lamp"]) cpSync(join(media, "picture.png"), join(mkdirAt(dir, "locations/yard/photos"), `${name}.png`));
  for (const [i, name] of ["gate", "wall", "lamp"].entries()) writeFileSync(join(dir, "locations/yard/photos", `${name}.png`), Buffer.concat([readFileSync(join(media, "picture.png")), Buffer.from(String(i))]));
};
const mkdirAt = (dir: string, name: string) => { mkdirSync(join(dir, name), { recursive: true }); return join(dir, name); };
const PICTURES = ["gate", "wall", "lamp"].map((name) => `locations/yard/photos/${name}.png`);
/** A step of a set that follows others: they are run first, as runs of their own. */
const before: Record<string, [string, Record<string, unknown>][]> = {
  pva_location_views: [["pva_location_set", { ...SET, pictures: PICTURES }]],
  pva_location_splat: [["pva_location_set", { ...SET, pictures: PICTURES }]],
  pva_location_mesh: [["pva_location_set", { ...SET, pictures: PICTURES }], ["pva_location_splat", SET]],
};
/** The unit's cut: one clip of the film's footage. */
const cut: NonNullable<Case["seed"]> = (_dir, root, ref) => {
  bring("clip.mp4", "footage/media/clip.mp4")(join(root, ref.channel));
  editCut(root, unitOf(ref.channel, ref.series, ref.episode), [{ op: "add-clip", track: "v1", clip: { id: "a", source: { project: "footage/media/clip.mp4" }, duration: 12 } }]);
};
const recut = (_dir: string, ref: Ref) => { editCut(library, unitOf(ref.channel, ref.series, ref.episode), [{ op: "set-clip", clip: "a", set: { opacity: 0.5 } }]); };
const EVERY: On[] = ["episode", "shot"];

const CASES: Record<string, Case> = {
  pva_generate_image: { on: EVERY, params: { sceneId: "s1", prompt: "a lighthouse" }, again: { params: { sceneId: "s1", prompt: "a lighthouse at dusk" } } },
  pva_generate_images: { on: EVERY, params: { images: [{ sceneId: "s1", prompt: "one" }, { sceneId: "s2", prompt: "two" }] }, again: {} },
  pva_cut_frame: { on: ["shot"], seed: cut, params: { frame: 2 }, again: { seed: recut } },
  pva_layout_sheet: {
    on: ["episode"], seed: (dir, _root, ref) => specEpisode(dir, ref), params: {},
    again: { seed: (dir) => editSpec(dir, (spec) => { spec.data.title = `${spec.data.title} (revised)`; spec.revision += 1; }) },
  },
  pva_render_graphics: { on: EVERY, params: { contentKind: "title-card", text: "Low tide", width: 320, height: 180 }, again: { params: { contentKind: "title-card", text: "High tide", width: 320, height: 180 } } },
  pva_location_set: { on: ["film"], seed: posed, params: { ...SET, pictures: PICTURES }, again: null },
  pva_location_views: { on: ["film"], seed: posed, params: { ...SET, viewsId: "around", path: "orbit", count: 3, plate: true }, again: { params: { ...SET, viewsId: "closer", path: "orbit", count: 2 } } },
  pva_location_splat: { on: ["film"], seed: posed, params: SET, again: null },
  pva_location_mesh: { on: ["film"], seed: posed, params: SET, again: null },

  pva_generate_minimax_h3_video: { on: EVERY, seed: bring("picture.png", "assets/images/s1.png"), params: { shotId: "c1", prompt: "it moves", firstFramePath: "assets/images/s1.png", durationSeconds: 5 }, again: {} },
  pva_generate_flux3_max_video: { on: EVERY, params: { name: "c1", prompt: "a storm", durationSeconds: 5 }, again: null },
  pva_generate_wan_video: { on: EVERY, seed: bring("picture.png", "assets/images/s1.png"), params: { name: "c1", prompt: "it moves", imagePath: "assets/images/s1.png" }, again: { params: { name: "c1", prompt: "it moves", imagePath: "assets/images/s1.png", overwrite: true } } },
  pva_generate_avatar_speech: {
    on: EVERY, seed: (dir) => {
      bring("picture.png", "assets/images/look.png")(dir);
      bring("line.wav", "assets/line.wav")(dir);
      put(dir, "assets/consent.json", JSON.stringify({ confirmed: true, source: "licensed", statement: "The presenter agreed to be shown speaking.", license_or_terms: "Written release", recorded_at: "2026-11-01T10:00:00Z", image_sha256: createHash("sha256").update(readFileSync(join(dir, "assets/images/look.png"))).digest("hex") }));
    },
    params: { shotId: "talk", imagePath: "assets/images/look.png", audioPath: "assets/line.wav", likenessConsentPath: "assets/consent.json", overwrite: true }, again: {},
  },
  pva_render_vector_animation: {
    on: EVERY, seed: (dir) => put(dir, "artifacts/vector-animation.json", JSON.stringify(VECTOR)), params: { keepFrames: true },
    again: { seed: (dir) => put(dir, "artifacts/vector-animation.json", JSON.stringify({ ...VECTOR, durationInFrames: 2 })) },
  },
  pva_compose_video: {
    on: ["episode"], seed: (dir) => { put(dir, "assets/images/s1.png", "red"); put(dir, "artifacts/timing.json", JSON.stringify({ scenes: [{ sceneId: "s1", durationSeconds: 2 }] })); }, params: {},
    again: { seed: (dir) => put(dir, "assets/images/s1.png", "blue") },
  },
  pva_render_sections: {
    on: ["episode"], seed: (dir) => { put(dir, "assets/images/s1.png", "red"); put(dir, "artifacts/timing.json", JSON.stringify({ scenes: [{ sceneId: "s1", durationSeconds: 2 }] })); }, params: {},
    again: { seed: (dir) => put(dir, "assets/images/s1.png", "blue") },
  },
  pva_compose_multitrack_video: {
    on: ["episode"], seed: all(bring("clip.mp4", "assets/animation/visuals.mp4"), bring("line.wav", "assets/audio/idea.wav"), (dir) => put(dir, "artifacts/sound-cues.json", JSON.stringify({
      version: 1, episode: "test", fps: 24, cues: [{ id: "idea", kind: "buzz", startFrame: 1, durationFrames: 8, gain: 0.7, purpose: "a cue", assetPath: "assets/audio/idea.wav" }],
    }))), params: {}, again: {},
  },
  pva_extend_episode: { on: ["episode"], seed: all(bring("clip.mp4", "master.mp4"), bring("music.wav", "assets/music/a.wav"), bring("music.wav", "assets/music/b.wav")), params: { master: "master.mp4", durationSeconds: 60, music: ["assets/music/a.wav", "assets/music/b.wav"] }, again: {} },
  pva_render_cut: { on: ["shot"], seed: cut, params: {}, again: { seed: recut } },
  pva_stitch_video_clips: { on: EVERY, seed: bring("clip.mp4", "assets/animation/c1.mp4"), params: { clipPaths: ["assets/animation/c1.mp4"] }, again: { params: { clipPaths: ["assets/animation/c1.mp4", "assets/animation/c1.mp4"] } } },
  pva_rig_shot: {
    on: EVERY, seed: (dir) => { rig(dir); writeTake(dir); writeFace(dir, "guide", readFileSync(join(dir, "assets/models/guide.glb"))); },
    params: { shotId: "walk", rigPath: "assets/models/guide.glb", face: "artifacts/face/guide", says: "line", overwrite: true }, again: { params: { shotId: "walk", rigPath: "assets/models/guide.glb", face: "artifacts/face/guide", says: "line", feels: "happy@0", overwrite: true } },
  },
  pva_stage_shot: {
    on: EVERY, seed: (dir) => { rig(dir); writeTake(dir); writeFace(dir, "guide", readFileSync(join(dir, "assets/models/guide.glb"))); },
    params: { shotId: "meet", players: [{ rigPath: "assets/models/guide.glb", face: "artifacts/face/guide", does: [{ says: "line" }, { says: "line" }] }], overwrite: true }, again: {},
  },
  pva_comfyui_run: { on: EVERY, params: { workflow: "z-image-turbo", name: "s1", inputs: { prompt: "a lighthouse" } }, again: null },

  pva_synthesize_speech: { on: EVERY, params: { sceneId: "s1", text: "Il lampo.", voice: "ryan" }, again: {} },
  pva_register_take: {
    on: EVERY, seed: bring("line.wav", "artifacts/narration/n1.wav"), params: { take: "title", audio: "artifacts/narration/n1.wav", text: "A line.", provider: "a-voice", unit: "recital" },
    again: { seed: bring("music.wav", "artifacts/narration/n1.wav") },
  },
  pva_clean_voice: { on: EVERY, seed: bring("line.wav", "assets/raw.wav"), params: { inputPath: "assets/raw.wav", outputPath: "assets/sounds/clean.wav" }, again: null },
  pva_synthesize_sound: { on: EVERY, params: { soundId: "surf", kind: "sea", durationSeconds: 0.5 }, again: { params: { soundId: "surf", kind: "sea", durationSeconds: 0.7 } } },
  pva_synthesize_nonverbal_audio: { on: EVERY, params: { cueId: "hm", emotion: "idea", durationSeconds: 0.2 }, again: { params: { cueId: "hm", emotion: "idea", durationSeconds: 0.4 } } },
  pva_music_render: { on: EVERY, seed: (dir) => put(dir, "music/theme.strudel", "drums: s('bd*2')"), params: { path: "music/theme.strudel", cycles: 1, stems: true }, again: {} },

  pva_generate_model: { on: EVERY, seed: all(bring("picture.png", "assets/images/deer.png"), (dir) => put(dir, "assets/models/deer.fbx", "an earlier attempt")), params: { modelId: "deer", imagePath: "assets/images/deer.png", overwrite: true }, again: {} },
  pva_rig_model: { on: EVERY, seed: rig, params: { rigId: "rigged", modelPath: "assets/models/guide.glb", overwrite: true }, again: {} },
  pva_rig_sheet: { on: EVERY, seed: (dir) => { rig(dir); put(dir, "assets/models/guide.clip.walk.glb", "a clip"); put(dir, "assets/models/guide.clip.gone.sheet.png", "of a clip that is gone"); }, params: { rigPath: "assets/models/guide.glb" }, again: {} },
  pva_retarget_clip: {
    on: EVERY, seed: (dir) => { rig(dir); put(dir, "assets/motion/wave.fbx", motion(1)); }, params: { rigPath: "assets/models/guide.glb", sourcePath: "assets/motion/wave.fbx", name: "wave", overwrite: true },
    again: { seed: (dir) => put(dir, "assets/motion/wave.fbx", motion(3)) },
  },
  pva_generate_motion: { on: EVERY, seed: rig, params: { rigPath: "assets/models/guide.glb", name: "greet", prompt: "A person waves.", overwrite: true }, again: {} },
  pva_make_face: { on: EVERY, seed: rig, params: { rigPath: "assets/models/guide.glb", machine: "local" }, again: null },
  pva_blender_render: {
    on: EVERY, seed: (dir) => put(dir, "artifacts/scene.blend", "BLENDER source"), again: null,
    params: { mode: "animation", trustedInput: true, batch: [{ sceneId: "one", blendPath: "artifacts/scene.blend" }, { sceneId: "two", blendPath: "artifacts/scene.blend", mode: "preview" }], settings: { frameEnd: 3 } },
  },
  pva_add_research_source: {
    on: EVERY, params: { id: "harbour", title: "The harbour", url: "https://example.org/harbour" },
    again: { params: { id: "harbour", title: "The harbour, again", excerpt: "Twice a day.", replace: true } },
  },
  pva_save_reference_picture: {
    on: EVERY, seed: bring("picture.png", "assets/images/p.png"),
    params: { id: "night", file: "assets/images/p.png", use: "reference-only", note: "the light" },
    again: { params: { id: "night", title: "A made-up film", replace: true } },
  },
  pva_edit_audio: {
    on: EVERY, seed: bring("line.wav", "assets/sounds/tone.wav"), params: { recipe: { output: { path: "assets/sounds/mix.wav" }, tracks: [{ id: "t", clips: [{ id: "a", source: { path: "assets/sounds/tone.wav" }, at: 0 }] }] } },
    again: { params: { recipe: { output: { path: "assets/sounds/mix.wav" }, tracks: [{ id: "t", clips: [{ id: "a", source: { path: "assets/sounds/tone.wav" }, at: 0.5 }] }] } } },
  },
};

/**
 * The tools of the cases that pay a provider: each takes its staging before
 * it reserves or asks anything, and what the provider answers is kept, or
 * said, whatever fails after. The cases' own test holds this list to the
 * ledger: a tool that comes to pay is added here, and is then held to both.
 */
const PAID = new Set([
  "pva_generate_image", "pva_generate_images", "pva_generate_minimax_h3_video", "pva_generate_flux3_max_video", "pva_generate_wan_video", "pva_generate_avatar_speech",
  "pva_generate_model", "pva_rig_model", "pva_generate_motion", "pva_location_set", "pva_location_views", "pva_location_splat", "pva_location_mesh",
]);

/** The machine's or the engine's own, in no history: caches, locks, the kept versions, the jobs of the sets, the journal itself; and a set's record (ADR-0138). */
const OWN = new Set([".cache", ".cut", ".locks", ".making", ".place-jobs", ".revisions", "journal"]);
const isSetRecord = (file: string): boolean => engineRecordAt(file.split(sep)) === "place-set";
const revisionOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);
/** The unit's files by their revision; a film's or a scene's leave out the units in it. */
function tree(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const file = join(at, entry.name);
      if (OWN.has(entry.name) || isSetRecord(file) || (at === dir && ["scenes", "shots"].includes(entry.name))) continue;
      if (entry.isDirectory()) walk(file);
      else files.set(relative(dir, file), revisionOf(readFileSync(file)));
    }
  };
  walk(dir);
  return files;
}
const changed = (a: Map<string, string>, b: Map<string, string>) => [...new Set([...a.keys(), ...b.keys()])].filter((name) => a.get(name) !== b.get(name)).sort();
const journal = (dir: string): JournalEvent[] => parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { strict: true });
const madeBy = (dir: string, run: string) => journal(dir).filter((event) => event.type === "file-changed" && event.correlationId === run);
/** The prompts a call leaves as it starts, whatever becomes of it (ADR-0105): these files and no other. */
const promptsOf = (name: string, params: Record<string, unknown>): string[] => assetsAsked(name, params).flatMap(({ asset, text }) => (asset !== null && text !== undefined ? [promptPathOf(asset)] : [])).sort();
/** Those of each run. */
const promptsIn = new Map<string, string[]>();
/** What a run changed besides the prompts it was given: a file under prompts/ that is none of them is its own to answer for. */
const filesOf = (dir: string, run: string) => {
  const prompts = promptsIn.get(run) ?? [];
  return madeBy(dir, run).filter(({ data }) => !prompts.includes((data as { path: string }).path));
};

let library: string;
let tools: OperatorTools;
let network: FakeNetwork;
const saved = { path: process.env.PATH, take: process.env.FAKE_TAKE };
let runs = 0;

interface Told { recovered: string[]; lost: { file: string; requestId?: string; address?: string }[] }
async function run(name: string, params: Record<string, unknown>, origin: "human" | "agent" = "human", signal = new AbortController().signal, placed?: (path: string) => void, told?: Told) {
  network.next();
  const id = `run_${(runs += 1)}`;
  promptsIn.set(id, promptsOf(name, params));
  const result = await tools.run(name, params, { signal, context: { origin, actor: origin === "human" ? "human" : "gateway", correlationId: id, ...(placed ? { placed } : {}), ...(told ? { recovered: (path: string) => { told.recovered.push(path); }, lost: (file: Told["lost"][number]) => { told.lost.push(file); } } : {}) }, onUpdate: () => undefined });
  return { id, result, said: result.content?.map((part) => String(part.text)).join("\n") ?? "" };
}

/** The undo a client asks for each line of a step, newest first (undoOf in the gateway's journal route), under one new id. */
async function undo(ref: Ref, dir: string, step: string, lines = madeBy): Promise<string> {
  const id = `undo_of_${step}`;
  const history = { root: library, unit: ref, origin: "human" as const, correlationId: id };
  for (const { data } of lines(dir, step).reverse()) {
    const { path, previous, revision, change, fromNothing } = data as { path: string; previous: string | null; revision?: string; change: string; fromNothing?: true };
    const result = previous
      ? await restoreFile(history, { path, id: previous, expected: change === "deleted" ? null : revision! })
      : fromNothing ? await deleteFile(history, { path, expected: revision! }) : { outcome: `no undo of ${change} ${path}` };
    expect(["restored", "deleted"], `${path}: ${result.outcome}`).toContain(result.outcome);
  }
  return id;
}

/** The lines of a run's money, on whichever ledger holds it: the unit's, or its film's. */
const spentBy = (ref: Ref, dir: string, run: string): JournalEvent[] => [...new Set([dir, join(library, ref.channel)])]
  .flatMap((at) => (existsSync(join(at, JOURNAL_RELATIVE_PATH)) ? journal(at) : [])).filter((event) => event.type === "spend-reserved" && event.correlationId === run);

let units = 0;
/** A unit of its own for each case: one library, since the tools are open on one. */
function unitFor(on: On): { ref: Ref; dir: string } {
  const slug = `u${(units += 1)}`;
  if (on === "episode") {
    const ref = { channel: slug, series: "basics", episode: "one" };
    const dir = episodePath(library, ref.channel, ref.series, ref.episode);
    mkdirSync(join(dir, "journal"), { recursive: true });
    return { ref, dir };
  }
  createFilm(library, { slug, title: slug });
  if (on === "film") return { ref: { channel: slug, series: "_", episode: "_" }, dir: join(library, slug) };
  createScene(library, { film: slug, slug: "010-shore", title: "Shore" });
  createShot(library, { film: slug, scene: "010-shore", slug: "010-sky", title: "Sky", source: "generated", durationSeconds: 1 });
  const ref = { channel: slug, series: "010-shore", episode: "010-sky" };
  return { ref, dir: episodePath(library, ref.channel, ref.series, ref.episode) };
}
/** The names by which a tool is told its unit. */
function named(name: string, ref: Ref): Record<string, unknown> {
  const { properties } = tools.get(name)!.parameters as { properties: Record<string, unknown> };
  if (!("film" in properties)) return { ...ref };
  return { film: ref.channel, ...("scene" in properties && ref.series !== "_" ? { scene: ref.series } : {}), ...("shot" in properties && ref.episode !== "_" ? { shot: ref.episode } : {}) };
}

/** Every file a run changed has its line, and every line its file, as it now is. */
function held(name: string, dir: string, step: string, from: Map<string, string>, said: string): void {
  const now = tree(dir);
  const lines = madeBy(dir, step);
  expect([...new Set(lines.map(({ data }) => (data as { path: string }).path))].sort(), `${name}: the files it changed, and those its lines say\n${said}`).toEqual(changed(from, now));
  for (const [path, revision] of new Map(lines.map(({ data }) => [(data as { path: string }).path, (data as { revision?: string }).revision]))) expect(now.get(path), path).toBe(revision);
  for (const line of lines) expect([line.actor, (line.data as { origin: string }).origin]).toEqual(["human", "human"]);
}

describe.skipIf(!ffmpeg || spawnSync("ffprobe", ["-version"]).status !== 0)("what a making tool writes", () => {
  beforeAll(async () => {
    library = mkdtempSync(join(tmpdir(), "pva-kept-"));
    media = mkdtempSync(join(tmpdir(), "pva-kept-media-"));
    make("-f", "lavfi", "-i", "color=c=teal:s=1280x720:d=1", "-frames:v", "1", join(media, "picture.png"));
    make("-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(media, "clip.mp4"));
    make("-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=6", "-ac", "1", join(media, "line.wav"));
    make("-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=20", "-ac", "2", join(media, "music.wav"));
    make("-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=1", "-ac", "2", join(media, "sound.flac"));
    const bin = mkdtempSync(join(media, "bin-"));
    const programs = writePrograms(bin, ffmpeg!);
    process.env.PATH = `${bin}${delimiter}${saved.path}`;
    network = fakeNetwork({ flac: () => readFileSync(join(media, "sound.flac")), wav: join(media, "said.wav"), writeWav: (take) => writeFileSync(join(media, "said.wav"), `RIFF take ${take}`) });
    vi.stubGlobal("fetch", network.fetch);
    tools = await openOperatorTools({
      cwd: library,
      // Its renderer is a fake of this process, above: it is played for real, in its own, in tests/apart.test.ts.
      here: ["pva_music_render"],
      environment: {
        AVG_LIBRARY_ROOT: library, FAL_KEY: "a-key-for-tests", WLT_API_KEY: "a-key-for-tests", WLT_API_BASE_URL: FAKE_API_ROOT, AVG_COMFYUI_URL: COMFY, AVG_TTS_WORKER_URL: VOICES,
        BLENDER_BIN: programs.blender, FFMPEG_PATH: programs.ffmpeg,
      },
    });
  }, 60_000);
  afterAll(async () => {
    await tools?.close();
    vi.unstubAllGlobals();
    process.env.PATH = saved.path;
    if (saved.take === undefined) delete process.env.FAKE_TAKE; else process.env.FAKE_TAKE = saved.take;
    for (const dir of [library, media]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("is held here for every tool of a person's list that writes, or written down with why it is not", () => {
    const writing = Object.entries(OPERATOR_TOOLS).filter(([, tool]) => !tool.readOnly).map(([name]) => name).sort();
    expect([...Object.keys(CASES), ...Object.keys(WRITES_UNJOURNALED), ...Object.keys(WRITES_AROUND)].sort()).toEqual(writing);
    for (const [name, why] of Object.entries(WRITES_UNJOURNALED)) {
      expect(why.length, name).toBeGreaterThan(20);
      // Only the tools that bring material in, or index it: what makes or transforms a file is never let off.
      expect(OPERATOR_TOOLS[name]!.kind, name).toBe("research");
    }
    for (const [name, { on }] of Object.entries(CASES)) if (OPERATOR_TOOLS[name]!.episodeOnly) expect(on, name).toEqual(["episode"]);
    // Each kind on a series' episode and on a film's unit.
    for (const kind of new Set(Object.keys(CASES).map((name) => OPERATOR_TOOLS[name]!.kind))) {
      const on = Object.entries(CASES).filter(([name]) => OPERATOR_TOOLS[name]!.kind === kind).flatMap(([, one]) => one.on);
      expect([on.includes("episode"), on.includes("shot")], kind).toEqual([true, true]);
    }
  });

  describe.each(EVERY)("a release, which writes around the unit, on a unit that is a(n) %s", (on) => {
    const asked = async () => {
      const { ref, dir } = unitFor(on);
      rig(dir);
      expect((await run("pva_rig_sheet", { ...ref, rigPath: "assets/models/guide.glb" })).result.isError).toBe(false);
      const level = join(library, ref.channel);
      createCharacter(library, [ref.channel], { id: "guide", name: "The Guide" });
      const [unit, folder] = [tree(dir), join(level, "characters")];
      const before = tree(folder);
      const release = () => run("pva_release_model", { ...ref, modelPath: "assets/models/guide.glb", character: "guide" });
      // Run apart, as the gateway runs it.
      return { ref, dir, level, folder, unit, before, release, first: await release() };
    };
    /** Asked for once, for the tests that look at it, in their order. */
    let made: ReturnType<typeof asked> | undefined;
    const released = () => (made ??= asked());

    it("is in the history of the level it writes in, and in no unit's", async () => {
      expect(Object.keys(WRITES_AROUND)).toEqual(["pva_release_model"]);
      const { dir, level, folder, unit, before, first } = await released();
      expect(first.result.isError, first.said).toBe(false);
      expect(changed(unit, tree(dir))).toEqual([]);
      const lines = madeBy(level, first.id);
      expect(lines.map(({ data }) => (data as { path: string }).path.replace("characters/", "")).sort()).toEqual(changed(before, tree(folder)));
      expect(lines.every(({ actor, data }) => actor === "human" && (data as { origin: string }).origin === "human")).toBe(true);
      expect(readdirSync(level)).not.toContain(".making");
    }, 60_000);

    it("is not made again of the same", async () => {
      const { ref, folder, release } = await released();
      const [now, again] = [tree(folder), await release()];
      expect([again.result.isError, again.said]).toEqual([false, expect.stringContaining("nothing was released again")]);
      expect(changed(now, tree(folder))).toEqual([]);
      expect(readCharacter(library, [ref.channel], "guide").manifest!.forms![0]!.releases).toHaveLength(1);
    }, 60_000);

    it("is undone there, whole", async () => {
      const { ref, level, folder, before, first } = await released();
      const as = { root: library, unit: { channel: ref.channel, series: "_", episode: "_" }, levelDir: level, origin: "human" as const, asked: true };
      expect((await undoStep(as, first.id)).outcome).toBe("undone");
      expect(changed(before, tree(folder))).toEqual([]);
    }, 60_000);
  });

  it.each([...PAID])("%s, called by the agent in its turn: its files are said once, by its own lines, and the turn's end adds nothing", async (name) => {
    const one = CASES[name]!;
    const { ref, dir } = unitFor(one.on[0]!);
    one.seed?.(dir, library, ref);
    for (const [step, params] of before[name] ?? []) expect((await run(step, { ...named(step, ref), ...params })).result.isError).toBe(false);
    const taken = (await takeBaseline(library, ref, "turn_1"))!;
    const from = tree(dir);
    const { id, result, said } = await run(name, { ...named(name, ref), ...one.params }, "agent");
    expect(result.isError, said).toBe(false);
    const lines = () => journal(dir).filter(({ type }) => type === "file-changed" || type === "turn-unrecorded");
    const own = [...new Set(madeBy(dir, id).map(({ data }) => (data as { path: string }).path))].sort();
    expect(own).toEqual(changed(from, tree(dir)));
    const already = lines().length;
    expect((await reconcileTurn(library, ref, "turn_1")).outcome).toBe("closed");
    taken.lease.letGo();
    expect(lines().slice(already)).toEqual([]);
  });

  const cases = Object.entries(CASES).flatMap(([name, one]) => one.on.map((on) => ({ name, on, one })));
  it.each(cases)("$name, on a unit that is a(n) $on: said, kept, and put back as one step", async ({ name, on, one }) => {
    const { ref, dir } = unitFor(on);
    one.seed?.(dir, library, ref);
    for (const [step, params] of before[name] ?? []) {
      const done = await run(step, { ...named(step, ref), ...params });
      expect(done.result.isError, done.said).toBe(false);
    }

    const empty = tree(dir);
    const first = await run(name, { ...named(name, ref), ...one.params });
    expect(first.result.isError, first.said).toBe(false);
    held(name, dir, first.id, empty, first.said);
    expect(madeBy(dir, first.id).length).toBeGreaterThan(0);
    expect(spentBy(ref, dir, first.id).length > 0, `${name}: whether it pays, and is in PAID`).toBe(PAID.has(name));
    const once = tree(dir);

    if (one.again !== null) {
      one.again?.seed?.(dir, ref);
      const between = tree(dir);
      const second = await run(name, { ...named(name, ref), ...(one.again?.params ?? one.params) });
      expect(second.result.isError, second.said).toBe(false);
      held(name, dir, second.id, between, second.said);
      // What it replaced is kept: undone, the unit is as the second run found it; and undone again, as it left it.
      const twice = tree(dir);
      const undone = await undo(ref, dir, second.id);
      expect(changed(between, tree(dir))).toEqual([]);
      await undo(ref, dir, undone);
      expect(changed(twice, tree(dir))).toEqual([]);
      await undo(ref, dir, `undo_of_${undone}`);
      expect(changed(between, tree(dir))).toEqual([]);
      if (one.again?.seed) return; // the first run's own files are not all as it left them
    }
    expect(changed(once, tree(dir))).toEqual([]);
    await undo(ref, dir, first.id);
    expect(changed(empty, tree(dir))).toEqual([]);
  }, 60_000);

  it.each(EVERY)("a program that fails halfway leaves the unit as it was, and no line: %s", async (on) => {
    for (const [name, params, seed] of [
      ["pva_blender_render", { mode: "preview", trustedInput: true, sceneId: "one", blendPath: "artifacts/scene.blend" }, CASES.pva_blender_render!.seed],
      ["pva_rig_sheet", { rigPath: "assets/models/guide.glb" }, rig],
      ["pva_make_face", CASES.pva_make_face!.params, rig],
      ["pva_rig_shot", { shotId: "walk", rigPath: "assets/models/guide.glb" }, rig],
    ] as const) {
      const { ref, dir } = unitFor(on);
      seed?.(dir, library, ref);
      const empty = tree(dir);
      process.env.FAKE_BLENDER_FAILS = "1";
      const failed = await run(name, { ...ref, ...params }).finally(() => { delete process.env.FAKE_BLENDER_FAILS; });
      expect(failed.result.isError, name).toBe(true);
      expect(changed(empty, tree(dir)), name).toEqual([]);
      expect(existsSync(join(dir, JOURNAL_RELATIVE_PATH)) ? madeBy(dir, failed.id) : [], name).toEqual([]);
    }
  }, 60_000);

  it("a render stopped as FFmpeg writes leaves no file and no line", async () => {
    const { ref, dir } = unitFor("shot");
    cut(dir, library, ref);
    const empty = tree(dir);
    const stop = new AbortController();
    const watch = setInterval(() => { if (existsSync(join(dir, ".making"))) stop.abort(); }, 1);
    const stopped = await run("pva_render_cut", named("pva_render_cut", ref), "human", stop.signal).finally(() => clearInterval(watch));
    expect(stopped.result.isError, stopped.said).toBe(true);
    expect(changed(empty, tree(dir))).toEqual([]);
    expect(madeBy(dir, stopped.id)).toEqual([]);
  }, 60_000);

  it("a film's render says each unit's files in that unit, all under the run's id", async () => {
    const { ref, dir } = unitFor("shot");
    cut(dir, library, ref);
    const scene = unitOf(ref.channel, ref.series);
    const sceneDir = join(library, ref.channel, "scenes", ref.series);
    const assembled = editCut(library, scene, [{ op: "add-clip", track: "v1", clip: { id: "sky", source: { unit: ref.episode }, duration: 12 } } as never]);
    expect(assembled.cut).toBeTruthy();
    const done = await run("pva_render_cut", { film: ref.channel, scene: ref.series });
    expect(done.result.isError, done.said).toBe(false);
    for (const at of [dir, sceneDir]) {
      expect(madeBy(at, done.id).map(({ data }) => (data as { path: string }).path)).toContain("output/current.json");
      expect(journal(at).find((event) => event.type === "deliverable-current-changed")?.correlationId).toBe(done.id);
    }
  }, 60_000);

  it.each(EVERY)("a picture undone puts back the earlier one with its record: `again` asks for it, its provenance agrees, and the money stays spent: %s", async (on) => {
    const { ref, dir } = unitFor(on);
    const draw = (params: Record<string, unknown>) => run("pva_generate_image", { ...ref, sceneId: "s1", ...params });
    const record = () => JSON.parse(readFileSync(join(dir, "assets/images/s1.provenance.json"), "utf-8"));
    const agrees = async () => {
      const checked = await run("pva_check_provenance", { ...ref });
      expect([checked.result.isError, checked.result.details], checked.said).toMatchObject([false, { ok: true, pictures: 1 }]);
    };
    await draw({ prompt: "the first", aspectRatio: "4:3" });
    const { again } = record();
    const second = await draw({ prompt: "the second" });
    await agrees();

    const undone = await undo(ref, dir, second.id);
    expect(record().prompt).toBe("the first");
    expect(record().again).toEqual(again);
    await agrees();
    const third = await draw(record().again);
    expect(third.result.isError, third.said).toBe(false);
    expect(record()).toMatchObject({ prompt: "the first", aspectRatio: "4:3" });
    await undo(ref, dir, third.id);
    await undo(ref, dir, undone);
    expect(record().prompt).toBe("the second");
    await agrees();

    // The run, its files and its spend are one step; the spend says for itself that it stays.
    // A film's spends are on the ledger of the level that holds the budget: its own journal, here.
    const ledger = on === "shot" ? join(library, ref.channel) : dir;
    const step = [...new Set([ledger, dir])].flatMap((at) => journal(at)).filter((event) => event.correlationId === second.id);
    // Its prompt, put before anything was asked, and then the picture and its record.
    expect(step.filter(({ type }) => type.startsWith("spend-")).map(({ type }) => type)).toEqual(["spend-reserved", "spend-settled"]);
    expect(step.flatMap(({ type, data }) => (type === "file-changed" ? [(data as { path: string }).path] : []))).toEqual(["prompts/assets/images/s1.txt", "assets/images/s1.jpg", "assets/images/s1.provenance.json"]);
    expect(step.find(({ type }) => type === "spend-settled")!.data).toMatchObject({ note: expect.stringMatching(/spent.*does not give it back/) });
  }, 60_000);

  it("the agent's call is the agent's, one step a call, whether anyone named it or not", async () => {
    const { ref, dir } = unitFor("episode");
    const { createToolHost, runHostedTool } = await import("../mcp/host.js");
    const host = createToolHost({ mode: "mcp", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify: () => undefined, setStatus: () => undefined, message: () => undefined });
    (await import("../extensions/index.js")).default(host.api as never);
    for (const cueId of ["a", "b"]) await runHostedTool(host, "pva_synthesize_sound", { ...ref, soundId: cueId, kind: "whoosh", durationSeconds: 0.2 });
    const lines = journal(dir).filter((event) => event.type === "file-changed");
    expect(lines.map(({ actor, data }) => [actor, (data as { origin: string }).origin, (data as { path: string }).path])).toEqual([
      ["pi", "agent", "assets/sounds/a.wav"], ["pi", "agent", "assets/sounds/a.sound.json"], ["pi", "agent", "assets/sounds/b.wav"], ["pi", "agent", "assets/sounds/b.sound.json"],
    ]);
    const ids = lines.map((line) => line.correlationId);
    expect([ids[0] === ids[1], ids[2] === ids[3], ids[0] === ids[2], Boolean(ids[0])]).toEqual([true, true, false, true]);
  });

  it("the agent's call with a text too long for its line leaves that text, its prompt and what it made, and no other file", async () => {
    const { ref, dir } = unitFor("episode");
    const { createToolHost, runHostedTool } = await import("../mcp/host.js");
    const host = createToolHost({ mode: "mcp", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify: () => undefined, setStatus: () => undefined, message: () => undefined });
    (await import("../extensions/index.js")).default(host.api as never);
    const sent = { ...CASES.pva_synthesize_speech!.params, instruct: "slowly, and as if to a child. ".repeat(700) };
    const from = tree(dir);
    const said = await runHostedTool(host, "pva_synthesize_speech", { ...ref, ...sent });
    const kept = [...filesOfTexts("pva_synthesize_speech", sent, "", ["$.instruct"]).values()].map(({ path }) => path);
    const made = said.isError ? [] : ["artifacts/narration/s1.synthesis.json", "artifacts/narration/s1.wav"];
    expect(kept).toEqual(["prompts/artifacts/narration/s1.instruct.txt"]);
    expect(changed(from, tree(dir)), JSON.stringify(said.content)).toEqual([...made, ...promptsOf("pva_synthesize_speech", sent), ...kept].sort());
    expect(readFileSync(join(dir, kept[0]!), "utf-8")).toBe(sent.instruct);
  });

  it("pva_kept_versions says what a unit takes, per file, and pva_plan_free_space what a person would drop; neither removes any", async () => {
    const { ref, dir } = unitFor("episode");
    const none = await run("pva_kept_versions", { ...ref });
    expect(none.said).toMatch(/keeps no earlier version/);
    expect(none.result.details).toMatchObject({ level: "episode", keptVersions: { count: 0, bytes: 0, files: [], oldest: null }, recovered: { files: 0, bytes: 0, oldest: null } });
    for (const prompt of ["one", "two", "three"]) await run("pva_generate_image", { ...ref, sceneId: "s1", prompt });
    const kept = await run("pva_kept_versions", { ...ref });
    expect(kept.result.details).toMatchObject({ keptVersions: { count: 6, files: expect.arrayContaining([expect.objectContaining({ path: "assets/images/s1.jpg", count: 2, oldest: expect.any(String), newest: expect.any(String) })]) } });
    expect(kept.said).toMatch(/keeps 6 versions of 3 files.*Not counted here:.*channel's and the series' own files/s);
    expect((await run("pva_kept_versions", { ...ref })).result.details).toEqual(kept.result.details);
    const plan = await run("pva_plan_free_space", { ...ref, keepLast: 1, previews: true }, "agent");
    expect(plan.said).toMatch(/Nothing was dropped.*3 stay .*among the last.*3 stay .*too recently.*Only a person frees space/s);
    expect(plan.result.details).toMatchObject({ dryRun: true, bytes: 0, spared: [{ why: "last", count: 3 }, { why: "recent", count: 3 }], previews: { files: 0 } });
    const held = { pva_kept_versions: kept, pva_plan_free_space: plan };
    for (const [tool, definition] of Object.entries(UNIT_SPACE_TOOLS)) expect(validateUnitSpace(definition, held[tool as keyof typeof held].result.details)).toEqual([]);
    expect(readdirSync(join(dir, ".revisions/assets/images/s1.jpg"))).toHaveLength(4);
  });

  it("a hostile manifest, whose aliases multiply, is refused, and holds the plan no longer than a plain one of its size", async () => {
    const { ref, dir } = unitFor("episode");
    for (const prompt of ["one", "two"]) await run("pva_generate_image", { ...ref, sceneId: "s1", prompt });
    // Old enough to be asked about: the records are read then.
    const later = Date.now() + 40 * 24 * 60 * 60 * 1000;
    const timed = async (text: string) => {
      put(dir, "character.yaml", text);
      const from = performance.now();
      vi.spyOn(Date, "now").mockReturnValue(later);
      try { return { ran: await run("pva_plan_free_space", { ...ref, keepLast: 1 }, "agent"), took: performance.now() - from }; } finally { vi.mocked(Date.now).mockRestore(); }
    };
    await run("pva_generate_image", { ...ref, sceneId: "s1", prompt: "three" });
    const many = 700;
    const plain = `forms:\n${Array.from({ length: many }, (_, i) => ` - { id: f${i} }\n`).join("")}`;
    await timed(plain);
    const quiet = Math.max(...[await timed(plain), await timed(plain), await timed(plain)].map(({ ran, took }) => { expect(ran.result.isError, ran.said).toBe(false); return took; }));
    const hostile = await timed(`forms: [&f { releases: [&r { path: a/b }${", *r".repeat(many)}] }${", *f".repeat(many)}]`);
    expect([hostile.ran.result.isError, hostile.ran.said]).toEqual([true, expect.stringMatching(/character\.yaml cannot be read/)]);
    expect(hostile.took).toBeLessThan(10 * quiet);
  }, 120_000);

  /** Hold what the network answers at an address until it is let go. */
  function holdAt(address: string) {
    let reached!: () => void;
    let letGo!: () => void;
    const arrived = new Promise<void>((resolve) => { reached = resolve; });
    const gone = new Promise<void>((resolve) => { letGo = resolve; });
    let asked = 0;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      asked += 1;
      if (String(input).startsWith(address)) {
        reached();
        await Promise.race([gone, new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }))]);
      }
      return network.fetch(input, init);
    });
    return { arrived, letGo, asked: () => asked, back: () => vi.stubGlobal("fetch", network.fetch) };
  }
  const FLUX = { name: "c1", prompt: "a storm", durationSeconds: 5 };
  const CLIP = "assets/video/flux-3-max/c1.mp4";
  const PICTURE = "https://cdn.example/out.jpg";
  const person = (ref: Ref) => ({ root: library, unit: ref, origin: "human" as const, waitMs: 5_000 });

  it.each(EVERY)("a folder a person deletes while a clip is made for it goes at once, and the paid clip is put in place all the same: %s", async (on) => {
    const { ref, dir } = unitFor(on);
    put(dir, "assets/video/old.mp4", "old");
    const held = holdAt("https://cdn.example/made.mp4");
    try {
      const making = run("pva_generate_flux3_max_video", { ...ref, ...FLUX }, "agent");
      await held.arrived;
      expect((await deleteFile(person(ref), { path: "assets/video", recursive: true })).outcome).toBe("deleted");
      // The name is held all the same: the same clip is not paid for twice.
      const second = await run("pva_generate_flux3_max_video", { ...ref, ...FLUX }, "agent");
      expect([second.result.isError, second.said]).toEqual([true, expect.stringMatching(/already exists/)]);
      held.letGo();
      const made = await making;
      expect(made.result.isError, made.said).toBe(false);
      expect(existsSync(join(dir, CLIP))).toBe(true);
      expect(filesOf(dir, made.id)).toHaveLength(2);
    } finally { held.back(); }
  }, 60_000);

  it("a paid clip whose place cannot be made again is kept outside the unit, and the answer says where", async () => {
    const { ref, dir } = unitFor("episode");
    const held = holdAt("https://cdn.example/made.mp4");
    try {
      const making = run("pva_generate_flux3_max_video", { ...ref, ...FLUX });
      await held.arrived;
      put(dir, "assets/video", "a file where the folder was");
      held.letGo();
      const made = await making;
      expect(made.result.isError).toBe(true);
      const at = /c1\.mp4 is kept at (\S+\/1\.mp4)/.exec(made.said)?.[1];
      expect(at, made.said).toContain(join(dir, ".cache/recovered"));
      expect(readFileSync(at!, "utf-8")).toMatch(/made\.mp4/);
      expect(filesOf(dir, made.id)).toEqual([]);
      // It is told to a person who asks what the unit keeps, so that they can clear it.
      const told = await run("pva_kept_versions", { ...ref });
      expect(told.result.details).toMatchObject({ keptVersions: { count: 0 }, recovered: { files: 2, bytes: expect.any(Number), oldest: expect.any(String) } });
      expect(told.said).toMatch(/2 files .* could not be put in place.*\.cache\/recovered/);
    } finally { held.back(); }
  }, 60_000);

  it("a run stopped before the provider asks it nothing, and one stopped while it works leaves the unit as it was and the name free", async () => {
    const { ref, dir } = unitFor("episode");
    put(dir, "assets/a.md", "a");
    const empty = tree(dir);
    const held = holdAt("https://cdn.example/made.mp4");
    try {
      const early = new AbortController();
      early.abort();
      const never = await run("pva_generate_flux3_max_video", { ...ref, ...FLUX }, "human", early.signal);
      expect(never.result).toMatchObject({ isError: true, stopped: true });
      expect(journal(dir).filter((event) => event.correlationId === never.id && event.type === "file-changed")).toEqual([]);
      const stop = new AbortController();
      const making = run("pva_generate_flux3_max_video", { ...ref, ...FLUX }, "human", stop.signal);
      await held.arrived;
      stop.abort();
      const stopped = await making;
      expect(stopped.result.isError).toBe(true);
      // Paid for by then: the answer is the way back to it.
      expect(stopped.said).toMatch(/made and paid for.*https:\/\/cdn\.example\/made\.mp4/);
      expect(changed(empty, tree(dir))).toEqual(["prompts/assets/video/flux-3-max/c1.txt"]);
      held.back();
      const again = await run("pva_generate_flux3_max_video", { ...ref, ...FLUX });
      expect(again.result.isError, again.said).toBe(false);
    } finally { held.back(); }
  }, 60_000);

  /** The provider's picture, as one FFmpeg can read. */
  const drawsReally = () => vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) =>
    String(input) === PICTURE ? new Response(readFileSync(join(media, "picture.png"))) : network.fetch(input, init));

  it("a run stopped as its first of three files is in place finishes the step: never half of it", async () => {
    const { ref, dir } = unitFor("episode");
    drawsReally();
    try {
      const stop = new AbortController();
      const placed: string[] = [];
      const done = await run("pva_generate_image", { ...ref, sceneId: "s1", prompt: "a", outputWidth: 64, outputHeight: 64 }, "human", stop.signal, (path) => { placed.push(path); stop.abort(); });
      expect(done.result.isError, done.said).toBe(false);
      expect(placed).toEqual(["assets/images/source/s1.jpg", "assets/images/s1.jpg", "assets/images/s1.provenance.json"]);
      expect(filesOf(dir, done.id).map(({ data }) => (data as { path: string }).path)).toEqual(placed);
    } finally { vi.stubGlobal("fetch", network.fetch); }
  }, 60_000);

  /** Hold the first file put at `name` a while, so that whatever may come between does. */
  function pauseAt(name: string, ms: number) {
    const real = { link: fsp.link, rename: fsp.rename };
    let met = false;
    for (const call of ["link", "rename"] as const) {
      fsp[call] = (async (from: string, to: string) => {
        if (!met && basename(String(to)) === name) {
          met = true;
          await new Promise((resolve) => setTimeout(resolve, ms));
        }
        return real[call](from, to);
      }) as typeof fsp.rename;
    }
    syncBuiltinESMExports();
    return () => { Object.assign(fsp, real); syncBuiltinESMExports(); };
  }

  it.each(EVERY)("two runs at once on one unit writing the same path: one step after the other, and the picture left has its own record: %s", async (on) => {
    const { ref, dir } = unitFor(on);
    // Held between its picture and its record, where another run would come if it could.
    const back = pauseAt("s1.provenance.json", 300);
    let drawn = 0;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => (String(input) === PICTURE ? new Response(`picture ${(drawn += 1)}`) : network.fetch(input, init)));
    try {
      const order: string[] = [];
      const [a, b] = await Promise.all(["one", "two"].map((prompt) => run("pva_generate_image", { ...ref, sceneId: "s1", prompt }, "human", undefined, () => order.push(prompt))));
      expect([a!.result.isError, b!.result.isError], `${a!.said}\n${b!.said}`).toEqual([false, false]);
      expect(order.filter((name, i) => name !== order[i - 1])).toHaveLength(2);
      expect(order).toHaveLength(4);
    } finally { back(); vi.stubGlobal("fetch", network.fetch); }
    expect((await run("pva_check_provenance", { ...ref })).result.details).toMatchObject({ ok: true });
    const names = new Map(journal(dir).filter((event) => event.type === "file-changed").map(({ data }) => [(data as { path: string }).path, (data as { revision: string }).revision]));
    for (const [path, revision] of names) expect(tree(dir).get(path), path).toBe(revision);
  }, 60_000);

  it("a person's run during a run of the agent's on the same file: each its own step, by whom it was, and the later undone leaves the earlier", async () => {
    const { ref, dir } = unitFor("episode");
    const held = holdAt(PICTURE);
    let agent;
    try {
      agent = run("pva_generate_image", { ...ref, sceneId: "s1", prompt: "the agent's" }, "agent");
      await held.arrived;
    } finally { held.back(); }
    const mine = await run("pva_generate_image", { ...ref, sceneId: "s1", prompt: "the person's" });
    expect(mine.result.isError, mine.said).toBe(false);
    const after = tree(dir);
    network.next();
    held.letGo();
    const theirs = await agent;
    expect(theirs.result.isError, theirs.said).toBe(false);
    expect([mine, theirs].map(({ id }) => filesOf(dir, id).map(({ actor, data }) => [actor, (data as { origin: string }).origin]))).toEqual([
      [["human", "human"], ["human", "human"]], [["gateway", "agent"], ["gateway", "agent"]],
    ]);
    // The prompt the agent's run began with is no longer there to be undone: the person's came after it, and stands.
    await undo(ref, dir, theirs.id, filesOf);
    expect(changed(after, tree(dir))).toEqual([]);
    expect(readFileSync(join(dir, "prompts/assets/images/s1.txt"), "utf-8")).toBe("the person's");
    expect(JSON.parse(readFileSync(join(dir, "assets/images/s1.provenance.json"), "utf-8")).prompt).toBe("the person's");
  }, 60_000);

  it("a picture that cannot be scaled is kept as it came, and the answer says it was paid for and where it is", async () => {
    const { ref, dir } = unitFor("episode");
    const failed = await run("pva_generate_image", { ...ref, sceneId: "s1", prompt: "not a picture", outputWidth: 64, outputHeight: 64 });
    expect(failed.result.isError).toBe(true);
    expect(failed.said).toMatch(/kept at assets\/images\/source\/s1\.jpg/);
    expect(existsSync(join(dir, "assets/images/source/s1.jpg"))).toBe(true);
  }, 60_000);

  it("a long version stopped once its soundtrack is made says that it is kept, and where", async () => {
    const { ref, dir } = unitFor("episode");
    const one = CASES.pva_extend_episode!;
    one.seed!(dir, library, ref);
    const stop = new AbortController();
    const stopped = await run("pva_extend_episode", { ...ref, ...one.params }, "human", stop.signal, (path) => { if (path.endsWith(".json")) stop.abort(); });
    expect(stopped.result.isError, stopped.said).toBe(true);
    const kept = madeBy(dir, stopped.id).map(({ data }) => (data as { path: string }).path);
    expect(kept).toHaveLength(2);
    for (const path of kept) expect(stopped.said).toContain(path);
    expect(stopped.said).toMatch(/soundtrack was made before it and is kept/);
  }, 60_000);

  it("frames drawn whole are kept when only their joining fails, and the answer says so", async () => {
    const { ref, dir } = unitFor("episode");
    const one = CASES.pva_blender_render!;
    one.seed!(dir, library, ref);
    process.env.FAKE_FFMPEG_FAILS = "1";
    const failed = await run("pva_blender_render", { ...ref, mode: "animation", trustedInput: true, sceneId: "one", blendPath: "artifacts/scene.blend", settings: { frameEnd: 3 } }).finally(() => { delete process.env.FAKE_FFMPEG_FAILS; });
    expect(failed.result.isError).toBe(true);
    const frames = madeBy(dir, failed.id).map(({ data }) => (data as { path: string }).path).filter((path) => /\/frames\/\d+\.png$/.test(path));
    expect(frames).toHaveLength(3);
    expect(failed.said).toContain(`every frame was drawn and is kept in ${dirname(frames[0]!)}`);
    expect(failed.said).toMatch(/Unknown encoder/);
  }, 60_000);

  /** A paid case's unit, ready to be paid for. */
  async function ready(name: string) {
    const one = CASES[name]!;
    const { ref, dir } = unitFor(one.on.at(-1)!);
    one.seed?.(dir, library, ref);
    for (const [step, params] of before[name] ?? []) await run(step, { ...named(step, ref), ...params });
    return { ref, dir, params: { ...named(name, ref), ...one.params } };
  }
  /** Files whose names a program or a writer gives fail to be put there: `where` says of a path whether. */
  function noRoom(where: (path: string) => boolean) {
    const real = { link: fsp.link, rename: fsp.rename, writeFile: fsp.writeFile, copyFile: fsp.copyFile };
    const full = (path: unknown) => { if (where(String(path))) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" }); };
    for (const call of ["link", "rename", "copyFile"] as const) (fsp as any)[call] = async (from: string, to: string, ...rest: unknown[]) => { full(to); return (real[call] as any)(from, to, ...rest); };
    fsp.writeFile = (async (to: string, ...rest: unknown[]) => { full(to); return (real.writeFile as any)(to, ...rest); }) as typeof fsp.writeFile;
    syncBuiltinESMExports();
    return () => { Object.assign(fsp, real); syncBuiltinESMExports(); };
  }
  const paid = [...PAID];
  /** Whether a provider has answered since: its money is settled then, and not before. */
  function answeredIn(ref: Ref, dir: string) {
    const settled = () => [...new Set([dir, join(library, ref.channel)])].flatMap((at) => (existsSync(join(at, JOURNAL_RELATIVE_PATH)) ? journal(at) : [])).filter((event) => event.type === "spend-settled").length;
    const before = settled();
    return () => settled() > before;
  }

  it.each(paid)("%s takes its staging before anything that costs: refused there, nothing is reserved, asked or left", async (name) => {
    const { ref, dir, params } = await ready(name);
    const outside = mkdtempSync(join(tmpdir(), "pva-paid-outside-"));
    symlinkSync(outside, join(dir, ".making"));
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => { if (init?.method === "POST") asked.push(String(input)); return network.fetch(input, init); });
    try {
      const empty = tree(dir);
      const refused = await run(name, params);
      expect([refused.result.isError, refused.said]).toEqual([true, expect.stringMatching(/\.making is not a folder of its own/)]);
      expect([asked, spentBy(ref, dir, refused.id)]).toEqual([[], []]);
      expect([changed(empty, tree(dir)), readdirSync(outside)]).toEqual([promptsOf(name, params), []]);
    } finally {
      vi.stubGlobal("fetch", network.fetch);
      rmSync(outside, { recursive: true });
    }
  }, 60_000);

  it.each(paid)("%s: whatever the provider answered is kept when it cannot be put in place, and the answer says where", async (name) => {
    const { ref, dir, params } = await ready(name);
    const answered = answeredIn(ref, dir);
    const back = noRoom((path) => path.startsWith(`${dir}/`) && !/\/(journal|\.[a-z]+)\//.test(path.slice(dir.length)) && answered());
    const told: Told = { recovered: [], lost: [] };
    let failed;
    try { failed = await run(name, params, "human", undefined, undefined, told); } finally { back(); }
    expect(failed.result.isError, failed.said).toBe(true);
    expect(spentBy(ref, dir, failed.id).length).toBeGreaterThan(0);
    const made = told.recovered.filter((path) => !path.endsWith(".json"));
    expect(made.length, failed.said).toBeGreaterThan(0);
    for (const path of told.recovered) expect([path, existsSync(join(library, path)), failed.said.includes(path)]).toEqual([path, true, true]);
    expect([told.lost, /NOT kept/.test(failed.said)], failed.said).toEqual([[], false]);
  }, 60_000);

  it.each(paid)("%s: with no room anywhere, the answer says that it is NOT kept, and what the provider gave to fetch it again", async (name) => {
    const { ref, dir, params } = await ready(name);
    const answered = answeredIn(ref, dir);
    const back = noRoom((path) => /\/(\.cache\/recovered|sergio-recovered-\d+)\//.test(path) || (path.startsWith(`${dir}/`) && !/\/(journal|\.[a-z]+)\//.test(path.slice(dir.length)) && answered()));
    const told: Told = { recovered: [], lost: [] };
    let failed;
    try { failed = await run(name, params, "human", undefined, undefined, told); } finally { back(); }
    expect(failed.result.isError, failed.said).toBe(true);
    expect([told.recovered, / is kept at /.test(failed.said)], failed.said).toEqual([[], false]);
    const media = told.lost.filter(({ file }) => !file.endsWith(".json"));
    expect(media.length, failed.said).toBeGreaterThan(0);
    for (const { file, requestId, address } of media) {
      expect(failed.said).toContain(file);
      if (address) expect(failed.said).toContain(`fetch it again from ${address}`);
      else expect(failed.said).toMatch(requestId ? new RegExp(requestId) : /it is lost: its maker gave nothing to fetch it again with/);
    }
    expect(media.some(({ requestId, address }) => requestId ?? address), JSON.stringify(media)).toBeTruthy();
  }, 60_000);

  it("every door that spends is one of those held to this: a call to one from elsewhere is added here", () => {
    const doors = /\b(paidCall|includedCall|withSpend|runRented)(<[^>]*>)?\(/;
    const src = join(import.meta.dirname, "../src");
    const callers = readdirSync(src).filter((file) => file.endsWith(".ts") && readFileSync(join(src, file), "utf-8").split("\n").some((line) => doors.test(line) && !/^\s*(\*|\/\/)/.test(line))).sort();
    expect(callers).toEqual([
      "avatar-tools.ts", "capability-tools.ts", "flux3-max-tools.ts", "integration-host.ts", "location-tools.ts", "model-tools.ts", "motion-tools.ts", "rig-tools.ts", // the cases above
      "elevenlabs-speech.ts", // tests/elevenlabs-speech.test.ts; its alignment, of capability-tools.ts, tests/paid-work.test.ts
      "blender-place.ts", "comfyui-rented.ts", "job-tools.ts", "rented-render.ts", "rented-service.ts", // by the door of a rented machine: tests/rented-render.test.ts, tests/qwen-rented.test.ts
      "rented.ts", "spend.ts", // the doors themselves
    ].sort());
  });

  it("a picture whose staging is taken away once it is paid for is kept all the same", async () => {
    const { ref, dir } = unitFor("episode");
    const outside = mkdtempSync(join(tmpdir(), "pva-paid-outside-"));
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (String(input) !== PICTURE) return network.fetch(input, init);
      renameSync(join(dir, ".making"), join(dir, "moved"));
      symlinkSync(outside, join(dir, ".making"));
      return new Response(readFileSync(join(media, "picture.png")));
    });
    try {
      const failed = await run("pva_generate_image", { ...ref, sceneId: "s1", prompt: "a", outputWidth: 64, outputHeight: 64 });
      expect(failed.result.isError).toBe(true);
      const at = /made for image s1, is kept at (\S+)/.exec(failed.said)?.[1];
      expect(at, failed.said).toBeTruthy();
      expect(readFileSync(at!).equals(readFileSync(join(media, "picture.png")))).toBe(true);
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      vi.stubGlobal("fetch", network.fetch);
      rmSync(outside, { recursive: true });
    }
  }, 60_000);

  it("a signed address is said nowhere whole: not in the answer, the run's line, a spend's, a log or what is kept", async () => {
    const SIGNED = "https://store.example/files/out.jpg?X-Amz-Expires=600&X-Amz-Signature=5ecre7#5ecre7";
    const PLAIN = "https://store.example/files/out.jpg?v=5ecre7";
    const logged: string[] = [];
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...words: unknown[]) => { logged.push(words.map((word) => (word instanceof Error ? `${word.stack}` : String(word))).join(" ")); }));
    const picture = () => new Response(readFileSync(join(media, "picture.png")));
    const temporary = process.env.TMPDIR;
    process.env.TMPDIR = mkdtempSync(join(tmpdir(), "pva-signed-"));
    try {
      const cases: [string, (address: string) => Response, "" | "unit" | "everywhere", RegExp][] = [
        [SIGNED, () => new Response("", { status: 403 }), "", /out\.jpg is NOT kept, it was not fetched: it cannot be fetched again: its address was a signed one, which is not kept/],
        [SIGNED, (address) => { throw new TypeError(`Failed to parse URL from ${address}`); }, "", /Failed to parse URL from \(a signed address\)/],
        [PLAIN, () => new Response("", { status: 403 }), "", /fetch it again from https:\/\/store\.example\/files\/out\.jpg \(what followed in its address is not kept\)/],
        [SIGNED, picture, "everywhere", /is NOT kept .*it cannot be fetched again/],
        [SIGNED, picture, "unit", /is kept at \S+recovered/],
      ];
      for (const [address, answer, full, says] of cases) {
        const { ref, dir } = unitFor("episode");
        vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
          if (String(input) === address) return answer(address);
          if (init?.method !== "POST" || !String(input).startsWith("https://fal.run/")) return network.fetch(input, init);
          return Response.json({ images: [{ url: address }] });
        });
        const answered = answeredIn(ref, dir);
        const back = full ? noRoom((path) => (full === "everywhere" && /\/(\.cache\/recovered|sergio-recovered-\d+)\//.test(path)) || (path.startsWith(`${dir}/`) && !/\/(journal|\.[a-z]+)\//.test(path.slice(dir.length)) && answered())) : () => undefined;
        const told: Told = { recovered: [], lost: [] };
        let failed;
        try { failed = await run("pva_generate_image", { ...ref, sceneId: "s1", prompt: "a", outputWidth: 64, outputHeight: 64 }, "human", undefined, undefined, told); } finally { back(); }
        expect(failed.said).toMatch(says);
        expect(JSON.stringify([failed.result, told, logged])).not.toContain("5ecre7");
        expect(spentBy(ref, dir, failed.id)).toHaveLength(1);
      }
      // Nor on the disk, wherever the runs wrote: the journals, the kept files and their list.
      for (const at of [library, process.env.TMPDIR]) {
        const holding = readdirSync(at, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).filter((path) => readFileSync(path).includes("5ecre7"));
        expect(holding).toEqual([]);
      }
    } finally {
      rmSync(process.env.TMPDIR, { recursive: true, force: true });
      if (temporary === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = temporary;
      for (const log of logs) log.mockRestore();
      vi.stubGlobal("fetch", network.fetch);
    }
  }, 60_000);

  it("of a batch, one that fails after it was paid for is kept and said beside those that were made", async () => {
    const { ref, dir } = unitFor("episode");
    const back = noRoom((path) => path.endsWith("/assets/images/s2.jpg"));
    let some;
    try { some = await run("pva_generate_images", { ...ref, images: [{ sceneId: "s1", prompt: "one" }, { sceneId: "s2", prompt: "two" }] }); } finally { back(); }
    expect(some.result.isError, some.said).toBe(false);
    expect(some.said).toMatch(/1\/2 images generated/);
    expect(some.said).toMatch(/s2: ❌ Failed: .*s2\.jpg is kept at \S+\.jpg/);
    expect(existsSync(join(dir, "assets/images/s1.jpg"))).toBe(true);
  }, 60_000);

  it("of a batch, one that was made and could not be fetched is said with its address, though the batch did not fail", async () => {
    const { ref } = unitFor("episode");
    let fetched = 0;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => (String(input) === PICTURE && ++fetched === 2 ? new Response("", { status: 503 }) : network.fetch(input, init)));
    try {
      const some = await run("pva_generate_images", { ...ref, images: [{ sceneId: "s1", prompt: "one" }, { sceneId: "s2", prompt: "two" }] });
      expect(some.result.isError, some.said).toBe(false);
      expect(some.said).toMatch(/s\d: ❌ Failed: .*is NOT kept, it was not fetched: fetch it again from/);
      expect(some.said).toContain(PICTURE);
    } finally {
      vi.stubGlobal("fetch", network.fetch);
    }
  }, 60_000);
});
