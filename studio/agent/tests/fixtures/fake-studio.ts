// Fakes for every provider and program the making tools reach, in one place:
// a fetch that is fal, a ComfyUI server, the voice worker and World Labs, and
// programs that write what they are asked. What each makes says which take it
// is (`next`), so that a tool run again makes another file. Nothing leaves the
// machine and nothing is spent.

import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAtlas } from "@av/worldlabs-atlas";
import { SMPL, about, clipOn } from "./walker.js";
import { BIPED, rigGlb } from "./rig-glb.js";

export const COMFY = "http://comfy.test:8188";
export const VOICES = "http://voices.test";

/** The motion file the fakes give and read: what clip-sample.py would find in it. */
export const motion = (take: number) => JSON.stringify({
  ...clipOn(SMPL, 31, { R_Shoulder: Array.from({ length: 31 }, (_, f) => about("z", -f * (3 + (take % 5) / 10))) }), action: "Wave", actions: ["Wave"],
});

/** A Blender that answers each of the workers' scripts with what it would have written, and nothing in it. */
export const FAKE_BLENDER = `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
if (process.argv.includes('--version')) { console.log('Blender 4.5.1'); process.exit(0); }
const script = basename(process.argv[process.argv.indexOf('--python') + 1]);
const cfg = JSON.parse(readFileSync(process.argv.at(-1), 'utf8'));
const take = process.env.FAKE_TAKE;
const out = (name, body) => writeFileSync(join(cfg.outputDir, name), typeof body === 'string' ? body : JSON.stringify(body));
if (process.env.FAKE_BLENDER_FAILS) { out('half.png', 'half'); console.log('RuntimeError: out of memory'); process.exit(1); }
const frames = (n) => { mkdirSync(join(cfg.outputDir, 'frames')); for (let f = 1; f <= n; f++) out('frames/' + String(f).padStart(6, '0') + '.png', 'frame ' + f + ' of take ' + take); };
if (script === 'clip-sample.py') out('clip.json', readFileSync(cfg.path, 'utf8'));
else if (script === 'worker.py') {
  out('scene.blend', 'BLENDER ' + take); out('scene-info.json', { objects: 1 });
  if (cfg.mode === 'preview') out('preview.png', 'preview ' + take);
  if (cfg.mode === 'animation') frames(cfg.settings.frameEnd);
} else if (script === 'rig-sheet.py') {
  const layout = (columns, rows) => ({ columns, rows, width: columns * cfg.tile, height: rows * cfg.tile });
  const clips = cfg.clips.map((clip) => ({ name: clip.name, from: 'file', action: clip.name, seconds: 1, travel: 0, strained: 0, torn: 0, sheet: 'clip.' + clip.name + '.png', ...layout(cfg.clipFrames, 2) }));
  out('poses.png', 'poses ' + take);
  for (const clip of clips) out(clip.sheet, 'clip ' + clip.name + ' ' + take);
  out('sheet.json', { rig: { bones: 24, vertices: 100, edges: 200, size: [1, 1, 1], skeleton: 'biped', roles: {} }, bones: [{ name: 'Root', parent: null, at: [0, 0, 0] }],
    views: ['front', 'three-quarter', 'side'], poses: { sheet: 'poses.png', ...layout(1, 3), list: [{ name: 'rest', turns: [], strained: 0, torn: 0 }] }, clips, actionsInside: [], notes: [] });
} else if (script === 'face-make.py') {
  mkdirSync(join(cfg.outputDir, 'face'));
  out('face/face.json', { format: 'face-layer/1', found: 'painted', take });
  for (const file of ['base.png', 'masks.png', 'landmark.png']) out('face/' + file, file + take);
  out('sheet.png', 'sheet ' + take);
  out('sheet.json', { found: 'painted', rigSha256: cfg.rigSha256, faces: cfg.faces, layer: cfg.layer, face: 'face', sheet: 'sheet.png', cells: cfg.cells.length, mouths: ['A'], expressions: ['neutral'], coverage: {},
    anisotropy: [], holdsTo: 60, reliefResidual: 0.1, measured: { eyeDistanceOverHeadWidth: 0.36, eyeHeightDifferenceOverHeadHeight: 0, spill: 0, brows: { found: 1, mirrored: 1 } }, flattened: { mouth: { vertices: 40 } }, notes: [] });
} else if (script === 'rig-shot.py') {
  const n = Math.round((cfg.seconds ?? 1) * cfg.fps); frames(n);
  out('shot.json', { frames: n, fps: cfg.fps, seconds: n / cfg.fps, width: cfg.width, height: cfg.height, action: null, clipSeconds: 0, camera: cfg.camera, framing: cfg.framing, follow: cfg.follow, travel: 0,
    body: { tall: 1, wide: 0.6 }, engine: 'BLENDER_EEVEE', blender: '4.5.1', ...(cfg.face ? { face: { areas: Array(n).fill(0), turned: Array(n).fill(5), flattened: {}, notes: [] } } : {}) });
} else if (script === 'stage-shot.py') {
  const fps = cfg.fps ?? 24; const n = Math.round((cfg.seconds ?? 1) * fps); frames(n);
  out('shot.json', { frames: n, fps, seconds: n / fps, width: cfg.width, height: cfg.height, set: false, marks: [], camera: cfg.camera, tooClose: [], notes: [], engine: 'BLENDER_EEVEE', blender: '4.5.1',
    players: cfg.players.map((player) => ({ name: player.name, skeleton: true, at: [0, 0, 0], turn: 0, tall: 1.2, does: player.does.map(() => ({ from: 0, seconds: 1 })), ends: 1, travel: 0, inFrame: 1, hidden: 0,
      ...(player.face ? { face: { areas: Array(n).fill(0), says: [], head: { yaw: 0, pitch: 0 }, turned: Array(n).fill(5), flattened: {}, notes: [] } } : {}) })) });
} else { console.log('no fake of ' + script); process.exit(9); }
`;

/**
 * The one FFmpeg every tool starts. The frames of the fake Blender and the
 * lines of its shots are no pictures and no sound: of those it writes the file
 * it is asked for. For the rest it is the machine's own, where a tool measures
 * what it makes; one that is older than \`-/filter_complex\` (7.0) is given
 * the graph itself. And an ImageMagick that draws a grey picture.
 */
const real = (ffmpeg: string) => `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
if (process.argv.some((arg) => arg.includes('%06d') || arg.includes(':all=1[a'))) {
  if (process.env.FAKE_FFMPEG_FAILS) { console.error('Unknown encoder libx264'); process.exit(1); }
  writeFileSync(process.argv.at(-1), 'a film, take ' + process.env.FAKE_TAKE);
  process.exit(0);
}
const args = process.argv.slice(2).flatMap((arg, i, all) => arg === '-/filter_complex' ? ['-filter_complex', readFileSync(all[i + 1], 'utf8')] : all[i - 1] === '-/filter_complex' ? [] : [arg]);
const done = spawnSync(${JSON.stringify(ffmpeg)}, args, { stdio: 'inherit' });
process.exit(done.status ?? 1);
`;
const magick = (ffmpeg: string) => `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
if (process.argv.includes('-version')) process.exit(0);
process.exit(spawnSync(${JSON.stringify(ffmpeg)}, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=1', '-frames:v', '1', process.argv.at(-1)]).status ?? 1);
`;

/** Write the programs into `bin`: \`ffmpeg\` and \`magick\` there stand before the machine's own on PATH. */
export function writePrograms(bin: string, ffmpeg: string): { blender: string; ffmpeg: string } {
  const files = { "blender.mjs": FAKE_BLENDER, ffmpeg: real(ffmpeg), magick: magick(ffmpeg) };
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  // Named with no extension, they are modules all the same.
  writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  return { blender: join(bin, "blender.mjs"), ffmpeg: join(bin, "ffmpeg") };
}

export interface FakeNetwork {
  fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** Another take: what is made from now on differs from what was. */
  next(): number;
}

/** Every service the tools call, by address. \`flac\` is the sound the ComfyUI server gives, \`wav\` the voice worker's file. */
export function fakeNetwork(given: { flac: () => Buffer; wav: string; writeWav: (take: number) => void }): FakeNetwork {
  let take = 0;
  let queued: Record<string, { class_type: string; inputs: Record<string, unknown> }>[] = [];
  const atlas = new FakeAtlas({ looksUntilDone: 0 });
  const next = () => {
    take += 1;
    process.env.FAKE_TAKE = String(take);
    given.writeWav(take);
    return take;
  };

  const fal = (url: string, init?: RequestInit): Response | null => {
    if (url.startsWith("https://api.fal.ai/v1/models/pricing")) return Response.json({ prices: [{ endpoint_id: new URL(url).searchParams.get("endpoint_id"), unit_price: 0.02, unit: "seconds", currency: "USD" }] });
    if (url.includes("/storage/upload/initiate")) {
      const { file_name } = JSON.parse(String(init!.body)) as { file_name: string };
      return Response.json({ upload_url: `https://bucket.example/put/${file_name}`, file_url: `https://files.example/${file_name}` });
    }
    if (url.startsWith("https://bucket.example/put/")) return new Response("");
    if (url.startsWith("https://queue.fal.run/")) {
      if (init?.method === "POST") return Response.json({ request_id: `req-${take}`, status_url: `${url}/requests/r/status`, response_url: `${url}/requests/r` });
      if (url.endsWith("/status")) return Response.json({ status: "COMPLETED" });
      return Response.json({
        ...(/motion/.test(url) ? { fbx_file: { url: "https://cdn.example/made.fbx" } } : /tripo|rig/.test(url) ? { model_mesh: { url: "https://cdn.example/model.glb", file_name: "model.glb" } }
          : { video: { url: "https://cdn.example/made.mp4", content_type: "video/mp4" } }), seed: 7,
      });
    }
    if (url.startsWith("https://fal.run/")) return Response.json({ images: [{ url: "https://cdn.example/out.jpg" }], seed: take });
    if (url === "https://cdn.example/made.fbx") return new Response(motion(take));
    if (url === "https://cdn.example/model.glb") return new Response(rigGlb({ ...BIPED, clips: [{ name: `take ${take}`, seconds: 1, moves: [0] }] }));
    if (url.startsWith("https://cdn.example/")) return new Response(`${url} take ${take}`);
    return null;
  };

  const comfy = async (url: URL, init?: RequestInit): Promise<Response> => {
    const { pathname } = url;
    if (pathname === "/system_stats") return Response.json({ system: { comfyui_version: "9.9.9" }, devices: [{ name: "Test GPU" }] });
    if (pathname.startsWith("/object_info/")) {
      const models: Record<string, Record<string, string[]>> = {
        UNETLoader: { unet_name: ["z_image_turbo_bf16.safetensors"] }, CLIPLoader: { clip_name: ["qwen_3_4b.safetensors"] }, VAELoader: { vae_name: ["z_image_ae.safetensors"] },
      };
      const name = decodeURIComponent(pathname.slice("/object_info/".length));
      return Response.json({ [name]: { input: { required: Object.fromEntries(Object.entries(models[name] ?? {}).map(([key, files]) => [key, ["COMBO", { options: files }]])) } } });
    }
    if (pathname === "/upload/image") {
      const file = (init!.body as FormData).get("image") as File;
      return Response.json({ name: file.name, subfolder: String((init!.body as FormData).get("subfolder") ?? ""), type: "input" });
    }
    if (pathname === "/prompt") {
      queued.push((JSON.parse(String(init!.body)) as { prompt: (typeof queued)[number] }).prompt);
      return Response.json({ prompt_id: `p${queued.length}` });
    }
    if (pathname.startsWith("/history/")) {
      const id = pathname.slice("/history/".length);
      const outputs: Record<string, unknown> = {};
      for (const [node, { class_type, inputs }] of Object.entries(queued[Number(id.slice(1)) - 1]!)) {
        const prefix = String(inputs.filename_prefix ?? "");
        const cut = prefix.lastIndexOf("/");
        const file = (ext: string) => ({ filename: `${prefix.slice(cut + 1)}_00001_.${ext}`, subfolder: prefix.slice(0, cut), type: "output" });
        if (class_type === "SaveImage") outputs[node] = { images: [file("png")] };
        if (class_type === "SaveAudio") outputs[node] = { audio: [file("flac")] };
      }
      return Response.json({ [id]: { status: { status_str: "success", completed: true, messages: [] }, outputs } });
    }
    if (pathname === "/view") return new Response(url.searchParams.get("filename")!.endsWith(".flac") ? new Uint8Array(given.flac()) : `pixels, take ${take}`);
    return Response.json({});
  };

  return {
    next,
    async fetch(input, init) {
      const url = String(input);
      if (url.startsWith(COMFY)) return comfy(new URL(url), init);
      if (url.startsWith(VOICES)) {
        return Response.json({ ok: true, result: { job_id: `tts-${take}`, status: "completed", text_hash: "abc", duration_sec: 1, provider_mode: "live", actual_speaker: "ryan", model_path: "/models/m", wav_path: given.wav } });
      }
      // World Labs, its API and its store: anything that is no one's is refused there.
      return fal(url, init) ?? atlas.fetch(url, init);
    },
  };
}
