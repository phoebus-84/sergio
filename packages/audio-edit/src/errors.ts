export type AudioEditErrorCode = "bad-recipe" | "missing-source" | "bad-audio" | "ffmpeg-failed" | "short-render" | "cancelled";

export class AudioEditError extends Error {
  constructor(readonly code: AudioEditErrorCode, message: string, readonly path?: string) {
    super(message);
    this.name = "AudioEditError";
  }
}
