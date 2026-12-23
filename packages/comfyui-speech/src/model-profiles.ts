// The speech workflows in the shape every provider's models are read in. Their
// files say what each does and which node saves what; what each placeholder is
// was known only to speech.ts, which fills them, and is declared here
// (test/model-profiles.test.ts holds it to the graphs). The shape is the
// reader's, who holds this to its own type.

import { DEFAULT_NODE_SETTINGS } from "./config.js";
import { DEFAULT_REFERENCE_SECONDS, DEFAULT_SAMPLING, MAX_VOICE_DESCRIPTION, QWEN_NODE_LANGUAGES, QWEN_NODE_SPEAKERS, SAMPLING_LIMITS } from "./speech.js";
import { loadWorkflow, WORKFLOW_NAMES, type WorkflowName } from "./workflows.js";

interface Input { name: string; kind: "text" | "audio"; required: boolean; role?: "source" | "voice-sample" | "transcript" | "voice-description" | "manner"; characters?: { min: number; max: number }; description: string }
type Settings = Record<string, Record<string, unknown>>;

const TEXT: Input = { name: "text", kind: "text", required: true, description: "The sentence to say." };
const REFERENCE: readonly Input[] = [
  { name: "referenceAudio", kind: "audio", required: true, role: "voice-sample", description: "A recording of the voice to learn." },
  { name: "referenceText", kind: "text", required: false, role: "transcript", description: "Exactly what the recording says; without it only its timbre is used." },
];
const SPEECH: Settings = {
  language: { type: "string", enum: [...QWEN_NODE_LANGUAGES], default: "Auto" },
  seed: { type: "integer", minimum: 0, description: "Omitted: a random one, returned." },
  temperature: { type: "number", minimum: SAMPLING_LIMITS.temperature.min, maximum: SAMPLING_LIMITS.temperature.max, default: DEFAULT_SAMPLING.temperature },
  repetitionPenalty: { type: "number", minimum: SAMPLING_LIMITS.repetitionPenalty.min, maximum: SAMPLING_LIMITS.repetitionPenalty.max, default: DEFAULT_SAMPLING.repetitionPenalty },
  device: { type: "string", default: DEFAULT_NODE_SETTINGS.device },
  precision: { type: "string", default: DEFAULT_NODE_SETTINGS.precision },
  attention: { type: "string", default: DEFAULT_NODE_SETTINGS.attention },
  unloadModel: { type: "boolean", default: DEFAULT_NODE_SETTINGS.unloadModelAfterGenerate, description: "Free the GPU's memory after the sentence." },
};
const SIZE: Settings = { model: { type: "string", default: DEFAULT_NODE_SETTINGS.model, description: "The size of the Qwen3-TTS model." } };
const SAVE: Settings = { saveVoiceAs: { type: "string", description: "Also keep the learned voice on the server under this name." } };

const TAKES: Readonly<Record<WorkflowName, { inputs: readonly Input[]; settings: Settings; required?: readonly string[] }>> = {
  speaker: {
    inputs: [TEXT, { name: "instruct", kind: "text", required: false, role: "manner", description: "How to say it." }],
    settings: { speaker: { type: "string", enum: [...QWEN_NODE_SPEAKERS] }, ...SPEECH, ...SIZE },
    required: ["speaker"],
  },
  clone: { inputs: [TEXT, ...REFERENCE], settings: { ...SPEECH, ...SIZE } },
  "saved-voice": {
    inputs: [TEXT],
    settings: { savedVoice: { type: "string", description: "A voice the server has saved." }, ...SPEECH, ...SIZE },
    required: ["savedVoice"],
  },
  "clean-clone": {
    inputs: [TEXT, ...REFERENCE],
    settings: {
      referenceStart: { type: "number", default: 0, description: "Where the part to learn from starts, in seconds." },
      referenceDuration: { type: "number", exclusiveMinimum: 0, default: DEFAULT_REFERENCE_SECONDS, description: "How long it is, in seconds." },
      ...SAVE, ...SPEECH, ...SIZE,
    },
  },
  clean: {
    inputs: [{ name: "inputAudio", kind: "audio", required: true, role: "source", description: "The recording to clean." }],
    settings: {
      start: { type: "number", default: 0, description: "Where the part to keep starts, in seconds." },
      duration: { type: "number", exclusiveMinimum: 0, description: "How long it is, in seconds. Omitted: to the end." },
    },
  },
  design: {
    inputs: [TEXT, { name: "voiceDescription", kind: "text", required: true, role: "voice-description", characters: { min: 1, max: MAX_VOICE_DESCRIPTION }, description: "Who speaks, and how: age, timbre, accent, manner." }],
    settings: { ...SAVE, ...SPEECH, model: { ...SIZE.model, description: "The size of the model that learns the voice, when it is kept." } },
  },
};

function modelProfileOf(name: WorkflowName) {
  const { description, outputs, verifiedOn } = loadWorkflow(name);
  const { inputs, settings, required } = TAKES[name];
  return {
    // A slash, which no workflow of a library can have in its name.
    id: `comfyui:speech/${name}`,
    provider: "comfyui" as const,
    runs: { kind: "workflow" as const, name: `speech/${name}`, origin: "built-in" },
    description,
    inputs: inputs.map((input) => ({ ...input })),
    outputs: Object.keys(outputs).map((role) => ({ kind: "audio" as const, role: role.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`), formats: ["flac"] })),
    parameters: { type: "object" as const, properties: structuredClone(settings), ...(required ? { required: [...required] } : {}), additionalProperties: false as const },
    price: { basis: "machine-time" as const },
    where: { places: ["own-server" as const] },
    ...(verifiedOn ? { verifiedOn } : {}),
  };
}

export const modelProfiles = () => WORKFLOW_NAMES.map(modelProfileOf);
