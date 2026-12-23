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
import { validateModelProfile, type ModelList, type ModelProfile, type ModelProvider, type ModelQuery, type UnusableModel } from "@studio/contracts/src/model-profile.mjs";
import { COMFYUI_CONFIG_RELATIVE } from "./comfyui-speech.js";
import { comfyUiWorkflows } from "./comfyui-workflows.js";
import { readAtlasSettings } from "./location-tools.js";
import { VOICE_MODELS } from "./qwen-rented.js";

// ── The local voice ────────────────────────────────────────────────────────
// Its package is Python, so what it exports is data: a catalogue of
// checkpoints for each backend, and what each kind of checkpoint takes, makes
// and can run on. They are the files its worker reads.

interface Checkpoint {
  size: string;
  profile: string;
  repository: string;
  revision: string;
  expected_disk_bytes: number;
  verified_files: { path: string; size_bytes: number; sha256: string }[];
}

type Places = ModelProfile["where"]["places"];

interface VoiceProfiles {
  backends: Record<string, { catalog: string; description: string; places: Places }>;
  outputs: ModelProfile["outputs"];
  profiles: Record<string, { description: string; places: Places; inputs: ModelProfile["inputs"]; parameters: Record<string, Record<string, unknown>> }>;
}

const voiceData = <T>(file: string): T => JSON.parse(readFileSync(join(VOICE_MODELS, file), "utf-8")) as T;

function localVoiceModels(): ModelProfile[] {
  const { backends, outputs, profiles } = voiceData<VoiceProfiles>("model-profiles.json");
  return Object.values(backends).flatMap((backend) =>
    voiceData<Checkpoint[]>(backend.catalog).map(({ size, profile, repository, revision, expected_disk_bytes, verified_files }): ModelProfile => {
      const kind = profiles[profile];
      if (!kind) throw new Error(`the voice's model-profiles.json does not say what a ${profile} checkpoint takes`);
      return {
        id: `local:${repository}`,
        provider: "local",
        runs: { kind: "checkpoint", name: repository, version: revision },
        description: `${size}, ${backend.description}: ${kind.description}.`,
        inputs: structuredClone(kind.inputs),
        outputs: structuredClone(outputs),
        parameters: { type: "object", properties: structuredClone(kind.parameters), additionalProperties: false },
        price: { basis: "machine-time" },
        where: {
          places: backend.places.filter((place) => kind.places.includes(place)),
          files: verified_files.map(({ path, size_bytes, sha256 }) => ({ file: path, source: `${repository}@${revision}`, sha256, bytes: size_bytes })),
          diskBytes: expected_disk_bytes,
        },
      };
    }));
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
