#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Real FFmpeg video composer
// ---------------------------------------------------------------------------
// Composes a video from scene images with durations, crossfades,
// text overlays, and optional narration audio track.
// ---------------------------------------------------------------------------

import { fileInput } from "@av/media-input";
import { ffmpegOf } from "@av/media-input/programs";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

// ── Types ───────────────────────────────────────────────────────────────────

export interface SceneInput {
  id: string;
  /** Path to static image (jpg/png). Mutually exclusive with videoPath. */
  imagePath?: string;
  /** Path to video file (mp4). Mutually exclusive with imagePath. */
  videoPath?: string;
  durationSec: number;
  title?: string;
  transition?: "cut" | "fade" | "dissolve";
  /** If true and video is shorter than duration, freeze on last frame. Default: true. */
  freezeOnEnd?: boolean;
}

export interface CaptionSegment {
  /** Caption text (one or two lines). */
  text: string;
  /** Start time in seconds. */
  startSec: number;
  /** End time in seconds. */
  endSec: number;
}

export interface ComposeOptions {
  /** Output file path. */
  output: string;
  /** Output width (default 1920). */
  width?: number;
  /** Output height (default 1080). */
  height?: number;
  /** Frame rate (default 30). */
  fps?: number;
  /** Background color for padding. */
  background?: string;
  /** Path to ffmpeg binary (default: ffmpeg). */
  ffmpegPath?: string;
  /** Narration audio file to overlay. */
  audioPath?: string;
  /** Caption segments with timing (rendered as subtitles). */
  captions?: CaptionSegment[];
  /** Font file path for captions (system default if omitted). */
  captionFont?: string;
  /** Whether to add text overlays from scene titles. */
  showTitles?: boolean;
  /** Preview mode: lower quality, faster encode. */
  preview?: boolean;
}

export interface ComposeResult {
  outputPath: string;
  durationSec: number;
  fileSize: number;
  hash: string;
  command: string;
}

// ── Composer ────────────────────────────────────────────────────────────────

export async function composeVideo(
  scenes: SceneInput[],
  options: ComposeOptions,
): Promise<ComposeResult> {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const fps = options.fps ?? 30;
  const bg = options.background ?? "black";

  // Build filter complex for scene concatenation
  const inputs: string[] = [];
  // An input is a file here (fileInput): ffmpeg would open an address, or a list of others, as readily.

  // Each scene: scale to target, add title text, then concat
  // Image scenes: loop static image for duration
  // Video scenes: use video directly, trim or freeze-frame to match duration
  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i]!;
    if (scene.videoPath) {
      // Video scene: input the mp4 directly
      inputs.push(...fileInput(scene.videoPath));
    } else if (scene.imagePath) {
      // Image scene: loop static image
      inputs.push("-loop", "1", "-t", String(scene.durationSec), ...fileInput(scene.imagePath));
    } else {
      throw new Error(`Scene ${scene.id}: either imagePath or videoPath is required`);
    }
  }

  let filterComplex = scenes.map((scene, i) => {
    if (scene.videoPath) {
      // Video: trim to duration, then freeze on last frame if shorter
      const freezeOnEnd = scene.freezeOnEnd !== false;
      if (freezeOnEnd) {
        // Trim to duration: play video, freeze last frame for remaining time
        return `[${i}:v]trim=duration=${scene.durationSec},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:${bg},setsar=1,tpad=stop_mode=clone:stop_duration=9999:start_duration=0,trim=duration=${scene.durationSec},setpts=PTS-STARTPTS[v${i}]`;
      } else {
        return `[${i}:v]trim=duration=${scene.durationSec},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:${bg},setsar=1[v${i}]`;
      }
    } else {
      // Image: scale and pad
      return `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:${bg},setsar=1[v${i}]`;
    }
  }).join(";");

  // ── Captions as SRT subtitle overlay ───────────────────────────────────
  let srtPath: string | null = null;
  const concatInputs = scenes.map((_, i) => `[v${i}]`).join("");
  let videoLabel = "[outv]";

  if (options.captions && options.captions.length > 0) {
    const srt = buildSrt(options.captions);
    srtPath = path.join(path.dirname(options.output), ".captions-tmp.srt");
    await fs.writeFile(srtPath, srt, "utf-8");
    const fontOpt = options.captionFont
      ? `:fontfile='${options.captionFont}'`
      : "";
    videoLabel = "[subtitled]";
    filterComplex += `;${concatInputs}concat=n=${scenes.length}:v=1:a=0[voutraw];[voutraw]subtitles='${srtPath}':force_style='FontSize=36,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=2,Shadow=1,BorderStyle=1,Alignment=2,MarginV=80'${fontOpt},fps=${fps},format=yuv420p${videoLabel}`;
  } else {
    filterComplex += `;${concatInputs}concat=n=${scenes.length}:v=1:a=0${videoLabel}`;
  }

  // FFmpeg command
  const args: string[] = [
    ...inputs,
  ];

  // Audio input must come before output options (per-input option scoping)
  const audioInputIndex = scenes.length;
  if (options.audioPath) {
    args.push(...fileInput(options.audioPath));
  }

  args.push(
    "-filter_complex", filterComplex,
    "-map", videoLabel,
    "-c:v", options.preview ? "libx264" : "libx264",
    "-preset", options.preview ? "ultrafast" : "medium",
    "-crf", options.preview ? "28" : "18",
    "-pix_fmt", "yuv420p",
    "-r", String(fps),
    "-movflags", "+faststart",
  );

  if (options.audioPath) {
    args.push("-map", `${audioInputIndex}:a`, "-c:a", "aac", "-b:a", "128k", "-shortest");
  }

  args.push("-y", options.output);

  const ffmpegBin = ffmpegOf({ ffmpeg: options.ffmpegPath });
  const cmd = [ffmpegBin, ...args.map((a) => `'${a}'`)].join(" ");
  console.log("Composing:", cmd.substring(0, 200) + "...");

  // Execute
  await fs.mkdir(path.dirname(options.output), { recursive: true });

  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderrTail = "";
    proc.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    });

    proc.on("close", async (code) => {
      // Clean up temp SRT file
      if (srtPath) {
        await fs.unlink(srtPath).catch(() => {});
      }

      if (code !== 0) {
        reject(new Error(`FFmpeg exited with code ${code}${stderrTail ? `:\n${stderrTail}` : ""}`));
        return;
      }

      const stat = await fs.stat(options.output);
      const content = await fs.readFile(options.output);
      const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);

      // Calculate total duration
      const duration = scenes.reduce((sum, s) => sum + s.durationSec, 0);

      resolve({
        outputPath: options.output,
        durationSec: duration,
        fileSize: stat.size,
        hash,
        command: cmd,
      });
    });

    proc.on("error", (err) => {
      reject(new Error(`Failed to spawn ffmpeg: ${err.message}`));
    });
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────

/** Format seconds to SRT timestamp: HH:MM:SS,mmm */
function formatSrtTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec % 1) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

/** Build an SRT subtitle file from caption segments. */
function buildSrt(captions: CaptionSegment[]): string {
  return captions
    .map((c, i) => {
      // Split long text into two lines if needed
      let text = c.text;
      if (text.length > 60 && !text.includes("\n")) {
        const mid = Math.floor(text.length / 2);
        const space = text.lastIndexOf(" ", mid);
        const split = space > 0 ? space : mid;
        text = text.slice(0, split).trim() + "\n" + text.slice(split).trim();
      }
      return `${i + 1}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.endSec)}\n${text}\n`;
    })
    .join("\n");
}

// ── CLI ─────────────────────────────────────────────────────────────────────

async function main() {
  const outDir = process.argv[2] ?? "./output";
  const imageDir = process.argv[3] ?? "./assets/images";

  const scenes: SceneInput[] = [
    { id: "s1", imagePath: `${imageDir}/s1.jpg`, durationSec: 10, title: "Opening Hook" },
    { id: "s2", imagePath: `${imageDir}/s2.jpg`, durationSec: 10, title: "Superposition" },
    { id: "s3", videoPath: `${imageDir}/s3.mp4`, durationSec: 15, title: "Terminal Demo" },
    { id: "s4", imagePath: `${imageDir}/s4.jpg`, durationSec: 10, title: "Quantum vs Classical" },
    { id: "s5", imagePath: `${imageDir}/s5.jpg`, durationSec: 10, title: "Applications" },
    { id: "s6", imagePath: `${imageDir}/s6.jpg`, durationSec: 10, title: "Challenges" },
    { id: "s7", imagePath: `${imageDir}/s7.jpg`, durationSec: 10, title: "Future Outlook" },
    { id: "s8", imagePath: `${imageDir}/s8.jpg`, durationSec: 10, title: "Closing Thoughts" },
  ];

  const result = await composeVideo(scenes, {
    output: `${outDir}/demo-video.mp4`,
    showTitles: true,
  });

  console.log("\n✅ Video composed:");
  console.log(`  Path:     ${result.outputPath}`);
  console.log(`  Duration: ${result.durationSec}s`);
  console.log(`  Size:     ${(result.fileSize / 1024 / 1024).toFixed(1)}MB`);
  console.log(`  Hash:     ${result.hash}`);
}

// Allow import as module or run as script
if (process.argv[1]?.includes("composer.ts")) {
  main().catch((err) => {
    console.error("Compose failed:", err.message);
    process.exit(1);
  });
}
