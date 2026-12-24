// ---------------------------------------------------------------------------
// Who speaks a line, and who times one (ADR-0096)
// ---------------------------------------------------------------------------
// Speech is asked for in five ways (a voice of the model's, a recording, one
// whose words are known, a voice enrolled, one described), and four providers
// answer. `provider` names one in the call, and works as it did; with none,
// the model chosen for that kind of work in the unit says who speaks: it is a
// person's choice, written down, and never a provider tried after another.
// ---------------------------------------------------------------------------

import { modelProfiles as elevenLabsModels } from "@av/elevenlabs";
import { WORKERS } from "@studio/contracts/src/model-choice.mjs";
import { rolesOf } from "@studio/contracts/src/model-roles.mjs";
import { gatherModels } from "./model-list.js";
import { ModelRefused, modelFor, ranOn, saidFor, type Chosen, type ModelAsk, type ModelBinding, type ModelUnit } from "./model-choice.js";
import { type Runs } from "./model-runs.js";
import { modelAsked } from "./models-asked.js";
import { COMFYUI_PROVIDER, speechModelId } from "./comfyui-speech.js";
import { ELEVENLABS_PROVIDER } from "./elevenlabs-speech.js";

/** The voice worker, by the name a call has always given it. */
export const WORKER_PROVIDER = "qwen-local";
const WORKER = "local:worker";

/** What a speech call says of the voice: as much as the kind of work turns on. */
export interface VoiceAsk { voice?: string | undefined; referenceAudioPath?: string | undefined; referenceText?: string | undefined; cleanReference?: boolean | undefined; voiceDesign?: string | undefined; /** ElevenLabs alone: which of its models. */ model?: string | undefined; [input: string]: unknown }

/** The kind of work a line is, by its voice. */
export function speechWork(p: VoiceAsk): string {
  if (p.voiceDesign !== undefined) return "speech-in-a-described-voice";
  if (p.referenceAudioPath !== undefined) return p.referenceText ? "speech-like-a-transcribed-sample" : "speech-like-a-sample";
  // Enrolled, the recording and its words are the worker's already.
  return p.voice?.startsWith("clone:") ? "speech-like-a-transcribed-sample" : "speech-from-text";
}

/** The ComfyUI workflow a line's voice needs. */
function speechWorkflow(p: VoiceAsk): string {
  if (p.voiceDesign !== undefined) return "design";
  if (p.referenceAudioPath !== undefined) return p.cleanReference ? "clean-clone" : "clone";
  return p.voice?.startsWith("saved:") ? "saved-voice" : "speaker";
}

export function speaksHere(model: Parameters<Runs>[0]): string | null {
  if (model.id === WORKER || model.provider === "elevenlabs" || model.id.startsWith(speechModelId(""))) return null;
  if (model.provider === "local") return `the voice worker speaks with the model it holds: choose ${WORKER} for it, or have the call name a rented machine and its modelSize`;
  return "this tool speaks with the voice worker, the ComfyUI server's speech workflows or ElevenLabs alone";
}

/** What a line must say of its voice for a model to speak it: each has voices of its own. */
export function voiceNeeded(model: Parameters<Runs>[0]): string | null {
  if (model.id === WORKER) return "the line's voice is one the worker holds: a speaker of its model in `voice`, or none, or one enrolled with it (clone:<id>), and never a recording, a saved voice or a voiceId";
  if (model.provider === "elevenlabs") return "the call gives voiceId, the ElevenLabs voice that speaks, and nothing of another provider's voices (voice, instruct)";
  return {
    [speechModelId("speaker")]: "`voice` names one of the model's speakers",
    [speechModelId("saved-voice")]: "`voice` is one saved on the server (saved:<name>), with its owner's consent (voiceConsentPath)",
    [speechModelId("clone")]: "the call gives referenceAudioPath without cleanReference, and its owner's consent (voiceConsentPath)",
    [speechModelId("clean-clone")]: "the call gives referenceAudioPath and cleanReference, and its owner's consent (voiceConsentPath)",
    [speechModelId("design")]: "the call describes the voice (voiceDesign)",
  }[model.id] ?? null;
}

/** The model of ElevenLabs that does a kind of work. */
const elevenLabsModel = (role: string) => elevenLabsModels().find((model) => rolesOf(model).includes(role))!;
const elevenLabs = (role: string): string => elevenLabsModel(role).id;
const spokenWith = () => elevenLabsModel("speech-from-text");

const NAMES = { local: WORKER_PROVIDER, comfyui: COMFYUI_PROVIDER, elevenlabs: ELEVENLABS_PROVIDER } as Record<string, string>;
const providerOf = ({ binding }: Chosen) => NAMES[binding.provider]!;

export interface Speaker {
  /** As the tool's `provider` names it. */
  provider: string;
  /** Null when the call names who speaks, and when nobody is chosen: the tool then says what its worker lacks. */
  chosen: Chosen | null;
}

/**
 * The unit's choice, for a call that names a provider and no model: taken or
 * refused when it is one of that provider's, or cannot be read. Null when it
 * is another's, or there is none: the call is then for whom it names.
 */
function chosenOf(libraryRoot: string, { role, unit, runs }: ModelAsk, provider: string): Chosen | null {
  const [said] = saidFor(role, unit ? { libraryRoot, ...unit } : undefined).choices;
  if (!said || said.rule === "default" || (said.model !== undefined && NAMES[said.model.slice(0, said.model.indexOf(":"))] !== provider)) return null;
  return modelFor(libraryRoot, { role, unit, runs, quiet: true });
}

/** Who speaks a line: whom the call names, else who is chosen for it in the unit. */
export function speakerFor(libraryRoot: string, unit: ModelUnit | undefined, p: VoiceAsk & { provider?: string | undefined; model?: string | undefined }): Speaker {
  const role = speechWork(p);
  if (p.provider !== undefined) {
    const chosen = p.model === undefined ? chosenOf(libraryRoot, { role, unit, runs: speaksHere }, p.provider) : null;
    // A workflow of the ComfyUI server's is told by the line's voice: whoever names the server has the one its voice needs.
    return { provider: p.provider, chosen: chosen?.binding.provider === "comfyui" && chosen.binding.model !== speechModelId(speechWorkflow(p)) ? null : chosen };
  }
  if (saidFor(role, unit ? { libraryRoot, ...unit } : undefined).choices.length === 0) return { provider: WORKER_PROVIDER, chosen: null };
  const chosen = modelFor(libraryRoot, { role, unit, runs: speaksHere, quiet: true });
  const needed = speechModelId(speechWorkflow(p));
  if (chosen.binding.provider === "comfyui" && chosen.binding.model !== needed) {
    const { rule, from, model } = chosen.binding;
    throw new ModelRefused({ code: "not-this-tool", rule, ...(from ? { from } : {}), ...(model ? { model } : {}), reason: `${from ?? rule} says ${model} for ${role}, and this line's voice is spoken by ${needed}: name the provider in the call ("${COMFYUI_PROVIDER}"), or choose that one` });
  }
  return { provider: providerOf(chosen), chosen };
}

/** What a line's record says of its model, for the provider that speaks it. `checkpoint`: of a rented machine, what it was given. */
export function spokenBy(libraryRoot: string, unit: ModelUnit | undefined, p: VoiceAsk, { provider, chosen }: Speaker, checkpoint?: string): ModelBinding {
  if (provider === ELEVENLABS_PROVIDER && p.model !== undefined && p.model !== (chosen?.profile ?? spokenWith()).runs.name) {
    // One of its models, by the name it gives them: declared under an id of the studio's, or by nobody.
    const declared = elevenLabsModels().find(({ runs }) => runs.name === p.model);
    const call = { from: "model", model: declared?.id ?? `${ELEVENLABS_PROVIDER}:${p.model}`, undeclared: `the studio has no declaration of this model of ElevenLabs, only of ${elevenLabsModels().filter((model) => rolesOf(model).includes("speech-from-text")).map(({ runs }) => runs.name).join(", ")}: its price and its limits are not known` };
    return modelFor(libraryRoot, { role: speechWork(p), unit, call }).binding;
  }
  if (chosen) {
    modelAsked(chosen.binding);
    return chosen.binding;
  }
  const model = checkpoint ? `local:${checkpoint}` : provider === COMFYUI_PROVIDER ? speechModelId(speechWorkflow(p)) : provider === ELEVENLABS_PROVIDER ? elevenLabs("speech-from-text") : WORKER;
  const { binding } = modelFor(libraryRoot, { role: speechWork(p), unit, call: { from: "provider", model, asItIs: true, undeclared: "the machine was given a model the studio does not declare" } });
  return checkpoint ? ranOn(binding, "rented") : binding;
}

/** The name of the model of ElevenLabs that speaks a line: the call's, else the one chosen for the unit; undefined is the package's default. */
export const elevenLabsSpeaks = (p: { model?: string | undefined }, { chosen }: Speaker): string | undefined => p.model ?? (chosen?.binding.provider === ELEVENLABS_PROVIDER ? chosen.profile?.runs.name : undefined);

/** Which checkpoint the voice worker loaded, as it says of the files themselves (`source_of`, in packages/voice): `verified` when their hashes are those its catalogue pins. */
export interface LoadedCheckpoint { repository?: string | null; revision?: string | null; verified?: boolean }

const lastOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Why what the worker said names no model of the studio's. */
function unnamed({ source, folder, used, fake }: WorkerSaid): string {
  if (fake) return "the voice worker is in fake mode: no model spoke";
  if (used) return `the voice worker says it used ${lastOf(used)}, which no profile declares`;
  const named = source?.repository ? `${source.repository}${source.revision ? `@${source.revision}` : ""}` : undefined;
  if (source?.verified) return `the voice worker loaded ${named}, which no profile declares`;
  const from = folder ? ` from ${lastOf(folder)}` : "";
  if (source) return `the files the voice worker loaded${from} are not those of a checkpoint in its catalogue${named ? ` (their download record says ${named})` : ""}, so this proves no model: install the catalogue's again to have it said`;
  return `the voice worker does not say which checkpoint it loaded${from}: update it and start it again to have it said`;
}

interface WorkerSaid {
  source?: LoadedCheckpoint | null | undefined;
  /** Where it loaded it from: said to a person, and never taken for what is in it. */
  folder?: string | null | undefined;
  /** A model it names, which is none of its checkpoints: its aligner. */
  used?: string | undefined;
  /** It made silence, for a test. */
  fake?: boolean;
}

/** The voice worker's choice, now that it has said which model it loaded: by its files, never by the folder they were in. */
export function heldBy(libraryRoot: string, binding: ModelBinding, said: WorkerSaid): ModelBinding {
  const { source } = said;
  const held = source?.verified ? gatherModels(libraryRoot, { provider: "local" }).models.find(({ runs }) => runs.name === source.repository && runs.version === source.revision) : undefined;
  const { note, ...known } = binding;
  const { note: unsaid } = WORKERS.find(({ id }) => id === WORKER)!;
  // What else the choice's note says holds, whatever the worker says of its model.
  const more = note?.replace(unsaid, "").replace(/^; /, "");
  const noted = (...notes: (string | undefined)[]) => { const all = notes.filter(Boolean); return all.length > 0 ? { note: all.join("; ") } : {}; };
  if (held) return { ...known, model: held.id, ...(held.revision ? { revision: held.revision } : {}), declared: true, ...noted(more) };
  return { ...known, declared: false, ...noted(unnamed(said), more) };
}

// ── The words' timing ──────────────────────────────────────────────────────

export function alignsHere(model: Parameters<Runs>[0]): string | null {
  return model.id === WORKER || model.provider === "elevenlabs" ? null : "this tool aligns with the voice worker or ElevenLabs alone";
}

/** Who times a take's words, and why; no binding when nobody is asked: the words come with an edit or with the speech. */
export function alignerFor(libraryRoot: string, unit: ModelUnit | undefined, provider?: string): { provider: string; binding: ModelBinding | null } {
  if (provider === "derived" || provider === "synthesis") return { provider, binding: null };
  const ask: ModelAsk = { role: "words-timed", unit, runs: alignsHere };
  const own = provider === undefined ? null : chosenOf(libraryRoot, ask, provider);
  const call = provider === undefined ? undefined : { from: "provider", model: provider === ELEVENLABS_PROVIDER ? elevenLabs("words-timed") : WORKER };
  if (own) modelAsked(own.binding);
  const chosen = own ?? modelFor(libraryRoot, { ...ask, ...(call ? { call } : {}) });
  return { provider: providerOf(chosen), binding: chosen.binding };
}
