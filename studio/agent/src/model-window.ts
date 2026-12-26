// ---------------------------------------------------------------------------
// Which model would do a piece of work in a unit now, and what else would (ADR-0096)
// ---------------------------------------------------------------------------
// The one read behind a window that shows, or changes, the model of a unit:
// the choice as a tool would find it, or why it is refused; the others whose
// types fit; and each tool that asks for that work, with what it makes of the
// choice, so that a setting a tool does not follow is never shown as if it
// did. It says of a key whether it is set; a server or a plan is not asked.
// ---------------------------------------------------------------------------

import { WORKERS, chooseModel, wouldDo, type ModelChoice, type ModelWorker } from "@studio/contracts/src/model-choice.mjs";
import type { ModelProfile, ModelProvider } from "@studio/contracts/src/model-profile.mjs";
import { COMFYUI_NOT_CONFIGURED, comfyUiEndpointSet } from "./comfyui-speech.js";
import { COMFYUI_CONFIG_RELATIVE, posix } from "./comfyui-library.js";
import { MACHINES_RELATIVE } from "./machines.js";
import { atlasEnv } from "./location-tools.js";
import { resolveConfig, studioEnvironment } from "./config.js";
import { gatherModels } from "./model-list.js";
import { saidFor, type ModelUnit } from "./model-choice.js";
import { chosenBy } from "./model-pairings.js";
import { TOOL_ROLES, type ToolRoles } from "./tool-roles.js";

type Here = { usable: true } | { usable: false | null; why: string };
type Model = ModelProfile | ModelWorker;

const ASK_STATUS = "pva_capability_status asks";

/** Whether each provider's models can be used on this machine: a key is looked for, and nobody is asked. */
async function hereNow(libraryRoot: string): Promise<(model: Model) => Here> {
  const set = (is: boolean, name: string): Here => (is ? { usable: true } : { usable: false, why: `${name} is not set` });
  const [config, atlas] = await Promise.all([resolveConfig(), atlasEnv()]);
  let server: Here;
  try {
    server = comfyUiEndpointSet(libraryRoot) ? { usable: null, why: `whether the ComfyUI server answers was not asked: ${ASK_STATUS}` } : { usable: false, why: COMFYUI_NOT_CONFIGURED };
  } catch {
    // In these words: what they throw names the file by its place on the machine.
    server = { usable: false, why: `the settings that say where the ComfyUI server is do not read: ${posix(MACHINES_RELATIVE)} or ${posix(COMFYUI_CONFIG_RELATIVE)} in the library, or the file the environment names` };
  }
  const by: Record<ModelProvider, Here> = {
    fal: set(Boolean(config.falKeyRef), "FAL_KEY"),
    elevenlabs: set(Boolean((await studioEnvironment()).ELEVENLABS_API_KEY), "ELEVENLABS_API_KEY"),
    atlas: set(Boolean(atlas.WLT_API_KEY), "WLT_API_KEY"),
    codex: { usable: null, why: `whether the plan is logged in was not asked: ${ASK_STATUS}` },
    local: { usable: null, why: `whether the voice worker answers was not asked: ${ASK_STATUS}` },
    comfyui: server,
  };
  return ({ provider }) => by[provider];
}

/** What a tool makes of the model chosen for the work, or of there being none. */
function said({ picks = { how: "own" } }: ToolRoles, model: Model | null): { uses: boolean | null; said: string } {
  if (picks.how === "own") return { uses: false, said: "it is one model's own tool and always uses that one, whatever is chosen" };
  if (picks.how === "call") return { uses: false, said: `it uses the one its call names (${picks.by}), and does not read the choice` };
  const by = picks.by ? `, unless its call names another (${picks.by})` : "";
  if (!model) return { uses: false, said: `it uses the one chosen${by}: with none, it refuses` };
  const cannot = picks.runs(model);
  if (cannot) return { uses: false, said: `it refuses the one chosen${by}: ${cannot}` };
  const needs = picks.needs?.(model);
  return needs ? { uses: null, said: `it uses the one chosen${by}, when ${needs}: it refuses any other call` } : { uses: true, said: `it uses the one chosen${by}` };
}

/** For a unit and a kind of work: the model that would be chosen now and why, what else would do, and which tools follow it. */
export async function modelChoice(libraryRoot: string, unit: ModelUnit, role: string): Promise<ModelChoice> {
  const { models, unusable } = gatherModels(libraryRoot, { channel: unit.channel });
  const { binding = null, profile, refused = null } = chooseModel({ role, ...saidFor(role, { libraryRoot, ...unit }), models, unusable });
  const here = await hereNow(libraryRoot);
  const by = binding ? chosenBy(libraryRoot, binding) : undefined;
  const chosen: Model | null = binding ? profile ?? WORKERS.find((w) => w.id === (binding.model ?? "local:worker")) ?? null : null;
  const at: Here | null = binding ? here(chosen ?? ({ provider: binding.provider } as Model)) : null;
  const all = new Map<string, Model>([...models, ...WORKERS].map((m) => [m.id, m]));
  return {
    role, unit, binding, refused, ...(by ? { chosenBy: by } : {}),
    ...(at ? { usable: at.usable, ...("why" in at ? { why: at.why } : {}) } : {}),
    wouldDo: wouldDo({ role, models, but: chosen?.id ?? binding?.model }).map((model) => ({ model, ...here(all.get(model)!) })),
    tools: Object.entries(TOOL_ROLES).flatMap(([tool, roles]) => Object.entries(roles.asks).filter(([, ask]) => ask.role === role).map(([when]) => ({
      tool, when, ...said(roles, chosen ?? (binding ? ({ id: binding.model, provider: binding.provider } as Model) : null)),
    }))),
  };
}
