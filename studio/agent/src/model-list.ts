// ---------------------------------------------------------------------------
// Every provider's models, gathered in one shape (ADR-0091)
// ---------------------------------------------------------------------------
// Each provider's package declares its models in a file of its own and
// exports them as profiles; none knows the studio, or the others. Here they
// are gathered and held, by type, to the contracts' ModelProfile: a package
// whose shape moves away from it does not compile here, and
// tests/model-profiles.test.ts holds every value to the schema.
//
// A profile says what a model is. Which kinds of work its types fit is
// computed here (`satisfies`, ADR-0092), and is no leave to use it for them:
// whether it was ever tried in a pipeline is not said here.
//
// It reads files and nothing else: no provider is asked, no key is needed.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { modelProfiles as codexModels } from "@av/codex-image";
import { BUILT_IN, modelProfileOf as comfyUiModel, type WorkflowEntry } from "@av/comfyui";
import { modelProfiles as comfyUiSpeechModels } from "@av/comfyui-speech";
import { modelProfiles as elevenLabsModels } from "@av/elevenlabs";
import { modelProfiles as falModels } from "@av/fal-media";
import { modelProfiles as atlasModels } from "@av/worldlabs-atlas";
import { validateModelProfile, type ModelList, type ModelProfile, type ModelProvider, type ModelQuery, type UnusableModel } from "@studio/contracts/src/model-profile.mjs";
import { rolesOf } from "@studio/contracts/src/model-roles.mjs";
import { canonicalJson } from "@studio/contracts/src/receipt.mjs";
import { readAtlasSettings } from "./atlas-settings.js";
import { COMFYUI_CONFIG_RELATIVE, comfyUiWorkflows, workflowDefaults } from "./comfyui-library.js";
import { VOICE_MODELS } from "./voice-package.js";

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

/** The folder the worker keeps a checkpoint in, by what its catalogue says of it: ModelSpec.directory_name, in packages/voice. */
const folderOf = ({ size, profile }: Checkpoint, backend: string) => `qwen3-tts-${size.toLowerCase()}-${profile.replaceAll("_", "")}-${backend === "mlx" ? "8bit" : "torch"}`;

/** Which checkpoint of the catalogues is in a folder the worker names: its id in the list, or undefined. */
export function voiceIn(folder: string): string | undefined {
  const { backends } = voiceData<VoiceProfiles>("model-profiles.json");
  for (const [backend, { catalog }] of Object.entries(backends)) {
    const found = voiceData<Checkpoint[]>(catalog).find((one) => folderOf(one, backend) === folder.toLowerCase());
    if (found) return `local:${found.repository}`;
  }
  return undefined;
}

interface VoiceProfiles {
  backends: Record<string, { catalog: string; description: string; places: Places }>;
  outputs: ModelProfile["outputs"];
  profiles: Record<string, { description: string; places: Places; inputs: ModelProfile["inputs"]; parameters: Record<string, Record<string, unknown>>; required?: string[]; moreParameters?: true }>;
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
        parameters: {
          type: "object", properties: structuredClone(kind.parameters), ...(kind.required ? { required: [...kind.required] } : {}), additionalProperties: kind.moreParameters === true,
        },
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

const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** One workflow as a model, or why it is none. What throws, throws for this file alone. */
function comfyUiEntry(libraryRoot: string, entry: WorkflowEntry): { model: ModelProfile } | { unusable: UnusableModel } {
  const wrong = (problems: string[]) => ({
    unusable: {
      id: `comfyui:${entry.name}`, origin: entry.origin,
      ...(entry.origin === BUILT_IN ? {} : { file: relative(libraryRoot, entry.path).split("\\").join("/") }),
      problems,
    },
  });
  if (!entry.workflow) return wrong(entry.problems.filter((p) => p.level === "error").map((p) => p.message));
  let model: ModelProfile | null;
  try {
    model = comfyUiModel(entry);
  } catch {
    return wrong(["a part of its declaration is not of the kind it must be"]);
  }
  if (!model) return wrong(["it is not usable"]);
  // A person writes these files: what the workflow's own check lets through and the shape does not is said, not listed.
  const problems = validateModelProfile("ModelProfile", model).map((p) => `${p.path} ${p.message}`);
  // The file is what is run: its bytes are the revision, as in a run's record.
  return problems.length > 0 ? wrong(problems) : { model: { ...model, revision: entry.sha256 } };
}

/** The workflows as models, and those that are not usable, each with why: none is left out in silence. */
function comfyUiModels(libraryRoot: string, channel?: string): Omit<ModelList, "roles"> {
  const models: ModelProfile[] = [];
  const unusable: UnusableModel[] = [];
  let defaults: Record<string, Record<string, unknown>> = {};
  try {
    defaults = workflowDefaults(libraryRoot);
  } catch (e) {
    // The server's settings do not read: its workflows are no less there, with their own defaults.
    unusable.push({ id: "comfyui:*", origin: "library", file: COMFYUI_CONFIG_RELATIVE.split("\\").join("/"), problems: [sentence(e)] });
  }
  for (const entry of comfyUiWorkflows(libraryRoot, channel, { defaults, insideOnly: true })) {
    const read = comfyUiEntry(libraryRoot, entry);
    if ("model" in read) models.push(read.model); else unusable.push(read.unusable);
  }
  return { models: [...models, ...comfyUiSpeechModels()], unusable };
}

// ── All of them ────────────────────────────────────────────────────────────

/** Which revision of a model a run is a run of: the version it says, or else what it declares of itself, by its hash. */
const revisionOf = ({ runs: { kind, name, version }, inputs, outputs, parameters }: ModelProfile): string =>
  version ?? createHash("sha256").update(canonicalJson({ kind, name, inputs, outputs, parameters })).digest("hex");

/** The models of a provider, or of all, as a channel or a film sees them; and the declarations that cannot be used. */
export function gatherModels(libraryRoot: string, { channel, provider }: Pick<ModelQuery, "channel" | "provider"> = {}): Omit<ModelList, "roles" | "choice"> {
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
  return { models: all.map((model) => ({ ...model, revision: model.revision ?? revisionOf(model), roles: rolesOf(model) })), unusable: comfyUi.unusable };
}
