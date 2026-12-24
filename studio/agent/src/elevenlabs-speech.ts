// ---------------------------------------------------------------------------
// Speech through ElevenLabs (avg-8hs.1)
// ---------------------------------------------------------------------------
// `pva_synthesize_speech` speaks through the local Qwen worker unless the
// caller names provider "elevenlabs" and a voice id: the provider is never
// switched for them. This module is that branch: one paid call, reserved on
// the episode's spend ledger at the profile's price per character, a WAV in
// artifacts/narration/ and a synthesis record beside it.
//
// The record keeps the words ElevenLabs timed while it spoke, so the take
// needs no second paid call: pva_register_take, then pva_align_take with
// provider "synthesis" (studio/episode take-align.ts reads this record by the
// audio's hash).
//
// The model, the output format, the default voice settings and the price are
// @av/elevenlabs' profile; nothing about a voice or a channel is known here.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { join } from "node:path";
import { ELEVENLABS_PROFILES, ElevenLabsError, speechSynthesisUsd, synthesizeSpeech } from "@av/elevenlabs";
import { paidCall, pricedInUsd, type PaidCallTarget, type PaidPrice } from "./spend.js";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { writePlace } from "./trust-guards.js";
import { putNarration } from "./narration-put.js";
import { jsonText } from "./unit-writes.js";

export const ELEVENLABS_PROVIDER = "elevenlabs";
export const ELEVENLABS_SPEECH_PROFILE = "elevenlabs-speech-synthesis";
/** ElevenLabs answers that say no work was done: the reservation is released. */
const NOT_BILLED = new Set(["auth", "quota", "rate-limited", "bad-request", "unreachable"]);

/** What the tool says about ElevenLabs' price and defaults, from the profile. */
export function elevenLabsSpeechTerms(): string {
  const p = ELEVENLABS_PROFILES.speechSynthesis;
  const settings = Object.entries(p.defaultVoiceSettings).map(([k, v]) => `${k} ${v}`).join(", ");
  return `about $${p.usdPerThousandCharacters} per 1000 characters (an estimate), model ${p.defaultModel} unless model is given, voice settings ${settings} unless voiceSettings changes them`;
}

/** The call and its price: by the characters of the text, whatever the model. */
export function elevenLabsSpeechPrice(text: string, model: string = ELEVENLABS_PROFILES.speechSynthesis.defaultModel): PaidPrice {
  return pricedInUsd({ capability: "speech.synthesize", provider: ELEVENLABS_PROVIDER, model }, speechSynthesisUsd(text.length, model), ELEVENLABS_SPEECH_PROFILE);
}

export interface ElevenLabsSpeechRequest {
  /** The workspace the WAV is written in. */
  dir: string;
  /** The episode whose ledger pays. */
  target: PaidCallTarget;
  sceneId: string;
  text: string;
  voiceId: string;
  apiKey: string;
  model?: string;
  languageCode?: string;
  seed?: number;
  voiceSettings?: Record<string, number | boolean>;
  baseUrl?: string;
  signal?: AbortSignal;
  /** Which model was chosen for it, for its record. */
  binding?: ModelBinding;
}

export interface ElevenLabsSpeechResult {
  /** What became of the takes that were the line before, in words; empty when none was. */
  takes: string;
  audioPath: string;
  receiptPath: string;
  durationSeconds: number;
  wordCount: number;
  estimatedCostUsd: number;
  receipt: Record<string, unknown>;
}

export async function synthesizeWithElevenLabs(r: ElevenLabsSpeechRequest): Promise<ElevenLabsSpeechResult> {
  const estimatedCostUsd = speechSynthesisUsd(r.text.length, r.model);
  // Placed before anything is spent, and again at each write: a name linked out of the workspace is refused for free.
  const narrationDir = await writePlace(r.dir, r.dir, join(r.dir, "artifacts", "narration"));
  const audioPath = await writePlace(r.dir, r.dir, join(narrationDir, `${r.sceneId}.wav`));
  const receiptPath = await writePlace(r.dir, r.dir, join(narrationDir, `${r.sceneId}.synthesis.json`));
  let reserveId: string | undefined;
  const speech = await paidCall(
    r.target,
    {
      ...elevenLabsSpeechPrice(r.text, r.model),
      purpose: `speech ${r.sceneId}`,
      binding: r.binding,
    },
    async (spend) => {
      reserveId = spend.reserveId;
      spend.sending();
      try {
        const value = await synthesizeSpeech({
          text: r.text,
          voiceId: r.voiceId,
          apiKey: r.apiKey,
          ...(r.model ? { modelId: r.model } : {}),
          ...(r.languageCode ? { languageCode: r.languageCode } : {}),
          ...(r.seed !== undefined ? { seed: r.seed } : {}),
          ...(r.voiceSettings ? { voiceSettings: r.voiceSettings } : {}),
          ...(r.baseUrl ? { baseUrl: r.baseUrl } : {}),
          ...(r.signal ? { signal: r.signal } : {}),
        });
        return { value, ...(value.requestId ? { providerRequestId: value.requestId } : {}) };
      } catch (e) {
        if (e instanceof ElevenLabsError && NOT_BILLED.has(e.code)) spend.refused();
        throw e;
      }
    },
  );

  const durationSeconds = Math.round(speech.durationSeconds * 1000) / 1000;
  const receipt = {
    provider: ELEVENLABS_PROVIDER,
    ...(r.binding ? { binding: r.binding } : {}),
    endpoint: "POST /v1/text-to-speech/{voice_id}/with-timestamps",
    ...(speech.requestId ? { requestId: speech.requestId } : {}),
    reserveId,
    voiceId: r.voiceId,
    model: speech.modelId,
    outputFormat: speech.outputFormat,
    request: speech.request,
    text: r.text,
    ...(r.languageCode ? { language: r.languageCode } : {}),
    wav: `artifacts/narration/${r.sceneId}.wav`,
    wavSha256: createHash("sha256").update(speech.wav).digest("hex"),
    durationSeconds,
    characters: speech.characters,
    estimatedCost: { amount: estimatedCostUsd, currency: "USD" },
    // When each word is said, as ElevenLabs timed it: what pva_align_take reads with provider "synthesis".
    words: speech.words.map((w) => ({ text: w.text, start: Math.round(w.start * 1000) / 1000, end: Math.round(w.end * 1000) / 1000 })),
    createdAt: new Date().toISOString(),
  };
  const takes = await putNarration(r.dir, r.dir, [{ audioPath, files: [{ path: audioPath, content: speech.wav }, { path: receiptPath, content: jsonText(receipt) }], record: receipt }]);
  return { takes, audioPath, receiptPath, durationSeconds, wordCount: speech.words.length, estimatedCostUsd, receipt };
}
