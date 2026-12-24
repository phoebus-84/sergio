// What a file is, as FFprobe reads it: the little every measure needs first.

import { fileInput } from "@av/media-input";
import { MeasureError, ffprobeOf, run, type Tools } from "./run.js";

export interface MediaFacts {
  /** Seconds, by the container. */
  duration: number;
  video: {
    codec: string | null;
    pixelFormat: string | null;
    width: number;
    height: number;
    fps: number;
    /** Frames, counted by the container when it says, else from the length. */
    frames: number;
    duration: number;
  } | null;
  audio: {
    codec: string | null;
    sampleRate: number;
    channels: number;
    duration: number;
  } | null;
}

interface Stream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  avg_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
  nb_frames?: string;
  duration?: string;
}

const rate = (r: string | undefined): number => {
  const [n, d] = (r ?? "0/1").split("/").map(Number);
  return d ? n! / d : 0;
};

/** A file's streams and length; `unreadable` when FFprobe cannot say. */
export async function probeMedia(file: string, tools: Tools = {}): Promise<MediaFacts> {
  const probed = await run(ffprobeOf(tools), ["-v", "error", "-show_entries",
    "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,sample_rate,channels,nb_frames,duration", "-of", "json", ...fileInput(file)], tools.signal);
  if (probed.code !== 0) throw new MeasureError("unreadable", `ffprobe could not read ${file}: ${probed.stderr.trim().slice(-400)}`);
  let read: { format?: { duration?: string }; streams?: Stream[] };
  try {
    read = JSON.parse(probed.stdout.toString()) as typeof read;
  } catch {
    throw new MeasureError("unreadable", `ffprobe said nothing readable of ${file}`);
  }
  const streams = read.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video");
  const a = streams.find((s) => s.codec_type === "audio");
  const whole = Number(read.format?.duration ?? 0) || 0;
  const fps = v ? Math.round(rate(v.avg_frame_rate) * 1000) / 1000 : 0;
  const videoSeconds = v ? Number(v.duration ?? whole) || whole : 0;
  return {
    duration: whole,
    video: v ? {
      codec: v.codec_name ?? null,
      pixelFormat: v.pix_fmt ?? null,
      width: v.width ?? 0,
      height: v.height ?? 0,
      fps,
      frames: v.nb_frames && Number(v.nb_frames) > 0 ? Number(v.nb_frames) : Math.round(videoSeconds * fps),
      duration: videoSeconds,
    } : null,
    audio: a ? {
      codec: a.codec_name ?? null,
      sampleRate: Number(a.sample_rate ?? 0),
      channels: a.channels ?? 0,
      duration: Number(a.duration ?? whole) || whole,
    } : null,
  };
}
