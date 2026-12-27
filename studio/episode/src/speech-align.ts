// ---------------------------------------------------------------------------
// From a provider's words to a take's WordTiming words (avg-8hs.2)
// ---------------------------------------------------------------------------
// Every aligner returns its own tokens: Qwen drops punctuation, a provider
// may split or merge a word, and the word before a pause tends to swallow
// it. A WordTiming's words are the written text's own tokens. This maps the
// provider's words onto them letter by letter, keeps each word out of the
// silences ffmpeg measures, and makes none shorter than 80 ms — the same for
// every provider, measured on a real recital in the spike (ADR-0038).
// ---------------------------------------------------------------------------

import { fileInput } from "@av/media-input";
import { ffmpegOf, ffprobeOf } from "@av/media-input/programs";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type AlignErrorCode =
  | "no-such-take"
  | "no-edit"
  | "audio-changed"
  | "no-language"
  | "worker-unreachable"
  | "model-unavailable"
  | "aligner-failed"
  | "too-long"
  | "unsupported-language"
  | "bad-audio"
  | "empty-text"
  | "no-synthesis"
  | "no-key"
  | "auth"
  | "quota"
  | "rate-limited"
  | "bad-request"
  | "server"
  | "unreachable"
  | "uncertain"
  | "budget"
  | "alignment-mismatch";

/** Why a take could not be aligned; nothing was written. */
export class AlignError extends Error {
  constructor(readonly code: AlignErrorCode, message: string) {
    super(message);
    this.name = "AlignError";
  }
}

export interface RawWord {
  text: string;
  start: number;
  end: number;
}

export interface TimedWord {
  text: string;
  start: number;
  end: number;
  confidence?: number;
}

/** More than this share of tokens without a word is a failed alignment. */
export const MAX_UNMAPPED_SHARE = 0.1;
/** No word is shorter (seconds). */
export const MIN_WORD_SECONDS = 0.08;
/** What ffmpeg's silencedetect counts as silence. */
export const SILENCE = { noise: "-35dB", seconds: 0.1 } as const;

/** Letters and digits only, lower case, without accents: what two spellings of one word share. */
const letters = (s: string) => [...s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));

/** How far ahead a misread stretch may run before the two texts agree again. */
const RESYNC = 12;
const WINDOW = 3;

/**
 * Pair the letters of the text with the letters of the provider's words, in
 * order; where they disagree (a misheard word), skip ahead on either side to
 * the nearest point where three letters agree again.
 */
function pairLetters(a: string[], b: string[]): [number, number][] {
  const pairs: [number, number][] = [];
  const agree = (i: number, j: number) => {
    for (let k = 0; k < WINDOW; k++) if (i + k >= a.length || j + k >= b.length || a[i + k] !== b[j + k]) return k > 0 && (i + k >= a.length || j + k >= b.length);
    return true;
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i++, j++]);
      continue;
    }
    let best: [number, number] | null = null;
    for (let total = 1; total <= 2 * RESYNC && !best; total++) {
      for (let di = 0; di <= Math.min(total, RESYNC) && !best; di++) {
        const dj = total - di;
        if (dj <= RESYNC && agree(i + di, j + dj)) best = [di, dj];
      }
    }
    // No agreement close by: a substitution, letter for letter.
    const [di, dj] = best ?? [1, 1];
    if (!best) pairs.push([i, j]);
    i += di;
    j += dj;
  }
  return pairs;
}

/**
 * The written text's tokens, each with the time of the provider words its
 * letters matched. A provider word matched by several tokens is shared
 * between them by length; a token nothing matched takes the gap between its
 * neighbours with confidence 0. Throws `alignment-mismatch` when more than
 * one token in ten found no word.
 */
export function mapToText(text: string, raw: RawWord[]): { words: TimedWord[]; unmapped: number[] } {
  const tokens = text.split(/\s+/).filter(Boolean);
  const tokenOf: number[] = [];
  const tokenLetters = tokens.flatMap((t, index) => letters(t).map((c) => (tokenOf.push(index), c)));
  const wordOf: number[] = [];
  const wordLetters = raw.flatMap((w, index) => letters(w.text).map((c) => (wordOf.push(index), c)));

  // shares[token] → Map(word → letters matched)
  const shares = tokens.map(() => new Map<number, number>());
  for (const [i, j] of pairLetters(tokenLetters, wordLetters)) {
    const share = shares[tokenOf[i]!]!;
    share.set(wordOf[j]!, (share.get(wordOf[j]!) ?? 0) + 1);
  }
  // Each word's span, cut between the tokens that matched it, by letters matched.
  const spans: { start: number; end: number }[][] = tokens.map(() => []);
  raw.forEach((word, k) => {
    const claimants = shares.flatMap((share, t) => (share.has(k) ? [[t, share.get(k)!] as const] : []));
    const total = claimants.reduce((sum, [, n]) => sum + n, 0);
    let at = word.start;
    for (const [t, n] of claimants) {
      const end = at + ((word.end - word.start) * n) / total;
      spans[t]!.push({ start: at, end });
      at = end;
    }
  });

  // A token with no letters (a dash, an ellipsis, a guillemet) is not said:
  // it is never unmatched, and it sits in the gap where it is written.
  const said = tokens.map((t) => letters(t).length > 0);
  const unmapped = tokens.flatMap((_, t) => (said[t] && spans[t]!.length === 0 ? [t] : []));
  const saidCount = said.filter(Boolean).length;
  if (unmapped.length > saidCount * MAX_UNMAPPED_SHARE) {
    throw new AlignError("alignment-mismatch", `${unmapped.length} of ${saidCount} words found no match in the aligner's words: is this the right text for this audio?`);
  }
  const words: TimedWord[] = tokens.map((t, i) => {
    const s = spans[i]!;
    if (s.length > 0) return { text: t, start: Math.min(...s.map((x) => x.start)), end: Math.max(...s.map((x) => x.end)) };
    return said[i] ? { text: t, start: Number.NaN, end: Number.NaN, confidence: 0 } : { text: t, start: Number.NaN, end: Number.NaN };
  });
  const placed = (x: TimedWord, i: number) => !Number.isNaN(x.start) && (said[i] || spans[i]!.length > 0);
  // Unmatched words fill the gap between their neighbours; unsaid tokens take no time in it.
  words.forEach((word, i) => {
    if (!Number.isNaN(word.start)) return;
    const before = words.slice(0, i).map((x, k) => [x, k] as const).reverse().find(([x, k]) => placed(x, k))?.[0];
    const after = words.slice(i + 1).map((x, k) => [x, k + i + 1] as const).find(([x, k]) => placed(x, k))?.[0];
    word.start = before?.end ?? after?.start ?? 0;
    word.end = said[i] ? after?.start ?? word.start : word.start;
  });
  // In order, never overlapping.
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1]!;
    const word = words[i]!;
    word.start = Math.max(word.start, prev.end);
    word.end = Math.max(word.end, word.start);
  }
  return { words: words.map(round), unmapped };
}

const ms = (n: number) => Math.round(n * 1000) / 1000;
function round(w: TimedWord): TimedWord {
  return { ...w, start: ms(w.start), end: ms(w.end) };
}

/**
 * Keep every word out of the silences and at least MIN_WORD_SECONDS long:
 * a silence that falls in a word leaves it the side with more speech (an end
 * running into a pause is clipped, a start before one moves after it); a
 * short word takes time from a long neighbour.
 */
export function snapToSilences(input: TimedWord[], silences: [number, number][], durationSeconds: number): TimedWord[] {
  const words = input.map((w) => ({ ...w }));
  const said = (w: TimedWord) => letters(w.text).length > 0;
  for (const word of words) {
    if (!said(word)) continue;
    for (const [s, e] of silences) {
      if (e <= word.start || s >= word.end) continue;
      // A silence inside the word: the word is the side with more speech.
      const before = s - word.start;
      const after = word.end - e;
      if (before <= 0 && after <= 0) continue; // the whole word inside a silence: left to the aligner
      if (after > before) word.start = Math.max(word.start, e);
      else word.end = Math.min(word.end, s);
    }
  }
  words.forEach((word, i) => {
    if (!said(word) || word.end - word.start >= MIN_WORD_SECONDS) return;
    const next = words[i + 1];
    const prev = words[i - 1];
    if (next && next.end - next.start > 0.2) {
      word.end = word.start + MIN_WORD_SECONDS;
      next.start = Math.max(next.start, word.end);
    } else if (prev && prev.end - prev.start > 0.2) {
      word.start = Math.max(0, word.end - MIN_WORD_SECONDS);
      prev.end = Math.min(prev.end, word.start);
    } else {
      word.end = Math.min(durationSeconds, word.start + MIN_WORD_SECONDS);
      if (next) next.start = Math.max(next.start, word.end);
    }
  });
  // Nothing past the audio's end.
  for (const word of words) {
    word.end = Math.min(word.end, durationSeconds);
    word.start = Math.min(word.start, word.end);
  }
  return words.map(round);
}

/** The silences ffmpeg measures in the audio, the speech between them, and the audio's length; none of it past `mostSeconds`. */
export async function measureSilences(audioPath: string, mostSeconds = Infinity): Promise<{ silences: [number, number][]; speech: [number, number][]; durationSeconds: number }> {
  let stderr: string;
  let durationSeconds: number;
  try {
    ({ stderr } = await exec(ffmpegOf(), ["-hide_banner", "-nostats", ...fileInput(audioPath), "-af", `silencedetect=noise=${SILENCE.noise}:d=${SILENCE.seconds}`, "-f", "null", "-"], { maxBuffer: 16 * 1024 * 1024 }));
    const { stdout } = await exec(ffprobeOf(), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", ...fileInput(audioPath)]);
    durationSeconds = Number(stdout.trim());
  } catch (error) {
    throw new AlignError("bad-audio", `ffmpeg could not read ${audioPath}: ${(error as Error).message}`);
  }
  if (!(durationSeconds > 0)) throw new AlignError("bad-audio", `${audioPath} has no duration ffprobe can read`);
  const starts = [...stderr.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => Math.max(0, Number(m[1])));
  const ends = [...stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  const whole = starts.map((s, i): [number, number] => [ms(s), ms(ends[i] ?? durationSeconds)]);
  const isPast = mostSeconds < durationSeconds;
  if (isPast) durationSeconds = mostSeconds;
  const silences = isPast ? whole.filter(([s]) => s < mostSeconds).map(([s, e]): [number, number] => [s, Math.min(e, ms(mostSeconds))]) : whole;
  const speech: [number, number][] = [];
  let at = 0;
  for (const [s, e] of silences) {
    if (s - at > 0.02) speech.push([ms(at), ms(s)]);
    at = e;
  }
  if (durationSeconds - at > 0.02) speech.push([ms(at), ms(durationSeconds)]);
  return { silences, speech, durationSeconds };
}

export interface OwnSound {
  /** The sound as PCM in a WAV this engine wrote: its header says what is in it. */
  wav: Buffer<ArrayBuffer>;
  /** Its length, counted in the samples that are in it. */
  seconds: number;
  /** What of the file's sound is not in it as it was, each in a sentence for whoever asked; none for most. */
  notes: string[];
}

/** How long decoding one sound may take: some minutes for an hour of it on a slow machine. */
const DECODE_MS = 10 * 60_000;
/**
 * The most a sound may be, as a file and decoded, in bytes: 256 MiB, which is
 * the largest take that is read (take-register.ts), so that no WAV that is a
 * take is refused for it. Decoded it is held in memory, and once more by the
 * request that sends it. It is 93 minutes of a voice at 24 kHz, 46 of one at
 * 48 kHz, 23 in stereo; an MP3, some ten times smaller, could else ask for
 * gigabytes.
 */
export const MOST_SOUND_BYTES = 256 * 1024 * 1024;
const within = (value: number, least: number, most: number, otherwise: number) => (Number.isInteger(value) && value > 0 ? Math.min(most, Math.max(least, value)) : otherwise);

/** The bytes of a WAV after the sound its header declares that are no chunk of it: sound it holds and does not declare. 0 for any other file. */
async function undeclared(wav: FileHandle): Promise<number> {
  const { size } = await wav.stat();
  const head = Buffer.alloc(12);
  const next = async (at: number, bytes: number) => (await wav.read(head, 0, bytes, at)).bytesRead === bytes;
  if (!(await next(0, 12)) || head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return 0;
  let isPast = false;
  for (let at = 12; at + 8 <= size;) {
    if (!(await next(at, 8))) return 0;
    const id = head.toString("latin1", 0, 4);
    const length = head.readUInt32LE(4);
    const end = at + 8 + length + (length % 2);
    if (isPast && (!/^[ -~]{4}$/.test(id) || end > size + 1)) return size - at;
    if (id === "data") {
      // A length it does not know, as a recorder that was streaming writes it: FFmpeg reads to the end.
      if (length === 0 || length === 0xffffffff) return 0;
      isPast = true;
    }
    at = end;
  }
  return 0;
}

/**
 * A file's sound, decoded into a copy of the engine's own, for a call that is
 * paid by the second (ADR-0115). What a file says of its own length may not be
 * what is in it, and two programs may read it differently; so the copy is what
 * is measured, what is priced and what is sent, and they are one length.
 *
 * The file is opened once, and only if it is a regular one: what is read by
 * that is put in a folder of the system's temporary ones, which FFmpeg reads and
 * which is gone when this returns, so the file may change meanwhile.
 *
 * A WAV of 16 or 24 bits in one or two channels keeps every sample; an MP3 or
 * an M4A is decoded at its own rate and channels to 16 bits, some ten times
 * larger. What is converted, `notes` says: more than two channels are mixed into
 * two, floating point and more than 24 bits become 24, and a rate outside 8 to
 * 192 kHz the nearer of them. So it does of a WAV that holds more than its
 * header declares, of which only that is read.
 *
 * No more than `mostSeconds` and a second is decoded: a longer sound comes back
 * longer than that, for its caller to refuse. One larger than `mostBytes`, as a
 * file or decoded, is refused here (`too-long`).
 */
export async function ownSound(audioPath: string, { mostSeconds, mostBytes = MOST_SOUND_BYTES, signal }: { mostSeconds: number; mostBytes?: number; signal?: AbortSignal }): Promise<OwnSound> {
  const stops = { timeout: DECODE_MS, ...(signal ? { signal } : {}) };
  const tooLarge = (what: string) => new AlignError("too-long", `${audioPath} is ${what} more than ${Math.floor(mostBytes / 1024 / 1024)} MB, the most that is taken of one sound: cut it at a pause, or make it mono. Nothing was reserved or sent`);
  const folder = await mkdtemp(join(tmpdir(), "pva-sound-"));
  const extension = extname(audioPath);
  const copy = join(folder, `sound${/^\.\w{1,8}$/.test(extension) ? extension : ""}`);
  const decoded = join(folder, "decoded");
  try {
    // Not waited on: a pipe opens at once, and is refused.
    const from = await open(audioPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    let held: number;
    try {
      if (!(await from.stat()).isFile()) throw new Error("it is not a file: a folder, a pipe or a device is not read");
      const to = await open(copy, "wx+");
      try {
        const chunk = Buffer.alloc(1024 * 1024);
        for (let at = 0; ;) {
          signal?.throwIfAborted();
          const { bytesRead } = await from.read(chunk, 0, chunk.length, at);
          if (bytesRead === 0) break;
          at += bytesRead;
          if (at > mostBytes) throw tooLarge("a file of");
          await to.write(chunk, 0, bytesRead);
        }
        held = await undeclared(to);
      } finally {
        await to.close();
      }
    } finally {
      await from.close();
    }
    const { stdout } = await exec(ffprobeOf(), ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels,bits_per_sample,bits_per_raw_sample", "-of", "json", ...fileInput(copy)], stops);
    const said = ((JSON.parse(stdout) as { streams?: Record<string, unknown>[] }).streams ?? [])[0];
    if (!said) throw new Error("there is no sound in it");
    const bits = Math.max(Number(said.bits_per_sample) || 0, Number(said.bits_per_raw_sample) || 0);
    const rate = within(Number(said.sample_rate), 8_000, 192_000, 48_000);
    const channels = within(Number(said.channels), 1, 2, 2);
    const bytes = bits > 16 ? 3 : 2;
    await exec(ffmpegOf(), ["-hide_banner", "-loglevel", "error", ...fileInput(copy), "-map", "0:a:0", "-t", String(mostSeconds + 1), "-ac", String(channels), "-ar", String(rate),
      "-fs", String(mostBytes + 1), "-f", bytes === 3 ? "s24le" : "s16le", decoded], stops);
    const pcm = await open(decoded, "r");
    let wav: Buffer<ArrayBuffer>;
    try {
      const { size } = await pcm.stat();
      if (size > mostBytes) throw tooLarge("decoded");
      if (size === 0) throw new Error("there is no sound in it");
      wav = Buffer.alloc(44 + size);
      for (let at = 0; at < size;) {
        const { bytesRead } = await pcm.read(wav, 44 + at, size - at, at);
        if (bytesRead === 0) throw new Error("what was decoded of it could not be read back");
        at += bytesRead;
      }
    } finally {
      await pcm.close();
    }
    const perSecond = rate * channels * bytes;
    const length = wav.length - 44;
    wav.write("RIFF", 0, "latin1");
    wav.writeUInt32LE(36 + length, 4);
    wav.write("WAVEfmt ", 8, "latin1");
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(channels, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(perSecond, 28);
    wav.writeUInt16LE(channels * bytes, 32);
    wav.writeUInt16LE(bytes * 8, 34);
    wav.write("data", 36, "latin1");
    wav.writeUInt32LE(length, 40);
    const seconds = length / perSecond;
    const isFloat = /^pcm_f/.test(String(said.codec_name));
    const notes = [
      ...(held >= perSecond / 20 ? [`the sound was cut to what it declares: the file's header says ${seconds.toFixed(1)} s, and it holds more after them, which was neither sent nor paid`] : []),
      ...(Number(said.channels) > channels ? [`its ${said.channels} channels were mixed into ${channels}`] : []),
      ...(isFloat || bits > 24 ? [`its samples, ${isFloat ? "floating point" : `${bits} bits`}, were sent as 24 bits`] : []),
      ...(Number(said.sample_rate) !== rate ? [`it was sent at ${rate} Hz, not at its own ${said.sample_rate}`] : []),
    ];
    return { wav, seconds, notes };
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error instanceof AlignError) throw error;
    throw new AlignError("bad-audio", `ffmpeg could not read ${audioPath}: ${(error as Error).message.replaceAll(copy, audioPath)}`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** What a timing holds beside its words: where the sound is silent and where it speaks, its length, and its energy. */
export interface MeasuredSound extends Awaited<ReturnType<typeof measureSilences>> {
  energy: { rate: number; values: number[] };
}

/** A sound measured from the file it is in: its energy for as long as the take is said to last. */
export async function measureSound(audioPath: string, takeSeconds: number): Promise<MeasuredSound> {
  return { ...(await measureSilences(audioPath)), energy: await measureEnergy(audioPath, takeSeconds) };
}

/**
 * The same of a sound the engine decoded (`ownSound`): its length is the one it
 * is priced by, never what the file it came from says of itself, and no longer
 * than the take is said to last, past which a WordTiming holds nothing: what
 * was paid for would be refused. `audioPath` is that file, for whoever reads
 * why it could not be measured.
 */
export async function measureOwnSound({ wav }: OwnSound, audioPath: string, takeSeconds: number): Promise<MeasuredSound> {
  const folder = await mkdtemp(join(tmpdir(), "pva-sound-"));
  const copy = join(folder, "sound.wav");
  try {
    await writeFile(copy, wav);
    return { ...(await measureSilences(copy, takeSeconds)), energy: await measureEnergy(copy, takeSeconds) };
  } catch (error) {
    if (error instanceof AlignError) throw new AlignError(error.code, error.message.replaceAll(copy, audioPath));
    throw error;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Samples per second of a take's energy envelope. */
export const ENERGY_RATE = 30;
/** Decoded at this sample rate to measure it. */
const ENERGY_SAMPLE_RATE = 24000;
/** Frames quieter than this RMS (−50 dBFS) carry no voice: they neither set the scale nor move. */
const ENERGY_FLOOR = 10 ** (-50 / 20);
/** The scale is this percentile of the voiced frames, so one click or plosive does not flatten the rest. */
const ENERGY_PERCENTILE = 0.95;

/**
 * The voice's loudness over time — RMS per 1/30 s, divided by the 95th
 * percentile of the voiced frames and capped at 1 — for what moves with the
 * voice (an actor's mouth). Frames under −50 dBFS are 0; a take with none
 * above it is all 0. As many samples as the take lasts at ENERGY_RATE, the
 * last padded with silence.
 */
export async function measureEnergy(audioPath: string, durationSeconds: number): Promise<{ rate: number; values: number[] }> {
  let pcm: Buffer;
  try {
    ({ stdout: pcm } = await exec(ffmpegOf(), ["-hide_banner", "-loglevel", "error", ...fileInput(audioPath), "-ac", "1", "-ar", String(ENERGY_SAMPLE_RATE), "-f", "s16le", "-"],
      { encoding: "buffer", maxBuffer: 1024 * 1024 * 1024 }));
  } catch (error) {
    throw new AlignError("bad-audio", `ffmpeg could not read ${audioPath}: ${(error as Error).message}`);
  }
  const step = ENERGY_SAMPLE_RATE / ENERGY_RATE;
  const total = pcm.length >> 1;
  const rms = Array.from({ length: Math.round(durationSeconds * ENERGY_RATE) }, (_, i) => {
    let sum = 0;
    const end = Math.min(total, (i + 1) * step);
    for (let j = i * step; j < end; j++) sum += (pcm.readInt16LE(j * 2) / 32768) ** 2;
    return end > i * step ? Math.sqrt(sum / (end - i * step)) : 0;
  });
  const voiced = rms.filter((v) => v >= ENERGY_FLOOR).sort((a, b) => a - b);
  const scale = voiced.length > 0 ? voiced[Math.min(voiced.length - 1, Math.floor(ENERGY_PERCENTILE * voiced.length))]! : 0;
  return { rate: ENERGY_RATE, values: rms.map((v) => (scale > 0 && v >= ENERGY_FLOOR ? ms(Math.min(1, v / scale)) : 0)) };
}

