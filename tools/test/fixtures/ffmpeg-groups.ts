// For ffmpeg-named.test.mjs, in a process of its own: one call site of each
// part of the engine that starts FFmpeg or FFprobe, made while each way of
// naming them holds. What was started is what the stand-ins wrote down.
// Prints { <group>: { <way>: [<program>, …] | "<why it failed>" } }.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM_VARIABLES } from "@av/media-input/programs";

const REPO = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "ffmpeg-groups-"));
const ran = join(root, "ran");
// It says what it was started as, answers as FFprobe would, and leaves a file where FFmpeg would. The shell's own words only: nothing is on the PATH.
const standIn = (file: string) => writeFileSync(file, [
  "#!/bin/sh",
  `echo "\${0##*/}" >> "${ran}"`,
  "for last; do :; done",
  'case "$0" in',
  `  *ffprobe) echo '{"streams":[{"codec_type":"video","codec_name":"h264","width":64,"height":64,"duration":"2","r_frame_rate":"30/1"}],"format":{"duration":"2","size":"9","format_name":"mp4"}}' ;;`,
  '  *) case "$last" in -*) echo "ffmpeg version 9.0 a stand-in" ;; *) echo made > "$last" ;; esac ;;',
  "esac",
  "",
].join("\n"), { mode: 0o755 });

const nowhere = join(root, "empty");
const plain = join(root, "plain");
for (const folder of [nowhere, plain]) mkdirSync(folder);
for (const name of ["my-ffmpeg", "my-ffprobe"]) standIn(join(root, name));
for (const name of ["ffmpeg", "ffprobe"]) standIn(join(plain, name));

const WAYS: Record<string, Record<string, string>> = {
  "FFMPEG_PATH and FFPROBE_PATH": { FFMPEG_PATH: join(root, "my-ffmpeg"), FFPROBE_PATH: join(root, "my-ffprobe") },
  "FFMPEG_BIN and FFPROBE_BIN": { FFMPEG_BIN: join(root, "my-ffmpeg"), FFPROBE_BIN: join(root, "my-ffprobe") },
  "QA_FFMPEG and QA_FFPROBE": { QA_FFMPEG: join(root, "my-ffmpeg"), QA_FFPROBE: join(root, "my-ffprobe") },
  "empty names, and the PATH": { ...Object.fromEntries(PROGRAM_VARIABLES.map((name) => [name, ""])), PATH: plain },
};

const media = join(root, "media.mp4");
writeFileSync(media, "a file\n");
const unit = (name: string) => {
  const dir = mkdtempSync(join(root, `${name}-`));
  mkdirSync(join(dir, "output"));
  writeFileSync(join(dir, "output", "final.mp4"), "a render\n");
  return dir;
};

const GROUPS: Record<string, () => Promise<() => unknown>> = {
  "media-measure": async () => {
    const { probeMedia } = await import("../../../packages/media-measure/src/probe.js");
    return () => probeMedia(media);
  },
  "audio-edit": async () => {
    const { audioDuration } = await import("../../../packages/audio-edit/src/media.js");
    return () => audioDuration(media);
  },
  "video-composer": async () => {
    const { probeMedia } = await import("../../../packages/video-composer/src/probe.js");
    return () => probeMedia(media, 9);
  },
  "video-composer, checking a render": async () => {
    const { runQa } = await import("../../../packages/video-composer/src/qa.js");
    return () => runQa(media);
  },
  "video-composer, its discovery": async () => {
    const { discoverFfmpeg } = await import("../../../packages/video-composer/src/discovery.js");
    return () => discoverFfmpeg();
  },
  "remotion-composer": async () => {
    const { videoFrames } = await import("../../../packages/remotion-composer/src/probe.js");
    return () => videoFrames(media, 30);
  },
  "blender": async () => {
    const { joinFrames } = await import("../../../packages/blender/src/frames.js");
    return () => {
      const dir = unit("blender");
      mkdirSync(join(dir, "frames"));
      writeFileSync(join(dir, "frames", "000001.png"), "a frame\n");
      return joinFrames(dir, { frames: 1, fps: 30 }, { timeoutMs: 60_000 });
    };
  },
  "render-worker": async () => {
    const { engineVersion } = await import("../../../packages/render-worker/src/engine.js");
    return async () => {
      const { ffmpeg } = await engineVersion(REPO);
      if (!ffmpeg?.includes("a stand-in")) throw new Error(`it says ${ffmpeg}`);
    };
  },
  "episode": async () => {
    const { probeMedia } = await import("../../../studio/episode/src/archive-media.js");
    const { measureEnergy, measureSilences } = await import("../../../studio/episode/src/speech-align.js");
    return async () => {
      if (!probeMedia(media)) throw new Error("nothing was measured");
      await measureEnergy(media, 2);
      await measureSilences(media).catch((error: Error) => { if (!/no duration/.test(error.message)) throw error; });
    };
  },
  "episode, what it derives": async () => {
    const { mediaFfmpeg, measureProducedMedia } = await import("../../../studio/episode/src/media-process.js");
    return async () => {
      await mediaFfmpeg(["-i", media, join(root, "derived.mp4")]);
      await measureProducedMedia(media);
    };
  },
  "adapters": async () => {
    const { renderQa } = await import("../../../studio/adapters/src/adapters/render-qa.js");
    return async () => {
      const dir = unit("adapters");
      await renderQa.perform({ episodeDir: dir, ref: { channel: "a", series: "b", episode: "c" } as never, log: () => undefined });
    };
  },
  "agent, a multitrack mix": async () => {
    const { composeMultitrackVideo } = await import("../../../studio/agent/src/multitrack-compose.js");
    return () => {
      const dir = unit("mix");
      const cue = { id: "still", kind: "silence", startFrame: 0, durationFrames: 30, gain: 0, purpose: "a pause" };
      return composeMultitrackVideo({ episodeDir: dir, videoPath: join(dir, "output", "final.mp4"), cueSheet: { version: 1, episode: "one", fps: 30, cues: [cue] } as never });
    };
  },
  "agent, a face's speech": async () => {
    const { speechTrack } = await import("../../../studio/agent/src/face-shots.js");
    return () => speechTrack([{ audio: media, at: 0 }], 2, join(root, "speech.wav"));
  },
  "integrations": async () => {
    const { default: graphics } = await import("../../../integrations/graphics/src/index.js");
    const { fakeUnitCall } = await import("@av/integration/testing");
    const tool = graphics.tools.find((t) => t.name === "pva_render_graphics")!;
    return () => tool.execute({ contentKind: "title-card", text: "A title" }, fakeUnitCall({ dir: unit("graphics"), label: "one" }) as never);
  },
  "agent, an avatar": async () => {
    const { measure } = await import("../../../studio/agent/src/avatar-tools.js");
    return () => measure(media);
  },
};

const said: Record<string, Record<string, string[] | string>> = {};
const before = { ...process.env };
for (const [group, load] of Object.entries(GROUPS)) {
  said[group] = {};
  const call = await load();
  for (const [way, variables] of Object.entries(WAYS)) {
    for (const name of PROGRAM_VARIABLES) delete process.env[name];
    Object.assign(process.env, { PATH: nowhere }, variables);
    writeFileSync(ran, "");
    try {
      await call();
      said[group][way] = [...new Set(readFileSync(ran, "utf-8").trim().split("\n"))].sort();
    } catch (error) {
      said[group][way] = (error as Error).message.split("\n")[0]!;
    }
  }
}
Object.assign(process.env, before);
rmSync(root, { recursive: true, force: true });
if (existsSync(root)) throw new Error("its folder is still there");
process.stdout.write(`\n${JSON.stringify(said)}\n`);
