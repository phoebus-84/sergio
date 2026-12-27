// ---------------------------------------------------------------------------
// Aligning a narration take (avg-8hs.2, ADR-0038)
// ---------------------------------------------------------------------------
// A take's WordTiming — every word of its written text with its start and
// end in the take's audio — measured by forced alignment: Qwen3-ForcedAligner
// in the local voice worker by default, ElevenLabs when a person asks for it,
// never one in place of the other. Two providers measure nothing and cost
// nothing: "derived" reads the words an audio edit carried, "synthesis" the
// words the speech model returned with the audio it made. The provider's words go through the same
// post-processing either way (speech-align.ts); the timing is written beside
// the take and takes.json points at it.
//
// This module reads no environment: the caller supplies the worker's URL,
// the ElevenLabs key and the spend function that pays for its calls.
// ---------------------------------------------------------------------------

import { shownAddress } from "@av/start-environment";
import { editRecordFor } from "./audio-edit.js";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { ELEVENLABS_PROFILES, ElevenLabsError, forcedAlignment } from "@av/elevenlabs";
import { putFiles } from "@studio/contracts/src/guarded-write.mjs";
import { folderNow } from "@studio/contracts/src/folder-now.mjs";
import { orRescue, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { validateNarrationTakes } from "@studio/contracts/src/narration-takes.mjs";
import { readCheckedFile } from "@studio/contracts/src/read-checked.mjs";
import { validateWordTiming } from "@studio/contracts/src/word-timing.mjs";
import { AlignError, mapToText, measureOwnSound, measureSound, ownSound, snapToSilences, type MeasuredSound, type RawWord } from "./speech-align.js";
import { notWritable } from "./inside.js";

export const TAKES_PATH = "artifacts/narration/takes.json";
/** Where a take's timing goes when takes.json names none. */
export const timingPathFor = (takeId: string) => `artifacts/timing/${takeId}.json`;
/** Pauses inside the speech longer than this are reported (judging them is avg-8hs.3). */
export const REPORTED_PAUSE_SECONDS = 0.35;

/**
 * derived: the words an audio edit carried from the takes it was cut from (avg-8hs.5).
 * synthesis: the words the speech model timed while it spoke, kept in the
 * take's synthesis record (avg-8hs.1) — no aligner, no second paid call.
 */
export type AlignProvider = "qwen-local" | "elevenlabs" | "derived" | "synthesis";
export const ALIGN_PROVIDERS: readonly AlignProvider[] = ["qwen-local", "elevenlabs", "derived", "synthesis"];

/** Beside a synthesized WAV: what made it, and the words it returned. */
export const SYNTHESIS_SUFFIX = ".synthesis.json";

/** What a speech tool records beside the audio it made, as far as alignment reads it. */
export interface SynthesisRecord {
  provider: string;
  model?: string;
  /** Hex SHA-256 of the audio the record is about. */
  wavSha256: string;
  /** The words the provider timed, in seconds of that audio. */
  words?: RawWord[];
  /** The model that spoke and why it (ADR-0096); none in a record made before. */
  binding?: unknown;
}

/** The synthesis record of this audio, by the audio's hash; null when no speech tool here made it. What is no regular file is no record, and is not waited on. */
export async function synthesisRecordFor(dir: string, hash: string): Promise<{ path: string; record: SynthesisRecord } | null> {
  const hex = hash.replace(/^sha256:/, "");
  const walk = async (rel: string): Promise<{ path: string; record: SynthesisRecord } | null> => {
    const full = join(dir, rel);
    if (!existsSync(full)) return null;
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        const found = await walk(child);
        if (found) return found;
      } else if (entry.name.endsWith(SYNTHESIS_SUFFIX)) {
        try {
          const record = JSON.parse((await readCheckedFile(dir, join(dir, child))).toString("utf-8")) as SynthesisRecord;
          if (record?.wavSha256 === hex && typeof record.provider === "string") return { path: child, record };
        } catch { /* not a record */ }
      }
    }
    return null;
  };
  return await walk("artifacts") ?? await walk("assets");
}

/** What aligning `minutes` of audio with ElevenLabs is estimated to cost, in US dollars (its profile). */
export const elevenLabsAlignmentUsd = (minutes: number) => minutes * ELEVENLABS_PROFILES.forcedAlignment.usdPerMinute;

export interface AlignTakeOptions {
  /** Whose the change is, for what could not be put in place and is kept. */
  by?: ChangeBy;
  take: string;
  /** Default qwen-local. */
  provider?: AlignProvider;
  /** The take's language when takes.json gives none (ISO 639-1, e.g. "it"). */
  language?: string;
  /** The local voice worker; required for qwen-local. */
  workerUrl?: string;
  /** Which model was chosen to align and why, for the timing's record, given the name the aligner answers with (ADR-0096). */
  binding?: (model: string) => ModelBinding;
  elevenlabs?: {
    apiKey: string;
    baseUrl?: string;
    /** Reserve and settle the call's estimated cost, at the minutes the engine measured of what it sends; may refuse (AlignError "budget"). */
    pay?: <T>(minutes: number, call: () => Promise<T>) => Promise<T>;
    /** The spend `pay` paid it on, once it has: the timing names it (ADR-0102). */
    reserveId?: () => string | undefined;
  };
}

export interface AlignedTake {
  /** The WordTiming written. */
  timing: Record<string, unknown> & { words: { text: string; start: number; end: number }[] };
  /** Relative to the episode. */
  path: string;
  /** Words of the text the aligner did not place (given the gap around them). */
  unmapped: string[];
  /** Pauses inside the speech longer than REPORTED_PAUSE_SECONDS, in seconds. */
  pauses: number[];
  /** What of the take's sound was not sent as it was (OwnSound), when any was. */
  sound?: string[];
}

const sha256 = (bytes: Buffer | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const outside = (base: string, full: string) => {
  const rel = relative(base, full);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel);
};

/** A path takes.json names, confined to the episode — links followed, when the file exists. */
function inEpisode(episodeDir: string, path: unknown, what: string): string {
  const full = typeof path === "string" ? resolve(episodeDir, path) : "";
  if (!full || outside(episodeDir, full)) throw new AlignError("no-such-take", `${what} ${String(path)} is not a file of this episode`);
  let real: string | null = null;
  try {
    real = realpathSync(full);
  } catch {
    /* not there yet (a timing file to write), or missing (reported by the caller) */
  }
  if (real !== null && outside(realpathSync(episodeDir), real)) {
    throw new AlignError("no-such-take", `${what} ${String(path)} leads out of this episode`);
  }
  return full;
}

async function alignLocally(workerUrl: string | undefined, audioPath: string, text: string, language: string): Promise<{ words: RawWord[]; model: string }> {
  if (!workerUrl) throw new AlignError("worker-unreachable", "no voice worker URL was given");
  let response: Response;
  try {
    response = await fetch(`${workerUrl.replace(/\/$/, "")}/align`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ audio_path: audioPath, text, language }),
    });
  } catch {
    throw new AlignError("worker-unreachable", `the voice worker at ${shownAddress(workerUrl)} does not answer: start it (mise run voice-serve)`);
  }
  const body = await response.json().catch(() => undefined) as { words?: RawWord[]; model?: string; detail?: { type?: string; msg?: string }[] } | undefined;
  if (!response.ok) {
    const detail = body?.detail?.[0];
    const known = ["too-long", "unsupported-language", "bad-audio", "empty-text", "model-unavailable"];
    // The worker answered: whatever went wrong, it is not unreachable.
    const code = known.includes(detail?.type ?? "") ? detail!.type as "too-long" : "aligner-failed";
    throw new AlignError(code, `the voice worker could not align: ${detail?.msg ?? `HTTP ${response.status}`}`);
  }
  if (!Array.isArray(body?.words)) throw new AlignError("aligner-failed", "the voice worker answered without words");
  return { words: body.words, model: String(body.model ?? "unknown") };
}

/** The words the edit that made this audio carried; the edit's record names the model. */
function derivedWords(episodeDir: string, hash: string, takeId: string): { words: RawWord[]; model: string } {
  const found = editRecordFor(episodeDir, hash);
  if (!found) throw new AlignError("no-edit", `take "${takeId}": no audio edit in this workspace made this audio (no <file>.edit.json names its hash): align it with qwen-local`);
  if (!found.record.words || found.record.words.length === 0) throw new AlignError("no-edit", `take "${takeId}": the edit ${found.path} carried no words (its clips were not cut from aligned takes): align it with qwen-local`);
  return { words: found.record.words, model: found.path };
}

/** The words the speech model returned with this audio; its record names the provider and model. */
async function synthesisWords(episodeDir: string, hash: string, takeId: string): Promise<{ words: RawWord[]; model: string; provider: string }> {
  const found = await synthesisRecordFor(episodeDir, hash);
  if (!found) throw new AlignError("no-synthesis", `take "${takeId}": no synthesis record in this workspace is about this audio (no <file>${SYNTHESIS_SUFFIX} names its hash): align it with qwen-local or elevenlabs`);
  const words = (found.record.words ?? []).filter((w) => typeof w?.text === "string" && Number.isFinite(w.start) && Number.isFinite(w.end));
  if (words.length === 0) throw new AlignError("no-synthesis", `take "${takeId}": ${found.path} has no word timings (the provider returned none): align it with qwen-local or elevenlabs`);
  return { words, model: found.record.model ?? "unknown", provider: found.record.provider };
}

/** The longest take sent to be aligned: an hour, where it is no larger than MOST_SOUND_BYTES. */
export const MOST_ALIGNED_SECONDS = 3600;

/**
 * How much shorter than its sound a take may be recorded, in seconds, and still
 * be aligned. A decoder gives back the padding of a coded sound's last frame:
 * up to 0.128 s, an AAC frame of 1,024 samples at 8 kHz, however long the take
 * (0.064 s at most was measured, over half an hour). That much is no word.
 */
export const RECORDED_SHORT_SECONDS = 0.15;

async function alignWithElevenLabs(options: AlignTakeOptions["elevenlabs"], audioPath: string, text: string, { id, seconds: takeSeconds }: { id: string; seconds: number }): Promise<{ words: RawWord[]; model: string; sound: string[]; measured: MeasuredSound }> {
  if (!options?.apiKey) throw new AlignError("no-key", "ElevenLabs needs its API key (ELEVENLABS_API_KEY)");
  // Paid by the minute of what is sent, which is the engine's own copy (ADR-0115): takes.json and the file only say how long they are.
  const own = await ownSound(audioPath, { mostSeconds: MOST_ALIGNED_SECONDS });
  const { wav, seconds, notes } = own;
  if (seconds > MOST_ALIGNED_SECONDS) throw new AlignError("too-long", `the take is longer than the ${MOST_ALIGNED_SECONDS / 60} minutes that are sent to be aligned: nothing was reserved or sent`);
  // A timing ends where the take is recorded to: each word past it would be put on that instant. One recorded longer than its sound loses none.
  if (seconds - takeSeconds > RECORDED_SHORT_SECONDS) {
    throw new AlignError("audio-changed", `take "${id}" is recorded as ${takeSeconds} s, and its sound lasts ${seconds.toFixed(3)} s: what is said after the first would be timed at its end. `
      + "Make a WAV of it, since an MP3 may not say its own length, and register it again (pva_register_take). Nothing was reserved or sent");
  }
  // Measured on that copy too, and now: a sound that cannot be measured is refused while it costs nothing, and the timing is as long as what was paid.
  const measured = await measureOwnSound(own, audioPath, takeSeconds);
  const audio = { bytes: wav, name: `${basename(audioPath, extname(audioPath))}.wav` };
  const call = async () => {
    try {
      return await forcedAlignment({ audioPath, audio, text, apiKey: options.apiKey, ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}) });
    } catch (error) {
      if (error instanceof ElevenLabsError) throw new AlignError(error.code, error.message);
      throw error;
    }
  };
  const result = options.pay ? await options.pay(seconds / 60, call) : await call();
  return { words: result.words, model: "forced-alignment", sound: notes, measured };
}

/**
 * Align one take of artifacts/narration/takes.json and write its WordTiming;
 * takes.json then names it. Nothing is written unless the timing is valid.
 */
export async function alignTake(episodeDir: string, options: AlignTakeOptions): Promise<AlignedTake> {
  const provider = options.provider ?? "qwen-local";
  const here = folderNow(episodeDir);
  const takesPath = join(episodeDir, TAKES_PATH);
  const refused = notWritable(episodeDir, takesPath);
  if (refused) throw new AlignError("no-such-take", refused);
  let doc: any;
  try {
    doc = JSON.parse((await readCheckedFile(episodeDir, takesPath)).toString("utf-8"));
  } catch {
    throw new AlignError("no-such-take", `${TAKES_PATH} is missing or not JSON`);
  }
  const problems = validateNarrationTakes(doc);
  if (problems.length > 0) throw new AlignError("no-such-take", `${TAKES_PATH} is not valid: ${problems.map((p) => p.message).join("; ")}`);
  const index = doc.takes.findIndex((t: { id: string }) => t.id === options.take);
  if (index < 0) throw new AlignError("no-such-take", `${TAKES_PATH} has no take "${options.take}"`);
  const take = doc.takes[index];
  const language = take.language ?? options.language;
  if (!language) throw new AlignError("no-language", `take "${take.id}" has no language: give one (e.g. "it")`);

  // Where the timing goes, before anyone is asked to align: that may be paid.
  const path = take.timing?.path ?? timingPathFor(take.id);
  const timingFile = resolve(episodeDir, path);
  const timingRefused = notWritable(episodeDir, timingFile);
  if (timingRefused) throw new AlignError("no-such-take", timingRefused);
  const audioPath = inEpisode(episodeDir, take.audio.path, "audio");
  let audioBytes: Buffer;
  try {
    audioBytes = await readCheckedFile(episodeDir, audioPath);
  } catch {
    throw new AlignError("audio-changed", `${take.audio.path} is missing`);
  }
  if (sha256(audioBytes) !== take.audio.hash) {
    throw new AlignError("audio-changed", `${take.audio.path} is not the audio ${TAKES_PATH} names: record the take again, or update it`);
  }

  const fromSynthesis = provider === "synthesis" ? await synthesisWords(episodeDir, take.audio.hash, take.id) : null;
  const aligned = fromSynthesis
    ?? (provider === "derived"
    ? derivedWords(episodeDir, take.audio.hash, take.id)
    : provider === "elevenlabs"
    ? await alignWithElevenLabs(options.elevenlabs, audioPath, take.text, { id: take.id, seconds: take.audio.durationSeconds })
    : await alignLocally(options.workerUrl, audioPath, take.text, language));
  const sound = "sound" in aligned ? (aligned.sound as string[]) : [];
  const { words, unmapped } = mapToText(take.text, aligned.words);
  const measured = "measured" in aligned ? (aligned.measured as MeasuredSound) : await measureSound(audioPath, take.audio.durationSeconds);
  const timed = snapToSilences(words, measured.silences, measured.durationSeconds);

  const reserveId = provider === "elevenlabs" ? options.elevenlabs?.reserveId?.() : undefined;
  const timing = {
    apiVersion: "studio.video/v1alpha1",
    kind: "WordTiming",
    take: { id: take.id, ...(take.source ? { source: take.source } : {}) },
    audio: { ...take.audio },
    text: take.text,
    ...(take.spokenText ? { spokenText: take.spokenText } : {}),
    language,
    // A synthesis is named by what spoke: its timestamps are that model's, placed against the text it was given.
    alignment: { provider: fromSynthesis ? fromSynthesis.provider : provider === "derived" ? "audio-edit" : provider, model: aligned.model, method: provider === "derived" ? "derived" : "forced", ...(options.binding && !fromSynthesis && provider !== "derived" ? { binding: options.binding(aligned.model) } : {}), ...(reserveId ? { reserveId } : {}), createdAt: new Date().toISOString() },
    words: timed,
    speech: measured.speech,
    energy: measured.energy,
  };
  const timingProblems = validateWordTiming(timing, { audioHash: take.audio.hash });
  if (timingProblems.length > 0) {
    throw new AlignError("alignment-mismatch", `the alignment is not a valid WordTiming: ${timingProblems.map((p) => `${p.code} at ${p.path}`).join("; ")}`);
  }

  const text = `${JSON.stringify(timing, null, 2)}\n`;
  // takes.json as it is now — another take may have been aligned meanwhile —
  // with only this take's timing set; and only if this take is still the one aligned.
  const current = JSON.parse((await readCheckedFile(episodeDir, takesPath)).toString("utf-8"));
  const now = current?.takes?.find?.((t: { id: string }) => t.id === take.id);
  if (!now || now.audio?.hash !== take.audio.hash || now.text !== take.text) {
    throw new AlignError("audio-changed", `take "${take.id}" changed in ${TAKES_PATH} while it was being aligned: align it again`);
  }
  now.timing = { path, hash: sha256(text) };
  const updatedProblems = validateNarrationTakes(current);
  if (updatedProblems.length > 0) throw new Error(`${TAKES_PATH} would not be valid: ${updatedProblems.map((p) => p.message).join("; ")}`);
  // Looked at now: an aligner takes a while, and may have been paid. A timing that may not be put there is kept, and said (ADR-0088).
  await orRescue(episodeDir, [{ path: timingFile, content: text }], options.by, () => here(() => putFiles([{ file: timingFile, content: text }, { file: takesPath, content: `${JSON.stringify(current, null, 2)}\n` }])));

  const pauses = measured.silences
    .filter(([s, e]) => s > 0 && e < measured.durationSeconds && e - s > REPORTED_PAUSE_SECONDS)
    .map(([s, e]) => Math.round((e - s) * 1000) / 1000);
  return { timing, path, unmapped: unmapped.map((i) => words[i]!.text), pauses, ...(sound.length > 0 ? { sound } : {}) };
}
