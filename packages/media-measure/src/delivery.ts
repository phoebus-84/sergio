// auditDelivery: is a delivered file what was promised? It decodes cleanly;
// its streams have the promised codecs, size, frame rate and pixel format; it
// lasts the promised frames; its loudness is on target. Findings, never
// exceptions, for a bad file: the caller decides what a failed audit means.

import { fileInput } from "@av/media-input";
import { availableParallelism } from "node:os";
import { MeasureError, ffmpegOf, ffprobeOf, ownSignal, run, type Tools } from "./run.js";

/** Integrated loudness (LUFS), true-peak ceiling (dBTP) and, when the target has one, loudness range (LU). */
export interface DeliveryLoudness {
  integrated: number;
  truePeak: number;
  range?: number;
}

export interface DeliveryExpectation {
  width: number;
  height: number;
  fps: number;
  /** The picture's length in frames. */
  frames: number;
  /** By default h264. */
  videoCodec?: string;
  /** By default yuv420p. */
  pixelFormat?: string;
  /** `false` when no sound is promised (what the file carries is then not looked at); else the sound it must carry, AAC at 48 kHz by default. */
  audio: false | { codec?: string; sampleRate?: number };
  /** The loudness the sound must be on, when it is mastered to one. */
  loudness?: DeliveryLoudness;
}

export interface DeliveryFinding {
  code: "decode-errors" | "wrong-video" | "wrong-audio" | "wrong-duration" | "loudness-off";
  message: string;
  measured?: unknown;
  expected?: unknown;
  /** For `loudness-off`: what is off. A caller may hold a file to its level and only report its peak. */
  part?: "silent" | "integrated" | "true-peak" | "integrated-and-true-peak";
}

export interface DeliveryAudit {
  passed: boolean;
  /** The checks that ran, in order. */
  checks: string[];
  findings: DeliveryFinding[];
  /** The picture's frames as counted, when the file has a picture. */
  frames: number | null;
  /** The loudness measured, when one was asked for and the file has sound. */
  loudness: { integrated: number | null; truePeak: number | null } | null;
}

export interface DeliveryOptions extends Tools {
  /**
   * How many FFmpeg processes decode the picture, each its own stretch of
   * the file. By default one per DECODE_STRETCH seconds, up to half the
   * cores (at most 6): one decoder keeps about two cores busy, and the
   * decode is most of the time an audit takes.
   */
  decoders?: number;
  /** By default SOUND_DURATION_TOLERANCE, LOUDNESS_TOLERANCE and TRUE_PEAK_TOLERANCE. */
  soundDurationTolerance?: number;
  loudnessTolerance?: number;
  truePeakTolerance?: number;
}

/** A stretch of the picture no shorter than this (s) is worth its own decoder. */
export const DECODE_STRETCH = 15;
/** The sound may end this much (s) before or after the picture: AAC's priming and padding, never a cut. */
export const SOUND_DURATION_TOLERANCE = 0.2;
/** Loudness may miss its target by this much (LU); true peak may exceed its ceiling by this much (dB). */
export const LOUDNESS_TOLERANCE = 1;
export const TRUE_PEAK_TOLERANCE = 0.3;

interface Stream { codec_type: string; codec_name?: string; width?: number; height?: number; pix_fmt?: string; avg_frame_rate?: string; sample_rate?: string; nb_frames?: string; duration?: string }

const rate = (r: string | undefined): number => {
  const [n, d] = (r ?? "0/1").split("/").map(Number);
  return d ? n! / d : 0;
};

/**
 * Decodes the whole file, in `parts` stretches at once when more than one:
 * the picture's stretches each from the keyframe before its start, the sound
 * in one pass of its own, which costs little. FFmpeg's errors, all of them,
 * and its exit code. On the signal, every decoder is ended.
 */
async function decode(ffmpeg: string, ffprobe: string, file: string, parts: number, signal: AbortSignal): Promise<{ code: number; stderr: string }> {
  const whole = () => run(ffmpeg, ["-v", "error", ...fileInput(file), "-f", "null", "-"], signal);
  if (parts <= 1) return whole();
  const probe = await run(ffprobe, ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", ...fileInput(file)], signal)
    .catch((error: unknown) => { if (signal.aborted) throw error; return null; });
  let seconds = 0, video = false, audio = false;
  try {
    const read = JSON.parse(probe?.stdout.toString() ?? "") as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
    seconds = Number(read.format?.duration);
    video = (read.streams ?? []).some((s) => s.codec_type === "video");
    audio = (read.streams ?? []).some((s) => s.codec_type === "audio");
  } catch { /* decoded in one pass below */ }
  // A file whose length or picture cannot be read is decoded in one pass, which says why.
  if (!probe || probe.code !== 0 || !(seconds > 0) || !video) return whole();
  const stretch = seconds / parts;
  const done = await Promise.all([
    ...(audio ? [run(ffmpeg, ["-v", "error", ...fileInput(file), "-map", "0:a", "-f", "null", "-"], signal)] : []),
    // The last stretch has no end: whatever follows the stated length is decoded too.
    ...Array.from({ length: parts }, (_, i) => run(ffmpeg, ["-v", "error", ...(i > 0 ? ["-ss", (i * stretch).toFixed(3)] : []),
      ...(i < parts - 1 ? ["-t", stretch.toFixed(3)] : []), ...fileInput(file), "-map", "0:v", "-f", "null", "-"], signal)),
  ]);
  return { code: done.find((r) => r.code !== 0)?.code ?? 0, stderr: done.map((r) => r.stderr).join("") };
}

/**
 * Audit a delivered file against what was promised. On `options.signal` every
 * pass is ended and the audit is refused as `aborted`; a file that does not
 * decode ends the passes still reading it before the audit answers.
 */
export async function auditDelivery(file: string, expect: DeliveryExpectation, options: DeliveryOptions = {}): Promise<DeliveryAudit> {
  const own = ownSignal(options.signal);
  try {
    return await audit(file, expect, options, own);
  } finally {
    await own.end();
  }
}

async function audit(file: string, expect: DeliveryExpectation, options: DeliveryOptions, own: ReturnType<typeof ownSignal>): Promise<DeliveryAudit> {
  const { signal, track } = own;
  const ffmpeg = ffmpegOf(options);
  const ffprobe = ffprobeOf(options);
  const soundTolerance = options.soundDurationTolerance ?? SOUND_DURATION_TOLERANCE;
  const loudnessTolerance = options.loudnessTolerance ?? LOUDNESS_TOLERANCE;
  const peakTolerance = options.truePeakTolerance ?? TRUE_PEAK_TOLERANCE;
  const checks: string[] = [];
  const findings: DeliveryFinding[] = [];
  const wantsAudio = expect.audio !== false;
  const wantedAudio = { codec: (expect.audio || {}).codec ?? "aac", sampleRate: (expect.audio || {}).sampleRate ?? 48000 };

  // The passes read the file side by side: the full decode is the long one,
  // and the others need not wait for it.
  const loudness = expect.loudness;
  const decoders = Math.max(1, Math.floor(options.decoders
    ?? Math.min(6, Math.floor(availableParallelism() / 2), Math.floor(expect.frames / expect.fps / DECODE_STRETCH))));
  const passes = {
    decoded: track(decode(ffmpeg, ffprobe, file, decoders, signal)),
    probed: track(run(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,sample_rate,nb_frames,duration", "-of", "json", ...fileInput(file)], signal)),
    measured: wantsAudio && loudness
      ? track(run(ffmpeg, ["-hide_banner", ...fileInput(file), "-vn", "-af", `loudnorm=I=${loudness.integrated}:TP=${loudness.truePeak}${loudness.range !== undefined ? `:LRA=${loudness.range}` : ""}:print_format=json`, "-f", "null", "-"], signal))
      : null,
  };

  checks.push("decode");
  const decoded = await passes.decoded;
  const errors = decoded.stderr.trim();
  if (decoded.code !== 0 || errors) {
    findings.push({ code: "decode-errors", message: `the file does not decode cleanly: ${errors.split("\n").slice(0, 3).join(" | ") || `ffmpeg exited ${decoded.code}`}` });
    // Nothing else can be trusted about a file that does not decode: the other passes are ended (auditDelivery), not waited for.
    return { passed: false, checks, findings, frames: null, loudness: null };
  }

  checks.push("streams");
  const probed = await passes.probed;
  if (probed.code !== 0) throw new MeasureError("unreadable", `ffprobe could not read ${file}: ${probed.stderr.slice(-400)}`);
  const streams = (JSON.parse(probed.stdout.toString()) as { streams: Stream[] }).streams;
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  const wanted = { codec: expect.videoCodec ?? "h264", pixelFormat: expect.pixelFormat ?? "yuv420p", width: expect.width, height: expect.height, fps: expect.fps };
  const got = video ? { codec: video.codec_name, pixelFormat: video.pix_fmt, width: video.width, height: video.height, fps: Math.round(rate(video.avg_frame_rate) * 1000) / 1000 } : null;
  if (!got || got.codec !== wanted.codec || got.pixelFormat !== wanted.pixelFormat || got.width !== wanted.width || got.height !== wanted.height || Math.abs(got.fps - wanted.fps) > 0.01) {
    findings.push({ code: "wrong-video", message: got ? `the video is ${got.codec} ${got.pixelFormat} ${got.width}×${got.height} at ${got.fps} fps, not ${wanted.codec} ${wanted.pixelFormat} ${wanted.width}×${wanted.height} at ${wanted.fps} fps` : "the file has no video stream", measured: got, expected: wanted });
  }
  if (wantsAudio && (!audio || audio.codec_name !== wantedAudio.codec || audio.sample_rate !== String(wantedAudio.sampleRate))) {
    findings.push({ code: "wrong-audio", message: audio ? `the audio is ${audio.codec_name} at ${audio.sample_rate} Hz, not ${wantedAudio.codec} at ${wantedAudio.sampleRate} Hz` : "the file has no audio stream", measured: audio ? { codec: audio.codec_name, sampleRate: Number(audio.sample_rate) } : null, expected: wantedAudio });
  }

  checks.push("duration");
  const frames = video ? (video.nb_frames && Number(video.nb_frames) > 0 ? Number(video.nb_frames) : Math.round(Number(video.duration ?? 0) * expect.fps)) : 0;
  if (video && Math.abs(frames - expect.frames) > 1) {
    findings.push({ code: "wrong-duration", message: `the video lasts ${frames} frames, not ${expect.frames} (± 1)`, measured: frames, expected: expect.frames });
  }
  if (wantsAudio && audio) {
    const seconds = Number(audio.duration ?? 0);
    const wantedSeconds = expect.frames / expect.fps;
    if (!(Math.abs(seconds - wantedSeconds) <= soundTolerance)) {
      findings.push({ code: "wrong-duration", message: `the sound lasts ${seconds.toFixed(2)} s, not the picture's ${wantedSeconds.toFixed(2)} s (± ${soundTolerance})`, measured: seconds, expected: wantedSeconds });
    }
  }

  let heard: DeliveryAudit["loudness"] = null;
  if (passes.measured && loudness && audio) {
    checks.push("loudness");
    const t = loudness;
    const measured = await passes.measured;
    const start = measured.stderr.lastIndexOf("{");
    const end = measured.stderr.lastIndexOf("}");
    if (measured.code !== 0 || start < 0 || end < start) throw new MeasureError("unreadable", `ffmpeg could not measure the loudness of ${file}`);
    const report = JSON.parse(measured.stderr.slice(start, end + 1)) as Record<string, string>;
    // FFmpeg prints -inf for silence
    const level = (v: string | undefined) => (v === "-inf" ? -Infinity : Number(v));
    const integrated = level(report.input_i);
    const truePeak = level(report.input_tp);
    if (integrated === -Infinity) {
      heard = { integrated: null, truePeak: null };
      findings.push({ code: "loudness-off", part: "silent", message: `the sound is silent, not ${t.integrated} LUFS`, measured: { integrated: null, truePeak: null }, expected: { integrated: t.integrated, truePeak: t.truePeak } });
    } else {
      heard = { integrated, truePeak };
      const levelOff = !(Math.abs(integrated - t.integrated) <= loudnessTolerance);
      const peakOver = !(truePeak <= t.truePeak + peakTolerance);
      if (levelOff || peakOver) {
        findings.push({
          code: "loudness-off", part: levelOff && peakOver ? "integrated-and-true-peak" : levelOff ? "integrated" : "true-peak",
          message: `the loudness is ${integrated} LUFS with a true peak of ${truePeak} dBTP, not ${t.integrated} ± ${loudnessTolerance} LUFS under ${t.truePeak} dBTP`,
          measured: { integrated, truePeak }, expected: { integrated: t.integrated, truePeak: t.truePeak },
        });
      }
    }
  }

  return { passed: findings.length === 0, checks, findings, frames: video ? frames : null, loudness: heard };
}
