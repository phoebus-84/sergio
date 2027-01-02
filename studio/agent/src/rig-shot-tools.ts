// ---------------------------------------------------------------------------
// A rigged character, filmed
// ---------------------------------------------------------------------------
// `pva_rig_shot` is where a character becomes footage. Until it existed the
// studio kept a rig, pinned it and could not show it: getting one into a
// film meant a Blender script the agent wrote by hand, each time.
//
// A rig and one of its clips go in; a clip of video comes out in
// assets/video/, as every generated clip does, lit on a plain ground and
// seen by a camera asked for in the words a shot is described in. Local
// (Blender and FFmpeg), free, and the same request gives the same frames.
// It is one character on an empty stage: a scene with a set, two characters
// or a moving camera is still built in Blender (blender-scene).
//
// The character is a rig of the episode, or a role of the series' cast: the
// release the role pins is read back against its record and filmed as it
// was released, standing as pva_release_model left it.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { DIRECTIONS } from "@av/face";
import { Type } from "typebox";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { RIG_SHOT_DEFAULTS, RIG_SHOT_LIMITS, SHOT_CAMERAS, SHOT_FRAMINGS, rigShot, shotSettings, type ShotCamera, type ShotFraming } from "@av/blender/rig-shot";
import { RIG_FACINGS, type RigFacing } from "@av/blender/rig-sheet";
import { blenderApprovalAnswer, blenderKey, MACHINE_PARAM, placeBlender, placeLines, runBlenderAt } from "./blender-place.js";
import { APPROVED_USD_PARAM } from "./rented.js";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { CLIP_NAME, playedBy, resolveRig } from "./rig-source.js";
import { rigShotFrames } from "./shot-frames.js";
import { directionOf, faceOf, feelingAfter, lineOf, noFace, restOf, speechTrack, syncOf, syncWords, turnedWords } from "./face-shots.js";
import { needsFfmpeg } from "./media-programs.js";
import { jsonText, putInUnit, type Output, withStaging } from "./unit-writes.js";
import { needHeld, needHeldHash } from "@studio/contracts/src/held-files.mjs";

export const RIG_SHOT_TOOL = "pva_rig_shot";

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function registerRigShotTools(pi: ExtensionAPI): void {
  const LIBRARY_ROOT = process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

  pi.registerTool({
    name: RIG_SHOT_TOOL,
    label: "Film a Rigged Character",
    description:
      "Film a rigged 3D character playing one of its clips: a clip of video in the episode, with no sound. Local (Blender and FFmpeg), free, repeatable. " +
      "The character stands lit on a plain ground; the camera is asked for in words — `camera` front, three-quarter, side or back; `framing` full (the whole body), medium (waist up) or close (head and shoulders) — " +
      "and keeps the body in frame as it travels unless `follow` is false. `clip` names one of the rig's clips (<rig>.clip.<name>.glb); without it the body stands at rest. " +
      "It plays the clip once, or `loops` times, or for `seconds` (a clip that travels jumps back when it repeats: loop one that is played on the spot). " +
      "Saves assets/video/<shotId>.mp4 and <shotId>.provenance.json, as generated clips are kept, to be placed on the timeline or in a cut like any other. " +
      "One character on an empty stage: a set, two characters together or a camera that moves on its own are a Blender scene (blender-scene skill). " +
      "The character is a rig of the episode (`rigPath`) or, once released and cast, a `role` of the series' cast: the release the role pins is filmed as it was released, its files read back against their record first. " +
      "A rig from pva_rig_model faces +z, and so does every released one. Look at the result before it is used: pva_inspect_media.",
    parameters: Type.Object({
      channel: Type.String({ description: "Channel slug" }),
      series: Type.String({ description: "Series slug" }),
      episode: Type.String({ description: "Episode slug" }),
      shotId: Type.String({ description: "Safe name (letters, digits, _ and -) for the clip of video" }),
      rigPath: Type.Optional(Type.String({ description: "The rig, episode-relative: assets/models/<rigId>.glb. Or give `role`" })),
      role: Type.Optional(Type.String({ description: "A role of the series' cast, or in a film of the scene's and then the film's (pva_cast), in place of rigPath: the released rig the role pins is filmed" })),
      clip: Type.Optional(Type.String({ description: "One of the rig's clips, by name: the <name> of <rig>.clip.<name>.glb, or one of the actions of the role's form. Without it the character stands at rest" })),
      camera: Type.Optional(StringEnum(SHOT_CAMERAS as unknown as [ShotCamera, ...ShotCamera[]], { default: RIG_SHOT_DEFAULTS.camera, description: "Where the camera stands, seen from the body" })),
      framing: Type.Optional(StringEnum(SHOT_FRAMINGS as unknown as [ShotFraming, ...ShotFraming[]], { default: RIG_SHOT_DEFAULTS.framing, description: "full: the whole body. medium: from the waist up. close: head and shoulders. Each holds the whole head, however big" })),
      follow: Type.Optional(Type.Boolean({ default: true, description: "The camera keeps the body in frame as it travels. false: the camera stays and the body may walk out" })),
      seconds: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: RIG_SHOT_LIMITS.seconds, description: "How long. Default: the clip once, or two seconds for a body at rest" })),
      loops: Type.Optional(Type.Integer({ minimum: 1, maximum: RIG_SHOT_LIMITS.loops, description: "How many times the clip is played, when seconds is not given" })),
      width: Type.Optional(Type.Integer({ minimum: RIG_SHOT_LIMITS.side[0], maximum: RIG_SHOT_LIMITS.side[1], description: `Even. Default ${RIG_SHOT_DEFAULTS.width}` })),
      height: Type.Optional(Type.Integer({ minimum: RIG_SHOT_LIMITS.side[0], maximum: RIG_SHOT_LIMITS.side[1], description: `Even. Default ${RIG_SHOT_DEFAULTS.height}; 1080 × 1920 for a vertical film` })),
      fps: Type.Optional(Type.Integer({ minimum: RIG_SHOT_LIMITS.fps[0], maximum: RIG_SHOT_LIMITS.fps[1], description: `Default ${RIG_SHOT_DEFAULTS.fps}: use the film's` })),
      background: Type.Optional(Type.String({ description: `What is behind the character, as #rrggbb. Default ${RIG_SHOT_DEFAULTS.background}` })),
      ground: Type.Optional(Type.Boolean({ default: true, description: "A floor that takes the character's shadow. false: the character on the bare colour" })),
      faces: Type.Optional(StringEnum(RIG_FACINGS as unknown as [RigFacing, ...RigFacing[]], { default: "+z", description: "Which way the body faces in its file" })),
      says: Type.Optional(Type.String({ description: "A take it says (its id in takes.json, aligned): its face moves with it, the shot lasts as long unless `seconds` says, and the take is kept beside the clip as <shotId>.speech.wav. Needs a face" })),
      feels: Type.Optional(Type.String({ description: "Its feeling: \"happy\" or \"happy:0.8\"; with `says`, feelings over the line, \"happy@0,asking@1.6\". The faces know neutral, happy, sad, angry, surprised, asking. Needs a face" })),
      looks: Type.Optional(StringEnum(Object.keys(DIRECTIONS) as [string, ...string[]], { description: "Where its eyes look. Needs a face" })),
      face: Type.Optional(Type.String({ description: "For a rig of the episode: the face made on it with pva_make_face, artifacts/face/<name>. A role wears the face released with its rig" })),
      overwrite: Type.Optional(Type.Boolean({ default: false, description: "Replace an existing clip of video of this shotId" })),
      machine: MACHINE_PARAM,
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      if (!SAFE_NAME.test(params.shotId)) throw new Error("shotId must contain only letters, numbers, underscores and hyphens (max 64)");
      const dir = episodePath(LIBRARY_ROOT, params.channel, params.series, params.episode);
      if (params.clip !== undefined && !CLIP_NAME.test(params.clip)) throw new Error("clip is the name of one of the rig's clips: letters, digits, dots, underscores and hyphens");
      const rig = await resolveRig(LIBRARY_ROOT, params, { role: params.role, rigPath: params.rigPath });
      if (rig.stood && params.faces !== undefined && params.faces !== "+z") throw new Error("a released rig faces +z: leave `faces` out");
      const { rigFull, rigShown, cast } = rig;
      // Its face, when it has one: worn at rest in every shot, and moving with what it says.
      const face = await faceOf(LIBRARY_ROOT, params, dir, rig, params.face);
      if (!face && (params.says !== undefined || params.feels !== undefined || params.looks !== undefined)) throw noFace(cast ? `the role ${cast.role}` : rigShown);
      if (params.looks !== undefined) directionOf(params.looks);
      const fps = params.fps ?? RIG_SHOT_DEFAULTS.fps;
      const line = face && params.says !== undefined ? lineOf(dir, params.says, { ...(cast ? { role: cast.role } : {}), ...(params.feels ? { feels: params.feels } : {}), ...(params.looks ? { looks: `${params.looks}@0` } : {}), fps, name: `${params.shotId}.${params.says}` }) : null;
      const played = params.clip !== undefined ? rig.clip(params.clip) : null;
      const filmed = played?.full ?? rigFull;
      const filmedShown = played?.shown ?? rigShown;
      const videoDir = join(dir, "assets", "video");
      const videoFull = join(videoDir, `${params.shotId}.mp4`);
      if (existsSync(videoFull) && !params.overwrite) throw new Error(`assets/video/${params.shotId}.mp4 already exists: pick another shotId, or pass overwrite: true`);
      const request = {
        path: filmed,
        ...(params.faces ? { faces: params.faces } : {}), ...(params.camera ? { camera: params.camera } : {}), ...(params.framing ? { framing: params.framing } : {}),
        ...(params.follow !== undefined ? { follow: params.follow } : {}),
        ...(params.seconds !== undefined ? { seconds: params.seconds } : line ? { seconds: Math.min(line.seconds, RIG_SHOT_LIMITS.seconds) } : {}),
        ...(params.loops !== undefined ? { loops: params.loops } : {}), ...(params.width !== undefined ? { width: params.width } : {}),
        ...(params.height !== undefined ? { height: params.height } : {}), ...(params.fps !== undefined ? { fps: params.fps } : {}),
        ...(params.background ? { background: params.background } : {}), ...(params.ground !== undefined ? { ground: params.ground } : {}),
        // After its line, the face keeps the feeling the line ended in, and where it looked.
        ...(face ? { face: { files: face.files, rest: restOf(line && params.feels ? feelingAfter(params.feels, line.built.audioSeconds) : params.feels, params.looks), ...(line ? { frames: line.frames, at: 0 } : {}) } } : {}),
      };
      // Refused here, before Blender is started and a work folder made.
      const settings = shotSettings({ ...request, outputDir: "" });

      const where = await placeBlender(LIBRARY_ROOT, params.machine, signal, { channel: params.channel, series: params.series });
      // on a rented machine, what its estimate counts: the shot's own length; and nothing starts without the operator's cap
      const frames = where.kind === "rented" ? rigShotFrames({ ...settings, clip: played ? filmed : null }) : undefined;
      // Its speech is laid here, once the machine is paid for.
      if (where.kind === "rented" && line) await needsFfmpeg("a shot's speech is laid");
      const waiting = blenderApprovalAnswer(where, LIBRARY_ROOT, [{ frames: frames ?? 1, engine: "eevee" }], params.approvedUsd);
      if (waiting) return waiting;
      const say = (text: string) => onUpdate?.({ content: [{ type: "text" as const, text }], details: { shotId: params.shotId } });
      say(`Filming ${filmedShown} in Blender${where.kind !== "local" ? ` on ${where.kind === "rented" ? "the rented " : ""}${where.machine.name}` : ""}…`);
      // In the unit's own staging, which the run has before a machine is started: what is drawn there is owed until it is put in place.
      return withStaging(dir, async (work) => {
        const shot = { ...request, outputDir: join(work, "shot") };
        const { report, mediaPath, machine } = await runBlenderAt(where, "rig-shot", shot, () => rigShot(shot, signal ? { signal } : {}), {
          key: blenderKey(params.channel, params.series, params.episode), allowedRoots: [join(LIBRARY_ROOT, params.channel)], libraryRoot: LIBRARY_ROOT, unit: { channel: params.channel, series: params.series, episode: params.episode }, ...(signal ? { signal } : {}), onLog: say,
          ...(frames !== undefined ? { frames, approvedUsd: params.approvedUsd } : {}),
        });
        const bytes = await needHeld("media", mediaPath, "the shot as it was drawn");
        const outputs: Output[] = [{ path: videoFull, temporary: mediaPath }];
        const provenancePath = join(videoDir, `${params.shotId}.provenance.json`);
        // The take, as long as the shot, beside it; and how the mouth followed it.
        const speech = line ? `${params.shotId}.speech.wav` : null;
        if (line) {
          await speechTrack([{ audio: line.built.audio, at: 0 }], report.seconds, join(work, "speech.wav"), signal);
          outputs.push({ path: join(videoDir, speech!), temporary: join(work, "speech.wav") }, { path: line.built.path, content: line.built.text });
        }
        const sync = line && report.face ? syncOf(line, report.face.areas, report.fps, 0) : null;
        const provenance = {
          version: 1, tool: RIG_SHOT_TOOL, file: `${params.shotId}.mp4`, sha256: sha256(bytes), bytes: bytes.length,
          ...(cast ? { cast } : {}),
          rig: rigShown, rigSha256: await needHeldHash("media", rigFull, rigShown),
          ...(params.clip !== undefined ? { clip: params.clip, clipFile: filmedShown, clipSha256: await needHeldHash("media", filmed, filmedShown) } : {}),
          settings, ...report,
          ...(face ? { face: { dir: face.shown, ...(line ? { says: line.take, timeline: line.timeline, timelineSha256: line.timelineSha256, speech, sync } : {}) } } : {}),
          ...(machine ? { machine } : {}), madeAt: new Date().toISOString(),
        };
        await putInUnit(LIBRARY_ROOT, dir, [...outputs, { path: provenancePath, content: jsonText(provenance) }]);
        const moved = report.travel < 0.1 ? "on the spot" : `travelling ${report.travel} of its height${report.follow ? ", the camera with it" : ", past a camera that stays"}`;
        return {
          content: [{
            type: "text" as const,
            text: [
              `✅ assets/video/${params.shotId}.mp4 — ${report.seconds}s, ${report.width}×${report.height} at ${report.fps} fps, ${(bytes.length / 1024 / 1024).toFixed(1)}MB, no sound`,
              ...(line ? [`   its sound: assets/video/${speech} — the take "${line.take}" from 0 s, as long as the shot: lay it with the clip`] : []),
              ...(line && sync ? [syncWords(line.take, sync)] : []),
              ...(line && face ? turnedWords(cast ? cast.role : "it", line.take, report.face?.turned, report.fps, 0, line.built.audioSeconds, face.holdsTo) : []),
              ...(face && !line ? [`   it wears its face (${face.shown}) at rest`] : []),
              ...(cast ? [`   ${playedBy(cast)}, as released`] : []),
              `   ${report.camera}, ${report.framing}; ` + (report.action ? `the clip ${params.clip} (${report.clipSeconds}s) played ${moved}` : "the character at rest: name a `clip` to see it move"),
              ...(report.action && report.seconds > report.clipSeconds * 1.05 && report.travel >= 0.1 ? ["   ⚠️ the clip travels and is played more than once: the body jumps back each time it repeats"] : []),
              ...placeLines(where, machine),
              "   look at it before it is used (pva_inspect_media): a body that leaves the frame, a hand through the head, a floor it sinks into are seen, not measured",
            ].join("\n"),
          }],
          details: { outputPath: videoFull, provenancePath, report } as unknown as Record<string, unknown>,
        };
      });
    },
  });
}
