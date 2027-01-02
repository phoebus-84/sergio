// ---------------------------------------------------------------------------
// Qwen3-TTS on a rented GPU, many lines in one machine run (ADR-0060)
// ---------------------------------------------------------------------------
// pva_synthesize_speech with provider "qwen" and a rented machine (named by the
// call, or the unit's executors.speech) speaks a whole list of lines on ONE
// machine:
//
//   1. every line is checked first: its scene id, a preset speaker or a clone
//      (reference, as long as the voice package says it may be, + its words +
//      the operator's consent record, bound to the reference's hash); nothing is rented for a batch with a bad line;
//   2. the estimate (start + audio seconds guessed from the text) is reserved
//      through the rented door the caller hands it (rented-service.ts: an
//      integration's RentedService, over runRented, the one door every
//      rented run goes through);
//   3. on the machine: a venv over the image's torch, qwen-tts at the version
//      packages/voice pins, torchaudio matched to that torch, the checkpoints
//      at the revisions torch-catalog.json pins downloaded in parallel while
//      pip installs; then packages/voice/rented/qwen_tts_batch.py, sent with
//      the lines on stdin, speaks every line of a mode and seed in one call;
//   4. each WAV comes back over SSH, checked against the hash the machine
//      reported, and is written as artifacts/narration/<sceneId>.wav with its
//      <sceneId>.synthesis.json, as the local worker's takes are;
//   5. the machine is deleted (also on an error or Ctrl-C) and its real cost
//      settled in the ledger.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { audioDuration } from "@av/audio-edit";
import type { RentedEstimate, RentedOutcome, RentedService, RentedWork } from "@av/integration";
import { fingerprint, readEstimates } from "@av/machines";
import { checkVoiceConsent } from "./comfyui-speech.js";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { oweFiles } from "./paid-work.js";
import { VOICE_MODELS, VOICE_PACKAGE } from "./voice-package.js";
import { writePlace } from "./trust-guards.js";
import { putNarration, type SpokenLine } from "./narration-put.js";
import { jsonText, withStaging } from "./unit-writes.js";
import { needHeld, needHeldHash } from "@studio/contracts/src/held-files.mjs";

export const QWEN_RENTED_PROVIDER = "qwen";
/** The job type of the executor estimates this is measured as: one second of speech. */
export const QWEN_TTS_JOB = "qwen-tts-audio-second";
/** Characters of text per second of speech, to guess a batch's length before it is spoken (on the long side). */
export const CHARS_PER_SECOND = 14;
/** Before any measured run: a machine up, qwen-tts installed, the checkpoints downloaded (~3 min in the prototype). */
export const ASSUMED_QWEN_START_SECONDS = 180;
/** Seconds of GPU per second of speech, batched, when the estimates file has no rented profile (RTF ~0.7 measured, rounded up). */
export const ASSUMED_QWEN_SECONDS_PER_AUDIO_SECOND = 0.8;
export const QWEN_SIZES = ["1.7B", "0.6B"] as const;
export type QwenSize = (typeof QWEN_SIZES)[number];
export const DEFAULT_QWEN_SIZE: QwenSize = "1.7B";

const RUNNER = join(VOICE_PACKAGE, "rented", "qwen_tts_batch.py");
const PROFILES = join(VOICE_MODELS, "model-profiles.json");
const CATALOG = join(VOICE_MODELS, "torch-catalog.json");
const PYPROJECT = join(VOICE_PACKAGE, "pyproject.toml");
const SCENE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const REMOTE_DIR = "~/qwen-tts";
const HEREDOC = "PVA_QWEN_TTS_RUNNER";

export interface QwenLine {
  sceneId: string;
  text: string;
  /** A Qwen CustomVoice preset speaker; or none, with a reference. */
  voice?: string;
  /** Workspace-relative recording whose voice is cloned. */
  referenceAudioPath?: string;
  /** Exactly what the reference says. */
  referenceText?: string;
  /** Workspace-relative consent record bound to the reference's hash. */
  voiceConsentPath?: string;
  language?: string;
  instruct?: string;
  seed?: number;
}

interface CheckedLine {
  line: QwenLine;
  mode: "voice" | "clone";
  reference?: { bytes: Buffer; sha256: string };
  consent?: Record<string, unknown>;
}

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** The repository and pinned revision of each checkpoint the batch needs, and the pinned qwen-tts. */
export function qwenPins(size: QwenSize): { voice: string; clone: string; qwenTts: string } {
  const catalog = JSON.parse(readFileSync(CATALOG, "utf-8")) as { size: string; profile: string; repository: string; revision: string }[];
  const of = (profile: string) => {
    const e = catalog.find((c) => c.size === size && c.profile === profile);
    if (!e) throw new Error(`${CATALOG} has no ${size} ${profile} checkpoint`);
    return `${e.repository}@${e.revision}`;
  };
  const pin = /"qwen-tts==([^"]+)"/.exec(readFileSync(PYPROJECT, "utf-8"));
  if (!pin) throw new Error(`${PYPROJECT} pins no qwen-tts version`);
  return { voice: of("custom_voice"), clone: of("base"), qwenTts: pin[1]! };
}

/** The install script for the batch's checkpoints: run with `bash -s`, its output as stderr lines, idempotent. */
export function qwenInstallScript(repos: readonly string[], qwenTts: string): string {
  const runner = readFileSync(RUNNER, "utf-8");
  if (runner.includes(HEREDOC)) throw new Error(`${RUNNER} contains ${HEREDOC}`);
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    "#!/usr/bin/env bash",
    "# Qwen3-TTS for a batch of lines (ADR-0060): written by studio/agent/src/qwen-rented.ts.",
    "set -u",
    "exec 1>&2",
    "T0=$(date +%s); say() { echo \"[qwen-tts +$(( $(date +%s) - T0 ))s] $*\"; }",
    `mkdir -p ${REMOTE_DIR}`,
    // The image's torch is kept (its CUDA matches the GPU): the venv sees it, torchaudio is matched to it.
    "[ -x ~/qwen-venv/bin/python ] || python3 -m venv --system-site-packages ~/qwen-venv || { say 'no venv'; exit 1; }",
    "TV=$(~/qwen-venv/bin/python -c 'import torch; print(torch.__version__.split(\"+\")[0])') || { say 'the image has no torch'; exit 1; }",
    "~/qwen-venv/bin/pip install -q huggingface_hub hf_xet || { say 'pip failed: huggingface_hub'; exit 1; }",
    // The checkpoints download in parallel while qwen-tts installs.
    "PIDS=''",
    ...repos.map((r) => `( ~/qwen-venv/bin/python -c 'import sys; from huggingface_hub import snapshot_download as s; r, v = sys.argv[1].split("@", 1); s(r, revision=v)' ${q(r)} && say ${q(`weights ${r}`)} || { say ${q(`WEIGHTS FAILED: ${r}`)}; exit 1; } ) & PIDS="$PIDS $!"`),
    `~/qwen-venv/bin/pip install -q ${q(`qwen-tts==${qwenTts}`)} soundfile "torchaudio==$TV" || { say 'pip failed: qwen-tts'; exit 1; }`,
    "FAIL=0; for p in $PIDS; do wait $p || FAIL=1; done; [ $FAIL = 0 ] || exit 1",
    `cat > ${REMOTE_DIR}/qwen_tts_batch.py <<'${HEREDOC}'`,
    runner.replace(/\n$/, ""),
    HEREDOC,
    "say \"ready: torch $TV, qwen-tts $(~/qwen-venv/bin/pip show qwen-tts 2>/dev/null | sed -n 's/^Version: //p')\"",
    "",
  ].join("\n");
}

interface Range { min?: number; max?: number }

/** What a line is held to, by the voice package's own data: the worker on this machine holds its requests to the same. */
function lineLimits(kind: "custom_voice" | "base"): (input: string) => { characters: Range; seconds: Range } {
  const { profiles } = JSON.parse(readFileSync(PROFILES, "utf-8")) as { profiles: Record<string, { inputs: { name: string; characters?: Range; seconds?: Range }[] }> };
  return (name) => {
    const input = profiles[kind]?.inputs.find((i) => i.name === name);
    if (!input) throw new Error(`${PROFILES} does not say what ${name} of a ${kind} checkpoint may be`);
    return { characters: input.characters ?? {}, seconds: input.seconds ?? {} };
  };
}

function holdText(what: string, text: string, { max }: Range): void {
  // By character, as the worker counts: an emoji is one.
  const length = [...text].length;
  if (max !== undefined && length > max) throw new Error(`${what} is ${length} characters long; at most ${max}`);
}

/** A cloned voice's recording, measured before a machine is paid to read it. */
async function holdRecording(path: string, file: string, { min = 0, max = Number.POSITIVE_INFINITY }: Range): Promise<void> {
  const seconds = await audioDuration(file).catch((e: Error) => {
    // The last thing FFprobe said, of the file as it was asked for.
    throw new Error(`${path} cannot be measured, so nothing is rented for it: ${e.message.trim().split("\n").pop()!.replaceAll(file, path)}`);
  });
  if (seconds < min || seconds > max) throw new Error(`${path} lasts ${seconds.toFixed(1)} s: a voice is cloned from a recording of ${min} to ${max} s`);
}

/** Every line checked, all problems at once; the clones' references read, measured, and their consent bound. */
export async function checkQwenLines(dir: string, lines: readonly QwenLine[], speakers: readonly string[], languages: readonly string[]): Promise<CheckedLine[]> {
  if (lines.length === 0) throw new Error("lines is empty");
  const problems: string[] = [];
  const seen = new Set<string>();
  const checked: CheckedLine[] = [];
  for (const [i, line] of lines.entries()) {
    const at = `line ${i + 1}${line.sceneId ? ` (${line.sceneId})` : ""}`;
    try {
      if (!SCENE_ID.test(line.sceneId ?? "")) throw new Error("sceneId must contain only letters, numbers, underscores and hyphens");
      if (seen.has(line.sceneId)) throw new Error(`${line.sceneId} is twice in the batch`);
      seen.add(line.sceneId);
      if (!line.text?.trim()) throw new Error("text is empty");
      const limits = lineLimits(line.referenceAudioPath !== undefined ? "base" : "custom_voice");
      holdText("text", line.text, limits("text").characters);
      if (line.language !== undefined && !languages.includes(line.language)) throw new Error(`language ${line.language} is not one of ${languages.join(", ")}`);
      if (line.referenceAudioPath !== undefined) {
        if (line.voice !== undefined) throw new Error("give voice or referenceAudioPath, not both: a reference is the voice");
        if (line.instruct) throw new Error("a cloned voice takes no instruct: its manner is the reference's");
        if (!line.referenceText?.trim()) throw new Error("a clone needs referenceText: exactly what the reference says");
        holdText("referenceText", line.referenceText, limits("reference_text").characters);
        if (!line.voiceConsentPath) throw new Error("a clone needs voiceConsentPath: the operator's consent record for that voice (never made on their behalf)");
        for (const p of [line.referenceAudioPath, line.voiceConsentPath]) {
          if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).includes("..")) throw new Error(`${p} is not a workspace-relative path`);
        }
        const abs = join(dir, line.referenceAudioPath);
        if (!existsSync(abs)) throw new Error(`there is no ${line.referenceAudioPath}`);
        const bytes = await needHeld("media", abs, line.referenceAudioPath);
        const consent = checkVoiceConsent({ absolutePath: join(dir, line.voiceConsentPath), relativePath: line.voiceConsentPath }, { referenceBytes: bytes });
        await holdRecording(line.referenceAudioPath, abs, limits("reference_audio_path").seconds);
        checked.push({ line, mode: "clone", reference: { bytes, sha256: sha256(bytes) }, consent });
      } else {
        if (line.referenceText !== undefined || line.voiceConsentPath !== undefined) throw new Error("referenceText and voiceConsentPath go with referenceAudioPath");
        const voice = (line.voice ?? "").toLowerCase();
        if (!speakers.includes(voice)) throw new Error(`voice must be a Qwen speaker (${speakers.join(", ")}) or a clone (referenceAudioPath + referenceText + voiceConsentPath); got ${line.voice ?? "none"}`);
        checked.push({ line: { ...line, voice }, mode: "voice" });
      }
    } catch (e) {
      problems.push(`${at}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (problems.length > 0) throw new Error(`the batch was not started: ${problems.join("; ")}`);
  return checked;
}

/** Seconds of speech a text should last: a guess on the long side, for the estimate only. */
export const guessedSpeechSeconds = (text: string) => Math.max(1, Math.ceil(text.trim().length / CHARS_PER_SECOND));

/** A batch's work, for its estimate: start + seconds of speech, from measured runs, else the estimates file's rented profiles. */
export function qwenBatchWork(machine: string, lines: readonly { text: string }[]): RentedWork {
  let start = ASSUMED_QWEN_START_SECONDS;
  let perSecond = ASSUMED_QWEN_SECONDS_PER_AUDIO_SECOND;
  try {
    const profiles = readEstimates().profiles.filter((p) => p.job === QWEN_TTS_JOB && p.kind === "rented");
    if (profiles.length > 0) {
      start = Math.max(...profiles.map((p) => p.startSeconds));
      perSecond = Math.max(...profiles.map((p) => p.unitSeconds));
    }
  } catch {
    /* the defaults above */
  }
  const seconds = lines.reduce((n, l) => n + guessedSpeechSeconds(l.text), 0);
  return { machine, job: QWEN_TTS_JOB, units: seconds, assumed: { startSeconds: start, secondsPerUnit: perSecond } };
}

export interface QwenBatchOptions {
  libraryRoot: string;
  /** The workspace's directory: where references are read and the takes written. */
  dir: string;
  /** The rented machine of the machines file. */
  machine: string;
  /** The rented door, bound to the call's unit and signal: it reserves, rents, deletes and settles. */
  rented: RentedService;
  lines: readonly QwenLine[];
  /** The speakers and languages the tool accepts (capability-tools' lists). */
  speakers: readonly string[];
  languages: readonly string[];
  size?: QwenSize;
  owner?: string;
  onLog?: (line: string) => void;
  /** Replace narration already in artifacts/narration for these scene ids. Default false: the batch is refused, before any spend, when a take exists. */
  replace?: boolean;
  /** The cap the operator approved: without it, or under the estimate, nothing starts (the door throws RENTED_APPROVAL_NEEDED). */
  approvedUsd?: number;
  /** For a line's record: which model was chosen for it, now that the machine has said the one it used. */
  binding?: (line: QwenLine, repository: string) => ModelBinding;
}

export interface QwenTake {
  sceneId: string;
  audioPath: string;
  receiptPath: string;
  durationSeconds: number;
  receipt: Record<string, unknown>;
}

export interface QwenBatchResult {
  /** What became of the takes that were the lines before, in words; empty when none was. */
  followed: string;
  takes: QwenTake[];
  rented: Omit<RentedOutcome<unknown>, "result">;
  estimate: RentedEstimate;
  gpu: string | null;
}

interface MachineResult {
  gpu?: string;
  torch?: string;
  models: Record<string, { repo: string; revision: string; load_s?: number; warmup_s?: number }>;
  files: { name: string; mode: "voice" | "clone"; seed: number; sha256: string; seconds: number; sampleRate: number; batch: number; batchSeconds: number; rtf: number | null }[];
}

/** The machine's RESULTS line, checked: one file for each line asked. */
function parseResults(stdout: string, names: readonly string[]): MachineResult {
  const line = stdout.split("\n").reverse().find((l) => l.startsWith("RESULTS "));
  if (!line) throw new Error("the machine's speech runner said nothing it made (no RESULTS line)");
  const value = JSON.parse(line.slice("RESULTS ".length)) as MachineResult;
  const made = new Set((value.files ?? []).map((f) => f.name));
  const lost = names.filter((n) => !made.has(n));
  if (lost.length > 0) throw new Error(`the machine made no audio for ${lost.join(", ")}`);
  return value;
}

/**
 * Speaks every line on one rented machine and writes each as a take. Throws
 * before anything starts when a line is wrong or the estimate does not fit the
 * budget; the machine is deleted whatever happens.
 */
export async function runQwenBatchRented(o: QwenBatchOptions): Promise<QwenBatchResult> {
  const log = o.onLog ?? (() => undefined);
  const machine = await o.rented.machine(o.machine);
  if (!machine.roles.includes("heavy-gpu") && !machine.roles.includes("comfyui")) throw new Error(`${machine.name} has neither the heavy-gpu nor the comfyui role in the library's machines file: speech runs on a GPU machine`);
  const checked = await checkQwenLines(o.dir, o.lines, o.speakers, o.languages);
  // Placed before anything is rented, and again at each write: a folder or a name linked out of the episode is refused for free.
  const narrationDir = await writePlace(o.libraryRoot, o.dir, join(o.dir, "artifacts", "narration"));
  for (const c of checked) {
    for (const f of [`${c.line.sceneId}.wav`, `${c.line.sceneId}.synthesis.json`]) await writePlace(o.libraryRoot, o.dir, join(narrationDir, f));
  }
  if (!o.replace) {
    const there = checked.flatMap((c) => [`${c.line.sceneId}.wav`, `${c.line.sceneId}.synthesis.json`].filter((f) => existsSync(join(narrationDir, f))));
    if (there.length > 0) throw new Error(`the batch was not started: artifacts/narration already has ${there.join(", ")}; narration is never overwritten: use other sceneIds, or say replace: true when the operator asked for it`);
  }
  const size = o.size ?? DEFAULT_QWEN_SIZE;
  const pins = qwenPins(size);
  const modes = [...new Set(checked.map((c) => c.mode))];
  const repos = modes.map((m) => pins[m]);
  const script = qwenInstallScript(repos, pins.qwenTts);
  const work = qwenBatchWork(machine.name, o.lines);
  const estimate = await o.rented.estimate(work);
  const batchId = `b${Date.now().toString(36)}`;
  const remoteOut = `${REMOTE_DIR}/out/${batchId}`;
  const request = {
    out: remoteOut,
    repos: Object.fromEntries(modes.map((m) => [m, pins[m]])),
    jobs: checked.map((c) => ({
      name: c.line.sceneId, mode: c.mode, text: c.line.text, language: c.line.language ?? "auto",
      ...(c.mode === "voice" ? { speaker: c.line.voice, ...(c.line.instruct ? { instruct: c.line.instruct } : {}) } : { ref_audio_b64: c.reference!.bytes.toString("base64"), ref_text: c.line.referenceText }),
      ...(c.line.seed !== undefined ? { seed: c.line.seed } : {}),
    })),
  };
  const clones = checked.filter((c) => c.mode === "clone");
  if (clones.length > 0) log(`${clones.length} clone(s): the reference recording is sent to the rented machine ${machine.name} for this run (consent records checked against its hash; they carry no field about third-party processing)`);
  log(`Qwen3-TTS ${size} on the rented ${o.rented.describe(estimate, "s of speech")}; ${checked.length} line(s), ${modes.join(" + ")}`);

  // Said before the machine is rented: which model speaks each line, and why it.
  for (const c of checked) o.binding?.(c.line, pins[c.mode].split("@")[0]!);
  const outcome = await o.rented.run({
    ...work, unitName: "s of speech", ...(o.approvedUsd !== undefined ? { approvedUsd: o.approvedUsd } : {}),
    recipe: "qwen-tts", fingerprint: fingerprint([...repos, pins.qwenTts]),
    ...(o.owner ? { owner: o.owner } : {}), onLog: log,
  }, async (session) => {
    log(`${machine.name} is up (${session.lease.type}, $${session.lease.pricePerHour}/h): installing qwen-tts ${pins.qwenTts} and ${repos.join(", ")}`);
    const installed = await session.exec("bash -s", { stdin: script, onStderrLine: log, signal: session.signal });
    if (installed.code !== 0) throw new Error(`qwen-tts did not install on ${machine.name} (exit ${installed.code}): ${installed.stderr.split("\n").filter((l) => l.trim()).slice(-4).join(" | ")}`);
    session.ready();
    const spoken = await session.exec(`~/qwen-venv/bin/python ${REMOTE_DIR}/qwen_tts_batch.py`, { stdin: JSON.stringify(request), onStderrLine: log, signal: session.signal });
    if (spoken.code !== 0) throw new Error(`the speech runner failed on ${machine.name} (exit ${spoken.code}): ${spoken.stderr.split("\n").filter((l) => l.trim()).slice(-4).join(" | ")}`);
    const results = parseResults(spoken.stdout, checked.map((c) => c.line.sceneId));
    const rented = {
      machine: machine.name, provider: machine.provider, type: session.lease.type, ...(session.lease.region ? { region: session.lease.region } : {}),
      lease: session.lease.id, pricePerHour: session.lease.pricePerHour, ledger: session.ledger,
    };
    // Every line is fetched first, into a hidden folder of the unit: a failure on the third changes nothing in artifacts/narration.
    return withStaging(o.dir, async (staging) => {
      const parts = new Map<string, string>();
      for (const c of checked) {
        const file = results.files.find((f) => f.name === c.line.sceneId)!;
        const part = join(staging, `${parts.size + 1}.wav`);
        parts.set(c.line.sceneId, part);
        const sink = createWriteStream(part);
        const got = await session.exec(`cat ${remoteOut}/${c.line.sceneId}.wav`, { stdout: sink, signal: session.signal });
        if (!sink.writableFinished) await finished(sink).catch(() => undefined);
        if (got.code !== 0) throw new Error(`${c.line.sceneId}.wav could not be fetched from ${machine.name} (exit ${got.code})`);
        if (await needHeldHash("media", part, `${c.line.sceneId}.wav`) !== file.sha256) throw new Error(`${c.line.sceneId}.wav changed between the machine and the workspace`);
        // Said by a machine that is paid for, and gone with it: owed from here (paid-work.ts).
        oweFiles(o.dir, `speech ${c.line.sceneId}`, [{ path: `${c.line.sceneId}.wav`, temporary: part }]);
      }
      // Nothing is replaced until every line is here (and, unless asked, nothing that exists is replaced at all).
      if (!o.replace) {
        const there = checked.flatMap((c) => [`${c.line.sceneId}.wav`, `${c.line.sceneId}.synthesis.json`].filter((f) => existsSync(join(narrationDir, f))));
        if (there.length > 0) throw new Error(`artifacts/narration got ${there.join(", ")} while the machine was speaking: nothing was overwritten`);
      }
      const takes: QwenTake[] = [];
      const spoken: SpokenLine[] = [];
      const only = o.replace ? {} : { expected: null };
      for (const c of checked) {
        const file = results.files.find((f) => f.name === c.line.sceneId)!;
        const audioPath = join(narrationDir, `${c.line.sceneId}.wav`);
        const model = results.models[c.mode]!;
        const receipt: Record<string, unknown> = {
          provider: QWEN_RENTED_PROVIDER,
          method: c.mode === "voice" ? "custom-voice" : "voice-clone",
          model: { repository: model.repo, revision: model.revision, size },
          ...(o.binding ? { binding: o.binding(c.line, model.repo) } : {}),
          qwenTts: pins.qwenTts,
          ...(c.mode === "voice" ? { speaker: c.line.voice, ...(c.line.instruct ? { instruct: c.line.instruct } : {}) }
            : { reference: { path: c.line.referenceAudioPath, sha256: c.reference!.sha256, textSha256: sha256(c.line.referenceText!) }, consent: c.consent }),
          language: c.line.language ?? "auto",
          seed: file.seed,
          text: c.line.text,
          wav: `artifacts/narration/${c.line.sceneId}.wav`,
          wavSha256: file.sha256,
          durationSeconds: file.seconds,
          batch: { id: batchId, lines: file.batch, seconds: file.batchSeconds, rtf: file.rtf, gpu: results.gpu ?? null, torch: results.torch ?? null },
          rented,
          cost: { amount: null, currency: "USD", paidBy: `rented machine ${machine.name}, lease ${session.lease.id}: the batch's cost is in the ${rented.ledger} ledger` },
          createdAt: new Date().toISOString(),
        };
        const receiptPath = join(narrationDir, `${c.line.sceneId}.synthesis.json`);
        spoken.push({ audioPath, files: [{ path: audioPath, temporary: parts.get(c.line.sceneId)!, ...only }, { path: receiptPath, content: jsonText(receipt), ...only }], record: receipt });
        takes.push({ sceneId: c.line.sceneId, audioPath, receiptPath, durationSeconds: file.seconds, receipt });
      }
      // All the lines, or none: one step in the history (ADR-0088).
      const followed = await putNarration(o.libraryRoot, o.dir, spoken);
      for (const take of takes) log(`${take.sceneId}: ${take.durationSeconds.toFixed(1)} s → artifacts/narration/${take.sceneId}.wav`);
      return { takes, followed, gpu: results.gpu ?? null };
    });
  });
  const { result, ...rented } = outcome;
  // the estimate the run was held to (made again by the door; the same as the one logged unless a run was measured in between)
  return { takes: result.takes, followed: result.followed, gpu: result.gpu, rented, estimate: rented.estimate };
}
