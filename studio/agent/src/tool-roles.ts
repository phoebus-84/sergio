// ---------------------------------------------------------------------------
// Which kind of work each tool asks a model for (ADR-0092)
// ---------------------------------------------------------------------------
// Each tool that asks a model says so beside itself (`ToolRoles`: when it
// does, and the role's id), and an integration's tool in its description
// (`modelRoles`). Here they are gathered under the tools' names. The model for
// a role is chosen in model-choice.ts, and `picks` says what each tool makes
// of the choice. The roles are the contracts' (model-roles.json);
// tests/model-roles.test.ts holds each to one there is, and the model a tool
// uses to the role it asks for.
// ---------------------------------------------------------------------------

import type { Integration } from "@av/integration";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import type { ModelRole } from "@studio/contracts/src/model-profile.mjs";
import { CLEAN_VOICE_ROLES } from "./audio-tools.js";
import { AVATAR_ROLES } from "./avatar-tools.js";
import { ALIGN_ROLES, H3_ROLES, SPEECH_ROLES } from "./capability-tools.js";
import { COMFYUI_RUN_ROLES } from "./comfyui-workflows.js";
import { FLUX3_MAX_ROLES } from "./flux3-max-tools.js";
import { IMAGE_ROLES } from "./image-request.js";
import { INTEGRATIONS } from "./integrations.generated.js";
import { LOCATION_ROLES } from "./location-tools.js";
import { MODEL_TOOL_ROLES } from "./model-tools.js";
import type { Runs } from "./model-runs.js";
import { MOTION_ROLES } from "./motion-tools.js";
import { RIG_ROLES } from "./rig-tools.js";

/** One way a tool asks a model: the kind of work, by its role's id, and what it gives. */
export interface AskedRole {
  role: string;
  /** Which of the tool's parameters names a file it gives, and what that file is for: the use the role's `gives` has. */
  files?: Readonly<Record<string, string>>;
  /** Where the rest of what the role gives comes from, when no parameter names it. */
  held?: string;
}

/**
 * Which model a tool uses (ADR-0096).
 *
 * choice: the one its call names, by the parameter `by` where it has one,
 *   else the unit's, its pipeline's or the default, of those it `runs`.
 *   `needs`: what a call must say besides for the one chosen to be used, when
 *   it may be refused with it; null when nothing.
 * call: only the one its call names, by `by`.
 * own: always its own, whatever is chosen: a tool named after a model.
 */
export type Picks = { how: "choice"; by?: string; runs: Runs; needs?: (model: Parameters<Runs>[0]) => string | null } | { how: "call"; by: string } | { how: "own" };

/** The kinds of work a tool asks a model for, by when it does. */
export interface ToolRoles {
  asks: Readonly<Record<string, AskedRole>>;
  /** Parameters that name a file, or are open, and give the model nothing: each with what it is. */
  besides?: Readonly<Record<string, string>>;
  /** Absent, as in an integration's tool: its own. */
  picks?: Picks;
}

/** Every tool that asks a model for work, whoever wrote it. */
export const TOOL_ROLES: Readonly<Record<string, ToolRoles>> = {
  pva_generate_image: IMAGE_ROLES,
  pva_generate_images: IMAGE_ROLES,
  pva_generate_minimax_h3_video: H3_ROLES,
  pva_generate_flux3_max_video: FLUX3_MAX_ROLES,
  pva_generate_avatar_speech: AVATAR_ROLES,
  pva_synthesize_speech: SPEECH_ROLES,
  pva_align_take: ALIGN_ROLES,
  pva_clean_voice: CLEAN_VOICE_ROLES,
  pva_generate_model: MODEL_TOOL_ROLES,
  pva_rig_model: RIG_ROLES,
  pva_generate_motion: MOTION_ROLES,
  ...LOCATION_ROLES,
  pva_comfyui_run: COMFYUI_RUN_ROLES,
  ...Object.fromEntries((INTEGRATIONS as readonly Integration[]).flatMap((integration) => integration.tools).flatMap((tool) => (tool.modelRoles ? [[tool.name, tool.modelRoles]] : []))),
};

/** Tools that ask a model for what is no role, each with why (ADR-0092). */
export const ASK_WITHOUT_ROLE: Readonly<Record<string, string>> = {
  pva_verify_take: "a local model writes down what a take says, to compare it with its text: a check, whose words go in its record and nowhere in a production, and no model of the list does it",
  pva_index_media_meaning: "a local model turns pictures into numbers to search by, and makes no text and no medium",
  pva_find_by_meaning: "the same model turns the words of a search into numbers",
};

/** Every role, with the tools that ask for it. */
export const rolesAsked = (): ModelRole[] => MODEL_ROLES.map((role) => ({
  ...structuredClone(role) as ModelRole,
  askedBy: Object.entries(TOOL_ROLES).flatMap(([tool, { asks }]) => Object.entries(asks).filter(([, ask]) => ask.role === role.id).map(([when]) => ({ tool, when }))),
}));
