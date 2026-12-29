// ---------------------------------------------------------------------------
// pva_face_timeline: a take's face, made from its words and its voice
// ---------------------------------------------------------------------------
// The real tool against an episode that holds a take, its audio and its timing,
// written here as pva_register_take and pva_align_take write them.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPRESSIONS } from "@av/face";
import { FACE_EXPRESSIONS, validateFaceTimeline } from "@studio/contracts/src/face-timeline.mjs";
import { castRole, createCharacter, releaseForm, updateCharacter } from "@studio/cast";
import { registerFaceTools } from "../src/face-tools.js";

const REF = { channel: "sample-channel", series: "sample-series", episode: "ep" };

interface Tool {
  name: string;
  description: string;
  execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }>;
}

const sha = (text: string | Buffer) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** A take of 2 s, "Mi porti a vedere", aligned: its audio, its timing and takes.json. */
function take(dir: string, options: { aligned?: boolean; recordedAgain?: boolean } = {}) {
  mkdirSync(join(dir, "assets", "takes"), { recursive: true });
  mkdirSync(join(dir, "artifacts", "narration"), { recursive: true });
  mkdirSync(join(dir, "artifacts", "timing"), { recursive: true });
  const audio = Buffer.from("the voice");
  writeFileSync(join(dir, "assets", "takes", "line.wav"), audio);
  const words = [["Mi", 0.1, 0.25], ["porti", 0.25, 0.7], ["a", 0.7, 0.8], ["vedere", 0.8, 1.5]] as const;
  const timing = {
    apiVersion: "studio.video/v1alpha1", kind: "WordTiming", take: { id: "line" },
    audio: { path: "assets/takes/line.wav", hash: sha(audio), durationSeconds: 2 },
    text: "Mi porti a vedere", language: "it",
    alignment: { provider: "qwen-local", method: "forced", createdAt: "2026-12-02T10:00:00.000Z" },
    words: words.map(([text, start, end]) => ({ text, start, end })),
    energy: { rate: 30, values: Array.from({ length: 61 }, (_, i) => (i / 30 > 0.1 && i / 30 < 1.5 ? 0.7 : 0)) },
  };
  const timingText = JSON.stringify(timing, null, 2);
  if (options.aligned !== false) writeFileSync(join(dir, "artifacts", "timing", "line.json"), timingText);
  const takes = {
    apiVersion: "studio.video/v1alpha1", kind: "NarrationTakes",
    takes: [{
      id: "line", role: "apprentice", language: "it", text: "Mi porti a vedere",
      audio: { path: "assets/takes/line.wav", hash: options.recordedAgain ? sha("another voice") : sha(audio), durationSeconds: 2 },
      voice: { provider: "qwen3-tts-local" },
      ...(options.aligned !== false ? { timing: { path: "artifacts/timing/line.json", hash: sha(timingText) } } : {}),
    }],
    units: [{ id: "u", sequence: [{ take: "line" }] }],
  };
  writeFileSync(join(dir, "artifacts", "narration", "takes.json"), JSON.stringify(takes, null, 2));
}

describe("pva_face_timeline", () => {
  let root: string;
  let dir: string;
  let tool: Tool;
  const saved = process.env.AVG_LIBRARY_ROOT;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pva-face-"));
    dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
    mkdirSync(dir, { recursive: true });
    process.env.AVG_LIBRARY_ROOT = root;
    const tools: Tool[] = [];
    registerFaceTools({ registerTool: (one: Tool) => tools.push(one) } as never);
    tool = tools.find((one) => one.name === "pva_face_timeline")!;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = saved;
  });

  const make = (params: Record<string, unknown> = {}) => tool.execute("call", { ...REF, take: "line", ...params }, undefined, undefined);

  it("makes an aligned take's face, valid and bound to its audio, and says what it made", async () => {
    take(dir);
    const result = await make({ feels: "happy@0:0.8,asking@0.8", looks: "camera@0,up-left@1.6", offset: 0.5, fps: 24 });
    const written = JSON.parse(readFileSync(join(dir, "artifacts", "face", "line.face.json"), "utf8"));
    expect(validateFaceTimeline(written, { audioHash: written.sources[0].audioSha256 })).toEqual([]);
    expect(written).toMatchObject({ kind: "FaceTimeline", role: "apprentice", duration: 2.5, made: { by: "pva_face_timeline", rules: "it-g2p@1", fps: 24 } });
    expect(written.sources[0]).toMatchObject({ take: "line", timing: "artifacts/timing/line.json", offset: 0.5 });
    expect(written.expressions.map((e: { name: string }) => e.name)).toEqual(["happy", "asking"]);
    const text = result.content[0]!.text;
    expect(text).toContain("artifacts/face/line.face.json");
    expect(text).toMatch(/m b p: 2/);
    expect(result.details.path).toBe(join(dir, "artifacts", "face", "line.face.json"));
  });

  it("does not write the face through a link that leaves the episode, dangling or not (#280)", async () => {
    take(dir);
    const outside = mkdtempSync(join(tmpdir(), "pva-face-out-"));
    try {
      mkdirSync(join(dir, "artifacts", "face"), { recursive: true });
      symlinkSync(join(outside, "stolen.json"), join(dir, "artifacts", "face", "line.face.json"));
      await expect(make()).rejects.toThrow(/outside|link/i);
      expect(existsSync(join(outside, "stolen.json"))).toBe(false);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it("moves the mouth with what was said where it differs from what is written", async () => {
    take(dir);
    const timingPath = join(dir, "artifacts", "timing", "line.json");
    const timing = JSON.parse(readFileSync(timingPath, "utf8"));
    timing.words[3] = { ...timing.words[3], text: "2026", spoken: "duemilaventisei" };
    timing.text = "Mi porti a 2026";
    const text = JSON.stringify(timing, null, 2);
    writeFileSync(timingPath, text);
    const takesPath = join(dir, "artifacts", "narration", "takes.json");
    const takes = JSON.parse(readFileSync(takesPath, "utf8"));
    takes.takes[0].timing.hash = sha(text);
    takes.takes[0].text = "Mi porti a 2026";
    writeFileSync(takesPath, JSON.stringify(takes, null, 2));
    await make();
    const written = JSON.parse(readFileSync(join(dir, "artifacts", "face", "line.face.json"), "utf8"));
    const said = written.visemes.filter((v: { word?: string }) => v.word === "duemilaventisei");
    expect(said.length).toBeGreaterThan(4);
    expect(said.some((v: { v: string }) => v.v === "A")).toBe(true);
  });

  it("refuses a take that has not been aligned, and says how to align it", async () => {
    take(dir, { aligned: false });
    await expect(make()).rejects.toThrow(/take "line" has no timing: align it first \(pva_align_take\)/);
  });

  it("refuses a take recorded again since its timing was made", async () => {
    take(dir, { recordedAgain: true });
    await expect(make()).rejects.toThrow(/the timing of take "line" was made for another recording: align it again \(pva_align_take\)/);
  });

  it("names the feelings there are when it is given one that is not", async () => {
    take(dir);
    await expect(make({ feels: "puzzled" })).rejects.toThrow(/no feeling named "puzzled": the faces know neutral, happy, sad, angry, surprised, asking/);
  });

  it("knows the same feelings as the contract", () => {
    expect([...EXPRESSIONS]).toEqual([...FACE_EXPRESSIONS]);
  });
});

// A Blender that writes what face-make.py writes: the face, its images, its sheet and its report.
const FAKE_BLENDER = `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('Blender 5.2.1 LTS'); process.exit(0); }
const cfg = JSON.parse(readFileSync(process.argv.at(-1), 'utf8'));
const held = readFileSync(cfg.path, 'utf8');
if (held.includes('NO HEAD')) { console.log('RuntimeError: no head bone found in the rig: no head to draw a face on'); process.exit(1); }
const plain = held.includes('plain');
mkdirSync(join(cfg.outputDir, 'face'));
writeFileSync(join(cfg.outputDir, 'face', 'face.json'), JSON.stringify({ format: 'face-layer/1', found: plain ? 'proportions' : 'painted', rigSha256: cfg.rigSha256, landmarks: cfg.landmarks }));
for (const file of ['base.png', 'masks.png', 'landmark.png']) writeFileSync(join(cfg.outputDir, 'face', file), 'png');
writeFileSync(join(cfg.outputDir, 'sheet.png'), 'the sheet');
writeFileSync(join(cfg.outputDir, 'sheet.json'), JSON.stringify({
  found: plain ? 'proportions' : 'painted', rigSha256: cfg.rigSha256, faces: cfg.faces, layer: cfg.layer, face: 'face', sheet: 'sheet.png', cells: cfg.cells.length,
  mouths: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'X'], expressions: ['neutral', 'happy', 'sad', 'angry', 'surprised', 'asking'], coverage: {},
  anisotropy: [], holdsTo: 60, reliefResidual: 0.21,
  measured: { eyeDistanceOverHeadWidth: 0.36, eyeHeightDifferenceOverHeadHeight: 0.002, spill: 0.004, brows: { found: 1, mirrored: 1 } },
  flattened: { mouth: { vertices: 40 } },
  notes: plain ? ['no painted eyes were found: the face is placed by a toy\\'s proportions; look at the sheet, and give \`landmarks\` if it is wrong'] : [],
}));
`;

describe("pva_make_face", () => {
  let root: string;
  let dir: string;
  let tool: Tool;
  const saved = { library: process.env.AVG_LIBRARY_ROOT, blender: process.env.BLENDER_BIN };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pva-make-face-"));
    dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
    mkdirSync(join(dir, "assets", "models"), { recursive: true });
    writeFileSync(join(dir, "assets", "models", "guide.glb"), "the rig, a face painted on it");
    writeFileSync(join(dir, "assets", "models", "blank.glb"), "the rig, plain");
    writeFileSync(join(root, "blender.mjs"), FAKE_BLENDER);
    chmodSync(join(root, "blender.mjs"), 0o755);
    process.env.AVG_LIBRARY_ROOT = root;
    process.env.BLENDER_BIN = join(root, "blender.mjs");
    const tools: Tool[] = [];
    registerFaceTools({ registerTool: (one: Tool) => tools.push(one) } as never);
    tool = tools.find((one) => one.name === "pva_make_face")!;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of [["AVG_LIBRARY_ROOT", saved.library], ["BLENDER_BIN", saved.blender]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const make = (params: Record<string, unknown>) => tool.execute("call", { ...REF, machine: "local", ...params }, undefined, undefined);

  it("finds a rig's face, keeps it with its sheet in the episode, and says what to look at", async () => {
    const result = await make({ rigPath: "assets/models/guide.glb" });
    const kept = join(dir, "artifacts", "face", "guide");
    expect(readdirSync(kept).sort()).toEqual(["base.png", "face.json", "landmark.png", "masks.png", "sheet.json", "sheet.png"]);
    expect(JSON.parse(readFileSync(join(kept, "sheet.json"), "utf8")).rigSha256).toBe(createHash("sha256").update("the rig, a face painted on it").digest("hex"));
    const text = result.content[0]!.text;
    expect(text).toContain("found where it was painted");
    expect(text).toContain("artifacts/face/guide/sheet.png");
    expect(text).toMatch(/one brow found, the other mirrored/);
    expect(text).toMatch(/holds to 60°/);
    expect(result.details.faceDir).toBe(kept);
  });

  it("makes it again beside the first, and says plainly when nothing painted was found", async () => {
    await make({ rigPath: "assets/models/guide.glb" });
    await make({ rigPath: "assets/models/guide.glb", landmarks: { eyes: [[0.3, 0.45], [0.7, 0.45]] } });
    expect(readdirSync(join(dir, "artifacts", "face")).sort()).toEqual(["guide", "guide-2"]);
    const plain = await make({ rigPath: "assets/models/blank.glb" });
    expect(plain.content[0]!.text).toMatch(/placed by a toy's proportions/);
  });

  it("says of a film's role whose cast it is of, and keeps it with the sheet (issue 429)", async () => {
    mkdirSync(join(root, "sample-film", "scenes", "010-shore", "shots", "0100"), { recursive: true });
    writeFileSync(join(root, "sample-film", "film.yaml"), "title: A film\n");
    createCharacter(root, ["sample-film"], { id: "keeper", name: "The Keeper" });
    const released = join(root, "sample-film", "characters", "keeper", "forms", "rig", "v1");
    mkdirSync(released, { recursive: true });
    writeFileSync(join(released, "rig.glb"), "the rig, a face painted on it");
    updateCharacter(root, ["sample-film"], "keeper", { form: { id: "rig", medium: "rig-3d" } });
    releaseForm(root, ["sample-film"], "keeper", { form: "rig", release: "v1", entry: "rig.glb" });
    await castRole(root, { film: "sample-film" }, { role: "host", character: "keeper" });
    const result = await make({ channel: "sample-film", series: "010-shore", episode: "0100", role: "host" });
    expect(result.content[0]!.text).toContain('the role host, of the film\'s cast (sample-film): keeper as "rig" v1');
    const sheet = JSON.parse(readFileSync(join(root, "sample-film/scenes/010-shore/shots/0100/artifacts/face/host/sheet.json"), "utf8"));
    expect(sheet.cast).toMatchObject({ role: "host", castIn: "sample-film" });
  });

  it("says what Blender found wrong", async () => {
    writeFileSync(join(dir, "assets", "models", "stone.glb"), "NO HEAD");
    await expect(make({ rigPath: "assets/models/stone.glb" })).rejects.toThrow(/no head bone found in the rig/);
  });
});
