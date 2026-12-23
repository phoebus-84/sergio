// ---------------------------------------------------------------------------
// The models the studio can reach, in one shape (ADR-0091)
// ---------------------------------------------------------------------------
// Each provider's package declares its models in a file of its own and
// exports them as profiles; none knows the studio, or the others. Here they
// are gathered and held, by type, to the contracts' ModelProfile: a package
// whose shape moves away from it does not compile here, and
// tests/model-profiles.test.ts holds every value to the schema.
//
// A profile says what a model is. What a stage should use it for, and whether
// it was ever tried in a pipeline, are not said here (ADR-0091).
//
// It reads files and nothing else: no provider is asked, no key is needed.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { modelProfiles as codexModels } from "@av/codex-image";
import { modelProfileOf as comfyUiModel, type WorkflowEntry } from "@av/comfyui";
import { modelProfiles as comfyUiSpeechModels } from "@av/comfyui-speech";
import { modelProfiles as elevenLabsModels } from "@av/elevenlabs";
import { modelProfiles as falModels } from "@av/fal-media";
import { modelProfiles as atlasModels } from "@av/worldlabs-atlas";
import { validateModelProfile, type ModelInput, type ModelList, type ModelProfile, type ModelProvider, type ModelQuery, type UnusableModel } from "@studio/contracts/src/model-profile.mjs";
import { COMFYUI_CONFIG_RELATIVE } from "./comfyui-speech.js";
import { comfyUiWorkflows } from "./comfyui-workflows.js";
import { readAtlasSettings } from "./location-tools.js";
import { VOICE_CATALOGS } from "./qwen-rented.js";

// ── The local voice ────────────────────────────────────────────────────────
// Its package is Python: its catalogues are the two JSON files its worker
// reads, and what each kind of checkpoint takes is said here, in the words of
// the worker's own requests (docs/API.md there).

interface Checkpoint {
  size: string;
  profile: "custom_voice" | "base" | "voice_design";
  repository: string;
  revision: string;
  expected_disk_bytes: number;
  verified_files: { path: string; size_bytes: number; sha256: string }[];
}

const SAID: ModelInput = { name: "text", kind: "text", required: true, description: "What to say." };
const VOICES: Readonly<Record<Checkpoint["profile"], { what: string; inputs: readonly ModelInput[]; own: Record<string, Record<string, unknown>>; required?: readonly string[] }>> = {
  custom_voice: {
    what: "speech in one of the model's own voices",
    inputs: [SAID, { name: "instruct", kind: "text", required: false, description: "How to say it." }],
    own: { voice: { type: "string", description: "One of the model's voices." } },
  },
  base: {
    what: "speech in the voice of a recording, with its owner's consent",
    inputs: [
      SAID,
      { name: "reference_audio_path", kind: "audio", required: true, role: "voice-sample", seconds: { min: 3, max: 30 } },
      { name: "reference_text", kind: "text", required: true, description: "Exactly what the recording says." },
    ],
    own: {},
  },
  voice_design: {
    what: "speech in a voice made from a description; it can be installed, and the worker does not speak with it yet",
    inputs: [SAID, { name: "voice_description", kind: "text", required: true, description: "Who speaks, and how." }],
    own: {},
  },
};

function localVoiceModels(): ModelProfile[] {
  return (["mlx", "torch"] as const).flatMap((backend) =>
    (JSON.parse(readFileSync(VOICE_CATALOGS[backend], "utf-8")) as Checkpoint[]).map(({ size, profile, repository, revision, expected_disk_bytes, verified_files }): ModelProfile => ({
      id: `local:${repository}`,
      provider: "local",
      runs: { kind: "checkpoint", name: repository, version: revision },
      description: `${size}, ${backend === "mlx" ? "for Apple Silicon (MLX)" : "for a CPU, CUDA or ROCm (PyTorch)"}: ${VOICES[profile].what}.`,
      inputs: VOICES[profile].inputs.map((input) => ({ ...input })),
      outputs: [{ kind: "audio", role: "speech", formats: ["wav"] }],
      parameters: {
        type: "object",
        properties: { ...structuredClone(VOICES[profile].own), language: { type: "string", default: "auto" }, seed: { type: "integer", minimum: 0 } },
        additionalProperties: false,
      },
      price: { basis: "machine-time" },
      where: {
        // The batch on a rented GPU speaks with these two kinds, at these pins (ADR-0060).
        places: ["this-machine", ...(backend === "torch" && profile !== "voice_design" ? ["rented" as const] : [])],
        files: verified_files.map(({ path, size_bytes, sha256 }) => ({ file: path, source: `${repository}@${revision}`, sha256, bytes: size_bytes })),
        diskBytes: expected_disk_bytes,
      },
    })));
}

// ── ComfyUI's, the library's and the project's own among them ──────────────

const problemsOf = (entry: WorkflowEntry): string[] => entry.problems.filter((p) => p.level === "error").map((p) => p.message);

/** The workflows as models, and those that are not usable, each with why: none is left out in silence. */
function comfyUiModels(libraryRoot: string, channel?: string): ModelList {
  const models: ModelProfile[] = [];
  const unusable: UnusableModel[] = [];
  let entries: WorkflowEntry[] = [];
  try {
    entries = comfyUiWorkflows(libraryRoot, channel);
  } catch (e) {
    // The server's settings do not read: the other providers' models are no less there.
    unusable.push({ id: "comfyui:*", origin: "library", problems: [e instanceof Error ? e.message : `${COMFYUI_CONFIG_RELATIVE}: ${String(e)}`] });
  }
  for (const entry of entries) {
    const model: ModelProfile | null = comfyUiModel(entry);
    // A person writes these files: what the workflow's own check lets through and the shape does not is said, not listed.
    const problems = model ? validateModelProfile("ModelProfile", model).map((p) => `${p.path} ${p.message}`) : problemsOf(entry);
    if (model && problems.length === 0) models.push(model);
    else unusable.push({ id: `comfyui:${entry.name}`, origin: entry.origin, problems: problems.length > 0 ? problems : ["it cannot be read"] });
  }
  return { models: [...models, ...comfyUiSpeechModels()], unusable };
}

// ── The one read ───────────────────────────────────────────────────────────

/** Every model there is, by the question asked. Throws only on a channel or film that is not there. */
export function listModels(libraryRoot: string, question: ModelQuery = {}): ModelList {
  const { channel, provider, input, output } = question;
  if (channel !== undefined) {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(channel) || channel.includes("..")) throw new Error(`"${channel}" is not a slug`);
    if (!existsSync(join(libraryRoot, channel))) throw new Error(`there is no channel or film ${channel} in the library`);
  }
  const asked = (name: ModelProvider) => provider === undefined || provider === name;
  const comfyUi = asked("comfyui") ? comfyUiModels(libraryRoot, channel) : { models: [], unusable: [] };
  const all: ModelProfile[] = [
    ...(asked("fal") ? falModels() : []),
    ...comfyUi.models,
    ...(asked("codex") ? codexModels() : []),
    ...(asked("local") ? localVoiceModels() : []),
    ...(asked("elevenlabs") ? elevenLabsModels() : []),
    ...(asked("atlas") ? atlasModels(readAtlasSettings(libraryRoot).credits) : []),
  ];
  return {
    models: all.filter((model) =>
      (input === undefined || model.inputs.some((i) => i.kind === input)) && (output === undefined || model.outputs.some((o) => o.kind === output))),
    unusable: comfyUi.unusable,
  };
}
