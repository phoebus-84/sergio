// ---------------------------------------------------------------------------
// pva_rig_shot: a rigged character filmed, and what the tool keeps and says
// ---------------------------------------------------------------------------
// The real tool against a Blender and an FFmpeg that are scripts: they write
// what the real ones write, so the paths, the clip chosen, the file kept in
// assets/video and the words are tested without a 3D program. The script
// that films is tested with the real ones in packages/blender (test:live).
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { castRole, createCharacter, ownerDir, releaseForm, updateCharacter, type Owner } from "@studio/cast";
import { registerRigShotTools } from "../src/rig-shot-tools.js";
import { writeFace, writeTake } from "./fixtures/face-episode.js";

const REF = { channel: "sample-channel", series: "sample-series", episode: "ep" };

interface Tool {
  name: string;
  description: string;
  execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }>;
}

// The file it is given says what it holds: a clip of some length, that travels or not.
const FAKE_BLENDER = `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('Blender 5.2.1 LTS'); process.exit(0); }
const cfg = JSON.parse(readFileSync(process.argv.at(-1), 'utf8'));
const held = readFileSync(cfg.path, 'utf8');
if (held.includes('NO SKELETON')) { console.log('RuntimeError: the file has no skeleton: there is no character to film'); process.exit(1); }
const clip = held.startsWith('clip') ? { seconds: 1, travel: held.includes('travels') ? 2.5 : 0 } : null;
const seconds = cfg.seconds ?? (clip ? clip.seconds * cfg.loops : 2);
const frames = Math.round(seconds * cfg.fps);
mkdirSync(join(cfg.outputDir, 'frames'));
for (const frame of [1, frames]) writeFileSync(join(cfg.outputDir, 'frames', String(frame).padStart(6, '0') + '.png'), 'png');
writeFileSync(join(cfg.outputDir, 'shot.json'), JSON.stringify({ frames, fps: cfg.fps, seconds, width: cfg.width, height: cfg.height,
  action: clip ? 'Armature|walk' : null, clipSeconds: clip ? clip.seconds : 0, camera: cfg.camera, framing: cfg.framing, follow: cfg.follow,
  travel: clip ? clip.travel : 0, body: { tall: 1, wide: 0.6 }, engine: 'BLENDER_EEVEE', blender: '5.2.1 LTS',
  ...(cfg.face ? { face: { areas: Array.from({ length: frames }, (_, i) => (cfg.face.frames?.[i]?.mouth.open ?? 0) > 0.1 ? 40 : 0),
    turned: Array.from({ length: frames }, () => (cfg.camera === 'side' ? 85 : 5)), flattened: {}, notes: [] } } : {}) }));
`;
const FAKE_FFMPEG = `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
writeFileSync(process.argv.at(-1), 'a film of ' + process.argv[process.argv.indexOf('-frames:v') + 1] + ' frames');
`;

describe("pva_rig_shot", () => {
  let root: string;
  let dir: string;
  let tool: Tool;
  const saved = { library: process.env.AVG_LIBRARY_ROOT, blender: process.env.BLENDER_BIN, ffmpeg: process.env.FFMPEG_PATH };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pva-rig-shot-"));
    dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
    mkdirSync(join(dir, "assets", "models"), { recursive: true });
    writeFileSync(join(dir, "assets", "models", "guide.glb"), "the rig, at rest");
    writeFileSync(join(dir, "assets", "models", "guide.clip.walking.glb"), "clip: a walk on the spot");
    writeFileSync(join(dir, "assets", "models", "guide.clip.big-jump.glb"), "clip: a jump that travels");
    for (const [name, body] of [["blender.mjs", FAKE_BLENDER], ["ffmpeg.mjs", FAKE_FFMPEG]] as const) {
      writeFileSync(join(root, name), body);
      chmodSync(join(root, name), 0o755);
    }
    process.env.AVG_LIBRARY_ROOT = root;
    process.env.BLENDER_BIN = join(root, "blender.mjs");
    process.env.FFMPEG_PATH = join(root, "ffmpeg.mjs");
    const tools: Tool[] = [];
    registerRigShotTools({ registerTool: (one: Tool) => tools.push(one) } as never);
    tool = tools[0]!;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of [["AVG_LIBRARY_ROOT", saved.library], ["BLENDER_BIN", saved.blender], ["FFMPEG_PATH", saved.ffmpeg]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const film = (params: Record<string, unknown> = {}) => tool.execute("call", { ...REF, shotId: "guide-walks", rigPath: "assets/models/guide.glb", ...params }, undefined, undefined);
  const video = (name: string) => join(dir, "assets", "video", name);

  it("is one tool, and says it is local and free", () => {
    expect(tool.name).toBe("pva_rig_shot");
    expect(tool.description).toContain("Local (Blender and FFmpeg), free");
  });

  it("films one of the rig's clips and keeps the film where generated clips are kept", async () => {
    const result = await film({ clip: "walking", loops: 3 });
    expect(readdirSync(join(dir, "assets", "video")).sort()).toEqual(["guide-walks.mp4", "guide-walks.provenance.json"]);
    expect(readFileSync(video("guide-walks.mp4"), "utf8")).toBe("a film of 72 frames");
    expect(result.content[0]!.text.split("\n")).toEqual([
      "✅ assets/video/guide-walks.mp4 — 3s, 1280×720 at 24 fps, 0.0MB, no sound",
      "   three-quarter, full; the clip walking (1s) played on the spot",
      "   look at it before it is used (pva_inspect_media): a body that leaves the frame, a hand through the head, a floor it sinks into are seen, not measured",
    ]);
    const provenance = JSON.parse(readFileSync(video("guide-walks.provenance.json"), "utf8"));
    expect(provenance).toMatchObject({
      version: 1, tool: "pva_rig_shot", file: "guide-walks.mp4", rig: "assets/models/guide.glb", clip: "walking", clipFile: "assets/models/guide.clip.walking.glb",
      settings: { camera: "three-quarter", framing: "full", loops: 3, width: 1280, height: 720, fps: 24, ground: true }, frames: 72, seconds: 3,
    });
    for (const key of ["sha256", "rigSha256", "clipSha256"]) expect(provenance[key]).toMatch(/^[0-9a-f]{64}$/);
    expect(result.details).toMatchObject({ outputPath: video("guide-walks.mp4") });
  });

  it("films the character at rest when no clip is named, in the frame asked for", async () => {
    const result = await film({ camera: "front", framing: "close", width: 1080, height: 1920, fps: 30, background: "#f2e9d8", ground: false });
    const lines = result.content[0]!.text.split("\n");
    expect(lines[0]).toBe("✅ assets/video/guide-walks.mp4 — 2s, 1080×1920 at 30 fps, 0.0MB, no sound");
    expect(lines[1]).toBe("   front, close; the character at rest: name a `clip` to see it move");
    expect(JSON.parse(readFileSync(video("guide-walks.provenance.json"), "utf8"))).not.toHaveProperty("clip");
  });

  it("says when a clip that travels is played more than once, and whether the camera went with it", async () => {
    const once = (await film({ clip: "big-jump" })).content[0]!.text.split("\n");
    expect(once[1]).toBe("   three-quarter, full; the clip big-jump (1s) played travelling 2.5 of its height, the camera with it");
    expect(once).toHaveLength(3);
    const twice = (await film({ clip: "big-jump", loops: 2, follow: false, overwrite: true })).content[0]!.text.split("\n");
    expect(twice[1]).toBe("   three-quarter, full; the clip big-jump (1s) played travelling 2.5 of its height, past a camera that stays");
    expect(twice[2]).toBe("   ⚠️ the clip travels and is played more than once: the body jumps back each time it repeats");
  });

  it("does not film over a shot unless told to, and refuses what it cannot film before Blender is started", async () => {
    await film({ clip: "walking" });
    await expect(film({ clip: "walking" })).rejects.toThrow("assets/video/guide-walks.mp4 already exists: pick another shotId, or pass overwrite: true");
    await expect(film({ shotId: "bad name" })).rejects.toThrow("shotId must contain only letters");
    await expect(film({ shotId: "b", rigPath: "assets/models/none.glb" })).rejects.toThrow("Rig not found: assets/models/none.glb");
    await expect(film({ shotId: "b", clip: "running" })).rejects.toThrow("the rig has no clip named running: assets/models/guide.clip.running.glb is not there");
    await expect(film({ shotId: "b", clip: "../x" })).rejects.toThrow("clip is the name of one of the rig's clips");
    await expect(film({ shotId: "b", width: 1281 })).rejects.toThrow("width is an even number of pixels");
    await expect(film({ shotId: "b", background: "beige" })).rejects.toThrow("background is a colour as #rrggbb");
    writeFileSync(join(dir, "assets", "models", "guide.glb"), "NO SKELETON");
    await expect(film({ shotId: "b" })).rejects.toThrow("the file has no skeleton: there is no character to film");
    expect(existsSync(video("b.mp4"))).toBe(false);
    expect(readdirSync(join(dir, "assets", "video")).sort()).toEqual(["guide-walks.mp4", "guide-walks.provenance.json"]);
  });
  describe("a role of the series' cast", () => {
    const production = { channel: REF.channel, series: REF.series };
    let released: string;

    // A rig released as pva_release_model leaves one: its entry, its clips, and form.json to say which is which.
    beforeEach(async () => {
      createCharacter(root, [REF.channel], { id: "guide", name: "The Guide" });
      released = join(root, REF.channel, "characters", "guide", "forms", "rig", "v1");
      mkdirSync(join(released, "clips"), { recursive: true });
      writeFileSync(join(released, "rig.glb"), "the released rig, at rest");
      writeFileSync(join(released, "clips", "walking.glb"), "clip: a walk on the spot, as released");
      writeFileSync(join(released, "form.json"), JSON.stringify({ version: 1, entry: "rig.glb", clips: [{ name: "walking", file: "clips/walking.glb" }] }));
      updateCharacter(root, [REF.channel], "guide", { form: { id: "rig", medium: "rig-3d", can: { actions: ["walking"] } } });
      releaseForm(root, [REF.channel], "guide", { form: "rig", release: "v1", entry: "rig.glb" });
      await castRole(root, production, { role: "host", character: "guide" });
    });

    const filmRole = (params: Record<string, unknown> = {}) => tool.execute("call", { ...REF, shotId: "host-walks", role: "host", ...params }, undefined, undefined);

    it("films the release the role pins, and keeps who played it", async () => {
      const result = await filmRole({ clip: "walking" });
      expect(result.content[0]!.text.split("\n")).toEqual([
        "✅ assets/video/host-walks.mp4 — 1s, 1280×720 at 24 fps, 0.0MB, no sound",
        '   the role host: guide as "rig" v1, as released',
        "   three-quarter, full; the clip walking (1s) played on the spot",
        "   look at it before it is used (pva_inspect_media): a body that leaves the frame, a hand through the head, a floor it sinks into are seen, not measured",
      ]);
      const provenance = JSON.parse(readFileSync(video("host-walks.provenance.json"), "utf8"));
      expect(provenance).toMatchObject({
        cast: { role: "host", character: "guide", form: "rig", release: "v1" },
        rig: "sample-channel/characters/guide/forms/rig/v1/rig.glb", clip: "walking", clipFile: "sample-channel/characters/guide/forms/rig/v1/clips/walking.glb",
      });
      expect(provenance.cast.treeSha256).toMatch(/^[0-9a-f]{64}$/);
      // At rest when no action is named.
      expect((await filmRole({ shotId: "host-stands" })).content[0]!.text).toContain("the character at rest");
    });

    it("refuses a role it cannot film, before Blender is started", async () => {
      await expect(film({ role: "host" })).rejects.toThrow("say which character is filmed: a rig of the episode (rigPath) or a role of the series' cast (role), one or the other");
      await expect(tool.execute("call", { ...REF, shotId: "b" }, undefined, undefined)).rejects.toThrow("say which character is filmed");
      await expect(filmRole({ role: "villain" })).rejects.toThrow('sample-channel/sample-series has no role "villain" in its cast: give the role to a character with pva_cast');
      await expect(filmRole({ clip: "running" })).rejects.toThrow('the role "host" has no action named running: its form can walking');
      await expect(filmRole({ faces: "+x" })).rejects.toThrow("a released rig faces +z: leave `faces` out");
      // A character on paper, and one whose form is not a rig.
      createCharacter(root, [REF.channel], { id: "narrator", name: "The Narrator" });
      await castRole(root, production, { role: "voice", character: "narrator" });
      await expect(filmRole({ role: "voice" })).rejects.toThrow('the role "voice" cannot be filmed: The Narrator has no form yet');
      // What was released was edited afterwards: it is not filmed.
      writeFileSync(join(released, "clips", "walking.glb"), "clip: another walk");
      await expect(filmRole({ clip: "walking" })).rejects.toThrow('the files of "rig" v1 are not what was released: the role "host" is not filmed from them');
      expect(existsSync(join(dir, "assets", "video"))).toBe(false);
    });
  });

  // A film's shot: the scene's cast, then the film's (issue 429).
  describe("a role cast in a film", () => {
    const FILM = "sample-film";
    const SCENE = { channel: FILM, series: "010-shore" };

    /** A character of an owner, with a rig released once and one clip. */
    const release = (owner: Owner, id: string, name: string) => {
      createCharacter(root, owner, { id, name });
      const folder = join(ownerDir(root, owner), "characters", id, "forms", "rig", "v1");
      mkdirSync(join(folder, "clips"), { recursive: true });
      writeFileSync(join(folder, "rig.glb"), `the rig of ${name}`);
      writeFileSync(join(folder, "clips", "walking.glb"), "clip: a walk on the spot");
      writeFileSync(join(folder, "form.json"), JSON.stringify({ version: 1, entry: "rig.glb", clips: [{ name: "walking", file: "clips/walking.glb" }] }));
      updateCharacter(root, owner, id, { form: { id: "rig", medium: "rig-3d", can: { actions: ["walking"] } } });
      releaseForm(root, owner, id, { form: "rig", release: "v1", entry: "rig.glb" });
    };

    beforeEach(async () => {
      mkdirSync(join(root, FILM, "scenes", SCENE.series, "shots", "0100"), { recursive: true });
      writeFileSync(join(root, FILM, "film.yaml"), "title: A film\n");
      release([FILM], "keeper", "The Keeper");
      await castRole(root, { film: FILM }, { role: "host", character: "keeper" });
    });

    const shoot = (params: Record<string, unknown> = {}) => tool.execute("call", { ...SCENE, episode: "0100", shotId: "host-walks", role: "host", clip: "walking", ...params }, undefined, undefined);
    const kept = (...unit: string[]) => JSON.parse(readFileSync(join(root, FILM, ...unit, "assets", "video", "host-walks.provenance.json"), "utf8"));

    it("is filmed in a shot of a scene that has no cast, and the answer says it is the film's", async () => {
      expect((await shoot()).content[0]!.text).toContain('   the role host, of the film\'s cast (sample-film): keeper as "rig" v1, as released');
      expect(kept("scenes", SCENE.series, "shots", "0100").cast).toMatchObject({ role: "host", character: "keeper", castIn: "sample-film" });
    });

    it("is the scene's when the scene casts it too, and the answer says so", async () => {
      release([FILM, SCENE.series], "keeper", "The Keeper When Young");
      await castRole(root, SCENE, { role: "host", character: "keeper" });
      expect((await shoot()).content[0]!.text).toContain('   the role host, of the scene\'s cast (sample-film/010-shore): keeper as "rig" v1, as released');
      expect(kept("scenes", SCENE.series, "shots", "0100")).toMatchObject({ cast: { castIn: "sample-film/010-shore" }, rig: `${FILM}/scenes/010-shore/characters/keeper/forms/rig/v1/rig.glb` });
    });

    it("keeps the film's character when the scene has another of that name and does not cast the role", async () => {
      release([FILM, SCENE.series], "keeper", "Another Keeper");
      await shoot();
      expect(kept("scenes", SCENE.series, "shots", "0100").rig).toBe(`${FILM}/characters/keeper/forms/rig/v1/rig.glb`);
    });

    it("is filmed for the scene itself, and for the film itself", async () => {
      await shoot({ episode: "_" });
      expect(kept("scenes", SCENE.series).cast.castIn).toBe(FILM);
      await shoot({ series: "_", episode: "_" });
      expect(kept().cast.castIn).toBe(FILM);
    });

    it("in neither cast, is refused naming both and how to cast it", async () => {
      await expect(shoot({ role: "villain" })).rejects.toThrow(
        'there is no role "villain" in the cast of the scene sample-film/010-shore, nor in that of the film sample-film: give the role to a character with pva_cast { film: "sample-film", role: "villain", character }, or for this scene alone with pva_cast { channel: "sample-film", series: "010-shore", role: "villain", character }',
      );
      await expect(shoot({ series: "_", episode: "_", role: "villain" })).rejects.toThrow(
        'there is no role "villain" in the cast of the film sample-film: give the role to a character with pva_cast { film: "sample-film", role: "villain", character }',
      );
    });

    it("is not taken from the film when the scene casts it in a file that is a link to a place that is away", async () => {
      release([FILM], "owl", "The Owl");
      await castRole(root, SCENE, { role: "host", character: "owl" });
      const scene = join(root, FILM, "scenes", SCENE.series, "cast.yaml");
      rmSync(scene);
      symlinkSync(join(root, "a-disk-that-is-away", "cast.yaml"), scene);
      await expect(shoot()).rejects.toThrow("the cast of sample-film/010-shore cannot be read: $ cast.yaml is a link that leads to nothing");
      expect(existsSync(join(root, FILM, "scenes", SCENE.series, "shots", "0100", "assets"))).toBe(false);
    });

    it("is not taken from the film while the scene's cast cannot be read, and is the scene's though the film's cannot", async () => {
      await castRole(root, SCENE, { role: "guest", character: "keeper" });
      const scene = join(root, FILM, "scenes", SCENE.series, "cast.yaml");
      const whole = readFileSync(scene, "utf8");
      writeFileSync(scene, "roles: [");
      await expect(shoot()).rejects.toThrow("the cast of sample-film/010-shore cannot be read");
      writeFileSync(scene, whole);
      writeFileSync(join(root, FILM, "cast.yaml"), "roles: [");
      await expect(shoot()).rejects.toThrow("the cast of sample-film cannot be read");
      expect((await shoot({ role: "guest" })).content[0]!.text).toContain("the role guest, of the scene's cast");
    });
  });

  it("rents no machine for a shot whose speech FFmpeg could not lay here", async () => {
    writeTake(dir);
    const face = writeFace(dir, "guide", "the rig, at rest");
    // A rented machine, whose operator has not been asked yet: the first thing that would be.
    mkdirSync(join(root, ".render"), { recursive: true });
    writeFileSync(join(root, ".render", "machines.json"), JSON.stringify({ machines: { "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1, graphics: true }, roles: { blender: {} } } } }));
    process.env.FFMPEG_PATH = join(root, "no-ffmpeg");
    await expect(film({ says: "line", face, machine: "cloud-gpu" })).rejects.toThrow(/a shot's speech is laid with FFmpeg, and it was not found.*Nothing was reserved or spent/);
    expect((await film({ face, machine: "cloud-gpu", seconds: 1 })).content[0]!.text).toMatch(/Nothing was reserved or started/);
  });

  it("films a rig saying a take with the face made on it: as long as the line, its sound kept beside it, its mouth measured", async () => {
    writeTake(dir);
    const face = writeFace(dir, "guide", "the rig, at rest");
    const result = await film({ says: "line", face, feels: "happy@0" });
    expect(readdirSync(join(dir, "assets", "video")).sort()).toEqual(["guide-walks.mp4", "guide-walks.provenance.json", "guide-walks.speech.wav"]);
    const kept = JSON.parse(readFileSync(video("guide-walks.provenance.json"), "utf8"));
    expect(kept.seconds).toBe(2);
    // The shot's own timeline, by hash: one made for another use is not replaced.
    expect(kept.face).toMatchObject({ dir: face, says: "line", timeline: "artifacts/face/guide-walks.line.face.json" });
    expect(kept.face.timelineSha256).toBe(createHash("sha256").update(readFileSync(join(dir, kept.face.timeline))).digest("hex"));
    expect(existsSync(join(dir, "artifacts", "face", "line.face.json"))).toBe(false);
    const text = result.content[0]!.text;
    expect(text).toMatch(/the line "line": the mouth followed the voice/);
    expect(text).toMatch(/m b p shut \d\/2/);
    expect(text).toContain("assets/video/guide-walks.speech.wav");
  });

  it("warns of a line said with the face turned further from the camera than it holds", async () => {
    writeTake(dir);
    const face = writeFace(dir, "guide", "the rig, at rest");
    expect((await film({ says: "line", face })).content[0]!.text).not.toMatch(/turned up to/);
    const side = await film({ says: "line", face, camera: "side", shotId: "guide-side" });
    expect(side.content[0]!.text).toMatch(/⚠️ it said "line" turned up to 85° from the camera: its face holds to 60°/);
  });

  it("refuses a face made on another rig", async () => {
    writeTake(dir);
    const face = writeFace(dir, "other", "another rig");
    await expect(film({ says: "line", face })).rejects.toThrow(/artifacts\/face\/other was made on another rig: make the face on this one \(pva_make_face\)/);
  });

  it("refuses a look that is no direction, and names the ones there are, before Blender is started", async () => {
    writeTake(dir);
    const face = writeFace(dir, "guide", "the rig, at rest");
    const directions = /looks is one of: camera, left, right, up, down, up-left, up-right, down-left, down-right: "camrea" is none of them/;
    await expect(film({ face, looks: "camrea" })).rejects.toThrow(directions);
    await expect(film({ says: "line", face, looks: "camrea" })).rejects.toThrow(directions);
    expect(existsSync(join(dir, "assets", "video"))).toBe(false);
    expect(existsSync(join(dir, "artifacts", "face", "guide-walks.line.face.json"))).toBe(false);
  });

  it("refuses a line for a rig with no face, and says how to give it one", async () => {
    writeTake(dir);
    await expect(film({ says: "line" })).rejects.toThrow(/has no face to say it with: make one \(pva_make_face\)/);
  });
});
