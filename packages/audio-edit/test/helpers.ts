import { execFileSync as withoutBound, type ExecFileSyncOptions } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A program a test runs, ended if it is stuck: a test that times out does not end what it started. */
export const execFileSync = (command: string, args: string[], options: ExecFileSyncOptions = {}): Buffer =>
  withoutBound(command, args, { timeout: 30_000, killSignal: "SIGKILL", ...options }) as Buffer;

export const workdir = () => mkdtempSync(join(tmpdir(), "audio-edit-test-"));

/** A sine of `freq` Hz, `seconds` long, at `db` dBFS peak, 48 kHz mono WAV (float when `float`). */
export function tone(dir: string, name: string, freq: number, seconds: number, db = -12, float = false): string {
  const file = join(dir, name);
  const amp = Math.pow(10, db / 20);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=${amp}*sin(2*PI*${freq}*t):s=48000:d=${seconds}`,
    "-ac", "1", ...(float ? ["-c:a", "pcm_f32le"] : []), file]);
  return file;
}

/** A tone as `tone` makes it, written without FFmpeg: for a test that wants a hundred files. */
export function quickTone(dir: string, name: string, freq: number, seconds: number, db = -12): string {
  const count = Math.round(seconds * 48000);
  const wav = Buffer.alloc(44 + count * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + count * 2, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(count * 2, 40);
  const amp = 32767 * Math.pow(10, db / 20);
  for (let i = 0; i < count; i++) wav.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * freq * i) / 48000)), 44 + i * 2);
  const file = join(dir, name);
  writeFileSync(file, wav);
  return file;
}

/** Silence, then a tone, then silence. */
export function framed(dir: string, name: string, head: number, body: number, tail: number): string {
  const file = join(dir, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `anullsrc=r=48000:cl=mono:d=${head}`,
    "-f", "lavfi", "-i", `aevalsrc=0.35*sin(2*PI*330*t):s=48000:d=${body}`,
    "-f", "lavfi", "-i", `anullsrc=r=48000:cl=mono:d=${tail}`,
    "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1", "-ac", "1", file]);
  return file;
}

/** Pink noise, `seconds` long, 48 kHz mono. */
export function noise(dir: string, name: string, seconds: number, db = -20): string {
  const file = join(dir, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `anoisesrc=color=pink:sample_rate=48000:duration=${seconds}:seed=7`, "-af", `volume=${db}dB`, "-ac", "1", file]);
  return file;
}

/** Mono float samples of a file. */
export function pcm(file: string, from = 0, seconds?: number): Float32Array {
  const buf = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", String(from), ...(seconds ? ["-t", String(seconds)] : []), "-i", file, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { maxBuffer: 512 * 1024 * 1024 });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
}

export const rmsDb = (x: Float32Array) => {
  let s = 0;
  for (const v of x) s += v * v;
  return 20 * Math.log10(Math.sqrt(s / x.length));
};

/** How loud one frequency is, dB of its peak: a tone alone among others, where the window holds whole periods of each. */
export const toneDb = (x: Float32Array, freq: number) => {
  let re = 0;
  let im = 0;
  x.forEach((v, i) => { re += v * Math.cos((2 * Math.PI * freq * i) / 48000); im += v * Math.sin((2 * Math.PI * freq * i) / 48000); });
  return 20 * Math.log10((2 * Math.hypot(re, im)) / x.length + 1e-9);
};

/** Dominant frequency by zero crossings. */
export const frequency = (x: Float32Array) => {
  let crossings = 0;
  for (let i = 1; i < x.length; i++) if ((x[i - 1]! < 0) !== (x[i]! < 0)) crossings++;
  return (crossings / 2) / (x.length / 48000);
};
